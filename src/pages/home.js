import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { mountShell, mountFooter, reducedMotion, esc } from '../shell.js';
import { asset } from '../config.js';
import '../styles/charts.css';
import '../styles/home.css';
import { TimeChart, fmtDate } from '../charts/timechart.js';
import { dayNumber } from '../engine/series.js';
import { analyze } from '../engine/analyze.js';
import { MODELS } from '../engine/models.js';

gsap.registerPlugin(ScrollTrigger);
const reduced = reducedMotion();
const nav = mountShell({ page: '', night: true });
mountFooter();

// the nav sits on the dark hero, then turns light
const hero = document.querySelector('.hero');
new IntersectionObserver(([e]) => nav.classList.toggle('on-night', e.isIntersecting), { rootMargin: `-${60}px 0px 0px 0px` }).observe(hero);
const sources = document.querySelector('.sources');


const getJSON = (p) => fetch(asset(p)).then((r) => r.json());
const STAGE_NAMES = ['dormant', 'green-up', 'mature', 'senescence'];

// ---- data shared by the hero, the year moment and the chain previews --------------
const kvkP = getJSON('data/stations/kvk-p2.json');
const manifestP = getJSON('demo/kvk-p2/manifest.json');

// ---- hero scene ----------------------------------------------------------------
(async () => {
  const st = await kvkP;
  const pts = st.dates.map((d, i) => ({ t: dayNumber(d), v: st.gcc_90[i] }));
  const a = dayNumber('2025-11-24'), b = dayNumber('2026-05-20');
  const season = pts.filter((p) => p.t >= a && p.t <= b);
  // light smoothing so the plants change smoothly
  const curve = season.map((_, i) => {
    const w = season.slice(Math.max(0, i - 3), i + 4);
    return w.reduce((s, p) => s + p.v, 0) / w.length;
  });
  const canvas = document.querySelector('#field');
  const hudDate = document.querySelector('#hud-date');
  const hudG = document.querySelector('#hud-gcc');
  const hudPhase = document.querySelector('#hud-phase');
  let peak = 0;
  curve.forEach((v, i) => { if (v > curve[peak]) peak = i; });
  let tick = 0;
  const onFrame = (p, g) => {
    if (tick++ % 8) return;
    const i = Math.round(p * (curve.length - 1));
    hudDate.textContent = fmtDate(season[i].t);
    hudG.textContent = g.toFixed(3);
    const lo = Math.min(...curve), hi = Math.max(...curve);
    const rel = (g - lo) / (hi - lo);
    hudPhase.textContent = rel < 0.15 ? STAGE_NAMES[0] : i < peak ? (rel > 0.85 ? STAGE_NAMES[2] : STAGE_NAMES[1]) : rel > 0.85 ? STAGE_NAMES[2] : STAGE_NAMES[3];
  };
  try {
    const { createFieldScene } = await import('../three/field-scene.js');
    const scene = createFieldScene(canvas, { curve, onFrame, reduced });
    new IntersectionObserver(([e]) => (e.isIntersecting ? scene.start() : scene.stop()), { threshold: 0.01 }).observe(hero);
    document.addEventListener('visibilitychange', () => (document.hidden ? scene.stop() : scene.start()));
  } catch {
    canvas.remove();
    document.querySelector('.hero-still').hidden = false;
    onFrame((peak / (curve.length - 1)), curve[peak]);
  }
})();

// ---- the year, frame by frame -------------------------------------------------------
(async () => {
  const [st, man] = await Promise.all([kvkP, manifestP]);
  const frames = man.files.map((f) => {
    const m = f.match(/(\d{4})_(\d{2})_(\d{2})/);
    return { f, t: Date.UTC(+m[1], +m[2] - 1, +m[3]) / 864e5 };
  });
  const pts = st.dates.map((d, i) => ({ t: dayNumber(d), v: st.gcc_90[i] })).filter((p) => p.t >= frames[0].t && p.t <= frames[frames.length - 1].t);
  const res = analyze(pts, { uncertainty: false, models: ['beck', 'zhang', 'gauss', 'gam'] });
  window.__phenoSample = { pts, res, frames };
  document.dispatchEvent(new Event('sample-ready'));

  const imgA = document.querySelector('#yr-a');
  const imgB = document.querySelector('#yr-b');
  const roi = document.querySelector('#yr-roi');
  roi.innerHTML = `<polygon points="${man.roi.map(([x, y]) => `${x},${y}`).join(' ')}" fill="rgba(120,230,160,0.14)" stroke="#b8f3cb" stroke-width="0.004" vector-effect="non-scaling-stroke" style="stroke-width:2px"/>`;
  const url = (i) => asset(`demo/kvk-p2/${frames[i].f}`);
  imgA.src = url(0);
  const chart = new TimeChart(document.querySelector('#yr-chart'), { height: 220, yLabel: 'GCC', pad: [18, 12, 28, 46], label: 'Green chromatic coordinate over the year' });
  const t0 = frames[0].t, t1 = frames[frames.length - 1].t;
  const fits = res.seasons.map((s) => s.fits[s.best]);
  const marks = res.seasons.flatMap((s) => {
    const m = s.fits[s.best].metrics;
    return [['SOS', m.sos, '#2f8f4e'], ['POS', m.pos, '#121413'], ['EOS', m.eos, '#c0701f']].filter(([, t]) => t != null).map(([label, t, color]) => ({ t, label, color }));
  });
  const dateEl = document.querySelector('#yr-date'), gccEl = document.querySelector('#yr-gcc'), stageEl = document.querySelector('#yr-stage');
  const range = document.querySelector('#yr-range');
  let loaded = false;
  const preload = () => { if (loaded) return; loaded = true; frames.forEach((_, i) => { const im = new Image(); im.src = url(i); }); };

  let lastI = -1;
  function show(p) {
    const f = p * (frames.length - 1);
    const i = Math.floor(f);
    if (i !== lastI) {
      imgA.src = url(i);
      imgB.src = url(Math.min(frames.length - 1, i + 1));
      lastI = i;
    }
    imgB.style.opacity = String(f - i);
    const t = t0 + p * (t1 - t0);
    const shown = pts.filter((q) => q.t <= t);
    const cur = shown[shown.length - 1] || pts[0];
    dateEl.textContent = fmtDate(t).replace(/ \d{4}$/, '');
    gccEl.textContent = cur.v.toFixed(3);
    const season = res.seasons.find((s) => t >= s.t0 && t <= s.t1);
    if (season) {
      const m = season.fits[season.best].metrics;
      stageEl.textContent = t < (m.sos ?? Infinity) ? 'dormant' : t < m.pos - 6 ? 'green-up' : t <= m.pos + 6 ? 'peak' : t < (m.eos ?? Infinity) ? 'senescence' : 'dormant';
    } else stageEl.textContent = 'dormant';
    range.value = String(Math.round(p * 1000));
    chart.update({
      xDomain: [t0, t1], yDomain: [0.32, 0.5],
      series: [
        { id: 'all', label: 'GCC', kind: 'dots', r: 1.8, color: '#c9d3cc', points: pts, tooltip: false },
        { id: 'seen', label: 'GCC', kind: 'dots', r: 2.4, color: '#116b3d', points: shown, primary: true },
        ...fits.map((fi, k) => ({ id: `f${k}`, label: MODELS.find((mm) => mm.id === fi.id).name, kind: 'line', width: 2.2, color: '#121413', points: fi.gridX.map((x, j) => ({ t: x, v: fi.gridY[j] })).filter((q) => q.t <= t) })),
      ],
      markers: marks.filter((mk) => mk.t <= t),
    });
  }
  show(0);
  range.addEventListener('input', () => { preload(); show(+range.value / 1000); });

  if (!reduced) {
    ScrollTrigger.create({
      trigger: '#year',
      start: 'top top',
      end: '+=220%',
      pin: '.moment-pin',
      scrub: 0.4,
      onEnter: preload,
      onUpdate: (self) => show(self.progress),
    });
  } else {
    new IntersectionObserver(([e]) => e.isIntersecting && preload()).observe(document.querySelector('#year'));
  }
})();

// ---- chain previews ---------------------------------------------------------------
const body = document.querySelector('#chain-body');
const demo = (f) => asset(`demo/kvk-p2/${f}`);
const PREVIEWS = [
  async () => {
    const [man, ar] = await Promise.all([manifestP, getJSON('data/archive/index.json')]);
    const cams = ar.cameras.filter((c) => c.station === 'kvk');
    const n = (c, t) => (c.counts[t] ? c.counts[t].toLocaleString('en') : '—');
    return `<table class="mini-tbl"><thead><tr><th>Camera</th><th>Pattern</th><th class="num">RGB</th><th class="num">IR</th><th class="num">NDVI</th><th class="num">Color</th></tr></thead>
      <tbody>${cams.map((c) => `<tr><td><b>Photo${c.id.endsWith('2') ? 2 : 1}</b></td><td>NAME_YYYY_MM_DD_HH_MM_SS</td><td class="num">${n(c, 'RGB')}</td><td class="num">${n(c, 'IR')}</td><td class="num">${n(c, 'NDVI')}</td><td class="num">${n(c, 'Color')}</td></tr>`).join('')}</tbody></table>
      <div class="mini-thumbs">${[10, 50, 95, 140].map((i) => `<figure><img src="${demo(man.files[i])}" alt="" loading="lazy"></figure>`).join('')}</div>
      <p class="small muted">Photo2_2026_02_10_12_15_51_ir.jpg → camera Photo2 · IR · 10 Feb 2026 12:15. Counts are the station’s two cameras.</p>`;
  },
  async () => {
    const man = await manifestP;
    const by = (d) => man.files.find((f) => f.includes(d));
    const picks = [['2025_12_20', 'blurred'], ['2026_01_10', ''], ['2026_01_02', 'blurred'], ['2026_02_16', '']];
    return `<div class="mini-thumbs">${picks.map(([d, tag]) => `<figure class="${tag ? 'out' : ''}"><img src="${demo(by(d))}" alt="" loading="lazy">${tag ? `<span class="tag ${tag}">${tag}</span>` : ''}</figure>`).join('')}</div>
      <table class="mini-tbl"><tbody><tr><td>Kept</td><td class="num">159</td></tr><tr><td>Blurred by winter fog</td><td class="num">8</td></tr><tr><td>Outside 10:00–14:00</td><td class="num">7</td></tr></tbody></table>`;
  },
  async () => {
    const man = await manifestP;
    const poly = (p, c, dash) => `<polygon points="${p.map(([x, y]) => `${x * 100},${y * 75}`).join(' ')}" fill="${c}22" stroke="${c}" stroke-width="0.5" ${dash ? 'stroke-dasharray="1.2 1"' : ''}/>`;
    return `<div class="mini-aoi"><img src="${demo(man.files[118])}" alt="Reference frame with the crop area and the reference panel outlined"><svg viewBox="0 0 100 75" preserveAspectRatio="none">${poly(man.roi, '#35d07f')}${poly(man.panel, '#ffffff', true)}</svg></div>
      <p class="small muted">Green: the crop area. Dashed: the white reference panel used for calibration.</p>`;
  },
  async () => {
    const st = await kvkP;
    setTimeout(() => {
      const host = body.querySelector('#mini-ex');
      if (!host) return;
      const pts = st.dates.map((d, i) => ({ t: dayNumber(d), v: st.gcc_90[i] }));
      new TimeChart(host, { height: 250, yLabel: 'GCC, daily 90th percentile' }).update({ series: [{ id: 'g', label: 'GCC', kind: 'dots', r: 2.2, color: '#116b3d', points: pts, primary: true }] });
    });
    return `<div id="mini-ex"></div><table class="mini-tbl"><thead><tr><th>Sheet</th><th>Contents</th></tr></thead><tbody><tr><td>Per image</td><td>R, G, B, panel, GCC, RCC, BCC, ExG, GRVI, NDVI</td></tr><tr><td>Daily</td><td>mean, sd, 50th, 75th, 90th percentile</td></tr></tbody></table>`;
  },
  async () => {
    const s = await sample();
    setTimeout(() => {
      const host = body.querySelector('#mini-fit');
      if (!host) return;
      const series = [{ id: 'o', label: 'GCC', kind: 'dots', r: 2, color: '#8aa595', points: s.pts }];
      s.res.seasons.forEach((se, k) => Object.values(se.fits).forEach((f) => series.push({ id: `${k}${f.id}`, label: MODELS.find((m) => m.id === f.id).name, kind: 'line', width: f.id === se.best ? 2.4 : 1.2, dash: f.id === se.best ? null : '4 3', color: f.id === se.best ? '#116b3d' : '#9aa39d', points: f.gridX.map((x, j) => ({ t: x, v: f.gridY[j] })) })));
      new TimeChart(host, { height: 260, yLabel: 'GCC' }).update({ series });
    });
    const se = s.res.seasons[1] || s.res.seasons[0];
    const rows = Object.values(se.fits).sort((a, b) => a.aicc - b.aicc);
    return `<div id="mini-fit"></div><table class="mini-tbl"><thead><tr><th>Model, ${esc(se.label)}</th><th class="num">R²</th><th class="num">ΔAICc</th></tr></thead><tbody>${rows.map((f) => `<tr><td>${MODELS.find((m) => m.id === f.id).name}</td><td class="num">${f.r2.toFixed(3)}</td><td class="num">${(f.aicc - rows[0].aicc).toFixed(1)}</td></tr>`).join('')}</tbody></table>`;
  },
  async () => {
    const s = await sample();
    return `<table class="mini-tbl"><thead><tr><th>Phenophase</th>${s.res.seasons.map((se) => `<th>${esc(se.label.split(' · ')[0])}</th>`).join('')}</tr></thead><tbody>
      ${[['Start of season', 'sos'], ['Peak', 'pos'], ['End of season', 'eos']].map(([l, k]) => `<tr><td>${l}</td>${s.res.seasons.map((se) => `<td>${fmtDate(se.fits[se.best].metrics[k])}</td>`).join('')}</tr>`).join('')}
      <tr><td>Length of season</td>${s.res.seasons.map((se) => `<td class="num">${Math.round(se.fits[se.best].metrics.los)} d</td>`).join('')}</tr>
      <tr><td>Peak GCC</td>${s.res.seasons.map((se) => `<td class="num">${se.fits[se.best].metrics.peak.toFixed(3)}</td>`).join('')}</tr></tbody></table>
      <p class="small muted">Plus green-up onset, maturity, senescence and dormancy, 10–90% thresholds, rates, integrated greenness and bootstrap intervals in the Studio.</p>`;
  },
];
function sample() {
  return window.__phenoSample ? Promise.resolve(window.__phenoSample) : new Promise((r) => document.addEventListener('sample-ready', () => r(window.__phenoSample), { once: true }));
}
async function selectStep(i) {
  document.querySelectorAll('.chain-steps button').forEach((b) => b.setAttribute('aria-selected', String(+b.dataset.step === i)));
  body.classList.remove('swap');
  body.innerHTML = await PREVIEWS[i]();
  void body.offsetWidth;
  body.classList.add('swap');
}
const steps = document.querySelector('.chain-steps');
steps.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) selectStep(+b.dataset.step); });
steps.addEventListener('pointerover', (e) => { const b = e.target.closest('button'); if (b && b.getAttribute('aria-selected') !== 'true' && matchMedia('(hover: hover)').matches) selectStep(+b.dataset.step); });
steps.addEventListener('keydown', (e) => {
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  const btns = [...steps.querySelectorAll('button')];
  const i = btns.indexOf(document.activeElement);
  const n = (i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length;
  btns[n].focus();
  selectStep(n);
  e.preventDefault();
});
selectStep(0);

// ---- dot map of cameras and towers -------------------------------------------------------
(async () => {
  const svg = document.querySelector('#dotmap');
  const P = (lon, lat) => [((lon + 180) / 360) * 720, ((90 - lat) / 180) * 360];
  let g = '';
  for (let lon = -180; lon <= 180; lon += 30) g += `<path class="grat" d="M${P(lon, 85)[0]} ${P(0, 85)[1]}V${P(0, -60)[1]}"/>`;
  for (let lat = -60; lat <= 80; lat += 20) g += `<path class="grat" d="M0 ${P(0, lat)[1]}H720"/>`;
  svg.innerHTML = g;
  const [cams, stations, mirrored] = await Promise.all([getJSON('data/phenocam/cameras.json').catch(() => []), getJSON('data/stations.json'), getJSON('data/phenocam/mirrored.json').catch(() => ({ series: [] }))]);
  document.querySelector('#cam-count').textContent = cams.length.toLocaleString('en');
  document.querySelector('#src-pc').textContent = `${cams.length.toLocaleString('en')} public cameras on the map; ${mirrored.series.length} long records ready to fit.`;
  let dots = cams.filter((c) => Number.isFinite(c.lat)).map((c) => { const [x, y] = P(c.lon, c.lat); return `<circle class="pc" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.3"/>`; }).join('');
  fetch('https://amfcdn.lbl.gov/api/v1/site_display/AmeriFlux').then((r) => r.json()).then((af) => {
    const rings = af.map((s) => P(+s.GRP_LOCATION?.LOCATION_LONG, +s.GRP_LOCATION?.LOCATION_LAT)).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y)).map(([x, y]) => `<circle class="af" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.7"/>`).join('');
    svg.insertAdjacentHTML('afterbegin', rings);
  }).catch(() => {});
  for (const s of stations) {
    const [x, y] = P(s.lon, s.lat);
    dots += `<circle class="ring" cx="${x}" cy="${y}" r="4"/><circle class="st" cx="${x}" cy="${y}" r="2.6"><title>${esc(s.name)}</title></circle>`;
  }
  svg.insertAdjacentHTML('beforeend', dots);
  svg.parentElement.insertAdjacentHTML('beforeend', '<div class="dot-legend"><span><i style="background:#8fd3a8"></i>PhenoCam Network</span><span><i style="border:1px solid #e2a65a"></i>AmeriFlux towers</span><span><i style="background:#f1f2ec"></i>Tower stations</span></div>');
  const ar = await getJSON('data/archive/index.json').catch(() => null);
  if (ar) {
    const n = ar.cameras.reduce((a, c) => a + Object.values(c.counts).reduce((x, y) => x + y, 0), 0);
    document.querySelector('#src-ar').textContent = `${n.toLocaleString('en')} full-size frames from four tower stations, streamed from cloud storage.`;
  }
})();

// ---- stations --------------------------------------------------------------------------
(async () => {
  const list = await getJSON('data/stations.json');
  document.querySelector('#st-grid').innerHTML = list.map((s) => `<a class="st-card" href="${asset(`explore/?station=${s.id}`)}">
    <img src="${asset(s.image)}" alt="Camera view at ${esc(s.name)}" loading="lazy" decoding="async">
    <span class="txt"><b>${esc(s.name)}</b><span>${esc(s.ecosystem)} · ${esc(s.region.split(',').slice(-1)[0].trim())}</span><span class="since">since ${esc(s.since)}</span></span></a>`).join('');
})();

void sources;
