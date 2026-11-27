// A virtual grid: only the rows in view are in the DOM, so 10,000 thumbnails scroll smoothly.

export function virtualGrid(host, items, renderTile, { min = 132, ratio = 0.75, gap = 8, extra = 0 } = {}) {
  host.classList.add('vlist');
  host.innerHTML = '<div class="vg-spacer" style="position:relative"></div>';
  const spacer = host.firstElementChild;
  let cols = 1, tileW = min, rowH = min * ratio + gap;
  let last = '';
  const layout = () => {
    const cs = getComputedStyle(host);
    const W = host.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    cols = Math.max(1, Math.floor((W + gap) / (min + gap)));
    tileW = (W - gap * (cols - 1)) / cols;
    rowH = tileW * ratio + extra + gap;
    spacer.style.height = `${Math.ceil(items.length / cols) * rowH}px`;
    last = '';
    draw();
  };
  const draw = () => {
    const top = host.scrollTop;
    const h = host.clientHeight || 600;
    const r0 = Math.max(0, Math.floor(top / rowH) - 2);
    const r1 = Math.ceil((top + h) / rowH) + 2;
    const key = `${r0}:${r1}:${cols}`;
    if (key === last) return;
    last = key;
    let html = '';
    for (let r = r0; r < r1; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (i >= items.length) break;
        html += `<div class="vg-cell" style="position:absolute;left:${c * (tileW + gap)}px;top:${r * rowH}px;width:${tileW}px">${renderTile(items[i], i)}</div>`;
      }
    }
    spacer.innerHTML = html;
  };
  host.addEventListener('scroll', () => requestAnimationFrame(draw), { passive: true });
  const ro = new ResizeObserver(layout);
  ro.observe(host);
  return { refresh: () => { last = ''; draw(); }, destroy: () => ro.disconnect() };
}
