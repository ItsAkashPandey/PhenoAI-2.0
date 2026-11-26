// Turn an on-screen SVG chart into a standalone SVG or a 2× PNG for papers.

const PROPS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'opacity', 'font-family', 'font-size', 'font-weight', 'paint-order', 'stroke-linejoin', 'stroke-linecap', 'visibility'];

export function standaloneSVG(svg, { title = '', background = '#ffffff' } = {}) {
  const clone = svg.cloneNode(true);
  const src = svg.querySelectorAll('*');
  const dst = clone.querySelectorAll('*');
  src.forEach((node, i) => {
    const cs = getComputedStyle(node);
    const style = PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';');
    dst[i].setAttribute('style', style);
    dst[i].removeAttribute('class');
  });
  clone.querySelectorAll('.tc-cross, [visibility="hidden"]').forEach((n) => n.remove());
  const w = +svg.getAttribute('width');
  const h = +svg.getAttribute('height');
  const pad = title ? 30 : 0;
  const ns = 'http://www.w3.org/2000/svg';
  const root = document.createElementNS(ns, 'svg');
  root.setAttribute('xmlns', ns);
  root.setAttribute('width', w + 24);
  root.setAttribute('height', h + 24 + pad);
  root.setAttribute('viewBox', `0 0 ${w + 24} ${h + 24 + pad}`);
  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('width', '100%'); bg.setAttribute('height', '100%'); bg.setAttribute('fill', background);
  root.append(bg);
  if (title) {
    const t = document.createElementNS(ns, 'text');
    t.setAttribute('x', 12); t.setAttribute('y', 24);
    t.setAttribute('style', 'font-family:Geist Variable,Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;fill:#121413');
    t.textContent = title;
    root.append(t);
  }
  const g = document.createElementNS(ns, 'g');
  g.setAttribute('transform', `translate(12 ${12 + pad})`);
  g.append(...clone.childNodes);
  root.append(g);
  return new XMLSerializer().serializeToString(root);
}

export function svgToPng(svgText, scale = 2) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width * scale;
      c.height = img.height * scale;
      const ctx = c.getContext('2d');
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png');
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('PNG export failed')); };
    img.src = url;
  });
}
