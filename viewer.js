// Shared 3D viewer core for the archive viewer (index.html / app.js) and the drops page (drops/): renderer,
// scene, lights, ground, orbit controls with the "lift" (look at a model from underneath), render on demand,
// framing helpers, the foldable film box model with its lazy texture loading (wireframe shimmer until the
// textures arrive) and the ?debug overlay.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { isPreview } from './drop-clock.js';
import { labelLine } from './label-style.js';

export const deg = THREE.MathUtils.degToRad;
export const ease = (t) => t * t * (3 - 2 * t);
export const clamp01 = (t) => Math.min(1, Math.max(0, t));
const INSIDE_COLOR = 0xd8d1c4;
const LIFT_EL = 5;   // degrees; ±1° hysteresis
const INNER_OFFSET = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4 }; // inner layers: depth backstop
const LIFT_MS = 500;
// ?debug=1: stats overlay (draw calls, GPU memory, bytes fetched); ?debug=slow: film-box textures arrive 1.5 s
// late (preview hosts only) to look at the loading state
const DEBUG = new URLSearchParams(location.search).get('debug');
const SLOW_MS = DEBUG === 'slow' && isPreview ? 1500 : 0;

// ---------- stage ----------
// reserveBottom / reserveTop: px of the window covered by UI, so the projection centre sits in the free area.
// clip: camera near/far as fractions/multiples of the orbit distance (see fitClip).
export function createStage({ reserveBottom = () => 0, reserveTop = () => 0, groundSize = 40, clip = { near: 1 / 60, far: 25 } } = {}) {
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
  sun.shadow.radius = 4;
  scene.add(sun, sun.target);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(groundSize, groundSize), new THREE.ShadowMaterial({ opacity: 0.16 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.004; // a hair under the models' bottoms: never coplanar with them (lift, views from below)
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

  // The shadow frustum covers a sphere of radius r around `center` (pages fit it to what is on stage). Its size is
  // quantised and its centre snapped to the shadow map's texel grid, so shadows don't swim or shimmer while the
  // camera moves; biases scale with the texel size.
  const lightDir = new THREE.Vector3(-3, 8, 5).normalize();
  const lightX = new THREE.Vector3(0, 1, 0).cross(lightDir).normalize();
  const lightY = lightDir.clone().cross(lightX);
  const shadowAt = { center: new THREE.Vector3(NaN), r: 0 };
  function setShadowFocus(center, r) {
    r = 2 ** (Math.ceil(Math.log2(r) * 4) / 4); // steps of ~19 %
    const texel = (2 * r) / sun.shadow.mapSize.x;
    const snap = (v) => Math.round(v / texel) * texel;
    const c = lightX.clone().multiplyScalar(snap(center.dot(lightX)))
      .addScaledVector(lightY, snap(center.dot(lightY)))
      .addScaledVector(lightDir, center.dot(lightDir));
    if (r === shadowAt.r && c.distanceTo(shadowAt.center) < texel / 2) return;
    shadowAt.r = r;
    shadowAt.center.copy(c);
    Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 0.25 * r, far: 5 * r });
    sun.target.position.copy(c);
    sun.position.copy(lightDir).multiplyScalar(2.5 * r).add(c);
    sun.shadow.normalBias = 2.5 * texel;
    sun.shadow.bias = -0.0016 / r; // ≈ 0.008 units of depth whatever the frustum's depth range
    sun.shadow.camera.updateProjectionMatrix();
    invalidate();
  }
  setShadowFocus(new THREE.Vector3(), 4);

  // Depth range from the framing: near/far follow the orbit distance (a fixed 0.01..3000 leaves the depth buffer
  // too coarse for the layers of a folded box and for decals on cartons, especially on phones)
  let clipDist = 0;
  function fitClip() {
    const d = camera.position.distanceTo(controls.target);
    if (Math.abs(d - clipDist) <= clipDist * 0.01) return;
    clipDist = d;
    camera.near = Math.max(0.005, d * clip.near);
    camera.far = d * clip.far;
    camera.updateProjectionMatrix();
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
  const rendered = []; // called right after each render (overlays that follow the scene: no frames of their own)
  const stage = {
    renderer, scene, sun, ground, lifted, camera, controls, invalidate, resize, aim, frameSphere, fitPose, frameBox,
    setShadowFocus, view, elevation,
    aniso: renderer.capabilities.getMaxAnisotropy(),
    // what has to clear the ground when lifted (lifted-local Box3); set by the page
    liftContent: () => null,
    onRender: (f) => rendered.push(f),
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
      const loading = stepModels(now);
      const lifting = syncLift(false, now);
      if (controls.update() || busy || loading || lifting || dirty) {
        dirty = false;
        fitClip();
        renderer.render(scene, camera);
        for (const f of rendered) f();
      }
    });
  }
  if (DEBUG === '1') debugOverlay(renderer, camera);
  globalThis.__fb3dStage = stage; // for test scripts (tools, frame-diff checks)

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

// ---------- debug overlay ----------
function debugOverlay(renderer, camera) {
  globalThis.__fb3dRenderer = renderer;
  let bytes = 0;
  let requests = 0;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      bytes += e.transferSize || 0;
      requests++;
    }
  }).observe({ type: 'resource', buffered: true });
  const box = document.createElement('pre');
  box.style.cssText = 'position:fixed;left:8px;bottom:8px;margin:0;padding:6px 8px;font:11px/1.4 ui-monospace,monospace;'
    + 'background:rgba(255,255,255,.85);border-radius:6px;pointer-events:none;z-index:99';
  document.body.append(box);
  setInterval(() => {
    const { memory: m, render: r } = renderer.info;
    const heap = performance.memory ? `\nJS heap ${(performance.memory.usedJSHeapSize / 1048576).toFixed(1)} MB` : '';
    box.textContent = `draw calls ${r.calls} · triangles ${r.triangles}\ngeometries ${m.geometries} · textures ${m.textures}\n`
      + `fetched ${(bytes / 1048576).toFixed(2)} MB in ${requests} requests${heap}\n`
      + `clip ${camera.near.toFixed(3)} – ${camera.far.toFixed(0)}`;
  }, 500);
}

// ---------- loading look: a wireframe with a shimmer band that fleshes out when the textures arrive ----------
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const SHIMMER = { time: { value: 0 }, motion: { value: reducedMotion.matches ? 0 : 1 } };
reducedMotion.addEventListener('change', (e) => (SHIMMER.motion.value = e.matches ? 0 : 1));
const REVEAL_MS = 450;
const CROSSFADE_MS = 250;
const WIRE_COLOR = new THREE.Color(0x5f5a52);
const loading = new Set(); // models that are shimmering, fleshing out or crossfading: keep rendering
function stepModels(now) {
  if (!loading.size) return false;
  SHIMMER.time.value = now / 1000;
  for (const m of loading) if (!m.step(now)) loading.delete(m);
  return true;
}
// the shimmer band and the flesh-out sweep run the same way: diagonally across the dieline (texture space)
const SWEEP_GLSL = `float fb3dSweep(vec2 uv) { return (uv.x + 1.0 - uv.y) * 0.5; }
float fb3dNoise(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }`;
const WIRE_VERTEX = 'varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const WIRE_FRAGMENT = `${SWEEP_GLSL}
uniform float uTime, uMotion, uOpacity;
uniform vec3 uColor;
varying vec2 vUv;
void main() {
  float p = fract(uTime * 0.45) * 1.6 - 0.3;
  float band = uMotion * exp(-pow((fb3dSweep(vUv) - p) * 8.0, 2.0));
  gl_FragColor = vec4(uColor, uOpacity * (0.3 + 0.65 * band));
}`;

// a face material that can flesh out (uReveal 0 -> 1: fragments appear along the sweep) and crossfade from a
// previous map (uPrev, uMix 0 -> 1). alphaOnly: the map only cuts the outline (plain inside colour, no inside scan).
function fleshMaterial(params, fx, alphaOnly) {
  const m = new THREE.MeshStandardMaterial(params);
  if (alphaOnly) m.defines = { FB3D_ALPHA_ONLY: '' };
  m.customProgramCacheKey = () => 'fb3d-flesh';
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uReveal: fx.reveal, uMix: fx.mix, uPrev: fx.prev, uMotion: SHIMMER.motion });
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uReveal, uMix, uMotion;\nuniform sampler2D uPrev;\n${SWEEP_GLSL}`)
      .replace('#include <map_fragment>', `#ifdef USE_MAP
  vec4 texel = texture2D(map, vMapUv);
  if (uMix < 1.0) texel = mix(texture2D(uPrev, vMapUv), texel, uMix);
  #ifdef FB3D_ALPHA_ONLY
  diffuseColor.a *= texel.a;
  #else
  diffuseColor *= texel;
  #endif
  if (uReveal < 1.0) {
    float n = fb3dNoise(gl_FragCoord.xy);
    if (mix(n, fb3dSweep(vMapUv) * 0.85 + 0.15 * n, uMotion) > uReveal) discard;
  }
#endif`);
  };
  return m;
}

const loader = new THREE.TextureLoader();
const LOAD_TIMEOUT_MS = 20e3;
const RETRY_MS = [1000, 3000, 8000, 20000, 30000]; // then every 30 s
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function loadTexture(url, aniso) {
  if (SLOW_MS) await sleep(SLOW_MS);
  let settled = false;
  const req = loader.loadAsync(url).finally(() => (settled = true));
  const t = await Promise.race([req, sleep(LOAD_TIMEOUT_MS).then(() => {
    if (settled) return; // already decided
    req.then((late) => late.dispose(), () => {}); // a late arrival is dropped; the next attempt asks again
    throw new Error('timeout');
  })]);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}

// texture url of a box at a level: 'md' (~1024 px, <id>_md.webp) or 'full'; kind 'texture' | 'inside'
export const textureUrl = (info, kind, level, base = '') => info[kind] && base + ((level === 'md' && info[`${kind}_md`]) || info[kind]);

// A film item's model with lazy textures (FilmModel): it starts as a wireframe (right shape and fold state straight
// away) with a shimmer band; load(level) fetches the outside texture at that level ('md' | 'full'): the first one
// fleshes the faces out along the shimmer's direction, later ones crossfade. The inside scan is only fetched while
// wanted (wantInside: the box is partly unfolded). unload() frees the textures and shows the wireframe again.
// centered: setFold centres the model on its parent's origin (drops: items held in a display) instead of
// standing it on the ground. base prefixes the relative asset paths in boxes.json (drops/ uses '../').
// Subclasses: BoxModel (foldable carton), RoundModel (tin / canister); makeModel(info) picks one. They provide
// this.outsides / this.backs / this.materials (textured faces), vis() and setFold(t) (1 = closed).
export class FilmModel {
  static instant = false; // no loading look (deterministic media frames)

  constructor(info, { aniso = 1, centered = false, base = '' } = {}) {
    this.info = info;
    this.centered = centered;
    this.aniso = aniso;
    this.base = base;
    this.root = new THREE.Group();
    this.level = null;           // wanted texture level
    this.insideWanted = false;
    this.insideAlways = false;
    this.cur = { texture: null, inside: null }; // urls of the textures in use
    this.pending = 0;
    this.seq = { texture: 0, inside: 0 };
    const reveal = { value: 0 };
    this.fx = [0, 1].map(() => ({ reveal, mix: { value: 1 }, prev: { value: null } }));
    this.outsides = [];
    this.backs = [];
    this.materials = [];
    this.wireMaterial = new THREE.ShaderMaterial({
      vertexShader: WIRE_VERTEX, fragmentShader: WIRE_FRAGMENT, transparent: true, depthWrite: false,
      uniforms: { uTime: SHIMMER.time, uMotion: SHIMMER.motion, uOpacity: { value: 1 }, uColor: { value: WIRE_COLOR } },
    });
    this.faceOn = false; // textured faces shown
    this.wireOn = true;  // loading wireframe shown
    this.closed = false; // fully closed: covered parts aren't drawn
  }

  get loaded() {
    return !!this.cur.texture;
  }

  // fetch the textures for `level` ('md' | 'full'); resolves once they are in use (or superseded)
  load(level) {
    this.level = level;
    return this.sync();
  }

  // the inside scan is only fetched while it can be seen (box partly unfolded)
  wantInside(on) {
    if (this.insideWanted === on || !this.info.inside) return;
    this.insideWanted = on;
    if (this.level) this.sync();
  }

  sync() {
    const want = {
      texture: this.level && textureUrl(this.info, 'texture', this.level, this.base),
      inside: this.level && (this.insideWanted || this.insideAlways) ? textureUrl(this.info, 'inside', this.level, this.base) : null,
    };
    this.inflight ??= {};
    return Promise.all(['texture', 'inside'].map(async (kind) => {
      const url = want[kind];
      if (url && url === this.inflight[kind]) return;   // already on its way
      const seq = ++this.seq[kind];                // supersedes anything in flight
      this.inflight[kind] = null;
      if (url === this.cur[kind]) return;
      if (!url) return this.apply(kind, null, null);
      this.inflight[kind] = url;
      this.pending++;
      loading.add(this);
      try {
        // a box never stays a wireframe: failed or stalled loads are retried with backoff, alternating with the
        // other size of the same texture, for as long as the box wants it
        const other = textureUrl(this.info, kind, this.level === 'md' ? 'full' : 'md', this.base);
        for (let attempt = 0; ; attempt++) {
          const u = attempt % 2 && other ? other : url;
          try {
            const tex = await loadTexture(u, this.aniso);
            if (this.disposed || seq !== this.seq[kind]) return tex.dispose();
            return this.apply(kind, tex, url);
          } catch (e) {
            if (this.disposed || seq !== this.seq[kind]) return;
            console.warn(`box ${this.info.id}: ${u} failed (${e.message ?? e.type ?? e}), retrying`);
            await sleep(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
            if (this.disposed || seq !== this.seq[kind]) return;
          }
        }
      } finally {
        this.pending--;
        if (seq === this.seq[kind]) this.inflight[kind] = null;
      }
    }));
  }

  apply(kind, tex, url) {
    const outside = this.outsides[0];
    const now = performance.now();
    const set = (mats, o) => mats.forEach((m) => Object.assign(m, o, { needsUpdate: true }));
    if (kind === 'texture') {
      const old = outside.map;
      set(this.outsides, { map: tex });
      if (!this.cur.inside) set(this.backs, { map: tex }); // plain inside colour, cut by the outside's alpha
      if (!old) {
        // first textures: the faces flesh out while the wireframe fades
        this.faceOn = true;
        this.vis();
        this.revealStart = FilmModel.instant ? now - REVEAL_MS : now;
        this.fx[0].reveal.value = 0;
      } else if (tex) {
        this.crossfade(0, old, now);
      } else {
        old.dispose();
      }
    } else {
      const old = this.cur.inside ? this.backs[0].map : null;
      set(this.backs, { map: tex ?? outside.map, defines: tex ? {} : { FB3D_ALPHA_ONLY: '' } });
      for (const m of this.backs) m.color.set(tex ? 0xffffff : INSIDE_COLOR);
      if (old && tex) this.crossfade(1, old, now);
      else old?.dispose();
    }
    this.cur[kind] = url;
    loading.add(this);
  }

  crossfade(i, old, now) {
    const fx = this.fx[i];
    if (fx.prev.value) fx.prev.value.dispose(); // a crossfade still running: drop its old end
    fx.prev.value = old;
    fx.mix.value = 0;
    fx.start = now;
  }

  // one frame of the loading look; false once there's nothing left to animate
  step(now) {
    let busy = this.pending > 0 && this.wireOn && SHIMMER.motion.value > 0;
    if (this.revealStart !== undefined) {
      const k = clamp01((now - this.revealStart) / REVEAL_MS);
      this.fx[0].reveal.value = k;
      this.wireMaterial.uniforms.uOpacity.value = 1 - k;
      if (k >= 1) {
        this.revealStart = undefined;
        this.wireOn = false;
        this.vis();
      } else busy = true;
    }
    for (const fx of this.fx) {
      if (fx.start === undefined) continue;
      fx.mix.value = clamp01((now - fx.start) / CROSSFADE_MS);
      if (fx.mix.value >= 1) {
        fx.prev.value?.dispose();
        fx.prev.value = null;
        fx.start = undefined;
      } else busy = true;
    }
    return busy;
  }

  // free the textures; the wireframe stands in until load() is called again
  unload() {
    if (!this.level && !this.cur.texture) return;
    this.level = null;
    this.seq.texture++;
    this.seq.inside++;
    this.inflight = {};
    for (const fx of this.fx) {
      fx.prev.value?.dispose();
      fx.prev.value = null;
      fx.start = undefined;
      fx.mix.value = 1;
    }
    const [outside, back] = this.materials;
    outside.map?.dispose();
    if (this.cur.inside) back.map?.dispose();
    for (const m of this.materials) Object.assign(m, { map: null, needsUpdate: true });
    for (const m of this.backs) {
      m.color.set(INSIDE_COLOR);
      m.defines = { FB3D_ALPHA_ONLY: '' };
    }
    this.cur = { texture: null, inside: null };
    this.revealStart = undefined;
    this.fx[0].reveal.value = 0;
    this.faceOn = false;
    this.wireOn = true;
    this.vis();
    this.wireMaterial.uniforms.uOpacity.value = 1;
  }

  bounds() {
    return new THREE.Box3().setFromObject(this.root);
  }

  dispose() {
    this.unload();
    this.disposed = true;
    loading.delete(this);
    const mats = new Set(this.materials);
    this.root.traverse((o) => {
      o.geometry?.dispose();
      for (const m of [o.material ?? []].flat()) mats.add(m);
    });
    for (const m of mats) m.dispose(); // shared generated textures (round models) stay: materials don't own maps
  }
}

// A foldable film box: each panel of its dieline is a textured plane hung on a hinge pivot.
export class BoxModel extends FilmModel {
  constructor(info, opts) {
    super(info, opts);
    this.nodes = [];
    // a hang tab shows its inside face even when the box is closed: those boxes always want the inside print
    this.insideAlways = !!info.inside && info.panels.some((p) => p.role === 'hanger');
    // inner layers (dust/tuck/glue flaps, second caps: inset > 0) get their own materials, pushed back in depth as a
    // backstop against z-fighting with the panel they tuck under
    const flesh = (inner) => [
      fleshMaterial({ alphaTest: 0.5, roughness: 0.55, side: THREE.FrontSide, shadowSide: THREE.DoubleSide, ...(inner && INNER_OFFSET) }, this.fx[0], false),
      fleshMaterial({ color: INSIDE_COLOR, alphaTest: 0.5, roughness: 0.9, side: THREE.BackSide, ...(inner && INNER_OFFSET) }, this.fx[1], true),
    ];
    const [outside, back] = flesh(false);
    const [outsideIn, backIn] = flesh(true);
    this.outsides = [outside, outsideIn];
    this.backs = [back, backIn];
    this.materials = [outside, back, outsideIn, backIn];
    // prep spaces the layers 0.004 apart (p.inset); bigger boxes get proportionally more room, so the gap stays
    // well above the depth buffer's resolution at the distance they are seen from
    this.insetScale = Math.max(1, 0.75 * Math.max(...info.panels.flatMap((p) => p.size)));
    const byId = {};
    for (const p of info.panels) {
      const bounds = panelBounds(p.size, p.hinge);
      const geo = panelGeometry(bounds, p.uv);
      const inner = p.inset > 0;
      const pivot = new THREE.Group();
      const front = new THREE.Mesh(geo, inner ? outsideIn : outside);
      front.castShadow = true;
      front.receiveShadow = true;
      const backFace = new THREE.Mesh(geo, inner ? backIn : back);
      backFace.receiveShadow = true;
      // the panel's outline, sharing the face's vertices (and uvs, for the shimmer)
      const edges = new THREE.BufferGeometry();
      edges.setAttribute('position', geo.attributes.position);
      edges.setAttribute('uv', geo.attributes.uv);
      edges.setIndex([0, 1, 1, 3, 3, 2, 2, 0]);
      const wire = new THREE.LineSegments(edges, this.wireMaterial);
      pivot.add(front, backFace, wire);
      const node = { p, pivot, bounds, base: new THREE.Vector3(), inner, front, back: backFace, wire };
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
    this.vis();
    // the dieline stands up from the ground while the strip wraps
    this.liftStage = info.panels.find((p) => p.role === 'wall' && p.parent)?.stage ?? [0, 1];
  }

  // faces once textured, the wireframe while loading; layers that other panels cover when the box is closed are
  // not drawn at all then (nothing to see, nothing to z-fight)
  vis() {
    for (const n of this.nodes) {
      const show = !(this.closed && n.inner);
      n.front.visible = n.back.visible = this.faceOn && show;
      n.wire.visible = this.wireOn && show;
    }
  }

  setFold(t) {
    const closed = t >= 0.999;
    if (closed !== this.closed) {
      this.closed = closed;
      this.vis();
    }
    for (const { p, pivot, base } of this.nodes) {
      if (!p.hinge) continue;
      const k = p.fold ? ease(clamp01((t - p.stage[0]) / (p.stage[1] - p.stage[0]))) : 0;
      const h = HINGE[p.hinge];
      pivot.rotation.set(0, 0, 0);
      pivot.rotation[h.axis] = h.sign * k * deg(p.fold);
      // flaps slide a hair inwards so they tuck inside caps/walls without z-fighting
      const inset = p.inset * this.insetScale * k;
      pivot.position.set(base.x + h.inward[0] * inset, base.y + h.inward[1] * inset, 0);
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
}

// ---------- round model: bulk-film tins and 35 mm canister caps ----------
const SEG = 64; // segments around
let roundShared = null; // generated textures shared by every round model (never disposed)
function roundTextures() {
  if (roundShared) return roundShared;
  const paint = (w, h, draw) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.userData.shared = true; // drops residency (freeGpu) leaves it alone
    return t;
  };
  const rng = (s) => () => (s = (s * 16807) % 2147483647) / 2147483647;
  // brushed metal: fine stripes around the circumference (lathe-turned), tiled along the wall
  const r1 = rng(7);
  const brushed = paint(8, 512, (g, w, h) => {
    for (let y = 0; y < h; y++) {
      const v = Math.round(212 + r1() * 22 - (r1() < 0.05 ? 16 : 0));
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(0, y, w, 1);
    }
  });
  brushed.wrapS = brushed.wrapT = THREE.RepeatWrapping;
  // a soft studio for metal to reflect (the stage has no environment): bright above, the floor's warm grey below,
  // and tall softboxes / darker walls around, so a cylinder's wall shows the light and dark bands of real tinplate
  const env = paint(256, 128, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    for (const [k, c] of [[0, '#ffffff'], [0.4, '#cfcbc4'], [0.5, '#e9e6e1'], [0.56, '#8f8a82'], [1, '#5e5a55']]) grad.addColorStop(k, c);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    for (const [x, half, a] of [[0.06, 0.05, 0.95], [0.3, 0.09, -0.55], [0.47, 0.035, 1], [0.62, 0.07, -0.45], [0.8, 0.06, 0.85], [0.93, 0.05, -0.5]]) {
      const band = g.createLinearGradient((x - half) * w, 0, (x + half) * w, 0);
      const c = a > 0 ? '255,255,255' : '40,38,36';
      band.addColorStop(0, `rgba(${c},0)`);
      band.addColorStop(0.5, `rgba(${c},${Math.abs(a)})`);
      band.addColorStop(1, `rgba(${c},0)`);
      g.fillStyle = band;
      g.fillRect((x - half) * w, h * 0.12, 2 * half * w, h * 0.5);
    }
  });
  env.mapping = THREE.EquirectangularReflectionMapping;
  // the top of a wound film roll: fine concentric turns, dark brown-grey
  const r2 = rng(3);
  const film = paint(256, 256, (g, w) => {
    g.fillStyle = '#3b342e';
    g.fillRect(0, 0, w, w);
    g.lineWidth = 1;
    for (let r = w / 2 - 1; r > 2; r -= 1.25) {
      const v = 44 + r2() * 26;
      g.strokeStyle = `rgb(${v + 8 | 0},${v + 2 | 0},${v - 5 | 0})`;
      g.beginPath();
      g.arc(w / 2, w / 2, r, 0, 2 * Math.PI);
      g.stroke();
    }
  });
  return (roundShared = { brushed, env, film });
}

// uvs projected from above: the lid photo spans the lid's outer radius R (its top = the item's back, -z)
function projectUv(g, R) {
  const p = g.attributes.position;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[2 * i] = 0.5 + 0.5 * p.getX(i) / R;
    uv[2 * i + 1] = 0.5 - 0.5 * p.getZ(i) / R;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}
// surface of revolution through profile points [r, y]; listed bottom to top it faces outwards, top to bottom inwards
// uv.v follows the height (2 texture repeats per unit), so the brushed stripes keep their pitch on every wall
function lathe(pts) {
  const g = new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), SEG);
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setY(i, p.getY(i) * 2);
  return g;
}
// flat disc facing up (+y) or down
function disc(r, y, up = true) {
  const g = new THREE.CircleGeometry(r, SEG);
  g.rotateX(up ? -Math.PI / 2 : Math.PI / 2);
  g.translate(0, y, 0);
  return g;
}
function bead(r, tube, y) {
  const g = new THREE.TorusGeometry(r, tube, 6, SEG);
  g.rotateX(Math.PI / 2);
  g.translate(0, y, 0);
  return g;
}
// wireframe circles (and verticals) for the loading look, uvs projected like the lid's
function wireRing(R, rings, verticals = 0) {
  const pts = [];
  for (const [r, y] of rings) {
    for (let i = 0; i < SEG; i++) {
      const a = (2 * Math.PI * i) / SEG, b = (2 * Math.PI * (i + 1)) / SEG;
      pts.push(r * Math.sin(a), y, r * Math.cos(a), r * Math.sin(b), y, r * Math.cos(b));
    }
  }
  for (let i = 0; i < verticals; i++) {
    const a = (2 * Math.PI * i) / verticals;
    const [[r0, y0], [r1, y1]] = [rings[0], rings.at(-1)];
    pts.push(r0 * Math.sin(a), y0, r0 * Math.cos(a), r1 * Math.sin(a), y1, r1 * Math.cos(a));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return projectUv(g, R);
}

// A round item standing upright, lid up: bulk-film tin or 35 mm canister with its snap cap. Built from boxes.json
// `round` (world units): d (lid diameter), base_d, h (closed height), lid_h (lid depth), rim (the lid's rolled rim,
// fraction of its radius), contents ('roll' | 'cassette'), body ('metal' | 'black' | 'translucent'), lid_wall
// ({ color, metal }). The lid's top and its rolled rim carry the rectified lid photo projected from above, so the
// photographed rim lands on the bevel; the walls, bottom and inside aren't in the scan and are synthesised.
// setFold(t): 1 = closed; opening lifts the lid off, carries it across and sets it down top-up beside the base.
export class RoundModel extends FilmModel {
  constructor(info, opts) {
    super(info, opts);
    const r = info.round;
    const R = r.d / 2, Rb = r.base_d / 2, h = r.h, lidH = r.lid_h;
    const rr = Math.max(0.004, r.rim * R); // rolled rim radius
    const t = Math.min(0.012, 0.012 * R);  // sheet thickness
    const tin = info.kind === 'tin';
    const Hb = h - 2 * t;                    // base wall top, just under the closed lid's top
    this.g = { R, Rb, h, lidH };
    const tex = roundTextures();
    const tint = (c, k) => new THREE.Color(c).lerp(new THREE.Color(0xffffff), k);
    const metal = (color, extra = {}) => new THREE.MeshStandardMaterial({
      color, map: tex.brushed, metalness: 0.8, roughness: 0.35, envMap: tex.env, envMapIntensity: 1, ...extra,
    });
    const plastic = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.42, envMap: tex.env, envMapIntensity: 0.35, ...extra });
    const wallColour = r.lid_wall?.color ?? '#b8b8b4';
    const metalTint = tint(r.lid_wall?.metal ? wallColour : '#b9bab8', 0.35);
    // textured lid top: fleshes out along the loading sweep like a carton's faces
    const top = fleshMaterial({ alphaTest: 0.5, roughness: tin ? 0.45 : 0.5, side: THREE.FrontSide, shadowSide: THREE.DoubleSide }, this.fx[0], false);
    this.outsides = [top];
    this.materials = [top];
    const lidWall = !tin ? plastic(wallColour) : r.lid_wall?.metal ? metal(metalTint)
      : new THREE.MeshStandardMaterial({ color: wallColour, metalness: 0.25, roughness: 0.4, envMap: tex.env, envMapIntensity: 0.6 });
    const body = r.body === 'metal' ? metal(metalTint)
      : r.body === 'translucent' ? plastic(0xb9bdc0, { transparent: true, opacity: 0.72, roughness: 0.25, envMapIntensity: 0.5 })
        : plastic(0x171717);
    const inner = tin ? metal(metalTint.clone().multiplyScalar(0.7), { roughness: 0.5 }) : body;

    this.parts = []; // [mesh, interior]: interior parts are only drawn while the item is open
    const add = (parent, geo, mat, { interior = false, cast = !interior } = {}) => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = cast;
      m.receiveShadow = true;
      parent.add(m);
      this.parts.push([m, interior]);
      return m;
    };

    // base: wall, bottom, rolled beads (tins), inside wall and floor
    const e = Math.min(rr, 0.02); // rounded bottom edge
    add(this.root, lathe([[Rb - e, 0], [Rb, e], [Rb, Hb]]), body);
    add(this.root, disc(Rb - e, 0, false), body);
    if (tin) {
      add(this.root, bead(Rb - t * 0.2, t * 0.9, Hb), body, { cast: false });
      add(this.root, bead(Rb - t * 0.4, t * 0.8, t * 2.2), body, { cast: false });
    }
    add(this.root, lathe([[Rb - t, Hb], [Rb - t, t]]), inner, { interior: true });
    add(this.root, disc(Rb - t, t), inner, { interior: true });

    // contents: a wound film roll on its core, or a film cassette with its spool end
    const inH = Hb - 2 * t;
    if (r.contents === 'cassette') {
      const rc = Math.min(Rb * 0.8, 12.5 / 31.75), hc = Math.min(inH - 0.05, 39 / 31.75);
      const shell = new THREE.MeshStandardMaterial({ color: 0x2b2b2d, metalness: 0.55, roughness: 0.4, envMap: tex.env, envMapIntensity: 0.6 });
      const cassette = new THREE.CylinderGeometry(rc, rc, hc, SEG);
      cassette.translate(0, t + hc / 2, 0);
      add(this.root, cassette, shell, { interior: true });
      add(this.root, disc(rc * 0.82, t + hc + 0.002), metal(0xc8c8c4), { interior: true });
      const hub = new THREE.CylinderGeometry(0.12, 0.12, 0.12, 24);
      hub.translate(0, t + hc + 0.06, 0);
      add(this.root, hub, plastic(0x242424), { interior: true });
    } else {
      const rf = Rb * 0.88, hf = Math.max(0.05, inH - 0.08), rcore = Math.max(0.1, Rb * 0.17);
      const roll = new THREE.CylinderGeometry(rf, rf, hf, SEG);
      roll.translate(0, t + hf / 2, 0);
      const side = new THREE.MeshStandardMaterial({ color: 0x3b342e, roughness: 0.5, metalness: 0.15, envMap: tex.env, envMapIntensity: 0.4 });
      const face = new THREE.MeshStandardMaterial({ map: tex.film, roughness: 0.45, metalness: 0.1, envMap: tex.env, envMapIntensity: 0.4 });
      add(this.root, roll, [side, face, side], { interior: true });
      const core = new THREE.CylinderGeometry(rcore, rcore, hf + 0.01, 32, 1, true);
      core.translate(0, t + hf / 2 + 0.003, 0);
      add(this.root, core, plastic(0xdedad2), { interior: true });
      add(this.root, disc(rcore, t + hf + 0.007), plastic(0xdedad2), { interior: true });
      add(this.root, disc(rcore * 0.55, t + hf + 0.009), plastic(0x101010), { interior: true });
    }

    // lid (origin: the centre of its top): photo on the top and the rolled rim, wall, bottom bead, inside
    const lid = (this.lid = new THREE.Group());
    this.root.add(lid);
    const psi = Array.from({ length: 7 }, (_, i) => (i / 6) * Math.PI / 2);
    add(lid, projectUv(disc(R - rr, 0), R), top);
    add(lid, projectUv(lathe(psi.map((a) => [R - rr + rr * Math.cos(a), -rr + rr * Math.sin(a)])), R), top);
    add(lid, lathe([[R, -lidH], [R, -rr]]), lidWall);
    if (tin) add(lid, bead(R - t * 0.3, t * 0.9, -lidH + t * 0.9), lidWall, { cast: false });
    add(lid, lathe([[R - t, -t], [R - t, -lidH]]), inner, { interior: true });
    add(lid, disc(R - t, -t, false), inner, { interior: true });

    // loading look: circles at the lid's top and bottom edge, the base's top and bottom, a few verticals
    this.wires = [
      new THREE.LineSegments(wireRing(R, [[R, -lidH], [R, 0]], 8), this.wireMaterial),
      new THREE.LineSegments(wireRing(R, [[Rb, 0], [Rb, Hb - lidH]], 8), this.wireMaterial),
    ];
    lid.add(this.wires[0]);
    this.root.add(this.wires[1]);
    this.vis();
  }

  vis() {
    for (const [m, interior] of this.parts) m.visible = this.faceOn && !(interior && this.closed);
    for (const w of this.wires) w.visible = this.wireOn;
  }

  setFold(t) {
    const closed = t >= 0.999;
    if (closed !== this.closed) {
      this.closed = closed;
      this.vis();
    }
    const { R, Rb, h, lidH } = this.g;
    const k = 1 - clamp01(t);
    const up = ease(clamp01(k / 0.35));
    const across = ease(clamp01((k - 0.35) / 0.45));
    const down = ease(clamp01((k - 0.8) / 0.2));
    const lift = lidH + 0.15 * R + 0.04; // the lid's edge clears the base's rim (and its tilt) on the way across
    const x = across * (Rb + R + Math.max(0.06, 0.12 * R));
    this.lid.position.set(x, h + up * lift - down * (h + lift - lidH), 0);
    this.lid.rotation.set(0, 0, -Math.sin(Math.PI * across) * 0.1);
    // centred across like the cartons; standing on the ground (archive) or centred on the closed item (drops)
    const cx = (Math.min(-Rb, x - R) + Math.max(Rb, x + R)) / 2;
    this.root.position.set(-cx, this.centered ? -h / 2 : 0, 0);
    this.root.updateMatrixWorld(true);
  }
}

// the model for a boxes.json entry: a foldable carton, or a round tin / canister ("model": "round")
export const makeModel = (info, opts) => (info.model === 'round' ? new RoundModel(info, opts) : new BoxModel(info, opts));

// closed size of an item (fold 1, standing), from its geometry alone
export function closedDims(info) {
  const m = makeModel(info);
  m.setFold(1);
  const s = m.bounds().getSize(new THREE.Vector3());
  m.dispose();
  return [s.x, s.y, s.z];
}

// what the fold slider does to an item: folds a carton, takes a tin's lid off
export const foldLabel = (info) => (info.model === 'round' ? 'Lid' : 'Fold');

// "Konica Konica Color II" -> "Konica Color II": the brand only when the product name doesn't start with it
export const boxName = (b) => (b.product.toLowerCase().startsWith(`${b.brand.toLowerCase()} `) ? b.product : `${b.brand} ${b.product}`);

// a film item's label (label.js, label-style.js register): "ILFORD HP5 PLUS" / "120 · ISO 400 · EXP 2026-09";
// bulk film: "KONICA COLOR II" / "35MM BULK · ISO 100 · EXP 1985-01"
export const boxLabel = (b) => ({
  title: boxName(b).toUpperCase(),
  subtitle: labelLine(b.subtype === 'Bulk Roll' ? `${b.format} bulk` : b.format, b.iso && `ISO ${b.iso}`, b.expiry && `exp ${b.expiry}`),
});
