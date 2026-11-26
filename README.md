# PhenoAI 2.0

PhenoAI 2.0 takes a folder of phenocam images and returns phenophase dates. The
whole chain runs in the browser: reading file names, cleaning frames, drawing or
learning an area of interest, calibrating against the reference panel, computing
colour indices, fitting seasonal curves and reading off transition dates. Weather,
satellite and flux-tower records for the same site can be pulled in beside the
results.

**Live site:** https://itsakashpandey.github.io/PhenoAI-2.0/

It is the browser edition of [PhenoAI](https://github.com/ItsAkashPandey/phenoAI-package),
the Python framework described in Kumar, Khare and Rossi (2025),
*Ecological Informatics* 88, 103134.

## What is in the Studio

| Step | What happens |
|---|---|
| Files | Camera, image type (RGB, IR, NDVI, Color) and capture time from each file name, EXIF as a fallback; frames from one capture are paired. |
| Clean | Dark, overexposed, blurred, foggy and snowy frames flagged against the camera's own medians; hours-of-day window. |
| AOI | Drawn polygons, or a stroke-trained pixel classifier that keeps pixels stable across the season and splits them into k-means zones. Camera shifts are detected and areas follow them. A white reference panel can be marked for calibration. |
| Extract | GCC, RCC, BCC, ExG, GRVI, camera NDVI (RGB + IR) and NDVI decoded from colour-bar frames; raw and panel-calibrated; per-image and daily tables; Excel export. |
| Fit | Double logistic (Beck), double logistic with greendown (Elmore), piecewise logistic (Zhang), asymmetric Gaussian, single logistic, penalised spline (GAM) and Savitzky–Golay, ranked by AICc. Automatic seasons cut at troughs, so double cropping and cross-year seasons work. Parameters can be moved by hand. |
| Phenology | Green-up onset, 10–90% threshold dates, steepest change, maturity, peak, senescence, dormancy, length of season, rates and integrated greenness, with bootstrap intervals; ERA5 weather, MODIS NDVI/EVI/GPP/LAI and flux files overlaid with lagged correlation. |

Images are decoded in the browser and never uploaded.

## Data the site carries

- `public/data/phenocam/`: PhenoCam Network camera list, ROI list and one-day
  summaries for a featured set of long records (`tools/sync_phenocam.py`,
  weekly).
- `public/data/archive/`: an index of the tower-station image archive on S3,
  streamed through CloudFront (`tools/build_archive_index.py`, daily). See
  [infra/s3/README.md](infra/s3/README.md) for access.
- `public/data/stations/`: daily summaries for the tower stations, built from
  raw images with `tools/build_station_series.py`.
- `public/demo/`: one year of midday frames from one camera, used by the sample
  season.

## Develop

```bash
npm install
npm run dev      # http://localhost:5173/PhenoAI-2.0/
npm test         # engine tests (node:test)
npm run build    # static site in dist/
```

The site is plain JavaScript modules built with Vite, with three.js for the
landing scene, MapLibre GL for the map and GSAP for the scroll sequence. The
numerical engine in `src/engine/` has no dependencies and runs in web workers
and in Node.

Forms post to the inbox set in `src/config.js` through FormSubmit; the first
submission sends a one-time confirmation mail to that address.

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
