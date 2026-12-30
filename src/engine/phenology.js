// Phenological transition dates from a fitted seasonal curve on a daily grid.

import { refit } from './models.js';
import { mulberry32, quantile } from './linalg.js';

function crossing(x, y, from, to, target) {
  const step = from < to ? 1 : -1;
  for (let i = from; i !== to; i += step) {
    const a = y[i];
    const b = y[i + step];
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    if ((a - target) * (b - target) <= 0 && a !== b) return x[i] + ((target - a) / (b - a)) * (x[i + step] - x[i]);
    if (a === target) return x[i];
  }
  return null;
}

function derivative(y) {
  const d = new Array(y.length).fill(NaN);
  for (let i = 1; i < y.length - 1; i++) d[i] = (y[i + 1] - y[i - 1]) / 2;
  d[0] = y[1] - y[0];
  d[y.length - 1] = y[y.length - 1] - y[y.length - 2];
  return d;
}

function argExtreme(arr, lo, hi, sign) {
  let best = -1;
  for (let i = lo; i <= hi; i++) {
    if (!Number.isFinite(arr[i])) continue;
    if (best < 0 || sign * arr[i] > sign * arr[best]) best = i;
  }
  return best;
}

function localExtrema(arr, lo, hi, sign) {
  const out = [];
  for (let i = Math.max(lo, 1); i <= Math.min(hi, arr.length - 2); i++) {
    if (sign * arr[i] > sign * arr[i - 1] && sign * arr[i] >= sign * arr[i + 1]) out.push(i);
  }
  return out;
}

/**
 * method: 'threshold' (fraction of amplitude, separate spring/autumn bases),
 *         'derivative' (steepest rise/fall) or 'curvature' (Zhang et al. 2003).
 */
export function phenometrics(gridX, gridY, { method = 'threshold', threshold = 0.5 } = {}) {
  const n = gridY.length;
  if (n < 10) return null;
  let ip = 0;
  for (let i = 0; i < n; i++) if (Number.isFinite(gridY[i]) && (!Number.isFinite(gridY[ip]) || gridY[i] > gridY[ip])) ip = i;
  const peak = gridY[ip];
  let baseS = Infinity;
  let baseA = Infinity;
  for (let i = 0; i <= ip; i++) if (gridY[i] < baseS) baseS = gridY[i];
  for (let i = ip; i < n; i++) if (gridY[i] < baseA) baseA = gridY[i];
  const amp = peak - Math.min(baseS, baseA);
  // a flat-topped curve has no single highest day: take the middle of the top 1%
  let pa = ip, pb = ip;
  while (pa > 0 && gridY[pa - 1] >= peak - 0.01 * amp) pa--;
  while (pb < n - 1 && gridY[pb + 1] >= peak - 0.01 * amp) pb++;
  // a side of the season counts only when the curve comes well down on it; otherwise the record
  // starts after green-up or ends before senescence and there is no date to report
  const hasSpring = peak - baseS >= 0.3 * amp;
  const hasAutumn = peak - baseA >= 0.3 * amp;
  const d1 = derivative(gridY);
  // still at its top where the record starts or ends: the day of the peak is not known
  const out = { pos: pa === 0 || pb === n - 1 ? null : (gridX[pa] + gridX[pb]) / 2, peak, baseSpring: baseS, baseAutumn: baseA, amplitude: amp };

  const iRise = argExtreme(d1, 0, ip, 1);
  const iFall = argExtreme(d1, ip, n - 1, -1);
  out.greenupRate = iRise >= 0 ? d1[iRise] : null;
  out.senescenceRate = iFall >= 0 ? d1[iFall] : null;

  if (method === 'derivative') {
    out.sos = iRise > 0 ? gridX[iRise] : null;
    out.eos = iFall >= 0 && iFall < n - 1 ? gridX[iFall] : null;
  } else if (method === 'curvature') {
    const d2 = derivative(d1);
    const K = d2.map((v, i) => v / (1 + d1[i] ** 2) ** 1.5);
    const dK = derivative(K);
    // the flat ends of a fitted curve carry tiny ripples, and the last differences there are one-sided
    const strong = (idx, sign) => {
      const inner = idx.filter((i) => i > 3 && i < n - 4 && sign * dK[i] > 0);
      const top = Math.max(0, ...inner.map((i) => sign * dK[i]));
      return inner.filter((i) => sign * dK[i] > 0.05 * top);
    };
    // half way up or down separates the two bends; a season cut by the record can have only one of them
    const half = (from, to, level) => { const t = crossing(gridX, gridY, from, to, level); return t == null ? from : gridX.findIndex((x) => x >= t); };
    const up = half(0, ip, (baseS + peak) / 2);
    const down = half(n - 1, ip, (baseA + peak) / 2);
    const at = (idx) => (idx == null ? null : gridX[idx]);
    out.greenup = at(strong(localExtrema(dK, 1, up, 1), 1)[0]);
    out.maturity = at(strong(localExtrema(dK, up, ip, 1), 1).at(-1));
    out.senescence = at(strong(localExtrema(dK, ip, down, -1), -1)[0]);
    out.dormancy = at(strong(localExtrema(dK, down, n - 2, -1), -1).at(-1));
    out.sos = out.greenup;
    out.eos = out.dormancy ?? out.senescence;
  } else {
    const ts = baseS + threshold * (peak - baseS);
    const ta = baseA + threshold * (peak - baseA);
    out.sos = crossing(gridX, gridY, 0, ip, ts);
    out.eos = crossing(gridX, gridY, n - 1, ip, ta);
    out.thresholdValueSpring = ts;
    out.thresholdValueAutumn = ta;
  }
  if (!hasSpring) for (const k of ['sos', 'greenup', 'maturity']) if (k in out) out[k] = null;
  if (!hasAutumn) for (const k of ['eos', 'senescence', 'dormancy']) if (k in out) out[k] = null;
  // every standard amplitude level, as in PhenoCam transition-date products
  out.levels = {};
  for (const lv of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    out.levels[Math.round(lv * 100)] = {
      up: hasSpring ? crossing(gridX, gridY, 0, ip, baseS + lv * (peak - baseS)) : null,
      down: hasAutumn ? crossing(gridX, gridY, n - 1, ip, baseA + lv * (peak - baseA)) : null,
    };
  }
  out.los = out.sos != null && out.eos != null ? out.eos - out.sos : null;
  // integrated greenness above the spring base between SOS and EOS (a productivity proxy)
  if (out.sos != null && out.eos != null) {
    let auc = 0;
    for (let i = 0; i < n - 1; i++) {
      if (gridX[i] < out.sos || gridX[i + 1] > out.eos) continue;
      auc += ((gridY[i] - baseS + gridY[i + 1] - baseS) / 2) * (gridX[i + 1] - gridX[i]);
    }
    out.auc = auc;
  }
  out.sosCensored = out.sos == null;
  out.eosCensored = out.eos == null;
  return out;
}

/** Residual bootstrap for date uncertainty. */
export function bootstrap(modelId, x, y, fit, opts, iterations = 100, seed = 7) {
  const rand = mulberry32(seed);
  const res = y.map((v, i) => v - fit.fitted[i]).filter(Number.isFinite);
  if (res.length < 8) return null;
  const keys = ['sos', 'pos', 'eos', 'los', 'peak'];
  const draws = Object.fromEntries(keys.map((k) => [k, []]));
  for (let b = 0; b < iterations; b++) {
    const yb = fit.fitted.map((v) => v + res[Math.floor(rand() * res.length)]);
    const fb = refit(modelId, x, yb, fit);
    if (!fb) continue;
    const pm = phenometrics(fb.gridX, fb.gridY, opts);
    if (!pm) continue;
    for (const k of keys) if (Number.isFinite(pm[k])) draws[k].push(pm[k]);
  }
  const ci = {};
  for (const k of keys) {
    const s = draws[k].sort((a, b) => a - b);
    if (s.length >= iterations * 0.5) ci[k] = [quantile(s, 0.025), quantile(s, 0.975)];
  }
  return ci;
}
