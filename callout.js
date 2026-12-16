// Floating label for the selected thing, shared by both pages: a small HTML label next to it in the canvas,
// anchored in 3D on top of the object (or below it when flipped), with a leader line: an underline along the
// label's edge facing the object and, from the end of it nearest the object, a connector to a dot on the object.
// Placed above, below or beside the object, whichever stays on screen and covers neither the object nor the
// page's controls. Its position is updated right after each render (render on demand: no frames of its own). It
// shows with a short fade + rise and hides at once (or fades out, `hide({ fade: true })`).
import * as THREE from 'three';

const EDGE = 10;   // px kept clear of the viewport edges and the page's controls
const GAP = 10;    // between the label and the object
const OFF = 16;    // horizontal offset of the label's near end from the anchor
const SIDES = ['ne', 'nw', 'se', 'sw', 'e', 'w'];

const CSS = `
.callout { position: fixed; inset: 0; pointer-events: none; z-index: 1; opacity: 0; transform: translateY(4px); visibility: hidden; }
.callout.on { opacity: 1; transform: none; visibility: visible; transition: opacity 150ms ease-out, transform 150ms ease-out; }
.callout.fade { visibility: visible; transition: opacity 400ms ease-in, transform 400ms ease-in; }
.callout.off { visibility: hidden !important; }
.callout svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.callout path { fill: none; stroke: #222; stroke-width: 1; }
.callout circle { fill: #222; }
.callout .tag { position: absolute; left: 0; top: 0; box-sizing: border-box; max-width: min(280px, calc(100vw - 20px));
  padding: 3px 8px 4px; background: rgba(250,249,246,.94); box-shadow: 0 1px 3px rgba(0,0,0,.12);
  font: 12px/1.35 system-ui, sans-serif; color: #222; white-space: nowrap; }
.callout .tag b, .callout .tag span { display: block; overflow: hidden; text-overflow: ellipsis; }
.callout .tag b { font-weight: 600; font-size: 13px; }
.callout .tag span { color: #444; }
.callout.on .tag.act { pointer-events: auto; cursor: pointer; }
.noui .callout { display: none; }
@media (prefers-reduced-motion: reduce) { .callout, .callout.on, .callout.fade { transform: none; } }
`;

// "Ilford HP5 Plus" / "120 · ISO 400 · exp. 2026-09"
export const boxLabel = (b) => ({
  title: `${b.brand} ${b.product}`,
  line: [b.format, b.iso && `ISO ${b.iso}`, b.expiry && `exp. ${b.expiry}`].filter(Boolean).join(' · '),
});

// avoid: elements the label must not cover (hidden / zero-size ones are skipped); onActivate: tap / click on the
// label (only while the shown item says it can be activated)
export function createCallout(stage, { avoid = [], onActivate = null } = {}) {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.append(style);
  const root = document.createElement('div');
  root.className = 'callout';
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML = '<svg><path/><circle r="2.25"/></svg><div class="tag"><b></b><span></span></div>';
  document.body.append(root);
  const tag = root.querySelector('.tag');
  const path = root.querySelector('path');
  const dot = root.querySelector('circle');
  tag.addEventListener('click', () => tag.classList.contains('act') && onActivate?.());

  const { camera, renderer } = stage;
  let item = null;    // see show(); kept while fading out
  let on = false;
  let fadeEnd = 0;
  let size = null;    // label px size, measured when the content changes
  let blocked = [];   // screen rects of the controls, measured when shown / on resize
  let side = null;    // last placement, kept while it still fits (no flicker while orbiting)
  const v = new THREE.Vector3();

  const measure = () => {
    size = { w: tag.offsetWidth, h: tag.offsetHeight };
    blocked = avoid.map((e) => e?.getBoundingClientRect()).filter((r) => r && r.width && r.height);
  };
  addEventListener('resize', () => item && measure());

  // screen px of a world point; null if it is behind the camera
  function screen(x, y, z) {
    v.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
    if (v.z > -camera.near) return null;
    v.applyMatrix4(camera.projectionMatrix);
    const c = renderer.domElement;
    return { x: (v.x + 1) / 2 * c.clientWidth, y: (1 - v.y) / 2 * c.clientHeight };
  }
  const overlap = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0), up = new THREE.Vector3(0, 1, 0);
  const shown = (o) => {
    for (; o; o = o.parent) if (!o.visible) return false;
    return true;
  };
  // y of the first visible surface of `obj` met going from (x, y, z) along dir (-1 down, 1 up); y if none
  function surface(obj, x, y, z, dir) {
    if (!obj) return y;
    ray.set(v.set(x, y - dir * 0.01, z), dir < 0 ? down : up);
    const hit = ray.intersectObject(obj, true).find((h) => h.object.isMesh && shown(h.object));
    return hit ? hit.point.y : y;
  }

  function update() {
    if (!item || (!on && performance.now() > fadeEnd)) return;
    camera.updateMatrixWorld(); // shown before the first render after a camera move
    const box = item.box();
    const o = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    for (let i = 0; i < 8; i++) {
      const p = screen(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
      if (!p) return root.classList.add('off');
      o.l = Math.min(o.l, p.x);
      o.r = Math.max(o.r, p.x);
      o.t = Math.min(o.t, p.y);
      o.b = Math.max(o.b, p.y);
    }
    // anchors: where a vertical line through the box's centre meets the object's top (bottom) surface; the box's
    // top (bottom) centre if it misses (a hang tab at the back would leave the dot in the air)
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
    const hit = item.hit?.();
    const top = screen(cx, surface(hit, cx, box.max.y, cz, -1), cz);
    const bottom = screen(cx, surface(hit, cx, box.min.y, cz, 1), cz);
    if (!top || !bottom) return root.classList.add('off');
    const c = renderer.domElement;
    const W = c.clientWidth, H = c.clientHeight;
    const { w, h } = size;
    // candidate placements: above (label's near end next to the anchor), below, beside; clamped to the screen
    const place = (s) => {
      let x, y;
      const a = s[0] === 's' ? bottom : top;
      if (s === 'ne' || s === 'se') x = a.x + OFF;
      else if (s === 'nw' || s === 'sw') x = a.x - OFF - w;
      else x = s === 'e' ? o.r + GAP : o.l - GAP - w;
      if (s[0] === 'n') y = Math.min(a.y, o.t) - GAP - h;
      else if (s[0] === 's') y = Math.max(a.y, o.b) + GAP;
      else y = a.y - h - GAP;
      const X = Math.min(W - EDGE - w, Math.max(EDGE, x));
      const Y = Math.min(H - EDGE - h, Math.max(EDGE, y));
      const r = { l: Math.round(X), t: Math.round(Y), r: Math.round(X) + w, b: Math.round(Y) + h };
      // pushed back on screen, covering the object or the controls; order of preference; the last side is kept
      let cost = Math.hypot(X - x, Y - y) / 40 + 4 * overlap(r, o) / (w * h) + SIDES.indexOf(s) * 0.01;
      const pad = { l: r.l - EDGE, t: r.t - EDGE, r: r.r + EDGE, b: r.b + EDGE };
      for (const u of blocked) cost += 8 * overlap(pad, { l: u.left, t: u.top, r: u.right, b: u.bottom }) / (w * h);
      return { s, r, a, cost: cost - (s === side ? 0.1 : 0) };
    };
    let best = null;
    for (const s of SIDES) {
      const c = place(s);
      if (!best || c.cost < best.cost) best = c;
    }
    side = best.s;
    const { r, a } = best;
    tag.style.transform = `translate(${r.l}px, ${r.t}px)`;
    // leader: along the label's edge facing the anchor, then from its nearer end to the anchor
    const below = a.y > r.b;
    const ey = below ? r.b - 0.5 : r.t + 0.5;
    const ex = Math.abs(a.x - r.l) <= Math.abs(a.x - r.r) ? r.l : r.r;
    path.setAttribute('d', `M${r.l} ${ey}H${r.r}M${ex} ${ey}L${a.x.toFixed(1)} ${a.y.toFixed(1)}`);
    dot.setAttribute('cx', a.x.toFixed(1));
    dot.setAttribute('cy', a.y.toFixed(1));
    root.classList.remove('off');
  }
  stage.onRender(update);

  return {
    get shown() {
      return on;
    },
    // show an item: { title, line, box: () => world Box3, hit: () => Object3D the dot sits on (optional), active:
    // tap activates it }; fades + rises in
    show(next) {
      on = true;
      item = next;
      tag.querySelector('b').textContent = next.title;
      tag.querySelector('span').textContent = next.line;
      tag.classList.toggle('act', !!next.active);
      side = null;
      measure();
      root.classList.remove('fade');
      update();
      root.getBoundingClientRect(); // start the transition from the hidden state
      root.classList.add('on');
      stage.invalidate();
    },
    // at once, or fading out
    hide({ fade = false } = {}) {
      if (!on) return;
      on = false;
      fadeEnd = fade ? performance.now() + 400 : 0;
      root.classList.toggle('fade', fade);
      root.classList.remove('on');
    },
  };
}
