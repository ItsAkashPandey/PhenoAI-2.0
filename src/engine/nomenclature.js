// Reads camera, image type and capture time from file names (and folder
// names when the file name is silent), then pairs RGB / IR / NDVI frames
// taken in the same capture.

import { timeFromName } from './exif.js';

export const TYPES = ['RGB', 'IR', 'NDVI', 'Color'];

const TYPE_RULES = [
  ['NDVI', /(^|[^a-z])ndvi([^a-z]|$)/i],
  ['IR', /(^|[^a-z])(n?ir)([^a-z]|$)/i],
  ['Color', /(^|[^a-z])colou?r([^a-z]|$)/i],
  ['RGB', /(^|[^a-z])(rgb|vis)([^a-z]|$)/i],
];

const DATE_RX = /(\d{4}[_-]\d{2}[_-]\d{2}[_-]\d{2}[_-]?\d{2}[_-]?\d{2}|\d{8}[_-]?\d{6}|\d{4}-\d{2}-\d{2} at [\d.]+)/;

export function parseName(name, path = '') {
  const base = name.replace(/\.[a-z0-9]+$/i, '');
  const m = base.match(DATE_RX);
  const prefix = (m ? base.slice(0, m.index) : base).replace(/[_\-\s.]+$/, '');
  const rest = m ? base.slice(m.index + m[0].length) : '';
  let type = null;
  for (const [t, rx] of TYPE_RULES) if (rx.test(rest) || rx.test(prefix.replace(/^.*?[_-]/, ''))) { type = t; break; }
  if (!type && path) {
    const folders = path.split('/').slice(0, -1).reverse();
    for (const f of folders) {
      const hit = TYPE_RULES.find(([, rx]) => rx.test(f));
      if (hit) { type = hit[0]; break; }
    }
  }
  const camera = prefix.replace(/[_-](ir|nir|ndvi|rgb|colou?r)$/i, '') || 'camera';
  return { camera, type: type || 'RGB', time: timeFromName(name), pattern: describe(base, m) };
}

function describe(base, m) {
  if (!m) return 'no timestamp in name';
  const d = m[0];
  if (/at/.test(d)) return 'Phone export (date at time)';
  if (/^\d{8}/.test(d)) return 'YYYYMMDD_HHMMSS';
  return /\d{4}[_-]\d{2}[_-]\d{2}[_-]\d{2}[_-]\d{2}[_-]\d{2}/.test(d) ? 'NAME_YYYY_MM_DD_HH_MM_SS' : 'NAME_YYYY_MM_DD_HHMMSS';
}

/** Summary per camera and type, for the Files step. */
export function summarise(items) {
  const cams = new Map();
  for (const it of items) {
    if (!cams.has(it.camera)) cams.set(it.camera, { camera: it.camera, types: {}, first: Infinity, last: -Infinity, untimed: 0, patterns: new Set() });
    const c = cams.get(it.camera);
    c.types[it.type] = (c.types[it.type] || 0) + 1;
    c.patterns.add(it.pattern);
    if (it.time == null) c.untimed++;
    else { c.first = Math.min(c.first, it.time); c.last = Math.max(c.last, it.time); }
  }
  return [...cams.values()].map((c) => ({ ...c, patterns: [...c.patterns], total: Object.values(c.types).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total);
}

/** Pair frames of one camera taken within `tolMinutes` of each other. */
export function pairCaptures(items, tolMinutes = 3) {
  const tol = tolMinutes / 1440;
  const sorted = items.filter((i) => i.time != null).sort((a, b) => a.time - b.time);
  const captures = [];
  for (const it of sorted) {
    const last = captures[captures.length - 1];
    if (last && it.time - last.time <= tol && !last[it.type]) last[it.type] = it;
    else captures.push({ time: it.time, [it.type]: it });
  }
  return captures;
}

/**
 * `n` captures of one day spread evenly over the hours [from, to]: the one nearest the middle of
 * each part. A single capture is the one nearest noon. list: [{hour}]. The rest come nearest first.
 */
export function spreadDay(list, n, [h0, h1]) {
  const goals = n === 1 ? [Math.min(h1, Math.max(h0, 12))] : Array.from({ length: n }, (_, i) => h0 + ((i + 0.5) / n) * (h1 - h0));
  const left = list.slice();
  const chosen = [];
  for (const goal of goals) {
    if (!left.length) break;
    left.sort((a, b) => Math.abs(a.hour - goal) - Math.abs(b.hour - goal));
    chosen.push(left.shift());
  }
  return { chosen: chosen.sort((a, b) => a.hour - b.hour), rest: left };
}
