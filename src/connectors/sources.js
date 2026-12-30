// Data connectors. Each returns plain {t, v} day-number series or plain
// records, so the Studio can treat every source the same way.

import { asset } from '../config.js';
import { dayNumber } from '../engine/series.js';
import { load, save, trim } from '../lib/store.js';
import { fetchWithTimeout } from '../shell.js';
import { MODIS, PRODUCTS, blocks, fetchFilled, settled, siteKey, toSeries } from './modis.js';

export { MODIS };

const memo = new Map(); // url -> promise, so the same request is never sent twice at once

/** Fetch JSON. With `keep` (hours) the answer is also stored in the browser for that long. */
function getJSON(url, { keep = 0, timeout = 20000 } = {}) {
  if (memo.has(url)) return memo.get(url);
  const p = (async () => {
    const hit = keep ? await load('data', url, keep * 3600e3) : null;
    if (hit) return hit;
    const res = await fetchWithTimeout(url, { timeout });
    if (!res.ok) throw new Error(`${new URL(url, location.href).host} answered ${res.status}.`);
    const data = await res.json();
    if (keep) save('data', url, data).then(() => trim('data', 600));
    return data;
  })();
  memo.set(url, p);
  p.catch(() => memo.delete(url));
  return p;
}

/** Past weather does not change; a period that ends near today still gets revised. */
const keepFor = (endISO) => (Date.parse(endISO) < Date.now() - 60 * 864e5 ? 24 * 365 : 12);

const km = (a, b) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

// ---- featured stations ------------------------------------------------------
export async function stations() {
  return getJSON(asset('data/stations.json'));
}

export async function stationSeries(cameraId, index = 'gcc') {
  const s = await getJSON(asset(`data/stations/${cameraId}.json`));
  return s.dates.map((d, i) => ({ t: dayNumber(d), v: s[`${index}_90`][i], n: s.n[i] }));
}

// ---- PhenoCam Network -------------------------------------------------------
export async function phenocamCameras() {
  try {
    return await getJSON(asset('data/phenocam/cameras.json'));
  } catch {
    const live = await getJSON('https://phenocam.nau.edu/api/cameras/?format=json&limit=5000', { keep: 24 });
    return live.results.map((c) => ({
      id: c.Sitename, lat: c.Lat, lon: c.Lon, elev: c.Elev, active: c.active, first: c.date_first, last: c.date_last,
      veg: c.sitemetadata?.primary_veg_type, desc: c.sitemetadata?.site_description, flux: c.sitemetadata?.flux_sitenames,
    }));
  }
}

export async function phenocamRois() {
  return getJSON(asset('data/phenocam/rois.json')).catch(() => []);
}

/** ROIs whose daily series is kept with the site: {roi: {first, last, days}}. */
export async function phenocamReady() {
  const index = await getJSON(asset('data/phenocam/series/index.json')).catch(() => ({}));
  return new Map(Object.entries(index).filter(([, s]) => s.days));
}

export async function phenocamSeries(roi) {
  const s = await getJSON(asset(`data/phenocam/series/${roi}.json`));
  const t0 = dayNumber(s.start);
  return s.gcc.flatMap((v, i) => (v ? [{ t: t0 + i, v: v / 1e5, n: s.n[i] }] : []));
}

export const phenocamLinks = (site, roi) => ({
  latest: `https://phenocam.nau.edu/data/latest/${site}.jpg`,
  page: `https://phenocam.nau.edu/webcam/sites/${site}/`,
  csv: roi ? `https://phenocam.nau.edu/data/archive/${site}/ROI/${roi}_1day.csv` : null,
});

// ---- AmeriFlux --------------------------------------------------------------
export async function amerifluxSites() {
  const raw = await getJSON('https://amfcdn.lbl.gov/api/v1/site_display/AmeriFlux', { keep: 72 });
  return raw.map((s) => ({
    id: s.SITE_ID, name: s.SITE_NAME?.replace(/_/g, ' '), country: s.COUNTRY === 'USA' ? 'United States' : s.COUNTRY,
    lat: +s.GRP_LOCATION?.LOCATION_LAT, lon: +s.GRP_LOCATION?.LOCATION_LONG, elev: +s.GRP_LOCATION?.LOCATION_ELEV,
    igbp: s.IGBP, began: s.TOWER_BEGAN, ended: s.TOWER_END, url: s.URL_AMERIFLUX || `https://ameriflux.lbl.gov/sites/siteinfo/${s.SITE_ID}`,
    kg: s.GRP_CLIM_AVG?.CLIMATE_KOEPPEN,
  })).filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
}

// ---- Weather: Open-Meteo (ERA5 reanalysis) ----------------------------------
export const WEATHER_VARS = [
  { id: 'temperature_2m_mean', name: 'Air temperature', unit: '°C' },
  { id: 'precipitation_sum', name: 'Precipitation', unit: 'mm', bars: true },
  { id: 'shortwave_radiation_sum', name: 'Solar radiation', unit: 'MJ m⁻²' },
  { id: 'vapour_pressure_deficit_max', name: 'Vapour pressure deficit (max)', unit: 'kPa' },
  { id: 'et0_fao_evapotranspiration', name: 'Reference ET₀', unit: 'mm' },
  { id: 'soil_moisture_0_to_7cm_mean', name: 'Soil moisture 0–7 cm', unit: 'm³ m⁻³' },
];

export async function weather(lat, lon, startISO, endISO) {
  if (Date.parse(startISO) > Date.now() - 7 * 864e5) throw new Error('ERA5 lags about a week behind today.');
  const end = new Date(Math.min(Date.parse(endISO), Date.now() - 6 * 864e5)).toISOString().slice(0, 10);
  const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`
    + `&start_date=${startISO}&end_date=${end}&daily=${WEATHER_VARS.map((v) => v.id).join(',')},temperature_2m_min,temperature_2m_max&timezone=auto`;
  const d = await getJSON(url, { timeout: 30000, keep: keepFor(end) });
  const t = d.daily.time.map(dayNumber);
  const out = {};
  for (const key of Object.keys(d.daily)) {
    if (key === 'time') continue;
    out[key] = t.map((tt, i) => ({ t: tt, v: d.daily[key][i] ?? NaN }));
  }
  return { series: out, elevation: d.elevation, source: 'Open-Meteo historical weather API (ERA5 / ERA5-Land)' };
}

/** Growing degree days, base temperature in °C, accumulated from `fromDay`. */
export function gdd(tmin, tmax, base = 5, fromDay = -Infinity) {
  let acc = 0;
  return tmin.map((p, i) => {
    if (p.t < fromDay) return { t: p.t, v: NaN };
    const m = (p.v + tmax[i].v) / 2 - base;
    if (Number.isFinite(m) && m > 0) acc += m;
    return { t: p.t, v: acc };
  });
}

// ---- MODIS land products -------------------------------------------------------
/** Series of the featured stations ship with the site; everything else comes from the service. */
async function modisSnapshot(lat, lon) {
  const index = await getJSON(asset('data/modis/index.json')).catch(() => ({ sites: [] }));
  const key = siteKey(lat, lon);
  const file = index.sites.includes(key) ? await getJSON(asset(`data/modis/${key}.json`)).catch(() => null) : null;
  return { products: file?.products || {}, recent: Date.now() - Date.parse(index.updated) < 15 * 864e5 };
}

const inFlight = new Map(); // NDVI and EVI, or LAI and FPAR, wait for the same block
function modisBlock(product, lat, lon, block, key) {
  if (!inFlight.has(key)) {
    inFlight.set(key, fetchFilled(product, lat, lon, block)
      .then(async (rows) => { await save('data', key, { rows, at: Date.now() }); return rows; })
      .finally(() => inFlight.delete(key)));
  }
  return inFlight.get(key);
}

/**
 * One MODIS variable at a point. Blocks already on hand are used at once and the rest are
 * fetched side by side. Resolves to { points, seen, cloudy, missing }; `missing` counts blocks
 * the service could not deliver, which are asked for again next time.
 */
export async function modis(id, lat, lon, startISO, endISO, onProgress = () => {}) {
  const spec = MODIS.find((m) => m.id === id);
  const today = Date.now() / 864e5;
  const start = dayNumber(startISO), end = Math.min(dayNumber(endISO), today);
  const site = siteKey(lat, lon);
  const snap = await modisSnapshot(lat, lon);
  const parts = spec.products.map((p) => [p, []]);
  let done = 0, total = 0, error = null, missing = 0;
  const queue = [];
  for (const [product, rows] of parts) {
    const { step } = PRODUCTS[product];
    for (const b of blocks(PRODUCTS[product], start, end)) {
      total++;
      const key = `modis2|${product}|${site}|${b.from}`;
      const kept = await load('data', key);
      const shipped = snap.products[product]?.[b.from];
      const best = (kept?.rows.length || 0) > (shipped?.length || 0) ? kept.rows : shipped;
      const fresh = kept && Date.now() - kept.at < 3 * 864e5;
      // composites appear about ten days after they end, so a block that holds all it can is not asked for again
      const due = b.days.filter((d) => d + step + 12 < today).length;
      if (best && (settled(product, b, best) || best.length >= due || fresh || (shipped && snap.recent))) { rows.push(...best); done++; } else if (kept && fresh) done++;
      else queue.push({ product, rows, b, best, key });
    }
  }
  onProgress(done / total);
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
    while (queue.length) {
      const { product, rows, b, best, key } = queue.shift();
      try {
        const got = await modisBlock(product, lat, lon, b, key);
        rows.push(...(got.length >= (best?.length || 0) ? got : best));
      } catch (err) {
        error = err;
        if (best) rows.push(...best); else missing++;
      }
      onProgress(++done / total);
    }
  }));
  const { points, seen, cloudy } = toSeries(spec, parts.map(([p, rows]) => [p, rows.filter((r) => r[0] >= start - PRODUCTS[p].step && r[0] <= end)]));
  if (!points.length) throw error || new Error(cloudy ? `All ${cloudy} composites in this period are cloudy.` : `${spec.name} has no data for this place and period.`);
  return { points, seen, cloudy, missing };
}

// ---- NASA POWER: daily agro-climate at a point (MERRA-2 and CERES) ------------
export const POWER_VARS = [
  { id: 'T2M', name: 'Air temperature', unit: '°C' },
  { id: 'PRECTOTCORR', name: 'Precipitation', unit: 'mm', bars: true },
  { id: 'ALLSKY_SFC_PAR_TOT', name: 'Photosynthetically active radiation', unit: 'MJ m⁻²' },
  { id: 'ALLSKY_SFC_SW_DWN', name: 'Solar radiation', unit: 'MJ m⁻²' },
  { id: 'RH2M', name: 'Relative humidity', unit: '%' },
  { id: 'GWETROOT', name: 'Root-zone soil wetness', unit: '0 to 1' },
];

export async function power(lat, lon, startISO, endISO) {
  const end = new Date(Math.min(Date.parse(endISO), Date.now() - 4 * 864e5)).toISOString().slice(0, 10);
  const ymd = (x) => x.replace(/-/g, '');
  const url = `https://power.larc.nasa.gov/api/temporal/daily/point?parameters=${POWER_VARS.map((v) => v.id).join(',')}&community=AG`
    + `&longitude=${lon.toFixed(4)}&latitude=${lat.toFixed(4)}&start=${ymd(startISO)}&end=${ymd(end)}&format=JSON`;
  const d = await getJSON(url, { timeout: 40000, keep: keepFor(end) });
  const par = d.properties?.parameter || {};
  const out = {};
  for (const v of POWER_VARS) {
    const rec = par[v.id] || {};
    out[v.id] = Object.entries(rec).map(([k, val]) => ({ t: dayNumber(`${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}`), v: val <= -990 ? NaN : val }));
  }
  return { series: out, source: 'NASA POWER daily point API, community AG' };
}

// ---- What else is near the site ---------------------------------------------
export async function nearby(lat, lon, { limit = 5 } = {}) {
  const here = { lat, lon };
  const [flux, cams] = await Promise.all([amerifluxSites().catch(() => []), phenocamCameras().catch(() => [])]);
  const near = (list) => list.map((x) => ({ ...x, km: km(here, x) })).sort((a, b) => a.km - b.km).slice(0, limit);
  return { flux: near(flux), phenocam: near(cams) };
}

export async function elevation(lat, lon) {
  const d = await getJSON(`https://api.open-meteo.com/v1/elevation?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`, { timeout: 10000, keep: 24 * 365 });
  return d.elevation?.[0] ?? null;
}
