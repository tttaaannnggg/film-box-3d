// Floating labels for things in a three.js scene, shared by both pages. Knows nothing about what it labels: an item
// is { id, kind, object3D, anchor() -> world Box3 | Vector3, label() -> { title, subtitle } | null, activate? }.
//
// A label is a small HTML tag next to the item, with a leader line: an underline along the tag's edge facing the
// item and, from the end of it nearest the item, a connector to a dot on the item. For a Box3 anchor the dot sits
// where a vertical line through the box's centre meets the top (bottom when the tag is below) of object3D's visible
// meshes (the box's top centre if it misses); a Vector3 anchor is the dot itself. Labels are plain text (no panel,
// no halo): they stay legible by sitting over empty background. The tag goes above, below or beside the item,
// wherever it stays on screen and covers neither the item, the other things on stage (`obstacles`) nor the `avoid`
// elements (a bottom bar ...), else on the clear spot nearest the item; it keeps its place while that still fits
// (no flicker while orbiting). Positions are updated by update(), called right after each render (render on demand:
// no frames of its own). A label fades + rises in, hides at once or fades out. Several labels can be up at once
// (show(item, { id })), e.g. a pinned one and a hover one.
import * as THREE from 'three';
import { LABEL_STYLE, ink, labelCssVars } from './label-style.js';

const SIDES = { auto: ['ne', 'nw', 'ne+', 'nw+', 'se', 'sw', 'e', 'w'], above: ['ne', 'nw', 'ne+', 'nw+'], below: ['se', 'sw'] };

const CSS = `
.flabel { position: fixed; inset: 0; pointer-events: none; z-index: 1; opacity: 0; transform: translateY(var(--flabel-rise)); visibility: hidden; }
.flabel.on { opacity: 1; transform: none; visibility: visible; transition: opacity var(--flabel-in) ease-out, transform var(--flabel-in) ease-out; }
.flabel.fade { visibility: visible; transition: opacity var(--flabel-out) ease-in, transform var(--flabel-out) ease-in; }
.flabel.off { visibility: hidden !important; }
.flabel svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.flabel path { fill: none; stroke: var(--flabel-line); stroke-width: var(--flabel-width); }
.flabel circle { fill: var(--flabel-line); }
.flabel .tag { position: absolute; left: 0; top: 0; box-sizing: border-box; max-width: min(300px, calc(100vw - 20px));
  padding: 1px 2px 4px; font-family: var(--lbl-font); white-space: nowrap; }
.flabel .tag b, .flabel .tag span { display: block; overflow: hidden; text-overflow: ellipsis; }
.flabel .tag b { font-size: var(--lbl-title-size); line-height: 1.2; font-weight: var(--lbl-title-weight); letter-spacing: var(--lbl-title-track); color: var(--lbl-title-color); }
.flabel .tag span { font-size: var(--lbl-sub-size); line-height: 1.35; font-weight: var(--lbl-sub-weight); letter-spacing: var(--lbl-sub-track); color: var(--lbl-sub-color); }
.flabel.on .tag.act { pointer-events: auto; cursor: pointer; }
.noui .flabel { display: none; }
`;
let styled = false;

// container: where the labels go (fixed over the viewport); canvas: the renderer's canvas (its size maps the
// projection to px); requestRender: ask for a frame (render on demand); obstacles: () => world Box3s of the other
// things on stage (labels keep off them); avoid: elements to keep clear of (hidden / zero-size ones are skipped);
// margin: px from the viewport edges and those elements; gap: px between tag and item; offset: px from the dot to
// the tag's near end; placement: 'auto' | 'above' | 'below'; text: { title, subtitle } px sizes; line: { color,
// width, dot radius }; fade: { in, out } ms and rise px; reducedMotion: a MediaQueryList (no rise while it
// matches). The look (typography, rule colour) is label-style.js, shared with the ground labels.
export function createLabeller({
  container = document.body, camera, canvas, requestRender = () => {}, obstacles = () => [], avoid = [], margin = 10,
  gap = 10, offset = 16, placement = 'auto', text = {}, line = {}, fade = {},
  reducedMotion = matchMedia('(prefers-reduced-motion: reduce)'),
} = {}) {
  if (!styled) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    styled = true;
  }
  const { color = ink(LABEL_STYLE.rule.alpha), width = 1, dot = 2 } = line;
  const vars = labelCssVars(text);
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

  // screen rect of a world box; null if any of it is behind the camera
  function rectOf(b) {
    const r = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    for (let i = 0; i < 8; i++) {
      const p = screen(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z);
      if (!p) return null;
      r.l = Math.min(r.l, p.x);
      r.r = Math.max(r.r, p.x);
      r.t = Math.min(r.t, p.y);
      r.b = Math.max(r.b, p.y);
    }
    return r;
  }

  // Where the tag goes: over empty background if at all possible (plain text, no panel: legible by where it sits).
  // Candidates: above (its near end next to the dot), below, beside the item; above again, lifted clear of the
  // things standing behind it. Each is scored for being pushed back on screen, covering the item, covering other
  // things on stage (obstacles), covering the avoided elements, its distance from the item and the order of
  // preference; the last choice is kept while it still fits. If every candidate covers something, the clear spot
  // nearest the item wins (searched on a grid).
  function place(L) {
    const { root, item } = L;
    if (!item || (!L.on && performance.now() > L.fadeEnd)) return;
    camera.updateMatrixWorld(); // shown before the first render after a camera move
    const a0 = item.anchor();
    const point = a0.isVector3;
    if (point) box.setFromCenterAndSize(a0, v.set(0, 0, 0));
    else box.copy(a0);
    const o = rectOf(box);
    if (!o) return root.classList.add('off');
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
    const obj = point ? null : item.object3D;
    const top = screen(cx, surface(obj, cx, box.max.y, cz, -1), cz);
    const bottom = screen(cx, surface(obj, cx, box.min.y, cz, 1), cz);
    if (!top || !bottom) return root.classList.add('off');
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const { w, h } = L.size;
    const things = [];
    for (const b of obstacles()) {
      const r = rectOf(b);
      if (r && r.r > 0 && r.l < W && r.b > 0 && r.t < H) things.push(r);
    }
    const fit = (x, y) => {
      const X = Math.min(W - margin - w, Math.max(margin, x));
      const Y = Math.min(H - margin - h, Math.max(margin, y));
      return { X, Y, r: { l: Math.round(X), t: Math.round(Y), r: Math.round(X) + w, b: Math.round(Y) + h } };
    };
    // covered area, in tag areas: the item, other things, the avoided elements (with the margin around them)
    const covers = (r) => {
      let item = overlap(r, o), other = 0, ui = 0;
      for (const q of things) other += overlap(r, q);
      const pad = { l: r.l - margin, t: r.t - margin, r: r.r + margin, b: r.b + margin };
      for (const u of L.blocked) ui += overlap(pad, { l: u.left, t: u.top, r: u.right, b: u.bottom });
      return { item: item / (w * h), other: Math.max(0, other - item) / (w * h), ui: ui / (w * h) };
    };
    // above, lifted until it clears whatever stands behind it (up to the screen's top)
    const lifted = (x) => {
      let y = Math.min(top.y, o.t) - gap - h;
      for (let n = 0; n < 8; n++) {
        const r = { l: x, t: y, r: x + w, b: y + h };
        const hit = things.find((q) => overlap(r, q) > 0);
        if (!hit) break;
        y = hit.t - gap - h;
      }
      return y;
    };
    const candidate = (s) => {
      let x, y;
      const a = s[0] === 's' ? bottom : top;
      if (s.startsWith('ne') || s === 'se') x = a.x + offset;
      else if (s.startsWith('nw') || s === 'sw') x = a.x - offset - w;
      else x = s === 'e' ? o.r + gap : o.l - gap - w;
      if (s === 'ne+' || s === 'nw+') y = lifted(x);
      else if (s[0] === 'n') y = Math.min(a.y, o.t) - gap - h;
      else if (s[0] === 's') y = Math.max(a.y, o.b) + gap;
      else y = a.y - h - gap;
      const { X, Y, r } = fit(x, y);
      const c = covers(r);
      const far = Math.hypot((r.l + r.r) / 2 - a.x, (r.t + r.b) / 2 - a.y) / 400;
      const cost = Math.hypot(X - x, Y - y) / 40 + 4 * c.item + 3 * c.other + 8 * c.ui + far + sides.indexOf(s) * 0.01;
      return { s, r, a, clear: c.item + c.other + c.ui === 0, cost: cost - (s === L.side ? 0.1 : 0) };
    };
    let best = null;
    for (const s of sides) {
      const c = candidate(s);
      if (!best || c.cost < best.cost) best = c;
    }
    if (!best.clear) best = clearSpot(L, { top, bottom, covers, fit }) ?? best;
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

  // the clear spot nearest the item (a grid over the screen); the last one is kept (relative to the dot) while it
  // stays clear, so the tag doesn't hop around while orbiting. null if nothing is clear.
  function clearSpot(L, { top, bottom, covers, fit }) {
    const { w, h } = L.size;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const at = (x, y) => {
      const { r } = fit(x, y);
      const c = covers(r);
      if (c.item + c.other + c.ui > 0) return null;
      const a = (r.t + r.b) / 2 < top.y ? top : bottom;
      return { s: 'grid', r, a, clear: true, d: Math.hypot(Math.max(r.l - a.x, 0, a.x - r.r), Math.max(r.t - a.y, 0, a.y - r.b)) };
    };
    if (L.side === 'grid' && L.grid) {
      const kept = at(top.x + L.grid.dx, top.y + L.grid.dy);
      if (kept) return kept;
    }
    let best = null;
    const step = 12;
    for (let y = margin; y <= H - margin - h; y += step) {
      for (let x = margin; x <= W - margin - w; x += step) {
        const c = at(x, y);
        if (c && (!best || c.d < best.d)) best = c;
      }
    }
    if (best) L.grid = { dx: best.r.l - top.x, dy: best.r.t - top.y };
    return best;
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
