"""Turn the rendered icon PNGs into the 144 px WebP and AVIF files the site serves."""
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / 'public' / 'icons'
OUT.mkdir(parents=True, exist_ok=True)
for png in sorted((HERE / 'out').glob('*.png')):
    im = Image.open(png).convert('RGBA').resize((144, 144), Image.LANCZOS)
    im.save(OUT / f'{png.stem}.webp', 'WEBP', quality=88, method=6)
    im.save(OUT / f'{png.stem}.avif', 'AVIF', quality=70)
    print(png.stem, (OUT / f'{png.stem}.webp').stat().st_size, (OUT / f'{png.stem}.avif').stat().st_size)
