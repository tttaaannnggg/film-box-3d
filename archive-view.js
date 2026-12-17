// The archive page's only view (router.js interface): one film item (carton, tin or canister), foldable / opening,
// orbitable. Entering it loads the item (a shimmering wireframe at once; the medium texture fleshes it out, then the
// full one crossfades in; the inside scan only once it is unfolded) and frames it; leaving it frees it.
import * as THREE from 'three';
import { boxLabel, makeModel } from './viewer.js';

export class ArchiveView {
  // info: the box (boxes.json entry); fold 0 (flat) .. 1 (closed); az / el: camera (el: looks down more on a flat
  // dieline unless given)
  constructor(stage, info, { fold = 1, az = 35, el = null } = {}) {
    this.stage = stage;
    this.info = info;
    this.foldValue = fold;
    this.az = az;
    this.el = el ?? 60 - 38 * fold;
    this.model = null;
  }

  get id() {
    return 'archive';
  }
  get depth() {
    return 0;
  }

  enter() {
    const { stage } = this;
    const m = (this.model = makeModel(this.info, { aniso: stage.aniso }));
    stage.lifted.add(m.root);
    this.setFold(this.foldValue);
    stage.frameSphere(m.bounds(), this.az, this.el);
    const s = m.bounds().getBoundingSphere(new THREE.Sphere());
    stage.setShadowFocus(s.center.setY(0), Math.max(4, s.radius * 1.5)); // big boxes: the whole shadow
    stage.syncLift(true);
    m.load('md').then(() => !m.disposed && m.load('full'));
  }
  exit() {
    this.stage.lifted.remove(this.model.root);
    this.model.dispose();
  }

  setFold(t) {
    this.foldValue = t;
    this.model.setFold(t);
    this.model.wantInside(t < 0.999);
  }

  items() {
    const m = this.model;
    return [{ id: this.info.id, kind: 'filmBox', index: 0, object3D: m.root, anchor: () => m.bounds(), label: () => boxLabel(this.info), activate: null }];
  }
  focused() {
    return this.items()[0];
  }
  focus() {
    return null;
  }
  onSelect() {
    return null;
  }
  parent() {
    return null;
  }

  url() {
    return new URLSearchParams({ box: this.info.id, fold: this.foldValue.toFixed(2).replace(/\.?0+$/, '') || '0', ...this.stage.view() });
  }

  // lifted-local, what has to clear the ground when looked at from below
  framing() {
    return this.model.bounds().translate(new THREE.Vector3(0, -this.stage.lifted.position.y, 0));
  }
}
