import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { mountShell, esc, ICONS, toast } from '../shell.js';
import { asset } from '../config.js';
import '../styles/explore.css';
import { phenocamCameras, phenocamRois, phenocamMirrored, amerifluxSites, stations, PHENOCAM_VEG, phenocamLinks } from '../connectors/sources.js';

mountShell({ page: 'explore/' });
maplibregl.setWorkerUrl(workerUrl);

const VEG_COLORS = { AG: '#c98a1c', DB: '#2f8f4e', EN: '#1d5f3a', EB: '#4a9a6a', DN: '#6f9b3c', GR: '#9cb83a', SH: '#a0855a', TN: '#7c8d9a', WL: '#3f7fa6', MX: '#3a7a4f', UN: '#6b8a72', NV: '#9a9a9a', XX: '#9a9a9a' };
const IGBP = { ENF: 'Evergreen needleleaf forest', EBF: 'Evergreen broadleaf forest', DBF: 'Deciduous broadleaf forest', DNF: 'Deciduous needleleaf forest', MF: 'Mixed forest', CSH: 'Closed shrubland', OSH: 'Open shrubland', WSA: 'Woody savanna', SAV: 'Savanna', GRA: 'Grassland', WET: 'Wetland', CRO: 'Cropland', URB: 'Urban', CVM: 'Cropland / natural mosaic', SNO: 'Snow and ice', BSV: 'Barren', WAT: 'Water' };

const state = { pc: [], af: [], st: [], rois: [], mirrored: new Set(), layers: { stations: true, phenocam: true, ameriflux: true }, q: '', veg: '', selected: null };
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
  container: 'map',
  style: BASE.map,
  center: [-40, 34],
  zoom: 1.55,
  attributionControl: { compact: true },
  maxPitch: 70,
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
const pad = () => (innerWidth > 860 ? { left: 400, top: 0, right: 0, bottom: 0 } : { left: 0, top: 0, right: 0, bottom: Math.round(innerHeight * 0.45) });
map.setPadding(pad());
addEventListener('resize', () => map.setPadding(pad()));
let projection = 'globe';
let styleReady = false;
map.on('style.load', () => {
  styleReady = true;
  try { map.setProjection({ type: projection }); } catch { /* older engines stay flat */ }
  addLayers();
});

const km = (a, b) => {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

function geo(list, kind) {
  return { type: 'FeatureCollection', features: list.map((s) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: { id: s.id, kind, veg: s.veg || s.igbp || '', name: s.name || s.id } })) };
}

function filtered(kind) {
  const q = state.q.toLowerCase();
  const match = (s) => !q || [s.id, s.name, s.desc, s.species, s.region, s.ecosystem, s.country].some((v) => v && String(v).toLowerCase().includes(q));
  if (kind === 'phenocam') return state.layers.phenocam ? state.pc.filter((s) => match(s) && (!state.veg || s.veg === state.veg)) : [];
  if (kind === 'ameriflux') return state.layers.ameriflux ? state.af.filter(match) : [];
  return state.layers.stations ? state.st.filter(match) : [];
}

let handlersBound = false;
function addLayers() {
  if (!state.pc.length && !state.st.length) return;
  if (!styleReady) return; // style.load calls back here once it is ready
  const set = (id, data) => (map.getSource(id) ? map.getSource(id).setData(data) : map.addSource(id, { type: 'geojson', data }));
  set('af', geo(filtered('ameriflux'), 'ameriflux'));
  set('pc', geo(filtered('phenocam'), 'phenocam'));
  set('st', geo(filtered('stations'), 'stations'));
  if (!map.getLayer('af')) {
    map.addLayer({ id: 'af', type: 'circle', source: 'af', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 2.5, 8, 6], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#c0701f', 'circle-stroke-width': 1.4 } });
    map.addLayer({ id: 'pc', type: 'circle', source: 'pc', paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 2.6, 8, 7],
      'circle-color': ['match', ['get', 'veg'], ...Object.entries(VEG_COLORS).flat(), '#2f8f4e'],
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 1, 0.5, 8, 1.5],
    } });
    map.addLayer({ id: 'st-halo', type: 'circle', source: 'st', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 8, 8, 16], 'circle-color': '#121413', 'circle-opacity': 0.14 } });
    map.addLayer({ id: 'st', type: 'circle', source: 'st', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 4.5, 8, 8], 'circle-color': '#121413', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'sel', type: 'circle', source: 'st', filter: ['==', ['get', 'id'], ''], paint: { 'circle-radius': 14, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#116b3d', 'circle-stroke-width': 3 } });
    if (handlersBound) return;
    handlersBound = true;
    for (const id of ['af', 'pc', 'st']) {
      map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
      map.on('click', id, (e) => {
        const f = e.features[0].properties;
        open(f.kind, f.id, false);
      });
    }
    const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10 });
    for (const id of ['af', 'pc', 'st']) {
      map.on('mousemove', id, (e) => {
        const f = e.features[0].properties;
        pop.setLngLat(e.lngLat).setHTML(`<b>${esc(f.name)}</b><br>${esc(f.kind === 'phenocam' ? PHENOCAM_VEG[f.veg] || 'PhenoCam' : f.kind === 'ameriflux' ? IGBP[f.veg] || 'Flux tower' : 'Tower station')}`).addTo(map);
      });
      map.on('mouseleave', id, () => pop.remove());
    }
  }
}

function list() {
  const c = map.getCenter();
  const here = { lat: c.lat, lon: c.lng };
  const all = [
    ...filtered('stations').map((s) => ({ ...s, kind: 'stations' })),
    ...filtered('phenocam').map((s) => ({ ...s, kind: 'phenocam' })),
    ...filtered('ameriflux').map((s) => ({ ...s, kind: 'ameriflux' })),
  ].map((s) => ({ ...s, d: km(here, s) })).sort((a, b) => (a.kind === 'stations' && !state.q ? -1 : 0) - (b.kind === 'stations' && !state.q ? -1 : 0) || a.d - b.d);
  const shown = all.slice(0, 80);
  body.innerHTML = `<p class="ex-count">${all.length.toLocaleString('en')} sites${all.length > 80 ? ' · nearest 80 to the map centre' : ''}</p>
    <ul class="ex-list">${shown.map((s) => {
      const color = s.kind === 'stations' ? '#121413' : s.kind === 'phenocam' ? VEG_COLORS[s.veg] || '#2f8f4e' : '#c0701f';
      const sub = s.kind === 'stations' ? s.ecosystem : s.kind === 'phenocam' ? `${PHENOCAM_VEG[s.veg] || 'PhenoCam'}${s.active ? '' : ' · inactive'}` : `${IGBP[s.igbp] || s.igbp || ''} · ${s.country || ''}`;
      return `<li><button data-kind="${s.kind}" data-id="${esc(s.id)}"><i class="${s.kind === 'ameriflux' ? 'ring' : ''}" style="background:${color}"></i><span><b>${esc(s.name || s.id)}</b><small>${esc(sub)}</small></span><span class="km">${s.d < 10 ? s.d.toFixed(1) : Math.round(s.d).toLocaleString('en')} km</span></button></li>`;
    }).join('')}</ul>`;
}

body.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-kind]');
  if (b) open(b.dataset.kind, b.dataset.id, true);
});

function facts(rows) {
  return `<dl class="ex-facts">${rows.filter(([, v]) => v != null && v !== '').map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
}

function nearby(site, kind, radius = 25) {
  const pool = kind === 'ameriflux' ? state.af : state.pc;
  return pool.filter((x) => x.id !== site.id).map((x) => ({ ...x, d: km(site, x) })).filter((x) => x.d <= radius).sort((a, b) => a.d - b.d).slice(0, 6);
}

function open(kind, id, fly) {
  const pool = kind === 'stations' ? state.st : kind === 'phenocam' ? state.pc : state.af;
  const s = pool.find((x) => String(x.id) === String(id));
  if (!s) return;
  state.selected = { kind, id };
  history.replaceState(null, '', `?${kind === 'stations' ? 'station' : kind === 'phenocam' ? 'site' : 'tower'}=${encodeURIComponent(id)}`);
  if (map.getLayer('sel')) {
    const src = kind === 'stations' ? 'st' : kind === 'phenocam' ? 'pc' : 'af';
    map.removeLayer('sel');
    map.addLayer({ id: 'sel', type: 'circle', source: src, filter: ['==', ['get', 'id'], s.id], paint: { 'circle-radius': 13, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#116b3d', 'circle-stroke-width': 3 } });
  }
  if (fly) map.flyTo({ center: [s.lon, s.lat], zoom: Math.max(map.getZoom(), 9), pitch: 45, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 2200, essential: true });
  const back = '<button class="ex-back" id="back">← All sites</button>';
  let html = '';
  if (kind === 'stations') {
    html = `${back}<div><h2>${esc(s.name)}</h2><p class="sub">${esc(s.region)}</p></div>
      <div class="ex-photo"><img src="${asset(s.image)}" alt="Camera view at ${esc(s.name)}"></div>
      <p class="small">${esc(s.about)}</p>
      ${facts([['Ecosystem', esc(s.ecosystem)], ['Since', esc(s.since)], ['Position', `${s.lat.toFixed(3)}, ${s.lon.toFixed(3)}${s.approx ? ' (approx.)' : ''}`], ['Elevation', s.elev ? `${s.elev} m` : '']])}
      <div class="ex-rois">${s.cameras.map((c) => `<div class="ex-roi"><span><b>${esc(c.label)}</b><small>${esc(c.types.join(' · '))} · since ${esc(c.since)}</small></span>
        <span class="ex-actions">${c.archiveOnly ? '' : `<a class="btn sm ghost" href="${asset(`studio/?station=${c.id}`)}">Fit series</a>`}<a class="btn sm accent" href="${asset(`studio/?archive=${c.id}`)}">Process images</a></span></div>`).join('')}</div>`;
  } else if (kind === 'phenocam') {
    const links = phenocamLinks(s.id);
    const rois = state.rois.filter((r) => r.site === s.id);
    const near = nearby(s, 'ameriflux', 30);
    html = `${back}<div><h2>${esc(s.id)}</h2><p class="sub">${esc(s.desc || '')}</p></div>
      <div class="ex-photo"><img src="${links.latest}" alt="Latest image from ${esc(s.id)}" loading="lazy" onerror="this.parentElement.hidden=true"></div>
      ${facts([['Vegetation', esc(PHENOCAM_VEG[s.veg] || s.veg || '—')], ['Record', `${esc(s.first || '?')} – ${s.active ? 'now' : esc(s.last || '?')}`], ['Elevation', s.elev != null ? `${s.elev} m` : ''], ['Climate', [s.kg, s.mat != null ? `${s.mat} °C` : null, s.map != null ? `${Math.round(s.map)} mm` : null].filter(Boolean).join(' · ')], ['Species', esc(s.species || '')], ['Infrared', s.ir ? 'yes' : 'no']])}
      <div class="ex-rois"><span class="label">Regions of interest</span>${rois.length ? rois.map((r) => {
        const ready = state.mirrored.has(r.roi);
        const csv = phenocamLinks(s.id, r.roi).csv;
        return `<div class="ex-roi"><span><b>${esc(r.roi)}</b><small>${esc(PHENOCAM_VEG[r.veg] || r.veg)} · ${r.years} years${r.desc ? ` · ${esc(r.desc)}` : ''}</small></span>
          <span class="ex-actions">${ready ? `<a class="btn sm accent" href="${asset(`studio/?roi=${encodeURIComponent(r.roi)}&lat=${s.lat}&lon=${s.lon}`)}">Fit in Studio</a>` : `<a class="btn sm ghost" href="${csv}" rel="noopener">CSV ${ICONS.download}</a>`}</span></div>`;
      }).join('') : '<p class="hint">No published regions of interest yet.</p>'}
      ${rois.some((r) => !state.mirrored.has(r.roi)) ? '<p class="hint">Download a summary CSV and drop it into the Studio’s Files step to fit it.</p>' : ''}</div>
      ${near.length ? `<div class="ex-near"><span class="label">Flux towers within 30 km</span>${near.map((n) => `<a href="${n.url}" rel="noopener">${esc(n.id)} · ${esc(n.name)} <span class="mono muted">${n.d.toFixed(1)} km</span></a>`).join('')}</div>` : ''}
      <a class="link" href="${links.page}" rel="noopener">Site page on the PhenoCam Network ${ICONS.external}</a>`;
  } else {
    const near = nearby(s, 'phenocam', 30);
    html = `${back}<div><h2>${esc(s.id)}</h2><p class="sub">${esc(s.name)}${s.country ? ` · ${esc(s.country)}` : ''}</p></div>
      ${facts([['Land cover', esc(IGBP[s.igbp] || s.igbp || '—')], ['Tower since', esc(s.began || '?')], ['Ended', esc(s.ended || '—')], ['Climate', esc(s.kg || '')], ['Position', `${s.lat.toFixed(3)}, ${s.lon.toFixed(3)}`], ['Elevation', Number.isFinite(s.elev) ? `${s.elev} m` : '']])}
      <p class="small">Half-hourly fluxes are free to download from AmeriFlux with an account. Drop the BASE or FLUXNET file into the Studio’s Phenology step and GPP, NEE and LE line up with greenness.</p>
      <div class="ex-actions"><a class="btn sm accent" href="${s.url}" rel="noopener">AmeriFlux site page ${ICONS.external}</a></div>
      ${near.length ? `<div class="ex-near"><span class="label">Phenocams within 30 km</span>${near.map((n) => `<a href="#" data-pc="${esc(n.id)}">${esc(n.id)} <span class="mono muted">${n.d.toFixed(1)} km</span></a>`).join('')}</div>` : ''}`;
  }
  body.innerHTML = `<div class="ex-detail">${html}</div>`;
  body.scrollTop = 0;
  body.querySelector('#back').onclick = () => { state.selected = null; history.replaceState(null, '', location.pathname); list(); };
  body.querySelectorAll('[data-pc]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); open('phenocam', a.dataset.pc, true); }));
}

// controls
document.querySelector('#q').addEventListener('input', (e) => { state.q = e.target.value.trim(); refresh(); });
document.querySelector('#veg').addEventListener('change', (e) => { state.veg = e.target.value; refresh(); });
document.querySelectorAll('[data-layer]').forEach((b) => b.addEventListener('click', () => {
  const on = b.getAttribute('aria-pressed') !== 'true';
  b.setAttribute('aria-pressed', String(on));
  state.layers[b.dataset.layer] = on;
  refresh();
}));
document.querySelectorAll('[data-base]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-base]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  styleReady = false;
  map.setStyle(BASE[b.dataset.base]);
}));
document.querySelectorAll('[data-proj]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-proj]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  projection = b.dataset.proj;
  try { map.setProjection({ type: projection }); } catch { /* ignore */ }
}));
let moveT;
map.on('moveend', () => { clearTimeout(moveT); moveT = setTimeout(() => { if (!state.selected) list(); }, 150); });

function refresh() {
  addLayers();
  if (!state.selected) list();
}

// data
(async () => {
  body.innerHTML = '<p class="ex-count">Loading sites…</p>';
  const [pc, st, rois, mir] = await Promise.all([phenocamCameras().catch(() => []), stations(), phenocamRois(), phenocamMirrored()]);
  state.pc = pc.filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon)).map((c) => ({ ...c, name: c.id }));
  state.st = st;
  state.rois = rois;
  state.mirrored = new Set(mir.series.map((s) => s.roi));
  document.querySelector('#n-pc').textContent = state.pc.length.toLocaleString('en');
  document.querySelector('#n-st').textContent = st.length;
  const vegs = [...new Set(state.pc.map((c) => c.veg).filter(Boolean))].sort();
  document.querySelector('#veg').insertAdjacentHTML('beforeend', vegs.map((v) => `<option value="${v}">${PHENOCAM_VEG[v] || v}</option>`).join(''));
  addLayers();
  list();
  amerifluxSites().then((af) => {
    state.af = af;
    document.querySelector('#n-af').textContent = af.length.toLocaleString('en');
  }).catch(() => { document.querySelector('#n-af').textContent = '—'; toast('Flux tower list is unavailable right now.'); })
    .then(() => { refresh(); if (new URLSearchParams(location.search).get('tower')) route(); });
  route();
})();

function route() {
  const p = new URLSearchParams(location.search);
  if (p.get('station')) open('stations', p.get('station'), true);
  else if (p.get('site')) open('phenocam', p.get('site'), true);
  else if (p.get('tower') && state.af.length) open('ameriflux', p.get('tower'), true);
}
