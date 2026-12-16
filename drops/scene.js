// The drops page's animated world: every moving part is a Tween on a week (lid, on stage), a pack (out of the
// shipper, brought forward + opened, on stage) or a film box (on stage, held out of its row + folded); placeAll()
// poses everything from them each frame. Also the loaders (film-box textures, sharp cartons), residency (what is
// off stage for a while gives its memory back) and the ?debug=collide hook. Views (views/*.js) set the tweens;
// they hold no animation state of their own.
import * as THREE from 'three';
import { BoxModel, clamp01, textureUrl } from '../viewer.js';
import { FAR_RES } from './world.js';

export const PACK_SECONDS = 3.2;  // bring a pack forward (0..0.15) + open it (0.15..1)
export const FOLD_SECONDS = 4.5;
export const OFF_MS = 750;    // things leaving / re-entering the stage when the level changes
export const OFF_DIST = 34;   // how far they glide out of frame
export const LID_MS = 450;    // a shipper's flaps opening / closing
export const LANE_MS = 600;   // an inspected film box coming forward out of its row into the lane in front / going back
export const LANE_DELAY = 220; // ... once the boxes in front of it have slid far enough out of the way
export const FOLD_BACK_MS = 500; // refolding an unfolded film box before it goes back (from flat)
export const smooth = (t) => t * t * (3 - 2 * t);
export const stageT = (t, a, b) => clamp01((t - a) / (b - a));

export class Tween {
  constructor(v = 0) {
    this.value = this.from = this.to = v;
    this.start = 0;
    this.dur = 0;
  }
  // delay (ms): the value holds until then (staggered unpacking)
  set(to, dur, immediate = false, delay = 0) {
    this.from = this.value;
    this.to = to;
    this.start = performance.now() + (immediate ? 0 : delay);
    this.dur = immediate ? 0 : dur;
    if (immediate) this.value = to;
  }
  step(now) {
    if (this.value === this.to) return false;
    const k = this.dur ? clamp01((now - this.start) / this.dur) : 1;
    this.value = k >= 1 ? this.to : this.from + (this.to - this.from) * k; // exactly: done tweens stop rendering
    return true;
  }
}

const OFFSTAGE_MS = 20e3;
const MAX_SETS = 12;
const shown = (o) => {
  for (let x = o; x; x = x.parent) if (!x.visible) return false;
  return true;
};
const idle = (f) => (globalThis.requestIdleCallback ?? ((g) => setTimeout(g, 300)))(f);
const tmpV = new THREE.Vector3();

// sc.view: the current view (set by the router's transition); sc.held: film boxes brought out of a display
// ({ pack, slot, k, tw }: k out, tw fold; they tween back when put back); sc.fold: the inspected one's entry
export function createScene({ stage, world, collide = null }) {
  const { lifted } = stage;
  const weeks = world.weeks;
  for (const g of weeks) {
    g.tw = new Tween(); // shipper lid
    g.on = new Tween(1); // on stage (1) or glided off and de-rendered (0); the same for shippers, packs, cartons, film boxes
    g.shipOn = new Tween(1);
    for (const p of g.packs) {
      p.out = new Tween(); // 0: in its slot in the shipper, 1: taken out, in the row in front of it
      p.tw = new Tween();  // 0: in the row, 0..0.15: brought forward, 0.15..1: opened (contents taken out)
      p.on = new Tween(1);
      p.cartonOn = new Tween(1);
    }
  }

  const sc = { stage, world, weeks, view: null, held: [], fold: null };

  // ---------- loaders ----------
  // the open pack's film boxes: wireframes at once, then their medium textures
  sc.loadPackModels = (p) => {
    p.infos.forEach((info, i) => {
      if (p.obj.slots[i].model) return;
      const m = new BoxModel(info, { aniso: stage.aniso, centered: true, base: '../' });
      m.setFold(1);
      p.obj.setModel(i, m);
      m.load('md');
    });
    stage.invalidate();
  };

  // full-resolution carton for the pack that is brought forward (the others use small textures)
  function remake(p, res) {
    p.placedKey = null;
    const old = p.obj;
    const fresh = p.make(res);
    fresh.root.position.copy(old.root.position);
    fresh.root.quaternion.copy(old.root.quaternion);
    fresh.root.visible = old.root.visible;
    p.group.root.remove(old.root);
    old.dispose();
    p.obj = fresh;
    p.root = fresh.root;
    p.root.userData.nav = p;
    p.group.root.add(p.root);
  }
  sc.sharpen = (p) => {
    if (p.sharp) return;
    p.sharp = true;
    remake(p, 1);
  };
  const unsharpen = (p) => {
    p.sharp = false;
    remake(p, FAR_RES);
  };

  // the inspected film box: full-resolution textures (crossfade from medium), the inside scan once it unfolds; the
  // next box's full texture is prefetched when the browser is idle (if it is still the one inspected)
  sc.loadFullBox = (p, i, foldValue) => {
    const m = p.obj.slots[i].model;
    if (!m) return;
    m.load('full');
    m.wantInside(foldValue < 0.999);
    const next = p.infos[i + 1];
    if (next) idle(() => sc.view.depth === 3 && sc.view.pack === p && sc.view.b === i && fetch(textureUrl(next, 'texture', 'full', '../'), { priority: 'low' }).catch(() => {}));
  };

  // put back into the row: medium textures again, no inside scan
  sc.putBack = (h) => {
    const m = h.pack.obj.slots[h.slot]?.model;
    if (!m?.level) return;
    m.wantInside(false);
    m.load('md');
  };

  sc.setBoxFold = (h, v) => {
    const m = h.pack.obj.slots[h.slot]?.model;
    if (!m) return;
    m.setFold(v);
    if (h === sc.fold) m.wantInside(v < 0.999); // the inside scan only once an inside face can be seen
  };

  // ---------- residency: what is off stage for a while gives its memory back ----------
  // Every second: film boxes hidden for OFFSTAGE_MS drop their textures (wireframe again; reloaded when they come
  // back on stage), and beyond MAX_SETS loaded boxes the longest-hidden go first. Cartons hidden that long free
  // their GPU copies (three uploads the canvases again when they are shown), and a full-resolution carton goes
  // back to the far resolution.
  function freeGpu(root) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry.dispose();
      for (const m of [o.material].flat()) if (m.map && !m.map.userData.shared) m.map.dispose();
    });
  }
  function residency() {
    const now = performance.now();
    const hidden = (x, o) => {
      if (shown(o)) {
        x.seenAt = now;
        x.gpuFreed = false;
        return false;
      }
      x.seenAt ??= now;
      return now - x.seenAt > OFFSTAGE_MS;
    };
    const loaded = [];
    for (const g of weeks) {
      if (hidden(g, g.shipper.root) && !g.gpuFreed) (g.gpuFreed = true), freeGpu(g.shipper.root);
      for (const p of g.packs) {
        const away = hidden(p, p.root);
        if (away && p.sharp && !p.obj.slots?.some((s) => s.model)) unsharpen(p);
        else if (away && !p.gpuFreed) (p.gpuFreed = true), freeGpu(p.root);
        for (const s of p.obj.slots ?? []) {
          const m = s.model;
          if (!m) continue;
          if (hidden(s, s.holder)) {
            if (m.level) m.unload();
          } else if (!m.level) m.load('md');
          if (m.level) loaded.push(s);
        }
      }
    }
    const spare = loaded.filter((s) => s.seenAt < now).sort((a, b) => a.seenAt - b.seenAt);
    for (let n = loaded.length; n > MAX_SETS && spare.length; n--) spare.shift().model.unload();
  }
  setInterval(residency, 1000);

  // ---------- bounds ----------
  sc.worldOf = (o, local) => {
    o.updateWorldMatrix(true, false);
    return local.clone().applyMatrix4(o.matrixWorld);
  };
  // lifted-local bounds of things, for framing
  sc.worldBox = (o, local) => sc.worldOf(o, local).translate(tmpV.set(0, -lifted.position.y, 0));

  // world boxes of everything on stage (floating labels keep off them): shippers, cartons, film boxes out of them
  const centred = new THREE.Box3();
  sc.obstacles = () => {
    const out = [];
    for (const g of weeks) {
      if (!shown(g.root)) continue;
      if (shown(g.shipper.root)) out.push(sc.worldOf(g.shipper.root, g.shipper.box(g.tw.value > 0)));
      for (const p of g.packs) {
        if (!shown(p.root)) continue;
        const carton = p.obj.carton ?? p.obj;
        if (p.cartonOn.value === 1) out.push(sc.worldOf(p.root, carton.box(carton.t > 0.1)));
        for (const s of p.obj.slots ?? []) {
          if (s.k === 0 || !shown(s.holder)) continue; // still in the carton
          if (s.model && !s.model.closed) out.push(s.model.bounds());
          else out.push(sc.worldOf(s.holder, centred.setFromCenterAndSize(tmpV.set(0, 0, 0), new THREE.Vector3(...s.dims))));
        }
      }
    }
    return out;
  };

  // ---------- per frame ----------
  function placePack(p) {
    const s = p.tw.value;
    const o = p.out.value;
    const g = p.group;
    // out of the shipper (up over the open flaps, across, down onto its spot in the row); inspected: out of the row
    // and across to the front, with a hop
    const pos = p.outAt(o, new THREE.Vector3());
    if (s > 0) pos.add(p.hopAt(stageT(s, 0, 0.15), tmpV));
    // offstage (a sibling of the pack being opened): glides out sideways, away from it, and back, out of the frame;
    // still in the shipper: rides along with it
    const away = 1 - smooth(p.on.value);
    if (away > 0 && o === 0) pos.z -= (1 - smooth(g.shipOn.value)) * OFF_DIST;
    else if (away > 0) pos.add(tmpV.set(p.awayDir, 0, -0.6).normalize().multiplyScalar(away * OFF_DIST));
    p.root.position.copy(pos);
    // in a closed shipper the packs can't be seen: don't render them
    p.root.visible = (p.on.value > 0 || p.on.to > 0) && (o > 0 || g.tw.value > 0);
    if (!p.obj.setOpen) return;
    // released packs show their slit tape; sealed ones stay taped
    p.obj.setOpen(p.sealed ? 0 : 0.09 + 0.91 * stageT(s, 0.15, 1));
    // the inspected film box comes forward out of its row, straight on, into the lane in front of the display
    for (const h of sc.held) {
      if (h.pack !== p) continue;
      const slot = p.obj.slots[h.slot];
      const kk = smooth(h.k.value);
      slot.holder.position.add(tmpV.set(0, 0.2, p.obj.laneZ + slot.dims[2] / 2 - slot.to.z).multiplyScalar(kk));
      slot.holder.quaternion.slerp(new THREE.Quaternion(), kk);
    }
    // a film box is inspected: its siblings slide out along their rows (the inspected one along the lane), each to
    // the side it left by, and the carton backs away out of frame
    if (!p.slotOn) return;
    p.obj.slots.forEach((slot, i) => {
      const on = p.slotOn[i];
      const a = 1 - smooth(on.value);
      if (a > 0) slot.holder.position.x += p.slotSide[i] * a * OFF_DIST;
      slot.holder.visible = on.value > 0 || on.to > 0;
    });
    const c = 1 - smooth(p.cartonOn.value);
    const holders = new Set(p.obj.slots.map((x) => x.holder));
    for (const ch of p.root.children) {
      if (holders.has(ch)) continue;
      ch.userData.home ??= ch.position.clone();
      ch.position.copy(ch.userData.home).add(tmpV.set(0, 0, -c * OFF_DIST));
      ch.visible = p.cartonOn.value > 0 || p.cartonOn.to > 0;
    }
  }

  // poses everything at time `now`; true while something moves
  sc.placeAll = (now) => {
    const view = sc.view;
    let busy = false;
    const anchorX = weeks[view.w].home.x;
    for (const g of weeks) {
      busy = g.tw.step(now) || busy;
      busy = g.on.step(now) || busy;
      busy = g.shipOn.step(now) || busy;
      const k = smooth(g.tw.value);
      // other weeks glide away along the lane when a shipment is inspected
      const away = (1 - smooth(g.on.value)) * OFF_DIST * 2 * (Math.sign(g.home.x - anchorX) || 1);
      g.root.position.copy(g.home).add(tmpV.set(away, 0, 3.5 * k));
      g.root.visible = g.on.value > 0 || g.on.to > 0;
      g.setLid(k);
      // the shipper backs away when one of its packs is opened
      g.shipper.root.position.set(0, 0, -(1 - smooth(g.shipOn.value)) * OFF_DIST);
      g.shipper.root.visible = g.shipOn.value > 0 || g.shipOn.to > 0;
      for (const p of g.packs) {
        busy = p.out.step(now) || busy;
        busy = p.tw.step(now) || busy;
        busy = p.on.step(now) || busy;
        busy = p.cartonOn.step(now) || busy;
        let slotsKey = '';
        for (const tw of p.slotOn ?? []) {
          busy = tw.step(now) || busy;
          slotsKey += tw.value.toFixed(4);
        }
        // only re-place packs whose state changed (a week of packs, each with up to 21 film boxes)
        const key = `${p.out.value}|${p.tw.value}|${g.tw.value > 0}|${p.on.value}|${g.shipOn.value}|${p.cartonOn.value}|${slotsKey}|${view.b}|${sc.held.some((h) => h.pack === p)}`;
        if (key !== p.placedKey) {
          p.placedKey = key;
          placePack(p);
        }
      }
    }
    for (const h of sc.held) {
      // browsed past at the film-box level: once it has slid out of sight it goes back into its row, folded
      const away = h.pack.slotOn?.[h.slot];
      if (h !== sc.fold && h.k.to === 1 && away?.value === 0 && away.to === 0) {
        h.k.set(0, 0, true);
        h.tw.set(1, 0, true);
        sc.setBoxFold(h, 1);
      }
      busy = h.k.step(now) || busy;
      if (h.tw.step(now)) {
        busy = true;
        sc.setBoxFold(h, h.tw.value);
      }
      placePack(h.pack);
    }
    sc.held = sc.held.filter((h) => h === sc.fold || h.k.value > 0 || h.k.to > 0 || h.tw.value !== h.tw.to);
    // packs that have been put back drop their film boxes (textures)
    for (const g of weeks) {
      for (const p of g.packs) {
        if (p.tw.value === 0 && p.tw.to === 0 && !(view.depth >= 2 && p === view.pack) && p.obj.slots?.some((x) => x.model)) p.obj.clearModels();
      }
    }
    return busy;
  };

  // ?debug=collide: sample the animation that was just started for things passing through each other (the page
  // jumps to its end)
  sc.checkCollisions = (name) => {
    if (!collide) return;
    const t0 = performance.now();
    let t1 = t0;
    const end = (tw) => (t1 = Math.max(t1, tw.start + tw.dur));
    for (const g of weeks) {
      [g.tw, g.on, g.shipOn].forEach(end);
      for (const p of g.packs) [p.out, p.tw, p.on, p.cartonOn, ...(p.slotOn ?? [])].forEach(end);
    }
    for (const h of sc.held) [h.k, h.tw].forEach(end);
    collide.run(name, weeks, sc.placeAll, t0, t1);
  };

  return sc;
}
