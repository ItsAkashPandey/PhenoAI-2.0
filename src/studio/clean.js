// Step 2 — clean: flag dark, overexposed, blurred, foggy and snowy images.

import { S, emit, activeItems, fmt, panelHTML, bindNav } from './state.js';
import { qualityFlags } from '../engine/pixels.js';
import { TimeChart } from '../charts/timechart.js';
import { thumbUrl } from './files.js';

const FLAGS = [
  ['dark', 'Dark', 'Too little light'],
  ['overexposed', 'Overexposed', 'Over 25% white pixels'],
  ['blurred', 'Blurred', 'Rain, fog on lens, out of focus'],
  ['fog', 'Fog or haze', 'Low contrast and colour'],
  ['snow', 'Snow', 'Bright, colourless ground'],
];

export function applyCleaning() {
  const items = activeItems();
  const byType = new Map();
  for (const it of items) {
    if (!it.quality) continue;
    if (!byType.has(it.type)) byType.set(it.type, []);
    byType.get(it.type).push(it);
  }
  for (const group of byType.values()) {
    const flags = qualityFlags(group.map((i) => i.quality));
    group.forEach((it, k) => { it.flags = flags[k]; });
  }
  for (const it of items) {
    const h = it.time != null ? ((it.time % 1) + 1) % 1 * 24 : null;
    it.outside = h == null || h < S.hours[0] || h > S.hours[1];
    const auto = it.outside || (it.flags || []).some((f) => S.exclude[f]);
    it.excluded = it.manual != null ? it.manual : auto;
  }
  S.dirty.measure = true;
}

export default {
  id: 'clean',
  label: 'Clean',
  hint: 'Remove poor images',
  available: () => S.source === 'images' && S.items.length > 0 && S.items.some((i) => i.quality),
  render(p, st) {
    applyCleaning();
    const items = activeItems();
    const inHours = items.filter((i) => !i.outside);
    const count = (f) => inHours.filter((i) => i.flags?.includes(f)).length;
    const kept = items.filter((i) => !i.excluded).length;
    p.innerHTML = panelHTML({ step: 1, title: 'Clean', hint: 'Each image is compared with the camera’s typical brightness, contrast and sharpness.', body: `
      <div class="kpis"><div class="kpi"><span>Kept</span><b>${fmt.int(kept)}</b></div><div class="kpi"><span>Removed</span><b>${fmt.int(items.length - kept)}</b></div></div>
      <div class="group"><span class="label">Remove</span>
        ${FLAGS.map(([k, label, why]) => `<label class="check"><input type="checkbox" data-f="${k}" ${S.exclude[k] ? 'checked' : ''}><span>${label} <span class="mono muted">${count(k)}</span><br><span class="hint">${why}</span></span></label>`).join('')}
      </div>
      <p class="hint">${fmt.int(items.filter((i) => i.outside).length)} images outside ${S.hours[0]}:00–${S.hours[1]}:00 are removed. Click an image to keep or remove it.</p>` });
    p.querySelectorAll('[data-f]').forEach((cb) => cb.addEventListener('change', () => { S.exclude[cb.dataset.f] = cb.checked; emit('rerender'); }));
    bindNav(p, 1);

    const rgb = items.filter((i) => i.whole && (i.type === 'RGB' || i.type === 'Color') && !i.outside);
    const g = (i) => i.whole.g / (i.whole.r + i.whole.g + i.whole.b);
    const flagged = inHours.filter((i) => i.flags?.length || i.manual != null).slice(0, 160);
    st.innerHTML = `<div class="stage-inner">
      <div class="card"><div class="card-head"><h3>GCC of the whole image</h3>
        <div class="legend"><span><i style="background:#116b3d"></i>kept</span><span><i style="background:#c2412d"></i>removed</span></div></div><div id="qc-chart"></div></div>
      <div class="card"><div class="card-head"><h3>Flagged images</h3><span class="small muted">${flagged.length || 'none'}</span></div>
        ${flagged.length ? `<div class="thumbs" id="qc-grid">${flagged.map((it) => `<button class="thumb ${it.excluded ? 'excluded' : ''}" data-id="${it.id}" aria-pressed="${!it.excluded}" aria-label="${it.excluded ? 'Keep' : 'Remove'} ${fmt.stamp(it.time)}"><img src="${thumbUrl(it)}" alt="" loading="lazy" decoding="async"><span class="tags">${(it.flags || []).map((f) => `<span class="tag ${f}">${f}</span>`).join('')}${it.manual != null ? '<span class="tag">manual</span>' : ''}</span><span class="cap">${fmt.stamp(it.time)} · ${it.type}</span></button>`).join('')}</div>`
          : '<p class="muted small">No images flagged.</p>'}
      </div></div>`;
    const ch = new TimeChart(st.querySelector('#qc-chart'), { height: 260, yLabel: 'GCC' });
    ch.update({ series: [
      { id: 'kept', label: 'Kept', kind: 'dots', r: 2, color: '#116b3d', opacity: 0.8, points: rgb.filter((i) => !i.excluded).map((i) => ({ t: i.time, v: g(i) })), primary: true },
      { id: 'out', label: 'Removed', kind: 'dots', r: 2.6, hollow: true, color: '#c2412d', points: rgb.filter((i) => i.excluded).map((i) => ({ t: i.time, v: g(i) })) },
    ] });
    st.querySelector('#qc-grid')?.addEventListener('click', (e) => {
      const b = e.target.closest('.thumb');
      if (!b) return;
      const it = S.items.find((i) => i.id === b.dataset.id);
      it.manual = !it.excluded;
      emit('rerender');
    });
  },
};
