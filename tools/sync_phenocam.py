"""Mirror PhenoCam Network metadata and the daily greenness of every published ROI.

The PhenoCam API allows browser requests, but its data archive does not, so the site keeps
a copy: camera and ROI lists in public/data/phenocam/, and one compact file per ROI in
public/data/phenocam/series/. Runs weekly from .github/workflows/sync-data.yml; standard
library only.

    python tools/sync_phenocam.py --lists              # camera and ROI lists
    python tools/sync_phenocam.py --series             # series that are new or two weeks old
    python tools/sync_phenocam.py --series --only konza_GR_1000 harvard_DB_1000
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import math
import os
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

API = "https://phenocam.nau.edu/api"
OUT = os.path.join("public", "data", "phenocam")
SERIES = os.path.join(OUT, "series")
INDEX = os.path.join(SERIES, "index.json")
UA = {"User-Agent": "Mozilla/5.0 (compatible; phenology-data-mirror/2.0)"}
REFRESH_DAYS = 14


def get(url: str, tries: int = 4) -> bytes:
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404 or i == tries - 1:
                raise
        except Exception:
            if i == tries - 1:
                raise
        time.sleep(3 * (i + 1))
    return b""


def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return default


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(data, fh, separators=(",", ":"))


# ---- country from position (outlines: Natural Earth 1:110m, public domain) -------------
def _inside(ring, x, y):
    hit, j = False, len(ring) - 1
    for i in range(len(ring)):
        (xi, yi), (xj, yj) = ring[i], ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


def _distance(ring, x, y):
    """Degrees to the nearest edge, longitudes scaled to the latitude."""
    k = math.cos(math.radians(y))
    best = 1e9
    for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
        ax, bx, ay, by = (ax - x) * k, (bx - x) * k, ay - y, by - y
        dx, dy = bx - ax, by - ay
        t = max(0, min(1, -(ax * dx + ay * dy) / ((dx * dx + dy * dy) or 1)))
        best = min(best, math.hypot(ax + t * dx, ay + t * dy))
    return best


def country_of(lat, lon, outlines):
    for name, rings in outlines.items():
        if any(_inside(r, lon, lat) for r in rings):
            return name
    # small islands and coasts fall outside the coarse outlines
    near = min(((min(_distance(r, lon, lat) for r in rings), name) for name, rings in outlines.items()))
    return near[1] if near[0] < 2 else None


def slim_cameras():
    data = json.loads(get(f"{API}/cameras/?format=json&limit=5000"))["results"]
    outlines = read_json(os.path.join("tools", "countries.json"), {})
    out = []
    for c in data:
        m = c.get("sitemetadata") or {}
        lat, lon = c["Lat"], c["Lon"]
        out.append({
            "id": c["Sitename"],
            "lat": lat, "lon": lon, "elev": c.get("Elev"),
            "country": country_of(lat, lon, outlines) if lat is not None and lon is not None else None,
            "active": c.get("active"),
            "first": c.get("date_first"), "last": c.get("date_last"),
            "veg": m.get("primary_veg_type"), "veg2": m.get("secondary_veg_type"),
            "desc": m.get("site_description"),
            "species": m.get("dominant_species"),
            "flux": m.get("flux_sitenames") or None,
            "kg": m.get("koeppen_geiger"),
            "mat": m.get("MAT_worldclim"), "map": m.get("MAP_worldclim"),
            "ir": c.get("infrared") == "Y",
            "tz": c.get("utc_offset"),
        })
    return out


def slim_rois():
    data = json.loads(get(f"{API}/roilists/?format=json&limit=5000"))["results"]
    return [{
        "roi": r["roi_name"], "site": r["site"], "veg": r["roitype"],
        "first": r.get("first_date"), "last": r.get("last_date"),
        "years": float(r.get("site_years") or 0), "missing": float(r.get("missing_data_pct") or 0),
        "desc": r.get("description"),
    } for r in data if r.get("show_data_link")]


def daily_series(roi) -> dict | None:
    """One value per day from the first date on: gcc_90 as integers of 1e-5 (0 = no value) and images per day."""
    url = f"https://phenocam.nau.edu/data/archive/{roi['site']}/ROI/{roi['roi']}_1day.csv"
    text = get(url).decode("utf-8", "replace")
    rows = csv.DictReader(io.StringIO("\n".join(l for l in text.splitlines() if l and not l.startswith("#"))))
    days = {}
    for r in rows:
        try:
            g = float(r["gcc_90"])
        except (KeyError, TypeError, ValueError):
            continue
        if math.isfinite(g) and g > 0:
            days[dt.date.fromisoformat(r["date"])] = (round(g * 1e5), int(float(r.get("image_count") or 0)))
    if not days:
        return None
    first, last = min(days), max(days)
    span = [first + dt.timedelta(d) for d in range((last - first).days + 1)]
    return {"start": first.isoformat(), "gcc": [days.get(d, (0, 0))[0] for d in span], "n": [days.get(d, (0, 0))[1] for d in span]}


def sync_series(rois, only, workers):
    today = dt.date.today()
    index = read_json(INDEX, {})

    def due(r):
        have = index.get(r["roi"])
        if only:
            return r["roi"] in only
        if not have:
            return True
        return have["checked"] < (today - dt.timedelta(REFRESH_DAYS)).isoformat() and (r["last"] or "") > (have["last"] or "")

    todo = [r for r in rois if due(r)]
    print(f"{len(todo)} of {len(rois)} series to fetch", flush=True)

    def one(r):
        try:
            s = daily_series(r)
        except Exception as e:
            print(f"  {r['roi']}: {e}", flush=True)
            return
        time.sleep(0.3)
        if s:
            write_json(os.path.join(SERIES, f"{r['roi']}.json"), s)
        index[r["roi"]] = {"first": s and s["start"], "last": r["last"], "checked": today.isoformat(), "days": sum(1 for v in s["gcc"] if v) if s else 0}

    with ThreadPoolExecutor(workers) as pool:
        for i, _ in enumerate(pool.map(one, todo), 1):
            if i % 100 == 0:
                print(f"  {i} done", flush=True)
                write_json(INDEX, dict(sorted(index.items())))
    known = {r["roi"] for r in rois}
    for name in [k for k in index if k not in known]:
        del index[name]
        if os.path.exists(os.path.join(SERIES, f"{name}.json")):
            os.remove(os.path.join(SERIES, f"{name}.json"))
    write_json(INDEX, dict(sorted(index.items())))
    print(f"{sum(1 for v in index.values() if v['days'])} series ready", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lists", action="store_true")
    ap.add_argument("--series", action="store_true")
    ap.add_argument("--only", nargs="*", default=[])
    ap.add_argument("--workers", type=int, default=3)
    a = ap.parse_args()
    if a.lists:
        cams, rois = slim_cameras(), slim_rois()
        if len(cams) < 500 or len(rois) < 500:
            raise SystemExit("The PhenoCam lists look incomplete; keeping the old ones.")
        write_json(os.path.join(OUT, "cameras.json"), cams)
        write_json(os.path.join(OUT, "rois.json"), rois)
        print(f"{len(cams)} cameras, {len(rois)} ROIs", flush=True)
    if a.series:
        sync_series(read_json(os.path.join(OUT, "rois.json"), []), set(a.only), a.workers)


if __name__ == "__main__":
    main()
