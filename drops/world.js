// The drops world: every week's master shipper standing along a timeline lane, its daily packs inside
// (sealed, not released yet) or on the ground beside it (released). Everything is physically somewhere; the
// page (drops.js) only moves the camera and brings items forward.
import * as THREE from 'three';
import { Carton, ReleasePack, lotCode } from './release.js';
import { closedDims } from '../viewer.js';

const SEALED = { W: 2.9, D: 2.4, Hin: 2.0 }; // inner size of a sealed pack (contents unknown)
const FLOOR = 0.07;    // carton board thickness: packs stand on the shipper's floor
const SLOT_GAP = 0.22; // between packs in the shipper
const LANE_GAP = 5;    // between week groups along the timeline
const FAR_RES = 0.45;  // texture resolution of cartons seen from a distance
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

function floorMarker(week, w, aniso) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(40,36,30,0.75)';
  ctx.fillRect(0, 0, 1024, 10);
  ctx.font = '600 104px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillText(week.id, 0, 40);
  ctx.font = '400 56px system-ui, sans-serif';
  ctx.fillText(`${weekRange(week).toUpperCase()} · ${week.days.length} PACKS`, 4, 170);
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
        seed: `sealed-${day.date}`, kicker: 'SEALED PACK', date: day.date, title: `${p.wd} ${p.day} ${p.mon}`, line: 'SEALED',
        right: ['DO NOT OPEN', `BEFORE ${day.date}`], code: `FPA ${day.date}`, big: String(p.day),
      },
      lot: lotCode(day.date), lotLine: `OPENS ${day.date}`, band: `SEALED · DO NOT OPEN BEFORE ${day.date}  ·  `,
    });
  }

  get title() {
    const t = dayTitle(this.day.date);
    if (this.sealed) return `${t} · sealed`;
    const named = this.release.title && !/^Release \d{4}-\d{2}-\d{2}$/.test(this.release.title) ? ` · ${this.release.title}` : '';
    return `${t}${named} · ${this.day.skin} pack`;
  }

  // local bounds in the week group (at rest or wherever it currently is)
  box() {
    const p = this.root.position;
    return new THREE.Box3(new THREE.Vector3(p.x - this.half.x, p.y, p.z - this.half.z), new THREE.Vector3(p.x + this.half.x, p.y + this.half.y, p.z + this.half.z));
  }
}

// a week: the master shipper + its packs
class WeekGroup {
  constructor(week, boxById, aniso) {
    this.week = week;
    this.root = new THREE.Group();
    this.root.userData.nav = this;
    this.packs = week.days.map((day, i) => new PackItem(this, i, day, boxById, aniso));
    // slots sized for the biggest pack of the week
    const sx = Math.max(...this.packs.map((p) => 2 * p.half.x));
    const sy = Math.max(...this.packs.map((p) => p.half.y));
    const sz = Math.max(...this.packs.map((p) => 2 * p.half.z));
    const n = this.packs.length;
    const cols = n <= 4 ? n : Math.ceil(n / 2);
    const rows = Math.ceil(n / cols);
    const W = cols * sx + (cols + 1) * SLOT_GAP;
    const D = rows * sz + (rows + 1) * SLOT_GAP;
    const out = week.days.filter((d) => d.release).length;
    this.shipper = new Carton({
      W, D, Hin: sy + 0.15, skin: week.shipper, seed: `shipper-${week.id}`, aniso, res: 0.6, fragile: false,
      label: {
        seed: `shipper-${week.id}`, kicker: 'MASTER SHIPPER', date: weekRange(week).toUpperCase(), title: week.id,
        line: `SHIPMENT ${n} PACKS`, right: ['HANDLE WITH CARE', 'THIS SIDE UP'], code: `FPA ${week.id}`, big: String(n),
      },
      lot: lotCode(week.id), lotLine: `${week.id} · ${n} PACKS`,
    });
    this.shipper.root.userData.nav = this;
    this.root.add(this.shipper.root);
    // the shipper has been opened once anything was unloaded; its flaps rest closed (tape slit) until inspected
    this.opened = out > 0;
    this.setLid(0);
    const { X, Z } = this.shipper.size;
    const gc = Math.ceil(n / 2);
    this.packs.forEach((p, i) => {
      const col = i % cols, row = Math.floor(i / cols);
      p.slot = new THREE.Vector3(-W / 2 + SLOT_GAP + sx / 2 + col * (sx + SLOT_GAP), FLOOR, -D / 2 + SLOT_GAP + sz / 2 + row * (sz + SLOT_GAP));
      const gcol = i % gc, grow = Math.floor(i / gc);
      p.ground = new THREE.Vector3(X + 1.3 + sx / 2 + gcol * (sx + 1.0), 0, -Z + sz / 2 + grow * (sz + 1.3));
      // released packs have been unloaded onto the ground; sealed ones wait in the shipper
      p.rest = p.sealed ? p.slot : p.ground;
      p.from = p.rest; // where the current bring-forward starts (the slot when replaying the unload)
      p.root.position.copy(p.rest);
      this.root.add(p.root);
    });
    // where an inspected pack is brought: in front of the shipper, on the ground
    this.stagePos = new THREE.Vector3(0, 0, Z + 4.5 + sz);
    this.width = 2 * X + 1.3 + gc * (sx + 1.0);
    this.left = -X;
    this.depth = { back: -Z, front: Z };
  }

  // lid: 0 = flaps down (tape slit if it has been opened), 1 = flaps open
  setLid(k) {
    this.shipper.setOpen(k > 0 ? 0.1 + 0.33 * k : this.opened ? 0.09 : 0);
  }

  get title() {
    return `${this.week.id} · ${weekRange(this.week)}`;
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
    // the lane: a paper strip with a dashed centre line and a marker per week
    const len = x - LANE_GAP + 16;
    const lane = new THREE.Mesh(new THREE.PlaneGeometry(len, 14), new THREE.MeshStandardMaterial({ color: 0xdcd8cf, roughness: 1 }));
    lane.rotation.x = -Math.PI / 2;
    lane.position.set(len / 2 - 8, 0.002, 1.5);
    lane.receiveShadow = true;
    this.root.add(lane);
    const dashGeo = new THREE.PlaneGeometry(1.2, 0.08);
    const dashMat = new THREE.MeshStandardMaterial({ color: 0xb9b3a6, roughness: 1 });
    for (let d = -8; d < len - 8; d += 2.4) {
      const m = new THREE.Mesh(dashGeo, dashMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(d, 0.004, 7.2);
      this.root.add(m);
    }
    for (const g of this.weeks) {
      const m = floorMarker(g.week, 4.2, aniso);
      m.position.set(g.home.x + g.left + 2.1, 0.006, g.depth.front + 1.6);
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
