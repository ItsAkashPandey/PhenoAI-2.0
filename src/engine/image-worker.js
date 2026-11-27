// Decodes images off the main thread, keeps small thumbnails and answers
// measurement, registration and segmentation requests against them.

import { readExif } from './exif.js';
import { quality, rasterPolygon, autoRois, decodeMask, encodeMask, vegetationMask, kmeansRegions, suggestRegions } from './pixels.js';
import { decodeNdviImage, shiftField, trackShifts } from './vision.js';

const store = new Map(); // id -> { rgb, w, h, type, ndvi? }
const shifts = new Map(); // id -> { dx, dy } in thumbnail pixels
const maskCache = new Map();
let width = 160;

// `thumb` (a width in pixels) also returns a small WebP of the frame, made from the same
// decode, so previews never have to fetch or decode the full-size image again.
async function decode(blob, w, thumb = 0) {
  let bmp;
  const first = Math.max(w, thumb);
  try { bmp = await createImageBitmap(blob, { resizeWidth: first, resizeQuality: 'medium' }); }
  catch { bmp = await createImageBitmap(blob); }
  let src = bmp, thumbBlob = null;
  if (thumb) {
    const th = Math.max(1, Math.round((bmp.height / bmp.width) * thumb));
    const tc = new OffscreenCanvas(thumb, th);
    tc.getContext('2d').drawImage(bmp, 0, 0, thumb, th);
    try { thumbBlob = await tc.convertToBlob({ type: 'image/webp', quality: 0.8 }); } catch { thumbBlob = null; }
    src = tc;
  }
  const h = Math.max(1, Math.round((bmp.height / bmp.width) * w));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, w, h);
  const natural = [bmp.width, bmp.height];
  bmp.close?.();
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2]; }
  return { rgb, w, h, natural, thumb: thumbBlob };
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

function channelMeans(img, mask) {
  let r = 0, g = 0, b = 0, n = 0, clip = 0, nd = 0, ndn = 0;
  const { rgb, ndvi } = img;
  const N = img.w * img.h;
  for (let i = 0; i < N; i++) {
    if (mask && !mask[i]) continue;
    const p = i * 3;
    r += rgb[p]; g += rgb[p + 1]; b += rgb[p + 2]; n++;
    if (rgb[p] >= 250 || rgb[p + 1] >= 250 || rgb[p + 2] >= 250) clip++;
    if (ndvi) { const v = ndvi[i]; if (Number.isFinite(v)) { nd += v; ndn++; } }
  }
  if (!n) return null;
  return { r: r / n, g: g / n, b: b / n, n, clip: clip / n, ndvi: ndn > n * 0.2 ? nd / ndn : null };
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'reset') {
    store.clear(); shifts.clear(); maskCache.clear();
    width = msg.width || 160;
    return;
  }

  if (msg.type === 'add') {
    let done = 0;
    const total = msg.items.length;
    const batch = [];
    const queue = msg.items.slice();
    const one = async (item) => {
      try {
        const blob = item.file || (await (await fetch(item.url)).blob());
        let exif = null;
        try { exif = readExif(await blob.slice(0, 196608).arrayBuffer()); } catch { /* none */ }
        let img;
        if (item.type === 'NDVI') {
          const big = await decode(blob, width * 2);
          const dec = decodeNdviImage(big.rgb, big.w, big.h);
          img = await decode(blob, width);
          if (dec) {
            // bring the decoded values down to thumbnail size and drop the legend rows
            const h = Math.round(width * 0.75);
            const vals = new Float32Array(width * h);
            for (let y = 0; y < h; y++) for (let x = 0; x < width; x++) {
              let s2 = 0, c = 0;
              for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
                const v = dec.values[(y * 2 + dy) * dec.w + x * 2 + dx];
                if (Number.isFinite(v)) { s2 += v; c++; }
              }
              vals[y * width + x] = c ? s2 / c : NaN;
            }
            img = { ...img, rgb: img.rgb.slice(0, width * h * 3), h, ndvi: vals };
          }
          img.thumb = (await decode(blob, 8, 320)).thumb;
        } else {
          img = await decode(blob, width, 320);
        }
        img.type = item.type;
        const thumb = img.thumb;
        delete img.thumb;
        store.set(item.id, img);
        batch.push({
          id: item.id, w: img.w, h: img.h, natural: img.natural, thumb,
          exifTime: exif?.time ?? null, gps: exif?.lat != null ? [exif.lat, exif.lon] : null,
          quality: quality(img.rgb, img.w, img.h), whole: channelMeans(img, null), ndviDecoded: item.type === 'NDVI' ? !!img.ndvi : undefined,
        });
      } catch (err) {
        batch.push({ id: item.id, error: String(err?.message || err) });
      }
      done++;
      if (batch.length >= 12 || done === total) self.postMessage({ type: 'items', items: batch.splice(0), done, total });
    };
    // local files decode one at a time; remote frames are fetched four at a time
    const lanes = msg.items.some((i) => i.url) ? 4 : 1;
    await Promise.all(Array.from({ length: lanes }, async () => { while (queue.length) await one(queue.shift()); }));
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

  if (msg.type === 'auto-roi') {
    const img = store.get(msg.id);
    if (!img) return self.postMessage({ type: 'auto-roi', token: msg.token, error: 'Image not loaded.' });
    const r = autoRois(img.rgb, img.w, img.h, msg.k || 3);
    self.postMessage({
      type: 'auto-roi', token: msg.token, w: img.w, h: img.h,
      vegetation: encodeMask(r.vegetation),
      zones: r.zones.map((z) => ({ rle: encodeMask(z.mask), share: z.share })),
    });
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
