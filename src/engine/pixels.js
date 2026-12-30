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
  // a bright cloudy sky is neither overexposure nor snow, so both are judged on the lower 60% of the frame
  const ground = Math.floor(h * 0.4) * w;
  const gray = new Float32Array(n);
  let sum = 0, sum2 = 0, clip = 0, snow = 0, sat = 0, sr = 0, sg = 0, sb = 0;
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
    const v = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = v; sum += v; sum2 += v * v;
    sr += r; sg += g; sb += b;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const s = mx ? (mx - mn) / mx : 0;
    sat += s;
    if (i < ground) continue;
    if (mx >= 250) clip++;
    if (mx > 200 && s < 0.12) snow++;
  }
  const mean = sum / n;
  const tot = sr + sg + sb || 1;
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
    clipped: clip / (n - ground),
    snow: snow / (n - ground),
    red: sr / tot, green: sg / tot, blue: sb / tot,
  };
}

export const RULES = { dark: 45, clipped: 0.25, blurRatio: 0.35, fogRatio: 0.45, snow: 0.3, castRatio: 0.45 };

/**
 * Flag frames against the series' own typical values, so one rule fits many cameras.
 * Frames with a colour fault (a channel lost in the sensor or in transfer, or a night-mode
 * grey frame) are found first and kept out of those typical values.
 */
export function qualityFlags(metrics, rules = {}, { colour = true } = {}) {
  const r = { ...RULES, ...rules };
  const med = (list, k) => {
    const s = list.map((m) => m[k]).filter(Number.isFinite).sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] || 0;
  };
  const share = Object.fromEntries(['red', 'green', 'blue'].map((k) => [k, med(metrics, k)]));
  const satAll = med(metrics, 'saturation');
  const cast = metrics.map((m) => colour && m.red != null && m.brightness >= r.dark / 2
    && (['red', 'green', 'blue'].some((k) => m[k] < r.castRatio * share[k]) || (satAll > 0.08 && m.saturation < 0.02)));
  const good = metrics.filter((_, i) => !cast[i]);
  const sharpRef = med(good, 'sharpness');
  const contrastRef = med(good, 'contrast');
  const satRef = med(good, 'saturation');
  return metrics.map((m, i) => {
    const flags = [];
    if (cast[i]) flags.push('cast');
    if (m.brightness < r.dark) flags.push('dark');
    if (m.clipped > r.clipped) flags.push('overexposed');
    if (m.sharpness < r.blurRatio * sharpRef) flags.push('blurred');
    // haze washes out colour and fine detail together, often before overall contrast drops
    const washed = m.saturation < 0.65 * satRef && m.sharpness < r.fogRatio * sharpRef;
    if (!cast[i] && ((m.contrast < r.fogRatio * contrastRef && m.saturation < 0.18) || (colour && washed))) flags.push('fog');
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

/** Vegetation pixels by normalised excess green, Otsu threshold and one majority pass. */
export function vegetationMask(rgb, w, h) {
  const n = w * h;
  const exg = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const s = rgb[p] + rgb[p + 1] + rgb[p + 2] || 1;
    exg[i] = (2 * rgb[p + 1] - rgb[p] - rgb[p + 2]) / s;
  }
  const th = otsu(exg);
  const veg = new Uint8Array(n);
  for (let i = 0; i < n; i++) veg[i] = exg[i] > th ? 1 : 0;
  return { mask: majority(veg, w, h), threshold: th };
}

export function majority(m, w, h) {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let c = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) c += m[(y + dy) * w + x + dx];
    out[y * w + x] = c >= 5 ? 1 : 0;
  }
  return out;
}

/**
 * Split a vegetation mask into k regions with k-means, as in PhenoAI (k = 5 for forest
 * canopies) and the PlanetScope wheat study (k = 20 for a crop field). Features are pixel
 * position plus, when colourWeight > 0, chromaticity, so a region stays compact but can
 * follow a crown or a crop strip. Returns a label image (255 = not vegetation) and stats.
 */
export function kmeansRegions(mask, rgb, w, h, k = 5, { colourWeight = 0.25, iterations = 16 } = {}) {
  const idx = [];
  for (let i = 0; i < w * h; i++) if (mask[i]) idx.push(i);
  const labels = new Uint8Array(w * h).fill(255);
  if (idx.length < k * 10) return { labels, clusters: [] };
  const D = 4;
  const F = new Float32Array(idx.length * D);
  idx.forEach((i, j) => {
    const p = i * 3;
    const s = rgb[p] + rgb[p + 1] + rgb[p + 2] || 1;
    F[j * D] = (i % w) / w;
    F[j * D + 1] = Math.floor(i / w) / h;
    F[j * D + 2] = (rgb[p + 1] / s - 0.33) * 4 * colourWeight;
    F[j * D + 3] = (rgb[p] / s - 0.33) * 4 * colourWeight;
  });
  const dist = (j, c) => { let d = 0; for (let q = 0; q < D; q++) { const e = F[j * D + q] - c[q]; d += e * e; } return d; };
  // k-means++ seeding with a fixed generator so results repeat
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const C = [Array.from(F.subarray(Math.floor(idx.length / 2) * D, Math.floor(idx.length / 2) * D + D))];
  const dmin = new Float32Array(idx.length).fill(Infinity);
  while (C.length < k) {
    let sum = 0;
    for (let j = 0; j < idx.length; j++) { const d = dist(j, C[C.length - 1]); if (d < dmin[j]) dmin[j] = d; sum += dmin[j]; }
    let r = rnd() * sum, pick = 0;
    for (let j = 0; j < idx.length; j++) { r -= dmin[j]; if (r <= 0) { pick = j; break; } }
    C.push(Array.from(F.subarray(pick * D, pick * D + D)));
  }
  const lab = new Uint8Array(idx.length);
  for (let it = 0; it < iterations; it++) {
    const acc = C.map(() => new Float64Array(D + 1));
    let moved = 0;
    for (let j = 0; j < idx.length; j++) {
      let bi = 0, bd = Infinity;
      for (let c = 0; c < k; c++) { const d = dist(j, C[c]); if (d < bd) { bd = d; bi = c; } }
      if (lab[j] !== bi) moved++;
      lab[j] = bi;
      const a = acc[bi];
      for (let q = 0; q < D; q++) a[q] += F[j * D + q];
      a[D]++;
    }
    C.forEach((c, ci) => { const a = acc[ci]; if (a[D]) for (let q = 0; q < D; q++) c[q] = a[q] / a[D]; });
    if (it > 2 && moved < idx.length * 0.002) break;
  }
  const stats = C.map(() => ({ n: 0, sx: 0, sy: 0, edge: 0, g: 0 }));
  const em = 0.03;
  idx.forEach((i, j) => {
    const c = lab[j];
    labels[i] = c;
    const x = (i % w) / w, y = Math.floor(i / w) / h;
    const s = stats[c];
    s.n++; s.sx += x; s.sy += y;
    if (x < em || x > 1 - em || y < em || y > 1 - em) s.edge++;
    const p = i * 3;
    s.g += rgb[p + 1] / (rgb[p] + rgb[p + 1] + rgb[p + 2] || 1);
  });
  const clusters = stats.map((s, id) => ({
    id, share: s.n / (w * h), cx: s.n ? s.sx / s.n : 0, cy: s.n ? s.sy / s.n : 0, edge: s.n ? s.edge / s.n : 0, gcc: s.n ? s.g / s.n : 0, n: s.n,
  }));
  return { labels, clusters };
}

/**
 * Suggest regions the way the wheat study chose its four ROIs: central, away from the
 * frame edges, large enough to average out single plants.
 */
export function suggestRegions(clusters, k) {
  const want = Math.max(1, Math.round(k * 0.2));
  const minShare = Math.max(...clusters.map((c) => c.share)) * 0.25;
  return clusters
    .filter((c) => c.n && c.share >= minShare)
    .map((c) => ({ id: c.id, score: (1 - Math.hypot(c.cx - 0.5, c.cy - 0.55) / 0.75) * (1 - c.edge * 3) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, want)
    .map((c) => c.id);
}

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
