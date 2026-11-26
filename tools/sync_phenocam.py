"""Mirror PhenoCam Network metadata and a featured set of ROI time series.

The PhenoCam API allows browser requests, but the data archive does not, so a
static copy of the pieces the site needs is kept in public/data/phenocam/.
Runs weekly from .github/workflows/sync-phenocam.yml; standard library only.

    python tools/sync_phenocam.py               # metadata + featured series
    python tools/sync_phenocam.py --add harvard_DB_1000 konza_GR_1000
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import os
import time
import urllib.request

API = "https://phenocam.nau.edu/api"
OUT = os.path.join("public", "data", "phenocam")
FEATURED = os.path.join("tools", "phenocam_featured.txt")
UA = {"User-Agent": "phenoai-sync/2.0 (+https://github.com/ItsAkashPandey/PhenoAI-2.0)"}


def get(url: str, tries: int = 4) -> bytes:
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
                return r.read()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(3 * (i + 1))
    return b""


def slim_cameras():
    data = json.loads(get(f"{API}/cameras/?format=json&limit=5000"))["results"]
    out = []
    for c in data:
        m = c.get("sitemetadata") or {}
        out.append({
            "id": c["Sitename"],
            "lat": c["Lat"], "lon": c["Lon"], "elev": c.get("Elev"),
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


def pick_featured(rois, per_type=5):
    good = [r for r in rois if r["years"] >= 6 and r["missing"] <= 12 and r["roi"].endswith("_1000")]
    by_type: dict[str, list] = {}
    for r in sorted(good, key=lambda r: -r["years"]):
        if len({x["site"] for x in by_type.get(r["veg"], [])}) >= per_type:
            continue
        if any(x["site"] == r["site"] for x in by_type.get(r["veg"], [])):
            continue
        by_type.setdefault(r["veg"], []).append(r)
    return [r["roi"] for v in by_type.values() for r in v]


def mirror_series(roi_name: str) -> dict | None:
    site = roi_name.split("_")[0]
    url = f"https://phenocam.nau.edu/data/archive/{site}/ROI/{roi_name}_1day.csv"
    text = get(url).decode("utf-8", "replace")
    lines = [l for l in text.splitlines() if l and not l.startswith("#")]
    rows = list(csv.DictReader(io.StringIO("\n".join(lines))))
    dates, gcc, rcc, n = [], [], [], []
    for r in rows:
        try:
            g = float(r["gcc_90"])
        except (KeyError, ValueError):
            continue
        if r.get("gcc_90") in ("", "NA"):
            continue
        dates.append(r["date"])
        gcc.append(round(g, 5))
        try:
            rcc.append(round(float(r["rcc_90"]), 5))
        except (KeyError, ValueError):
            rcc.append(None)
        n.append(int(float(r.get("image_count") or 0)))
    if not dates:
        return None
    return {"id": roi_name, "site": site, "source": url, "dates": dates, "gcc_90": gcc, "rcc_90": rcc, "n": n}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--add", nargs="*", default=[])
    ap.add_argument("--skip-series", action="store_true")
    a = ap.parse_args()
    os.makedirs(os.path.join(OUT, "series"), exist_ok=True)

    cams = slim_cameras()
    rois = slim_rois()
    with open(os.path.join(OUT, "cameras.json"), "w") as fh:
        json.dump(cams, fh, separators=(",", ":"))
    with open(os.path.join(OUT, "rois.json"), "w") as fh:
        json.dump(rois, fh, separators=(",", ":"))
    print(f"{len(cams)} cameras, {len(rois)} ROIs")

    featured = []
    if os.path.exists(FEATURED):
        featured = [l.strip() for l in open(FEATURED) if l.strip() and not l.startswith("#")]
    if not featured:
        featured = pick_featured(rois)
    featured = list(dict.fromkeys(featured + a.add))
    with open(FEATURED, "w") as fh:
        fh.write("# ROI time series mirrored into the site. One ROI name per line.\n")
        fh.write("\n".join(featured) + "\n")

    if a.skip_series:
        return
    mirrored = []
    for roi in featured:
        try:
            s = mirror_series(roi)
        except Exception as e:
            print(f"  skip {roi}: {e}")
            continue
        if not s:
            continue
        with open(os.path.join(OUT, "series", f"{roi}.json"), "w") as fh:
            json.dump(s, fh, separators=(",", ":"))
        mirrored.append({"roi": roi, "site": s["site"], "first": s["dates"][0], "last": s["dates"][-1], "days": len(s["dates"])})
        print(f"  {roi}: {len(s['dates'])} days")
        time.sleep(0.5)
    with open(os.path.join(OUT, "mirrored.json"), "w") as fh:
        json.dump({"updated": time.strftime("%Y-%m-%d"), "series": mirrored}, fh, separators=(",", ":"))


if __name__ == "__main__":
    main()
