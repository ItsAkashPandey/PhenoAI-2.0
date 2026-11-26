// Step 4 — extract: per-image channel values inside each AOI, indices, panel
// calibration, daily summaries and the spreadsheet export.

import { S, emit, ask, activeItems, fmt, setStep, PALETTE } from './state.js';
import { buildTable, availableIndices, indexLabel, dailySummary } from '../engine/extract.js';
import { aggregate } from '../engine/series.js';
import { workbook, toRows, toCSV, download } from '../lib/xlsx.js';
import { TimeChart } from '../charts/timechart.js';
import { toast, esc, ICONS } from '../shell.js';

const vegRois = () => S.rois.filter((r) => r.kind !== 'panel');

async function measure() {
  const rois = S.rois.map(({ id, polygon, mask, version }) => ({ id, polygon, mask, version }));
  const res = await ask('measure', { rois, follow: S.follow && !!S.shifts });
  S.measured = res.results;
  const items = activeItems();
  S.table = buildTable(items, S.measured, S.rois, { calibrate: S.calibrate });
  S.dirty.measure = false;
  S.dirty.analyze = true;
}

export function seriesFromTable() {
  const roi = vegRois().find((r) => r.id === S.roiId) || vegRois()[0];
  if (!roi) return null;
  S.roiId = roi.id;
  const keys = availableIndices(S.table);
  if (!keys.includes(S.index)) S.index = keys[0];
  const pts = S.table.filter((r) => r.roiId === roi.id && Number.isFinite(r[S.index])).map((r) => ({ t: r.time, v: r[S.index] }));
  const daily = aggregate(pts, { stat: S.stat, window: S.agg });
  S.series = { label: `${roi.name} · ${indexLabel(S.index)} · daily ${S.stat === 'p90' ? '90th percentile' : S.stat}`, points: daily, raw: pts, kind: 'images', index: S.index };
  return S.series;
}

function noise(points) {
  // median absolute day-to-day change: a simple read on how much light leaks into the index
  const d = [];
  for (let i = 1; i < points.length; i++) if (points[i].t - points[i - 1].t <= 4) d.push(Math.abs(points[i].v - points[i - 1].v));
  d.sort((a, b) => a - b);
  return d.length ? d[d.length >> 1] : NaN;
}

export function exportWorkbook(extra = []) {
  const keys = availableIndices(S.table);
  const imgCols = ['roi', 'time', 'file', 'camera', 'flags', 'R', 'G', 'B', 'pixels', 'gcc', 'rcc', 'bcc', 'exg', 'grvi', 'panelR', 'panelG', 'panelB', 'panelClip',
    'gcc_cal', 'rcc_cal', 'bcc_cal', 'exg_cal', 'grvi_cal', 'NIR', 'ndvi_cam', 'ndvi_cam_cal', 'ndvi_img'];
  const imgRows = S.table.map((r) => ({ ...r, time: fmt.stamp(r.time) }));
  const cols = imgCols.filter((c) => imgRows.some((r) => r[c] != null && r[c] !== ''));
  const sheets = [
    { name: 'Per image', rows: toRows(imgRows, cols) },
    { name: 'Daily', rows: toRows(dailySummary(S.table, keys)) },
    ...extra,
    { name: 'Settings', rows: [['Setting', 'Value'], ['Project', S.name], ['Site', S.site.name || ''], ['Latitude', S.site.lat ?? ''], ['Longitude', S.site.lon ?? ''],
      ['Camera', S.camera || ''], ['Hours kept', `${S.hours[0]}–${S.hours[1]}`], ['Excluded flags', Object.entries(S.exclude).filter(([, v]) => v).map(([k]) => k).join(', ')],
      ['Areas', vegRois().map((r) => r.name).join('; ')], ['Reference panel', S.rois.some((r) => r.kind === 'panel') ? 'yes' : 'no'],
      ['Areas follow camera shifts', S.follow && S.shifts ? 'yes' : 'no'], ['Generated', new Date().toISOString()], ['Software', 'PhenoAI 2.0 Studio']] },
  ];
  download(workbook(sheets), `${S.name.replace(/[^\w-]+/g, '_')}_phenoai.xlsx`);
}

export default {
  id: 'extract',
  label: 'Extract',
  hint: 'Indices and daily summaries',
  available: () => S.source === 'images' && vegRois().length > 0,
  async render(p, st) {
    if (S.dirty.measure || !S.table.length) {
      p.innerHTML = '<div class="panel-inner"><h2>Extract</h2><p class="intro">Measuring every frame…</p><div class="progress"><i style="width:60%"></i></div></div>';
      try { await measure(); emit('refresh-steps'); } catch (err) { toast(err.message, { error: true }); return; }
      if (S.step !== 3) return;
    }
    const keys = availableIndices(S.table);
    const series = seriesFromTable();
    const panel = S.rois.find((r) => r.kind === 'panel');
    const clipped = S.table.filter((r) => r.panelClip > 0.05).length;
    const roi = vegRois().find((r) => r.id === S.roiId);
    const base = S.index.replace(/_cal$/, '');
    const calKey = `${base}_cal`;
    const hasCal = keys.includes(calKey) && keys.includes(base);
    const pairDaily = (k) => aggregate(S.table.filter((r) => r.roiId === S.roiId && Number.isFinite(r[k])).map((r) => ({ t: r.time, v: r[k] })), { stat: S.stat, window: S.agg });
    const rawDaily = hasCal ? pairDaily(base) : null;
    const calDaily = hasCal ? pairDaily(calKey) : null;

    p.innerHTML = `<div class="panel-inner">
      <div><h2>Extract</h2><p class="intro">Red, green and blue means inside each area for every kept frame, turned into indices and summarised per day.</p></div>
      ${vegRois().length > 1 ? `<label class="field"><span>Area</span><select class="select" id="roi">${vegRois().map((r) => `<option value="${r.id}" ${r.id === S.roiId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>` : ''}
      <label class="field"><span>Index</span><select class="select" id="idx">${keys.map((k) => `<option value="${k}" ${k === S.index ? 'selected' : ''}>${indexLabel(k)}</option>`).join('')}</select></label>
      <div class="group"><span class="label">Value per day</span><div class="seg" id="stat">${[['p90', '90th percentile'], ['mean', 'Mean'], ['median', 'Median']].map(([v, l]) => `<button type="button" aria-pressed="${S.stat === v}" data-v="${v}">${l}</button>`).join('')}</div>
        <p class="hint">The 90th percentile of each day’s frames is the PhenoCam convention: it favours the clearest light of the day.</p></div>
      <div class="group"><span class="label">Reference panel</span>${panel ? (S.calibrate ? `<p class="note good">Calibrated indices added${clipped ? `; ${clipped} frames skipped where the panel was clipped white` : ''}.</p>` : '<p class="note">Panel marked; calibration is switched off in AOI.</p>') : '<p class="note">No panel marked. Add one in AOI to correct for changing light.</p>'}</div>
      <div class="group"><span class="label">Download</span>
        <button class="btn ghost sm" id="xlsx">${ICONS.download} Excel workbook (.xlsx)</button>
        <div class="row2"><button class="btn ghost sm" id="csv-img">Per image CSV</button><button class="btn ghost sm" id="csv-day">Daily CSV</button></div></div>
    </div>
    <div class="panel-foot"><button class="btn accent" id="next">Fit curves</button></div>`;
    p.querySelector('#roi')?.addEventListener('change', (e) => { S.roiId = e.target.value; S.dirty.analyze = true; emit('rerender'); });
    p.querySelector('#idx').onchange = (e) => { S.index = e.target.value; S.dirty.analyze = true; emit('rerender'); };
    p.querySelector('#stat').onclick = (e) => { const b = e.target.closest('button'); if (b) { S.stat = b.dataset.v; S.dirty.analyze = true; emit('rerender'); } };
    p.querySelector('#xlsx').onclick = () => exportWorkbook();
    p.querySelector('#csv-img').onclick = () => download(toCSV(toRows(S.table.map((r) => ({ ...r, time: fmt.stamp(r.time) })))), `${S.name.replace(/[^\w-]+/g, '_')}_per_image.csv`);
    p.querySelector('#csv-day').onclick = () => download(toCSV(toRows(dailySummary(S.table, keys))), `${S.name.replace(/[^\w-]+/g, '_')}_daily.csv`);
    p.querySelector('#next').onclick = () => setStep(4);

    const days = series.points.length;
    const nRaw = rawDaily ? noise(rawDaily) : null;
    const nCal = calDaily ? noise(calDaily) : null;
    st.innerHTML = `<div class="stage-inner">
      <div class="kpis">
        <div class="kpi"><span>Frames measured</span><b>${fmt.int(series.raw.length)}</b></div>
        <div class="kpi"><span>Days</span><b>${fmt.int(days)}</b></div>
        <div class="kpi"><span>Area</span><b style="font-size:16px">${esc(roi?.name || '')}</b></div>
        ${hasCal ? `<div class="kpi"><span>Day-to-day noise</span><b style="font-size:16px">${fmt.n(nRaw, 4)} → ${fmt.n(nCal, 4)}</b><small>raw → panel-calibrated</small></div>` : ''}
      </div>
      <div class="card"><div class="card-head"><h3>${esc(series.label)}</h3><div class="legend"><span><i style="background:#9fb7a6"></i>each frame</span><span><i style="background:#116b3d"></i>daily value</span>${hasCal ? '<span><i style="background:#c0701f"></i>other version</span>' : ''}</div></div><div id="ex-chart"></div></div>
      <div class="card"><div class="card-head"><h3>Latest frames</h3><span class="small muted">first columns of the per-image table</span></div>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Time</th><th>Area</th><th class="num">R</th><th class="num">G</th><th class="num">B</th><th class="num">GCC</th>${keys.includes('gcc_cal') ? '<th class="num">GCC cal.</th>' : ''}${keys.includes('ndvi_cam') ? '<th class="num">Cam. NDVI</th>' : ''}${keys.includes('ndvi_img') ? '<th class="num">NDVI img</th>' : ''}</tr></thead>
        <tbody>${S.table.filter((r) => r.roiId === S.roiId).slice(-8).reverse().map((r) => `<tr><td>${fmt.stamp(r.time)}</td><td>${esc(r.roi)}</td><td class="num">${fmt.n(r.R, 1)}</td><td class="num">${fmt.n(r.G, 1)}</td><td class="num">${fmt.n(r.B, 1)}</td><td class="num">${fmt.n(r.gcc, 4)}</td>${keys.includes('gcc_cal') ? `<td class="num">${fmt.n(r.gcc_cal, 4)}</td>` : ''}${keys.includes('ndvi_cam') ? `<td class="num">${fmt.n(r.ndvi_cam, 3)}</td>` : ''}${keys.includes('ndvi_img') ? `<td class="num">${fmt.n(r.ndvi_img, 3)}</td>` : ''}</tr>`).join('')}</tbody></table></div></div>
    </div>`;
    const ch = new TimeChart(st.querySelector('#ex-chart'), { height: 360, yLabel: indexLabel(S.index), yFormat: (v) => v.toFixed(3) });
    const other = hasCal ? (S.index === calKey ? rawDaily : calDaily) : null;
    ch.update({ series: [
      { id: 'raw', label: 'Frame', kind: 'dots', r: 1.6, color: '#9fb7a6', opacity: 0.7, points: series.raw, tooltip: false },
      ...(other ? [{ id: 'other', label: S.index === calKey ? 'Raw' : 'Calibrated', kind: 'dots', r: 2, color: '#c0701f', opacity: 0.75, points: other }] : []),
      { id: 'day', label: 'Daily', kind: 'dots', r: 2.6, color: PALETTE[0], points: series.points, primary: true },
    ] });
  },
};
