// The two base maps. Below zoom 5 both draw country borders from a small file of the site,
// because the public tiles merge the Line of Control with undisputed borders there; closer in,
// they use the tiles without India's borders and add India's outline as the Survey of India
// publishes it.
import { asset } from '../config.js';

const here = (path) => location.origin + asset(path);
const PLANET = 'https://tiles.openfreemap.org/planet';
const POSITRON = 'https://tiles.openfreemap.org/styles/positron';
const NEAR = 5;

const text = (key) => ['coalesce', ['get', key], ''];
const HIMALAYA = { type: 'Polygon', coordinates: [[[72.3, 30], [81.3, 30], [81.3, 37.4], [72.3, 37.4], [72.3, 30]]] };
const notIndia = ['all',
  ['!=', text('adm0_l'), 'IND'], ['!=', text('adm0_r'), 'IND'], ['!=', text('claimed_by'), 'IN'], ['!=', text('disputed_name'), 'Nepal-India'],
  ['!', ['all', ['==', text('adm0_l'), 'PAK'], ['==', text('adm0_r'), 'CHN']]], ['!', ['all', ['==', text('adm0_l'), 'CHN'], ['==', text('adm0_r'), 'PAK']]],
  ['!', ['all', ['==', ['get', 'disputed'], 1], ['within', HIMALAYA]]]];
const named = ['!', ['in', ['coalesce', ['get', 'name_en'], ['get', 'name'], ''], ['literal', ['Azad Kashmir', 'Gilgit-Baltistan']]]];

const borderSources = () => ({
  borders: { type: 'geojson', data: here('data/map/borders.json'), attribution: 'Borders: Natural Earth, DataMeet India' },
  india: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
});
/** Country borders for every zoom: the world from afar, then India's own line in detail. */
const borderLines = (paint) => [
  { id: 'borders', type: 'line', source: 'borders', maxzoom: NEAR, filter: ['all', ['!', ['has', 'name']], ['!', ['has', 'dashed']]], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint },
  { id: 'borders-dashed', type: 'line', source: 'borders', maxzoom: NEAR, filter: ['has', 'dashed'], paint: { ...paint, 'line-dasharray': [2, 2] } },
  { id: 'india', type: 'line', source: 'india', minzoom: NEAR, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint },
];

/** India's outline in detail is loaded once the map is close enough to need it. */
export function indiaInDetail(map) {
  const source = map.getSource('india');
  if (!source || source.asked || map.getZoom() < NEAR - 0.6) return;
  source.asked = true;
  source.setData(here('data/map/india.json'));
}

export function satellite() {
  const edge = { 'line-color': 'rgba(8, 16, 14, 0.5)', 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.8, 5, 3, 12, 4.5] };
  const white = { 'line-color': '#ffffff', 'line-opacity': 0.85, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 5, 1.2, 12, 2] };
  const ink = { 'text-color': '#ffffff', 'text-halo-color': 'rgba(8, 16, 14, 0.75)', 'text-halo-width': 1.3 };
  const place = (id, cls, minzoom, size, font = 'Noto Sans Regular') => ({
    id, type: 'symbol', source: 'planet', 'source-layer': 'place', minzoom, ...(cls === 'state' ? { maxzoom: 8 } : {}), filter: ['all', ['==', ['get', 'class'], cls], named, ...(cls === 'state' ? [['<=', ['coalesce', ['get', 'rank'], 9], ['step', ['zoom'], 1, 6, 3, 7, 6]]] : [])],
    layout: { 'text-field': ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']], 'text-font': [font], 'text-size': size, 'text-max-width': 8, 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }, paint: ink,
  });
  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      world: { type: 'raster', tiles: [here('tiles/s2/{z}/{x}/{y}.jpg')], tileSize: 256, maxzoom: 3, attribution: '<a href="https://s2maps.eu">Sentinel-2 cloudless 2020</a> by EOX (contains modified Copernicus Sentinel data 2020)' },
      s2: { type: 'raster', tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg'], tileSize: 256, minzoom: 4, maxzoom: 14 },
      planet: { type: 'vector', url: PLANET },
      ...borderSources(),
    },
    layers: [
      { id: 'sea', type: 'background', paint: { 'background-color': '#0c2438' } },
      { id: 'world', type: 'raster', source: 'world', paint: { 'raster-fade-duration': 0 } },
      { id: 's2', type: 'raster', source: 's2', paint: { 'raster-fade-duration': 160 } },
      { id: 'tile-borders', type: 'line', source: 'planet', 'source-layer': 'boundary', minzoom: NEAR, filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1], ['!', ['has', 'claimed_by']], notIndia], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: white },
      ...borderLines(edge).map((l) => ({ ...l, id: `${l.id}-edge` })).filter((l) => l.source !== 'borders' || !l.id.includes('dashed')),
      ...borderLines(white),
      place('villages', 'village', 11, 11),
      place('towns', 'town', 8, 12),
      place('cities', 'city', NEAR, ['interpolate', ['linear'], ['zoom'], 5, 11, 10, 15]),
      place('states', 'state', NEAR, 11, 'Noto Sans Italic'),
      { id: 'countries', type: 'symbol', source: 'borders', maxzoom: 7, filter: ['all', ['has', 'name'], ['<=', ['get', 'rank'], ['step', ['zoom'], 1, 2, 2, 3, 5]]],
        layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10, 5, 15], 'text-max-width': 7, 'symbol-sort-key': ['get', 'rank'] }, paint: ink },
    ],
  };
}

/** The plain map: the public style with its border and region layers corrected. */
export function plain(map) {
  const correct = (_, style) => {
    const layers = style.layers.map((l) => {
      if (l.id === 'boundary_2' || l.id === 'boundary_disputed') return { ...l, minzoom: NEAR, filter: ['all', l.filter, notIndia] };
      return l.id === 'label_state' ? { ...l, filter: ['all', l.filter, named] } : l;
    });
    const at = layers.findIndex((l) => l.id === 'boundary_2');
    const { 'line-opacity': _fade, ...paint } = layers[at].paint;
    layers.splice(at + 1, 0, ...borderLines({ ...paint, 'line-color': 'hsl(0,0%,62%)' }));
    layers[at] = { ...layers[at], paint: { ...layers[at].paint, 'line-color': 'hsl(0,0%,62%)' } };
    return { ...style, sources: { ...style.sources, ...borderSources() }, layers };
  };
  map.setStyle(POSITRON, { diff: false, transformStyle: correct });
}
