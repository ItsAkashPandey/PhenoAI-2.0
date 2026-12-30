// Keeps every project in the browser's own storage while you work: areas, cleaning choices,
// fit options, hand edits and the step you were on. Pixels live in the frame store (decode.js),
// so opening a project again needs no download and no second pass over the images.

import { S, on, activeItems } from './state.js';
import { plain } from './history.js';
import { load, save, all, remove, trim } from '../lib/store.js';
import { debounce } from '../shell.js';

const KEEP = 12;
const TAB = 'phenoai-open'; // the project open in this tab, for reloads
const FIELDS = ['name', 'source', 'camera', 'hours', 'exclude', 'qc', 'follow', 'steady', 'index', 'roiId', 'stat', 'window', 'agg', 'options', 'edits', 'gddBase', 'modisPick'];
const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v, plain)));

function snapshot() {
  const pathOf = new Map(S.items.map((i) => [i.id, i.path]));
  const cover = S.items.find((i) => i.id === S.refId)?.blob || activeItems()[0]?.blob || null;
  return {
    ...copy(Object.fromEntries(FIELDS.map((k) => [k, S[k]]))),
    site: copy(S.site), rois: copy(S.rois), step: S.step, cover,
    fitKey: S.analysis?._key ?? null, chosen: S.analysis?.seasons.map((s) => s.chosen ?? null) ?? null,
    series: S.source === 'series' ? copy(S.series) : null,
    seriesTable: S.source === 'series' ? S.seriesTable : null,
    context: { ...S.context, file: null }, // logger files can be large; they are chosen again
    ref: pathOf.get(S.refId) ?? null,
    shifts: S.shifts?.map(({ id, ...s }) => ({ ...s, path: pathOf.get(id) })) ?? null,
    items: S.items.map(({ name, path, url, key, camera, type, time, timeSource, pattern, manual }) => ({ name, path, url, key, camera, type, time, timeSource, pattern, manual: manual ?? null })),
  };
}

let paused = false;
export async function saveNow() {
  if (paused || !S.key || !S.source || S.loading) return;
  const key = S.key;
  if (await save('sessions', key, snapshot())) {
    try { sessionStorage.setItem(TAB, key); } catch { /* private mode */ }
    trim('sessions', KEEP);
  }
}
const later = debounce(saveNow, 900);
for (const ev of ['step', 'rerender', 'history', 'edited']) on(ev, later);
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow(); });

/** Hold saving while a project is being put together, so a half-loaded one never replaces the saved one. */
export async function quietly(fn) {
  paused = true;
  try { return await fn(); } finally { paused = false; }
}

export const savedProject = (key) => load('sessions', key);
export const recentProjects = () => all('sessions');
export const forget = async (key) => { await remove('sessions', key); if (openInTab() === key) closeTab(); };
export function openInTab() { try { return sessionStorage.getItem(TAB); } catch { return null; } }
export function closeTab() { try { sessionStorage.removeItem(TAB); } catch { /* nothing stored */ } }

/** Put saved choices back onto the frames that are loaded now, matched by path. */
export function applySaved(v) {
  for (const k of FIELDS) if (v[k] !== undefined && k !== 'source') S[k] = copy(v[k]);
  S.site = copy(v.site);
  S.rois = copy(v.rois) || [];
  if (v.context) {
    // projects saved before several drivers could be shown at once hold one, and satellite data in another form
    const { layer, layers = layer ? [layer] : [], modis = {}, ...rest } = v.context;
    S.context = { ...rest, layers, modis: Object.fromEntries(Object.entries(modis).filter(([, m]) => m.points)) };
  }
  const byPath = new Map(S.items.map((i) => [i.path, i]));
  for (const it of v.items || []) { const now = byPath.get(it.path); if (now) now.manual = it.manual; }
  S.refId = byPath.get(v.ref)?.id ?? S.refId;
  const shifts = (v.shifts || []).filter((s) => byPath.has(s.path)).map(({ path, ...s }) => ({ ...s, id: byPath.get(path).id }));
  // a shift track is only right for the frames it was made from
  S.shifts = v.shifts && shifts.length === v.shifts.length && shifts.length > 0.95 * activeItems().filter((i) => !i.excluded && (i.type === 'RGB' || i.type === 'Color')).length ? shifts : null;
  S.restoredFit = v.fitKey ? { key: v.fitKey, edits: S.edits, chosen: v.chosen } : null;
  S.dirty = { measure: true, analyze: true };
}
