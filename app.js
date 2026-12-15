import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { ReleasePack, rotationSkin } from './release.js';

const params = new URLSearchParams(location.search);
const PLAY_SECONDS = 4.5;
const OPEN_SECONDS = 2.5; // release pack opening
const RELEASE_EL = 20;    // default camera elevation on a release pack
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
const GROUND_OPACITY = ground.material.opacity;

// models live in `lifted`, which rises off the ground while the camera looks from below the horizon
const lifted = new THREE.Group();
scene.add(lifted);

const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI - 0.01; // all the way underneath (epsilon: no flip at the pole)

const ui = {
  bar: document.getElementById('bar'),
  pick: document.getElementById('pick'),
  picker: document.getElementById('picker'),
  q: document.getElementById('q'),
  grid: document.getElementById('grid'),
  rels: document.getElementById('rels'),
  relSection: document.getElementById('relsection'),
  close: document.getElementById('close'),
  fold: document.getElementById('fold'),
  foldLabel: document.getElementById('foldlabel'),
  play: document.getElementById('play'),
  back: document.getElementById('back'),
  label: document.getElementById('label'),
};
if (params.get('ui') === '0') document.body.classList.add('noui'); // clean frames for tools/release_media.py

// On phones the control bar sits at the bottom: shift the projection centre up so the box is framed
// in the free area above it. Release packs are wide, so on larger screens they are framed below the bar.
let reserveTop = false;
const phone = () => matchMedia('(max-width: 600px)').matches;
const reserved = () => (phone() ? ui.bar.offsetHeight + 16 : 0);
const reservedTop = () => (reserveTop && !phone() && ui.bar.offsetHeight ? ui.bar.offsetTop + ui.bar.offsetHeight + 8 : 0);
function resize() {
  const w = innerWidth;
  const h = innerHeight;
  const top = reservedTop();
  const free = Math.max(1, h - reserved() - top);
  renderer.setSize(w, h);
  camera.aspect = w / free;
  camera.setViewOffset(w, free, 0, -top, w, h);
  camera.updateProjectionMatrix();
  invalidate();
}
let dirty = true; // render on demand: only when something changed (saves battery, speeds up headless shots)
function invalidate() {
  dirty = true;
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
    if (this.root.parent) bb.applyMatrix4(this.root.parent.matrixWorld.clone().invert()); // parent frame (lift)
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
let anim = null; // { from, to, start } on the slider: fold (box mode) or open (release mode)
let loadSeq = 0;
const loader = new THREE.TextureLoader();
const aniso = renderer.capabilities.getMaxAnisotropy();
let pack = null;        // release mode: the ReleasePack on screen
let fromRelease = null; // box mode: the release this box was opened from ("back to release")
const packs = new Map(); // release id -> { pack, ready, infos }

function aim(center, dist, azDeg, elDeg) {
  const az = deg(azDeg);
  const el = deg(elDeg);
  controls.target.copy(center);
  camera.position.set(
    center.x + dist * Math.cos(el) * Math.sin(az),
    center.y + dist * Math.sin(el),
    center.z + dist * Math.cos(el) * Math.cos(az),
  );
  controls.update();
  invalidate();
}

function frame(azDeg, elDeg) {
  const sphere = model.bounds().getBoundingSphere(new THREE.Sphere());
  const vfov = deg(camera.fov);
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
  const dist = sphere.radius / Math.sin(Math.min(vfov, hfov) / 2) * 1.05;
  aim(sphere.center, dist, azDeg, elDeg);
}

// release mode: closest distance that keeps all corners of `box` in view
function frameBox(box, azDeg, elDeg) {
  const center = box.getCenter(new THREE.Vector3());
  const az = deg(azDeg);
  const el = deg(elDeg);
  const back = new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
  const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
  const up = back.clone().cross(right);
  const tv = Math.tan(deg(camera.fov) / 2);
  const th = tv * camera.aspect;
  let dist = 0;
  for (let i = 0; i < 8; i++) {
    const p = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
    dist = Math.max(dist, p.dot(back) + Math.abs(p.dot(right)) / th, p.dot(back) + Math.abs(p.dot(up)) / tv);
  }
  aim(center, dist * 1.04, azDeg, elDeg);
}

// the default (box mode) shadow frustum covers ±4 units; release packs are bigger
function setShadowExtent(r) {
  Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, far: 5 * r });
  sun.position.set(-3, 8, 5).multiplyScalar(r / 4);
  sun.shadow.camera.updateProjectionMatrix();
}

function view() {
  const d = camera.position.clone().sub(controls.target);
  return {
    az: Math.round(THREE.MathUtils.radToDeg(Math.atan2(d.x, d.z))),
    el: Math.round(THREE.MathUtils.radToDeg(Math.asin(d.y / d.length()))),
  };
}

function syncUrl() {
  const t = (+ui.fold.value).toFixed(2).replace(/\.?0+$/, '') || '0';
  let q;
  if (pack) q = new URLSearchParams({ release: pack.release.id, open: t, ...view() });
  else if (model) q = new URLSearchParams({ box: model.info.id, fold: t, ...view(), ...(fromRelease && { from: fromRelease.id }) });
  else return;
  if (params.get('ui') === '0') q.set('ui', '0');
  if (pack && params.has('skin')) q.set('skin', params.get('skin'));
  history.replaceState(null, '', `?${q}`);
}
controls.addEventListener('end', syncUrl);

const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const title = (b) => `${b.brand} ${b.product}`;
const PACK_ICON = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><path d="M3 11 17 5l14 6v15l-14 6-14-6z" fill="#b0855a"/>'
  + '<path d="M3 11l14 6 14-6M17 17v15" stroke="#7a5432" fill="none"/><path d="M10 8l14 6" stroke="#dcc08e" stroke-width="3"/>'
  + '<path d="M19 22l8-3.5v4L19 26z" fill="#f3f0e8"/></svg>');

function archiveLink() {
  const a = el('a', '', 'Film-Packaging archive');
  a.href = 'https://github.com/dekuNukem/Film-Packaging';
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

function setLabel(b) {
  ui.pick.querySelector('img').src = b.thumb;
  ui.pick.querySelector('span').textContent = title(b);
  const link = el('a', '', 'source scan');
  link.href = b.source;
  link.target = '_blank';
  link.rel = 'noopener';
  const credit = el('div', 'meta', `Scan: ${b.contributor}, `);
  credit.append(archiveLink(), ' — ', link, ' · designs © their makers');
  ui.label.replaceChildren(
    el('div', 'meta', `${b.format} · ISO ${b.iso} · ${b.process} · exp. ${b.expiry}`),
    credit,
  );
  ui.back.hidden = !fromRelease;
  if (fromRelease) {
    ui.back.href = `?release=${encodeURIComponent(fromRelease.id)}&open=1`;
    ui.back.textContent = `← back to ${fromRelease.title}`;
  }
  ui.foldLabel.textContent = 'Fold';
  reserveTop = false;
  resize(); // bar height may have changed
}

let releaseHint = null;
function setReleaseLabel(rel, infos) {
  ui.pick.querySelector('img').src = PACK_ICON;
  ui.pick.querySelector('span').textContent = `${rel.title} · release pack`;
  const people = [...new Set(infos.map((b) => b.contributor))].join(', ');
  const credit = el('div', 'meta', `Scans: ${people}, `);
  credit.append(archiveLink(), ' · designs © their makers');
  releaseHint = el('div', 'meta', '');
  ui.label.replaceChildren(releaseHint, credit);
  hint(-1);
  ui.back.hidden = true;
  ui.foldLabel.textContent = 'Open';
  reserveTop = true;
  resize();
}

// release mode: first label line names the hovered box, else says what to do
function hint(i) {
  const rel = pack.release;
  const n = pack.slots.length;
  releaseHint.textContent = i >= 0
    ? `${title(boxById.get(pack.slots[i].id))} — click to open`
    : `${n} film box${n === 1 ? '' : 'es'} · ${rel.date} · ${pack.t > 0.95 ? 'tap a box to open it' : 'press Open'}`;
}

function syncPlay() {
  ui.play.textContent = pack ? (+ui.fold.value > 0.5 ? 'Close' : 'Open') : 'Play';
}

function dropPacks(keep) {
  for (const [id, entry] of packs) {
    if (id === keep) continue;
    if (entry.pack === pack) lifted.remove(pack.root), (pack = null);
    entry.pack.dispose();
    packs.delete(id);
  }
}

async function loadBox(info, fold, az, elev) {
  const seq = ++loadSeq;
  setLabel(info);
  // only the selected box's textures are fetched
  const [texture, insideTexture] = await Promise.all([info.texture, info.inside].map((u) => u && loader.loadAsync(u)));
  if (seq !== loadSeq) return [texture, insideTexture].forEach((t) => t?.dispose()); // a newer pick won
  if (model) {
    lifted.remove(model.root);
    model.dispose();
  }
  if (pack) {
    lifted.remove(pack.root);
    pack = null;
    setShadowExtent(4);
    renderer.domElement.style.cursor = '';
  }
  dropPacks(fromRelease?.id); // keep the pack we came from for "back to release"
  model = new BoxModel(info, texture, insideTexture);
  lifted.add(model.root);
  anim = null;
  ui.fold.value = fold;
  model.setFold(fold);
  frame(az, elev);
  syncLift(true);
  syncPlay();
  syncUrl();
}

// release mode loads downscaled copies: the boxes are small on screen and there can be 20+ of them
const imageLoader = new THREE.ImageLoader();
async function smallTexture(url, max = 1024) {
  const img = await imageLoader.loadAsync(url);
  const s = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s);
  c.height = Math.round(img.height * s);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return new THREE.CanvasTexture(c);
}

// closed size of a box (fold 1, standing), from its geometry alone
function closedDims(info) {
  const m = new BoxModel(info, new THREE.Texture(), new THREE.Texture());
  m.setFold(1);
  const s = m.bounds().getSize(new THREE.Vector3());
  m.dispose();
  return [s.x, s.y, s.z];
}

async function showRelease(rel, open, az, elev, autoplay = false) {
  const seq = ++loadSeq;
  fromRelease = null;
  if (model) {
    lifted.remove(model.root);
    model.dispose();
    model = null;
  }
  dropPacks(rel.id);
  let entry = packs.get(rel.id);
  if (!entry) {
    const infos = rel.boxes.map((id) => boxById.get(id)).filter(Boolean);
    // carton skin: ?skin= overrides the release's own `skin`; without one, the same weekly rotation as tools/release.py
    const skin = params.get('skin') ?? rel.skin ?? rotationSkin(rel.date);
    const p = new ReleasePack(rel, infos.map((b) => ({ ...b, dims: closedDims(b) })), { aniso, skin });
    // only this release's textures are fetched; boxes drop into the carton as they arrive
    const ready = Promise.all(infos.map(async (b, i) => {
      try {
        const [t, ti] = await Promise.all([b.texture, b.inside].map((u) => u && smallTexture(u)));
        if (!packs.has(rel.id)) return [t, ti].forEach((x) => x?.dispose());
        const m = new BoxModel(b, t, ti);
        m.setFold(1);
        p.setModel(i, m);
        invalidate();
      } catch (e) {
        console.error(`release ${rel.id}: box ${b.id}`, e);
      }
    }));
    entry = { pack: p, ready, infos };
    packs.set(rel.id, entry);
  }
  pack = entry.pack;
  lifted.add(pack.root);
  const ext = pack.extent(1);
  setShadowExtent(ext.getCenter(new THREE.Vector3()).length() + ext.getSize(new THREE.Vector3()).length() / 2);
  anim = null;
  ui.fold.value = open;
  setReleaseLabel(rel, entry.infos);
  // the camera follows the opening (close on the carton, pulling back to the display) until the user orbits
  releaseFrame = { az, el: elev };
  setT(open);
  syncLift(true);
  syncPlay();
  syncUrl();
  if (autoplay) {
    await entry.ready;
    if (seq === loadSeq) anim = { from: +ui.fold.value, to: 1, start: performance.now() };
  }
}

let releaseFrame = null; // { az, el } while the camera auto-frames the release
controls.addEventListener('start', () => (releaseFrame = null));

function setT(t) {
  if (pack) {
    pack.setOpen(t);
    if (releaseFrame) frameBox(pack.extent(t).translate(lifted.position), releaseFrame.az, releaseFrame.el);
    hint(hovered);
  } else {
    model?.setFold(t);
  }
  invalidate();
}

// ---------- lift: below the horizon the model floats up so you look up at its underside ----------
const LIFT_EL = 5;       // degrees; ±1° hysteresis
const LIFT_MS = 500;
const lift = { on: false, from: 0, to: 0, start: -1 };
const elevation = () => {
  const d = camera.position.clone().sub(controls.target);
  return THREE.MathUtils.radToDeg(Math.asin(d.y / d.length()));
};
// high enough that the whole model is clear of the ground plane when seen from below
function liftHeight() {
  const b = pack ? pack.extent(pack.t) : model?.bounds().translate(new THREE.Vector3(0, -lifted.position.y, 0));
  return b ? b.getBoundingSphere(new THREE.Sphere()).radius * 0.6 + 0.25 : 0;
}
function setLiftY(y) {
  const d = y - lifted.position.y;
  if (!d) return;
  lifted.position.y = y;
  // orbit target and camera ride along, so the framing and elevation stay put
  controls.target.y += d;
  camera.position.y += d;
  // the shadow fades with height
  ground.material.opacity = GROUND_OPACITY * (1 - 0.8 * clamp01(y / Math.max(lift.to, lift.from, 1e-3)));
  invalidate();
}
// immediate: jump to the state for the current elevation (loads, URL with el < 0) instead of animating
function syncLift(immediate = false, now = performance.now()) {
  const el = elevation();
  const on = lift.on ? el < LIFT_EL + 1 : el < LIFT_EL - 1;
  if (on !== lift.on || immediate) {
    lift.on = on;
    lift.from = lifted.position.y;
    lift.to = on ? liftHeight() : 0;
    lift.start = immediate ? -1 : now;
    if (immediate) setLiftY(lift.to);
  }
  if (lift.start < 0) return false;
  const k = clamp01((now - lift.start) / LIFT_MS);
  // rising: ease out with a small overshoot (bob); landing: ease in-out, soft touch-down
  const e = lift.on ? 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2 : k * k * (3 - 2 * k);
  setLiftY(lift.from + (lift.to - lift.from) * e);
  if (k >= 1) lift.start = -1;
  return true;
}

ui.fold.addEventListener('input', () => {
  anim = null;
  setT(+ui.fold.value);
  syncPlay();
});
ui.fold.addEventListener('change', syncUrl);
ui.play.addEventListener('click', () => {
  const from = +ui.fold.value;
  anim = { from, to: from > 0.5 ? 0 : 1, start: performance.now() };
});

renderer.setAnimationLoop((now) => {
  if (anim && (model || pack)) {
    const secs = pack ? OPEN_SECONDS : PLAY_SECONDS;
    const k = clamp01((now - anim.start) / 1000 / (secs * Math.abs(anim.to - anim.from) || 1));
    const t = anim.from + (anim.to - anim.from) * k;
    ui.fold.value = t;
    setT(t);
    if (k >= 1) {
      anim = null;
      syncPlay();
      syncUrl();
    }
  }
  const lifting = syncLift(false, now);
  if (controls.update() || anim || lifting || dirty) {
    dirty = false;
    renderer.render(scene, camera);
  }
});

// ---------- release mode: hover / click a film box ----------
const raycaster = new THREE.Raycaster();
let hovered = -1;
let down = null;
function slotAt(e) {
  const r = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), camera);
  return pack.pick(raycaster);
}
function hover(i) {
  if (i === hovered) return;
  if (hovered >= 0) pack.slots[hovered].holder.scale.setScalar(1);
  hovered = i;
  if (i >= 0) pack.slots[i].holder.scale.setScalar(1.06);
  renderer.domElement.style.cursor = i >= 0 ? 'pointer' : '';
  hint(i);
  invalidate();
}
renderer.domElement.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
renderer.domElement.addEventListener('pointermove', (e) => {
  if (pack && e.pointerType === 'mouse' && !e.buttons) hover(slotAt(e));
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!pack || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
  const i = slotAt(e);
  if (i < 0) return;
  hover(-1);
  const info = boxById.get(pack.slots[i].id);
  fromRelease = pack.release;
  releaseView = view();
  history.pushState(null, '', `?box=${info.id}&from=${encodeURIComponent(fromRelease.id)}`);
  loadBox(info, 1, 35, 22);
});
let releaseView = { az: 35, el: RELEASE_EL };
ui.back.addEventListener('click', (e) => {
  e.preventDefault();
  const rel = fromRelease;
  history.pushState(null, '', ui.back.href);
  showRelease(rel, 1, releaseView.az, releaseView.el);
});

// ---------- picker ----------
const { boxes } = await (await fetch('boxes.json')).json();
const boxById = new Map(boxes.map((b) => [b.id, b]));
const releases = await fetch('releases.json')
  .then((r) => (r.ok ? r.json() : { releases: [] }))
  .then((j) => j.releases)
  .catch(() => []);
const releaseById = new Map(releases.map((r) => [r.id, r]));

const lazyImg = (src) => {
  const img = el('img', '', '');
  img.loading = 'lazy'; // thumbnails load only once the picker is open
  img.alt = '';
  img.dataset.src = src;
  return img;
};

const relCards = releases.map((r) => {
  const btn = el('button', '', '');
  btn.type = 'button';
  const tile = el('span', 'pack', '');
  const imgs = r.boxes.slice(0, 4).map((id) => lazyImg(boxById.get(id)?.thumb ?? ''));
  tile.append(...imgs);
  const n = r.boxes.length;
  btn.append(tile, el('b', '', r.title), el('span', '', `${n} box${n === 1 ? '' : 'es'} · ${r.date}`));
  btn.dataset.search = `release ${r.title} ${r.id} ${r.date}`.toLowerCase();
  btn.addEventListener('click', () => {
    closePicker();
    if (pack?.release.id === r.id) return;
    history.pushState(null, '', `?release=${encodeURIComponent(r.id)}`);
    showRelease(r, 0, 35, RELEASE_EL, true);
  });
  ui.rels.append(btn);
  return { r, btn, imgs };
});
ui.relSection.hidden = !releases.length;

const cards = boxes.map((b) => {
  const btn = el('button', '', '');
  btn.type = 'button';
  const img = lazyImg(b.thumb);
  btn.append(img, el('b', '', b.brand), el('span', '', b.product), el('span', '', b.format));
  btn.dataset.search = `${b.brand} ${b.product} ${b.format} ${b.iso} ${b.process} ${b.id}`.toLowerCase();
  btn.addEventListener('click', () => {
    closePicker();
    fromRelease = null;
    if (b.id !== model?.info.id || pack) loadBox(b, 1, 35, 22);
  });
  ui.grid.append(btn);
  return { b, btn, imgs: [img] };
});

function openPicker() {
  for (const c of [...relCards, ...cards]) {
    for (const img of c.imgs) if (!img.src && img.dataset.src) img.src = img.dataset.src;
    c.btn.setAttribute('aria-current', c.b ? c.b.id === model?.info.id : c.r.id === pack?.release.id);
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
  for (const c of [...relCards, ...cards]) c.btn.hidden = !words.every((w) => c.btn.dataset.search.includes(w));
  ui.relSection.hidden = !relCards.some((c) => !c.btn.hidden);
});
ui.q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') cards.find((c) => !c.btn.hidden)?.btn.click();
});

// ---------- routing: ?release=<id>&open=..  |  ?box=<id>&fold=..[&from=<release id>] ----------
function route() {
  const p = new URLSearchParams(location.search);
  const n = (k, d) => (p.has(k) && Number.isFinite(+p.get(k)) ? +p.get(k) : d);
  const rel = releaseById.get(p.get('release'));
  if (rel) return showRelease(rel, clamp01(n('open', 0)), n('az', 35), n('el', RELEASE_EL));
  fromRelease = releaseById.get(p.get('from')) ?? null;
  const info = boxById.get(p.get('box')) ?? boxes[0];
  const fold = clamp01(n('fold', 1));
  return loadBox(info, fold, n('az', 35), n('el', 60 - 38 * fold)); // look down more on a flat dieline
}
addEventListener('popstate', route);
await route();
