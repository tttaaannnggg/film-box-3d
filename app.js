import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';

const params = new URLSearchParams(location.search);
const num = (k, d) => (params.has(k) && Number.isFinite(+params.get(k)) ? +params.get(k) : d);
const PLAY_SECONDS = 4.5;
const INSIDE_COLOR = 0xd8d1c4;
const deg = THREE.MathUtils.degToRad;

// ---------- scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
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

const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI / 2 - 0.02;

const ui = {
  bar: document.getElementById('bar'),
  pick: document.getElementById('pick'),
  picker: document.getElementById('picker'),
  q: document.getElementById('q'),
  grid: document.getElementById('grid'),
  close: document.getElementById('close'),
  fold: document.getElementById('fold'),
  play: document.getElementById('play'),
  label: document.getElementById('label'),
};

// On phones the control bar sits at the bottom: shift the projection centre up so the box is framed
// in the free area above it.
const reserved = () => (matchMedia('(max-width: 600px)').matches ? ui.bar.offsetHeight + 16 : 0);
function resize() {
  const w = innerWidth;
  const h = innerHeight;
  const free = Math.max(1, h - reserved());
  renderer.setSize(w, h);
  camera.aspect = w / free;
  camera.setViewOffset(w, free, 0, 0, w, h);
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ---------- box model ----------
// Each panel lives in its pivot's frame: the pivot sits on the hinge (midpoint of the parent's
// edge), the plane extends away from it, printed side +z. Folding = rotating the pivot about
// the hinge; a positive fold angle swings the panel towards its own -z (the inside).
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
  constructor(info, texture, insideTexture) {
    this.info = info;
    this.root = new THREE.Group();
    this.nodes = [];
    for (const t of [texture, insideTexture]) {
      if (!t) continue;
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    }
    // inside texture: the inside scan warped into the outside texture's frame (same UVs, same alpha), so the
    // back faces show the print on the card's other side, reading the right way round from the inside
    const backLook = insideTexture
      ? { map: insideTexture }
      : { color: INSIDE_COLOR, alphaMap: alphaAsLuminance(texture.image) };
    this.materials = [
      new THREE.MeshStandardMaterial({ map: texture, alphaTest: 0.5, roughness: 0.55, side: THREE.FrontSide, shadowSide: THREE.DoubleSide }),
      new THREE.MeshStandardMaterial({ ...backLook, alphaTest: 0.5, roughness: 0.9, side: THREE.BackSide }),
    ];
    const [outside, inside] = this.materials;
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
    // the dieline stands up from the ground while the strip wraps
    this.liftStage = info.panels.find((p) => p.role === 'wall' && p.parent)?.stage ?? [0, 1];
  }

  setFold(t) {
    for (const { p, pivot, base } of this.nodes) {
      if (!p.hinge) continue;
      const k = p.fold ? ease(clamp01((t - p.stage[0]) / (p.stage[1] - p.stage[0]))) : 0;
      const h = HINGE[p.hinge];
      pivot.rotation.set(0, 0, 0);
      pivot.rotation[h.axis] = h.sign * k * deg(p.fold);
      // flaps slide a hair inwards so they tuck inside caps/walls without z-fighting
      pivot.position.set(base.x + h.inward[0] * p.inset * k, base.y + h.inward[1] * p.inset * k, 0);
    }
    // flat dieline lies print-up on the ground; the closed box stands on whatever wall ends up lowest.
    // `roll` turns the root panel in its own plane so the front print ends up upright.
    const s = ease(clamp01((t - this.liftStage[0]) / (this.liftStage[1] - this.liftStage[0])));
    this.root.rotation.set(-Math.PI / 2 * (1 - s), 0, deg(this.info.roll || 0));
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

  dispose() {
    this.root.traverse((o) => o.geometry?.dispose());
    for (const m of this.materials) {
      m.map?.dispose();
      m.alphaMap?.dispose();
      m.dispose();
    }
  }
}

// ---------- view ----------
let model = null;
let anim = null; // { from, to, start }
let loadSeq = 0;
const loader = new THREE.TextureLoader();

function frame(azDeg, elDeg) {
  const sphere = model.bounds().getBoundingSphere(new THREE.Sphere());
  const vfov = deg(camera.fov);
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
  const dist = sphere.radius / Math.sin(Math.min(vfov, hfov) / 2) * 1.05;
  const az = deg(azDeg);
  const el = deg(elDeg);
  controls.target.copy(sphere.center);
  camera.position.set(
    sphere.center.x + dist * Math.cos(el) * Math.sin(az),
    sphere.center.y + dist * Math.sin(el),
    sphere.center.z + dist * Math.cos(el) * Math.cos(az),
  );
  controls.update();
}

function syncUrl() {
  if (!model) return;
  const d = camera.position.clone().sub(controls.target);
  const q = new URLSearchParams({
    box: model.info.id,
    fold: (+ui.fold.value).toFixed(2).replace(/\.?0+$/, '') || '0',
    az: Math.round(THREE.MathUtils.radToDeg(Math.atan2(d.x, d.z))),
    el: Math.round(THREE.MathUtils.radToDeg(Math.asin(d.y / d.length()))),
  });
  history.replaceState(null, '', `?${q}`);
}
controls.addEventListener('end', syncUrl);

const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const title = (b) => `${b.brand} ${b.product}`;

function setLabel(b) {
  ui.pick.querySelector('img').src = b.thumb;
  ui.pick.querySelector('span').textContent = title(b);
  const link = el('a', '', 'source scan');
  link.href = b.source;
  link.target = '_blank';
  link.rel = 'noopener';
  const arch = el('a', '', 'Film-Packaging archive');
  arch.href = 'https://github.com/dekuNukem/Film-Packaging';
  arch.target = '_blank';
  arch.rel = 'noopener';
  const credit = el('div', 'meta', `Scan: ${b.contributor}, `);
  credit.append(arch, ' — ', link, ' · designs © their makers');
  ui.label.replaceChildren(
    el('div', 'meta', `${b.format} · ISO ${b.iso} · ${b.process} · exp. ${b.expiry}`),
    credit,
  );
  resize(); // bar height may have changed
}

async function loadBox(info, fold, az, elev) {
  const seq = ++loadSeq;
  setLabel(info);
  // only the selected box's textures are fetched
  const [texture, insideTexture] = await Promise.all([info.texture, info.inside].map((u) => u && loader.loadAsync(u)));
  if (seq !== loadSeq) return [texture, insideTexture].forEach((t) => t?.dispose()); // a newer pick won
  if (model) {
    scene.remove(model.root);
    model.dispose();
  }
  model = new BoxModel(info, texture, insideTexture);
  scene.add(model.root);
  anim = null;
  ui.fold.value = fold;
  model.setFold(fold);
  frame(az, elev);
  syncUrl();
}

ui.fold.addEventListener('input', () => {
  anim = null;
  model?.setFold(+ui.fold.value);
});
ui.fold.addEventListener('change', syncUrl);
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
    if (k >= 1) {
      anim = null;
      syncUrl();
    }
  }
  controls.update();
  renderer.render(scene, camera);
});

// ---------- picker ----------
const { boxes } = await (await fetch('boxes.json')).json();
const cards = boxes.map((b) => {
  const btn = el('button', '', '');
  btn.type = 'button';
  const img = el('img', '', '');
  img.loading = 'lazy'; // thumbnails load only once the picker is open
  img.alt = '';
  img.dataset.src = b.thumb;
  btn.append(img, el('b', '', b.brand), el('span', '', b.product), el('span', '', b.format));
  btn.dataset.search = `${b.brand} ${b.product} ${b.format} ${b.iso} ${b.process} ${b.id}`.toLowerCase();
  btn.addEventListener('click', () => {
    closePicker();
    if (b.id !== model?.info.id) loadBox(b, 1, 35, 22);
  });
  ui.grid.append(btn);
  return { b, btn, img };
});

function openPicker() {
  for (const c of cards) {
    if (!c.img.src) c.img.src = c.img.dataset.src;
    c.btn.setAttribute('aria-current', c.b.id === model?.info.id);
  }
  ui.picker.hidden = false;
  if (matchMedia('(pointer: fine)').matches) ui.q.focus();
}
function closePicker() {
  ui.picker.hidden = true;
}
ui.pick.addEventListener('click', openPicker);
ui.close.addEventListener('click', closePicker);
addEventListener('keydown', (e) => e.key === 'Escape' && closePicker());
ui.q.addEventListener('input', () => {
  const words = ui.q.value.toLowerCase().split(/\s+/).filter(Boolean);
  for (const c of cards) c.btn.hidden = !words.every((w) => c.btn.dataset.search.includes(w));
});
ui.q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') cards.find((c) => !c.btn.hidden)?.btn.click();
});

const initial = boxes.find((b) => b.id === params.get('box')) ?? boxes[0];
const fold0 = clamp01(num('fold', 1));
await loadBox(initial, fold0, num('az', 35), num('el', 60 - 38 * fold0)); // look down more on a flat dieline
