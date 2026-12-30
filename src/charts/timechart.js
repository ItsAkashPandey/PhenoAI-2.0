// SVG time-series chart: dots, lines, bands, bars, season spans, transition markers,
// a second axis, a legend that toggles series, a hairline read-out and drag-to-zoom.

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

const fmtDate = (t) => new Date(t * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export class TimeChart {
  constructor(host, opts = {}) {
    this.host = host;
    this.o = { height: 360, pad: [32, 24, 44, 64], yLabel: '', yFormat: (v) => v.toFixed(3), y2Format: (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2)), legend: true, zoom: true, ...opts };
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

  domain() {
    const d = this.data;
    let t0 = Infinity, t1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const s of this.visible()) {
      for (const p of s.points) {
        if (!Number.isFinite(p.t)) continue;
        if (s.axis !== 'y2') { if (p.t < t0) t0 = p.t; if (p.t > t1) t1 = p.t; }
      }
    }
    if (d.xDomain) [t0, t1] = d.xDomain;
    if (this.zoomDom) [t0, t1] = this.zoomDom;
    // rejected points (`edge`) never set the scale; those outside it are drawn at the border
    const shown = this.visible();
    const scaled = shown.some((s) => !s.edge && s.axis !== 'y2' && s.points.length) ? shown.filter((s) => !s.edge) : shown;
    for (const s of scaled) {
      for (const p of s.points) {
        if (!Number.isFinite(p.t) || p.t < t0 || p.t > t1) continue;
        const vals = s.kind === 'band' ? [p.lo, p.hi] : [p.v];
        for (const v of vals) {
          if (!Number.isFinite(v)) continue;
          if (s.axis === 'y2') { if (v < z0) z0 = v; if (v > z1) z1 = v; }
          else { if (v < y0) y0 = v; if (v > y1) y1 = v; }
        }
      }
    }
    if (d.yDomain) [y0, y1] = d.yDomain;
    else { const pad = (y1 - y0) * 0.08 || 0.01; y0 -= pad; y1 += pad; }
    if (d.y2Domain) [z0, z1] = d.y2Domain;
    else if (Number.isFinite(z0)) { const pad = (z1 - z0) * 0.08 || 1; z0 -= pad; z1 += pad; if (d.y2Zero && z0 > 0) z0 = 0; }
    return { t0, t1, y0, y1, z0, z1 };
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
    const H = this.o.height;
    const hasY2 = this.visible().some((s) => s.axis === 'y2' && s.points.length);
    const [pt, prr, pb, pl] = this.o.pad;
    const pr = hasY2 ? Math.max(prr, 64) : prr;
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.svg.setAttribute('width', W);
    this.svg.setAttribute('height', H);
    this.svg.replaceChildren();
    const dom = this.domain();
    if (!Number.isFinite(dom.t0) || dom.t1 <= dom.t0) {
      const tx = el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'tc-empty' }, this.svg);
      tx.textContent = this.data.empty || 'No data yet';
      this.scale = null;
      return;
    }
    const x = (t) => pl + ((t - dom.t0) / (dom.t1 - dom.t0)) * (W - pl - pr);
    const yT = niceTicks(dom.y0, dom.y1, Math.max(3, Math.floor((H - pt - pb) / 52)));
    const y = (v) => pt + (1 - (v - dom.y0) / (dom.y1 - dom.y0)) * (H - pt - pb);
    const z = (v) => pt + (1 - (v - dom.z0) / (dom.z1 - dom.z0)) * (H - pt - pb);
    this.scale = { x, y, z, dom, pl, pr, pt, pb, W, H };

    const gGrid = el('g', { class: 'tc-grid' }, this.svg);
    for (const v of yT.ticks) {
      if (v < dom.y0 || v > dom.y1) continue;
      el('line', { x1: pl, x2: W - pr, y1: y(v), y2: y(v) }, gGrid);
      const tx = el('text', { x: pl - 12, y: y(v) + 4, 'text-anchor': 'end', class: 'tc-tick' }, gGrid);
      tx.textContent = this.o.yFormat(v);
    }
    if (hasY2) {
      const zT = niceTicks(dom.z0, dom.z1, Math.max(3, Math.floor((H - pt - pb) / 52)));
      const places = Math.max(0, Math.min(4, -Math.floor(Math.log10(zT.step) + 1e-9) + (/^2\.?5/.test(zT.step.toExponential()) ? 1 : 0)));
      for (const v of zT.ticks) {
        if (v < dom.z0 || v > dom.z1) continue;
        const tx = el('text', { x: W - pr + 12, y: z(v) + 4, class: 'tc-tick tc-y2' }, gGrid);
        tx.textContent = v.toFixed(places);
      }
    }
    for (const tk of timeTicks(dom.t0, dom.t1, W - pl - pr)) {
      el('line', { x1: x(tk.t), x2: x(tk.t), y1: H - pb, y2: H - pb + 6, class: 'tc-tickmark' }, gGrid);
      const tx = el('text', { x: x(tk.t), y: H - pb + 22, 'text-anchor': 'middle', class: 'tc-tick' }, gGrid);
      tx.textContent = tk.label;
    }
    el('line', { x1: pl, x2: W - pr, y1: H - pb, y2: H - pb, class: 'tc-axis' }, gGrid);
    if (this.o.yLabel) {
      const tx = el('text', { x: pl - 12, y: pt - 14, class: 'tc-label' }, gGrid);
      tx.textContent = this.o.yLabel;
    }
    if (hasY2 && this.data.y2Label) {
      const tx = el('text', { x: W - pr + 12, y: pt - 14, 'text-anchor': 'end', class: 'tc-label tc-y2' }, gGrid);
      tx.setAttribute('x', W - 4);
      tx.textContent = this.data.y2Label;
    }

    const clipId = `c${Math.random().toString(36).slice(2, 8)}`;
    const cp = el('clipPath', { id: clipId }, el('defs', {}, this.svg));
    el('rect', { x: pl, y: pt - 4, width: W - pl - pr, height: H - pt - pb + 8 }, cp);
    const plot = el('g', { 'clip-path': `url(#${clipId})` }, this.svg);

    (this.data.spans || []).forEach((s, i) => {
      const a = x(Math.max(s.t0, dom.t0));
      const b = x(Math.min(s.t1, dom.t1));
      if (b <= a) return;
      el('rect', { x: a, y: pt, width: b - a, height: H - pt - pb, class: `tc-span${i % 2 ? ' alt' : ''}${s.active ? ' active' : ''}` }, plot);
      if (s.label && b - a > 80) {
        const tx = el('text', { x: a + 8, y: H - pb - 10, class: 'tc-span-label' }, plot);
        tx.textContent = s.label;
      }
    });

    for (const s of this.visible()) {
      const sy = s.axis === 'y2' ? z : y;
      const pts = s.points.filter((p) => Number.isFinite(p.t) && p.t >= dom.t0 - 30 && p.t <= dom.t1 + 30);
      if (!pts.length) continue;
      if (s.kind === 'band') {
        let d = '';
        const ok = pts.filter((p) => Number.isFinite(p.lo) && Number.isFinite(p.hi));
        ok.forEach((p, i) => { d += `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${sy(p.hi).toFixed(1)}`; });
        for (let i = ok.length - 1; i >= 0; i--) d += `L${x(ok[i].t).toFixed(1)} ${sy(ok[i].lo).toFixed(1)}`;
        el('path', { d: `${d}Z`, fill: s.color, opacity: s.opacity ?? 0.16 }, plot);
      } else if (s.kind === 'bars') {
        const days = Math.max(1, dom.t1 - dom.t0);
        const bw = Math.max(1, ((W - pl - pr) / days) * (s.barDays || 1) * 0.8);
        let d = '';
        const base = sy(Math.max(s.axis === 'y2' ? dom.z0 : dom.y0, 0));
        for (const p of pts) if (Number.isFinite(p.v) && p.v > 0) d += `M${(x(p.t) - bw / 2).toFixed(1)} ${base.toFixed(1)}V${sy(p.v).toFixed(1)}h${bw.toFixed(1)}V${base.toFixed(1)}Z`;
        el('path', { d, fill: s.color, opacity: s.opacity ?? 0.5 }, plot);
      } else if (s.kind === 'line') {
        let d = '';
        let prev = null;
        for (const p of pts) {
          if (!Number.isFinite(p.v)) { prev = null; continue; }
          const gap = prev && s.maxGap && p.t - prev.t > s.maxGap;
          d += `${!prev || gap ? 'M' : 'L'}${x(p.t).toFixed(1)} ${sy(p.v).toFixed(1)}`;
          prev = p;
        }
        el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': s.width ?? 2, 'stroke-dasharray': s.dash, opacity: s.opacity ?? 1, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, plot);
        if (s.dots) for (const p of pts) if (Number.isFinite(p.v)) el('circle', { cx: x(p.t).toFixed(1), cy: sy(p.v).toFixed(1), r: 3, fill: s.color }, plot);
      } else {
        const r = s.r ?? 2.6;
        let d = '';
        for (const p of pts) {
          if (!Number.isFinite(p.v)) continue;
          const cx = x(p.t), cy = s.edge ? Math.max(pt + r, Math.min(H - pb - r, sy(p.v))) : sy(p.v);
          d += `M${(cx - r).toFixed(1)} ${cy.toFixed(1)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
        }
        el('path', s.hollow ? { d, fill: 'none', stroke: s.color, 'stroke-width': 1.4, opacity: s.opacity ?? 1 } : { d, fill: s.color, opacity: s.opacity ?? 1 }, plot);
      }
    }

    const gm = el('g', { class: 'tc-markers' }, this.svg);
    const lanes = [];
    for (const m of this.data.markers || []) {
      if (!Number.isFinite(m.t) || m.t < dom.t0 || m.t > dom.t1) continue;
      const mx = x(m.t);
      if (m.ci) {
        const a = x(Math.max(dom.t0, m.ci[0]));
        const b = x(Math.min(dom.t1, m.ci[1]));
        el('rect', { x: a, y: pt, width: Math.max(1, b - a), height: H - pt - pb, fill: m.color, opacity: 0.1 }, gm);
      }
      el('line', { x1: mx, x2: mx, y1: pt + 4, y2: H - pb, stroke: m.color, 'stroke-width': 1.2, 'stroke-dasharray': '4 3' }, gm);
      if (Number.isFinite(m.v)) el('circle', { cx: mx, cy: y(m.v), r: 5, fill: m.color, stroke: '#fff', 'stroke-width': 2 }, gm);
      const w = m.label.length * 7.4 + 14;
      let lane = 0;
      while (lanes.some((l) => l.lane === lane && Math.abs(l.x - mx) < (l.w + w) / 2 + 4)) lane++;
      lanes.push({ x: mx, w, lane });
      const ly = pt - 2 + lane * 22;
      const lx = Math.min(W - pr - w / 2, Math.max(pl + w / 2, mx));
      el('rect', { x: lx - w / 2, y: ly - 9, width: w, height: 18, rx: 5, fill: m.color }, gm);
      const tx = el('text', { x: lx, y: ly + 4, 'text-anchor': 'middle', class: 'tc-marker' }, gm);
      tx.textContent = m.label;
    }

    this.hoverG = el('g', { class: 'tc-hover', visibility: 'hidden' }, this.svg);
    this.cross = el('line', { y1: pt, y2: H - pb, class: 'tc-cross' }, this.hoverG);
    this.dateChip = el('g', {}, this.hoverG);
    this.brush = el('rect', { y: pt, height: H - pt - pb, class: 'tc-brush', visibility: 'hidden' }, this.svg);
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
    const r = this.svg.getBoundingClientRect();
    const px = e.clientX - r.left;
    if (px < this.scale.pl || px > this.scale.W - this.scale.pr) return;
    this.svg.setPointerCapture(e.pointerId);
    this.drag = { x0: px, x1: px };
    const up = () => {
      this.svg.removeEventListener('pointerup', up);
      const d = this.drag;
      this.drag = null;
      this.brush.setAttribute('visibility', 'hidden');
      if (Math.abs(d.x1 - d.x0) < 12) return;
      const { pl, pr, W, dom } = this.scale;
      const toT = (px2) => dom.t0 + ((px2 - pl) / (W - pl - pr)) * (dom.t1 - dom.t0);
      const a = toT(Math.min(d.x0, d.x1)), b = toT(Math.max(d.x0, d.x1));
      if (b - a < 3) return;
      this.zoomDom = [a, b];
      this.render();
    };
    this.svg.addEventListener('pointerup', up);
  }

  hover(e) {
    if (!e || !this.scale) { this.tip.hidden = true; this.hoverG?.setAttribute('visibility', 'hidden'); this.emit('hover', null); return; }
    const r = this.svg.getBoundingClientRect();
    const px = e.clientX - r.left;
    const { x, y, z, dom, pl, pr, pt, pb, W, H } = this.scale;
    if (px < pl || px > W - pr) return this.hover(null);
    const t = dom.t0 + ((px - pl) / (W - pl - pr)) * (dom.t1 - dom.t0);
    const rows = [];
    let snapT = t;
    const hits = [];
    const primary = this.visible().find((s) => s.primary);
    if (primary) {
      let bd = Infinity;
      for (const p of primary.points) { const d = Math.abs(p.t - t); if (d < bd && Number.isFinite(p.v)) { bd = d; snapT = p.t; } }
    }
    for (const s of this.visible()) {
      if (s.tooltip === false || s.kind === 'band') continue;
      let best = null, bd = Infinity;
      for (const p of s.points) {
        const d = Math.abs(p.t - snapT);
        if (d < bd && Number.isFinite(p.v)) { bd = d; best = p; }
      }
      if (best && bd <= (s.snap ?? 6)) {
        rows.push([s.label || s.id, s.format ? s.format(best.v) : (s.axis === 'y2' ? this.o.y2Format : this.o.yFormat)(best.v), s.color]);
        hits.push({ cx: x(best.t), cy: Math.max(pt, Math.min(H - pb, (s.axis === 'y2' ? z : y)(best.v))), color: s.color });
      }
    }
    const cx = x(snapT);
    this.cross.setAttribute('x1', cx);
    this.cross.setAttribute('x2', cx);
    this.hoverG.querySelectorAll('circle').forEach((c) => c.remove());
    for (const h of hits) el('circle', { cx: h.cx, cy: h.cy, r: 4.5, fill: h.color, stroke: '#fff', 'stroke-width': 2 }, this.hoverG);
    this.dateChip.replaceChildren();
    const label = fmtDate(snapT);
    const w = label.length * 7 + 16;
    const lx = Math.min(W - pr - w / 2, Math.max(pl + w / 2, cx));
    el('rect', { x: lx - w / 2, y: H - pb + 6, width: w, height: 22, rx: 6, class: 'tc-chip' }, this.dateChip);
    const tx = el('text', { x: lx, y: H - pb + 21, 'text-anchor': 'middle', class: 'tc-chip-text' }, this.dateChip);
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
