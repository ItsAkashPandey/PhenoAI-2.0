// Hero scene: a crop field that lives through one real season while a tower
// camera watches a patch of it. Plant colour and height follow a measured
// GCC curve, so the scene and the read-out beside it tell the same story.

import * as THREE from 'three';

const SOIL = new THREE.Color('#b9a588');
const SKY = '#e7ebe8';
const STAGES = [
  [0.0, new THREE.Color('#6e5a3f'), 0.12],
  [0.18, new THREE.Color('#8fbf56'), 0.45],
  [0.42, new THREE.Color('#2f8a4a'), 1.0],
  [0.62, new THREE.Color('#2a7442'), 1.0],
  [0.8, new THREE.Color('#c99a3a'), 0.92],
  [1.0, new THREE.Color('#7a6142'), 0.55],
];

function stage(g) {
  for (let i = 1; i < STAGES.length; i++) {
    if (g <= STAGES[i][0]) {
      const [a, ca, ha] = STAGES[i - 1];
      const [b, cb, hb] = STAGES[i];
      const k = (g - a) / (b - a);
      return [ca.clone().lerp(cb, k), ha + (hb - ha) * k];
    }
  }
  return [STAGES[STAGES.length - 1][1].clone(), STAGES[STAGES.length - 1][2]];
}

export function createFieldScene(canvas, { curve, onFrame, reduced = false, start = null, stageAt = null } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(1.75, devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SKY);
  scene.fog = new THREE.Fog(SKY, 20, 44);

  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 120);
  camera.position.set(15, 9.5, 17);
  const target = new THREE.Vector3(-5.2, -0.6, -0.5);

  scene.add(new THREE.HemisphereLight('#f4f7f2', '#6b5a44', 1.5));
  const sun = new THREE.DirectionalLight('#fff4e0', 2.2);
  sun.position.set(-8, 14, 6);
  scene.add(sun);

  // ground
  const ground = new THREE.Mesh(new THREE.CircleGeometry(30, 64), new THREE.MeshStandardMaterial({ color: SOIL, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  // crop rows as instanced blades
  const blade = new THREE.ConeGeometry(0.075, 1, 4, 1, true);
  blade.translate(0, 0.5, 0);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.75, metalness: 0, side: THREE.DoubleSide });
  const rows = 58, perRow = 140;
  const count = rows * perRow;
  const mesh = new THREE.InstancedMesh(blade, mat, count);
  const base = [];
  const dummy = new THREE.Object3D();
  let k = 0;
  for (let r = 0; r < rows; r++) {
    for (let i = 0; i < perRow; i++) {
      const x = -11 + (i / perRow) * 22 + (Math.random() - 0.5) * 0.12;
      const z = -11 + r * 0.38 + (Math.random() - 0.5) * 0.08;
      if (Math.hypot(x, z) > 13.5) continue;
      base.push({ x, z, lean: (Math.random() - 0.5) * 0.35, spin: Math.random() * Math.PI, h: 0.55 + Math.random() * 0.45, lag: Math.hypot(x + 4, z) * 0.004 + Math.random() * 0.015 });
      k++;
    }
  }
  mesh.count = k;
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
  scene.add(mesh);

  // tower, camera head and its field of view
  const steel = new THREE.MeshStandardMaterial({ color: '#c9ccc6', roughness: 0.4, metalness: 0.6 });
  const mastX = 9.8, mastZ = 6.2, mastH = 6.2;
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, mastH, 10), steel);
  mast.position.set(mastX, mastH / 2, mastZ);
  scene.add(mast);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.06, 0.06), steel);
  arm.position.set(mastX - 0.5, mastH - 0.25, mastZ - 0.2);
  scene.add(arm);
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.3, 0.55), new THREE.MeshStandardMaterial({ color: '#f1f2ec', roughness: 0.5 }));
  head.position.set(mastX - 1, mastH - 0.35, mastZ - 0.25);
  head.lookAt(1.5, 0, -1);
  scene.add(head);
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.04), new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.25 }));
  panel.position.set(mastX - 0.25, 1.5, mastZ - 0.35);
  panel.lookAt(head.position);
  scene.add(panel);

  const roi = [[-2, -5], [6, -5.8], [6.8, 2], [-2.4, 2.8]];
  const lens = head.position.clone();
  const fov = new THREE.BufferGeometry();
  const pts = [];
  for (const [x, z] of roi) pts.push(lens.x, lens.y, lens.z, x, 0.05, z);
  fov.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const fovLines = new THREE.LineSegments(fov, new THREE.LineBasicMaterial({ color: '#0f6b3a', transparent: true, opacity: 0.45 }));
  scene.add(fovLines);
  const roiGeo = new THREE.BufferGeometry().setFromPoints(roi.map(([x, z]) => new THREE.Vector3(x, 1.25, z)));
  const roiLine = new THREE.LineLoop(roiGeo, new THREE.LineBasicMaterial({ color: '#0f6b3a', transparent: true, opacity: 0.9 }));
  scene.add(roiLine);
  const shape = new THREE.Shape(roi.map(([x, z]) => new THREE.Vector2(x, -z)));
  const roiFill = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: '#16a34a', transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide }));
  roiFill.rotation.x = -Math.PI / 2;
  roiFill.position.y = 1.24;
  scene.add(roiFill);

  // the season curve drives everything: g in 0..1 is position along the season
  const n = curve.length;
  const sample = (p) => {
    const f = ((p % 1) + 1) % 1 * (n - 1);
    const i = Math.floor(f);
    return curve[i] + (curve[Math.min(n - 1, i + 1)] - curve[i]) * (f - i);
  };
  let peakIdx = 0;
  for (let i = 0; i < n; i++) if (curve[i] > curve[peakIdx]) peakIdx = i;
  const lo = Math.min(...curve), hi = Math.max(...curve);
  const phaseOf = stageAt ? (p) => stageAt(((p % 1) + 1) % 1) : (p) => {
    // map the curve to the stage ramp: rising half -> 0..0.5, falling half -> 0.5..1
    const v = (sample(p) - lo) / (hi - lo);
    const atPeak = (((p % 1) + 1) % 1) * (n - 1) <= peakIdx;
    return atPeak ? v * 0.5 : 1 - v * 0.5;
  };

  const color = new THREE.Color();
  function paint(p) {
    for (let i = 0; i < base.length; i++) {
      const b = base[i];
      const g = phaseOf(p - b.lag);
      const [c, h] = stage(g);
      color.copy(c).offsetHSL(0, 0, (b.h - 0.75) * 0.08);
      mesh.instanceColor.setXYZ(i, color.r, color.g, color.b);
      dummy.position.set(b.x, 0, b.z);
      dummy.rotation.set(b.lean * (0.3 + h), b.spin, b.lean * 0.5);
      dummy.scale.set(1 + h * 0.6, Math.max(0.06, h * b.h * 1.25), 1 + h * 0.6);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
  }

  const pointer = { x: 0, y: 0, sx: 0, sy: 0 };
  const onMove = (e) => {
    const r = canvas.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width - 0.5) * 2;
    pointer.y = ((e.clientY - r.top) / r.height - 0.5) * 2;
  };
  addEventListener('pointermove', onMove, { passive: true });

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const narrow = w / h < 0.9;
    camera.fov = narrow ? 50 : 36;
    // on a phone the copy sits below the field, so frame the field in the middle
    target.set(narrow ? 1 : -5.2, narrow ? -3.2 : -0.6, narrow ? 0 : -0.5);
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  let running = false;
  let raf = 0;
  let last = performance.now();
  let p = start ?? (peakIdx / (n - 1)) - 0.22;
  const yearSeconds = 26;
  let holdUntil = 0; // a drag pauses the clock for a few seconds

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!reduced && now > holdUntil) p += dt / yearSeconds;
    pointer.sx += (pointer.x - pointer.sx) * 0.04;
    pointer.sy += (pointer.y - pointer.sy) * 0.04;
    const ang = 0.5 + pointer.sx * 0.1 + (reduced ? 0 : Math.sin(now / 9000) * 0.04);
    camera.position.set(target.x + Math.sin(ang) * 27, 11.5 - pointer.sy * 1.1, target.z + Math.cos(ang) * 27);
    camera.lookAt(target);
    paint(p);
    roiLine.material.opacity = 0.8;
    renderer.render(scene, camera);
    onFrame?.(((p % 1) + 1) % 1, sample(p));
    if (running) raf = requestAnimationFrame(frame);
  }

  const api = {
    setProgress(q, hold = 4000) { p = q; holdUntil = performance.now() + hold; if (!running) frame(performance.now()); },
    start() { if (running || reduced) { if (reduced) frame(performance.now()); return; } running = true; last = performance.now(); raf = requestAnimationFrame(frame); },
    stop() { running = false; cancelAnimationFrame(raf); },
    dispose() {
      api.stop(); ro.disconnect(); removeEventListener('pointermove', onMove);
      renderer.dispose(); blade.dispose(); mat.dispose();
    },
  };
  if (reduced) { p = peakIdx / (n - 1) - 0.02; frame(performance.now()); }
  return api;
}
