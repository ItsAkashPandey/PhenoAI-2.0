// The Studio frame: step bar, inspector (left) and stage (right) with switchable views.
// Steps only describe what goes where; this module owns layout, tabs, resizing
// and the direction-aware transitions between steps and tabs.

import { esc, enhance, I } from '../shell.js';

const LS = 'phenoai-studio-layout';
const layout = { insp: 360, ...(JSON.parse(localStorage.getItem(LS) || '{}')) };
const save = () => { try { localStorage.setItem(LS, JSON.stringify(layout)); } catch { /* private mode */ } };
const tabMemory = new Map(); // `${stepId}:${area}` -> tab id

let els = null;
let current = { stepId: null, index: -1 };

export function initFrame() {
  els = {
    root: document.querySelector('#studio'),
    insp: document.querySelector('#insp'),
    stage: document.querySelector('#stage'),
    rzInsp: document.querySelector('#rz-insp'),
  };
  applyLayout();
  resizer(els.rzInsp, {
    axis: 'x', min: 280, max: () => Math.min(600, innerWidth * 0.45), get: () => layout.insp,
    set: (v) => { layout.insp = v; applyLayout(); }, reset: () => { layout.insp = 360; applyLayout(); save(); }, done: save,
  });
  addEventListener('resize', () => applyLayout());
}

function applyLayout() {
  els.root.style.setProperty('--insp-w', `${layout.insp}px`);
}

/** Drag handle with rubber-band resistance past its limits and a spring back on release. */
function resizer(handle, o) {
  handle.setAttribute('tabindex', '0');
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', o.axis === 'x' ? 'vertical' : 'horizontal');
  const sync = () => { handle.setAttribute('aria-valuenow', Math.round(o.get())); handle.setAttribute('aria-valuemin', o.min); handle.setAttribute('aria-valuemax', Math.round(o.max())); };
  sync();
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const start = o.axis === 'x' ? e.clientX : e.clientY;
    const base = o.get();
    els.root.classList.add('resizing');
    const move = (ev) => {
      let d = (o.axis === 'x' ? ev.clientX : ev.clientY) - start;
      if (o.invert) d = -d;
      let v = base + d;
      const lo = o.min, hi = o.max();
      if (v < lo) v = lo - (lo - v) * 0.35;
      if (v > hi) v = hi + (v - hi) * 0.35;
      o.set(v);
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      els.root.classList.remove('resizing');
      els.root.classList.add('settling');
      o.set(Math.max(o.min, Math.min(o.max(), o.get())));
      setTimeout(() => els.root.classList.remove('settling'), 380);
      sync();
      o.done();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('dblclick', () => { o.reset(); sync(); });
  handle.addEventListener('keydown', (e) => {
    const k = { ArrowLeft: -16, ArrowUp: -16, ArrowRight: 16, ArrowDown: 16 }[e.key];
    if (!k) return;
    e.preventDefault();
    const dir = o.invert ? -k : k;
    o.set(Math.max(o.min, Math.min(o.max(), o.get() + dir)));
    sync();
    o.done();
  });
}

function slide(el, dir) {
  if (!dir) return;
  el.classList.remove('slide-fwd', 'slide-back');
  void el.offsetWidth;
  el.classList.add(dir > 0 ? 'slide-fwd' : 'slide-back');
}

/** Begin drawing a step. `index` drives the slide direction; same step = no slide. */
export function beginStep(stepId, index) {
  const dir = current.stepId === stepId ? 0 : Math.sign(index - current.index);
  current = { stepId, index };
  els.stage.className = 'stage';
  els.stage.innerHTML = '<div class="views" hidden></div><div class="stage-scroll"><div class="view-main"></div><div class="view-alt" hidden></div></div>';
  const main = els.stage.querySelector('.view-main');
  slide(main, dir);
  return {
    dir,
    stage: main,
    setDark: (on) => els.stage.classList.toggle('on-stage', on),
    panel: (spec) => panel(spec, dir),
    dock: (spec) => dock(spec),
  };
}

const remembered = (area, tabs, fallback) => {
  const key = `${current.stepId}:${area}`;
  const t = tabMemory.get(key);
  return tabs.some((x) => x.id === t) ? t : fallback ?? tabs[0]?.id;
};

/**
 * Inspector. spec: { step, total, title, hint, tabs:[{id,label,count}], tab, body(tabId, host),
 *   next: {label, disabled, run} | null, back: fn | null, foot: html }
 */
function panel(spec, dir) {
  const tabs = spec.tabs || [];
  let active = spec.tab || remembered('insp', tabs);
  els.insp.innerHTML = `
    <header class="insp-head">
      <p class="caption">Step ${spec.step + 1} of ${spec.total}</p>
      <h1 class="insp-title">${esc(spec.title)}</h1>
      ${spec.hint ? `<p class="insp-hint">${spec.hint}</p>` : ''}
    </header>
    ${tabs.length > 1 ? `<div class="tabs insp-tabs" role="tablist" aria-label="${esc(spec.title)} options">${tabs.map((t) => `<button type="button" role="tab" id="it-${t.id}" aria-selected="${t.id === active}" aria-controls="insp-body" data-tab="${t.id}">${esc(t.label)}${t.count != null ? `<span class="count">${t.count}</span>` : ''}</button>`).join('')}</div>` : ''}
    <div class="insp-body" id="insp-body" role="${tabs.length > 1 ? 'tabpanel' : 'group'}"></div>
    <footer class="insp-foot">
      ${spec.back ? `<button class="btn ghost back" type="button" data-tip="Previous step" aria-label="Previous step">${I.arrowLeft}</button>` : ''}
      ${spec.foot || ''}
      ${spec.next ? `<button class="btn lg accent next" type="button" ${spec.next.disabled ? 'disabled' : ''} ${spec.next.why ? `data-tip="${esc(spec.next.why)}"` : ''}>${esc(spec.next.label)}${I.arrowRight}</button>` : ''}
    </footer>`;
  const body = els.insp.querySelector('#insp-body');
  const draw = (d) => {
    body.replaceChildren();
    spec.body(active, body);
    enhance(body);
    slide(body, d);
  };
  els.insp.querySelector('.insp-tabs')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b || b.dataset.tab === active) return;
    const from = tabs.findIndex((t) => t.id === active);
    active = b.dataset.tab;
    tabMemory.set(`${current.stepId}:insp`, active);
    els.insp.querySelectorAll('.insp-tabs [data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    enhance(els.insp.querySelector('.insp-tabs').parentElement);
    draw(Math.sign(tabs.findIndex((t) => t.id === active) - from));
  });
  els.insp.querySelector('.insp-tabs')?.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const list = [...els.insp.querySelectorAll('.insp-tabs [data-tab]')];
    const i = list.findIndex((x) => x.dataset.tab === active);
    const n = list[(i + (e.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length];
    n.focus(); n.click();
  });
  els.insp.querySelector('.back')?.addEventListener('click', spec.back);
  els.insp.querySelector('.next')?.addEventListener('click', () => spec.next.run());
  enhance(els.insp);
  draw(dir);
  return {
    el: els.insp,
    body,
    tab: () => active,
    redraw: () => draw(0),
    setTab: (id) => { els.insp.querySelector(`.insp-tabs [data-tab="${id}"]`)?.click(); },
  };
}

/**
 * Stage views. The old bottom dock is gone: tables, frame grids and residuals open as
 * views of the stage, switched from a bar at its top, so images and charts keep the
 * full height. spec: { main: 'Chart', tabs:[{id,label,count,split}], tab, body(tabId, host), actions } or null.
 * `view(id)` hears about every change.
 * A view with `split: true` keeps the main content above it (for sliders that move the chart).
 */
function dock(spec) {
  const bar = els.stage.querySelector('.views');
  const main = els.stage.querySelector('.view-main');
  const alt = els.stage.querySelector('.view-alt');
  if (!spec) { bar.hidden = true; bar.replaceChildren(); alt.hidden = true; main.hidden = false; return null; }
  const tabs = [{ id: 'main', label: spec.main || 'Overview' }, ...spec.tabs];
  let active = spec.tab || remembered('view', tabs, 'main');
  bar.hidden = false;
  bar.innerHTML = `<div class="tabs view-tabs" role="tablist" aria-label="Views">${tabs.map((t) => `<button type="button" role="tab" aria-selected="${t.id === active}" data-tab="${t.id}">${esc(t.label)}${t.count != null ? `<span class="count">${t.count}</span>` : ''}</button>`).join('')}</div>
    <div class="view-actions">${spec.actions || ''}</div>`;
  const draw = (d) => {
    const t = tabs.find((x) => x.id === active) || tabs[0];
    const split = !!t.split;
    els.stage.classList.toggle('split', split);
    spec.view?.(active);
    main.hidden = active !== 'main' && !split;
    alt.hidden = active === 'main';
    alt.replaceChildren();
    if (active !== 'main') { spec.body(active, alt); enhance(alt); }
    slide(active === 'main' ? main : alt, d);
    if (!split) els.stage.querySelector('.stage-scroll').scrollTop = 0;
    dispatchEvent(new Event('resize'));
    // on a phone the panel opens below the chart, out of sight
    if (split && d && matchMedia('(max-width: 900px)').matches) alt.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  bar.querySelector('.view-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b || b.dataset.tab === active) return;
    const from = tabs.findIndex((t) => t.id === active);
    active = b.dataset.tab;
    tabMemory.set(`${current.stepId}:view`, active);
    bar.querySelectorAll('.view-tabs [data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    enhance(bar);
    draw(Math.sign(tabs.findIndex((t) => t.id === active) - from));
  });
  bar.querySelector('.view-tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const list = [...bar.querySelectorAll('.view-tabs [data-tab]')];
    const i = list.findIndex((x) => x.dataset.tab === active);
    const n = list[(i + (e.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length];
    n.focus(); n.click();
  });
  enhance(bar);
  if (active !== 'main') draw(0);
  return {
    body: alt,
    tab: () => active,
    redraw: () => { if (active !== 'main') draw(0); },
    show: (id) => bar.querySelector(`.view-tabs [data-tab="${id}"]`)?.click(),
    setCount: (id, n) => { const c = bar.querySelector(`[data-tab="${id}"] .count`); if (c) c.textContent = n; },
  };
}

/** Put a primary action into the inspector footer, after the Back button. */
export function setFoot(html, bind) {
  const foot = els.insp.querySelector('.insp-foot');
  if (!foot) return null;
  foot.querySelectorAll(':scope > :not(.back)').forEach((n) => n.remove());
  foot.insertAdjacentHTML('beforeend', html);
  bind?.(foot);
  return foot;
}

/** Step bar. steps: [{label, status, locked, done}] */
export function renderStepBar(host, steps, currentIndex, onPick) {
  host.innerHTML = `<ol class="stepbar">${steps.map((s, i) => `<li>
    <button type="button" data-i="${i}" ${s.locked ? 'aria-disabled="true"' : ''} ${i === currentIndex ? 'aria-current="step"' : ''} class="${s.done ? 'done' : ''}" ${s.locked ? `data-tip="${esc(s.locked)}"` : ''}>
      <span class="dot">${s.done && i !== currentIndex ? I.check : s.locked ? I.lock : i + 1}</span>
      <span class="txt"><span class="lbl">${esc(s.label)}</span><span class="st">${esc(s.status || '')}</span></span>
    </button></li>`).join('')}</ol>`;
  const now = host.querySelector('[aria-current]');
  if (now && host.scrollWidth > host.clientWidth) host.scrollLeft = now.offsetLeft - (host.clientWidth - now.offsetWidth) / 2;
  host.querySelector('.stepbar').onclick = (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    if (b.getAttribute('aria-disabled') === 'true') { b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake'); return; }
    onPick(+b.dataset.i);
  };
}
