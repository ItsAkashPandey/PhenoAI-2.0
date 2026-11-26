// Step 1 — files: load images or a series, read the naming scheme, pick the camera.

import { S, emit, on, imageWorker, activeItems, fmt, setStep } from './state.js';
import { parseName, summarise, TYPES } from '../engine/nomenclature.js';
import { parseTable, dailyColumn } from '../engine/parsers.js';
import { stations, stationSeries, phenocamSeries, phenocamCameras } from '../connectors/sources.js';
import { asset } from '../config.js';
import { toast, esc, ICONS } from '../shell.js';
import { TimeChart } from '../charts/timechart.js';

const IMG_RX = /\.(jpe?g|png|webp)$/i;
const SAMPLE = { id: 'kvk-p2', station: 'kvk' };
let loading = null;

const ICON = {
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>',
  sample: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 18c4 0 5-1 6.5-5S12 6 14 6s2.5 3 4 7 2 5 3 5"/></svg>',
  table: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9 9.5v10"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.3 9.1 4.5 4.5 0 0 0 7 18Z"/></svg>',
  tower: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M8 21l4-8 4 8M9 7h6M7 11h10"/></svg>',
};

function reset() {
  S.items = []; S.rois = []; S.refId = null; S.shifts = null; S.views = []; S.measured = null; S.table = [];
  S.series = null; S.seriesTable = null; S.analysis = null; S.edits = {}; S.camera = null;
  S.context = { weather: null, modis: {}, file: null, layer: null };
  S.dirty = { measure: true, analyze: true };
  imageWorker.postMessage({ type: 'reset', width: 160 });
}

on('items', (m) => {
  for (const r of m.items) {
    const it = S.items.find((i) => i.id === r.id);
    if (!it) continue;
    if (r.error) { it.error = r.error; it.excluded = true; continue; }
    Object.assign(it, { w: r.w, h: r.h, natural: r.natural, quality: r.quality, whole: r.whole, gps: r.gps, ndviDecoded: r.ndviDecoded });
    if (it.time == null && r.exifTime != null) { it.time = r.exifTime; it.timeSource = 'EXIF'; }
    if (r.gps && S.site.lat == null) { S.site.lat = r.gps[0]; S.site.lon = r.gps[1]; }
  }
  if (loading) {
    loading.done = m.done;
    const bar = document.querySelector('#load-bar i');
    if (bar) bar.style.width = `${(m.done / m.total) * 100}%`;
    const txt = document.querySelector('#load-txt');
    if (txt) txt.textContent = `${m.done.toLocaleString('en')} of ${m.total.toLocaleString('en')} images read`;
    if (m.done === m.total) {
      loading.resolve();
      loading = null;
    }
  }
});

function addImages(list) {
  reset();
  S.source = 'images';
  let n = 0;
  for (const f of list) {
    const name = f.file ? f.file.name : f.name;
    if (!IMG_RX.test(name)) continue;
    const meta = parseName(name, f.path || f.file?.webkitRelativePath || '');
    S.items.push({ id: `i${n++}`, name, path: f.path || f.file?.webkitRelativePath || name, file: f.file, url: f.url, ...meta, timeSource: meta.time != null ? 'file name' : null, flags: [], excluded: false });
  }
  if (!S.items.length) throw new Error('No JPEG, PNG or WebP images found. Other formats (TIFF, RAW) need converting first.');
  const cams = summarise(S.items);
  S.camera = cams[0].camera;
  return new Promise((resolve) => {
    loading = { resolve, done: 0 };
    emit('rerender');
    imageWorker.postMessage({ type: 'add', items: S.items.map(({ id, file, url, name, type }) => ({ id, file, url, name, type })) });
  }).then(() => {
    S.items = S.items.filter((i) => !i.error);
    pickReference();
    emit('rerender');
    toast(`${S.items.length.toLocaleString('en')} images ready`);
  });
}

export function pickReference() {
  // the greenest well-exposed RGB frame makes a good reference for drawing AOIs
  const cands = activeItems().filter((i) => i.type === 'RGB' && i.whole && !i.excluded && i.quality?.brightness > 60);
  const best = cands.sort((a, b) => b.whole.g / (b.whole.r + b.whole.g + b.whole.b) - a.whole.g / (a.whole.r + a.whole.g + a.whole.b))[Math.floor(cands.length * 0.1)] || cands[0];
  S.refId = best?.id || activeItems()[0]?.id;
}

export async function loadSample() {
  const man = await (await fetch(asset(`demo/${SAMPLE.id}/manifest.json`))).json();
  const st = (await stations()).find((s) => s.id === SAMPLE.station);
  S.name = 'Rice–wheat field, one year (sample)';
  document.querySelector('#proj-name').value = S.name;
  await addImages(man.files.map((f) => ({ name: f, url: asset(`demo/${SAMPLE.id}/${f}`), path: `${SAMPLE.id}/RGB/${f}` })));
  S.site = { name: st.name, lat: st.lat, lon: st.lon };
  if (man.roi) S.rois.push({ id: 'r1', name: 'Crop field', kind: 'vegetation', polygon: man.roi, color: '#33c26b', version: 1 });
  if (man.panel) S.rois.push({ id: 'p1', name: 'Reference panel', kind: 'panel', polygon: man.panel, color: '#f2f2f2', version: 1 });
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
  if (!archiveIndex) archiveIndex = await (await fetch(asset('data/archive/index.json'))).json();
  return archiveIndex;
}

/** Stream frames from the station archive (S3 behind CloudFront) without touching the disk. */
export async function loadArchive({ camera, from, to, perDay, types }) {
  const idx = await archive();
  const meta = idx.cameras.find((c) => c.id === camera);
  const doc = await (await fetch(asset(`data/archive/${camera}.json`))).json();
  const st = (await stations()).find((x) => x.id === meta.station);
  const t0 = Date.parse(from) / 864e5, t1 = Date.parse(to) / 864e5 + 1;
  const pick = [];
  for (const type of types) {
    const keys = doc.types[type] || [];
    const byDay = new Map();
    for (const key of keys) {
      const name = key.split('/').pop();
      const meta2 = parseName(name, key);
      if (meta2.time == null || meta2.time < t0 || meta2.time >= t1) continue;
      const h = (meta2.time % 1) * 24;
      if (h < S.hours[0] || h > S.hours[1]) continue;
      if (perDay === 'all') { pick.push({ name, url: doc.base + key, path: key }); continue; }
      const d = Math.floor(meta2.time);
      const score = Math.abs(h - 12);
      if (!byDay.has(d) || byDay.get(d).score > score) byDay.set(d, { score, name, url: doc.base + key, path: key });
    }
    if (perDay !== 'all') pick.push(...byDay.values());
  }
  if (!pick.length) throw new Error('No frames in that date range and time window.');
  S.name = `${st?.name || camera} · ${meta.label} · ${from} to ${to}`;
  document.querySelector('#proj-name').value = S.name;
  await addImages(pick);
  S.site = { name: st?.name || camera, lat: st?.lat ?? null, lon: st?.lon ?? null };
}

export async function loadStation(cameraId) {
  const list = await stations();
  const st = list.find((s) => s.cameras.some((c) => c.id === cameraId));
  if (!st) throw new Error(`Unknown station camera ${cameraId}.`);
  const cam = st.cameras.find((c) => c.id === cameraId);
  useSeries(await stationSeries(cameraId), `${st.name} · ${cam.label} · GCC (daily 90th pct.)`, 'station', { name: st.name, lat: st.lat, lon: st.lon });
  S.name = `${st.name} · ${cam.label}`;
  document.querySelector('#proj-name').value = S.name;
}

export async function loadPhenocam(roi, lat, lon) {
  const site = roi.split('_')[0];
  let la = lat != null ? +lat : null, lo = lon != null ? +lon : null;
  if (la == null) {
    const c = (await phenocamCameras()).find((x) => x.id === site);
    if (c) { la = c.lat; lo = c.lon; }
  }
  useSeries(await phenocamSeries(roi), `PhenoCam ${roi} · GCC (daily 90th pct.)`, 'phenocam', { name: site, lat: la, lon: lo });
  S.name = `PhenoCam · ${roi}`;
  document.querySelector('#proj-name').value = S.name;
}

async function loadTableFile(file) {
  const tbl = parseTable(await file.text(), file.name);
  if (!tbl.columns.length) throw new Error('No numeric columns found in the file.');
  reset();
  S.source = 'series';
  S.seriesTable = { name: file.name, ...tbl };
  const col = tbl.preferred || tbl.columns[0];
  S.series = { label: `${file.name} · ${col}`, points: dailyColumn(tbl, col, 'mean'), kind: 'file', column: col };
  if (tbl.meta?.lat) S.site = { name: tbl.meta.site || file.name, lat: +tbl.meta.lat, lon: +tbl.meta.lon };
  S.name = file.name.replace(/\.[a-z0-9]+$/i, '');
  document.querySelector('#proj-name').value = S.name;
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

async function handle(fn) {
  try { await fn(); emit('rerender'); }
  catch (err) { toast(err.message, { error: true, ms: 6000 }); emit('rerender'); }
}

async function handleFiles(entries) {
  const imgs = entries.filter((e) => IMG_RX.test(e.file.name));
  const tables = entries.filter((e) => /\.(csv|dat|txt|tsv)$/i.test(e.file.name));
  if (imgs.length) return addImages(imgs);
  if (tables.length) return loadTableFile(tables[0].file);
  throw new Error('Drop phenocam images (JPEG/PNG) or a time-series file (CSV, TOA5 .dat).');
}

function panelEmpty(p) {
  p.innerHTML = `<div class="panel-inner">
    <div><h2>Start with data</h2><p class="intro">Images are read in this browser tab. Nothing is uploaded.</p></div>
    <div class="sources">
      <button class="source" data-act="folder"><span class="ic">${ICON.folder}</span><span><b>A folder of images</b><span>RGB, IR and NDVI frames from one or more cameras.</span></span></button>
      <button class="source" data-act="archive"><span class="ic">${ICON.cloud}</span><span><b>Station archive</b><span>Stream full-size frames from the tower cameras’ cloud archive.</span></span></button>
      <div id="archive-form" hidden></div>
      <button class="source" data-act="sample"><span class="ic">${ICON.sample}</span><span><b>Sample season</b><span>One year over a rice–wheat field: 174 midday frames.</span></span></button>
      <button class="source" data-act="table"><span class="ic">${ICON.table}</span><span><b>A time-series file</b><span>PhenoCam CSV, a PhenoAI export, a logger .dat or any table with dates.</span></span></button>
      <label class="source" for="station-pick"><span class="ic">${ICON.tower}</span><span><b>A network series</b><span>Featured tower stations and mirrored PhenoCam sites.</span>
        <select class="select" id="station-pick" style="margin-top:8px"><option value="">Choose a site…</option></select></span></label>
    </div>
    <p class="hint">More PhenoCam sites are on the <a class="link" href="${asset('explore/')}">map</a>.</p>
  </div>`;
  p.querySelector('[data-act=folder]').onclick = async () => {
    const files = await pickFiles({ folder: true });
    if (files.length) handle(() => handleFiles(files.map((file) => ({ file, path: file.webkitRelativePath }))));
  };
  p.querySelector('[data-act=sample]').onclick = () => handle(loadSample);
  p.querySelector('[data-act=archive]').onclick = () => archiveForm(p.querySelector('#archive-form'));
  if (S.pendingArchive) archiveForm(p.querySelector('#archive-form'), S.pendingArchive);
  p.querySelector('[data-act=table]').onclick = async () => {
    const files = await pickFiles({ accept: '.csv,.dat,.txt,.tsv' });
    if (files.length) handle(() => loadTableFile(files[0]));
  };
  const sel = p.querySelector('#station-pick');
  stations().then((list) => {
    const og = document.createElement('optgroup');
    og.label = 'Tower stations';
    for (const st of list) for (const c of st.cameras.filter((x) => !x.archiveOnly)) og.append(new Option(`${st.name} · ${c.label}`, `station:${c.id}`));
    sel.append(og);
    return fetch(asset('data/phenocam/mirrored.json')).then((r) => r.json()).then((m) => {
      const og2 = document.createElement('optgroup');
      og2.label = 'PhenoCam Network';
      for (const s of m.series) og2.append(new Option(`${s.roi} (${s.first.slice(0, 4)}–${s.last.slice(0, 4)})`, `pc:${s.roi}`));
      sel.append(og2);
    });
  }).catch(() => {});
  sel.onchange = () => {
    const [kind, id] = sel.value.split(':');
    if (!id) return;
    handle(() => (kind === 'station' ? loadStation(id) : loadPhenocam(id)));
  };
}

async function archiveForm(host, preselect) {
  host.hidden = !host.hidden;
  if (host.hidden || host.dataset.ready) return;
  host.dataset.ready = '1';
  host.className = 'card';
  host.innerHTML = '<p class="hint">Reading the archive index…</p>';
  try {
    const idx = await archive();
    const list = await stations();
    const name = (c) => `${list.find((s) => s.id === c.station)?.name || c.station} · ${c.label}`;
    const day = (s) => (s ? `${s.slice(0, 4)}-${s.slice(5, 7)}-${s.slice(8, 10)}` : '');
    host.innerHTML = `<div class="group">
      <label class="field"><span>Camera</span><select class="select" id="ar-cam">${idx.cameras.map((c) => `<option value="${c.id}">${esc(name(c))}</option>`).join('')}</select></label>
      <div class="row2"><label class="field"><span>From</span><input class="input mono" type="date" id="ar-from"></label><label class="field"><span>To</span><input class="input mono" type="date" id="ar-to"></label></div>
      <div class="seg" id="ar-per"><button type="button" aria-pressed="true" data-v="noon">One per day, nearest noon</button><button type="button" aria-pressed="false" data-v="all">All in hours</button></div>
      <div class="legend" id="ar-types"></div>
      <p class="hint" id="ar-est"></p>
      <button class="btn accent sm" id="ar-go">Stream frames</button></div>`;
    const cam = host.querySelector('#ar-cam'), from = host.querySelector('#ar-from'), to = host.querySelector('#ar-to');
    let per = 'noon';
    const sync = (reset) => {
      const c = idx.cameras.find((x) => x.id === cam.value);
      if (reset) {
        from.min = to.min = day(c.first); from.max = to.max = day(c.last);
        to.value = day(c.last);
        const d = new Date(Date.parse(day(c.last)) - 365 * 864e5).toISOString().slice(0, 10);
        from.value = d < day(c.first) ? day(c.first) : d;
        host.querySelector('#ar-types').innerHTML = Object.entries(c.counts).map(([t, n]) => `<label class="check"><input type="checkbox" value="${t}" ${t === 'RGB' ? 'checked' : ''}><span>${t} <span class="mono muted">${n.toLocaleString('en')}</span></span></label>`).join('');
      }
      const types = [...host.querySelectorAll('#ar-types input:checked')].map((i) => i.value);
      const days = Math.max(0, (Date.parse(to.value) - Date.parse(from.value)) / 864e5 + 1);
      const total = Object.values(c.counts).reduce((a, b) => a + b, 0);
      const perFrame = c.bytes / total;
      const span = (Date.parse(day(c.last)) - Date.parse(day(c.first))) / 864e5 + 1;
      const frames = per === 'noon' ? days * types.length : Math.round(days * types.reduce((a, t) => a + c.counts[t] / span, 0) * ((S.hours[1] - S.hours[0]) / 10));
      host.querySelector('#ar-est').textContent = `About ${Math.round(frames).toLocaleString('en')} frames, roughly ${Math.round((frames * perFrame) / 1e6).toLocaleString('en')} MB streamed into this tab. Nothing is saved to disk.`;
    };
    if (preselect && idx.cameras.some((c) => c.id === preselect)) cam.value = preselect;
    S.pendingArchive = null;
    cam.onchange = () => sync(true);
    from.onchange = to.onchange = () => sync(false);
    host.querySelector('#ar-types').addEventListener('change', () => sync(false));
    host.querySelector('#ar-per').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; per = b.dataset.v; host.querySelectorAll('#ar-per button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); sync(false); };
    host.querySelector('#ar-go').onclick = () => {
      const types = [...host.querySelectorAll('#ar-types input:checked')].map((i) => i.value);
      if (!types.length) return toast('Pick at least one image type.', { error: true });
      handle(() => loadArchive({ camera: cam.value, from: from.value, to: to.value, perDay: per, types }));
    };
    sync(true);
  } catch (err) {
    host.innerHTML = `<p class="note warn">The archive index could not be read: ${esc(err.message)}</p>`;
  }
}

function siteFields() {
  return `<div class="group"><span class="label">Site</span>
    <label class="field"><span class="sr">Site name</span><input class="input" id="site-name" placeholder="Site name" value="${esc(S.site.name || '')}" /></label>
    <div class="row2">
      <label class="field"><span>Latitude</span><input class="input mono" id="site-lat" inputmode="decimal" placeholder="29.93" value="${S.site.lat ?? ''}" /></label>
      <label class="field"><span>Longitude</span><input class="input mono" id="site-lon" inputmode="decimal" placeholder="77.97" value="${S.site.lon ?? ''}" /></label>
    </div>
    <p class="hint">Used to fetch weather and satellite data later.</p></div>`;
}

function bindSite(p) {
  p.querySelector('#site-name').oninput = (e) => { S.site.name = e.target.value; };
  p.querySelector('#site-lat').onchange = (e) => { const v = parseFloat(e.target.value); S.site.lat = Number.isFinite(v) && Math.abs(v) <= 90 ? v : null; };
  p.querySelector('#site-lon').onchange = (e) => { const v = parseFloat(e.target.value); S.site.lon = Number.isFinite(v) && Math.abs(v) <= 180 ? v : null; };
}

function panelImages(p) {
  const cams = summarise(S.items);
  const active = activeItems();
  const timed = active.filter((i) => i.time != null).length;
  p.innerHTML = `<div class="panel-inner">
    <div><h2>Files</h2><p class="intro">Camera, image type and capture time come from each file name, then EXIF when the name is silent.</p></div>
    ${cams.length > 1 ? `<div class="group"><span class="label">Camera to analyse</span><div class="seg" id="cam-seg">${cams.map((c) => `<button type="button" aria-pressed="${c.camera === S.camera}" data-c="${esc(c.camera)}">${esc(c.camera)}</button>`).join('')}</div></div>` : ''}
    <div class="kpis">
      <div class="kpi"><span>Images</span><b>${fmt.int(active.length)}</b></div>
      <div class="kpi"><span>With a time</span><b>${fmt.int(timed)}</b></div>
    </div>
    ${timed < active.length ? `<p class="note warn">${active.length - timed} images have no readable time and will be left out.</p>` : ''}
    <div class="group"><span class="label">Hours of day to keep</span>
      <div class="row2">
        <label class="field"><span>From</span><input class="input mono" id="h0" type="number" min="0" max="23" step="0.5" value="${S.hours[0]}" /></label>
        <label class="field"><span>To</span><input class="input mono" id="h1" type="number" min="1" max="24" step="0.5" value="${S.hours[1]}" /></label>
      </div><p class="hint">Midday frames have the most stable light. 10:00–14:00 suits most sites.</p></div>
    ${siteFields()}
    <button class="btn ghost sm" id="start-over" type="button">Load different data</button>
  </div>
  <div class="panel-foot"><button class="btn accent" id="next">Continue to cleaning</button></div>`;
  p.querySelector('#cam-seg')?.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    S.camera = b.dataset.c;
    S.rois = []; S.shifts = null; S.dirty.measure = true;
    pickReference();
    emit('rerender');
  });
  p.querySelector('#h0').onchange = (e) => { S.hours[0] = +e.target.value; S.dirty.measure = true; };
  p.querySelector('#h1').onchange = (e) => { S.hours[1] = +e.target.value; S.dirty.measure = true; };
  p.querySelector('#start-over').onclick = () => { reset(); S.source = null; emit('rerender'); };
  p.querySelector('#next').onclick = () => setStep(1);
  bindSite(p);
}

function panelSeries(p) {
  const tbl = S.seriesTable;
  p.innerHTML = `<div class="panel-inner">
    <div><h2>Series</h2><p class="intro">${esc(S.series.label)}</p></div>
    ${tbl ? `<div class="group"><span class="label">Detected format</span><p class="note">${esc(tbl.kind)}${tbl.station ? ` · station ${esc(tbl.station)}` : ''}</p>
      <label class="field"><span>Column to analyse</span><select class="select" id="col">${tbl.columns.map((c) => `<option ${c === S.series.column ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label></div>` : ''}
    <div class="kpis"><div class="kpi"><span>Days</span><b>${fmt.int(S.series.points.length)}</b></div>
      <div class="kpi"><span>Span</span><b style="font-size:15px">${fmt.short(S.series.points[0]?.t)} – ${fmt.date(S.series.points.at(-1)?.t)}</b></div></div>
    ${siteFields()}
    <button class="btn ghost sm" id="start-over" type="button">Load different data</button>
  </div>
  <div class="panel-foot"><button class="btn accent" id="next">Continue to curve fitting</button></div>`;
  p.querySelector('#col')?.addEventListener('change', (e) => {
    S.series = { ...S.series, column: e.target.value, label: `${tbl.name} · ${e.target.value}`, points: dailyColumn(tbl, e.target.value, 'mean') };
    S.analysis = null;
    emit('rerender');
  });
  p.querySelector('#start-over').onclick = () => { reset(); S.source = null; emit('rerender'); };
  p.querySelector('#next').onclick = () => setStep(4);
  bindSite(p);
}

function stageEmpty(st) {
  st.innerHTML = `<div class="stage-inner"><div class="drop" id="drop">
    <div><h2>Drop a phenocam folder here</h2>
    <p>Sub-folders such as RGB, IR and NDVI are read together. A season of a few thousand frames takes about a minute.</p>
    <div class="acts"><button class="btn accent" data-act="folder">${ICONS.upload} Choose a folder</button><button class="btn ghost" data-act="sample">Try the sample season</button></div></div>
  </div></div>`;
  const drop = st.querySelector('#drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault();
    const entries = await walkEntries([...e.dataTransfer.items]);
    handle(() => handleFiles(entries));
  });
  st.querySelector('[data-act=folder]').onclick = async () => {
    const files = await pickFiles({ folder: true });
    if (files.length) handle(() => handleFiles(files.map((file) => ({ file, path: file.webkitRelativePath }))));
  };
  st.querySelector('[data-act=sample]').onclick = () => handle(loadSample);
}

export function thumbUrl(it) {
  if (it.url) return it.url;
  if (!it._obj && it.file) it._obj = URL.createObjectURL(it.file);
  return it._obj;
}

function stageImages(st) {
  if (loading) {
    st.innerHTML = `<div class="stage-inner"><div class="card" style="max-width:560px;margin:12vh auto 0;display:grid;gap:12px">
      <h3 class="h3">Reading images</h3><div class="progress" id="load-bar"><i></i></div><p class="small muted" id="load-txt">Starting…</p>
      <p class="hint">Each frame is decoded at thumbnail size for analysis. Full-size images stay on your disk.</p></div></div>`;
    return;
  }
  const cams = summarise(S.items);
  const sample = activeItems().filter((i) => i.type === 'RGB' || i.type === 'Color');
  const step = Math.max(1, Math.floor(sample.length / 36));
  const picks = sample.filter((_, i) => i % step === 0).slice(0, 36);
  st.innerHTML = `<div class="stage-inner">
    <div class="card"><div class="card-head"><h3>What the file names say</h3><span class="small muted">${fmt.int(S.items.length)} files</span></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Camera</th><th>Naming pattern</th>${TYPES.map((t) => `<th class="num">${t}</th>`).join('')}<th>First</th><th>Last</th></tr></thead>
      <tbody>${cams.map((c) => `<tr><td><b>${esc(c.camera)}</b></td><td class="small">${esc(c.patterns.join(', '))}</td>${TYPES.map((t) => `<td class="num">${c.types[t] ? fmt.int(c.types[t]) : '—'}</td>`).join('')}<td>${fmt.date(c.first)}</td><td>${fmt.date(c.last)}</td></tr>`).join('')}</tbody></table></div>
      <p class="hint" style="margin-top:10px">RGB frames give the colour indices. IR frames paired within three minutes of an RGB frame give camera NDVI, and NDVI frames are read back through their colour bar.</p>
    </div>
    <div class="card"><div class="card-head"><h3>Across the record · ${esc(S.camera || '')}</h3><span class="small muted">every ${step === 1 ? '' : `${step}th `}frame</span></div>
      <div class="thumbs">${picks.map((it) => `<div class="thumb"><img src="${thumbUrl(it)}" alt="" loading="lazy" decoding="async"><span class="cap">${fmt.stamp(it.time)}</span></div>`).join('')}</div>
    </div></div>`;
}

function stageSeries(st) {
  st.innerHTML = `<div class="stage-inner"><div class="card"><div class="card-head"><h3>${esc(S.series.label)}</h3></div><div id="sc"></div></div></div>`;
  const ch = new TimeChart(st.querySelector('#sc'), { height: 360, yLabel: S.series.column || 'GCC' });
  ch.update({ series: [{ id: 'v', label: 'Value', kind: 'dots', points: S.series.points, color: '#116b3d', r: 2.2, primary: true }] });
}

export default {
  id: 'files',
  label: 'Files',
  hint: 'Load images or a series',
  available: () => true,
  render(p, st) {
    if (!S.source) { panelEmpty(p); stageEmpty(st); return; }
    if (S.source === 'images') { panelImages(p); stageImages(st); return; }
    panelSeries(p); stageSeries(st);
  },
};

export { dailyColumn };
