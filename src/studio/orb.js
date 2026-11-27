// The "thinking" orb shown while the Studio works: a lit sphere with three
// coloured light lobes orbiting inside it. Pauses when hidden or removed.

const LOBES = [
  { c: [22, 163, 74], r: 0.62, speed: 0.9, phase: 0 },
  { c: [163, 230, 53], r: 0.5, speed: -1.25, phase: 2.1 },
  { c: [45, 212, 191], r: 0.55, speed: 0.7, phase: 4.2 },
];

export function mountOrb(canvas, { size = 56 } = {}) {
  const dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = canvas.height = size * dpr;
  canvas.style.width = canvas.style.height = `${size}px`;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const R = size / 2 - 1;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let raf = 0;
  let t0 = performance.now();
  let alive = true;

  const frame = (now) => {
    if (!alive) return;
    if (!canvas.isConnected) { alive = false; return; }
    const t = (now - t0) / 1000;
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, R, 0, Math.PI * 2);
    ctx.clip();
    const base = ctx.createRadialGradient(size * 0.4, size * 0.35, 0, size / 2, size / 2, R);
    base.addColorStop(0, '#1d3a2a');
    base.addColorStop(1, '#07110b');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, size, size);
    ctx.globalCompositeOperation = 'lighter';
    for (const l of LOBES) {
      const a = l.phase + t * l.speed;
      const breathe = 1 + 0.12 * Math.sin(t * 1.7 + l.phase);
      const x = size / 2 + Math.cos(a) * R * 0.38;
      const y = size / 2 + Math.sin(a * 1.3) * R * 0.32;
      const g = ctx.createRadialGradient(x, y, 0, x, y, R * l.r * breathe);
      g.addColorStop(0, `rgba(${l.c.join(',')},0.95)`);
      g.addColorStop(1, `rgba(${l.c.join(',')},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }
    ctx.globalCompositeOperation = 'source-over';
    // light from the top left, a rim at the bottom right
    const spec = ctx.createRadialGradient(size * 0.32, size * 0.26, 0, size * 0.32, size * 0.26, R * 0.7);
    spec.addColorStop(0, 'rgba(255,255,255,0.55)');
    spec.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = spec;
    ctx.fillRect(0, 0, size, size);
    const shade = ctx.createRadialGradient(size * 0.4, size * 0.38, R * 0.55, size / 2, size / 2, R);
    shade.addColorStop(0, 'rgba(0,0,0,0)');
    shade.addColorStop(1, 'rgba(0,0,0,0.42)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, size, size);
    ctx.restore();
    if (!still) raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return { stop() { alive = false; cancelAnimationFrame(raf); } };
}

/** Markup for a working state: orb, what is happening, and a real count. */
export function busyHTML(label, detail = '') {
  return `<div class="busy" role="status" aria-live="polite"><canvas class="orb" aria-hidden="true"></canvas>
    <div><p class="busy-label">${label}</p><p class="busy-detail mono">${detail}</p><div class="busy-bar"><i></i></div></div></div>`;
}

export function startOrbs(root, size) {
  root.querySelectorAll('canvas.orb:not([data-on])').forEach((c) => { c.dataset.on = '1'; mountOrb(c, { size: size || +c.dataset.size || 56 }); });
}

export function setBusy(root, { label, detail, progress }) {
  const b = root.querySelector('.busy');
  if (!b) return;
  if (label != null) b.querySelector('.busy-label').textContent = label;
  if (detail != null) b.querySelector('.busy-detail').textContent = detail;
  if (progress != null) b.querySelector('.busy-bar i').style.transform = `scaleX(${Math.max(0, Math.min(1, progress))})`;
}
