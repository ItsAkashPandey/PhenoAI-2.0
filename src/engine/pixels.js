// Per-image measurements on small RGB thumbnails: image quality cues and polygon rasterising.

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

export function decodeMask(str, size) {
  const m = new Uint8Array(size);
  let pos = 0, cur = 0;
  for (const r of str.split('.').map(Number)) { if (cur) m.fill(1, pos, pos + r); pos += r; cur ^= 1; }
  return m;
}
