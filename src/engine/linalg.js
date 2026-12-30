// Small dense linear algebra and a bounded Levenberg–Marquardt solver.
// Sizes here are tiny (≤ 60 unknowns), so clarity beats cleverness.

export function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-14) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

export function invert(A) {
  const n = A.length;
  const out = [];
  for (let j = 0; j < n; j++) {
    const e = new Array(n).fill(0);
    e[j] = 1;
    const col = solve(A, e);
    if (!col) return null;
    out.push(col);
  }
  return A.map((_, i) => out.map((col) => col[i]));
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Bounded Levenberg–Marquardt least squares.
 * f(t, p) -> model value. Bounds are enforced by projection after each step,
 * which is crude but dependable for the well-scaled phenology models here.
 */
export function levenbergMarquardt(f, x, y, p0, opts = {}) {
  const { lower = p0.map(() => -Infinity), upper = p0.map(() => Infinity), maxIter = 200, tol = 1e-8 } = opts;
  const n = x.length;
  const m = p0.length;
  let p = p0.map((v, i) => clamp(v, lower[i], upper[i]));
  let r = new Float64Array(n), rn = new Float64Array(n);
  const J = new Float64Array(n * m);
  const residuals = (pp, out) => {
    let c = 0;
    for (let i = 0; i < n; i++) { const v = y[i] - f(x[i], pp); out[i] = v; c += Number.isFinite(v) ? v * v : 1e6; }
    return c;
  };
  let cost = residuals(p, r);
  let lambda = 1e-3;
  let iter = 0;
  let converged = false;

  for (; iter < maxIter; iter++) {
    // numeric Jacobian (central differences, scaled step)
    for (let j = 0; j < m; j++) {
      const h = 1e-6 * Math.max(1, Math.abs(p[j]));
      const pp = p.slice(); pp[j] += h;
      const pm = p.slice(); pm[j] -= h;
      for (let i = 0; i < n; i++) J[i * m + j] = (f(x[i], pp) - f(x[i], pm)) / (2 * h);
    }
    const JTJ = Array.from({ length: m }, () => new Array(m).fill(0));
    const JTr = new Array(m).fill(0);
    for (let i = 0; i < n; i++) {
      const o = i * m;
      for (let a = 0; a < m; a++) {
        const v = J[o + a];
        JTr[a] += v * r[i];
        for (let b2 = a; b2 < m; b2++) JTJ[a][b2] += v * J[o + b2];
      }
    }
    for (let a = 0; a < m; a++) for (let b2 = 0; b2 < a; b2++) JTJ[a][b2] = JTJ[b2][a];

    let improved = false;
    for (let tries = 0; tries < 10; tries++) {
      const A = JTJ.map((row, i) => row.map((v, j) => (i === j ? v + lambda * (v || 1e-9) : v)));
      const delta = solve(A, JTr);
      if (!delta) { lambda *= 10; continue; }
      const pn = p.map((v, i) => clamp(v + delta[i], lower[i], upper[i]));
      const cn = residuals(pn, rn);
      if (cn < cost) {
        const rel = (cost - cn) / Math.max(cost, 1e-30);
        p = pn; cost = cn;
        [r, rn] = [rn, r];
        lambda = Math.max(lambda / 3, 1e-12);
        improved = true;
        if (rel < tol) converged = true;
        break;
      }
      lambda *= 8;
    }
    if (!improved || converged) { converged = true; break; }
  }
  return { params: p, rss: cost, iterations: iter, converged };
}

/** Eigenvalues and vectors (columns of V) of a small symmetric matrix by cyclic Jacobi rotations. */
export function eigenSymmetric(M, sweeps = 12) {
  const n = M.length;
  const A = M.map((r) => Float64Array.from(r));
  const V = Array.from({ length: n }, (_, i) => { const r = new Float64Array(n); r[i] = 1; return r; });
  for (let s = 0; s < sweeps; s++) {
    let off = 0, diag = 0;
    for (let i = 0; i < n; i++) { diag += A[i][i] ** 2; for (let j = i + 1; j < n; j++) off += A[i][j] ** 2; }
    if (off <= 1e-22 * (diag || 1)) break;
    for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) {
      const apq = A[p][q];
      if (Math.abs(apq) < 1e-300) continue;
      const th = (A[q][q] - A[p][p]) / (2 * apq);
      const t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), sn = t * c;
      for (let k = 0; k < n; k++) { const u = A[k][p], w = A[k][q]; A[k][p] = c * u - sn * w; A[k][q] = sn * u + c * w; }
      const Ap = A[p], Aq = A[q];
      for (let k = 0; k < n; k++) { const u = Ap[k], w = Aq[k]; Ap[k] = c * u - sn * w; Aq[k] = sn * u + c * w; }
      for (let k = 0; k < n; k++) { const u = V[k][p], w = V[k][q]; V[k][p] = c * u - sn * w; V[k][q] = sn * u + c * w; }
    }
  }
  return { values: A.map((r, i) => r[i]), vectors: V };
}

/**
 * Standard errors of fitted parameters from the Jacobian at the optimum
 * (cov = s² (JᵀJ)⁻¹, s² = RSS / (n − p)), as nonlinear-regression tools report them.
 * Parameters pinned at a bound get no standard error.
 */
export function parameterErrors(f, x, y, params, lower = [], upper = []) {
  const n = x.length, m = params.length;
  if (n <= m) return params.map(() => null);
  const J = x.map(() => new Array(m));
  for (let j = 0; j < m; j++) {
    const h = 1e-6 * Math.max(1, Math.abs(params[j]));
    const pp = params.slice(); pp[j] += h;
    const pm = params.slice(); pm[j] -= h;
    for (let i = 0; i < n; i++) J[i][j] = (f(x[i], pp) - f(x[i], pm)) / (2 * h);
  }
  const JTJ = Array.from({ length: m }, (_, a) => Array.from({ length: m }, (_, b) => J.reduce((s, row) => s + row[a] * row[b], 0)));
  const inv = invert(JTJ);
  if (!inv) return params.map(() => null);
  const rss = x.reduce((s, t, i) => s + (y[i] - f(t, params)) ** 2, 0);
  const s2 = rss / (n - m);
  return params.map((v, j) => {
    const atBound = (lower[j] != null && Math.abs(v - lower[j]) < 1e-9 * Math.max(1, Math.abs(v))) || (upper[j] != null && Math.abs(v - upper[j]) < 1e-9 * Math.max(1, Math.abs(v)));
    const varj = s2 * inv[j][j];
    return atBound || !(varj >= 0) ? null : Math.sqrt(varj);
  });
}

/** Two-sided 97.5% Student t quantile (good to 3 decimals for df ≥ 3). */
export function t975(df) {
  if (!(df > 0)) return NaN;
  const z = 1.959964;
  const g1 = (z ** 3 + z) / 4, g2 = (5 * z ** 5 + 16 * z ** 3 + 3 * z) / 96, g3 = (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / 384;
  return z + g1 / df + g2 / df ** 2 + g3 / df ** 3;
}

export function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function median(values) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  return quantile(s, 0.5);
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
