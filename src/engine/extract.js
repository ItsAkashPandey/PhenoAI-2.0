// Turns raw per-image channel means into the analysis table: colour indices,
// reference-panel calibration, paired IR / NDVI values and daily summaries.

import { quantile } from './linalg.js';
import { pairCaptures } from './nomenclature.js';

export const INDEX_DEFS = {
  gcc: { name: 'GCC', long: 'Green chromatic coordinate', formula: 'G / (R + G + B)' },
  rcc: { name: 'RCC', long: 'Red chromatic coordinate', formula: 'R / (R + G + B)' },
  bcc: { name: 'BCC', long: 'Blue chromatic coordinate', formula: 'B / (R + G + B)' },
  exg: { name: 'ExG', long: 'Excess green', formula: '2g − r − b' },
  grvi: { name: 'GRVI', long: 'Green–red vegetation index', formula: '(G − R) / (G + R)' },
  vci: { name: 'VCI', long: 'Vegetation contrast index', formula: 'G / (R + B)' },
  rgbvi: { name: 'RGBVI', long: 'Red green blue vegetation index', formula: '(G² − B·R) / (G² + B·R)' },
  ndvi_cam: { name: 'Camera NDVI', long: 'NDVI from paired RGB + IR frames', formula: '(NIR − R) / (NIR + R)' },
  ndvi_img: { name: 'NDVI image', long: 'Mean of the camera’s NDVI frame', formula: 'decoded from its colour bar' },
};

function indices(r, g, b) {
  const s = r + g + b;
  if (!(s > 0)) return null;
  const gcc = g / s, rcc = r / s, bcc = b / s;
  return { gcc, rcc, bcc, exg: 2 * gcc - rcc - bcc, grvi: (g - r) / (g + r || 1), vci: g / (r + b || 1), rgbvi: (g * g - b * r) / (g * g + b * r || 1) };
}

const median = (list) => quantile(list.sort((a, b) => a - b), 0.5);

/** Median of `y` within `half` days of each day, over the points in `use`. Wider where data are thin. */
function runningMedian(t, y, use, half) {
  const at = use.map((i) => t[i]);
  const byDay = new Map();
  const around = (x) => {
    for (const h of [half, 2 * half, 4 * half]) {
      const near = [];
      for (let k = lowerBound(at, x - h); k < at.length && at[k] <= x + h; k++) near.push(y[use[k]]);
      if (near.length >= 8) return median(near);
    }
    return NaN;
  };
  return t.map((x) => {
    const day = Math.floor(x);
    if (!byDay.has(day)) byDay.set(day, around(day + 0.5));
    return byDay.get(day);
  });
}
function lowerBound(list, x) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m] < x) lo = m + 1; else hi = m; }
  return lo;
}

/**
 * Frames whose colour jumps away from the days around them: sensor faults, haze, wrong white
 * balance. Leaves change over days, so a frame with a red or blue share far outside its
 * three-week neighbourhood says something about the camera or the light, not the plants.
 * colours: [{t, r, g, b}] in time order. Resolves to one boolean per entry.
 */
export function oddColours(colours, { k = 3.5, half = 10, floor = 0.006 } = {}) {
  const t = colours.map((c) => c.t);
  const shares = ['r', 'b'].map((ch) => colours.map((c) => c[ch] / (c.r + c.g + c.b)));
  const odd = colours.map((_, i) => !shares.every((s) => Number.isFinite(s[i])));
  for (let pass = 0; pass < 2; pass++) {
    const use = t.flatMap((_, i) => (odd[i] ? [] : [i]));
    const bad = new Set();
    for (const s of shares) {
      const mid = runningMedian(t, s, use, half);
      const off = s.map((v, i) => Math.abs(v - mid[i]));
      const spread = runningMedian(t, off, use, half);
      off.forEach((d, i) => { if (d > k * Math.max(floor, 1.4826 * spread[i])) bad.add(i); });
    }
    if (!bad.size) break;
    for (const i of bad) odd[i] = true;
  }
  return odd;
}

/**
 * Which frames can be calibrated with the white panel. A panel in full sun is saturated and
 * has lost its colour; one in shade while the plants are in sun (or the reverse) sees another
 * light than they do, which shows as an unusual panel to plant brightness ratio.
 */
export function panelUsable(rows) {
  const lit = rows.map((r) => r.panelClip < 0.02 && Math.min(r.panelR, r.panelG, r.panelB) > 60 && Math.max(r.panelR, r.panelG, r.panelB) < 245);
  const ratio = rows.map((r) => Math.log((r.panelR + r.panelG + r.panelB) / (r.R + r.G + r.B)));
  const known = ratio.filter((v, i) => lit[i] && !rows[i].odd && Number.isFinite(v));
  const mid = known.length ? median(known) : NaN;
  return rows.map((_, i) => lit[i] && Math.abs(ratio[i] - mid) < 0.35);
}

/**
 * items: [{id, name, camera, type, time, flags, excluded}]
 * measured: {roiId: [{id, r, g, b, n, clip, ndvi}]}
 * rois: [{id, name, kind: 'vegetation' | 'panel'}]
 * Rows whose colour does not fit the days around them are marked, not dropped: `odd` for the
 * colours as recorded, `oddCal` after calibration.
 */
export function buildTable(items, measured, rois) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const panel = rois.find((r) => r.kind === 'panel');
  const panelRows = panel ? new Map((measured[panel.id] || []).map((m) => [m.id, m])) : null;
  const captures = pairCaptures(items.filter((i) => !i.excluded));
  const rows = [];
  for (const roi of rois.filter((r) => r.kind !== 'panel')) {
    const mine = [];
    const m = new Map((measured[roi.id] || []).map((x) => [x.id, x]));
    for (const cap of captures) {
      const anchor = cap.RGB || cap.Color || cap.IR || cap.NDVI;
      const it = byId.get(anchor.id);
      const row = { roi: roi.name, roiId: roi.id, time: cap.time, file: it.name, camera: it.camera, flags: (it.flags || []).join(' ') };
      const rgb = cap.RGB ? m.get(cap.RGB.id) : cap.Color ? m.get(cap.Color.id) : null;
      if (rgb) {
        Object.assign(row, { R: rgb.r, G: rgb.g, B: rgb.b, pixels: rgb.n }, indices(rgb.r, rgb.g, rgb.b));
        const p = panelRows?.get((cap.RGB || cap.Color).id);
        if (p) Object.assign(row, { panelR: p.r, panelG: p.g, panelB: p.b, panelClip: p.clip });
      }
      if (cap.IR) {
        const ir = m.get(cap.IR.id);
        if (ir) {
          row.NIR = (ir.r + ir.g + ir.b) / 3;
          if (rgb) row.ndvi_cam = (row.NIR - rgb.r) / (row.NIR + rgb.r || 1);
          const pi = panelRows?.get(cap.IR.id);
          if (pi && pi.clip < 0.02) row.panelNIR = (pi.r + pi.g + pi.b) / 3;
        }
      }
      if (cap.NDVI) {
        const nd = m.get(cap.NDVI.id);
        if (nd && nd.ndvi != null) row.ndvi_img = nd.ndvi;
      }
      mine.push(row);
    }
    mine.sort((a, b) => a.time - b.time);
    const coloured = mine.filter((r) => r.R != null);
    oddColours(coloured.map((r) => ({ t: r.time, r: r.R, g: r.G, b: r.B }))).forEach((odd, i) => { if (odd) coloured[i].odd = true; });
    if (panel) calibrate(coloured.filter((r) => r.panelR != null));
    rows.push(...mine);
  }
  return rows;
}

/** Colour relative to the white panel. The ratio cancels exposure as well as the colour of the light. */
function calibrate(rows) {
  const ok = panelUsable(rows);
  const used = rows.filter((_, i) => ok[i]);
  const colours = used.map((r) => ({ t: r.time, r: r.R / r.panelR, g: r.G / r.panelG, b: r.B / r.panelB }));
  const odd = oddColours(colours);
  used.forEach((row, i) => {
    const { r, g, b } = colours[i];
    for (const [k, v] of Object.entries(indices(r, g, b) || {})) row[`${k}_cal`] = v;
    if (row.NIR != null && row.panelNIR) { const nir = row.NIR / row.panelNIR; row.ndvi_cam_cal = (nir - r) / (nir + r || 1); }
    if (odd[i]) row.oddCal = true;
  });
}

/** True when the colour check rejects this row for this index. */
export const isOdd = (row, key) => !!(key.endsWith('_cal') ? row.oddCal : key !== 'ndvi_img' && row.odd);

export function availableIndices(rows) {
  const keys = ['gcc', 'rcc', 'bcc', 'exg', 'grvi', 'vci', 'rgbvi', 'gcc_cal', 'rcc_cal', 'bcc_cal', 'exg_cal', 'grvi_cal', 'vci_cal', 'rgbvi_cal', 'ndvi_cam', 'ndvi_cam_cal', 'ndvi_img'];
  return keys.filter((k) => rows.some((r) => Number.isFinite(r[k])));
}

export const indexLabel = (k) => {
  const cal = k.endsWith('_cal');
  const base = INDEX_DEFS[k.replace(/_cal$/, '')];
  return `${base?.name || k}${cal ? ', panel calibrated' : ''}`;
};

/** PhenoCam-style one-day summary for every numeric index column, without odd colours when `steady`. */
export function dailySummary(rows, keys, { steady = true } = {}) {
  const groups = new Map();
  for (const r of rows) {
    const day = Math.floor(r.time);
    const key = `${r.roiId}|${day}`;
    if (!groups.has(key)) groups.set(key, { roi: r.roi, day, rows: [] });
    groups.get(key).rows.push(r);
  }
  return [...groups.values()].sort((a, b) => a.roi.localeCompare(b.roi) || a.day - b.day).map((g) => {
    const out = { roi: g.roi, date: new Date(g.day * 864e5).toISOString().slice(0, 10), n: g.rows.length };
    for (const k of keys) {
      const s = g.rows.filter((r) => !steady || !isOdd(r, k)).map((r) => r[k]).filter(Number.isFinite).sort((a, b) => a - b);
      if (!s.length) continue;
      const mean = s.reduce((a, b) => a + b, 0) / s.length;
      out[`${k}_mean`] = mean;
      out[`${k}_std`] = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / s.length);
      for (const q of [5, 10, 25, 50, 75, 90, 95]) out[`${k}_${q}`] = quantile(s, q / 100);
    }
    return out;
  });
}
