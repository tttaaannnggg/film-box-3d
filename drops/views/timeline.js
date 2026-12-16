// Timeline: all shipments (closed master shippers) along the lane; browse them, inspect one to open it.
import { View, navOf, onStage } from './view.js';

export class Timeline extends View {
  get id() {
    return 'timeline';
  }
  get depth() {
    return 0;
  }
  get index() {
    return this.w;
  }
  focusAt(i) {
    return this.with({ w: i });
  }
  inspect() {
    return new this.sc.views.Shipment(this.sc, { w: this.w, p: Math.max(0, this.week.packs.findLastIndex((p) => !p.sealed)) });
  }

  items() {
    const sc = this.sc;
    return sc.weeks.map((g, i) => this.item({
      id: g.week.id, kind: 'shipment', index: i, object3D: g.shipper.root,
      anchor: () => sc.worldOf(g.shipper.root, g.shipper.box(false)),
      label: () => g.label,
    }));
  }

  title() {
    return this.week.title;
  }

  url() {
    const q = new URLSearchParams();
    if (this.w !== this.sc.homeW) q.set('at', this.week.week.id);
    return q;
  }

  // the closed shipper, contents hidden
  framing(i = null) {
    const g = this.sc.weeks[i ?? this.w];
    return this.sc.worldBox(g.root, g.shipper.box(false)).expandByScalar(1.4);
  }

  pick(raycaster) {
    const weeks = this.sc.weeks;
    const hit = raycaster.intersectObjects(weeks.map((g) => g.root), true)[0];
    const nav = hit && navOf(hit.object);
    return nav ? this.items()[weeks.indexOf(nav.group ?? nav)] : null;
  }

  // the other weeks glide away along the lane when a shipment is inspected
  static stage(sc, from, to, ctx) {
    sc.weeks.forEach((g, wi) => onStage(g.on, to.depth === 0 || wi === to.w, ctx));
  }
}
Timeline.prototype.camera = { az: 18, el: 20, fog: [1.6, 6], margin: 1.08 };
