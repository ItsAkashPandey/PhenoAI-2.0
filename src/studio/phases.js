// Phenophases of each season from its active fit.

import { S } from './state.js';
import { phenometrics } from '../engine/phenology.js';
import { gdd } from '../connectors/sources.js';
import { activeFit } from './fit.js';

/** Growing degree days from the start of the season window to a date, once weather is loaded. */
function degreeDays(s) {
  const w = S.context.weather?.series;
  if (!w) return () => null;
  const sum = gdd(w.temperature_2m_min, w.temperature_2m_max, S.gddBase, s.t0);
  return (t) => (t == null ? null : sum.find((x) => x.t >= Math.floor(t))?.v ?? null);
}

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
  const heat = degreeDays(s);
  return {
    index: si, season: s.label, model: (s.chosen || s.best), edited: !!f.edited, r2: f.r2, rmse: f.rmse,
    greenupOnset: shift(cur.greenup), up10: lv(10, 'up'), up25: lv(25, 'up'), up50: lv(50, 'up'), steepestRise: shift(der.sos),
    maturity: shift(cur.maturity), peak: shift(thr.pos), peakValue: thr.peak,
    senescenceOnset: shift(cur.senescence), steepestFall: shift(der.eos), down50: lv(50, 'down'), down25: lv(25, 'down'), down10: lv(10, 'down'),
    dormancy: shift(cur.dormancy),
    sos: main.sos, eos: main.eos, los: main.los, amplitude: thr.amplitude, base: thr.baseSpring, auc: main.auc,
    riseRate: thr.greenupRate, fallRate: thr.senescenceRate, gddSos: heat(main.sos), gddPos: heat(shift(thr.pos)),
    ci: f.edited ? null : s.ci,
  };
}

/** [label, key in phases(), found from curvature] */
export const PHASES = [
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

export const methodText = () => (S.options.method === 'threshold' ? `${Math.round(S.options.threshold * 100)}% of amplitude` : S.options.method === 'derivative' ? 'fastest change' : 'curvature');

/** Phenophases of every season that has a fit. */
export const allPhases = () => S.analysis.seasons.map((_, i) => phases(i)).filter(Boolean);
