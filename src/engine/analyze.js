// One call from a cleaned series to per-season fits and transition dates.

import { screen, detectSeasons, inSeason } from './series.js';
import { fitModel, MODELS } from './models.js';
import { phenometrics, bootstrap } from './phenology.js';

export const DEFAULTS = {
  screen: 'mad',
  seasonMode: 'auto',
  seasonStart: '11-01',
  models: MODELS.map((m) => m.id),
  method: 'threshold',
  threshold: 0.5,
  uncertainty: true,
};

const ABS_KEYS = ['sos', 'pos', 'eos', 'greenup', 'maturity', 'senescence', 'dormancy'];

export function shiftMetrics(pm, t0) {
  if (!pm) return pm;
  for (const k of ABS_KEYS) if (pm[k] != null) pm[k] += t0;
  for (const lv of Object.values(pm.levels || {})) { if (lv.up != null) lv.up += t0; if (lv.down != null) lv.down += t0; }
  return pm;
}

export function analyze(points, options = {}, onProgress = () => {}) {
  const o = { ...DEFAULTS, ...options };
  const sorted = points.filter((p) => Number.isFinite(p.v)).sort((a, b) => a.t - b.t);
  const keep = screen(sorted, o.screen);
  const clean = sorted.filter((_, i) => keep[i]);
  const seasons = detectSeasons(clean, { mode: o.seasonMode, start: o.seasonStart });
  const out = [];
  seasons.forEach((season, si) => {
    const pts = inSeason(clean, season);
    if (pts.length < 8) return;
    const x = pts.map((p) => p.t - season.t0);
    const y = pts.map((p) => p.v);
    const fits = {};
    for (const id of o.models) {
      const f = fitModel(id, x, y);
      if (!f) continue;
      fits[id] = {
        id,
        n: f.n, k: f.k, r2: f.r2, rmse: f.rmse, mae: f.mae, aic: f.aic, aicc: f.aicc, bic: f.bic,
        converged: f.converged,
        params: f.params, lower: f.lower, upper: f.upper,
        gridX: f.gridX.map((d) => d + season.t0),
        gridY: f.gridY,
        _rel: f,
      };
    }
    const ranked = Object.values(fits).filter((f) => Number.isFinite(f.aicc)).sort((a, b) => a.aicc - b.aicc);
    const bestId = (o.preferred && fits[o.preferred]) ? o.preferred : ranked[0]?.id;
    for (const f of Object.values(fits)) {
      f.metrics = shiftMetrics(phenometrics(f._rel.gridX, f._rel.gridY, o), season.t0);
    }
    let ci = null;
    if (o.uncertainty && bestId) {
      ci = bootstrap(bestId, x, y, fits[bestId]._rel, o, 50, 11 + si);
      if (ci) for (const k of ['sos', 'pos', 'eos']) if (ci[k]) ci[k] = ci[k].map((v) => v + season.t0);
    }
    for (const f of Object.values(fits)) delete f._rel;
    out.push({ ...season, n: pts.length, fits, best: bestId, ci });
    onProgress((si + 1) / seasons.length);
  });
  return { keep, points: sorted, seasons: out, options: o };
}
