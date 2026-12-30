// Step 4, Extract: channel means inside each area for every frame, one colour index from
// them, one value for every few days, and the spreadsheet export.

import { S, emit, ask, activeItems, fmt, vegRois, OBS, chartHeight } from './state.js';
import { record } from './history.js';
import { buildTable, availableIndices, indexLabel, dailySummary, isOdd, INDEX_DEFS } from '../engine/extract.js';
import { aggregate } from '../engine/series.js';
import { exportWorkbook, exportCSV, STATS } from './exports.js';
import { TimeChart } from '../charts/timechart.js';
import { toast, esc, I } from '../shell.js';
import { busyHTML, startOrbs } from './orb.js';

async function measure() {
  const project = S.key;
  const rois = S.rois.map(({ id, polygon, mask, version }) => ({ id, polygon, mask, version }));
  S.dirty.measure = false; // an edit made while this runs sets it again
  let res;
  try { res = await ask('measure', { rois, follow: S.follow && !!S.shifts }); } catch (err) { S.dirty.measure = true; throw err; }
  if (S.key !== project) return;
  S.measured = res.results;
  S.table = buildTable(activeItems(), S.measured, S.rois);
  S.dirty.analyze = true;
  emit('edited');
}

let running = null;
/** Measures every frame when the areas or the kept frames changed. Any later step can ask for it. */
export async function ensureTable() {
  if (S.source !== 'images') return;
  while (running || S.dirty.measure || !S.table.length) {
    running ??= measure().finally(() => { running = null; });
    await running;
    if (!S.table.length) return;
  }
}

const valueName = () => `${S.window > 1 ? `${S.window}-day` : 'daily'} ${STATS[S.stat]}`;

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
  const all = S.table.filter((r) => r.roiId === roi.id && Number.isFinite(r[S.index]));
  const pts = all.filter((r) => !S.steady || !isOdd(r, S.index)).map((r) => ({ t: r.time, v: r[S.index] }));
  const daily = movingMean(aggregate(pts, { stat: S.stat, window: S.window }), S.agg);
  S.series = { label: `${roi.name}, ${indexLabel(S.index)}, ${valueName()}${S.agg > 1 ? `, ${S.agg}-day moving mean` : ''}`, short: indexLabel(S.index), points: daily, raw: pts, odd: all.length - pts.length, kind: 'images', index: S.index };
  return S.series;
}

const MAIN = ['gcc', 'grvi', 'rgbvi'];

function tableHTML(rows, cols, limit = 400) {
  const shown = rows.slice(0, limit);
  return `<div class="tbl-wrap" style="max-height:100%"><table class="tbl"><thead><tr>${cols.map(([k, l, num]) => `<th class="${num ? 'num' : ''}">${l}</th>`).join('')}</tr></thead>
    <tbody>${shown.map((r) => `<tr>${cols.map(([k, , num, d]) => `<td class="${num ? 'num' : ''}">${num ? fmt.n(r[k], d ?? 4) : esc(r[k] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    ${rows.length > limit ? `<p class="hint" style="margin-top:8px">Showing ${limit} of ${rows.length.toLocaleString('en')} rows. The download has all of them.</p>` : ''}`;
}

export default {
  id: 'extract',
  label: 'Extract',
  locked: () => (S.source !== 'images' ? 'Load images first' : !vegRois().length ? 'Draw an area first' : null),
  status: () => (S.source === 'images' && S.table.length && !S.dirty.measure ? `${indexLabel(S.index)}, ${fmt.int(S.series?.points.length)} values` : ''),
  async render(ui) {
    if (S.dirty.measure || !S.table.length) {
      ui.panel({ step: 3, total: ui.total, title: 'Extract', hint: 'Measuring every frame inside each area.', back: ui.back, body: (t, host) => { host.innerHTML = '<div class="skel" style="height:44px"></div><div class="skel" style="height:220px"></div>'; } });
      ui.stage.innerHTML = busyHTML('Measuring areas', `${vegRois().length} area${vegRois().length > 1 ? 's' : ''}, ${fmt.int(activeItems().filter((i) => !i.excluded).length)} frames`);
      startOrbs(ui.stage, 64);
      ui.dock(null);
      try { await ensureTable(); } catch (err) { toast(err.message, { error: true }); return; }
      if (!S.table.length) { toast('No frame could be measured inside this area.', { error: true }); return; }
      if (S.step !== 3) return;
      emit('rerender');
      return;
    }
    const keys = availableIndices(S.table);
    const series = seriesFromTable();
    const base = S.index.replace(/_cal$/, '');
    const bases = keys.filter((k) => !k.endsWith('_cal'));
    const area = S.table.filter((r) => r.roiId === S.roiId);
    const panelFrames = area.filter((r) => r[`${base}_cal`] != null).length;
    const set = (label, fn) => { record(label, fn); S.dirty.analyze = true; emit('rerender'); };
    const pick = (list) => list.map((k) => `<label class="opt"><input type="radio" name="idx" value="${k}" ${k === base ? 'checked' : ''}><span><b>${INDEX_DEFS[k].name}</b><small>${esc(INDEX_DEFS[k].long)}</small></span></label>`).join('');
    const seg = (id, now, list) => `<div class="seg fill" id="${id}">${list.map(([v, l]) => `<button type="button" aria-pressed="${now === v}" data-v="${v}">${l}</button>`).join('')}</div>`;

    ui.panel({
      step: 3, total: ui.total, title: 'Extract',
      hint: 'Greenness of the area in every image, then one value for every few days.',
      tabs: [{ id: 'measure', label: 'Measure' }, { id: 'download', label: 'Download' }],
      back: ui.back,
      next: ui.nextStep('Continue to Fit'),
      body: (tab, host) => {
        if (tab === 'download') {
          host.innerHTML = `
            <div class="sect"><h2 class="sect-title">Excel workbook</h2><p>Values per image and per day, and the settings used.</p>
              <button class="btn accent block" id="xlsx">${I.fileXls}Download .xlsx</button></div>
            <div class="sect"><h2 class="sect-title">CSV</h2><p>The same tables as plain text for R or Python.</p>
              <div class="row2"><button class="btn ghost" id="csv-img">${I.fileCsv}Per image</button><button class="btn ghost" id="csv-day">${I.fileCsv}Daily</button></div></div>`;
          host.querySelector('#xlsx').onclick = () => exportWorkbook();
          host.querySelector('#csv-img').onclick = () => exportCSV('per-image');
          host.querySelector('#csv-day').onclick = () => exportCSV('daily');
          return;
        }
        const main = bases.filter((k) => MAIN.includes(k)).sort((a, b) => MAIN.indexOf(a) - MAIN.indexOf(b));
        const rest = bases.filter((k) => !MAIN.includes(k));
        host.innerHTML = `
          ${vegRois().length > 1 ? `<label class="field"><span class="sect-title">Area</span><select class="select" id="roi">${vegRois().map((r) => `<option value="${r.id}" ${r.id === S.roiId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>` : ''}
          <div class="sect"><h2 class="sect-title">Index</h2><div class="opt-list">${pick(main)}</div>
            ${rest.length ? `<details class="more" ${rest.includes(base) ? 'open' : ''}><summary>More indices</summary><div><div class="opt-list">${pick(rest)}</div></div></details>` : ''}</div>
          ${panelFrames ? `<div class="sect"><label class="opt"><input class="switch" type="checkbox" id="cal" ${S.index.endsWith('_cal') ? 'checked' : ''}><span><b>Calibrate with the white panel</b><small>${fmt.int(panelFrames)} of ${fmt.int(area.length)} images can be used. In the others the panel is in glare, or in shade while the plants are in sun.</small></span></label></div>` : ''}
          <details class="more"><summary>More settings</summary><div>
            <div class="sect"><h2 class="sect-title">One value for</h2>${seg('win', S.window, [[1, 'Every day'], [3, '3 days']])}</div>
            <div class="sect"><h2 class="sect-title">Taken as</h2>${seg('stat', S.stat, [['median', 'Median'], ['mean', 'Mean'], ['p90', '90th pct.']])}</div>
            <div class="sect"><h2 class="sect-title">Moving mean</h2>${seg('agg', S.agg, [[1, 'Off'], [3, '3 days'], [5, '5 days'], [15, '15 days']])}</div>
            <label class="opt"><input class="switch" type="checkbox" id="steady" ${S.steady ? 'checked' : ''}><span><b>Leave out unusual colours</b><small>Images whose colour jumps away from the three weeks around them.</small></span></label></div></details>`;
        host.querySelector('#roi')?.addEventListener('change', (e) => set('Change area', () => { S.roiId = e.target.value; }));
        const use = (k, cal) => { S.index = cal && keys.includes(`${k}_cal`) ? `${k}_cal` : k; };
        host.querySelectorAll('input[name=idx]').forEach((r) => r.addEventListener('change', () => set(`Use ${INDEX_DEFS[r.value].name}`, () => use(r.value, S.index.endsWith('_cal')))));
        host.querySelector('#cal')?.addEventListener('change', (e) => set(e.target.checked ? 'Calibrate with panel' : 'Stop calibrating', () => use(base, e.target.checked)));
        host.querySelector('#steady').onchange = (e) => set(e.target.checked ? 'Leave out unusual colours' : 'Keep unusual colours', () => { S.steady = e.target.checked; });
        const choose = (id, key, label, read) => { host.querySelector(id).onclick = (e) => { const b = e.target.closest('button'); if (b && read(b.dataset.v) !== S[key]) set(label, () => { S[key] = read(b.dataset.v); }); }; };
        choose('#win', 'window', 'Change days per value', Number);
        choose('#stat', 'stat', 'Change statistic', String);
        choose('#agg', 'agg', 'Change moving mean', Number);
      },
    });

    const roi = vegRois().find((r) => r.id === S.roiId);
    ui.stage.innerHTML = `<div class="stage-pad">
      <div class="sheet">
        <div class="sheet-top"><h2>${esc(indexLabel(S.index))}, ${esc(roi?.name || '')}</h2><span class="caption">${fmt.int(series.raw.length)} images${series.odd ? `, ${fmt.int(series.odd)} with an unusual colour left out` : ''}</span></div>
        <div id="ex-chart"></div></div></div>`;
    const ch = new TimeChart(ui.stage.querySelector('#ex-chart'), { height: chartHeight(), yLabel: INDEX_DEFS[base].name, yFormat: (v) => v.toFixed(3) });
    const name = valueName().replace(/^d/, 'D');
    ch.update({ series: [
      { id: 'raw', label: 'Each image', kind: 'dots', r: 1.8, edge: 'cut', color: '#a9c4b2', opacity: 0.7, points: series.raw, tooltip: false },
      { id: 'day', label: name, ...OBS, color: '#0f6b3a', points: series.points, primary: true },
    ] });

    const daily = dailySummary(area, [S.index], { steady: S.steady });
    ui.dock({
      main: 'Chart',
      tabs: [{ id: 'daily', label: 'Daily table', count: daily.length }, { id: 'frames', label: 'Per image', count: area.length }],
      body: (t, host) => {
        if (t === 'daily') {
          const cols = Object.keys(daily[0] || {}).map((k) => [k, k, typeof daily[0][k] === 'number', k === 'n' ? 0 : 4]);
          host.innerHTML = tableHTML(daily.toReversed(), cols);
        } else {
          const rows = area.toReversed().map((r) => ({ ...r, time: fmt.stamp(r.time) }));
          const cols = [['time', 'Time'], ['R', 'R', true, 1], ['G', 'G', true, 1], ['B', 'B', true, 1], ['gcc', 'GCC', true], ['rcc', 'RCC', true], ['exg', 'ExG', true],
            ...(keys.includes('gcc_cal') ? [['gcc_cal', 'GCC cal.', true]] : []), ...(keys.includes('ndvi_cam') ? [['ndvi_cam', 'Camera NDVI', true, 3]] : []), ['flags', 'Flags']];
          host.innerHTML = tableHTML(rows, cols);
        }
      },
    });
    emit('refresh-steps');
  },
};
