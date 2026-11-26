// Step 2 — clean: flag dark, overexposed, blurred, foggy and snowy frames.

import { S, emit, activeItems, fmt, setStep } from './state.js';
import { qualityFlags } from '../engine/pixels.js';
import { TimeChart } from '../charts/timechart.js';
import { thumbUrl } from './files.js';

const FLAGS = [
  ['dark', 'Dark', 'Night, dawn or heavy cloud: too little light for stable colour.'],
  ['overexposed', 'Overexposed', 'More than a quarter of the frame is clipped white.'],
  ['blurred', 'Blurred', 'Far less detail than the camera usually records: rain, condensation, focus.'],
  ['fog', 'Fog or haze', 'Low contrast and washed-out colour across the frame.'],
  ['snow', 'Snow', 'Bright, colourless ground. Keep these if snow cover is part of the story.'],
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
  hint: 'Flag poor frames',
  available: () => S.source === 'images' && S.items.length > 0 && S.items.some((i) => i.quality),
  render(p, st) {
    applyCleaning();
    const items = activeItems();
    const inHours = items.filter((i) => !i.outside);
    const count = (f) => inHours.filter((i) => i.flags?.includes(f)).length;
    const kept = items.filter((i) => !i.excluded).length;
    p.innerHTML = `<div class="panel-inner">
      <div><h2>Clean</h2><p class="intro">Each frame is scored against the camera’s own typical brightness, contrast and sharpness, so the same rules work for any camera.</p></div>
      <div class="kpis"><div class="kpi"><span>Kept</span><b>${fmt.int(kept)}</b></div><div class="kpi"><span>Left out</span><b>${fmt.int(items.length - kept)}</b></div></div>
      <div class="group"><span class="label">Leave out frames that are…</span>
        ${FLAGS.map(([k, label, why]) => `<label class="check"><input type="checkbox" data-f="${k}" ${S.exclude[k] ? 'checked' : ''}><span><b style="font-weight:500">${label}</b> <span class="mono muted">${count(k)}</span><br><span class="hint">${why}</span></span></label>`).join('')}
      </div>
      <p class="note">${fmt.int(items.filter((i) => i.outside).length)} frames fall outside ${S.hours[0]}:00–${S.hours[1]}:00 and are left out. Change the hours in Files.</p>
      <p class="hint">Click any frame on the right to keep or drop it by hand.</p>
    </div>
    <div class="panel-foot"><button class="btn accent" id="next">Continue to AOI</button></div>`;
    p.querySelectorAll('[data-f]').forEach((cb) => cb.addEventListener('change', () => { S.exclude[cb.dataset.f] = cb.checked; emit('rerender'); }));
    p.querySelector('#next').onclick = () => setStep(2);

    const rgb = items.filter((i) => i.whole && (i.type === 'RGB' || i.type === 'Color') && !i.outside);
    const g = (i) => i.whole.g / (i.whole.r + i.whole.g + i.whole.b);
    const flagged = inHours.filter((i) => i.flags?.length || i.manual != null).slice(0, 160);
    st.innerHTML = `<div class="stage-inner">
      <div class="card"><div class="card-head"><h3>Whole-frame greenness, frame by frame</h3>
        <div class="legend"><span><i style="background:#116b3d"></i>kept</span><span><i style="background:#c2412d"></i>left out</span></div></div><div id="qc-chart"></div></div>
      <div class="card"><div class="card-head"><h3>Flagged frames</h3><span class="small muted">${flagged.length ? `${flagged.length} shown` : 'none'}</span></div>
        ${flagged.length ? `<div class="thumbs" id="qc-grid">${flagged.map((it) => `<button class="thumb ${it.excluded ? 'excluded' : ''}" data-id="${it.id}" aria-pressed="${!it.excluded}" aria-label="${it.excluded ? 'Keep' : 'Drop'} ${fmt.stamp(it.time)}"><img src="${thumbUrl(it)}" alt="" loading="lazy" decoding="async"><span class="tags">${(it.flags || []).map((f) => `<span class="tag ${f}">${f}</span>`).join('')}${it.manual != null ? '<span class="tag">by hand</span>' : ''}</span><span class="cap">${fmt.stamp(it.time)} · ${it.type}</span></button>`).join('')}</div>`
          : '<p class="muted small">Nothing looks wrong at the current settings.</p>'}
      </div></div>`;
    const ch = new TimeChart(st.querySelector('#qc-chart'), { height: 260, yLabel: 'GCC, whole frame' });
    ch.update({ series: [
      { id: 'kept', label: 'Kept', kind: 'dots', r: 2, color: '#116b3d', opacity: 0.8, points: rgb.filter((i) => !i.excluded).map((i) => ({ t: i.time, v: g(i) })), primary: true },
      { id: 'out', label: 'Left out', kind: 'dots', r: 2.6, hollow: true, color: '#c2412d', points: rgb.filter((i) => i.excluded).map((i) => ({ t: i.time, v: g(i) })) },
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
