// Archive page: one film box at a time (its view: archive-view.js), picker, die, fold slider + Play, orbit (incl.
// underneath), floating label. The router keeps the URL on the box shown, its fold and the camera.
import { boxName, clamp01, createStage, foldLabel } from './viewer.js';
import { createLabeller } from './label.js';
import { createRouter } from './router.js';
import { dropped, preview } from './drop-clock.js';
import { ArchiveView } from './archive-view.js';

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
const { controls } = stage;

// only boxes whose drop has passed: boxes.json also lists scheduled ones (their thumbs/textures are never requested);
// ?preview=1 on a preview host adds the ones not in any release yet
const boxes = (await (await fetch('boxes.json')).json()).boxes.filter((b) => dropped(b.drop) || (preview && !b.drop));
const current = () => router.view?.info;

// A random dropped box, never the one shown last (on a bare landing: the one shown last time, if remembered). The
// URL then names it, so a reload or a shared link keeps it.
function randomBox() {
  let last = current()?.id;
  try {
    last ??= localStorage.getItem(LAST_BOX);
  } catch {} // storage blocked: any box
  const pool = boxes.length > 1 ? boxes.filter((b) => b.id !== last) : boxes;
  return pool[Math.floor(Math.random() * pool.length)];
}

// ?box=<id>[&fold=&az=&el=]; without a box: a random one
function resolve(loc) {
  const q = new URLSearchParams(loc.search);
  const num = (k) => (q.has(k) && Number.isFinite(+q.get(k)) ? +q.get(k) : undefined);
  const info = q.has('box') ? boxes.find((b) => b.id === q.get('box')) ?? boxes[0] : randomBox();
  return new ArchiveView(stage, info, { fold: clamp01(num('fold') ?? 1), az: num('az'), el: num('el') });
}

let anim = null; // Play: { from, to, start }
const router = createRouter({
  resolve, key: 'archive', keep: ['preview'],
  hooks: {
    transition(from, to) {
      anim = null;
      setInfo(to.info);
      ui.fold.value = to.foldValue;
    },
    after(from, to) {
      try {
        localStorage.setItem(LAST_BOX, to.info.id);
      } catch {} // storage blocked: nothing remembered
      orbited = 0;
      showLabel();
    },
  },
});
const show = (info) => router.go(new ArchiveView(stage, info));
stage.liftContent = () => router.view?.framing();
controls.addEventListener('end', () => router.sync());

// floating label over the box: shown when a box is loaded, fades out after a few seconds of orbiting, back on tap
const ORBIT_MS = 2500;
const labels = createLabeller({
  camera: stage.camera, canvas: stage.renderer.domElement, requestRender: stage.invalidate,
  avoid: [ui.bar, document.getElementById('drops')],
});
stage.onRender(() => labels.update());
const showLabel = () => router.view && labels.show(router.view.focused());
let orbited = 0;      // ms of orbiting since the label was shown
let orbitStart = 0;
controls.addEventListener('start', () => (orbitStart = performance.now()));
controls.addEventListener('change', () => {
  if (orbitStart && orbited + performance.now() - orbitStart > ORBIT_MS) labels.hide('main', { fade: true });
});
controls.addEventListener('end', () => {
  if (orbitStart) orbited += performance.now() - orbitStart;
  orbitStart = 0;
});
let down = null;
stage.renderer.domElement.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
stage.renderer.domElement.addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || labels.shown()) return;
  orbited = 0;
  showLabel();
});

const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const title = boxName;
const foldText = document.querySelector('label[for="fold"]');

function setInfo(b) {
  ui.pick.querySelector('img').src = b.thumb;
  ui.pick.querySelector('span').textContent = title(b);
  foldText.textContent = foldLabel(b); // a tin's slider takes its lid off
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

ui.fold.addEventListener('input', () => {
  anim = null;
  router.view?.setFold(+ui.fold.value);
  stage.invalidate();
});
ui.fold.addEventListener('change', () => router.sync());
ui.play.addEventListener('click', () => {
  const from = +ui.fold.value;
  anim = { from, to: from > 0.5 ? 0 : 1, start: performance.now() };
});

stage.loop((now) => {
  if (!anim || !router.view) return false;
  const k = clamp01((now - anim.start) / 1000 / (PLAY_SECONDS * Math.abs(anim.to - anim.from) || 1));
  const t = anim.from + (anim.to - anim.from) * k;
  ui.fold.value = t;
  router.view.setFold(t);
  if (k >= 1) {
    anim = null;
    router.sync();
  }
  return true;
});

// ---------- picker ----------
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
  btn.setAttribute('aria-current', b.id === current()?.id);
  const img = el('img', '', '');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = '';
  img.dataset.src = b.thumb;
  thumbs.observe(img);
  btn.append(img, el('b', '', b.brand), el('span', '', b.product), el('span', '', b.format));
  btn.addEventListener('click', () => {
    closePicker();
    if (b.id !== current()?.id) show(b);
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
  for (const btn of ui.grid.querySelectorAll('button')) btn.setAttribute('aria-current', btn.dataset.id === current()?.id);
  if (matchMedia('(pointer: fine)').matches) ui.q.focus();
}
function closePicker() {
  ui.picker.hidden = true;
}
ui.pick.addEventListener('click', openPicker);
ui.shuffle.addEventListener('click', () => {
  closePicker();
  show(randomBox());
});
ui.close.addEventListener('click', closePicker);
addEventListener('keydown', (e) => e.key === 'Escape' && closePicker());
ui.q.addEventListener('input', filter);
ui.q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') ui.grid.querySelector('button')?.click();
});

router.start();
