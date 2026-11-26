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
