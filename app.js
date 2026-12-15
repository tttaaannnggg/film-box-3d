// Archive viewer: one film box at a time, picker, fold slider, orbit (incl. underneath).
import * as THREE from 'three';
import { BoxModel, clamp01, createStage, loadBoxTextures } from './viewer.js';
import { dropped } from './drop-clock.js';

const params = new URLSearchParams(location.search);
const num = (k, d) => (params.has(k) && Number.isFinite(+params.get(k)) ? +params.get(k) : d);
const PLAY_SECONDS = 4.5;

const ui = {
  bar: document.getElementById('bar'),
  pick: document.getElementById('pick'),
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

async function loadBox(info, fold, az, elev) {
  const seq = ++loadSeq;
  setLabel(info);
  // only the selected box's textures are fetched
  const [texture, insideTexture] = await loadBoxTextures(info);
  if (seq !== loadSeq) return [texture, insideTexture].forEach((t) => t?.dispose()); // a newer pick won
  if (model) {
    lifted.remove(model.root);
    model.dispose();
  }
  model = new BoxModel(info, texture, insideTexture, { aniso: stage.aniso });
  lifted.add(model.root);
  anim = null;
  ui.fold.value = fold;
  model.setFold(fold);
  stage.frameSphere(model.bounds(), az, elev);
  stage.syncLift(true);
  syncUrl();
}

ui.fold.addEventListener('input', () => {
  anim = null;
  model?.setFold(+ui.fold.value);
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
  model.setFold(t);
  if (k >= 1) {
    anim = null;
    syncUrl();
  }
  return true;
});

// ---------- picker ----------
// only boxes whose drop has passed: boxes.json also lists scheduled ones (their thumbs/textures are never requested)
const boxes = (await (await fetch('boxes.json')).json()).boxes.filter((b) => dropped(b.drop));
const cards = boxes.map((b) => {
  const btn = el('button', '', '');
  btn.type = 'button';
  const img = el('img', '', '');
  img.loading = 'lazy'; // thumbnails load only once the picker is open
  img.alt = '';
  img.dataset.src = b.thumb;
  btn.append(img, el('b', '', b.brand), el('span', '', b.product), el('span', '', b.format));
  btn.dataset.search = `${b.brand} ${b.product} ${b.format} ${b.iso} ${b.process} ${b.id}`.toLowerCase();
  btn.addEventListener('click', () => {
    closePicker();
    if (b.id !== model?.info.id) loadBox(b, 1, 35, 22);
  });
  ui.grid.append(btn);
  return { b, btn, img };
});

function openPicker() {
  for (const c of cards) {
    if (!c.img.src) c.img.src = c.img.dataset.src;
    c.btn.setAttribute('aria-current', c.b.id === model?.info.id);
  }
  ui.picker.hidden = false;
  if (matchMedia('(pointer: fine)').matches) ui.q.focus();
}
function closePicker() {
  ui.picker.hidden = true;
}
ui.pick.addEventListener('click', openPicker);
ui.close.addEventListener('click', closePicker);
addEventListener('keydown', (e) => e.key === 'Escape' && closePicker());
ui.q.addEventListener('input', () => {
  const words = ui.q.value.toLowerCase().split(/\s+/).filter(Boolean);
  for (const c of cards) c.btn.hidden = !words.every((w) => c.btn.dataset.search.includes(w));
});
ui.q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') cards.find((c) => !c.btn.hidden)?.btn.click();
});

const initial = boxes.find((b) => b.id === params.get('box')) ?? boxes[0];
const fold0 = clamp01(num('fold', 1));
await loadBox(initial, fold0, num('az', 35), num('el', 60 - 38 * fold0)); // look down more on a flat dieline
