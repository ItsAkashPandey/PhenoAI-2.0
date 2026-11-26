// Data connectors. Each returns plain {t, v} day-number series or plain
// records, so the Studio can treat every source the same way.

import { asset } from '../config.js';
import { dayNumber } from '../engine/series.js';

const memo = new Map();

async function getJSON(url, { cacheKey, ttlHours = 0 } = {}) {
  if (memo.has(url)) return memo.get(url);
  if (cacheKey && ttlHours) {
    try {
      const hit = JSON.parse(localStorage.getItem(cacheKey) || 'null');
      if (hit && Date.now() - hit.at < ttlHours * 3600e3) { memo.set(url, hit.data); return hit.data; }
    } catch { /* storage unavailable */ }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${new URL(url, location.href).host}`);
  const data = await res.json();
  memo.set(url, data);
  if (cacheKey && ttlHours) {
    try { localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), data })); } catch { /* quota */ }
  }
  return data;
}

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
  const end = new Date(Math.min(Date.parse(endISO), Date.now() - 6 * 864e5)).toISOString().slice(0, 10);
  const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`
    + `&start_date=${startISO}&end_date=${end}&daily=${WEATHER_VARS.map((v) => v.id).join(',')},temperature_2m_min,temperature_2m_max&timezone=auto`;
  const d = await getJSON(url);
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
  { id: 'ndvi', name: 'NDVI (MOD13Q1, 250 m)', product: 'MOD13Q1', band: '250m_16_days_NDVI', scale: 1e-4, step: 16, valid: [-2000, 10000] },
  { id: 'evi', name: 'EVI (MOD13Q1, 250 m)', product: 'MOD13Q1', band: '250m_16_days_EVI', scale: 1e-4, step: 16, valid: [-2000, 10000] },
  { id: 'gpp', name: 'GPP (MOD17A2HGF, 500 m)', product: 'MOD17A2HGF', band: 'Gpp_500m', scale: 1e-4 * 1000 / 8, step: 8, valid: [0, 30000], unit: 'g C m⁻² d⁻¹' },
  { id: 'lai', name: 'LAI (MCD15A2H, 500 m)', product: 'MCD15A2H', band: 'Lai_500m', scale: 0.1, step: 8, valid: [0, 100] },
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
  const out = [];
  const total = Math.ceil((end - start) / (chunkDays * 864e5));
  let k = 0;
  for (let a = new Date(start); a < end; a = new Date(a.getTime() + chunkDays * 864e5)) {
    const b = new Date(Math.min(a.getTime() + (chunkDays - 1) * 864e5, end.getTime()));
    const url = `https://modis.ornl.gov/rst/api/v1/${spec.product}/subset?latitude=${lat}&longitude=${lon}`
      + `&band=${spec.band}&startDate=${modisDate(a)}&endDate=${modisDate(b)}&kmAboveBelow=0&kmLeftRight=0`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`MODIS service: ${res.status}`);
    const d = await res.json();
    for (const s of d.subset || []) {
      const raw = s.data?.[0];
      if (raw == null || raw < spec.valid[0] || raw > spec.valid[1]) continue;
      out.push({ t: dayNumber(s.calendar_date) + spec.step / 2, v: raw * spec.scale });
    }
    onProgress(++k / total);
  }
  return out.sort((x, y) => x.t - y.t);
}
