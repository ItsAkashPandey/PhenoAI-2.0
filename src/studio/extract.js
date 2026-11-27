// Step 4, Extract: channel means inside each area for every frame, colour indices,
// panel calibration, one value per day, and the spreadsheet export.

import { S, emit, ask, activeItems, fmt, vegRois } from './state.js';
import { record } from './history.js';
import { buildTable, availableIndices, indexLabel, dailySummary, INDEX_DEFS } from '../engine/extract.js';
import { aggregate } from '../engine/series.js';
import { workbook, toRows, toCSV, download } from '../lib/xlsx.js';
import { TimeChart } from '../charts/timechart.js';
import { toast, esc, I } from '../shell.js';
import { busyHTML, startOrbs } from './orb.js';

async function measure() {
  const rois = S.rois.map(({ id, polygon, mask, version }) => ({ id, polygon, mask, version }));
  const res = await ask('measure', { rois, follow: S.follow && !!S.shifts });
  S.measured = res.results;
  S.table = buildTable(activeItems(), S.measured, S.rois, { calibrate: S.calibrate });
  S.dirty.measure = false;
  S.dirty.analyze = true;
}

const STATS = { p90: '90th percentile', mean: 'mean', median: 'median' };

/** Centred moving mean over calendar days, as applied before fitting in the wheat study. */
export function movingMean(points, days) {
  if (!(days > 1)) return points;
  const half = (days - 1) / 2;
  return points.map((p) => {
    let s = 0, n = 0;
    for (const q of points) if (Math.abs(q.t - p.t) <= half) { s += q.v; n++; }
    return { t: p.t, v: s / n, n: p.n };
  });
}

export function seriesFromTable() {
  const roi = vegRois().find((r) => r.id === S.roiId) || vegRois()[0];
  if (!roi) return null;
  S.roiId = roi.id;
  const keys = availableIndices(S.table);
  if (!keys.includes(S.index)) S.index = keys[0];
  const pts = S.table.filter((r) => r.roiId === roi.id && Number.isFinite(r[S.index])).map((r) => ({ t: r.time, v: r[S.index] }));
  const daily = movingMean(aggregate(pts, { stat: S.stat }), S.agg);
  S.series = { label: `${roi.name}, ${indexLabel(S.index)}, daily ${STATS[S.stat]}${S.agg > 1 ? `, ${S.agg}-day mean` : ''}`, short: indexLabel(S.index), points: daily, raw: pts, kind: 'images', index: S.index };
  return S.series;
}

function noise(points) {
  // median absolute day-to-day change: how much light still leaks into the index
  const d = [];
  for (let i = 1; i < points.length; i++) if (points[i].t - points[i - 1].t <= 4) d.push(Math.abs(points[i].v - points[i - 1].v));
  d.sort((a, b) => a - b);
  return d.length ? d[d.length >> 1] : NaN;
}

const fileBase = () => S.name.replace(/[^\w-]+/g, '_');

export function exportWorkbook(extra = []) {
  const keys = availableIndices(S.table);
  const imgCols = ['roi', 'time', 'file', 'camera', 'flags', 'R', 'G', 'B', 'pixels', 'gcc', 'rcc', 'bcc', 'exg', 'grvi', 'vci', 'rgbvi', 'panelR', 'panelG', 'panelB', 'panelClip',
    'gcc_cal', 'rcc_cal', 'bcc_cal', 'exg_cal', 'grvi_cal', 'vci_cal', 'rgbvi_cal', 'NIR', 'ndvi_cam', 'ndvi_cam_cal', 'ndvi_img'];
  const imgRows = S.table.map((r) => ({ ...r, time: fmt.stamp(r.time) }));
  const cols = imgCols.filter((c) => imgRows.some((r) => r[c] != null && r[c] !== ''));
  const sheets = [
    { name: 'Per image', rows: toRows(imgRows, cols) },
    { name: 'Daily', rows: toRows(dailySummary(S.table, keys)) },
    ...extra,
    { name: 'Settings', rows: [['Setting', 'Value'], ['Project', S.name], ['Site', S.site.name || ''], ['Latitude', S.site.lat ?? ''], ['Longitude', S.site.lon ?? ''],
      ['Camera', S.camera || ''], ['Hours kept', `${S.hours[0]} to ${S.hours[1]}`], ['Removed flags', Object.entries(S.exclude).filter(([, v]) => v).map(([k]) => k).join(', ')],
      ['Areas', vegRois().map((r) => r.name).join('; ')], ['Reference panel', S.rois.some((r) => r.kind === 'panel') ? 'yes' : 'no'],
      ['Areas follow camera shifts', S.follow && S.shifts ? 'yes' : 'no'], ['Daily statistic', STATS[S.stat]], ['Moving mean (days)', S.agg],
      ['Generated', new Date().toISOString()], ['Software', 'PhenoAI 2.0 Studio']] },
  ];
  download(workbook(sheets), `${fileBase()}_phenoai.xlsx`);
}

function indexGroups(keys) {
  const groups = [
    ['Colour', keys.filter((k) => !k.endsWith('_cal') && !k.startsWith('ndvi'))],
    ['Panel calibrated', keys.filter((k) => k.endsWith('_cal') && !k.startsWith('ndvi'))],
    ['NDVI', keys.filter((k) => k.startsWith('ndvi'))],
  ];
  return groups.filter(([, ks]) => ks.length);
}

function tableHTML(rows, cols, limit = 400) {
  const shown = rows.slice(0, limit);
  return `<div class="tbl-wrap" style="max-height:100%"><table class="tbl"><thead><tr>${cols.map(([k, l, num]) => `<th class="${num ? 'num' : ''}">${l}</th>`).join('')}</tr></thead>
    <tbody>${shown.map((r) => `<tr>${cols.map(([k, , num, d]) => `<td class="${num ? 'num' : ''}">${num ? fmt.n(r[k], d ?? 4) : esc(r[k] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    ${rows.length > limit ? `<p class="hint" style="margin-top:8px">Showing ${limit} of ${rows.length.toLocaleString('en')} rows. The download has all of them.</p>` : ''}`;
}

export default {
  id: 'extract',
  label: 'Extract',
  locked: () => (S.source !== 'images' ? 'Load images first' : !vegRois().length ? 'Draw or segment an area first' : null),
  status: () => (S.source === 'images' && S.table.length && !S.dirty.measure ? `${indexLabel(S.index)}, ${fmt.int(S.series?.points.length)} days` : ''),
  async render(ui) {
    if (S.dirty.measure || !S.table.length) {
      ui.panel({ step: 3, total: ui.total, title: 'Extract', hint: 'Measuring every frame inside each area.', back: ui.back, body: (t, host) => { host.innerHTML = '<div class="skel" style="height:44px"></div><div class="skel" style="height:220px"></div>'; } });
      ui.stage.innerHTML = busyHTML('Measuring areas', `${vegRois().length} area${vegRois().length > 1 ? 's' : ''}, ${fmt.int(activeItems().filter((i) => !i.excluded).length)} frames`);
      startOrbs(ui.stage, 64);
      ui.dock(null);
      try { await measure(); } catch (err) { toast(err.message, { error: true }); return; }
      if (S.step !== 3) return;
      emit('rerender');
      return;
    }
    const keys = availableIndices(S.table);
    const series = seriesFromTable();
    const panel = S.rois.find((r) => r.kind === 'panel');
    const clipped = S.table.filter((r) => r.panelClip > 0.05).length;
    const base = S.index.replace(/_cal$/, '');
    const calKey = `${base}_cal`;
    const hasCal = keys.includes(calKey) && keys.includes(base);
    const pairDaily = (k) => movingMean(aggregate(S.table.filter((r) => r.roiId === S.roiId && Number.isFinite(r[k])).map((r) => ({ t: r.time, v: r[k] })), { stat: S.stat }), S.agg);
    const rawDaily = hasCal ? pairDaily(base) : null;
    const calDaily = hasCal ? pairDaily(calKey) : null;
    const set = (label, fn) => { record(label, fn); S.dirty.analyze = true; emit('rerender'); };

    ui.panel({
      step: 3, total: ui.total, title: 'Extract',
      hint: 'Mean red, green and blue inside the area for each frame, then one value per day.',
      tabs: [{ id: 'measure', label: 'Measure' }, { id: 'download', label: 'Download' }],
      back: ui.back,
      next: ui.nextStep('Continue to Fit'),
      body: (tab, host) => {
        if (tab === 'download') {
          host.innerHTML = `
            <div class="sect"><h2 class="sect-title">Excel workbook</h2><p>Per-image values, daily summaries with the 5th to 95th percentiles, and the settings used.</p>
              <button class="btn accent block" id="xlsx">${I.fileXls}Download .xlsx</button></div>
            <div class="sect"><h2 class="sect-title">CSV</h2><p>The same tables as plain text for R or Python.</p>
              <div class="row2"><button class="btn ghost" id="csv-img">${I.fileCsv}Per image</button><button class="btn ghost" id="csv-day">${I.fileCsv}Daily</button></div></div>`;
          host.querySelector('#xlsx').onclick = () => exportWorkbook();
          host.querySelector('#csv-img').onclick = () => download(toCSV(toRows(S.table.map((r) => ({ ...r, time: fmt.stamp(r.time) })))), `${fileBase()}_per_image.csv`);
          host.querySelector('#csv-day').onclick = () => download(toCSV(toRows(dailySummary(S.table, keys))), `${fileBase()}_daily.csv`);
          return;
        }
        host.innerHTML = `
          ${vegRois().length > 1 ? `<label class="field"><span class="sect-title">Area</span><select class="select" id="roi">${vegRois().map((r) => `<option value="${r.id}" ${r.id === S.roiId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>` : ''}
          <div class="sect"><h2 class="sect-title">Index</h2>
            ${indexGroups(keys).map(([g, ks]) => `<div class="opt-list" role="radiogroup" aria-label="${g}"><p class="caption">${g}</p>${ks.map((k) => {
              const d = INDEX_DEFS[k.replace(/_cal$/, '')];
              return `<label class="opt"><input type="radio" name="idx" value="${k}" ${k === S.index ? 'checked' : ''}><span><b>${indexLabel(k)}</b><small class="mono">${esc(d?.formula || '')}</small></span></label>`;
            }).join('')}</div>`).join('')}</div>
          <div class="sect"><h2 class="sect-title">Value per day</h2>
            <div class="seg fill" id="stat">${[['p90', '90th pct.'], ['mean', 'Mean'], ['median', 'Median']].map(([v, l]) => `<button type="button" aria-pressed="${S.stat === v}" data-v="${v}">${l}</button>`).join('')}</div>
            <p class="hint">The 90th percentile is the PhenoCam standard; it reduces the effect of images darkened by cloud and shadow.</p></div>
          <div class="sect"><h2 class="sect-title">Moving mean</h2>
            <div class="seg fill" id="agg">${[[1, 'Off'], [3, '3 days'], [5, '5 days'], [15, '15 days']].map(([v, l]) => `<button type="button" aria-pressed="${S.agg === v}" data-v="${v}">${l}</button>`).join('')}</div>
            <p class="hint">The wheat study used a 3-day mean before fitting.</p></div>
          <div class="sect"><h2 class="sect-title">White panel</h2>${panel ? (S.calibrate ? `<p class="note good">Calibrated indices added${clipped ? `. ${clipped} frames skipped, panel clipped` : ''}.</p>` : '<p class="note">Panel marked, calibration off.</p>') : '<p class="note">No white panel marked. Mark one in Area to correct for changes in illumination.</p>'}</div>`;
        host.querySelector('#roi')?.addEventListener('change', (e) => set('Change area', () => { S.roiId = e.target.value; }));
        host.querySelectorAll('input[name=idx]').forEach((r) => r.addEventListener('change', () => set(`Use ${indexLabel(r.value)}`, () => { S.index = r.value; })));
        host.querySelector('#stat').onclick = (e) => { const b = e.target.closest('button'); if (b && b.dataset.v !== S.stat) set('Change daily value', () => { S.stat = b.dataset.v; }); };
        host.querySelector('#agg').onclick = (e) => { const b = e.target.closest('button'); if (b && +b.dataset.v !== S.agg) set('Change moving mean', () => { S.agg = +b.dataset.v; }); };
      },
    });

    const nRaw = rawDaily ? noise(rawDaily) : null;
    const nCal = calDaily ? noise(calDaily) : null;
    const roi = vegRois().find((r) => r.id === S.roiId);
    ui.stage.innerHTML = `<div class="stage-pad">
      <div class="sheet">
        <div class="sheet-top"><h2>${esc(indexLabel(S.index))} in ${esc(roi?.name || '')}</h2><span class="caption">${fmt.int(series.raw.length)} frames, ${fmt.int(series.points.length)} days</span></div>
        ${hasCal ? `<div class="stats" style="margin-bottom:16px"><div class="stat"><span>Day-to-day noise, raw</span><b class="sm">${fmt.n(nRaw, 4)}</b></div><div class="stat"><span>After panel calibration</span><b class="sm">${fmt.n(nCal, 4)}</b><small>${Number.isFinite(nRaw) && Number.isFinite(nCal) ? `${Math.round((1 - nCal / nRaw) * 100)}% lower` : ''}</small></div></div>` : ''}
        <div id="ex-chart"></div></div></div>`;
    const ch = new TimeChart(ui.stage.querySelector('#ex-chart'), { height: 400, yLabel: indexLabel(S.index), yFormat: (v) => v.toFixed(3) });
    const other = hasCal ? (S.index === calKey ? rawDaily : calDaily) : null;
    ch.update({ series: [
      { id: 'raw', label: 'Each frame', kind: 'dots', r: 1.8, color: '#a8bcae', opacity: 0.75, points: series.raw, tooltip: false },
      ...(other ? [{ id: 'other', label: S.index === calKey ? 'Daily, raw' : 'Daily, calibrated', kind: 'dots', r: 2.4, color: '#c2621a', opacity: 0.8, points: other }] : []),
      { id: 'day', label: `Daily ${STATS[S.stat]}`, kind: 'dots', r: 3, color: '#0f6b3a', points: series.points, primary: true },
    ] });

    const daily = dailySummary(S.table.filter((r) => r.roiId === S.roiId), [S.index]);
    ui.dock({
      main: 'Chart',
      tabs: [{ id: 'daily', label: 'Daily table', count: daily.length }, { id: 'frames', label: 'Per image', count: S.table.filter((r) => r.roiId === S.roiId).length }],
      body: (t, host) => {
        if (t === 'daily') {
          const cols = Object.keys(daily[0] || {}).map((k) => [k, k, typeof daily[0][k] === 'number', k === 'n' ? 0 : 4]);
          host.innerHTML = tableHTML(daily.slice().reverse(), cols);
        } else {
          const rows = S.table.filter((r) => r.roiId === S.roiId).slice().reverse().map((r) => ({ ...r, time: fmt.stamp(r.time) }));
          const cols = [['time', 'Time'], ['R', 'R', true, 1], ['G', 'G', true, 1], ['B', 'B', true, 1], ['gcc', 'GCC', true], ['rcc', 'RCC', true], ['exg', 'ExG', true],
            ...(keys.includes('gcc_cal') ? [['gcc_cal', 'GCC cal.', true]] : []), ...(keys.includes('ndvi_cam') ? [['ndvi_cam', 'Camera NDVI', true, 3]] : []), ['flags', 'Flags']];
          host.innerHTML = tableHTML(rows, cols);
        }
      },
    });
    emit('refresh-steps');
  },
};
