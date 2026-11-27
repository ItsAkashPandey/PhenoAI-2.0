// The Studio frame: step bar, inspector (left), stage (centre) and dock (bottom).
// Steps only describe what goes where; this module owns layout, tabs, resizing
// and the direction-aware transitions between steps and tabs.

import { esc, enhance, I } from '../shell.js';

const LS = 'phenoai-studio-layout';
const layout = { insp: 360, dock: 260, dockOpen: true, ...(JSON.parse(localStorage.getItem(LS) || '{}')) };
const save = () => { try { localStorage.setItem(LS, JSON.stringify(layout)); } catch { /* private mode */ } };
const tabMemory = new Map(); // `${stepId}:${area}` -> tab id

let els = null;
let current = { stepId: null, index: -1 };

export function initFrame() {
  els = {
    root: document.querySelector('#studio'),
    insp: document.querySelector('#insp'),
    stage: document.querySelector('#stage'),
    dock: document.querySelector('#dock'),
    rzInsp: document.querySelector('#rz-insp'),
    rzDock: document.querySelector('#rz-dock'),
  };
  applyLayout();
  resizer(els.rzInsp, {
    axis: 'x', min: 280, max: () => Math.min(600, innerWidth * 0.45), get: () => layout.insp,
    set: (v) => { layout.insp = v; applyLayout(); }, reset: () => { layout.insp = 360; applyLayout(); save(); }, done: save,
  });
  resizer(els.rzDock, {
    axis: 'y', invert: true, min: 120, max: () => Math.max(200, els.root.clientHeight * 0.7), get: () => layout.dock,
    set: (v) => { layout.dock = v; layout.dockOpen = true; applyLayout(); }, reset: () => { layout.dock = 260; applyLayout(); save(); }, done: save,
  });
  addEventListener('resize', () => applyLayout());
}

function applyLayout() {
  els.root.style.setProperty('--insp-w', `${layout.insp}px`);
  els.root.style.setProperty('--dock-h', `${layout.dockOpen ? layout.dock : 44}px`);
  els.root.classList.toggle('dock-closed', !layout.dockOpen);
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
  els.stage.replaceChildren();
  els.stage.className = 'stage';
  els.stage.scrollTop = 0;
  slide(els.stage, dir);
  return {
    dir,
    stage: els.stage,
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

/** Dock. spec: { tabs:[{id,label,count}], tab, body(tabId, host), actions: html } or null to hide. */
function dock(spec) {
  if (!spec) {
    els.root.classList.add('no-dock');
    els.dock.replaceChildren();
    return null;
  }
  els.root.classList.remove('no-dock');
  const tabs = spec.tabs;
  let active = spec.tab || remembered('dock', tabs);
  els.dock.innerHTML = `
    <div class="dock-head">
      <div class="tabs dock-tabs" role="tablist" aria-label="Results">${tabs.map((t) => `<button type="button" role="tab" aria-selected="${t.id === active}" data-tab="${t.id}">${esc(t.label)}${t.count != null ? `<span class="count">${t.count}</span>` : ''}</button>`).join('')}</div>
      <div class="dock-actions">${spec.actions || ''}<button class="icon-btn dock-toggle" type="button" aria-expanded="${layout.dockOpen}" data-tip="${layout.dockOpen ? 'Collapse panel' : 'Expand panel'}" aria-label="${layout.dockOpen ? 'Collapse' : 'Expand'} results panel">${layout.dockOpen ? I.minus : I.plus}</button></div>
    </div>
    <div class="dock-body" role="tabpanel"></div>`;
  const body = els.dock.querySelector('.dock-body');
  const draw = (d) => {
    body.replaceChildren();
    spec.body(active, body);
    enhance(body);
    slide(body, d);
  };
  els.dock.querySelector('.dock-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    if (!layout.dockOpen) { layout.dockOpen = true; applyLayout(); save(); syncToggle(); }
    if (b.dataset.tab === active) return;
    const from = tabs.findIndex((t) => t.id === active);
    active = b.dataset.tab;
    tabMemory.set(`${current.stepId}:dock`, active);
    els.dock.querySelectorAll('.dock-tabs [data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    enhance(els.dock);
    draw(Math.sign(tabs.findIndex((t) => t.id === active) - from));
  });
  const syncToggle = () => {
    const t = els.dock.querySelector('.dock-toggle');
    t.setAttribute('aria-expanded', String(layout.dockOpen));
    t.dataset.tip = layout.dockOpen ? 'Collapse panel' : 'Expand panel';
    t.innerHTML = layout.dockOpen ? I.minus : I.plus;
  };
  els.dock.querySelector('.dock-toggle').addEventListener('click', () => { layout.dockOpen = !layout.dockOpen; applyLayout(); save(); syncToggle(); });
  enhance(els.dock);
  draw(0);
  return { body, tab: () => active, redraw: () => draw(0) };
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
  host.querySelector('.stepbar').onclick = (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    if (b.getAttribute('aria-disabled') === 'true') { b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake'); return; }
    onPick(+b.dataset.i);
  };
}
