// Every download of the Studio: the workbook, single CSV tables, the project file and figures.

import { S, fmt, vegRois, clock } from './state.js';
import { MODELS } from '../engine/models.js';
import { INDEX_DEFS, availableIndices, dailySummary, indexLabel } from '../engine/extract.js';
import { table, workbook, toCSV, download, fileName } from '../lib/xlsx.js';
import { chartSVG, svgToPng } from '../lib/svgexport.js';
import { activeFit } from './fit.js';
import { allPhases, PHASES, methodText } from './phases.js';
import { contextLayers, layerPoints } from './drivers.js';

const base = () => fileName(S.name);
const modelName = (id) => MODELS.find((m) => m.id === id)?.name || id;
const doy = (t) => (t == null ? null : +fmt.doy(t));
export const STATS = { p90: '90th percentile', mean: 'mean', median: 'median' };
const digits = (k) => (/^(vci)/.test(k) ? 'num4' : 'num5');

// ---- tables ------------------------------------------------------------------------
const perImage = () => table('Per image', S.table, [
  { key: 'area', label: 'Area', get: (r) => r.roi },
  { key: 'time', label: 'Date and time', type: 'time' },
  { key: 'file', label: 'File' },
  { key: 'camera', label: 'Camera' },
  { key: 'flags', label: 'Quality flags' }, { key: 'odd', label: 'Unusual colour', get: (r) => (r.odd ? 'yes' : '') },
  { key: 'R', label: 'Red', type: 'num2' }, { key: 'G', label: 'Green', type: 'num2' }, { key: 'B', label: 'Blue', type: 'num2' }, { key: 'NIR', label: 'Near infrared', type: 'num2' },
  { key: 'pixels', label: 'Pixels', type: 'int' },
  ...availableIndices(S.table).map((k) => ({ key: k, label: indexLabel(k), type: digits(k) })),
  { key: 'panelR', label: 'Panel red', type: 'num2' }, { key: 'panelG', label: 'Panel green', type: 'num2' }, { key: 'panelB', label: 'Panel blue', type: 'num2' }, { key: 'panelClip', label: 'Panel clipped share', type: 'num3' },
]);

/** The percentiles only mean something when a day has several frames. */
function daily(full = false) {
  const keys = availableIndices(S.table);
  const rows = dailySummary(S.table, keys, { steady: S.steady });
  const several = rows.some((r) => r.n > 1);
  const stats = !several ? [['mean', '', digits]] : full
    ? [['mean', ', mean', digits], ['std', ', standard deviation', digits], ...[5, 10, 25, 50, 75, 90, 95].map((q) => [q, `, ${q}th percentile`, digits])]
    : [['50', ', median', digits], ['90', ', 90th percentile', digits], ['mean', ', mean', digits], ['std', ', standard deviation', digits]];
  return table('Daily indices', rows, [
    { key: 'area', label: 'Area', get: (r) => r.roi },
    { key: 'date', label: 'Date', type: 'date', get: (r) => Date.parse(r.date) / 864e5 },
    { key: 'images', label: 'Images', type: 'int', get: (r) => r.n },
    ...keys.flatMap((k) => stats.map(([s, label, type]) => ({ key: several ? `${k}_${s}` : k, label: `${indexLabel(k)}${label}`, type: type(k), get: (r) => r[`${k}_${s}`] }))),
  ]);
}

const phenophases = () => {
  const ci = (k, i) => (p) => p.ci?.[k]?.[i];
  return table('Phenophases', allPhases(), [
    { key: 'season', label: 'Season' },
    { key: 'model', label: 'Curve', get: (p) => modelName(p.model) },
    { key: 'edited', label: 'Edited', get: (p) => (p.edited ? 'yes' : '') },
    { key: 'sos', label: 'Start of season (SOS)', type: 'date', always: true }, { key: 'sos_low', label: 'SOS, 95% low', type: 'date', get: ci('sos', 0) }, { key: 'sos_high', label: 'SOS, 95% high', type: 'date', get: ci('sos', 1) },
    { key: 'pos', label: 'Peak of season (POS)', type: 'date', always: true, get: (p) => p.peak },
    { key: 'eos', label: 'End of season (EOS)', type: 'date', always: true }, { key: 'eos_low', label: 'EOS, 95% low', type: 'date', get: ci('eos', 0) }, { key: 'eos_high', label: 'EOS, 95% high', type: 'date', get: ci('eos', 1) },
    { key: 'los_days', label: 'Length of season, days', type: 'int', get: (p) => (p.los == null ? null : Math.round(p.los)) },
    { key: 'sos_doy', label: 'SOS, day of year', type: 'int', get: (p) => doy(p.sos) }, { key: 'pos_doy', label: 'POS, day of year', type: 'int', get: (p) => doy(p.peak) }, { key: 'eos_doy', label: 'EOS, day of year', type: 'int', get: (p) => doy(p.eos) },
    ...PHASES.filter(([, key]) => key !== 'peak').map(([label, key]) => ({ key, label, type: 'date' })),
    { key: 'peak_value', label: 'Peak value', type: 'num4', get: (p) => p.peakValue }, { key: 'amplitude', label: 'Amplitude', type: 'num4' }, { key: 'area_under_curve', label: 'Area under curve, SOS to EOS', type: 'num2', get: (p) => p.auc },
    { key: 'rise_per_day', label: 'Fastest rise per day', type: 'num5', get: (p) => p.riseRate }, { key: 'fall_per_day', label: 'Fastest fall per day', type: 'num5', get: (p) => p.fallRate },
    { key: 'gdd_sos', label: 'Degree days at SOS', type: 'int', get: (p) => p.gddSos }, { key: 'gdd_pos', label: 'Degree days at POS', type: 'int', get: (p) => p.gddPos },
    { key: 'r2', label: 'R²', type: 'num3' }, { key: 'rmse', label: 'RMSE', type: 'num4' },
  ]);
};

const series = () => {
  const fits = new Map();
  S.analysis?.seasons.forEach((s, i) => { const f = activeFit(i); f?.gridX.forEach((t, k) => fits.set(Math.floor(t), [s.label, f.gridY[k]])); });
  const pts = S.analysis?.points || S.series.points;
  const n = new Map(S.series.points.map((p) => [p.t, p.n]));
  return table('Series', pts, [
    { key: 'date', label: 'Date', type: 'date', get: (p) => p.t },
    { key: 'value', label: S.series.label, type: 'num5', get: (p) => p.v },
    { key: 'images', label: 'Images', type: 'int', get: (p) => n.get(p.t) },
    ...(S.analysis ? [
      { key: 'used', label: 'Used in the fit', get: (p) => (S.analysis.keep[pts.indexOf(p)] ? 'yes' : 'no') },
      { key: 'season', label: 'Season', get: (p) => fits.get(Math.floor(p.t))?.[0] },
      { key: 'fitted', label: 'Fitted value', type: 'num5', get: (p) => fits.get(Math.floor(p.t))?.[1] },
    ] : []),
  ]);
};

const curves = () => table('Fitted curves', S.analysis.seasons.flatMap((s, i) => { const f = activeFit(i); return f ? f.gridX.map((t, k) => ({ t, season: s.label, model: f.id, v: f.gridY[k] })) : []; }), [
  { key: 'date', label: 'Date', type: 'date', get: (r) => r.t }, { key: 'season', label: 'Season' }, { key: 'model', label: 'Curve', get: (r) => modelName(r.model) }, { key: 'fitted', label: 'Fitted value', type: 'num5', get: (r) => r.v },
]);

const fits = () => table('Model fits', S.analysis.seasons.flatMap((s, si) => Object.values(s.fits).map((f) => ({ s, f, e: S.edits[`${si}|${f.id}`] || f }))), [
  { key: 'season', label: 'Season', get: (r) => r.s.label }, { key: 'model', label: 'Curve', get: (r) => modelName(r.f.id) },
  { key: 'used', label: 'Used', get: (r) => (r.f.id === (r.s.chosen || r.s.best) ? 'yes' : '') }, { key: 'edited', label: 'Edited', get: (r) => (r.e.edited ? 'yes' : '') },
  { key: 'n', label: 'Values', type: 'int', get: (r) => r.f.n }, { key: 'df', label: 'Degrees of freedom', type: 'num1', get: (r) => r.f.k },
  { key: 'r2', label: 'R²', type: 'num3', get: (r) => r.e.r2 }, { key: 'rmse', label: 'RMSE', type: 'num5', get: (r) => r.e.rmse }, { key: 'aicc', label: 'AICc', type: 'num1', get: (r) => r.f.aicc }, { key: 'bic', label: 'BIC', type: 'num1', get: (r) => r.f.bic },
  { key: 'parameters', label: 'Parameters', get: (r) => (r.e.params || []).map((v) => +v.toPrecision(6)).join('; ') },
]);

function drivers() {
  const layers = contextLayers().filter((l) => l.id !== 'w:gdd');
  if (!layers.length) return null;
  const days = new Map();
  for (const l of layers) for (const p of layerPoints(l) || []) {
    const d = Math.floor(p.t);
    if (!days.has(d)) days.set(d, { d });
    days.get(d)[l.id] = p.v;
  }
  const seen = layers.filter((l) => l.seen);
  for (const l of seen) for (const p of l.seen) {
    const d = Math.floor(p.t);
    if (!days.has(d)) days.set(d, { d });
    days.get(d)[`${l.id}-seen`] = p.v;
    days.get(d)[`${l.id}-clear`] = p.ok === false ? 'no' : 'yes';
  }
  return table('Drivers', [...days.values()].sort((a, b) => a.d - b.d), [
    { key: 'date', label: 'Date', type: 'date', get: (r) => r.d },
    ...layers.map((l) => ({ key: l.key, label: `${l.group} ${l.name}`, type: 'num3', get: (r) => r[l.id] })),
    ...seen.flatMap((l) => [{ key: `${l.key}_observed`, label: `${l.group} ${l.name}, as observed`, type: 'num3', get: (r) => r[`${l.id}-seen`] }, { key: `${l.key}_clear`, label: `${l.name}, clear sky`, get: (r) => r[`${l.id}-clear`] }]),
  ]);
}

const YES = (v) => (v ? 'yes' : 'no');
function summary() {
  const images = S.source === 'images';
  const pts = S.series?.points || [];
  const ph = S.analysis ? allPhases() : [];
  const removed = { cast: 'colour fault', dark: 'dark', overexposed: 'overexposed', blurred: 'blurred', fog: 'fog or haze', snow: 'snow' };
  const def = images ? INDEX_DEFS[S.index.replace(/_cal$/, '')] : null;
  return {
    name: 'Summary', title: S.name,
    groups: [
      ['Site', [['Name', S.site.name], ['Latitude', S.site.lat], ['Longitude', S.site.lon]]],
      ['Data', [
        ['Series', S.series?.label], ['Index', def ? `${def.long}, ${def.formula}` : ''], ['First value', pts[0]?.t, 'date'], ['Last value', pts.at(-1)?.t, 'date'], ['Values', pts.length],
        ...(images ? [
          ['Camera', S.camera], ['Images read', S.items.length], ['Images kept', S.items.filter((i) => !i.excluded).length], ['Time of day kept', S.hours.map(clock).join(' to ')],
          ['Removed when', Object.entries(S.exclude).filter(([, v]) => v).map(([k]) => removed[k]).join(', ')], ['Areas', vegRois().map((r) => r.name).join('; ')],
          ['Reference panel', YES(S.rois.some((r) => r.kind === 'panel'))], ['Areas follow camera shifts', YES(S.follow && S.shifts)],
          ['Images with an unusual colour', S.steady ? 'left out' : 'kept'], ['Days per value', S.window], ['Statistic', STATS[S.stat]], ['Moving mean, days', S.agg > 1 ? S.agg : 'off'],
        ] : []),
      ]],
      ...(ph.length ? [['Seasons', ph.map((p) => [p.season, `SOS ${fmt.date(p.sos)}, peak ${fmt.date(p.peak)}, EOS ${fmt.date(p.eos)}${p.los == null ? '' : `, ${Math.round(p.los)} days`}`])],
        ['Method', [
          ['Start and end of season', methodText()], ['Seasons cut', { auto: 'automatic', calendar: 'calendar year', start: `starting ${S.options.seasonStart}` }[S.options.seasonMode]],
          ['Outlier screen', { mad: 'Hampel filter, 3 median absolute deviations', iqr: 'interquartile range, 1.5 IQR of a moving window', none: 'off' }[S.options.screen]], ['Interval', S.options.uncertainty ? '95%, residual bootstrap, 100 refits' : 'not computed'],
        ]]] : []),
      ['File', [['Made with', 'PhenoAI 2.0 Studio'], ['Date', Date.now() / 864e5, 'date'], ['Dates and times', 'Images keep the camera clock. Transition dates are calendar dates.']]],
    ],
  };
}

// ---- downloads ----------------------------------------------------------------------
export async function exportWorkbook() {
  const sheets = [summary()];
  if (S.analysis?.seasons.length) sheets.push(phenophases());
  sheets.push(series());
  if (S.analysis?.seasons.length) sheets.push(curves(), fits());
  if (S.source === 'images') sheets.push(daily(), perImage());
  const d = S.analysis ? drivers() : null;
  if (d) sheets.push(d);
  download(await workbook(sheets), `${base()}.xlsx`);
}

const CSV = { 'per-image': perImage, daily: () => daily(true), series, phenophases, drivers };
export const exportCSV = (what) => download(toCSV(CSV[what]()), `${base()}_${what}.csv`);

export function exportProject() {
  const iso = (tbl) => tbl.rows.map((r) => Object.fromEntries(tbl.columns.map((c, i) => [c.key, c.type === 'date' && r[i] != null ? fmt.iso(r[i]) : r[i]])));
  download(JSON.stringify({
    software: 'PhenoAI 2.0', created: new Date().toISOString(), name: S.name, site: S.site, source: S.source, camera: S.camera, hours: S.hours, exclude: S.exclude,
    rois: S.rois.map(({ id, name, kind, polygon, mask }) => ({ id, name, kind, polygon, mask })), follow: S.follow, leaveOutUnusualColour: S.steady, index: S.index, statistic: S.stat, daysPerValue: S.window, movingMean: S.agg,
    series: { label: S.series.label, points: S.series.points.map((p) => [fmt.iso(p.t), p.v]) }, options: S.options, phenophases: iso(phenophases()), fits: iso(fits()),
  }, null, 1), `${base()}.json`, 'application/json');
}

export async function exportChart(chart, kind) {
  const svg = chartSVG(chart, S.name);
  if (kind === 'svg') download(svg, `${base()}.svg`, 'image/svg+xml');
  else download(await svgToPng(svg, 3), `${base()}.png`);
}
