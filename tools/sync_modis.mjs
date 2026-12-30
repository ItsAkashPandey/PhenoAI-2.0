// Keeps MODIS series for the featured stations with the site, so they open at once.
//   node tools/sync_modis.mjs
// Covers the months each station has images for, and asks only for blocks that are missing
// or can still change.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { PRODUCTS, blocks, fetchFilled, settled, siteKey } from '../src/connectors/modis.js';

const data = new URL('../public/data/', import.meta.url);
const out = new URL('modis/', data);
const read = async (u, or) => { try { return JSON.parse(await readFile(u, 'utf8')); } catch { return or; } };
const day = (stamp) => Date.parse(`${stamp.slice(0, 10).replaceAll('_', '-')}T00:00:00Z`) / 864e5;

const stations = await read(new URL('stations.json', data));
const archive = await read(new URL('archive/index.json', data));
await mkdir(out, { recursive: true });
const today = Math.floor(Date.now() / 864e5);
const files = new Map();
const store = async () => {
  for (const [key, file] of files) await writeFile(new URL(`${key}.json`, out), JSON.stringify(file));
  await writeFile(new URL('index.json', out), JSON.stringify({ updated: new Date().toISOString().slice(0, 10), sites: [...files.keys()] }));
};

const jobs = [];
for (const st of stations) {
  const cams = archive.cameras.filter((c) => c.station === st.id);
  const key = siteKey(st.lat, st.lon);
  const file = await read(new URL(`${key}.json`, out), { products: {} });
  files.set(key, file);
  const from = Math.min(...cams.map((c) => day(c.first))) - 30;
  const to = Math.min(today, Math.max(...cams.map((c) => day(c.last))) + 60);
  for (const product of ['MOD13Q1', 'MYD13Q1', 'MOD17A2HGF', 'MCD15A2H', 'MOD11A2', 'MOD16A2GF']) {
    const have = (file.products[product] ||= {});
    for (const b of blocks(PRODUCTS[product], from, to)) {
      if (have[b.from]?.[0]?.length === PRODUCTS[product].bands.length + 1 && settled(product, b, have[b.from])) continue;
      jobs.push(async () => {
        const rows = await fetchFilled(product, st.lat, st.lon, b);
        // an empty answer is kept too: it tells the site that there is nothing to wait for yet
        if (rows.length >= (have[b.from]?.length || 0)) have[b.from] = rows;
      });
    }
  }
}
let done = 0, failed = 0;
const total = jobs.length;
console.log(`${total} blocks to read`);
await Promise.all(Array.from({ length: 8 }, async () => {
  while (jobs.length) {
    try { await jobs.shift()(); } catch (err) { failed++; console.warn(err.message); }
    if (++done % 20 === 0) { await store(); console.log(`${done} of ${total}`); }
  }
}));
await store();
console.log(`${total - failed} blocks read, ${failed} failed`);
