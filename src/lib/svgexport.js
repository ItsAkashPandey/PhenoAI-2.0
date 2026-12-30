// A chart as a figure for a paper: drawn again at a fixed size with its title and legend,
// styles inlined and a standard font, then saved as SVG or PNG.

import { TimeChart } from '../charts/timechart.js';

const NS = 'http://www.w3.org/2000/svg';
const PROPS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'opacity', 'font-size', 'font-weight', 'stroke-linejoin', 'stroke-linecap'];
const FONT = 'Arial, Helvetica, sans-serif';
const WIDTH = 960, HEIGHT = 440, PAD = 20;

const node = (tag, attrs, text) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
};

/** Legend entries laid out in rows. Returns the group and its height. */
function legend(items, width) {
  const g = node('g', {});
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `13px ${FONT}`;
  let x = 0, y = 8;
  for (const s of items) {
    const w = 26 + measure.measureText(s.label).width + 22;
    if (x && x + w > width) { x = 0; y += 22; }
    if (s.kind === 'line') g.append(node('line', { x1: x, x2: x + 18, y1: y, y2: y, stroke: s.color, 'stroke-width': 3, 'stroke-linecap': 'round' }));
    else if (s.kind === 'bars' || s.kind === 'band') g.append(node('rect', { x: x + 3, y: y - 5, width: 10, height: 10, fill: s.color, opacity: 0.6 }));
    else g.append(node('circle', { cx: x + 9, cy: y, r: 4, ...(s.hollow ? { fill: 'none', stroke: s.color, 'stroke-width': 1.5 } : { fill: s.color }) }));
    g.append(node('text', { x: x + 26, y: y + 4.5, 'font-family': FONT, 'font-size': 13, fill: '#3c4340' }, s.label));
    x += w;
  }
  return [g, y + 14];
}

export function chartSVG(chart, title = '') {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-20000px;top:0;width:${WIDTH}px;background:#fff`;
  document.body.append(host);
  const copy = new TimeChart(host, { ...chart.o, height: HEIGHT });
  copy.hiddenIds = new Set(chart.hiddenIds);
  copy.zoomDom = chart.zoomDom;
  copy.update(chart.data);
  copy.hoverG?.remove();
  copy.brush?.remove();
  for (const n of copy.svg.querySelectorAll('*')) {
    const cs = getComputedStyle(n);
    n.setAttribute('style', PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';') + (n.localName === 'text' ? `;stroke:none;font-family:${FONT}` : ''));
    n.removeAttribute('class');
  }
  const seen = new Set();
  const [key, keyH] = legend(copy.visible().filter((s) => s.legend !== false && s.label && s.points.length && !seen.has(s.label) && seen.add(s.label)), WIDTH - 8);
  const top = PAD + (title ? 28 : 0);
  const total = top + keyH + copy.height() + PAD;
  const root = node('svg', { xmlns: NS, width: WIDTH + 2 * PAD, height: total, viewBox: `0 0 ${WIDTH + 2 * PAD} ${total}` });
  root.append(node('rect', { width: '100%', height: '100%', fill: '#ffffff' }));
  if (title) root.append(node('text', { x: PAD, y: PAD + 14, 'font-family': FONT, 'font-size': 17, 'font-weight': 700, fill: '#121413' }, title));
  key.setAttribute('transform', `translate(${PAD} ${top})`);
  const plot = node('g', { transform: `translate(${PAD} ${top + keyH})` });
  plot.append(...copy.svg.childNodes);
  root.append(key, plot);
  copy.destroy();
  host.remove();
  return new XMLSerializer().serializeToString(root);
}

export async function svgToPng(svgText, scale = 3) {
  const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width * scale;
    c.height = img.height * scale;
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((resolve, reject) => { c.toBlob((b) => (b ? resolve(b) : reject(new Error('The PNG could not be made.'))), 'image/png'); });
  } finally {
    URL.revokeObjectURL(url);
  }
}
