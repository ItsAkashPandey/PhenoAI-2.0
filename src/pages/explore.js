import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { mountShell, esc, I, toast, debounce, fetchWithTimeout } from '../shell.js';
import { asset } from '../config.js';
import '../styles/explore.css';
import { phenocamCameras, phenocamRois, phenocamMirrored, amerifluxSites, stations, PHENOCAM_VEG, phenocamLinks } from '../connectors/sources.js';

mountShell({ page: 'explore/' });
maplibregl.setWorkerUrl(workerUrl);

const VEG_COLORS = { AG: '#c98a1c', DB: '#2f8f4e', EN: '#1d5f3a', EB: '#4a9a6a', DN: '#6f9b3c', GR: '#9cb83a', SH: '#a0855a', TN: '#7c8d9a', WL: '#3f7fa6', MX: '#3a7a4f', UN: '#6b8a72', NV: '#9a9a9a', XX: '#9a9a9a' };
const IGBP = { ENF: 'Evergreen needleleaf forest', EBF: 'Evergreen broadleaf forest', DBF: 'Deciduous broadleaf forest', DNF: 'Deciduous needleleaf forest', MF: 'Mixed forest', CSH: 'Closed shrubland', OSH: 'Open shrubland', WSA: 'Woody savanna', SAV: 'Savanna', GRA: 'Grassland', WET: 'Wetland', CRO: 'Cropland', URB: 'Urban', CVM: 'Cropland and natural mosaic', SNO: 'Snow and ice', BSV: 'Barren', WAT: 'Water' };
const PAGE = 40;

const state = { pc: [], af: [], st: [], rois: [], archive: null, mirrored: new Set(), layers: { stations: true, phenocam: true, ameriflux: true }, q: '', selected: null, shown: PAGE };
const body = document.querySelector('#body');

const BASE = {
  map: 'https://tiles.openfreemap.org/styles/positron',
  sat: {
    version: 8,
    sources: { s2: { type: 'raster', tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg'], tileSize: 256, maxzoom: 14, attribution: 'Sentinel-2 cloudless 2020 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)' } },
    layers: [{ id: 's2', type: 'raster', source: 's2' }],
  },
};

const map = new maplibregl.Map({
  container: 'map', style: BASE.map, center: [20, 28], zoom: 1.9, attributionControl: { compact: true }, maxPitch: 70,
  pixelRatio: Math.min(2, devicePixelRatio || 1), fadeDuration: 180, maxTileCacheSize: 400, refreshExpiredTiles: false,
});
// longer, softer glide after a drag and finer wheel steps, so panning and zooming coast instead of stopping dead
map.dragPan.enable({ linearity: 0.22, easing: (t) => 1 - (1 - t) ** 3, maxSpeed: 1600, deceleration: 1800 });
map.scrollZoom.setWheelZoomRate(1 / 320);
map.scrollZoom.setZoomRate(1 / 90);
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
const pad = () => (innerWidth > 860 ? { left: 420, top: 64, right: 0, bottom: 0 } : { left: 0, top: 64, right: 0, bottom: Math.round(innerHeight * 0.45) });
map.setPadding(pad());
addEventListener('resize', debounce(() => map.setPadding(pad()), 150));
let projection = 'globe';
let styleReady = false;
map.on('style.load', () => {
  styleReady = true;
  try { map.setProjection({ type: projection }); } catch { /* older engines stay flat */ }
  addLayers();
});

const km = (a, b) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const photo = (path, alt, cls = '') => {
  const p = asset(path).replace(/\.jpg$/, '');
  return `<picture class="${cls}"><source srcset="${p}.avif" type="image/avif"><img src="${p}.webp" alt="${esc(alt)}" loading="lazy" decoding="async"></picture>`;
};

function geo(list, kind) {
  return { type: 'FeatureCollection', features: list.map((s) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: { id: s.id, kind, veg: s.veg || s.igbp || '', name: s.name || s.id } })) };
}

function match(s) {
  const q = state.q.toLowerCase();
  return !q || [s.id, s.name, s.desc, s.species, s.region, s.ecosystem, s.country].some((v) => v && String(v).toLowerCase().includes(q));
}
const filtered = (kind) => (kind === 'phenocam' ? (state.layers.phenocam ? state.pc.filter(match) : [])
  : kind === 'ameriflux' ? (state.layers.ameriflux ? state.af.filter(match) : [])
    : state.layers.stations ? state.st.filter(match) : []);

// PhenoAI stations are HTML markers with their own photo; network sites are map circles.
const markers = new Map();
function stationMarkers() {
  const show = new Set(filtered('stations').map((s) => s.id));
  for (const s of state.st) {
    let m = markers.get(s.id);
    if (!m) {
      // MapLibre positions the outer element with a transform, so the scale lives on the inner button
      const el = document.createElement('div');
      el.className = 'st-pin';
      el.innerHTML = `<button type="button" class="st-marker" aria-label="${esc(s.name)}, PhenoAI station">${photo(s.image, '')}<span>${esc(s.name)}</span></button>`;
      el.firstElementChild.addEventListener('click', (e) => { e.stopPropagation(); open('stations', s.id, true); });
      m = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([s.lon, s.lat]);
      markers.set(s.id, m);
    }
    if (show.has(s.id)) m.addTo(map); else m.remove();
  }
  declutter();
}

// stations close together on screen keep only their photo, so labels never stack
function declutter() {
  const placed = [];
  for (const s of state.st) {
    const m = markers.get(s.id);
    if (!m?._map) continue;
    const p = map.project([s.lon, s.lat]);
    const crowded = placed.some((q) => Math.abs(q.x - p.x) < 150 && Math.abs(q.y - p.y) < 40);
    m.getElement().firstElementChild.classList.toggle('compact', crowded);
    if (!crowded) placed.push(p);
  }
}
map.on('zoomend', declutter);
map.on('moveend', declutter);

let handlersBound = false;
function addLayers() {
  if (!styleReady || (!state.pc.length && !state.st.length)) return;
  const set = (id, data) => (map.getSource(id) ? map.getSource(id).setData(data) : map.addSource(id, { type: 'geojson', data }));
  set('af', geo(filtered('ameriflux'), 'ameriflux'));
  set('pc', geo(filtered('phenocam'), 'phenocam'));
  stationMarkers();
  if (!map.getLayer('af')) {
    map.addLayer({ id: 'af', type: 'circle', source: 'af', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 2, 8, 5], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#b4691f', 'circle-stroke-width': 1.3 } });
    map.addLayer({ id: 'pc', type: 'circle', source: 'pc', paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 2, 8, 6],
      'circle-color': ['match', ['get', 'veg'], ...Object.entries(VEG_COLORS).flat(), '#2f8f4e'],
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 1, 0.4, 8, 1.4],
    } });
    const ring = { 'circle-radius': 12, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#0f6b3a', 'circle-stroke-width': 3 };
    const selId = state.selected && state.selected.kind !== 'stations' ? state.selected.id : '';
    map.addLayer({ id: 'sel', type: 'circle', source: 'pc', filter: ['==', ['get', 'id'], state.selected?.kind === 'phenocam' ? selId : ''], paint: ring });
    map.addLayer({ id: 'sel-af', type: 'circle', source: 'af', filter: ['==', ['get', 'id'], state.selected?.kind === 'ameriflux' ? selId : ''], paint: ring });
    if (handlersBound) return;
    handlersBound = true;
    const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10 });
    for (const id of ['af', 'pc']) {
      map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; pop.remove(); });
      map.on('click', id, (e) => { const f = e.features[0].properties; open(f.kind, f.id, false); });
      map.on('mousemove', id, (e) => {
        const f = e.features[0].properties;
        pop.setLngLat(e.lngLat).setHTML(`<b>${esc(f.name)}</b><br>${esc(f.kind === 'phenocam' ? `PhenoCam, ${PHENOCAM_VEG[f.veg] || 'site'}` : `AmeriFlux, ${IGBP[f.veg] || 'tower'}`)}`).addTo(map);
      });
    }
  }
}

// ---- side panel ------------------------------------------------------------------------
function stationCard(s) {
  const cams = s.cameras.length;
  return `<button class="st-card" type="button" data-kind="stations" data-id="${esc(s.id)}">
    ${photo(s.image, `Camera view at ${s.name}`)}
    <span class="st-card-txt"><b>${esc(s.name)}</b><span>${esc(s.ecosystem)}</span><span class="muted">${esc(s.region)}. ${cams} camera${cams > 1 ? 's' : ''}, since ${esc(s.since)}.</span></span></button>`;
}

function list() {
  const c = map.getCenter();
  const here = { lat: c.lat, lon: c.lng };
  const st = filtered('stations');
  const net = [
    ...filtered('phenocam').map((s) => ({ ...s, kind: 'phenocam' })),
    ...filtered('ameriflux').map((s) => ({ ...s, kind: 'ameriflux' })),
  ].map((s) => ({ ...s, d: km(here, s) })).sort((a, b) => a.d - b.d);
  const shown = net.slice(0, state.shown);
  body.innerHTML = `
    ${st.length ? `<section class="ex-sec"><h2 class="ex-sec-title">PhenoAI stations<span class="num">${st.length}</span></h2><p class="ex-sec-note">Towers whose full image archive can be processed here.</p>
      <div class="st-cards">${st.map(stationCard).join('')}</div></section>` : ''}
    <section class="ex-sec"><h2 class="ex-sec-title">Network sites<span class="num">${net.length.toLocaleString('en')}</span></h2><p class="ex-sec-note">${state.q ? 'Matching the search' : 'Nearest to the map centre first'}. PhenoCam daily series and AmeriFlux tower records.</p>
      <ul class="ex-list">${shown.map((s) => {
        const color = s.kind === 'phenocam' ? VEG_COLORS[s.veg] || '#2f8f4e' : '#b4691f';
        const sub = s.kind === 'phenocam' ? `PhenoCam, ${PHENOCAM_VEG[s.veg] || 'site'}${s.active ? '' : ', inactive'}` : `AmeriFlux, ${IGBP[s.igbp] || s.igbp || 'tower'}${s.country ? `, ${s.country}` : ''}`;
        return `<li><button type="button" data-kind="${s.kind}" data-id="${esc(s.id)}"><i class="${s.kind === 'ameriflux' ? 'ring' : ''}" style="--c:${color}"></i><span><b>${esc(s.name || s.id)}</b><small>${esc(sub)}</small></span><span class="km">${s.d < 10 ? s.d.toFixed(1) : Math.round(s.d).toLocaleString('en')} km</span></button></li>`;
      }).join('')}</ul>
      ${net.length > shown.length ? `<button class="btn ghost block" id="more" type="button">Show ${Math.min(PAGE, net.length - shown.length)} more</button>` : ''}</section>`;
  body.querySelector('#more')?.addEventListener('click', () => { state.shown += PAGE; list(); });
}

body.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-kind]');
  if (b) open(b.dataset.kind, b.dataset.id, true);
});

function facts(rows) {
  return `<dl class="ex-facts">${rows.filter(([, v]) => v != null && v !== '').map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
}

function nearby(site, kind, radius = 30) {
  const pool = kind === 'ameriflux' ? state.af : state.pc;
  return pool.filter((x) => x.id !== site.id).map((x) => ({ ...x, d: km(site, x) })).filter((x) => x.d <= radius).sort((a, b) => a.d - b.d).slice(0, 6);
}

function lastDays(cam, days) {
  const c = state.archive?.cameras.find((x) => x.id === cam);
  if (!c) return null;
  const last = `${c.last.slice(0, 4)}-${c.last.slice(5, 7)}-${c.last.slice(8, 10)}`;
  const from = new Date(Date.parse(last) - days * 864e5).toISOString().slice(0, 10);
  return { from, to: last };
}

function open(kind, id, fly) {
  const pool = kind === 'stations' ? state.st : kind === 'phenocam' ? state.pc : state.af;
  const s = pool.find((x) => String(x.id) === String(id));
  if (!s) return;
  state.selected = { kind, id };
  history.replaceState(null, '', `?${kind === 'stations' ? 'station' : kind === 'phenocam' ? 'site' : 'tower'}=${encodeURIComponent(id)}`);
  markers.forEach((m, k) => m.getElement().firstElementChild.classList.toggle('on', kind === 'stations' && k === s.id));
  if (map.getLayer('sel')) {
    // one selection ring per network; only filters change, so the style is never rebuilt
    map.setFilter('sel', kind === 'phenocam' ? ['==', ['get', 'id'], s.id] : ['==', ['get', 'id'], '']);
    if (map.getLayer('sel-af')) map.setFilter('sel-af', kind === 'ameriflux' ? ['==', ['get', 'id'], s.id] : ['==', ['get', 'id'], '']);
  }
  if (fly) map.flyTo({ center: [s.lon, s.lat], zoom: Math.max(map.getZoom(), kind === 'stations' ? 14 : 9), pitch: 50, curve: 1.6, speed: 1.1, ...(matchMedia('(prefers-reduced-motion: reduce)').matches ? { duration: 0 } : {}), essential: true });
  const back = `<button class="ex-back" id="back" type="button">${I.arrowLeft}All sites</button>`;
  let html = '';
  if (kind === 'stations') {
    html = `${back}<div><p class="ex-kicker">PhenoAI station</p><h2>${esc(s.name)}</h2><p class="sub">${esc(s.region)}</p></div>
      <div class="ex-photo">${photo(s.image, `Camera view at ${s.name}`)}</div>
      <p class="body-sm">${esc(s.about)}</p>
      ${facts([['Ecosystem', esc(s.ecosystem)], ['Since', esc(s.since)], ['Position', `${s.lat.toFixed(3)}, ${s.lon.toFixed(3)}${s.approx ? ', approx.' : ''}`], ['Elevation', s.elev ? `${s.elev} m` : '']])}
      <div class="ex-rois"><h3 class="ex-sub">Cameras</h3>${s.cameras.map((c) => {
        const r = lastDays(c.id, 30);
        return `<div class="ex-roi"><span><b>${esc(c.label)}</b><small>${esc(c.types.join(', '))}. Since ${esc(c.since)}.</small></span>
          <span class="ex-actions">${r ? `<a class="btn sm accent" href="${asset(`studio/?archive=${c.id}&from=${r.from}&to=${r.to}`)}">Process last 30 days</a>` : ''}
          <a class="btn sm ghost" href="${asset(`studio/?archive=${c.id}`)}">Pick dates</a>${c.archiveOnly ? '' : `<a class="btn sm plain" href="${asset(`studio/?station=${c.id}`)}">Daily GCC</a>`}</span></div>`;
      }).join('')}</div>`;
  } else if (kind === 'phenocam') {
    const links = phenocamLinks(s.id);
    const rois = state.rois.filter((r) => r.site === s.id);
    const near = nearby(s, 'ameriflux');
    html = `${back}<div><p class="ex-kicker">PhenoCam Network</p><h2>${esc(s.id)}</h2><p class="sub">${esc(s.desc || '')}</p></div>
      <div class="ex-photo"><img src="${links.latest}" alt="Latest image from ${esc(s.id)}" loading="lazy" onerror="this.parentElement.hidden=true"></div>
      ${facts([['Vegetation', esc(PHENOCAM_VEG[s.veg] || s.veg || '—')], ['Record', `${esc(s.first || '?')} to ${s.active ? 'now' : esc(s.last || '?')}`], ['Elevation', s.elev != null ? `${s.elev} m` : ''], ['Climate', [s.kg, s.mat != null ? `${s.mat} °C` : null, s.map != null ? `${Math.round(s.map)} mm` : null].filter(Boolean).join(', ')], ['Species', esc(s.species || '')], ['Infrared', s.ir ? 'yes' : 'no']])}
      <div class="ex-rois"><h3 class="ex-sub">Regions of interest</h3>${rois.length ? rois.map((r) => {
        const ready = state.mirrored.has(r.roi);
        return `<div class="ex-roi"><span><b>${esc(r.roi)}</b><small>${esc(PHENOCAM_VEG[r.veg] || r.veg)}, ${r.years} years${r.desc ? `. ${esc(r.desc)}` : ''}</small></span>
          <span class="ex-actions">${ready ? `<a class="btn sm accent" href="${asset(`studio/?roi=${encodeURIComponent(r.roi)}&lat=${s.lat}&lon=${s.lon}`)}">Fit in Studio</a>` : `<a class="btn sm ghost" href="${phenocamLinks(s.id, r.roi).csv}" rel="noopener">${I.download}CSV</a>`}</span></div>`;
      }).join('') : '<p class="hint">No ROIs published.</p>'}
      ${rois.some((r) => !state.mirrored.has(r.roi)) ? '<p class="hint">Download the CSV, then open it in the Studio under Daily series.</p>' : ''}</div>
      ${near.length ? `<div class="ex-near"><h3 class="ex-sub">Flux towers within 30 km</h3>${near.map((n) => `<button type="button" data-kind="ameriflux" data-id="${esc(n.id)}">${esc(n.id)}, ${esc(n.name)} <span class="num muted">${n.d.toFixed(1)} km</span></button>`).join('')}</div>` : ''}
      <a class="link" href="${links.page}" rel="noopener">PhenoCam site page</a>`;
  } else {
    const near = nearby(s, 'phenocam');
    html = `${back}<div><p class="ex-kicker">AmeriFlux tower</p><h2>${esc(s.id)}</h2><p class="sub">${esc(s.name)}${s.country ? `, ${esc(s.country)}` : ''}</p></div>
      ${facts([['Land cover', esc(IGBP[s.igbp] || s.igbp || '—')], ['Tower since', esc(s.began || '?')], ['Ended', esc(s.ended || '—')], ['Climate', esc(s.kg || '')], ['Position', `${s.lat.toFixed(3)}, ${s.lon.toFixed(3)}`], ['Elevation', Number.isFinite(s.elev) ? `${s.elev} m` : '']])}
      <p class="body-sm">Flux data needs a free AmeriFlux account. Download the BASE file, then add it in the Studio under Phenology, Drivers.</p>
      <div class="ex-actions"><a class="btn sm accent" href="${s.url}" rel="noopener">${I.arrowSquareOut}Open on AmeriFlux</a></div>
      ${near.length ? `<div class="ex-near"><h3 class="ex-sub">Phenocams within 30 km</h3>${near.map((n) => `<button type="button" data-kind="phenocam" data-id="${esc(n.id)}">${esc(n.id)} <span class="num muted">${n.d.toFixed(1)} km</span></button>`).join('')}</div>` : ''}`;
  }
  body.innerHTML = `<div class="ex-detail">${html}</div>`;
  body.scrollTop = 0;
  body.querySelector('#back').onclick = () => { state.selected = null; markers.forEach((m) => m.getElement().firstElementChild.classList.remove('on')); history.replaceState(null, '', location.pathname); list(); };
}

// ---- controls ---------------------------------------------------------------------------
const onSearch = debounce(() => { state.shown = PAGE; refresh(); }, 220);
document.querySelector('#q').addEventListener('input', (e) => { state.q = e.target.value.trim(); onSearch(); });
document.querySelectorAll('[data-layer]').forEach((b) => b.addEventListener('click', () => {
  const on = b.getAttribute('aria-pressed') !== 'true';
  b.setAttribute('aria-pressed', String(on));
  state.layers[b.dataset.layer] = on;
  refresh();
}));
document.querySelectorAll('[data-base]').forEach((b) => b.addEventListener('click', () => {
  if (b.getAttribute('aria-pressed') === 'true' && styleReady) return;
  styleReady = false;
  map.setStyle(BASE[b.dataset.base]);
}));
document.querySelectorAll('[data-proj]').forEach((b) => b.addEventListener('click', () => {
  projection = b.dataset.proj;
  try { map.setProjection({ type: projection }); } catch { /* ignore */ }
}));
map.on('moveend', debounce(() => { if (!state.selected) list(); }, 200));

function refresh() {
  addLayers();
  if (!state.selected) list();
}

// ---- data: stations first, then the networks, all in parallel ------------------------------
body.innerHTML = `<section class="ex-sec"><div class="skel" style="height:20px;width:40%"></div><div class="skel" style="height:96px;margin-top:12px"></div><div class="skel" style="height:96px;margin-top:8px"></div></section>
  <section class="ex-sec">${'<div class="skel" style="height:44px;margin-top:8px"></div>'.repeat(6)}</section>`;
(async () => {
  const [pc, st, rois, mir, arch] = await Promise.all([
    phenocamCameras().catch(() => []), stations(), phenocamRois(), phenocamMirrored(),
    fetchWithTimeout(asset('data/archive/index.json')).then((r) => r.json()).catch(() => null),
  ]);
  state.pc = pc.filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon)).map((c) => ({ ...c, name: c.id }));
  state.st = st;
  state.rois = rois;
  state.archive = arch;
  state.mirrored = new Set(mir.series.map((s) => s.roi));
  document.querySelector('#n-pc').textContent = state.pc.length.toLocaleString('en');
  document.querySelector('#n-st').textContent = st.length;
  addLayers();
  list();
  route();
  amerifluxSites().then((af) => {
    state.af = af;
    document.querySelector('#n-af').textContent = af.length.toLocaleString('en');
  }).catch(() => { document.querySelector('#n-af').textContent = '—'; toast('The AmeriFlux tower list did not load.'); })
    .then(() => { refresh(); if (new URLSearchParams(location.search).get('tower')) route(); });
})();

function route() {
  const p = new URLSearchParams(location.search);
  if (p.get('station')) open('stations', p.get('station'), true);
  else if (p.get('site')) open('phenocam', p.get('site'), true);
  else if (p.get('tower') && state.af.length) open('ameriflux', p.get('tower'), true);
}
