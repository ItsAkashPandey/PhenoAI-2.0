// Shared Studio state, the two workers and small helpers used by every step.

import { DEFAULTS } from '../engine/analyze.js';

export const S = {
  name: 'Untitled season',
  site: { name: '', lat: null, lon: null },
  source: null, // 'images' | 'series'
  items: [], // images: {id, name, path, file|url, camera, type, time, timeSource, w, h, quality, whole, flags, excluded, manual}
  camera: null,
  hours: [10, 14],
  exclude: { dark: true, overexposed: true, blurred: true, fog: true, snow: false },
  rois: [],
  refId: null,
  follow: true,
  shifts: null, // [{id, dx, dy, score, time}]
  views: [],
  measured: null,
  table: [],
  calibrate: true,
  index: 'gcc',
  roiId: null,
  stat: 'p90',
  agg: 1,
  series: null, // {label, points:[{t,v,n}], kind}
  seriesTable: null, // parsed table for file sources
  analysis: null,
  options: { ...DEFAULTS },
  edits: {}, // `${season}|${model}` -> params moved by hand
  context: { weather: null, modis: {}, file: null, layer: null },
  step: 0,
  dirty: { measure: true, analyze: true },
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
  if (m.type === 'register-progress' || m.type === 'train-progress') return emit(m.type, m);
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

// ---- fitting worker ---------------------------------------------------------------
let fitWorker = null;
let fitToken = 0;
export function runAnalysis(points, options, onProgress) {
  if (fitWorker) fitWorker.terminate();
  fitWorker = new Worker(new URL('../engine/fit-worker.js', import.meta.url), { type: 'module' });
  const token = ++fitToken;
  return new Promise((resolve, reject) => {
    fitWorker.onmessage = (e) => {
      const m = e.data;
      if (m.token !== token) return;
      if (m.type === 'progress') onProgress?.(m.progress);
      if (m.type === 'result') resolve(m.result);
      if (m.type === 'error') reject(new Error(m.error));
    };
    fitWorker.postMessage({ token, points, options });
  });
}

export const activeItems = () => S.items.filter((i) => !S.camera || i.camera === S.camera);
export const keptItems = () => activeItems().filter((i) => !i.excluded && i.time != null);

export const fmt = {
  date: (t) => (t == null || !Number.isFinite(t) ? '—' : new Date(t * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })),
  short: (t) => (t == null || !Number.isFinite(t) ? '—' : new Date(t * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })),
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

export const PALETTE = ['#116b3d', '#c0701f', '#2f6fb0', '#8a3f8f', '#4f8a2b', '#b03a3a'];
export const MODEL_COLORS = { beck: '#116b3d', elmore: '#2f6fb0', zhang: '#c0701f', gauss: '#8a3f8f', single: '#4f8a2b', gam: '#121413', sg: '#8b8f8c' };

export function setStep(i) { S.step = i; emit('step', i); }

export const STEP_NAMES = ['Files', 'Clean', 'AOI', 'Extract', 'Fit', 'Phenology'];

/** Same frame for every step: where you are, what to do, and the way on. */
export function panelHTML({ step, title, hint = '', body, next = true, nextDisabled = false, foot = '' }) {
  const nextName = STEP_NAMES[step + 1];
  return `<div class="panel-inner">
      <header class="panel-head"><span class="step-tag">Step ${step + 1} of ${STEP_NAMES.length}</span><h2>${title}</h2>${hint ? `<p class="intro">${hint}</p>` : ''}</header>
      ${body}
    </div>
    <div class="panel-foot">
      ${step > 0 ? '<button class="btn ghost" type="button" data-nav="back">Back</button>' : ''}
      ${foot}
      ${next && nextName ? `<button class="btn accent" type="button" data-nav="next" ${nextDisabled ? 'disabled' : ''}>Next: ${nextName}</button>` : ''}
    </div>`;
}

export function bindNav(p, step) {
  p.querySelector('[data-nav=back]')?.addEventListener('click', () => setStep(step - 1));
  p.querySelector('[data-nav=next]')?.addEventListener('click', () => setStep(step + 1));
}
