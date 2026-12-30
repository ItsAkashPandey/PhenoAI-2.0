import { mountShell, mountFooter, reducedMotion, esc, LOGO, fetchWithTimeout, lightDismiss } from '../shell.js';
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

const ICON_PAUSE = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3v10M11 3v10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const ICON_PLAY = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5v9l7-4.5z" fill="currentColor"/></svg>';
/** A visible pause control for content that moves on its own; the label says what a press does. */
function pauseButton(btn, what, onChange) {
  let paused = false;
  const sync = () => { btn.innerHTML = paused ? ICON_PLAY : ICON_PAUSE; btn.setAttribute('aria-label', `${paused ? 'Play' : 'Pause'} the ${what}`); };
  btn.hidden = false;
  btn.addEventListener('click', () => { paused = !paused; sync(); onChange(paused); });
  sync();
  return () => paused;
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
  const m0 = s.fits[0].fit.metrics;
  host.innerHTML = `<div class="fx-stage" role="img" aria-label="Animated preview of the Studio: loading images, drawing the ROI, fitting curves and extracting SOS"><div class="fx">
    <div class="fx-bar">${LOGO}<b>Rice and wheat, KVK Dhanauri</b><span class="grow"></span><span class="fx-bar-line" style="width:40px"></span></div>
    <div class="fx-steps">${['Load', 'Clean', 'Area', 'Extract', 'Fit', 'Phenology'].map((n, i) => `${i ? '<b></b>' : ''}<span data-s="${i}"><i>${i + 1}</i>${n}</span>`).join('')}</div>
    <div class="fx-body">
      <div class="fx-side"><p class="ttl" id="fx-ttl">Load</p><div class="fx-stat"><span id="fx-lbl">Images</span><b id="fx-num">0</b></div>
        <span class="fx-bar-line" style="width:82%"></span><span class="fx-bar-line" style="width:64%"></span><span class="fx-bar-line" style="width:72%"></span>
        <div class="fx-btn" id="fx-btn">Continue</div></div>
      <div class="fx-main">
        <div class="fx-scene" data-scene="load"><div class="fx-thumbs">${thumbs.map((f) => `<img src="${img(f.f)}" alt="" decoding="async">`).join('')}</div></div>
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
  </div>
  <div class="fx-float roi" id="fx-roi"><span class="k">ROI</span><b>Crop field</b><span>12.4% of frame, k = 20</span><i style="--w:62%"></i></div>
  <div class="fx-float res" id="fx-res"><span class="k">Season 2025</span>
    <dl>${[['SOS', m0.sos, '#15803d'], ['POS', m0.pos, '#0f1211'], ['EOS', m0.eos, '#c2621a']].filter(([, t]) => t != null).map(([l, t, c]) => `<div><dt style="color:${c}">${l}</dt><dd>${fmtDay(t).replace(/ \d{4}$/, '')}</dd></div>`).join('')}</dl>
    <span>Double logistic, R² 0.96</span></div>
  </div>`;
  const fx = host.querySelector('.fx');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'anim-toggle';
  host.append(toggle);
  const isPaused = pauseButton(toggle, 'demo animation', () => {});
  tilt(host);
  const $ = (q) => fx.querySelector(q);
  mountOrb($('#fx-orb'), { size: 28 });
  const cursor = $('#fx-cursor');
  const scene = (name) => fx.querySelectorAll('.fx-scene').forEach((el) => el.classList.toggle('on', el.dataset.scene === name));
  const step = (i) => fx.querySelectorAll('.fx-steps span').forEach((el) => { const k = +el.dataset.s; el.classList.toggle('on', k === i); el.classList.toggle('done', k < i); });
  const side = (ttl, lbl, num, btn = 'Continue') => { $('#fx-ttl').textContent = ttl; $('#fx-lbl').textContent = lbl; $('#fx-num').textContent = num; $('#fx-btn').textContent = btn; };
  const at = (el, fx0 = 0.5, fy0 = 0.5) => { const a = fx.getBoundingClientRect(), r = el.getBoundingClientRect(); return [r.left - a.left + r.width * fx0, r.top - a.top + r.height * fy0]; };
  const move = async (x, y, ms = 900) => { if (reduced) { await sleep(ms * 0.6); return; } cursor.style.transition = `transform ${ms}ms var(--ease)`; cursor.style.transform = `translate(${x - 3}px, ${y - 3}px)`; await sleep(ms); };
  const click = async () => { cursor.classList.add('press'); await sleep(140); cursor.classList.remove('press'); };
  const press = async () => { const [x, y] = at($('#fx-btn')); await move(x, y, 800); $('#fx-btn').classList.add('press'); await click(); $('#fx-btn').classList.remove('press'); };
  const count = async (el, to, ms) => { const t0 = performance.now(); while (true) { const k = Math.min(1, (performance.now() - t0) / ms); el.textContent = Math.round(to * (1 - (1 - k) ** 3)).toLocaleString('en'); if (k >= 1) break; await sleep(30); } };

  let visible = false;
  watchVisible(host, (v) => { visible = v; });
  const gate = async () => { while (!visible || document.hidden || isPaused()) await sleep(250); };

  const final = () => {
    step(5); scene('fit'); side('Phenology', 'Start of season', fmtDay(sos).replace(/ \d{4}$/, ''), 'Download results');
    fx.querySelectorAll('#fx-dots circle').forEach((c) => c.setAttribute('opacity', '0.85'));
    $('#fx-curve').setAttribute('stroke-dashoffset', '0');
    fx.querySelectorAll('#fx-marks g').forEach((g) => g.setAttribute('opacity', '1'));
    $('#fx-chip').classList.add('on');
    $('#fx-roi').classList.add('on');
    $('#fx-res').classList.add('on');
    cursor.style.opacity = '0';
  };
  // the finished result is shown until the demo scrolls into view, so it is never an empty frame
  final();
  // with reduced motion the steps still change, but the pointer does not travel across the demo
  if (!reduced) {
    cursor.style.opacity = '';
    cursor.style.transform = 'translate(80%, 80%)';
  }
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
    $('#fx-roi').classList.remove('on');
    $('#fx-res').classList.remove('on');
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
    $('#fx-roi').classList.add('on');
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
    $('#fx-res').classList.add('on');
    await move(...at($('#fx-chip'), 0.3, 0.5), 900);
    await sleep(3200);
  }
}

/** Tilt the demo towards the pointer on a spring, so a quick flick keeps its speed and settles. */
function tilt(host) {
  const stage = host.querySelector('.fx-stage');
  const base = { x: 9, y: -15 };
  const cur = { x: base.x, y: base.y, vx: 0, vy: 0 };
  const target = { ...base };
  let raf = 0;
  const apply = () => { stage.style.transform = `rotateX(${cur.x.toFixed(2)}deg) rotateY(${cur.y.toFixed(2)}deg) rotateZ(1deg)`; };
  const tick = () => {
    for (const k of ['x', 'y']) {
      const v = k === 'x' ? 'vx' : 'vy';
      cur[v] = (cur[v] + (target[k] - cur[k]) * 0.08) * 0.8;
      cur[k] += cur[v];
    }
    apply();
    raf = Math.abs(cur.vx) + Math.abs(cur.vy) + Math.abs(target.x - cur.x) + Math.abs(target.y - cur.y) > 0.02 ? requestAnimationFrame(tick) : 0;
  };
  apply();
  if (reduced || !matchMedia('(pointer: fine)').matches) return;
  const hero = host.closest('.hero');
  hero.addEventListener('pointermove', (e) => {
    const r = host.getBoundingClientRect();
    const nx = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (r.width / 2 + 200)));
    const ny = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (r.height / 2 + 200)));
    target.y = base.y + nx * 9;
    target.x = base.x - ny * 6;
    if (!raf) raf = requestAnimationFrame(tick);
  });
  hero.addEventListener('pointerleave', () => { target.x = base.x; target.y = base.y; if (!raf) raf = requestAnimationFrame(tick); });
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

  let dragging = false; // read by the field's first frame, so it must exist before the scene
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
      cropAt: (p) => { const m = new Date(tAt(p) * 864e5).getUTCMonth(); return m >= 5 && m <= 9 ? 'rice' : 'wheat'; },
      onFrame: (p) => { if (first) { first = false; document.querySelector('#field-poster').classList.add('gone'); } if (!dragging) show(p); },
    });
    let onScreen = false;
    const isPaused = pauseButton(document.querySelector('#field-toggle'), 'season animation', (p) => (p || !onScreen ? field.stop() : field.start()));
    const run = () => (onScreen && !document.hidden && !isPaused() ? field.start() : field.stop());
    watchVisible(section, (v) => { onScreen = v; run(); });
    document.addEventListener('visibilitychange', run);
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
const PAPERS = [
  { id: 'phenoai-2025', cls: 'p1', jr: 'Ecological Informatics 88, 103134 (2025)', doi: 'https://doi.org/10.1016/j.ecoinf.2025.103134',
    title: 'PhenoAI: a deep learning Python framework to process close-range time-lapse PhenoCam data', au: 'Kumar, Khare and Rossi',
    note: 'Quality filters, CNN vegetation mask, k-means ROIs (k = 5), indices and a double logistic fit, shown on the Simoncouche boreal forest site.' },
  { id: 'wheat-2026', cls: 'p2', jr: 'Ecological Informatics 96, 103821 (2026)', doi: 'https://doi.org/10.1016/j.ecoinf.2026.103821',
    title: 'Evaluation of PlanetScope and Sentinel-2 derived wheat crop phenology using infrared-enabled PhenoCam and field observations', au: 'Kumar et al.',
    note: 'Wheat at KVK Dhanauri: k = 20 ROIs, GCC, NDVI and RGBVI, double logistic SOS, POS and EOS, and their errors against PlanetScope and Sentinel-2.' },
];
const pic = (id, w, alt, lazy = true) => `<picture><source type="image/avif" srcset="${asset(`papers/${id}-900.avif`)} 900w, ${asset(`papers/${id}-1600.avif`)} 1600w" sizes="${w}"><img src="${asset(`papers/${id}-900.webp`)}" srcset="${asset(`papers/${id}-900.webp`)} 900w, ${asset(`papers/${id}-1600.webp`)} 1600w" sizes="${w}" alt="${esc(alt)}" ${lazy ? 'loading="lazy"' : ''} decoding="async"></picture>`;
const CLOSE = '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5 5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

function collage() {
  const host = document.querySelector('#collage');
  host.innerHTML = PAPERS.map((p) => `
    <article class="paper ${p.cls}">
      <span class="tape" aria-hidden="true"></span>
      <p class="jr">${p.jr}</p>
      <h3><a href="${p.doi}" rel="noopener">${esc(p.title)}</a></h3>
      <p class="au">${esc(p.au)}</p>
      <button class="ga" type="button" data-ga="${p.id}" aria-label="Enlarge the graphical abstract">${pic(p.id, '(max-width: 900px) 92vw, 640px', `Graphical abstract: ${p.title}`)}</button>
      <p class="note-line">${esc(p.note)}</p>
    </article>`).join('');
  const dlg = document.createElement('dialog');
  dlg.className = 'lightbox';
  dlg.setAttribute('aria-label', 'Graphical abstract');
  lightDismiss(dlg);
  document.body.append(dlg);
  host.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ga]');
    if (!b) return;
    const p = PAPERS.find((x) => x.id === b.dataset.ga);
    dlg.innerHTML = `<figure>${pic(p.id, '96vw', `Graphical abstract: ${p.title}`, false)}<figcaption><span>${esc(p.au)}, ${p.jr}</span><a href="${p.doi}" rel="noopener">Open the paper</a></figcaption></figure><form method="dialog"><button class="icon-btn lb-close" aria-label="Close">${CLOSE}</button></form>`;
    dlg.showModal();
  });
}

// ---- data services with 3D icons ------------------------------------------------------------------------------
function dataList() {
  const rows = [
    ['weather', 'ERA5 reanalysis', 'Daily air temperature, precipitation, shortwave radiation, VPD, reference ET₀ and soil moisture.', 'Open-Meteo'],
    ['sun', 'NASA POWER', 'Daily PAR, solar radiation, relative humidity and root-zone soil wetness.', 'NASA Langley'],
    ['satellite', 'MODIS', 'NDVI, EVI, GPP, LAI, FPAR, land surface temperature and ET for the site pixel.', 'ORNL DAAC'],
    ['camera', 'PhenoCam Network', 'Over 1,000 cameras in 36 countries, searchable by crop, species and country, with daily GCC series ready to fit.', 'Northern Arizona University'],
    ['tower', 'AmeriFlux', 'More than 850 eddy covariance towers, with the nearest to your site listed by distance.', 'Berkeley Lab'],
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
  const markers = document.querySelector('#st-markers');
  const status = document.querySelector('#st-status');
  const prev = document.querySelector('#st-prev'), next = document.querySelector('#st-next');
  const list = await getJSON('data/stations.json');
  row.innerHTML = list.map((s, i) => `<div class="st-slide" role="group" aria-roledescription="slide" aria-label="${i + 1} of ${list.length}">
    <a class="st-item" href="${asset(`explore/?station=${s.id}`)}" draggable="false">
    <picture><source srcset="${asset(s.image.replace(/\.jpg$/, '.avif'))}" type="image/avif"><img src="${asset(s.image.replace(/\.jpg$/, '.webp'))}" alt="Camera view at ${esc(s.name)}" loading="lazy" decoding="async"></picture>
    <div><b>${esc(s.name)}</b><span>${esc(s.ecosystem)}. ${esc(s.region)}.</span></div></a></div>`).join('');
  markers.innerHTML = list.map((s, i) => `<button type="button" class="st-marker-dot" data-i="${i}" aria-label="${esc(s.name)}"></button>`).join('');
  const slides = [...row.children];
  const dots = [...markers.children];

  // The row is a native horizontal scroller (touch and trackpad momentum, snap points).
  // Controls only start scrolling; state is read back from the scroll position.
  const max = () => track.scrollWidth - track.clientWidth;
  const pad = () => parseFloat(getComputedStyle(row).paddingLeft) || 0;
  const leftOf = (i) => Math.min(max(), Math.max(0, slides[i].offsetLeft - pad()));
  const nearest = () => {
    const x = track.scrollLeft;
    if (x >= max() - 2) return slides.length - 1;
    let best = 0;
    slides.forEach((_, i) => { if (Math.abs(leftOf(i) - x) < Math.abs(leftOf(best) - x)) best = i; });
    return best;
  };
  let pending = null, current = -1, settled = -1;
  const mark = (i) => {
    if (i === current) return;
    current = i;
    dots.forEach((d, k) => d.setAttribute('aria-current', k === i ? 'true' : 'false'));
  };
  const go = (i) => {
    pending = Math.max(0, Math.min(slides.length - 1, i));
    mark(pending);
    track.scrollTo({ left: leftOf(pending), behavior: reduced ? 'auto' : 'smooth' });
  };
  const settle = () => {
    pending = null;
    const i = nearest();
    mark(i);
    const atStart = track.scrollLeft <= 2, atEnd = track.scrollLeft >= max() - 2;
    // keep focus on a control that is still usable when the other end is reached
    if (atStart && document.activeElement === prev) next.focus();
    if (atEnd && document.activeElement === next) prev.focus();
    prev.disabled = atStart;
    next.disabled = atEnd;
    if (settled !== -1 && i !== settled) status.textContent = `Station ${i + 1} of ${slides.length}: ${list[i].name}`;
    settled = i;
  };
  let frame = 0;
  track.addEventListener('scroll', () => {
    if (pending != null || frame) return;
    frame = requestAnimationFrame(() => { frame = 0; mark(nearest()); });
  }, { passive: true });
  if ('onscrollend' in window) track.addEventListener('scrollend', settle);
  else { let t = 0; track.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(settle, 120); }, { passive: true }); }
  prev.addEventListener('click', () => go((pending ?? nearest()) - 1));
  next.addEventListener('click', () => go((pending ?? nearest()) + 1));
  markers.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) go(+b.dataset.i); });
  addEventListener('resize', settle);

  // the mouse wheel and a mouse drag are mapped onto the same scroller, eased
  let target = null, raf = 0;
  const glide = () => {
    const d = target - track.scrollLeft;
    if (Math.abs(d) < 0.5) { track.scrollLeft = target; target = null; raf = 0; track.classList.remove('gliding'); return; }
    track.scrollLeft += d * 0.18;
    raf = requestAnimationFrame(glide);
  };
  track.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // sideways trackpad swipe: native
    const m = max();
    const from = target ?? track.scrollLeft;
    const d = e.deltaY * (e.deltaMode === 1 ? 32 : 1);
    if ((d > 0 && from >= m - 1) || (d < 0 && from <= 1)) return; // at an end the page scrolls on
    e.preventDefault();
    target = Math.max(0, Math.min(m, from + d * 1.2));
    track.classList.add('gliding');
    if (reduced) { track.scrollLeft = target; target = null; track.classList.remove('gliding'); return; }
    if (!raf) raf = requestAnimationFrame(glide);
  }, { passive: false });
  let down = null, moved = 0;
  track.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    cancelAnimationFrame(raf); raf = 0; target = null;
    down = { x: e.clientX, left: track.scrollLeft, t: performance.now(), v: 0 };
    moved = 0;
    track.setPointerCapture(e.pointerId);
    track.classList.add('drag', 'gliding');
  });
  track.addEventListener('pointermove', (e) => {
    if (!down) return;
    const dx = e.clientX - down.x;
    moved = Math.max(moved, Math.abs(dx));
    const now = performance.now();
    const before = track.scrollLeft;
    track.scrollLeft = down.left - dx;
    down.v = 0.7 * down.v + 0.3 * ((track.scrollLeft - before) / Math.max(1, now - down.t)) * 16;
    down.t = now;
  });
  const up = () => {
    if (!down) return;
    let v = down.v;
    down = null;
    track.classList.remove('drag');
    if (reduced) { track.classList.remove('gliding'); return; }
    const coast = () => {
      if (Math.abs(v) < 0.4) { track.classList.remove('gliding'); return; }
      track.scrollLeft += v;
      v *= 0.93;
      requestAnimationFrame(coast);
    };
    requestAnimationFrame(coast);
  };
  track.addEventListener('pointerup', up);
  track.addEventListener('pointercancel', up);
  track.addEventListener('click', (e) => { if (moved > 6) { e.preventDefault(); e.stopPropagation(); } }, true);
  settle();
}

heroDemo().catch(() => {});
reveal();
mechanism().catch(() => {});
year().catch(() => {});
collage();
dataList();
stationsRow().catch(() => {});
