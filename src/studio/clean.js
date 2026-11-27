// Step 2, Clean: flag dark, overexposed, blurred, foggy and snowy frames and let
// the user keep or remove any single image.

import { S, emit, activeItems, fmt } from './state.js';
import { record } from './history.js';
import { qualityFlags } from '../engine/pixels.js';
import { TimeChart } from '../charts/timechart.js';
import { thumbUrl } from './files.js';
import { virtualGrid } from './vgrid.js';
import { esc, I } from '../shell.js';

const FLAGS = [
  ['dark', 'Dark', 'Too little light: dawn, dusk, heavy cloud.'],
  ['overexposed', 'Overexposed', 'A large share of saturated pixels.'],
  ['blurred', 'Blurred', 'Low Laplacian variance: water on the lens or lost focus.'],
  ['fog', 'Fog or haze', 'Low contrast and low colour saturation.'],
  ['snow', 'Snow', 'Bright, low-saturation pixels over the ground.'],
];
const RULES_DEFAULT = { dark: 45, clipped: 0.25, blurRatio: 0.35, fogRatio: 0.45, snow: 0.3 };
const RULES_PAPER = { dark: 70, clipped: 0.25, blurRatio: 0.35, fogRatio: 0.45, snow: 0.15 };
S.qc ||= { ...RULES_DEFAULT };

export function applyCleaning() {
  const items = activeItems();
  const byType = new Map();
  for (const it of items) {
    if (!it.quality) continue;
    if (!byType.has(it.type)) byType.set(it.type, []);
    byType.get(it.type).push(it);
  }
  for (const group of byType.values()) {
    const flags = qualityFlags(group.map((i) => i.quality), S.qc);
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

const gccOf = (i) => i.whole.g / (i.whole.r + i.whole.g + i.whole.b);
let preview = null;

function tile(it) {
  return `<button class="thumb ${it.excluded ? 'excluded' : ''}" type="button" data-id="${it.id}" aria-pressed="${!it.excluded}" aria-label="${it.excluded ? 'Keep' : 'Remove'} image from ${fmt.stamp(it.time)}">
    <img src="${thumbUrl(it)}" alt="" loading="lazy" decoding="async">
    <span class="tags">${(it.flags || []).map((f) => `<span class="tag">${f}</span>`).join('')}${it.manual != null ? '<span class="tag">by hand</span>' : ''}</span>
    <span class="state">${it.excluded ? I.x : I.check}</span>
    <span class="cap">${fmt.stamp(it.time)}</span></button>`;
}

function toggle(id) {
  const it = S.items.find((i) => i.id === id);
  if (!it) return;
  record(it.excluded ? 'Keep image' : 'Remove image', () => { it.manual = !it.excluded; });
  emit('rerender');
}

export default {
  id: 'clean',
  label: 'Clean',
  locked: () => (S.source !== 'images' || S.loading ? 'Load images first' : !S.items.some((i) => i.quality) ? 'Images are still being read' : null),
  status: () => {
    if (S.source !== 'images') return '';
    const items = activeItems();
    return `${fmt.int(items.filter((i) => !i.excluded).length)} kept`;
  },
  render(ui) {
    applyCleaning();
    const items = activeItems();
    const inHours = items.filter((i) => !i.outside);
    const count = (f) => inHours.filter((i) => i.flags?.includes(f)).length;
    const kept = items.filter((i) => !i.excluded);
    const flagged = inHours.filter((i) => i.flags?.length || i.manual != null);

    ui.panelApi = ui.panel({
      step: 1, total: ui.total, title: 'Clean',
      hint: 'Frames are compared with the camera’s own typical brightness, contrast and sharpness.',
      tabs: [{ id: 'rules', label: 'Remove' }, { id: 'limits', label: 'Thresholds' }],
      back: ui.back,
      next: ui.nextStep('Continue to Area'),
      body: (tab, host) => {
        if (tab === 'rules') {
          host.innerHTML = `
            <div class="stats"><div class="stat"><span>Kept</span><b>${fmt.int(kept.length)}</b></div><div class="stat"><span>Removed</span><b>${fmt.int(items.length - kept.length)}</b></div></div>
            <div class="sect"><h2 class="sect-title">Remove frames that are</h2>
              <div class="opt-list">${FLAGS.map(([k, label, why]) => `<label class="opt"><input class="switch" type="checkbox" data-f="${k}" ${S.exclude[k] ? 'checked' : ''}><span><b>${label}</b><small>${why}</small></span><span class="n">${count(k)}</span></label>`).join('')}</div></div>
            <p class="hint">${fmt.int(items.filter((i) => i.outside).length)} frames outside ${S.hours[0]}:00 to ${S.hours[1]}:00 are left out. Change the hours in Load. Click any image below to keep or remove it.</p>`;
          host.querySelectorAll('[data-f]').forEach((cb) => cb.addEventListener('change', () => {
            record(`${cb.checked ? 'Remove' : 'Keep'} ${cb.dataset.f} frames`, () => { S.exclude[cb.dataset.f] = cb.checked; });
            emit('rerender');
          }));
        } else {
          const q = S.qc;
          const paper = Object.keys(RULES_PAPER).every((k) => q[k] === RULES_PAPER[k]);
          const def = Object.keys(RULES_DEFAULT).every((k) => q[k] === RULES_DEFAULT[k]);
          const slider = (key, label, min, max, step, show) => `<label class="field"><span class="sect-title">${label}<span class="val">${show(q[key])}</span></span><input class="range" type="range" data-q="${key}" min="${min}" max="${max}" step="${step}" value="${q[key]}"></label>`;
          host.innerHTML = `
            <div class="sect"><h2 class="sect-title">Preset</h2>
              <div class="seg fill" id="preset"><button type="button" aria-pressed="${def}" data-p="default">Camera relative</button><button type="button" aria-pressed="${paper}" data-p="paper">PhenoAI paper</button></div>
              <p class="hint">The paper preset uses mean brightness below 70 for dark frames and 15% snow cover, as in Kumar et al. (2025).</p></div>
            <div class="sect">
              ${slider('dark', 'Dark below brightness', 20, 100, 1, (v) => v)}
              ${slider('clipped', 'Overexposed above', 0.05, 0.6, 0.01, (v) => `${Math.round(v * 100)}% white`)}
              ${slider('blurRatio', 'Blurred below sharpness', 0.1, 0.8, 0.05, (v) => `${Math.round(v * 100)}% of median`)}
              ${slider('fogRatio', 'Fog below contrast', 0.1, 0.8, 0.05, (v) => `${Math.round(v * 100)}% of median`)}
              ${slider('snow', 'Snow above', 0.05, 0.6, 0.01, (v) => `${Math.round(v * 100)}% of frame`)}
            </div>`;
          host.querySelector('#preset').addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b) return;
            record('Change cleaning preset', () => { S.qc = { ...(b.dataset.p === 'paper' ? RULES_PAPER : RULES_DEFAULT) }; });
            emit('rerender');
          });
          host.querySelectorAll('[data-q]').forEach((r) => {
            r.addEventListener('input', () => { const v = r.closest('.field').querySelector('.val'); const k = r.dataset.q; const n = +r.value; v.textContent = k === 'dark' ? n : `${Math.round(n * 100)}%${k.includes('Ratio') ? ' of median' : k === 'snow' ? ' of frame' : ' white'}`; });
            r.addEventListener('change', () => { record('Change cleaning threshold', () => { S.qc = { ...S.qc, [r.dataset.q]: +r.value }; }); emit('rerender'); });
          });
        }
      },
    });

    const rgb = items.filter((i) => i.whole && (i.type === 'RGB' || i.type === 'Color') && !i.outside);
    ui.stage.innerHTML = `<div class="stage-pad">
      <div class="sheet"><div class="sheet-top"><h2>Greenness of every frame</h2><span class="caption">Whole-image GCC. Removed frames are red rings. Hover a dot to see the frame, drag to zoom.</span></div>
        <div class="clean-view"><div id="qc-chart"></div><figure class="peek" id="peek" hidden><img alt=""><figcaption class="mono"></figcaption></figure></div></div>
    </div>`;
    const ch = new TimeChart(ui.stage.querySelector('#qc-chart'), { height: 360, yLabel: 'GCC, whole image' });
    ch.update({ series: [
      { id: 'kept', label: 'Kept', kind: 'dots', r: 2.6, color: '#0f6b3a', opacity: 0.85, points: rgb.filter((i) => !i.excluded).map((i) => ({ t: i.time, v: gccOf(i), id: i.id })), primary: true },
      { id: 'out', label: 'Removed', kind: 'dots', r: 3, hollow: true, color: '#c2410c', points: rgb.filter((i) => i.excluded).map((i) => ({ t: i.time, v: gccOf(i), id: i.id })) },
    ] });
    // a small preview that rides next to the pointer, on the side away from the dots it would cover
    const view = ui.stage.querySelector('.clean-view');
    const peek = ui.stage.querySelector('#peek');
    const byTime = rgb.slice().sort((a, b) => a.time - b.time);
    const pos = { x: 0, y: 0, tx: 0, ty: 0, raf: 0, shown: false };
    const place = () => {
      pos.raf = 0;
      const W = view.clientWidth, H = view.clientHeight, pw = peek.offsetWidth || 176, ph = peek.offsetHeight || 150;
      let x = pos.x + 20, y = pos.y + 20;
      if (x + pw > W - 4) x = pos.x - pw - 20;
      if (y + ph > H - 4) y = Math.max(4, pos.y - ph - 20);
      if (!pos.shown) { pos.tx = x; pos.ty = y; } else { pos.tx += (x - pos.tx) * 0.55; pos.ty += (y - pos.ty) * 0.55; }
      peek.style.transform = `translate3d(${pos.tx}px, ${pos.ty}px, 0)`;
      if (Math.abs(x - pos.tx) > 0.5 || Math.abs(y - pos.ty) > 0.5) pos.raf = requestAnimationFrame(place);
    };
    view.addEventListener('pointermove', (e) => {
      const r = view.getBoundingClientRect();
      pos.x = e.clientX - r.left; pos.y = e.clientY - r.top;
      if (!pos.raf && !peek.hidden) pos.raf = requestAnimationFrame(place);
    });
    view.addEventListener('pointerleave', () => { peek.hidden = true; pos.shown = false; });
    ch.on('hover', (t) => {
      if (t == null) { peek.hidden = true; pos.shown = false; return; }
      let best = null, bd = Infinity;
      for (const it of byTime) { const d = Math.abs(it.time - t); if (d < bd) { bd = d; best = it; } }
      if (!best || bd > 3) { peek.hidden = true; pos.shown = false; return; }
      if (preview !== best.id) {
        preview = best.id;
        peek.querySelector('img').src = thumbUrl(best);
        peek.querySelector('figcaption').textContent = `${fmt.stamp(best.time)}${best.flags?.length ? `, ${best.flags.join(', ')}` : ''}${best.excluded ? ', removed' : ''}`;
      }
      if (peek.hidden) { peek.hidden = false; place(); pos.shown = true; }
    });

    const all = items.filter((i) => !i.outside).sort((a, b) => a.time - b.time);
    ui.dock({
      main: 'Chart',
      tabs: [{ id: 'flagged', label: 'Flagged', count: flagged.length }, { id: 'all', label: 'All frames', count: all.length }],
      body: (tab, host) => {
        const list = tab === 'flagged' ? flagged : all;
        if (!list.length) { host.innerHTML = '<p class="body">No frames flagged. Every frame in the time window is kept.</p>'; return; }
        host.style.padding = '0';
        const box = document.createElement('div');
        box.style.cssText = 'height:100%;overflow:auto;padding:16px clamp(16px, 2.4vw, 32px)';
        host.append(box);
        virtualGrid(box, list, tile, { min: 140, ratio: 0.75 });
        box.addEventListener('click', (e) => { const b = e.target.closest('.thumb'); if (b) toggle(b.dataset.id); });
      },
      actions: `<span class="caption">${esc('Click a frame to keep or remove it')}</span>`,
    });
  },
};
