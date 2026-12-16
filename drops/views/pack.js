// Pack: one daily pack brought forward to the front and opened, its film boxes taken out into rows in front of it
// (a sealed pack only comes forward); browse the film boxes (b = -1: the whole display), inspect one.
import * as THREE from 'three';
import { boxLabel } from '../../viewer.js';
import { PACK_SECONDS, smooth, stageT } from '../scene.js';
import { labelLine } from '../../label-style.js';
import { View, clamp, hits, onStage } from './view.js';
import { packItem } from './shipment.js';

// how far a pack opens when it is inspected (sealed ones are only brought forward)
export const packTarget = (p) => (p.sealed ? 0.15 : 1);

// a film box of a pack as an item; the pack's carton (and its slots) is remade when it is sharpened, so everything
// follows the current slot
export function filmBoxItem(view, p, i) {
  const { sc } = view;
  const slot = () => p.obj.slots[i];
  return view.item({
    id: slot().id, kind: 'filmBox', index: i,
    get object3D() {
      return slot().holder;
    },
    anchor: () => slot().model?.bounds() ?? sc.worldOf(slot().holder, new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(...slot().dims))),
    label: () => boxLabel(sc.boxById.get(slot().id)),
  });
}

export class Pack extends View {
  get id() {
    return 'pack';
  }
  get depth() {
    return 2;
  }
  get index() {
    return this.b;
  }
  get slot() {
    return this.pack.obj.slots?.[this.b] ?? null;
  }
  focusAt(i) {
    return this.with({ b: i });
  }
  // from the whole display, ← / → start at the last / first film box
  move(d) {
    const n = this.items().length;
    if (!n) return null;
    return this.focusAt(this.b < 0 ? (d > 0 ? 0 : n - 1) : clamp(this.b + d, n));
  }
  inspect() {
    const p = this.pack;
    return !p.sealed && p.tw.value > 0.95 ? new this.sc.views.Box(this.sc, { w: this.w, p: this.p, b: Math.max(0, this.b) }) : null;
  }
  parent() {
    return new this.sc.views.Shipment(this.sc, { w: this.w, p: this.p });
  }

  items() {
    const p = this.pack;
    return p.sealed ? [] : p.obj.slots.map((s, i) => filmBoxItem(this, p, i));
  }
  // the whole display: an opened pack is its carton (selecting it packs up, like tapping the carton); a sealed one
  // only the pack
  focused() {
    if (this.b >= 0) return super.focused();
    return this.pack.sealed ? packItem(this, this.pack, -1) : this.cartonItem();
  }

  title() {
    const slot = this.slot;
    if (!slot) return this.pack.title;
    const b = this.sc.boxById.get(slot.id);
    return `${b.brand} ${b.product}`;
  }

  url() {
    const p = this.pack;
    if (p.sealed) return new URLSearchParams({ week: this.week.week.id, sealed: p.day.date });
    const q = new URLSearchParams({ release: p.release.id });
    if (this.slot) q.set('at', this.slot.id);
    return q;
  }

  // the whole display: the pack where it is now (slot, row, on its way forward), widening to its contents spaced out
  // in front; a film box: it with its neighbours
  framing(i = null) {
    const { sc } = this;
    const p = this.pack;
    if ((i ?? this.b) < 0) {
      const s = p.tw.value;
      const g = p.group;
      const at = (pos) => new THREE.Box3().setFromCenterAndSize(pos.clone().setY(pos.y + p.half.y / 2), p.half.clone().multiplyScalar(2));
      const path = p.box().union(at(g.stagePos)).expandByScalar(0.8);
      const open = (p.obj.extent ? p.obj.extent(stageT(s, 0.15, 1)) : p.obj.box(false).expandByScalar(1)).translate(g.stagePos);
      const k = smooth(stageT(s, 0.15, 0.7));
      path.min.lerp(open.min, k);
      path.max.lerp(open.max, k);
      return sc.worldBox(g.root, path);
    }
    return this.slotBox(i).expandByScalar(1.8);
  }
  slotBox(i = null) {
    const slot = this.pack.obj.slots[i ?? this.b];
    return this.sc.worldBox(slot.holder, new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(...slot.dims)));
  }
  stageBox() {
    return this.framing(-1);
  }

  // a film box out in the rows, else (pack level, opened) the carton behind them (film boxes win)
  pick(raycaster) {
    const p = this.pack;
    if (p.sealed || !p.obj.pick) return null;
    const i = p.obj.pick(raycaster);
    if (i >= 0) return this.items()[i];
    const holders = p.obj.slots.map((s) => s.holder);
    return this.depth === 2 && hits(raycaster, p.root, holders) ? this.cartonItem() : null;
  }

  // the opened carton: selecting it packs the film boxes back up and goes back to the shipment (what Back does)
  cartonItem() {
    const { sc } = this;
    const p = this.pack;
    const carton = () => p.obj.carton ?? p.obj;
    return {
      id: `${p.day.date}/carton`, kind: 'carton', back: true,
      get object3D() {
        return p.root;
      },
      anchor: () => sc.worldOf(p.root, carton().box(carton().t > 0.1)),
      label: () => ({ title: p.day.date, subtitle: labelLine(`${p.day.skin} pack`, 'close') }),
      activate: () => sc.router.back(),
    };
  }

  // the open slider: drag the opening, Play closes / reopens it
  control() {
    const p = this.pack;
    if (p.sealed) return null;
    const { sc } = this;
    return {
      label: 'Open',
      get value() {
        return p.tw.value;
      },
      set: (v) => p.tw.set(v, 0, true),
      play: () => {
        const to = p.tw.value > 0.5 ? 0.3 : 1;
        p.tw.set(to, PACK_SECONDS * 1000 * Math.abs(to - p.tw.value));
        sc.checkCollisions(`play ${sc.router.href()}`);
      },
      playText: (v) => (v > 0.5 ? 'Close' : 'Open'),
    };
  }

  // a new pack: its full-resolution carton, its film boxes (wireframes, then medium textures)
  enter(from) {
    const prev = from?.depth >= 2 ? from.pack : null;
    if (this.pack === prev) return;
    this.sc.sharpen(this.pack);
    if (!this.pack.sealed) this.sc.loadPackModels(this.pack);
  }

  // The inspected pack hops forward and opens (after it is out of the shipper); the others close and go back to the
  // row. The shipper and the sibling packs leave the stage (packs still in the shipper ride along with it), sideways
  // away from the inspected one. Media frames (`t`): bring forward + open 0.28-1; the shipper and the other packs
  // stay while this pack comes out and leave 0.28-0.42.
  static stage(sc, from, to, ctx) {
    const t = to.t ?? null;
    for (const g of sc.weeks) {
      for (const p of g.packs) {
        const on = to.depth >= 2 && p === to.pack;
        const target = on ? (t !== null ? stageT(t, 0.28, 1) : packTarget(p)) : 0;
        if (p.tw.to === target && !ctx.immediate && t === null) continue;
        const dist = Math.abs(target - p.tw.value);
        const outLeft = p.out.to === 1 ? Math.max(0, p.out.start + p.out.dur - performance.now()) : 0;
        p.tw.set(target, (on ? PACK_SECONDS : PACK_SECONDS * 0.35) * 1000 * dist, ctx.still || (on && t !== null), on ? outLeft + 100 : 0);
      }
    }
    sc.weeks.forEach((g, wi) => {
      const here = wi === to.w;
      onStage(g.shipOn, !here || to.depth <= 1, ctx);
      for (const p of g.packs) {
        const focused = here && to.depth >= 2 && p === to.pack;
        if (onStage(p.on, !here || to.depth <= 1 || focused, ctx)) p.awayDir = Math.sign(p.row.x - to.pack.row.x) || 1;
      }
    });
    if (t !== null && to.depth >= 2) {
      const away = 1 - stageT(t, 0.28, 0.42);
      to.week.shipOn.set(away, 0, true);
      for (const q of to.week.packs) if (q !== to.pack) q.on.set(away, 0, true);
    }
  }
}
Pack.prototype.camera = { az: 18, el: 32, fog: [1.05, 2.4], margin: 1.15 };
