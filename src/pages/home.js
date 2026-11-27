import { mountShell, mountFooter, reducedMotion, esc, LOGO, fetchWithTimeout } from '../shell.js';
import { asset } from '../config.js';
import '../styles/home.css';
import { dayNumber } from '../engine/series.js';
import { analyze } from '../engine/analyze.js';
import { mountOrb } from '../studio/orb.js';

const reduced = reducedMotion();
mountShell({ page: '' });
mountFooter();

const getJSON = (p) => fetchWithTimeout(asset(p)).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (t) => { const d = new Date(t * 864e5); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const whenVisible = (el, margin = '200px') => new Promise((res) => {
  const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { io.disconnect(); res(); } }, { rootMargin: margin });
  io.observe(el);
});
function watchVisible(el, cb, margin = '0px') {
  new IntersectionObserver(([e]) => cb(e.isIntersecting), { rootMargin: margin }).observe(el);
}

// ---- one sample season shared by every section ----------------------------------------
const sampleP = (async () => {
  const [st, man] = await Promise.all([getJSON('data/stations/kvk-p2.json'), getJSON('demo/kvk-p2/manifest.json')]);
  const frames = man.files.map((f) => {
    const m = f.match(/(\d{4})_(\d{2})_(\d{2})_(\d{2})_(\d{2})/);
    return { f, t: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 864e5 };
  });
  const t0 = Math.floor(frames[0].t), t1 = Math.ceil(frames[frames.length - 1].t);
  const pts = st.dates.map((d, i) => ({ t: dayNumber(d), v: st.gcc_90[i] })).filter((p) => p.t >= t0 && p.t <= t1 && Number.isFinite(p.v));
  const res = analyze(pts, { uncertainty: false, models: ['beck', 'gauss', 'gam'] });
  const fits = res.seasons.map((s) => ({ season: s, fit: s.fits[s.best] }));
  const fitted = (t) => {
    for (const { fit } of fits) {
      if (t >= fit.gridX[0] && t <= fit.gridX[fit.gridX.length - 1]) {
        const i = fit.gridX.findIndex((g) => g >= t);
        return fit.gridY[Math.max(0, i)];
      }
    }
    return null;
  };
  const stageAt = (t) => {
    for (const { fit } of fits) {
      const m = fit.metrics;
      if (m.sos == null || m.eos == null) continue;
      const lead = 25, tail = 20;
      if (t < m.sos - lead || t > m.eos + tail) continue;
      if (t < m.sos) return 0.1 * ((t - (m.sos - lead)) / lead);
      if (t < m.pos) return 0.1 + 0.35 * ((t - m.sos) / (m.pos - m.sos));
      if (t < m.eos) return 0.45 + 0.4 * ((t - m.pos) / (m.eos - m.pos));
      return 0.85 + 0.15 * ((t - m.eos) / tail);
    }
    return 0.02;
  };
  const stageName = (t) => {
    for (const { fit } of fits) {
      const m = fit.metrics;
      if (m.sos == null || t < m.sos - 10 || t > m.eos + 10) continue;
      return t < m.sos ? 'before SOS' : t < m.pos - 6 ? 'green-up' : t <= m.pos + 6 ? 'peak (POS)' : t < m.eos ? 'senescence' : 'after EOS';
    }
    return 'between seasons';
  };
  const near = (t) => pts.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a), pts[0]);
  return { pts, frames, man, res, fits, fitted, stageAt, stageName, near, t0, t1 };
})();

const img = (f) => asset(`demo/kvk-p2/${f}`);

// ---- hero: a faux Studio that runs the chain once a loop ----------------------------------
const CURSOR = '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 2.5v13.2l3.6-3.4 2.4 5.4 2.3-1-2.4-5.3 5-.2z" fill="#0f1211" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>';

async function heroDemo() {
  const host = document.querySelector('#demo');
  const s = await sampleP;
  const thumbs = Array.from({ length: 12 }, (_, i) => s.frames[Math.round((i / 11) * (s.frames.length - 1))]);
  const ref = s.frames[118];
  const roi = s.man.roi;
  const W = 400, H = 230, pl = 34, pr = 10, pt = 26, pb = 22;
  const vs = s.pts.map((p) => p.v);
  const lo = Math.min(...vs) - 0.005, hi = Math.max(...vs) + 0.005;
  const X = (t) => pl + ((t - s.t0) / (s.t1 - s.t0)) * (W - pl - pr);
  const Y = (v) => pt + (1 - (v - lo) / (hi - lo)) * (H - pt - pb);
  const curve = s.fits.map(({ fit }) => fit.gridX.map((t, i) => `${i ? 'L' : 'M'}${X(t).toFixed(1)} ${Y(fit.gridY[i]).toFixed(1)}`).join('')).join('');
  const marks = s.fits.flatMap(({ fit }) => [['SOS', fit.metrics.sos, '#15803d'], ['POS', fit.metrics.pos, '#0f1211'], ['EOS', fit.metrics.eos, '#c2621a']]).filter(([, t]) => t != null);
  const sos = s.fits[0].fit.metrics.sos;
  host.innerHTML = `<div class="fx" aria-hidden="true">
    <div class="fx-bar">${LOGO}<b>Rice and wheat, KVK Dhanauri</b><span class="grow"></span><span class="fx-bar-line" style="width:40px"></span></div>
    <div class="fx-steps">${['Load', 'Clean', 'Area', 'Extract', 'Fit', 'Phenology'].map((n, i) => `${i ? '<b></b>' : ''}<span data-s="${i}"><i>${i + 1}</i>${n}</span>`).join('')}</div>
    <div class="fx-body">
      <div class="fx-side"><p class="ttl" id="fx-ttl">Load</p><div class="fx-stat"><span id="fx-lbl">Images</span><b id="fx-num">0</b></div>
        <span class="fx-bar-line" style="width:82%"></span><span class="fx-bar-line" style="width:64%"></span><span class="fx-bar-line" style="width:72%"></span>
        <div class="fx-btn" id="fx-btn">Continue</div></div>
      <div class="fx-main">
        <div class="fx-scene" data-scene="load"><div class="fx-thumbs">${thumbs.map((f) => `<img src="${img(f.f)}" alt="" loading="lazy" decoding="async">`).join('')}</div></div>
        <div class="fx-scene" data-scene="area"><div class="fx-frame"><img src="${img(ref.f)}" alt="" decoding="async"><svg viewBox="0 0 1 1" preserveAspectRatio="none"><polygon id="fx-poly" points="" fill="rgba(34,197,94,0.18)" stroke="#4ade80" stroke-width="0.008" vector-effect="non-scaling-stroke" style="stroke-width:2.5px"/></svg></div></div>
        <div class="fx-scene" data-scene="fit"><svg class="fx-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          ${[0, 0.5, 1].map((k) => `<line x1="${pl}" x2="${W - pr}" y1="${pt + k * (H - pt - pb)}" y2="${pt + k * (H - pt - pb)}" stroke="rgb(15 18 17 / 0.08)"/>`).join('')}
          <text x="${pl - 6}" y="${pt + 4}" text-anchor="end" font-size="9" font-family="Geist Mono Variable, monospace" fill="#69716d">${hi.toFixed(2)}</text>
          <text x="${pl - 6}" y="${H - pb + 3}" text-anchor="end" font-size="9" font-family="Geist Mono Variable, monospace" fill="#69716d">${lo.toFixed(2)}</text>
          <g id="fx-dots">${s.pts.map((p) => `<circle cx="${X(p.t).toFixed(1)}" cy="${Y(p.v).toFixed(1)}" r="1.8" fill="#7f9a88" opacity="0"/>`).join('')}</g>
          <path id="fx-curve" d="${curve}" fill="none" stroke="#0f6b3a" stroke-width="2.4" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/>
          <g id="fx-marks">${marks.map(([l, t, c]) => `<g opacity="0" style="transition:opacity 300ms"><line x1="${X(t)}" x2="${X(t)}" y1="${pt}" y2="${H - pb}" stroke="${c}" stroke-dasharray="3 3"/><rect x="${X(t) - 15}" y="${pt - 16}" width="30" height="14" rx="4" fill="${c}"/><text x="${X(t)}" y="${pt - 6}" text-anchor="middle" font-size="9" font-weight="600" font-family="Geist Mono Variable, monospace" fill="#fff">${l}</text></g>`).join('')}</g>
          ${MONTHS.map((m, i) => { const t = Date.UTC(2025, 5 + i, 1) / 864e5; return t <= s.t1 ? `<text x="${X(t)}" y="${H - 6}" text-anchor="middle" font-size="9" font-family="Geist Mono Variable, monospace" fill="#69716d">${MONTHS[(5 + i) % 12]}</text>` : ''; }).join('')}
        </svg><div class="fx-chip" id="fx-chip" style="right:16px;bottom:44px">SOS ${fmtDay(sos).replace(/ \d{4}$/, '')}, ±2 days</div></div>
        <div class="fx-busy" id="fx-busy"><div><canvas id="fx-orb"></canvas>Fitting 7 models to 2 seasons</div></div>
      </div>
    </div>
    <div class="fx-cursor" id="fx-cursor">${CURSOR}</div>
  </div>`;
  const fx = host.querySelector('.fx');
  const $ = (q) => fx.querySelector(q);
  mountOrb($('#fx-orb'), { size: 28 });
  const cursor = $('#fx-cursor');
  const scene = (name) => fx.querySelectorAll('.fx-scene').forEach((el) => el.classList.toggle('on', el.dataset.scene === name));
  const step = (i) => fx.querySelectorAll('.fx-steps span').forEach((el) => { const k = +el.dataset.s; el.classList.toggle('on', k === i); el.classList.toggle('done', k < i); });
  const side = (ttl, lbl, num, btn = 'Continue') => { $('#fx-ttl').textContent = ttl; $('#fx-lbl').textContent = lbl; $('#fx-num').textContent = num; $('#fx-btn').textContent = btn; };
  const at = (el, fx0 = 0.5, fy0 = 0.5) => { const a = fx.getBoundingClientRect(), r = el.getBoundingClientRect(); return [r.left - a.left + r.width * fx0, r.top - a.top + r.height * fy0]; };
  const move = async (x, y, ms = 900) => { cursor.style.transition = `transform ${ms}ms var(--ease)`; cursor.style.transform = `translate(${x - 3}px, ${y - 3}px)`; await sleep(ms); };
  const click = async () => { cursor.classList.add('press'); await sleep(140); cursor.classList.remove('press'); };
  const press = async () => { const [x, y] = at($('#fx-btn')); await move(x, y, 800); $('#fx-btn').classList.add('press'); await click(); $('#fx-btn').classList.remove('press'); };
  const count = async (el, to, ms) => { const t0 = performance.now(); while (true) { const k = Math.min(1, (performance.now() - t0) / ms); el.textContent = Math.round(to * (1 - (1 - k) ** 3)).toLocaleString('en'); if (k >= 1) break; await sleep(30); } };

  let visible = false;
  watchVisible(host, (v) => { visible = v; });
  const gate = async () => { while (!visible || document.hidden) await sleep(250); };

  const final = () => {
    step(5); scene('fit'); side('Phenology', 'Start of season', fmtDay(sos).replace(/ \d{4}$/, ''), 'Download results');
    fx.querySelectorAll('#fx-dots circle').forEach((c) => c.setAttribute('opacity', '0.85'));
    $('#fx-curve').setAttribute('stroke-dashoffset', '0');
    fx.querySelectorAll('#fx-marks g').forEach((g) => g.setAttribute('opacity', '1'));
    $('#fx-chip').classList.add('on');
    cursor.style.opacity = '0';
  };
  if (reduced) { final(); return; }
  cursor.style.transform = 'translate(80%, 80%)';
  const poly = roi.map(([x, y]) => [x, y]);
  for (;;) {
    await gate();
    // load
    step(0); scene('load'); side('Load', 'Images', '0');
    fx.querySelectorAll('.fx-thumbs img').forEach((im) => im.classList.remove('in'));
    $('#fx-poly').setAttribute('points', '');
    fx.querySelectorAll('#fx-dots circle').forEach((c) => c.setAttribute('opacity', '0'));
    $('#fx-curve').style.transition = 'none'; $('#fx-curve').setAttribute('stroke-dashoffset', '1');
    fx.querySelectorAll('#fx-marks g').forEach((g) => g.setAttribute('opacity', '0'));
    $('#fx-chip').classList.remove('on');
    await sleep(300);
    const ims = [...fx.querySelectorAll('.fx-thumbs img')];
    count($('#fx-num'), 174, 1300);
    for (const im of ims) { im.classList.add('in'); await sleep(90); }
    await sleep(500);
    await press();
    step(1); side('Clean', 'Kept', '157');
    await sleep(900);
    await press();
    // area
    step(2); scene('area'); side('Area', 'Corners', '0');
    await sleep(500);
    const frame = $('.fx-frame');
    const pts = [];
    for (const [x, y] of poly) {
      const r = frame.getBoundingClientRect(), a = fx.getBoundingClientRect();
      await move(r.left - a.left + x * r.width, r.top - a.top + y * r.height, 650);
      await click();
      pts.push(`${x},${y}`);
      $('#fx-poly').setAttribute('points', pts.join(' '));
      $('#fx-num').textContent = pts.length;
    }
    await sleep(600);
    await press();
    // extract and fit
    step(3); scene('fit'); side('Extract', 'Days', '0');
    const dots = [...fx.querySelectorAll('#fx-dots circle')];
    count($('#fx-num'), dots.length, 1200);
    for (let i = 0; i < dots.length; i += 6) { dots.slice(i, i + 6).forEach((c) => c.setAttribute('opacity', '0.85')); await sleep(30); }
    await sleep(400);
    await press();
    step(4); side('Fit', 'Models', '7');
    $('#fx-busy').classList.add('on');
    await sleep(1500);
    $('#fx-busy').classList.remove('on');
    $('#fx-curve').style.transition = 'stroke-dashoffset 1400ms var(--ease)';
    $('#fx-curve').setAttribute('stroke-dashoffset', '0');
    await sleep(1300);
    for (const g of fx.querySelectorAll('#fx-marks g')) { g.setAttribute('opacity', '1'); await sleep(140); }
    step(5); side('Phenology', 'Start of season', fmtDay(sos).replace(/ \d{4}$/, ''), 'Download results');
    $('#fx-chip').classList.add('on');
    await move(...at($('#fx-chip'), 0.3, 0.5), 900);
    await sleep(3200);
  }
}

// ---- tagline, word by word ----------------------------------------------------------------------------
function reveal() {
  const el = document.querySelector('#reveal-text');
  el.innerHTML = el.textContent.split(' ').map((w) => `<span class="w">${esc(w)}</span>`).join(' ');
  if (reduced) { el.querySelectorAll('.w').forEach((w) => w.classList.add('lit')); return; }
  const words = [...el.querySelectorAll('.w')];
  let raf = 0;
  const update = () => {
    raf = 0;
    const line = innerHeight * 0.72;
    for (const w of words) w.classList.toggle('lit', w.getBoundingClientRect().top < line);
  };
  let on = false;
  watchVisible(el, (v) => { on = v; if (v) update(); }, '100px');
  addEventListener('scroll', () => { if (on && !raf) raf = requestAnimationFrame(update); }, { passive: true });
}

// ---- isometric mechanism: frames, the area cut through them, values onto a curve -----------------------------
async function mechanism() {
  const fig = document.querySelector('#mech');
  await whenVisible(fig, '400px');
  const s = await sampleP;
  const N = 8;
  const picks = Array.from({ length: N }, (_, i) => s.frames[Math.round(((i + 0.5) / N) * (s.frames.length - 1))]);
  const c = Math.cos(Math.PI / 6), sn = 0.5;
  const W = 150, H = 112, gap = 44, wallY = W + 70, zScale = 900;
  const iso = (x, y, z) => [(x - y) * c, (x + y) * sn - z];
  const P = (x, y, z) => iso(x, y, z).map((v) => v.toFixed(1)).join(',');
  const vals = picks.map((f) => s.near(f.t).v);
  const vmin = Math.min(...s.pts.map((p) => p.v)) - 0.01;
  const zOf = (v) => (v - vmin) * zScale;
  const xOf = (t) => ((t - s.t0) / (s.t1 - s.t0)) * gap * (N - 1) + gap * 0.5;
  const roi = s.man.roi;
  const roiPts = (x) => roi.map(([u, v]) => [x, W - u * W, H - v * H]);
  const cent = (x) => { const r = roiPts(x); return [x, r.reduce((a, p) => a + p[1], 0) / r.length, r.reduce((a, p) => a + p[2], 0) / r.length]; };
  // viewBox from the extents
  const corners = [iso(0, W, 0), iso(gap * N + 60, 0, H + 20), iso(gap * N + 60, wallY + 10, 0), iso(0, 0, H + 10), iso(0, wallY, 0), iso(gap * N + 40, wallY, zOf(Math.max(...vals)) + 30)];
  const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
  const vb = [Math.min(...xs) - 16, Math.min(...ys) - 24, Math.max(...xs) - Math.min(...xs) + 32, Math.max(...ys) - Math.min(...ys) + 48];
  const curvePts = s.pts.filter((_, i) => i % 2 === 0).map((p) => P(xOf(p.t), wallY, zOf(p.v))).join(' ');
  const fitPath = s.fits.map(({ fit }) => fit.gridX.filter((_, i) => i % 2 === 0).map((t, i) => `${i ? 'L' : 'M'}${P(xOf(t), wallY, zOf(fit.gridY[fit.gridX.indexOf(t)]))}`).join('')).join('');
  const planes = picks.map((f, i) => {
    const x = gap * (i + 0.5);
    const m = `matrix(${c} ${-sn} 0 1 ${(c * (x - W)).toFixed(2)} ${(sn * (x + W) - H).toFixed(2)})`;
    const edge = [[x, 0, 0], [x, W, 0], [x, W, H], [x, 0, H]].map((p) => P(...p)).join(' ');
    return `<g class="iso-plane" data-i="${i}">
      <image href="${img(f.f)}" width="${W}" height="${H}" preserveAspectRatio="none" transform="${m}"/>
      <polygon points="${edge}" fill="none" class="iso-hair"/>
      <polygon class="iso-roi" points="${roiPts(x).map((p) => P(...p)).join(' ')}"/></g>`;
  }).join('');
  // the cut: hairlines through matching ROI corners of the first and last frame
  const first = roiPts(gap * 0.5), last = roiPts(gap * (N - 0.5));
  const prism = first.map((p, k) => `<line class="iso-hair green" x1="${iso(...p)[0]}" y1="${iso(...p)[1]}" x2="${iso(...last[k])[0]}" y2="${iso(...last[k])[1]}"/>`).join('');
  const drops = picks.map((f, i) => {
    const x = gap * (i + 0.5);
    const [cx, cy, cz] = cent(x);
    const a = iso(cx, cy, cz), b = iso(xOf(f.t), wallY, zOf(vals[i]));
    return `<g class="iso-drop-g" data-i="${i}"><line class="iso-drop" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/><circle class="iso-dot" cx="${b[0]}" cy="${b[1]}" r="3.5" fill="#16a34a"/></g>`;
  }).join('');
  const wallEdge = [[0, wallY, 0], [gap * N, wallY, 0], [gap * N, wallY, zOf(Math.max(...vals)) + 20], [0, wallY, zOf(Math.max(...vals)) + 20]].map((p) => P(...p)).join(' ');
  const axis = [[0, 0, 0], [gap * N + 30, 0, 0]].map((p) => iso(...p));
  fig.innerHTML = `<svg viewBox="${vb.join(' ')}" role="img" aria-label="Eight daily frames in isometric view with the crop area cut through all of them; each frame drops one value onto the season curve">
    <polygon points="${wallEdge}" fill="rgb(15 18 17 / 0.025)" class="iso-hair faint"/>
    <polyline points="${curvePts}" fill="none" class="iso-hair faint"/>
    <path d="${fitPath}" fill="none" stroke="#0f6b3a" stroke-width="1.6"/>
    <line x1="${axis[0][0]}" y1="${axis[0][1]}" x2="${axis[1][0]}" y2="${axis[1][1]}" class="iso-hair faint"/>
    <text class="iso-label" x="${axis[1][0] + 6}" y="${axis[1][1] + 4}">time</text>
    ${planes}${prism}${drops}
    <text class="iso-label" x="${iso(0, wallY, 0)[0]}" y="${iso(0, wallY, 0)[1] + 34}">daily GCC and fitted curve</text>
  </svg>`;
  const svg = fig.querySelector('svg');
  const date = document.querySelector('#mr-date'), gcc = document.querySelector('#mr-gcc'), stg = document.querySelector('#mr-stage');
  let active = -1;
  const set = (i) => {
    if (i === active) return;
    active = i;
    svg.querySelectorAll('.iso-plane').forEach((g) => { const k = +g.dataset.i; g.classList.toggle('on', k === i); g.style.opacity = k > i ? '0.18' : '1'; });
    svg.querySelectorAll('.iso-drop-g').forEach((g) => { const k = +g.dataset.i; g.style.opacity = k <= i ? '1' : '0'; g.querySelector('circle').setAttribute('r', k === i ? '6' : '3.5'); });
    date.textContent = fmtDay(picks[i].t);
    gcc.textContent = vals[i].toFixed(3);
    stg.textContent = s.stageName(picks[i].t);
  };
  set(0);
  let hold = 0;
  const pick = (e) => {
    const r = svg.getBoundingClientRect();
    const k = Math.max(0, Math.min(N - 1, Math.floor(((e.clientX - r.left) / r.width) * N)));
    set(k);
    hold = performance.now() + 5000;
  };
  fig.addEventListener('pointermove', pick);
  fig.addEventListener('pointerdown', pick);
  if (reduced) { set(N - 1); return; }
  let vis = false;
  watchVisible(fig, (v) => { vis = v; });
  setInterval(() => { if (vis && performance.now() > hold && !document.hidden) set((active + 1) % N); }, 1300);
}

// ---- one year in 3D, driven by the measured curve -------------------------------------------------------
async function year() {
  const section = document.querySelector('#year');
  await whenVisible(section, '300px');
  const s = await sampleP;
  const span = s.t1 - s.t0;
  const tAt = (p) => s.t0 + p * span;
  const imgA = document.querySelector('#yr-a'), imgB = document.querySelector('#yr-b');
  document.querySelector('#yr-roi').innerHTML = `<polygon points="${s.man.roi.map(([x, y]) => `${x},${y}`).join(' ')}" fill="rgba(34,197,94,0.16)" stroke="#4ade80" vector-effect="non-scaling-stroke" style="stroke-width:2px"/>`;
  // the scrub track: daily values, fitted curve, months
  const curveSvg = document.querySelector('#yr-curve');
  const vs = s.pts.map((p) => p.v);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  curveSvg.setAttribute('viewBox', '0 0 1000 100');
  const cx = (t) => ((t - s.t0) / span) * 1000, cy = (v) => 96 - ((v - lo) / (hi - lo)) * 92;
  curveSvg.innerHTML = `${s.pts.map((p) => `<circle cx="${cx(p.t).toFixed(1)}" cy="${cy(p.v).toFixed(1)}" r="1.6" fill="#a8bcae" vector-effect="non-scaling-stroke"/>`).join('')}
    ${s.fits.map(({ fit }) => `<path d="${fit.gridX.map((t, i) => `${i ? 'L' : 'M'}${cx(t).toFixed(1)} ${cy(fit.gridY[i]).toFixed(1)}`).join('')}" fill="none" stroke="#0f6b3a" stroke-width="2" vector-effect="non-scaling-stroke"/>`).join('')}`;
  const months = [];
  for (let k = 0; k < 13; k++) { const d = new Date(s.t0 * 864e5); const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, 1) / 864e5; if (t >= s.t0 && t <= s.t1) months.push(MONTHS[new Date(t * 864e5).getUTCMonth()]); }
  document.querySelector('#yr-months').innerHTML = months.map((m) => `<span>${m}</span>`).join('');

  const scrub = document.querySelector('#yr-scrub');
  const hair = document.querySelector('#yr-hair');
  const dateEl = document.querySelector('#yr-date'), gccEl = document.querySelector('#yr-gcc'), stageEl = document.querySelector('#yr-stage'), cap = document.querySelector('#yr-cap');
  let lastI = -1;
  let progress = 0.18;
  const show = (p) => {
    progress = p;
    const t = tAt(p);
    const f = s.frames.findIndex((x) => x.t >= t);
    const i = Math.max(0, (f < 0 ? s.frames.length : f) - 1);
    if (i !== lastI) {
      imgA.src = img(s.frames[i].f);
      imgB.src = img(s.frames[Math.min(s.frames.length - 1, i + 1)].f);
      lastI = i;
    }
    const a = s.frames[i].t, b = s.frames[Math.min(s.frames.length - 1, i + 1)].t;
    imgB.style.opacity = b > a ? String(Math.max(0, Math.min(1, (t - a) / (b - a)))) : '0';
    const w = scrub.clientWidth - 24;
    hair.style.transform = `translateX(${(p * w).toFixed(1)}px)`;
    scrub.setAttribute('aria-valuenow', String(Math.round(p * 1000)));
    scrub.setAttribute('aria-valuetext', fmtDay(t));
    dateEl.textContent = fmtDay(t).replace(/ \d{4}$/, '');
    const v = s.fitted(t) ?? s.near(t).v;
    gccEl.textContent = v.toFixed(3);
    stageEl.textContent = s.stageName(t);
    cap.textContent = s.frames[i].f.replace(/\.webp$/, '');
  };
  show(progress);

  let field = null;
  const canvas = document.querySelector('#field');
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) throw new Error('no webgl2');
    const { createFieldScene } = await import('../three/field-scene.js');
    const curve = Array.from({ length: 365 }, (_, k) => s.fitted(tAt(k / 364)) ?? s.near(tAt(k / 364)).v);
    let first = true;
    field = createFieldScene(canvas, {
      curve, reduced, start: progress,
      stageAt: (p) => s.stageAt(tAt(p)),
      onFrame: (p) => { if (first) { first = false; document.querySelector('#field-poster').classList.add('gone'); } if (!dragging) show(p); },
    });
    watchVisible(section, (v) => (v && !document.hidden ? field.start() : field.stop()));
    document.addEventListener('visibilitychange', () => (document.hidden ? field.stop() : field.start()));
  } catch {
    canvas.remove();
    // without WebGL the photo stays and the frames still play
    if (!reduced) {
      let vis = false;
      watchVisible(section, (v) => { vis = v; });
      let last = performance.now();
      const tick = (now) => { if (vis && !dragging) show((progress + (now - last) / 26000) % 1); last = now; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }
  }

  // drag with a velocity spring and rubber band at both ends
  let dragging = false;
  let vel = 0, lastX = 0, lastT = 0;
  const toP = (clientX) => { const r = scrub.getBoundingClientRect(); return (clientX - r.left - 12) / (r.width - 24); };
  const band = (p) => (p < 0 ? p * 0.3 : p > 1 ? 1 + (p - 1) * 0.3 : p);
  const apply = (p) => { const q = band(p); show(Math.max(0, Math.min(1, q))); hair.style.transform = `translateX(${(q * (scrub.clientWidth - 24)).toFixed(1)}px)`; field?.setProgress(Math.max(0, Math.min(1, q)), 6000); };
  scrub.addEventListener('pointerdown', (e) => {
    dragging = true; scrub.classList.add('drag'); scrub.setPointerCapture(e.pointerId);
    lastX = e.clientX; lastT = performance.now(); vel = 0;
    apply(toP(e.clientX));
  });
  scrub.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const now = performance.now();
    vel = 0.8 * vel + 0.2 * ((e.clientX - lastX) / Math.max(1, now - lastT));
    lastX = e.clientX; lastT = now;
    apply(toP(e.clientX));
  });
  const release = (e) => {
    if (!dragging) return;
    scrub.classList.remove('drag');
    let p = toP(e.clientX);
    let v = (vel / (scrub.clientWidth - 24)) * 16;
    const step = () => {
      // spring towards the nearest bound when outside, coast with friction inside
      if (p < 0 || p > 1) { const target = p < 0 ? 0 : 1; v = (v + (target - p) * 0.18) * 0.72; } else v *= 0.9;
      p += v;
      apply(p);
      if (Math.abs(v) > 0.0004 || p < -0.001 || p > 1.001) requestAnimationFrame(step);
      else { apply(Math.max(0, Math.min(1, p))); dragging = false; }
    };
    requestAnimationFrame(step);
  };
  scrub.addEventListener('pointerup', release);
  scrub.addEventListener('pointercancel', release);
  scrub.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -1 / 365, ArrowRight: 1 / 365, PageDown: -30 / 365, PageUp: 30 / 365 }[e.key];
    if (d == null) return;
    e.preventDefault();
    const p = Math.max(0, Math.min(1, progress + d * (e.shiftKey ? 7 : 1)));
    show(p); field?.setProgress(p, 8000);
  });
}

// ---- paper collage ------------------------------------------------------------------------------------------
async function collage() {
  const host = document.querySelector('#collage');
  await whenVisible(host, '400px');
  const s = await sampleP;
  const cells = [];
  const colors = ['#16a34a', '#f59e0b', '#38bdf8', '#e879f9', '#f43f5e'];
  for (let i = 0; i < 26; i++) {
    const x = 18 + (i % 7) * 34 + ((i * 37) % 11), y = 20 + Math.floor(i / 7) * 26 + ((i * 53) % 9);
    cells.push(`<ellipse cx="${x}" cy="${y}" rx="${14 + (i % 3) * 3}" ry="${11 + (i % 4) * 2}" fill="${colors[Math.floor((x / 260) * 5) % 5]}" opacity="0.82"/>`);
  }
  const fit = s.fits[1]?.fit || s.fits[0].fit;
  const xs = fit.gridX, ys = fit.gridY;
  const lo = Math.min(...ys), hi = Math.max(...ys);
  const X = (t) => 10 + ((t - xs[0]) / (xs[xs.length - 1] - xs[0])) * 240, Y = (v) => 96 - ((v - lo) / (hi - lo)) * 80;
  const path = xs.map((t, i) => `${i ? 'L' : 'M'}${X(t).toFixed(1)} ${Y(ys[i]).toFixed(1)}`).join('');
  const m = fit.metrics;
  const tangent = (t, dir) => { const i = xs.findIndex((g) => g >= t); const k = (ys[Math.min(xs.length - 1, i + 3)] - ys[Math.max(0, i - 3)]) / (xs[Math.min(xs.length - 1, i + 3)] - xs[Math.max(0, i - 3)]); const x0 = X(t), y0 = Y(ys[i]); const dx = 28 * dir; return `<line x1="${x0 - dx}" y1="${y0 + (k * dx * (xs[xs.length - 1] - xs[0])) / 240 * 80 / (hi - lo)}" x2="${x0 + dx}" y2="${y0 - (k * dx * (xs[xs.length - 1] - xs[0])) / 240 * 80 / (hi - lo)}" stroke="#0f1211" stroke-width="1" stroke-dasharray="3 2"/>`; };
  host.innerHTML = `
    <article class="paper p1"><p class="jr">Ecological Informatics 88, 103134 (2025)</p>
      <h3><a href="https://doi.org/10.1016/j.ecoinf.2025.103134" rel="noopener">PhenoAI: a deep learning Python framework to process close-range time-lapse PhenoCam data</a></h3>
      <p class="au">Kumar, Khare and Rossi</p>
      <svg viewBox="0 0 260 120" role="img" aria-label="Vegetation mask split into five k-means regions"><rect width="260" height="120" rx="4" fill="#eef1ee"/>${cells.join('')}<text x="250" y="114" text-anchor="end" font-size="10" font-family="Geist Mono Variable, monospace" fill="#0f1211">k = 5</text></svg>
      <p class="note-line">Five image quality filters, CNN vegetation mask, k-means ROIs (k = 5), double logistic fit with SOS and EOS at a relative amplitude threshold.</p></article>
    <span class="tape t1" aria-hidden="true"></span>
    <article class="paper p2"><p class="jr">Ecological Informatics 96, 103821 (2026)</p>
      <h3><a href="https://doi.org/10.1016/j.ecoinf.2026.103821" rel="noopener">Evaluation of PlanetScope and Sentinel-2 derived wheat crop phenology using infrared-enabled PhenoCam and field observations</a></h3>
      <p class="au">Kumar et al.</p>
      <svg viewBox="0 0 260 110" role="img" aria-label="Double logistic curve with tangents at start and end of season"><rect width="260" height="110" rx="4" fill="#eef1ee"/><path d="${path}" fill="none" stroke="#0f6b3a" stroke-width="2"/>${m.sos ? tangent(m.sos, 1) : ''}${m.eos ? tangent(m.eos, 1) : ''}
        ${m.sos ? `<circle cx="${X(m.sos)}" cy="${Y(ys[xs.findIndex((g) => g >= m.sos)])}" r="3.5" fill="#15803d"/><text x="${X(m.sos) - 6}" y="104" font-size="9" font-family="Geist Mono Variable, monospace" fill="#15803d">SOS</text>` : ''}
        ${m.eos ? `<circle cx="${X(m.eos)}" cy="${Y(ys[xs.findIndex((g) => g >= m.eos)])}" r="3.5" fill="#c2621a"/><text x="${X(m.eos) - 6}" y="104" font-size="9" font-family="Geist Mono Variable, monospace" fill="#c2621a">EOS</text>` : ''}</svg>
      <p class="note-line">k = 20 with four central ROIs, white panel calibration, daily 90th percentile, 3-day moving average and NDVI from the infrared channel.</p></article>
    <span class="tape t2" aria-hidden="true"></span>
    <figure class="scrap s1"><img src="${img(s.frames[150].f)}" alt="Wheat at the KVK station in February" loading="lazy"></figure>`;
}

// ---- data services with 3D icons ------------------------------------------------------------------------------
function dataList() {
  const rows = [
    ['weather', 'ERA5 reanalysis', 'Daily air temperature, precipitation, shortwave radiation, VPD, reference ET₀ and soil moisture.', 'Open-Meteo'],
    ['sun', 'NASA POWER', 'Daily PAR, solar radiation, relative humidity and root-zone soil wetness.', 'NASA Langley'],
    ['satellite', 'MODIS', 'NDVI, EVI, GPP, LAI, FPAR, land surface temperature and ET for the site pixel.', 'ORNL DAAC'],
    ['camera', 'PhenoCam Network', '1,095 camera sites; daily GCC series for 55 regions of interest ready to fit.', 'Northern Arizona University'],
    ['tower', 'AmeriFlux', '860 eddy covariance towers, with the nearest to your site listed by distance.', 'Berkeley Lab'],
    ['stack', 'Station archive', 'RGB, IR and NDVI images from the PhenoAI towers, streamed by date range.', 'Amazon S3'],
  ];
  document.querySelector('#data-list').innerHTML = rows.map(([icon, name, what, who]) => `<li>
    <picture><source srcset="${asset(`icons/${icon}.avif`)}" type="image/avif"><img src="${asset(`icons/${icon}.webp`)}" alt="" width="72" height="72" loading="lazy" decoding="async"></picture>
    <div><b>${name}</b><span>${what}</span></div><small>${who}</small></li>`).join('');
}

// ---- stations carousel: drag, coast, and resist past either end -------------------------------------------------
async function stationsRow() {
  const track = document.querySelector('#st-track');
  const row = document.querySelector('#st-row');
  const list = await getJSON('data/stations.json');
  row.innerHTML = list.map((s) => `<a class="st-item" href="${asset(`explore/?station=${s.id}`)}" draggable="false">
    <picture><source srcset="${asset(s.image.replace(/\.jpg$/, '.avif'))}" type="image/avif"><img src="${asset(s.image.replace(/\.jpg$/, '.webp'))}" alt="Camera view at ${esc(s.name)}" loading="lazy" decoding="async"></picture>
    <div><b>${esc(s.name)}</b><span>${esc(s.ecosystem)}. ${esc(s.region)}.</span></div></a>`).join('');
  let x = 0, v = 0, down = null, moved = 0, raf = 0;
  const min = () => Math.min(0, track.clientWidth - row.scrollWidth - parseFloat(getComputedStyle(track).paddingLeft) * 2);
  const place = () => { row.style.transform = `translateX(${x.toFixed(1)}px)`; };
  const settle = () => {
    cancelAnimationFrame(raf);
    const step = () => {
      const lo = min();
      if (x > 0 || x < lo) { const target = x > 0 ? 0 : lo; v = (v + (target - x) * 0.12) * 0.7; } else v *= 0.94;
      x += v;
      place();
      if (Math.abs(v) > 0.1 || x > 0.5 || x < lo - 0.5) raf = requestAnimationFrame(step);
      else { x = Math.max(lo, Math.min(0, x)); place(); }
    };
    raf = requestAnimationFrame(step);
  };
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    cancelAnimationFrame(raf);
    down = { x: e.clientX, start: x, t: performance.now(), last: e.clientX };
    moved = 0; v = 0;
    track.setPointerCapture(e.pointerId);
    track.classList.add('drag');
  });
  track.addEventListener('pointermove', (e) => {
    if (!down) return;
    const d = e.clientX - down.x;
    moved = Math.max(moved, Math.abs(d));
    let nx = down.start + d;
    const lo = min();
    if (nx > 0) nx *= 0.35;
    if (nx < lo) nx = lo + (nx - lo) * 0.35;
    const now = performance.now();
    v = 0.7 * v + 0.3 * ((e.clientX - down.last) / Math.max(1, now - down.t)) * 16;
    down.last = e.clientX; down.t = now;
    x = nx;
    place();
  });
  const up = () => { if (!down) return; down = null; track.classList.remove('drag'); settle(); };
  track.addEventListener('pointerup', up);
  track.addEventListener('pointercancel', up);
  track.addEventListener('click', (e) => { if (moved > 6) { e.preventDefault(); e.stopPropagation(); } }, true);
  track.addEventListener('keydown', (e) => {
    const d = { ArrowRight: -416, ArrowLeft: 416 }[e.key];
    if (!d) return;
    e.preventDefault();
    v = d / 9;
    settle();
  });
  addEventListener('resize', () => { x = Math.max(min(), Math.min(0, x)); place(); });
}

heroDemo().catch(() => {});
reveal();
mechanism().catch(() => {});
year().catch(() => {});
collage().catch(() => {});
dataList();
stationsRow().catch(() => {});
