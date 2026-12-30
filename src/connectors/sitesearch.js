// Text search and filters over stations, PhenoCam cameras and flux towers. Pure functions.
// Every site gets one searchable text: its own words plus the plain names of its land
// cover, its country's other names and the common or Latin names of the species it lists.

export const COVER = {
  AG: 'Agriculture', DB: 'Deciduous broadleaf', DN: 'Deciduous needleleaf', EB: 'Evergreen broadleaf', EN: 'Evergreen needleleaf',
  MX: 'Mixed forest', GR: 'Grassland', SH: 'Shrubland', SV: 'Savanna', WL: 'Wetland', TN: 'Tundra', UN: 'Understory', NV: 'Not vegetated', XX: 'Other',
};

const COVER_WORDS = {
  AG: 'agriculture agricultural agri cropland crops farmland farming fields', DB: 'forest woodland', DN: 'forest woodland', EB: 'forest woodland', EN: 'conifer forest woodland',
  MX: 'forest woodland', GR: 'pasture prairie meadow rangeland', SH: 'shrubs scrub', SV: 'savannah woodland', WL: 'marsh bog fen peatland swamp', TN: 'arctic alpine', UN: 'forest floor',
  NV: 'bare urban water snow', XX: '',
};

const IGBP_COVER = { CRO: 'AG', CVM: 'AG', DBF: 'DB', DNF: 'DN', EBF: 'EB', ENF: 'EN', MF: 'MX', GRA: 'GR', CSH: 'SH', OSH: 'SH', SAV: 'SV', WSA: 'SV', WET: 'WL', BSV: 'NV', URB: 'NV', SNO: 'NV', WAT: 'NV' };

const COUNTRY_WORDS = {
  'United States': 'usa us america', 'Puerto Rico': 'usa', 'United Kingdom': 'uk great britain england', 'Netherlands': 'holland', 'DR Congo': 'democratic republic congo drc', Czechia: 'czech republic', 'South Korea': 'korea',
};

const SAME = [
  ['maize', 'corn', 'zea mays'], ['wheat', 'triticum'], ['rice', 'paddy', 'oryza'], ['soybean', 'soy', 'glycine max'], ['barley', 'hordeum'], ['cotton', 'gossypium'],
  ['canola', 'rapeseed', 'oilseed rape', 'brassica napus'], ['alfalfa', 'lucerne', 'medicago sativa'], ['sugarcane', 'saccharum'], ['sugar beet', 'beta vulgaris'], ['potato', 'solanum tuberosum'],
  ['sunflower', 'helianthus'], ['peanut', 'groundnut', 'arachis'], ['sorghum', 'milo'], ['switchgrass', 'panicum virgatum'], ['miscanthus', 'silvergrass'], ['oats', 'avena sativa'], ['rye', 'secale'],
  ['grape', 'vineyard', 'vitis vinifera'], ['olive', 'olea europaea'], ['almond', 'prunus dulcis'], ['apple', 'malus'], ['citrus', 'orange orchard'], ['lychee', 'litchi'],
  ['oak', 'quercus'], ['maple', 'acer'], ['beech', 'fagus'], ['birch', 'betula'], ['aspen', 'poplar', 'populus'], ['pine', 'pinus'], ['spruce', 'picea'], ['fir', 'abies'], ['larch', 'larix'],
  ['hemlock', 'tsuga'], ['ash', 'fraxinus'], ['douglas fir', 'pseudotsuga'], ['eucalypt', 'eucalyptus'], ['juniper', 'juniperus'], ['mesquite', 'prosopis'], ['sagebrush', 'artemisia'],
];

const SKIP = new Set(['in', 'of', 'the', 'and', 'at', 'for', 'with', 'from', 'all', 'on', 'or']);

export const plainText = (s) => ` ${String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

/** Land-cover classes of a site: a camera counts for each class it looks at. */
export function covers(site, rois = []) {
  const set = new Set([site.veg, site.veg2, ...rois.map((r) => r.veg)].filter((v) => COVER[v] && v !== 'XX'));
  if (IGBP_COVER[site.igbp]) set.add(IGBP_COVER[site.igbp]);
  if (site.kind === 'cropland') set.add('AG');
  return [...set];
}

/** Prepare one site. `extra` holds words for its network. */
export function indexSite(site, { rois = [], extra = '' } = {}) {
  const cover = covers(site, rois);
  const own = [site.id, site.name, site.desc, site.species, site.region, site.ecosystem, site.country, site.flux, site.igbp, ...rois.map((r) => r.desc), ...(site.cameras || []).map((c) => c.label), ...(site.crops || [])];
  let text = plainText([...own, extra, COUNTRY_WORDS[site.country], ...cover.map((c) => `${c} ${COVER[c]} ${COVER_WORDS[c]}`)].filter(Boolean).join(' '));
  for (const names of SAME) if (names.some((n) => text.includes(` ${n}`))) text += `${names.join(' ')} `;
  return { cover, country: site.country || '', text, id: plainText(`${site.id} ${site.name || ''}`).replaceAll(' ', '') };
}

export function parseQuery(q) {
  return plainText(q).trim().split(' ').filter((t) => t && !SKIP.has(t));
}

/** Every word has to be found: at the start of a word, or anywhere inside the site code. */
export function matches(index, words) {
  return words.every((w) => {
    if (w.length < 3) return index.text.includes(` ${w} `);
    if (index.text.includes(` ${w}`) || index.id.includes(w)) return true;
    return w.length > 3 && w.endsWith('s') && index.text.includes(` ${w.slice(0, -1)} `);
  });
}

/** Values of one facet with their counts, largest first. */
export function tally(list, get) {
  const n = new Map();
  for (const s of list) for (const v of [get(s)].flat()) if (v) n.set(v, (n.get(v) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}
