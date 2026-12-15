// Shared 3D viewer core for the archive viewer (index.html / app.js) and the drops page (drops/): renderer,
// scene, lights, ground, orbit controls with the "lift" (look at a model from underneath), render on demand,
// framing helpers, the foldable film box model and texture loading.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';

export const deg = THREE.MathUtils.degToRad;
export const ease = (t) => t * t * (3 - 2 * t);
export const clamp01 = (t) => Math.min(1, Math.max(0, t));
const INSIDE_COLOR = 0xd8d1c4;
const LIFT_EL = 5;   // degrees; ±1° hysteresis
const LIFT_MS = 500;

// ---------- stage ----------
// reserveBottom / reserveTop: px of the window covered by UI, so the projection centre sits in the free area.
export function createStage({ reserveBottom = () => 0, reserveTop = () => 0, groundSize = 40 } = {}) {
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
  scene.add(sun, sun.target);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(groundSize, groundSize), new THREE.ShadowMaterial({ opacity: 0.16 }));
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

  let dirty = true; // render on demand: only when something changed (saves battery, speeds up headless shots)
  const invalidate = () => (dirty = true);

  function resize() {
    const w = innerWidth;
    const h = innerHeight;
    const top = reserveTop();
    const free = Math.max(1, h - reserveBottom() - top);
    renderer.setSize(w, h);
    camera.aspect = w / free;
    camera.setViewOffset(w, free, 0, -top, w, h);
    camera.updateProjectionMatrix();
    invalidate();
  }
  addEventListener('resize', resize);
  resize();

  const offsetFor = (dist, azDeg, elDeg) => {
    const az = deg(azDeg);
    const el = deg(elDeg);
    return new THREE.Vector3(dist * Math.cos(el) * Math.sin(az), dist * Math.sin(el), dist * Math.cos(el) * Math.cos(az));
  };

  function aim(center, dist, azDeg, elDeg) {
    controls.target.copy(center);
    camera.position.copy(center).add(offsetFor(dist, azDeg, elDeg));
    controls.update();
    invalidate();
  }

  // frame a bounding sphere (the archive viewer's framing)
  function frameSphere(box, azDeg, elDeg) {
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const vfov = deg(camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
    const dist = sphere.radius / Math.sin(Math.min(vfov, hfov) / 2) * 1.05;
    aim(sphere.center, dist, azDeg, elDeg);
  }

  // closest camera pose (target, position) that keeps all corners of `box` in view
  function fitPose(box, azDeg, elDeg, margin = 1.04) {
    const center = box.getCenter(new THREE.Vector3());
    const back = offsetFor(1, azDeg, elDeg);
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tv = Math.tan(deg(camera.fov) / 2);
    const th = tv * camera.aspect;
    let dist = 0;
    for (let i = 0; i < 8; i++) {
      const p = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
      dist = Math.max(dist, p.dot(back) + Math.abs(p.dot(right)) / th, p.dot(back) + Math.abs(p.dot(up)) / tv);
    }
    return { target: center, position: center.clone().add(back.multiplyScalar(dist * margin)) };
  }

  function frameBox(box, azDeg, elDeg) {
    const { target, position } = fitPose(box, azDeg, elDeg);
    controls.target.copy(target);
    camera.position.copy(position);
    controls.update();
    invalidate();
  }

  // the default shadow frustum covers ±4 units around the origin; bigger or moving scenes re-aim it
  function setShadowFocus(center, r) {
    Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, far: 5 * r });
    sun.target.position.copy(center);
    sun.position.set(-3, 8, 5).multiplyScalar(r / 4).add(center);
    sun.shadow.camera.updateProjectionMatrix();
    invalidate();
  }

  function view() {
    const d = camera.position.clone().sub(controls.target);
    return {
      az: Math.round(THREE.MathUtils.radToDeg(Math.atan2(d.x, d.z))),
      el: Math.round(THREE.MathUtils.radToDeg(Math.asin(d.y / d.length()))),
    };
  }
  const elevation = () => {
    const d = camera.position.clone().sub(controls.target);
    return THREE.MathUtils.radToDeg(Math.asin(d.y / d.length()));
  };

  // ---------- lift: below the horizon the model floats up so you look up at its underside ----------
  const lift = { on: false, from: 0, to: 0, start: -1 };
  const stage = {
    renderer, scene, sun, ground, lifted, camera, controls, invalidate, resize, aim, frameSphere, fitPose, frameBox,
    setShadowFocus, view, elevation,
    aniso: renderer.capabilities.getMaxAnisotropy(),
    // what has to clear the ground when lifted (lifted-local Box3); set by the page
    liftContent: () => null,
    syncLift,
    loop,
  };
  function liftHeight() {
    const b = stage.liftContent();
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

  // tick(now) returns true while it is animating something (keeps rendering)
  function loop(tick) {
    renderer.setAnimationLoop((now) => {
      const busy = tick(now);
      const lifting = syncLift(false, now);
      if (controls.update() || busy || lifting || dirty) {
        dirty = false;
        renderer.render(scene, camera);
      }
    });
  }

  return stage;
}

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

export class BoxModel {
  // centered: setFold centres the model on its parent's origin (drops: boxes held in a display) instead of
  // standing it on the ground
  constructor(info, texture, insideTexture, { aniso = 1, centered = false } = {}) {
    this.info = info;
    this.centered = centered;
    this.root = new THREE.Group();
    this.nodes = [];
    for (const t of [texture, insideTexture]) {
      if (!t) continue;
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = aniso;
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
    this.root.position.set(-c.x, this.centered ? -c.y : -bb.min.y, -c.z);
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

// ---------- textures ----------
const loader = new THREE.TextureLoader();
const imageLoader = new THREE.ImageLoader();

// a box's outside (+ inside, if it has one) textures; `base` prefixes the relative asset paths in boxes.json
// (drops/ uses '../'); max: downscale to this many px (many boxes on screen at once)
export async function loadBoxTextures(info, { base = '', max = 0 } = {}) {
  return Promise.all([info.texture, info.inside].map((u) => u && (max ? smallTexture(base + u, max) : loader.loadAsync(base + u))));
}

async function smallTexture(url, max) {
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
export function closedDims(info) {
  const m = new BoxModel(info, new THREE.Texture(), new THREE.Texture());
  m.setFold(1);
  const s = m.bounds().getSize(new THREE.Vector3());
  m.dispose();
  return [s.x, s.y, s.z];
}
