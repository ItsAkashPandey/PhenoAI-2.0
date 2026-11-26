// Image-side helpers that go beyond colour means: decoding pseudo-colour NDVI
// frames, detecting camera field-of-view shifts, and a small pixel classifier
// trained from a few brush strokes to isolate one kind of vegetation.

import { mulberry32 } from './linalg.js';

// ---- NDVI frames rendered with a colour bar ----------------------------------
/**
 * rgb/w/h: a decoded NDVI image that carries its legend bar along the bottom.
 * Returns per-pixel values (NaN where no colour matches) for the area above
 * the bar, or null when no bar can be found.
 */
export function decodeNdviImage(rgb, w, h, { range = [-1, 1], aspect = 0.75 } = {}) {
  const mainH = Math.round(w * aspect);
  const barH = h - mainH;
  if (barH < 2) return null;
  const rows = [];
  for (let y = mainH + Math.floor(barH * 0.2); y < h - Math.floor(barH * 0.2); y++) rows.push(y);
  if (!rows.length) rows.push(mainH + Math.floor(barH / 2));
  const lut = [];
  for (let x = 0; x < w; x++) {
    const cs = [[], [], []];
    for (const y of rows) {
      const p = (y * w + x) * 3;
      cs[0].push(rgb[p]); cs[1].push(rgb[p + 1]); cs[2].push(rgb[p + 2]);
    }
    const med = cs.map((c) => c.sort((a, b) => a - b)[c.length >> 1]);
    const mx = Math.max(...med), mn = Math.min(...med);
    if (mx < 40 || (mx - mn) / mx < 0.3) continue; // legend text or a grey gap
    lut.push([med[0], med[1], med[2], range[0] + ((range[1] - range[0]) * x) / (w - 1)]);
  }
  if (lut.length < w * 0.3) return null;
  const cache = new Map();
  const out = new Float32Array(w * mainH);
  for (let i = 0; i < w * mainH; i++) {
    const p = i * 3;
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx < 30 || (mx - mn) / (mx || 1) < 0.25) { out[i] = NaN; continue; }
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let v = cache.get(key);
    if (v === undefined) {
      let bd = Infinity;
      for (const [lr, lg, lb, lv] of lut) {
        const d = (lr - r) ** 2 + (lg - g) ** 2 + (lb - b) ** 2;
        if (d < bd) { bd = d; v = lv; }
      }
      if (bd > 3600) v = NaN;
      cache.set(key, v);
    }
    out[i] = v;
  }
  return { values: out, w, h: mainH };
}

// ---- field-of-view shift --------------------------------------------------
function edges(rgb, w, h, scale = 2) {
  const W = Math.floor(w / scale), H = Math.floor(h / scale);
  const g = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const p = ((y * scale + dy) * w + x * scale + dx) * 3;
      s += rgb[p] * 0.3 + rgb[p + 1] * 0.59 + rgb[p + 2] * 0.11;
    }
    g[y * W + x] = s / (scale * scale);
  }
  const e = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    e[i] = Math.hypot(g[i + 1] - g[i - 1], g[i + W] - g[i - W]);
  }
  return { e, W, H };
}

/** Best integer translation of `img` against `ref` by normalised cross-correlation of edge maps. */
export function registerShift(ref, img, maxShift = 6) {
  const a = ref.e, b = img.e, W = ref.W, H = ref.H;
  let best = { dx: 0, dy: 0, score: -1 };
  let zero = -1;
  const m = maxShift + 1;
  for (let dy = -maxShift; dy <= maxShift; dy++) for (let dx = -maxShift; dx <= maxShift; dx++) {
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, n = 0;
    for (let y = m; y < H - m; y += 1) {
      for (let x = m; x < W - m; x += 1) {
        const va = a[y * W + x];
        const vb = b[(y + dy) * W + x + dx];
        sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb; n++;
      }
    }
    const cov = sab - (sa * sb) / n;
    const den = Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n)) || 1;
    const score = cov / den;
    if (!dx && !dy) zero = score;
    if (score > best.score) best = { dx, dy, score };
  }
  // seasonal change in the canopy shifts edges too: only trust a clear gain over "no movement"
  if (best.score - zero < 0.04) return { dx: 0, dy: 0, score: zero };
  return best;
}

export function edgeMap(rgb, w, h) { return edges(rgb, w, h, 2); }

/** Running median over time, so one odd frame cannot move the areas. */
export function smoothShifts(shifts, half = 2) {
  const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
  return shifts.map((s, i) => {
    const win = shifts.slice(Math.max(0, i - half), i + half + 1);
    return { ...s, dx: med(win.map((w) => w.dx)), dy: med(win.map((w) => w.dy)) };
  });
}

/** Group frames into stable camera views from their (smoothed) shifts against a reference. */
export function viewSegments(shifts, { tolerance = 2.5, minRun = 5 } = {}) {
  const out = [];
  for (const s of shifts) {
    const last = out[out.length - 1];
    if (last && Math.hypot(s.dx - last.dx, s.dy - last.dy) <= tolerance) { last.ids.push(s.id); last.t1 = s.time; }
    else out.push({ dx: s.dx, dy: s.dy, ids: [s.id], t0: s.time, t1: s.time });
  }
  // fold short runs (a gust, a bird, a wet lens) into the view before them
  const merged = [];
  for (const seg of out) {
    const prev = merged[merged.length - 1];
    if (prev && seg.ids.length < minRun) { prev.ids.push(...seg.ids); prev.t1 = seg.t1; }
    else merged.push(seg);
  }
  return merged;
}

// ---- stroke-trained pixel classifier ----------------------------------------
export const CLASS_NAMES = ['Target vegetation', 'Other vegetation', 'Background'];

/**
 * Per-pixel features for the classifier. No pixel position is used, so the
 * model has to tell species apart by colour and texture rather than by where
 * they sit in the frame. Brightness, chromaticity and texture are also taken
 * relative to the frame itself, which keeps labels steady when light changes.
 */
export function pixelFeatures(rgb, w, h) {
  const n = w * h;
  const F = 12;
  const out = new Float32Array(n * F);
  const gray = new Float32Array(n);
  const hist = new Uint32Array(256);
  let sr = 0, sg = 0, cnt = 0;
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const v = (rgb[p] + rgb[p + 1] + rgb[p + 2]) / 3;
    gray[i] = v;
    hist[Math.min(255, v | 0)]++;
    const t = rgb[p] + rgb[p + 1] + rgb[p + 2];
    if (t > 30) { sr += rgb[p] / t; sg += rgb[p + 1] / t; cnt++; }
  }
  let acc = 0, med = 128;
  for (let k = 0; k < 256; k++) { acc += hist[k]; if (acc >= n / 2) { med = k || 1; break; } }
  const mr = cnt ? sr / cnt : 1 / 3, mg = cnt ? sg / cnt : 1 / 3;
  // integral images of grey and grey^2 for local contrast at two scales
  const I = new Float64Array((w + 1) * (h + 1)), I2 = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rs = 0, rs2 = 0;
    for (let x = 0; x < w; x++) {
      const v = gray[y * w + x];
      rs += v; rs2 += v * v;
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + rs;
      I2[(y + 1) * (w + 1) + x + 1] = I2[y * (w + 1) + x + 1] + rs2;
    }
  }
  const box = (x, y, r) => {
    const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(w, x + r + 1), y1 = Math.min(h, y + r + 1);
    const a = (y1 * (w + 1) + x1), b = (y0 * (w + 1) + x1), c = (y1 * (w + 1) + x0), d = (y0 * (w + 1) + x0);
    const k = (x1 - x0) * (y1 - y0);
    const m = (I[a] - I[b] - I[c] + I[d]) / k;
    const v = (I2[a] - I2[b] - I2[c] + I2[d]) / k - m * m;
    return Math.sqrt(Math.max(0, v)) / (m + 8);
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, p = i * 3, o = i * F;
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
    const s = r + g + b || 1;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    let hue = 0;
    if (mx !== mn) {
      if (mx === r) hue = ((g - b) / (mx - mn)) % 6;
      else if (mx === g) hue = (b - r) / (mx - mn) + 2;
      else hue = (r - g) / (mx - mn) + 4;
    }
    hue = (hue * Math.PI) / 3;
    out[o] = r / s; out[o + 1] = g / s; out[o + 2] = b / s;
    out[o + 3] = (2 * g - r - b) / s;
    out[o + 4] = Math.min(3, gray[i] / med);
    out[o + 5] = g / s - mg;
    out[o + 6] = r / s - mr;
    out[o + 7] = mx ? (mx - mn) / mx : 0;
    out[o + 8] = Math.cos(hue); out[o + 9] = Math.sin(hue);
    out[o + 10] = box(x, y, 1);
    out[o + 11] = box(x, y, 3);
  }
  return { X: out, F };
}

/** 3×3 majority vote, so labels follow crowns instead of single noisy pixels. */
export function smoothLabels(labels, w, h, classes = 3) {
  const out = new Uint8Array(labels.length);
  const votes = new Uint8Array(classes);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    votes.fill(0);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && xx >= 0 && yy < h && xx < w) votes[labels[yy * w + xx]]++;
    }
    let best = labels[y * w + x];
    for (let k = 0; k < classes; k++) if (votes[k] > votes[best]) best = k;
    out[y * w + x] = best;
  }
  return out;
}

/** Tiny two-layer network trained with Adam; small enough to train in a second. */
export function trainClassifier(samples, labels, F, { hidden = 16, epochs = 300, classes = 3, seed = 3 } = {}) {
  const rand = mulberry32(seed);
  const n = labels.length;
  const mean = new Float32Array(F), sd = new Float32Array(F);
  for (let i = 0; i < n; i++) for (let f = 0; f < F; f++) mean[f] += samples[i * F + f] / n;
  for (let i = 0; i < n; i++) for (let f = 0; f < F; f++) sd[f] += (samples[i * F + f] - mean[f]) ** 2 / n;
  for (let f = 0; f < F; f++) sd[f] = Math.sqrt(sd[f]) || 1;
  const W1 = Float32Array.from({ length: F * hidden }, () => (rand() - 0.5) * 0.6);
  const b1 = new Float32Array(hidden);
  const W2 = Float32Array.from({ length: hidden * classes }, () => (rand() - 0.5) * 0.6);
  const b2 = new Float32Array(classes);
  const params = [W1, b1, W2, b2];
  const m = params.map((p) => new Float32Array(p.length));
  const v = params.map((p) => new Float32Array(p.length));
  const lr = 0.02, B1 = 0.9, B2 = 0.999;
  const xs = new Float32Array(F), hdn = new Float32Array(hidden), out = new Float32Array(classes);
  // class weights keep a short stroke from being drowned by a long one
  const counts = new Float32Array(classes);
  for (const l of labels) counts[l]++;
  const cw = Array.from(counts, (c) => (c ? n / (classes * c) : 0));
  for (let ep = 1; ep <= epochs; ep++) {
    const g = params.map((p) => new Float32Array(p.length));
    for (let i = 0; i < n; i++) {
      for (let f = 0; f < F; f++) xs[f] = (samples[i * F + f] - mean[f]) / sd[f];
      for (let j = 0; j < hidden; j++) {
        let s = b1[j];
        for (let f = 0; f < F; f++) s += xs[f] * W1[f * hidden + j];
        hdn[j] = Math.tanh(s);
      }
      let mx = -Infinity;
      for (let k = 0; k < classes; k++) {
        let s = b2[k];
        for (let j = 0; j < hidden; j++) s += hdn[j] * W2[j * classes + k];
        out[k] = s; if (s > mx) mx = s;
      }
      let z = 0;
      for (let k = 0; k < classes; k++) { out[k] = Math.exp(out[k] - mx); z += out[k]; }
      const w = cw[labels[i]] / n;
      for (let k = 0; k < classes; k++) {
        const d = (out[k] / z - (k === labels[i] ? 1 : 0)) * w;
        g[3][k] += d;
        for (let j = 0; j < hidden; j++) g[2][j * classes + k] += d * hdn[j];
      }
      for (let j = 0; j < hidden; j++) {
        let d = 0;
        for (let k = 0; k < classes; k++) d += ((out[k] / z - (k === labels[i] ? 1 : 0)) * w) * W2[j * classes + k];
        d *= 1 - hdn[j] * hdn[j];
        g[1][j] += d;
        for (let f = 0; f < F; f++) g[0][f * hidden + j] += d * xs[f];
      }
    }
    params.forEach((p, pi) => {
      for (let q = 0; q < p.length; q++) {
        m[pi][q] = B1 * m[pi][q] + (1 - B1) * g[pi][q];
        v[pi][q] = B2 * v[pi][q] + (1 - B2) * g[pi][q] ** 2;
        p[q] -= (lr * (m[pi][q] / (1 - B1 ** ep))) / (Math.sqrt(v[pi][q] / (1 - B2 ** ep)) + 1e-8);
      }
    });
  }
  return { W1, b1, W2, b2, mean, sd, F, hidden, classes };
}

export function classify(model, X, n) {
  const { W1, b1, W2, b2, mean, sd, F, hidden, classes } = model;
  const labels = new Uint8Array(n);
  const hdn = new Float32Array(hidden);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < hidden; j++) {
      let s = b1[j];
      for (let f = 0; f < F; f++) s += ((X[i * F + f] - mean[f]) / sd[f]) * W1[f * hidden + j];
      hdn[j] = Math.tanh(s);
    }
    let best = 0, bv = -Infinity;
    for (let k = 0; k < classes; k++) {
      let s = b2[k];
      for (let j = 0; j < hidden; j++) s += hdn[j] * W2[j * classes + k];
      if (s > bv) { bv = s; best = k; }
    }
    labels[i] = best;
  }
  return labels;
}
