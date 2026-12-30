// MODIS land products from the ORNL DAAC web service, one pixel at a time. Terra and Aqua each
// make a 16-day vegetation index composite, eight days apart, so together they give NDVI and
// EVI every eight days. The service takes 15 to 35 seconds per answer, allows ten dates per
// request and returns every band when none is named. So requests follow fixed blocks of ten
// composites, one per product, and each answered block is kept: NDVI and EVI share a download,
// and a block is never asked for twice.

import { smoothUpper } from '../engine/whittaker.js';

const HOST = 'https://modis.ornl.gov/rst/api/v1';
const DAY = 864e5;
const BLOCK = 10;

const VI = ['NDVI', 'EVI', 'pixel_reliability', 'VI_Quality', 'composite_day_of_the_year'].map((b) => `250m_16_days_${b}`);
export const PRODUCTS = {
  MOD13Q1: { step: 16, bands: VI }, // Terra
  MYD13Q1: { step: 16, first: 9, bands: VI }, // Aqua
  // the gap-filled editions are made once a year is over; until then the standard one stands in
  MOD17A2HGF: { step: 8, bands: ['Gpp_500m'], interim: 'MOD17A2H' },
  MOD17A2H: { step: 8, bands: ['Gpp_500m'] },
  MCD15A2H: { step: 8, bands: ['Lai_500m', 'Fpar_500m', 'FparLai_QC'] },
  MOD11A2: { step: 8, bands: ['LST_Day_1km'] },
  MOD16A2GF: { step: 8, bands: ['ET_500m'], interim: 'MOD16A2' },
  MOD16A2: { step: 8, bands: ['ET_500m'] },
};

/**
 * How far a vegetation index composite can be trusted, 0 to 1, from its reliability and quality
 * bits. "Marginal" covers anything from thin haze to thick aerosol beside a cloud.
 */
function viWeight(row) {
  const [, , , rank, q] = row;
  if (rank === 0) return 1;
  if (rank !== 1) return 0; // 2 is snow, 3 is cloud, -1 is no data
  const usefulness = (q >> 2) & 15, aerosol = (q >> 6) & 3;
  const nearCloud = (q >> 8) & 1, mixedCloud = (q >> 10) & 1, shadow = (q >> 15) & 1;
  if (mixedCloud || shadow || aerosol === 3) return 0;
  return nearCloud || usefulness > 3 ? 0.2 : 0.5;
}
const laiWeight = (row) => ((row[3] >> 5) <= 1 ? 1 : 0); // the backup algorithm is used under cloud

export const MODIS = [
  { id: 'ndvi', name: 'NDVI', long: '250 m, 8 days', products: ['MOD13Q1', 'MYD13Q1'], band: 0, scale: 1e-4, valid: [-2000, 10000], weight: viWeight, dayBand: 4 },
  { id: 'evi', name: 'EVI', long: '250 m, 8 days', products: ['MOD13Q1', 'MYD13Q1'], band: 1, scale: 1e-4, valid: [-2000, 10000], weight: viWeight, dayBand: 4 },
  { id: 'gpp', name: 'GPP', long: '500 m, 8 days', products: ['MOD17A2HGF'], band: 0, scale: 0.1, sum: true, valid: [0, 30000], unit: 'g C m⁻² d⁻¹' },
  { id: 'lai', name: 'LAI', long: '500 m, 8 days', products: ['MCD15A2H'], band: 0, scale: 0.1, valid: [0, 100], unit: 'm² m⁻²', weight: laiWeight },
  { id: 'fpar', name: 'FPAR', long: '500 m, 8 days', products: ['MCD15A2H'], band: 1, scale: 0.01, valid: [0, 100], weight: laiWeight },
  { id: 'lst', name: 'Land surface temperature, day', long: '1 km, 8 days', products: ['MOD11A2'], band: 0, scale: 0.02, offset: -273.15, valid: [7500, 65535], unit: '°C' },
  { id: 'et', name: 'Evapotranspiration', long: '500 m, 8 days', products: ['MOD16A2GF'], band: 0, scale: 0.1, sum: true, valid: [0, 32700], unit: 'mm d⁻¹' },
];

const jan1 = (y) => Date.UTC(y, 0, 1) / DAY;
const yearOf = (day) => new Date(day * DAY).getUTCFullYear();
const code = (day) => { const y = yearOf(day); return `A${y}${String(day - jan1(y) + 1).padStart(3, '0')}`; };
const daysIn = (day, step) => Math.min(step, jan1(yearOf(day) + 1) - day);

/** Blocks of ten composites that cover the period. Composites restart every January. */
export function blocks({ step, first = 1 }, startDay, endDay) {
  const out = [];
  for (let y = yearOf(startDay); y <= yearOf(endDay); y++) {
    const days = [];
    for (let d = jan1(y) + first - 1; d < jan1(y + 1); d += step) days.push(d);
    for (let i = 0; i < days.length; i += BLOCK) {
      const part = days.slice(i, i + BLOCK);
      const until = part.at(-1) + daysIn(part.at(-1), step);
      if (until > startDay && part[0] <= endDay) out.push({ year: y, days: part, from: code(part[0]), to: code(part.at(-1)), until });
    }
  }
  return out;
}

/** The service's answer as rows [composite start day, band values...], in the order of `bands`. */
export function readSubset(json, bands) {
  const rows = new Map();
  for (const s of json.subset || []) {
    const b = bands.indexOf(s.band);
    if (b < 0 || s.data?.[0] == null) continue;
    const day = Date.parse(`${s.calendar_date}T00:00:00Z`) / DAY;
    if (!rows.has(day)) rows.set(day, [day, ...bands.map(() => null)]);
    rows.get(day)[b + 1] = s.data[0];
  }
  return [...rows.values()].sort((a, b) => a[0] - b[0]);
}

/** The day a composite value was seen on, or the middle of its period. */
function seenOn(spec, step, row) {
  const doy = spec.dayBand ? row[spec.dayBand + 1] : null;
  if (!(doy > 0)) return row[0] + daysIn(row[0], step) / 2;
  const t = jan1(yearOf(row[0])) + doy - 1;
  return t < row[0] - 1 ? jan1(yearOf(row[0]) + 1) + doy - 1 : t;
}

/**
 * One variable from the rows of its products: [[product, rows], ...]. Variables with quality
 * flags come back as a daily curve through the clear composites, without gaps, and `seen`
 * lists every composite with `ok: false` on those left out as cloud, haze or snow.
 */
export function toSeries(spec, parts) {
  const seen = [];
  for (const [product, rows] of parts) {
    const { step } = PRODUCTS[product];
    for (const row of rows) {
      const raw = row[spec.band + 1];
      if (raw == null || raw < spec.valid[0] || raw > spec.valid[1]) continue;
      const w = spec.weight ? spec.weight(row) : 1;
      seen.push({ t: seenOn(spec, step, row), v: +(raw * spec.scale / (spec.sum ? daysIn(row[0], step) : 1) + (spec.offset || 0)).toPrecision(6), w });
    }
  }
  seen.sort((a, b) => a.t - b.t);
  const clear = seen.filter((p) => p.w > 0);
  const points = spec.weight && clear.length > 3 ? smoothUpper(clear).map((p) => ({ t: p.t, v: +p.v.toPrecision(5) })) : clear.map(({ t, v }) => ({ t, v }));
  return { points, seen: seen.map(({ t, v, w }) => (w > 0 ? { t, v } : { t, v, ok: false })), cloudy: seen.length - clear.length };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const ask = (product, lat, lon, from, to) => fetch(
  `${HOST}/${product}/subset?latitude=${lat}&longitude=${lon}&startDate=${from}&endDate=${to}&kmAboveBelow=0&kmLeftRight=0`,
  { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(90000) },
);

/**
 * One block from the service. No data for a period is an answer (no rows), not an error. One
 * composite the service cannot read fails the whole request, and its message names the date:
 * the composites on either side are then asked for without it.
 */
export async function fetchBlock(product, lat, lon, block, { tries = 3 } = {}) {
  for (let i = 1; ; i++) {
    try {
      const res = await ask(product, lat, lon, block.from, block.to);
      if (res.ok) return readSubset(await res.json(), PRODUCTS[product].bands);
      const text = await res.text();
      if (res.status === 400 && /no data/i.test(text)) return [];
      const bad = block.days.findIndex((d) => text.includes(`modis_date=${code(d)}`));
      if (bad >= 0) {
        const sides = [block.days.slice(0, bad), block.days.slice(bad + 1)].filter((days) => days.length);
        const parts = await Promise.all(sides.map((days) => fetchBlock(product, lat, lon, { days, from: code(days[0]), to: code(days.at(-1)) }, { tries })));
        return parts.flat();
      }
      throw Object.assign(new Error(`The MODIS service answered ${res.status}.`), { final: res.status === 400 || res.status === 404 });
    } catch (err) {
      if (err.final) throw err;
      if (i >= tries) throw err.name === 'TimeoutError' ? new Error('The MODIS service did not answer in time.') : err;
      await wait(1500 * i);
    }
  }
}

/** A block with the interim edition where the gap-filled one does not exist yet. */
export async function fetchFilled(product, lat, lon, block, now = Date.now()) {
  const { interim } = PRODUCTS[product];
  if (interim && block.year >= new Date(now).getUTCFullYear()) return fetchBlock(interim, lat, lon, block);
  const rows = await fetchBlock(product, lat, lon, block);
  return rows.length || !interim ? rows : fetchBlock(interim, lat, lon, block);
}

/** A block will not change any more once all its composites are in and any interim year is over. */
export const settled = (product, block, rows, now = Date.now()) => rows.length >= block.days.length
  && (!PRODUCTS[product].interim || block.year < new Date(now).getUTCFullYear() - 1);

export const siteKey = (lat, lon) => `${(+lat).toFixed(4)}_${(+lon).toFixed(4)}`;
