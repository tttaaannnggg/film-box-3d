// Archive viewer: one film box at a time, picker, fold slider, orbit (incl. underneath).
import * as THREE from 'three';
import { BoxModel, clamp01, createStage } from './viewer.js';
import { boxLabel, createCallout } from './callout.js';
import { dropped } from './drop-clock.js';

const params = new URLSearchParams(location.search);
const num = (k, d) => (params.has(k) && Number.isFinite(+params.get(k)) ? +params.get(k) : d);
const PLAY_SECONDS = 4.5;
const LAST_BOX = 'fb3d-last-box'; // localStorage: the box shown last (a random landing picks another one)

const ui = {
  bar: document.getElementById('bar'),
  pick: document.getElementById('pick'),
  shuffle: document.getElementById('shuffle'),
  picker: document.getElementById('picker'),
  q: document.getElementById('q'),
  grid: document.getElementById('grid'),
  close: document.getElementById('close'),
  fold: document.getElementById('fold'),
  play: document.getElementById('play'),
  label: document.getElementById('label'),
};

// On phones the control bar sits at the bottom: shift the projection centre up so the box is framed
// in the free area above it.
const stage = createStage({ reserveBottom: () => (matchMedia('(max-width: 600px)').matches ? ui.bar.offsetHeight + 16 : 0) });
const { lifted, controls } = stage;

// ---------- view ----------
let model = null;
let anim = null; // { from, to, start }
let loadSeq = 0;
stage.liftContent = () => model?.bounds().translate(new THREE.Vector3(0, -lifted.position.y, 0));

function syncUrl() {
  if (!model) return;
  const q = new URLSearchParams({
    box: model.info.id,
    fold: (+ui.fold.value).toFixed(2).replace(/\.?0+$/, '') || '0',
    ...stage.view(),
  });
  history.replaceState(null, '', `?${q}`);
}
controls.addEventListener('end', syncUrl);

// floating label over the box: shown when a box is loaded, fades out after a few seconds of orbiting, back on tap
const ORBIT_MS = 2500;
const callout = createCallout(stage, { avoid: [ui.bar, document.getElementById('drops')] });
const showLabel = () => model && callout.show({ ...boxLabel(model.info), box: () => model.bounds(), hit: () => model.root });
let orbited = 0;      // ms of orbiting since the label was shown
let orbitStart = 0;
controls.addEventListener('start', () => (orbitStart = performance.now()));
controls.addEventListener('change', () => {
  if (orbitStart && orbited + performance.now() - orbitStart > ORBIT_MS) callout.hide({ fade: true });
});
controls.addEventListener('end', () => {
  if (orbitStart) orbited += performance.now() - orbitStart;
  orbitStart = 0;
});
let down = null;
stage.renderer.domElement.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
stage.renderer.domElement.addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || callout.shown) return;
  orbited = 0;
  showLabel();
});

const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const title = (b) => `${b.brand} ${b.product}`;

function setLabel(b) {
  ui.pick.querySelector('img').src = b.thumb;
  ui.pick.querySelector('span').textContent = title(b);
  const link = el('a', '', 'source scan');
  link.href = b.source;
  link.target = '_blank';
  link.rel = 'noopener';
  const arch = el('a', '', 'Film-Packaging archive');
  arch.href = 'https://github.com/dekuNukem/Film-Packaging';
  arch.target = '_blank';
  arch.rel = 'noopener';
  const credit = el('div', 'meta', `Scan: ${b.contributor}, `);
  credit.append(arch, ' — ', link, ' · designs © their makers');
  ui.label.replaceChildren(
    el('div', 'meta', `${b.format} · ISO ${b.iso} · ${b.process} · exp. ${b.expiry}`),
    credit,
  );
  stage.resize(); // bar height may have changed
}

// the box is there at once as a shimmering wireframe; the medium texture fleshes it out, then the full one
// crossfades in. Only the selected box's textures are fetched; the inside scan only once the box is unfolded.
async function loadBox(info, fold, az, elev) {
  const seq = ++loadSeq;
  setLabel(info);
  if (model) {
    lifted.remove(model.root);
    model.dispose();
  }
  model = new BoxModel(info, { aniso: stage.aniso });
  lifted.add(model.root);
  anim = null;
  ui.fold.value = fold;
  setFold(fold);
  stage.frameSphere(model.bounds(), az, elev);
  const s = model.bounds().getBoundingSphere(new THREE.Sphere());
  stage.setShadowFocus(s.center.setY(0), Math.max(4, s.radius * 1.5)); // big boxes: the whole shadow
  stage.syncLift(true);
  syncUrl();
  try {
    localStorage.setItem(LAST_BOX, info.id);
  } catch {} // storage blocked: nothing remembered
  orbited = 0;
  showLabel();
  const m = model;
  await m.load('md');
  if (seq === loadSeq) m.load('full');
}

function setFold(t) {
  model.setFold(t);
  model.wantInside(t < 0.999);
}

ui.fold.addEventListener('input', () => {
  anim = null;
  if (model) setFold(+ui.fold.value);
  stage.invalidate();
});
ui.fold.addEventListener('change', syncUrl);
ui.play.addEventListener('click', () => {
  const from = +ui.fold.value;
  anim = { from, to: from > 0.5 ? 0 : 1, start: performance.now() };
});

stage.loop((now) => {
  if (!anim || !model) return false;
  const k = clamp01((now - anim.start) / 1000 / (PLAY_SECONDS * Math.abs(anim.to - anim.from) || 1));
  const t = anim.from + (anim.to - anim.from) * k;
  ui.fold.value = t;
  setFold(t);
  if (k >= 1) {
    anim = null;
    syncUrl();
  }
  return true;
});

// ---------- picker ----------
// only boxes whose drop has passed: boxes.json also lists scheduled ones (their thumbs/textures are never requested)
const boxes = (await (await fetch('boxes.json')).json()).boxes.filter((b) => dropped(b.drop));
const searchText = (b) => `${b.brand} ${b.product} ${b.format} ${b.iso} ${b.process} ${b.id}`.toLowerCase();

// The grid is paginated: cards are created a page at a time as the end of the list scrolls into view, and a
// card's thumbnail is requested only once the card itself is (nearly) visible in the open picker.
const PAGE = 48;
let shown = boxes;  // the search result
let rendered = 0;   // cards of `shown` in the grid
const thumbs = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    e.target.src = e.target.dataset.src;
    thumbs.unobserve(e.target);
  }
}, { root: ui.grid, rootMargin: '150px 0px' });
const sentinel = el('div', 'more', '');
const more = new IntersectionObserver((entries) => entries.at(-1).isIntersecting && renderPage(), { root: ui.grid, rootMargin: '300px 0px' });

function card(b) {
  const btn = el('button', '', '');
  btn.type = 'button';
  btn.dataset.id = b.id;
  btn.setAttribute('aria-current', b.id === model?.info.id);
  const img = el('img', '', '');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = '';
  img.dataset.src = b.thumb;
  thumbs.observe(img);
  btn.append(img, el('b', '', b.brand), el('span', '', b.product), el('span', '', b.format));
  btn.addEventListener('click', () => {
    closePicker();
    if (b.id !== model?.info.id) loadBox(b, 1, 35, 22);
  });
  return btn;
}

function renderPage() {
  if (ui.picker.hidden || rendered >= shown.length) return;
  ui.grid.append(...shown.slice(rendered, rendered + PAGE).map(card), sentinel); // the sentinel stays last
  rendered = Math.min(shown.length, rendered + PAGE);
  // re-arm: a fresh observation reports at once if the sentinel is still in reach (no scroll needed)
  more.unobserve(sentinel);
  more.observe(sentinel);
}

function filter() {
  const words = ui.q.value.toLowerCase().split(/\s+/).filter(Boolean);
  shown = words.length ? boxes.filter((b) => words.every((w) => searchText(b).includes(w))) : boxes;
  for (const img of ui.grid.querySelectorAll('img')) thumbs.unobserve(img);
  ui.grid.replaceChildren();
  rendered = 0;
  renderPage();
}

function openPicker() {
  ui.picker.hidden = false;
  if (!rendered) renderPage();
  for (const btn of ui.grid.querySelectorAll('button')) btn.setAttribute('aria-current', btn.dataset.id === model?.info.id);
  if (matchMedia('(pointer: fine)').matches) ui.q.focus();
}
function closePicker() {
  ui.picker.hidden = true;
}
ui.pick.addEventListener('click', openPicker);
ui.shuffle.addEventListener('click', () => {
  closePicker();
  loadBox(randomBox(), 1, 35, 22);
});
ui.close.addEventListener('click', closePicker);
addEventListener('keydown', (e) => e.key === 'Escape' && closePicker());
ui.q.addEventListener('input', filter);
ui.q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') ui.grid.querySelector('button')?.click();
});

// A random dropped box, never the one shown last (on a bare landing: the one shown last time, if remembered). The
// URL then names it (syncUrl), so a reload or a shared link keeps it.
function randomBox() {
  let last = model?.info.id;
  try {
    last ??= localStorage.getItem(LAST_BOX);
  } catch {} // storage blocked: any box
  const pool = boxes.length > 1 ? boxes.filter((b) => b.id !== last) : boxes;
  return pool[Math.floor(Math.random() * pool.length)];
}

const initial = params.has('box') ? boxes.find((b) => b.id === params.get('box')) ?? boxes[0] : randomBox();
const fold0 = clamp01(num('fold', 1));
await loadBox(initial, fold0, num('az', 35), num('el', 60 - 38 * fold0)); // look down more on a flat dieline
