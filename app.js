import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';

const params = new URLSearchParams(location.search);
const num = (k, d) => (params.has(k) && Number.isFinite(+params.get(k)) ? +params.get(k) : d);
const PLAY_SECONDS = 4.5;
const INSIDE_COLOR = 0xd8d1c4;

// ---------- scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xe8e6e1);
scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b2a8, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(-3, 8, 5);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 20 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.01;
sun.shadow.radius = 4;
scene.add(sun);

const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ opacity: 0.16 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.01, 100);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI / 2 - 0.02;

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------- box model ----------
// Each panel lives in its pivot's frame: the pivot sits on the hinge (midpoint of the parent's
// edge), the plane extends away from it, printed side +z. Folding = rotating the pivot about
// the hinge so the panel swings towards its own -z (the inside).
const HINGE = {
  top:    { axis: 'x', sign: -1, inward: [0, -1] },
  bottom: { axis: 'x', sign: +1, inward: [0, 1] },
  left:   { axis: 'y', sign: -1, inward: [1, 0] },
  right:  { axis: 'y', sign: +1, inward: [-1, 0] },
};

function panelBounds([w, h], hinge) {
  switch (hinge) {
    case 'top': return [-w / 2, 0, w / 2, h];
    case 'bottom': return [-w / 2, -h, w / 2, 0];
    case 'left': return [-w, -h / 2, 0, h / 2];
    case 'right': return [0, -h / 2, w, h / 2];
    default: return [-w / 2, -h / 2, w / 2, h / 2];
  }
}

function edgeMidpoint([x0, y0, x1, y1], hinge) {
  return {
    top: [(x0 + x1) / 2, y1], bottom: [(x0 + x1) / 2, y0],
    left: [x0, (y0 + y1) / 2], right: [x1, (y0 + y1) / 2],
  }[hinge];
}

function panelGeometry(bounds, [u0, v0, u1, v1]) {
  const [x0, y0, x1, y1] = bounds;
  const g = new THREE.PlaneGeometry(x1 - x0, y1 - y0);
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, 0);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    // texture is flipY'd: image-space top (v0) maps to uv.y = 1 - v0
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), 1 - v1 + uv.getY(i) * (v1 - v0));
  }
  return g;
}

function alphaAsLuminance(image) {
  const c = document.createElement('canvas');
  c.width = image.width;
  c.height = image.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = p[i + 3], p[i + 3] = 255;
  ctx.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

const ease = (t) => t * t * (3 - 2 * t);
const clamp01 = (t) => Math.min(1, Math.max(0, t));

class BoxModel {
  constructor(info, texture) {
    this.info = info;
    this.root = new THREE.Group();
    this.nodes = [];
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const outside = new THREE.MeshStandardMaterial({ map: texture, alphaTest: 0.5, roughness: 0.55, side: THREE.FrontSide, shadowSide: THREE.DoubleSide });
    const inside = new THREE.MeshStandardMaterial({ color: INSIDE_COLOR, alphaMap: alphaAsLuminance(texture.image), alphaTest: 0.5, roughness: 0.9, side: THREE.BackSide });
    const byId = {};
    for (const p of info.panels) {
      const bounds = panelBounds(p.size, p.hinge);
      const geo = panelGeometry(bounds, p.uv);
      const pivot = new THREE.Group();
      const front = new THREE.Mesh(geo, outside);
      front.castShadow = true;
      front.receiveShadow = true;
      const back = new THREE.Mesh(geo, inside);
      back.receiveShadow = true;
      pivot.add(front, back);
      const node = { p, pivot, bounds, base: new THREE.Vector3() };
      if (p.parent) {
        const parent = byId[p.parent];
        node.base.set(...edgeMidpoint(parent.bounds, p.hinge), 0);
        parent.pivot.add(pivot);
      } else {
        this.root.add(pivot);
      }
      byId[p.id] = node;
      this.nodes.push(node);
    }
    this.stripStage = info.panels.find((p) => p.kind === 'strip' && p.parent)?.stage ?? [0, 1];
  }

  setFold(t) {
    for (const { p, pivot, base } of this.nodes) {
      if (!p.hinge) continue;
      const k = ease(clamp01((t - p.stage[0]) / (p.stage[1] - p.stage[0])));
      const h = HINGE[p.hinge];
      pivot.rotation.set(0, 0, 0);
      pivot.rotation[h.axis] = h.sign * k * Math.PI / 2;
      // flaps slide a hair inwards so they tuck inside the end caps without z-fighting
      pivot.position.set(base.x + h.inward[0] * p.inset * k, base.y + h.inward[1] * p.inset * k, 0);
    }
    // flat dieline lies print-up on the ground; the closed box stands on its bottom panel
    const s = ease(clamp01((t - this.stripStage[0]) / (this.stripStage[1] - this.stripStage[0])));
    this.root.rotation.set(-Math.PI / 2 * (1 - s), 0, 0);
    this.root.position.set(0, 0, 0);
    this.root.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(this.root);
    const c = bb.getCenter(new THREE.Vector3());
    this.root.position.set(-c.x, -bb.min.y, -c.z);
    this.root.updateMatrixWorld(true);
  }

  bounds() {
    return new THREE.Box3().setFromObject(this.root);
  }
}

// ---------- UI ----------
const ui = {
  box: document.getElementById('box'),
  fold: document.getElementById('fold'),
  play: document.getElementById('play'),
  label: document.getElementById('label'),
};
let model = null;
let anim = null; // { from, to, start }
const loader = new THREE.TextureLoader();

function frame(azDeg, elDeg) {
  const sphere = model.bounds().getBoundingSphere(new THREE.Sphere());
  const dist = sphere.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.05;
  const az = THREE.MathUtils.degToRad(azDeg);
  const el = THREE.MathUtils.degToRad(elDeg);
  controls.target.copy(sphere.center);
  camera.position.set(
    sphere.center.x + dist * Math.cos(el) * Math.sin(az),
    sphere.center.y + dist * Math.sin(el),
    sphere.center.z + dist * Math.cos(el) * Math.cos(az),
  );
  controls.update();
}

function setLabel(b) {
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const link = el('a', '', 'source scan');
  link.href = b.source;
  link.target = '_blank';
  link.rel = 'noopener';
  const credit = el('div', 'meta', `Scan: ${b.contributor}, Film-Packaging archive — `);
  credit.append(link);
  ui.label.replaceChildren(
    el('div', 'title', `${b.brand} ${b.product}`),
    el('div', 'meta', `${b.format} · ISO ${b.iso} · ${b.process} · exp. ${b.expiry}`),
    credit,
  );
}

async function loadBox(info, fold, az, el) {
  const texture = await loader.loadAsync(info.texture);
  if (model) {
    scene.remove(model.root);
    model.root.traverse((o) => o.geometry?.dispose());
  }
  model = new BoxModel(info, texture);
  scene.add(model.root);
  anim = null;
  ui.fold.value = fold;
  model.setFold(fold);
  frame(az, el);
  setLabel(info);
}

ui.fold.addEventListener('input', () => {
  anim = null;
  model?.setFold(+ui.fold.value);
});
ui.play.addEventListener('click', () => {
  const from = +ui.fold.value;
  anim = { from, to: from > 0.5 ? 0 : 1, start: performance.now() };
});

renderer.setAnimationLoop((now) => {
  if (anim && model) {
    const k = clamp01((now - anim.start) / 1000 / (PLAY_SECONDS * Math.abs(anim.to - anim.from) || 1));
    const t = anim.from + (anim.to - anim.from) * k;
    ui.fold.value = t;
    model.setFold(t);
    if (k >= 1) anim = null;
  }
  controls.update();
  renderer.render(scene, camera);
});

const { boxes } = await (await fetch('boxes.json')).json();
for (const b of boxes) ui.box.append(new Option(`${b.brand} ${b.product} (${b.format})`, b.id));
const initial = boxes.find((b) => b.id === params.get('box')) ?? boxes[0];
ui.box.value = initial.id;
ui.box.addEventListener('change', () => loadBox(boxes.find((b) => b.id === ui.box.value), 1, 35, 22));
const fold0 = clamp01(num('fold', 1));
await loadBox(initial, fold0, num('az', 35), num('el', 60 - 38 * fold0)); // look down more on a flat dieline
