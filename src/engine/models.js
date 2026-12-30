// Seasonal curve models. Every fitter takes season-relative days x and values
// y, and returns a curve evaluated on a daily grid plus goodness-of-fit stats.
// Parametric models also expose their parameter names and bounds so the
// Studio can let people move them by hand and refit from there.

import { levenbergMarquardt, eigenSymmetric, quantile, parameterErrors, t975 } from './linalg.js';
import { savgol, dailyGrid, loess } from './series.js';

const sig = (z) => 1 / (1 + Math.exp(-Math.max(-60, Math.min(60, z))));

export function seeds(x, y) {
  const sorted = y.toSorted((a, b) => a - b);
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

// Steepest rates allowed, per day. 10 to 90% of a rise takes 4.4 / rate days, so a canopy cannot
// green up in under about nine days: that stops noise being fitted as a step. A harvest can be faster.
const RISE = 0.5, FALL = 1;

// Parametric models: names, initial values and bounds from the data.
export const PARAMETRIC = {
  single: {
    names: ['Base', 'Amplitude', 'Rate k', 'Midpoint'],
    units: ['', '', 'd⁻¹', 'day'],
    init: (s) => [s.lo, s.amp, s.rising >= 0 ? 0.1 : -0.1, s.rising >= 0 ? s.s : s.e],
    bounds: (s) => [
      [s.lo - 0.4 * s.amp, 0.05 * s.amp, -FALL, s.x0 - 60],
      [s.lo + 0.6 * s.amp, 2.5 * s.amp, RISE, s.x1 + 60],
    ],
  },
  beck: {
    names: ['Minimum', 'Maximum', 'Spring rate', 'Spring midpoint', 'Autumn rate', 'Autumn midpoint'],
    units: ['', '', 'd⁻¹', 'day', 'd⁻¹', 'day'],
    init: (s) => [s.lo, s.hi, 0.12, s.s, 0.12, s.e],
    bounds: (s) => [
      [s.lo - 0.3 * s.amp, s.lo, 0.005, s.x0 - 40, 0.005, s.peakX - 20],
      [s.lo + 0.6 * s.amp, s.hi + 0.4 * s.amp, RISE, s.peakX + 20, FALL, s.x1 + 40],
    ],
  },
  elmore: {
    names: ['Base', 'Amplitude', 'Spring midpoint', 'Spring width', 'Autumn midpoint', 'Autumn width', 'Greendown slope'],
    units: ['', '', 'day', 'd', 'day', 'd', 'd⁻¹'],
    init: (s) => [s.lo, s.amp, s.s, 8, s.e, 8, 0],
    bounds: (s) => {
      const L = Math.max(30, s.x1 - s.x0);
      return [
        [s.lo - 0.3 * s.amp, 0.2 * s.amp, s.x0 - 40, 1 / RISE, s.peakX - 20, 1 / FALL, -0.5 * s.amp / L],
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

const START_RATES = [1, 0.35, 2.5];
/** The model's own first guess, plus a slower and a faster one, so a poor start does not decide the fit. */
function starts(id, init) {
  const scale = { single: [[2, 1]], beck: [[2, 1], [4, 1]], elmore: [[3, -1], [5, -1]], gauss: [] }[id];
  if (!scale.length) return [init];
  return START_RATES.map((k) => init.map((v, i) => { const e = scale.find(([j]) => j === i); return e ? v * k ** e[1] : v; }));
}

function fitParametric(id, x, y, p0) {
  const spec = PARAMETRIC[id];
  const s = seeds(x, y);
  const [lower, upper] = spec.bounds(s);
  let fit = null;
  for (const p of p0 ? [p0] : starts(id, spec.init(s))) {
    const f = levenbergMarquardt(curves[id], x, y, p, { lower, upper, maxIter: 200 });
    if (!fit || f.rss < fit.rss) fit = f;
  }
  return { ...evaluate(id, fit.params, x, y), ...errors(id, fit.params, x, y, lower, upper), converged: fit.converged, lower, upper };
}

function zhang(x, y, p0) {
  // piecewise logistic (Zhang et al. 2003): independent spring and autumn halves joined at the peak
  const s = seeds(x, y);
  const cut = p0 ? p0[9] : s.peakX;
  const pick = (keep) => { const xs = [], ys = []; x.forEach((t, i) => { if (keep(t)) { xs.push(t); ys.push(y[i]); } }); return [xs, ys]; };
  const [lx, ly] = pick((t) => t <= cut);
  const [rx, ry] = pick((t) => t >= cut);
  if (lx.length < 5 || rx.length < 5) return null;
  const f1 = levenbergMarquardt(curves.single, lx, ly, p0 ? p0.slice(0, 4) : [s.lo, s.amp, 0.12, s.s],
    { lower: [s.lo - 0.3 * s.amp, 0.1 * s.amp, 0.005, s.x0 - 40], upper: [s.lo + 0.6 * s.amp, 2 * s.amp, RISE, cut + 10] });
  const f2 = levenbergMarquardt(curves.single, rx, ry, p0 ? p0.slice(4, 8) : [s.lo, s.amp, -0.12, s.e],
    { lower: [s.lo - 0.3 * s.amp, 0.1 * s.amp, -FALL, cut - 10], upper: [s.lo + 0.6 * s.amp, 2 * s.amp, -0.005, s.x1 + 40] });
  // join the halves where they meet near the peak, so the curve has no step there
  let join = cut, gap = Infinity;
  for (let t = cut - 25; t <= cut + 25; t += 0.5) {
    const d = Math.abs(curves.single(t, f1.params) - curves.single(t, f2.params));
    if (d < gap) { gap = d; join = t; }
  }
  const f = (t) => (t <= join ? curves.single(t, f1.params) : curves.single(t, f2.params));
  const grid = gridOf(x);
  const yhat = x.map(f);
  return { params: [...f1.params, ...f2.params, join, cut], gridX: grid, gridY: grid.map(f), fitted: yhat, converged: f1.converged && f2.converged, ...stats(y, yhat, 9) };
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
/** The four cubic B-splines that are non-zero at t, on equal knots: [first index, values]. */
function basisAt(t, xl, dx, nseg) {
  const u = Math.min(nseg - 1e-9, Math.max(0, (t - xl) / dx));
  const j = Math.floor(u), z = u - j;
  return [j, [(1 - z) ** 3 / 6, (3 * z ** 3 - 6 * z ** 2 + 4) / 6, (-3 * z ** 3 + 3 * z ** 2 + 3 * z + 1) / 6, z ** 3 / 6]];
}

/**
 * Everything about the spline that depends only on the days. Writing BᵀB = LLᵀ and
 * L⁻¹PL⁻ᵀ = U diag(s) Uᵀ turns every smoothing level into a rescaling by 1 / (1 + λs), so
 * the GCV search and each bootstrap refit cost almost nothing.
 */
function splineBasis(x) {
  const n = x.length;
  const xl = x[0] - 1e-6, xr = x[n - 1] + 1e-6;
  const nseg = Math.max(4, Math.min(30, Math.floor(n / 4)));
  const dx = (xr - xl) / nseg;
  const nb = nseg + 3;
  const rows = x.map((t) => basisAt(t, xl, dx, nseg));
  const G = Array.from({ length: nb }, () => new Float64Array(nb));
  for (const [j, v] of rows) for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) G[j + a][j + b] += v[a] * v[b];
  let tr = 0;
  for (let i = 0; i < nb; i++) tr += G[i][i];
  for (let i = 0; i < nb; i++) G[i][i] += (1e-7 * tr) / nb; // days without data leave empty columns
  const P = Array.from({ length: nb }, () => new Float64Array(nb));
  for (let i = 0; i < nb - 2; i++) {
    const d = [1, -2, 1];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) P[i + a][i + b] += d[a] * d[b];
  }
  const L = Array.from({ length: nb }, () => new Float64Array(nb));
  for (let i = 0; i < nb; i++) for (let j = 0; j <= i; j++) {
    let v = G[i][j];
    for (let k = 0; k < j; k++) v -= L[i][k] * L[j][k];
    L[i][j] = i === j ? Math.sqrt(Math.max(v, 1e-300)) : v / L[j][j];
  }
  const Li = Array.from({ length: nb }, () => new Float64Array(nb)); // L⁻¹
  for (let c = 0; c < nb; c++) for (let i = c; i < nb; i++) {
    let v = i === c ? 1 : 0;
    for (let k = c; k < i; k++) v -= L[i][k] * Li[k][c];
    Li[i][c] = v / L[i][i];
  }
  const LP = Li.map((r) => { const o = new Float64Array(nb); for (let j = 0; j < nb; j++) { let v = 0; for (let k = 0; k < nb; k++) v += r[k] * P[k][j]; o[j] = v; } return o; });
  const S = LP.map((r) => Li.map((q) => { let v = 0; for (let k = 0; k < nb; k++) v += r[k] * q[k]; return v; }));
  const { values, vectors: U } = eigenSymmetric(S);
  // columns of L⁻ᵀU: coefficients of each spline mode
  const T = Array.from({ length: nb }, (_, i) => { const o = new Float64Array(nb); for (let m = 0; m < nb; m++) { let v = 0; for (let k = i; k < nb; k++) v += Li[k][i] * U[k][m]; o[m] = v; } return o; });
  const modes = ([j, v]) => { const o = new Float64Array(nb); for (let m = 0; m < nb; m++) o[m] = v[0] * T[j][m] + v[1] * T[j + 1][m] + v[2] * T[j + 2][m] + v[3] * T[j + 3][m]; return o; };
  const grid = gridOf(x);
  return { n, nb, s: values.map((v) => Math.max(0, v)), Q: rows.map(modes), grid, QG: grid.map((t) => modes(basisAt(t, xl, dx, nseg))) };
}

let lastBasis = { x: null, basis: null };

export function pspline(x, y) {
  if (lastBasis.x !== x) lastBasis = { x, basis: splineBasis(x) };
  const { n, nb, s, Q, grid, QG } = lastBasis.basis;
  const z = new Float64Array(nb);
  for (let i = 0; i < n; i++) for (let m = 0; m < nb; m++) z[m] += Q[i][m] * y[i];
  const fitAt = (rows, d) => rows.map((q) => { let v = 0; for (let m = 0; m < nb; m++) v += q[m] * d[m] * z[m]; return v; });
  let best = null;
  for (let e = -2; e <= 6; e += 0.25) {
    const lam = 10 ** e;
    const d = s.map((v) => 1 / (1 + lam * v));
    const edf = d.reduce((a, v) => a + v, 0);
    const yhat = fitAt(Q, d);
    const rss = y.reduce((a, v, i) => a + (v - yhat[i]) ** 2, 0);
    // edf counted 1.4 times, as mgcv advises, because neighbouring days are not independent
    const gcv = n > 1.4 * edf ? (n * rss) / (n - 1.4 * edf) ** 2 : Infinity;
    if (!best || gcv < best.gcv) best = { gcv, d, yhat, edf, lam };
  }
  if (!Number.isFinite(best.gcv)) return null;
  return { params: [best.lam, best.edf], gridX: grid, gridY: fitAt(QG, best.d), fitted: best.yhat, converged: true, ...stats(y, best.yhat, best.edf), lambda: best.lam };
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
    else if (id === 'zhang') r = zhang(x, y, p0);
    else if (id === 'gam') r = pspline(x, y);
    else if (id === 'sg') r = sg(x, y);
    if (!r || !r.gridY.some(Number.isFinite)) return null;
    return { id, ...r };
  } catch {
    return null;
  }
}

/** Curve on the daily grid for new values on the same days, starting from a finished fit. */
export function refit(id, x, y, fit) {
  const spec = PARAMETRIC[id];
  if (!spec) return fitModel(id, x, y, id === 'zhang' ? fit.params : undefined);
  const f = levenbergMarquardt(curves[id], x, y, fit.params, { lower: fit.lower, upper: fit.upper, maxIter: 25, tol: 1e-5 });
  return { gridX: fit.gridX, gridY: fit.gridX.map((t) => curves[id](t, f.params)) };
}

const SHAPES = ['beck', 'gauss', 'elmore', 'zhang'];
/**
 * The curve to use for a season. Among the seasonal shapes, the simplest one within 2 AICc of the
 * lowest. The spline follows any wiggle, so it is used only where it fits clearly better; the single
 * logistic has no autumn, so only for a season that is cut short.
 */
export function chooseModel(fits, complete = true) {
  const ok = Object.values(fits).filter((f) => Number.isFinite(f.aicc));
  const shapes = ok.filter((f) => SHAPES.includes(f.id) || (f.id === 'single' && !complete));
  const low = Math.min(...shapes.map((f) => f.aicc));
  const shape = shapes.filter((f) => f.aicc <= low + 2).sort((a, b) => a.k - b.k || a.aicc - b.aicc)[0];
  const gam = ok.find((f) => f.id === 'gam');
  if (gam && (!shape || (gam.aicc < shape.aicc - 10 && gam.r2 > shape.r2 + 0.05))) return 'gam';
  return (shape || ok.sort((a, b) => a.aicc - b.aicc)[0])?.id;
}
