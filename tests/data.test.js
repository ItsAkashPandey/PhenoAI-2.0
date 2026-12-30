import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { quality, qualityFlags } from '../src/engine/pixels.js';
import { analyze } from '../src/engine/analyze.js';
import { phenometrics } from '../src/engine/phenology.js';
import { chooseModel } from '../src/engine/models.js';
import { dayNumber, detectSeasons, screen } from '../src/engine/series.js';
import { MODIS, PRODUCTS, blocks, fetchBlock, readSubset, toSeries } from '../src/connectors/modis.js';
import { spreadDay } from '../src/engine/nomenclature.js';
import { buildTable, isOdd } from '../src/engine/extract.js';
import { table, toCSV, workbook } from '../src/lib/xlsx.js';

const noise = (seed) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);

test('frames with a lost colour channel, fog or no light are flagged, normal ones are not', () => {
  const ok = { brightness: 120, clipped: 0.02, sharpness: 400, contrast: 50, saturation: 0.3, snow: 0, red: 0.36, green: 0.38, blue: 0.26 };
  const frames = [...Array.from({ length: 20 }, () => ({ ...ok })),
    { ...ok, red: 0.02, green: 0.57, blue: 0.41 },
    { ...ok, saturation: 0.01, red: 0.333, green: 0.334, blue: 0.333 },
    { ...ok, contrast: 15, saturation: 0.1 },
    { ...ok, brightness: 20 }];
  const flags = qualityFlags(frames);
  assert.ok(flags.slice(0, 20).every((f) => f.length === 0));
  assert.deepEqual(flags.slice(20).map((f) => f[0]), ['cast', 'cast', 'fog', 'dark']);
});

test('many faulty frames do not hide each other', () => {
  const ok = { brightness: 120, clipped: 0, sharpness: 400, contrast: 50, saturation: 0.3, snow: 0, red: 0.36, green: 0.38, blue: 0.26 };
  const frames = Array.from({ length: 100 }, (_, i) => (i % 3 ? { ...ok } : { ...ok, red: 0.03, green: 0.56, blue: 0.41, saturation: 0.8 }));
  const flags = qualityFlags(frames);
  assert.equal(flags.filter((f) => f.includes('cast')).length, 34);
  assert.equal(flags.filter((f) => !f.length).length, 66);
});

test('a noisy evergreen year stays one season, two crops a year stay two', () => {
  const rnd = noise(7);
  const t0 = dayNumber('2025-01-01');
  const forest = Array.from({ length: 330 }, (_, d) => ({ t: t0 + d, v: 0.40 + 0.015 * Math.exp(-(((d - 210) / 60) ** 2)) + rnd() * 0.05 }));
  assert.ok(detectSeasons(forest).length <= 1);
  const crop = Array.from({ length: 365 }, (_, d) => ({ t: t0 + d, v: 0.34 + 0.12 * Math.exp(-(((d - 80) / 25) ** 2)) + 0.12 * Math.exp(-(((d - 250) / 25) ** 2)) + rnd() * 0.02 }));
  assert.equal(detectSeasons(crop).length, 2);
});

test('the outlier screen drops a lone spike and keeps the top of a steep peak', () => {
  const rnd = noise(3);
  const pts = Array.from({ length: 200 }, (_, d) => ({ t: d, v: 0.35 + 0.15 * Math.exp(-(((d - 100) / 9) ** 2)) + rnd() * 0.004 }));
  pts[40].v += 0.08;
  for (const how of ['mad', 'iqr']) {
    const keep = screen(pts, how);
    assert.equal(keep[40], false, how);
    assert.ok(keep.slice(95, 106).every(Boolean), how);
  }
});

test('the simplest curve that fits as well is chosen', () => {
  const f = (id, k, aicc, r2) => ({ id, k, aicc, r2 });
  assert.equal(chooseModel({ beck: f('beck', 6, -100, 0.9), elmore: f('elmore', 7, -101, 0.9), gam: f('gam', 9, -105, 0.92) }), 'beck');
  assert.equal(chooseModel({ beck: f('beck', 6, -100, 0.6), gam: f('gam', 12, -180, 0.9) }), 'gam');
  assert.equal(chooseModel({ single: f('single', 4, -200, 0.95), beck: f('beck', 6, -100, 0.9) }, true), 'beck');
});

test('a season with a hole in it still gives ordered dates', () => {
  const rnd = noise(11);
  const t0 = dayNumber('2025-01-01');
  const pts = Array.from({ length: 330 }, (_, d) => ({ t: t0 + d, v: 0.34 + 0.12 / (1 + Math.exp(-0.12 * (d - 110))) - 0.12 / (1 + Math.exp(-0.1 * (d - 260))) + rnd() * 0.01 })).filter((p) => p.t < t0 + 180 || p.t > t0 + 205);
  const s = analyze(pts, { uncertainty: false, seasonMode: 'calendar' }).seasons[0];
  const m = s.fits[s.best].metrics;
  assert.ok(Math.abs(m.sos - (t0 + 110)) < 4, `sos ${m.sos - t0}`);
  assert.ok(Math.abs(m.eos - (t0 + 260)) < 4, `eos ${m.eos - t0}`);
});

test('MODIS requests stay within ten dates, cover the period and never cross a year', () => {
  const a = dayNumber('2025-11-20'), b = dayNumber('2026-03-05');
  const list = blocks({ step: 16 }, a, b);
  assert.ok(list.every((x) => x.days.length <= 10));
  assert.ok(list[0].days[0] <= a && list.at(-1).until > b);
  assert.ok(list.every((x) => new Date(x.days[0] * 864e5).getUTCFullYear() === new Date(x.days.at(-1) * 864e5).getUTCFullYear()));
});

const composite = (product, date, vals) => PRODUCTS[product].bands.map((band, i) => ({ band, calendar_date: date, data: [vals[i]] }));

test('NDVI joins Terra and Aqua, and cloudy composites do not pull the line down', () => {
  const start = dayNumber('2026-01-01');
  const truth = (d) => 0.45 + 0.25 * Math.sin((d / 365) * Math.PI);
  const rows = { MOD13Q1: [], MYD13Q1: [] };
  for (let d = 0, i = 0; d < 330; d += 8, i++) {
    const product = i % 2 ? 'MYD13Q1' : 'MOD13Q1';
    const cloudy = i % 5 === 3;
    rows[product].push(...composite(product, new Date((start + d) * 864e5).toISOString().slice(0, 10), [Math.round((cloudy ? 0.15 : truth(d)) * 1e4), 3000, cloudy ? 3 : 0, 0, d + 1]));
  }
  const parts = Object.entries(rows).map(([p, subset]) => [p, readSubset({ subset }, PRODUCTS[p].bands)]);
  const { points, seen, cloudy } = toSeries(MODIS.find((m) => m.id === 'ndvi'), parts);
  assert.equal(seen.length, 42);
  assert.equal(cloudy, seen.filter((p) => p.ok === false).length);
  assert.ok(cloudy >= 8);
  points.forEach((p, i) => i && assert.equal(p.t - points[i - 1].t, 1, 'one value for every day'));
  for (const p of points) assert.ok(Math.abs(p.v - truth(p.t - start)) < 0.02, `day ${p.t - start}: ${p.v}`);
});

test('one unreadable MODIS composite costs only itself', async () => {
  const block = blocks({ step: 16 }, dayNumber('2026-01-01'), dayNumber('2026-05-01'))[0];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const { startDate, endDate } = Object.fromEntries(new URL(url).searchParams);
    if (startDate <= 'A2026049' && endDate >= 'A2026049') return new Response('No file for modis_date=A2026049', { status: 400 });
    const days = block.days.filter((d) => { const c = `A2026${String(d - dayNumber('2026-01-01') + 1).padStart(3, '0')}`; return c >= startDate && c <= endDate; });
    return Response.json({ subset: days.flatMap((d) => composite('MOD13Q1', new Date(d * 864e5).toISOString().slice(0, 10), [5000, 3000, 0, 0, 1])) });
  };
  try { assert.equal((await fetchBlock('MOD13Q1', 0, 0, block)).length, 9); } finally { globalThis.fetch = real; }
});

test('images of a day are spread over the chosen hours, a single one is nearest noon', () => {
  const day = [8.25, 9.25, 10.25, 11.25, 12.25, 13.25, 14.25, 15.25].map((hour) => ({ hour }));
  assert.deepEqual(spreadDay(day, 3, [9, 16]).chosen.map((x) => x.hour), [10.25, 12.25, 15.25]);
  assert.deepEqual(spreadDay(day, 1, [9, 16]).chosen.map((x) => x.hour), [12.25]);
  assert.equal(spreadDay(day, 1, [14, 16]).chosen[0].hour, 14.25);
  assert.equal(spreadDay(day.slice(0, 2), 3, [9, 16]).chosen.length, 2);
});

test('odd colours are marked, and the white panel is used only when it shares the light of the plants', () => {
  const rnd = noise(3);
  const items = [], plants = [], panel = [];
  for (let d = 0; d < 90; d++) {
    const id = `i${d}`, warm = 1 + 0.12 * Math.sin(d / 9); // the light turns warmer and cooler
    items.push({ id, name: id, camera: 'c', type: 'RGB', time: 20000 + d + 0.5 });
    const cast = d === 30, glare = d === 50, shade = d === 60;
    plants.push({ id, r: 80 * warm, g: 100 + rnd(), b: cast ? 95 : 60, n: 500, clip: 0 });
    panel.push({ id, r: (shade ? 90 : 200) * warm, g: shade ? 90 : 200, b: shade ? 90 : 200, n: 50, clip: glare ? 0.3 : 0 });
  }
  const rows = buildTable(items, { a: plants, p: panel }, [{ id: 'a', name: 'Field', kind: 'vegetation' }, { id: 'p', name: 'Panel', kind: 'panel' }]);
  assert.deepEqual(rows.flatMap((r, i) => (isOdd(r, 'gcc') ? [i] : [])), [30]);
  assert.equal(rows[50].gcc_cal, undefined, 'a panel in glare has no colour to offer');
  assert.equal(rows[60].gcc_cal, undefined, 'a panel in shade sees another light');
  const spread = (k) => { const v = rows.filter((r) => r[k] != null && !isOdd(r, k)).map((r) => r[k]); return Math.max(...v) - Math.min(...v); };
  assert.ok(spread('gcc') > 0.02 && spread('gcc_cal') < 0.004, `raw ${spread('gcc')}, calibrated ${spread('gcc_cal')}`);
});

test('the workbook is a valid zip with real numbers, and CSV cells are escaped', async () => {
  const cols = [{ key: 'site', label: 'Site' }, { key: 'v', label: 'Value', type: 'int' }];
  const sheet = table('Results', [{ site: 'Field "A", north & south', v: 0.4251 }], cols);
  const out = await workbook([sheet]);
  const buf = Buffer.from(out instanceof Blob ? await out.arrayBuffer() : out);
  const files = new Map();
  for (let i = 0; buf.readUInt32LE(i) === 0x04034b50;) {
    const how = buf.readUInt16LE(i + 8), size = buf.readUInt32LE(i + 18), n = buf.readUInt16LE(i + 26), x = buf.readUInt16LE(i + 28);
    const body = buf.subarray(i + 30 + n + x, i + 30 + n + x + size);
    files.set(buf.toString('utf8', i + 30, i + 30 + n), (how === 8 ? inflateRawSync(body) : body).toString('utf8'));
    i += 30 + n + x + size;
  }
  const xml = files.get('xl/worksheets/sheet1.xml');
  assert.ok(files.has('[Content_Types].xml') && files.has('xl/workbook.xml'));
  assert.match(xml, /<v>0\.4251<\/v>/);
  assert.match([...files.values()].join(''), /Field (&quot;|")A(&quot;|"), north &amp; south/);
  assert.match(toCSV(sheet), /"Field ""A"", north & south"/);
});

test('curvature dates stay on their own side of the season, also when the record starts late', () => {
  const x = Array.from({ length: 330 }, (_, d) => d);
  const y = x.map((d) => 0.34 + 0.12 / (1 + Math.exp(-0.12 * (d - 110))) - 0.12 / (1 + Math.exp(-0.1 * (d - 260))));
  const whole = phenometrics(x, y, { method: 'curvature' });
  assert.ok(whole.greenup < 110 && whole.maturity > 110 && whole.senescence < 260 && whole.dormancy > 260);
  const cut = phenometrics(x.slice(106), y.slice(106), { method: 'curvature' });
  assert.equal(cut.greenup, null);
  assert.ok(cut.maturity > 110 && cut.dormancy > 260);
  const open = phenometrics(x.slice(0, 190), y.slice(0, 190));
  assert.ok(Math.abs(open.sos - 110) < 1);
  assert.equal(open.pos, null);
  assert.equal(open.eos, null);
});

test('a white sky over a green field is not overexposure or snow, a white field is', () => {
  const w = 40, h = 30;
  const frame = (white) => { const a = new Uint8Array(w * h * 3); for (let i = 0; i < w * h; i++) a.set(white(Math.floor(i / w)) ? [254, 254, 254] : [90, 130, 60], i * 3); return quality(a, w, h); };
  const sky = frame((y) => y < 11);
  assert.equal(sky.clipped, 0);
  assert.equal(sky.snow, 0);
  assert.equal(frame(() => true).snow, 1);
});
