// Step 5 — fit: seasons, outlier screen, competing curve models, and hand-tuned parameters.

import { S, emit, runAnalysis, fmt, setStep, MODEL_COLORS } from './state.js';
import { MODELS, PARAMETRIC, evaluate, fitModel } from '../engine/models.js';
import { phenometrics } from '../engine/phenology.js';
import { shiftMetrics } from '../engine/analyze.js';
import { inSeason } from '../engine/series.js';
import { TimeChart } from '../charts/timechart.js';
import { seriesFromTable } from './extract.js';
import { toast, esc } from '../shell.js';

let focus = 0;
let showAll = false;
let chart = null;
let running = false;

const MARK = { sos: ['SOS', '#2f8f4e'], pos: ['POS', '#121413'], eos: ['EOS', '#c0701f'] };

function optionsKey() {
  return JSON.stringify([S.series?.label, S.series?.points.length, S.options]);
}

export async function ensureAnalysis(force = false) {
  if (S.source === 'images' && (!S.series || S.series.kind !== 'images' || S.dirty.analyze)) seriesFromTable();
  if (!S.series?.points.length) return null;
  const key = optionsKey();
  if (!force && S.analysis && S.analysis._key === key) return S.analysis;
  running = true;
  const bar = document.querySelector('#fit-progress i');
  const res = await runAnalysis(S.series.points.map(({ t, v }) => ({ t, v })), S.options, (pr) => { if (bar) bar.style.width = `${pr * 100}%`; });
  running = false;
  res._key = key;
  S.analysis = res;
  S.edits = {};
  S.dirty.analyze = false;
  focus = Math.min(focus, Math.max(0, res.seasons.length - 1));
  return res;
}

/** The fit actually used for a season: the chosen model, with any hand edits applied. */
export function activeFit(si) {
  const s = S.analysis?.seasons[si];
  if (!s) return null;
  const id = s.chosen || s.best;
  const edit = S.edits[`${si}|${id}`];
  return edit || s.fits[id];
}

function seasonXY(si) {
  const a = S.analysis;
  const s = a.seasons[si];
  const pts = inSeason(a.points.filter((_, i) => a.keep[i]), s);
  return { x: pts.map((p) => p.t - s.t0), y: pts.map((p) => p.v), s };
}

function applyEdit(si, id, params) {
  const { x, y, s } = seasonXY(si);
  const e = evaluate(id, params, x, y);
  const metrics = shiftMetrics(phenometrics(e.gridX, e.gridY, S.options), s.t0);
  S.edits[`${si}|${id}`] = { ...s.fits[id], ...e, gridX: e.gridX.map((d) => d + s.t0), metrics, edited: true };
}

function drawChart(host) {
  const a = S.analysis;
  const kept = a.points.filter((_, i) => a.keep[i]);
  const dropped = a.points.filter((_, i) => !a.keep[i]);
  const series = [
    { id: 'obs', label: 'Daily value', kind: 'dots', r: 2.4, color: '#6f8f7b', opacity: 0.85, points: kept, primary: true },
    { id: 'drop', label: 'Screened out', kind: 'dots', r: 2.8, hollow: true, color: '#c2412d', points: dropped },
  ];
  const markers = [];
  a.seasons.forEach((s, si) => {
    const f = activeFit(si);
    if (!f) return;
    if (showAll && si === focus) {
      for (const [id, g] of Object.entries(s.fits)) {
        if (id === (s.chosen || s.best)) continue;
        series.push({ id: `${si}-${id}`, label: MODELS.find((m) => m.id === id).name, kind: 'line', width: 1.3, dash: '4 3', color: MODEL_COLORS[id], opacity: 0.9, points: g.gridX.map((t, k) => ({ t, v: g.gridY[k] })) });
      }
    }
    const id = s.chosen || s.best;
    series.push({ id: `${si}-fit`, label: `${MODELS.find((m) => m.id === id).name}${f.edited ? ' (edited)' : ''}`, kind: 'line', width: si === focus ? 2.6 : 1.8, color: MODEL_COLORS[id], opacity: si === focus ? 1 : 0.55, points: f.gridX.map((t, k) => ({ t, v: f.gridY[k] })) });
    if (si === focus && f.metrics) {
      for (const [k, [label, color]] of Object.entries(MARK)) {
        const t = f.metrics[k];
        if (t == null) continue;
        const gi = f.gridX.findIndex((g) => g >= t);
        markers.push({ t, label, color, v: f.gridY[Math.max(0, gi)], ci: !f.edited && s.ci?.[k] });
      }
    }
  });
  if (!chart || chart.host !== host) chart = new TimeChart(host, { height: 380, yLabel: S.series.index ? S.series.label.split(' · ')[1] : 'Value', yFormat: (v) => v.toFixed(3) });
  chart.update({ series, markers, spans: a.seasons.map((s, si) => ({ t0: s.t0, t1: s.t1, label: s.label, active: si === focus })) });
}

function compareTable(si) {
  const s = S.analysis.seasons[si];
  const fits = Object.values(s.fits).sort((a, b) => a.aicc - b.aicc);
  const bestAicc = fits[0]?.aicc ?? 0;
  const chosen = s.chosen || s.best;
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Use</th><th>Model</th><th class="num">R²</th><th class="num">RMSE</th><th class="num">ΔAICc</th><th class="num">df</th><th>SOS</th><th>POS</th><th>EOS</th></tr></thead><tbody>
    ${fits.map((f) => {
      const m = MODELS.find((x) => x.id === f.id);
      const shown = S.edits[`${si}|${f.id}`] || f;
      return `<tr class="${f.id === chosen ? 'best' : ''}"><td><input type="radio" name="use" value="${f.id}" ${f.id === chosen ? 'checked' : ''} aria-label="Use ${m.name}"></td>
        <td><span style="display:inline-block;width:10px;height:3px;border-radius:2px;background:${MODEL_COLORS[f.id]};margin-right:8px;vertical-align:middle"></span>${m.name}${shown.edited ? ' <span class="tag">edited</span>' : ''}</td>
        <td class="num">${fmt.n(shown.r2, 3)}</td><td class="num">${fmt.n(shown.rmse, 4)}</td><td class="num">${fmt.n(f.aicc - bestAicc, 1)}</td><td class="num">${fmt.n(f.k, 1)}</td>
        <td>${fmt.short(shown.metrics?.sos)}</td><td>${fmt.short(shown.metrics?.pos)}</td><td>${fmt.short(shown.metrics?.eos)}</td></tr>`;
    }).join('')}</tbody></table></div>
    <p class="hint" style="margin-top:8px">ΔAICc compares models on the same data; under 2 means the data cannot tell them apart. Pick the simplest curve that tells your season’s story.</p>`;
}

function paramEditor(si) {
  const s = S.analysis.seasons[si];
  const id = s.chosen || s.best;
  const spec = PARAMETRIC[id];
  if (!spec) return `<p class="hint">${MODELS.find((m) => m.id === id).name} has no fixed parameters to move. Choose a logistic or Gaussian model to tune it by hand.</p>`;
  const f = activeFit(si);
  return `<div class="group" id="params">${spec.names.map((n, k) => {
    const lo = s.fits[id].lower[k], hi = s.fits[id].upper[k];
    const v = f.params[k];
    const step = (hi - lo) / 400;
    return `<div class="slider-row"><label for="pr${k}">${n}${spec.units[k] ? ` <span class="muted">${spec.units[k]}</span>` : ''}</label>
      <input class="range" type="range" id="pr${k}" data-k="${k}" min="${lo}" max="${hi}" step="${step}" value="${v}">
      <input type="number" data-n="${k}" step="${step}" value="${+v.toPrecision(5)}" aria-label="${n} value"></div>`;
  }).join('')}
  <div class="row2"><button class="btn sm ghost" id="refit">Refit from here</button><button class="btn sm ghost" id="reset">Reset</button></div></div>`;
}

export default {
  id: 'fit',
  label: 'Fit',
  hint: 'Seasons and curve models',
  available: () => (S.source === 'series' && S.series?.points.length > 8) || (S.source === 'images' && S.table.length > 0),
  async render(p, st) {
    const o = S.options;
    p.innerHTML = `<div class="panel-inner">
      <div><h2>Fit curves</h2><p class="intro">Each season is fitted with every model below and the best is picked by AICc. You can overrule it and move its parameters by hand.</p></div>
      <div class="group"><span class="label">Seasons</span><div class="seg" id="smode">${[['auto', 'Auto'], ['calendar', 'Calendar year'], ['start', 'Custom start']].map(([v, l]) => `<button type="button" aria-pressed="${o.seasonMode === v}" data-v="${v}">${l}</button>`).join('')}</div>
        ${o.seasonMode === 'start' ? `<label class="field"><span>Season starts on (MM-DD)</span><input class="input mono" id="sstart" value="${o.seasonStart}" pattern="\\d{2}-\\d{2}"></label>` : ''}
        <p class="hint">${o.seasonMode === 'auto' ? 'Cuts at troughs, so double cropping and seasons that run across New Year come out whole.' : o.seasonMode === 'start' ? 'Useful for rabi crops (e.g. 11-01) or hydrological years.' : 'January to December.'}</p></div>
      <div class="group"><span class="label">Outlier screen</span><div class="seg" id="screen">${[['mad', 'Median ± MAD'], ['iqr', 'IQR'], ['none', 'Off']].map(([v, l]) => `<button type="button" aria-pressed="${o.screen === v}" data-v="${v}">${l}</button>`).join('')}</div></div>
      <div class="group"><span class="label">Models</span>${MODELS.map((m) => `<label class="check"><input type="checkbox" data-m="${m.id}" ${o.models.includes(m.id) ? 'checked' : ''}><span>${m.name}<br><span class="hint">${m.note} ${m.ref}.</span></span></label>`).join('')}</div>
      <div class="group"><span class="label">Transition dates from</span><div class="seg" id="method">${[['threshold', 'Amplitude %'], ['derivative', 'Steepest change'], ['curvature', 'Curvature']].map(([v, l]) => `<button type="button" aria-pressed="${o.method === v}" data-v="${v}">${l}</button>`).join('')}</div>
        ${o.method === 'threshold' ? `<label class="field"><span class="label">Threshold <span class="val">${Math.round(o.threshold * 100)}%</span></span><input class="range" type="range" id="thr" min="0.1" max="0.9" step="0.05" value="${o.threshold}"></label>` : ''}
        <label class="check"><input type="checkbox" id="unc" ${o.uncertainty ? 'checked' : ''}><span>Bootstrap uncertainty for the chosen model (50 resamples)</span></label></div>
      <div class="progress" id="fit-progress"><i></i></div>
    </div>
    <div class="panel-foot"><button class="btn accent" id="next">See phenophases</button></div>`;
    const rerun = () => { S.analysis = null; emit('rerender'); };
    p.querySelector('#smode').onclick = (e) => { const b = e.target.closest('button'); if (b) { o.seasonMode = b.dataset.v; rerun(); } };
    p.querySelector('#sstart')?.addEventListener('change', (e) => { if (/^\d{2}-\d{2}$/.test(e.target.value)) { o.seasonStart = e.target.value; rerun(); } });
    p.querySelector('#screen').onclick = (e) => { const b = e.target.closest('button'); if (b) { o.screen = b.dataset.v; rerun(); } };
    p.querySelectorAll('[data-m]').forEach((cb) => cb.addEventListener('change', () => {
      o.models = MODELS.map((m) => m.id).filter((id) => p.querySelector(`[data-m="${id}"]`).checked);
      if (!o.models.length) { cb.checked = true; o.models = [cb.dataset.m]; toast('Keep at least one model.'); return; }
      rerun();
    }));
    p.querySelector('#method').onclick = (e) => { const b = e.target.closest('button'); if (b) { o.method = b.dataset.v; rerun(); } };
    p.querySelector('#thr')?.addEventListener('input', (e) => { e.target.closest('.field').querySelector('.val').textContent = `${Math.round(e.target.value * 100)}%`; });
    p.querySelector('#thr')?.addEventListener('change', (e) => { o.threshold = +e.target.value; rerun(); });
    p.querySelector('#unc').onchange = (e) => { o.uncertainty = e.target.checked; rerun(); };
    p.querySelector('#next').onclick = () => setStep(5);

    st.innerHTML = `<div class="stage-inner"><div class="card"><div class="card-head"><h3>Fitting seasons…</h3></div><p class="muted small">This runs in a background thread; large records take a few seconds.</p></div></div>`;
    chart = null;
    let a;
    try { a = await ensureAnalysis(); emit('refresh-steps'); } catch (err) { toast(err.message, { error: true }); return; }
    if (S.step !== 4) return;
    if (!a?.seasons.length) {
      st.innerHTML = `<div class="stage-inner"><div class="card"><h3 class="h3">No season found</h3><p class="muted" style="margin-top:8px">The record is too short or too flat for the current settings. Try “Calendar year” seasons or switch the outlier screen off.</p></div></div>`;
      return;
    }
    st.innerHTML = `<div class="stage-inner">
      <div class="card"><div class="card-head"><h3>${esc(S.series.label)}</h3>
        <div class="toolbar"><div class="seg" id="season">${a.seasons.map((s, i) => `<button type="button" aria-pressed="${i === focus}" data-i="${i}">${esc(s.label)}${s.complete ? '' : ' ·partial'}</button>`).join('')}</div>
        <label class="check" style="font-size:13px"><input type="checkbox" id="all" ${showAll ? 'checked' : ''}><span>All models</span></label></div></div>
        <div id="fit-chart"></div></div>
      <div class="split">
        <div class="card"><div class="card-head"><h3>Model comparison · ${esc(a.seasons[focus].label)}</h3><span class="small muted">${a.seasons[focus].n} days</span></div><div id="cmp">${compareTable(focus)}</div></div>
        <div class="card"><div class="card-head"><h3>Parameters</h3><span class="small muted">${MODELS.find((m) => m.id === (a.seasons[focus].chosen || a.seasons[focus].best)).name}</span></div><div id="par">${paramEditor(focus)}</div></div>
      </div></div>`;
    drawChart(st.querySelector('#fit-chart'));
    st.querySelector('#season').onclick = (e) => { const b = e.target.closest('button'); if (b) { focus = +b.dataset.i; emit('rerender'); } };
    st.querySelector('#all').onchange = (e) => { showAll = e.target.checked; drawChart(st.querySelector('#fit-chart')); };
    st.querySelector('#cmp').addEventListener('change', (e) => {
      if (e.target.name !== 'use') return;
      a.seasons[focus].chosen = e.target.value;
      emit('rerender');
    });
    const par = st.querySelector('#params');
    if (par) {
      const s = a.seasons[focus];
      const id = s.chosen || s.best;
      const current = () => [...par.querySelectorAll('input[type=range]')].map((r) => +r.value);
      const update = () => {
        applyEdit(focus, id, current());
        drawChart(st.querySelector('#fit-chart'));
        st.querySelector('#cmp').innerHTML = compareTable(focus);
      };
      par.addEventListener('input', (e) => {
        if (e.target.dataset.k != null) par.querySelector(`[data-n="${e.target.dataset.k}"]`).value = +(+e.target.value).toPrecision(5);
        if (e.target.dataset.n != null) par.querySelector(`#pr${e.target.dataset.n}`).value = e.target.value;
        update();
      });
      par.querySelector('#reset').onclick = () => { delete S.edits[`${focus}|${id}`]; emit('rerender'); };
      par.querySelector('#refit').onclick = () => {
        const { x, y, s: season } = seasonXY(focus);
        const f = fitModel(id, x, y, current());
        if (!f) return toast('That fit did not converge. Move the sliders closer to the data and try again.', { error: true });
        S.edits[`${focus}|${id}`] = { ...season.fits[id], ...f, gridX: f.gridX.map((d) => d + season.t0), metrics: shiftMetrics(phenometrics(f.gridX, f.gridY, S.options), season.t0), edited: true };
        emit('rerender');
      };
    }
  },
};

export { running };
