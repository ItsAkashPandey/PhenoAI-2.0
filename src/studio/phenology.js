// Step 6, Phenology: every phenophase per season, drivers from free data services,
// lagged correlation, and every download.

import { S, emit, fmt, MODEL_COLORS } from './state.js';
import { MODELS } from '../engine/models.js';
import { phenometrics } from '../engine/phenology.js';
import { parseTable, dailyColumn } from '../engine/parsers.js';
import { weather, WEATHER_VARS, gdd, modis, MODIS, power, POWER_VARS, nearby, elevation } from '../connectors/sources.js';
import { TimeChart } from '../charts/timechart.js';
import { ensureAnalysis, activeFit } from './fit.js';
import { exportWorkbook } from './extract.js';
import { workbook, toRows, toCSV, download } from '../lib/xlsx.js';
import { standaloneSVG, svgToPng } from '../lib/svgexport.js';
import { toast, esc, I, shake } from '../shell.js';
import { busyHTML, startOrbs } from './orb.js';

let gddBase = 5;
let near = null;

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
  ['10% of amplitude, rising', 'up10'],
  ['25% of amplitude, rising', 'up25'],
  ['50% of amplitude, rising', 'up50'],
  ['Fastest green-up', 'steepestRise'],
  ['Maturity', 'maturity', 'curvature'],
  ['Peak of season', 'peak'],
  ['Senescence onset', 'senescenceOnset', 'curvature'],
  ['Fastest senescence', 'steepestFall'],
  ['50% of amplitude, falling', 'down50'],
  ['25% of amplitude, falling', 'down25'],
  ['10% of amplitude, falling', 'down10'],
  ['Dormancy onset', 'dormancy', 'curvature'],
];

const methodText = () => (S.options.method === 'threshold' ? `${Math.round(S.options.threshold * 100)}% of amplitude` : S.options.method === 'derivative' ? 'fastest change' : 'curvature');

function sheet(list) {
  const ci = (p, k) => (p.ci?.[k] ? ` <span class="mono muted">±${((p.ci[k][1] - p.ci[k][0]) / 2).toFixed(1)} d</span>` : '');
  const cell = (t) => (t == null ? '<td class="muted">—</td>' : `<td>${fmt.date(t)} <span class="mono muted">DOY ${fmt.doy(t)}</span></td>`);
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Phenophase</th>${list.map((p) => `<th>${esc(p.season)}</th>`).join('')}</tr></thead><tbody>
    <tr class="best"><td><b>Start of season</b>, ${methodText()}</td>${list.map((p) => `<td><b>${fmt.date(p.sos)}</b>${ci(p, 'sos')}</td>`).join('')}</tr>
    <tr class="best"><td><b>End of season</b>, ${methodText()}</td>${list.map((p) => `<td><b>${fmt.date(p.eos)}</b>${ci(p, 'eos')}</td>`).join('')}</tr>
    <tr><td>Length of season</td>${list.map((p) => `<td class="num">${p.los == null ? '—' : `${Math.round(p.los)} days`}</td>`).join('')}</tr>
    ${ROWS.map(([label, key, tag]) => `<tr><td>${label}${tag ? ' <span class="tag">curvature</span>' : ''}</td>${list.map((p) => cell(p[key])).join('')}</tr>`).join('')}
    <tr><td>Peak value</td>${list.map((p) => `<td class="num">${fmt.n(p.peakValue, 4)}</td>`).join('')}</tr>
    <tr><td>Amplitude</td>${list.map((p) => `<td class="num">${fmt.n(p.amplitude, 4)}</td>`).join('')}</tr>
    <tr><td>Area under curve, SOS to EOS</td>${list.map((p) => `<td class="num">${fmt.n(p.auc, 2)}</td>`).join('')}</tr>
    <tr><td>Fastest rise and fall per day</td>${list.map((p) => `<td class="num">${fmt.n(p.riseRate, 4)} and ${fmt.n(p.fallRate, 4)}</td>`).join('')}</tr>
    ${S.context.weather ? `<tr><td>Growing degree days at SOS and peak, base ${gddBase} °C</td>${list.map((p) => `<td class="num">${fmt.int(p.gddSos)} and ${fmt.int(p.gddPos)}</td>`).join('')}</tr>` : ''}
    <tr><td>Model</td>${list.map((p) => `<td>${MODELS.find((m) => m.id === p.model).name}${p.edited ? ', edited' : ''}</td>`).join('')}</tr>
    <tr><td>R² and RMSE</td>${list.map((p) => `<td class="num">${fmt.n(p.r2, 3)} and ${fmt.n(p.rmse, 4)}</td>`).join('')}</tr>
  </tbody></table></div>`;
}

function ribbon(list) {
  const seasons = S.analysis.seasons;
  return `<div class="ribbon">${list.map((p, i) => {
    const s = seasons[i];
    const span = s.t1 - s.t0;
    const pos = (t) => `${(((t - s.t0) / span) * 100).toFixed(2)}%`;
    const a = p.greenupOnset ?? p.up10, b = p.maturity ?? p.up50, c = p.senescenceOnset ?? p.down50, d = p.dormancy ?? p.down10;
    const seg = (t0, t1, color, label) => (t0 != null && t1 != null && t1 > t0 ? `<span style="left:${pos(t0)};width:${(((t1 - t0) / span) * 100).toFixed(2)}%;background:${color}" title="${label}: ${fmt.date(t0)} to ${fmt.date(t1)}"><em>${(t1 - t0) / span > 0.12 ? label : ''}</em></span>` : '');
    return `<div class="ribbon-row"><span><b>${esc(p.season)}</b></span><div class="ribbon-track" role="img" aria-label="${esc(p.season)}: green-up ${fmt.date(a)}, maturity ${fmt.date(b)}, senescence ${fmt.date(c)}, dormancy ${fmt.date(d)}">
      ${seg(s.t0, a, 'var(--dormant)', 'dormant')}${seg(a, b, 'var(--greenup)', 'green-up')}${seg(b, c, 'var(--peak)', 'mature')}${seg(c, d, 'var(--senescence)', 'senescence')}${seg(d, s.t1, 'var(--dormant)', 'dormant')}</div></div>`;
  }).join('')}</div>`;
}

function contextLayers() {
  const out = [];
  if (S.context.weather) {
    for (const v of WEATHER_VARS) if (S.context.weather.series[v.id]?.some((p) => Number.isFinite(p.v))) out.push({ id: `w:${v.id}`, group: 'ERA5', name: `${v.name}, ${v.unit}`, points: S.context.weather.series[v.id], bars: v.bars });
    out.push({ id: 'w:gdd', group: 'ERA5', name: `Growing degree days, base ${gddBase} °C`, points: null });
  }
  if (S.context.power) for (const v of POWER_VARS) if (S.context.power.series[v.id]?.some((p) => Number.isFinite(p.v))) out.push({ id: `p:${v.id}`, group: 'NASA POWER', name: `${v.name}, ${v.unit}`, points: S.context.power.series[v.id], bars: v.bars });
  for (const [id, pts] of Object.entries(S.context.modis)) { const m = MODIS.find((x) => x.id === id); out.push({ id: `m:${id}`, group: 'MODIS', name: `${m.name}${m.unit ? `, ${m.unit}` : ''}`, points: pts }); }
  if (S.context.file) for (const c of S.context.file.columns.slice(0, 60)) out.push({ id: `f:${c}`, group: S.context.file.name, name: c, points: null, col: c });
  return out;
}

function layerPoints(layer) {
  if (layer.id === 'w:gdd') {
    const w = S.context.weather.series;
    return S.analysis.seasons.flatMap((s) => gdd(w.temperature_2m_min, w.temperature_2m_max, gddBase, s.t0).filter((p) => p.t <= s.t1));
  }
  if (layer.col) return dailyColumn(S.context.file, layer.col);
  return layer.points;
}

function correlate(a, b) {
  const map = new Map(b.map((p) => [Math.round(p.t), p.v]));
  let best = null;
  const lags = [];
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
    lags.push({ lag, r, n: xs.length });
    if (lag === 0) best = { ...(best || {}), r0: r, n0: xs.length };
    if (!best?.r || Math.abs(r) > Math.abs(best.r)) best = { ...(best || {}), r, lag, n: xs.length };
  }
  return best ? { ...best, lags } : null;
}

function fittedDaily() {
  return S.analysis.seasons.flatMap((_, i) => {
    const f = activeFit(i);
    return f ? f.gridX.map((t, k) => ({ t, v: f.gridY[k] })) : [];
  });
}

const span = (pad = 30) => {
  const pts = S.analysis.points;
  return [fmt.iso(pts[0].t - pad), fmt.iso(pts[pts.length - 1].t + 5)];
};

const SERVICES = [
  { id: 'era5', name: 'ERA5 weather', what: 'Daily temperature, rain, radiation, VPD, reference ET and soil moisture.', who: 'Open-Meteo archive API', has: () => !!S.context.weather },
  { id: 'power', name: 'NASA POWER', what: 'Daily PAR, solar radiation, humidity and root-zone soil wetness.', who: 'NASA Langley POWER API', has: () => !!S.context.power },
  { id: 'modis', name: 'MODIS', what: 'NDVI, EVI, GPP, LAI, FPAR, land surface temperature and ET over the site pixel.', who: 'ORNL DAAC subset service', has: () => Object.keys(S.context.modis).length > 0 },
  { id: 'file', name: 'Flux or logger file', what: 'AmeriFlux, FLUXNET or Campbell TOA5 half-hourly data from your disk.', who: 'Read in the browser', has: () => !!S.context.file },
];

async function addService(id, btn) {
  if (S.site.lat == null) { shake(btn); toast('Enter the site latitude and longitude in Load first.', { error: true }); return; }
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Fetching';
  try {
    const [a, b] = span();
    if (id === 'era5') { S.context.weather = await weather(S.site.lat, S.site.lon, a, b); S.context.layer = 'w:temperature_2m_mean'; }
    if (id === 'power') { S.context.power = await power(S.site.lat, S.site.lon, a, b); S.context.layer = 'p:ALLSKY_SFC_PAR_TOT'; }
    if (id === 'modis') {
      const pid = document.querySelector('#modis-id').value;
      S.context.modis[pid] = await modis(pid, S.site.lat, S.site.lon, fmt.iso(S.analysis.points[0].t - 20), b, (pr) => { btn.textContent = `${Math.round(pr * 100)}%`; });
      S.context.layer = `m:${pid}`;
    }
    toast('Added. Pick it under Compare with drivers.');
    emit('rerender');
  } catch (err) {
    toast(`Not added. ${err.message}`, { error: true, ms: 6000 });
    btn.disabled = false;
    btn.innerHTML = label;
  }
}

function lagSVG(corr, name) {
  const W = 720, H = 200, pl = 48, pr = 16, pt = 20, pb = 32;
  const x = (l) => pl + ((l + 40) / 80) * (W - pl - pr);
  const y = (r) => pt + ((1 - r) / 2) * (H - pt - pb);
  const bw = (W - pl - pr) / 81 - 1.5;
  const bars = corr.lags.map((l) => `<rect x="${(x(l.lag) - bw / 2).toFixed(1)}" y="${Math.min(y(l.r), y(0)).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.abs(y(l.r) - y(0)).toFixed(1)}" fill="${l.lag === corr.lag ? '#0f6b3a' : '#b9c7be'}"><title>${l.lag} days: r = ${l.r.toFixed(2)}</title></rect>`).join('');
  const ticks = [-40, -20, 0, 20, 40].map((l) => `<text x="${x(l)}" y="${H - 10}" text-anchor="middle" class="tc-tick">${l > 0 ? '+' : ''}${l} d</text>`).join('');
  const yt = [-1, -0.5, 0, 0.5, 1].map((r) => `<line x1="${pl}" x2="${W - pr}" y1="${y(r)}" y2="${y(r)}" stroke="rgb(15 18 17 / ${r === 0 ? 0.3 : 0.07})"/><text x="${pl - 8}" y="${y(r) + 4}" text-anchor="end" class="tc-tick">${r}</text>`).join('');
  return `<p class="body-sm" style="margin-bottom:8px">Correlation of the fitted curve with ${esc(name)}, with the driver shifted by up to 40 days. Positive lag: the driver comes later.</p>
    <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Lag correlation">${yt}${bars}${ticks}</svg>`;
}

export default {
  id: 'phenology',
  label: 'Phenology',
  locked: () => (S.analysis?.seasons?.length ? null : 'Fit curves first'),
  status: () => {
    if (!S.analysis?.seasons?.length) return '';
    const f = activeFit(0);
    return f?.metrics?.sos ? `SOS ${fmt.short(f.metrics.sos)}` : '';
  },
  async render(ui) {
    if (!S.analysis) {
      ui.stage.innerHTML = busyHTML('Fitting curves', '');
      startOrbs(ui.stage, 64);
      await ensureAnalysis();
      if (S.step !== 5) return;
    }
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
    const base = S.name.replace(/[^\w-]+/g, '_');

    const phenoRows = () => list.map((ph) => ({
      season: ph.season, model: ph.model, edited: ph.edited ? 'yes' : '',
      SOS: fmt.iso(ph.sos), EOS: fmt.iso(ph.eos), 'SOS DOY': ph.sos ? +fmt.doy(ph.sos) : null, 'EOS DOY': ph.eos ? +fmt.doy(ph.eos) : null,
      'LOS (d)': ph.los, ...Object.fromEntries(ROWS.map(([label, key]) => [label, fmt.iso(ph[key])])),
      'Peak value': ph.peakValue, Amplitude: ph.amplitude, 'Integrated greenness': ph.auc,
      'SOS 95% CI': ph.ci?.sos ? `${fmt.iso(ph.ci.sos[0])} to ${fmt.iso(ph.ci.sos[1])}` : '', 'EOS 95% CI': ph.ci?.eos ? `${fmt.iso(ph.ci.eos[0])} to ${fmt.iso(ph.ci.eos[1])}` : '',
      'GDD at SOS': ph.gddSos ?? null, 'GDD at POS': ph.gddPos ?? null, R2: ph.r2, RMSE: ph.rmse,
    }));
    const fitRows = () => a.seasons.flatMap((s, si) => Object.values(s.fits).map((f) => {
      const e = S.edits[`${si}|${f.id}`] || f;
      return { season: s.label, model: MODELS.find((m) => m.id === f.id).name, used: f.id === (s.chosen || s.best) ? 'yes' : '', edited: e.edited ? 'yes' : '', n: f.n, df: f.k, R2: e.r2, RMSE: e.rmse, AICc: f.aicc, BIC: f.bic, parameters: (e.params || []).map((v) => +v.toPrecision(6)).join('; ') };
    }));
    const curveRows = () => [['date', 'season', 'model', 'fitted'], ...a.seasons.flatMap((s, si) => { const f = activeFit(si); return f.gridX.map((t, k) => [fmt.iso(t), s.label, f.id, f.gridY[k]]); })];
    const driverRows = () => {
      const cols = layers.filter((l) => l.id !== 'w:gdd');
      if (!cols.length) return null;
      const days = new Map();
      for (const l of cols) for (const p of layerPoints(l) || []) { const d = Math.round(p.t); if (!days.has(d)) days.set(d, {}); days.get(d)[`${l.group}: ${l.name}`] = p.v; }
      return toRows([...days.entries()].sort((x, y) => x[0] - y[0]).map(([d, v]) => ({ date: fmt.iso(d), ...v })));
    };
    const sheets = () => {
      const extra = [{ name: 'Phenophases', rows: toRows(phenoRows()) }, { name: 'Model fits', rows: toRows(fitRows()) }, { name: 'Fitted curves', rows: curveRows() },
        { name: 'Daily series', rows: [['date', 'value', 'kept'], ...a.points.map((pt, i) => [fmt.iso(pt.t), pt.v, a.keep[i] ? 1 : 0])] }];
      const dr = driverRows();
      if (dr) extra.push({ name: 'Drivers', rows: dr });
      return extra;
    };
    const downloadMain = () => (S.source === 'images' ? exportWorkbook(sheets()) : download(workbook([...sheets(), { name: 'Settings', rows: [['Setting', 'Value'], ['Series', S.series.label], ['Season mode', S.options.seasonMode], ['Outlier screen', S.options.screen], ['Method', S.options.method], ['Threshold', S.options.threshold]] }]), `${base}_phenoai.xlsx`));

    ui.panel({
      step: 5, total: ui.total, title: 'Phenology',
      hint: `Start, peak and end of each season, from the fitted curve. SOS and EOS use ${methodText()}.`,
      tabs: [{ id: 'drivers', label: 'Drivers' }, { id: 'download', label: 'Download' }],
      back: ui.back,
      foot: `<button class="btn lg accent" type="button" id="dl-main" style="flex:1">${I.download}Download results</button>`,
      body: (tab, host) => {
        if (tab === 'download') {
          host.innerHTML = `
            <div class="sect"><h2 class="sect-title">Everything in one workbook</h2><p>Phenophases, model fits, fitted curves, the daily series${S.source === 'images' ? ', per-image values' : ''}, drivers and settings.</p>
              <button class="btn accent block" id="dl-xlsx">${I.fileXls}Excel workbook</button></div>
            <div class="sect"><h2 class="sect-title">Single files</h2>
              <div class="stack"><button class="btn ghost" id="dl-csv">${I.fileCsv}Phenophases, CSV</button><button class="btn ghost" id="dl-json">${I.download}Project, JSON</button></div></div>
            <div class="sect"><h2 class="sect-title">Chart for a paper</h2><p>The chart on the right with its title, white background.</p>
              <div class="row2"><button class="btn ghost" id="dl-png">PNG, 3×</button><button class="btn ghost" id="dl-svg">SVG</button></div></div>`;
          host.querySelector('#dl-xlsx').onclick = downloadMain;
          host.querySelector('#dl-csv').onclick = () => download(toCSV(toRows(phenoRows())), `${base}_phenophases.csv`);
          host.querySelector('#dl-json').onclick = () => download(JSON.stringify({
            software: 'PhenoAI 2.0', created: new Date().toISOString(), name: S.name, site: S.site, source: S.source, camera: S.camera, hours: S.hours, exclude: S.exclude,
            rois: S.rois.map(({ id, name, kind, polygon, mask }) => ({ id, name, kind, polygon, mask })), follow: S.follow, calibrate: S.calibrate,
            series: { label: S.series.label, points: S.series.points.map((pt) => [fmt.iso(pt.t), pt.v]) }, options: S.options, phenophases: phenoRows(), fits: fitRows(),
          }, null, 1), `${base}_project.json`, 'application/json');
          const chartSvg = () => ui.stage.querySelector('#ph-chart svg');
          host.querySelector('#dl-svg').onclick = () => download(standaloneSVG(chartSvg(), { title: S.series.label }), `${base}_chart.svg`, 'image/svg+xml');
          host.querySelector('#dl-png').onclick = async () => download(await svgToPng(standaloneSVG(chartSvg(), { title: S.series.label }), 3), `${base}_chart.png`);
          return;
        }
        const noSite = S.site.lat == null;
        host.innerHTML = `
          <div class="sect"><h2 class="sect-title">Site</h2>${noSite ? '<p class="note warn">No location yet. Add latitude and longitude in Load, Site.</p>' : `<p class="mono">${fmt.n(S.site.lat, 4)}, ${fmt.n(S.site.lon, 4)}<span id="elev"></span></p>`}</div>
          <div class="sect"><h2 class="sect-title">Add data from free services</h2>
            <div class="svc-list">${SERVICES.map((s) => `<div class="svc"><div><b>${s.name}</b><small>${s.what}</small><small class="muted">${s.who}</small></div>
              ${s.id === 'modis' ? `<select class="select" id="modis-id" aria-label="MODIS product">${MODIS.map((m) => `<option value="${m.id}">${m.name}, ${m.long}</option>`).join('')}</select>` : ''}
              <button class="btn sm ${s.has() && s.id !== 'modis' ? 'plain' : 'ghost'}" data-svc="${s.id}" ${s.has() && s.id !== 'modis' && s.id !== 'file' ? 'disabled' : ''}>${s.has() && s.id !== 'modis' ? (s.id === 'file' ? 'Replace file' : 'Added') : s.id === 'file' ? 'Choose file' : 'Add'}</button></div>`).join('')}</div></div>
          ${S.context.weather ? `<label class="field"><span class="sect-title">Base temperature for degree days</span><input class="input mono" id="gdd-base" type="number" step="0.5" value="${gddBase}"></label>` : ''}
          <div class="sect" id="near"><h2 class="sect-title">Flux towers and phenocams near the site</h2><p class="hint">${noSite ? 'Needs a site location.' : 'Looking up…'}</p></div>`;
        host.querySelectorAll('[data-svc]').forEach((b) => b.addEventListener('click', () => {
          if (b.dataset.svc === 'file') {
            const inp = document.createElement('input');
            inp.type = 'file'; inp.accept = '.csv,.dat,.txt';
            inp.onchange = async () => {
              try {
                const f = inp.files[0];
                const tbl = parseTable(await f.text(), f.name);
                S.context.file = { name: f.name, ...tbl };
                S.context.layer = `f:${tbl.preferred || tbl.columns[0]}`;
                emit('rerender');
              } catch (err) { toast(err.message, { error: true }); }
            };
            inp.click();
            return;
          }
          addService(b.dataset.svc, b);
        }));
        host.querySelector('#gdd-base')?.addEventListener('change', (e) => { gddBase = +e.target.value || 0; emit('rerender'); });
        if (!noSite) {
          elevation(S.site.lat, S.site.lon).then((el) => { const n = host.querySelector('#elev'); if (n && el != null) n.textContent = `, ${Math.round(el)} m above sea level`; }).catch(() => {});
          (near ? Promise.resolve(near) : nearby(S.site.lat, S.site.lon)).then((n) => {
            near = n;
            const box = host.querySelector('#near');
            if (!box) return;
            const row = (x, kind) => `<li><a class="link" href="${kind === 'flux' ? esc(x.url) : `https://phenocam.nau.edu/webcam/sites/${esc(x.id)}/`}" target="_blank" rel="noopener">${esc(x.id)}</a> <span class="muted">${Math.round(x.km).toLocaleString('en')} km${kind === 'flux' && x.igbp ? `, ${esc(x.igbp)}` : ''}</span></li>`;
            box.innerHTML = `<h2 class="sect-title">Flux towers and phenocams near the site</h2>
              <p class="caption">AmeriFlux</p><ul class="near-list">${n.flux.slice(0, 3).map((x) => row(x, 'flux')).join('') || '<li class="muted">None listed</li>'}</ul>
              <p class="caption">PhenoCam Network</p><ul class="near-list">${n.phenocam.slice(0, 3).map((x) => row(x, 'cam')).join('') || '<li class="muted">None listed</li>'}</ul>
              <p class="hint">AmeriFlux data needs a free account. Download the BASE file there and add it with Flux or logger file.</p>`;
          }).catch(() => { const box = host.querySelector('#near'); if (box) box.querySelector('.hint').textContent = 'Lookup failed. Try again later.'; });
        }
      },
    });
    document.querySelector('#dl-main').onclick = downloadMain;

    let corr = null;
    let lp = null;
    if (layer) {
      lp = layerPoints(layer);
      corr = lp?.length ? correlate(fittedDaily(), lp) : null;
    }
    ui.stage.innerHTML = `<div class="stage-pad">
      <div class="sheet"><div class="sheet-top"><h2>Season calendar</h2><div class="legend"><span><i style="background:var(--dormant)"></i>dormant</span><span><i style="background:var(--greenup)"></i>green-up</span><span><i style="background:var(--peak)"></i>mature</span><span><i style="background:var(--senescence)"></i>senescence</span></div></div>
        ${ribbon(list)}
        <div class="stats" style="margin-top:24px">${list.map((p) => `<div class="stat"><span>${esc(p.season)}</span><b class="sm">${fmt.short(p.sos)} to ${fmt.short(p.eos)}</b><small>${p.los == null ? '' : `${Math.round(p.los)} days, peak ${fmt.short(p.peak)}`}</small></div>`).join('')}</div></div>
      <div class="sheet"><div class="sheet-top"><h2>${layer ? 'Compare with drivers' : 'Fitted seasons'}</h2>
        ${layers.length ? `<select class="select" id="layer" style="max-width:360px;min-height:36px" aria-label="Driver">${[...new Set(layers.map((l) => l.group))].map((g) => `<optgroup label="${esc(g)}">${layers.filter((l) => l.group === g).map((l) => `<option value="${l.id}" ${l.id === layer?.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</optgroup>`).join('')}</select>` : '<span class="caption">Add weather, POWER, MODIS or flux data in Drivers.</span>'}</div>
        <div id="ph-chart"></div>
        ${corr ? `<p class="body-sm mono" style="margin-top:12px">Pearson r = ${fmt.n(corr.r0, 2)} on the same day (n = ${corr.n0}). Strongest at a ${corr.lag > 0 ? '+' : ''}${corr.lag} day lag: r = ${fmt.n(corr.r, 2)}.</p>` : ''}
      </div></div>`;
    ui.stage.querySelector('#layer')?.addEventListener('change', (e) => { S.context.layer = e.target.value; emit('rerender'); });
    const ch = new TimeChart(ui.stage.querySelector('#ph-chart'), { height: 420, yLabel: S.series.short || 'Value', yFormat: (v) => v.toFixed(3) });
    const series = [
      { id: 'obs', label: 'Daily value', kind: 'dots', r: 2.2, color: '#9fb5a6', opacity: 0.85, points: a.points.filter((_, i) => a.keep[i]) },
      ...a.seasons.map((s, si) => { const f = activeFit(si); return { id: `f${si}`, label: 'Fitted curve', kind: 'line', width: 3, color: MODEL_COLORS[f.id] || '#0f6b3a', points: f.gridX.map((t, k) => ({ t, v: f.gridY[k] })), primary: si === 0 }; }),
    ];
    if (layer && lp?.length) series.push({ id: 'ctx', label: layer.name, kind: layer.bars ? 'bars' : 'line', axis: 'y2', color: '#b4691f', width: 1.6, opacity: layer.bars ? 0.45 : 0.9, points: lp, maxGap: 20, snap: 10 });
    const markers = list.flatMap((ph) => [['SOS', ph.sos, '#15803d'], ['POS', ph.peak, '#0f1211'], ['EOS', ph.eos, '#c2621a']].filter(([, t]) => t != null).map(([label, t, color]) => ({ t, label, color })));
    const t0 = a.points[0].t, t1 = a.points[a.points.length - 1].t;
    ch.update({ series, markers, xDomain: [t0, t1], y2Label: layer?.name, spans: a.seasons.map((s) => ({ t0: s.t0, t1: s.t1, label: s.label })) });

    ui.dock({
      main: 'Chart',
      tabs: [{ id: 'dates', label: 'All phenophases' }, ...(corr ? [{ id: 'lag', label: 'Lag correlation' }] : [])],
      body: (t, host) => {
        if (t === 'dates') { host.innerHTML = sheet(list); return; }
        host.innerHTML = lagSVG(corr, layer.name);
      },
    });
  },
};
