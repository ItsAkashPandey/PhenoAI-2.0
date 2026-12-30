// Undo and redo for every edit a user makes in the Studio: areas, removed images,
// cleaning rules, extraction choices, fit options, model choice and hand-moved parameters.

import { S, emit } from './state.js';

const LIMIT = 80;
const past = [];
const future = [];

// drawn overlays and decoded masks (names starting with _) are rebuilt, not remembered
export const plain = (k, v) => (k[0] === '_' ? undefined : v);

function snap() {
  return {
    rois: JSON.stringify(S.rois, plain),
    manual: JSON.stringify(S.items.filter((i) => i.manual != null).map((i) => [i.id, i.manual])),
    rules: JSON.stringify({ exclude: S.exclude, hours: S.hours, qc: S.qc }),
    extract: JSON.stringify({ calibrate: S.calibrate, follow: S.follow, index: S.index, stat: S.stat, window: S.window, agg: S.agg, roiId: S.roiId }),
    options: JSON.stringify(S.options),
    edits: JSON.stringify(S.edits),
    chosen: JSON.stringify(S.analysis?.seasons?.map((s) => s.chosen ?? null) ?? null),
    site: JSON.stringify(S.site),
    seg: JSON.stringify(S.seg ? { points: S.seg.points, picked: S.seg.picked } : null),
  };
}

function restore(s) {
  const now = snap();
  if (s.rois !== now.rois) { S.rois = JSON.parse(s.rois); S.dirty.measure = true; }
  if (s.manual !== now.manual) {
    const m = new Map(JSON.parse(s.manual));
    for (const it of S.items) it.manual = m.has(it.id) ? m.get(it.id) : null;
    S.dirty.measure = true;
  }
  if (s.rules !== now.rules) { Object.assign(S, JSON.parse(s.rules)); S.dirty.measure = true; }
  if (s.extract !== now.extract) {
    const e = JSON.parse(s.extract);
    const remeasure = e.calibrate !== S.calibrate || e.follow !== S.follow;
    Object.assign(S, e);
    if (remeasure) S.dirty.measure = true;
    S.dirty.analyze = true;
  }
  if (s.options !== now.options) { S.options = JSON.parse(s.options); S.analysis = null; }
  if (s.edits !== now.edits) S.edits = JSON.parse(s.edits);
  if (s.chosen !== now.chosen && S.analysis) {
    const c = JSON.parse(s.chosen) || [];
    S.analysis.seasons.forEach((x, i) => { x.chosen = c[i] ?? undefined; });
  }
  if (s.site !== now.site) S.site = JSON.parse(s.site);
  if (s.seg !== now.seg && S.seg) Object.assign(S.seg, JSON.parse(s.seg) || {});
}

/** Wrap a change so it can be undone. Returns whatever the change returns. */
export function record(label, change) {
  const before = snap();
  const out = change();
  const after = snap();
  if (Object.keys(before).some((k) => before[k] !== after[k])) {
    past.push({ label, state: before });
    if (past.length > LIMIT) past.shift();
    future.length = 0;
    emit('history');
  }
  return out;
}

/** For drags: take the snapshot when the gesture starts, push it when it ends. */
export function beginEdit(label) {
  const before = snap();
  return () => {
    const after = snap();
    if (Object.keys(before).some((k) => before[k] !== after[k])) {
      past.push({ label, state: before });
      if (past.length > LIMIT) past.shift();
      future.length = 0;
      emit('history');
    }
  };
}

export function undo() {
  const e = past.pop();
  if (!e) return null;
  future.push({ label: e.label, state: snap() });
  restore(e.state);
  emit('history');
  emit('rerender');
  return e.label;
}

export function redo() {
  const e = future.pop();
  if (!e) return null;
  past.push({ label: e.label, state: snap() });
  restore(e.state);
  emit('history');
  emit('rerender');
  return e.label;
}

export const canUndo = () => (past.length ? past[past.length - 1].label : null);
export const canRedo = () => (future.length ? future[future.length - 1].label : null);
export function clearHistory() { past.length = 0; future.length = 0; emit('history'); }
