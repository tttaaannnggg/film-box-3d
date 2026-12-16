// Floating labels for things in a three.js scene, shared by both pages. Knows nothing about what it labels: an item
// is { id, kind, object3D, anchor() -> world Box3 | Vector3, label() -> { title, subtitle } | null, activate? }.
//
// A label is a small HTML tag next to the item, with a leader line: an underline along the tag's edge facing the
// item and, from the end of it nearest the item, a connector to a dot on the item. For a Box3 anchor the dot sits
// where a vertical line through the box's centre meets the top (bottom when the tag is below) of object3D's visible
// meshes (the box's top centre if it misses); a Vector3 anchor is the dot itself. The tag goes above, below or beside
// the item, whichever stays on screen and covers neither the item nor the `avoid` elements (a bottom bar ...), and
// keeps its side while that still fits (no flicker while orbiting). Positions are updated by update(), called right
// after each render (render on demand: no frames of its own). A label fades + rises in, hides at once or fades out.
// Several labels can be up at once (show(item, { id })), e.g. a pinned one and a hover one.
import * as THREE from 'three';
import { LABEL_STYLE, ink, labelCssVars } from './label-style.js';

const SIDES = { auto: ['ne', 'nw', 'se', 'sw', 'e', 'w'], above: ['ne', 'nw'], below: ['se', 'sw'] };

const CSS = `
.flabel { position: fixed; inset: 0; pointer-events: none; z-index: 1; opacity: 0; transform: translateY(var(--flabel-rise)); visibility: hidden; }
.flabel.on { opacity: 1; transform: none; visibility: visible; transition: opacity var(--flabel-in) ease-out, transform var(--flabel-in) ease-out; }
.flabel.fade { visibility: visible; transition: opacity var(--flabel-out) ease-in, transform var(--flabel-out) ease-in; }
.flabel.off { visibility: hidden !important; }
.flabel svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; filter: var(--lbl-line-halo); }
.flabel path { fill: none; stroke: var(--flabel-line); stroke-width: var(--flabel-width); }
.flabel circle { fill: var(--flabel-line); }
.flabel .tag { position: absolute; left: 0; top: 0; box-sizing: border-box; max-width: min(300px, calc(100vw - 20px));
  padding: 1px 2px 4px; font-family: var(--lbl-font); white-space: nowrap; text-shadow: var(--lbl-halo);
  -webkit-text-stroke: 3px var(--lbl-stroke); paint-order: stroke fill; }
.flabel .tag span { -webkit-text-stroke-width: 2.5px; }
.flabel .tag b, .flabel .tag span { display: block; overflow: hidden; text-overflow: ellipsis; }
.flabel .tag b { font-size: var(--lbl-title-size); line-height: 1.2; font-weight: var(--lbl-title-weight); letter-spacing: var(--lbl-title-track); color: var(--lbl-title-color); }
.flabel .tag span { font-size: var(--lbl-sub-size); line-height: 1.35; font-weight: var(--lbl-sub-weight); letter-spacing: var(--lbl-sub-track); color: var(--lbl-sub-color); }
.flabel.on .tag.act { pointer-events: auto; cursor: pointer; }
.noui .flabel { display: none; }
`;
let styled = false;

// container: where the labels go (fixed over the viewport); canvas: the renderer's canvas (its size maps the
// projection to px); requestRender: ask for a frame (render on demand); avoid: elements to keep clear of (hidden /
// zero-size ones are skipped); margin: px from the viewport edges and those elements; gap: px between tag and item;
// offset: px from the dot to the tag's near end; placement: 'auto' | 'above' | 'below'; text: { title, subtitle }
// px sizes; line: { color, width, dot radius }; fade: { in, out } ms and rise px; reducedMotion: a MediaQueryList
// (no rise while it matches). The look (typography, halo, rule colour) is label-style.js, shared with the ground
// labels.
export function createLabeller({
  container = document.body, camera, canvas, requestRender = () => {}, avoid = [], margin = 10, gap = 10, offset = 16,
  placement = 'auto', text = {}, line = {}, fade = {}, reducedMotion = matchMedia('(prefers-reduced-motion: reduce)'),
} = {}) {
  if (!styled) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    styled = true;
  }
  const { color = ink(LABEL_STYLE.rule.alpha), width = 1, dot = 2 } = line;
  const vars = `${labelCssVars(text)};--lbl-line-halo:drop-shadow(0 0 0.75px rgba(${LABEL_STYLE.paper}, 0.95)) drop-shadow(0 0 1px rgba(${LABEL_STYLE.paper}, 0.7))`;
  const { in: fadeIn = 150, out: fadeOut = 400, rise = 4 } = fade;
  const sides = SIDES[placement] ?? SIDES.auto;
  const labels = new Map(); // id -> label

  const v = new THREE.Vector3();
  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0), up = new THREE.Vector3(0, 1, 0);
  const box = new THREE.Box3();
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
  // screen px of a world point; null if it is behind the camera
  function screen(x, y, z) {
    v.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
    if (v.z > -camera.near) return null;
    v.applyMatrix4(camera.projectionMatrix);
    return { x: (v.x + 1) / 2 * canvas.clientWidth, y: (1 - v.y) / 2 * canvas.clientHeight };
  }
  const overlap = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
  const avoided = () => [avoid].flat().map((e) => e?.getBoundingClientRect()).filter((r) => r && r.width && r.height);

  function make() {
    const root = document.createElement('div');
    root.className = 'flabel';
    root.setAttribute('aria-hidden', 'true'); // the item itself carries the accessible name
    root.style.cssText = `--flabel-in:${fadeIn}ms;--flabel-out:${fadeOut}ms;--flabel-line:${color};--flabel-width:${width};${vars}`;
    root.innerHTML = `<svg><path/><circle r="${dot}"/></svg><div class="tag"><b></b><span></span></div>`;
    container.append(root);
    const L = {
      root, tag: root.querySelector('.tag'), path: root.querySelector('path'), dot: root.querySelector('circle'),
      item: null, on: false, fadeEnd: 0, size: null, blocked: [], side: null,
    };
    L.tag.addEventListener('click', () => L.on && L.item?.activate?.());
    return L;
  }
  function measure(L) {
    L.size = { w: L.tag.offsetWidth, h: L.tag.offsetHeight };
    L.blocked = avoided();
  }
  addEventListener('resize', () => {
    for (const L of labels.values()) if (L.on) measure(L);
  });

  function place(L) {
    const { root, item } = L;
    if (!item || (!L.on && performance.now() > L.fadeEnd)) return;
    camera.updateMatrixWorld(); // shown before the first render after a camera move
    const a0 = item.anchor();
    const point = a0.isVector3;
    if (point) box.setFromCenterAndSize(a0, v.set(0, 0, 0));
    else box.copy(a0);
    const o = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    for (let i = 0; i < 8; i++) {
      const p = screen(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
      if (!p) return root.classList.add('off');
      o.l = Math.min(o.l, p.x);
      o.r = Math.max(o.r, p.x);
      o.t = Math.min(o.t, p.y);
      o.b = Math.max(o.b, p.y);
    }
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
    const obj = point ? null : item.object3D;
    const top = screen(cx, surface(obj, cx, box.max.y, cz, -1), cz);
    const bottom = screen(cx, surface(obj, cx, box.min.y, cz, 1), cz);
    if (!top || !bottom) return root.classList.add('off');
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const { w, h } = L.size;
    // candidate placements: above (the tag's near end next to the dot), below, beside; clamped to the screen
    const candidate = (s) => {
      let x, y;
      const a = s[0] === 's' ? bottom : top;
      if (s === 'ne' || s === 'se') x = a.x + offset;
      else if (s === 'nw' || s === 'sw') x = a.x - offset - w;
      else x = s === 'e' ? o.r + gap : o.l - gap - w;
      if (s[0] === 'n') y = Math.min(a.y, o.t) - gap - h;
      else if (s[0] === 's') y = Math.max(a.y, o.b) + gap;
      else y = a.y - h - gap;
      const X = Math.min(W - margin - w, Math.max(margin, x));
      const Y = Math.min(H - margin - h, Math.max(margin, y));
      const r = { l: Math.round(X), t: Math.round(Y), r: Math.round(X) + w, b: Math.round(Y) + h };
      // pushed back on screen, covering the item or the avoided elements; order of preference; the last side is kept
      let cost = Math.hypot(X - x, Y - y) / 40 + 4 * overlap(r, o) / (w * h) + sides.indexOf(s) * 0.01;
      const pad = { l: r.l - margin, t: r.t - margin, r: r.r + margin, b: r.b + margin };
      for (const u of L.blocked) cost += 8 * overlap(pad, { l: u.left, t: u.top, r: u.right, b: u.bottom }) / (w * h);
      return { s, r, a, cost: cost - (s === L.side ? 0.1 : 0) };
    };
    let best = null;
    for (const s of sides) {
      const c = candidate(s);
      if (!best || c.cost < best.cost) best = c;
    }
    L.side = best.s;
    const { r, a } = best;
    L.tag.style.transform = `translate(${r.l}px, ${r.t}px)`;
    // leader: along the tag's edge facing the dot, then from its nearer end to the dot
    const below = a.y > r.b;
    const ey = below ? r.b - 0.5 : r.t + 0.5;
    const ex = Math.abs(a.x - r.l) <= Math.abs(a.x - r.r) ? r.l : r.r;
    L.path.setAttribute('d', `M${r.l} ${ey}H${r.r}M${ex} ${ey}L${a.x.toFixed(1)} ${a.y.toFixed(1)}`);
    L.dot.setAttribute('cx', a.x.toFixed(1));
    L.dot.setAttribute('cy', a.y.toFixed(1));
    root.classList.remove('off');
  }

  return {
    shown: (id = 'main') => !!labels.get(id)?.on,
    // label `item` (replacing what label `id` showed); fades + rises in. Nothing if item.label() is null.
    show(item, { id = 'main' } = {}) {
      const text = item.label();
      if (!text) return this.hide(id);
      const L = labels.get(id) ?? labels.set(id, make()).get(id);
      L.on = true;
      L.item = item;
      L.tag.querySelector('b').textContent = text.title;
      L.tag.querySelector('span').textContent = text.subtitle ?? '';
      L.tag.classList.toggle('act', !!item.activate);
      L.root.style.setProperty('--flabel-rise', `${reducedMotion?.matches ? 0 : rise}px`);
      L.side = null;
      measure(L);
      L.root.classList.remove('fade');
      place(L);
      L.root.getBoundingClientRect(); // start the transition from the hidden state
      L.root.classList.add('on');
      requestRender();
    },
    // at once, or fading out
    hide(id = 'main', { fade: out = false } = {}) {
      const L = labels.get(id);
      if (!L?.on) return;
      L.on = false;
      L.fadeEnd = out ? performance.now() + fadeOut : 0;
      L.root.classList.toggle('fade', out);
      L.root.classList.remove('on');
    },
    hideAll() {
      for (const id of labels.keys()) this.hide(id);
    },
    // after each render: follow the items
    update() {
      for (const L of labels.values()) place(L);
    },
  };
}
