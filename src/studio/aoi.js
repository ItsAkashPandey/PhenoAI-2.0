// Step 3, Area: draw the region of interest by hand, or segment it. Segmenting has two
// steps: click the plants to keep (and the things to leave out) so Segment Anything 2.1
// outlines them, then split that mask into k-means regions as in the PhenoAI papers and
// pick the regions. Mark the white panel. Areas follow camera shifts found by phase correlation.

import { S, emit, on, ask, keptItems, fmt, PALETTE, vegRois } from './state.js';
import { record, beginEdit } from './history.js';
import { decodeMask, encodeMask } from '../engine/pixels.js';
import { viewSegments, smoothShifts } from '../engine/vision.js';
import { TimeChart } from '../charts/timechart.js';
import { thumbUrl, fullUrl, pixelSource } from './files.js';
import { toast, esc, I, shake, enhance } from '../shell.js';
import { busyHTML, startOrbs, setBusy } from './orb.js';

const REGION_COLORS = ['#22c55e', '#f59e0b', '#38bdf8', '#e879f9', '#f43f5e', '#a3e635', '#fb923c', '#2dd4bf', '#818cf8', '#facc15',
  '#4ade80', '#f472b6', '#60a5fa', '#c084fc', '#fbbf24', '#34d399', '#f87171', '#a78bfa', '#fde047', '#5eead4'];
const TOOLS = {
  rect: { label: 'Rectangle', icon: 'rectangle', key: 'R', hint: 'Drag a box on the image.' },
  polygon: { label: 'Polygon', icon: 'polygon', key: 'P', hint: 'Click corners. Click the first corner, press Enter or double-click to close.' },
  select: { label: 'Select', icon: 'cursor', key: 'V', hint: 'Click an area to select it. Drag to move, drag a handle to reshape, Delete removes it.' },
  include: { label: 'Include', icon: 'plus', key: 'I', hint: 'Click the plants to measure. Shift-click or right-click to exclude.' },
  exclude: { label: 'Exclude', icon: 'minus', key: 'X', hint: 'Click sky, soil, the mast or other species to leave them out.' },
  pick: { label: 'Pick regions', icon: 'selection', key: 'K', hint: 'Click a numbered region to add it or take it out.' },
  panel: { label: 'Panel box', icon: 'rectangle', key: 'W', hint: 'Drag a box over the white part of the reference panel.' },
};
const toolsFor = (t) => (t === 'segment' ? (S.seg.stage === 'split' ? ['pick'] : ['include', 'exclude']) : { draw: ['rect', 'polygon', 'select'], panel: ['panel', 'select'], shift: ['select'] }[t]);

let tool = 'rect';
let tab = 'draw';
let selId = null;
let draft = null;
let drag = null;
let frameIdx = null;
let ui = null;
let seg = null; // k-means regions for the current mask
let hidden = new Set();
let showOverlay = true;
let playing = 0;
let fullTimer = 0;
let shiftBusy = false;
let wrapSize = null;
let cmp = { id: null, mode: 'swipe', x: 0.5, timer: 0 };

// Segment Anything lives in its own worker, created on first use
const sam = { worker: null, ready: false, key: null, mask: null, w: 0, h: 0, busy: false, queued: false, device: '', loading: null, seq: 0, pending: new Map(), canvas: null, source: null };

on('project', () => {
  Object.assign(sam, { key: null, mask: null, canvas: null, source: null, pointsKey: null, loading: null });
  seg = null; selId = null; draft = null; drag = null; frameIdx = null; hidden = new Set(); cmp.id = null; tab = 'draw';
});

const panelRoi = () => S.rois.find((r) => r.kind === 'panel');
const nextId = () => `r${Math.random().toString(36).slice(2, 7)}`;
const colorOf = (roi, i) => (roi.kind === 'panel' ? '#ffffff' : roi.color || PALETTE[i % PALETTE.length]);
const refItem = () => S.items.find((i) => i.id === S.refId);
const samReady = () => sam.ready && sam.key === S.refId;

function frames() {
  return keptItems().filter((i) => i.type === 'RGB' || i.type === 'Color').sort((a, b) => a.time - b.time);
}
function currentFrame() {
  const fr = frames();
  if (frameIdx == null) frameIdx = Math.max(0, fr.findIndex((i) => i.id === S.refId));
  return fr[Math.min(frameIdx, fr.length - 1)];
}
function shiftOf(id) {
  if (!S.follow || !S.shifts) return null;
  return S.shifts.find((s) => s.id === id) || null;
}

// ---- geometry ---------------------------------------------------------------------
const area = (poly) => Math.abs(poly.reduce((a, [x, y], i) => { const [x2, y2] = poly[(i + 1) % poly.length]; return a + x * y2 - x2 * y; }, 0)) / 2;
function inside(poly, [px, py]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-9) + xi) c = !c;
  }
  return c;
}
function maskBits(roi) {
  if (!roi._bits) roi._bits = decodeMask(roi.mask.rle, roi.mask.w * roi.mask.h);
  return roi._bits;
}
function share(roi) {
  if (roi.polygon) return area(roi.polygon);
  const b = maskBits(roi);
  let n = 0;
  for (let i = 0; i < b.length; i++) n += b[i];
  return n / b.length;
}
const maskShare = (m) => { if (!m) return 0; let n = 0; for (let i = 0; i < m.length; i++) n += m[i]; return n / m.length; };
function rectHandles(poly) {
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
  return [[x0, y0, 'nw'], [xm, y0, 'n'], [x1, y0, 'ne'], [x1, ym, 'e'], [x1, y1, 'se'], [xm, y1, 's'], [x0, y1, 'sw'], [x0, ym, 'w']];
}

// ---- drawing ------------------------------------------------------------------------
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

function maskCanvas(mask, color) {
  const c = document.createElement('canvas');
  c.width = mask.w; c.height = mask.h;
  const m = decodeMask(mask.rle, mask.w * mask.h);
  const id = c.getContext('2d').createImageData(mask.w, mask.h);
  const [r, g, b] = hex(color);
  for (let i = 0; i < m.length; i++) if (m[i]) { id.data[i * 4] = r; id.data[i * 4 + 1] = g; id.data[i * 4 + 2] = b; id.data[i * 4 + 3] = 255; }
  c.getContext('2d').putImageData(id, 0, 0);
  return c;
}

/** The live Segment Anything mask: a light fill with a bright outline. */
function samCanvas() {
  if (sam.canvas || !sam.mask) return sam.canvas;
  const { w, h, mask } = sam;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const id = c.getContext('2d').createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!mask[i]) continue;
    const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 || !mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w];
    id.data[i * 4] = edge ? 255 : 74; id.data[i * 4 + 1] = edge ? 255 : 222; id.data[i * 4 + 2] = edge ? 255 : 128; id.data[i * 4 + 3] = edge ? 255 : 110;
  }
  c.getContext('2d').putImageData(id, 0, 0);
  sam.canvas = c;
  return c;
}

function regionCanvas() {
  if (!seg) return null;
  const key = S.seg.picked.join(',');
  if (seg._key === key && seg._canvas) return seg._canvas;
  const c = document.createElement('canvas');
  c.width = seg.w; c.height = seg.h;
  const id = c.getContext('2d').createImageData(seg.w, seg.h);
  const picked = new Set(S.seg.picked);
  const rgb = REGION_COLORS.map(hex);
  for (let i = 0; i < seg.labels.length; i++) {
    const l = seg.labels[i];
    if (l === 255) continue;
    const [r, g, b] = rgb[l % rgb.length];
    id.data[i * 4] = r; id.data[i * 4 + 1] = g; id.data[i * 4 + 2] = b;
    id.data[i * 4 + 3] = picked.size ? (picked.has(l) ? 200 : 46) : 130;
  }
  c.getContext('2d').putImageData(id, 0, 0);
  seg._canvas = c; seg._key = key;
  return c;
}

function draw() {
  if (!ui?.canvas) return;
  const { canvas, img } = ui;
  const r = img.getBoundingClientRect();
  if (!r.width) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = r.width, H = r.height;
  const fr = currentFrame();
  const sh = fr ? shiftOf(fr.id) : null;
  const off = sh && fr.w ? [(sh.dx / fr.w) * W, (sh.dy / fr.h) * H] : [0, 0];
  const P = ([x, y]) => [x * W + off[0], y * H + off[1]];
  if (!showOverlay) return;

  if (tab === 'segment') {
    if (S.seg.stage === 'split' && seg) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(regionCanvas(), off[0], off[1], W, H);
      ctx.restore();
      ctx.font = '600 12px "Geist Mono Variable", ui-monospace, monospace';
      ctx.textAlign = 'center';
      for (const c of seg.clusters) {
        if (!c.n) continue;
        const [x, y] = P([c.cx, c.cy]);
        const on = S.seg.picked.includes(c.id);
        ctx.fillStyle = on ? '#ffffff' : 'rgb(14 16 15 / 0.78)';
        ctx.beginPath(); ctx.roundRect(x - 13, y - 10, 26, 20, 6); ctx.fill();
        ctx.fillStyle = on ? '#0e100f' : '#ffffff';
        ctx.fillText(String(c.id + 1), x, y + 4);
      }
      ctx.textAlign = 'left';
    } else if (sam.mask) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(samCanvas(), off[0], off[1], W, H);
      ctx.restore();
    }
    if (S.seg.stage !== 'split') {
      for (const p of S.seg.points) {
        const [x, y] = P([p.x, p.y]);
        ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.fillStyle = 'rgb(0 0 0 / 0.45)'; ctx.fill();
        ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fillStyle = p.l ? '#16a34a' : '#dc2626'; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = '#ffffff'; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x - 4, y); ctx.lineTo(x + 4, y);
        if (p.l) { ctx.moveTo(x, y - 4); ctx.lineTo(x, y + 4); }
        ctx.stroke();
      }
    }
  }

  S.rois.forEach((roi, i) => {
    if (hidden.has(roi.id)) return;
    if (tab === 'segment' && roi.kind !== 'panel') return;
    const color = colorOf(roi, i);
    const sel = roi.id === selId;
    ctx.save();
    if (roi.polygon) {
      const pts = roi.polygon.map(P);
      ctx.beginPath();
      pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = roi.kind === 'panel' ? 'rgb(255 255 255 / 0.16)' : `${color}${sel ? '40' : '2a'}`;
      ctx.fill();
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgb(0 0 0 / 0.55)';
      ctx.lineWidth = sel ? 6 : 5;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = sel ? 3.5 : 2.5;
      if (roi.kind === 'panel') ctx.setLineDash([7, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (sel && tool === 'select') {
        if (roi.shape === 'rect') {
          for (const [x, y] of rectHandles(roi.polygon)) handle(ctx, ...P([x, y]), color, 6);
        } else {
          roi.polygon.forEach((p, k) => {
            const q = roi.polygon[(k + 1) % roi.polygon.length];
            const [mx, my] = P([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
            ctx.beginPath(); ctx.arc(mx, my, 4, 0, Math.PI * 2); ctx.fillStyle = color; ctx.globalAlpha = 0.85; ctx.fill(); ctx.globalAlpha = 1;
          });
          for (const p of roi.polygon) handle(ctx, ...P(p), color, 6.5);
        }
      }
      const top = pts.reduce((a, b) => (b[1] < a[1] ? b : a));
      label(ctx, roi.name, top[0], top[1] - 10, sel, W);
    } else if (roi.mask) {
      if (!roi._canvas) roi._canvas = maskCanvas(roi.mask, color);
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = sel ? 0.72 : 0.5;
      ctx.drawImage(roi._canvas, off[0], off[1], W, H);
    }
    ctx.restore();
  });

  if (draft?.points?.length) {
    const pts = draft.points.map(P);
    ctx.beginPath();
    pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (draft.hover) ctx.lineTo(...P(draft.hover));
    ctx.strokeStyle = 'rgb(0 0 0 / 0.55)'; ctx.lineWidth = 5; ctx.stroke();
    ctx.strokeStyle = '#4ade80'; ctx.lineWidth = 2.5; ctx.setLineDash([8, 5]); ctx.stroke(); ctx.setLineDash([]);
    pts.forEach(([x, y], k) => handle(ctx, x, y, '#4ade80', k === 0 && draft.nearFirst ? 9 : 5.5));
  }
  if (draft?.rect) {
    const [a, b] = draft.rect.map(P);
    const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]), w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
    ctx.fillStyle = tool === 'panel' ? 'rgb(255 255 255 / 0.14)' : 'rgb(74 222 128 / 0.16)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgb(0 0 0 / 0.55)'; ctx.lineWidth = 5; ctx.strokeRect(x, y, w, h);
    ctx.strokeStyle = tool === 'panel' ? '#ffffff' : '#4ade80'; ctx.lineWidth = 2.5; ctx.setLineDash([8, 5]); ctx.strokeRect(x, y, w, h); ctx.setLineDash([]);
    label(ctx, `${Math.round((w / W) * 100)} × ${Math.round((h / H) * 100)}%`, x, y - 10, false, W);
  }
}

function handle(ctx, x, y, color, r) {
  ctx.beginPath(); ctx.arc(x, y, r + 2, 0, Math.PI * 2); ctx.fillStyle = 'rgb(0 0 0 / 0.45)'; ctx.fill();
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
  ctx.lineWidth = 2.5; ctx.strokeStyle = color; ctx.stroke();
}

function label(ctx, text, x, y, strong, W) {
  ctx.font = '600 12px "Geist Variable", system-ui, sans-serif';
  const w = ctx.measureText(text).width + 16;
  const lx = Math.max(2, Math.min(W - w - 2, x));
  const ly = Math.max(2, y - 20);
  ctx.fillStyle = strong ? '#ffffff' : 'rgb(14 16 15 / 0.8)';
  ctx.beginPath(); ctx.roundRect(lx, ly, w, 22, 6); ctx.fill();
  ctx.fillStyle = strong ? '#0e100f' : '#ffffff';
  ctx.fillText(text, lx + 8, ly + 15);
}

/** Size the viewer to the frame's own aspect inside the space it has, so nothing stretches or crops. */
function fit() {
  if (!ui) return;
  const it = currentFrame();
  const ar = ui.img.naturalWidth ? ui.img.naturalHeight / ui.img.naturalWidth : it?.w ? it.h / it.w : 0.75;
  const W = ui.wrap.clientWidth - 32, H = ui.wrap.clientHeight - 32;
  if (W <= 0 || H <= 0) return;
  let w = W, h = W * ar;
  if (h > H) { h = H; w = H / ar; }
  ui.viewer.style.width = `${Math.floor(w)}px`;
  ui.viewer.style.height = `${Math.floor(h)}px`;
  draw();
}

// ---- pointer interaction --------------------------------------------------------------
function norm(e) {
  const r = ui.canvas.getBoundingClientRect();
  const fr = currentFrame();
  const sh = fr ? shiftOf(fr.id) : null;
  const ox = sh && fr.w ? sh.dx / fr.w : 0, oy = sh && fr.w ? sh.dy / fr.h : 0;
  return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width - ox)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height - oy))];
}
const px = (a, b) => { const r = ui.canvas.getBoundingClientRect(); return Math.hypot((a[0] - b[0]) * r.width, (a[1] - b[1]) * r.height); };
const reach = (e) => (e.pointerType === 'touch' ? 22 : 12);

function hitShape(p) {
  for (let i = S.rois.length - 1; i >= 0; i--) {
    const roi = S.rois[i];
    if (hidden.has(roi.id)) continue;
    if (roi.polygon && inside(roi.polygon, p)) return roi;
    if (roi.mask) {
      const b = maskBits(roi);
      const x = Math.min(roi.mask.w - 1, Math.floor(p[0] * roi.mask.w)), y = Math.min(roi.mask.h - 1, Math.floor(p[1] * roi.mask.h));
      if (b[y * roi.mask.w + x]) return roi;
    }
  }
  return null;
}

function hitHandle(p, e) {
  const roi = S.rois.find((r) => r.id === selId);
  if (!roi?.polygon) return null;
  if (roi.shape === 'rect') {
    const h = rectHandles(roi.polygon).find(([x, y]) => px([x, y], p) < reach(e));
    return h ? { roi, kind: 'rect', dir: h[2] } : null;
  }
  const k = roi.polygon.findIndex((v) => px(v, p) < reach(e));
  if (k >= 0) return { roi, kind: 'vertex', k };
  for (let i = 0; i < roi.polygon.length; i++) {
    const a = roi.polygon[i], b = roi.polygon[(i + 1) % roi.polygon.length];
    if (px([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], p) < reach(e)) return { roi, kind: 'mid', k: i };
  }
  return null;
}

function addRoi(roi, label = 'Add area') {
  record(label, () => {
    S.rois.push({ version: 1, ...roi });
    S.dirty.measure = true;
    if (roi.kind !== 'panel' && !S.roiId) S.roiId = roi.id;
  });
  selId = roi.id;
}

function finishPolygon() {
  if (!draft?.points || draft.points.length < 3) { draft = null; draw(); return; }
  const n = vegRois().length;
  addRoi({ id: nextId(), name: `Area ${n + 1}`, kind: 'vegetation', polygon: draft.points, color: PALETTE[n % PALETTE.length] }, 'Draw polygon');
  draft = null;
  setTool('select');
  refreshLists();
}

function bindViewer() {
  const c = ui.canvas;
  c.addEventListener('contextmenu', (e) => { if (tool === 'include' || tool === 'exclude') e.preventDefault(); });
  c.addEventListener('pointerdown', (e) => {
    const p = norm(e);
    if (tool === 'include' || tool === 'exclude') {
      if (e.button !== 0 && e.button !== 2) return;
      if (!samReady()) { shake(ui.viewer); toast(sam.loading ? 'Segment Anything is still loading.' : 'Load Segment Anything in the panel first.'); return; }
      const near = S.seg.points.findIndex((q) => px([q.x, q.y], p) < reach(e));
      if (near >= 0) record('Remove point', () => { S.seg.points.splice(near, 1); });
      else {
        const l = (tool === 'include') !== (e.shiftKey || e.button === 2) ? 1 : 0;
        record(l ? 'Include point' : 'Exclude point', () => { S.seg.points.push({ x: p[0], y: p[1], l }); });
      }
      draw();
      renderPanelBody();
      decodeSam();
      return;
    }
    if (e.button !== 0) return;
    c.setPointerCapture(e.pointerId);
    if (tool === 'pick') {
      if (!seg) return;
      const x = Math.min(seg.w - 1, Math.floor(p[0] * seg.w)), y = Math.min(seg.h - 1, Math.floor(p[1] * seg.h));
      const l = seg.labels[y * seg.w + x];
      if (l === 255 || l == null) { shake(ui.viewer); return; }
      record(S.seg.picked.includes(l) ? 'Remove region' : 'Add region', () => {
        S.seg.picked = S.seg.picked.includes(l) ? S.seg.picked.filter((v) => v !== l) : [...S.seg.picked, l];
      });
      renderPanelBody();
      draw();
      return;
    }
    if (tool === 'select') {
      const h = hitHandle(p, e);
      if (h) {
        const end = beginEdit('Reshape area');
        if (h.kind === 'mid') { h.roi.polygon.splice(h.k + 1, 0, p); h.kind = 'vertex'; h.k += 1; }
        drag = { ...h, end, start: p, orig: h.roi.polygon.map((v) => [...v]) };
        return;
      }
      const hit = hitShape(p);
      selId = hit?.id || null;
      if (hit?.polygon) drag = { kind: 'move', roi: hit, start: p, orig: hit.polygon.map((v) => [...v]), end: beginEdit('Move area') };
      if (!hit && !S.rois.length) { toast('No areas yet. Draw one with Rectangle (R) or Polygon (P).'); shake(ui.rail.querySelector('[data-tool="rect"]') || ui.rail); }
      refreshLists();
      draw();
      return;
    }
    if (tool === 'polygon') {
      if (!draft) draft = { points: [] };
      if (draft.points.length >= 3 && px(draft.points[0], p) < reach(e) + 2) return finishPolygon();
      draft.points.push(p);
      draw();
      return;
    }
    draft = { rect: [p, p] };
    draw();
  });

  c.addEventListener('pointermove', (e) => {
    const p = norm(e);
    if (drag?.kind === 'vertex') { drag.roi.polygon[drag.k] = p; bump(drag.roi); draw(); return; }
    if (drag?.kind === 'move') {
      const dx = p[0] - drag.start[0], dy = p[1] - drag.start[1];
      drag.roi.polygon = drag.orig.map(([x, y]) => [Math.min(1, Math.max(0, x + dx)), Math.min(1, Math.max(0, y + dy))]);
      bump(drag.roi); draw(); return;
    }
    if (drag?.kind === 'rect') { resizeRect(drag, p); bump(drag.roi); draw(); return; }
    if (draft?.rect) {
      let b = p;
      if (e.shiftKey) {
        const a = draft.rect[0];
        const r = ui.canvas.getBoundingClientRect();
        const s = Math.max(Math.abs(p[0] - a[0]) * r.width, Math.abs(p[1] - a[1]) * r.height);
        b = [a[0] + Math.sign(p[0] - a[0]) * (s / r.width), a[1] + Math.sign(p[1] - a[1]) * (s / r.height)];
      }
      draft.rect[1] = b; draw(); return;
    }
    if (draft?.points) { draft.hover = p; draft.nearFirst = draft.points.length >= 3 && px(draft.points[0], p) < reach(e) + 2; draw(); return; }
    if (tool === 'select') {
      const h = hitHandle(p, e);
      c.style.cursor = h ? (h.kind === 'rect' ? `${h.dir}-resize` : h.kind === 'mid' ? 'copy' : 'grab') : hitShape(p) ? 'move' : 'default';
    }
  });

  const up = () => {
    if (drag) {
      const d = drag;
      drag = null;
      d.end?.();
      refreshLists();
      return;
    }
    if (draft?.rect) {
      const [a, b] = draft.rect;
      const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
      draft = null;
      if (x1 - x0 < 0.01 || y1 - y0 < 0.01) { draw(); return; }
      const poly = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      if (tool === 'panel') {
        record('Mark white panel', () => {
          S.rois = S.rois.filter((r) => r.kind !== 'panel');
          S.rois.push({ id: 'panel', name: 'White panel', kind: 'panel', shape: 'rect', polygon: poly, color: '#ffffff', version: 1 });
          S.dirty.measure = true;
        });
        selId = 'panel';
        renderPanelBody();
      } else {
        const n = vegRois().length;
        addRoi({ id: nextId(), name: `Area ${n + 1}`, kind: 'vegetation', shape: 'rect', polygon: poly, color: PALETTE[n % PALETTE.length] }, 'Draw rectangle');
      }
      setTool('select');
      refreshLists();
    }
  };
  c.addEventListener('pointerup', up);
  c.addEventListener('pointercancel', up);
  c.addEventListener('dblclick', (e) => {
    if (tool === 'polygon') { finishPolygon(); return; }
    if (tool !== 'select') return;
    const h = hitHandle(norm(e), e);
    if (h?.kind === 'vertex' && h.roi.polygon.length > 3) {
      record('Delete corner', () => { h.roi.polygon.splice(h.k, 1); bump(h.roi); });
      draw();
    }
  });
}

// versions never repeat, so an undone shape cannot be mistaken for a later one
let edits = Date.now();
function bump(roi) { roi.version = ++edits; S.dirty.measure = true; }

function resizeRect(d, p) {
  const [ox0, oy0] = d.orig[0], [ox1, oy1] = d.orig[2];
  let x0 = Math.min(ox0, ox1), x1 = Math.max(ox0, ox1), y0 = Math.min(oy0, oy1), y1 = Math.max(oy0, oy1);
  if (d.dir.includes('w')) x0 = Math.min(p[0], x1 - 0.01);
  if (d.dir.includes('e')) x1 = Math.max(p[0], x0 + 0.01);
  if (d.dir.includes('n')) y0 = Math.min(p[1], y1 - 0.01);
  if (d.dir.includes('s')) y1 = Math.max(p[1], y0 + 0.01);
  d.roi.polygon = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

function onKey(e) {
  if (!ui || S.step !== 2) return;
  if (e.target.matches('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  if (k === 'Escape') { draft = null; selId = null; draw(); refreshLists(); return; }
  if (k === 'Enter' && draft?.points) { finishPolygon(); return; }
  if (k === 'Backspace' && draft?.points?.length) { draft.points.pop(); draw(); e.preventDefault(); return; }
  if (k === 'Backspace' && tab === 'segment' && S.seg.points.length && !selId) { record('Remove point', () => { S.seg.points.pop(); }); renderPanelBody(); decodeSam(); e.preventDefault(); return; }
  if ((k === 'Delete' || k === 'Backspace') && selId) { removeRoi(selId); e.preventDefault(); return; }
  if (k.startsWith('Arrow') && selId) {
    const roi = S.rois.find((r) => r.id === selId);
    if (!roi?.polygon) return;
    e.preventDefault();
    const s = e.shiftKey ? 0.02 : 0.004;
    const [dx, dy] = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] }[k];
    record('Nudge area', () => { roi.polygon = roi.polygon.map(([x, y]) => [x + dx, y + dy]); bump(roi); });
    draw();
    return;
  }
  const t = Object.entries(TOOLS).find(([id, v]) => v.key === k.toUpperCase() && toolsFor(tab).includes(id));
  if (t) setTool(t[0]);
}
addEventListener('keydown', onKey);

function removeRoi(id) {
  const roi = S.rois.find((r) => r.id === id);
  if (!roi) return;
  record(`Delete ${roi.name}`, () => {
    S.rois = S.rois.filter((r) => r.id !== id);
    if (S.roiId === id) S.roiId = vegRois()[0]?.id || null;
    S.dirty.measure = true;
  });
  if (selId === id) selId = null;
  toast(`${roi.name} deleted`, { action: { label: 'Undo', run: () => document.querySelector('#undo')?.click() } });
  refreshLists();
  draw();
}

function setTool(t) {
  tool = t;
  draft = null;
  if (!ui) return;
  ui.viewer.dataset.tool = t;
  ui.rail.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
  ui.rail.querySelector('#tool-hint').textContent = TOOLS[t].hint;
  ui.canvas.style.cursor = '';
  draw();
}

function railFor() {
  const list = toolsFor(tab);
  if (!list.includes(tool)) tool = list[0];
  ui.rail.innerHTML = `${list.map((t) => `<button class="tool" type="button" data-tool="${t}" aria-pressed="${t === tool}" data-tip="${TOOLS[t].label}" data-kbd="${TOOLS[t].key}">${I[TOOLS[t].icon]}<span>${TOOLS[t].label}</span></button>`).join('')}
    <span class="hint-line" id="tool-hint">${TOOLS[tool].hint}</span>
    <button class="tool icon" type="button" id="overlay" aria-pressed="${!showOverlay}" aria-label="${showOverlay ? 'Hide' : 'Show'} overlays" data-tip="${showOverlay ? 'Hide' : 'Show'} overlays">${showOverlay ? I.eye : I.eyeSlash}</button>`;
  ui.rail.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  ui.rail.querySelector('#overlay').onclick = () => { showOverlay = !showOverlay; railFor(); draw(); };
  ui.viewer.dataset.tool = tool;
}

// ---- camera shift -----------------------------------------------------------------------------
async function checkShifts() {
  const fr = frames();
  if (fr.length < 6 || !refItem()) return;
  shiftBusy = true;
  const project = S.items;
  if (ui?.dockApi?.tab() === 'shift') ui.dockApi.redraw();
  try {
    const res = await ask('register', { refId: S.refId, ids: fr.map((i) => i.id) });
    if (!project.includes(S.items[0])) { shiftBusy = false; return; } // another project was opened meanwhile
    const t = new Map(fr.map((i) => [i.id, i.time]));
    S.shifts = smoothShifts(res.shifts.map((s) => ({ ...s, raw: [s.dx, s.dy], time: t.get(s.id) })).sort((a, b) => a.time - b.time), 1, 5);
    S.views = viewSegments(S.shifts);
    await ask('set-shifts', { shifts: S.shifts.map(({ id, dx, dy }) => ({ id, dx, dy })) });
    S.dirty.measure = true;
  } catch (err) {
    toast(err.message, { error: true });
  }
  shiftBusy = false;
  if (!ui) return;
  if (tab === 'shift') renderPanelBody();
  ui.dockApi?.setCount('shift', Math.max(0, S.views.length - 1));
  if (ui.dockApi?.tab() === 'shift') ui.dockApi.redraw();
  draw();
  emit('refresh-steps');
}

// ---- Segment Anything ------------------------------------------------------------------------
function samAsk(type, payload, onProgress) {
  if (!sam.worker) {
    sam.worker = new Worker(new URL('../engine/sam-worker.js', import.meta.url), { type: 'module' });
    sam.worker.onmessage = (e) => {
      const m = e.data;
      const p = sam.pending.get(m.token);
      if (!p) return;
      if (m.type === 'progress' || m.type === 'stage') { p.onProgress?.(m); return; }
      sam.pending.delete(m.token);
      if (m.type === 'error') p.reject(new Error(m.error)); else p.resolve(m);
    };
  }
  const token = ++sam.seq;
  return new Promise((resolve, reject) => {
    sam.pending.set(token, { resolve, reject, onProgress });
    sam.worker.postMessage({ type, token, ...payload });
  });
}

function maskSize() {
  const ref = refItem();
  const ar = ref?.w ? ref.h / ref.w : 0.75;
  return [480, Math.round(480 * ar)];
}

function busyBox() {
  const box = ui?.panelBody?.querySelector('#sam-busy');
  if (box && sam.loading) setBusy(box, sam.loading);
}

async function startSam() {
  const ref = refItem();
  if (!ref || sam.loading) return;
  sam.loading = { label: sam.ready ? 'Encoding the frame' : 'Downloading the model', detail: '', progress: sam.ready ? null : 0 };
  renderPanelBody();
  try {
    const m = await samAsk('embed', { key: S.refId, src: pixelSource(ref) }, (p) => {
      if (p.type === 'progress') sam.loading = { label: 'Downloading the model', detail: `${Math.round(p.loaded / 1e6)} of ${Math.round(p.total / 1e6)} MB`, progress: p.loaded / p.total };
      else sam.loading = { label: p.label, detail: 'Once per frame, a few seconds', progress: null };
      busyBox();
    });
    sam.device = m.device;
    sam.ready = true;
    sam.key = S.refId;
    sam.loading = null;
    if (S.seg.points.length) await decodeSam();
    else if (!sam.mask) toast('Ready. Click the plants you want to measure.');
  } catch (err) {
    sam.loading = null;
    toast(`Segment Anything did not load: ${err.message}`, { error: true, ms: 8000 });
  }
  renderPanelBody();
  draw();
}

async function decodeSam() {
  if (!samReady()) return;
  sam.pointsKey = JSON.stringify(S.seg.points);
  if (!S.seg.points.length) {
    if (sam.source === 'sam') { sam.mask = null; sam.canvas = null; sam.source = null; seg = null; renderPanelBody(); draw(); }
    return;
  }
  if (sam.busy) { sam.queued = true; return; }
  sam.busy = true;
  const [w, h] = maskSize();
  try {
    const r = await samAsk('decode', { key: S.refId, points: S.seg.points.map((p) => [p.x, p.y]), labels: S.seg.points.map((p) => p.l), outW: w, outH: h });
    Object.assign(sam, { mask: r.mask, w, h, canvas: null, source: 'sam', score: r.score });
    seg = null;
  } catch (err) {
    toast(err.message, { error: true });
  }
  sam.busy = false;
  if (sam.queued) { sam.queued = false; decodeSam(); return; }
  const stat = ui?.panelBody?.querySelector('#mask-stat');
  if (stat) stat.textContent = `${(maskShare(sam.mask) * 100).toFixed(1)}%`;
  ui?.panelBody?.querySelectorAll('[data-needs-mask]').forEach((b) => { b.disabled = !sam.mask; });
  draw();
}

async function greenMask() {
  const ref = refItem();
  if (!ref) return;
  const btn = ui.panelBody.querySelector('#exg');
  if (btn) btn.disabled = true;
  try {
    const r = await ask('segment', { src: pixelSource(ref), width: 320, maskOnly: true });
    Object.assign(sam, { mask: r.mask, w: r.w, h: r.h, canvas: null, source: 'exg' });
    seg = null;
    toast(`Excess green: ${(r.share * 100).toFixed(1)}% of the frame is vegetation.`);
  } catch (err) {
    toast(err.message, { error: true });
  }
  renderPanelBody();
  draw();
}

async function runKmeans() {
  const ref = refItem();
  if (!ref || !sam.mask) return;
  const box = ui.panelBody.querySelector('#seg-busy');
  if (box) { box.innerHTML = busyHTML('Splitting into regions', `k = ${S.seg.k}`); box.firstElementChild.classList.add('inline'); startOrbs(box, 32); }
  const mask = sam.mask.slice();
  try {
    const res = await ask('segment', { src: pixelSource(ref), width: 320, mask, maskW: sam.w, maskH: sam.h, k: S.seg.k, colourWeight: S.seg.colourWeight }, [mask.buffer]);
    seg = { ...res, refId: S.refId };
    record('Split into regions', () => { S.seg.picked = res.suggested.slice(); });
  } catch (err) {
    toast(err.message, { error: true });
  }
  renderPanelBody();
  draw();
}

function addRegions(each) {
  if (!seg || !S.seg.picked.length) return;
  const make = (ids) => {
    const m = new Uint8Array(seg.w * seg.h);
    const set = new Set(ids);
    for (let i = 0; i < m.length; i++) if (set.has(seg.labels[i])) m[i] = 1;
    return { rle: encodeMask(m), w: seg.w, h: seg.h };
  };
  const groups = each ? S.seg.picked.map((id) => [id]) : [S.seg.picked];
  record(each ? 'Add regions as areas' : 'Add regions as one area', () => {
    for (const ids of groups) {
      const n = vegRois().length;
      const id = nextId();
      S.rois.push({ id, name: each ? `Region ${ids[0] + 1}` : `Vegetation, ${ids.length} region${ids.length > 1 ? 's' : ''}`, kind: 'vegetation', mask: make(ids), color: PALETTE[n % PALETTE.length], version: 1, source: 'segment' });
      if (!S.roiId) S.roiId = id;
    }
    S.dirty.measure = true;
  });
  toast(each ? `${groups.length} areas added` : 'Area added');
  ui.panelApi.setTab('draw');
}

function addWholeMask() {
  if (!sam.mask) return;
  const n = vegRois().length;
  const id = nextId();
  record('Add mask as area', () => {
    S.rois.push({ id, name: sam.source === 'exg' ? 'Green vegetation' : `Vegetation mask ${n + 1}`, kind: 'vegetation', mask: { rle: encodeMask(sam.mask), w: sam.w, h: sam.h }, color: PALETTE[n % PALETTE.length], version: 1, source: sam.source });
    if (!S.roiId) S.roiId = id;
    S.dirty.measure = true;
  });
  selId = id;
  toast('Area added');
  ui.panelApi.setTab('draw');
}

// ---- inspector ----------------------------------------------------------------------------------
function renderPanelBody() { ui?.panelApi?.redraw(); }

function drawTab(host) {
  host.innerHTML = `
    <div class="sect"><p>${S.rois.length ? 'Select an area to move or reshape it.' : 'Drag a rectangle or click out a polygon on the image. For an area that follows plant outlines, use Segment.'}</p></div>
    <div class="sect"><h2 class="sect-title">Areas<span class="val">${vegRois().length}</span></h2>${areaList()}</div>
    <p class="hint">Arrow keys nudge the selected area. Double-click a corner to delete it. Every change can be undone.</p>`;
  bindAreaList(host);
}

function wizardHead(split, hasMask) {
  return `<div class="wiz">
    <button type="button" class="wiz-step" data-st="mark" ${!split ? 'aria-current="step"' : ''}><span class="dot">${split ? I.check : 1}</span><span>Mark plants</span></button>
    <span class="wiz-line ${split ? 'done' : ''}"></span>
    <button type="button" class="wiz-step" data-st="split" ${split ? 'aria-current="step"' : ''} ${hasMask ? '' : 'aria-disabled="true" data-tip="Mark the plants first"'}><span class="dot">2</span><span>Pick regions</span></button>
  </div>`;
}

function markHTML() {
  const pts = S.seg.points;
  const nIn = pts.filter((p) => p.l).length;
  const addButtons = `<div class="stack">
      <button class="btn accent block" id="to-split" data-needs-mask ${sam.mask ? '' : 'disabled'}>Split into k-means regions</button>
      <button class="btn plain block" id="mask-add" data-needs-mask ${sam.mask ? '' : 'disabled'}>Add the whole mask as one area</button></div>`;
  if (sam.loading) return `<div class="sect"><div id="sam-busy">${busyHTML(sam.loading.label, sam.loading.detail)}</div></div>`;
  if (!samReady()) {
    return `
      <div class="sect"><p>Segment Anything 2.1 traces the outline of whatever you click. Click a few plants you want to measure, then click sky, soil or other species to leave them out.</p>
        <p class="hint">The model (SAM 2.1 Hiera tiny, about 70 MB) downloads once and then runs from the browser cache. Images stay on this computer.</p>
        <button class="btn accent block" id="sam-start">${sam.ready ? 'Encode this frame' : 'Load Segment Anything'}</button></div>
      <div class="sect"><h2 class="sect-title">Without the model</h2>
        <p>Excess green (2G − R − B) with an Otsu threshold keeps every green pixel. It cannot tell one species from another.</p>
        <button class="btn ghost block" id="exg">${sam.source === 'exg' ? 'Recompute excess green' : 'Use excess green'}</button>
        ${sam.source === 'exg' && sam.mask ? `<p class="body-sm">Green pixels: <b class="mono">${(maskShare(sam.mask) * 100).toFixed(1)}%</b> of the frame.</p>${addButtons}` : ''}</div>`;
  }
  return `
    <div class="sect">
      <div class="pt-legend"><span><i class="pt in"></i>Click: include</span><span><i class="pt out"></i>Shift-click: exclude</span></div>
      <div class="stats"><div class="stat"><span>Include</span><b>${nIn}</b></div><div class="stat"><span>Exclude</span><b>${pts.length - nIn}</b></div><div class="stat"><span>Mask</span><b id="mask-stat">${(maskShare(sam.mask) * 100).toFixed(1)}%</b></div></div>
      <div class="row2"><button class="btn sm ghost" id="pt-undo" ${pts.length ? '' : 'disabled'}>Remove last</button><button class="btn sm ghost" id="pt-clear" ${pts.length ? '' : 'disabled'}>Clear points</button></div>
      <p class="hint">Click a point again to remove it. ${sam.device === 'webgpu' ? 'Running on the graphics card.' : 'Running on the processor; each click takes about a second.'}</p>
    </div>
    ${addButtons}`;
}

function splitHTML() {
  const s = S.seg;
  const pickedShare = seg ? seg.clusters.filter((c) => s.picked.includes(c.id)).reduce((a, c) => a + c.share, 0) : 0;
  const live = seg?.clusters.filter((c) => c.n) || [];
  return `
    <div class="sect"><h2 class="sect-title">Number of regions</h2>
      <div class="seg fill" id="seg-k"><button type="button" aria-pressed="${s.k === 5}" data-v="5">5, forest</button><button type="button" aria-pressed="${s.k === 20}" data-v="20">20, crop</button><button type="button" aria-pressed="${s.k !== 5 && s.k !== 20}" data-v="c">Other</button></div>
      ${s.k !== 5 && s.k !== 20 ? `<label class="field"><span class="sect-title">k<span class="val">${s.k}</span></span><input class="range" type="range" id="seg-kv" min="2" max="30" step="1" value="${s.k}"></label>` : ''}
      <p class="hint">PhenoAI used k = 5 for forest canopies; the wheat study used k = 20 and kept the 4 central regions.</p>
      <details class="more"><summary>Colour weight</summary><div>
        <label class="field"><span class="sect-title">Weight<span class="val">${s.colourWeight.toFixed(2)}</span></span><input class="range" type="range" id="seg-cw" min="0" max="1" step="0.05" value="${s.colourWeight}"></label>
        <p class="hint">0 splits by position only. Higher values let regions follow crowns or crop strips of similar colour.</p></div></details>
    </div>
    <div id="seg-busy"></div>
    ${seg ? `<div class="sect"><h2 class="sect-title">Regions to keep<span class="val">${s.picked.length} of ${live.length}</span></h2>
      <div class="cluster-grid" id="seg-grid">${live.map((c) => `<button type="button" aria-pressed="${s.picked.includes(c.id)}" data-r="${c.id}" data-tip="${(c.share * 100).toFixed(1)}% of frame${c.edge > 0.2 ? ', touches the edge' : ''}"><span>${c.id + 1}</span><i style="background:${REGION_COLORS[c.id % REGION_COLORS.length]}"></i></button>`).join('')}</div>
      <p class="body-sm">${(pickedShare * 100).toFixed(1)}% of the frame. Click regions here or on the image.</p>
      <div class="row2"><button class="btn sm ghost" id="seg-suggest">Suggest central</button><button class="btn sm ghost" id="seg-none">Clear picks</button></div></div>
    <div class="stack"><button class="btn accent block" id="seg-add" ${s.picked.length ? '' : 'disabled'}>Add as one area</button><button class="btn plain block" id="seg-add-each" ${s.picked.length > 1 ? '' : 'disabled'}>Add each region as its own area</button></div>` : ''}`;
}

function segmentTab(host) {
  const s = S.seg;
  if (seg && seg.refId !== S.refId) seg = null;
  if (s.stage === 'split' && !sam.mask) s.stage = 'mark';
  const split = s.stage === 'split';
  host.innerHTML = `${wizardHead(split, !!sam.mask)}<div class="wiz-body">${split ? splitHTML() : markHTML()}</div>`;
  const go = (st) => {
    if (st === s.stage) return;
    if (st === 'split' && !sam.mask) { shake(host.querySelector('[data-st="split"]')); return; }
    s.stage = st;
    railFor();
    renderPanelBody();
    draw();
    if (st === 'split' && !seg) runKmeans();
  };
  host.querySelector('.wiz').addEventListener('click', (e) => { const b = e.target.closest('[data-st]'); if (b) go(b.dataset.st); });
  if (!split) {
    host.querySelector('#sam-start')?.addEventListener('click', startSam);
    host.querySelector('#exg')?.addEventListener('click', greenMask);
    host.querySelector('#pt-undo')?.addEventListener('click', () => { record('Remove point', () => { s.points.pop(); }); renderPanelBody(); decodeSam(); });
    host.querySelector('#pt-clear')?.addEventListener('click', () => { record('Clear points', () => { s.points = []; }); renderPanelBody(); decodeSam(); });
    host.querySelector('#to-split')?.addEventListener('click', () => go('split'));
    host.querySelector('#mask-add')?.addEventListener('click', addWholeMask);
    busyBox();
    if (sam.loading) startOrbs(host.querySelector('#sam-busy'), 40);
    return;
  }
  const rerun = () => { seg = null; renderPanelBody(); runKmeans(); };
  host.querySelector('#seg-k').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; s.k = b.dataset.v === 'c' ? 10 : +b.dataset.v; rerun(); });
  host.querySelector('#seg-kv')?.addEventListener('input', (e) => { e.target.closest('.field').querySelector('.val').textContent = e.target.value; });
  host.querySelector('#seg-kv')?.addEventListener('change', (e) => { s.k = +e.target.value; rerun(); });
  host.querySelector('#seg-cw')?.addEventListener('input', (e) => { e.target.closest('.field').querySelector('.val').textContent = (+e.target.value).toFixed(2); });
  host.querySelector('#seg-cw')?.addEventListener('change', (e) => { s.colourWeight = +e.target.value; rerun(); });
  host.querySelector('#seg-grid')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-r]');
    if (!b) return;
    const l = +b.dataset.r;
    record(s.picked.includes(l) ? 'Remove region' : 'Add region', () => { s.picked = s.picked.includes(l) ? s.picked.filter((v) => v !== l) : [...s.picked, l]; });
    renderPanelBody(); draw();
  });
  host.querySelector('#seg-suggest')?.addEventListener('click', () => { record('Suggest regions', () => { s.picked = seg.suggested.slice(); }); renderPanelBody(); draw(); });
  host.querySelector('#seg-none')?.addEventListener('click', () => { record('Clear region picks', () => { s.picked = []; }); renderPanelBody(); draw(); });
  host.querySelector('#seg-add')?.addEventListener('click', () => addRegions(false));
  host.querySelector('#seg-add-each')?.addEventListener('click', () => addRegions(true));
}

function panelTab(host) {
  const pr = panelRoi();
  host.innerHTML = `
    <div class="sect"><h2 class="sect-title">White reference panel</h2>
      <p>Each frame is divided by the panel’s colour in the same frame, which removes changes in light from the indices: R<sub>cal</sub> = R<sub>scene</sub> / R<sub>panel</sub>.</p>
      ${pr ? '<p class="note good">Panel marked. Drag its handles with Select to adjust.</p>' : '<p class="note">No panel marked yet. Drag a box over the white part only.</p>'}
      <button class="btn ${pr ? 'ghost' : 'accent'} block" id="pn-tool">${pr ? 'Redraw the panel' : 'Draw the panel box'}</button></div>
    <div class="sect"><label class="opt"><input class="switch" type="checkbox" id="calib" ${S.calibrate ? 'checked' : ''}><span><b>Panel-calibrated indices</b><small>Adds GCC, RCC and camera NDVI after calibration. Frames with a clipped panel are skipped.</small></span></label></div>`;
  host.querySelector('#pn-tool').onclick = () => setTool('panel');
  host.querySelector('#calib').onchange = (e) => { record(e.target.checked ? 'Calibrate with panel' : 'Stop calibrating', () => { S.calibrate = e.target.checked; S.dirty.measure = true; }); };
}

function shiftTab(host) {
  const cur = currentFrame();
  const w = refItem()?.w || 160;
  const moved = S.views.length > 1;
  const maxPct = S.shifts ? Math.max(0, ...S.views.map((v) => Math.hypot(v.dx, v.dy))) / w * 100 : 0;
  const weak = S.shifts ? S.shifts.filter((s) => s.weak).length : 0;
  host.innerHTML = `
    <div class="sect"><h2 class="sect-title">Camera movement</h2>
      ${shiftBusy || !S.shifts ? '<p class="note">Matching every frame to the reference…</p>' : moved
        ? `<p class="note warn">The view changed ${S.views.length - 1} time${S.views.length > 2 ? 's' : ''}, by up to ${maxPct.toFixed(1)}% of the image width.</p>`
        : '<p class="note good">The camera did not move.</p>'}
      ${weak ? `<p class="hint">${weak} frame${weak > 1 ? 's' : ''} matched weakly (fog, low light) and take the position of their neighbours.</p>` : ''}
      <button class="btn ghost block" id="open-view">Compare frames with the reference</button></div>
    <div class="sect"><label class="opt"><input class="switch" type="checkbox" id="follow" ${S.follow ? 'checked' : ''}><span><b>Move areas with the camera</b><small>Each frame is matched to the previous clear frame by phase correlation of gradient images. Only jumps confirmed by the next frame move the areas.</small></span></label></div>
    <div class="sect"><h2 class="sect-title">Reference frame</h2>
      <p>${fmt.stamp(refItem()?.time)}. Areas are drawn on this frame.</p>
      <div class="row2"><button class="btn sm ghost" id="set-ref" ${cur?.id === S.refId ? 'disabled' : ''}>${cur?.id === S.refId ? 'Frame on screen is the reference' : `Use ${fmt.short(cur?.time)}`}</button><button class="btn sm ghost" id="recheck">Check again</button></div></div>`;
  host.querySelector('#open-view').onclick = () => ui.dockApi?.show('shift');
  host.querySelector('#follow').onchange = (e) => { record(e.target.checked ? 'Follow camera' : 'Stop following camera', () => { S.follow = e.target.checked; S.dirty.measure = true; }); draw(); };
  host.querySelector('#recheck').onclick = () => { S.shifts = null; renderPanelBody(); checkShifts(); };
  host.querySelector('#set-ref').onclick = () => { S.refId = currentFrame().id; S.shifts = null; S.views = []; seg = null; sam.mask = null; sam.canvas = null; S.seg.points = []; renderPanelBody(); checkShifts(); };
}

// ---- the camera shift view on the stage ---------------------------------------------------------
function shiftView(host) {
  clearInterval(cmp.timer);
  if (!S.shifts || shiftBusy) {
    host.innerHTML = `<div class="sheet">${busyHTML('Checking the camera position', 'Matching every frame to the reference')}</div>`;
    host.firstElementChild.firstElementChild.classList.add('inline');
    startOrbs(host, 40);
    return;
  }
  const ref = refItem();
  const w = ref?.w || 160, h = ref?.h || 120;
  const pct = (v) => (v / w) * 100;
  if (!cmp.id || !S.shifts.some((s) => s.id === cmp.id)) cmp.id = S.views.length > 1 ? S.views[S.views.length - 1].ids[0] : currentFrame()?.id;
  const b = S.items.find((i) => i.id === cmp.id);
  const bs = S.shifts.find((s) => s.id === cmp.id);
  host.innerHTML = `<div class="shift-grid">
    <section class="sheet"><div class="sheet-top"><h2>Camera position over time</h2><span class="caption">Shift against the reference, % of image width. Click a day to compare it.</span></div><div id="shift-chart"></div></section>
    <section class="sheet"><div class="sheet-top"><h2>Compare with the reference</h2>
        <div class="seg" id="cmp-mode"><button type="button" aria-pressed="${cmp.mode === 'swipe'}" data-v="swipe">Swipe</button><button type="button" aria-pressed="${cmp.mode === 'flicker'}" data-v="flicker">Flicker</button></div></div>
      <div class="cmp" id="cmp" style="aspect-ratio:${w} / ${h}" data-mode="${cmp.mode}">
        <img class="cmp-a" alt="Reference frame" src="${ref ? thumbUrl(ref) : ''}">
        <img class="cmp-b" alt="Compared frame" src="${b ? thumbUrl(b) : ''}">
        <canvas class="cmp-ov" aria-hidden="true"></canvas>
        <div class="cmp-handle" role="slider" tabindex="0" aria-label="Swipe position" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(cmp.x * 100)}"><span></span></div>
      </div>
      <div class="cmp-cap"><span>Reference, ${fmt.stamp(ref?.time)}</span><span>${fmt.stamp(b?.time)}, shift ${pct(bs?.dx || 0).toFixed(1)}%, ${pct(bs?.dy || 0).toFixed(1)}%</span></div>
      <p class="hint">Solid outline: where each area is measured in this frame. Dashed: where it was drawn on the reference.</p></section>
    <section class="sheet"><div class="sheet-top"><h2>Camera views</h2><span class="caption">Runs of frames with the same position</span></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>View</th><th>From</th><th>To</th><th class="num">Frames</th><th class="num">Horizontal</th><th class="num">Vertical</th><th></th></tr></thead><tbody>
      ${S.views.map((v, i) => `<tr class="${v.ids.includes(cmp.id) ? 'best' : ''}"><td>${i + 1}</td><td>${fmt.short(v.t0)}</td><td>${fmt.date(v.t1)}</td><td class="num">${v.ids.length}</td><td class="num">${pct(v.dx).toFixed(1)}%</td><td class="num">${pct(v.dy).toFixed(1)}%</td><td><button class="btn sm plain" data-view="${i}">Compare</button></td></tr>`).join('')}
      </tbody></table></div></section>
  </div>`;
  enhance(host);
  const ch = new TimeChart(host.querySelector('#shift-chart'), { height: 240, yLabel: 'Shift, % of width', yFormat: (v) => v.toFixed(1) });
  const strong = S.shifts.filter((s) => !s.weak), weak = S.shifts.filter((s) => s.weak);
  const still = S.shifts.every((s) => [...s.raw, s.dx, s.dy].every((v) => Math.abs(pct(v)) < 1));
  ch.update({
    yDomain: still ? [-1, 1] : null,
    series: [
      { id: 'rx', label: 'Horizontal, per frame', kind: 'dots', r: 2.4, color: '#0f6b3a', opacity: 0.55, points: strong.map((s) => ({ t: s.time, v: pct(s.raw[0]) })), primary: true },
      { id: 'ry', label: 'Vertical, per frame', kind: 'dots', r: 2.4, color: '#c2621a', opacity: 0.55, points: strong.map((s) => ({ t: s.time, v: pct(s.raw[1]) })) },
      { id: 'wk', label: 'Weak match', kind: 'dots', r: 3, hollow: true, color: '#9aa19d', points: weak.map((s) => ({ t: s.time, v: pct(s.raw[0]) })) },
      { id: 'sx', label: 'Horizontal, smoothed', kind: 'line', width: 2, color: '#0f6b3a', points: S.shifts.map((s) => ({ t: s.time, v: pct(s.dx) })), tooltip: false },
      { id: 'sy', label: 'Vertical, smoothed', kind: 'line', width: 2, color: '#c2621a', points: S.shifts.map((s) => ({ t: s.time, v: pct(s.dy) })), tooltip: false },
    ],
    spans: S.views.length > 1 ? S.views.map((v, i) => ({ t0: v.t0, t1: v.t1, label: `View ${i + 1}`, active: v.ids.includes(cmp.id) })) : [],
  });
  let hoverT = null;
  ch.on('hover', (t) => { hoverT = t; });
  host.querySelector('#shift-chart').addEventListener('click', () => {
    if (hoverT == null) return;
    let best = null, bd = Infinity;
    for (const s of S.shifts) { const d = Math.abs(s.time - hoverT); if (d < bd) { bd = d; best = s; } }
    if (best) { cmp.id = best.id; shiftView(host); }
  });
  host.querySelectorAll('[data-view]').forEach((btn) => btn.addEventListener('click', () => { cmp.id = S.views[+btn.dataset.view].ids[Math.min(2, S.views[+btn.dataset.view].ids.length - 1)]; shiftView(host); }));
  host.querySelector('#cmp-mode').addEventListener('click', (e) => { const x = e.target.closest('button'); if (x) { cmp.mode = x.dataset.v; shiftView(host); } });
  bindCompare(host.querySelector('#cmp'), bs);
}

function bindCompare(box, bs) {
  const top = box.querySelector('.cmp-b');
  const hnd = box.querySelector('.cmp-handle');
  const ov = box.querySelector('.cmp-ov');
  const ref = refItem();
  const set = (x) => {
    cmp.x = Math.min(1, Math.max(0, x));
    top.style.clipPath = cmp.mode === 'swipe' ? `inset(0 0 0 ${cmp.x * 100}%)` : 'none';
    hnd.style.transform = `translateX(${cmp.x * box.clientWidth}px)`;
    hnd.setAttribute('aria-valuenow', Math.round(cmp.x * 100));
  };
  const paint = () => {
    const W = box.clientWidth, H = box.clientHeight;
    if (!W) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    ov.width = W * dpr; ov.height = H * dpr;
    const ctx = ov.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const ox = bs && ref?.w ? (bs.dx / ref.w) * W : 0, oy = bs && ref?.h ? (bs.dy / ref.h) * H : 0;
    vegRois().forEach((roi, i) => {
      const color = colorOf(roi, i);
      if (roi.polygon) {
        const path = (dx, dy) => { ctx.beginPath(); roi.polygon.forEach(([x, y], k) => (k ? ctx.lineTo(x * W + dx, y * H + dy) : ctx.moveTo(x * W + dx, y * H + dy))); ctx.closePath(); };
        path(0, 0); ctx.setLineDash([6, 5]); ctx.lineWidth = 2; ctx.strokeStyle = 'rgb(255 255 255 / 0.9)'; ctx.stroke(); ctx.setLineDash([]);
        path(ox, oy); ctx.lineWidth = 4; ctx.strokeStyle = 'rgb(0 0 0 / 0.5)'; ctx.stroke(); ctx.lineWidth = 2.5; ctx.strokeStyle = color; ctx.stroke();
      } else if (roi.mask) {
        if (!roi._canvas) roi._canvas = maskCanvas(roi.mask, color);
        ctx.globalAlpha = 0.45; ctx.drawImage(roi._canvas, ox, oy, W, H); ctx.globalAlpha = 1;
      }
    });
  };
  if (cmp.mode === 'flicker') {
    hnd.hidden = true;
    let on = true;
    cmp.timer = setInterval(() => { if (!box.isConnected) { clearInterval(cmp.timer); return; } on = !on; top.style.opacity = on ? 1 : 0; }, 550);
  } else {
    hnd.addEventListener('pointerdown', (e) => {
      hnd.setPointerCapture(e.pointerId);
      const r = box.getBoundingClientRect();
      const move = (ev) => set((ev.clientX - r.left) / r.width);
      const up = () => { hnd.removeEventListener('pointermove', move); hnd.removeEventListener('pointerup', up); };
      hnd.addEventListener('pointermove', move);
      hnd.addEventListener('pointerup', up);
    });
    box.addEventListener('click', (e) => { if (e.target === hnd || hnd.contains(e.target)) return; const r = box.getBoundingClientRect(); set((e.clientX - r.left) / r.width); });
    hnd.addEventListener('keydown', (e) => { const d = { ArrowLeft: -0.05, ArrowRight: 0.05 }[e.key]; if (d) { e.preventDefault(); set(cmp.x + d); } });
  }
  new ResizeObserver(() => { set(cmp.x); paint(); }).observe(box);
}

function areaList() {
  if (!S.rois.length) return '<p class="hint">No areas yet.</p>';
  return `<div class="roi-list">${S.rois.map((r, i) => `<div class="roi-item ${r.id === selId ? 'sel' : ''}" data-id="${r.id}">
    <span class="sw" style="background:${colorOf(r, i)};${r.kind === 'panel' ? 'box-shadow:inset 0 0 0 1px var(--line-3)' : ''}"></span>
    <input value="${esc(r.name)}" data-rename="${r.id}" aria-label="Area name">
    <small>${r.kind === 'panel' ? 'panel' : `${(share(r) * 100).toFixed(1)}%`}</small>
    <button class="icon-btn" type="button" data-eye="${r.id}" aria-label="${hidden.has(r.id) ? 'Show' : 'Hide'} ${esc(r.name)}" data-tip="${hidden.has(r.id) ? 'Show' : 'Hide'}">${hidden.has(r.id) ? I.eyeSlash : I.eye}</button>
    <button class="icon-btn" type="button" data-del="${r.id}" aria-label="Delete ${esc(r.name)}" data-tip="Delete">${I.trash}</button></div>`).join('')}</div>`;
}

function bindAreaList(host) {
  host.querySelectorAll('.roi-item').forEach((row) => row.addEventListener('click', (e) => {
    if (e.target.closest('button, input')) return;
    selId = row.dataset.id; setTool('select'); refreshLists();
  }));
  host.querySelectorAll('[data-rename]').forEach((inp) => {
    inp.addEventListener('focus', () => { selId = inp.dataset.rename; draw(); });
    inp.addEventListener('change', () => {
      const r = S.rois.find((x) => x.id === inp.dataset.rename);
      if (r && inp.value.trim()) record('Rename area', () => { r.name = inp.value.trim(); });
      draw();
    });
  });
  host.querySelectorAll('[data-eye]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.eye;
    if (hidden.has(id)) hidden.delete(id); else hidden.add(id);
    refreshLists(); draw();
  }));
  host.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => removeRoi(b.dataset.del)));
}

function refreshLists() {
  if (!ui) return;
  if (tab === 'draw') renderPanelBody();
  const next = ui.panelApi?.el.querySelector('.next');
  if (next) { next.disabled = !vegRois().length; next.dataset.tip = vegRois().length ? '' : 'Draw or segment an area first'; }
  emit('refresh-steps');
}

// ---- film strip --------------------------------------------------------------------------------------
function setFrame(i) {
  const fr = frames();
  frameIdx = Math.max(0, Math.min(fr.length - 1, i));
  const it = currentFrame();
  if (!it || !ui) return;
  ui.img.src = thumbUrl(it);
  ui.film.querySelector('.when').textContent = fmt.stamp(it.time);
  const r = ui.film.querySelector('input');
  r.value = frameIdx;
  r.style.setProperty('--fill', `${(frameIdx / Math.max(1, fr.length - 1)) * 100}%`);
  sharpen(it);
}

/** Swap the thumbnail for the full image once the strip stops moving. */
function sharpen(it) {
  clearTimeout(fullTimer);
  const full = fullUrl(it);
  if (!full || full === ui.img.currentSrc) return;
  fullTimer = setTimeout(() => {
    const im = new Image();
    im.src = full;
    im.decode().then(() => { if (ui && currentFrame()?.id === it.id) ui.img.src = full; }).catch(() => {});
  }, playing ? 1e9 : 220);
}

function play(btn) {
  if (playing) { cancelAnimationFrame(playing); playing = 0; btn.innerHTML = I.play; btn.dataset.tip = 'Play the season'; sharpen(currentFrame()); return; }
  btn.innerHTML = I.pause; btn.dataset.tip = 'Pause';
  let last = 0;
  const tick = (now) => {
    if (!ui) { playing = 0; return; }
    if (now - last > 90) { last = now; const n = frames().length; setFrame(((frameIdx ?? 0) + 1) % n); }
    playing = requestAnimationFrame(tick);
  };
  playing = requestAnimationFrame(tick);
}

export default {
  id: 'area',
  label: 'Area',
  locked: () => (S.source !== 'images' || S.loading ? 'Load images first' : !keptItems().length ? 'Every image was removed in Clean' : null),
  status: () => {
    if (S.source !== 'images') return '';
    const n = vegRois().length;
    return n ? `${n} area${n > 1 ? 's' : ''}${panelRoi() ? ', panel' : ''}` : '';
  },
  leave() { if (playing) cancelAnimationFrame(playing); playing = 0; clearInterval(cmp.timer); clearTimeout(fullTimer); wrapSize?.disconnect(); ui = null; },
  render(u) {
    if (!S.refId || !S.items.find((i) => i.id === S.refId && !i.excluded)) {
      const fr = frames();
      S.refId = fr[Math.floor(fr.length * 0.5)]?.id;
    }
    frameIdx = null;
    const cur = currentFrame();
    u.setDark(true);
    u.stage.innerHTML = `<div class="editor">
      <div class="tool-rail" role="toolbar" aria-label="Area tools" id="rail"></div>
      <div class="canvas-wrap" id="wrap"><div class="viewer" id="viewer" data-tool="${tool}"><img id="ref-img" alt="Phenocam frame" src="${cur ? thumbUrl(cur) : ''}"><canvas id="ov" aria-label="Area editor canvas"></canvas></div></div>
      <div class="film" id="film">
        <button class="icon-btn" type="button" id="play" aria-label="Play the season" data-tip="Play the season">${I.play}</button>
        <input class="range" type="range" min="0" max="${Math.max(0, frames().length - 1)}" value="${frameIdx}" aria-label="Frame">
        <span class="when">${fmt.stamp(cur?.time)}</span>
      </div></div>`;
    ui = {
      ...u, viewer: u.stage.querySelector('#viewer'), img: u.stage.querySelector('#ref-img'), canvas: u.stage.querySelector('#ov'),
      rail: u.stage.querySelector('#rail'), film: u.stage.querySelector('#film'), wrap: u.stage.querySelector('#wrap'),
    };
    if (tab === 'draw' && u.dir !== 0) tool = S.rois.length ? 'select' : 'rect';
    railFor();
    ui.img.addEventListener('load', fit);
    wrapSize?.disconnect();
    wrapSize = new ResizeObserver(fit);
    wrapSize.observe(ui.wrap);
    bindViewer();
    if (cur) sharpen(cur);
    ui.film.querySelector('input').addEventListener('input', (e) => setFrame(+e.target.value));
    ui.film.querySelector('input').addEventListener('change', () => { if (tab === 'shift') renderPanelBody(); });
    ui.film.querySelector('#play').onclick = (e) => play(e.currentTarget);

    ui.panelApi = u.panel({
      step: 2, total: u.total, title: 'Area of interest',
      hint: 'Define the region of interest (ROI): draw it, or segment the plants and select k-means regions.',
      tabs: [{ id: 'draw', label: 'Draw' }, { id: 'segment', label: 'Segment' }, { id: 'panel', label: 'Panel' }, { id: 'shift', label: 'Shift' }],
      tab,
      back: u.back,
      next: { ...u.nextStep('Continue to Extract'), disabled: !vegRois().length, why: vegRois().length ? '' : 'Draw or segment an area first' },
      body: (t, host) => {
        const changed = t !== tab;
        tab = t;
        ui.panelBody = host;
        if (changed) tool = t === 'draw' ? (S.rois.length ? 'select' : 'rect') : toolsFor(t)[0];
        railFor();
        if (t === 'draw') drawTab(host);
        else if (t === 'segment') segmentTab(host);
        else if (t === 'panel') panelTab(host);
        else shiftTab(host);
        if (changed && ui.dockApi) { if (t === 'shift') ui.dockApi.show('shift'); else if (ui.dockApi.tab() === 'shift') ui.dockApi.show('main'); }
        draw();
      },
    });
    ui.dockApi = u.dock({
      main: 'Image',
      tabs: [{ id: 'shift', label: 'Camera shift', count: S.views.length > 1 ? S.views.length - 1 : 0 }],
      body: (t, host) => shiftView(host),
    });
    if (tab === 'segment' && sam.ready && !samReady() && !sam.loading) startSam();
    else if (tab === 'segment' && samReady() && JSON.stringify(S.seg.points) !== sam.pointsKey) decodeSam();
    if (!S.shifts && !shiftBusy && frames().length >= 6) checkShifts();
  },
};
