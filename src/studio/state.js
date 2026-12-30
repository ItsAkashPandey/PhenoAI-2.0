// Shared Studio state, the two workers and small helpers used by every step.

import { DEFAULTS } from '../engine/analyze.js';
import { RULES } from '../engine/pixels.js';

/** Choices of the Extract step a new project starts with. */
export const EXTRACT = { index: 'gcc', stat: 'median', window: 3, agg: 1, steady: true };

export const S = {
  key: null, // names this project in the browser's own storage
  name: 'Untitled season',
  site: { name: '', lat: null, lon: null },
  source: null, // 'images' | 'series'
  items: [], // images: {id, name, path, file|url, camera, type, time, timeSource, w, h, quality, whole, flags, excluded, manual}
  camera: null,
  hours: [9, 16],
  exclude: { cast: true, dark: true, overexposed: true, blurred: true, fog: true, snow: false },
  rois: [],
  refId: null,
  follow: true,
  shifts: null, // [{id, dx, dy, score, time}]
  views: [],
  measured: null,
  table: [],
  // index, stat, window (days per value, three as in PhenoCam), agg (moving mean, days),
  // steady (leave out frames whose colour does not fit the days around them)
  ...EXTRACT,
  roiId: null,
  series: null, // {label, points:[{t,v,n}], kind}
  seriesTable: null,
  analysis: null,
  options: { ...DEFAULTS },
  edits: {}, // `${season}|${model}` -> params moved by hand
  gddBase: 5,
  modisPick: 'ndvi',
  context: { weather: null, power: null, modis: {}, file: null, layers: [] },
  step: 0,
  dirty: { measure: true, analyze: true },
  loading: null, // {label, done, total} while something long runs
  qc: { ...RULES },
};

const bus = new Map();
export const on = (ev, fn) => { if (!bus.has(ev)) bus.set(ev, new Set()); bus.get(ev).add(fn); return () => bus.get(ev).delete(fn); };
export const emit = (ev, v) => bus.get(ev)?.forEach((f) => f(v));

// ---- image worker -------------------------------------------------------------
export const imageWorker = new Worker(new URL('../engine/image-worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let tokenSeq = 0;
imageWorker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'items') return emit('items', m);
  if (m.type === 'register-progress') return emit(m.type, m);
  const p = pending.get(m.token);
  if (p) { pending.delete(m.token); m.error ? p.reject(new Error(m.error)) : p.resolve(m); }
};
export function ask(type, payload = {}, transfer) {
  const token = ++tokenSeq;
  return new Promise((resolve, reject) => {
    pending.set(token, { resolve, reject });
    imageWorker.postMessage({ type, token, ...payload }, transfer || []);
  });
}

export const activeItems = () => S.items.filter((i) => !S.camera || i.camera === S.camera);
export const keptItems = () => activeItems().filter((i) => !i.excluded && i.time != null);
export const vegRois = () => S.rois.filter((r) => r.kind !== 'panel');

const UTC = { timeZone: 'UTC' };
/** Hours as a decimal number to "09:30" and back. The last minute of the day means midnight. */
export const clock = (h) => { const m = Math.min(1439, Math.round(h * 60)); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
export const unclock = (s) => { const [h, m] = s.split(':').map(Number); return h === 23 && m === 59 ? 24 : h + m / 60; };

export const fmt = {
  date: (t) => (t == null || !Number.isFinite(t) ? '—' : new Date(t * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...UTC })),
  short: (t) => (t == null || !Number.isFinite(t) ? '—' : new Date(t * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...UTC })),
  iso: (t) => (t == null || !Number.isFinite(t) ? '' : new Date(t * 864e5).toISOString().slice(0, 10)),
  stamp: (t) => (t == null ? '' : new Date(t * 864e5).toISOString().slice(0, 16).replace('T', ' ')),
  doy: (t) => {
    if (t == null || !Number.isFinite(t)) return '—';
    const d = new Date(t * 864e5);
    return String(Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5) + 1);
  },
  n: (v, d = 3) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d)),
  int: (v) => (v == null || !Number.isFinite(v) ? '—' : Math.round(v).toLocaleString('en')),
};

export const PALETTE = ['#16a34a', '#f59e0b', '#38bdf8', '#e879f9', '#f43f5e', '#a3e635', '#fb923c', '#2dd4bf'];
/** How the values a curve is fitted to are drawn, in every step. */
export const OBS = { kind: 'dots', r: 4.6, ring: true, color: '#3f9a5f' };
/** Height of a step's main chart: as tall as the window allows without scrolling. */
export const chartHeight = () => Math.round(Math.max(360, Math.min(600, innerHeight - 360)));
export const MODEL_COLORS = { beck: '#0f6b3a', elmore: '#2563a8', zhang: '#c2621a', gauss: '#8b3f96', single: '#5b8a1f', gam: '#0f1211', sg: '#7c8580' };

export function setStep(i) { S.step = i; emit('step', i); }
