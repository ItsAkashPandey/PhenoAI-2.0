// Reads one frame: fetch or file, decode, small RGB copy, preview, quality numbers. The result
// is kept in the browser, so a frame that was read once never has to be fetched or decoded again.

import { readExif } from './exif.js';
import { quality } from './pixels.js';
import { decodeNdviImage } from './vision.js';
import { load, save } from '../lib/store.js';

const VERSION = 3; // raise when the numbers below change, so saved frames are read afresh

// `thumb` (a width in pixels) also returns a small WebP of the frame, made from the same
// decode, so previews never have to fetch or decode the full-size image again.
export async function decode(blob, w, thumb = 0) {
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

export function channelMeans(img, mask) {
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

/**
 * The archive's cache keeps an image without its cross-origin header when the first visitor to
 * open it did not ask for one, and the browser then refuses it. The same address with one letter
 * written as a code is another entry in that cache, so a retry gets the header.
 */
const otherName = (url) => url.replace(/\/([A-Za-z])([^/]*)$/, (_, c, rest) => `/%${c.charCodeAt(0).toString(16).toUpperCase()}${rest}`);

async function download(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(attempt === 1 ? otherName(url) : url, { signal: AbortSignal.timeout(45000) });
      if (res.ok) return await res.blob();
      if (res.status < 500 || attempt >= 2) throw Object.assign(new Error(`The image server answered ${res.status}.`), { final: true });
    } catch (err) {
      if (err.final || attempt >= 2) throw err;
    }
    await new Promise((r) => setTimeout(r, 400 * 3 ** attempt));
  }
}

export const frameKey = (item, width) => `${VERSION}|${width}|${item.type}|${item.key || item.url}`;

/** item: {id, type, url | file, key}. `key` names a local file across visits. */
export async function readFrame(item, width = 160) {
  const key = frameKey(item, width);
  const hit = await load('frames', key);
  if (hit) return hit;
  if (!item.file && !item.url) throw new Error('The file is no longer available.');
  const blob = item.file || await download(item.url);
  let exif = null;
  try { exif = readExif(await blob.slice(0, 196608).arrayBuffer()); } catch { /* none */ }
  let img;
  if (item.type === 'NDVI') {
    const big = await decode(blob, width * 2, 320);
    const dec = decodeNdviImage(big.rgb, big.w, big.h);
    img = await decode(blob, width);
    img.thumb = big.thumb;
    if (dec) {
      // bring the decoded values down to thumbnail size and drop the legend rows
      const h = Math.min(img.h, Math.round(width * 0.75));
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
    img = await decode(blob, width, 320);
  }
  const frame = {
    ...img, type: item.type,
    exifTime: exif?.time ?? null, gps: exif?.lat != null ? [exif.lat, exif.lon] : null,
    quality: quality(img.rgb, img.w, img.h), whole: channelMeans(img, null),
  };
  await save('frames', key, frame);
  return frame;
}
