# PhenoAI 2.0

Phenocam image processing in the browser. Load a folder of images and get start,
peak and end of season. Nothing to install; images are not uploaded.

**Live site:** https://itsakashpandey.github.io/PhenoAI-2.0/

Browser version of [PhenoAI](https://github.com/ItsAkashPandey/phenoAI-package)
(Kumar, Khare and Rossi, 2025, *Ecological Informatics* 88, 103134).

## Studio steps

| Step | What happens |
|---|---|
| Load | Stream a PhenoAI station archive by date range, drop a folder of your own frames, or open a daily series. The time of day and the number of images per day are free to choose. Camera, image type (RGB, IR, NDVI, Color) and capture time come from the file name, EXIF as a fallback; frames from one capture are paired. |
| Clean | Frames with a colour fault and dark, overexposed, blurred, foggy or snowy frames flagged against the camera's own medians, or with the PhenoAI paper thresholds. Any frame can be kept or removed. |
| Area | Rectangles and polygons with handles, and the white panel. Camera shifts are found by phase correlation between neighbouring frames and checked against the reference with a swipe or flicker view. |
| Extract | GCC, RCC, BCC, ExG, GRVI, VCI, RGBVI, camera NDVI and decoded NDVI, raw or calibrated with the white panel. Frames whose colour does not fit the days around them are left out. One value per day or per 3 days; Excel and CSV. |
| Fit | One season at a time with the double logistic, or any of seven models compared by AICc; automatic seasons for double cropping and cross-year seasons, parameter sliders, residuals. |
| Phenology | Every phenophase with bootstrap intervals; up to three drivers under the curve from ERA5, NASA POWER and MODIS (NDVI and EVI every 8 days, GPP, LAI, FPAR, LST, ET), with lag correlation; nearest AmeriFlux and PhenoCam sites. |

Every edit can be undone with Ctrl+Z. Projects, image measurements, fits and downloaded
data are kept in the browser, so opening the same season again does not process it again. The settings and results panels resize by dragging their edges.

## Data the site carries

- `public/data/phenocam/`: PhenoCam Network camera list (with the country of each
  camera) and ROI list, refreshed weekly by `tools/sync_phenocam.py --lists`.
- Branch `phenocam-data`: the daily GCC of every published PhenoCam ROI, one small
  file each (`tools/sync_phenocam.py --series`). The build copies it into
  `public/data/phenocam/series/`. For local work:
  `git fetch origin phenocam-data && mkdir -p public/data/phenocam/series && git archive FETCH_HEAD | tar -x -C public/data/phenocam/series`
- `public/data/modis/`: MODIS series at the tower stations (`tools/sync_modis.mjs`,
  weekly). Other places are read from the ORNL DAAC service and kept in the browser.
- `public/data/archive/`: an index of the tower-station image archive on S3,
  streamed through CloudFront (`tools/build_archive_index.py`, daily). See
  [infra/s3/README.md](infra/s3/README.md) for access.
- `public/data/stations/`: daily summaries for the tower stations, built from
  raw images with `tools/build_station_series.py`.
- `public/demo/`: one year of midday frames from one camera, used by the sample
  season.

Map files: `public/data/map/india.json` is India's land boundary as published by the
Survey of India (DataMeet, CC0), `borders.json` holds the other borders and country names
for the far view, and `public/tiles/s2` the first zoom levels of Sentinel-2 cloudless 2020
by EOX (CC BY-NC-SA 4.0).

## Develop

```bash
npm install
npm run dev      # http://localhost:5173/PhenoAI-2.0/
npm test         # engine, search and export tests (node:test)
npm run build    # static site in dist/
```

The site is plain JavaScript modules built with Vite, with three.js for the
field on the home page (loaded only when that section comes into view), MapLibre GL
for the map and Phosphor for icons. The numerical engine in `src/engine/` has no
dependencies and runs in web workers and in Node.

Photos are served as AVIF with WebP fallback (`tools/convert_images.py`). The 3D
icons are rendered once with three.js (`tools/icons/`) and shipped as small images.
Add `?perf` to any page address to see LCP, CLS and INP measured in your browser.

Sign-in (Google or email) and the admin inbox at `/admin/` use Firebase
Authentication and Cloud Firestore. Setup, security rules and how to add an
administrator are in `infra/firebase/`. Every form also sends an email copy through
FormSubmit to the address in `src/config.js`, once that inbox has confirmed the
first mail.

## Cite

```bibtex
@article{kumar2025phenoai,
  title   = {PhenoAI: A deep learning Python framework to process close-range time-lapse PhenoCam data},
  author  = {Kumar, Akash and Khare, Siddhartha and Rossi, Sergio},
  journal = {Ecological Informatics},
  volume  = {88},
  pages   = {103134},
  year    = {2025},
  doi     = {10.1016/j.ecoinf.2025.103134}
}
```

PhenoCam Network, AmeriFlux, ORNL DAAC and Open-Meteo data keep their own
licences and citation requests; see the About page.

## Licence

MIT
