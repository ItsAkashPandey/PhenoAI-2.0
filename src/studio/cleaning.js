// Decides which frames count: hours of the day, quality flags and the user's own choices.

import { S, activeItems } from './state.js';
import { qualityFlags, RULES } from '../engine/pixels.js';

export const RULES_DEFAULT = RULES;
export const RULES_PAPER = { ...RULES, dark: 70, snow: 0.15 };

export function applyCleaning() {
  const items = activeItems();
  const byType = new Map();
  for (const it of items) {
    if (!it.quality) continue;
    if (!byType.has(it.type)) byType.set(it.type, []);
    byType.get(it.type).push(it);
  }
  for (const [type, group] of byType) {
    const flags = qualityFlags(group.map((i) => i.quality), S.qc, { colour: type === 'RGB' || type === 'Color' });
    group.forEach((it, k) => { it.flags = flags[k]; });
  }
  let changed = false;
  for (const it of items) {
    const h = it.time != null ? (((it.time % 1) + 1) % 1) * 24 : null;
    it.outside = h == null || h < S.hours[0] || h > S.hours[1];
    const auto = it.outside || (it.flags || []).some((f) => S.exclude[f]);
    const excluded = it.manual != null ? it.manual : auto;
    if (excluded !== it.excluded) { it.excluded = excluded; changed = true; }
  }
  if (changed) S.dirty.measure = true;
  return changed;
}
