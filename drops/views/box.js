// Box: one film box of an opened pack, brought out of its row into the lane in front of the display, with a fold
// slider and the credit; ← / → slide the boxes along the lane.
import { FOLD_BACK_MS, FOLD_SECONDS, LANE_DELAY, LANE_MS, OFF_MS, Tween } from '../scene.js';
import { clamp, onStage } from './view.js';
import { Pack } from './pack.js';
import { foldLabel } from '../../viewer.js';

const CAMERA = { az: 24, el: 14, fog: [1.0, 2.2], margin: 1.15 };
const CAMERA_ROUND = { ...CAMERA, el: 36 }; // tins and caps carry their print on the lid: look down on it more

export class Box extends Pack {
  get id() {
    return 'box';
  }
  get depth() {
    return 3;
  }
  get camera() {
    return this.slot && this.info()?.model === 'round' ? CAMERA_ROUND : CAMERA;
  }
  move(d) {
    const n = this.items().length;
    return n ? this.focusAt(clamp(this.b + d, n)) : null;
  }
  inspect() {
    return null;
  }
  onSelect() {
    return null;
  }
  parent() {
    return new this.sc.views.Pack(this.sc, { w: this.w, p: this.p, b: this.b });
  }

  url() {
    return new URLSearchParams({ release: this.pack.release.id, box: this.slot.id });
  }

  framing(i = null) {
    return this.slotBox(i).expandByScalar(0.45);
  }
  stageBox() {
    return this.framing();
  }

  // the box's metadata for the credit line
  info() {
    return this.sc.boxById.get(this.slot.id);
  }

  // the fold slider: drag to unfold (a tin: take its lid off), Play folds / unfolds it
  control() {
    const { sc } = this;
    const fold = sc.fold;
    return fold && {
      label: foldLabel(this.info()),
      get value() {
        return fold.tw.value;
      },
      set: (v) => {
        fold.tw.set(v, 0, true);
        sc.setBoxFold(fold, v);
      },
      play: () => {
        const to = fold.tw.value > 0.5 ? 0 : 1;
        fold.tw.set(to, FOLD_SECONDS * 1000 * Math.abs(to - fold.tw.value));
      },
      playText: () => 'Play',
    };
  }

  // Brought out of its row into the lane in front of the display once its siblings have slid out of the way; full
  // resolution textures. Browsing at this level: brought into the lane out of sight, it slides in behind the one
  // before (Box.stage).
  enter(from, ctx) {
    super.enter(from, ctx);
    const { sc } = this;
    const p = this.pack;
    if (sc.fold) return;
    sc.fold = sc.held.find((x) => x.pack === p && x.slot === this.b) ?? { pack: p, slot: this.b, k: new Tween(0), tw: new Tween(1) };
    if (!sc.held.includes(sc.fold)) sc.held.push(sc.fold);
    const hidden = from?.depth === 3 && p.slotOn?.[this.b].value === 0;
    sc.fold.k.set(1, LANE_MS, ctx.still || hidden, LANE_DELAY);
    if (this.fold !== null) sc.fold.tw.set(this.fold, 0, true);
    sc.loadFullBox(p, this.b, sc.fold.tw.value);
  }
  exit(to) {
    if (!(to.depth === 3 && to.pack === this.pack && to.b === this.b)) this.sc.fold = null;
  }

  // Film boxes held out that aren't inspected any more: medium textures again; refolded first, then back into their
  // row, their siblings sliding back in after them (browsing at this level: they slide out along the lane and go
  // back in out of sight, see scene.placeAll). The carton and the sibling boxes leave the stage while a box is
  // inspected, sideways away from it; browsing, the next one comes in from the side away from the one before, and
  // the ones out of sight move over to the side away from it.
  static stage(sc, from, to, ctx) {
    const p = to.depth >= 2 ? to.pack : null;
    let backIn = 0; // when what left the stage for the inspected film box comes back
    for (const h of sc.held) {
      if (to.depth === 3 && h.slot === to.b && h.pack === p) continue;
      if (h.k.to !== 0) sc.putBack(h);
      if (to.depth === 3 && h.pack === p) continue;
      const refold = FOLD_BACK_MS * (1 - h.tw.value);
      h.tw.set(1, refold, ctx.still);
      h.k.set(0, LANE_MS, ctx.still, refold);
      backIn = Math.max(backIn, refold + LANE_DELAY + LANE_MS - OFF_MS);
    }
    const prevB = from?.depth === 3 && from.pack === p ? from.b : -1;
    sc.weeks.forEach((g, wi) => {
      for (const q of g.packs) {
        const focused = wi === to.w && to.depth >= 2 && q === to.pack;
        onStage(q.cartonOn, !focused || to.depth <= 2, ctx, backIn);
        if (!q.obj.slots) continue;
        const slots = q.obj.slots;
        const side = (i, j) => Math.sign(slots[i].to.x - slots[j].to.x) || (i < j ? -1 : 1);
        q.slotOn ??= slots.map(() => new Tween(1));
        q.slotSide ??= slots.map(() => 1);
        q.slotOn.forEach((tw, i) => {
          const leaving = onStage(tw, !focused || to.depth <= 2 || i === to.b, ctx, backIn);
          if (!focused || to.depth !== 3 || !(leaving || tw.value === 0)) return;
          if (i !== to.b) q.slotSide[i] = side(i, to.b);
          else if (prevB >= 0 && prevB !== i) q.slotSide[i] = side(i, prevB);
        });
      }
    });
  }
}
