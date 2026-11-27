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

test('phase correlation recovers a camera shift to a fraction of a pixel, through a change in light', async () => {
  const { shiftField, phaseShift } = await import('../src/engine/vision.js');
  const W = 160, H = 120;
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // a scene wider than the frame: blobs of canopy and a few trunks
  const SW = 220, SH = 170;
  const scene = new Float32Array(SW * SH);
  for (let k = 0; k < 90; k++) {
    const cx = rnd() * SW, cy = rnd() * SH, r = 3 + rnd() * 9, v = 40 + rnd() * 160;
    for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) if ((x - cx) ** 2 + (y - cy) ** 2 < r * r) scene[y * SW + x] = v;
  }
  const frame = (ox, oy, gain) => {
    const rgb = new Uint8Array(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = Math.min(255, scene[(y + 25 - oy) * SW + (x + 30 - ox)] * gain + 20);
      rgb.set([v * 0.8, v, v * 0.6], (y * W + x) * 3);
    }
    return rgb;
  };
  const ref = shiftField(frame(0, 0, 1), W, H);
  const moved = phaseShift(ref, shiftField(frame(9, -6, 0.7), W, H));
  assert.ok(Math.abs(moved.dx - 9) < 1.4 && Math.abs(moved.dy + 6) < 1.4, `found ${moved.dx.toFixed(2)}, ${moved.dy.toFixed(2)}`);
  assert.ok(moved.psr > 6, `psr ${moved.psr.toFixed(1)}`);
  const still = phaseShift(ref, shiftField(frame(0, 0, 1.2), W, H));
  assert.ok(Math.hypot(still.dx, still.dy) < 0.6, `still ${still.dx.toFixed(2)}, ${still.dy.toFixed(2)}`);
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

test('vegetation mask and k-means regions follow the PhenoAI recipe; suggestions stay central', async () => {
  const { vegetationMask, kmeansRegions, suggestRegions } = await import('../src/engine/pixels.js');
  const w = 120, h = 90, rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    const crop = y > 20 && x > 10 && x < 110; // green field under a grey sky
    rgb[i] = crop ? 70 : 150; rgb[i + 1] = crop ? 150 + ((x * 7 + y * 3) % 20) : 150; rgb[i + 2] = crop ? 60 : 160;
  }
  const { mask } = vegetationMask(rgb, w, h);
  const share = mask.reduce((a, b) => a + b, 0) / (w * h);
  assert.ok(share > 0.6 && share < 0.8, `vegetation share ${share}`);
  for (let i = 0; i < w * h; i++) if (Math.floor(i / w) < 18) assert.equal(mask[i], 0, 'sky is not vegetation');
  const { labels, clusters } = kmeansRegions(mask, rgb, w, h, 20, { colourWeight: 0 });
  assert.equal(clusters.length, 20);
  assert.ok(clusters.every((c) => c.n > 0), 'every region has pixels');
  for (let i = 0; i < w * h; i++) if (!mask[i]) assert.equal(labels[i], 255);
  const picks = suggestRegions(clusters, 20);
  assert.equal(picks.length, 4, 'k = 20 keeps four regions, as in the wheat study');
  for (const id of picks) {
    const c = clusters[id];
    assert.ok(Math.abs(c.cx - 0.5) < 0.3 && c.edge < 0.2, `region ${id} is central`);
  }
});
