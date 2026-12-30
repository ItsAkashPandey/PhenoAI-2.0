// Step 1, Load: station archive, your own folder, or a ready time series.

import { S, EXTRACT, emit, on, ask, imageWorker, activeItems, fmt, clock, unclock, setStep, PALETTE } from './state.js';
import { record, clearHistory } from './history.js';
import { parseName, summarise, spreadDay, TYPES } from '../engine/nomenclature.js';
import { DEFAULTS } from '../engine/analyze.js';
import { parseTable, dailyColumn } from '../engine/parsers.js';
import { stations, stationSeries, phenocamSeries, phenocamCameras, phenocamRois, phenocamReady } from '../connectors/sources.js';
import { archiveWindows } from '../connectors/seasons.js';
import { COVER, indexSite, matches, parseQuery } from '../connectors/sitesearch.js';
import { asset } from '../config.js';
import { toast, esc, I, shake, debounce, fetchWithTimeout, enhance } from '../shell.js';
import { TimeChart } from '../charts/timechart.js';
import { busyHTML, startOrbs, setBusy } from './orb.js';
import { viewSegments } from '../engine/vision.js';
import { applyCleaning } from './cleaning.js';
import { quietly, savedProject, recentProjects, forget, applySaved, closeTab } from './session.js';
import { wipe } from '../lib/store.js';
import { setFoot } from './frame.js';

const IMG_RX = /\.(jpe?g|png|webp)$/i;
const SAMPLE = { id: 'kvk-p2', station: 'kvk' };
let loading = null; // the read in progress: {label, resolve, byId, failed}
let nextId = 0; // never reset, so results of an earlier project cannot match a new frame
let ui = null;
let pick = { camera: null, range: 'w0', from: '', to: '', hours: [9, 16], per: 3, types: ['RGB'] };
let seriesPick = '';

function reset() {
  if (loading) { loading.reject(Object.assign(new Error('Stopped.'), { stopped: true })); loading = null; }
  for (const it of S.items) { if (it.thumb) URL.revokeObjectURL(it.thumb); if (it._obj) URL.revokeObjectURL(it._obj); }
  S.key = null; S.source = null; S.loading = null;
  S.items = []; S.rois = []; S.roiId = null; S.refId = null; S.shifts = null; S.views = []; S.measured = null; S.table = [];
  S.series = null; S.seriesTable = null; S.analysis = null; S.edits = {}; S.restoredFit = null; S.camera = null;
  S.site = { name: '', lat: null, lon: null };
  S.context = { weather: null, power: null, modis: {}, file: null, layers: [] };
  Object.assign(S, EXTRACT, { options: { ...DEFAULTS } });
  S.dirty = { measure: true, analyze: true };
  imageWorker.postMessage({ type: 'reset', width: 160 });
  clearHistory();
  emit('project');
}

on('items', (m) => {
  if (!loading) return;
  for (const r of m.items) {
    const it = loading.byId.get(r.id);
    if (!it) continue;
    if (r.error) { it.error = r.error; it.excluded = true; loading.failed.push(it); continue; }
    Object.assign(it, { w: r.w, h: r.h, natural: r.natural, quality: r.quality, whole: r.whole, gps: r.gps, ndviDecoded: r.ndviDecoded });
    if (r.thumb) { it.blob = r.thumb; it.thumb = URL.createObjectURL(r.thumb); }
    if (it.time == null && r.exifTime != null) { it.time = r.exifTime; it.timeSource = 'EXIF'; }
    if (r.gps && S.site.lat == null) { S.site.lat = r.gps[0]; S.site.lon = r.gps[1]; }
  }
  S.loading = { label: loading.label, done: m.done, total: m.total };
  const stage = document.querySelector('#stage');
  if (stage) setBusy(stage, { detail: `${m.done.toLocaleString('en')} of ${m.total.toLocaleString('en')} images`, progress: m.done / m.total });
  if (m.done === m.total) { const { resolve, failed } = loading; loading = null; S.loading = null; resolve(failed); }
});

function toItem(f) {
  const name = f.file ? f.file.name : f.name;
  const path = f.path || f.file?.webkitRelativePath || name;
  const meta = f.type ? { camera: f.camera, type: f.type, time: f.time, pattern: f.pattern } : parseName(name, path);
  return {
    id: `i${nextId++}`, name, path, file: f.file, url: f.url,
    key: f.key || (f.file ? `${path}|${f.file.size}|${f.file.lastModified}` : undefined),
    ...meta, timeSource: f.timeSource || (meta.time != null ? 'file name' : null), flags: [], excluded: false, manual: f.manual ?? null,
  };
}

/** Read frames in the workers. Resolves to the ones that could not be read. */
function read(items, label) {
  return new Promise((resolve, reject) => {
    loading = { resolve, reject, label, failed: [], byId: new Map(items.map((i) => [i.id, i])) };
    S.loading = { label, done: 0, total: items.length };
    emit('rerender');
    imageWorker.postMessage({ type: 'add', items: items.map(({ id, file, url, key, type }) => ({ id, file, url, key, type })) });
  });
}

async function addImages(list, label = 'Reading images') {
  const items = list.filter((f) => IMG_RX.test(f.file ? f.file.name : f.name)).map(toItem);
  if (!items.length) throw new Error('No JPEG, PNG or WebP images found. Convert TIFF or RAW files first.');
  reset();
  S.source = 'images';
  S.items = items;
  S.camera = summarise(items)[0].camera;
  const failed = await read(items, label);
  S.items = S.items.filter((i) => !i.error);
  if (!S.items.length) { const why = failed[0]?.error; reset(); throw new Error(`None of the images could be read. ${why || ''}`.trim()); }
  if (failed.length) toast(`${failed.length.toLocaleString('en')} of ${items.length.toLocaleString('en')} images could not be read and are left out.`, { ms: 6000 });
  applyCleaning();
  pickReference();
}

/**
 * With one image per day, a day whose frame turns out faulty gets the next nearest one instead,
 * so a sensor fault or a passing cloud does not cost the whole day. `spare` maps an item's
 * path to the other frames of that day, nearest noon first.
 */
async function replaceFaulty(spare) {
  const wanted = (it) => !it.flags.some((f) => S.exclude[f]);
  const tried = new Map(); // first frame of the day -> all frames read for it
  for (const it of S.items) if (spare.get(it.path)?.length) tried.set(it, [it]);
  for (let round = 0; round < 3; round++) {
    const more = [];
    for (const [it, list] of tried) {
      if (list.some(wanted) || !spare.get(it.path)[round]) continue;
      const next = toItem(spare.get(it.path)[round]);
      list.push(next);
      more.push(next);
    }
    if (!more.length) break;
    S.items.push(...more);
    await read(more, `Replacing ${more.length} faulty frames`);
    S.items = S.items.filter((i) => !i.error);
    applyCleaning();
  }
  const drop = new Set();
  let swapped = 0;
  for (const list of tried.values()) {
    if (list.length < 2) continue;
    const read2 = list.filter((i) => !i.error);
    const best = read2.find(wanted) || read2[0];
    if (best !== list[0]) swapped++;
    for (const i of read2) if (i !== best) drop.add(i.id);
  }
  if (!drop.size) return 0;
  for (const i of S.items) if (drop.has(i.id) && i.thumb) URL.revokeObjectURL(i.thumb);
  S.items = S.items.filter((i) => !drop.has(i.id)).sort((a, b) => a.time - b.time);
  imageWorker.postMessage({ type: 'drop', ids: [...drop] });
  applyCleaning();
  return swapped;
}

export function pickReference() {
  // a green, sharp, well-exposed RGB frame makes a good reference for drawing areas
  const rgb = activeItems().filter((i) => (i.type === 'RGB' || i.type === 'Color') && i.whole && i.quality);
  const clean = rgb.filter((i) => !i.excluded && !i.flags?.length && i.quality.brightness > 60);
  const cands = clean.length ? clean : rgb;
  const g = (i) => i.whole.g / (i.whole.r + i.whole.g + i.whole.b || 1);
  const green = cands.toSorted((a, b) => g(b) - g(a)).slice(0, Math.max(1, Math.ceil(cands.length * 0.25)));
  S.refId = (green.toSorted((a, b) => b.quality.sharpness - a.quality.sharpness)[0] || activeItems()[0])?.id;
}

/** Bring back the areas, choices and step saved for this project. Returns the step to show, or null. */
async function resume(saved) {
  if (!saved) return null;
  applySaved(saved);
  setName(S.name);
  if (S.source === 'images') {
    applyCleaning();
    if (S.shifts) {
      S.views = viewSegments(S.shifts);
      await ask('set-shifts', { shifts: S.shifts.map(({ id, dx, dy }) => ({ id, dx, dy })) });
    }
  }
  return Math.max(1, saved.step || 0);
}

function sayResumed(key, again) {
  toast('Your saved work on this project is back.', { action: { label: 'Start again', run: async () => { await forget(key); again(); } } });
}

/** Open a project from the browser's own storage. */
export async function openProject(key) {
  const saved = await savedProject(key);
  if (!saved) throw new Error('This project is no longer saved in this browser.');
  return quietly(async () => {
    if (saved.source === 'series') {
      reset();
      S.source = 'series';
      S.series = saved.series;
      S.seriesTable = saved.seriesTable;
    } else await addImages(saved.items, 'Opening saved images');
    S.key = key;
    return resume(saved);
  });
}

const setName = (n) => { S.name = n; const el = document.querySelector('#proj-name'); if (el) el.value = n; };

export async function loadSample() {
  const key = `sample|${SAMPLE.id}`;
  const saved = await savedProject(key);
  const man = await (await fetchWithTimeout(asset(`demo/${SAMPLE.id}/manifest.json`))).json();
  const st = (await stations()).find((s) => s.id === SAMPLE.station);
  return quietly(async () => {
    await addImages(man.files.map((f) => ({ name: f, url: asset(`demo/${SAMPLE.id}/${f}`), path: `${SAMPLE.id}/RGB/${f}` })), 'Reading the sample season');
    S.key = key;
    if (saved) { sayResumed(key, () => handle(loadSample, { then: 1 })); return resume(saved); }
    setName('Rice and wheat, KVK Dhanauri, one year');
    S.site = { name: st.name, lat: st.lat, lon: st.lon };
    S.options.seasonMode = 'auto';
    if (man.roi) S.rois.push({ id: 'r1', name: 'Crop field', kind: 'vegetation', polygon: man.roi, color: '#16a34a', version: 1 });
    if (man.panel) S.rois.push({ id: 'p1', name: 'White panel', kind: 'panel', polygon: man.panel, color: '#ffffff', version: 1 });
    S.roiId = 'r1';
    return 1;
  });
}

/** Crops can have several seasons a year. Woody and natural cover has one, which in the south crosses the new year. */
function seasonRule(crop, lat) {
  return crop ? { seasonMode: 'auto' } : lat < -10 ? { seasonMode: 'start', seasonStart: '07-01' } : { seasonMode: 'calendar' };
}

async function useSeries(key, points, label, kind, site, name, rule = { seasonMode: 'auto' }) {
  const saved = await savedProject(key);
  reset();
  S.source = 'series';
  S.key = key;
  S.series = { label, short: kind === 'file' ? undefined : 'GCC', points: points.filter((p) => Number.isFinite(p.v)), kind };
  if (saved) { const pts = S.series; await resume(saved); S.series = pts; }
  else { setName(name); Object.assign(S.options, rule); }
  if (site) S.site = site;
}

let archiveIndex = null;
async function archive() {
  if (!archiveIndex) archiveIndex = await (await fetchWithTimeout(asset('data/archive/index.json'))).json();
  return archiveIndex;
}
const keyCache = new Map();
async function cameraKeys(camera) {
  if (!keyCache.has(camera)) keyCache.set(camera, fetchWithTimeout(asset(`data/archive/${camera}.json`)).then((r) => r.json()));
  return keyCache.get(camera);
}

function selectFrames(doc, { from, to, hours, perDay, types }) {
  const t0 = Date.parse(from) / 864e5, t1 = Date.parse(to) / 864e5 + 1;
  const frames = [], spare = new Map();
  for (const type of types) {
    const byDay = new Map();
    for (const key of doc.types[type] || []) {
      const name = key.split('/').pop();
      const m = parseName(name, key);
      if (m.time == null || m.time < t0 || m.time >= t1) continue;
      const hour = (m.time % 1) * 24;
      if (hour < hours[0] || hour > hours[1]) continue;
      const frame = { name, url: doc.base + key, path: key };
      if (perDay === 'all') { frames.push(frame); continue; }
      const d = Math.floor(m.time);
      if (!byDay.has(d)) byDay.set(d, []);
      byDay.get(d).push({ hour, frame });
    }
    for (const list of byDay.values()) {
      const { chosen, rest } = spreadDay(list, perDay, hours);
      frames.push(...chosen.map((x) => x.frame));
      // IR and NDVI frames pair with the RGB frame taken in the same minute, so only RGB is replaced
      if (perDay === 1 && type === 'RGB' && types.length === 1) spare.set(chosen[0].frame.path, rest.map((x) => x.frame));
    }
  }
  return { frames, spare };
}

/** "Feb to Nov 2026" or "Nov 2025 to May 2026". */
function monthSpan(t0, t1) {
  const part = (t, o) => new Date(t * 864e5).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC', ...o });
  const last = part(t1, { year: 'numeric' });
  if (part(t0, { year: 'numeric' }) === last) return last;
  return `${part(t0, new Date(t0 * 864e5).getUTCFullYear() === new Date(t1 * 864e5).getUTCFullYear() ? {} : { year: 'numeric' })} to ${last}`;
}

/** Areas we use ourselves for the stations, so a camera opens ready to extract. */
async function stationAreas(camera) {
  try { return (await (await fetchWithTimeout(asset('data/archive/areas.json'))).json())[camera] || []; } catch { return []; }
}

/** Stream frames from the station archive (S3 behind CloudFront) straight into the Studio. */
export async function loadArchive({ camera, from, to, hours = [9, 16], perDay = 3, types = ['RGB'] }) {
  const idx = await archive();
  const meta = idx.cameras.find((c) => c.id === camera);
  if (!meta) throw new Error(`Camera ${camera} is not in the archive.`);
  const key = ['archive', camera, from, to >= dayStr(meta.last) ? 'latest' : to, hours.map(clock).join('-'), perDay, types.join('+')].join('|');
  const [doc, list, areas, saved] = await Promise.all([cameraKeys(camera), stations(), stationAreas(camera), savedProject(key)]);
  const st = list.find((x) => x.id === meta.station);
  const { frames, spare } = selectFrames(doc, { from, to, hours, perDay, types });
  if (!frames.length) throw new Error('No images between those dates and times.');
  S.hours = hours.slice();
  return quietly(async () => {
    await addImages(frames, `Streaming ${frames.length.toLocaleString('en')} images from the archive`);
    const swapped = await replaceFaulty(spare);
    pickReference();
    S.key = key;
    const cams = idx.cameras.filter((c) => c.station === meta.station).length;
    const place = `${st?.name || camera}${cams > 1 ? `, ${meta.label}` : ''}, `;
    const name = place + monthSpan(S.items[0].time, S.items.at(-1).time);
    if (saved) {
      sayResumed(key, () => handle(() => loadArchive({ camera, from, to, hours, perDay, types }), { then: 1 }));
      const step = await resume(saved);
      // our own name carries the months, and the archive may have grown since
      if (S.name.startsWith(place) && / \d{4}$/.test(S.name)) setName(name);
      return step;
    }
    setName(name);
    S.site = { name: st?.name || camera, lat: st?.lat ?? null, lon: st?.lon ?? null };
    // a forest has one season a year; its small changes must not be cut into several
    S.options.seasonMode = st?.kind === 'cropland' ? 'auto' : 'calendar';
    S.rois = areas.map(({ name, polygon, kind = 'vegetation' }, i) => ({ id: `r${i + 1}`, name, kind, polygon, color: kind === 'panel' ? '#ffffff' : PALETTE[i], version: 1 }));
    S.roiId = S.rois.find((r) => r.kind !== 'panel')?.id ?? null;
    toast(`${S.items.length.toLocaleString('en')} images read${swapped ? `, ${swapped} faulty frames replaced by the next one that day` : ''}.`, { ms: 5000 });
    return 1;
  });
}

export async function loadStation(cameraId) {
  const list = await stations();
  const st = list.find((s) => s.cameras.some((c) => c.id === cameraId));
  if (!st) throw new Error(`Unknown station camera ${cameraId}.`);
  const cam = st.cameras.find((c) => c.id === cameraId);
  await useSeries(`station|${cameraId}`, await stationSeries(cameraId), `${st.name}, ${cam.label}, GCC daily 90th percentile`, 'station', { name: st.name, lat: st.lat, lon: st.lon }, `${st.name}, ${cam.label}`, seasonRule(st.kind === 'cropland', st.lat));
}

export async function loadPhenocam(roi, lat, lon) {
  const site = roi.split('_')[0];
  let la = lat != null ? +lat : null, lo = lon != null ? +lon : null;
  if (la == null) {
    const c = (await phenocamCameras()).find((x) => x.id === site);
    if (c) { la = c.lat; lo = c.lon; }
  }
  await useSeries(`phenocam|${roi}`, await phenocamSeries(roi), `PhenoCam ${roi}, GCC daily 90th percentile`, 'phenocam', { name: site, lat: la, lon: lo }, `PhenoCam ${roi}`, seasonRule(['AG', 'GR', 'SH', 'NV', 'XX'].includes(roi.split('_')[1]), la));
}

async function loadTableFile(file) {
  const tbl = parseTable(await file.text(), file.name);
  if (!tbl.columns.length) throw new Error('No numeric columns found in the file.');
  const col = tbl.preferred || tbl.columns[0];
  const site = tbl.meta?.lat ? { name: tbl.meta.site || file.name, lat: +tbl.meta.lat, lon: +tbl.meta.lon } : null;
  await useSeries(`table|${file.name}|${file.size}|${file.lastModified}`, [], '', 'file', site, file.name.replace(/\.[a-z0-9]+$/i, ''));
  S.seriesTable = { name: file.name, ...tbl };
  S.series = { label: `${file.name}, ${col}`, points: dailyColumn(tbl, col, 'mean'), kind: 'file', column: col };
}

function pickFiles({ folder = false, accept = 'image/*' } = {}) {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.multiple = true;
    inp.accept = accept;
    if (folder) inp.webkitdirectory = true;
    inp.onchange = () => resolve([...inp.files]);
    inp.click();
  });
}

async function walkEntries(items) {
  const out = [];
  const walk = async (entry, path = '') => {
    if (entry.isFile) {
      const file = await new Promise((r, j) => entry.file(r, j));
      out.push({ file, path: path + file.name });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((r, j) => reader.readEntries(r, j));
        for (const e of batch) await walk(e, `${path}${entry.name}/`);
      } while (batch.length);
    }
  };
  for (const it of items) {
    const e = it.webkitGetAsEntry?.();
    if (e) await walk(e);
    else if (it.getAsFile()) out.push({ file: it.getAsFile() });
  }
  return out;
}

/** Run a loader; on success move to the step it returns, or to `then`. */
export async function handle(fn, { then } = {}) {
  try {
    const step = await fn();
    const to = Number.isInteger(step) ? step : then;
    if (to != null) setStep(to);
    else emit('rerender');
  } catch (err) {
    if (err.stopped) return;
    loading = null; S.loading = null;
    toast(err.message, { error: true, ms: 6000 });
    emit('rerender');
  }
}

async function handleFiles(entries) {
  const imgs = entries.filter((e) => IMG_RX.test(e.file.name));
  const tables = entries.filter((e) => /\.(csv|dat|txt|tsv)$/i.test(e.file.name));
  if (imgs.length) {
    const size = imgs.reduce((a, e) => a + e.file.size, 0);
    const key = `folder|${imgs.length}|${size}|${imgs[0].path || imgs[0].file.name}`;
    const saved = await savedProject(key);
    return quietly(async () => {
      await addImages(imgs);
      S.key = key;
      if (saved) { sayResumed(key, () => handle(() => handleFiles(entries), { then: 1 })); return resume(saved); }
      const folder = (imgs[0].path || '').split('/')[0];
      setName(folder && !IMG_RX.test(folder) ? folder : S.camera);
      S.options.seasonMode = 'auto';
      toast(`${S.items.length.toLocaleString('en')} images read.`);
      return 1;
    });
  }
  if (tables.length) { await loadTableFile(tables[0].file); return 0; }
  throw new Error('Use JPEG, PNG or WebP images, or a CSV or .dat file.');
}

/** Small WebP made by the worker; falls back to the full image until it exists. */
export function thumbUrl(it) {
  return it.thumb || fullUrl(it);
}

export function fullUrl(it) {
  if (it.url) return it.url;
  if (!it._obj && it.file) it._obj = URL.createObjectURL(it.file);
  return it._obj || it.thumb;
}

// ---- empty state: choose a source ---------------------------------------------------
const dayStr = (s) => (s ? `${s.slice(0, 4)}-${s.slice(5, 7)}-${s.slice(8, 10)}` : '');
const monthYear = (s) => new Date(`${dayStr(s)}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A crop season for cropland cameras, a calendar year for forest cameras, or custom dates. */
function rangeDates(c, st) {
  const wins = archiveWindows(c, st);
  const w = pick.range.startsWith('w') ? wins[+pick.range.slice(1)] || wins[0] : null;
  if (w) return [w.from, w.to];
  const last = dayStr(c.last), first = dayStr(c.first);
  const back = new Date(Date.parse(last) - 365 * 864e5).toISOString().slice(0, 10);
  return [pick.from || (back < first ? first : back), pick.to || last];
}

/** The frames the current choices would load, and their size. */
function planned(c, st, doc) {
  const [from, to] = rangeDates(c, st);
  const frames = selectFrames(doc, { from, to, hours: pick.hours, perDay: pick.per, types: pick.types }).frames.length;
  const total = Object.values(c.counts).reduce((a, b) => a + b, 0);
  return { frames, mb: Math.round((frames * c.bytes) / total / 1e6), from, to };
}

const timeFields = ([h0, h1]) => `<div class="row2" id="times"><label class="field"><span>From</span><input class="input mono" type="time" value="${clock(h0)}" required></label><label class="field"><span>To</span><input class="input mono" type="time" value="${clock(h1)}" required></label></div>`;

/** Calls `use` with [from, to] in hours whenever both boxes hold a window that makes sense. */
function bindTimes(host, use) {
  const boxes = [...host.querySelectorAll('#times input')];
  for (const b of boxes) b.addEventListener('change', () => {
    const [h0, h1] = boxes.map((x) => (x.value ? unclock(x.value) : NaN));
    const ok = h0 < h1;
    boxes.forEach((x) => x.toggleAttribute('aria-invalid', !ok));
    if (ok) use([h0, h1]);
  });
}

async function archiveTab(host) {
  host.innerHTML = '<div class="skel" style="height:160px"></div>';
  let idx, list, doc;
  try {
    [idx, list] = await Promise.all([archive(), stations()]);
    if (S.pendingArchive && idx.cameras.some((c) => c.id === S.pendingArchive)) pick.camera = S.pendingArchive;
    S.pendingArchive = null;
    pick.camera ||= idx.cameras[0].id;
    doc = await cameraKeys(pick.camera);
  } catch (err) { if (host.isConnected) host.innerHTML = `<p class="note warn">Archive list not available. ${esc(err.message)}</p>`; return; }
  // the user may have moved on (sample, another tab) while the list loaded
  if (!host.isConnected || S.source || S.loading) return;
  const c = idx.cameras.find((x) => x.id === pick.camera);
  const st = list.find((s) => s.id === c.station);
  const wins = archiveWindows(c, st);
  if (pick.range.startsWith('w') && !wins[+pick.range.slice(1)]) pick.range = wins.length ? 'w0' : 'custom';
  const e = planned(c, st, doc);
  host.innerHTML = `
    <div class="sect"><h2 class="sect-title">Camera</h2>
      <p><b>${esc(st?.name || c.station)}</b>, ${esc(c.label)}<br><span class="muted">${monthYear(c.first)} to ${monthYear(c.last)}</span></p>
      <p class="hint">Pick another station on the right.</p></div>
    <div class="sect"><h2 class="sect-title">${st?.kind === 'cropland' ? 'Crop season' : 'Year'}</h2>
      <div class="opt-list" id="ar-range">${[...wins.map((w, i) => [`w${i}`, w.label, `${w.from} to ${w.to}${w.partial ? ', images so far' : ''}`]), ['custom', 'Custom dates', 'Any range inside the archive']].map(([v, l, d]) => `<label class="opt"><input type="radio" name="ar-range" value="${v}" ${pick.range === v ? 'checked' : ''}><span><b>${esc(l)}</b><small>${esc(d)}</small></span></label>`).join('')}</div>
      ${pick.range === 'custom' ? `<div class="row2"><label class="field"><span>From</span><input class="input mono" type="date" id="ar-from" min="${dayStr(c.first)}" max="${dayStr(c.last)}" value="${e.from}"></label><label class="field"><span>To</span><input class="input mono" type="date" id="ar-to" min="${dayStr(c.first)}" max="${dayStr(c.last)}" value="${e.to}"></label></div>` : ''}</div>
    <div class="sect"><h2 class="sect-title">Time of day</h2>${timeFields(pick.hours)}</div>
    <div class="sect"><h2 class="sect-title">Images per day</h2>
      <div class="seg fill" id="ar-per">${[[1, 'One'], [3, 'Three'], ['all', 'All']].map(([v, l]) => `<button type="button" aria-pressed="${pick.per === v}" data-v="${v}">${l}</button>`).join('')}</div>
      <p class="hint">Three, spread over those hours, already give a steady curve. One is quicker but noisier.</p></div>
    <div class="sect"><h2 class="sect-title">Image types</h2>
      <div class="stack">${Object.entries(c.counts).sort((a, b) => TYPES.indexOf(a[0]) - TYPES.indexOf(b[0])).map(([t, n]) => `<label class="check"><input type="checkbox" value="${t}" ${pick.types.includes(t) ? 'checked' : ''}><span>${t}<span class="sub">${n.toLocaleString('en')} in the archive</span></span></label>`).join('')}</div></div>
    <div class="sect"><p class="est" id="ar-est"></p></div>`;
  setFoot(`<button class="btn lg accent next" id="ar-go">${I.download}<span></span></button>`);
  const go = document.querySelector('#ar-go');
  const tell = ({ frames, mb }) => {
    host.querySelector('#ar-est').textContent = frames ? `About ${mb.toLocaleString('en')} MB the first time. Later visits read them from this browser.` : 'No images between those dates and times.';
    go.querySelector('span').textContent = `Load ${frames.toLocaleString('en')} images`;
    go.disabled = !frames;
  };
  tell(e);
  enhance(host);
  host.querySelectorAll('[name=ar-range]').forEach((r) => r.addEventListener('change', () => { pick.range = r.value; archiveTab(host); }));
  host.querySelector('#ar-per').onclick = (ev) => { const b = ev.target.closest('button'); if (b) { pick.per = +b.dataset.v || 'all'; archiveTab(host); } };
  bindTimes(host, (hours) => { pick.hours = hours; tell(planned(c, st, doc)); });
  host.querySelector('#ar-from')?.addEventListener('change', (ev) => { pick.from = ev.target.value; archiveTab(host); });
  host.querySelector('#ar-to')?.addEventListener('change', (ev) => { pick.to = ev.target.value; archiveTab(host); });
  host.querySelectorAll('.stack input').forEach((cb) => cb.addEventListener('change', () => {
    pick.types = [...host.querySelectorAll('.stack input:checked')].map((x) => x.value);
    archiveTab(host);
  }));
  go.onclick = (ev) => {
    const [from, to] = rangeDates(c, st);
    handle(() => loadArchive({ camera: c.id, from, to, hours: pick.hours, perDay: pick.per, types: pick.types }), { then: 1 });
    ev.currentTarget.disabled = true;
  };
}

/** The last three years of a series, small enough for a list. */
function spark(points = []) {
  const end = points.at(-1)?.t;
  const pts = points.filter((p) => p.t > end - 1095);
  if (pts.length < 2) return '<svg viewBox="0 0 112 72" aria-hidden="true"></svg>';
  const t0 = pts[0].t;
  const bins = Array.from({ length: 50 }, () => []);
  for (const p of pts) bins[Math.min(49, Math.floor(((p.t - t0) / (end - t0 || 1)) * 50))].push(p.v);
  const line = bins.map((b, i) => [i, b.reduce((a, v) => a + v, 0) / b.length]).filter(([, v]) => Number.isFinite(v));
  const lo = Math.min(...line.map(([, v]) => v));
  const span = Math.max(...line.map(([, v]) => v)) - lo || 1;
  return `<svg viewBox="0 0 112 72" aria-hidden="true"><polyline points="${line.map(([i, v]) => `${(8 + i * 1.96).toFixed(1)},${(60 - ((v - lo) / span) * 48).toFixed(1)}`).join(' ')}"/></svg>`;
}

let showAllWork = false;
async function recentWork(st) {
  const list = await recentProjects();
  const pad = st.querySelector('.stage-pad');
  if (!list.length || !pad || pad.querySelector('#recent') || S.source || S.loading) return;
  const box = document.createElement('div');
  box.className = 'sheet';
  box.id = 'recent';
  box.innerHTML = `<div class="sheet-top"><h2>Recent work</h2><button class="btn sm plain" id="wipe" type="button">Clear all</button></div>
    <div class="st-list">${list.map(({ k, at, v }, i) => `<div class="st-row recent"${i < 4 || showAllWork ? '' : ' hidden'}>${v.source === 'images' ? `<img alt="" width="112" height="72" data-i="${i}">` : spark(v.series?.points)}
      <span><b>${esc(v.name)}</b><span class="meta">${v.source === 'images' ? `${fmt.int(v.items.length)} images, ${v.rois.length} area${v.rois.length === 1 ? '' : 's'}` : `${fmt.int(v.series?.points.length)} values`}. Saved ${new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.</span></span>
      <span class="acts"><button class="btn sm ghost" type="button" data-open="${esc(k)}">Open</button><button class="icon-btn" type="button" data-forget="${esc(k)}" aria-label="Remove ${esc(v.name)}">${I.trash}</button></span></div>`).join('')}</div>
    ${list.length > 4 && !showAllWork ? `<button class="btn sm plain" id="more-work" type="button" style="margin-top:8px">Show all ${list.length}</button>` : ''}`;
  pad.prepend(box);
  box.querySelectorAll('img[data-i]').forEach((im) => {
    const { cover } = list[+im.dataset.i].v;
    if (!cover) return;
    im.src = URL.createObjectURL(cover);
    im.onload = () => URL.revokeObjectURL(im.src);
  });
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.open) { handle(() => openProject(b.dataset.open)); return; }
    if (b.dataset.forget) { await forget(b.dataset.forget); box.remove(); recentWork(st); return; }
    if (b.id === 'more-work') { showAllWork = true; box.querySelectorAll('.st-row[hidden]').forEach((r) => { r.hidden = false; }); b.remove(); return; }
    if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Delete all saved work?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = 'Clear all'; } }, 4000); return; }
    await wipe();
    closeTab();
    box.remove();
    toast('Saved projects and frames are deleted from this browser.');
  });
}

async function archiveStage(st) {
  st.innerHTML = `<div class="stage-pad"><div class="sheet"><div class="sheet-top"><h2>Station archive</h2><span class="caption">Images stream from the archive. Pick a camera.</span></div><div class="st-list" id="st-list"><div class="skel" style="height:88px"></div><div class="skel" style="height:88px"></div><div class="skel" style="height:88px"></div></div></div></div>`;
  recentWork(st);
  let idx, list;
  try { [idx, list] = await Promise.all([archive(), stations()]); } catch (err) { const h = st.querySelector('#st-list'); if (h) h.innerHTML = `<p class="note warn">${esc(err.message)}</p>`; return; }
  const host = st.querySelector('#st-list');
  if (!host) return;
  host.innerHTML = `
    <button class="st-row" type="button" data-sample><img src="${asset('stations/kvk.webp')}" alt="" width="112" height="72" loading="lazy" decoding="async"><span><b>Sample season</b><span class="meta">KVK Dhanauri, Camera 2. Rice then wheat, Jun 2025 to May 2026, 174 midday images.</span></span><span class="go">Open</span></button>
    ${idx.cameras.map((c) => {
      const s = list.find((x) => x.id === c.station);
      const total = Object.values(c.counts).reduce((a, b) => a + b, 0);
      return `<button class="st-row" type="button" data-cam="${c.id}" aria-pressed="${c.id === pick.camera}">
        <img src="${asset((s?.image || '').replace(/\.jpg$/, '.webp'))}" alt="" width="112" height="72" loading="lazy" decoding="async">
        <span><b>${esc(s?.name || c.station)}, ${esc(c.label)}</b><span class="meta">${esc(s?.ecosystem || '')}. ${monthYear(c.first)} to ${monthYear(c.last)}. ${total.toLocaleString('en')} images.</span>
          <span class="cams">${Object.keys(c.counts).sort((a, b) => TYPES.indexOf(a) - TYPES.indexOf(b)).map((t) => `<span class="tag">${t}</span>`).join('')}</span></span>
        <span class="go">${c.id === pick.camera ? 'Selected' : 'Select'}</span></button>`;
    }).join('')}`;
  host.onclick = (e) => {
    const b = e.target.closest('.st-row');
    if (!b) return;
    if (b.dataset.sample != null) return handle(loadSample, { then: 1 });
    pick.camera = b.dataset.cam;
    host.querySelectorAll('[data-cam]').forEach((x) => { x.setAttribute('aria-pressed', String(x === b)); x.querySelector('.go').textContent = x === b ? 'Selected' : 'Select'; });
    ui.panelApi.redraw();
  };
}

function folderTab(host) {
  host.innerHTML = `
    <div class="sect"><h2 class="sect-title">What to load</h2>
      <p>A folder of JPEG, PNG or WebP frames from one or more phenocams. RGB, IR, NDVI and Color sub-folders are read together and paired by capture time.</p></div>
    <div class="sect"><h2 class="sect-title">File names</h2>
      <p>The date and time are read from the name, for example <span class="mono">Photo2_2025_06_01_12_15_14.jpg</span> or <span class="mono">site_20250601_121514.jpg</span>. Without a date in the name, EXIF time is used.</p></div>
    <div class="sect"><h2 class="sect-title">Privacy</h2><p>Images are read in this browser and never uploaded. Small previews and your settings are kept here so you can carry on later; clear them under Recent work.</p></div>`;
  setFoot(`<button class="btn lg accent next" id="pick-folder">${I.folderOpen}Choose a folder</button>`, (f) => { f.querySelector('#pick-folder').onclick = chooseFolder; });
}

async function chooseFolder() {
  const files = await pickFiles({ folder: true });
  if (files.length) handle(() => handleFiles(files.map((file) => ({ file, path: file.webkitRelativePath }))));
}

function folderStage(st) {
  st.innerHTML = `<div class="stage-pad"><div class="drop" id="drop">
      <svg class="ill" viewBox="0 0 88 88" aria-hidden="true"><g fill="none" stroke-linejoin="round"><rect x="14" y="24" width="52" height="40" rx="6" fill="#fff" stroke="#c9cfcc"/><rect x="20" y="18" width="52" height="40" rx="6" fill="#fff" stroke="#b4bbb7"/><rect x="26" y="12" width="52" height="40" rx="6" fill="#eef6f0" stroke="#0f6b3a"/><path d="M30 44c5 0 6-1 8-6s3.5-12 7.5-12 5 7 7.5 12 3 6 9 6h6" stroke="#0f6b3a" stroke-width="2.2" stroke-linecap="round"/></g></svg>
      <h2>Drop an image folder here</h2>
      <p>Or choose it from your disk. Images are read in this browser and never uploaded.</p>
      <div class="acts"><button class="btn lg accent" data-act="folder">${I.folderOpen}Choose a folder</button><button class="btn lg ghost" data-act="sample">Open the sample season</button></div>
    </div></div>`;
  recentWork(st);
  const drop = st.querySelector('#drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault();
    const entries = await walkEntries([...e.dataTransfer.items]);
    handle(() => handleFiles(entries));
  });
  st.querySelector('[data-act=folder]').onclick = chooseFolder;
  st.querySelector('[data-act=sample]').onclick = () => handle(loadSample, { then: 1 });
}

let seriesText = '';
async function seriesTab(host) {
  host.innerHTML = `
    <div class="sect"><h2 class="sect-title">Daily series from a camera</h2>
      <label class="field"><span class="sr">Search cameras</span><input class="input" type="search" id="series-q" placeholder="Crop, species, country or site code" autocomplete="off" spellcheck="false" value="${esc(seriesText)}"></label>
      <label class="field"><span class="sr">Series</span><select class="select list" id="series-pick" size="9"></select></label>
      <p class="hint" id="series-n" role="status">Daily GCC already extracted. Skips straight to curve fitting.</p></div>
    <div class="sect"><h2 class="sect-title">Your own file</h2>
      <p>CSV, PhenoCam summary, AmeriFlux or FLUXNET half-hourly, or a Campbell logger TOA5 .dat file.</p>
      <button class="btn ghost" id="pick-table">${I.table}Choose a file</button></div>`;
  setFoot(`<button class="btn lg accent next" id="open-series" ${seriesPick ? '' : 'disabled'}>Open series</button>`);
  const sel = host.querySelector('#series-pick');
  sel.onchange = () => { seriesPick = sel.value; document.querySelector('#open-series').disabled = !seriesPick; seriesPreview(); };
  sel.ondblclick = () => document.querySelector('#open-series').click();
  const box = host.querySelector('#series-q');
  Promise.all([stations(), phenocamReady(), phenocamRois(), phenocamCameras().catch(() => [])]).then(([list, ready, rois, cams]) => {
    if (!sel.isConnected) return;
    const site = new Map(cams.map((c) => [c.id, c]));
    const rows = [
      ...list.flatMap((st) => st.cameras.filter((c) => !c.archiveOnly).map((c) => ({ value: `station:${c.id}`, text: `${st.name}, ${c.label}`, own: true, index: indexSite({ ...st, country: st.region.split(', ').at(-1) }, { extra: 'phenoai station' }) }))),
      ...rois.filter((r) => ready.has(r.roi)).map((r) => {
        const c = site.get(r.site) || {};
        return { value: `pc:${r.roi}`, text: `${r.site}, ${(COVER[r.veg] || r.veg).toLowerCase()}${r.roi.endsWith('_1000') ? '' : ` ${r.roi.split('_').at(-1)}`}, ${r.first?.slice(0, 4)}–${r.last?.slice(2, 4)}`, title: [r.roi, r.desc, c.country].filter(Boolean).join(', '), index: indexSite({ ...c, id: r.roi, veg: r.veg, veg2: null }, { rois: [r], extra: 'phenocam network' }) };
      }),
    ];
    const paint = () => {
      seriesText = box.value.trim();
      const words = parseQuery(seriesText);
      const hit = words.length ? rows.filter((r) => matches(r.index, words)) : rows;
      const group = (label, part) => { const g = document.createElement('optgroup'); g.label = label; g.append(...part.map((r) => { const o = new Option(r.text, r.value); o.title = r.title || r.text; return o; })); return part.length ? [g] : []; };
      sel.replaceChildren(...group('PhenoAI tower stations', hit.filter((r) => r.own)), ...group('PhenoCam Network', hit.filter((r) => !r.own)));
      sel.value = seriesPick;
      host.querySelector('#series-n').textContent = hit.length ? `${hit.length.toLocaleString('en')} series. Daily GCC is already extracted, so these open at curve fitting.` : 'No series matches.';
    };
    box.oninput = debounce(paint, 120);
    paint();
  }).catch(() => { host.querySelector('#series-n').textContent = 'The list of cameras did not load.'; });
  document.querySelector('#open-series').onclick = () => {
    const [kind, id] = seriesPick.split(':');
    if (id) handle(() => (kind === 'station' ? loadStation(id) : loadPhenocam(id)), { then: 4 });
  };
  host.querySelector('#pick-table').onclick = async () => {
    const files = await pickFiles({ accept: '.csv,.dat,.txt,.tsv' });
    if (files.length) handle(() => loadTableFile(files[0]));
  };
}

async function seriesPreview() {
  const st = ui?.stage;
  if (!st) return;
  if (!seriesPick) {
    st.innerHTML = `<div class="stage-pad"><div class="sheet"><div class="sheet-top"><h2>Preview</h2></div><p class="body">Choose a series to see it here before opening it.</p></div></div>`;
    return;
  }
  st.innerHTML = `<div class="stage-pad"><div class="sheet"><div class="sheet-top"><h2>Preview</h2><span class="caption">${esc(seriesPick.split(':')[1])}</span></div><div id="pv"><div class="skel" style="height:320px"></div></div></div></div>`;
  try {
    const [kind, id] = seriesPick.split(':');
    const pts = kind === 'station' ? await stationSeries(id) : await phenocamSeries(id);
    const host = st.querySelector('#pv');
    if (!host || S.source) return;
    host.replaceChildren();
    new TimeChart(host, { height: 320, yLabel: 'GCC, daily 90th percentile', legend: false }).update({ series: [{ id: 'v', label: 'GCC', kind: 'dots', r: 2, color: '#0f6b3a', points: pts, primary: true }] });
  } catch (err) {
    const pv = st.querySelector('#pv');
    if (pv) pv.innerHTML = `<p class="note warn">${esc(err.message)}</p>`;
  }
}

/** Back to the choice of data. The project stays under Recent work. */
function startOver() {
  closeTab();
  reset();
  setName('Untitled season');
  history.replaceState(null, '', location.pathname);
  emit('rerender');
}

// ---- loaded: summary ------------------------------------------------------------------
function hourHistogram(items) {
  const h = new Array(24).fill(0);
  for (const it of items) if (it.time != null) h[Math.floor(((it.time % 1) + 1) % 1 * 24)]++;
  const max = Math.max(1, ...h);
  return `<div class="hours" role="img" aria-label="Images per hour of day">${h.map((n, i) => `<span class="${i + 1 > S.hours[0] && i < S.hours[1] ? 'in' : ''}" style="--v:${(n / max).toFixed(3)}" title="${i}:00, ${n} images"></span>`).join('')}</div><div class="hours-axis mono"><span>0</span><span>6</span><span>12</span><span>18</span><span>24</span></div>`;
}

function siteFields(host) {
  host.insertAdjacentHTML('beforeend', `
    <div class="sect"><h2 class="sect-title">Site</h2>
      <label class="field"><span>Name</span><input class="input" id="site-name" value="${esc(S.site.name || '')}" placeholder="Field or forest name"></label>
      <div class="row2"><label class="field"><span>Latitude</span><input class="input mono" id="site-lat" inputmode="decimal" placeholder="29.93" value="${S.site.lat ?? ''}"></label>
      <label class="field"><span>Longitude</span><input class="input mono" id="site-lon" inputmode="decimal" placeholder="77.97" value="${S.site.lon ?? ''}"></label></div>
      <p class="hint">Used for weather, satellite and flux data in the last step. Paste "29.93, 77.97" into either box.</p></div>`);
  host.querySelector('#site-name').onchange = (e) => record('Rename site', () => { S.site.name = e.target.value; });
  const coord = (input, key, lim) => {
    input.onchange = () => {
      const raw = input.value.trim().replace(/[°\s]+/g, ' ');
      const both = raw.split(/[,;]\s*|\s+/).map((x) => parseFloat(x.replace(',', '.'))).filter(Number.isFinite);
      if (both.length === 2) {
        record('Set site location', () => { S.site.lat = both[0]; S.site.lon = both[1]; });
        host.querySelector('#site-lat').value = both[0];
        host.querySelector('#site-lon').value = both[1];
        return;
      }
      const v = parseFloat(raw.replace(',', '.'));
      if (raw && (!Number.isFinite(v) || Math.abs(v) > lim)) { input.setAttribute('aria-invalid', 'true'); shake(input); return; }
      input.removeAttribute('aria-invalid');
      record('Set site location', () => { S.site[key] = raw ? v : null; });
    };
  };
  coord(host.querySelector('#site-lat'), 'lat', 90);
  coord(host.querySelector('#site-lon'), 'lon', 180);
}

function imagesPanel(ui2) {
  const cams = summarise(S.items);
  ui2.panelApi = ui2.panel({
    step: 0, total: ui2.total, title: 'Load', hint: `${fmt.int(S.items.length)} files read.`,
    tabs: [{ id: 'summary', label: 'Summary' }, { id: 'hours', label: 'Time of day' }, { id: 'site', label: 'Site' }],
    next: ui2.nextStep('Continue to Clean'),
    body: (tab, host) => {
      const active = activeItems();
      const timed = active.filter((i) => i.time != null).length;
      if (tab === 'summary') {
        host.innerHTML = `
          ${cams.length > 1 ? `<div class="sect"><h2 class="sect-title">Camera</h2><div class="seg fill" id="cam-seg">${cams.map((c) => `<button type="button" aria-pressed="${c.camera === S.camera}" data-c="${esc(c.camera)}">${esc(c.camera)}</button>`).join('')}</div></div>` : ''}
          <div class="stats"><div class="stat"><span>Images</span><b>${fmt.int(active.length)}</b></div><div class="stat"><span>With a date</span><b>${fmt.int(timed)}</b></div></div>
          ${timed < active.length ? `<p class="note warn">${active.length - timed} images have no date in the name or EXIF. They are left out.</p>` : ''}
          <div class="sect"><h2 class="sect-title">Image types</h2><div class="stack">${TYPES.filter((t) => active.some((i) => i.type === t)).map((t) => `<p class="body-sm"><b>${t}</b>&ensp;${fmt.int(active.filter((i) => i.type === t).length)}</p>`).join('')}</div>
          <p class="hint">IR and NDVI frames taken within 3 minutes of an RGB frame are paired with it.</p></div>
          <button class="btn plain" id="start-over">${I.arrowLeft}Load different data</button>`;
        host.querySelector('#cam-seg')?.addEventListener('click', (e) => {
          const b = e.target.closest('button');
          if (!b || b.dataset.c === S.camera) return;
          S.camera = b.dataset.c;
          S.rois = []; S.roiId = null; S.shifts = null; S.views = []; S.dirty.measure = true;
          applyCleaning();
          pickReference();
          emit('rerender');
        });
        host.querySelector('#start-over').onclick = startOver;
      } else if (tab === 'hours') {
        host.innerHTML = `
          <div class="sect"><h2 class="sect-title">Keep images taken between</h2>${timeFields(S.hours)}
            <p class="hint">Light is steadiest around midday.${S.key?.startsWith('archive|') ? ' Only images from the times you loaded are here. Load again for earlier or later ones.' : ''}</p></div>
          <div class="sect"><h2 class="sect-title">Images per hour</h2><div id="per-hour">${hourHistogram(active)}</div></div>`;
        bindTimes(host, (hours) => {
          record('Change time of day', () => { S.hours = hours; S.dirty.measure = true; });
          host.querySelector('#per-hour').innerHTML = hourHistogram(active);
        });
      } else siteFields(host);
    },
  });
}

function imagesStage(st) {
  const cams = summarise(S.items);
  const sample = activeItems().filter((i) => (i.type === 'RGB' || i.type === 'Color') && i.time != null).sort((a, b) => a.time - b.time);
  const step = Math.max(1, Math.floor(sample.length / 48));
  const picks = sample.filter((_, i) => i % step === 0).slice(0, 48);
  st.innerHTML = `<div class="stage-pad">
    <div class="sheet"><div class="sheet-top"><h2>File names</h2><span class="caption">${fmt.int(S.items.length)} files, ${cams.length} camera${cams.length > 1 ? 's' : ''}</span></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Camera</th><th>Name pattern</th>${TYPES.map((t) => `<th class="num">${t}</th>`).join('')}<th>First</th><th>Last</th></tr></thead>
      <tbody>${cams.map((c) => `<tr><td><b>${esc(c.camera)}</b></td><td>${esc(c.patterns.join(', '))}</td>${TYPES.map((t) => `<td class="num">${c.types[t] ? fmt.int(c.types[t]) : '—'}</td>`).join('')}<td>${fmt.date(c.first)}</td><td>${fmt.date(c.last)}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="sheet"><div class="sheet-top"><h2>Contact sheet</h2><span class="caption">${step === 1 ? 'every image' : `every ${step}th image`}, ${esc(S.camera || '')}</span></div>
      <div class="thumbs">${picks.map((it) => `<div class="thumb"><img src="${thumbUrl(it)}" alt="Frame from ${fmt.stamp(it.time)}" loading="lazy" decoding="async"><span class="cap">${fmt.stamp(it.time)}</span></div>`).join('')}</div></div>
  </div>`;
}

function seriesLoaded(ui2) {
  const tbl = S.seriesTable;
  ui2.panelApi = ui2.panel({
    step: 0, total: ui2.total, title: 'Load', hint: esc(S.series.label),
    tabs: [{ id: 'summary', label: 'Summary' }, { id: 'site', label: 'Site' }],
    next: { label: 'Continue to Fit', run: () => setStep(4) },
    body: (tab, host) => {
      if (tab === 'site') return siteFields(host);
      host.innerHTML = `
        ${tbl ? `<div class="sect"><h2 class="sect-title">Format</h2><p>${esc(tbl.kind)}${tbl.station ? `, ${esc(tbl.station)}` : ''}</p>
          <label class="field"><span>Column to fit</span><select class="select" id="col">${tbl.columns.map((c) => `<option ${c === S.series.column ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label></div>` : ''}
        <div class="stats"><div class="stat"><span>Days</span><b>${fmt.int(S.series.points.length)}</b></div><div class="stat"><span>From</span><b class="sm">${fmt.date(S.series.points[0]?.t)}</b></div><div class="stat"><span>To</span><b class="sm">${fmt.date(S.series.points.at(-1)?.t)}</b></div></div>
        <p class="hint">Image steps are skipped for a ready series.</p>
        <button class="btn plain" id="start-over">${I.arrowLeft}Load different data</button>`;
      host.querySelector('#col')?.addEventListener('change', (e) => {
        S.series = { ...S.series, column: e.target.value, label: `${tbl.name}, ${e.target.value}`, points: dailyColumn(tbl, e.target.value, 'mean') };
        S.analysis = null;
        emit('rerender');
      });
      host.querySelector('#start-over').onclick = startOver;
    },
  });
  ui2.stage.innerHTML = `<div class="stage-pad"><div class="sheet"><div class="sheet-top"><h2>${esc(S.series.label)}</h2></div><div id="sc"></div></div></div>`;
  new TimeChart(ui2.stage.querySelector('#sc'), { height: 380, yLabel: S.series.column || 'GCC', legend: false }).update({ series: [{ id: 'v', label: 'Value', kind: 'dots', points: S.series.points, color: '#0f6b3a', r: 2.4, primary: true }] });
  ui2.dock(null);
}

export default {
  id: 'load',
  label: 'Load',
  locked: () => null,
  status: () => (S.source === 'images' && !S.loading ? `${fmt.int(activeItems().length)} images` : S.source === 'series' ? `${fmt.int(S.series?.points.length)} days` : ''),
  leave() { ui = null; },
  render(u) {
    ui = u;
    if (S.loading) {
      u.panelApi = u.panel({ step: 0, total: u.total, title: 'Load', hint: 'Reading images. The next steps open when this finishes.', body: (t, host) => {
        host.innerHTML = `<p class="hint">Frames are kept in this browser. Opening them again takes a moment, without a new download.</p><button class="btn ghost" id="stop">Stop loading</button>`;
        host.querySelector('#stop').onclick = startOver;
      } });
      u.stage.innerHTML = busyHTML(esc(S.loading.label), `${S.loading.done.toLocaleString('en')} of ${S.loading.total.toLocaleString('en')} images`);
      startOrbs(u.stage, 64);
      setBusy(u.stage, { progress: S.loading.done / S.loading.total });
      u.dock(null);
      return;
    }
    if (S.source === 'images') { imagesPanel(u); imagesStage(u.stage); u.dock(null); return; }
    if (S.source === 'series') { seriesLoaded(u); return; }
    u.dock(null);
    u.panelApi = u.panel({
      step: 0, total: u.total, title: 'Load images', hint: 'Start from the station archive, a folder on your computer, or a daily series.',
      tabs: [{ id: 'archive', label: 'Station archive' }, { id: 'folder', label: 'Your folder' }, { id: 'series', label: 'Daily series' }],
      tab: S.pendingArchive ? 'archive' : undefined,
      body: (tab, host) => {
        if (tab === 'archive') { archiveTab(host); if (!u.stage.querySelector('#st-list')) archiveStage(u.stage); }
        else if (tab === 'folder') { folderTab(host); folderStage(u.stage); }
        else { seriesTab(host); seriesPreview(); }
      },
    });
  },
};

export { dailyColumn };
