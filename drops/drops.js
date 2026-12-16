// /drops: browse and inspect, recursively. Rows: shipments along the timeline -> the packs of an inspected
// shipment -> the film boxes of an inspected (opened) pack. Browsing moves the camera along a row (arrows,
// ←/→, scroll, swipe); inspecting (click/tap the focused item, Enter) brings the item forward and opens it;
// back (Esc, ↑, browser back) puts it back where it was. One world: nothing is swapped out.
import * as THREE from 'three';
import { BoxModel, clamp01, createStage, textureUrl } from '../viewer.js';
import { boxLabel, createCallout } from '../callout.js';
import { makeSchedule } from './schedule.js';
import { dropped, isFake, now } from '../drop-clock.js';
import { FAR_RES, World } from './world.js';

const params = new URLSearchParams(location.search);
const PACK_SECONDS = 3.2;  // bring a pack forward (0..0.15) + open it (0.15..1)
const FOLD_SECONDS = 4.5;
const OFF_MS = 750;    // things leaving / re-entering the stage when the level changes
const OFF_DIST = 34;   // how far they glide out of frame
const DEBUG = params.get('debug') === '1';
const smooth = (t) => t * t * (3 - 2 * t);
const stageT = (t, a, b) => clamp01((t - a) / (b - a));

const ui = Object.fromEntries(['hud', 'up', 'title', 'credit', 'ctl', 'play', 'slider', 'prev', 'next'].map((id) => [id, document.getElementById(id)]));
if (params.get('ui') === '0') document.body.classList.add('noui'); // clean frames for tools/release_media.py
if (params.has('t')) BoxModel.instant = true; // media frames: textures appear without the flesh-out
const phone = () => matchMedia('(max-width: 600px)').matches;
const stage = createStage({ reserveBottom: () => (phone() && ui.hud.offsetHeight ? ui.hud.offsetHeight + 16 : 0), groundSize: 600 });
const { scene, camera, controls, lifted } = stage;
scene.fog = new THREE.Fog(0xe8e6e1, 40, 200);

const [{ boxes }, { releases }, cfg] = await Promise.all(['../boxes.json', '../releases.json', 'schedule.json']
  .map((u) => fetch(u).then((r) => r.json())));
const boxById = new Map(boxes.map((b) => [b.id, b]));
// releases that haven't dropped yet (00:00 Los Angeles on their date) are sealed packs: date and skin only
const schedule = makeSchedule(cfg, releases, (date) => dropped(date));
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
const weeks = world.weeks;

// ---------- tweens ----------
class Tween {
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
    this.value = this.from + (this.to - this.from) * k;
    return true;
  }
}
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

// ---------- state ----------
// depth 0: browse weeks (focus w) · 1: week w inspected, browse its packs (focus p) · 2: pack p inspected,
// browse its film boxes (focus b, -1 = the whole display) · 3: film box b inspected
// the timeline opens on the current week (later weeks are already scheduled, all sealed)
const HOME_W = Math.max(0, weeks.findLastIndex((g) => dropped(g.week.days[0].date)));
const st = { depth: 0, w: HOME_W, p: 0, b: -1 };
let scrub = null;      // fractional focus while scrolling a row
let free = false;      // the user orbited: stop steering the camera until the next move
let held = [];         // film boxes brought out of a display: { pack, slot, k, tw } (k: out, tw: fold); tween back when put back
let fold = null;       // depth 3: the inspected film box's `held` entry (fold slider)
const week = () => weeks[st.w];
const pack = () => week().packs[st.p];
const rowLength = () => [weeks.length, week().packs.length, pack().obj.slots?.length ?? 0, pack().obj.slots?.length ?? 0][st.depth];

function urlFor() {
  const q = new URLSearchParams();
  const p = pack();
  if (st.depth === 0) {
    if (st.w !== HOME_W) q.set('at', week().week.id);
  } else if (st.depth === 1) {
    q.set('week', week().week.id);
    q.set('day', p.day.date);
  } else if (p.sealed) {
    q.set('week', week().week.id);
    q.set('sealed', p.day.date);
  } else {
    q.set('release', p.release.id);
    const slot = p.obj.slots[st.b];
    if (st.depth === 3 && slot) q.set('box', slot.id);
    else if (slot) q.set('at', slot.id);
  }
  for (const k of ['ui', 'now', 'debug']) if (params.has(k)) q.set(k, params.get(k));
  return `?${q}`;
}

function parseUrl() {
  const q = new URLSearchParams(location.search);
  const n = (k) => (q.has(k) && Number.isFinite(+q.get(k)) ? +q.get(k) : null);
  const s = { depth: 0, w: HOME_W, p: 0, b: -1, t: n('t'), fold: n('fold'), az: n('az'), el: n('el') };
  const findWeek = (id) => weeks.findIndex((g) => g.week.id === id);
  const rel = q.get('release');
  if (rel) {
    for (const [wi, g] of weeks.entries()) {
      const pi = g.packs.findIndex((p) => p.release?.id === rel);
      if (pi < 0) continue;
      Object.assign(s, { depth: 2, w: wi, p: pi, replay: !q.get('box') });
      const slots = g.packs[pi].obj.slots;
      const bi = slots.findIndex((x) => x.id === (q.get('box') ?? q.get('at')));
      if (bi >= 0) Object.assign(s, { b: bi, depth: q.get('box') ? 3 : 2 });
      return s;
    }
  }
  const wi = findWeek(q.get('week') ?? q.get('at'));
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
  return s;
}

// ---------- applying a state ----------
function packTarget(p) {
  return p.sealed ? 0.15 : 1;
}

// the open pack's film boxes: wireframes at once, then their medium textures
function loadPackModels(p) {
  p.infos.forEach((info, i) => {
    if (p.obj.slots[i].model) return;
    const m = new BoxModel(info, { aniso: stage.aniso, centered: true, base: '../' });
    m.setFold(1);
    p.obj.setModel(i, m);
    m.load('md');
  });
  stage.invalidate();
}

// full-resolution carton for the pack that is brought forward (the others use small textures)
function sharpen(p) {
  if (p.sharp) return;
  p.sharp = true;
  remake(p, 1);
}
function unsharpen(p) {
  p.sharp = false;
  remake(p, FAR_RES);
}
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

// the inspected film box: full-resolution textures (crossfade from medium), the inside scan once it unfolds; the
// next box's full texture is prefetched when the browser is idle
function loadFullBox(p, i, foldValue) {
  const m = p.obj.slots[i].model;
  if (!m) return;
  m.load('full');
  m.wantInside(foldValue < 0.999);
  const next = p.infos[i + 1];
  if (next) idle(() => st.depth === 3 && pack() === p && st.b === i && fetch(textureUrl(next, 'texture', 'full', '../'), { priority: 'low' }).catch(() => {}));
}
const idle = (f) => (globalThis.requestIdleCallback ?? ((g) => setTimeout(g, 300)))(f);

// put back into the row: medium textures again, no inside scan
function putBack(h) {
  const m = h.pack.obj.slots[h.slot]?.model;
  if (!m?.level) return;
  m.wantInside(false);
  m.load('md');
}

function setBoxFold(h, v) {
  const m = h.pack.obj.slots[h.slot]?.model;
  if (!m) return;
  m.setFold(v);
  if (h === fold) m.wantInside(v < 0.999); // the inside scan only once an inside face can be seen
}

// ---------- residency: what is off stage for a while gives its memory back ----------
// Every second: film boxes hidden for OFFSTAGE_MS drop their textures (wireframe again; reloaded when they come
// back on stage), and beyond MAX_SETS loaded boxes the longest-hidden go first. Cartons hidden that long free
// their GPU copies (three uploads the canvases again when they are shown), and a full-resolution carton goes
// back to the far resolution.
const OFFSTAGE_MS = 20e3;
const MAX_SETS = 12;
const shown = (o) => {
  for (let x = o; x; x = x.parent) if (!x.visible) return false;
  return true;
};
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

// move to state `s` ({ depth, w, p, b, t?, fold? }); immediate: no animation (deep links, media frames)
function apply(s, { push = false, immediate = false } = {}) {
  const prevPack = st.depth >= 2 ? pack() : null;
  callout.hide();
  Object.assign(st, { depth: s.depth, w: s.w, p: s.p, b: s.b });
  scrub = null;
  free = false;
  // media frames (`t`): one value scrubs the daily unload: lid (0-0.1), the pack out (0.06-0.28), bring forward + open
  const t = s.t ?? null;
  for (const [wi, g] of weeks.entries()) {
    const open = st.depth >= 1 && wi === st.w;
    const n = g.packs.length;
    if (t !== null && open) g.tw.set(stageT(t, 0, 0.1), 0, true);
    else g.tw.set(open ? 1 : 0, 450, immediate, open ? 0 : n * 80 + 450); // closes after the packs are back in
    for (const p of g.packs) {
      const on = st.depth >= 2 && p === pack();
      // inspecting the shipper takes all its packs out one by one; replaying a day's unload only takes that one
      const outTo = open ? (s.replay && !on ? p.out.to : 1) : 0;
      if (t !== null && on) p.out.set(stageT(t, 0.06, 0.28), 0, true);
      else if (p.out.to !== outTo || immediate) p.out.set(outTo, 550, immediate, outTo ? 300 + p.i * 110 : (n - 1 - p.i) * 80);
      const to = on ? (t !== null ? stageT(t, 0.28, 1) : packTarget(p)) : 0;
      if (p.tw.to === to && !immediate && t === null) continue;
      const dist = Math.abs(to - p.tw.value);
      const outLeft = p.out.to === 1 ? Math.max(0, p.out.start + p.out.dur - performance.now()) : 0;
      p.tw.set(to, (on ? PACK_SECONDS : PACK_SECONDS * 0.35) * 1000 * dist, immediate || (on && t !== null), on ? outLeft + 100 : 0);
    }
  }
  const p = st.depth >= 2 ? pack() : null;
  if (p && p !== prevPack) {
    sharpen(p);
    if (!p.sealed) loadPackModels(p);
  }
  // film box inspected: brought out of the display, full-resolution textures, fold slider; put back = refolded
  if (fold && (st.depth !== 3 || fold.slot !== st.b || fold.pack !== p)) fold = null;
  for (const h of held) {
    if (st.depth === 3 && h.slot === st.b && h.pack === p) continue;
    if (h.k.to !== 0) putBack(h);
    h.k.set(0, 500, immediate);
    h.tw.set(1, 500, immediate);
  }
  if (st.depth === 3 && !fold) {
    fold = held.find((x) => x.pack === p && x.slot === st.b) ?? { pack: p, slot: st.b, k: new Tween(0), tw: new Tween(1) };
    if (!held.includes(fold)) held.push(fold);
    fold.k.set(1, 600, immediate);
    if (s.fold !== null && s.fold !== undefined) fold.tw.set(s.fold, 0, true);
    loadFullBox(p, st.b, fold.tw.value);
  }
  setStage(immediate);
  if (t !== null && st.depth >= 2) {
    // media frames: the shipper and the other packs stay while this pack comes out, then leave the stage
    const away = 1 - stageT(t, 0.28, 0.42);
    week().shipOn.set(away, 0, true);
    for (const q of week().packs) if (q !== pack()) q.on.set(away, 0, true);
  }
  if (!immediate) snapView = null;
  updateUi();
  const url = urlFor();
  if (push) history.pushState(null, '', url);
  else history.replaceState(history.state, '', url);
  if (immediate) snapCamera(s);
  stage.invalidate();
}

// Only the current level is on stage: the timeline (all shippers) / one shipper and its packs / one pack and its
// film-box row / one film box. Everything else glides out of frame and is de-rendered (visible = false: no draw
// calls, no shadows, no picking) until you step back, when it glides back to exactly where it was.
function setStage(immediate) {
  const tween = (tw, on) => (tw.to !== (on ? 1 : 0) || immediate) && tw.set(on ? 1 : 0, OFF_MS, immediate);
  for (const [wi, g] of weeks.entries()) {
    const here = wi === st.w;
    tween(g.on, st.depth === 0 || here);
    tween(g.shipOn, !here || st.depth <= 1);
    for (const p of g.packs) {
      const focused = here && st.depth >= 2 && p === pack();
      tween(p.on, !here || st.depth <= 1 || focused);
      tween(p.cartonOn, !focused || st.depth <= 2);
      if (!p.obj.slots) continue;
      p.slotOn ??= p.obj.slots.map(() => new Tween(1));
      p.slotOn.forEach((tw, i) => tween(tw, !focused || st.depth <= 2 || i === st.b));
    }
  }
}

function inspect() {
  if (st.depth === 0) apply({ ...st, depth: 1, p: Math.max(0, weeks[st.w].packs.findLastIndex((p) => !p.sealed)), b: -1 }, { push: true });
  else if (st.depth === 1) apply({ ...st, depth: 2, b: -1 }, { push: true });
  else if (st.depth === 2 && !pack().sealed && pack().tw.value > 0.95) apply({ ...st, depth: 3, b: Math.max(0, st.b) }, { push: true });
}
function back() {
  if (st.depth === 0) return;
  if (history.state?.drops) history.back();
  else apply({ ...st, depth: st.depth - 1, b: st.depth === 3 ? st.b : -1 }, { push: false });
}
function move(d) {
  const n = rowLength();
  if (!n) return;
  if (st.depth === 0) apply({ ...st, w: clamp(st.w + d, n) });
  else if (st.depth === 1) apply({ ...st, p: clamp(st.p + d, n) });
  else if (st.depth === 2) apply({ ...st, b: clamp(st.b < 0 ? (d > 0 ? 0 : n - 1) : st.b + d, n) });
  else apply({ ...st, b: clamp(st.b + d, n) });
}
const clamp = (i, n) => Math.min(n - 1, Math.max(0, i));

// history entries we push are marked so that "back" can pop them instead of stacking new ones
const pushState = history.pushState.bind(history);
history.pushState = (_, t, url) => pushState({ drops: true }, t, url);
addEventListener('popstate', () => apply(parseUrl()));

// ---------- UI ----------
const el = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
function credit(b) {
  const d = el('div', `Scan: ${b.contributor}, `);
  const src = el('a', 'source scan');
  src.href = b.source;
  src.target = '_blank';
  src.rel = 'noopener';
  const arch = el('a', 'open in archive');
  arch.href = `../?box=${encodeURIComponent(b.id)}`;
  d.append(src, ' · designs © their makers · ', arch);
  return d;
}
function focusedTitle() {
  if (st.depth === 0) return week().title;
  if (st.depth === 1) return pack().title;
  const p = pack();
  const slot = p.obj.slots?.[st.b];
  if (!slot) return p.title;
  const b = boxById.get(slot.id);
  return `${b.brand} ${b.product}`;
}
function updateUi() {
  ui.title.textContent = focusedTitle();
  ui.up.hidden = st.depth === 0;
  const n = rowLength();
  const i = [st.w, st.p, st.b, st.b][st.depth];
  ui.prev.disabled = i <= 0;
  ui.next.disabled = i >= n - 1;
  const box = st.depth === 3 ? boxById.get(pack().obj.slots[st.b].id) : null;
  ui.credit.replaceChildren(...(box ? [credit(box)] : []));
  const p = st.depth >= 2 ? pack() : null;
  ui.ctl.hidden = !(st.depth === 3 || (p && !p.sealed));
  ui.slider.setAttribute('aria-label', st.depth === 3 ? 'Fold' : 'Open');
  syncSlider();
  stage.resize();
}
function syncSlider() {
  if (st.depth === 3 && fold) ui.slider.value = fold.tw.value;
  else if (st.depth === 2) ui.slider.value = pack().tw.value;
  ui.play.textContent = st.depth === 3 ? 'Play' : +ui.slider.value > 0.5 ? 'Close' : 'Open';
}
ui.slider.addEventListener('input', () => {
  const v = +ui.slider.value;
  if (st.depth === 3 && fold) {
    fold.tw.set(v, 0, true);
    setBoxFold(fold, v);
  }
  else if (st.depth === 2) pack().tw.set(v, 0, true);
  stage.invalidate();
});
ui.slider.addEventListener('change', () => history.replaceState(history.state, '', urlFor()));
ui.play.addEventListener('click', () => {
  if (st.depth === 3 && fold) {
    const to = fold.tw.value > 0.5 ? 0 : 1;
    fold.tw.set(to, FOLD_SECONDS * 1000 * Math.abs(to - fold.tw.value));
  } else if (st.depth === 2) {
    const p = pack();
    const to = p.tw.value > 0.5 ? 0.3 : 1;
    p.tw.set(to, PACK_SECONDS * 1000 * Math.abs(to - p.tw.value));
  }
});
ui.up.addEventListener('click', back);
ui.prev.addEventListener('click', () => move(-1));
ui.next.addEventListener('click', () => move(1));
addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (e.key === 'ArrowRight') move(1);
  else if (e.key === 'ArrowLeft') move(-1);
  else if (e.key === 'Enter') inspect();
  else if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'ArrowUp') back();
  else return;
  e.preventDefault();
});
controls.addEventListener('start', () => (free = true));

// scroll scrubs along the row (ctrl+wheel / pinch and the film-box level keep the orbit zoom)
let scrubTimer = 0;
addEventListener('wheel', (e) => {
  if (e.ctrlKey || st.depth === 3 || e.target !== stage.renderer.domElement) return;
  e.preventDefault();
  e.stopPropagation();
  const n = rowLength();
  if (n < 2) return;
  const cur = scrub ?? Math.max(0, [st.w, st.p, st.b][st.depth]);
  scrub = Math.min(n - 1, Math.max(0, cur + (e.deltaY + e.deltaX) * 0.004));
  free = false;
  stage.invalidate();
  clearTimeout(scrubTimer);
  scrubTimer = setTimeout(() => {
    const i = Math.round(scrub);
    scrub = null;
    if (st.depth === 0) apply({ ...st, w: i });
    else if (st.depth === 1) apply({ ...st, p: i });
    else apply({ ...st, b: i });
  }, 180);
}, { capture: true, passive: false });

// tap / click: the focused item is inspected, another item of the row gets the focus
const raycaster = new THREE.Raycaster();
let down = null;
const canvas = stage.renderer.domElement;
canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY, t: performance.now() }));
canvas.addEventListener('pointerup', (e) => {
  if (!down) return;
  const dx = e.clientX - down.x, dy = e.clientY - down.y, dt = performance.now() - down.t;
  // swipe (touch): a quick horizontal flick moves along the row
  if (e.pointerType === 'touch' && dt < 350 && Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(dy)) return move(dx < 0 ? 1 : -1);
  if (Math.hypot(dx, dy) > 6) return;
  const r = canvas.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), camera);
  const hit = pickRow();
  if (hit === null) return;
  const cur = [st.w, st.p, st.b, st.b][st.depth];
  if (hit === cur || st.depth === 3) inspect();
  else if (st.depth === 0) apply({ ...st, w: hit });
  else if (st.depth === 1) apply({ ...st, p: hit });
  else apply({ ...st, b: hit });
});
function navOf(o) {
  // things that have left the stage can't be picked
  for (let q = o; q; q = q.parent) if (!q.visible) return null;
  for (; o; o = o.parent) if (o.userData.nav) return o.userData.nav;
  return null;
}
function pickRow() {
  if (st.depth === 0) {
    const hit = raycaster.intersectObjects(weeks.map((g) => g.root), true)[0];
    const nav = hit && navOf(hit.object);
    return nav ? weeks.indexOf(nav.group ?? nav) : null;
  }
  if (st.depth === 1) {
    const g = week();
    const hit = raycaster.intersectObjects(g.packs.map((p) => p.root), true)[0];
    const nav = hit && navOf(hit.object);
    return nav && nav.group === g ? nav.i : null;
  }
  const p = pack();
  if (p.sealed || !p.obj.pick) return null;
  const i = p.obj.pick(raycaster);
  return i >= 0 ? i : null;
}

// ---------- floating label on the selected item ----------
// Shown once the camera has settled on the item and nothing moves; hidden at once when the selection changes, a
// level transition (or any tween) starts or the row is scrolled. Tap / click on it = activating the item.
const callout = createCallout(stage, { avoid: [ui.hud, ui.prev, ui.next, document.getElementById('archive')], onActivate: () => inspect() });
let calloutKey = '';
const worldOf = (o, local) => {
  o.updateWorldMatrix(true, false);
  return local.clone().applyMatrix4(o.matrixWorld);
};
function selected() {
  if (st.depth === 0) {
    const g = week();
    return { ...g.label, active: true, box: () => worldOf(g.shipper.root, g.shipper.box(false)), hit: () => g.shipper.root };
  }
  const p = pack();
  const slot = st.depth >= 2 ? p.obj.slots?.[st.b] : null;
  if (slot) {
    const local = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(...slot.dims));
    return { ...boxLabel(boxById.get(slot.id)), active: st.depth === 2, box: () => slot.model?.bounds() ?? worldOf(slot.holder, local), hit: () => slot.holder };
  }
  const carton = () => p.obj.carton ?? p.obj;
  return { ...p.label, active: st.depth === 1 || (!p.sealed && p.tw.value > 0.95), box: () => worldOf(p.root, carton().box(carton().t > 0.1)), hit: () => p.root };
}
function syncCallout(moving, settled) {
  const key = `${st.depth}|${st.w}|${st.p}|${st.b}`;
  if (moving || scrub !== null || key !== calloutKey) callout.hide();
  if (callout.shown || moving || !settled || scrub !== null) return;
  calloutKey = key;
  callout.show(selected());
}

// ---------- per-frame: positions, camera ----------
const tmpV = new THREE.Vector3();
function placePack(p) {
  const s = p.tw.value;
  const o = p.out.value;
  const k = smooth(stageT(s, 0, 0.15));
  const g = p.group;
  // out of the shipper: straight up over the walls, across, down onto its spot in the row
  const peak = g.shipper.size.H + 0.15;
  const pos = p.slot.clone().lerp(p.row, smooth(stageT(o, 0.3, 0.85)));
  pos.y = p.slot.y + peak * smooth(stageT(o, 0, 0.4)) - (p.slot.y + peak - p.row.y) * smooth(stageT(o, 0.7, 1));
  // inspected: a hop forward to the front
  pos.lerp(g.stagePos, k);
  pos.y += Math.sin(Math.PI * k) * 0.8;
  // offstage (a sibling of the pack being opened): glides out sideways and back, out of the frame
  const away = 1 - smooth(p.on.value);
  if (away > 0) pos.add(tmpV.set(Math.sign(pos.x - g.stagePos.x) || 1, 0, -0.6).normalize().multiplyScalar(away * OFF_DIST));
  p.root.position.copy(pos);
  // in a closed shipper the packs can't be seen: don't render them
  p.root.visible = (p.on.value > 0 || p.on.to > 0) && (o > 0 || g.tw.value > 0);
  p.root.rotation.set(0, Math.sin(Math.PI * k) * 0.2, Math.sin(Math.PI * o) * -0.12);
  if (p.obj.setOpen) {
    // released packs show their slit tape; sealed ones stay taped
    p.obj.setOpen(p.sealed ? 0 : 0.09 + 0.91 * stageT(s, 0.15, 1));
    // the inspected film box comes forward out of the display, straight on
    for (const h of held) {
      if (h.pack !== p) continue;
      const slot = p.obj.slots[h.slot];
      const kk = smooth(h.k.value);
      slot.holder.position.add(tmpV.set(0, 0.2, 2.4).multiplyScalar(kk));
      slot.holder.quaternion.slerp(new THREE.Quaternion(), kk);
    }
    // a film box is inspected: its siblings slide out along the row and the carton backs away out of frame
    if (p.slotOn) {
      const focusX = p.obj.slots[st.b]?.to.x ?? 0;
      p.obj.slots.forEach((slot, i) => {
        const on = p.slotOn[i];
        const a = 1 - smooth(on.value);
        if (a > 0) slot.holder.position.x += (Math.sign(slot.to.x - focusX) || 1) * a * OFF_DIST;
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
  }
}

// lifted-local bounds of things, for framing
function worldBox(o, local) {
  o.updateWorldMatrix(true, false);
  return local.clone().applyMatrix4(o.matrixWorld).translate(tmpV.set(0, -lifted.position.y, 0));
}
function focusBox(i = null) {
  if (st.depth === 0) {
    // closed shipper, contents hidden
    const g = weeks[i ?? st.w];
    return worldBox(g.root, g.shipper.box(false)).expandByScalar(1.4);
  }
  if (st.depth === 1) {
    // the focused pack is in the middle (the title names it), with its neighbours; landscape screens keep more of
    // the shipment in view, portrait ones zoom in on the pack
    const g = week();
    const k = i ?? st.p;
    const at = (j) => worldBox(g.root, g.packs[j].box());
    const c = at(k).getCenter(new THREE.Vector3());
    const b = at(k);
    for (const j of [k - 1, k + 1]) if (g.packs[j]) b.union(at(j));
    b.expandByScalar(0.8);
    const all = worldBox(g.root, g.box());
    const toAll = camera.aspect < 1 ? 0 : 0.45;
    b.min.lerp(all.min, toAll);
    b.max.lerp(all.max, toAll);
    // recentred on the pack, same extent
    const hx = Math.max(b.max.x - c.x, c.x - b.min.x), hz = Math.max(b.max.z - c.z, c.z - b.min.z);
    return new THREE.Box3(new THREE.Vector3(c.x - hx, b.min.y, c.z - hz), new THREE.Vector3(c.x + hx, b.max.y, c.z + hz));
  }
  const p = pack();
  const s = p.tw.value;
  if (st.depth === 2 && (i ?? st.b) < 0) {
    // the pack where it is now (slot, row, on its way forward), widening to its contents spaced out in front
    const g = p.group;
    const at = (pos) => new THREE.Box3().setFromCenterAndSize(pos.clone().setY(pos.y + p.half.y / 2), p.half.clone().multiplyScalar(2));
    const path = p.box().union(at(g.stagePos)).expandByScalar(0.8);
    const open = (p.obj.extent ? p.obj.extent(stageT(s, 0.15, 1)) : p.obj.box(false).expandByScalar(1)).translate(g.stagePos);
    const k = smooth(stageT(s, 0.15, 0.7));
    path.min.lerp(open.min, k);
    path.max.lerp(open.max, k);
    return worldBox(g.root, path);
  }
  const slot = p.obj.slots[i ?? st.b];
  const [w, h, d] = slot.dims;
  const b = worldBox(slot.holder, new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(w, h, d)));
  return st.depth === 3 ? b.expandByScalar(0.45) : b.expandByScalar(1.8);
}
const VIEW = [{ az: 18, el: 20 }, { az: 14, el: 50 }, { az: 18, el: 32 }, { az: 24, el: 14 }];
function desiredPose() {
  const v = { ...VIEW[st.depth] };
  if (snapView) Object.assign(v, snapView);
  if (scrub !== null) {
    const a = Math.floor(scrub), b = Math.min(a + 1, rowLength() - 1), f = scrub - a;
    const pa = stage.fitPose(focusBox(a), v.az, v.el, 1.08);
    const pb = stage.fitPose(focusBox(b), v.az, v.el, 1.08);
    return { target: pa.target.lerp(pb.target, f), position: pa.position.lerp(pb.position, f) };
  }
  return stage.fitPose(focusBox(), v.az, v.el, (st.depth >= 2 ? 1.15 : 1.08) * (phone() ? 1.12 : 1));
}
let snapView = null; // az / el from the URL (screenshots)
function snapCamera(s) {
  snapView = s.az !== null || s.el !== null ? { az: s.az ?? VIEW[st.depth].az, el: s.el ?? VIEW[st.depth].el } : null;
  placeAll(performance.now());
  const pose = desiredPose();
  controls.target.copy(pose.target).add(tmpV.set(0, lifted.position.y, 0));
  camera.position.copy(pose.position).add(tmpV);
  controls.update();
  stage.syncLift(true);
}

function placeAll(now) {
  let busy = false;
  const anchorX = weeks[st.w].home.x;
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
      const key = `${p.out.value}|${p.tw.value}|${g.tw.value > 0}|${p.on.value}|${p.cartonOn.value}|${slotsKey}|${st.b}|${held.some((h) => h.pack === p)}`;
      if (key !== p.placedKey) {
        p.placedKey = key;
        placePack(p);
      }
    }
  }
  for (const h of held) {
    busy = h.k.step(now) || busy;
    if (h.tw.step(now)) {
      busy = true;
      setBoxFold(h, h.tw.value);
    }
    placePack(h.pack);
  }
  held = held.filter((h) => h === fold || h.k.value > 0 || h.k.to > 0 || h.tw.value !== h.tw.to);
  // packs that have been put back drop their film boxes (textures)
  for (const g of weeks) {
    for (const p of g.packs) {
      if (p.tw.value === 0 && p.tw.to === 0 && !(st.depth >= 2 && p === pack()) && p.obj.slots?.some((x) => x.model)) p.obj.clearModels();
    }
  }
  return busy;
}

let last = performance.now();
stage.liftContent = () => focusBox();
stage.loop((now) => {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const moving = placeAll(now);
  let busy = moving;
  if (DEBUG) {
    // ?debug=1: draw calls of the last frame and visible meshes per level (drilling in should cut both)
    let meshes = 0;
    scene.traverseVisible((o) => (meshes += o.isMesh ? 1 : 0));
    globalThis.__drops = { depth: st.depth, calls: stage.renderer.info.render.calls, triangles: stage.renderer.info.render.triangles, meshes };
  }
  if (busy && (st.depth >= 2 || fold)) syncSlider();
  let settled = true;
  if (!free) {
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
  syncCallout(moving, settled);
  // the rest of the row fades into the paper
  const dist = camera.position.distanceTo(controls.target);
  scene.fog.near = dist * [1.6, 1.25, 1.05, 1.0][st.depth];
  scene.fog.far = dist * [6, 3.2, 2.4, 2.2][st.depth];
  // shadows cover what is on stage (not the whole view), so the shadow map stays sharp at every level
  const on = stageBox().getBoundingSphere(new THREE.Sphere());
  stage.setShadowFocus(on.center, Math.min(80, Math.max(2, on.radius * 1.3, st.depth === 0 ? dist * 0.5 : 0)));
  return busy;
});
function stageBox() {
  if (st.depth === 0) return focusBox();
  if (st.depth === 1) return worldBox(week().root, week().box());
  return focusBox(st.depth === 2 ? -1 : null);
}

const initial = parseUrl();
apply(initial, { immediate: true });
if (!params.has('t') && initial.depth === 2 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  // a deep link to a pack (the link in the daily message) plays the daily unload: the shipper opens, the pack
  // comes out, forward, and opens; with reduced motion it simply starts opened
  const p = pack();
  const g = p.group;
  for (const tw of [g.tw, p.out, p.tw, g.shipOn]) tw.set(tw === g.shipOn ? 1 : 0, 0, true);
  g.tw.set(1, 450);
  p.out.set(1, 650, false, 350);
  p.tw.set(packTarget(p), PACK_SECONDS * 1000 * packTarget(p), false, 1050);
  // the shipper and the other packs leave the stage once this pack is out
  g.shipOn.set(0, OFF_MS, false, 1050);
  for (const q of g.packs) if (q !== p) q.on.set(1, 0, true), q.on.set(0, OFF_MS, false, 1050);
}
