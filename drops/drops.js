// /drops: browse and inspect, recursively, in one world (nothing is swapped out). Views (views/*.js): the timeline of
// shipments -> a shipment's packs -> a pack's film boxes -> one film box; browsing moves the camera along a row,
// inspecting brings an item forward and opens it, back puts it back where it was. This module is the router /
// state machine (URL <-> view, history, transitions) and the per-frame loop (world, camera, label); the world's
// animation state lives in scene.js, the controls in ui.js. See docs/architecture.md.
import * as THREE from 'three';
import { FilmModel, createStage } from '../viewer.js';
import { createLabeller } from '../label.js';
import { createRouter } from '../router.js';
import { makeSchedule } from './schedule.js';
import { dropped, isFake, isPreview, now, preview } from '../drop-clock.js';
import { World } from './world.js';
import { LID_MS, OFF_MS, PACK_SECONDS, createScene } from './scene.js';
import { createUi } from './ui.js';
import { Timeline } from './views/timeline.js';
import { Shipment } from './views/shipment.js';
import { Pack, packTarget } from './views/pack.js';
import { Box } from './views/box.js';

const params = new URLSearchParams(location.search);
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)');
const DEBUG = params.get('debug') === '1';
const COLLIDE = params.get('debug') === 'collide' && isPreview ? await import('./collide.js') : null;

if (params.get('ui') === '0') document.body.classList.add('noui'); // clean frames for tools/release_media.py
if (params.has('t')) FilmModel.instant = true; // media frames: textures appear without the flesh-out
const hud = document.getElementById('hud');
const phone = () => matchMedia('(max-width: 600px)').matches;
const stage = createStage({ reserveBottom: () => (phone() && hud.offsetHeight ? hud.offsetHeight + 16 : 0), groundSize: 600 });
const { scene, camera, controls, lifted } = stage;
scene.fog = new THREE.Fog(0xe8e6e1, 40, 200);

const [{ boxes }, { releases }, cfg] = await Promise.all(['../boxes.json', '../releases.json', 'schedule.json']
  .map((u) => fetch(u).then((r) => r.json())));
const boxById = new Map(boxes.map((b) => [b.id, b]));
// ?preview=1 / ?preview=<ids> (preview hosts only, drop-clock.js): one extra released pack, release id "preview",
// the day after the last scheduled release, holding the items that aren't in any release yet (or the ids given)
const previewIds = preview === true ? boxes.filter((b) => !b.drop).map((b) => b.id) : (preview ?? []).filter((id) => boxById.has(id));
let previewDate = null;
if (previewIds.length) {
  const last = releases.reduce((d, r) => (r.date > d ? r.date : d), cfg.launch);
  previewDate = new Date(Date.parse(`${last}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
  releases.unshift({ id: 'preview', title: 'Preview', date: previewDate, boxes: previewIds });
}
// releases that haven't dropped yet (00:00 Los Angeles on their date) are sealed packs: date and skin only
const schedule = makeSchedule(cfg, releases, (date) => dropped(date) || date === previewDate);
const droppedKey = (t) => releases.filter((r) => dropped(r.date, t)).map((r) => r.id).join();
const droppedNow = droppedKey(now());
// a pack unseals by itself at its drop: re-check every minute and reload into the same place (the URL is the state)
setInterval(() => {
  const t = now();
  if (droppedKey(t) === droppedNow) return;
  if (isFake) { // keep the fake clock running across the reload
    const q = new URLSearchParams(location.search);
    q.set('now', new Date(t).toISOString());
    history.replaceState(history.state, '', `?${q}`);
  }
  location.reload();
}, 60e3);
const world = new World(schedule, boxById, { aniso: stage.aniso });
lifted.add(world.root);
if (COLLIDE) globalThis.__dropsWorld = world; // for checking paths from the console

const sc = createScene({ stage, world, collide: COLLIDE });
const weeks = sc.weeks;
sc.boxById = boxById;
sc.views = { Timeline, Shipment, Pack, Box };
// the timeline opens on the current week (later weeks are already scheduled, all sealed)
sc.homeW = Math.max(0, weeks.findLastIndex((g) => dropped(g.week.days[0].date)));
const LEVELS = [Timeline, Shipment, Pack, Box];

// ---------- URL -> view ----------
// ?at=<week> · ?week=W[&day=D] · ?week=W&sealed=D · ?release=R[&at=<box>|&box=<box>] (+ t, fold, az, el on arrival)
function resolve(loc) {
  const q = new URLSearchParams(loc.search);
  const n = (k) => (q.has(k) && Number.isFinite(+q.get(k)) ? +q.get(k) : null);
  const s = { depth: 0, w: sc.homeW, p: 0, b: -1, t: n('t'), fold: n('fold'), az: n('az'), el: n('el') };
  const make = ({ depth, ...rest }) => new LEVELS[depth](sc, rest);
  const rel = q.get('release');
  if (rel) {
    for (const [wi, g] of weeks.entries()) {
      const pi = g.packs.findIndex((p) => p.release?.id === rel);
      if (pi < 0) continue;
      Object.assign(s, { depth: 2, w: wi, p: pi, replay: !q.get('box') });
      const bi = g.packs[pi].obj.slots.findIndex((x) => x.id === (q.get('box') ?? q.get('at')));
      if (bi >= 0) Object.assign(s, { b: bi, depth: q.get('box') ? 3 : 2 });
      return make(s);
    }
  }
  const wi = weeks.findIndex((g) => g.week.id === (q.get('week') ?? q.get('at')));
  if (wi >= 0) {
    s.w = wi;
    if (q.get('week')) {
      s.depth = 1;
      const g = weeks[wi];
      // ?week=W&t=x: scrub the unload + opening of the week's newest released pack (media frames)
      if (s.t !== null) {
        const pi = g.packs.findLastIndex((p) => !p.sealed);
        if (pi >= 0) Object.assign(s, { depth: 2, p: pi, replay: true });
      }
      const date = q.get('sealed') ?? q.get('day');
      const pi = g.packs.findIndex((p) => p.day.date === date);
      if (pi >= 0) Object.assign(s, { p: pi, depth: q.get('sealed') ? 2 : 1 });
      else if (s.depth === 1) s.p = Math.max(0, g.packs.findLastIndex((p) => !p.sealed));
    }
  }
  return make(s);
}

// ---------- transitions ----------
// every level sets its tweens for the new view (one world: all of them, in order), then the new view enters
const steer = { scrub: null, free: false, snapView: null }; // camera: scrolling, user orbit, az/el from the URL
const router = createRouter({
  resolve, key: 'drops', keep: ['ui', 'now', 'debug', 'preview'],
  hooks: {
    transition(from, to, ctx) {
      ctx.still = ctx.immediate || REDUCED.matches; // reduced motion: things are put in place at once (the camera glides)
      labels.hideAll();
      sc.view = to;
      steer.scrub = null;
      steer.free = false;
      for (const L of LEVELS) L.stage(sc, from, to, ctx);
    },
    after(from, to, ctx) {
      if (!ctx.immediate) steer.snapView = null;
      ui.update();
      if (ctx.immediate) snapCamera(to);
      else sc.checkCollisions(router.href());
      stage.invalidate();
    },
  },
});
sc.router = router;

// ---------- floating label on the focused item ----------
// Shown once the camera has settled on the item and nothing moves; hidden at once when the view changes, a tween
// starts or the row is scrolled. Tap / click on it = selecting the item.
const labels = createLabeller({
  camera, canvas: stage.renderer.domElement, requestRender: stage.invalidate, obstacles: sc.obstacles,
  avoid: ['hud', 'prev', 'next', 'archive'].map((id) => document.getElementById(id)),
});
stage.onRender(() => labels.update());
const ui = createUi({ stage, router, steer, labels });
let labelKey = '';
function syncLabel(moving, settled) {
  const view = router.view;
  if (moving || steer.scrub !== null || view.key !== labelKey) labels.hide();
  if (labels.shown() || moving || !settled || steer.scrub !== null) return;
  labelKey = view.key;
  const item = view.focused();
  if (item) labels.show(item);
}

// ---------- camera ----------
function desiredPose() {
  const view = router.view;
  const v = { az: view.camera.az, el: view.camera.el, ...steer.snapView };
  if (steer.scrub !== null) {
    const a = Math.floor(steer.scrub), b = Math.min(a + 1, view.items().length - 1), f = steer.scrub - a;
    const pa = stage.fitPose(view.framing(a), v.az, v.el, 1.08);
    const pb = stage.fitPose(view.framing(b), v.az, v.el, 1.08);
    return { target: pa.target.lerp(pb.target, f), position: pa.position.lerp(pb.position, f) };
  }
  return stage.fitPose(view.framing(), v.az, v.el, view.camera.margin * (phone() ? 1.12 : 1));
}
const tmpV = new THREE.Vector3();
function snapCamera(view) {
  steer.snapView = view.az !== null || view.el !== null ? { az: view.az ?? view.camera.az, el: view.el ?? view.camera.el } : null;
  sc.placeAll(performance.now());
  const pose = desiredPose();
  controls.target.copy(pose.target).add(tmpV.set(0, lifted.position.y, 0));
  camera.position.copy(pose.position).add(tmpV);
  controls.update();
  stage.syncLift(true);
}

// ---------- per frame ----------
let last = performance.now();
stage.liftContent = () => router.view.framing();
stage.loop((t) => {
  const view = router.view;
  const dt = Math.min(0.1, (t - last) / 1000);
  last = t;
  const moving = sc.placeAll(t);
  let busy = moving;
  if (DEBUG) {
    // ?debug=1: draw calls of the last frame and visible meshes per level (drilling in should cut both)
    let meshes = 0;
    scene.traverseVisible((o) => (meshes += o.isMesh ? 1 : 0));
    globalThis.__drops = { depth: view.depth, calls: stage.renderer.info.render.calls, triangles: stage.renderer.info.render.triangles, meshes };
  }
  if (busy && view.depth >= 2) ui.syncSlider();
  let settled = true;
  if (!steer.free) {
    const pose = desiredPose();
    const a = 1 - Math.exp(-dt / 0.14);
    const lift = tmpV.set(0, lifted.position.y, 0);
    const target = pose.target.add(lift);
    const position = pose.position.add(lift);
    const gap = camera.position.distanceTo(position) + controls.target.distanceTo(target);
    if (gap > 1e-3) {
      camera.position.lerp(position, a);
      controls.target.lerp(target, a);
      busy = true;
    }
    settled = gap < 0.01 * camera.position.distanceTo(controls.target);
  }
  syncLabel(moving, settled);
  // the rest of the row fades into the paper
  const dist = camera.position.distanceTo(controls.target);
  scene.fog.near = dist * view.camera.fog[0];
  scene.fog.far = dist * view.camera.fog[1];
  // shadows cover what is on stage (not the whole view), so the shadow map stays sharp at every level
  const on = view.stageBox().getBoundingSphere(new THREE.Sphere());
  stage.setShadowFocus(on.center, Math.min(80, Math.max(2, on.radius * 1.3, view.depth === 0 ? dist * 0.5 : 0)));
  return busy;
});

router.start({ immediate: true });
const initial = router.view;
if (!params.has('t') && initial.depth === 2 && !REDUCED.matches) {
  // a deep link to a pack (the link in the daily message) plays the daily unload: the shipper opens, the pack
  // comes out, forward, and opens; with reduced motion it simply starts opened
  const p = initial.pack;
  const g = p.group;
  for (const tw of [g.tw, p.out, p.tw, g.shipOn]) tw.set(tw === g.shipOn ? 1 : 0, 0, true);
  g.tw.set(1, LID_MS);
  p.out.set(1, p.outMs, false, LID_MS);
  const out = LID_MS + p.outMs + 100;
  p.tw.set(packTarget(p), PACK_SECONDS * 1000 * packTarget(p), false, out);
  // the shipper (with the packs still in it) and the other packs leave the stage once this pack is out
  g.shipOn.set(0, OFF_MS, false, out);
  for (const q of g.packs) if (q !== p) q.on.set(1, 0, true), q.on.set(0, OFF_MS, false, out);
  sc.checkCollisions(`unload ${router.href()}`);
}
