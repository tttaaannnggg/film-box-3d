// Shipment: a week's master shipper opened, its daily packs taken out into a row in front of it; browse the packs,
// inspect one to bring it forward and open it.
import * as THREE from 'three';
import { LID_MS, OFF_MS, stageT } from '../scene.js';
import { labelLine } from '../../label-style.js';
import { View, hits, navOf } from './view.js';

// a pack as an item (the shipment's row, or the pack inspected as a whole); its carton is remade when it is
// sharpened, so object3D follows it
export function packItem(view, p, index) {
  const carton = () => p.obj.carton ?? p.obj;
  return view.item({
    id: p.day.date, kind: 'pack', index, sealed: p.sealed,
    get object3D() {
      return p.root;
    },
    anchor: () => view.sc.worldOf(p.root, carton().box(carton().t > 0.1)),
    label: () => p.label,
  });
}

export class Shipment extends View {
  get id() {
    return 'shipment';
  }
  get depth() {
    return 1;
  }
  get index() {
    return this.p;
  }
  focusAt(i) {
    return this.with({ p: i });
  }
  inspect() {
    return new this.sc.views.Pack(this.sc, { w: this.w, p: this.p });
  }
  parent() {
    return new this.sc.views.Timeline(this.sc, { w: this.w });
  }

  items() {
    return this.week.packs.map((p, i) => packItem(this, p, i));
  }

  title() {
    return this.pack.title;
  }

  url() {
    return new URLSearchParams({ week: this.week.week.id, day: this.pack.day.date });
  }

  // the focused pack is in the middle (the title names it), with its neighbours; landscape screens keep more of the
  // shipment in view, portrait ones zoom in on the pack
  framing(i = null) {
    const { sc } = this;
    const g = this.week;
    const k = i ?? this.p;
    const at = (j) => sc.worldBox(g.root, g.packs[j].box());
    const c = at(k).getCenter(new THREE.Vector3());
    const b = at(k);
    for (const j of [k - 1, k + 1]) if (g.packs[j]) b.union(at(j));
    b.expandByScalar(0.8);
    const all = sc.worldBox(g.root, g.box());
    const toAll = sc.stage.camera.aspect < 1 ? 0 : 0.45;
    b.min.lerp(all.min, toAll);
    b.max.lerp(all.max, toAll);
    // recentred on the pack, same extent
    const hx = Math.max(b.max.x - c.x, c.x - b.min.x), hz = Math.max(b.max.z - c.z, c.z - b.min.z);
    return new THREE.Box3(new THREE.Vector3(c.x - hx, b.min.y, c.z - hz), new THREE.Vector3(c.x + hx, b.max.y, c.z + hz));
  }

  stageBox() {
    return this.sc.worldBox(this.week.root, this.week.box());
  }

  // a pack in the row, else the open shipper behind it (packs win)
  pick(raycaster) {
    const g = this.week;
    const hit = raycaster.intersectObjects(g.packs.map((p) => p.root), true)[0];
    const nav = hit && navOf(hit.object);
    if (nav && nav.group === g) return this.items()[nav.i];
    return hits(raycaster, g.shipper.root) ? this.shipperItem() : null;
  }

  // the open shipper: selecting it puts the packs back and goes back to the timeline (what Back does)
  shipperItem() {
    const { sc } = this;
    const g = this.week;
    const n = g.packs.length;
    return {
      id: `${g.week.id}/shipper`, kind: 'shipper', object3D: g.shipper.root, back: true,
      anchor: () => sc.worldOf(g.shipper.root, g.shipper.box(true)),
      label: () => ({ title: g.week.id, subtitle: labelLine(`${n} pack${n === 1 ? '' : 's'}`, 'close') }),
      activate: () => sc.router.back(),
    };
  }

  // Inspecting a shipment opens its lid and takes all its packs out one by one once the flaps are open; they go back
  // in the reverse order and the lid closes after them. Replaying a day's unload (deep link) only takes that one.
  // Media frames (`t`): lid 0-0.1, the pack out 0.1-0.28.
  static stage(sc, from, to, ctx) {
    const t = to.t ?? null;
    sc.weeks.forEach((g, wi) => {
      const open = to.depth >= 1 && wi === to.w;
      if (t !== null && open) g.tw.set(stageT(t, 0, 0.1), 0, true);
      else g.tw.set(open ? 1 : 0, LID_MS, ctx.still, open ? 0 : g.outMs + 100);
      // a shipper coming back on stage (packs still in it ride along) is home before any pack comes out
      const home = to.depth <= 1 && (g.shipOn.value < 1 || g.shipOn.to < 1) ? OFF_MS : 0;
      for (const p of g.packs) {
        const on = to.depth >= 2 && p === to.pack;
        const outTo = open ? (to.replay && !on ? p.out.to : 1) : 0;
        if (t !== null && on) p.out.set(stageT(t, 0.1, 0.28), 0, true);
        else if (p.out.to !== outTo || ctx.immediate) p.out.set(outTo, p.outMs, ctx.still, outTo ? home + LID_MS + p.outStart : g.outMs - p.outStart - p.outMs);
      }
    });
  }
}
Shipment.prototype.camera = { az: 14, el: 50, fog: [1.25, 3.2], margin: 1.08 };
