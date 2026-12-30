// One call from a cleaned series to per-season fits and transition dates.

import { screen, detectSeasons, inSeason, dailyGrid, savgol } from './series.js';
import { fitModel, chooseModel, MODELS } from './models.js';
import { phenometrics, bootstrap } from './phenology.js';

export const DEFAULTS = {
  screen: 'mad',
  seasonMode: 'auto',
  seasonStart: '11-01',
  models: MODELS.map((m) => m.id),
  method: 'threshold',
  threshold: 0.5,
  uncertainty: true,
  presmooth: 'none',
};

/** Optional Savitzky–Golay pass on the season before fitting, as some workflows do. */
export function presmooth(x, y, how) {
  if (how !== 'sg' || x.length < 12) return y;
  const g = dailyGrid(x.map((t, i) => ({ t, v: y[i] })), 30);
  const sm = savgol(g.y, 15, 2);
  return x.map((t, i) => {
    const v = sm[Math.round(t - g.t[0])];
    return Number.isFinite(v) ? v : y[i];
  });
}

const ABS_KEYS = ['sos', 'pos', 'eos', 'greenup', 'maturity', 'senescence', 'dormancy'];

export function shiftMetrics(pm, t0) {
  if (!pm) return pm;
  for (const k of ABS_KEYS) if (pm[k] != null) pm[k] += t0;
  for (const lv of Object.values(pm.levels || {})) { if (lv.up != null) lv.up += t0; if (lv.down != null) lv.down += t0; }
  return pm;
}

/** Screen the series and cut it into seasons: everything that comes before the fits. */
export function prepare(points, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const sorted = points.filter((p) => Number.isFinite(p.v)).sort((a, b) => a.t - b.t);
  const keep = screen(sorted, o.screen);
  const clean = sorted.filter((_, i) => keep[i]);
  const parts = detectSeasons(clean, { mode: o.seasonMode, start: o.seasonStart })
    .map((season) => ({ season, pts: inSeason(clean, season) }))
    .filter((p) => p.pts.length >= 8);
  return { keep, points: sorted, options: o, parts };
}

/** Every model on one season, the model to use, and the spread of its dates. */
export function fitSeason({ season, pts }, o, seed = 11) {
  const x = pts.map((p) => p.t - season.t0);
  const y = presmooth(x, pts.map((p) => p.v), o.presmooth);
  const fits = {}, rel = {};
  for (const id of o.models) {
    const f = fitModel(id, x, y);
    if (!f) continue;
    rel[id] = f;
    fits[id] = {
      id,
      n: f.n, k: f.k, r2: f.r2, rmse: f.rmse, mae: f.mae, aic: f.aic, aicc: f.aicc, bic: f.bic,
      converged: f.converged,
      params: f.params, lower: f.lower, upper: f.upper, se: f.se, ci: f.ci,
      gridX: f.gridX.map((d) => d + season.t0),
      gridY: f.gridY,
      metrics: shiftMetrics(phenometrics(f.gridX, f.gridY, o), season.t0),
    };
  }
  // the double logistic is the standard curve for one season; a record that covers only part of one may need another
  const best = fits.beck && season.complete ? 'beck' : chooseModel(fits, season.complete);
  if (!best) return null;
  let ci = null;
  if (o.uncertainty) {
    ci = bootstrap(best, x, y, rel[best], o, 100, seed);
    if (ci) for (const k of ['sos', 'pos', 'eos']) if (ci[k]) ci[k] = ci[k].map((v) => v + season.t0);
  }
  const top = fits[best];
  return { ...season, n: pts.length, fits, best, ci, weak: (top.metrics?.amplitude || 0) < 2 * top.rmse };
}

export function analyze(points, options = {}) {
  const { parts, ...rest } = prepare(points, options);
  return { ...rest, seasons: parts.map((p, i) => fitSeason(p, rest.options, 11 + i)).filter(Boolean) };
}
