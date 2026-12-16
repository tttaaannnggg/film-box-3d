// Moves that never pass through anything (drops page): a path lifts straight up out of its container until it
// clears the walls and open flaps, travels above everything in the way and comes straight down onto its spot,
// with rounded corners; stagger() spaces several such moves out in time so that their swept boxes never meet.
import * as THREE from 'three';

const clamp01 = (t) => Math.min(1, Math.max(0, t));
export const inOut = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

// A polyline through `pts` with its corners rounded (quadratic, radius r: the curve stays inside the corner, so a
// path that must clear a height should reach r above it). at(d) is the point at arc length d; marks[i] is the arc
// length at the i-th corner (the polyline's point i + 1).
export class Path {
  constructor(pts, r = 0.4) {
    const s = [pts[0].clone()];
    this.marks = [];
    const q = new THREE.Vector3();
    for (let i = 1; i < pts.length - 1; i++) {
      const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
      const p0 = b.clone().addScaledVector(q.subVectors(a, b).normalize(), Math.min(r, a.distanceTo(b) / 2));
      const p2 = b.clone().addScaledVector(q.subVectors(c, b).normalize(), Math.min(r, b.distanceTo(c) / 2));
      for (let k = 0; k <= 8; k++) {
        const t = k / 8;
        s.push(new THREE.Vector3().addScaledVector(p0, (1 - t) ** 2).addScaledVector(b, 2 * t * (1 - t)).addScaledVector(p2, t * t));
        if (k === 4) this.marks.push(s.length - 1);
      }
    }
    s.push(pts.at(-1).clone());
    this.pts = [s[0]];
    this.cum = [0];
    const keep = new Map();
    for (let i = 1; i < s.length; i++) {
      const d = s[i].distanceTo(this.pts.at(-1));
      if (d > 1e-6) {
        this.pts.push(s[i]);
        this.cum.push(this.cum.at(-1) + d);
      }
      keep.set(i, this.pts.length - 1);
    }
    this.marks = this.marks.map((i) => this.cum[keep.get(i)]);
    this.length = this.cum.at(-1);
  }

  at(d, out = new THREE.Vector3()) {
    const { cum, pts } = this;
    if (d <= 0) return out.copy(pts[0]);
    if (d >= this.length) return out.copy(pts.at(-1));
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (cum[m] <= d) lo = m;
      else hi = m;
    }
    return out.lerpVectors(pts[lo], pts[hi], (d - cum[lo]) / (cum[hi] - cum[lo]));
  }
}

// up from `from` to height y, across to above `to`, down onto `to` (all bottom centres or all centres)
export const liftPath = (from, to, y, r) => new Path([from, new THREE.Vector3(from.x, y, from.z), new THREE.Vector3(to.x, y, to.z), to], r);

// Start times for moves i (each taking dur[i]) in `order`, each at least `gap` after the previous one and later still
// while it would meet a move started before it, or an item still waiting at its start. boxAt(i, k, box) sets item
// i's bounds at progress k (0: before it starts, 1: when it is done); they are sampled at `grid` steps of k, and an
// item between two steps takes up both (what it sweeps). Units of time are the caller's.
export function stagger(order, dur, boxAt, { gap = 0, step = 0.02, grid = 256, tries = 2000 } = {}) {
  const swept = [];
  for (const i of order) {
    const at = Array.from({ length: grid + 1 }, (_, g) => {
      const b = new THREE.Box3();
      boxAt(i, g / grid, b);
      return b;
    });
    swept[i] = at.map((b, g) => b.clone().union(at[Math.min(grid, g + 1)]));
  }
  const sweep = (i, k) => swept[i][Math.min(grid, Math.floor(clamp01(k) * grid))];
  const starts = [];
  let prev = -gap;
  const meets = (i, u0) => {
    for (let g = 0; g <= grid; g++) {
      const a = swept[i][g];
      const u = u0 + (g + 0.5) / grid * dur[i];
      for (const j of order) {
        if (j === i) continue;
        // started before: wherever it is at that time; not started yet: still at its start
        if (a.intersectsBox(starts[j] === undefined ? swept[j][0] : sweep(j, (u - starts[j]) / dur[j]))) return true;
      }
    }
    return false;
  };
  for (const i of order) {
    let u0 = prev + gap;
    for (let n = 0; n < tries && meets(i, u0); n++) u0 += step;
    starts[i] = u0;
    prev = u0;
  }
  return starts;
}
