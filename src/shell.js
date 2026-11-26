import './styles/base.css';
import { asset, CONFIG } from './config.js';

export const ICONS = {
  github: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.39-5.27 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z"/></svg>',
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 8h16M4 16h16"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>',
  arrow: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v12m0 0-4.5-4.5M12 16l4.5-4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>',
  external: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3H3.5A.5.5 0 0 0 3 3.5v9a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5V10M9 3h4v4M13 3 7.5 8.5"/></svg>',
};

export const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#116b3d"/><path d="M6 23.5c3.2 0 4.2-.6 5.6-4.2 1.6-4.2 2.4-9.8 4.6-9.8s2.9 5.6 4.5 9.8c1.4 3.6 2.5 4.2 5.3 4.2" fill="none" stroke="#f1f2ec" stroke-width="2.2" stroke-linecap="round"/><circle cx="16.2" cy="9.6" r="2.1" fill="#d4e8c2"/></svg>`;

const LINKS = [
  ['explore/', 'Explore'],
  ['studio/', 'Studio'],
  ['contribute/', 'Contribute'],
  ['about/', 'About'],
];

export function mountShell({ page, night = false } = {}) {
  const here = (href) => (page && href.startsWith(page) ? ' aria-current="page"' : '');
  const nav = document.createElement('header');
  nav.className = `nav${night ? ' on-night' : ''}`;
  nav.innerHTML = `
    <div class="wrap">
      <a class="brand" href="${asset('')}" aria-label="PhenoAI 2.0 home">${LOGO}<span>PhenoAI</span><span class="ver">2.0</span></a>
      <nav class="nav-links" aria-label="Main">${LINKS.map(([h, l]) => `<a href="${asset(h)}"${here(h)}>${l}</a>`).join('')}</nav>
      <div class="nav-cta">
        <a class="icon-btn" href="${CONFIG.repo}" aria-label="Source code on GitHub" rel="noopener">${ICONS.github}</a>
        ${page === 'studio/' ? '' : `<a class="btn sm accent" href="${asset('studio/')}">Open Studio</a>`}
      </div>
      <button class="icon-btn menu-btn" type="button" aria-expanded="false" aria-controls="menu-sheet" aria-label="Open menu">${ICONS.menu}</button>
    </div>`;
  document.body.prepend(nav);

  const sheet = document.createElement('div');
  sheet.className = 'sheet-menu';
  sheet.id = 'menu-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', 'Menu');
  sheet.innerHTML = `<button class="icon-btn sheet-close" type="button" aria-label="Close menu">${ICONS.close}</button>
    ${LINKS.map(([h, l]) => `<a href="${asset(h)}"${here(h)}>${l}</a>`).join('')}
    <a class="btn accent" href="${asset('studio/')}">Open Studio</a>`;
  document.body.append(sheet);
  const btn = nav.querySelector('.menu-btn');
  const setOpen = (open) => {
    sheet.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    document.documentElement.style.overflow = open ? 'hidden' : '';
    if (open) sheet.querySelector('a')?.focus();
    else btn.focus();
  };
  btn.addEventListener('click', () => setOpen(!sheet.classList.contains('open')));
  sheet.querySelector('.sheet-close').addEventListener('click', () => setOpen(false));
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheet.classList.contains('open')) setOpen(false); });

  const skip = document.createElement('a');
  skip.className = 'skip';
  skip.href = '#main';
  skip.textContent = 'Skip to content';
  document.body.prepend(skip);

  const onScroll = () => nav.classList.toggle('scrolled', scrollY > 8);
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();
  return nav;
}

export function mountFooter() {
  const f = document.createElement('footer');
  f.className = 'footer night';
  f.innerHTML = `
    <div class="wrap">
      <div class="cols">
        <div>
          <a class="brand" href="${asset('')}">${LOGO}<span>PhenoAI</span><span class="ver">2.0</span></a>
          <p class="pitch">An open pipeline for phenocam imagery that runs in the browser. Images stay on your device unless you choose to contribute them.</p>
        </div>
        <div><h2>Use</h2><ul>
          <li><a href="${asset('studio/')}">Studio</a></li>
          <li><a href="${asset('explore/')}">Explore the map</a></li>
          <li><a href="${asset('contribute/')}">Contribute a camera</a></li>
        </ul></div>
        <div><h2>Project</h2><ul>
          <li><a href="${asset('about/')}#method">Method</a></li>
          <li><a href="${asset('about/')}#cite">How to cite</a></li>
          <li><a href="${asset('about/')}#contact">Contact &amp; feedback</a></li>
        </ul></div>
        <div><h2>Code</h2><ul>
          <li><a href="${CONFIG.repo}" rel="noopener">PhenoAI 2.0 on GitHub</a></li>
          <li><a href="${CONFIG.package}" rel="noopener">Python package</a></li>
          <li><a href="${CONFIG.repo}/issues" rel="noopener">Report an issue</a></li>
        </ul></div>
      </div>
      <div class="base">
        <span>© ${new Date().getFullYear()} PhenoAI contributors · MIT licence</span>
        <span>Network data: PhenoCam Network, AmeriFlux, ORNL DAAC MODIS, Open-Meteo / ERA5</span>
      </div>
    </div>`;
  document.body.append(f);
}

let toastHost;
export function toast(message, { error = false, ms = 3800 } = {}) {
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.className = 'toasts';
    toastHost.setAttribute('role', 'status');
    toastHost.setAttribute('aria-live', 'polite');
    document.body.append(toastHost);
  }
  const el = document.createElement('div');
  el.className = `toast${error ? ' error' : ''}`;
  el.textContent = message;
  toastHost.append(el);
  setTimeout(() => { el.classList.add('leaving'); setTimeout(() => el.remove(), 240); }, ms);
}

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Form delivery shared by the contact, feedback and contribution forms. */
export async function sendForm(subject, fields) {
  const res = await fetch(CONFIG.formEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ _subject: subject, _template: 'table', _captcha: 'false', ...fields }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || String(data.success) !== 'true') throw new Error(data.message || `The form service answered ${res.status}.`);
  return data;
}
