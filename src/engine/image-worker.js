// Hands frames to a few decoding helpers, keeps the small copies they return and answers
// measurement, registration and segmentation requests against them.

import { rasterPolygon, decodeMask, encodeMask, vegetationMask, kmeansRegions, suggestRegions } from './pixels.js';
import { shiftField, trackShifts } from './vision.js';
import { decode, channelMeans, readFrame } from './decode.js';
import { trim } from '../lib/store.js';

const store = new Map(); // id -> { rgb, w, h, type, ndvi? }
const shifts = new Map(); // id -> { dx, dy } in thumbnail pixels
const maskCache = new Map();
let width = 160;

// ---- decoding helpers -----------------------------------------------------------
const HELPERS = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
const KEEP_FRAMES = 6000; // about 450 MB at most
let helpers = null;
let run = 0; // raised on reset, so frames of an abandoned load are ignored
let load = null; // { queue, total, done, batch }

function startHelpers() {
  if (helpers) return;
  helpers = [];
  try {
    for (let i = 0; i < HELPERS; i++) {
      const w = new Worker(new URL('./decode-worker.js', import.meta.url), { type: 'module' });
      const held = new Map();
      const h = { busy: 0, ask: (item) => { held.set(item.id, item); w.postMessage({ run, item, width }); } };
      w.onmessage = (e) => { h.busy--; held.delete(e.data.id); if (e.data.run === run) received(e.data); feed(); };
      w.onerror = (e) => {
        e.preventDefault?.();
        helpers = helpers.filter((x) => x !== h);
        if (!helpers.length) helpers = [here];
        load?.queue.unshift(...held.values());
        held.clear();
        feed();
      };
      helpers.push(h);
    }
  } catch { helpers = [here]; } // no workers inside workers: decode in this one
}
const here = { busy: 0, ask: (item) => {
  const mine = run;
  readFrame(item, width).then((frame) => ({ frame }), (err) => ({ error: String(err?.message || err) })).then((r) => {
    here.busy--;
    if (mine === run) received({ id: item.id, ...r });
    feed();
  });
} };

function feed() {
  if (!load) return;
  // remote frames mostly wait on the network, local ones on the processor
  const lanes = load.remote ? 4 : 2;
  for (let k = 0; k < lanes; k++) for (const h of helpers) {
    if (h.busy > k || !load.queue.length) continue;
    h.busy++;
    h.ask(load.queue.shift());
  }
}

let flushTimer = 0;
function received({ id, frame, error }) {
  if (!load) return;
  load.done++;
  if (frame) {
    const { rgb, w, h, type, ndvi, thumb, natural, exifTime, gps, quality, whole } = frame;
    store.set(id, { rgb, w, h, type, ndvi });
    load.batch.push({ id, w, h, natural, thumb, exifTime, gps, quality, whole, ndviDecoded: type === 'NDVI' ? !!ndvi : undefined });
  } else load.batch.push({ id, error });
  if (load.done === load.total) flush();
  else flushTimer ||= setTimeout(flush, 120);
}
function flush() {
  clearTimeout(flushTimer); flushTimer = 0;
  if (!load) return;
  const { done, total } = load;
  self.postMessage({ type: 'items', items: load.batch.splice(0), done, total });
  if (done === total) { load = null; trim('frames', KEEP_FRAMES); }
}

function baseMask(roi, w, h) {
  const key = `${roi.id}:${roi.version || 0}:${w}x${h}`;
  if (maskCache.has(key)) return maskCache.get(key);
  let m = null;
  if (roi.polygon) m = rasterPolygon(roi.polygon, w, h);
  else if (roi.mask) {
    const src = decodeMask(roi.mask.rle, roi.mask.w * roi.mask.h);
    m = roi.mask.w === w && roi.mask.h === h ? src : resample(src, roi.mask.w, roi.mask.h, w, h);
  }
  maskCache.set(key, m);
  return m;
}

function resample(src, sw, sh, w, h) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    out[y * w + x] = src[Math.min(sh - 1, Math.floor((y / h) * sh)) * sw + Math.min(sw - 1, Math.floor((x / w) * sw))];
  }
  return out;
}

function shifted(mask, w, h, dx, dy) {
  if (!dx && !dy) return mask;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = y - dy;
    if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x - dx;
      if (sx >= 0 && sx < w) out[y * w + x] = mask[sy * w + sx];
    }
  }
  return out;
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'reset') {
    run++;
    load = null;
    clearTimeout(flushTimer); flushTimer = 0;
    store.clear(); shifts.clear(); maskCache.clear();
    width = msg.width || 160;
    return;
  }

  if (msg.type === 'add') {
    startHelpers();
    load = { queue: msg.items.slice(), total: msg.items.length, done: 0, batch: [], remote: msg.items.some((i) => i.url) };
    if (!load.total) return flush();
    feed();
    return;
  }

  if (msg.type === 'drop') {
    for (const id of msg.ids) { store.delete(id); shifts.delete(id); }
    return;
  }

  if (msg.type === 'measure') {
    // returns raw channel means; indices and panel calibration are derived on the main thread
    const out = {};
    for (const roi of msg.rois) {
      const rows = [];
      for (const [id, img] of store) {
        if (roi.types && !roi.types.includes(img.type)) continue;
        let m = baseMask(roi, img.w, img.h);
        const s = msg.follow ? shifts.get(id) : null;
        if (m && s) m = shifted(m, img.w, img.h, s.dx, s.dy);
        const v = channelMeans(img, m);
        if (v) rows.push({ id, ...v });
      }
      out[roi.id] = rows;
    }
    self.postMessage({ type: 'measured', token: msg.token, results: out });
    return;
  }

  if (msg.type === 'register') {
    const ref = store.get(msg.refId);
    if (!ref) return self.postMessage({ type: 'registered', token: msg.token, error: 'Reference not loaded.' });
    const ids = msg.ids.filter((id) => { const im = store.get(id); return im && im.w === ref.w && im.h === ref.h; });
    const cache = new Map();
    let done = 0;
    const fieldAt = (i) => {
      if (!cache.has(i)) {
        const im = store.get(ids[i]);
        cache.set(i, shiftField(im.rgb, im.w, im.h));
        if (cache.size > 4) cache.delete(cache.keys().next().value);
        if (++done % 40 === 0) self.postMessage({ type: 'register-progress', token: msg.token, done, total: ids.length });
      }
      return cache.get(i);
    };
    const track = trackShifts(ids.length, fieldAt, { refIndex: Math.max(0, ids.indexOf(msg.refId)) });
    const out = ids.map((id, i) => ({ id, ...track[i] }));
    shifts.clear();
    for (const s of out) shifts.set(s.id, { dx: Math.round(s.dx), dy: Math.round(s.dy) });
    self.postMessage({ type: 'registered', token: msg.token, shifts: out, w: ref.w, h: ref.h });
    return;
  }

  if (msg.type === 'set-shifts') {
    shifts.clear();
    for (const s of msg.shifts) shifts.set(s.id, { dx: Math.round(s.dx), dy: Math.round(s.dy) });
    self.postMessage({ type: 'set-shifts', token: msg.token });
    return;
  }

  if (msg.type === 'segment') {
    // PhenoAI's two steps: a vegetation mask (Segment Anything clicks, or excess green),
    // then k-means regions inside it, on a sharper copy of the reference frame.
    let ref;
    try {
      const blob = msg.src instanceof Blob ? msg.src : await (await fetch(msg.src)).blob();
      ref = await decode(blob, msg.width || 320);
    } catch (err) {
      return self.postMessage({ type: 'segmented', token: msg.token, error: `Reference frame not readable: ${err?.message || err}` });
    }
    const { w, h } = ref;
    let mask;
    if (msg.mask) mask = msg.maskW === w && msg.maskH === h ? msg.mask : resample(msg.mask, msg.maskW, msg.maskH, w, h);
    else mask = vegetationMask(ref.rgb, w, h).mask;
    const share = mask.reduce((a, b) => a + b, 0) / (w * h);
    if (msg.maskOnly) {
      return self.postMessage({ type: 'segmented', token: msg.token, w, h, share, mask }, [mask.buffer]);
    }
    const { labels, clusters } = kmeansRegions(mask, ref.rgb, w, h, msg.k || 5, { colourWeight: msg.colourWeight ?? 0.25 });
    self.postMessage({
      type: 'segmented', token: msg.token, w, h, share, labels, clusters, suggested: suggestRegions(clusters, msg.k || 5),
    }, [labels.buffer]);
    return;
  }
};
