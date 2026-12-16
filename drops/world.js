// The drops world: every week's master shipper standing along a timeline lane, its daily packs inside
// (sealed, not released yet) or on the ground beside it (released). Everything is physically somewhere; the
// page (drops.js) only moves the camera and brings items forward.
import * as THREE from 'three';
import { Carton, ReleasePack, SKIN_NAMES, lotCode } from './release.js';
import { closedDims } from '../viewer.js';
import { drawLabel, labelLine } from '../label-style.js';
import { Path, inOut, liftPath, stagger } from './path.js';

const SEALED = { W: 2.9, D: 2.4, Hin: 2.0 }; // inner size of a sealed pack (contents unknown)
const FLOOR = 0.07;    // carton board thickness: packs stand on the shipper's floor
const SLOT_GAP = 0.04; // play between packs in the shipper (a few mm)
const LANE_GAP = 5;    // between week groups along the timeline
export const FAR_RES = 0.45;  // texture resolution of cartons seen from a distance
const LID_OPEN = 0.43; // Carton.setOpen of an open shipper (flaps up)
const CLEARANCE = 0.3; // moving packs keep this far from the open flaps (bounding boxes)
const CORNER = 0.5;    // corner radius of their paths
const TOUCH = 0.005;   // touching (side by side in the shipper) is not meeting
const smooth = (t) => t * t * (3 - 2 * t);
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const dateParts = (date) => {
  const d = new Date(`${date}T00:00:00Z`);
  return { wd: WEEKDAY[d.getUTCDay()], day: d.getUTCDate(), mon: MONTH[d.getUTCMonth()] };
};
export const dayTitle = (date) => {
  const p = dateParts(date);
  return `${p.wd} ${p.day} ${p.mon}`;
};
export function weekRange(week) {
  const a = dateParts(week.days[0].date);
  const b = dateParts(week.days.at(-1).date);
  return a.mon === b.mon ? `${a.day}–${b.day} ${b.mon}` : `${a.day} ${a.mon} – ${b.day} ${b.mon}`;
}

// the week's label printed on the lane, in the shared label look (label-style.js)
function floorMarker(label, w, aniso) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  drawLabel(c.getContext('2d'), label, { size: 104, width: 1024 });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 4),
    new THREE.MeshStandardMaterial({ map: t, transparent: true, depthWrite: false, roughness: 1 }));
  m.rotation.x = -Math.PI / 2;
  m.receiveShadow = true;
  return m;
}

// one daily pack: a ReleasePack (released) or a sealed Carton; rest = where it stands when nobody looks at it
class PackItem {
  constructor(group, i, day, boxById, aniso) {
    this.group = group;
    this.i = i;
    this.day = day;
    this.aniso = aniso;
    this.release = day.release;
    this.sealed = !day.release;
    if (this.release) {
      this.infos = this.release.boxes.map((id) => boxById.get(id)).filter(Boolean);
      this.items = this.infos.map((b) => ({ ...b, dims: closedDims(b) }));
    }
    this.obj = this.make(FAR_RES);
    // film boxes in the order they are shown (and browsed) when the pack is open: by size, see rowLayout
    if (this.release) this.infos = this.obj.slots.map((s) => boxById.get(s.id));
    this.root = this.obj.root;
    this.root.userData.nav = this;
    const { X, Z, H } = this.obj.size;
    this.half = new THREE.Vector3(X, H, Z);
  }

  // the carton at a texture resolution (FAR_RES in the world; 1 when brought forward)
  make(res) {
    const day = this.day;
    if (this.release) return new ReleasePack(this.release, this.items, { aniso: this.aniso, skin: day.skin, res });
    const p = dateParts(day.date);
    return new Carton({
      ...SEALED, skin: day.skin, seed: `sealed-${day.date}`, aniso: this.aniso, res,
      label: {
        seed: `sealed-${day.date}`, kicker: 'SEALED PACK', date: day.date, title: `${p.wd} ${p.day} ${p.mon}`, line: 'CONTENTS SEALED',
        right: ['DO NOT OPEN', `BEFORE ${day.date}`], code: `FPA ${day.date}`, big: String(p.day),
      },
      lot: lotCode(day.date), lotLine: `OPENS ${day.date}`, band: `SEALED · DO NOT OPEN BEFORE ${day.date}  ·  `,
    });
  }

  // date, plus the release's name unless it is the default "Release <date>"
  get dayName() {
    const t = dayTitle(this.day.date);
    const named = this.release?.title && !/^Release \d{4}-\d{2}-\d{2}$/.test(this.release.title) ? ` · ${this.release.title}` : '';
    return t + named;
  }

  get skinName() {
    return `${SKIN_NAMES[this.day.skin] ?? this.day.skin} pack`;
  }

  get title() {
    return this.sealed ? `${this.dayName} · sealed` : `${this.dayName} · ${this.skinName}`;
  }

  // floating label (label-style.js register): "2026-12-16" / "TE PACK · 5 BOXES" (a named release: its name first);
  // sealed: "SEALED", nothing about its contents
  get label() {
    const title = this.day.date;
    if (this.sealed) return { title, subtitle: labelLine('sealed') };
    const name = this.release.title && !/^Release \d{4}-\d{2}-\d{2}$/.test(this.release.title) ? this.release.title : null;
    const n = this.infos.length;
    return { title, subtitle: labelLine(name, `${this.day.skin} pack`, `${n} box${n === 1 ? '' : 'es'}`) };
  }

  // local bounds in the week group (at rest or wherever it currently is)
  box() {
    const p = this.root.position;
    return new THREE.Box3(new THREE.Vector3(p.x - this.half.x, p.y, p.z - this.half.z), new THREE.Vector3(p.x + this.half.x, p.y + this.half.y, p.z + this.half.z));
  }

  // bottom centre (week-local) at progress k of being taken out: 0 in its slot in the shipper, 1 in the row
  outAt(k, out = new THREE.Vector3()) {
    return this.outPath.at(inOut(k) * this.outPath.length, out);
  }

  // offset from its spot in the row at progress k of being brought forward (1: at the front), with a hop
  hopAt(k, out = new THREE.Vector3()) {
    const path = this.hopPath;
    const d = smooth(k) * path.length;
    path.at(d, out);
    const a = path.marks[0];
    if (d > a) out.y += Math.sin(Math.PI * (d - a) / (path.length - a)) * 0.8;
    return out.sub(this.row);
  }
}

// a week: the master shipper + its packs
class WeekGroup {
  constructor(week, boxById, aniso) {
    this.week = week;
    this.root = new THREE.Group();
    this.root.userData.nav = this;
    this.packs = week.days.map((day, i) => new PackItem(this, i, day, boxById, aniso));
    // packs stand snugly in the shipper: shelf rows (date order), the row width chosen for the smallest footprint
    const n = this.packs.length;
    const fx = (p) => 2 * p.half.x, fz = (p) => 2 * p.half.z;
    let best = null;
    for (let cols = 1; cols <= n; cols++) {
      const rows = [];
      for (let i = 0; i < n; i += cols) rows.push(this.packs.slice(i, i + cols));
      const W = Math.max(...rows.map((r) => r.reduce((s, p) => s + fx(p) + SLOT_GAP, -SLOT_GAP)));
      const D = rows.reduce((s, r) => s + Math.max(...r.map(fz)) + SLOT_GAP, -SLOT_GAP);
      const cost = W * D * (1 + 0.3 * Math.max(0, W / D - 2.2, D / W - 1.2));
      if (!best || cost < best.cost) best = { cost, rows, W, D };
    }
    const W = best.W + 2 * SLOT_GAP, D = best.D + 2 * SLOT_GAP;
    const sy = Math.max(...this.packs.map((p) => p.half.y));
    const out = week.days.filter((d) => d.release).length;
    this.shipper = new Carton({
      W, D, Hin: sy + 0.04, skin: week.shipper, seed: `shipper-${week.id}`, aniso, res: 0.6, fragile: false,
      label: {
        seed: `shipper-${week.id}`, kicker: 'MASTER SHIPPER', date: weekRange(week).toUpperCase(), title: week.id,
        line: `SHIPMENT ${n} PACKS`, right: ['HANDLE WITH CARE', 'THIS SIDE UP'], code: `FPA ${week.id}`, big: String(n),
      },
      lot: lotCode(week.id), lotLine: `${week.id} · ${n} PACKS`,
    });
    this.shipper.root.userData.nav = this;
    this.root.add(this.shipper.root);
    // the shipper has been opened once anything was released; its flaps rest closed (tape slit) until inspected
    this.opened = out > 0;
    this.setLid(0);
    const { Z } = this.shipper.size;
    let z = -D / 2 + SLOT_GAP;
    for (const r of best.rows) {
      const rd = Math.max(...r.map(fz));
      let x = -W / 2 + SLOT_GAP;
      for (const p of r) {
        p.slot = new THREE.Vector3(x + fx(p) / 2, FLOOR, z + rd / 2);
        x += fx(p) + SLOT_GAP;
      }
      z += rd + SLOT_GAP;
    }
    // the open shipper's flaps: what a pack taken out has to clear, and how far the front one leans out
    this.shipper.setOpen(LID_OPEN);
    this.shipper.root.updateMatrixWorld(true);
    const flaps = new THREE.Box3();
    for (const f of this.shipper.flaps) flaps.expandByObject(f.pivot);
    this.setLid(0);
    // taken out: a row on the ground in front of the shipper (clear of its open front flap), date order
    const rowDepth = Math.max(...this.packs.map(fz));
    const rowW = this.packs.reduce((s, p) => s + fx(p) + 0.7, -0.7);
    const rowZ = Math.max(Z + 1.4, flaps.max.z + CLEARANCE);
    let x = -rowW / 2;
    for (const p of this.packs) {
      p.row = new THREE.Vector3(x + fx(p) / 2, 0, rowZ + rowDepth / 2);
      x += fx(p) + 0.7;
      p.root.position.copy(p.slot);
      this.root.add(p.root);
    }
    // where an inspected pack is brought: further forward, centred
    this.stagePos = new THREE.Vector3(0, 0, rowZ + rowDepth + 3 + rowDepth / 2);
    // Out of the shipper: straight up until the pack clears the open flaps, across, straight down onto its spot in
    // the row; one after the other in date order, each as soon as it can't meet one that went before. Brought
    // forward: straight out of the row first, then across to the front.
    const clearY = flaps.max.y + CLEARANCE + CORNER;
    for (const p of this.packs) {
      p.outPath = liftPath(p.slot, p.row, clearY, CORNER);
      p.outMs = Math.round(320 + 15 * p.outPath.length);
      p.hopPath = new Path([p.row, new THREE.Vector3(p.row.x, 0, rowZ + rowDepth + p.half.z + CLEARANCE), this.stagePos], CORNER);
    }
    const v = new THREE.Vector3();
    const starts = stagger(this.packs.map((p) => p.i), this.packs.map((p) => p.outMs), (i, k, b) => {
      const p = this.packs[i];
      p.outAt(k, v);
      b.min.set(v.x - p.half.x, v.y, v.z - p.half.z).addScalar(TOUCH);
      b.max.set(v.x + p.half.x, v.y + p.half.y, v.z + p.half.z).addScalar(-TOUCH);
    }, { gap: 90, step: 15 });
    this.packs.forEach((p, i) => (p.outStart = starts[i]));
    this.outMs = Math.max(...this.packs.map((p) => p.outStart + p.outMs)); // all out (or all back in)
    const { X } = this.shipper.size;
    this.width = Math.max(2 * X, rowW);
    this.left = -this.width / 2;
    this.depth = { back: -Z, front: Z };
  }

  // lid: 0 = flaps down (tape slit if it has been opened), 1 = flaps open
  setLid(k) {
    this.shipper.setOpen(k > 0 ? 0.1 + (LID_OPEN - 0.1) * k : this.opened ? 0.09 : 0);
  }

  get title() {
    return `${this.week.id} · ${weekRange(this.week)}`;
  }

  // the week's label, printed on the lane and floating over its shipper: "2026-W51" / "15–20 DEC · 6 PACKS"
  get label() {
    const n = this.packs.length;
    return { title: this.week.id, subtitle: labelLine(weekRange(this.week), `${n} pack${n === 1 ? '' : 's'}`) };
  }

  // local bounds of shipper + packs at rest
  box() {
    const b = this.shipper.box(false);
    for (const p of this.packs) b.union(p.box());
    return b;
  }
}

export class World {
  constructor(schedule, boxById, { aniso = 1, maxWeeks = 12 } = {}) {
    this.root = new THREE.Group();
    const weeks = schedule.weeks.slice(-maxWeeks);
    let x = 0;
    this.weeks = weeks.map((w, i) => {
      const g = new WeekGroup(w, boxById, aniso);
      g.root.position.x = x - g.left;
      g.home = g.root.position.clone();
      x += g.width + LANE_GAP;
      this.root.add(g.root);
      return g;
    });
    // the lane: a paper strip with a dashed centre line and a marker per week in front of its shipper; the dashes run
    // in front of the markers (bigger shippers push the markers forward: a dash through the subtitle read as a
    // collision of its glyphs)
    const len = x - LANE_GAP + 16;
    const MARK = { w: 4.2, gap: 1.6 };
    const dashZ = Math.max(7.2, ...this.weeks.map((g) => g.depth.front + MARK.gap + MARK.w / 8 + 0.4));
    const laneFar = Math.max(8.5, dashZ + 1.3);
    const lane = new THREE.Mesh(new THREE.PlaneGeometry(len, laneFar + 5.5), new THREE.MeshStandardMaterial({ color: 0xdcd8cf, roughness: 1 }));
    lane.rotation.x = -Math.PI / 2;
    lane.position.set(len / 2 - 8, 0.002, (laneFar - 5.5) / 2);
    lane.receiveShadow = true;
    this.root.add(lane);
    const dashGeo = new THREE.PlaneGeometry(1.2, 0.08);
    const dashMat = new THREE.MeshStandardMaterial({ color: 0xb9b3a6, roughness: 1 });
    for (let d = -8; d < len - 8; d += 2.4) {
      const m = new THREE.Mesh(dashGeo, dashMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(d, 0.008, dashZ);
      this.root.add(m);
    }
    for (const g of this.weeks) {
      const m = floorMarker(g.label, MARK.w, aniso);
      m.position.set(g.home.x + g.left + MARK.w / 2, 0.014, g.depth.front + MARK.gap);
      this.root.add(m);
    }
  }

  dispose() {
    this.root.traverse((o) => {
      o.geometry?.dispose();
      for (const m of [o.material].flat()) {
        if (!m) continue;
        m.map?.dispose();
        m.dispose();
      }
    });
  }
}
