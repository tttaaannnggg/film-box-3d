// ?debug=collide (preview hosts only): checks that nothing passes through anything while it moves. After every
// state change the page hands its animation to run(): it is sampled in small steps (the page jumps to its end),
// and at every step the oriented bounding boxes of what is on stage are tested against each other: film boxes,
// and the board slabs (walls, floor, flaps) of the packs and shippers. Intersections are logged with the item ids
// and the time into the animation, and collected in globalThis.__collide.
import * as THREE from 'three';

const SHRINK = 0.004;  // touching (a pack standing on the shipper floor) is not passing through
const MAX_STEP = 16;   // ms between samples

const shown = (o) => {
  for (; o; o = o.parent) if (!o.visible) return false;
  return true;
};

// { id: item, part: slab name, c: centre, u: [3 unit axes], e: [3 half sizes], r: bounding radius }
function obb(id, part, matrix, half) {
  const c = new THREE.Vector3().setFromMatrixPosition(matrix);
  const u = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  matrix.extractBasis(u[0], u[1], u[2]);
  const e = u.map((a, i) => Math.max(0, a.length() * half[i] - SHRINK));
  for (const a of u) a.normalize();
  return { id, part, c, u, e, r: Math.hypot(...e) };
}

// separating axis test of two oriented boxes
const tmp = new THREE.Vector3();
const axis = new THREE.Vector3();
function intersects(a, b) {
  const d = tmp.subVectors(b.c, a.c);
  if (d.length() > a.r + b.r) return false;
  const test = (n) => {
    const len = n.length();
    if (len < 1e-6) return true;
    n.divideScalar(len);
    let ra = 0, rb = 0;
    for (let i = 0; i < 3; i++) {
      ra += a.e[i] * Math.abs(a.u[i].dot(n));
      rb += b.e[i] * Math.abs(b.u[i].dot(n));
    }
    return Math.abs(d.dot(n)) <= ra + rb;
  };
  for (const u of a.u) if (!test(axis.copy(u))) return false;
  for (const u of b.u) if (!test(axis.copy(u))) return false;
  for (const p of a.u) for (const q of b.u) if (!test(axis.crossVectors(p, q))) return false;
  return true;
}

// board slabs of a carton (BoxGeometry meshes: walls, floor, flaps), not what it holds
function slabs(root, id, holders, out) {
  if (!shown(root)) return;
  root.updateMatrixWorld(true);
  const walk = (o) => {
    if (holders.has(o) || !o.visible) return;
    if (o.isMesh && o.geometry.type === 'BoxGeometry') {
      const { width, height, depth } = o.geometry.parameters;
      out.push(obb(id, o.name, o.matrixWorld, [width / 2, height / 2, depth / 2]));
    }
    for (const ch of o.children) walk(ch);
  };
  walk(root);
}

// everything on stage now
function bodies(weeks) {
  const out = [];
  for (const g of weeks) {
    if (!shown(g.root)) continue;
    slabs(g.shipper.root, `shipper ${g.week.id}`, new Set(), out);
    for (const p of g.packs) {
      const holders = new Set(p.obj.slots?.map((s) => s.holder) ?? []);
      slabs(p.root, `pack ${p.day.date}`, holders, out);
      for (const s of p.obj.slots ?? []) {
        if (!shown(s.holder)) continue;
        const m = s.model;
        if (m && !m.closed) {
          // unfolded (put back while refolding): its world bounds
          const b = m.bounds();
          const h = b.getSize(new THREE.Vector3()).multiplyScalar(0.5);
          out.push(obb(`box ${s.id}`, 'unfolded', new THREE.Matrix4().setPosition(b.getCenter(new THREE.Vector3())), [h.x, h.y, h.z]));
          continue;
        }
        s.holder.updateMatrixWorld(true);
        out.push(obb(`box ${s.id}`, '', s.holder.matrixWorld, s.dims.map((v) => v / 2)));
      }
    }
  }
  return out;
}

globalThis.__collide = [];

// sample the animation from t0 to t1 (performance.now() times); place(now) poses the world at that time
export function run(name, weeks, place, t0, t1) {
  const step = Math.max(1, Math.min(MAX_STEP, (t1 - t0) / 60));
  const hits = new Map(); // "a × b" -> { a, b, parts: the slabs that met first, from, to }
  let samples = 0;
  for (let now = t0; ; now = Math.min(t1, now + step)) {
    place(now);
    const bs = bodies(weeks);
    for (let i = 0; i < bs.length; i++) {
      for (let j = i + 1; j < bs.length; j++) {
        const a = bs[i], b = bs[j];
        if (a.id === b.id || !intersects(a, b)) continue;
        const key = `${a.id} × ${b.id}`;
        const t = Math.round(now - t0);
        const h = hits.get(key);
        if (h) h.to = t;
        else hits.set(key, { a: a.id, b: b.id, parts: [a.part, b.part].filter(Boolean).join(' / '), from: t, to: t });
      }
    }
    samples++;
    if (now >= t1) break;
  }
  const list = [...hits.values()];
  globalThis.__collide.push({ name, ms: Math.round(t1 - t0), samples, hits: list });
  if (!list.length) console.log(`collide ${name}: clean (${samples} samples over ${Math.round(t1 - t0)} ms)`);
  for (const h of list) console.warn(`collide ${name}: ${h.a} × ${h.b} (${h.parts}) at ${h.from}–${h.to} ms`);
}
