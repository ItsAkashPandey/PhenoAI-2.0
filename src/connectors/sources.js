// Data connectors. Each returns plain {t, v} day-number series or plain
// records, so the Studio can treat every source the same way.

import { asset } from '../config.js';
import { dayNumber } from '../engine/series.js';

import { fetchWithTimeout } from '../shell.js';

const memo = new Map(); // url -> promise, so the same request is never sent twice at once

function getJSON(url, { cacheKey, ttlHours = 0, timeout = 20000 } = {}) {
  if (memo.has(url)) return memo.get(url);
  const p = (async () => {
    if (cacheKey && ttlHours) {
      try {
        const hit = JSON.parse(localStorage.getItem(cacheKey) || 'null');
        if (hit && Date.now() - hit.at < ttlHours * 3600e3) return hit.data;
      } catch { /* storage unavailable */ }
    }
    const res = await fetchWithTimeout(url, { timeout });
    if (!res.ok) throw new Error(`${new URL(url, location.href).host} answered ${res.status}.`);
    const data = await res.json();
    if (cacheKey && ttlHours) {
      try { localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), data })); } catch { /* quota */ }
    }
    return data;
  })();
  memo.set(url, p);
  p.catch(() => memo.delete(url));
  return p;
}

/** Run async jobs with at most `lanes` at a time. */
async function pool(jobs, lanes, onDone) {
  const out = new Array(jobs.length);
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: Math.min(lanes, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next++;
      out[i] = await jobs[i]();
      onDone?.(++done / jobs.length);
    }
  }));
  return out;
}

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
export const PHENOCAM_VEG = {
  AG: 'Agriculture', DB: 'Deciduous broadleaf', EN: 'Evergreen needleleaf', EB: 'Evergreen broadleaf',
  DN: 'Deciduous needleleaf', GR: 'Grassland', SH: 'Shrubland', TN: 'Tundra', WL: 'Wetland',
  MX: 'Mixed forest', UN: 'Understory', NV: 'Non-vegetated', XX: 'Other',
};

export async function phenocamCameras() {
  try {
    return await getJSON(asset('data/phenocam/cameras.json'));
  } catch {
    const live = await getJSON('https://phenocam.nau.edu/api/cameras/?format=json&limit=5000', { cacheKey: 'pc-cams', ttlHours: 24 });
    return live.results.map((c) => ({
      id: c.Sitename, lat: c.Lat, lon: c.Lon, elev: c.Elev, active: c.active, first: c.date_first, last: c.date_last,
      veg: c.sitemetadata?.primary_veg_type, desc: c.sitemetadata?.site_description, flux: c.sitemetadata?.flux_sitenames,
    }));
  }
}

export async function phenocamRois() {
  return getJSON(asset('data/phenocam/rois.json')).catch(() => []);
}

export async function phenocamMirrored() {
  return getJSON(asset('data/phenocam/mirrored.json')).catch(() => ({ series: [] }));
}

export async function phenocamSeries(roi) {
  const s = await getJSON(asset(`data/phenocam/series/${roi}.json`));
  return s.dates.map((d, i) => ({ t: dayNumber(d), v: s.gcc_90[i], n: s.n[i] }));
}

export const phenocamLinks = (site, roi) => ({
  latest: `https://phenocam.nau.edu/data/latest/${site}.jpg`,
  page: `https://phenocam.nau.edu/webcam/sites/${site}/`,
  csv: roi ? `https://phenocam.nau.edu/data/archive/${site}/ROI/${roi}_1day.csv` : null,
});

// ---- AmeriFlux --------------------------------------------------------------
export async function amerifluxSites() {
  const raw = await getJSON('https://amfcdn.lbl.gov/api/v1/site_display/AmeriFlux', { cacheKey: 'amf-sites', ttlHours: 72 });
  return raw.map((s) => ({
    id: s.SITE_ID, name: s.SITE_NAME?.replace(/_/g, ' '), country: s.COUNTRY,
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
  const d = await getJSON(url, { timeout: 30000 });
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

// ---- MODIS land products via the ORNL DAAC web service -----------------------
export const MODIS = [
  { id: 'ndvi', name: 'NDVI', long: 'MOD13Q1, 250 m, 16 days', product: 'MOD13Q1', band: '250m_16_days_NDVI', scale: 1e-4, step: 16, valid: [-2000, 10000] },
  { id: 'evi', name: 'EVI', long: 'MOD13Q1, 250 m, 16 days', product: 'MOD13Q1', band: '250m_16_days_EVI', scale: 1e-4, step: 16, valid: [-2000, 10000] },
  { id: 'gpp', name: 'GPP', long: 'MOD17A2HGF, 500 m, 8 days', product: 'MOD17A2HGF', band: 'Gpp_500m', scale: 1e-4 * 1000 / 8, step: 8, valid: [0, 30000], unit: 'g C m⁻² d⁻¹' },
  { id: 'lai', name: 'LAI', long: 'MCD15A2H, 500 m, 8 days', product: 'MCD15A2H', band: 'Lai_500m', scale: 0.1, step: 8, valid: [0, 100] },
  { id: 'fpar', name: 'FPAR', long: 'MCD15A2H, 500 m, 8 days', product: 'MCD15A2H', band: 'Fpar_500m', scale: 0.01, step: 8, valid: [0, 100] },
  { id: 'lst', name: 'Land surface temperature, day', long: 'MOD11A2, 1 km, 8 days', product: 'MOD11A2', band: 'LST_Day_1km', scale: 0.02, offset: -273.15, step: 8, valid: [7500, 65535], unit: '°C' },
  { id: 'et', name: 'Evapotranspiration', long: 'MOD16A2GF, 500 m, 8 days', product: 'MOD16A2GF', band: 'ET_500m', scale: 0.1 / 8, step: 8, valid: [0, 32700], unit: 'mm d⁻¹' },
];

const modisDate = (d) => {
  const y = d.getUTCFullYear();
  const j = Math.floor((d - Date.UTC(y, 0, 1)) / 864e5) + 1;
  return `A${y}${String(j).padStart(3, '0')}`;
};

export async function modis(id, lat, lon, startISO, endISO, onProgress = () => {}) {
  const spec = MODIS.find((m) => m.id === id);
  const chunkDays = spec.step * 9;
  const start = new Date(startISO);
  const end = new Date(Math.min(Date.parse(endISO), Date.now()));
  const jobs = [];
  for (let a = new Date(start); a < end; a = new Date(a.getTime() + chunkDays * 864e5)) {
    const b = new Date(Math.min(a.getTime() + (chunkDays - 1) * 864e5, end.getTime()));
    const url = `https://modis.ornl.gov/rst/api/v1/${spec.product}/subset?latitude=${lat}&longitude=${lon}`
      + `&band=${spec.band}&startDate=${modisDate(a)}&endDate=${modisDate(b)}&kmAboveBelow=0&kmLeftRight=0`;
    jobs.push(async () => {
      const res = await fetchWithTimeout(url, { timeout: 30000, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`The MODIS service answered ${res.status}.`);
      return res.json();
    });
  }
  const parts = await pool(jobs, 3, onProgress);
  const out = [];
  for (const d of parts) {
    for (const s of d.subset || []) {
      const raw = s.data?.[0];
      if (raw == null || raw < spec.valid[0] || raw > spec.valid[1]) continue;
      out.push({ t: dayNumber(s.calendar_date) + spec.step / 2, v: raw * spec.scale + (spec.offset || 0) });
    }
  }
  return out.sort((x, y) => x.t - y.t);
}

// ---- NASA POWER: daily agro-climate at a point (MERRA-2 and CERES) ------------
export const POWER_VARS = [
  { id: 'T2M', name: 'Air temperature', unit: '°C' },
  { id: 'PRECTOTCORR', name: 'Precipitation', unit: 'mm', bars: true },
  { id: 'ALLSKY_SFC_PAR_TOT', name: 'Photosynthetically active radiation', unit: 'W m⁻²' },
  { id: 'ALLSKY_SFC_SW_DWN', name: 'Solar radiation', unit: 'MJ m⁻²' },
  { id: 'RH2M', name: 'Relative humidity', unit: '%' },
  { id: 'GWETROOT', name: 'Root-zone soil wetness', unit: '0 to 1' },
];

export async function power(lat, lon, startISO, endISO) {
  const end = new Date(Math.min(Date.parse(endISO), Date.now() - 4 * 864e5)).toISOString().slice(0, 10);
  const ymd = (x) => x.replace(/-/g, '');
  const url = `https://power.larc.nasa.gov/api/temporal/daily/point?parameters=${POWER_VARS.map((v) => v.id).join(',')}&community=AG`
    + `&longitude=${lon.toFixed(4)}&latitude=${lat.toFixed(4)}&start=${ymd(startISO)}&end=${ymd(end)}&format=JSON`;
  const d = await getJSON(url, { timeout: 40000 });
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
  const d = await getJSON(`https://api.open-meteo.com/v1/elevation?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`, { timeout: 10000 });
  return d.elevation?.[0] ?? null;
}
