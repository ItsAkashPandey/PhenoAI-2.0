// Seasonal curve models. Every fitter takes season-relative days x and values
// y, and returns a curve evaluated on a daily grid plus goodness-of-fit stats.
// Parametric models also expose their parameter names and bounds so the
// Studio can let people move them by hand and refit from there.

import { levenbergMarquardt, solve, quantile, parameterErrors, t975 } from './linalg.js';
import { savgol, dailyGrid, loess } from './series.js';

const sig = (z) => 1 / (1 + Math.exp(-Math.max(-60, Math.min(60, z))));

export function seeds(x, y) {
  const sorted = y.slice().sort((a, b) => a - b);
  const lo = quantile(sorted, 0.05);
  const hi = quantile(sorted, 0.95);
  const sm = loess(x, y, Math.max(15, (x[x.length - 1] - x[0]) / 8));
  let ip = 0;
  for (let i = 1; i < sm.length; i++) if (sm[i] > sm[ip]) ip = i;
  const mid = lo + (hi - lo) / 2;
  let s = x[0] + (x[ip] - x[0]) / 2;
  for (let i = 1; i <= ip; i++) if (sm[i - 1] < mid && sm[i] >= mid) { s = x[i]; break; }
  let e = x[ip] + (x[x.length - 1] - x[ip]) / 2;
  for (let i = sm.length - 1; i > ip; i--) if (sm[i] < mid && sm[i - 1] >= mid) { e = x[i]; break; }
  const rising = sm[sm.length - 1] - sm[0];
  return { lo, hi, amp: Math.max(hi - lo, 1e-3), peakX: x[ip], s, e, x0: x[0], x1: x[x.length - 1], rising, mid };
}

export const curves = {
  single: (t, [b, a, k, c]) => b + a * sig(k * (t - c)),
  beck: (t, [vmin, vmax, mS, S, mA, A]) => vmin + (vmax - vmin) * (sig(mS * (t - S)) + sig(-mA * (t - A)) - 1),
  elmore: (t, [m1, m2, m3, m4, m5, m6, m7]) => m1 + (m2 - m7 * t) * (sig((t - m3) / m4) - sig((t - m5) / m6)),
  gauss: (t, [b, a, c, wl, pl, wr, pr]) => b + a * Math.exp(-((Math.abs(t - c) / (t < c ? wl : wr)) ** (t < c ? pl : pr))),
};

// Parametric models: names, initial values and bounds from the data.
export const PARAMETRIC = {
  single: {
    names: ['Base', 'Amplitude', 'Rate k', 'Midpoint'],
    units: ['', '', 'd⁻¹', 'day'],
    init: (s) => [s.lo, s.amp, s.rising >= 0 ? 0.1 : -0.1, s.rising >= 0 ? s.s : s.e],
    bounds: (s) => [
      [s.lo - 0.4 * s.amp, 0.05 * s.amp, -1.5, s.x0 - 60],
      [s.lo + 0.6 * s.amp, 2.5 * s.amp, 1.5, s.x1 + 60],
    ],
  },
  beck: {
    names: ['Minimum', 'Maximum', 'Spring rate', 'Spring midpoint', 'Autumn rate', 'Autumn midpoint'],
    units: ['', '', 'd⁻¹', 'day', 'd⁻¹', 'day'],
    init: (s) => [s.lo, s.hi, 0.12, s.s, 0.12, s.e],
    bounds: (s) => [
      [s.lo - 0.3 * s.amp, s.lo, 0.005, s.x0 - 40, 0.005, s.peakX - 20],
      [s.lo + 0.6 * s.amp, s.hi + 0.4 * s.amp, 1.5, s.peakX + 20, 1.5, s.x1 + 40],
    ],
  },
  elmore: {
    names: ['Base', 'Amplitude', 'Spring midpoint', 'Spring width', 'Autumn midpoint', 'Autumn width', 'Greendown slope'],
    units: ['', '', 'day', 'd', 'day', 'd', 'd⁻¹'],
    init: (s) => [s.lo, s.amp, s.s, 8, s.e, 8, 0],
    bounds: (s) => {
      const L = Math.max(30, s.x1 - s.x0);
      return [
        [s.lo - 0.3 * s.amp, 0.2 * s.amp, s.x0 - 40, 1, s.peakX - 20, 1, -0.5 * s.amp / L],
        [s.lo + 0.6 * s.amp, 2 * s.amp, s.peakX + 20, 60, s.x1 + 40, 60, 1.5 * s.amp / L],
      ];
    },
  },
  gauss: {
    names: ['Base', 'Amplitude', 'Peak day', 'Left width', 'Left shape', 'Right width', 'Right shape'],
    units: ['', '', 'day', 'd', '', 'd', ''],
    init: (s) => [s.lo, s.amp, s.peakX, Math.max(10, (s.peakX - s.s) * 1.4), 2.5, Math.max(10, (s.e - s.peakX) * 1.4), 2.5],
    bounds: (s) => [
      [s.lo - 0.3 * s.amp, 0.2 * s.amp, s.x0, 3, 1.2, 3, 1.2],
      [s.lo + 0.6 * s.amp, 2 * s.amp, s.x1, s.x1 - s.x0 + 30, 8, s.x1 - s.x0 + 30, 8],
    ],
  },
};

function stats(y, yhat, k) {
  const n = y.length;
  let rss = 0, ssTot = 0, mae = 0;
  const mean = y.reduce((s, v) => s + v, 0) / n;
  for (let i = 0; i < n; i++) {
    const r = y[i] - yhat[i];
    rss += r * r; mae += Math.abs(r); ssTot += (y[i] - mean) ** 2;
  }
  const rmse = Math.sqrt(rss / n);
  const aic = n * Math.log(Math.max(rss, 1e-30) / n) + 2 * k;
  const aicc = n - k - 1 > 0 ? aic + (2 * k * (k + 1)) / (n - k - 1) : Infinity;
  return { n, k: +k.toFixed(2), rss, rmse, mae: mae / n, r2: 1 - rss / ssTot, aic, aicc, bic: n * Math.log(Math.max(rss, 1e-30) / n) + Math.log(n) * k };
}
export { stats as fitStats };

export function gridOf(x) {
  const g = [];
  for (let d = Math.floor(x[0]); d <= Math.ceil(x[x.length - 1]); d++) g.push(d);
  return g;
}

/** Estimate table for a parametric fit: standard errors and 95% intervals. */
export function errors(id, params, x, y, lower, upper) {
  const se = parameterErrors(curves[id], x, y, params, lower, upper);
  const t = t975(x.length - params.length);
  return { se, ci: params.map((v, i) => (se[i] == null ? null : [v - t * se[i], v + t * se[i]])) };
}

/** Evaluate a parametric model by hand (used by the parameter sliders). */
export function evaluate(id, params, x, y) {
  const f = curves[id];
  const grid = gridOf(x);
  const yhat = x.map((t) => f(t, params));
  return { id, params, gridX: grid, gridY: grid.map((t) => f(t, params)), fitted: yhat, converged: true, ...stats(y, yhat, params.length) };
}

function fitParametric(id, x, y, p0) {
  const spec = PARAMETRIC[id];
  const s = seeds(x, y);
  const [lower, upper] = spec.bounds(s);
  const start = (p0 || spec.init(s)).map((v, i) => Math.min(upper[i], Math.max(lower[i], v)));
  const fit = levenbergMarquardt(curves[id], x, y, start, { lower, upper, maxIter: 300 });
  return { ...evaluate(id, fit.params, x, y), ...errors(id, fit.params, x, y, lower, upper), converged: fit.converged, lower, upper };
}

function zhang(x, y) {
  // piecewise logistic (Zhang et al. 2003): independent spring and autumn halves joined at the peak
  const s = seeds(x, y);
  const left = x.map((t, i) => [t, y[i]]).filter(([t]) => t <= s.peakX);
  const right = x.map((t, i) => [t, y[i]]).filter(([t]) => t >= s.peakX);
  if (left.length < 5 || right.length < 5) return null;
  const f1 = levenbergMarquardt(curves.single, left.map((d) => d[0]), left.map((d) => d[1]), [s.lo, s.amp, 0.12, s.s],
    { lower: [s.lo - 0.3 * s.amp, 0.1 * s.amp, 0.005, s.x0 - 40], upper: [s.lo + 0.6 * s.amp, 2 * s.amp, 1.5, s.peakX + 10] });
  const f2 = levenbergMarquardt(curves.single, right.map((d) => d[0]), right.map((d) => d[1]), [s.lo, s.amp, -0.12, s.e],
    { lower: [s.lo - 0.3 * s.amp, 0.1 * s.amp, -1.5, s.peakX - 10], upper: [s.lo + 0.6 * s.amp, 2 * s.amp, -0.005, s.x1 + 40] });
  // join the halves where they meet near the peak, so the curve has no step there
  let join = s.peakX, gap = Infinity;
  for (let t = s.peakX - 25; t <= s.peakX + 25; t += 0.5) {
    const d = Math.abs(curves.single(t, f1.params) - curves.single(t, f2.params));
    if (d < gap) { gap = d; join = t; }
  }
  const f = (t) => (t <= join ? curves.single(t, f1.params) : curves.single(t, f2.params));
  const grid = gridOf(x);
  const yhat = x.map(f);
  return { params: [...f1.params, ...f2.params, join], gridX: grid, gridY: grid.map(f), fitted: yhat, converged: f1.converged && f2.converged, ...stats(y, yhat, 9) };
}

function sg(x, y) {
  const pts = x.map((t, i) => ({ t, v: y[i] }));
  const g = dailyGrid(pts, 60);
  const w = Math.max(15, Math.min(61, Math.round(g.t.length / 6) | 1));
  const sm = savgol(g.y, w, 2);
  const at = (t) => sm[Math.max(0, Math.min(g.t.length - 1, Math.round(t - g.t[0])))];
  const yhat = x.map(at);
  const ok = yhat.map(Number.isFinite);
  const edf = Math.max(3, g.t.length / (w / 3));
  const yy = y.filter((_, i) => ok[i]);
  return { params: [w, 2], gridX: g.t, gridY: sm, fitted: yhat.map((v, i) => (ok[i] ? v : y[i])), converged: true, ...stats(yy, yhat.filter((_, i) => ok[i]), Math.min(edf, yy.length - 2)) };
}

// --- penalised B-spline (Eilers & Marx), smoothing chosen by GCV --------------
function bspl(t, k, j, d) {
  if (d === 0) return (t >= k[j] && t < k[j + 1]) || (t === k[k.length - 1] && j === k.length - 2) ? 1 : 0;
  const a = k[j + d] - k[j] ? ((t - k[j]) / (k[j + d] - k[j])) * bspl(t, k, j, d - 1) : 0;
  const b = k[j + d + 1] - k[j + 1] ? ((k[j + d + 1] - t) / (k[j + d + 1] - k[j + 1])) * bspl(t, k, j + 1, d - 1) : 0;
  return a + b;
}

export function pspline(x, y) {
  const n = x.length;
  const xl = x[0] - 1e-6;
  const xr = x[n - 1] + 1e-6;
  const nseg = Math.max(4, Math.min(30, Math.floor(n / 4)));
  const dx = (xr - xl) / nseg;
  const knots = [];
  for (let i = -3; i <= nseg + 3; i++) knots.push(xl + i * dx);
  const nb = nseg + 3;
  const row = (t) => Array.from({ length: nb }, (_, j) => bspl(t, knots, j, 3));
  const B = x.map(row);
  const BtB = Array.from({ length: nb }, (_, a) => Array.from({ length: nb }, (_, b) => B.reduce((s, r) => s + r[a] * r[b], 0)));
  const Bty = Array.from({ length: nb }, (_, a) => B.reduce((s, r, i) => s + r[a] * y[i], 0));
  const P = Array.from({ length: nb }, () => new Array(nb).fill(0));
  for (let i = 0; i < nb - 2; i++) {
    const d = [1, -2, 1];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) P[i + a][i + b] += d[a] * d[b];
  }
  let best = null;
  for (let e = -2; e <= 6; e += 0.25) {
    const lam = 10 ** e;
    const A = BtB.map((r, i) => r.map((v, j) => v + lam * P[i][j]));
    const coef = solve(A, Bty);
    if (!coef) continue;
    const yhat = B.map((r) => r.reduce((s, v, j) => s + v * coef[j], 0));
    let edf = 0;
    for (let j = 0; j < nb; j++) {
      const col = solve(A, BtB.map((r) => r[j]));
      if (col) edf += col[j];
    }
    const rss = y.reduce((s, v, i) => s + (v - yhat[i]) ** 2, 0);
    const gcv = (n * rss) / Math.max(1e-12, (n - edf) ** 2);
    if (!best || gcv < best.gcv) best = { gcv, coef, yhat, edf, lam };
  }
  if (!best) return null;
  const grid = gridOf(x);
  const gridY = grid.map((t) => row(Math.min(xr, Math.max(xl, t))).reduce((s, v, j) => s + v * best.coef[j], 0));
  return { params: [best.lam, best.edf], gridX: grid, gridY, fitted: best.yhat, converged: true, ...stats(y, best.yhat, best.edf), lambda: best.lam };
}

export const MODELS = [
  { id: 'beck', name: 'Double logistic', ref: 'Beck et al. 2006', note: 'One rise and one fall per season.' },
  { id: 'elmore', name: 'Double logistic with greendown', ref: 'Elmore et al. 2012', note: 'Adds a summer decline between peak and senescence.' },
  { id: 'zhang', name: 'Piecewise logistic', ref: 'Zhang et al. 2003', note: 'Separate logistic curves for green-up and senescence.' },
  { id: 'gauss', name: 'Asymmetric Gaussian', ref: 'Jönsson & Eklundh 2002', note: 'TIMESAT-style local function with skewed sides.' },
  { id: 'single', name: 'Single logistic', ref: 'Richardson et al. 2006', note: 'One transition only: a spring-only or autumn-only record.' },
  { id: 'gam', name: 'Penalised spline (GAM)', ref: 'Eilers & Marx 1996; Wood 2017', note: 'No fixed shape; smoothness chosen by GCV.' },
  { id: 'sg', name: 'Savitzky–Golay', ref: 'Chen et al. 2004', note: 'Moving polynomial filter on a daily grid.' },
];

export function fitModel(id, x, y, p0) {
  if (x.length < 8) return null;
  try {
    let r;
    if (PARAMETRIC[id]) r = fitParametric(id, x, y, p0);
    else if (id === 'zhang') r = zhang(x, y);
    else if (id === 'gam') r = pspline(x, y);
    else if (id === 'sg') r = sg(x, y);
    if (!r || !r.gridY.some(Number.isFinite)) return null;
    return { id, ...r };
  } catch {
    return null;
  }
}
