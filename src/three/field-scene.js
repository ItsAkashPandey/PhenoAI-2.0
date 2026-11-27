// One year at a rice–wheat field. A tower camera watches a patch of it while the crop
// lives through the season: flooded paddy and rice in the monsoon, wheat through the
// winter, heads that turn gold, stubble after harvest. Plant colour and height follow
// the fitted GCC curve, so the scene and the read-out beside it tell the same story.

import * as THREE from 'three';

const SOIL_DRY = new THREE.Color('#b8a283');
const SOIL_WET = new THREE.Color('#7f6b52');
const HORIZON = new THREE.Color('#e9ece7');
const ZENITH = new THREE.Color('#c9d6dc');
const STAGES = [
  [0.0, new THREE.Color('#7c8f4a'), 0.1],
  [0.12, new THREE.Color('#8cc152'), 0.32],
  [0.3, new THREE.Color('#3f9a4c'), 0.78],
  [0.45, new THREE.Color('#2b7d43'), 1.0],
  [0.62, new THREE.Color('#5e8d3c'), 1.0],
  [0.78, new THREE.Color('#c2a248'), 0.96],
  [0.9, new THREE.Color('#d0b46a'), 0.9],
  [1.0, new THREE.Color('#9c8259'), 0.16],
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

/** Three curved, tapering leaves around one stem; y runs 0..1. */
function tuftGeometry() {
  const pos = [], idx = [], shade = [];
  const segs = 5;
  for (let l = 0; l < 3; l++) {
    const a = (l / 3) * Math.PI * 2 + 0.3;
    const dir = [Math.cos(a), Math.sin(a)];
    const bend = 0.22 + l * 0.06;
    const start = pos.length / 3;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const w = 0.06 * (1 - t) + 0.004;
      const out = bend * t * t;
      const cx = dir[0] * out, cz = dir[1] * out;
      const y = t * (1 - 0.15 * l);
      pos.push(cx - dir[1] * w, y, cz + dir[0] * w, cx + dir[1] * w, y, cz - dir[0] * w);
      shade.push(t, t);
    }
    for (let s = 0; s < segs; s++) {
      const i = start + s * 2;
      idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('shade', new THREE.Float32BufferAttribute(shade, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Wind sway in the vertex shader: tips move most, neighbours move together. */
function swayMaterial(opts, uniforms, extraShade = true) {
  const m = new THREE.MeshStandardMaterial(opts);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uniforms.uTime;
    sh.uniforms.uWind = uniforms.uWind;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float uTime;\nuniform float uWind;\n${extraShade ? 'attribute float shade;\nvarying float vShade;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 ip = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        float hh = clamp(position.y, 0.0, 1.2);
        float gust = sin(uTime * 0.9 + ip.x * 0.18 - ip.z * 0.12) * 0.5 + 0.5;
        float w = (sin(uTime * 1.9 + ip.x * 0.7 + ip.z * 0.5) * 0.6 + sin(uTime * 3.1 + ip.z * 1.3) * 0.25) * (0.4 + gust);
        transformed.x += w * hh * hh * uWind;
        transformed.z += w * 0.5 * hh * hh * uWind;
        ${extraShade ? 'vShade = shade;' : ''}`);
    if (extraShade) {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vShade;')
        .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= mix(0.5, 1.08, vShade);');
    }
  };
  return m;
}

export function createFieldScene(canvas, { curve, onFrame, reduced = false, start = null, stageAt = null, cropAt = null } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(1.75, devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(HORIZON, 26, 70);
  const uniforms = { uTime: { value: 0 }, uWind: { value: reduced ? 0 : 0.11 } };

  // sky dome: pale at the horizon, a little bluer overhead
  const skyGeo = new THREE.SphereGeometry(90, 24, 12);
  const skyCol = [];
  const sp = skyGeo.attributes.position;
  for (let i = 0; i < sp.count; i++) { const k = Math.max(0, sp.getY(i) / 90); const c = HORIZON.clone().lerp(ZENITH, Math.pow(k, 0.7)); skyCol.push(c.r, c.g, c.b); }
  skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(skyCol, 3));
  scene.add(new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false })));

  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 200);
  const target = new THREE.Vector3(-3.5, -0.4, -0.5);

  const hemi = new THREE.HemisphereLight('#f6f8f3', '#6b5a44', 1.35);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff1d8', 2.4);
  sun.position.set(-10, 16, 8);
  scene.add(sun);

  // ground: the field, its bunds and the land around it
  const W = 24, D = 22;
  const land = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), new THREE.MeshStandardMaterial({ color: '#a7a079', roughness: 1 }));
  land.rotation.x = -Math.PI / 2;
  land.position.y = -0.02;
  scene.add(land);
  const soilMat = new THREE.MeshStandardMaterial({ color: SOIL_DRY.clone(), roughness: 1 });
  const soil = new THREE.Mesh(new THREE.PlaneGeometry(W, D), soilMat);
  soil.rotation.x = -Math.PI / 2;
  scene.add(soil);
  const waterMat = new THREE.MeshStandardMaterial({ color: '#8fa3a3', roughness: 0.08, metalness: 0.35, transparent: true, opacity: 0 });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.4, D - 0.4), waterMat);
  water.rotation.x = -Math.PI / 2;
  water.position.y = 0.05;
  scene.add(water);
  const bundMat = new THREE.MeshStandardMaterial({ color: '#9b8a6b', roughness: 1 });
  for (const [w, d, x, z] of [[W + 0.6, 0.35, 0, -D / 2], [W + 0.6, 0.35, 0, D / 2], [0.35, D, -W / 2, 0], [0.35, D, W / 2, 0], [0.25, D, 0, 0]]) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, 0.22, d), bundMat);
    b.position.set(x, 0.11, z);
    scene.add(b);
  }
  const road = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 60), new THREE.MeshStandardMaterial({ color: '#c8bba0', roughness: 1 }));
  road.rotation.x = -Math.PI / 2;
  road.position.set(W / 2 + 2.4, 0.01, 0);
  scene.add(road);

  // a tree line along the far edge, as in the camera's view
  const crown = new THREE.IcosahedronGeometry(1, 1);
  const trees = new THREE.InstancedMesh(crown, new THREE.MeshStandardMaterial({ color: '#3d5a3a', roughness: 0.95, flatShading: true }), 70);
  const tDummy = new THREE.Object3D();
  const tCol = new THREE.Color();
  for (let i = 0; i < 70; i++) {
    const x = -46 + i * 1.35 + Math.sin(i * 7.1) * 0.8, z = -D / 2 - 16 - Math.abs(Math.sin(i * 3.7)) * 6;
    const s = 1.1 + Math.abs(Math.sin(i * 1.9)) * 1.3;
    tDummy.position.set(x, s * 0.9, z);
    tDummy.scale.set(s, s * (1.1 + Math.abs(Math.sin(i)) * 0.5), s);
    tDummy.rotation.y = i;
    tDummy.updateMatrix();
    trees.setMatrixAt(i, tDummy.matrix);
    trees.setColorAt(i, tCol.set('#3d5a3a').offsetHSL(0, 0, Math.sin(i * 2.3) * 0.05));
  }
  scene.add(trees);

  // the crop: leaf tufts in rows, plus heads that appear after the peak
  const tuft = tuftGeometry();
  const leafMat = swayMaterial({ roughness: 0.7, metalness: 0, side: THREE.DoubleSide }, uniforms);
  const rows = 46, perRow = 120;
  const max = rows * perRow;
  const mesh = new THREE.InstancedMesh(tuft, leafMat, max);
  const head = new THREE.CapsuleGeometry(0.035, 0.16, 2, 6);
  head.translate(0, 0.08, 0);
  const headMat = swayMaterial({ roughness: 0.6, metalness: 0 }, uniforms, false);
  const heads = new THREE.InstancedMesh(head, headMat, max);
  const base = [];
  const dummy = new THREE.Object3D();
  for (let r = 0; r < rows; r++) {
    for (let i = 0; i < perRow; i++) {
      const x = -W / 2 + 0.4 + (i / perRow) * (W - 0.8) + (Math.random() - 0.5) * 0.1;
      const z = -D / 2 + 0.4 + (r / rows) * (D - 0.8) + (Math.random() - 0.5) * 0.06;
      if (Math.abs(x) < 0.3) continue;
      base.push({ x, z, lean: (Math.random() - 0.5) * 0.25, spin: Math.random() * Math.PI * 2, h: 0.75 + Math.random() * 0.4, lag: (x + W / 2) * 0.0012 + Math.random() * 0.012 });
    }
  }
  mesh.count = base.length;
  heads.count = base.length;
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
  heads.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
  scene.add(mesh, heads);

  // tower, camera head, white panel and the camera's field of view
  const steel = new THREE.MeshStandardMaterial({ color: '#c9ccc6', roughness: 0.4, metalness: 0.6 });
  const mastX = 9.6, mastZ = 7.6, mastH = 6.4;
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, mastH, 10), steel);
  mast.position.set(mastX, mastH / 2, mastZ);
  scene.add(mast);
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2;
    const guy = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 7.6, 4), steel);
    guy.position.set(mastX + Math.cos(a) * 1.6, mastH * 0.45, mastZ + Math.sin(a) * 1.6);
    guy.lookAt(mastX, mastH, mastZ);
    guy.rotateX(Math.PI / 2);
    scene.add(guy);
  }
  const arm = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.06, 0.06), steel);
  arm.position.set(mastX - 0.5, mastH - 0.25, mastZ - 0.2);
  scene.add(arm);
  const cam = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.3, 0.55), new THREE.MeshStandardMaterial({ color: '#f1f2ec', roughness: 0.5 }));
  cam.position.set(mastX - 1, mastH - 0.35, mastZ - 0.25);
  cam.lookAt(1.5, 0, -1);
  scene.add(cam);
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 0.3), new THREE.MeshStandardMaterial({ color: '#dfe2dc', roughness: 0.6 }));
  box.position.set(mastX, 1.3, mastZ + 0.2);
  scene.add(box);
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.04), new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.3 }));
  panel.position.set(mastX - 0.8, 1.6, mastZ - 0.9);
  panel.lookAt(cam.position);
  scene.add(panel);

  const roi = [[-3, -6], [6, -6.6], [7, 2.4], [-3.4, 3]];
  const lens = cam.position.clone();
  const fovFaces = new THREE.BufferGeometry();
  const fp = [];
  for (let i = 0; i < roi.length; i++) {
    const [ax, az] = roi[i], [bx, bz] = roi[(i + 1) % roi.length];
    fp.push(lens.x, lens.y, lens.z, ax, 1, az, bx, 1, bz);
  }
  fovFaces.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3));
  const fov = new THREE.Mesh(fovFaces, new THREE.MeshBasicMaterial({ color: '#0f6b3a', transparent: true, opacity: 0.05, side: THREE.DoubleSide, depthWrite: false }));
  scene.add(fov);
  const rayGeo = new THREE.BufferGeometry();
  const rp = [];
  for (const [x, z] of roi) rp.push(lens.x, lens.y, lens.z, x, 1, z);
  rayGeo.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3));
  const rays = new THREE.LineSegments(rayGeo, new THREE.LineBasicMaterial({ color: '#0f6b3a', transparent: true, opacity: 0.5 }));
  scene.add(rays);
  const roiLine = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(roi.map(([x, z]) => new THREE.Vector3(x, 1, z))), new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95 }));
  scene.add(roiLine);
  const roiFill = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(roi.map(([x, z]) => new THREE.Vector2(x, -z)))), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide }));
  roiFill.rotation.x = -Math.PI / 2;
  scene.add(roiFill);
  const setRoiHeight = (y) => {
    roiLine.position.y = y - 1;
    roiFill.position.y = y + 0.01;
    const a = rayGeo.attributes.position, f = fovFaces.attributes.position;
    for (let i = 0; i < roi.length; i++) a.setY(i * 2 + 1, y);
    for (let i = 0; i < roi.length; i++) { f.setY(i * 3 + 1, y); f.setY(i * 3 + 2, y); }
    a.needsUpdate = true; f.needsUpdate = true;
  };

  // the season curve drives everything: p in 0..1 is position along the year
  const n = curve.length;
  const sample = (p) => {
    const f = ((p % 1) + 1) % 1 * (n - 1);
    const i = Math.floor(f);
    return curve[i] + (curve[Math.min(n - 1, i + 1)] - curve[i]) * (f - i);
  };
  let peakIdx = 0;
  for (let i = 0; i < n; i++) if (curve[i] > curve[peakIdx]) peakIdx = i;
  const lo = Math.min(...curve), hi = Math.max(...curve);
  const wrap = (p) => ((p % 1) + 1) % 1;
  const phaseOf = stageAt ? (p) => stageAt(wrap(p)) : (p) => {
    const v = (sample(p) - lo) / (hi - lo);
    return wrap(p) * (n - 1) <= peakIdx ? v * 0.5 : 1 - v * 0.5;
  };
  const crop = (p) => (cropAt ? cropAt(wrap(p)) : 'wheat');

  const color = new THREE.Color();
  const headColor = new THREE.Color();
  const GREEN_HEAD = new THREE.Color('#6f9a3e'), GOLD = new THREE.Color('#d7b35a'), RICE_GOLD = new THREE.Color('#c9a347');
  function paint(p) {
    const kind = crop(p);
    const g0 = phaseOf(p);
    let mean = 0;
    for (let i = 0; i < base.length; i++) {
      const b = base[i];
      const g = phaseOf(p - b.lag);
      const [c, h] = stage(g);
      color.copy(c).offsetHSL(0, 0, (b.h - 0.95) * 0.1);
      mesh.instanceColor.setXYZ(i, color.r, color.g, color.b);
      const height = Math.max(0.04, h * b.h * (kind === 'rice' ? 1.05 : 1.2));
      mean += height;
      dummy.position.set(b.x, 0, b.z);
      dummy.rotation.set(b.lean * (0.4 + h), b.spin, b.lean * 0.5);
      dummy.scale.set(0.8 + h * 0.9, height, 0.8 + h * 0.9);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      // heads emerge after the peak and ripen to gold; rice panicles droop
      const show = g > 0.42 && g < 0.97 ? Math.min(1, (g - 0.42) / 0.08) : 0;
      const ripe = Math.max(0, Math.min(1, (g - 0.55) / 0.3));
      headColor.copy(GREEN_HEAD).lerp(kind === 'rice' ? RICE_GOLD : GOLD, ripe);
      heads.instanceColor.setXYZ(i, headColor.r, headColor.g, headColor.b);
      dummy.position.set(b.x, height * 0.98, b.z);
      dummy.rotation.set(kind === 'rice' ? 0.9 + ripe * 0.5 : b.lean * 0.6, b.spin, kind === 'rice' ? 0.4 : 0);
      dummy.scale.setScalar(show * (kind === 'rice' ? 1.1 : 1));
      dummy.updateMatrix();
      heads.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    heads.instanceColor.needsUpdate = true;
    // a flooded paddy early in the rice season, wet soil after it drains, dry soil in winter
    const flood = kind === 'rice' ? Math.max(0, 1 - g0 / 0.5) : 0;
    waterMat.opacity = 0.82 * flood;
    water.visible = flood > 0.01;
    soilMat.color.copy(SOIL_DRY).lerp(SOIL_WET, kind === 'rice' ? 0.6 + 0.4 * flood : 0.15);
    setRoiHeight(Math.max(0.12, (mean / base.length) * 0.95 + 0.04));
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
    camera.fov = narrow ? 52 : 34;
    target.set(narrow ? 1 : -3.5, narrow ? -3 : -0.4, narrow ? 0 : -0.5);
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
    uniforms.uTime.value = now / 1000;
    pointer.sx += (pointer.x - pointer.sx) * 0.04;
    pointer.sy += (pointer.y - pointer.sy) * 0.04;
    const ang = 0.55 + pointer.sx * 0.1 + (reduced ? 0 : Math.sin(now / 9000) * 0.04);
    camera.position.set(target.x + Math.sin(ang) * 28, 11 - pointer.sy * 1.1, target.z + Math.cos(ang) * 28);
    camera.lookAt(target);
    paint(p);
    renderer.render(scene, camera);
    onFrame?.(wrap(p), sample(p));
    if (running) raf = requestAnimationFrame(frame);
  }

  const api = {
    setProgress(q, hold = 4000) { p = q; holdUntil = performance.now() + hold; if (!running) frame(performance.now()); },
    start() { if (running || reduced) { if (reduced) frame(performance.now()); return; } running = true; last = performance.now(); raf = requestAnimationFrame(frame); },
    stop() { running = false; cancelAnimationFrame(raf); },
    dispose() {
      api.stop(); ro.disconnect(); removeEventListener('pointermove', onMove);
      renderer.dispose(); tuft.dispose(); head.dispose(); leafMat.dispose(); headMat.dispose();
    },
  };
  if (reduced) { p = peakIdx / (n - 1) - 0.02; frame(performance.now()); }
  return api;
}
