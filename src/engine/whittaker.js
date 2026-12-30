// Whittaker smoother on a daily grid (Eilers 2003). It balances closeness to weighted, unevenly
// spaced observations against roughness, so gaps are filled and the curve never breaks.

/** Minimises sum(w (y - z)^2) + lambda * sum(second difference of z)^2. */
export function whittaker(y, w, lambda) {
  const n = y.length;
  if (n < 3) return y.slice();
  // banded LDL' of W + lambda D'D, two bands above the diagonal
  const d = new Float64Array(n), e = new Float64Array(n), f = new Float64Array(n), z = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const inner = (i >= 2 ? 1 : 0) + (i >= 1 && i <= n - 2 ? 4 : 0) + (i <= n - 3 ? 1 : 0);
    const next = i <= n - 2 ? -2 * ((i >= 1 ? 1 : 0) + (i <= n - 3 ? 1 : 0)) : 0;
    const far = i <= n - 3 ? 1 : 0;
    const e1 = i >= 1 ? e[i - 1] : 0, f2 = i >= 2 ? f[i - 2] : 0;
    d[i] = w[i] + lambda * inner - (i >= 1 ? e1 * e1 * d[i - 1] : 0) - (i >= 2 ? f2 * f2 * d[i - 2] : 0);
    e[i] = (lambda * next - (i >= 1 ? e1 * f[i - 1] * d[i - 1] : 0)) / d[i];
    f[i] = (lambda * far) / d[i];
    z[i] = w[i] * y[i] - (i >= 1 ? e1 * z[i - 1] : 0) - (i >= 2 ? f2 * z[i - 2] : 0);
  }
  for (let i = 0; i < n; i++) z[i] /= d[i];
  for (let i = n - 2; i >= 0; i--) z[i] -= e[i] * z[i + 1] + (i <= n - 3 ? f[i] * z[i + 2] : 0);
  return Array.from(z);
}

/**
 * Daily curve through satellite observations [{t, v, w}] that leans to the upper ones, because
 * cloud and haze only ever lower a vegetation index (Chen et al. 2004).
 */
export function smoothUpper(points, { lambda = 500, below = 0.4, passes = 4 } = {}) {
  const t0 = Math.floor(points[0].t), n = Math.floor(points.at(-1).t) - t0 + 1;
  const at = points.map((p) => Math.floor(p.t) - t0);
  let z = null;
  for (let pass = 0; pass <= passes; pass++) {
    const y = new Array(n).fill(0), w = new Array(n).fill(0);
    points.forEach((p, k) => {
      const i = at[k];
      const wi = p.w * (z && p.v < z[i] ? below : 1);
      y[i] = (y[i] * w[i] + p.v * wi) / (w[i] + wi);
      w[i] += wi;
    });
    z = whittaker(y, w, lambda);
  }
  return z.map((v, i) => ({ t: t0 + i, v }));
}
