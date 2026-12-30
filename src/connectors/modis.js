// MODIS land products from the ORNL DAAC web service, one pixel at a time. The service takes
// 15 to 35 seconds per answer, allows ten dates per request and returns every band when none is
// named. So requests follow fixed blocks of ten composites, one per product, and each answered
// block is kept: NDVI and EVI share a download, and a block is never asked for twice.

const HOST = 'https://modis.ornl.gov/rst/api/v1';
const DAY = 864e5;
const BLOCK = 10;

export const PRODUCTS = {
  MOD13Q1: { step: 16, bands: ['250m_16_days_NDVI', '250m_16_days_EVI', '250m_16_days_pixel_reliability'] },
  // the gap-filled editions are made once a year is over; until then the standard one stands in
  MOD17A2HGF: { step: 8, bands: ['Gpp_500m'], interim: 'MOD17A2H' },
  MOD17A2H: { step: 8, bands: ['Gpp_500m'] },
  MCD15A2H: { step: 8, bands: ['Lai_500m', 'Fpar_500m', 'FparLai_QC'] },
  MOD11A2: { step: 8, bands: ['LST_Day_1km'] },
  MOD16A2GF: { step: 8, bands: ['ET_500m'], interim: 'MOD16A2' },
  MOD16A2: { step: 8, bands: ['ET_500m'] },
};

const clearSky = (q) => q === 0 || q === 1; // good or marginal; 2 is snow, 3 is cloud
const mainAlgorithm = (q) => (q >> 5) <= 1; // the backup algorithm is used under cloud

export const MODIS = [
  { id: 'ndvi', name: 'NDVI', long: '250 m, 16 days', product: 'MOD13Q1', band: 0, scale: 1e-4, valid: [-2000, 10000], qc: [2, clearSky] },
  { id: 'evi', name: 'EVI', long: '250 m, 16 days', product: 'MOD13Q1', band: 1, scale: 1e-4, valid: [-2000, 10000], qc: [2, clearSky] },
  { id: 'gpp', name: 'GPP', long: '500 m, 8 days', product: 'MOD17A2HGF', band: 0, scale: 0.1, sum: true, valid: [0, 30000], unit: 'g C m⁻² d⁻¹' },
  { id: 'lai', name: 'LAI', long: '500 m, 8 days', product: 'MCD15A2H', band: 0, scale: 0.1, valid: [0, 100], unit: 'm² m⁻²', qc: [2, mainAlgorithm] },
  { id: 'fpar', name: 'FPAR', long: '500 m, 8 days', product: 'MCD15A2H', band: 1, scale: 0.01, valid: [0, 100], qc: [2, mainAlgorithm] },
  { id: 'lst', name: 'Land surface temperature, day', long: '1 km, 8 days', product: 'MOD11A2', band: 0, scale: 0.02, offset: -273.15, valid: [7500, 65535], unit: '°C' },
  { id: 'et', name: 'Evapotranspiration', long: '500 m, 8 days', product: 'MOD16A2GF', band: 0, scale: 0.1, sum: true, valid: [0, 32700], unit: 'mm d⁻¹' },
];

const jan1 = (y) => Date.UTC(y, 0, 1) / DAY;
const yearOf = (day) => new Date(day * DAY).getUTCFullYear();
const code = (day) => { const y = yearOf(day); return `A${y}${String(day - jan1(y) + 1).padStart(3, '0')}`; };
const daysIn = (day, step) => Math.min(step, jan1(yearOf(day) + 1) - day);

/** Blocks of ten composites that cover the period. Composites restart on 1 January. */
export function blocks(step, startDay, endDay) {
  const out = [];
  for (let y = yearOf(startDay); y <= yearOf(endDay); y++) {
    const days = [];
    for (let d = jan1(y); d < jan1(y + 1); d += step) days.push(d);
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

/** Rows to a {t, v} series of one variable, and how many composites its quality flag ruled out. */
export function toSeries(spec, rows) {
  const { step } = PRODUCTS[spec.product];
  const points = [];
  let cloudy = 0;
  for (const row of rows) {
    const raw = row[spec.band + 1];
    if (raw == null || raw < spec.valid[0] || raw > spec.valid[1]) continue;
    if (spec.qc && !spec.qc[1](row[spec.qc[0] + 1])) { cloudy++; continue; }
    const days = daysIn(row[0], step);
    points.push({ t: row[0] + days / 2, v: +(raw * spec.scale / (spec.sum ? days : 1) + (spec.offset || 0)).toPrecision(6) });
  }
  return { points, cloudy };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** One block from the service. No data for a period is an answer (no rows), not an error. */
export async function fetchBlock(product, lat, lon, block, { tries = 3 } = {}) {
  const url = `${HOST}/${product}/subset?latitude=${lat}&longitude=${lon}&startDate=${block.from}&endDate=${block.to}&kmAboveBelow=0&kmLeftRight=0`;
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(90000) });
      if (res.ok) return readSubset(await res.json(), PRODUCTS[product].bands);
      const text = await res.text();
      if (res.status === 400 && /no data/i.test(text)) return [];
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
