"""Build compact daily greenness series and demo image sets for featured stations.

Reads raw phenocam JPEGs from disk, applies a polygon ROI and a time-of-day
window, and writes:
  - public/data/stations/<id>.json   daily GCC/RCC/BCC/ExG summary (90th pct + mean)
  - public/demo/<id>/                 optional downsampled image subset + manifest.json

The arithmetic mirrors src/engine/indices.js and the frame rules mirror qualityFlags in
src/engine/pixels.js, so browser and offline results agree.

    python tools/build_station_series.py --config tools/stations.local.json
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime

import numpy as np
from PIL import Image, ImageDraw

TS_PATTERNS = [
    re.compile(r"(\d{4})[_-](\d{2})[_-](\d{2})[_-](\d{2})[_-]?(\d{2})[_-]?(\d{2})"),
    re.compile(r"(\d{4})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})"),
]


def parse_ts(name: str):
    for pat in TS_PATTERNS:
        m = pat.search(name)
        if m:
            y, mo, d, h, mi, s = map(int, m.groups())
            try:
                return datetime(y, mo, d, h, mi, s)
            except ValueError:
                continue
    return None


_mask_cache: dict = {}


def roi_mask(size, poly):
    key = (size, tuple(map(tuple, poly)))
    if key not in _mask_cache:
        w, h = size
        m = Image.new("L", size, 0)
        ImageDraw.Draw(m).polygon([(x * w, y * h) for x, y in poly], fill=1)
        _mask_cache[key] = np.asarray(m, dtype=bool)
    return _mask_cache[key]


def measure(args):
    path, poly = args
    try:
        im = Image.open(path)
        im.draft("RGB", (im.width // 4, im.height // 4))
        im = im.convert("RGB")
        a = np.asarray(im, dtype=np.float32)
        m = roi_mask(im.size, poly)
        px = a[m]
        r, g, b = px[:, 0].mean(), px[:, 1].mean(), px[:, 2].mean()
        tot = r + g + b
        if tot <= 0:
            return None
        bright = tot / 3.0
        # share of clipped pixels: overexposure / snow / fog indicator
        clipped = float((px.max(axis=1) >= 250).mean())
        # whole-frame values for the colour-fault and fog rules
        mean = a.reshape(-1, 3).mean(axis=0)
        hi, lo = a.max(axis=2), a.min(axis=2)
        sat = float(((hi - lo) / np.maximum(hi, 1)).mean())
        gray = a.mean(axis=2)
        lap = gray[1:-1, 1:-1] * 4 - gray[:-2, 1:-1] - gray[2:, 1:-1] - gray[1:-1, :-2] - gray[1:-1, 2:]
        sharp = float(lap.var())
        return {
            "gcc": g / tot,
            "rcc": r / tot,
            "bcc": b / tot,
            "exg": (2 * g - r - b) / 255.0,
            "bright": bright,
            "clip": clipped,
            "sharp": sharp,
            "share": (mean / max(float(mean.sum()), 1e-6)).tolist(),
            "sat": sat,
            "contrast": float(gray.std()) / 255.0,
        }
    except Exception:
        return None


def build_series(st, workers):
    files = []
    for pattern in st["images"]:
        files.extend(glob.glob(pattern, recursive=True))
    h0, h1 = st.get("hours", [10, 14])
    picked = []
    for f in files:
        ts = parse_ts(os.path.basename(f))
        if ts and h0 <= ts.hour + ts.minute / 60 <= h1:
            picked.append((ts, f))
    picked.sort()
    print(f"[{st['id']}] {len(files)} files, {len(picked)} in {h0}-{h1}h window")
    with ProcessPoolExecutor(max_workers=workers) as ex:
        results = list(ex.map(measure, [(f, st["roi"]) for _, f in picked], chunksize=16))

    found = [r for r in results if r]
    share = np.median([r["share"] for r in found], axis=0)
    sat_all = np.median([r["sat"] for r in found])
    for r in found:
        r["fault"] = bool((np.array(r["share"]) < 0.45 * share).any() or (sat_all > 0.08 and r["sat"] < 0.02))
    good = [r for r in found if not r["fault"]]
    sharp_ref, contrast_ref, sat_ref = (float(np.median([r[k] for r in good])) for k in ("sharp", "contrast", "sat"))
    dropped = defaultdict(int)
    daily = defaultdict(list)
    for (ts, _), r in zip(picked, results):
        if r is None:
            continue
        foggy = (r["contrast"] < 0.45 * contrast_ref and r["sat"] < 0.18) or (r["sat"] < 0.65 * sat_ref and r["sharp"] < 0.45 * sharp_ref)
        why = ("colour fault" if r["fault"] else "dark" if r["bright"] < st.get("min_bright", 40)
               else "overexposed" if r["clip"] > st.get("max_clip", 0.25)
               else "blurred" if r["sharp"] < st.get("blur_ratio", 0.35) * sharp_ref else "fog" if foggy else None)
        if why:
            dropped[why] += 1
            continue
        daily[ts.date().isoformat()].append(r)

    print(f"[{st['id']}] removed: {dict(dropped)}")
    dates = sorted(daily)
    out = {
        "id": st["id"],
        "roi": st["roi"],
        "hours": [h0, h1],
        "dates": dates,
        "n": [len(daily[d]) for d in dates],
    }
    for key in ("gcc", "rcc", "bcc", "exg"):
        out[f"{key}_90"] = [round(float(np.percentile([r[key] for r in daily[d]], 90)), 5) for d in dates]
        out[f"{key}_mean"] = [round(float(np.mean([r[key] for r in daily[d]])), 5) for d in dates]
    out["bright"] = [round(float(np.mean([r["bright"] for r in daily[d]])), 1) for d in dates]
    return out


def build_demo(st, demo_root):
    d = st.get("demo")
    if not d:
        return
    files = []
    for pattern in st["images"]:
        files.extend(glob.glob(pattern, recursive=True))
    by_day = defaultdict(list)
    for f in files:
        ts = parse_ts(os.path.basename(f))
        if ts and d["start"] <= ts.date().isoformat() <= d["end"]:
            by_day[ts.date()].append((abs(ts.hour * 60 + ts.minute - 720), ts, f))
    days = sorted(by_day)[:: d.get("every", 1)]
    outdir = os.path.join(demo_root, st["id"])
    os.makedirs(outdir, exist_ok=True)
    manifest = []
    for day in days:
        _, ts, f = min(by_day[day])
        im = Image.open(f)
        im.draft("RGB", (d["width"] * 2, d["width"] * 2))
        im = im.convert("RGB")
        im.thumbnail((d["width"], d["width"]), Image.LANCZOS)
        name = os.path.basename(f).rsplit(".", 1)[0] + ".jpg"
        im.save(os.path.join(outdir, name), quality=d.get("quality", 78), optimize=True, progressive=True)
        manifest.append(name)
    with open(os.path.join(outdir, "manifest.json"), "w") as fh:
        json.dump({"id": st["id"], "roi": st["roi"], "files": manifest}, fh)
    print(f"[{st['id']}] demo: {len(manifest)} images -> {outdir}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--out", default="public/data/stations")
    ap.add_argument("--demo-out", default="public/demo")
    ap.add_argument("--only", nargs="*")
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    a = ap.parse_args()
    with open(a.config) as fh:
        stations = json.load(fh)
    os.makedirs(a.out, exist_ok=True)
    for st in stations:
        if a.only and st["id"] not in a.only:
            continue
        series = build_series(st, a.workers)
        with open(os.path.join(a.out, f"{st['id']}.json"), "w") as fh:
            json.dump(series, fh, separators=(",", ":"))
        print(f"[{st['id']}] {len(series['dates'])} days written")
        build_demo(st, a.demo_out)


if __name__ == "__main__":
    main()
