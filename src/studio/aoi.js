// Step 3, Area: draw areas by hand, or segment them the PhenoAI way (vegetation or target
// species mask, then k-means regions, then pick the regions to keep). Mark the white
// panel. Areas follow camera shifts found by edge registration.

import { S, emit, on, ask, keptItems, fmt, PALETTE, vegRois } from './state.js';
import { record, beginEdit } from './history.js';
import { decodeMask, encodeMask } from '../engine/pixels.js';
import { viewSegments, smoothShifts } from '../engine/vision.js';
import { TimeChart } from '../charts/timechart.js';
import { thumbUrl } from './files.js';
import { toast, esc, I, shake } from '../shell.js';
import { busyHTML, startOrbs, setBusy } from './orb.js';

const CLASSES = [
  { name: 'Target', long: 'Target species or crop', color: '#22c55e' },
  { name: 'Other plants', long: 'Weeds, other trees, understory', color: '#f59e0b' },
  { name: 'Background', long: 'Soil, sky, water, mast, buildings', color: '#94a3b8' },
];
const REGION_COLORS = ['#22c55e', '#f59e0b', '#38bdf8', '#e879f9', '#f43f5e', '#a3e635', '#fb923c', '#2dd4bf', '#818cf8', '#facc15',
  '#4ade80', '#f472b6', '#60a5fa', '#c084fc', '#fbbf24', '#34d399', '#f87171', '#a78bfa', '#fde047', '#5eead4'];
const TOOLS = {
  select: { label: 'Select', icon: 'cursor', key: 'V', hint: 'Click an area to select it. Drag to move, drag a handle to reshape. Delete removes it.' },
  polygon: { label: 'Polygon', icon: 'polygon', key: 'P', hint: 'Click to add corners. Click the first corner, press Enter or double-click to close.' },
  rect: { label: 'Rectangle', icon: 'rectangle', key: 'R', hint: 'Drag a box. Hold Shift for a square.' },
  brush: { label: 'Paint', icon: 'paint', key: 'B', hint: 'Paint examples of the chosen class. Short strokes in several parts of the image train better than one long stroke.' },
  erase: { label: 'Erase', icon: 'eraser', key: 'E', hint: 'Drag over strokes to remove them.' },
  pick: { label: 'Pick regions', icon: 'selection', key: 'K', hint: 'Click a numbered region to add it to or take it out of the area.' },
  panel: { label: 'Panel box', icon: 'rectangle', key: 'W', hint: 'Drag a box over the white part of the reference panel.' },
};
const TAB_TOOLS = { draw: ['select', 'polygon', 'rect'], segment: ['brush', 'erase', 'pick', 'select'], panel: ['panel', 'select'], shift: ['select'] };

let tool = 'select';
let tab = 'draw';
let selId = null;
let draft = null;
let drag = null;
let frameIdx = null;
let ui = null;
let seg = null; // last segmentation result for the current reference
let hidden = new Set();
let showOverlay = true;
let playing = 0;
let cursor = null;

const panelRoi = () => S.rois.find((r) => r.kind === 'panel');
const nextId = () => `r${Math.random().toString(36).slice(2, 7)}`;
const colorOf = (roi, i) => (roi.kind === 'panel' ? '#ffffff' : roi.color || PALETTE[i % PALETTE.length]);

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
function rectHandles(poly) {
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
  return [[x0, y0, 'nw'], [xm, y0, 'n'], [x1, y0, 'ne'], [x1, ym, 'e'], [x1, y1, 'se'], [xm, y1, 's'], [x0, y1, 'sw'], [x0, ym, 'w']];
}

// ---- drawing ------------------------------------------------------------------------
function maskCanvas(mask, color) {
  const c = document.createElement('canvas');
  c.width = mask.w; c.height = mask.h;
  const m = decodeMask(mask.rle, mask.w * mask.h);
  const id = c.getContext('2d').createImageData(mask.w, mask.h);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  for (let i = 0; i < m.length; i++) if (m[i]) { id.data[i * 4] = r; id.data[i * 4 + 1] = g; id.data[i * 4 + 2] = b; id.data[i * 4 + 3] = 255; }
  c.getContext('2d').putImageData(id, 0, 0);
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
  const rgb = REGION_COLORS.map((col) => [1, 3, 5].map((i) => parseInt(col.slice(i, i + 2), 16)));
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

  if (tab === 'segment' && seg) {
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
  }

  if (tab === 'segment') {
    for (const s of S.seg.strokes) {
      ctx.strokeStyle = CLASSES[s.cls].color;
      ctx.lineWidth = s.radius * 2 * W;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.globalAlpha = seg ? 0.3 : 0.62;
      ctx.beginPath();
      s.points.forEach((p, k) => { const [x, y] = P(p); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      if (s.points.length === 1) { const [x, y] = P(s.points[0]); ctx.lineTo(x + 0.1, y); }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  S.rois.forEach((roi, i) => {
    if (hidden.has(roi.id)) return;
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
      label(ctx, roi.name, top[0], top[1] - 10, sel);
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
    label(ctx, `${Math.round((w / W) * 100)} × ${Math.round((h / H) * 100)}%`, x, y - 10, false);
  }
  if ((tool === 'brush' || tool === 'erase') && cursor) {
    const [x, y] = P(cursor);
    ctx.beginPath();
    ctx.arc(x, y, S.seg.brush * W, 0, Math.PI * 2);
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgb(0 0 0 / 0.5)'; ctx.stroke();
    ctx.lineWidth = 2; ctx.strokeStyle = tool === 'erase' ? '#ffffff' : CLASSES[S.seg.cls].color; ctx.stroke();
  }
}

function handle(ctx, x, y, color, r) {
  ctx.beginPath(); ctx.arc(x, y, r + 2, 0, Math.PI * 2); ctx.fillStyle = 'rgb(0 0 0 / 0.45)'; ctx.fill();
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
  ctx.lineWidth = 2.5; ctx.strokeStyle = color; ctx.stroke();
}

function label(ctx, text, x, y, strong) {
  ctx.font = '600 12px "Geist Variable", system-ui, sans-serif';
  const w = ctx.measureText(text).width + 16;
  const lx = Math.max(2, Math.min(ui.img.getBoundingClientRect().width - w - 2, x));
  const ly = Math.max(2, y - 20);
  ctx.fillStyle = strong ? '#ffffff' : 'rgb(14 16 15 / 0.8)';
  ctx.beginPath(); ctx.roundRect(lx, ly, w, 22, 6); ctx.fill();
  ctx.fillStyle = strong ? '#0e100f' : '#ffffff';
  ctx.fillText(text, lx + 8, ly + 15);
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
      const x = Math.floor(p[0] * roi.mask.w), y = Math.floor(p[1] * roi.mask.h);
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
  c.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const p = norm(e);
    c.setPointerCapture(e.pointerId);
    if (tool === 'brush' || tool === 'erase') {
      const end = beginEdit(tool === 'brush' ? 'Paint examples' : 'Erase strokes');
      if (tool === 'brush') S.seg.strokes.push({ cls: S.seg.cls, radius: S.seg.brush, points: [p] });
      drag = { kind: tool, end };
      eraseAt(p);
      draw();
      return;
    }
    if (tool === 'pick') {
      if (!seg) return;
      const x = Math.floor(p[0] * seg.w), y = Math.floor(p[1] * seg.h);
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
    cursor = p;
    if (drag?.kind === 'brush') { S.seg.strokes.at(-1).points.push(p); draw(); return; }
    if (drag?.kind === 'erase') { eraseAt(p); draw(); return; }
    if (drag?.kind === 'vertex') { drag.roi.polygon[drag.k] = p; bump(drag.roi); draw(); return; }
    if (drag?.kind === 'move') {
      const dx = p[0] - drag.start[0], dy = p[1] - drag.start[1];
      drag.roi.polygon = drag.orig.map(([x, y]) => [Math.min(1, Math.max(0, x + dx)), Math.min(1, Math.max(0, y + dy))]);
      bump(drag.roi); draw(); return;
    }
    if (drag?.kind === 'rect') { resizeRect(drag, p, e.shiftKey); bump(drag.roi); draw(); return; }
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
    if (tool === 'brush' || tool === 'erase') draw();
  });

  const up = () => {
    if (drag) {
      const d = drag;
      drag = null;
      d.end?.();
      if (d.kind === 'brush' || d.kind === 'erase') { renderPanelBody(); return; }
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
  c.addEventListener('pointerleave', () => { cursor = null; if (tool === 'brush' || tool === 'erase') draw(); });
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

function bump(roi) { roi.version = (roi.version || 1) + 1; S.dirty.measure = true; }

function resizeRect(d, p, square) {
  const [ox0, oy0] = d.orig[0], [ox1, oy1] = d.orig[2];
  let x0 = Math.min(ox0, ox1), x1 = Math.max(ox0, ox1), y0 = Math.min(oy0, oy1), y1 = Math.max(oy0, oy1);
  if (d.dir.includes('w')) x0 = Math.min(p[0], x1 - 0.01);
  if (d.dir.includes('e')) x1 = Math.max(p[0], x0 + 0.01);
  if (d.dir.includes('n')) y0 = Math.min(p[1], y1 - 0.01);
  if (d.dir.includes('s')) y1 = Math.max(p[1], y0 + 0.01);
  void square;
  d.roi.polygon = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

function eraseAt(p) {
  if (tool !== 'erase') return;
  const r = S.seg.brush;
  S.seg.strokes = S.seg.strokes.map((s) => ({ ...s, points: s.points.filter((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) > r) })).filter((s) => s.points.length);
}

function onKey(e) {
  if (!ui || S.step !== 2) return;
  if (e.target.matches('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  if (k === 'Escape') { draft = null; selId = null; draw(); refreshLists(); return; }
  if (k === 'Enter' && draft?.points) { finishPolygon(); return; }
  if (k === 'Backspace' && draft?.points?.length) { draft.points.pop(); draw(); e.preventDefault(); return; }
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
  const t = Object.entries(TOOLS).find(([id, v]) => v.key === k.toUpperCase() && TAB_TOOLS[tab].includes(id));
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

// ---- camera shift -----------------------------------------------------------------------------
async function checkShifts() {
  const fr = frames();
  if (fr.length < 6 || !S.items.find((i) => i.id === S.refId)) return;
  try {
    const res = await ask('register', { refId: S.refId, ids: fr.map((i) => i.id) });
    const t = new Map(fr.map((i) => [i.id, i.time]));
    S.shifts = smoothShifts(res.shifts.map((s) => ({ ...s, time: t.get(s.id) })).sort((a, b) => a.time - b.time));
    S.views = viewSegments(S.shifts);
    await ask('set-shifts', { shifts: S.shifts.map(({ id, dx, dy }) => ({ id, dx, dy })) });
    S.dirty.measure = true;
  } catch (err) {
    toast(err.message, { error: true });
  }
  if (ui) { renderPanelBody(); ui.dockApi?.redraw(); emit('refresh-steps'); }
}

// ---- segmentation -------------------------------------------------------------------------------
async function runSegmentation(btn) {
  const ref = S.items.find((i) => i.id === S.refId);
  if (!ref) return;
  if (S.seg.method === 'trained' && new Set(S.seg.strokes.map((s) => s.cls)).size < 2) {
    shake(btn); toast('Paint at least the target and the background first.', { error: true }); return;
  }
  const fr = frames().filter((i) => i.whole);
  const g = (i) => i.whole.g / (i.whole.r + i.whole.g + i.whole.b);
  const pool = fr.slice().sort((a, b) => g(b) - g(a)).slice(0, Math.max(6, Math.ceil(fr.length / 2))).sort((a, b) => a.time - b.time);
  const every = Math.max(1, Math.floor(pool.length / 48));
  const frameIds = pool.filter((_, i) => i % every === 0).slice(0, 48).map((i) => i.id);
  const box = ui.panelBody.querySelector('#seg-busy');
  box.innerHTML = busyHTML('Segmenting', 'Finding vegetation');
  box.firstElementChild.classList.add('inline');
  startOrbs(box, 40);
  btn.disabled = true;
  const off = on('segment-progress', (m) => setBusy(box, { label: m.label, progress: m.done / m.total }));
  try {
    const res = await ask('segment', {
      src: ref.file || ref.url, width: 320, method: S.seg.method, strokes: S.seg.strokes, k: S.seg.k, colourWeight: S.seg.colourWeight,
      stability: S.seg.method === 'trained' ? S.seg.stability : 0, frameIds, follow: S.follow && !!S.shifts,
    });
    seg = { ...res, refId: S.refId };
    record('Segment', () => { S.seg.picked = res.suggested.slice(); });
    setTool('pick');
    toast(`${res.clusters.filter((c) => c.n).length} regions found. ${res.suggested.length} suggested.`);
  } catch (err) {
    toast(err.message, { error: true, ms: 6000 });
  } finally {
    off();
    renderPanelBody();
    draw();
  }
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
      S.rois.push({ id, name: each ? `Region ${ids[0] + 1}` : `${S.seg.method === 'trained' ? 'Target' : 'Vegetation'}, ${ids.length} region${ids.length > 1 ? 's' : ''}`, kind: 'vegetation', mask: make(ids), color: PALETTE[n % PALETTE.length], version: 1, source: 'segment' });
      if (!S.roiId) S.roiId = id;
    }
    S.dirty.measure = true;
  });
  toast(each ? `${groups.length} areas added` : 'Area added');
  refreshLists();
  draw();
}

// ---- inspector ----------------------------------------------------------------------------------
function renderPanelBody() { ui?.panelApi?.redraw(); }

function drawTab(host) {
  host.innerHTML = `
    <div class="sect"><h2 class="sect-title">Tool</h2>
      <div class="opt-list">${['polygon', 'rect', 'select'].map((t) => `<label class="opt"><input type="radio" name="tool" value="${t}" ${tool === t ? 'checked' : ''}><span><b>${TOOLS[t].label}</b><small>${TOOLS[t].hint}</small></span><span class="n">${TOOLS[t].key}</span></label>`).join('')}</div></div>
    <div class="sect"><h2 class="sect-title">Areas</h2>${areaList()}</div>
    <p class="hint">Arrow keys nudge the selected area. Double-click a corner to delete it. Every change can be undone.</p>`;
  host.querySelectorAll('input[name=tool]').forEach((r) => r.addEventListener('change', () => setTool(r.value)));
  bindAreaList(host);
}

function segmentTab(host) {
  const s = S.seg;
  const classes = new Set(s.strokes.map((x) => x.cls));
  const live = seg && seg.refId === S.refId;
  if (!live) seg = null;
  const pickedShare = seg ? seg.clusters.filter((c) => s.picked.includes(c.id)).reduce((a, c) => a + c.share, 0) : 0;
  host.innerHTML = `
    <ol class="steps-list">
      <li class="${seg ? 'is-done' : ''}"><div><h3>Find the vegetation</h3>
        <div class="seg fill" id="seg-method"><button type="button" aria-pressed="${s.method === 'colour'}" data-v="colour">By colour</button><button type="button" aria-pressed="${s.method === 'trained'}" data-v="trained">Paint examples</button></div>
        ${s.method === 'colour' ? '<p class="hint">Excess green (2G − R − B) with an Otsu threshold. Suitable when the target is the only green vegetation in the field of view.</p>' : `
          <p class="hint">Paint a few patches of each class. A pixel classifier (one-layer neural network) learns colour and texture and separates species that excess green cannot.</p>
          <div class="cls-pick" id="seg-cls">${CLASSES.map((c, i) => `<button type="button" aria-pressed="${s.cls === i}" data-c="${i}"><i style="background:${c.color}"></i><span><b>${c.name}</b><small>${c.long}</small></span><span class="n">${s.strokes.filter((x) => x.cls === i).length}</span></button>`).join('')}</div>
          <label class="field"><span class="sect-title">Brush size<span class="val">${Math.round(s.brush * 400)}</span></span><input class="range" type="range" id="seg-brush" min="0.006" max="0.08" step="0.002" value="${s.brush}"></label>
          <label class="check"><input type="checkbox" id="seg-stable" ${s.stability > 0 ? 'checked' : ''}><span>Keep pixels that stay target in ${Math.round((s.stability || 0.7) * 100)}% of green-season frames<span class="sub">Removes mixed pixels at crown and field edges.</span></span></label>
          ${s.strokes.length ? '<button class="btn sm plain" id="seg-clear">Clear strokes</button>' : ''}`}
      </div></li>
      <li class="${seg ? 'is-done' : ''}"><div><h3>Split into regions with k-means</h3>
        <div class="seg fill" id="seg-k"><button type="button" aria-pressed="${s.k === 5}" data-v="5">5, forest</button><button type="button" aria-pressed="${s.k === 20}" data-v="20">20, crop field</button><button type="button" aria-pressed="${s.k !== 5 && s.k !== 20}" data-v="c">Other</button></div>
        ${s.k !== 5 && s.k !== 20 ? `<label class="field"><span class="sect-title">Regions<span class="val">${s.k}</span></span><input class="range" type="range" id="seg-kv" min="2" max="30" step="1" value="${s.k}"></label>` : ''}
        <p class="hint">PhenoAI uses 5 for forest canopies; the wheat study used 20 and kept 4 central regions.</p>
        <details class="more"><summary>Clustering detail</summary><div>
          <label class="field"><span class="sect-title">Colour weight<span class="val">${s.colourWeight.toFixed(2)}</span></span><input class="range" type="range" id="seg-cw" min="0" max="1" step="0.05" value="${s.colourWeight}"></label>
          <p class="hint">0 splits by position only. Higher values let regions follow crowns or crop strips of similar colour.</p></div></details>
        <div id="seg-busy"></div>
        <button class="btn accent block" id="seg-run">${seg ? 'Run again' : 'Run segmentation'}</button>
      </div></li>
      <li><div><h3>Choose the regions to keep</h3>
        ${seg ? `<div class="cluster-grid" id="seg-grid">${seg.clusters.filter((c) => c.n).map((c) => `<button type="button" aria-pressed="${s.picked.includes(c.id)}" data-r="${c.id}" data-tip="${(c.share * 100).toFixed(1)}% of frame${c.edge > 0.2 ? ', touches the edge' : ''}"><span>${c.id + 1}</span><i style="background:${REGION_COLORS[c.id % REGION_COLORS.length]}"></i></button>`).join('')}</div>
          <p class="body-sm">${s.picked.length} region${s.picked.length === 1 ? '' : 's'} picked, ${(pickedShare * 100).toFixed(1)}% of the frame.</p>
          <div class="row2"><button class="btn sm ghost" id="seg-suggest">Suggest central</button><button class="btn sm ghost" id="seg-none">Clear picks</button></div>
          <div class="stack"><button class="btn accent block" id="seg-add" ${s.picked.length ? '' : 'disabled'}>Add as one area</button><button class="btn plain block" id="seg-add-each" ${s.picked.length > 1 ? '' : 'disabled'}>Add each region as its own area</button></div>`
          : '<p class="hint">Run the segmentation first. Regions then appear numbered on the image; click them with Pick regions.</p>'}
      </div></li>
    </ol>`;
  host.querySelector('#seg-method').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && b.dataset.v !== s.method) { s.method = b.dataset.v; seg = null; setTool(s.method === 'trained' ? 'brush' : 'pick'); renderPanelBody(); } });
  host.querySelector('#seg-cls')?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { s.cls = +b.dataset.c; setTool('brush'); host.querySelectorAll('#seg-cls button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); } });
  host.querySelector('#seg-brush')?.addEventListener('input', (e) => { s.brush = +e.target.value; e.target.closest('.field').querySelector('.val').textContent = Math.round(s.brush * 400); });
  host.querySelector('#seg-stable')?.addEventListener('change', (e) => { s.stability = e.target.checked ? 0.7 : 0; });
  host.querySelector('#seg-clear')?.addEventListener('click', () => { record('Clear strokes', () => { s.strokes = []; }); seg = null; renderPanelBody(); draw(); });
  host.querySelector('#seg-k').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; s.k = b.dataset.v === 'c' ? 10 : +b.dataset.v; renderPanelBody(); });
  host.querySelector('#seg-kv')?.addEventListener('input', (e) => { s.k = +e.target.value; e.target.closest('.field').querySelector('.val').textContent = s.k; });
  host.querySelector('#seg-cw')?.addEventListener('input', (e) => { s.colourWeight = +e.target.value; e.target.closest('.field').querySelector('.val').textContent = s.colourWeight.toFixed(2); });
  host.querySelector('#seg-run').addEventListener('click', (e) => runSegmentation(e.currentTarget));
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
      ${pr ? '<p class="note good">Panel marked. Drag its handles with Select to adjust.</p>' : '<p class="note">No panel marked yet. Use Panel box and drag over the white part only.</p>'}
      <button class="btn ${pr ? 'ghost' : 'accent'} block" id="pn-tool">${pr ? 'Redraw the panel' : 'Draw the panel box'}</button></div>
    <div class="sect"><label class="opt"><input class="switch" type="checkbox" id="calib" ${S.calibrate ? 'checked' : ''}><span><b>Panel-calibrated indices</b><small>Adds GCC, RCC and camera NDVI after calibration. Frames with a clipped panel are skipped.</small></span></label></div>`;
  host.querySelector('#pn-tool').onclick = () => setTool('panel');
  host.querySelector('#calib').onchange = (e) => { record(e.target.checked ? 'Calibrate with panel' : 'Stop calibrating', () => { S.calibrate = e.target.checked; S.dirty.measure = true; }); };
}

function shiftTab(host) {
  const fr = frames();
  const cur = currentFrame();
  const moved = S.views.length > 1;
  const shiftMax = S.shifts ? Math.max(0, ...S.shifts.map((s) => Math.hypot(s.dx, s.dy))) : 0;
  host.innerHTML = `
    <div class="sect"><h2 class="sect-title">Camera movement</h2>
      ${S.shifts ? (moved ? `<p class="note warn">The view moved ${S.views.length - 1} time${S.views.length > 2 ? 's' : ''}, up to ${(shiftMax / (cur?.w || 160) * 100).toFixed(1)}% of the width. Areas are moved with it.</p>` : '<p class="note good">No camera movement found.</p>') : '<p class="note">Checking every frame against the reference…</p>'}
      <label class="opt"><input class="switch" type="checkbox" id="follow" ${S.follow ? 'checked' : ''}><span><b>Move areas with the camera</b><small>Shifts are found by matching edge maps, then smoothed so single bad frames do not jump.</small></span></label>
      <button class="btn ghost" id="recheck">Check again</button></div>
    <div class="sect"><h2 class="sect-title">Reference frame</h2>
      <p>${fmt.date(S.items.find((i) => i.id === S.refId)?.time)}. Areas are drawn on this frame. Scrub the strip under the image to look at others.</p>
      <button class="btn ghost" id="set-ref" ${cur?.id === S.refId ? 'disabled' : ''}>${cur?.id === S.refId ? 'This frame is the reference' : `Use ${fmt.short(cur?.time)} as reference`}</button>
      <p class="hint">${fr.length} usable frames.</p></div>`;
  host.querySelector('#follow').onchange = (e) => { record(e.target.checked ? 'Follow camera' : 'Stop following camera', () => { S.follow = e.target.checked; S.dirty.measure = true; }); draw(); };
  host.querySelector('#recheck').onclick = () => { S.shifts = null; renderPanelBody(); checkShifts(); };
  host.querySelector('#set-ref').onclick = () => { S.refId = currentFrame().id; S.shifts = null; S.views = []; seg = null; renderPanelBody(); checkShifts(); };
}

function areaList() {
  if (!S.rois.length) return '<p class="hint">No areas yet. Draw one on the image or use Segment.</p>';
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
  if (ui.dockApi?.tab() === 'areas') ui.dockApi.redraw();
  const cnt = document.querySelector('.dock-tabs [data-tab="areas"] .count');
  if (cnt) cnt.textContent = S.rois.length;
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
  ui.film.querySelector('input').value = frameIdx;
  ui.film.querySelector('input').style.setProperty('--fill', `${(frameIdx / Math.max(1, fr.length - 1)) * 100}%`);
}

function play(btn) {
  if (playing) { cancelAnimationFrame(playing); playing = 0; btn.innerHTML = I.play; btn.dataset.tip = 'Play the season'; return; }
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
  leave() { if (playing) cancelAnimationFrame(playing); playing = 0; ui = null; },
  render(u) {
    if (!S.refId || !S.items.find((i) => i.id === S.refId && !i.excluded)) {
      const fr = frames();
      S.refId = fr[Math.floor(fr.length * 0.5)]?.id;
    }
    frameIdx = null;
    const cur = currentFrame();
    if (!TAB_TOOLS[tab].includes(tool)) tool = TAB_TOOLS[tab][0];
    u.stage.classList.add('on-stage');
    u.stage.innerHTML = `<div class="editor">
      <div class="tool-rail" role="toolbar" aria-label="Area tools" id="rail"></div>
      <div class="canvas-wrap"><div class="viewer" id="viewer" data-tool="${tool}"><img id="ref-img" alt="Phenocam frame" src="${cur ? thumbUrl(cur) : ''}"><canvas id="ov" aria-label="Area editor canvas"></canvas></div></div>
      <div class="film" id="film">
        <button class="icon-btn" type="button" id="play" aria-label="Play the season" data-tip="Play the season">${I.play}</button>
        <input class="range" type="range" min="0" max="${Math.max(0, frames().length - 1)}" value="${frameIdx}" aria-label="Frame">
        <span class="when">${fmt.stamp(cur?.time)}</span>
      </div></div>`;
    ui = {
      ...u, viewer: u.stage.querySelector('#viewer'), img: u.stage.querySelector('#ref-img'), canvas: u.stage.querySelector('#ov'),
      rail: u.stage.querySelector('#rail'), film: u.stage.querySelector('#film'),
    };
    const railFor = () => {
      ui.rail.innerHTML = `${TAB_TOOLS[tab].map((t) => `<button class="tool" type="button" data-tool="${t}" aria-pressed="${t === tool}" data-tip="${TOOLS[t].label}" data-kbd="${TOOLS[t].key}">${I[TOOLS[t].icon]}<span>${TOOLS[t].label}</span></button>`).join('')}
        <span class="grow"></span><span class="hint-line" id="tool-hint">${TOOLS[tool].hint}</span>
        <button class="tool" type="button" id="overlay" aria-pressed="${showOverlay}" data-tip="Show or hide overlays">${showOverlay ? I.eye : I.eyeSlash}</button>`;
      ui.rail.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
      ui.rail.querySelector('#overlay').onclick = (e) => { showOverlay = !showOverlay; e.currentTarget.innerHTML = showOverlay ? I.eye : I.eyeSlash; e.currentTarget.setAttribute('aria-pressed', String(showOverlay)); draw(); };
    };
    railFor();
    ui.img.addEventListener('load', draw);
    new ResizeObserver(draw).observe(ui.img);
    bindViewer();
    ui.film.querySelector('input').addEventListener('input', (e) => setFrame(+e.target.value));
    ui.film.querySelector('input').addEventListener('change', () => { if (tab === 'shift') renderPanelBody(); });
    ui.film.querySelector('#play').onclick = (e) => play(e.currentTarget);

    ui.panelApi = u.panel({
      step: 2, total: u.total, title: 'Area of interest',
      hint: 'Define the region of interest (ROI): draw it, or segment vegetation and select k-means regions.',
      tabs: [{ id: 'draw', label: 'Draw' }, { id: 'segment', label: 'Segment' }, { id: 'panel', label: 'Panel' }, { id: 'shift', label: 'Shift' }],
      tab,
      back: u.back,
      next: { ...u.nextStep('Continue to Extract'), disabled: !vegRois().length, why: vegRois().length ? '' : 'Draw or segment an area first' },
      body: (t, host) => {
        const changed = t !== tab;
        tab = t;
        ui.panelBody = host;
        if (changed || !TAB_TOOLS[tab].includes(tool)) tool = tab === 'segment' && S.seg.method === 'colour' ? 'pick' : TAB_TOOLS[tab][0];
        railFor();
        ui.viewer.dataset.tool = tool;
        if (t === 'draw') drawTab(host);
        else if (t === 'segment') segmentTab(host);
        else if (t === 'panel') panelTab(host);
        else shiftTab(host);
        draw();
      },
    });
    ui.dockApi = u.dock({
      tabs: [{ id: 'areas', label: 'Areas', count: S.rois.length }, { id: 'shift', label: 'Camera shift' }],
      body: (t, host) => {
        if (t === 'areas') { host.innerHTML = areaList(); bindAreaList(host); return; }
        if (!S.shifts) { host.innerHTML = '<p class="body">Shift not checked yet.</p>'; return; }
        host.innerHTML = '<div id="shift-chart"></div>';
        const w = currentFrame()?.w || 160;
        new TimeChart(host.querySelector('#shift-chart'), { height: 200, yLabel: 'Shift, % of image width', yFormat: (v) => v.toFixed(1) }).update({ series: [
          { id: 'dx', label: 'Horizontal', kind: 'line', points: S.shifts.map((s) => ({ t: s.time, v: (s.dx / w) * 100 })), color: '#0f6b3a', width: 1.8, primary: true },
          { id: 'dy', label: 'Vertical', kind: 'line', points: S.shifts.map((s) => ({ t: s.time, v: (s.dy / w) * 100 })), color: '#c2621a', width: 1.8 },
        ], yDomain: [-10, 10] });
      },
    });
    draw();
    if (!S.shifts && frames().length >= 6) checkShifts();
  },
};
