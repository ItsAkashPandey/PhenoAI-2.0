// Image-side helpers that go beyond colour means: decoding pseudo-colour NDVI
// frames and detecting camera field-of-view shifts.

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
// Phase correlation of gradient-magnitude images. Gradients ignore overall
// brightness, the Hann window stops the frame border from dominating, and the
// normalised cross-power spectrum gives one sharp peak at the translation,
// so shifts of up to a quarter of the frame are found to a tenth of a pixel.

const N = 128;

function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

function fft2(re, im, inverse) {
  const r = new Float64Array(N), i = new Float64Array(N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) { r[x] = re[y * N + x]; i[x] = im[y * N + x]; }
    fft(r, i, inverse);
    for (let x = 0; x < N; x++) { re[y * N + x] = r[x]; im[y * N + x] = i[x]; }
  }
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) { r[y] = re[y * N + x]; i[y] = im[y * N + x]; }
    fft(r, i, inverse);
    for (let y = 0; y < N; y++) { re[y * N + x] = r[y]; im[y * N + x] = i[y]; }
  }
}

/** Windowed gradient field of a frame on a 128-wide grid, in the frequency domain. */
export function shiftField(rgb, w, h) {
  const gw = N, gh = Math.min(N, Math.max(8, Math.round((h / w) * N)));
  const g = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const sx = Math.min(w - 1, Math.floor(((x + 0.5) / gw) * w)), sy = Math.min(h - 1, Math.floor(((y + 0.5) / gh) * h));
    const p = (sy * w + sx) * 3;
    g[y * gw + x] = rgb[p] * 0.3 + rgb[p + 1] * 0.59 + rgb[p + 2] * 0.11;
  }
  const re = new Float64Array(N * N), im = new Float64Array(N * N);
  let mean = 0;
  const mag = new Float32Array(gw * gh);
  for (let y = 1; y < gh - 1; y++) for (let x = 1; x < gw - 1; x++) {
    const i = y * gw + x;
    mag[i] = Math.hypot(g[i + 1] - g[i - 1], g[i + gw] - g[i - gw]);
    mean += mag[i];
  }
  mean /= gw * gh;
  for (let y = 0; y < gh; y++) {
    const wy = 0.5 - 0.5 * Math.cos((2 * Math.PI * y) / (gh - 1));
    for (let x = 0; x < gw; x++) {
      const wx = 0.5 - 0.5 * Math.cos((2 * Math.PI * x) / (gw - 1));
      re[y * N + x] = (mag[y * gw + x] - mean) * wx * wy;
    }
  }
  fft2(re, im, false);
  return { re, im, scale: w / gw };
}

/**
 * Translation of `img` against `ref` (both from shiftField), in pixels of the
 * frame they came from. Positive dx: the scene moved right in `img`.
 * `psr` is the peak-to-sidelobe ratio; below about 6 the match is not trusted.
 */
export function phaseShift(ref, img, maxFrac = 0.25) {
  const re = new Float64Array(N * N), im = new Float64Array(N * N);
  for (let i = 0; i < N * N; i++) {
    // conj(ref) * img, normalised to unit magnitude
    const r = ref.re[i] * img.re[i] + ref.im[i] * img.im[i];
    const q = ref.re[i] * img.im[i] - ref.im[i] * img.re[i];
    const m = Math.hypot(r, q) || 1;
    re[i] = r / m; im[i] = q / m;
  }
  fft2(re, im, true);
  const lim = Math.floor(N * maxFrac);
  const at = (x, y) => re[(((y % N) + N) % N) * N + (((x % N) + N) % N)];
  let bx = 0, by = 0, best = -Infinity;
  for (let y = -lim; y <= lim; y++) for (let x = -lim; x <= lim; x++) {
    const v = at(x, y);
    if (v > best) { best = v; bx = x; by = y; }
  }
  const sub = (m, c, p) => { const d = m - 2 * c + p; return d < 0 ? (0.5 * (m - p)) / d : 0; };
  const fx = bx + sub(at(bx - 1, by), best, at(bx + 1, by));
  const fy = by + sub(at(bx, by - 1), best, at(bx, by + 1));
  let s = 0, s2 = 0, n = 0;
  for (let y = -lim; y <= lim; y++) for (let x = -lim; x <= lim; x++) {
    if (Math.abs(x - bx) <= 3 && Math.abs(y - by) <= 3) continue;
    const v = at(x, y); s += v; s2 += v * v; n++;
  }
  const mu = s / n, sd = Math.sqrt(Math.max(1e-12, s2 / n - mu * mu));
  return { dx: fx * img.scale, dy: fy * img.scale, psr: (best - mu) / sd };
}

/**
 * Camera position for a time-ordered run of frames. Neighbouring frames look alike
 * (the canopy changes little in a day), so each frame is matched to the last good
 * frame before it rather than to a reference months away. Only clear, confirmed
 * jumps move the position: a jump must have a sharp peak and must also be found when
 * the next frame is matched, so a single odd frame cannot move the areas.
 * fieldAt(i) returns shiftField() of frame i. Returns [{dx, dy, psr, weak}] relative to refIndex.
 */
export function trackShifts(n, fieldAt, { refIndex = 0, minPsr = 5, jump = 1.5 } = {}) {
  const out = Array.from({ length: n }, () => ({ dx: 0, dy: 0, psr: 0, weak: true }));
  if (!n) return out;
  out[0] = { dx: 0, dy: 0, psr: 99, weak: false };
  let prev = 0;
  for (let i = 1; i < n; i++) {
    const r = phaseShift(fieldAt(prev), fieldAt(i));
    const base = out[prev];
    if (r.psr < minPsr) { out[i] = { dx: base.dx, dy: base.dy, psr: r.psr, weak: true }; continue; }
    let d = [0, 0];
    if (Math.hypot(r.dx, r.dy) > jump) {
      const next = i + 1 < n ? phaseShift(fieldAt(prev), fieldAt(i + 1)) : null;
      const confirmed = !next || (next.psr >= minPsr && Math.hypot(next.dx - r.dx, next.dy - r.dy) < Math.max(1, jump));
      if (!confirmed) { out[i] = { dx: base.dx, dy: base.dy, psr: r.psr, weak: true }; continue; }
      d = [r.dx, r.dy];
    }
    out[i] = { dx: base.dx + d[0], dy: base.dy + d[1], psr: r.psr, weak: false };
    prev = i;
  }
  const o = out[Math.min(n - 1, Math.max(0, refIndex))];
  const ox = o.dx, oy = o.dy;
  for (const s of out) { s.dx = Math.round((s.dx - ox) * 10) / 10; s.dy = Math.round((s.dy - oy) * 10) / 10; s.psr = Math.round(s.psr * 10) / 10; }
  return out;
}

/**
 * Running median over time, so one odd frame cannot move the areas. Frames whose
 * match was weak (fog, night, a wet lens) take the median of their trusted neighbours.
 */
export function smoothShifts(shifts, half = 2, minPsr = 6) {
  const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
  const trusted = shifts.filter((s) => s.psr == null || s.psr >= minPsr);
  const base = trusted.length >= 3 ? trusted : shifts;
  let j = 0;
  return shifts.map((s) => {
    while (j < base.length - 1 && base[j + 1].time <= s.time) j++;
    const win = base.slice(Math.max(0, j - half), j + half + 1);
    return { ...s, weak: s.psr != null && s.psr < minPsr, dx: med(win.map((w) => w.dx)), dy: med(win.map((w) => w.dy)) };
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
  const byId = new Map(shifts.map((s) => [s.id, s]));
  const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
  for (const m of merged) {
    m.dx = med(m.ids.map((id) => byId.get(id).dx));
    m.dy = med(m.ids.map((id) => byId.get(id).dy));
  }
  return merged;
}
