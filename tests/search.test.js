import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { indexSite, matches, parseQuery, tally } from '../src/connectors/sitesearch.js';

const json = (f) => JSON.parse(readFileSync(new URL(`../public/data/phenocam/${f}`, import.meta.url), 'utf8'));
const cams = json('cameras.json');
const rois = json('rois.json');
const sites = cams.map((c) => ({ ...c, index: indexSite(c, { rois: rois.filter((r) => r.site === c.id), extra: 'phenocam camera network' }) }));
const find = (q) => { const w = parseQuery(q); return sites.filter((s) => matches(s.index, w)); };

test('agriculture finds every cropland camera in every country', () => {
  const ag = new Set([...cams.filter((c) => c.veg === 'AG' || c.veg2 === 'AG').map((c) => c.id), ...rois.filter((r) => r.veg === 'AG').map((r) => r.site)]);
  const known = new Set(cams.map((c) => c.id));
  for (const q of ['agriculture', 'Agriculture', 'agri', 'crops', 'cropland']) {
    const got = new Set(find(q).map((s) => s.id));
    for (const id of ag) if (known.has(id)) assert.ok(got.has(id), `${q} misses ${id}`);
  }
  const lands = tally(find('agriculture'), (s) => s.index.country);
  assert.equal(lands[0][0], 'United States');
  assert.ok(lands.length > 8, `only ${lands.length} countries`);
});

test('words combine, and countries answer to their short names', () => {
  const us = find('agriculture usa'), de = find('agriculture in germany');
  assert.ok(us.length > 100 && us.every((s) => /United States|Puerto Rico/.test(s.country)));
  assert.ok(de.length > 0 && de.every((s) => s.country === 'Germany'));
  assert.equal(find('us').every((s) => s.index.text.includes(' us ')), true);
  assert.equal(find('zzzz').length, 0);
});

test('common and Latin crop names find the same cameras', () => {
  const ids = (q) => find(q).map((s) => s.id).join();
  assert.equal(ids('corn'), ids('maize'));
  assert.ok(find('zea mays').length > 10 && find('wheat').length > 10);
});

test('every camera has a country', () => assert.deepEqual(cams.filter((c) => !c.country).map((c) => c.id), []));
