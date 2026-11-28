// Step 1, Load: station archive, your own folder, or a ready time series.

import { S, emit, on, imageWorker, activeItems, fmt, setStep } from './state.js';
import { record, clearHistory } from './history.js';
import { parseName, summarise, TYPES } from '../engine/nomenclature.js';
import { parseTable, dailyColumn } from '../engine/parsers.js';
import { stations, stationSeries, phenocamSeries, phenocamCameras, phenocamMirrored } from '../connectors/sources.js';
import { archiveWindows } from '../connectors/seasons.js';
import { asset } from '../config.js';
import { toast, esc, I, shake, fetchWithTimeout } from '../shell.js';
import { TimeChart } from '../charts/timechart.js';
import { busyHTML, startOrbs, setBusy } from './orb.js';
import { setFoot } from './frame.js';

const IMG_RX = /\.(jpe?g|png|webp)$/i;
const SAMPLE = { id: 'kvk-p2', station: 'kvk' };
let loading = null;
let ui = null;
let pick = { camera: null, range: 'w0', from: '', to: '', per: 'noon', types: ['RGB'] };
let seriesPick = '';

function reset() {
  S.items = []; S.rois = []; S.refId = null; S.shifts = null; S.views = []; S.measured = null; S.table = [];
  S.series = null; S.seriesTable = null; S.analysis = null; S.edits = {}; S.camera = null;
  S.context = { weather: null, power: null, modis: {}, file: null, layer: null };
  S.dirty = { measure: true, analyze: true };
  imageWorker.postMessage({ type: 'reset', width: 160 });
  clearHistory();
}

on('items', (m) => {
  for (const r of m.items) {
    const it = S.items.find((i) => i.id === r.id);
    if (!it) continue;
    if (r.error) { it.error = r.error; it.excluded = true; continue; }
    Object.assign(it, { w: r.w, h: r.h, natural: r.natural, quality: r.quality, whole: r.whole, gps: r.gps, ndviDecoded: r.ndviDecoded });
    if (r.thumb) it.thumb = URL.createObjectURL(r.thumb);
    if (it.time == null && r.exifTime != null) { it.time = r.exifTime; it.timeSource = 'EXIF'; }
    if (r.gps && S.site.lat == null) { S.site.lat = r.gps[0]; S.site.lon = r.gps[1]; }
  }
  if (loading) {
    S.loading = { label: loading.label, done: m.done, total: m.total };
    const stage = document.querySelector('#stage');
    if (stage) setBusy(stage, { detail: `${m.done.toLocaleString('en')} of ${m.total.toLocaleString('en')} images`, progress: m.done / m.total });
    if (m.done === m.total) { loading.resolve(); loading = null; S.loading = null; }
  }
});

function addImages(list, label = 'Reading images') {
  reset();
  S.source = 'images';
  let n = 0;
  for (const f of list) {
    const name = f.file ? f.file.name : f.name;
    if (!IMG_RX.test(name)) continue;
    const meta = parseName(name, f.path || f.file?.webkitRelativePath || '');
    S.items.push({ id: `i${n++}`, name, path: f.path || f.file?.webkitRelativePath || name, file: f.file, url: f.url, ...meta, timeSource: meta.time != null ? 'file name' : null, flags: [], excluded: false });
  }
  if (!S.items.length) throw new Error('No JPEG, PNG or WebP images found. Convert TIFF or RAW files first.');
  const cams = summarise(S.items);
  S.camera = cams[0].camera;
  return new Promise((resolve) => {
    loading = { resolve, label };
    S.loading = { label, done: 0, total: S.items.length };
    emit('rerender');
    imageWorker.postMessage({ type: 'add', items: S.items.map(({ id, file, url, name, type }) => ({ id, file, url, name, type })) });
  }).then(() => {
    S.items = S.items.filter((i) => !i.error);
    pickReference();
    toast(`${S.items.length.toLocaleString('en')} images read`);
  });
}

export function pickReference() {
  // a green, well-exposed RGB frame makes a good reference for drawing areas
  const cands = activeItems().filter((i) => i.type === 'RGB' && i.whole && !i.excluded && i.quality?.brightness > 60);
  const g = (i) => i.whole.g / (i.whole.r + i.whole.g + i.whole.b);
  const best = cands.sort((a, b) => g(b) - g(a))[Math.floor(cands.length * 0.1)] || cands[0];
  S.refId = best?.id || activeItems()[0]?.id;
}

const setName = (n) => { S.name = n; const el = document.querySelector('#proj-name'); if (el) el.value = n; };

export async function loadSample() {
  const man = await (await fetchWithTimeout(asset(`demo/${SAMPLE.id}/manifest.json`))).json();
  const st = (await stations()).find((s) => s.id === SAMPLE.station);
  setName('Rice and wheat, KVK Dhanauri, one year');
  await addImages(man.files.map((f) => ({ name: f, url: asset(`demo/${SAMPLE.id}/${f}`), path: `${SAMPLE.id}/RGB/${f}` })), 'Reading the sample season');
  S.site = { name: st.name, lat: st.lat, lon: st.lon };
  if (man.roi) S.rois.push({ id: 'r1', name: 'Crop field', kind: 'vegetation', polygon: man.roi, color: '#16a34a', version: 1 });
  if (man.panel) S.rois.push({ id: 'p1', name: 'White panel', kind: 'panel', polygon: man.panel, color: '#ffffff', version: 1 });
  S.roiId = 'r1';
}

function useSeries(points, label, kind, site) {
  reset();
  S.source = 'series';
  S.series = { label, points: points.filter((p) => Number.isFinite(p.v)), kind };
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

function selectFrames(doc, { from, to, perDay, types }) {
  const t0 = Date.parse(from) / 864e5, t1 = Date.parse(to) / 864e5 + 1;
  const out = [];
  for (const type of types) {
    const keys = doc.types[type] || [];
    const byDay = new Map();
    for (const key of keys) {
      const name = key.split('/').pop();
      const m = parseName(name, key);
      if (m.time == null || m.time < t0 || m.time >= t1) continue;
      const h = (m.time % 1) * 24;
      if (h < S.hours[0] || h > S.hours[1]) continue;
      if (perDay === 'all') { out.push({ name, url: doc.base + key, path: key }); continue; }
      const d = Math.floor(m.time);
      const score = Math.abs(h - 12);
      if (!byDay.has(d) || byDay.get(d).score > score) byDay.set(d, { score, name, url: doc.base + key, path: key });
    }
    if (perDay !== 'all') out.push(...byDay.values());
  }
  return out;
}

/** Stream frames from the station archive (S3 behind CloudFront) straight into the Studio. */
export async function loadArchive({ camera, from, to, perDay, types }) {
  const idx = await archive();
  const meta = idx.cameras.find((c) => c.id === camera);
  if (!meta) throw new Error(`Camera ${camera} is not in the archive.`);
  const doc = await cameraKeys(camera);
  const st = (await stations()).find((x) => x.id === meta.station);
  const frames = selectFrames(doc, { from, to, perDay, types });
  if (!frames.length) throw new Error('No images in that date range and time window.');
  setName(`${st?.name || camera}, ${meta.label}, ${from} to ${to}`);
  await addImages(frames, `Streaming ${frames.length.toLocaleString('en')} images from the archive`);
  S.site = { name: st?.name || camera, lat: st?.lat ?? null, lon: st?.lon ?? null };
}

export async function loadStation(cameraId) {
  const list = await stations();
  const st = list.find((s) => s.cameras.some((c) => c.id === cameraId));
  if (!st) throw new Error(`Unknown station camera ${cameraId}.`);
  const cam = st.cameras.find((c) => c.id === cameraId);
  useSeries(await stationSeries(cameraId), `${st.name}, ${cam.label}, GCC daily 90th percentile`, 'station', { name: st.name, lat: st.lat, lon: st.lon });
  setName(`${st.name}, ${cam.label}`);
}

export async function loadPhenocam(roi, lat, lon) {
  const site = roi.split('_')[0];
  let la = lat != null ? +lat : null, lo = lon != null ? +lon : null;
  if (la == null) {
    const c = (await phenocamCameras()).find((x) => x.id === site);
    if (c) { la = c.lat; lo = c.lon; }
  }
  useSeries(await phenocamSeries(roi), `PhenoCam ${roi}, GCC daily 90th percentile`, 'phenocam', { name: site, lat: la, lon: lo });
  setName(`PhenoCam ${roi}`);
}

async function loadTableFile(file) {
  const tbl = parseTable(await file.text(), file.name);
  if (!tbl.columns.length) throw new Error('No numeric columns found in the file.');
  reset();
  S.source = 'series';
  S.seriesTable = { name: file.name, ...tbl };
  const col = tbl.preferred || tbl.columns[0];
  S.series = { label: `${file.name}, ${col}`, points: dailyColumn(tbl, col, 'mean'), kind: 'file', column: col };
  if (tbl.meta?.lat) S.site = { name: tbl.meta.site || file.name, lat: +tbl.meta.lat, lon: +tbl.meta.lon };
  setName(file.name.replace(/\.[a-z0-9]+$/i, ''));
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

/** Run a loader; on success move straight on to the first processing step. */
async function handle(fn, { then } = {}) {
  try {
    await fn();
    if (then != null) setStep(then);
    else emit('rerender');
  } catch (err) {
    loading = null; S.loading = null;
    toast(err.message, { error: true, ms: 6000 });
    emit('rerender');
  }
}

async function handleFiles(entries) {
  const imgs = entries.filter((e) => IMG_RX.test(e.file.name));
  const tables = entries.filter((e) => /\.(csv|dat|txt|tsv)$/i.test(e.file.name));
  if (imgs.length) return addImages(imgs);
  if (tables.length) return loadTableFile(tables[0].file);
  throw new Error('Use JPEG, PNG or WebP images, or a CSV or .dat file.');
}

/** Small WebP made by the worker; falls back to the full image until it exists. */
export function thumbUrl(it) {
  return it.thumb || fullUrl(it);
}

export function fullUrl(it) {
  if (it.url) return it.url;
  if (!it._obj && it.file) it._obj = URL.createObjectURL(it.file);
  return it._obj;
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

function estimate(c, st) {
  const [from, to] = rangeDates(c, st);
  const days = Math.max(0, (Date.parse(to) - Date.parse(from)) / 864e5 + 1);
  const total = Object.values(c.counts).reduce((a, b) => a + b, 0);
  const span = (Date.parse(dayStr(c.last)) - Date.parse(dayStr(c.first))) / 864e5 + 1;
  const frames = pick.per === 'noon' ? days * pick.types.length * Math.min(1, total / span / 4) : days * pick.types.reduce((a, t) => a + (c.counts[t] || 0) / span, 0) * ((S.hours[1] - S.hours[0]) / 10);
  return { frames: Math.round(frames), mb: Math.round((frames * c.bytes) / total / 1e6), from, to };
}

async function archiveTab(host) {
  host.innerHTML = '<div class="skel" style="height:160px"></div>';
  let idx, list;
  try { [idx, list] = await Promise.all([archive(), stations()]); } catch (err) { if (host.isConnected) host.innerHTML = `<p class="note warn">Archive list not available. ${esc(err.message)}</p>`; return; }
  // the user may have moved on (sample, another tab) while the list loaded
  if (!host.isConnected || S.source || S.loading) return;
  if (S.pendingArchive && idx.cameras.some((c) => c.id === S.pendingArchive)) pick.camera = S.pendingArchive;
  S.pendingArchive = null;
  pick.camera ||= idx.cameras[0].id;
  const c = idx.cameras.find((x) => x.id === pick.camera);
  const st = list.find((s) => s.id === c.station);
  const e = estimate(c, st);
  const wins = archiveWindows(c, st);
  if (pick.range.startsWith('w') && !wins[+pick.range.slice(1)]) pick.range = wins.length ? 'w0' : 'custom';
  host.innerHTML = `
    <div class="sect"><h2 class="sect-title">Camera</h2>
      <p><b>${esc(st?.name || c.station)}</b>, ${esc(c.label)}<br><span class="muted">${monthYear(c.first)} to ${monthYear(c.last)}</span></p>
      <p class="hint">Pick another station on the right.</p></div>
    <div class="sect"><h2 class="sect-title">${st?.kind === 'cropland' ? 'Crop season' : 'Year'}</h2>
      <div class="opt-list" id="ar-range">${[...wins.map((w, i) => [`w${i}`, w.label, `${w.from} to ${w.to}${w.partial ? ', images so far' : ''}`]), ['custom', 'Custom dates', 'Any range inside the archive']].map(([v, l, d]) => `<label class="opt"><input type="radio" name="ar-range" value="${v}" ${pick.range === v ? 'checked' : ''}><span><b>${esc(l)}</b><small>${esc(d)}</small></span></label>`).join('')}</div>
      ${pick.range === 'custom' ? `<div class="row2"><label class="field"><span>From</span><input class="input mono" type="date" id="ar-from" min="${dayStr(c.first)}" max="${dayStr(c.last)}" value="${e.from}"></label><label class="field"><span>To</span><input class="input mono" type="date" id="ar-to" min="${dayStr(c.first)}" max="${dayStr(c.last)}" value="${e.to}"></label></div>` : `<p class="est">${e.from} to ${e.to}</p>`}</div>
    <div class="sect"><h2 class="sect-title">Images per day</h2>
      <div class="seg fill" id="ar-per"><button type="button" aria-pressed="${pick.per === 'noon'}" data-v="noon">One, nearest noon</button><button type="button" aria-pressed="${pick.per === 'all'}" data-v="all">All in ${S.hours[0]}–${S.hours[1]} h</button></div></div>
    <div class="sect"><h2 class="sect-title">Image types</h2>
      <div class="stack">${Object.entries(c.counts).sort((a, b) => TYPES.indexOf(a[0]) - TYPES.indexOf(b[0])).map(([t, n]) => `<label class="check"><input type="checkbox" value="${t}" ${pick.types.includes(t) ? 'checked' : ''}><span>${t}<span class="sub">${n.toLocaleString('en')} in the archive</span></span></label>`).join('')}</div></div>
    <div class="sect"><p class="est" id="ar-est">About ${e.frames.toLocaleString('en')} images, ${e.mb.toLocaleString('en')} MB streamed. Nothing is saved to disk.</p></div>`;
  setFoot(`<button class="btn lg accent next" id="ar-go">${I.download}Load ${e.frames.toLocaleString('en')} images</button>`);
  host.querySelectorAll('[name=ar-range]').forEach((r) => r.addEventListener('change', () => { pick.range = r.value; archiveTab(host); }));
  host.querySelector('#ar-per').onclick = (ev) => { const b = ev.target.closest('button'); if (b) { pick.per = b.dataset.v; archiveTab(host); } };
  host.querySelector('#ar-from')?.addEventListener('change', (ev) => { pick.from = ev.target.value; archiveTab(host); });
  host.querySelector('#ar-to')?.addEventListener('change', (ev) => { pick.to = ev.target.value; archiveTab(host); });
  host.querySelectorAll('.stack input').forEach((cb) => cb.addEventListener('change', () => {
    pick.types = [...host.querySelectorAll('.stack input:checked')].map((x) => x.value);
    archiveTab(host);
  }));
  document.querySelector('#ar-go').onclick = (ev) => {
    if (!pick.types.length) { shake(host.querySelector('.stack')); toast('Tick at least one image type.', { error: true }); return; }
    const [from, to] = rangeDates(c, st);
    handle(() => loadArchive({ camera: c.id, from, to, perDay: pick.per, types: pick.types }), { then: 1 });
    ev.currentTarget.disabled = true;
  };
}

async function archiveStage(st) {
  st.innerHTML = `<div class="stage-pad"><div class="sheet"><div class="sheet-top"><h2>Station archive</h2><span class="caption">Images stream from the archive. Pick a camera.</span></div><div class="st-list" id="st-list"><div class="skel" style="height:88px"></div><div class="skel" style="height:88px"></div><div class="skel" style="height:88px"></div></div></div></div>`;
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
    <div class="sect"><h2 class="sect-title">Privacy</h2><p>Images are read in this browser tab. Nothing is uploaded.</p></div>`;
  setFoot(`<button class="btn lg accent next" id="pick-folder">${I.folderOpen}Choose a folder</button>`, (f) => { f.querySelector('#pick-folder').onclick = chooseFolder; });
}

async function chooseFolder() {
  const files = await pickFiles({ folder: true });
  if (files.length) handle(() => handleFiles(files.map((file) => ({ file, path: file.webkitRelativePath }))), { then: 1 });
}

function folderStage(st) {
  st.innerHTML = `<div class="stage-pad"><div class="drop" id="drop">
      <svg class="ill" viewBox="0 0 88 88" aria-hidden="true"><g fill="none" stroke-linejoin="round"><rect x="14" y="24" width="52" height="40" rx="6" fill="#fff" stroke="#c9cfcc"/><rect x="20" y="18" width="52" height="40" rx="6" fill="#fff" stroke="#b4bbb7"/><rect x="26" y="12" width="52" height="40" rx="6" fill="#eef6f0" stroke="#0f6b3a"/><path d="M30 44c5 0 6-1 8-6s3.5-12 7.5-12 5 7 7.5 12 3 6 9 6h6" stroke="#0f6b3a" stroke-width="2.2" stroke-linecap="round"/></g></svg>
      <h2>Drop an image folder here</h2>
      <p>Or choose it from your disk. Images are decoded in a background worker in this tab; nothing is uploaded.</p>
      <div class="acts"><button class="btn lg accent" data-act="folder">${I.folderOpen}Choose a folder</button><button class="btn lg ghost" data-act="sample">Open the sample season</button></div>
    </div></div>`;
  const drop = st.querySelector('#drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault();
    const entries = await walkEntries([...e.dataTransfer.items]);
    handle(() => handleFiles(entries), { then: 1 });
  });
  st.querySelector('[data-act=folder]').onclick = chooseFolder;
  st.querySelector('[data-act=sample]').onclick = () => handle(loadSample, { then: 1 });
}

async function seriesTab(host) {
  host.innerHTML = `
    <div class="sect"><h2 class="sect-title">Daily series from a camera</h2>
      <label class="field"><span class="sr">Series</span><select class="select" id="series-pick"><option value="">Choose a station or PhenoCam site</option></select></label>
      <p class="hint">Daily GCC already extracted. Skips straight to curve fitting.</p></div>
    <div class="sect"><h2 class="sect-title">Your own file</h2>
      <p>CSV, PhenoCam summary, AmeriFlux or FLUXNET half-hourly, or a Campbell logger TOA5 .dat file.</p>
      <button class="btn ghost" id="pick-table">${I.table}Choose a file</button></div>`;
  setFoot(`<button class="btn lg accent next" id="open-series" ${seriesPick ? '' : 'disabled'}>Open series</button>`);
  const sel = host.querySelector('#series-pick');
  try {
    const [list, mirrored] = await Promise.all([stations(), phenocamMirrored()]);
    const og = document.createElement('optgroup');
    og.label = 'PhenoAI tower stations';
    for (const st of list) for (const c of st.cameras.filter((x) => !x.archiveOnly)) og.append(new Option(`${st.name}, ${c.label}`, `station:${c.id}`));
    const og2 = document.createElement('optgroup');
    og2.label = 'PhenoCam Network';
    for (const s of mirrored.series) og2.append(new Option(`${s.roi} (${s.first.slice(0, 4)} to ${s.last.slice(0, 4)})`, `pc:${s.roi}`));
    if (!sel.isConnected) return;
    sel.append(og, og2);
    sel.value = seriesPick;
  } catch { /* lists are optional */ }
  sel.onchange = () => { seriesPick = sel.value; document.querySelector('#open-series').disabled = !seriesPick; seriesPreview(); };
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

// ---- loaded: summary ------------------------------------------------------------------
function hourHistogram(items) {
  const h = new Array(24).fill(0);
  for (const it of items) if (it.time != null) h[Math.floor(((it.time % 1) + 1) % 1 * 24)]++;
  const max = Math.max(1, ...h);
  return `<div class="hours" role="img" aria-label="Images per hour of day">${h.map((n, i) => `<span class="${i >= S.hours[0] && i < S.hours[1] ? 'in' : ''}" style="--v:${(n / max).toFixed(3)}" title="${i}:00, ${n} images"></span>`).join('')}</div><div class="hours-axis mono"><span>0</span><span>6</span><span>12</span><span>18</span><span>24</span></div>`;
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
          S.rois = []; S.shifts = null; S.dirty.measure = true;
          pickReference();
          emit('rerender');
        });
        host.querySelector('#start-over').onclick = () => { reset(); S.source = null; emit('rerender'); };
      } else if (tab === 'hours') {
        host.innerHTML = `
          <div class="sect"><h2 class="sect-title">Images per hour</h2>${hourHistogram(active)}</div>
          <div class="sect"><h2 class="sect-title">Keep images taken between</h2>
            <div class="row2"><label class="field"><span>From hour</span><input class="input mono" id="h0" type="number" min="0" max="23" step="0.5" value="${S.hours[0]}"></label>
            <label class="field"><span>To hour</span><input class="input mono" id="h1" type="number" min="1" max="24" step="0.5" value="${S.hours[1]}"></label></div>
            <p class="hint">Midday images have the most stable illumination and sun angle. PhenoAI uses 08:00 to 16:00 by default; 10:00 to 14:00 is stricter.</p></div>`;
        const set = (k, v) => record('Change time window', () => { S.hours[k] = v; S.dirty.measure = true; });
        host.querySelector('#h0').onchange = (e) => { set(0, +e.target.value); ui2.panelApi.redraw(); };
        host.querySelector('#h1').onchange = (e) => { set(1, +e.target.value); ui2.panelApi.redraw(); };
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
      host.querySelector('#start-over').onclick = () => { reset(); S.source = null; emit('rerender'); };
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
      u.panelApi = u.panel({ step: 0, total: u.total, title: 'Load', hint: 'Reading images. The next steps open when this finishes.', body: (t, host) => { host.innerHTML = '<div class="skel" style="height:120px"></div><div class="skel" style="height:64px"></div>'; } });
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
