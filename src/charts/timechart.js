// A small SVG time-series chart: dots, lines, bands, bars, season spans,
// transition markers, a second axis and a hover read-out.

const NS = 'http://www.w3.org/2000/svg';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
  if (parent) parent.append(n);
  return n;
};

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
  const want = Math.max(2, Math.floor(width / 84));
  const months = (t1 - t0) / 30.44;
  const step = [1, 2, 3, 4, 6, 12, 24, 60].find((m) => months / m <= want) || 120;
  const d0 = new Date(t0 * 864e5);
  let y = d0.getUTCFullYear();
  let m = d0.getUTCMonth();
  m = Math.ceil(m / Math.min(step, 12)) * Math.min(step, 12);
  if (step >= 12) { m = 0; y = Math.ceil(y / (step / 12)) * (step / 12); }
  const out = [];
  for (let guard = 0; guard < 400; guard++) {
    const t = Date.UTC(y, m, 1) / 864e5;
    if (t > t1) break;
    if (t >= t0) out.push({ t, label: step >= 12 ? String(y) : m === 0 || out.length === 0 ? `${MONTHS[m]} ${y}` : MONTHS[m] });
    m += step;
    while (m >= 12) { m -= 12; y++; }
  }
  return out;
}

const fmtDate = (t) => new Date(t * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export class TimeChart {
  constructor(host, opts = {}) {
    this.host = host;
    this.o = { height: 340, pad: [18, 16, 30, 52], yLabel: '', y2Label: '', yFormat: (v) => v.toFixed(3), y2Format: (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)), ...opts };
    this.data = { series: [] };
    this.listeners = {};
    host.classList.add('tc');
    this.svg = el('svg', { class: 'tc-svg', role: 'img', 'aria-label': opts.label || 'Time series chart' }, host);
    this.tip = document.createElement('div');
    this.tip.className = 'tc-tip';
    this.tip.hidden = true;
    host.append(this.tip);
    this.ro = new ResizeObserver(() => this.render());
    this.ro.observe(host);
    this.svg.addEventListener('pointermove', (e) => this.hover(e));
    this.svg.addEventListener('pointerleave', () => this.hover(null));
  }

  on(name, fn) { (this.listeners[name] ||= []).push(fn); return this; }
  emit(name, v) { (this.listeners[name] || []).forEach((f) => f(v)); }

  update(data) { this.data = data; this.render(); }

  domain() {
    const d = this.data;
    let t0 = Infinity, t1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const s of d.series) {
      for (const p of s.points) {
        if (!Number.isFinite(p.t)) continue;
        if (s.axis !== 'y2' || !d.xFromPrimary) { if (p.t < t0) t0 = p.t; if (p.t > t1) t1 = p.t; }
        const vals = s.kind === 'band' ? [p.lo, p.hi] : [p.v];
        for (const v of vals) {
          if (!Number.isFinite(v)) continue;
          if (s.axis === 'y2') { if (v < z0) z0 = v; if (v > z1) z1 = v; }
          else { if (v < y0) y0 = v; if (v > y1) y1 = v; }
        }
      }
    }
    if (d.xDomain) [t0, t1] = d.xDomain;
    if (d.yDomain) [y0, y1] = d.yDomain;
    else { const pad = (y1 - y0) * 0.08 || 0.01; y0 -= pad; y1 += pad; }
    if (d.y2Domain) [z0, z1] = d.y2Domain;
    else if (Number.isFinite(z0)) { const pad = (z1 - z0) * 0.08 || 1; z0 -= pad; z1 += pad; }
    return { t0, t1, y0, y1, z0, z1 };
  }

  render() {
    const W = this.host.clientWidth;
    if (!W) return;
    const H = this.o.height;
    const hasY2 = this.data.series.some((s) => s.axis === 'y2' && s.points.length);
    const [pt, prr, pb, pl] = this.o.pad;
    const pr = hasY2 ? Math.max(prr, 52) : prr;
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.svg.setAttribute('width', W);
    this.svg.setAttribute('height', H);
    this.svg.replaceChildren();
    const dom = this.domain();
    if (!Number.isFinite(dom.t0) || dom.t1 <= dom.t0) {
      const tx = el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'tc-empty' }, this.svg);
      tx.textContent = this.data.empty || 'No data yet';
      return;
    }
    const x = (t) => pl + ((t - dom.t0) / (dom.t1 - dom.t0)) * (W - pl - pr);
    const yT = niceTicks(dom.y0, dom.y1, Math.max(4, Math.floor((H - pt - pb) / 44)));
    const y = (v) => pt + (1 - (v - dom.y0) / (dom.y1 - dom.y0)) * (H - pt - pb);
    const z = (v) => pt + (1 - (v - dom.z0) / (dom.z1 - dom.z0)) * (H - pt - pb);
    this.scale = { x, y, z, dom, pl, pr, pt, pb, W, H };

    const gGrid = el('g', { class: 'tc-grid' }, this.svg);
    for (const v of yT.ticks) {
      if (v < dom.y0 || v > dom.y1) continue;
      el('line', { x1: pl, x2: W - pr, y1: y(v), y2: y(v) }, gGrid);
      const tx = el('text', { x: pl - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'tc-tick' }, gGrid);
      tx.textContent = this.o.yFormat(v);
    }
    if (hasY2) {
      const zT = niceTicks(dom.z0, dom.z1, Math.max(4, Math.floor((H - pt - pb) / 44)));
      for (const v of zT.ticks) {
        if (v < dom.z0 || v > dom.z1) continue;
        const tx = el('text', { x: W - pr + 8, y: z(v) + 4, class: 'tc-tick tc-y2' }, gGrid);
        tx.textContent = this.o.y2Format(v);
      }
    }
    for (const tk of timeTicks(dom.t0, dom.t1, W - pl - pr)) {
      el('line', { x1: x(tk.t), x2: x(tk.t), y1: H - pb, y2: H - pb + 5, class: 'tc-tickmark' }, gGrid);
      const tx = el('text', { x: x(tk.t), y: H - pb + 19, 'text-anchor': 'middle', class: 'tc-tick' }, gGrid);
      tx.textContent = tk.label;
    }
    el('line', { x1: pl, x2: W - pr, y1: H - pb, y2: H - pb, class: 'tc-axis' }, gGrid);
    if (this.o.yLabel) {
      const tx = el('text', { x: pl, y: pt - 6, class: 'tc-label' }, gGrid);
      tx.textContent = this.o.yLabel;
    }
    if (hasY2 && this.data.y2Label) {
      const tx = el('text', { x: W - pr, y: pt - 6, 'text-anchor': 'end', class: 'tc-label tc-y2' }, gGrid);
      tx.textContent = this.data.y2Label;
    }

    const clipId = `c${Math.random().toString(36).slice(2, 8)}`;
    const cp = el('clipPath', { id: clipId }, el('defs', {}, this.svg));
    el('rect', { x: pl, y: pt - 2, width: W - pl - pr, height: H - pt - pb + 4 }, cp);
    const plot = el('g', { 'clip-path': `url(#${clipId})` }, this.svg);

    (this.data.spans || []).forEach((s, i) => {
      const a = x(Math.max(s.t0, dom.t0));
      const b = x(Math.min(s.t1, dom.t1));
      if (b <= a) return;
      el('rect', { x: a, y: pt, width: b - a, height: H - pt - pb, class: `tc-span${i % 2 ? ' alt' : ''}${s.active ? ' active' : ''}` }, plot);
      if (s.label && b - a > 70) {
        const tx = el('text', { x: a + 8, y: pt + 14, class: 'tc-span-label' }, plot);
        tx.textContent = s.label;
      }
    });

    for (const s of this.data.series) {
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
        const bw = Math.max(1, ((W - pl - pr) / ((dom.t1 - dom.t0) || 1)) * 0.8);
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
        el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': s.width ?? 2, 'stroke-dasharray': s.dash, opacity: s.opacity ?? 1, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: s.className }, plot);
      } else {
        const r = s.r ?? 2.4;
        let d = '';
        for (const p of pts) {
          if (!Number.isFinite(p.v)) continue;
          const cx = x(p.t), cy = sy(p.v);
          d += `M${(cx - r).toFixed(1)} ${cy.toFixed(1)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
        }
        el('path', s.hollow ? { d, fill: 'none', stroke: s.color, 'stroke-width': 1.2, opacity: s.opacity ?? 1 } : { d, fill: s.color, opacity: s.opacity ?? 1 }, plot);
      }
    }

    const gm = el('g', { class: 'tc-markers' }, this.svg);
    const placed = [];
    for (const m of this.data.markers || []) {
      if (!Number.isFinite(m.t) || m.t < dom.t0 || m.t > dom.t1) continue;
      if (m.ci) {
        const a = x(Math.max(dom.t0, m.ci[0]));
        const b = x(Math.min(dom.t1, m.ci[1]));
        el('rect', { x: a, y: pt, width: Math.max(1, b - a), height: H - pt - pb, fill: m.color, opacity: 0.1 }, gm);
      }
      el('line', { x1: x(m.t), x2: x(m.t), y1: pt + 18, y2: H - pb, stroke: m.color, 'stroke-width': 1.4, 'stroke-dasharray': '3 3' }, gm);
      if (Number.isFinite(m.v)) el('circle', { cx: x(m.t), cy: y(m.v), r: 4.5, fill: m.color, stroke: '#fff', 'stroke-width': 1.6 }, gm);
      let ly = pt + 12;
      while (placed.some((p) => Math.abs(p.x - x(m.t)) < 40 && p.y === ly)) ly += 16;
      placed.push({ x: x(m.t), y: ly });
      const tx = el('text', { x: x(m.t), y: ly, 'text-anchor': 'middle', class: 'tc-marker', fill: m.color }, gm);
      tx.textContent = m.label;
    }

    this.cross = el('line', { y1: pt, y2: H - pb, class: 'tc-cross', visibility: 'hidden' }, this.svg);
  }

  hover(e) {
    if (!e || !this.scale) { this.tip.hidden = true; this.cross?.setAttribute('visibility', 'hidden'); this.emit('hover', null); return; }
    const r = this.svg.getBoundingClientRect();
    const px = e.clientX - r.left;
    const { x, dom, pl, pr, W } = this.scale;
    if (px < pl || px > W - pr) return this.hover(null);
    const t = dom.t0 + ((px - pl) / (W - pl - pr)) * (dom.t1 - dom.t0);
    const rows = [];
    let snapT = t;
    for (const s of this.data.series) {
      if (s.tooltip === false || s.kind === 'band') continue;
      let best = null, bd = Infinity;
      for (const p of s.points) {
        const d = Math.abs(p.t - t);
        if (d < bd && Number.isFinite(p.v)) { bd = d; best = p; }
      }
      if (best && bd <= (s.snap ?? 6)) {
        rows.push([s.label || s.id, s.format ? s.format(best.v) : (s.axis === 'y2' ? this.o.y2Format : this.o.yFormat)(best.v), s.color]);
        if (s.primary) snapT = best.t;
      }
    }
    this.cross.setAttribute('x1', x(snapT));
    this.cross.setAttribute('x2', x(snapT));
    this.cross.setAttribute('visibility', 'visible');
    this.tip.innerHTML = `<b>${fmtDate(snapT)}</b>${rows.map(([l, v, c]) => `<span><i style="background:${c}"></i>${l}<em>${v}</em></span>`).join('')}`;
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth;
    this.tip.style.transform = `translate(${Math.min(W - tw - 4, Math.max(4, x(snapT) + 14))}px, 8px)`;
    this.emit('hover', snapT);
  }

  destroy() { this.ro.disconnect(); this.host.replaceChildren(); }
}

export { fmtDate };
