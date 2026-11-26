// Per-image measurements on small RGB thumbnails: colour indices inside a
// mask, image quality cues, polygon rasterising and automatic vegetation ROIs.

export const INDICES = [
  { id: 'gcc', name: 'GCC', long: 'Green chromatic coordinate', formula: 'G / (R + G + B)' },
  { id: 'rcc', name: 'RCC', long: 'Red chromatic coordinate', formula: 'R / (R + G + B)' },
  { id: 'bcc', name: 'BCC', long: 'Blue chromatic coordinate', formula: 'B / (R + G + B)' },
  { id: 'exg', name: 'ExG', long: 'Excess green', formula: '2g − r − b' },
  { id: 'grvi', name: 'GRVI', long: 'Green–red vegetation index', formula: '(G − R) / (G + R)' },
];

/** rgb: Uint8Array of packed RGB triplets; mask: Uint8Array (0/1) or null. */
export function colourIndices(rgb, mask) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0, p = 0; p < rgb.length; i++, p += 3) {
    if (mask && !mask[i]) continue;
    r += rgb[p]; g += rgb[p + 1]; b += rgb[p + 2]; n++;
  }
  if (!n) return null;
  const tot = r + g + b || 1;
  const gcc = g / tot;
  const rcc = r / tot;
  const bcc = b / tot;
  return { gcc, rcc, bcc, exg: 2 * gcc - rcc - bcc, grvi: (g - r) / (g + r || 1), bright: tot / (3 * n), px: n };
}

export function quality(rgb, w, h) {
  const n = w * h;
  const gray = new Float32Array(n);
  let sum = 0, sum2 = 0, clip = 0, snow = 0, sat = 0;
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
    const v = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = v; sum += v; sum2 += v * v;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const s = mx ? (mx - mn) / mx : 0;
    sat += s;
    if (mx >= 250) clip++;
    if (mx > 200 && s < 0.12) snow++;
  }
  const mean = sum / n;
  let lap = 0, lap2 = 0, m = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const L = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
      lap += L; lap2 += L * L; m++;
    }
  }
  return {
    brightness: mean,
    contrast: Math.sqrt(Math.max(0, sum2 / n - mean * mean)),
    sharpness: m ? lap2 / m - (lap / m) ** 2 : 0,
    saturation: sat / n,
    clipped: clip / n,
    snow: snow / n,
  };
}

/** Flag frames against the series' own typical values, so one rule fits many cameras. */
export function qualityFlags(metrics, rules = {}) {
  const r = { dark: 45, clipped: 0.25, blurRatio: 0.35, fogRatio: 0.45, snow: 0.3, ...rules };
  const med = (k) => {
    const s = metrics.map((m) => m[k]).filter(Number.isFinite).sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] || 0;
  };
  const sharpRef = med('sharpness');
  const contrastRef = med('contrast');
  return metrics.map((m) => {
    const flags = [];
    if (m.brightness < r.dark) flags.push('dark');
    if (m.clipped > r.clipped) flags.push('overexposed');
    if (m.sharpness < r.blurRatio * sharpRef) flags.push('blurred');
    if (m.contrast < r.fogRatio * contrastRef && m.saturation < 0.18) flags.push('fog');
    if (m.snow > r.snow) flags.push('snow');
    return flags;
  });
}

/** Even–odd scanline fill of a polygon given in 0..1 image coordinates. */
export function rasterPolygon(points, w, h) {
  const mask = new Uint8Array(w * h);
  if (!points || points.length < 3) return mask;
  const pts = points.map(([x, y]) => [x * w, y * h]);
  for (let y = 0; y < h; y++) {
    const cy = y + 0.5;
    const xs = [];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if ((yi > cy) !== (yj > cy)) xs.push(xi + ((cy - yi) / (yj - yi)) * (xj - xi));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const a = Math.max(0, Math.ceil(xs[k] - 0.5));
      const b = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = a; x <= b; x++) mask[y * w + x] = 1;
    }
  }
  return mask;
}

function otsu(values) {
  const bins = 128;
  let lo = Infinity, hi = -Infinity;
  for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!(hi > lo)) return lo;
  const hist = new Float64Array(bins);
  for (const v of values) hist[Math.min(bins - 1, Math.floor(((v - lo) / (hi - lo)) * bins))]++;
  const total = values.length;
  let sumAll = 0;
  for (let i = 0; i < bins; i++) sumAll += i * hist[i];
  let wB = 0, sumB = 0, best = 0, th = 0;
  for (let i = 0; i < bins; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; th = i; }
  }
  return lo + ((th + 0.5) / bins) * (hi - lo);
}

/**
 * Vegetation mask by excess-green + Otsu, split into k spatial zones by
 * k-means — the browser counterpart of PhenoAI's segmentation + clustering step.
 */
export function autoRois(rgb, w, h, k = 3) {
  const n = w * h;
  const exg = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const s = rgb[p] + rgb[p + 1] + rgb[p + 2] || 1;
    exg[i] = (2 * rgb[p + 1] - rgb[p] - rgb[p + 2]) / s;
  }
  const th = otsu(exg);
  let veg = new Uint8Array(n);
  for (let i = 0; i < n; i++) veg[i] = exg[i] > th ? 1 : 0;
  // one majority pass to remove speckle
  const clean = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let c = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) c += veg[(y + dy) * w + x + dx];
    clean[y * w + x] = c >= 5 ? 1 : 0;
  }
  veg = clean;
  const idx = [];
  for (let i = 0; i < n; i++) if (veg[i]) idx.push(i);
  if (idx.length < 50) return { vegetation: veg, zones: [], threshold: th };
  const feat = (i) => [(i % w) / w, Math.floor(i / w) / h];
  // deterministic k-means++ style seeding
  const centres = [feat(idx[Math.floor(idx.length / 2)])];
  while (centres.length < k) {
    let far = idx[0], fd = -1;
    for (let j = 0; j < idx.length; j += 7) {
      const f = feat(idx[j]);
      const d = Math.min(...centres.map((c) => (c[0] - f[0]) ** 2 + (c[1] - f[1]) ** 2));
      if (d > fd) { fd = d; far = idx[j]; }
    }
    centres.push(feat(far));
  }
  const label = new Uint8Array(n).fill(255);
  for (let iter = 0; iter < 12; iter++) {
    const acc = centres.map(() => [0, 0, 0]);
    for (const i of idx) {
      const f = feat(i);
      let bi = 0, bd = Infinity;
      centres.forEach((c, ci) => {
        const d = (c[0] - f[0]) ** 2 + (c[1] - f[1]) ** 2;
        if (d < bd) { bd = d; bi = ci; }
      });
      label[i] = bi;
      acc[bi][0] += f[0]; acc[bi][1] += f[1]; acc[bi][2]++;
    }
    centres.forEach((c, ci) => { if (acc[ci][2]) { c[0] = acc[ci][0] / acc[ci][2]; c[1] = acc[ci][1] / acc[ci][2]; } });
  }
  const zones = centres.map((c, ci) => {
    const m = new Uint8Array(n);
    let count = 0;
    for (const i of idx) if (label[i] === ci) { m[i] = 1; count++; }
    return { mask: m, share: count / n, centre: c };
  }).filter((z) => z.share > 0.01).sort((a, b) => a.centre[1] - b.centre[1]);
  return { vegetation: veg, zones, threshold: th };
}

/** Mask -> compact run-length string, for saving ROIs in project files. */
export function encodeMask(mask) {
  const runs = [];
  let cur = 0, len = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === cur) len++;
    else { runs.push(len); cur = mask[i]; len = 1; }
  }
  runs.push(len);
  return runs.join('.');
}

export function decodeMask(str, size) {
  const m = new Uint8Array(size);
  let pos = 0, cur = 0;
  for (const r of str.split('.').map(Number)) { if (cur) m.fill(1, pos, pos + r); pos += r; cur ^= 1; }
  return m;
}
