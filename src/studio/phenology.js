// Step 6 — phenology: every phenophase per season, context data and downloads.

import { S, emit, fmt, MODEL_COLORS } from './state.js';
import { MODELS } from '../engine/models.js';
import { phenometrics } from '../engine/phenology.js';
import { parseTable, dailyColumn } from '../engine/parsers.js';
import { weather, WEATHER_VARS, gdd, modis, MODIS } from '../connectors/sources.js';
import { TimeChart } from '../charts/timechart.js';
import { ensureAnalysis, activeFit } from './fit.js';
import { exportWorkbook } from './extract.js';
import { workbook, toRows, toCSV, download } from '../lib/xlsx.js';
import { standaloneSVG, svgToPng } from '../lib/svgexport.js';
import { toast, esc, ICONS } from '../shell.js';

let gddBase = 5;

/** All phenophase dates for one season from its active fit. */
export function phases(si) {
  const s = S.analysis.seasons[si];
  const f = activeFit(si);
  if (!f) return null;
  const rel = f.gridX.map((t) => t - s.t0);
  const shift = (v) => (v == null ? null : v + s.t0);
  const thr = phenometrics(rel, f.gridY, { method: 'threshold', threshold: S.options.threshold });
  const der = phenometrics(rel, f.gridY, { method: 'derivative' });
  const cur = phenometrics(rel, f.gridY, { method: 'curvature' });
  const lv = (k, side) => shift(thr.levels[k]?.[side]);
  const main = f.metrics || {};
  return {
    season: s.label, model: (s.chosen || s.best), edited: !!f.edited, r2: f.r2, rmse: f.rmse,
    greenupOnset: shift(cur.greenup), up10: lv(10, 'up'), up25: lv(25, 'up'), up50: lv(50, 'up'), steepestRise: shift(der.sos),
    maturity: shift(cur.maturity), peak: shift(thr.pos), peakValue: thr.peak,
    senescenceOnset: shift(cur.senescence), steepestFall: shift(der.eos), down50: lv(50, 'down'), down25: lv(25, 'down'), down10: lv(10, 'down'),
    dormancy: shift(cur.dormancy),
    sos: main.sos, eos: main.eos, los: main.los, amplitude: thr.amplitude, base: thr.baseSpring, auc: main.auc,
    riseRate: thr.greenupRate, fallRate: thr.senescenceRate,
    ci: f.edited ? null : s.ci,
  };
}

const ROWS = [
  ['Green-up onset', 'greenupOnset', 'curvature'],
  ['10% of amplitude, rising', 'up10', 'date'],
  ['25% of amplitude, rising', 'up25', 'date'],
  ['50% of amplitude, rising', 'up50', 'date'],
  ['Steepest green-up', 'steepestRise', 'date'],
  ['Maturity', 'maturity', 'curvature'],
  ['Peak (POS)', 'peak', 'date'],
  ['Senescence onset', 'senescenceOnset', 'curvature'],
  ['Steepest senescence', 'steepestFall', 'date'],
  ['50% of amplitude, falling', 'down50', 'date'],
  ['25% of amplitude, falling', 'down25', 'date'],
  ['10% of amplitude, falling', 'down10', 'date'],
  ['Dormancy', 'dormancy', 'curvature'],
];

function dateCell(t) {
  return t == null ? '<td class="muted">not reached</td>' : `<td><span>${fmt.date(t)}</span> <span class="mono muted small">DOY ${fmt.doy(t)}</span></td>`;
}

function sheet(list) {
  const ci = (p, k) => (p.ci?.[k] ? ` <span class="mono muted small">±${((p.ci[k][1] - p.ci[k][0]) / 2).toFixed(1)} d</span>` : '');
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Phenophase</th>${list.map((p) => `<th>${esc(p.season)}</th>`).join('')}</tr></thead><tbody>
    ${ROWS.map(([label, key]) => `<tr><td>${label}</td>${list.map((p) => dateCell(p[key])).join('')}</tr>`).join('')}
    <tr><td><b>SOS · ${S.options.method === 'threshold' ? `${Math.round(S.options.threshold * 100)}%` : S.options.method}</b></td>${list.map((p) => `<td><b>${fmt.date(p.sos)}</b>${ci(p, 'sos')}</td>`).join('')}</tr>
    <tr><td><b>EOS · ${S.options.method === 'threshold' ? `${Math.round(S.options.threshold * 100)}%` : S.options.method}</b></td>${list.map((p) => `<td><b>${fmt.date(p.eos)}</b>${ci(p, 'eos')}</td>`).join('')}</tr>
    <tr><td>Length of season</td>${list.map((p) => `<td class="num">${p.los == null ? '—' : `${Math.round(p.los)} d`}</td>`).join('')}</tr>
    <tr><td>Peak value</td>${list.map((p) => `<td class="num">${fmt.n(p.peakValue, 4)}</td>`).join('')}</tr>
    <tr><td>Amplitude</td>${list.map((p) => `<td class="num">${fmt.n(p.amplitude, 4)}</td>`).join('')}</tr>
    <tr><td>Integrated greenness (SOS–EOS)</td>${list.map((p) => `<td class="num">${fmt.n(p.auc, 2)}</td>`).join('')}</tr>
    <tr><td>Fastest rise / fall per day</td>${list.map((p) => `<td class="num">${fmt.n(p.riseRate, 4)} / ${fmt.n(p.fallRate, 4)}</td>`).join('')}</tr>
    ${S.context.weather ? `<tr><td>GDD at SOS / POS (base ${gddBase} °C)</td>${list.map((p) => `<td class="num">${fmt.int(p.gddSos)} / ${fmt.int(p.gddPos)}</td>`).join('')}</tr>` : ''}
    <tr><td>Model</td>${list.map((p) => `<td>${MODELS.find((m) => m.id === p.model).name}${p.edited ? ' · edited' : ''}</td>`).join('')}</tr>
    <tr><td>R² · RMSE</td>${list.map((p) => `<td class="num">${fmt.n(p.r2, 3)} · ${fmt.n(p.rmse, 4)}</td>`).join('')}</tr>
  </tbody></table></div>`;
}

function ribbon(list) {
  const seasons = S.analysis.seasons;
  return `<div class="ribbon">${list.map((p, i) => {
    const s = seasons[i];
    const span = s.t1 - s.t0;
    const pos = (t) => `${(((t - s.t0) / span) * 100).toFixed(2)}%`;
    const a = p.greenupOnset ?? p.up10, b = p.maturity ?? p.up50, c = p.senescenceOnset ?? p.down50, d = p.dormancy ?? p.down10;
    const seg = (t0, t1, color, label) => (t0 != null && t1 != null && t1 > t0 ? `<span style="left:${pos(t0)};width:${(((t1 - t0) / span) * 100).toFixed(2)}%;background:${color}" title="${label}: ${fmt.date(t0)} – ${fmt.date(t1)}"><em>${(t1 - t0) / span > 0.12 ? label : ''}</em></span>` : '');
    return `<div class="ribbon-row"><span>${esc(p.season)}</span><div class="ribbon-track" role="img" aria-label="${esc(p.season)}: green-up ${fmt.date(a)}, maturity ${fmt.date(b)}, senescence ${fmt.date(c)}, dormancy ${fmt.date(d)}">
      ${seg(s.t0, a, 'var(--dormant)', 'dormant')}${seg(a, b, 'var(--greenup)', 'green-up')}${seg(b, c, 'var(--peak)', 'mature')}${seg(c, d, 'var(--senescence)', 'senescence')}${seg(d, s.t1, 'var(--dormant)', 'dormant')}</div></div>`;
  }).join('')}</div>`;
}

function contextLayers() {
  const out = [];
  if (S.context.weather) {
    for (const v of WEATHER_VARS) if (S.context.weather.series[v.id]?.some((p) => Number.isFinite(p.v))) out.push({ id: `w:${v.id}`, name: `${v.name} (${v.unit})`, points: S.context.weather.series[v.id], bars: v.bars });
    out.push({ id: 'w:gdd', name: `Growing degree days, base ${gddBase} °C`, points: null });
  }
  for (const [id, pts] of Object.entries(S.context.modis)) out.push({ id: `m:${id}`, name: MODIS.find((m) => m.id === id).name, points: pts });
  if (S.context.file) for (const c of S.context.file.columns.slice(0, 60)) out.push({ id: `f:${c}`, name: `${S.context.file.name}: ${c}`, points: null, col: c });
  return out;
}

function layerPoints(layer) {
  if (layer.id === 'w:gdd') {
    const w = S.context.weather.series;
    const parts = S.analysis.seasons.map((s) => gdd(w.temperature_2m_min, w.temperature_2m_max, gddBase, s.t0).filter((p) => p.t <= s.t1));
    return parts.flat();
  }
  if (layer.col) return dailyColumn(S.context.file, layer.col);
  return layer.points;
}

function correlate(a, b) {
  const map = new Map(b.map((p) => [Math.round(p.t), p.v]));
  let best = null;
  for (let lag = -40; lag <= 40; lag += 1) {
    const xs = [], ys = [];
    for (const p of a) {
      const v = map.get(Math.round(p.t) + lag);
      if (Number.isFinite(v) && Number.isFinite(p.v)) { xs.push(p.v); ys.push(v); }
    }
    if (xs.length < 15) continue;
    const mx = xs.reduce((s, v) => s + v, 0) / xs.length, my = ys.reduce((s, v) => s + v, 0) / ys.length;
    let sxy = 0, sxx = 0, syy = 0;
    xs.forEach((x, i) => { sxy += (x - mx) * (ys[i] - my); sxx += (x - mx) ** 2; syy += (ys[i] - my) ** 2; });
    const r = sxy / Math.sqrt(sxx * syy);
    if (lag === 0) best = { ...(best || {}), r0: r, n0: xs.length };
    if (!best?.r || Math.abs(r) > Math.abs(best.r)) best = { ...(best || {}), r, lag, n: xs.length };
  }
  return best;
}

function fittedDaily() {
  return S.analysis.seasons.flatMap((_, i) => {
    const f = activeFit(i);
    return f ? f.gridX.map((t, k) => ({ t, v: f.gridY[k] })) : [];
  });
}

async function loadWeather() {
  if (S.site.lat == null) return toast('Add the site latitude and longitude in Files first.', { error: true });
  const pts = S.analysis.points;
  const a = fmt.iso(pts[0].t - 30), b = fmt.iso(pts[pts.length - 1].t);
  toast('Fetching daily weather…');
  S.context.weather = await weather(S.site.lat, S.site.lon, a, b);
  S.context.layer = 'w:temperature_2m_mean';
}

async function loadModis(id) {
  if (S.site.lat == null) return toast('Add the site latitude and longitude in Files first.', { error: true });
  const pts = S.analysis.points;
  const a = fmt.iso(pts[0].t - 20), b = fmt.iso(pts[pts.length - 1].t + 5);
  const btn = document.querySelector('#modis-go');
  S.context.modis[id] = await modis(id, S.site.lat, S.site.lon, a, b, (pr) => { if (btn) btn.textContent = `Fetching ${Math.round(pr * 100)}%`; });
  S.context.layer = `m:${id}`;
}

export default {
  id: 'phenology',
  label: 'Phenology',
  hint: 'Phenophases, context data, downloads',
  available: () => !!S.analysis?.seasons?.length,
  async render(p, st) {
    await ensureAnalysis();
    const a = S.analysis;
    const list = a.seasons.map((_, i) => phases(i)).filter(Boolean);
    if (S.context.weather) {
      const w = S.context.weather.series;
      list.forEach((ph, i) => {
        const g = gdd(w.temperature_2m_min, w.temperature_2m_max, gddBase, a.seasons[i].t0);
        const at = (t) => (t == null ? null : g.find((x) => x.t >= Math.floor(t))?.v ?? null);
        ph.gddSos = at(ph.sos); ph.gddPos = at(ph.peak);
      });
    }
    const layers = contextLayers();
    const layer = layers.find((l) => l.id === S.context.layer) || layers[0];
    const noSite = S.site.lat == null;
    p.innerHTML = `<div class="panel-inner">
      <div><h2>Phenology</h2><p class="intro">Every transition the fitted curves support, per season, with the drivers beside them.</p></div>
      <div class="group"><span class="label">Bring in context</span>
        ${noSite ? '<p class="note warn">Add latitude and longitude in Files to fetch weather and satellite data.</p>' : `<p class="hint mono">${fmt.n(S.site.lat, 4)}, ${fmt.n(S.site.lon, 4)}</p>`}
        <button class="btn ghost sm" id="w-go" ${noSite ? 'disabled' : ''}>${S.context.weather ? 'Weather loaded ✓' : 'Daily weather (ERA5 via Open-Meteo)'}</button>
        <div class="row2"><select class="select" id="modis-id" aria-label="Satellite product">${MODIS.map((m) => `<option value="${m.id}">${m.name}</option>`).join('')}</select>
          <button class="btn ghost sm" id="modis-go" ${noSite ? 'disabled' : ''}>Add satellite</button></div>
        <button class="btn ghost sm" id="file-go">${S.context.file ? `File: ${esc(S.context.file.name)}` : 'Flux tower or logger file'}</button>
        <p class="hint">AmeriFlux BASE, FLUXNET and Campbell TOA5 files are read in place; GPP and NEE columns are picked up automatically.</p>
      </div>
      ${S.context.weather ? `<label class="field"><span>Base temperature for degree days (°C)</span><input class="input mono" id="gdd-base" type="number" step="0.5" value="${gddBase}"></label>` : ''}
      <div class="group"><span class="label">Download</span>
        ${S.source === 'images' ? `<button class="btn ghost sm" id="dl-xlsx">${ICONS.download} Everything as Excel (.xlsx)</button>` : `<button class="btn ghost sm" id="dl-xlsx2">${ICONS.download} Results as Excel (.xlsx)</button>`}
        <div class="row2"><button class="btn ghost sm" id="dl-csv">Phenophases CSV</button><button class="btn ghost sm" id="dl-json">Project JSON</button></div>
        <div class="row2"><button class="btn ghost sm" id="dl-png">Chart PNG</button><button class="btn ghost sm" id="dl-svg">Chart SVG</button></div></div>
    </div>`;

    const guard = async (fn, btn) => {
      const label = btn?.textContent;
      if (btn) { btn.disabled = true; btn.textContent = 'Fetching…'; }
      try { await fn(); emit('rerender'); }
      catch (err) { toast(`Could not load: ${err.message}`, { error: true, ms: 6000 }); if (btn) { btn.disabled = false; btn.textContent = label; } }
    };
    p.querySelector('#w-go').onclick = (e) => guard(loadWeather, e.currentTarget);
    p.querySelector('#modis-go').onclick = (e) => guard(() => loadModis(p.querySelector('#modis-id').value), e.currentTarget);
    p.querySelector('#file-go').onclick = () => {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.csv,.dat,.txt';
      inp.onchange = () => guard(async () => {
        const f = inp.files[0];
        const tbl = parseTable(await f.text(), f.name);
        S.context.file = { name: f.name, ...tbl };
        S.context.layer = `f:${tbl.preferred || tbl.columns[0]}`;
      });
      inp.click();
    };
    p.querySelector('#gdd-base')?.addEventListener('change', (e) => { gddBase = +e.target.value || 0; emit('rerender'); });

    const phenoRows = () => list.map((ph) => ({
      season: ph.season, model: ph.model, edited: ph.edited ? 'yes' : '',
      ...Object.fromEntries(ROWS.map(([label, key]) => [label, fmt.iso(ph[key])])),
      SOS: fmt.iso(ph.sos), EOS: fmt.iso(ph.eos), 'SOS DOY': ph.sos ? +fmt.doy(ph.sos) : null, 'EOS DOY': ph.eos ? +fmt.doy(ph.eos) : null,
      'LOS (d)': ph.los, 'Peak value': ph.peakValue, Amplitude: ph.amplitude, 'Integrated greenness': ph.auc,
      'SOS 95% CI': ph.ci?.sos ? `${fmt.iso(ph.ci.sos[0])} – ${fmt.iso(ph.ci.sos[1])}` : '', 'EOS 95% CI': ph.ci?.eos ? `${fmt.iso(ph.ci.eos[0])} – ${fmt.iso(ph.ci.eos[1])}` : '',
      'GDD at SOS': ph.gddSos ?? null, 'GDD at POS': ph.gddPos ?? null, R2: ph.r2, RMSE: ph.rmse,
    }));
    const fitRows = () => a.seasons.flatMap((s, si) => Object.values(s.fits).map((f) => {
      const e = S.edits[`${si}|${f.id}`] || f;
      return { season: s.label, model: MODELS.find((m) => m.id === f.id).name, used: f.id === (s.chosen || s.best) ? 'yes' : '', edited: e.edited ? 'yes' : '', n: f.n, df: f.k, R2: e.r2, RMSE: e.rmse, AICc: f.aicc, BIC: f.bic, parameters: (e.params || []).map((v) => +v.toPrecision(6)).join('; ') };
    }));
    const curveRows = () => [['date', 'season', 'model', 'fitted'], ...a.seasons.flatMap((s, si) => { const f = activeFit(si); return f.gridX.map((t, k) => [fmt.iso(t), s.label, f.id, f.gridY[k]]); })];
    const extra = [{ name: 'Phenophases', rows: toRows(phenoRows()) }, { name: 'Model fits', rows: toRows(fitRows()) }, { name: 'Fitted curves', rows: curveRows() },
      { name: 'Daily series', rows: [['date', 'value', 'kept'], ...a.points.map((pt, i) => [fmt.iso(pt.t), pt.v, a.keep[i] ? 1 : 0])] }];
    const base = S.name.replace(/[^\w-]+/g, '_');
    p.querySelector('#dl-xlsx')?.addEventListener('click', () => exportWorkbook(extra));
    p.querySelector('#dl-xlsx2')?.addEventListener('click', () => download(workbook([...extra, { name: 'Settings', rows: [['Setting', 'Value'], ['Series', S.series.label], ['Season mode', S.options.seasonMode], ['Outlier screen', S.options.screen], ['Method', S.options.method], ['Threshold', S.options.threshold]] }]), `${base}_phenoai.xlsx`));
    p.querySelector('#dl-csv').onclick = () => download(toCSV(toRows(phenoRows())), `${base}_phenophases.csv`);
    p.querySelector('#dl-json').onclick = () => download(JSON.stringify({
      software: 'PhenoAI 2.0', created: new Date().toISOString(), name: S.name, site: S.site, source: S.source, camera: S.camera, hours: S.hours, exclude: S.exclude,
      rois: S.rois.map(({ id, name, kind, polygon, mask }) => ({ id, name, kind, polygon, mask })), follow: S.follow, calibrate: S.calibrate,
      series: { label: S.series.label, points: S.series.points.map((pt) => [fmt.iso(pt.t), pt.v]) }, options: S.options, phenophases: phenoRows(), fits: fitRows(),
    }, null, 1), `${base}_project.json`, 'application/json');
    const chartSvg = () => st.querySelector('#ph-chart svg');
    p.querySelector('#dl-svg').onclick = () => download(standaloneSVG(chartSvg(), { title: S.series.label }), `${base}_chart.svg`, 'image/svg+xml');
    p.querySelector('#dl-png').onclick = async () => download(await svgToPng(standaloneSVG(chartSvg(), { title: S.series.label }), 3), `${base}_chart.png`);

    let corr = null;
    let lp = null;
    if (layer) {
      lp = layerPoints(layer);
      corr = lp?.length ? correlate(fittedDaily(), lp) : null;
    }
    st.innerHTML = `<div class="stage-inner">
      <div class="card"><div class="card-head"><h3>Phenophases by season</h3><span class="small muted">${S.options.method === 'threshold' ? `SOS/EOS at ${Math.round(S.options.threshold * 100)}% of amplitude` : `SOS/EOS by ${S.options.method}`}</span></div>
        ${ribbon(list)}
        <div class="legend" style="margin:12px 0 16px"><span><i style="background:var(--dormant)"></i>dormant</span><span><i style="background:var(--greenup)"></i>green-up</span><span><i style="background:var(--peak)"></i>mature</span><span><i style="background:var(--senescence)"></i>senescence</span></div>
        ${sheet(list)}</div>
      <div class="card"><div class="card-head"><h3>${layer ? 'Greenness against its drivers' : 'Fitted seasons'}</h3>
        ${layers.length ? `<select class="select" id="layer" style="max-width:340px;min-height:36px" aria-label="Context variable">${layers.map((l) => `<option value="${l.id}" ${l.id === layer?.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>` : '<span class="small muted">Add weather, satellite or flux data on the left to compare.</span>'}</div>
        <div id="ph-chart"></div>
        ${corr ? `<p class="small" style="margin-top:10px">Pearson r with the fitted curve: <b class="mono">${fmt.n(corr.r0, 2)}</b> on ${corr.n0} days. Strongest at a ${corr.lag === 0 ? 'zero' : `${Math.abs(corr.lag)}-day`} lag${corr.lag ? ` (${corr.lag > 0 ? 'driver after greenness' : 'driver leads greenness'})` : ''}: <b class="mono">${fmt.n(corr.r, 2)}</b>.</p>` : ''}
      </div></div>`;
    st.querySelector('#layer')?.addEventListener('change', (e) => { S.context.layer = e.target.value; emit('rerender'); });
    const ch = new TimeChart(st.querySelector('#ph-chart'), { height: 380, yLabel: S.series.label.split(' · ').slice(-2, -1)[0] || 'Value', yFormat: (v) => v.toFixed(3) });
    const series = [
      { id: 'obs', label: 'Daily value', kind: 'dots', r: 2, color: '#8aa595', opacity: 0.8, points: a.points.filter((_, i) => a.keep[i]) },
      ...a.seasons.map((s, si) => { const f = activeFit(si); return { id: `f${si}`, label: s.label, kind: 'line', width: 2.4, color: MODEL_COLORS[f.id] || '#116b3d', points: f.gridX.map((t, k) => ({ t, v: f.gridY[k] })), primary: true }; }),
    ];
    if (layer && lp?.length) series.push({ id: 'ctx', label: layer.name, kind: layer.bars ? 'bars' : 'line', axis: 'y2', color: '#b8641c', width: 1.4, opacity: layer.bars ? 0.45 : 0.9, points: lp, maxGap: 20, snap: 10 });
    const markers = list.flatMap((ph) => [['SOS', ph.sos, '#2f8f4e'], ['POS', ph.peak, '#121413'], ['EOS', ph.eos, '#c0701f']].filter(([, t]) => t != null).map(([label, t, color]) => ({ t, label, color })));
    const t0 = a.points[0].t, t1 = a.points[a.points.length - 1].t;
    ch.update({ series, markers, xDomain: [t0, t1], y2Label: layer?.name, spans: a.seasons.map((s) => ({ t0: s.t0, t1: s.t1, label: s.label })) });
  },
};
