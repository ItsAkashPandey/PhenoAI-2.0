import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { curves, fitModel } from '../src/engine/models.js';
const beck = curves.beck;
import { phenometrics } from '../src/engine/phenology.js';
import { analyze } from '../src/engine/analyze.js';
import { dayNumber, dayToISO, detectSeasons } from '../src/engine/series.js';

test('recovers a synthetic double logistic', () => {
  const p = [0.33, 0.46, 0.15, 90, 0.08, 230];
  const x = [], y = [];
  let s = 1;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 0.01;
  for (let d = 0; d < 330; d += 3) { x.push(d); y.push(beck(d, p) + rnd()); }
  for (const id of ['beck', 'elmore', 'zhang', 'gauss', 'gam', 'sg']) {
    const f = fitModel(id, x, y);
    assert.ok(f, id);
    assert.ok(f.r2 > 0.97, `${id} r2 ${f.r2}`);
    const m = phenometrics(f.gridX, f.gridY, { method: 'threshold', threshold: 0.5 });
    assert.ok(Math.abs(m.sos - 90) < 6, `${id} sos ${m.sos}`);
    assert.ok(Math.abs(m.eos - 230) < 8, `${id} eos ${m.eos}`);
  }
});

test('auto seasons split a double-cropping record', () => {
  const st = JSON.parse(readFileSync('public/data/stations/kvk-p2.json', 'utf8'));
  const pts = st.dates.map((d, i) => ({ t: dayNumber(d), v: st.gcc_90[i] }));
  const seasons = detectSeasons(pts, { mode: 'auto' });
  console.log(seasons.map((s) => `${dayToISO(s.t0)}→${dayToISO(s.t1)} ${s.label} ${s.complete}`));
  assert.ok(seasons.length >= 2);
  const r = analyze(pts, { uncertainty: true });
  for (const s of r.seasons) {
    const f = s.fits[s.best];
    console.log(s.label, s.best, f.r2.toFixed(3), 'SOS', dayToISO(f.metrics.sos ?? 0), 'POS', dayToISO(f.metrics.pos), 'EOS', dayToISO(f.metrics.eos ?? 0), s.ci && s.ci.sos && (s.ci.sos[1]-s.ci.sos[0]).toFixed(1));
  }
});

test('stroke-trained classifier separates look-alike vegetation by colour and texture, not position', async () => {
  const { pixelFeatures, trainClassifier, classify, smoothLabels } = await import('../src/engine/vision.js');
  const W = 80, H = 60, N = W * H;
  let seed = 9;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // two vegetation types interleaved in checker blocks (so position cannot help), plus sky on top
  const truth = new Uint8Array(N);
  const rgb = new Uint8Array(N * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    let c;
    if (y < 10) c = 2; else c = ((Math.floor(x / 10) + Math.floor(y / 10)) % 2) ? 1 : 0;
    truth[i] = c;
    const n = (rnd() - 0.5);
    const [r, g, b] = c === 2 ? [190, 195, 205] : c === 0 ? [70, 120, 50] : [95, 110, 45];
    const tex = c === 1 ? 45 * n : 8 * n; // "other" is coarser, like needle tufts against broad leaves
    rgb[i * 3] = Math.max(0, Math.min(255, r + tex)); rgb[i * 3 + 1] = Math.max(0, Math.min(255, g + tex)); rgb[i * 3 + 2] = Math.max(0, Math.min(255, b + tex));
  }
  const f = pixelFeatures(rgb, W, H);
  // label only a few blocks, as a user would paint a few crowns
  const picks = [];
  for (let i = 0; i < N; i++) { const x = i % W, y = Math.floor(i / W); if ((x < 20 && y >= 10 && y < 30) || (y < 10 && x < 30)) picks.push(i); }
  const X = new Float32Array(picks.length * f.F);
  picks.forEach((p, j) => X.set(f.X.subarray(p * f.F, p * f.F + f.F), j * f.F));
  const model = trainClassifier(X, picks.map((p) => truth[p]), f.F);
  const lab = smoothLabels(classify(model, f.X, N), W, H);
  let ok = 0;
  for (let i = 0; i < N; i++) if (lab[i] === truth[i]) ok++;
  assert.ok(ok / N > 0.85, `accuracy ${(ok / N).toFixed(3)}`);
});

test('parameter standard errors shrink with less noise and cover the truth', async () => {
  const { fitModel, curves } = await import('../src/engine/models.js');
  const truth = [0.33, 0.46, 0.15, 90, 0.08, 230];
  const run = (amp) => {
    let s = 3;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * amp;
    const x = [], y = [];
    for (let d = 0; d < 330; d += 2) { x.push(d); y.push(curves.beck(d, truth) + rnd()); }
    return fitModel('beck', x, y);
  };
  const noisy = run(0.02), clean = run(0.005);
  assert.ok(noisy.se[3] > clean.se[3], 'SOS midpoint SE should grow with noise');
  assert.ok(noisy.ci[3][0] < 90 && noisy.ci[3][1] > 90, `CI ${noisy.ci[3]} should cover 90`);
});
