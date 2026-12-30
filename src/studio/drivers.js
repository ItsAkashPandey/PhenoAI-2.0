// Weather, satellite and flux data set beside the fitted curve.

import { S, emit, on, fmt } from './state.js';
import { dailyColumn } from '../engine/parsers.js';
import { weather, WEATHER_VARS, gdd, modis, MODIS, power, POWER_VARS } from '../connectors/sources.js';
import { toast } from '../shell.js';

const finite = (pts) => pts?.some((p) => Number.isFinite(p.v));

export function contextLayers() {
  const out = [];
  const { weather: w, power: p, file } = S.context;
  if (w) {
    for (const v of WEATHER_VARS) if (finite(w.series[v.id])) out.push({ id: `w:${v.id}`, key: `era5_${v.id}`, group: 'ERA5', name: `${v.name}, ${v.unit}`, points: w.series[v.id], bars: v.bars });
    out.push({ id: 'w:gdd', key: 'era5_gdd', group: 'ERA5', name: `Growing degree days, base ${S.gddBase} °C`, points: null });
  }
  if (p) for (const v of POWER_VARS) if (finite(p.series[v.id])) out.push({ id: `p:${v.id}`, key: `power_${v.id.toLowerCase()}`, group: 'NASA POWER', name: `${v.name}, ${v.unit}`, points: p.series[v.id], bars: v.bars });
  for (const [id, { points, seen }] of Object.entries(S.context.modis)) {
    const m = MODIS.find((x) => x.id === id);
    out.push({ id: `m:${id}`, key: `modis_${id}`, group: 'MODIS', name: `${m.name}${m.unit ? `, ${m.unit}` : ''}`, points, seen });
  }
  if (file) for (const c of file.columns.slice(0, 60)) out.push({ id: `f:${c}`, key: c, group: file.name, name: c, points: null, col: c });
  return out;
}

const COLORS = ['#2563a8', '#c2621a', '#8b3f96'];

/** The drivers on the chart, at most three. Each keeps its place, and so its colour, when another is removed. */
export function shownLayers() {
  const all = contextLayers();
  return (S.context.layers || []).flatMap((id, i) => {
    const layer = all.find((l) => l.id === id);
    return layer ? [{ ...layer, color: COLORS[i] }] : [];
  });
}
export const roomForLayer = () => shownLayers().length < COLORS.length;

export function showLayer(id) {
  const here = new Set(shownLayers().map((l) => l.id));
  if (here.has(id)) return;
  const places = COLORS.map((_, i) => (here.has(S.context.layers?.[i]) ? S.context.layers[i] : null));
  const free = places.indexOf(null);
  places[free < 0 ? places.length - 1 : free] = id;
  S.context.layers = places;
}
export function hideLayer(id) { S.context.layers = S.context.layers.map((x) => (x === id ? null : x)); }

const columns = new WeakMap(); // daily values of a logger file's columns
export function layerPoints(layer) {
  if (layer.id === 'w:gdd') {
    const w = S.context.weather.series;
    return S.analysis.seasons.flatMap((s) => gdd(w.temperature_2m_min, w.temperature_2m_max, S.gddBase, s.t0).filter((p) => p.t <= s.t1));
  }
  if (layer.col) {
    if (!columns.has(S.context.file)) columns.set(S.context.file, new Map());
    const kept = columns.get(S.context.file);
    if (!kept.has(layer.col)) kept.set(layer.col, dailyColumn(S.context.file, layer.col));
    return kept.get(layer.col);
  }
  return layer.points;
}

export const SERVICES = [
  { id: 'era5', name: 'ERA5 weather', what: 'Daily temperature, rain, radiation, VPD, reference ET and soil moisture.', who: 'Open-Meteo', has: () => !!S.context.weather },
  { id: 'power', name: 'NASA POWER', what: 'Daily PAR, solar radiation, humidity and root-zone soil wetness.', who: 'NASA Langley', has: () => !!S.context.power },
  { id: 'modis', name: 'MODIS', what: 'Satellite NDVI and EVI every 8 days, GPP, LAI, surface temperature and ET at the site.', who: 'ORNL DAAC', has: () => !S.context.modisPart?.[S.modisPick] && S.modisPick in S.context.modis },
  { id: 'file', name: 'Flux or logger file', what: 'AmeriFlux, FLUXNET or Campbell TOA5 data from your disk.', who: 'Read in this browser', has: () => !!S.context.file },
];

/** Downloads in progress: service id -> { progress }. They go on while other steps are open. */
export const fetching = new Map();
on('project', () => fetching.clear());

export async function addService(id) {
  if (fetching.has(id)) return;
  const context = S.context; // a different project gets a different object
  const job = { progress: null };
  fetching.set(id, job);
  emit('fetching');
  try {
    const pts = S.analysis.points;
    const from = fmt.iso(pts[0].t - 30), to = fmt.iso(pts.at(-1).t + 5);
    const { lat, lon } = S.site;
    let layer, note = '';
    if (id === 'era5') { context.weather = await weather(lat, lon, from, to); layer = 'w:temperature_2m_mean'; }
    if (id === 'power') { context.power = await power(lat, lon, from, to); layer = 'p:ALLSKY_SFC_PAR_TOT'; }
    if (id === 'modis') {
      const pid = S.modisPick;
      const res = await modis(pid, lat, lon, from, to, (p) => { job.progress = p; emit('fetching'); });
      context.modis = { ...context.modis, [pid]: { points: res.points, seen: res.seen } };
      context.modisPart = { ...context.modisPart, [pid]: res.missing };
      layer = `m:${pid}`;
      if (res.missing) note = ` ${res.missing} part${res.missing > 1 ? 's' : ''} of the period did not arrive; add it again to fetch the rest.`;
    }
    if (context !== S.context) return;
    showLayer(layer);
    fetching.delete(id);
    if (note) toast(`${SERVICES.find((s) => s.id === id).name} added.${note}`, { ms: 7000 });
    emit('edited');
    if (S.step === 5) emit('rerender');
  } catch (err) {
    if (context === S.context) toast(`Not added. ${err.message}`, { error: true, ms: 7000 });
  } finally {
    if (fetching.get(id) === job) fetching.delete(id);
    emit('fetching');
  }
}
