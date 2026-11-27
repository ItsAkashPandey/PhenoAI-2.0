// Clay-style 3D icons for the data sources, lit from the top left with a soft contact shadow.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const SIZE = 288;
const C = {
  green: '#2f9e5b', leaf: '#7cc47f', deep: '#1f6b42', paper: '#f3f5f2', grey: '#c9d1cc', ink: '#2a322e',
  amber: '#f2a93b', sky: '#6cb6e8', blue: '#3d7fd0', white: '#ffffff', soil: '#b79a73',
};
const clay = (color, o = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.5, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.45, ...o });

function stage() {
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight('#ffffff', '#cfd8d2', 1.35));
  const key = new THREE.DirectionalLight('#fff6ea', 2.6);
  key.position.set(-3, 6, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.radius = 8;
  key.shadow.camera.left = -3; key.shadow.camera.right = 3; key.shadow.camera.top = 3; key.shadow.camera.bottom = -3;
  scene.add(key);
  const rim = new THREE.DirectionalLight('#dff0ff', 0.9);
  rim.position.set(4, 2, -3);
  scene.add(rim);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.ShadowMaterial({ opacity: 0.16 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  return scene;
}

const add = (scene, geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale = 1) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(...pos); m.rotation.set(...rot);
  if (typeof scale === 'number') m.scale.setScalar(scale); else m.scale.set(...scale);
  m.castShadow = true; m.receiveShadow = true;
  scene.add(m);
  return m;
};

const ICONS = {
  weather(s) {
    const cloud = mergeGeometries([
      new THREE.SphereGeometry(0.55, 48, 32).translate(0, 0, 0),
      new THREE.SphereGeometry(0.42, 48, 32).translate(-0.55, -0.1, 0.05),
      new THREE.SphereGeometry(0.38, 48, 32).translate(0.55, -0.12, 0.02),
      new THREE.SphereGeometry(0.34, 48, 32).translate(0.2, 0.25, 0.15),
    ]);
    add(s, new THREE.SphereGeometry(0.42, 48, 32), clay(C.amber, { emissive: '#b86a10', emissiveIntensity: 0.15 }), [0.55, 1.75, -0.5]);
    add(s, cloud, clay(C.white), [0, 1.35, 0]);
    for (const [x, z] of [[-0.45, 0.2], [0.05, 0.35], [0.5, 0.15]]) {
      const drop = mergeGeometries([new THREE.SphereGeometry(0.11, 32, 24), new THREE.ConeGeometry(0.105, 0.22, 32).translate(0, 0.14, 0)]);
      add(s, drop, clay(C.sky), [x, 0.55, z]);
    }
  },
  sun(s) {
    add(s, new THREE.SphereGeometry(0.62, 64, 48), clay(C.amber, { emissive: '#c2700f', emissiveIntensity: 0.18 }), [0, 1.05, 0]);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      add(s, new RoundedBoxGeometry(0.16, 0.36, 0.16, 4, 0.07), clay('#f7c76a'), [Math.cos(a) * 1.0, 1.05 + Math.sin(a) * 1.0, 0], [0, 0, a - Math.PI / 2]);
    }
    const leaf = new THREE.Shape();
    leaf.moveTo(0, 0); leaf.quadraticCurveTo(0.35, 0.25, 0, 0.75); leaf.quadraticCurveTo(-0.35, 0.25, 0, 0);
    add(s, new THREE.ExtrudeGeometry(leaf, { depth: 0.08, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 4 }), clay(C.green), [0.35, 0.05, 0.7], [-0.4, 0.4, -0.5]);
  },
  satellite(s) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new RoundedBoxGeometry(0.6, 0.75, 0.6, 6, 0.1), clay(C.grey));
    const gold = new THREE.Mesh(new RoundedBoxGeometry(0.62, 0.2, 0.62, 4, 0.05), clay(C.amber));
    gold.position.y = -0.2;
    const panelMat = clay(C.blue, { roughness: 0.3, clearcoat: 0.8 });
    const p1 = new THREE.Mesh(new RoundedBoxGeometry(1.05, 0.05, 0.5, 4, 0.02), panelMat); p1.position.x = -0.95;
    const p2 = p1.clone(); p2.position.x = 0.95;
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.0, 16), clay(C.ink)); arm.rotation.z = Math.PI / 2;
    const dish = new THREE.Mesh(new THREE.SphereGeometry(0.28, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2.6), clay(C.white, { side: THREE.DoubleSide }));
    dish.position.y = -0.48; dish.rotation.x = Math.PI;
    for (const m of [body, gold, p1, p2, arm, dish]) { m.castShadow = true; g.add(m); }
    g.position.set(0, 1.3, 0); g.rotation.set(0.25, 0.5, -0.35);
    s.add(g);
  },
  camera(s) {
    add(s, new THREE.CylinderGeometry(0.07, 0.09, 1.0, 24), clay(C.grey), [0, 0.5, 0]);
    add(s, new RoundedBoxGeometry(1.0, 0.62, 0.7, 6, 0.12), clay(C.paper), [0, 1.25, 0]);
    add(s, new RoundedBoxGeometry(1.08, 0.08, 0.86, 4, 0.03), clay(C.green), [0, 1.6, 0.06]);
    add(s, new THREE.CylinderGeometry(0.22, 0.24, 0.24, 48), clay(C.ink), [0.05, 1.25, 0.45], [Math.PI / 2, 0, 0]);
    add(s, new THREE.SphereGeometry(0.16, 48, 32), new THREE.MeshPhysicalMaterial({ color: '#1d4f73', roughness: 0.05, clearcoat: 1, metalness: 0.2 }), [0.05, 1.25, 0.55], [0, 0, 0], [1, 1, 0.45]);
    add(s, new THREE.SphereGeometry(0.05, 16, 12), clay('#f43f5e', { emissive: '#f43f5e', emissiveIntensity: 0.4 }), [-0.36, 1.42, 0.36]);
  },
  tower(s) {
    const steel = clay(C.grey);
    const legs = [[-0.45, -0.35], [0.45, -0.35], [0, 0.45]];
    for (const [x, z] of legs) {
      const m = add(s, new THREE.CylinderGeometry(0.035, 0.05, 2.1, 16), steel, [x * 0.55, 1.0, z * 0.55]);
      m.lookAt(new THREE.Vector3(0, 3.5, 0)); m.rotateX(Math.PI / 2);
    }
    for (const y of [0.45, 0.95, 1.45]) {
      const r = 0.5 - y * 0.18;
      add(s, new THREE.TorusGeometry(r, 0.025, 12, 48), steel, [0, y, 0], [Math.PI / 2, 0, 0]);
    }
    add(s, new THREE.CylinderGeometry(0.025, 0.025, 1.3, 12), clay(C.ink), [0.1, 2.05, 0], [0, 0, Math.PI / 2]);
    add(s, new RoundedBoxGeometry(0.28, 0.2, 0.2, 4, 0.05), clay(C.amber), [0.62, 2.05, 0]);
    add(s, new THREE.CylinderGeometry(0.06, 0.06, 0.32, 24), clay(C.white), [-0.45, 2.12, 0]);
    add(s, new THREE.SphereGeometry(0.09, 24, 16), clay(C.green), [0.1, 2.25, 0]);
  },
  stack(s) {
    const cols = [C.grey, C.paper, C.paper];
    for (let i = 0; i < 3; i++) add(s, new RoundedBoxGeometry(1.5, 0.1, 1.1, 4, 0.04), clay(cols[i]), [i * 0.12 - 0.12, 0.2 + i * 0.32, -i * 0.1 + 0.1], [0, 0.35, 0]);
    // the top frame shows a field and its green curve
    add(s, new RoundedBoxGeometry(1.3, 0.03, 0.9, 4, 0.01), clay(C.leaf), [0.12, 0.92, -0.1], [0, 0.35, 0]);
    const pts = Array.from({ length: 40 }, (_, i) => { const t = i / 39; const v = 1 / (1 + Math.exp(-14 * (t - 0.3))) - 1 / (1 + Math.exp(-14 * (t - 0.75))); return new THREE.Vector3(-0.55 + t * 1.1, 0.95 + v * 0.35, 0.15); });
    const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 80, 0.035, 12);
    const m = add(s, tube, clay(C.deep), [0, 0, 0]);
    m.rotation.y = 0.35; m.position.set(0.12, 0, -0.1);
  },
};

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(SIZE, SIZE);
renderer.setPixelRatio(1);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.VSMShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
const VIEW = new THREE.Vector3(3.4, 3.0, 4.6).normalize();

/** Sit the object on the ground, centre it, and pull the camera back until it fills the frame. */
function frame(scene) {
  const objs = scene.children.filter((o) => o.isMesh ? !(o.material instanceof THREE.ShadowMaterial) : o.isGroup);
  const box = new THREE.Box3();
  objs.forEach((o) => box.expandByObject(o));
  const c = box.getCenter(new THREE.Vector3());
  objs.forEach((o) => { o.position.x -= c.x; o.position.z -= c.z; o.position.y -= box.min.y - 0.02; });
  const b2 = new THREE.Box3();
  objs.forEach((o) => b2.expandByObject(o));
  const sphere = b2.getBoundingSphere(new THREE.Sphere());
  const dist = (sphere.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.02;
  camera.position.copy(sphere.center).addScaledVector(VIEW, dist);
  camera.lookAt(sphere.center.x, sphere.center.y - sphere.radius * 0.06, sphere.center.z);
}

const status = document.querySelector('#status');
for (const [name, build] of Object.entries(ICONS)) {
  const scene = stage();
  build(scene);
  frame(scene);
  renderer.render(scene, camera);
  const blob = await new Promise((r) => renderer.domElement.toBlob(r, 'image/png'));
  await fetch(`/__save?name=${name}.png`, { method: 'POST', body: blob });
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  c.getContext('2d').drawImage(renderer.domElement, 0, 0);
  document.body.append(c);
}
status.textContent = `Done: ${Object.keys(ICONS).join(', ')}`;
