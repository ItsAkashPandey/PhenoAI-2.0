// Step 6, Phenology: every phenophase per season, drivers from free data services,
// lagged correlation, and every download.

import { S, emit, on, fmt, setStep, chartHeight } from './state.js';
import { MODELS } from '../engine/models.js';
import { parseTable } from '../engine/parsers.js';
import { MODIS, nearby } from '../connectors/sources.js';
import { TimeChart, readOut } from '../charts/timechart.js';
import fit, { ensureAnalysis, analysisCurrent, activeFit, shownSeason, seasonView, seasonSwitch, bindSeasonSwitch } from './fit.js';
import { allPhases, PHASES, methodText } from './phases.js';
import { SERVICES, addService, contextLayers, layerPoints, shownLayers, showLayer, hideLayer, roomForLayer, fetching } from './drivers.js';
import { exportWorkbook, exportCSV, exportProject, exportChart } from './exports.js';
import { toast, esc, I, shake } from '../shell.js';
import { busyHTML, startOrbs } from './orb.js';

let near = null; // { site, ...answer } of the last lookup

function sheet(list) {
  const ci = (p, k) => (p.ci?.[k] ? ` <span class="mono muted">±${((p.ci[k][1] - p.ci[k][0]) / 2).toFixed(1)} d</span>` : '');
  const cell = (t) => (t == null ? '<td class="muted">—</td>' : `<td>${fmt.date(t)} <span class="mono muted">DOY ${fmt.doy(t)}</span></td>`);
  return `<div class="tbl-wrap"><table class="tbl phases"><thead><tr><th>Phenophase</th>${list.map((p) => `<th>${esc(p.season)}</th>`).join('')}</tr></thead><tbody>
    <tr class="best"><td><b>Start of season</b>, ${methodText()}</td>${list.map((p) => `<td><b>${fmt.date(p.sos)}</b>${ci(p, 'sos')}</td>`).join('')}</tr>
    <tr class="best"><td><b>End of season</b>, ${methodText()}</td>${list.map((p) => `<td><b>${fmt.date(p.eos)}</b>${ci(p, 'eos')}</td>`).join('')}</tr>
    <tr><td>Length of season</td>${list.map((p) => `<td class="num">${p.los == null ? '—' : `${Math.round(p.los)} days`}</td>`).join('')}</tr>
    ${PHASES.map(([label, key, tag]) => `<tr><td>${label}${tag ? ' <span class="tag">curvature</span>' : ''}</td>${list.map((p) => cell(p[key])).join('')}</tr>`).join('')}
    <tr><td>Peak value</td>${list.map((p) => `<td class="num">${fmt.n(p.peakValue, 4)}</td>`).join('')}</tr>
    <tr><td>Amplitude</td>${list.map((p) => `<td class="num">${fmt.n(p.amplitude, 4)}</td>`).join('')}</tr>
    <tr><td>Area under curve, SOS to EOS</td>${list.map((p) => `<td class="num">${fmt.n(p.auc, 2)}</td>`).join('')}</tr>
    <tr><td>Fastest rise and fall per day</td>${list.map((p) => `<td class="num">${fmt.n(p.riseRate, 4)} and ${fmt.n(p.fallRate, 4)}</td>`).join('')}</tr>
    ${S.context.weather ? `<tr><td>Growing degree days at SOS and peak, base ${S.gddBase} °C</td>${list.map((p) => `<td class="num">${fmt.int(p.gddSos)} and ${fmt.int(p.gddPos)}</td>`).join('')}</tr>` : ''}
    <tr><td>Model</td>${list.map((p) => `<td>${MODELS.find((m) => m.id === p.model).name}${p.edited ? ', edited' : ''}</td>`).join('')}</tr>
    <tr><td>R² and RMSE</td>${list.map((p) => `<td class="num">${fmt.n(p.r2, 3)} and ${fmt.n(p.rmse, 4)}</td>`).join('')}</tr>
  </tbody></table></div>`;
}

function ribbon(list) {
  const seasons = S.analysis.seasons;
  return `<div class="ribbon">${list.map((p) => {
    const s = seasons[p.index];
    const span = s.t1 - s.t0;
    const pos = (t) => `${(((t - s.t0) / span) * 100).toFixed(2)}%`;
    const a = p.greenupOnset ?? p.up10, d = p.dormancy ?? p.down10;
    // a record that starts or ends inside the season is mature up to its own edge
    const { gridX } = activeFit(p.index);
    const b = p.maturity ?? p.up50 ?? gridX[0], c = p.senescenceOnset ?? p.down50 ?? gridX.at(-1);
    const seg = (t0, t1, color, label) => (t0 != null && t1 != null && t1 > t0 ? `<span style="left:${pos(t0)};width:${(((t1 - t0) / span) * 100).toFixed(2)}%;background:${color}" title="${label}: ${fmt.date(t0)} to ${fmt.date(t1)}"><em>${(t1 - t0) / span > 0.12 ? label : ''}</em></span>` : '');
    return `<div class="ribbon-row"><span><b>${esc(p.season)}</b></span><div class="ribbon-track" role="img" aria-label="${esc(p.season)}: green-up ${fmt.date(a)}, maturity ${fmt.date(b)}, senescence ${fmt.date(c)}, dormancy ${fmt.date(d)}">
      ${seg(s.t0, a, 'var(--dormant)', 'dormant')}${seg(a, b, 'var(--greenup)', 'green-up')}${seg(b, c, 'var(--peak)', 'mature')}${seg(c, d, 'var(--senescence)', 'senescence')}${seg(d, s.t1, 'var(--dormant)', 'dormant')}</div></div>`;
  }).join('')}</div>`;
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

/** Lines and points of one driver, for its panel under the chart. */
function driverPanel(layer) {
  const { color, bars, seen, points, corr } = layer;
  const clear = seen?.filter((p) => p.ok !== false), cloudy = seen?.filter((p) => p.ok === false);
  return {
    id: layer.id, label: `${layer.group}, ${layer.name}`, color,
    note: [cloudy?.length && 'hollow: cloudy, left out', corr?.r0 != null && `r = ${corr.r0.toFixed(2)}`].filter(Boolean).join(', '),
    series: bars ? [{ id: layer.id, kind: 'bars', color, points }] : [
      ...(cloudy?.length ? [{ id: `${layer.id}-out`, label: `${layer.name}, cloudy`, kind: 'dots', r: 3.2, hollow: true, edge: true, color: '#9aa19d', points: cloudy, snap: 2 }] : []),
      { id: layer.id, label: layer.name, kind: 'line', width: seen ? 3 : 2.2, color, points, maxGap: 48, snap: seen ? 5 : 2 },
      ...(clear ? [{ id: `${layer.id}-seen`, kind: 'dots', r: 4, ring: true, color, points: clear, tooltip: false }] : []),
    ],
  };
}

/** Season and drivers in one plot. Their units differ, so each is drawn between its own lowest and highest value. */
function oneGraph(view, shown) {
  const [t0, t1] = view.xDomain;
  const range = (points) => {
    const v = points.filter((p) => p.t >= t0 && p.t <= t1 && Number.isFinite(p.v)).map((p) => p.v);
    return v.length ? [Math.min(...v), Math.max(...v)] : [0, 1];
  };
  const scaled = (points, [lo, hi], read) => points.map((p) => ({ ...p, v: ((p.v - lo) / (hi - lo || 1)) * 100, own: read(p.v) }));
  const read = (p) => p.own;
  const three = (v) => v.toFixed(3);
  const season = range(view.series.filter((s) => s.id !== 'drop').flatMap((s) => s.points));
  const drivers = shown.map((l) => {
    const own = range(l.points);
    if (l.bars) own[0] = Math.min(0, own[0]);
    return { id: l.id, name: l.name, label: `${l.name}, ${readOut(own[0])} to ${readOut(own[1])}`, color: l.color, points: scaled(l.points, own, readOut), read, snap: l.seen ? 5 : 2,
      ...(l.bars ? { kind: 'bars', opacity: 0.35 } : { kind: 'line', width: l.seen ? 2.8 : 1.5, maxGap: 48 }) };
  });
  const own = view.series.filter((s) => s.id !== 'drop').map((s) => ({ ...s, points: scaled(s.points, season, three), read, name: s.label, ...(s.id === 'obs' ? { label: `${s.label}, ${three(season[0])} to ${three(season[1])}`, opacity: 0.45 } : {}) }));
  return {
    ...view, yDomain: [-4, 104],
    series: [...drivers.filter((s) => s.kind === 'bars'), ...own.slice(0, -1), ...drivers.filter((s) => s.kind === 'line'), own.at(-1)],
    markers: view.markers.map((m) => ({ ...m, v: ((m.v - season[0]) / (season[1] - season[0] || 1)) * 100 })),
  };
}

function correlationTable(shown) {
  const lag = (l) => (l === 0 ? 'the same day' : `${Math.abs(l)} days ${l > 0 ? 'later' : 'earlier'}`);
  return `<div class="tbl-wrap" style="margin-top:20px"><table class="tbl"><thead><tr><th>Driver</th><th class="num">r, same day</th><th class="num">Strongest r</th><th>With the driver taken</th></tr></thead><tbody>
    ${shown.map((l) => `<tr><td><span class="sw" style="background:${l.color}"></span>${esc(l.group)}, ${esc(l.name)}</td>${l.corr ? `<td class="num">${fmt.n(l.corr.r0, 2)}</td><td class="num">${fmt.n(l.corr.r, 2)}</td><td>${lag(l.corr.lag)}</td>` : '<td colspan="3" class="muted">Too few days in common</td>'}</tr>`).join('')}</tbody></table></div>`;
}

/** Buttons and progress of the data services, kept right while the panel stays open. */
function paintServices(host) {
  for (const s of SERVICES) {
    const btn = host.querySelector(`[data-svc="${s.id}"]`);
    if (!btn) continue;
    const job = fetching.get(s.id);
    const has = s.has();
    btn.disabled = !!job || (has && s.id !== 'file');
    btn.className = `btn sm ${has ? 'plain' : 'ghost'}`;
    btn.textContent = job ? 'Fetching' : has ? (s.id === 'file' ? 'Replace file' : 'Added') : s.id === 'file' ? 'Choose file' : 'Add';
    const bar = host.querySelector(`[data-bar="${s.id}"]`);
    if (!bar) continue;
    bar.hidden = !job;
    bar.classList.toggle('waiting', job != null && !job.progress);
    bar.firstElementChild.style.transform = job?.progress ? `scaleX(${job.progress})` : '';
  }
}
on('fetching', () => { const host = document.querySelector('.svc-list'); if (host) paintServices(host); });

function lagSVG({ corr, name, color }) {
  const W = 720, H = 200, pl = 48, pr = 16, pt = 20, pb = 32;
  const x = (l) => pl + ((l + 40) / 80) * (W - pl - pr);
  const y = (r) => pt + ((1 - r) / 2) * (H - pt - pb);
  const bw = (W - pl - pr) / 81 - 1.5;
  const bars = corr.lags.map((l) => `<rect x="${(x(l.lag) - bw / 2).toFixed(1)}" y="${Math.min(y(l.r), y(0)).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.abs(y(l.r) - y(0)).toFixed(1)}" fill="${l.lag === corr.lag ? color : '#c5cbc8'}"><title>${l.lag} days: r = ${l.r.toFixed(2)}</title></rect>`).join('');
  const ticks = [-40, -20, 0, 20, 40].map((l) => `<text x="${x(l)}" y="${H - 10}" text-anchor="middle" class="tc-tick">${l > 0 ? '+' : ''}${l} d</text>`).join('');
  const yt = [-1, -0.5, 0, 0.5, 1].map((r) => `<line x1="${pl}" x2="${W - pr}" y1="${y(r)}" y2="${y(r)}" stroke="rgb(15 18 17 / ${r === 0 ? 0.3 : 0.07})"/><text x="${pl - 8}" y="${y(r) + 4}" text-anchor="end" class="tc-tick">${r}</text>`).join('');
  return `<h3 class="sect-title" style="margin:16px 0 4px">${esc(name)}</h3>
    <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Lag correlation">${yt}${bars}${ticks}</svg>`;
}

export default {
  id: 'phenology',
  label: 'Phenology',
  locked: () => fit.locked() || (analysisCurrent() && !S.analysis.seasons.length ? 'No season was found in Fit' : null),
  status: () => {
    if (!S.analysis?.seasons?.length) return '';
    const f = activeFit(shownSeason());
    return f?.metrics?.sos ? `SOS ${fmt.short(f.metrics.sos)}` : '';
  },
  async render(ui) {
    if (!analysisCurrent()) {
      ui.stage.innerHTML = busyHTML('Fitting curves', '');
      startOrbs(ui.stage, 64);
      try { if (!await ensureAnalysis() || S.step !== 5) return; } catch (err) { toast(err.message, { error: true }); return; }
      if (!S.analysis.seasons.length) { setStep(4); return; }
      emit('rerender');
      return;
    }
    const list = allPhases();
    const layers = contextLayers();

    let ch = null;
    const downloadMain = () => exportWorkbook();

    ui.panel({
      step: 5, total: ui.total, title: 'Phenology',
      hint: `Start, peak and end of the season, beside weather and satellite data. SOS and EOS at ${methodText()}.`,
      tabs: [{ id: 'drivers', label: 'Drivers' }, { id: 'download', label: 'Download' }],
      back: ui.back,
      foot: `<button class="btn lg accent" type="button" id="dl-main" style="flex:1">${I.download}Download results</button>`,
      body: (tab, host) => {
        if (tab === 'download') {
          const files = [['phenophases', 'Phenophases'], ['series', 'Series and fitted curve'], ...(S.source === 'images' ? [['daily', 'Daily indices'], ['per-image', 'Per image']] : []), ...(layers.length ? [['drivers', 'Drivers']] : [])];
          host.innerHTML = `
            <div class="sect"><h2 class="sect-title">Everything in one workbook</h2><p>A summary, phenophases, the series with its fitted curve, model fits${S.source === 'images' ? ', daily and per-image values' : ''}${layers.length ? ', drivers' : ''}. Dates are real Excel dates.</p>
              <button class="btn accent block" id="dl-xlsx">${I.fileXls}Excel workbook</button></div>
            <div class="sect"><h2 class="sect-title">Single tables, CSV</h2><p>Short column names and ISO dates, for R or Python.</p>
              <div class="stack">${files.map(([id, label]) => `<button class="btn ghost" data-csv="${id}">${I.fileCsv}${label}</button>`).join('')}</div></div>
            <div class="sect"><h2 class="sect-title">Chart for a paper</h2><p>The chart on the right with title and legend on white, 3000 pixels wide.</p>
              <div class="row2"><button class="btn ghost" id="dl-png">PNG</button><button class="btn ghost" id="dl-svg">SVG</button></div></div>
            <div class="sect"><h2 class="sect-title">Settings and results</h2><p>Areas, options, series and dates in one JSON file, to document or repeat the analysis.</p>
              <button class="btn ghost" id="dl-json">${I.download}JSON</button></div>`;
          host.querySelector('#dl-xlsx').onclick = downloadMain;
          host.querySelectorAll('[data-csv]').forEach((b) => { b.onclick = () => exportCSV(b.dataset.csv); });
          host.querySelector('#dl-json').onclick = exportProject;
          for (const kind of ['png', 'svg']) host.querySelector(`#dl-${kind}`).onclick = () => exportChart(ch, kind).catch((err) => toast(err.message, { error: true }));
          return;
        }
        const noSite = S.site.lat == null;
        host.innerHTML = `
          ${noSite ? '<p class="note warn">No location yet. Add latitude and longitude in Load, Site.</p>' : ''}
          <div class="sect"><h2 class="sect-title">Add drivers</h2>
            <div class="svc-list">${SERVICES.map((s) => `<div class="svc"><div><b>${s.name}</b><small>${s.what}</small><small class="muted">${s.who}</small></div>
              <button class="btn sm ghost" type="button" data-svc="${s.id}"></button>
              ${s.id === 'modis' ? `<select class="select" id="modis-id" aria-label="MODIS product">${MODIS.map((m) => `<option value="${m.id}" ${m.id === S.modisPick ? 'selected' : ''}>${m.name}, ${m.long}</option>`).join('')}</select>` : ''}
              <div class="svc-bar" data-bar="${s.id}" hidden><i></i></div></div>`).join('')}</div></div>
          ${S.context.weather ? `<label class="field"><span class="sect-title">Base temperature for degree days</span><input class="input mono" id="gdd-base" type="number" step="0.5" value="${S.gddBase}"></label>` : ''}
          ${noSite ? '' : '<details class="more" id="near"><summary>Flux towers and phenocams nearby</summary><div><p class="hint">Looking up…</p></div></details>'}`;
        host.querySelectorAll('[data-svc]').forEach((b) => b.addEventListener('click', () => {
          if (b.dataset.svc === 'file') {
            const inp = document.createElement('input');
            inp.type = 'file'; inp.accept = '.csv,.dat,.txt';
            inp.onchange = async () => {
              try {
                const f = inp.files[0];
                const tbl = parseTable(await f.text(), f.name);
                S.context.file = { name: f.name, ...tbl };
                showLayer(`f:${tbl.preferred || tbl.columns[0]}`);
                emit('rerender');
              } catch (err) { toast(err.message, { error: true }); }
            };
            inp.click();
            return;
          }
          if (noSite) { shake(b); toast('Enter the site latitude and longitude in Load first.', { error: true }); return; }
          addService(b.dataset.svc);
        }));
        paintServices(host);
        host.querySelector('#modis-id').onchange = (e) => { S.modisPick = e.target.value; paintServices(host); };
        host.querySelector('#gdd-base')?.addEventListener('change', (e) => { S.gddBase = +e.target.value || 0; emit('rerender'); });
        host.querySelector('#near')?.addEventListener('toggle', (e) => {
          const box = e.target.lastElementChild;
          const site = `${S.site.lat},${S.site.lon}`;
          if (!e.target.open || box.dataset.site === site) return;
          box.dataset.site = site;
          (near?.site === site ? Promise.resolve(near) : nearby(S.site.lat, S.site.lon)).then((n) => {
            near = { ...n, site };
            const row = (x, kind) => `<li><a class="link" href="${kind === 'flux' ? esc(x.url) : `https://phenocam.nau.edu/webcam/sites/${esc(x.id)}/`}" target="_blank" rel="noopener">${esc(x.id)}</a> <span class="muted">${Math.round(x.km).toLocaleString('en')} km${kind === 'flux' && x.igbp ? `, ${esc(x.igbp)}` : ''}</span></li>`;
            const FAR = 1000;
            const rows = (all, kind) => all.filter((x) => x.km <= FAR).slice(0, 3).map((x) => row(x, kind)).join('') || `<li class="muted">None within ${FAR.toLocaleString('en')} km</li>`;
            box.innerHTML = `<div><p class="caption">AmeriFlux</p><ul class="near-list">${rows(n.flux, 'flux')}</ul></div>
              <div><p class="caption">PhenoCam Network</p><ul class="near-list">${rows(n.phenocam, 'cam')}</ul></div>
              <p class="hint">AmeriFlux data needs a free account. Download the BASE file there and add it with Flux or logger file.</p>`;
          }).catch(() => { delete box.dataset.site; box.innerHTML = '<p class="hint">Lookup failed. Close and open this again to retry.</p>'; });
        }, { capture: true });
      },
    });
    document.querySelector('#dl-main').onclick = downloadMain;

    const si = shownSeason();
    const view = seasonView(si);
    const curve = activeFit(si).gridX.map((t, k) => ({ t, v: activeFit(si).gridY[k] })).filter((p) => p.t >= view.xDomain[0] && p.t <= view.xDomain[1]);
    const shown = shownLayers().map((l) => { const points = layerPoints(l) || []; return { ...l, points, corr: correlate(curve, points) }; });
    const on = new Set(shown.map((l) => l.id));
    const spare = layers.filter((l) => !on.has(l.id));
    const one = shown.length > 0 && !!S.context.one;
    ui.stage.innerHTML = `<div class="stage-pad">
      <div class="sheet"><div class="sheet-top"><h2>${shown.length ? 'Greenness and its drivers' : 'Fitted season'}</h2>${seasonSwitch()}</div>
        ${layers.length ? `<div class="driver-bar">${shown.map((l) => `<span class="driver"><i style="background:${l.color}"></i>${esc(l.name)}<button type="button" data-hide="${esc(l.id)}" aria-label="Remove ${esc(l.name)}">${I.x}</button></span>`).join('')}
          ${spare.length && roomForLayer() ? `<select class="select" id="add-layer" aria-label="Add a driver to the chart"><option value="">${shown.length ? 'Add another driver' : 'Choose a driver'}</option>${[...new Set(spare.map((l) => l.group))].map((g) => `<optgroup label="${esc(g)}">${spare.filter((l) => l.group === g).map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')}</optgroup>`).join('')}</select>` : ''}</div>` : '<p class="hint" style="margin-bottom:12px">Add weather or satellite data on the left to compare up to three drivers with the season.</p>'}
        ${shown.length ? `<div class="chart-mode"><div class="seg" id="one" role="group" aria-label="Layout of the graphs"><button type="button" aria-pressed="${!one}" data-v="">Separate graphs</button><button type="button" aria-pressed="${one}" data-v="1">One graph</button></div>${one ? '<p class="hint">Each line runs from its own lowest to its highest value. Point at the graph for the real values.</p>' : ''}</div>` : ''}
        <div id="ph-chart"></div>
        ${shown.length ? correlationTable(shown) : ''}</div>
      <div class="sheet"><div class="sheet-top"><h2>Season calendar</h2><div class="legend"><span><i style="background:var(--dormant)"></i>dormant</span><span><i style="background:var(--greenup)"></i>green-up</span><span><i style="background:var(--peak)"></i>mature</span><span><i style="background:var(--senescence)"></i>senescence</span></div></div>
        ${ribbon(list)}
        <div class="stats" style="margin-top:24px">${list.map((p) => `<div class="stat"><span>${esc(p.season)}</span><b class="sm">${p.sos == null ? (p.eos == null ? 'No dates' : `Until ${fmt.short(p.eos)}`) : p.eos == null ? `From ${fmt.short(p.sos)}` : `${fmt.short(p.sos)} to ${fmt.short(p.eos)}`}</b><small>${p.los == null ? 'the record does not cover the whole season' : `${Math.round(p.los)} days, peak ${fmt.short(p.peak)}`}</small></div>`).join('')}</div></div></div>`;
    bindSeasonSwitch(ui.stage);
    ui.stage.querySelectorAll('[data-hide]').forEach((b) => { b.onclick = () => { hideLayer(b.dataset.hide); emit('rerender'); }; });
    ui.stage.querySelector('#add-layer')?.addEventListener('change', (e) => { showLayer(e.target.value); emit('rerender'); });
    ch = new TimeChart(ui.stage.querySelector('#ph-chart'), { height: shown.length && !one ? 340 : chartHeight(), ...(one ? { yLabel: 'Share of own range, %', yFormat: (v) => v.toFixed(0) } : { yLabel: S.series.short || S.series.column || 'Value', yFormat: (v) => v.toFixed(3) }) });
    ch.update(one ? oneGraph(view, shown) : { ...view, panels: shown.map(driverPanel) });
    ui.stage.querySelector('#one')?.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !!b.dataset.v === one) return;
      S.context.one = !!b.dataset.v;
      emit('edited');
      emit('rerender');
    });

    const lagged = shown.filter((l) => l.corr);
    ui.dock({
      main: 'Chart',
      tabs: [{ id: 'dates', label: 'All dates' }, ...(lagged.length ? [{ id: 'lag', label: 'Lag correlation' }] : [])],
      body: (t, host) => {
        host.innerHTML = t === 'dates' ? sheet(list) : `<p class="body-sm">Correlation of the fitted curve with each driver, shifted by up to 40 days. At a positive lag the driver comes later.</p>${lagged.map(lagSVG).join('')}`;
      },
    });
  },
};
