// Step 3 — AOI: draw areas, or paint examples and let a pixel classifier find the
// stable target vegetation; mark the white reference panel; follow camera shifts.

import { S, emit, on, ask, keptItems, fmt, setStep, PALETTE } from './state.js';
import { decodeMask } from '../engine/pixels.js';
import { viewSegments, smoothShifts, CLASS_NAMES } from '../engine/vision.js';
import { TimeChart } from '../charts/timechart.js';
import { thumbUrl } from './files.js';
import { toast, esc, ICONS } from '../shell.js';

const CLASS_COLORS = ['#22d3ee', '#f59e0b', '#a1a1aa'];
let mode = 'draw';
let tool = 'polygon';
let brushClass = 0;
let brush = 0.025;
let strokes = [];
let trained = null;
let frameIdx = null;
let draft = null;
let dragVertex = null;
let ui = null;
let offProgress = null;

const vegRois = () => S.rois.filter((r) => r.kind !== 'panel');
const panelRoi = () => S.rois.find((r) => r.kind === 'panel');
const nextId = () => `r${Math.random().toString(36).slice(2, 7)}`;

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

function addRoi(roi) {
  S.rois.push({ version: 1, ...roi });
  S.dirty.measure = true;
  if (roi.kind !== 'panel' && !S.roiId) S.roiId = roi.id;
}

// ---------------------------------------------------------------------------
function draw() {
  if (!ui) return;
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

  if (trained && mode === 'paint') {
    const layer = ui.showStable ? trained.freqCanvas : trained.labelCanvas;
    ctx.save(); ctx.imageSmoothingEnabled = false; ctx.globalAlpha = 0.72; ctx.drawImage(layer, 0, 0, W, H); ctx.restore();
  }

  S.rois.forEach((roi, i) => {
    const color = roi.kind === 'panel' ? '#ffffff' : roi.color || PALETTE[i % PALETTE.length];
    ctx.save();
    ctx.translate(off[0], off[1]);
    if (roi.polygon) {
      ctx.beginPath();
      roi.polygon.forEach(([x, y], k) => (k ? ctx.lineTo(x * W, y * H) : ctx.moveTo(x * W, y * H)));
      ctx.closePath();
      ctx.fillStyle = roi.kind === 'panel' ? 'rgb(255 255 255 / 0.18)' : `${color}33`;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = color;
      if (roi.kind === 'panel') ctx.setLineDash([5, 4]);
      ctx.stroke();
      if (mode === 'draw' && roi.kind !== 'panel') {
        ctx.setLineDash([]);
        for (const [x, y] of roi.polygon) { ctx.beginPath(); ctx.arc(x * W, y * H, 4, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.stroke(); }
      }
    } else if (roi.mask) {
      if (!roi._canvas) roi._canvas = maskCanvas(roi.mask, color);
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = 0.6;
      ctx.drawImage(roi._canvas, 0, 0, W, H);
    }
    const label = roi.polygon ? roi.polygon[0] : null;
    if (label) {
      ctx.globalAlpha = 1;
      ctx.font = '600 12px "Geist Variable", system-ui';
      const tw = ctx.measureText(roi.name).width + 12;
      ctx.fillStyle = 'rgb(10 12 11 / 0.75)';
      ctx.beginPath(); ctx.roundRect(label[0] * W, label[1] * H - 24, tw, 20, 6); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(roi.name, label[0] * W + 6, label[1] * H - 10);
    }
    ctx.restore();
  });

  if (draft?.points?.length) {
    ctx.beginPath();
    draft.points.forEach(([x, y], k) => (k ? ctx.lineTo(x * W, y * H) : ctx.moveTo(x * W, y * H)));
    if (draft.hover) ctx.lineTo(draft.hover[0] * W, draft.hover[1] * H);
    ctx.strokeStyle = mode === 'panel' ? '#fff' : '#35d07f';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const [x, y] of draft.points) { ctx.beginPath(); ctx.arc(x * W, y * H, 3.5, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); }
  }
  if (draft?.rect) {
    const [a, b] = draft.rect;
    ctx.strokeStyle = mode === 'panel' ? '#fff' : '#35d07f';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2;
    ctx.strokeRect(Math.min(a[0], b[0]) * W, Math.min(a[1], b[1]) * H, Math.abs(b[0] - a[0]) * W, Math.abs(b[1] - a[1]) * H);
    ctx.setLineDash([]);
  }
  if (mode === 'paint') {
    for (const s of strokes) {
      ctx.strokeStyle = CLASS_COLORS[s.cls];
      ctx.lineWidth = s.radius * 2 * W;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = trained ? 0.22 : 0.7;
      ctx.beginPath();
      s.points.forEach(([x, y], k) => (k ? ctx.lineTo(x * W, y * H) : ctx.moveTo(x * W, y * H)));
      if (s.points.length === 1) ctx.lineTo(s.points[0][0] * W + 0.1, s.points[0][1] * H);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (ui.cursor) {
      ctx.beginPath();
      ctx.arc(ui.cursor[0] * W, ui.cursor[1] * H, brush * W, 0, Math.PI * 2);
      ctx.strokeStyle = CLASS_COLORS[brushClass];
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
}

function maskCanvas(mask, color) {
  const c = document.createElement('canvas');
  c.width = mask.w; c.height = mask.h;
  const m = decodeMask(mask.rle, mask.w * mask.h);
  const id = c.getContext('2d').createImageData(mask.w, mask.h);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  for (let i = 0; i < m.length; i++) if (m[i]) { id.data[i * 4] = r; id.data[i * 4 + 1] = g; id.data[i * 4 + 2] = b; id.data[i * 4 + 3] = 150; }
  c.getContext('2d').putImageData(id, 0, 0);
  return c;
}

function rasterCanvas(values, w, h, colorFor) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const id = c.getContext('2d').createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b, a] = colorFor(values[i]);
    id.data[i * 4] = r; id.data[i * 4 + 1] = g; id.data[i * 4 + 2] = b; id.data[i * 4 + 3] = a;
  }
  c.getContext('2d').putImageData(id, 0, 0);
  return c;
}

// ---------------------------------------------------------------------------
function norm(e) {
  const r = ui.canvas.getBoundingClientRect();
  return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
}

function nearVertex(p) {
  const r = ui.canvas.getBoundingClientRect();
  for (const roi of vegRois()) {
    if (!roi.polygon) continue;
    for (let k = 0; k < roi.polygon.length; k++) {
      const [x, y] = roi.polygon[k];
      if (Math.hypot((x - p[0]) * r.width, (y - p[1]) * r.height) < 9) return { roi, k };
    }
  }
  return null;
}

function finishPolygon() {
  if (!draft?.points || draft.points.length < 3) { draft = null; draw(); return; }
  const n = vegRois().length;
  addRoi({ id: nextId(), name: `Area ${n + 1}`, kind: 'vegetation', polygon: draft.points, color: PALETTE[n % PALETTE.length] });
  draft = null;
  renderPanel();
  draw();
}

function bindViewer() {
  const c = ui.canvas;
  c.addEventListener('pointerdown', (e) => {
    const p = norm(e);
    c.setPointerCapture(e.pointerId);
    if (mode === 'paint') {
      strokes.push({ cls: brushClass, radius: brush, points: [p] });
      ui.painting = true;
      draw();
      return;
    }
    if (mode === 'draw') {
      const hit = nearVertex(p);
      if (hit && !draft) { dragVertex = hit; return; }
      if (tool === 'polygon') {
        if (!draft) draft = { points: [] };
        const first = draft.points[0];
        const r = c.getBoundingClientRect();
        if (first && draft.points.length >= 3 && Math.hypot((first[0] - p[0]) * r.width, (first[1] - p[1]) * r.height) < 10) return finishPolygon();
        draft.points.push(p);
        draw();
        return;
      }
    }
    draft = { rect: [p, p] };
    draw();
  });
  c.addEventListener('pointermove', (e) => {
    const p = norm(e);
    if (mode === 'paint') {
      ui.cursor = p;
      if (ui.painting) strokes[strokes.length - 1].points.push(p);
      draw();
      return;
    }
    if (dragVertex) {
      dragVertex.roi.polygon[dragVertex.k] = p;
      dragVertex.roi.version++;
      S.dirty.measure = true;
      draw();
      return;
    }
    if (draft?.rect) { draft.rect[1] = p; draw(); }
    else if (draft?.points) { draft.hover = p; draw(); }
  });
  c.addEventListener('pointerleave', () => { if (mode === 'paint') { ui.cursor = null; draw(); } });
  c.addEventListener('pointerup', () => {
    if (mode === 'paint') { ui.painting = false; renderPanel(); return; }
    if (dragVertex) { dragVertex = null; renderPanel(); return; }
    if (draft?.rect) {
      const [a, b] = draft.rect;
      const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
      draft = null;
      if (x1 - x0 < 0.01 || y1 - y0 < 0.01) { draw(); return; }
      const poly = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      if (mode === 'panel') {
        S.rois = S.rois.filter((r) => r.kind !== 'panel');
        addRoi({ id: 'panel', name: 'Reference panel', kind: 'panel', polygon: poly, color: '#ffffff' });
      } else {
        const n = vegRois().length;
        addRoi({ id: nextId(), name: `Area ${n + 1}`, kind: 'vegetation', polygon: poly, color: PALETTE[n % PALETTE.length] });
      }
      renderPanel();
      draw();
    }
  });
  c.addEventListener('dblclick', () => { if (mode === 'draw' && tool === 'polygon') finishPolygon(); });
}

function onKey(e) {
  if (!ui || S.step !== 2) return;
  if (e.target.matches('input, textarea, select')) return;
  if (e.key === 'Escape') { draft = null; draw(); }
  if (e.key === 'Enter' && draft?.points) finishPolygon();
  if (e.key === 'Backspace' && draft?.points?.length) { draft.points.pop(); draw(); e.preventDefault(); }
}
addEventListener('keydown', onKey);

// ---------------------------------------------------------------------------
async function checkShifts() {
  const fr = frames();
  if (fr.length < 6) return;
  const ref = S.items.find((i) => i.id === S.refId);
  if (!ref) return;
  ui?.setStatus?.('Checking the camera view frame by frame…');
  try {
    const res = await ask('register', { refId: S.refId, ids: fr.map((i) => i.id) });
    const t = new Map(fr.map((i) => [i.id, i.time]));
    S.shifts = smoothShifts(res.shifts.map((s) => ({ ...s, time: t.get(s.id) })).sort((a, b) => a.time - b.time));
    S.views = viewSegments(S.shifts);
    // the worker moves areas by the smoothed shift, not the raw per-frame estimate
    await ask('set-shifts', { shifts: S.shifts.map(({ id, dx, dy }) => ({ id, dx, dy })) });
    S.dirty.measure = true;
  } catch (err) {
    toast(err.message, { error: true });
  }
  renderPanel();
  renderShiftChart();
}

async function train() {
  const fr = frames().filter((i) => i.whole);
  const g = (i) => i.whole.g / (i.whole.r + i.whole.g + i.whole.b);
  const sorted = fr.slice().sort((a, b) => g(b) - g(a));
  // the greener half of the season, spread evenly in time, at most 60 frames
  const pool = sorted.slice(0, Math.max(6, Math.ceil(sorted.length / 2))).sort((a, b) => a.time - b.time);
  const step = Math.max(1, Math.floor(pool.length / 60));
  const ids = pool.filter((_, i) => i % step === 0).slice(0, 60).map((i) => i.id);
  const btn = document.querySelector('#train');
  if (btn) { btn.disabled = true; btn.textContent = 'Training…'; }
  offProgress?.();
  offProgress = on('train-progress', (m) => { if (btn) btn.textContent = `Classifying ${m.done}/${m.total}`; });
  try {
    const res = await ask('train', { refId: S.refId, strokes, frameIds: ids, stability: ui.stability ?? 0.7, k: ui.zones ?? 1, follow: S.follow });
    const labels = new Uint8Array(res.refLabels);
    const freq = new Uint8Array(res.freq);
    trained = {
      ...res,
      labelCanvas: rasterCanvas(labels, res.w, res.h, (v) => {
        const c = CLASS_COLORS[v];
        return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16), 170];
      }),
      freqCanvas: rasterCanvas(freq, res.w, res.h, (v) => [34, 211, 238, Math.round(v * 0.85)]),
    };
    ui.showStable = true;
  } catch (err) {
    toast(err.message, { error: true });
  } finally {
    offProgress?.();
  }
  renderPanel();
  draw();
}

// ---------------------------------------------------------------------------
function renderPanel() {
  const p = ui?.panel;
  if (!p) return;
  const fr = frames();
  const cur = currentFrame();
  const shiftMax = S.shifts ? Math.max(...S.shifts.map((s) => Math.hypot(s.dx, s.dy))) : 0;
  const moved = S.views.length > 1;
  const pr = panelRoi();
  p.innerHTML = `<div class="panel-inner">
    <div><h2>Area of interest</h2><p class="intro">Draw the area to follow, or paint a few examples and let the classifier find the pixels that stay your target all season.</p></div>
    <div class="seg seg-fill" role="group" aria-label="AOI mode" id="mode">
      <button type="button" aria-pressed="${mode === 'draw'}" data-m="draw">Draw</button>
      <button type="button" aria-pressed="${mode === 'paint'}" data-m="paint">Paint</button>
      <button type="button" aria-pressed="${mode === 'panel'}" data-m="panel">Panel</button>
    </div>
    ${mode === 'draw' ? `
      <div class="group"><div class="seg" id="tool"><button type="button" aria-pressed="${tool === 'polygon'}" data-t="polygon">Polygon</button><button type="button" aria-pressed="${tool === 'rect'}" data-t="rect">Rectangle</button></div>
      <p class="hint">${tool === 'polygon' ? 'Click to add corners. Click the first corner, double-click or press Enter to close. Esc cancels.' : 'Drag a box.'} Drag a corner to adjust.</p></div>
      <div class="group"><span class="label">Quick start</span>
        <div class="row2"><button class="btn sm ghost" id="auto">Detect vegetation</button>
        <select class="select" id="auto-k" aria-label="Zones">${[1, 2, 3, 4].map((k) => `<option value="${k}" ${k === 3 ? 'selected' : ''}>${k} zone${k > 1 ? 's' : ''}</option>`).join('')}</select></div>
        <p class="hint">Excess-green threshold plus k-means zones on the reference frame.</p></div>` : ''}
    ${mode === 'paint' ? `
      <div class="group"><span class="label">Brush</span>
        <div class="seg" id="cls">${CLASS_NAMES.map((n, i) => `<button type="button" aria-pressed="${brushClass === i}" data-c="${i}"><span class="dot" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${CLASS_COLORS[i]};margin-right:6px"></span>${n.split(' ')[0]}</button>`).join('')}</div>
        <label class="field"><span class="label">Size <span class="val">${Math.round(brush * 200)}</span></span><input class="range" type="range" id="brush" min="0.006" max="0.06" step="0.002" value="${brush}"></label>
        <p class="hint">Paint the species you study as <b>Target</b> (e.g. wheat, oak), weeds or other trees as <b>Other</b>, and soil, sky, water or the mast as <b>Background</b>. Paint several crowns or patches of each, spread across the frame: the model learns colour and texture, not position.</p>
        <p class="small mono muted">${strokes.length} stroke${strokes.length === 1 ? '' : 's'} ${strokes.length ? '· <button class="link" id="clear-strokes" style="border:0;background:none;cursor:pointer;padding:0">clear</button>' : ''}</p></div>
      <div class="group"><label class="field"><span class="label">Keep pixels that are target in at least <span class="val">${Math.round((ui.stability ?? 0.7) * 100)}%</span> of frames</span><input class="range" type="range" id="stab" min="0.5" max="1" step="0.05" value="${ui.stability ?? 0.7}"></label>
        <label class="field"><span>Split into zones</span><select class="select" id="zones">${[1, 2, 3, 4].map((k) => `<option ${k === (ui.zones ?? 1) ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
        <button class="btn accent" id="train" ${new Set(strokes.map((s) => s.cls)).size < 2 ? 'disabled' : ''}>Train and find stable pixels</button>
        ${trained ? `<div class="note good">${Math.round(trained.stableShare * 100)}% of the frame is target in ≥${Math.round((ui.stability ?? 0.7) * 100)}% of ${trained.frames} frames.</div>
          <div class="seg" id="layer"><button type="button" aria-pressed="${!ui.showStable}" data-l="0">Classes</button><button type="button" aria-pressed="${!!ui.showStable}" data-l="1">Stability</button></div>
          ${trained.zones.map((z, i) => `<button class="btn sm ghost" data-zone="${i}">Add ${trained.zones.length > 1 ? `zone ${i + 1}` : 'stable area'} as AOI · ${Math.round(z.share * 100)}%</button>`).join('')}` : ''}</div>` : ''}
    ${mode === 'panel' ? `
      <div class="group"><p class="hint">Drag a box over the white part of the reference panel. Its colour in every frame is used to divide out changes in light — clouds, sun angle, haze — before the indices are computed.</p>
      ${pr ? `<p class="note good">Panel marked.</p>` : '<p class="note">No panel marked yet.</p>'}
      <label class="check"><input type="checkbox" id="calib" ${S.calibrate ? 'checked' : ''}><span>Add panel-calibrated indices to the results</span></label></div>` : ''}
    <hr>
    <div class="group"><span class="label">Areas</span>
      <div class="roi-list">${S.rois.length ? S.rois.map((r, i) => `<div class="roi-item"><span class="sw" style="background:${r.kind === 'panel' ? '#fff;border:1px solid var(--line-2)' : r.color || PALETTE[i % PALETTE.length]}"></span><input value="${esc(r.name)}" data-rename="${r.id}" aria-label="Area name"><small>${r.kind === 'panel' ? 'panel' : r.polygon ? 'drawn' : 'mask'}</small><button class="icon-btn" data-del="${r.id}" aria-label="Remove ${esc(r.name)}">${ICONS.close}</button></div>`).join('') : '<p class="hint">None yet.</p>'}</div></div>
    <hr>
    <div class="group"><span class="label">Frame <span class="val">${fr.length ? `${fmt.date(cur?.time)}` : ''}</span></span>
      <input class="range" type="range" id="frame" min="0" max="${Math.max(0, fr.length - 1)}" value="${Math.min(frameIdx ?? 0, fr.length - 1)}" aria-label="Frame">
      <div class="row2"><button class="btn sm ghost" id="set-ref" ${cur?.id === S.refId ? 'disabled' : ''}>Use as reference</button><span class="hint" style="align-self:center">${cur?.id === S.refId ? 'This is the reference.' : ''}</span></div></div>
    <div class="group"><span class="label">Camera view</span>
      ${S.shifts ? (moved ? `<p class="note warn">The view moved ${S.views.length - 1} time${S.views.length > 2 ? 's' : ''} (up to ${(shiftMax / (cur?.w || 160) * 100).toFixed(1)}% of the frame width).</p>` : '<p class="note good">The camera held still across the record.</p>')
        : '<p class="hint">Not checked yet.</p>'}
      <label class="check"><input type="checkbox" id="follow" ${S.follow ? 'checked' : ''}><span>Move the areas with the camera when it shifts</span></label>
      <button class="btn sm ghost" id="recheck">${S.shifts ? 'Check again' : 'Check for view shifts'}</button></div>
  </div>
  <div class="panel-foot"><button class="btn accent" id="next" ${vegRois().length ? '' : 'disabled'}>Extract values</button></div>`;

  p.querySelector('#mode').onclick = (e) => { const b = e.target.closest('button'); if (b) { mode = b.dataset.m; draft = null; ui.viewer.className = `viewer ${mode}`; renderPanel(); draw(); } };
  p.querySelector('#tool')?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { tool = b.dataset.t; draft = null; renderPanel(); } });
  p.querySelector('#cls')?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { brushClass = +b.dataset.c; renderPanel(); } });
  p.querySelector('#brush')?.addEventListener('input', (e) => { brush = +e.target.value; e.target.closest('.field').querySelector('.val').textContent = Math.round(brush * 200); });
  p.querySelector('#clear-strokes')?.addEventListener('click', () => { strokes = []; trained = null; renderPanel(); draw(); });
  p.querySelector('#stab')?.addEventListener('input', (e) => { ui.stability = +e.target.value; e.target.closest('.field').querySelector('.val').textContent = `${Math.round(ui.stability * 100)}%`; });
  p.querySelector('#zones')?.addEventListener('change', (e) => { ui.zones = +e.target.value; });
  p.querySelector('#train')?.addEventListener('click', train);
  p.querySelector('#layer')?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { ui.showStable = b.dataset.l === '1'; renderPanel(); draw(); } });
  p.querySelectorAll('[data-zone]').forEach((b) => b.addEventListener('click', () => {
    const z = trained.zones[+b.dataset.zone];
    const n = vegRois().length;
    addRoi({ id: nextId(), name: trained.zones.length > 1 ? `Target zone ${+b.dataset.zone + 1}` : 'Target (stable)', kind: 'vegetation', mask: { rle: z.rle, w: trained.w, h: trained.h }, color: PALETTE[n % PALETTE.length] });
    toast('Added as an area');
    renderPanel(); draw();
  }));
  p.querySelector('#auto')?.addEventListener('click', async () => {
    try {
      const k = +p.querySelector('#auto-k').value;
      const r = await ask('auto-roi', { id: S.refId, k });
      const list = k === 1 ? [{ rle: r.vegetation, share: 1 }] : r.zones;
      list.forEach((z, i) => {
        const n = vegRois().length;
        addRoi({ id: nextId(), name: k === 1 ? 'Vegetation' : `Zone ${i + 1}`, kind: 'vegetation', mask: { rle: z.rle, w: r.w, h: r.h }, color: PALETTE[n % PALETTE.length] });
      });
      renderPanel(); draw();
    } catch (err) { toast(err.message, { error: true }); }
  });
  p.querySelector('#calib')?.addEventListener('change', (e) => { S.calibrate = e.target.checked; });
  p.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    S.rois = S.rois.filter((r) => r.id !== b.dataset.del);
    if (S.roiId === b.dataset.del) S.roiId = vegRois()[0]?.id || null;
    S.dirty.measure = true;
    renderPanel(); draw();
  }));
  p.querySelectorAll('[data-rename]').forEach((inp) => inp.addEventListener('change', () => {
    const r = S.rois.find((x) => x.id === inp.dataset.rename);
    if (r) { r.name = inp.value.trim() || r.name; draw(); }
  }));
  p.querySelector('#frame').addEventListener('input', (e) => {
    frameIdx = +e.target.value;
    const it = currentFrame();
    ui.img.src = thumbUrl(it);
    p.querySelector('#frame').closest('.group').querySelector('.val').textContent = fmt.date(it?.time);
  });
  p.querySelector('#frame').addEventListener('change', () => renderPanel());
  p.querySelector('#set-ref').addEventListener('click', () => { S.refId = currentFrame().id; S.shifts = null; S.views = []; trained = null; checkShifts(); });
  p.querySelector('#follow').addEventListener('change', (e) => { S.follow = e.target.checked; S.dirty.measure = true; draw(); });
  p.querySelector('#recheck').addEventListener('click', checkShifts);
  p.querySelector('#next').onclick = () => setStep(3);
}

function renderShiftChart() {
  const host = ui?.stage.querySelector('#shift-card');
  if (!host) return;
  if (!S.shifts) { host.hidden = true; return; }
  host.hidden = false;
  const w = currentFrame()?.w || 160;
  const ch = new TimeChart(host.querySelector('#shift-chart'), { height: 170, yLabel: 'Shift, % of frame width', yFormat: (v) => v.toFixed(1) });
  ch.update({ series: [
    { id: 'dx', label: 'Horizontal', kind: 'line', points: S.shifts.map((s) => ({ t: s.time, v: (s.dx / w) * 100 })), color: '#116b3d', width: 1.6, primary: true },
    { id: 'dy', label: 'Vertical', kind: 'line', points: S.shifts.map((s) => ({ t: s.time, v: (s.dy / w) * 100 })), color: '#c0701f', width: 1.6 },
  ], yDomain: [-10, 10] });
}

export default {
  id: 'aoi',
  label: 'AOI',
  hint: 'Areas of interest and reference panel',
  available: () => S.source === 'images' && keptItems().length > 0,
  leave() { ui = null; },
  render(p, st) {
    if (!S.refId || !S.items.find((i) => i.id === S.refId && !i.excluded)) {
      const fr = frames();
      S.refId = fr[Math.floor(fr.length * 0.5)]?.id;
    }
    frameIdx = null;
    const cur = currentFrame();
    st.classList.add('dark');
    st.innerHTML = `<div class="stage-inner">
      <div class="viewer ${mode}" id="viewer"><img id="ref-img" alt="Reference frame" src="${cur ? thumbUrl(cur) : ''}"><canvas id="ov" aria-label="Area editor"></canvas></div>
      <div class="legend" style="color:var(--night-ink-2)">${mode === 'paint' ? CLASS_NAMES.map((n, i) => `<span><i style="background:${CLASS_COLORS[i]}"></i>${n}</span>`).join('') : '<span>Areas are stored relative to the frame, so they fit every image size from this camera.</span>'}</div>
      <div class="card" id="shift-card" hidden style="background:var(--surface);color:var(--ink)"><div class="card-head"><h3>Camera view against the reference</h3><span class="small muted">0 = no movement</span></div><div id="shift-chart"></div></div>
    </div>`;
    ui = { panel: p, stage: st, viewer: st.querySelector('#viewer'), img: st.querySelector('#ref-img'), canvas: st.querySelector('#ov'), stability: ui?.stability, zones: ui?.zones };
    ui.img.addEventListener('load', draw);
    new ResizeObserver(draw).observe(ui.img);
    bindViewer();
    renderPanel();
    renderShiftChart();
    if (!S.shifts && frames().length >= 6) checkShifts();
  },
};
