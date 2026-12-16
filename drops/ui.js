// The drops page's controls and input, all in terms of the current view: the HUD (title, back, credit, slider +
// Play), ‹ › buttons, keys (←/→ browse, Enter inspect, Esc/Backspace/↑ back), scroll (scrubs along the row), swipe and
// tap / click (select what was hit). steer: { scrub, free } shared with the camera (drops.js).
import * as THREE from 'three';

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

export function createUi({ stage, router, steer, labels }) {
  const ui = Object.fromEntries(['hud', 'up', 'title', 'credit', 'ctl', 'play', 'slider', 'prev', 'next', 'archive'].map((id) => [id, document.getElementById(id)]));
  const view = () => router.view;
  const go = (v) => router.go(v);

  function syncSlider() {
    const c = view().control();
    if (!c) return;
    ui.slider.value = c.value;
    ui.play.textContent = c.playText(+ui.slider.value);
  }
  function update() {
    const v = view();
    ui.title.textContent = v.title();
    ui.up.hidden = !v.parent();
    const n = v.items().length;
    ui.prev.disabled = v.index <= 0;
    ui.next.disabled = v.index >= n - 1;
    const info = v.info?.();
    ui.credit.replaceChildren(...(info ? [credit(info)] : []));
    const c = v.control();
    ui.ctl.hidden = !c;
    ui.slider.setAttribute('aria-label', c?.label ?? 'Open');
    syncSlider();
    stage.resize();
  }

  ui.slider.addEventListener('input', () => {
    view().control()?.set(+ui.slider.value);
    stage.invalidate();
  });
  ui.slider.addEventListener('change', () => router.sync());
  ui.play.addEventListener('click', () => view().control()?.play());
  ui.up.addEventListener('click', () => router.back());
  ui.prev.addEventListener('click', () => go(view().move(-1)));
  ui.next.addEventListener('click', () => go(view().move(1)));
  addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'ArrowRight') go(view().move(1));
    else if (e.key === 'ArrowLeft') go(view().move(-1));
    else if (e.key === 'Enter') go(view().inspect());
    else if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'ArrowUp') router.back();
    else return;
    e.preventDefault();
  });
  stage.controls.addEventListener('start', () => (steer.free = true));

  // scroll scrubs along the row (ctrl+wheel / pinch and the film-box level keep the orbit zoom)
  let scrubTimer = 0;
  addEventListener('wheel', (e) => {
    if (e.ctrlKey || view().depth === 3 || e.target !== stage.renderer.domElement) return;
    e.preventDefault();
    e.stopPropagation();
    const n = view().items().length;
    if (n < 2) return;
    const cur = steer.scrub ?? Math.max(0, view().index);
    steer.scrub = Math.min(n - 1, Math.max(0, cur + (e.deltaY + e.deltaX) * 0.004));
    steer.free = false;
    stage.invalidate();
    clearTimeout(scrubTimer);
    scrubTimer = setTimeout(() => {
      const i = Math.round(steer.scrub);
      steer.scrub = null;
      go(view().focusAt(i));
    }, 180);
  }, { capture: true, passive: false });

  // tap / click: select what was hit (the focused item is inspected, another item of the row gets the focus, an
  // open container packs up and goes back); a quick horizontal flick (touch) moves along the row
  const raycaster = new THREE.Raycaster();
  let down = null;
  const canvas = stage.renderer.domElement;
  const pickAt = (e) => {
    const r = canvas.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), stage.camera);
    return view().pick(raycaster);
  };
  canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY, t: performance.now() }));
  canvas.addEventListener('pointerup', (e) => {
    if (!down) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y, dt = performance.now() - down.t;
    if (e.pointerType === 'touch' && dt < 350 && Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(dy)) return go(view().move(dx < 0 ? 1 : -1));
    if (Math.hypot(dx, dy) > 6) return;
    labels.hide('hover');
    pickAt(e)?.activate?.();
  });
  // hover (mouse): a pointer over what can be selected; an open container shows what selecting it does
  let hovered = null;
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || e.buttons) return;
    const item = pickAt(e);
    canvas.style.cursor = item?.activate ? 'pointer' : '';
    const back = item?.back && item.id !== view().focused()?.id ? item : null; // the focused one is labelled already
    if (back?.id === hovered && (!back || labels.shown('hover'))) return;
    hovered = back?.id ?? null;
    if (back) labels.show(back, { id: 'hover' });
    else labels.hide('hover');
  });
  canvas.addEventListener('pointerleave', () => {
    hovered = null;
    canvas.style.cursor = '';
    labels.hide('hover');
  });

  return { ui, update, syncSlider };
}
