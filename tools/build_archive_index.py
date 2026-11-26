"""Index the phenocam image archive on S3 without downloading any image.

Lists object keys with the AWS CLI (read-only: s3api list-objects-v2) and
writes one compact JSON per camera into public/data/archive/, plus an index.
The Studio then streams the chosen frames straight from CloudFront.

    python tools/build_archive_index.py
    AWS_PROFILE=phenoai-readonly python tools/build_archive_index.py

Needs the AWS CLI v2 and credentials allowed to s3:ListBucket on the bucket.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from collections import defaultdict

BUCKET = os.environ.get("ARCHIVE_BUCKET", "phenocam-web-images")
REGION = os.environ.get("ARCHIVE_REGION", "eu-north-1")
CDN = os.environ.get("ARCHIVE_CDN", "https://d3cguotzvomgs5.cloudfront.net")
OUT = os.path.join("public", "data", "archive")

# prefix -> station camera id used across the site
CAMERAS = {
    "aws-data-kvk1/": {"id": "kvk-p1", "station": "kvk", "label": "Camera 1"},
    "aws-data-kvk2/": {"id": "kvk-p2", "station": "kvk", "label": "Camera 2"},
    "aws-data-almora/": {"id": "almora", "station": "almora", "label": "Tower camera"},
    "aws-data-iitr/": {"id": "iitr", "station": "iitr", "label": "Camera 1"},
    "aws-data-canada/": {"id": "simoncouche", "station": "simoncouche", "label": "Tower camera"},
}

TS = re.compile(r"(\d{4})[_-](\d{2})[_-](\d{2})[_-](\d{2})[_-]?(\d{2})[_-]?(\d{2})")


def aws_cli() -> str:
    found = shutil.which("aws")
    if found:
        return found
    win = r"C:\Program Files\Amazon\AWSCLIV2\aws.exe"
    if os.path.exists(win):
        return win
    raise SystemExit("AWS CLI v2 not found. Install it from https://aws.amazon.com/cli/")


def list_keys(prefix: str):
    cmd = [aws_cli(), "s3api", "list-objects-v2", "--bucket", BUCKET, "--prefix", prefix,
           "--region", REGION, "--query", "Contents[].[Key,Size]", "--output", "json"]
    out = subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    return json.loads(out) or []


def type_of(key: str) -> str:
    folder = key.split("/")[1] if key.count("/") >= 2 else ""
    if folder in ("RGB", "IR", "NDVI", "Color"):
        return folder
    name = key.rsplit("/", 1)[-1].lower()
    if "ndvi" in name:
        return "NDVI"
    if re.search(r"(^|_)ir(\.|_)", name):
        return "IR"
    if "color" in name:
        return "Color"
    return "RGB"


def main():
    os.makedirs(OUT, exist_ok=True)
    index = []
    for prefix, cam in CAMERAS.items():
        keys = list_keys(prefix)
        frames = defaultdict(list)
        size = 0
        for key, sz in keys:
            if not re.search(r"\.(jpe?g|png)$", key, re.I):
                continue
            m = TS.search(key.rsplit("/", 1)[-1])
            if not m:
                continue
            frames[type_of(key)].append(key[len(prefix):])
            size += sz
        for v in frames.values():
            v.sort(key=lambda k: TS.search(k.rsplit("/", 1)[-1]).groups())
        first = min((TS.search(v[0].rsplit("/", 1)[-1]).group(0) for v in frames.values() if v), default=None)
        last = max((TS.search(v[-1].rsplit("/", 1)[-1]).group(0) for v in frames.values() if v), default=None)
        doc = {"id": cam["id"], "station": cam["station"], "label": cam["label"], "base": f"{CDN}/{prefix}",
               "types": {t: v for t, v in sorted(frames.items())}}
        with open(os.path.join(OUT, f"{cam['id']}.json"), "w") as fh:
            json.dump(doc, fh, separators=(",", ":"))
        index.append({"id": cam["id"], "station": cam["station"], "label": cam["label"],
                      "counts": {t: len(v) for t, v in frames.items()}, "bytes": size,
                      "first": first, "last": last})
        print(f"{prefix:<20} {sum(len(v) for v in frames.values()):>7} frames  {size / 1e9:6.2f} GB  {first} .. {last}")
    with open(os.path.join(OUT, "index.json"), "w") as fh:
        json.dump({"cdn": CDN, "cameras": index}, fh, separators=(",", ":"))


if __name__ == "__main__":
    main()
