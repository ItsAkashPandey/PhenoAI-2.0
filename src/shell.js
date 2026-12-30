import './styles/base.css';
import { asset, CONFIG } from './config.js';
import { I } from './icons.js';
import { backendReady, submit, warm } from './backend.js';

export { I };

/** A camera lens that holds one season: the green-up, peak and senescence of a fitted curve. */
export const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#0f6b3a"/><circle cx="16" cy="16" r="10.2" fill="none" stroke="#fff" stroke-width="2.2"/><path d="M8.6 19.6c2.6 0 3.3-.4 4.4-3.3 1-2.6 1.6-4.3 3-4.3s2 1.7 3 4.3c1.1 2.9 1.8 3.3 4.4 3.3" fill="none" stroke="#9fe0b6" stroke-width="2.2" stroke-linecap="round"/><circle cx="24.6" cy="7.4" r="1.6" fill="#fff"/></svg>`;

const LINKS = [
  ['studio/', 'Studio'],
  ['explore/', 'Map'],
  ['about/', 'Method'],
  ['contribute/', 'Add a camera'],
];

export function mountShell({ page, dark = false } = {}) {
  const here = (href) => (page && href.startsWith(page) ? ' aria-current="page"' : '');
  const skip = document.createElement('a');
  skip.className = 'skip';
  skip.href = '#main';
  skip.textContent = 'Skip to content';
  document.body.prepend(skip);

  const nav = document.createElement('header');
  nav.className = `nav${dark ? ' dark' : ''}`;
  nav.innerHTML = `
    <a class="brand" href="${asset('')}" aria-label="PhenoAI home">${LOGO}<span>PhenoAI</span><span class="ver">2.0</span></a>
    <nav class="nav-links" aria-label="Main">${LINKS.map(([h, l]) => `<a href="${asset(h)}"${here(h)}>${l}</a>`).join('')}</nav>
    <div class="nav-cta">
      <a class="icon-btn hide-sm" href="${CONFIG.repo}" aria-label="Source code on GitHub" data-tip="Source code" rel="noopener">${I.github}</a>
      <a class="btn sm plain hide-sm nav-account" href="${asset('account/')}"${here('account/')}>Sign in</a>
      ${page === 'studio/' ? '' : `<a class="btn sm accent hide-sm" href="${asset('studio/')}">Open Studio</a>`}
      <button class="icon-btn menu-btn" type="button" aria-expanded="false" aria-controls="menu-sheet" aria-label="Open menu"><span class="bars"><i></i><i></i></span></button>
    </div>`;
  skip.after(nav);

  const sheet = document.createElement('div');
  sheet.className = 'sheet-menu';
  sheet.id = 'menu-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', 'Menu');
  sheet.innerHTML = `<a href="${asset('')}">Home</a>${LINKS.map(([h, l]) => `<a href="${asset(h)}"${here(h)}>${l}</a>`).join('')}
    <a class="nav-account" href="${asset('account/')}"${here('account/')}>Sign in</a>
    <a class="btn lg accent" href="${asset('studio/')}">Open Studio</a>`;
  nav.after(sheet);
  const btn = nav.querySelector('.menu-btn');
  const setOpen = (open) => {
    sheet.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    document.documentElement.style.overflow = open ? 'hidden' : '';
    if (open) sheet.querySelector('a')?.focus();
  };
  btn.addEventListener('click', () => setOpen(!sheet.classList.contains('open')));
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheet.classList.contains('open')) { setOpen(false); btn.focus(); } });
  enhance(document);
  if (backendReady()) {
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 600));
    idle(async () => {
      const { onUser } = await import('./backend.js');
      onUser((u) => document.querySelectorAll('.nav-account').forEach((a) => { a.textContent = u ? (u.displayName?.split(' ')[0] || 'Account') : 'Sign in'; }));
    });
  }
  return nav;
}

// The next page starts loading when a link is hovered or pressed, and files already seen stay in the browser.
addEventListener('load', () => {
  if (HTMLScriptElement.supports?.('speculationrules')) {
    const rules = document.createElement('script');
    rules.type = 'speculationrules';
    rules.textContent = JSON.stringify({ prefetch: [{ where: { and: [{ href_matches: `${asset('')}*` }, { not: { href_matches: `${asset('admin/')}*` } }] }, eagerness: 'moderate' }] });
    document.head.append(rules);
  }
  if (import.meta.env.PROD) navigator.serviceWorker?.register(asset('sw.js')).catch(() => {});
});

/** Light dismiss for a modal <dialog>: closedby="any" where supported, a backdrop-click check elsewhere. */
export function lightDismiss(dialog) {
  dialog.setAttribute('closedby', 'any');
  if ('closedBy' in HTMLDialogElement.prototype) return;
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (r.top <= e.clientY && e.clientY <= r.bottom && r.left <= e.clientX && e.clientX <= r.right) return;
    dialog.close();
  });
}

/** ?perf on any page shows LCP, CLS and INP as measured in this browser. */
function perfOverlay() {
  if (!new URLSearchParams(location.search).has('perf') || !('PerformanceObserver' in window)) return;
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:99;background:#0f1211;color:#fff;font:12px/18px ui-monospace,monospace;padding:8px 12px;border-radius:8px';
  document.body.append(box);
  const v = { LCP: null, CLS: 0, INP: null };
  const draw = () => { box.textContent = `LCP ${v.LCP == null ? '…' : `${Math.round(v.LCP)} ms`}  CLS ${v.CLS.toFixed(3)}  INP ${v.INP == null ? '…' : `${Math.round(v.INP)} ms`}`; };
  const obs = (type, fn) => { try { new PerformanceObserver((l) => { l.getEntries().forEach(fn); draw(); }).observe({ type, buffered: true }); } catch { /* not supported */ } };
  obs('largest-contentful-paint', (e) => { v.LCP = e.startTime; });
  obs('layout-shift', (e) => { if (!e.hadRecentInput) v.CLS += e.value; });
  obs('event', (e) => { if (e.interactionId) v.INP = Math.max(v.INP || 0, e.duration); });
  draw();
}
addEventListener('load', perfOverlay);

export function mountFooter() {
  const f = document.createElement('footer');
  f.className = 'footer on-stage';
  f.innerHTML = `
    <div class="wrap">
      <div class="top">
        <div>
          <a class="brand" href="${asset('')}">${LOGO}<span>PhenoAI</span></a>
          <p class="pitch">Open-source processing of close-range phenocam images: quality filtering, regions of interest, vegetation indices, curve fitting and phenological dates.</p>
        </div>
        <div><h2>Use</h2><ul>
          <li><a href="${asset('studio/')}">Studio</a></li>
          <li><a href="${asset('studio/')}?sample=1">Sample season</a></li>
          <li><a href="${asset('explore/')}">Map of cameras</a></li>
        </ul></div>
        <div><h2>Research</h2><ul>
          <li><a href="${asset('about/')}#method">Method</a></li>
          <li><a href="${asset('about/')}#cite">How to cite</a></li>
          <li><a href="${asset('contribute/')}">Add a camera</a></li>
        </ul></div>
        <div><h2>Project</h2><ul>
          <li><a href="${CONFIG.repo}" rel="noopener">Source code</a></li>
          <li><a href="${CONFIG.package}" rel="noopener">Python package</a></li>
          <li><a href="${asset('about/')}#contact">Contact</a></li>
          <li><a href="mailto:${CONFIG.contactEmail}">${CONFIG.contactEmail}</a></li>
        </ul></div>
      </div>
      <div class="legal"><span>© ${new Date().getFullYear()} PhenoAI contributors. MIT licence.</span>
        <span><a href="${asset('about/')}#privacy">Privacy</a>&emsp;<a href="${asset('about/')}#data">Data licences</a></span></div>
      <div class="word" aria-hidden="true">PhenoAI</div>
    </div>`;
  document.body.append(f);
}

// ---- toasts --------------------------------------------------------------------
let toastHost;
export function toast(message, { error = false, ms = 3800, action = null } = {}) {
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.className = 'toasts';
    toastHost.setAttribute('role', 'status');
    toastHost.setAttribute('aria-live', 'polite');
    document.body.append(toastHost);
  }
  const el = document.createElement('div');
  el.className = `toast${error ? ' error' : ''}`;
  el.append(document.createTextNode(message));
  const close = () => { el.classList.add('leaving'); setTimeout(() => el.remove(), 220); };
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.onclick = () => { action.run(); close(); };
    el.append(b);
  }
  toastHost.append(el);
  setTimeout(close, action ? ms + 2000 : ms);
}

// ---- tooltips: the first waits, the next ones open at once --------------------------
let tipEl = null;
let tipTimer = 0;
let warmUntil = 0;
function tipShow(target) {
  const text = target.getAttribute('data-tip');
  if (!text) return;
  if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'tip'; tipEl.setAttribute('role', 'tooltip'); document.body.append(tipEl); }
  const kbd = target.getAttribute('data-kbd');
  tipEl.innerHTML = `${esc(text)}${kbd ? `<kbd>${esc(kbd)}</kbd>` : ''}`;
  const r = target.getBoundingClientRect();
  tipEl.classList.remove('show');
  tipEl.style.left = '0px'; tipEl.style.top = '0px';
  const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
  const below = r.top < th + 16;
  const x = Math.min(innerWidth - tw - 8, Math.max(8, r.left + r.width / 2 - tw / 2));
  const y = below ? r.bottom + 8 : r.top - th - 8;
  tipEl.style.left = `${x}px`; tipEl.style.top = `${y}px`;
  tipEl.style.setProperty('--origin', below ? 'top center' : 'bottom center');
  requestAnimationFrame(() => tipEl.classList.add('show'));
}
function tipHide() {
  clearTimeout(tipTimer);
  if (tipEl?.classList.contains('show')) warmUntil = performance.now() + 300;
  tipEl?.classList.remove('show');
}
document.addEventListener('pointerover', (e) => {
  const t = e.target.closest?.('[data-tip]');
  if (!t || e.pointerType === 'touch') return;
  clearTimeout(tipTimer);
  if (performance.now() < warmUntil || tipEl?.classList.contains('show')) tipShow(t);
  else tipTimer = setTimeout(() => tipShow(t), 500);
});
document.addEventListener('pointerout', (e) => { if (e.target.closest?.('[data-tip]')) tipHide(); });
document.addEventListener('focusin', (e) => { const t = e.target.closest?.('[data-tip]'); if (t && t.matches(':focus-visible')) tipShow(t); });
document.addEventListener('focusout', tipHide);
document.addEventListener('pointerdown', tipHide, true);

// ---- segmented thumbs and tab ink that slide instead of jumping -----------------------
export function enhance(root = document) {
  root.querySelectorAll('.seg').forEach((seg) => {
    let thumb = seg.querySelector(':scope > .seg-thumb');
    if (!thumb) { thumb = document.createElement('span'); thumb.className = 'seg-thumb'; thumb.setAttribute('aria-hidden', 'true'); seg.prepend(thumb); }
    const place = (instant) => {
      const on = seg.querySelector('button[aria-pressed="true"]');
      if (!on) { thumb.style.opacity = '0'; return; }
      if (instant) thumb.style.transition = 'none';
      thumb.style.opacity = '1';
      thumb.style.width = `${on.offsetWidth}px`;
      thumb.style.transform = `translateX(${on.offsetLeft}px)`;
      if (instant) { thumb.offsetWidth; thumb.style.transition = ''; }
    };
    if (!seg._seg) {
      seg._seg = true;
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b || !seg.contains(b) || seg.dataset.manual != null) return;
        seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        place(false);
      });
      new ResizeObserver(() => place(true)).observe(seg);
    }
    place(true);
  });
  root.querySelectorAll('.tabs').forEach((tabs) => {
    let ink = tabs.querySelector(':scope > .ink');
    if (!ink) { ink = document.createElement('span'); ink.className = 'ink'; ink.setAttribute('aria-hidden', 'true'); tabs.append(ink); }
    const on = tabs.querySelector('[aria-selected="true"]');
    if (on) ink.style.transform = `translateX(${on.offsetLeft}px) scaleX(${on.offsetWidth})`;
  });
  root.querySelectorAll('input.range').forEach(fillRange);
}

export function fillRange(r) {
  const lo = +r.min || 0, hi = +r.max || 100;
  r.style.setProperty('--fill', `${((+r.value - lo) / (hi - lo)) * 100}%`);
  if (!r._fill) { r._fill = true; r.addEventListener('input', () => fillRange(r)); }
}

/** Shake a control that holds a wrong value, and mark it invalid. */
export function shake(el) {
  if (!el) return;
  el.classList.remove('shake');
  void el.offsetWidth;
  el.classList.add('shake');
  if (el.getAnimations().length) el.addEventListener('animationend', () => el.classList.remove('shake'), { once: true });
  else setTimeout(() => el.classList.remove('shake'), 600);
}

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const debounce = (fn, ms = 200) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/** fetch with a timeout, so a slow service never hangs the page. */
export async function fetchWithTimeout(url, { timeout = 20000, ...opts } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    return await fetch(url, { ...opts, signal: opts.signal || ctrl.signal });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`${new URL(url, location.href).host} did not answer within ${Math.round(timeout / 1000)} s.`);
    throw err;
  } finally {
    clearTimeout(t);
  }
}

/** Email copy of a form through FormSubmit; works once the inbox owner has activated it. */
async function emailForm(subject, fields) {
  // FormSubmit sometimes takes over a minute to answer, so wait longer than for data services;
  // keepalive lets the copy finish even if the person leaves the page
  const res = await fetchWithTimeout(CONFIG.formEndpoint, {
    timeout: 90000,
    keepalive: true,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ _subject: subject, _template: 'table', _captcha: 'false', ...fields }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || String(data.success) !== 'true') throw new Error(data.message || `The form service answered ${res.status}.`);
  return data;
}

/**
 * Contact, feedback and camera forms. With sign-in set up, the form is stored in the
 * admin inbox (about a second) and the person is told at once; the email copy goes out
 * in the background. Without it, or if the inbox write fails, the email is waited for.
 */
export async function sendForm(type, subject, fields) {
  const email = emailForm(subject, fields);
  if (backendReady()) {
    try {
      await submit(type, subject, fields);
      email.catch(() => {});
      return;
    } catch { /* fall back to the email copy */ }
  }
  await email;
}

// a form getting focus starts loading the inbox SDK, so the send itself is quick
addEventListener('focusin', (e) => { if (e.target.closest?.('form')) warm(); }, { passive: true });
