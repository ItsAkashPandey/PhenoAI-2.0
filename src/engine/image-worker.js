// Decodes images off the main thread, keeps small thumbnails and answers
// measurement, registration and classification requests against them.

import { readExif } from './exif.js';
import { quality, rasterPolygon, autoRois, decodeMask, encodeMask } from './pixels.js';
import { decodeNdviImage, edgeMap, registerShift, pixelFeatures, trainClassifier, classify, smoothLabels } from './vision.js';

const store = new Map(); // id -> { rgb, w, h, type, ndvi? }
const shifts = new Map(); // id -> { dx, dy } in thumbnail pixels
const maskCache = new Map();
let width = 160;

async function decode(blob, w) {
  let bmp;
  try { bmp = await createImageBitmap(blob, { resizeWidth: w, resizeQuality: 'medium' }); }
  catch { bmp = await createImageBitmap(blob); }
  const h = Math.max(1, Math.round((bmp.height / bmp.width) * w));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  const natural = [bmp.width, bmp.height];
  bmp.close?.();
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2]; }
  return { rgb, w, h, natural };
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
        } else {
          img = await decode(blob, width);
        }
        img.type = item.type;
        store.set(item.id, img);
        batch.push({
          id: item.id, w: img.w, h: img.h, natural: img.natural,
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
    const refE = edgeMap(ref.rgb, ref.w, ref.h);
    const out = [];
    let k = 0;
    for (const id of msg.ids) {
      const img = store.get(id);
      if (!img || img.w !== ref.w || img.h !== ref.h) continue;
      const r = registerShift(refE, edgeMap(img.rgb, img.w, img.h), 6);
      // edge maps are half resolution, so shifts double on the thumbnail
      shifts.set(id, { dx: r.dx * 2, dy: r.dy * 2 });
      out.push({ id, dx: r.dx * 2, dy: r.dy * 2, score: r.score });
      if (++k % 40 === 0) self.postMessage({ type: 'register-progress', token: msg.token, done: k, total: msg.ids.length });
    }
    self.postMessage({ type: 'registered', token: msg.token, shifts: out, w: ref.w, h: ref.h });
    return;
  }

  if (msg.type === 'set-shifts') {
    shifts.clear();
    for (const s of msg.shifts) shifts.set(s.id, { dx: s.dx, dy: s.dy });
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

  if (msg.type === 'train') {
    // brush strokes on the reference -> classifier -> per-frame target masks -> stable pixels -> zones
    const ref = store.get(msg.refId);
    if (!ref) return self.postMessage({ type: 'trained', token: msg.token, error: 'Reference not loaded.' });
    const { w, h } = ref;
    const feats = pixelFeatures(ref.rgb, w, h);
    const picks = [];
    const labels = [];
    for (const s of msg.strokes) {
      const rad = Math.max(1, s.radius * w);
      for (const [nx, ny] of s.points) {
        const cx = nx * w, cy = ny * h;
        for (let y = Math.floor(cy - rad); y <= cy + rad; y++) for (let x = Math.floor(cx - rad); x <= cx + rad; x++) {
          if (x < 0 || y < 0 || x >= w || y >= h || (x - cx) ** 2 + (y - cy) ** 2 > rad * rad) continue;
          picks.push(y * w + x); labels.push(s.cls);
        }
      }
    }
    const uniq = new Map();
    picks.forEach((p, i) => uniq.set(p, labels[i]));
    let idx = [...uniq.keys()];
    if (idx.length > 4000) idx = idx.filter((_, i) => i % Math.ceil(idx.length / 4000) === 0);
    const lab = idx.map((i) => uniq.get(i));
    if (new Set(lab).size < 2) return self.postMessage({ type: 'trained', token: msg.token, error: 'Paint at least two classes.' });
    const F = feats.F;
    const X = new Float32Array(idx.length * F);
    idx.forEach((p, j) => X.set(feats.X.subarray(p * F, p * F + F), j * F));
    const model = trainClassifier(X, lab, F);
    const refLabels = smoothLabels(classify(model, feats.X, w * h), w, h);

    const frames = msg.frameIds.map((id) => [id, store.get(id)]).filter(([, im]) => im && im.w === w && im.h === h);
    const freq = new Uint16Array(w * h);
    let k = 0;
    for (const [id, im] of frames) {
      const lbl = smoothLabels(classify(model, pixelFeatures(im.rgb, w, h).X, w * h), w, h);
      const s = msg.follow ? shifts.get(id) : null;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        // map back into reference geometry when the camera moved
        const sx = s ? x + s.dx : x, sy = s ? y + s.dy : y;
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
        if (lbl[sy * w + sx] === 0) freq[y * w + x]++;
      }
      if (++k % 10 === 0) self.postMessage({ type: 'train-progress', token: msg.token, done: k, total: frames.length });
    }
    const need = Math.max(1, Math.ceil(frames.length * (msg.stability ?? 0.8)));
    const stable = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) stable[i] = freq[i] >= need ? 1 : 0;
    // split the stable target area into zones with k-means on position, reusing autoRois' clustering
    const fake = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) { fake[i * 3 + 1] = stable[i] ? 200 : 0; }
    const z = autoRois(fake, w, h, msg.k || 1);
    const freqBytes = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) freqBytes[i] = frames.length ? Math.round((freq[i] / frames.length) * 255) : 0;
    self.postMessage({
      type: 'trained', token: msg.token, w, h,
      refLabels, freq: freqBytes, stable: encodeMask(stable), stableShare: stable.reduce((a, b) => a + b, 0) / (w * h),
      zones: (msg.k > 1 ? z.zones : [{ mask: stable, share: stable.reduce((a, b) => a + b, 0) / (w * h) }]).map((q) => ({ rle: encodeMask(q.mask), share: q.share })),
      frames: frames.length,
    }, [refLabels.buffer, freqBytes.buffer]);
  }
};
