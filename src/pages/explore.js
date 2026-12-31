import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { mountShell, esc, I, toast, debounce, fetchWithTimeout } from '../shell.js';
import { asset } from '../config.js';
import '../styles/explore.css';
import { phenocamCameras, phenocamRois, phenocamReady, amerifluxSites, stations, phenocamLinks } from '../connectors/sources.js';
import { COVER, indexSite, matches, parseQuery, tally } from '../connectors/sitesearch.js';
import { archiveWindows } from '../connectors/seasons.js';
import { satellite, plain, indiaInDetail } from './basemap.js';

mountShell({ page: 'explore/' });
maplibregl.setWorkerUrl(workerUrl);

const VEG_COLORS = { AG: '#c98a1c', DB: '#2f8f4e', EN: '#1d5f3a', EB: '#4a9a6a', DN: '#6f9b3c', GR: '#9cb83a', SH: '#a0855a', TN: '#7c8d9a', WL: '#3f7fa6', MX: '#3a7a4f', UN: '#6b8a72', NV: '#9a9a9a', XX: '#9a9a9a' };
const IGBP = { ENF: 'Evergreen needleleaf forest', EBF: 'Evergreen broadleaf forest', DBF: 'Deciduous broadleaf forest', DNF: 'Deciduous needleleaf forest', MF: 'Mixed forest', CSH: 'Closed shrubland', OSH: 'Open shrubland', WSA: 'Woody savanna', SAV: 'Savanna', GRA: 'Grassland', WET: 'Wetland', CRO: 'Cropland', URB: 'Urban', CVM: 'Cropland and natural mosaic', SNO: 'Snow and ice', BSV: 'Barren', WAT: 'Water' };
const PAGE = 40;

const state = { pc: [], af: [], st: [], rois: [], archive: null, ready: new Map(), layers: { stations: true, phenocam: true, ameriflux: true }, q: '', cover: '', country: '', selected: null, shown: PAGE, scroll: 0 };
const KINDS = { stations: 'st', phenocam: 'pc', ameriflux: 'af' };
let hits = { stations: [], phenocam: [], ameriflux: [] };
const filtering = () => !!(state.q || state.cover || state.country);
const still = matchMedia('(prefers-reduced-motion: reduce)');
const body = document.querySelector('#body');

maplibregl.setMaxParallelImageRequests(32);
const map = new maplibregl.Map({
  container: 'map', center: [20, 28], zoom: 1.9, attributionControl: { compact: true }, maxPitch: 70,
  pixelRatio: Math.min(2, devicePixelRatio || 1), fadeDuration: 180, maxTileCacheSize: 400, refreshExpiredTiles: false,
});
plain(map);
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
  indiaInDetail(map);
  addLayers();
});
map.on('zoom', () => { if (styleReady) indiaInDetail(map); });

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

const filtered = (kind) => (state.layers[kind] ? hits[kind] : []);

const $ = (sel) => document.querySelector(sel);
function options(select, any, rows, value, label) {
  const list = rows.some(([v]) => v === value) || !value ? rows : [[value, 0], ...rows];
  select.replaceChildren(new Option(any, ''), ...list.map(([v, n]) => new Option(`${label(v)} (${n.toLocaleString('en')})`, v)));
  select.value = value;
}

/** Apply the search text and both filters once; the map, the list and the counts read the result. */
function search() {
  const words = parseQuery(state.q);
  const text = {}, all = [];
  for (const [kind, key] of Object.entries(KINDS)) {
    text[kind] = words.length ? state[key].filter((s) => matches(s.index, words)) : state[key];
    hits[kind] = text[kind].filter((s) => (!state.cover || s.index.cover.includes(state.cover)) && (!state.country || s.index.country === state.country));
    $(`#n-${key}`).textContent = state[key].length ? hits[kind].length.toLocaleString('en') : '';
    if (state.layers[kind]) all.push(...text[kind]);
  }
  options($('#cover'), 'All land cover', tally(all.filter((s) => !state.country || s.index.country === state.country), (s) => s.index.cover), state.cover, (v) => COVER[v]);
  options($('#country'), 'All countries', tally(all.filter((s) => !state.cover || s.index.cover.includes(state.cover)), (s) => s.index.country), state.country, (v) => v);
}

/** Bring the results into view. Sites all over the world centre on where most of them are. */
function fit() {
  const pts = Object.keys(KINDS).flatMap(filtered);
  if (!filtering() || !pts.length) return;
  const r = Math.PI / 180;
  const v = pts.reduce((a, s) => [a[0] + Math.cos(s.lat * r) * Math.cos(s.lon * r), a[1] + Math.cos(s.lat * r) * Math.sin(s.lon * r), a[2] + Math.sin(s.lat * r)], [0, 0, 0]);
  const mid = { lon: Math.atan2(v[1], v[0]) / r, lat: Math.atan2(v[2], Math.hypot(v[0], v[1])) / r };
  const duration = still.matches ? 0 : 900;
  if (pts.some((s) => km(mid, s) > 6500)) {
    map.easeTo({ center: [mid.lon, Math.max(-50, Math.min(50, mid.lat))], zoom: innerWidth > 860 ? 1.9 : 1, pitch: 0, duration });
    return;
  }
  const lons = pts.map((s) => mid.lon + (((s.lon - mid.lon + 540) % 360) - 180)), lats = pts.map((s) => s.lat);
  map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 48, maxZoom: 9, pitch: 0, duration });
}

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
      m = new maplibregl.Marker({ element: el, anchor: 'bottom', opacityWhenCovered: '0' }).setLngLat([s.lon, s.lat]);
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
    const near = placed.filter((q) => Math.abs(q.x - p.x) < 150 && Math.abs(q.y - p.y) < 40);
    // one that would sit on another's label is counted there until the map is closer
    const under = near.find((q) => Math.abs(q.x - p.x) < 100);
    m.getElement().classList.toggle('under', !!under);
    m.getElement().firstElementChild.classList.toggle('compact', near.length > 0);
    m.getElement().querySelector('span').textContent = s.name;
    if (under) under.m.getElement().querySelector('span').textContent = `${under.name} +${++under.more}`;
    if (!near.length) placed.push({ ...p, x: p.x, y: p.y, m, name: s.name, more: 0 });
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
    map.addLayer({ id: 'af', type: 'circle', source: 'af', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 2.2, 4, 3.6, 8, 5.5], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#b4691f', 'circle-stroke-width': 1.3 } });
    map.addLayer({ id: 'pc', type: 'circle', source: 'pc', paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 2.6, 4, 4.2, 8, 6.5],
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
        pop.setLngLat(e.lngLat).setHTML(`<b>${esc(f.name)}</b><br>${esc(f.kind === 'phenocam' ? `PhenoCam, ${COVER[f.veg] || 'site'}` : `AmeriFlux, ${IGBP[f.veg] || 'tower'}`)}`).addTo(map);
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

// browsing: distance from the map centre on the right. Searching: grouped by country, with the first year.
function row(s, i, list) {
  const color = s.net === 'phenocam' ? VEG_COLORS[s.veg] || '#2f8f4e' : '#b4691f';
  const kind = s.net === 'phenocam' ? `PhenoCam, ${COVER[s.veg] || 'site'}` : `AmeriFlux, ${IGBP[s.igbp] || s.igbp || 'tower'}`;
  const since = String((s.net === 'phenocam' ? s.first : s.began) || '').slice(0, 4);
  const open = s.net === 'phenocam' ? s.active : !s.ended;
  const land = s.total && list[i - 1]?.country !== s.country ? `<li class="ex-land">${esc(s.country || 'Country not given')}<span class="num">${s.total.toLocaleString('en')}</span></li>` : '';
  return `${land}<li><button type="button" data-kind="${s.net}" data-id="${esc(s.id)}"><i class="${s.net === 'ameriflux' ? 'ring' : ''}" style="--c:${color}"></i><span><b>${esc(s.name || s.id)}</b><small>${esc(kind)}${s.total || !s.country ? '' : `, ${esc(s.country)}`}${open ? '' : ', inactive'}</small></span><span class="km">${s.total ? (since && `since ${since}`) : `${s.d < 10 ? s.d.toFixed(1) : Math.round(s.d).toLocaleString('en')} km`}</span></button></li>`;
}

let grow = null;
function list() {
  const st = filtered('stations');
  const net = ['phenocam', 'ameriflux'].flatMap((kind) => filtered(kind).map((s) => ({ ...s, net: kind })));
  const lands = tally(net, (s) => s.country || ' ');
  if (filtering()) {
    const total = new Map(lands), rank = new Map(lands.map(([v], i) => [v, i]));
    for (const s of net) s.total = total.get(s.country || ' ');
    net.sort((a, b) => rank.get(a.country || ' ') - rank.get(b.country || ' ') || (a.net === b.net ? 0 : a.net === 'phenocam' ? -1 : 1) || String(a.name).localeCompare(b.name));
  } else {
    const c = map.getCenter(), here = { lat: c.lat, lon: c.lng };
    for (const s of net) s.d = km(here, s);
    net.sort((a, b) => a.d - b.d);
  }
  grow?.disconnect();
  if (!st.length && !net.length) {
    body.innerHTML = `<section class="ex-sec"><h2 class="ex-sec-title">No site matches</h2><p class="ex-sec-note">Try a crop, a species, a country or a site code, for example "wheat", "Quercus" or "Germany".</p><button class="btn ghost sm" type="button" id="reset">Clear search and filters</button></section>`;
    body.querySelector('#reset').onclick = clear;
    return;
  }
  body.innerHTML = `
    ${st.length ? `<section class="ex-sec"><h2 class="ex-sec-title">PhenoAI stations<span class="num">${st.length}</span></h2><p class="ex-sec-note">Towers whose full image archive can be processed here.</p>
      <div class="st-cards">${st.map(stationCard).join('')}</div></section>` : ''}
    ${net.length ? `<section class="ex-sec"><h2 class="ex-sec-title">Network sites<span class="num">${net.length.toLocaleString('en')}</span>${filtering() ? '<button class="ex-clear" type="button" id="reset">Clear</button>' : ''}</h2><p class="ex-sec-note">${filtering() ? `PhenoCam and AmeriFlux, in ${lands.length} ${lands.length === 1 ? 'country' : 'countries'}.` : 'Nearest to the map centre first. PhenoCam daily series and AmeriFlux tower records.'}</p>
      <ul class="ex-list">${net.slice(0, state.shown).map((s, i) => row(s, i, net)).join('')}</ul>
      ${net.length > state.shown ? `<button class="btn ghost block" id="more" type="button">Show more</button>` : ''}</section>` : ''}`;
  body.querySelector('#reset')?.addEventListener('click', clear);
  const more = body.querySelector('#more');
  if (!more) return;
  const next = () => {
    body.querySelector('.ex-list').insertAdjacentHTML('beforeend', net.slice(state.shown, state.shown + PAGE).map((s, i) => row(s, state.shown + i, net)).join(''));
    state.shown += PAGE;
    if (state.shown >= net.length) { grow.disconnect(); more.remove(); }
  };
  more.onclick = next;
  grow = new IntersectionObserver((en) => { if (en[0].isIntersecting) next(); }, { root: body, rootMargin: '600px' });
  grow.observe(more);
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

function windowsFor(cam, st) {
  const c = state.archive?.cameras.find((x) => x.id === cam);
  return c ? archiveWindows(c, st, 3) : [];
}

function open(kind, id, fly) {
  const pool = kind === 'stations' ? state.st : kind === 'phenocam' ? state.pc : state.af;
  const s = pool.find((x) => String(x.id) === String(id));
  if (!s) return;
  if (!state.selected) state.scroll = body.scrollTop;
  state.selected = { kind, id };
  address();
  markers.forEach((m, k) => m.getElement().firstElementChild.classList.toggle('on', kind === 'stations' && k === s.id));
  if (map.getLayer('sel')) {
    // one selection ring per network; only filters change, so the style is never rebuilt
    map.setFilter('sel', kind === 'phenocam' ? ['==', ['get', 'id'], s.id] : ['==', ['get', 'id'], '']);
    if (map.getLayer('sel-af')) map.setFilter('sel-af', kind === 'ameriflux' ? ['==', ['get', 'id'], s.id] : ['==', ['get', 'id'], '']);
  }
  if (fly) map.flyTo({ center: [s.lon, s.lat], zoom: Math.max(map.getZoom(), kind === 'stations' ? 14 : 9), pitch: 50, curve: 1.6, speed: 1.1, ...(still.matches ? { duration: 0 } : {}), essential: true });
  const back = `<button class="ex-back" id="back" type="button">${I.arrowLeft}All sites</button>`;
  let html = '';
  if (kind === 'stations') {
    html = `${back}<div><p class="ex-kicker">PhenoAI station</p><h2>${esc(s.name)}</h2><p class="sub">${esc(s.region)}</p></div>
      <div class="ex-photo">${photo(s.image, `Camera view at ${s.name}`)}</div>
      <p class="body-sm">${esc(s.about)}</p>
      ${facts([['Ecosystem', esc(s.ecosystem)], ['Since', esc(s.since)], ['Position', `${s.lat.toFixed(3)}, ${s.lon.toFixed(3)}${s.approx ? ', approx.' : ''}`], ['Elevation', s.elev ? `${s.elev} m` : '']])}
      <div class="ex-rois"><h3 class="ex-sub">Cameras</h3>${s.cameras.map((c) => {
        const wins = windowsFor(c.id, s);
        return `<div class="ex-roi"><span><b>${esc(c.label)}</b><small>${esc(c.types.join(', '))}. Since ${esc(c.since)}.</small></span>
          <span class="ex-actions">${wins.map((w, i) => `<a class="btn sm ${i ? 'ghost' : 'accent'}" href="${asset(`studio/?archive=${c.id}&from=${w.from}&to=${w.to}`)}" title="${esc(`${w.from} to ${w.to}`)}">${esc(w.label)}${w.partial ? ', so far' : ''}</a>`).join('')}
          <a class="btn sm plain" href="${asset(`studio/?archive=${c.id}`)}">Other dates</a>${c.archiveOnly ? '' : `<a class="btn sm plain" href="${asset(`studio/?station=${c.id}`)}">Daily GCC</a>`}</span></div>`;
      }).join('')}</div>`;
  } else if (kind === 'phenocam') {
    const links = phenocamLinks(s.id);
    const rois = state.rois.filter((r) => r.site === s.id);
    const near = nearby(s, 'ameriflux');
    html = `${back}<div><p class="ex-kicker">PhenoCam Network</p><h2>${esc(s.id)}</h2><p class="sub">${esc(s.desc || '')}</p></div>
      <div class="ex-photo"><img src="${links.latest}" alt="Latest image from ${esc(s.id)}" loading="lazy" onerror="this.parentElement.hidden=true"></div>
      ${facts([['Vegetation', esc(s.index.cover.map((c) => COVER[c]).join(', ') || 'not given')], ['Country', esc(s.country || '')], ['Record', `${esc(s.first || 'start unknown')} to ${s.active ? 'now' : esc(s.last || 'unknown')}`], ['Elevation', s.elev != null ? `${s.elev} m` : ''], ['Climate', [s.kg, s.mat != null ? `${s.mat} °C` : null, s.map != null ? `${Math.round(s.map)} mm` : null].filter(Boolean).join(', ')], ['Species', esc(s.species || '')], ['Infrared', s.ir ? 'yes' : 'no']])}
      <div class="ex-rois"><h3 class="ex-sub">Regions of interest</h3>${rois.length ? rois.map((r) => {
        const ready = state.ready.has(r.roi);
        return `<div class="ex-roi"><span><b>${esc(r.roi)}</b><small>${esc(COVER[r.veg] || r.veg)}, ${r.years} years${r.desc ? `. ${esc(r.desc)}` : ''}</small></span>
          <span class="ex-actions">${ready ? `<a class="btn sm accent" href="${asset(`studio/?roi=${encodeURIComponent(r.roi)}&lat=${s.lat}&lon=${s.lon}`)}">Fit in Studio</a>` : `<a class="btn sm ghost" href="${phenocamLinks(s.id, r.roi).csv}" rel="noopener">${I.download}CSV</a>`}</span></div>`;
      }).join('') : '<p class="hint">No ROIs published.</p>'}
      ${rois.some((r) => !state.ready.has(r.roi)) ? '<p class="hint">Download the CSV, then open it in the Studio under Daily series.</p>' : ''}</div>
      ${near.length ? `<div class="ex-near"><h3 class="ex-sub">Flux towers within 30 km</h3>${near.map((n) => `<button type="button" data-kind="ameriflux" data-id="${esc(n.id)}">${esc(n.id)}, ${esc(n.name)} <span class="num muted">${n.d.toFixed(1)} km</span></button>`).join('')}</div>` : ''}
      <a class="link" href="${links.page}" rel="noopener">PhenoCam site page</a>`;
  } else {
    const near = nearby(s, 'phenocam');
    html = `${back}<div><p class="ex-kicker">AmeriFlux tower</p><h2>${esc(s.id)}</h2><p class="sub">${esc(s.name)}${s.country ? `, ${esc(s.country)}` : ''}</p></div>
      ${facts([['Land cover', esc(IGBP[s.igbp] || s.igbp || 'not given')], ['Tower since', esc(s.began || '')], ['Ended', esc(s.ended || '')], ['Climate', esc(s.kg || '')], ['Position', `${s.lat.toFixed(3)}, ${s.lon.toFixed(3)}`], ['Elevation', Number.isFinite(s.elev) ? `${s.elev} m` : '']])}
      <p class="body-sm">Flux data needs a free AmeriFlux account. Download the BASE file, then add it in the Studio under Phenology, Drivers.</p>
      <div class="ex-actions"><a class="btn sm accent" href="${s.url}" rel="noopener">${I.arrowSquareOut}Open on AmeriFlux</a></div>
      ${near.length ? `<div class="ex-near"><h3 class="ex-sub">Phenocams within 30 km</h3>${near.map((n) => `<button type="button" data-kind="phenocam" data-id="${esc(n.id)}">${esc(n.id)} <span class="num muted">${n.d.toFixed(1)} km</span></button>`).join('')}</div>` : ''}`;
  }
  body.innerHTML = `<div class="ex-detail">${html}</div>`;
  body.scrollTop = 0;
  body.querySelector('#back').onclick = () => { deselect(); list(); body.scrollTop = state.scroll; };
}

function deselect() {
  state.selected = null;
  markers.forEach((m) => m.getElement().firstElementChild.classList.remove('on'));
  for (const id of ['sel', 'sel-af']) if (map.getLayer(id)) map.setFilter(id, ['==', ['get', 'id'], '']);
  address();
}

/** The address keeps the search and the open site, so the view can be shared or reloaded. */
function address() {
  const p = new URLSearchParams();
  for (const k of ['q', 'cover', 'country']) if (state[k]) p.set(k, state[k]);
  if (state.selected) p.set({ stations: 'station', phenocam: 'site', ameriflux: 'tower' }[state.selected.kind], state.selected.id);
  history.replaceState(null, '', p.size ? `?${p}` : location.pathname);
}

// ---- controls ---------------------------------------------------------------------------
const box = $('#q');
const settle = debounce(fit, 450);
function changed() {
  state.shown = PAGE;
  if (state.selected) deselect(); else address();
  refresh();
  body.scrollTop = 0;
  const n = Object.keys(KINDS).reduce((a, k) => a + filtered(k).length, 0);
  $('#found').textContent = `${n.toLocaleString('en')} sites found`;
  settle();
}
const typed = debounce(changed, 140);
box.addEventListener('input', () => { state.q = box.value.trim(); typed(); });
box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { box.blur(); fit(); } });
for (const k of ['cover', 'country']) $(`#${k}`).addEventListener('change', (e) => { state[k] = e.target.value; changed(); });
function clear() {
  state.q = state.cover = state.country = '';
  box.value = '';
  changed();
}
document.querySelectorAll('[data-layer]').forEach((b) => b.addEventListener('click', () => {
  const on = b.getAttribute('aria-pressed') !== 'true';
  b.setAttribute('aria-pressed', String(on));
  state.layers[b.dataset.layer] = on;
  refresh();
}));
document.querySelectorAll('[data-base]').forEach((b) => b.addEventListener('click', () => {
  if (b.getAttribute('aria-pressed') === 'true' && styleReady) return;
  styleReady = false;
  if (b.dataset.base === 'sat') map.setStyle(satellite(), { diff: false }); else plain(map);
}));
document.querySelectorAll('[data-proj]').forEach((b) => b.addEventListener('click', () => {
  projection = b.dataset.proj;
  try { map.setProjection({ type: projection }); } catch { /* ignore */ }
}));
map.on('moveend', debounce(() => { if (!state.selected && !filtering()) list(); }, 200));

function refresh() {
  search();
  addLayers();
  if (!state.selected) list();
}

// ---- data: stations first, then the networks, all in parallel ------------------------------
body.innerHTML = `<section class="ex-sec"><div class="skel" style="height:20px;width:40%"></div><div class="skel" style="height:96px;margin-top:12px"></div><div class="skel" style="height:96px;margin-top:8px"></div></section>
  <section class="ex-sec">${'<div class="skel" style="height:44px;margin-top:8px"></div>'.repeat(6)}</section>`;
const prepare = (sites, extra, rois = new Map()) => sites.map((s) => ({ ...s, index: indexSite(s, { rois: rois.get(s.id), extra }) }));

(async () => {
  const [pc, st, rois, ready, arch] = await Promise.all([
    phenocamCameras().catch(() => { toast('The PhenoCam camera list did not load.'); return []; }), stations(), phenocamRois(), phenocamReady(),
    fetchWithTimeout(asset('data/archive/index.json')).then((r) => r.json()).catch(() => null),
  ]);
  const bySite = new Map();
  for (const r of rois) bySite.set(r.site, [...(bySite.get(r.site) || []), r]);
  state.pc = prepare(pc.filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon)).map((c) => ({ ...c, name: c.id })), 'phenocam camera network', bySite);
  state.st = prepare(st.map((s) => ({ ...s, country: s.region.split(', ').at(-1) })), 'phenoai station phenocam camera');
  state.rois = rois;
  state.archive = arch;
  state.ready = ready;
  const p = new URLSearchParams(location.search);
  for (const k of ['q', 'cover', 'country']) state[k] = p.get(k) || '';
  box.value = state.q;
  refresh();
  if (!route() && filtering()) fit();
  amerifluxSites().then((af) => { state.af = prepare(af, 'ameriflux flux tower eddy covariance'); })
    .catch(() => toast('The AmeriFlux tower list did not load.'))
    .then(() => { refresh(); if (p.get('tower') && !state.selected) route(); });
})();

function route() {
  const p = new URLSearchParams(location.search);
  for (const [key, kind] of [['station', 'stations'], ['site', 'phenocam'], ['tower', 'ameriflux']]) {
    if (p.get(key) && state[KINDS[kind]].some((s) => s.id === p.get(key))) { open(kind, p.get(key), true); return true; }
  }
  return false;
}
