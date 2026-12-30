// Step 5, Fit: seasons, outlier screen, competing curve models and parameters moved by hand.

import { S, emit, fmt, MODEL_COLORS, keptItems, vegRois } from './state.js';
import { runAnalysis, fitKey } from './fitting.js';
import { record, beginEdit } from './history.js';
import { MODELS, PARAMETRIC, evaluate, fitModel, errors } from '../engine/models.js';
import { phenometrics } from '../engine/phenology.js';
import { shiftMetrics, presmooth } from '../engine/analyze.js';
import { inSeason } from '../engine/series.js';
import { TimeChart } from '../charts/timechart.js';
import { ensureTable, seriesFromTable } from './extract.js';
import { toast, esc, enhance } from '../shell.js';
import { busyHTML, startOrbs, setBusy } from './orb.js';

let focus = 0; // the season shown
let shown = null; // the project it belongs to
let showAll = false;
let chart = null;

const MARK = { sos: ['SOS', '#15803d'], pos: ['POS', '#0f1211'], eos: ['EOS', '#c2621a'] };

const seriesPoints = () => S.series.points.map(({ t, v }) => ({ t, v }));
/** True when the analysis on hand belongs to the series and options as they are now. */
export const analysisCurrent = () => !!S.analysis && !!S.series?.points.length && !(S.source === 'images' && S.dirty.measure) && S.analysis._key === fitKey(seriesPoints(), S.options);

/** Resolves to the analysis, or to null when there is nothing to fit or a newer request took over. */
export async function ensureAnalysis(onProgress) {
  await ensureTable();
  if (S.source === 'images' && (!S.series || S.series.kind !== 'images' || S.dirty.analyze)) seriesFromTable();
  if (!S.series?.points.length) return null;
  if (!analysisCurrent()) {
    const points = seriesPoints(), options = S.options;
    const key = fitKey(points, options);
    const res = await runAnalysis(points, options, onProgress);
    if (!res) return null;
    res._key = key;
    S.analysis = res;
    S.edits = {};
    if (shown !== S.key) { shown = S.key; focus = Math.max(0, res.seasons.findLastIndex((s) => s.complete)); }
    if (S.restoredFit?.key === key) {
      S.edits = S.restoredFit.edits || {};
      res.seasons.forEach((s, i) => { s.chosen = S.restoredFit.chosen?.[i] ?? undefined; });
    }
    S.restoredFit = null;
  }
  S.dirty.analyze = false;
  focus = Math.min(focus, Math.max(0, S.analysis.seasons.length - 1));
  return S.analysis;
}

export const shownSeason = () => focus;

/** The fit used for a season: the chosen model, with any hand edits applied. */
export function activeFit(si) {
  const s = S.analysis?.seasons[si];
  if (!s) return null;
  const id = s.chosen || s.best;
  return S.edits[`${si}|${id}`] || s.fits[id];
}

function seasonXY(si) {
  const a = S.analysis;
  const s = a.seasons[si];
  const pts = inSeason(a.points.filter((_, i) => a.keep[i]), s);
  const x = pts.map((p) => p.t - s.t0);
  return { x, y: presmooth(x, pts.map((p) => p.v), S.options.presmooth), s, pts };
}

function applyEdit(si, id, params) {
  const { x, y, s } = seasonXY(si);
  const e = { ...evaluate(id, params, x, y), ...errors(id, params, x, y, s.fits[id].lower, s.fits[id].upper) };
  const metrics = shiftMetrics(phenometrics(e.gridX, e.gridY, S.options), s.t0);
  S.edits[`${si}|${id}`] = { ...s.fits[id], ...e, gridX: e.gridX.map((d) => d + s.t0), metrics, edited: true };
}

function drawChart(host) {
  const a = S.analysis;
  const kept = a.points.filter((_, i) => a.keep[i]);
  const dropped = a.points.filter((_, i) => !a.keep[i]);
  const series = [
    { id: 'obs', label: S.source === 'images' && S.window > 1 ? `${S.window}-day value` : 'Daily value', kind: 'dots', r: 2.6, color: '#7f9a88', opacity: 0.85, points: kept, primary: true },
    { id: 'drop', label: 'Screened out', kind: 'dots', r: 3, hollow: true, edge: true, color: '#c2410c', points: dropped },
  ];
  const markers = [];
  a.seasons.forEach((s, si) => {
    const f = activeFit(si);
    if (!f) return;
    if (showAll && si === focus) {
      for (const [id, g] of Object.entries(s.fits)) {
        if (id === (s.chosen || s.best)) continue;
        series.push({ id: `${si}-${id}`, label: MODELS.find((m) => m.id === id).name, kind: 'line', width: 1.4, dash: '5 4', color: MODEL_COLORS[id], opacity: 0.9, points: g.gridX.map((t, k) => ({ t, v: g.gridY[k] })) });
      }
    }
    const id = s.chosen || s.best;
    series.push({ id: `${si}-fit`, label: si === focus ? `${MODELS.find((m) => m.id === id).name}${f.edited ? ', edited' : ''}` : 'Other seasons', kind: 'line', width: si === focus ? 3 : 2, color: si === focus ? MODEL_COLORS[id] : '#9aa19d', points: f.gridX.map((t, k) => ({ t, v: f.gridY[k] })) });
    if (si === focus && f.metrics) {
      for (const [k, [label, color]] of Object.entries(MARK)) {
        const t = f.metrics[k];
        if (t == null) continue;
        const gi = f.gridX.findIndex((g) => g >= t);
        markers.push({ t, label: `${label} ${fmt.short(t)}`, color, v: f.gridY[Math.max(0, gi)], ci: !f.edited && s.ci?.[k] });
      }
    }
  });
  if (!chart || chart.host !== host) chart = new TimeChart(host, { height: 420, yLabel: S.series.short || S.series.column || 'Value', yFormat: (v) => v.toFixed(3) });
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
      return `<tr class="${f.id === chosen ? 'best' : ''}"><td><label class="check" style="padding:0"><input type="radio" name="use" value="${f.id}" ${f.id === chosen ? 'checked' : ''} aria-label="Use ${m.name}"></label></td>
        <td><span class="sw" style="background:${MODEL_COLORS[f.id]}"></span>${m.name}${shown.edited ? ' <span class="tag">edited</span>' : ''}${f.id === s.best ? ' <span class="tag">suggested</span>' : ''}</td>
        <td class="num">${fmt.n(shown.r2, 3)}</td><td class="num">${fmt.n(shown.rmse, 4)}</td><td class="num">${fmt.n(f.aicc - bestAicc, 1)}</td><td class="num">${fmt.n(f.k, 1)}</td>
        <td>${fmt.short(shown.metrics?.sos)}</td><td>${fmt.short(shown.metrics?.pos)}</td><td>${fmt.short(shown.metrics?.eos)}</td></tr>`;
    }).join('')}</tbody></table></div>
    <p class="hint" style="margin-top:8px">A ΔAICc under 2 means the data cannot tell two models apart; the one with fewer parameters is then suggested. The spline bends to short-term noise, so it is suggested only when it fits clearly better.</p>`;
}

function estTable(si) {
  const s = S.analysis.seasons[si];
  const id = s.chosen || s.best;
  const spec = PARAMETRIC[id];
  const f = activeFit(si);
  if (!spec || !f?.params) return '';
  const n = (v) => (v == null || !Number.isFinite(v) ? '—' : Math.abs(v) >= 100 ? v.toFixed(1) : Math.abs(v) >= 1 ? v.toFixed(3) : v.toPrecision(3));
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Parameter</th><th class="num">Estimate</th><th class="num">Std error</th><th class="num">95% interval</th></tr></thead><tbody>
    ${spec.names.map((name, k) => `<tr><td>${name}${spec.units[k] ? ` <span class="muted">${spec.units[k]}</span>` : ''}</td><td class="num">${n(f.params[k])}</td><td class="num">${n(f.se?.[k])}</td><td class="num">${f.ci?.[k] ? `${n(f.ci[k][0])} to ${n(f.ci[k][1])}` : '—'}</td></tr>`).join('')}
    </tbody></table></div><p class="hint" style="margin-top:8px">Days count from ${fmt.date(s.t0)}. No error is shown for a parameter at its limit.</p>`;
}

function paramsDock(host, rerenderStage) {
  const a = S.analysis;
  const s = a.seasons[focus];
  const id = s.chosen || s.best;
  const spec = PARAMETRIC[id];
  if (!spec) { host.innerHTML = `<p class="body">${MODELS.find((m) => m.id === id).name} has no parameters to move. Pick a logistic or Gaussian model in Compare models.</p>`; return; }
  const f = activeFit(focus);
  host.innerHTML = `<div class="dock-split"><div><div class="param-grid" id="params">${spec.names.map((name, k) => {
    const lo = s.fits[id].lower[k], hi = s.fits[id].upper[k];
    const step = (hi - lo) / 400;
    return `<div class="param"><label for="pr${k}"><span>${name}</span><span class="muted">${spec.units[k] || ''}</span></label>
      <input class="range" type="range" id="pr${k}" data-k="${k}" min="${lo}" max="${hi}" step="${step}" value="${f.params[k]}">
      <input type="number" data-n="${k}" step="${step}" value="${+f.params[k].toPrecision(5)}" aria-label="${name}"></div>`;
  }).join('')}</div>
  <div style="display:flex;gap:8px;margin-top:16px"><button class="btn sm ghost" id="refit">Refit from here</button><button class="btn sm plain" id="reset">Back to the fitted values</button></div></div>
  <div id="est">${estTable(focus)}</div></div>`;
  enhance(host);
  const par = host.querySelector('#params');
  const current = () => [...par.querySelectorAll('input[type=range]')].map((r) => +r.value);
  let end = null;
  par.addEventListener('pointerdown', () => { end = beginEdit('Move parameter'); });
  par.addEventListener('focusin', (e) => { if (e.target.type === 'number' && !end) end = beginEdit('Type parameter'); });
  par.addEventListener('input', (e) => {
    if (e.target.dataset.k != null) par.querySelector(`[data-n="${e.target.dataset.k}"]`).value = +(+e.target.value).toPrecision(5);
    if (e.target.dataset.n != null) { const r = par.querySelector(`#pr${e.target.dataset.n}`); r.value = e.target.value; r.dispatchEvent(new Event('input')); return; }
    applyEdit(focus, id, current());
    rerenderStage();
    host.querySelector('#est').innerHTML = estTable(focus);
  });
  par.addEventListener('change', () => { end?.(); end = null; emit('refresh-steps'); });
  host.querySelector('#reset').onclick = () => { record('Reset parameters', () => { delete S.edits[`${focus}|${id}`]; }); emit('rerender'); };
  host.querySelector('#refit').onclick = () => {
    const { x, y, s: season } = seasonXY(focus);
    const g = fitModel(id, x, y, current());
    if (!g) return toast('The fit did not converge. Move the sliders closer to the data.', { error: true });
    record('Refit', () => { S.edits[`${focus}|${id}`] = { ...season.fits[id], ...g, gridX: g.gridX.map((d) => d + season.t0), metrics: shiftMetrics(phenometrics(g.gridX, g.gridY, S.options), season.t0), edited: true }; });
    emit('rerender');
  };
}

function residualsDock(host) {
  const { pts } = seasonXY(focus);
  const f = activeFit(focus);
  if (!f) return;
  const at = (t) => { const i = f.gridX.findIndex((g) => g >= t); return f.gridY[Math.max(0, i)]; };
  host.innerHTML = '<div id="res-chart"></div>';
  new TimeChart(host.querySelector('#res-chart'), { height: 200, yLabel: 'Observed minus fitted', yFormat: (v) => v.toFixed(3), legend: false }).update({ series: [
    { id: 'zero', label: 'Zero', kind: 'line', color: '#9aa19d', width: 1, points: [{ t: pts[0]?.t, v: 0 }, { t: pts.at(-1)?.t, v: 0 }], tooltip: false },
    { id: 'res', label: 'Residual', kind: 'dots', r: 2.6, color: '#0f6b3a', points: pts.map((p) => ({ t: p.t, v: p.v - at(p.t) })), primary: true },
  ] });
}

function seasonSwitch(seasons) {
  if (seasons.length < 2) return '';
  const name = (s) => `${esc(s.label)}${s.complete ? '' : ' (partial)'}`;
  return seasons.length > 4
    ? `<select class="select" id="season" aria-label="Season" style="min-height:36px">${seasons.map((s, i) => `<option value="${i}" ${i === focus ? 'selected' : ''}>${name(s)}</option>`).join('')}</select>`
    : `<div class="seg" id="season">${seasons.map((s, i) => `<button type="button" aria-pressed="${i === focus}" data-i="${i}">${name(s)}</button>`).join('')}</div>`;
}

export default {
  id: 'fit',
  label: 'Fit',
  locked: () => {
    if (S.source === 'series') return S.series?.points.length > 8 ? null : 'Too few days in the series';
    if (S.source !== 'images') return 'Load data first';
    if (S.loading) return 'Images are still being read';
    return !vegRois().length ? 'Draw or segment an area first' : !keptItems().length ? 'Every image was removed in Clean' : null;
  },
  status: () => (S.analysis?.seasons?.length ? `${S.analysis.seasons.length} season${S.analysis.seasons.length > 1 ? 's' : ''}` : ''),
  async render(ui) {
    const o = S.options;
    const rerun = (label, fn) => { record(label, fn); S.analysis = null; emit('rerender'); };
    ui.panel({
      step: 4, total: ui.total, title: 'Fit curves',
      hint: 'Every season is fitted with each model. The simplest curve that fits as well as the best one is used, unless you pick another.',
      tabs: [{ id: 'seasons', label: 'Seasons' }, { id: 'models', label: 'Models' }, { id: 'dates', label: 'Dates' }, { id: 'screen', label: 'Screen' }],
      back: ui.back,
      next: ui.nextStep('Continue to Phenology'),
      body: (tab, host) => {
        if (tab === 'seasons') {
          host.innerHTML = `
            <div class="sect"><h2 class="sect-title">How to cut seasons</h2>
              <div class="opt-list">${[['auto', 'Automatic', 'Split at the minima between GCC peaks. Handles double cropping and seasons that cross the calendar year.'], ['calendar', 'Calendar year', 'January to December.'], ['start', 'From a start date', 'Each season starts on the same day, for example 11-01 for rabi wheat.']].map(([v, l, d]) => `<label class="opt"><input type="radio" name="smode" value="${v}" ${o.seasonMode === v ? 'checked' : ''}><span><b>${l}</b><small>${d}</small></span></label>`).join('')}</div>
              ${o.seasonMode === 'start' ? `<label class="field"><span>Start, month and day</span><input class="input mono" id="sstart" value="${o.seasonStart}" placeholder="11-01"></label>` : ''}</div>
            ${S.analysis ? `<div class="sect"><h2 class="sect-title">Seasons found</h2><div class="opt-list">${S.analysis.seasons.map((s, i) => `<label class="opt"><input type="radio" name="focus" value="${i}" ${i === focus ? 'checked' : ''}><span><b>${esc(s.label)}</b><small>${fmt.short(s.t0)} to ${fmt.date(s.t1)}, ${s.n} days${s.complete ? '' : ', partial'}</small></span></label>`).join('')}</div></div>` : ''}`;
          host.querySelectorAll('input[name=smode]').forEach((r) => r.addEventListener('change', () => rerun('Change season mode', () => { o.seasonMode = r.value; })));
          host.querySelector('#sstart')?.addEventListener('change', (e) => {
            const v = e.target.value.trim().replace(/[/.]/g, '-');
            if (/^\d{1,2}-\d{1,2}$/.test(v)) rerun('Change season start', () => { o.seasonStart = v.split('-').map((x) => x.padStart(2, '0')).join('-'); });
            else { e.target.setAttribute('aria-invalid', 'true'); e.target.classList.add('shake'); }
          });
          host.querySelectorAll('input[name=focus]').forEach((r) => r.addEventListener('change', () => { focus = +r.value; emit('rerender'); }));
        } else if (tab === 'models') {
          host.innerHTML = `<div class="sect"><h2 class="sect-title">Models to compare</h2>
            <div class="opt-list">${MODELS.map((m) => `<label class="opt"><input type="checkbox" class="cb" data-m="${m.id}" ${o.models.includes(m.id) ? 'checked' : ''}><span><b><span class="sw" style="display:inline-block;width:12px;height:3px;border-radius:2px;background:${MODEL_COLORS[m.id]};margin-right:8px;vertical-align:middle"></span>${m.name}</b><small>${esc(m.note)} ${esc(m.ref || '')}</small></span></label>`).join('')}</div></div>`;
          host.querySelectorAll('[data-m]').forEach((cb) => cb.addEventListener('change', () => {
            const next = MODELS.map((m) => m.id).filter((id) => host.querySelector(`[data-m="${id}"]`).checked);
            if (!next.length) { cb.checked = true; cb.closest('.opt').classList.add('shake'); toast('Keep at least one model.'); return; }
            rerun('Change models', () => { o.models = next; });
          }));
        } else if (tab === 'dates') {
          host.innerHTML = `<div class="sect"><h2 class="sect-title">Start and end of season</h2>
            <div class="opt-list">${[['threshold', 'Share of amplitude', 'SOS when the curve rises past a set share of its amplitude, EOS when it falls below it.'], ['derivative', 'Fastest change', 'SOS and EOS at the steepest rise and fall.'], ['curvature', 'Curvature', 'Turning points of the curvature change rate (Zhang et al. 2003).']].map(([v, l, d]) => `<label class="opt"><input type="radio" name="method" value="${v}" ${o.method === v ? 'checked' : ''}><span><b>${l}</b><small>${d}</small></span></label>`).join('')}</div></div>
            ${o.method === 'threshold' ? `<div class="sect"><h2 class="sect-title">Share of amplitude<span class="val">${Math.round(o.threshold * 100)}%</span></h2>
              <div class="seg fill" id="thr-pre">${[0.1, 0.2, 0.25, 0.5].map((v) => `<button type="button" aria-pressed="${o.threshold === v}" data-v="${v}">${v * 100}%</button>`).join('')}</div>
              <input class="range" type="range" id="thr" min="0.05" max="0.9" step="0.05" value="${o.threshold}" aria-label="Share of amplitude">
              <p class="hint">PhenoAI offers 5, 10, 20, 25 and 50%; its case study used 20%. PhenoCam reports 10, 25 and 50%.</p></div>` : ''}
            <div class="sect"><label class="opt"><input class="switch" type="checkbox" id="unc" ${o.uncertainty ? 'checked' : ''}><span><b>Uncertainty</b><small>Residual bootstrap, 100 refits. Adds a 95% interval to SOS, POS and EOS.</small></span></label></div>`;
          host.querySelectorAll('input[name=method]').forEach((r) => r.addEventListener('change', () => rerun('Change SOS and EOS method', () => { o.method = r.value; })));
          host.querySelector('#thr-pre')?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) rerun('Change threshold', () => { o.threshold = +b.dataset.v; }); });
          host.querySelector('#thr')?.addEventListener('input', (e) => { host.querySelector('.sect-title .val').textContent = `${Math.round(e.target.value * 100)}%`; });
          host.querySelector('#thr')?.addEventListener('change', (e) => rerun('Change threshold', () => { o.threshold = +e.target.value; }));
          host.querySelector('#unc').onchange = (e) => rerun(e.target.checked ? 'Add uncertainty' : 'Remove uncertainty', () => { o.uncertainty = e.target.checked; });
        } else {
          host.innerHTML = `
            <div class="sect"><h2 class="sect-title">Outliers</h2><div class="opt-list">${[['mad', 'Hampel filter', 'Drops values more than 3 median absolute deviations from their neighbours.'], ['iqr', 'Interquartile range', 'Drops days outside 1.5 IQR of a moving window.'], ['none', 'Keep every day', '']].map(([v, l, d]) => `<label class="opt"><input type="radio" name="screen" value="${v}" ${o.screen === v ? 'checked' : ''}><span><b>${l}</b>${d ? `<small>${d}</small>` : ''}</span></label>`).join('')}</div></div>
            <div class="sect"><h2 class="sect-title">Smooth before fitting</h2><div class="opt-list">${[['none', 'Off', 'Fit the daily values as they are.'], ['sg', 'Savitzky–Golay', 'Window 15 days, order 2, as in PhenoAI before the double logistic fit.']].map(([v, l, d]) => `<label class="opt"><input type="radio" name="pre" value="${v}" ${o.presmooth === v ? 'checked' : ''}><span><b>${l}</b><small>${d}</small></span></label>`).join('')}</div></div>`;
          host.querySelectorAll('input[name=screen]').forEach((r) => r.addEventListener('change', () => rerun('Change outlier screen', () => { o.screen = r.value; })));
          host.querySelectorAll('input[name=pre]').forEach((r) => r.addEventListener('change', () => rerun('Change smoothing', () => { o.presmooth = r.value; })));
        }
      },
    });

    chart = null;
    if (S.source === 'images' && S.dirty.analyze && !S.dirty.measure && S.table.length) seriesFromTable();
    if (!analysisCurrent()) {
      ui.stage.innerHTML = busyHTML(`Fitting ${o.models.length} models`, S.source === 'images' && S.dirty.measure ? 'Measuring the area first' : 'Finding seasons');
      startOrbs(ui.stage, 64);
      ui.dock(null);
      try {
        if (!await ensureAnalysis((pr) => setBusy(ui.stage, { detail: `${Math.round(pr * 100)}% done`, progress: pr }))) return;
      } catch (err) { toast(err.message, { error: true }); return; }
      if (S.step !== 4) return;
      emit('rerender');
      return;
    }
    const a = S.analysis;
    if (!a?.seasons.length) {
      ui.stage.innerHTML = `<div class="stage-pad"><div class="sheet"><h2 class="heading-6">No season found</h2><p class="body" style="margin-top:8px">Too few days, or too little change between low and high. Try Calendar year in Seasons, or Keep every day in Screen.</p></div></div>`;
      ui.dock(null);
      return;
    }
    focus = Math.min(focus, a.seasons.length - 1);
    ui.stage.innerHTML = `<div class="stage-pad"><div class="sheet">
      <div class="sheet-top"><h2>${esc(S.series.label)}</h2>
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">${seasonSwitch(a.seasons)}
        <label class="check"><input type="checkbox" id="all" ${showAll ? 'checked' : ''}><span>Show every model</span></label></div></div>
      ${a.seasons[focus].weak ? '<p class="note" style="margin-bottom:16px">The seasonal change is small next to the day-to-day scatter here, which is common in evergreen canopies. Read the dates together with their intervals.</p>' : ''}
      <div id="fit-chart"></div></div></div>`;
    enhance(ui.stage);
    drawChart(ui.stage.querySelector('#fit-chart'));
    ui.stage.querySelector('div#season')?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { focus = +b.dataset.i; emit('rerender'); } });
    ui.stage.querySelector('select#season')?.addEventListener('change', (e) => { focus = +e.target.value; emit('rerender'); });
    ui.stage.querySelector('#all').onchange = (e) => { showAll = e.target.checked; drawChart(ui.stage.querySelector('#fit-chart')); };

    const s = a.seasons[focus];
    ui.dock({
      main: 'Chart',
      tabs: [{ id: 'compare', label: 'Compare models', count: Object.keys(s.fits).length, split: true }, { id: 'params', label: 'Parameters', split: true }, { id: 'residuals', label: 'Residuals', split: true }],
      body: (t, host) => {
        if (t === 'compare') {
          host.innerHTML = compareTable(focus);
          host.addEventListener('change', (e) => {
            if (e.target.name !== 'use') return;
            record(`Use ${MODELS.find((m) => m.id === e.target.value).name}`, () => { a.seasons[focus].chosen = e.target.value; });
            emit('rerender');
          });
        } else if (t === 'params') paramsDock(host, () => drawChart(ui.stage.querySelector('#fit-chart')));
        else residualsDock(host);
      },
      actions: `<span class="caption">${esc(s.label)}</span>`,
    });
  },
};
