// Time series handling: day numbers, daily aggregation, outlier screens,
// smoothing and season splitting. Time is a (fractional) day number since
// 1970-01-01 UTC so arithmetic stays simple and timezone-free.

import { quantile, median, solve } from './linalg.js';

const DAY = 86400000;

export const dayNumber = (d) => {
  if (typeof d === 'number') return d;
  if (typeof d === 'string') {
    const m = d.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) / DAY;
  }
  return d.getTime() / DAY;
};

export const dayToDate = (t) => new Date(Math.round(t * DAY));
export const dayToISO = (t) => dayToDate(Math.floor(t)).toISOString().slice(0, 10);
export const doy = (t) => {
  const d = dayToDate(t);
  return Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY) + 1;
};

/** Collapse many observations per day into one value per window. */
export function aggregate(points, { stat = 'p90', window = 1 } = {}) {
  const bins = new Map();
  for (const p of points) {
    if (!Number.isFinite(p.v)) continue;
    const day = Math.floor(p.t);
    const key = window > 1 ? day - (((day % window) + window) % window) : day;
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(p.v);
  }
  const out = [];
  for (const [key, vals] of [...bins.entries()].sort((a, b) => a[0] - b[0])) {
    const s = vals.toSorted((a, b) => a - b);
    const v = stat === 'mean' ? s.reduce((a, b) => a + b, 0) / s.length
      : stat === 'median' ? quantile(s, 0.5)
      : stat === 'p75' ? quantile(s, 0.75)
      : quantile(s, 0.9);
    out.push({ t: key + (window - 1) / 2, v, n: s.length });
  }
  return out;
}

/** Median of the two values before and the two after. The top of a short, steep peak is far from
 *  the rolling median but close to these, a stray value is far from both. */
function beside(points, i) {
  const near = [];
  for (let j = Math.max(0, i - 2); j <= Math.min(points.length - 1, i + 2); j++) if (j !== i && Math.abs(points[j].t - points[i].t) <= 10) near.push(points[j].v);
  return near.length ? median(near) : points[i].v;
}

/** Rolling-median (Hampel) screen. Returns a keep-mask aligned with points. */
export function hampel(points, { halfWindow = 10, k = 3 } = {}) {
  const keep = new Array(points.length).fill(true);
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < points.length; i++) {
    const t = points[i].t;
    while (points[lo].t < t - halfWindow) lo++;
    while (hi + 1 < points.length && points[hi + 1].t <= t + halfWindow) hi++;
    const win = [];
    for (let j = lo; j <= hi; j++) win.push(points[j].v);
    if (win.length < 5) continue;
    const med = median(win);
    const mad = 1.4826 * median(win.map((v) => Math.abs(v - med)));
    if (mad > 0 && Math.abs(points[i].v - med) > k * mad && Math.abs(points[i].v - beside(points, i)) > (k / 2) * mad) keep[i] = false;
  }
  return keep;
}

/** Rolling inter-quartile screen. */
export function iqrScreen(points, { halfWindow = 15, k = 1.5 } = {}) {
  const keep = new Array(points.length).fill(true);
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < points.length; i++) {
    const t = points[i].t;
    while (points[lo].t < t - halfWindow) lo++;
    while (hi + 1 < points.length && points[hi + 1].t <= t + halfWindow) hi++;
    const win = [];
    for (let j = lo; j <= hi; j++) win.push(points[j].v);
    if (win.length < 6) continue;
    win.sort((a, b) => a - b);
    const q1 = quantile(win, 0.25);
    const q3 = quantile(win, 0.75);
    const iqr = q3 - q1;
    if ((points[i].v < q1 - k * iqr || points[i].v > q3 + k * iqr) && Math.abs(points[i].v - beside(points, i)) > k * iqr) keep[i] = false;
  }
  return keep;
}

export function screen(points, method = 'mad') {
  if (method === 'none') return points.map(() => true);
  return method === 'iqr' ? iqrScreen(points) : hampel(points);
}

/** Linear interpolation onto a daily grid; gaps longer than maxGap stay NaN. */
export function dailyGrid(points, maxGap = 30) {
  if (!points.length) return { t: [], y: [] };
  const t0 = Math.floor(points[0].t);
  const t1 = Math.ceil(points[points.length - 1].t);
  const t = [];
  const y = [];
  let j = 0;
  for (let d = t0; d <= t1; d++) {
    while (j + 1 < points.length && points[j + 1].t <= d) j++;
    const a = points[j];
    const b = points[Math.min(j + 1, points.length - 1)];
    let v = NaN;
    if (a.t === d) v = a.v;
    else if (b.t === d) v = b.v;
    else if (a.t < d && b.t > d && b.t - a.t <= maxGap) v = a.v + ((b.v - a.v) * (d - a.t)) / (b.t - a.t);
    t.push(d);
    y.push(v);
  }
  return { t, y };
}

const sgCache = new Map();
function sgCoefficients(window, order) {
  const key = `${window}:${order}`;
  if (sgCache.has(key)) return sgCache.get(key);
  const half = (window - 1) / 2;
  const A = [];
  for (let i = -half; i <= half; i++) A.push(Array.from({ length: order + 1 }, (_, k) => i ** k));
  const ATA = Array.from({ length: order + 1 }, (_, a) =>
    Array.from({ length: order + 1 }, (_, b) => A.reduce((s, row) => s + row[a] * row[b], 0)));
  const e0 = new Array(order + 1).fill(0);
  e0[0] = 1;
  const c = solve(ATA, e0);
  const coeffs = A.map((row) => row.reduce((s, v, k) => s + v * c[k], 0));
  sgCache.set(key, coeffs);
  return coeffs;
}

/** Savitzky–Golay smoothing on a regular grid. NaN samples are skipped by
 *  falling back to a local weighted fit over the finite neighbours. */
export function savgol(y, window = 31, order = 2) {
  window = Math.max(order + 2 + ((order + 2) % 2 === 0 ? 1 : 0), window | 1);
  const half = (window - 1) / 2;
  const coeffs = sgCoefficients(window, order);
  const out = new Array(y.length).fill(NaN);
  for (let i = 0; i < y.length; i++) {
    if (!Number.isFinite(y[i])) continue;
    let s = 0;
    let complete = true;
    for (let k = -half; k <= half; k++) {
      const v = y[i + k];
      if (!Number.isFinite(v)) { complete = false; break; }
      s += coeffs[k + half] * v;
    }
    out[i] = complete ? s : localPoly(y, i, half, order);
  }
  return out;
}

function localPoly(y, i, half, order) {
  const xs = [];
  const ys = [];
  for (let k = -half; k <= half; k++) {
    const v = y[i + k];
    if (Number.isFinite(v)) { xs.push(k); ys.push(v); }
  }
  const o = Math.min(order, xs.length - 2);
  if (o < 0) return y[i];
  const ATA = Array.from({ length: o + 1 }, (_, a) => Array.from({ length: o + 1 }, (_, b) => xs.reduce((s, x) => s + x ** (a + b), 0)));
  const ATy = Array.from({ length: o + 1 }, (_, a) => xs.reduce((s, x, j) => s + x ** a * ys[j], 0));
  const c = solve(ATA, ATy);
  return c ? c[0] : y[i];
}

/** Tricube-weighted local linear regression (LOESS) with a span in days. */
export function loess(ts, ys, span = 30, at = ts) {
  return at.map((x0) => {
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < ts.length; i++) {
      const d = Math.abs(ts[i] - x0) / span;
      if (d >= 1 || !Number.isFinite(ys[i])) continue;
      const w = (1 - d ** 3) ** 3;
      sw += w; sx += w * ts[i]; sy += w * ys[i]; sxx += w * ts[i] * ts[i]; sxy += w * ts[i] * ys[i];
    }
    if (sw === 0) return NaN;
    const den = sw * sxx - sx * sx;
    if (Math.abs(den) < 1e-12) return sy / sw;
    const b = (sw * sxy - sx * sy) / den;
    const a = (sy - b * sx) / sw;
    return a + b * x0;
  });
}

/** True when a stretch starts low, peaks inside and comes back down, so both SOS and EOS can be read. */
function risesAndFalls(points) {
  const sm = loess(points.map((p) => p.t), points.map((p) => p.v), 25);
  const peak = Math.max(...sm), low = Math.min(...sm);
  const enough = peak - 0.3 * (peak - low);
  const i = sm.indexOf(peak);
  return i > 3 && i < sm.length - 4 && Math.min(...sm.slice(0, i)) < enough && Math.min(...sm.slice(i)) < enough;
}

/**
 * Split a series into growing seasons.
 * mode 'auto' cuts at prominent troughs (handles double cropping and
 * seasons that cross the new year); 'calendar' and 'start' use fixed dates.
 */
export function detectSeasons(points, { mode = 'auto', start = '01-01', minLength = 60 } = {}) {
  if (points.length < 8) return [];
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  if (mode !== 'auto') {
    const [mm, dd] = (mode === 'calendar' ? '01-01' : start).split('-').map(Number);
    const out = [];
    const y0 = dayToDate(t0).getUTCFullYear() - 1;
    const y1 = dayToDate(t1).getUTCFullYear() + 1;
    for (let y = y0; y <= y1; y++) {
      const a = Date.UTC(y, mm - 1, dd) / DAY;
      const b = Date.UTC(y + 1, mm - 1, dd) / DAY - 1;
      if (b < t0 || a > t1) continue;
      const inside = points.filter((p) => p.t >= a && p.t <= b);
      if (inside.length < 8) continue;
      const label = mm === 1 && dd === 1 ? String(y) : `${y}–${String(y + 1).slice(2)}`;
      out.push({ t0: a, t1: b, label, complete: risesAndFalls(inside) });
    }
    return out;
  }

  const grid = dailyGrid(points, 45);
  const half = 20;
  const smooth = savgol(grid.y, 2 * half + 1, 2);
  const finite = smooth.filter(Number.isFinite);
  const amp = Math.max(...finite) - Math.min(...finite);
  if (!(amp > 0)) return [];

  // A trough only splits the record when it is deeper than the smoothed line can wander by
  // chance: hazy or low-amplitude records would otherwise break into made-up seasons.
  // Weather lasts for days, so the residuals' own persistence widens that margin.
  const res = points.map((p) => p.v - smooth[Math.round(p.t) - grid.t[0]]);
  const sigma = 1.4826 * median(res.map(Math.abs)) || 0;
  let c0 = 0, c1 = 0;
  for (let i = 1; i < res.length; i++) {
    if (points[i].t - points[i - 1].t > 2 || !Number.isFinite(res[i] + res[i - 1])) continue;
    const u = Math.max(-3 * sigma, Math.min(3 * sigma, res[i - 1])), v = Math.max(-3 * sigma, Math.min(3 * sigma, res[i]));
    c0 += (u * u + v * v) / 2; c1 += u * v;
  }
  const rho = Math.min(0.8, Math.max(0, c0 ? c1 / c0 : 0));
  const perWindow = Math.max(3, (points.length / finite.length) * (2 * half + 1));
  const floor = 5.5 * sigma * Math.sqrt((2.25 / perWindow) * ((1 + rho) / (1 - rho)));

  const last = smooth.length - 1;
  const minima = [];
  for (let i = 1; i < last; i++) {
    const v = smooth[i];
    if (!Number.isFinite(v)) continue;
    let isMin = true;
    for (let k = Math.max(0, i - half); k <= Math.min(last, i + half); k++) {
      if (Number.isFinite(smooth[k]) && (smooth[k] < v || (smooth[k] === v && k < i))) { isMin = false; break; }
    }
    if (isMin) minima.push(i);
  }
  const range = (a, b, sign) => { let m = -Infinity; for (let i = a; i <= b; i++) if (sign * smooth[i] > m) m = sign * smooth[i]; return sign * m; };

  // Within one stretch, drop the shallowest trough again and again until every trough left has a
  // real peak on both sides. A stretch still longer than 15 months is judged by its own amplitude
  // (one very green year hides the others), and at last cut at its yearly low.
  const split = (a, b) => {
    const gate = Math.max(0.2 * (range(a, b, 1) - range(a, b, -1)), floor);
    const cuts = minima.filter((i) => i > a && i < b);
    while (cuts.length) {
      let worst = -1, low = Infinity;
      cuts.forEach((c, k) => {
        const l = k ? cuts[k - 1] : a, r = k < cuts.length - 1 ? cuts[k + 1] : b;
        let depth = Math.min(range(l, c, 1), range(c, r, 1)) - smooth[c];
        if (c - l < (l === 0 ? minLength / 2 : minLength) || r - c < (r === last ? minLength / 2 : minLength)) depth = Math.min(depth, gate * 0.99);
        if (depth < low) { low = depth; worst = k; }
      });
      if (low >= gate) break;
      cuts.splice(worst, 1);
    }
    const LONG = 460;
    if (!cuts.length && b - a > LONG) {
      let c = -1;
      for (let i = a + 240; i <= Math.min(b - 120, a + LONG); i++) if (Number.isFinite(smooth[i]) && (c < 0 || smooth[i] < smooth[c])) c = i;
      if (c > 0) cuts.push(c);
    }
    if (!cuts.length) return [];
    const edges = [a, ...cuts, b];
    return edges.slice(1).flatMap((e, k) => [...(e - edges[k] > LONG ? split(edges[k], e) : []), ...(k < cuts.length ? [e] : [])]);
  };
  const cuts = [0, ...split(0, last), last];

  const seasons = [];
  for (let s = 0; s < cuts.length - 1; s++) {
    const a = grid.t[cuts[s]];
    const b = grid.t[cuts[s + 1]];
    const seg = smooth.slice(cuts[s], cuts[s + 1] + 1);
    const vals = seg.filter(Number.isFinite);
    if (vals.length < 20) continue;
    const peak = Math.max(...vals), low = Math.min(...vals);
    if (peak - low < 0.15 * amp) continue;
    const peakIdx = seg.indexOf(peak);
    const complete = vals[0] < peak - 0.3 * (peak - low) && vals[vals.length - 1] < peak - 0.3 * (peak - low) && peakIdx > 5 && peakIdx < seg.length - 5;
    // name the season after the year or years its green part falls in
    const green = seg.map((v, i) => (v >= low + 0.3 * (peak - low) ? i : -1)).filter((i) => i >= 0);
    const yp = dayToDate(a + peakIdx).getUTCFullYear();
    const ya = Math.max(yp - 1, dayToDate(a + green[0]).getUTCFullYear());
    const yb = Math.min(ya + 1, dayToDate(a + green[green.length - 1]).getUTCFullYear());
    const mon = dayToDate(a + peakIdx).toLocaleString('en', { month: 'short', timeZone: 'UTC' });
    seasons.push({ t0: a, t1: b, label: ya === yb ? `${ya}, peak ${mon}` : `${ya}–${String(yb).slice(2)}, peak ${mon}`, complete });
  }
  return seasons;
}

export function inSeason(points, season) {
  return points.filter((p) => p.t >= season.t0 && p.t <= season.t1);
}
