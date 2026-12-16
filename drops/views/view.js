// Base of the drops page's views (timeline, shipment, pack, box): one world, four levels of looking at it. A view
// is a focus (w: week, p: pack, b: film box, -1 = none) plus what the URL asked for on arrival (t, replay, fold, az,
// el; not carried over when browsing). Each level's module also exports a static stage(sc, from, to, ctx) that sets
// that level's tweens for the view `to` (every transition runs all four, in order: one world).
import { OFF_MS } from '../scene.js';

export class View {
  constructor(sc, { w, p = 0, b = -1, ...arrival } = {}) {
    this.sc = sc;
    this.w = w;
    this.p = p;
    this.b = b;
    Object.assign(this, { t: null, replay: false, fold: null, az: null, el: null }, arrival);
  }

  get week() {
    return this.sc.weeks[this.w];
  }

  get pack() {
    return this.week.packs[this.p];
  }

  get key() {
    return `${this.depth}|${this.w}|${this.p}|${this.b}`;
  }

  // a view of the same kind with another focus
  with(focus) {
    return new this.constructor(this.sc, { w: this.w, p: this.p, b: this.b, ...focus });
  }

  enter() {}
  exit() {}
  parent() {
    return null;
  }
  inspect() {
    return null;
  }
  focused() {
    return this.items()[this.index] ?? null;
  }
  focus(item) {
    return this.focusAt(item.index);
  }
  // the focused item is inspected, another one gets the focus
  onSelect(item) {
    return item.index === this.index ? this.inspect() : this.focus(item);
  }
  // ←/→ along the row
  move(d) {
    const n = this.items().length;
    return n ? this.focusAt(clamp(this.index + d, n)) : null;
  }
  stageBox() {
    return this.framing();
  }
  // the slider + Play button of this view ({ label, value, set(v), play(), playText }), or null
  control() {
    return null;
  }

  // an item descriptor (docs/architecture.md): tapping it (or its label) does what selecting it in the view does
  item(d) {
    d.activate = this.onSelect(d) ? () => this.sc.router.go(this.onSelect(d)) : null;
    return d;
  }
}

export const clamp = (i, n) => Math.min(n - 1, Math.max(0, i));

// on stage (1) or glided off (0); returns true when it starts leaving. ctx.still: at once. Coming back can wait.
export function onStage(tw, on, ctx, delay = 0) {
  if (tw.to === (on ? 1 : 0) && !ctx.still) return false;
  tw.set(on ? 1 : 0, OFF_MS, ctx.still, on ? delay : 0);
  return !on;
}

// does the ray meet a visible mesh of `root` (not under any of the `skip` objects)?
export function hits(raycaster, root, skip = []) {
  const visible = (o) => {
    for (; o; o = o.parent) if (!o.visible || skip.includes(o)) return false;
    return true;
  };
  return raycaster.intersectObject(root, true).some((h) => h.object.isMesh && visible(h.object));
}

// things that have left the stage can't be picked; the nav object of what was hit
export function navOf(o) {
  for (let q = o; q; q = q.parent) if (!q.visible) return null;
  for (; o; o = o.parent) if (o.userData.nav) return o.userData.nav;
  return null;
}
