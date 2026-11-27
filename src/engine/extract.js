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

/**
 * items: [{id, name, camera, type, time, flags, excluded}]
 * measured: {roiId: [{id, r, g, b, n, clip, ndvi}]}
 * rois: [{id, name, kind: 'vegetation' | 'panel'}]
 */
export function buildTable(items, measured, rois, { calibrate = true } = {}) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const panel = rois.find((r) => r.kind === 'panel');
  const panelRows = panel ? new Map((measured[panel.id] || []).map((m) => [m.id, m])) : null;
  const captures = pairCaptures(items.filter((i) => !i.excluded));
  const rows = [];
  for (const roi of rois.filter((r) => r.kind !== 'panel')) {
    const m = new Map((measured[roi.id] || []).map((x) => [x.id, x]));
    for (const cap of captures) {
      const anchor = cap.RGB || cap.Color || cap.IR || cap.NDVI;
      const it = byId.get(anchor.id);
      const row = { roi: roi.name, roiId: roi.id, time: cap.time, file: it.name, camera: it.camera, flags: (it.flags || []).join(' ') };
      const rgb = cap.RGB ? m.get(cap.RGB.id) : cap.Color ? m.get(cap.Color.id) : null;
      if (rgb) {
        Object.assign(row, { R: rgb.r, G: rgb.g, B: rgb.b, pixels: rgb.n }, indices(rgb.r, rgb.g, rgb.b));
        const p = panelRows?.get((cap.RGB || cap.Color).id);
        if (p) {
          row.panelR = p.r; row.panelG = p.g; row.panelB = p.b; row.panelClip = p.clip;
          if (calibrate && p.clip < 0.05) {
            const c = indices(rgb.r / p.r, rgb.g / p.g, rgb.b / p.b);
            if (c) for (const [k, v] of Object.entries(c)) row[`${k}_cal`] = v;
          }
        }
      }
      if (cap.IR) {
        const ir = m.get(cap.IR.id);
        if (ir) {
          row.NIR = (ir.r + ir.g + ir.b) / 3;
          if (rgb) row.ndvi_cam = (row.NIR - rgb.r) / (row.NIR + rgb.r || 1);
          const pi = panelRows?.get(cap.IR.id);
          const prgb = panelRows?.get((cap.RGB || {}).id);
          if (pi && prgb && rgb && pi.clip < 0.05 && prgb.clip < 0.05) {
            const nir = row.NIR / ((pi.r + pi.g + pi.b) / 3);
            const red = rgb.r / prgb.r;
            row.ndvi_cam_cal = (nir - red) / (nir + red || 1);
          }
        }
      }
      if (cap.NDVI) {
        const nd = m.get(cap.NDVI.id);
        if (nd && nd.ndvi != null) row.ndvi_img = nd.ndvi;
      }
      rows.push(row);
    }
  }
  return rows;
}

export function availableIndices(rows) {
  const keys = ['gcc', 'rcc', 'bcc', 'exg', 'grvi', 'vci', 'rgbvi', 'gcc_cal', 'rcc_cal', 'bcc_cal', 'exg_cal', 'grvi_cal', 'vci_cal', 'rgbvi_cal', 'ndvi_cam', 'ndvi_cam_cal', 'ndvi_img'];
  return keys.filter((k) => rows.some((r) => Number.isFinite(r[k])));
}

export const indexLabel = (k) => {
  const cal = k.endsWith('_cal');
  const base = INDEX_DEFS[k.replace(/_cal$/, '')];
  return `${base?.name || k}${cal ? ' · panel-calibrated' : ''}`;
};

/** PhenoCam-style one-day summary for every numeric index column. */
export function dailySummary(rows, keys) {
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
      const s = g.rows.map((r) => r[k]).filter(Number.isFinite).sort((a, b) => a - b);
      if (!s.length) continue;
      const mean = s.reduce((a, b) => a + b, 0) / s.length;
      out[`${k}_mean`] = mean;
      out[`${k}_std`] = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / s.length);
      for (const q of [5, 10, 25, 50, 75, 90, 95]) out[`${k}_${q}`] = quantile(s, q / 100);
    }
    return out;
  });
}
