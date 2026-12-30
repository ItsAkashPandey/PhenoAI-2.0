// Step 6, Phenology: every phenophase per season, drivers from free data services,
// lagged correlation, and every download.

import { S, emit, on, fmt, setStep, MODEL_COLORS } from './state.js';
import { MODELS } from '../engine/models.js';
import { parseTable } from '../engine/parsers.js';
import { MODIS, nearby, elevation } from '../connectors/sources.js';
import { TimeChart } from '../charts/timechart.js';
import fit, { ensureAnalysis, analysisCurrent, activeFit, shownSeason } from './fit.js';
import { allPhases, PHASES, methodText } from './phases.js';
import { SERVICES, addService, contextLayers, layerPoints, fetching } from './drivers.js';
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

function fittedDaily() {
  return S.analysis.seasons.flatMap((_, i) => {
    const f = activeFit(i);
    return f ? f.gridX.map((t, k) => ({ t, v: f.gridY[k] })) : [];
  });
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
    const a = S.analysis;
    const list = allPhases();
    const layers = contextLayers();
    const layer = layers.find((l) => l.id === S.context.layer) || layers[0];

    let ch = null;
    const downloadMain = () => exportWorkbook();

    ui.panel({
      step: 5, total: ui.total, title: 'Phenology',
      hint: `Start, peak and end of each season, from the fitted curve. SOS and EOS use ${methodText()}.`,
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
          <div class="sect"><h2 class="sect-title">Site</h2>${noSite ? '<p class="note warn">No location yet. Add latitude and longitude in Load, Site.</p>' : `<p class="mono">${fmt.n(S.site.lat, 4)}, ${fmt.n(S.site.lon, 4)}<span id="elev"></span></p>`}</div>
          <div class="sect"><h2 class="sect-title">Add data from free services</h2>
            <div class="svc-list">${SERVICES.map((s) => `<div class="svc"><div><b>${s.name}</b><small>${s.what}</small><small class="muted">${s.who}</small></div>
              <button class="btn sm ghost" type="button" data-svc="${s.id}"></button>
              ${s.id === 'modis' ? `<select class="select" id="modis-id" aria-label="MODIS product">${MODIS.map((m) => `<option value="${m.id}" ${m.id === S.modisPick ? 'selected' : ''}>${m.name}, ${m.long}</option>`).join('')}</select>` : ''}
              <div class="svc-bar" data-bar="${s.id}" hidden><i></i></div></div>`).join('')}</div></div>
          ${S.context.weather ? `<label class="field"><span class="sect-title">Base temperature for degree days</span><input class="input mono" id="gdd-base" type="number" step="0.5" value="${S.gddBase}"></label>` : ''}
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
          if (noSite) { shake(b); toast('Enter the site latitude and longitude in Load first.', { error: true }); return; }
          addService(b.dataset.svc);
        }));
        paintServices(host);
        host.querySelector('#modis-id').onchange = (e) => { S.modisPick = e.target.value; paintServices(host); };
        host.querySelector('#gdd-base')?.addEventListener('change', (e) => { S.gddBase = +e.target.value || 0; emit('rerender'); });
        if (!noSite) {
          elevation(S.site.lat, S.site.lon).then((el) => { const n = host.querySelector('#elev'); if (n && el != null) n.textContent = `, ${Math.round(el)} m above sea level`; }).catch(() => {});
          const site = `${S.site.lat},${S.site.lon}`;
          (near?.site === site ? Promise.resolve(near) : nearby(S.site.lat, S.site.lon)).then((n) => {
            near = { ...n, site };
            const box = host.querySelector('#near');
            if (!box) return;
            const row = (x, kind) => `<li><a class="link" href="${kind === 'flux' ? esc(x.url) : `https://phenocam.nau.edu/webcam/sites/${esc(x.id)}/`}" target="_blank" rel="noopener">${esc(x.id)}</a> <span class="muted">${Math.round(x.km).toLocaleString('en')} km${kind === 'flux' && x.igbp ? `, ${esc(x.igbp)}` : ''}</span></li>`;
            const FAR = 1000;
            const rows = (all, kind) => { const l = all.filter((x) => x.km <= FAR).slice(0, 3); return l.map((x) => row(x, kind)).join('') || `<li class="muted">None within ${FAR.toLocaleString('en')} km</li>`; };
            box.innerHTML = `<h2 class="sect-title">Flux towers and phenocams near the site</h2>
              <p class="caption">AmeriFlux</p><ul class="near-list">${rows(n.flux, 'flux')}</ul>
              <p class="caption">PhenoCam Network</p><ul class="near-list">${rows(n.phenocam, 'cam')}</ul>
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
        <div class="stats" style="margin-top:24px">${list.map((p) => `<div class="stat"><span>${esc(p.season)}</span><b class="sm">${p.sos == null ? (p.eos == null ? 'No dates' : `Until ${fmt.short(p.eos)}`) : p.eos == null ? `From ${fmt.short(p.sos)}` : `${fmt.short(p.sos)} to ${fmt.short(p.eos)}`}</b><small>${p.los == null ? 'the record does not cover the whole season' : `${Math.round(p.los)} days, peak ${fmt.short(p.peak)}`}</small></div>`).join('')}</div></div>
      <div class="sheet"><div class="sheet-top"><h2>${layer ? 'Compare with drivers' : 'Fitted seasons'}</h2>
        ${layers.length ? `<select class="select" id="layer" style="max-width:360px;min-height:36px" aria-label="Driver">${[...new Set(layers.map((l) => l.group))].map((g) => `<optgroup label="${esc(g)}">${layers.filter((l) => l.group === g).map((l) => `<option value="${l.id}" ${l.id === layer?.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</optgroup>`).join('')}</select>` : '<span class="caption">Add weather, POWER, MODIS or flux data in Drivers.</span>'}</div>
        <div id="ph-chart"></div>
        ${corr ? `<p class="body-sm mono" style="margin-top:12px">Pearson r = ${fmt.n(corr.r0, 2)} on the same day (n = ${corr.n0}). Strongest at a ${corr.lag > 0 ? '+' : ''}${corr.lag} day lag: r = ${fmt.n(corr.r, 2)}.</p>` : ''}
      </div></div>`;
    ui.stage.querySelector('#layer')?.addEventListener('change', (e) => { S.context.layer = e.target.value; emit('rerender'); });
    ch = new TimeChart(ui.stage.querySelector('#ph-chart'), { height: 420, yLabel: S.series.short || 'Value', yFormat: (v) => v.toFixed(3) });
    const series = [
      { id: 'obs', label: S.source === 'images' && S.window > 1 ? `${S.window}-day value` : 'Daily value', kind: 'dots', r: 2.2, color: '#9fb5a6', opacity: 0.85, points: a.points.filter((_, i) => a.keep[i]) },
      ...a.seasons.map((s, si) => { const f = activeFit(si); return { id: `f${si}`, label: 'Fitted curve', kind: 'line', width: 3, color: MODEL_COLORS[f.id] || '#0f6b3a', points: f.gridX.map((t, k) => ({ t, v: f.gridY[k] })), primary: si === 0 }; }),
    ];
    if (layer && lp?.length) series.unshift({ id: 'ctx', label: layer.name, kind: layer.bars ? 'bars' : 'line', axis: 'y2', color: '#b4691f', width: 1.6, opacity: layer.bars ? 0.45 : 0.9, points: lp, dots: layer.sparse, maxGap: layer.sparse ? 40 : 10, snap: 10 });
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
