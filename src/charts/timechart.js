// SVG time-series chart: dots, lines, bands, bars, season spans, transition markers, a legend
// that toggles series, a hairline read-out and drag-to-zoom. Quantities with another unit get
// a panel of their own below, on the same time axis, and never a second y axis.

const NS = 'http://www.w3.org/2000/svg';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
  if (parent) parent.append(n);
  return n;
};
const escH = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function niceTicks(lo, hi, count = 5) {
  if (!(hi > lo)) { const d = Math.abs(lo) * 0.1 || 1; lo -= d; hi += d; }
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toPrecision(12));
  return { ticks: out, step };
}

function timeTicks(t0, t1, width) {
  const span = t1 - t0;
  if (span < 45) {
    const want = Math.max(2, Math.floor(width / 72));
    const step = [1, 2, 5, 7, 14].find((d) => span / d <= want) || 14;
    const out = [];
    for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
      const d = new Date(t * 864e5);
      out.push({ t, label: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` });
    }
    return out;
  }
  const want = Math.max(3, Math.floor(width / 76));
  const months = span / 30.44;
  const step = [1, 2, 3, 4, 6, 12, 24, 60].find((m) => months / m <= want) || 120;
  const d0 = new Date(t0 * 864e5);
  let y = d0.getUTCFullYear();
  let m = d0.getUTCMonth();
  m = Math.ceil(m / Math.min(step, 12)) * Math.min(step, 12);
  if (step >= 12) { m = 0; y = Math.ceil(y / (step / 12)) * (step / 12); }
  const out = [];
  for (let guard = 0; guard < 400; guard++) {
    if (m >= 12) { y += Math.floor(m / 12); m %= 12; }
    const t = Date.UTC(y, m, 1) / 864e5;
    if (t > t1) break;
    if (t >= t0) out.push({ t, label: step >= 12 ? String(y) : m === 0 || out.length === 0 ? `${MONTHS[m]} ${y}` : MONTHS[m] });
    m += step;
  }
  return out;
}

const PANEL = 132, GAP = 46; // height of a panel below, and the space for its title

/** Labels with as many decimals as the step between them needs. */
function tickFormat(step) {
  const places = Math.max(0, Math.min(4, -Math.floor(Math.log10(step) + 1e-9) + (/^2\.?5/.test(step.toExponential()) ? 1 : 0)));
  return (v) => v.toFixed(places);
}
export const readOut = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));

const fmtDate = (t) => new Date(t * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export class TimeChart {
  constructor(host, opts = {}) {
    this.host = host;
    this.o = { height: 360, pad: [32, 24, 44, 64], yLabel: '', yFormat: (v) => v.toFixed(3), legend: true, zoom: true, ...opts };
    this.data = { series: [] };
    this.hiddenIds = new Set();
    this.zoomDom = null;
    this.listeners = {};
    host.classList.add('tc');
    host.replaceChildren();
    this.top = document.createElement('div');
    this.top.className = 'tc-top';
    host.append(this.top);
    this.svg = el('svg', { class: 'tc-svg', role: 'img', 'aria-label': opts.label || 'Time series chart' }, host);
    this.tip = document.createElement('div');
    this.tip.className = 'tc-tip';
    this.tip.hidden = true;
    host.append(this.tip);
    this.ro = new ResizeObserver(() => this.render());
    this.ro.observe(host);
    this.svg.addEventListener('pointermove', (e) => this.move(e));
    this.svg.addEventListener('pointerleave', () => { if (!this.drag) this.hover(null); });
    this.svg.addEventListener('pointerdown', (e) => this.down(e));
    this.svg.addEventListener('dblclick', () => this.resetZoom());
    this.top.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.reset != null) return this.resetZoom();
      const id = b.dataset.id;
      if (this.hiddenIds.has(id)) this.hiddenIds.delete(id); else this.hiddenIds.add(id);
      this.render();
    });
  }

  on(name, fn) { (this.listeners[name] ||= []).push(fn); return this; }
  emit(name, v) { (this.listeners[name] || []).forEach((f) => f(v)); }

  update(data) { this.data = data; this.render(); }
  resetZoom() { if (!this.zoomDom) return; this.zoomDom = null; this.render(); }

  visible() { return this.data.series.filter((s) => !this.hiddenIds.has(s.id)); }

  /** Height of the drawing, panels included. */
  height() { return this.o.height + (this.data.panels?.length || 0) * (PANEL + GAP); }

  timeDomain() {
    if (this.zoomDom) return this.zoomDom;
    if (this.data.xDomain) return this.data.xDomain;
    let t0 = Infinity, t1 = -Infinity;
    for (const s of this.visible()) for (const p of s.points) {
      if (!Number.isFinite(p.t)) continue;
      if (p.t < t0) t0 = p.t;
      if (p.t > t1) t1 = p.t;
    }
    const pad = (t1 - t0) * 0.012; // keeps the first and last marks whole
    return [t0 - pad, t1 + pad];
  }

  /** Range of the values in view. Rejected points (`edge`) never set it; those outside are drawn at the border, or not at all with `edge: 'cut'`. */
  valueDomain(list, t0, t1) {
    const scaled = list.some((s) => !s.edge && s.points.length) ? list.filter((s) => !s.edge) : list;
    let lo = Infinity, hi = -Infinity;
    for (const s of scaled) for (const p of s.points) {
      if (!Number.isFinite(p.t) || p.t < t0 || p.t > t1) continue;
      for (const v of s.kind === 'band' ? [p.lo, p.hi] : [p.v]) {
        if (!Number.isFinite(v)) continue;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (!Number.isFinite(lo)) return [0, 1];
    if (list.some((s) => s.kind === 'bars')) lo = Math.min(lo, 0);
    const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 0.01;
    return [list.some((s) => s.kind === 'bars') && lo === 0 ? 0 : lo - pad, hi + pad];
  }

  renderTop() {
    const items = this.data.series.filter((s) => s.legend !== false && s.label);
    const seen = new Set();
    const html = items.filter((s) => (seen.has(s.label) ? false : seen.add(s.label))).map((s) => {
      const off = this.hiddenIds.has(s.id);
      const mark = s.kind === 'line' ? `<i class="ln" style="background:${s.color}"></i>` : s.kind === 'bars' || s.kind === 'band' ? `<i class="sq" style="background:${s.color}"></i>` : `<i class="dt" style="${s.hollow ? `box-shadow:inset 0 0 0 1.5px ${s.color}` : `background:${s.color}`}"></i>`;
      return `<button type="button" data-id="${escH(s.id)}" aria-pressed="${!off}" title="${off ? 'Show' : 'Hide'} ${escH(s.label)}">${mark}${escH(s.label)}</button>`;
    }).join('');
    this.top.innerHTML = `${this.o.legend ? `<div class="tc-legend">${html}</div>` : '<span></span>'}${this.zoomDom ? '<button type="button" class="tc-reset" data-reset>Reset zoom</button>' : ''}`;
  }

  render() {
    const W = this.host.clientWidth;
    if (!W) return;
    this.renderTop();
    const H = this.height();
    const [pt, pr, pb, pl0] = this.o.pad;
    const pl = W < 520 ? Math.min(pl0, 50) : pl0;
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.svg.setAttribute('width', W);
    this.svg.setAttribute('height', H);
    this.svg.replaceChildren();
    const [t0, t1] = this.timeDomain();
    if (!Number.isFinite(t0) || t1 <= t0) {
      const tx = el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'tc-empty' }, this.svg);
      tx.textContent = this.data.empty || 'No data yet';
      this.scale = null;
      return;
    }
    const x = (t) => pl + ((t - t0) / (t1 - t0)) * (W - pl - pr);
    const panels = this.data.panels || [];
    const mainBottom = this.o.height - pb;
    const frame = (series, top, bottom, domain) => {
      const [y0, y1] = domain || this.valueDomain(series, t0, t1);
      return { series, top, bottom, y0, y1, y: (v) => top + (1 - (v - y0) / (y1 - y0)) * (bottom - top) };
    };
    const main = frame(this.visible(), pt, mainBottom, this.data.yDomain);
    const frames = [main, ...panels.map((p, i) => {
      const top = mainBottom + GAP + i * (PANEL + GAP);
      return { ...frame(p.series, top, top + PANEL), panel: p };
    })];
    const bottom = frames.at(-1).bottom;
    this.scale = { x, frames, t0, t1, pl, pr, pt, bottom, W, H };

    const months = timeTicks(t0, t1, W - pl - pr);
    const grid = el('g', { class: 'tc-grid' }, this.svg);
    const defs = el('defs', {}, this.svg);
    for (const f of frames) this.drawFrame(f, months, grid, defs);
    for (const tk of months) {
      const tx = el('text', { x: x(tk.t), y: bottom + 22, 'text-anchor': 'middle', class: 'tc-tick' }, grid);
      tx.textContent = tk.label;
    }
    this.drawMarkers(main);
    // titles stay readable where a date line passes behind them
    this.svg.append(...grid.querySelectorAll('.tc-label, .tc-note'));

    this.hoverG = el('g', { class: 'tc-hover', visibility: 'hidden' }, this.svg);
    this.cross = el('line', { y1: pt, y2: bottom, class: 'tc-cross' }, this.hoverG);
    this.dateChip = el('g', {}, this.hoverG);
    this.brush = el('rect', { y: pt, height: bottom - pt, class: 'tc-brush', visibility: 'hidden' }, this.svg);
  }

  /** Axis, grid and marks of the main plot or of one panel. */
  drawFrame(f, months, grid, defs) {
    const { x, t0, t1, pl, pr, W } = this.scale;
    const { ticks, step } = niceTicks(f.y0, f.y1, Math.max(3, Math.floor((f.bottom - f.top) / 52)));
    const label = f.panel ? tickFormat(step) : this.o.yFormat;
    for (const v of ticks) {
      if (v < f.y0 || v > f.y1) continue;
      el('line', { x1: pl, x2: W - pr, y1: f.y(v), y2: f.y(v) }, grid);
      const tx = el('text', { x: pl - 10, y: f.y(v) + 4, 'text-anchor': 'end', class: 'tc-tick' }, grid);
      tx.textContent = label(v);
    }
    for (const tk of months) el('line', { x1: x(tk.t), x2: x(tk.t), y1: f.top, y2: f.bottom + 5, class: 'tc-month' }, grid);
    el('line', { x1: pl, x2: W - pr, y1: f.bottom, y2: f.bottom, class: 'tc-axis' }, grid);
    const title = f.panel ? f.panel.label : this.o.yLabel;
    if (title) {
      if (f.panel) el('circle', { cx: pl - 5, cy: f.top - 16, r: 4.5, fill: f.panel.color }, grid);
      const tx = el('text', { x: f.panel ? pl + 6 : 2, y: f.top - (f.panel ? 11.5 : 14), class: 'tc-label' }, grid);
      tx.textContent = title;
      if (f.panel?.note) {
        const nt = el('text', { x: W - pr, y: f.top - 11.5, 'text-anchor': 'end', class: 'tc-note' }, grid);
        nt.textContent = f.panel.note;
        // the reading of a long title matters more than its note
        if (tx.getComputedTextLength() + nt.getComputedTextLength() + 24 > W - pr - pl) nt.remove();
      }
    }

    const clipId = `c${Math.random().toString(36).slice(2, 8)}`;
    el('rect', { x: pl, y: f.top - 5, width: W - pl - pr, height: f.bottom - f.top + 10 }, el('clipPath', { id: clipId }, defs));
    const plot = el('g', { 'clip-path': `url(#${clipId})` }, this.svg);
    if (!f.panel) (this.data.spans || []).forEach((s, i) => {
      const a = x(Math.max(s.t0, t0)), b = x(Math.min(s.t1, t1));
      if (b <= a) return;
      el('rect', { x: a, y: f.top, width: b - a, height: f.bottom - f.top, class: `tc-span${i % 2 ? ' alt' : ''}` }, plot);
      if (s.label && b - a > 80) {
        const tx = el('text', { x: a + 8, y: f.bottom - 10, class: 'tc-span-label' }, plot);
        tx.textContent = s.label;
      }
    });
    for (const s of f.series) this.drawSeries(s, f, plot);
  }

  drawSeries(s, { y, top, bottom, y0 }, plot) {
    const { x, t0, t1, pl, pr, W } = this.scale;
    const pts = s.points.filter((p) => Number.isFinite(p.t) && p.t >= t0 - 30 && p.t <= t1 + 30);
    if (!pts.length) return;
    if (s.kind === 'band') {
      const ok = pts.filter((p) => Number.isFinite(p.lo) && Number.isFinite(p.hi));
      let d = ok.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.hi).toFixed(1)}`).join('');
      for (let i = ok.length - 1; i >= 0; i--) d += `L${x(ok[i].t).toFixed(1)} ${y(ok[i].lo).toFixed(1)}`;
      el('path', { d: `${d}Z`, fill: s.color, opacity: s.opacity ?? 0.16 }, plot);
    } else if (s.kind === 'bars') {
      const bw = Math.max(1, ((W - pl - pr) / Math.max(1, t1 - t0)) * 0.8);
      const base = y(Math.max(y0, 0));
      let d = '';
      for (const p of pts) if (Number.isFinite(p.v) && p.v > 0) d += `M${(x(p.t) - bw / 2).toFixed(1)} ${base.toFixed(1)}V${y(p.v).toFixed(1)}h${bw.toFixed(1)}V${base.toFixed(1)}Z`;
      el('path', { d, fill: s.color, opacity: s.opacity ?? 0.75 }, plot);
    } else if (s.kind === 'line') {
      let d = '';
      let prev = null;
      for (const p of pts) {
        if (!Number.isFinite(p.v)) { prev = null; continue; }
        const gap = prev && s.maxGap && p.t - prev.t > s.maxGap;
        d += `${!prev || gap ? 'M' : 'L'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`;
        prev = p;
      }
      const line = { d, fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
      if (s.halo) el('path', { ...line, stroke: '#fff', 'stroke-width': (s.width ?? 2) + 4, opacity: 0.85 }, plot);
      el('path', { ...line, stroke: s.color, 'stroke-width': s.width ?? 2, 'stroke-dasharray': s.dash, opacity: s.opacity ?? 1 }, plot);
    } else {
      const r = s.r ?? 2.6;
      const at = pts.filter((p) => Number.isFinite(p.v)).map((p) => [x(p.t), s.edge === true ? Math.max(top + r, Math.min(bottom - r, y(p.v))) : y(p.v)]);
      // a white ring keeps neighbours apart; it needs one element per point, so only for short series
      if (s.ring && at.length <= 800) {
        const g = el('g', { fill: s.color, stroke: '#fff', 'stroke-width': 1.5, opacity: s.opacity ?? 1 }, plot);
        for (const [cx, cy] of at) el('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r }, g);
        return;
      }
      const d = at.map(([cx, cy]) => `M${(cx - r).toFixed(1)} ${cy.toFixed(1)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`).join('');
      el('path', s.hollow ? { d, fill: '#fff', stroke: s.color, 'stroke-width': 1.5, opacity: s.opacity ?? 1 } : { d, fill: s.color, opacity: s.opacity ?? 1 }, plot);
    }
  }

  drawMarkers({ y }) {
    const { x, t0, t1, pl, pr, pt, bottom, W } = this.scale;
    const gm = el('g', { class: 'tc-markers' }, this.svg);
    const lanes = [];
    for (const m of this.data.markers || []) {
      if (!Number.isFinite(m.t) || m.t < t0 || m.t > t1) continue;
      const mx = x(m.t);
      if (m.ci) {
        const a = x(Math.max(t0, m.ci[0])), b = x(Math.min(t1, m.ci[1]));
        el('rect', { x: a, y: pt, width: Math.max(1, b - a), height: bottom - pt, fill: m.color, opacity: 0.1 }, gm);
      }
      el('line', { x1: mx, x2: mx, y1: pt + 4, y2: bottom, stroke: m.color, 'stroke-width': 1.5, 'stroke-dasharray': '4 4' }, gm);
      if (Number.isFinite(m.v)) el('circle', { cx: mx, cy: y(m.v), r: 6.5, fill: m.color, stroke: '#fff', 'stroke-width': 2.5 }, gm);
      const w = m.label.length * 7.4 + 14;
      const lx = Math.min(W - pr - w / 2, Math.max(pl + w / 2, mx));
      let lane = 0;
      while (lanes.some((l) => l.lane === lane && Math.abs(l.x - lx) < (l.w + w) / 2 + 4)) lane++;
      lanes.push({ x: lx, w, lane });
      const ly = pt - 2 + lane * 22;
      el('rect', { x: lx - w / 2, y: ly - 9, width: w, height: 18, rx: 5, fill: m.color }, gm);
      const tx = el('text', { x: lx, y: ly + 4, 'text-anchor': 'middle', class: 'tc-marker' }, gm);
      tx.textContent = m.label;
    }
  }

  /** Time under a horizontal position in the drawing. */
  timeAt(px) {
    const { t0, t1, pl, pr, W } = this.scale;
    return t0 + ((px - pl) / (W - pl - pr)) * (t1 - t0);
  }

  move(e) {
    if (this.drag && this.scale) {
      const r = this.svg.getBoundingClientRect();
      const px = Math.max(this.scale.pl, Math.min(this.scale.W - this.scale.pr, e.clientX - r.left));
      const a = Math.min(px, this.drag.x0), b = Math.max(px, this.drag.x0);
      this.drag.x1 = px;
      this.brush.setAttribute('x', a);
      this.brush.setAttribute('width', b - a);
      this.brush.setAttribute('visibility', b - a > 4 ? 'visible' : 'hidden');
      return;
    }
    this.hover(e);
  }

  down(e) {
    if (!this.o.zoom || !this.scale || e.button !== 0 || e.pointerType === 'touch') return;
    const px = e.clientX - this.svg.getBoundingClientRect().left;
    if (px < this.scale.pl || px > this.scale.W - this.scale.pr) return;
    this.svg.setPointerCapture(e.pointerId);
    this.drag = { x0: px, x1: px };
    const up = () => {
      this.svg.removeEventListener('pointerup', up);
      const d = this.drag;
      this.drag = null;
      this.brush.setAttribute('visibility', 'hidden');
      if (Math.abs(d.x1 - d.x0) < 12) return;
      const a = this.timeAt(Math.min(d.x0, d.x1)), b = this.timeAt(Math.max(d.x0, d.x1));
      if (b - a < 3) return;
      this.zoomDom = [a, b];
      this.render();
    };
    this.svg.addEventListener('pointerup', up);
  }

  hover(e) {
    if (!e || !this.scale) { this.tip.hidden = true; this.hoverG?.setAttribute('visibility', 'hidden'); this.emit('hover', null); return; }
    const px = e.clientX - this.svg.getBoundingClientRect().left;
    const { x, frames, pl, pr, pt, bottom, W } = this.scale;
    if (px < pl || px > W - pr) return this.hover(null);
    const t = this.timeAt(px);
    const nearest = (points, at) => {
      let best = null, bd = Infinity;
      for (const p of points) { const d = Math.abs(p.t - at); if (d < bd && Number.isFinite(p.v)) { bd = d; best = p; } }
      return [best, bd];
    };
    const primary = this.visible().find((s) => s.primary);
    const snapT = (primary && nearest(primary.points, t)[0]?.t) ?? t;
    const rows = [], hits = [];
    for (const f of frames) for (const s of f.series) {
      if (s.tooltip === false || s.kind === 'band') continue;
      const [best, off] = nearest(s.points, snapT);
      if (!best || off > (s.snap ?? 6)) continue;
      rows.push([s.name || s.label || f.panel?.label || s.id, s.read ? s.read(best) : f.panel ? readOut(best.v) : this.o.yFormat(best.v), s.color]);
      hits.push({ cx: x(best.t), cy: Math.max(f.top, Math.min(f.bottom, f.y(best.v))), color: s.color });
    }
    const cx = x(snapT);
    this.cross.setAttribute('x1', cx);
    this.cross.setAttribute('x2', cx);
    this.hoverG.querySelectorAll('circle').forEach((c) => c.remove());
    for (const h of hits) el('circle', { cx: h.cx, cy: h.cy, r: 5.5, fill: h.color, stroke: '#fff', 'stroke-width': 2 }, this.hoverG);
    this.dateChip.replaceChildren();
    const label = fmtDate(snapT);
    const w = label.length * 7 + 16;
    const lx = Math.min(W - pr - w / 2, Math.max(pl + w / 2, cx));
    el('rect', { x: lx - w / 2, y: bottom + 6, width: w, height: 22, rx: 6, class: 'tc-chip' }, this.dateChip);
    const tx = el('text', { x: lx, y: bottom + 21, 'text-anchor': 'middle', class: 'tc-chip-text' }, this.dateChip);
    tx.textContent = label;
    this.hoverG.setAttribute('visibility', 'visible');
    if (rows.length) {
      this.tip.innerHTML = rows.map(([l, v, c]) => `<span><i style="background:${c}"></i>${escH(l)}<em>${escH(v)}</em></span>`).join('');
      this.tip.hidden = false;
      const tw = this.tip.offsetWidth;
      const left = cx + 16 + tw > W - pr ? cx - tw - 16 : cx + 16;
      this.tip.style.transform = `translate(${Math.max(4, left)}px, ${pt + this.top.offsetHeight + 4}px)`;
    } else this.tip.hidden = true;
    this.emit('hover', snapT);
  }

  destroy() { this.ro.disconnect(); this.host.replaceChildren(); }
}

export { fmtDate };
