"""Re-encode the site's photos as WebP and AVIF.

Station photos get both formats (the pages offer AVIF first, WebP as fallback).
The sample season is converted to WebP only, since the Studio decodes it in a worker
and every current browser can decode WebP there. Run from the repository root:

    python tools/convert_images.py
"""
import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1] / 'public'


def save(src: Path, dst: Path, fmt: str, quality: int, max_w: int | None = None) -> None:
    im = Image.open(src).convert('RGB')
    if max_w and im.width > max_w:
        im = im.resize((max_w, round(im.height * max_w / im.width)), Image.LANCZOS)
    opts = {'quality': quality}
    if fmt == 'WEBP':
        opts['method'] = 6
    im.save(dst, fmt, **opts)


def main() -> None:
    for jpg in sorted((ROOT / 'stations').glob('*.jpg')):
        save(jpg, jpg.with_suffix('.webp'), 'WEBP', 78, 1600)
        save(jpg, jpg.with_suffix('.avif'), 'AVIF', 55, 1600)
        print(jpg.name, jpg.stat().st_size // 1024, 'KB ->',
              jpg.with_suffix('.webp').stat().st_size // 1024, 'KB webp,',
              jpg.with_suffix('.avif').stat().st_size // 1024, 'KB avif')

    demo = ROOT / 'demo' / 'kvk-p2'
    man_path = demo / 'manifest.json'
    man = json.loads(man_path.read_text(encoding='utf-8'))
    before = after = 0
    files = []
    for name in man['files']:
        src = demo / name
        if src.suffix.lower() == '.webp':
            files.append(name)
            continue
        dst = src.with_suffix('.webp')
        save(src, dst, 'WEBP', 80)
        before += src.stat().st_size
        after += dst.stat().st_size
        src.unlink()
        files.append(dst.name)
    man['files'] = files
    man_path.write_text(json.dumps(man, separators=(',', ':')), encoding='utf-8')
    if before:
        print(f'sample season: {before // 1024} KB -> {after // 1024} KB')


if __name__ == '__main__':
    main()
