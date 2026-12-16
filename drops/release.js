// Release packs: a procedural corrugated shipping carton (regular slotted container) holding one night's
// film boxes. `open` 0..1 drives the whole sequence: the tape splits, the four top flaps swing open, then the
// film boxes come out one by one and stand in rows in front of the carton, fronts towards +z.
import * as THREE from 'three';
import { inOut, liftPath, stagger } from './path.js';
import { boxName } from '../viewer.js';

const deg = THREE.MathUtils.degToRad;
const clamp01 = (t) => Math.min(1, Math.max(0, t));
const smooth = (t) => t * t * (3 - 2 * t);
const outBack = (t, s = 1.6) => 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2;
const stage = (t, a, b) => clamp01((t - a) / (b - a));

const T = 0.07;          // board thickness (world units; a 120 box is ~2.4 long)
const GAP = 0.035;       // between packed film boxes
const CLEAR = 0.05;      // film boxes to carton walls / lid
const FLUTE = 0.15;      // corrugation pitch
const PPU = 150;         // board texture px per world unit
const OPEN = 0.43;       // setOpen: the flaps are all the way open from here
const OUT = 0.34;        // ... and past upright from here: the first film box starts rising (inside the carton)
const CLEARANCE = 0.25;  // film boxes on their way out keep this far from the open flaps (bounding boxes)
const CORNER = 0.4;      // corner radius of their paths
const ROW_GAP = 1.2;     // between the carton's front edge and the first row of film boxes taken out
const TOUCH = 0.005;     // touching (packed side by side) is not meeting
const plans = new Map(); // release -> film box paths and start times (ReleasePack.plan)

// Carton skins: board colour + fibre noise, print inks, tape, cut edge. The inside of the board is plain kraft
// in every skin (only the outer liner is coloured/printed); the thermal label stays white.
const KRAFT_EDGE = { cavity: '#4a3119', medium: '#a7794b' };
const CLEAR_TAPE = { fill: 'rgba(236,240,242,0.26)', light: '255,255,255', dark: '150,160,165', edge: 'rgba(150,160,165,0.3)', roughness: 0.15 };
// human-readable skin names (titles on the drops page)
export const SKIN_NAMES = {
  kraft: 'Kraft', white: 'White', te: 'Teenage Engineering', kodak: 'Kodak', fuji: 'Fuji', ilford: 'Ilford',
  marathon: 'Marathon', nostromo: 'Nostromo', aperture: 'Aperture',
};
export const SKINS = {
  kraft: {
    board: '#b0855a', grain: 20, fibreDark: '92,58,26', fibreLight: '232,200,152', fibre: 1, speck: '60,38,18', flute: 'rgba(70,45,20,0.05)',
    ink: 'rgba(38,28,22,0.82)', accent: 'rgba(176,38,30,0.85)', arrows: 'rgba(38,28,22,0.82)', micro: 'rgba(30,22,16,0.9)',
    tape: { fill: 'rgba(196,150,86,0.78)', light: '255,240,210', dark: '110,70,25', edge: 'rgba(120,80,30,0.25)', roughness: 0.32 },
    edge: { ...KRAFT_EDGE, liner: '#b8895a' },
  },
  white: {
    board: '#efe9df', grain: 7, fibreDark: '170,160,145', fibreLight: '255,255,250', fibre: 0.45, speck: '150,140,125', flute: 'rgba(120,110,95,0.035)',
    ink: 'rgba(20,20,20,0.9)', accent: 'rgba(20,20,20,0.9)', arrows: 'rgba(20,20,20,0.9)', micro: 'rgba(15,15,15,0.92)',
    tape: CLEAR_TAPE, edge: { ...KRAFT_EDGE, liner: '#ece6dc' },
  },
  te: {
    board: '#d8d5cf', grain: 9, fibreDark: '150,146,140', fibreLight: '245,243,238', fibre: 0.55, speck: '120,118,112', flute: 'rgba(90,88,84,0.04)',
    ink: 'rgba(18,18,18,0.92)', accent: 'rgba(255,95,0,0.95)', arrows: 'rgba(255,95,0,0.95)', micro: 'rgba(18,18,18,0.92)',
    tape: { fill: 'rgba(255,95,0,0.9)', light: '255,200,160', dark: '180,60,0', edge: 'rgba(200,70,0,0.4)', roughness: 0.3 },
    edge: { ...KRAFT_EDGE, liner: '#d4d1cb' },
  },
  kodak: {
    board: '#f7b500', grain: 9, fibreDark: '170,110,0', fibreLight: '255,225,120', fibre: 0.5, speck: '150,95,0', flute: 'rgba(140,80,0,0.05)',
    ink: 'rgba(18,18,18,0.92)', accent: 'rgba(215,25,32,0.95)', arrows: 'rgba(215,25,32,0.95)', micro: 'rgba(18,18,18,0.92)',
    tape: CLEAR_TAPE, edge: { ...KRAFT_EDGE, liner: '#f2b000' },
  },
  fuji: {
    board: '#00843d', grain: 9, fibreDark: '0,70,30', fibreLight: '80,170,110', fibre: 0.5, speck: '0,60,25', flute: 'rgba(0,40,15,0.06)',
    ink: 'rgba(250,250,245,0.92)', accent: 'rgba(250,250,245,0.92)', arrows: 'rgba(250,250,245,0.92)', micro: 'rgba(250,250,245,0.95)',
    tape: CLEAR_TAPE, edge: { ...KRAFT_EDGE, liner: '#00803b' },
  },
  ilford: {
    board: '#1d1d1d', grain: 8, fibreDark: '0,0,0', fibreLight: '95,95,95', fibre: 0.4, speck: '0,0,0', flute: 'rgba(0,0,0,0.08)',
    ink: 'rgba(240,240,235,0.9)', accent: 'rgba(240,240,235,0.9)', arrows: 'rgba(240,240,235,0.9)', micro: 'rgba(240,240,235,0.92)',
    tape: { fill: 'rgba(176,179,184,0.92)', light: '245,245,250', dark: '90,92,96', edge: 'rgba(90,90,95,0.4)', roughness: 0.25 },
    edge: { cavity: '#17120d', medium: '#5a4a3a', liner: '#1e1e1e' },
  },
  // fictional-world looks (style only: no real marks or names). Optional fields: marks (MARKS painters, drawn
  // under the prints), hazard [stripe, gap], acid/accent2 block colours, label 'tag', tape.text, roughness.
  marathon: {
    board: '#e8e5db', grain: 5, fibreDark: '120,118,110', fibreLight: '255,255,250', fibre: 0.25, speck: '90,90,85', flute: 'rgba(60,60,55,0.03)',
    ink: 'rgba(12,12,12,0.95)', accent: 'rgba(255,45,138,0.95)', arrows: 'rgba(12,12,12,0.95)', micro: 'rgba(12,12,12,0.95)',
    acid: '#d4ff00', accent2: '#ff2d8a', hazard: ['#111111', '#d4ff00'], label: 'tag', roughness: 0.97,
    marks: ['blocks', 'reg', 'stripes', 'route', 'tech', 'hazard'],
    tape: { fill: 'rgba(212,255,0,0.78)', light: '255,255,220', dark: '120,150,0', edge: 'rgba(90,110,0,0.4)', roughness: 0.3, text: 'rgba(0,0,0,0.8)' },
    edge: { ...KRAFT_EDGE, liner: '#e8e5db' },
  },
  nostromo: {
    board: '#c9c6ad', grain: 16, fibreDark: '80,76,55', fibreLight: '235,232,210', fibre: 0.8, speck: '60,58,40', flute: 'rgba(60,58,40,0.06)',
    ink: 'rgba(32,30,24,0.88)', accent: 'rgba(32,30,24,0.88)', arrows: 'rgba(32,30,24,0.88)', micro: 'rgba(20,120,50,0.95)',
    hazard: ['#f0c400', '#161616'], marks: ['stencil', 'hazard', 'worn', 'tech'],
    tape: { fill: 'rgba(122,120,96,0.88)', light: '220,218,190', dark: '60,58,40', edge: 'rgba(50,48,35,0.4)', roughness: 0.6, text: 'rgba(20,20,15,0.7)' },
    edge: { ...KRAFT_EDGE, liner: '#c4c1a8' },
  },
  aperture: {
    board: '#f5f6f7', grain: 3, fibreDark: '150,155,160', fibreLight: '255,255,255', fibre: 0.12, speck: '150,150,155', flute: 'rgba(80,90,100,0.025)',
    ink: 'rgba(15,15,15,0.95)', accent: 'rgba(255,154,0,0.98)', arrows: 'rgba(0,150,255,0.98)', micro: 'rgba(15,15,15,0.95)',
    acid: '#ff9a00', accent2: '#0096ff', roughness: 0.35, marks: ['lines', 'picto'],
    tape: CLEAR_TAPE, edge: { ...KRAFT_EDGE, liner: '#f2f3f4' },
  },
};

// extra graphic marks for skins that want more than colour; (ctx, w, h, ppu, r, face: front|back|side|lid)
const MARKS = {
  // registration crosses in the corners
  reg(ctx, w, h, ppu) {
    const u = 0.09 * ppu;
    ctx.strokeStyle = skin.ink;
    ctx.lineWidth = Math.max(1, u * 0.08);
    for (const [x, y] of [[0.05, 0.06], [0.95, 0.06], [0.05, 0.94], [0.95, 0.94]]) {
      ctx.beginPath();
      ctx.arc(w * x, h * y, u * 0.45, 0, Math.PI * 2);
      ctx.moveTo(w * x - u, h * y);
      ctx.lineTo(w * x + u, h * y);
      ctx.moveTo(w * x, h * y - u);
      ctx.lineTo(w * x, h * y + u);
      ctx.stroke();
    }
  },
  // flat colour blocks: a band down the front's left edge, one across the side's foot, a corner slab on the lid
  blocks(ctx, w, h, ppu, r, face) {
    ctx.fillStyle = skin.acid;
    if (face === 'front') ctx.fillRect(w * 0.015, 0, w * 0.035, h);
    if (face === 'side' || face === 'back') ctx.fillRect(0, h * 0.9, w, h * 0.05);
    if (face === 'lid') {
      ctx.fillRect(w * 0.62, h * 0.12, w * 0.3, h * 0.5);
      ctx.fillStyle = skin.ink;
      ctx.font = `bold ${0.14 * ppu}px ${MONO}`;
      ctx.fillText('07-A', w * 0.64, h * 0.12 + 0.2 * ppu);
      ctx.font = `${0.06 * ppu}px ${MONO}`;
      ['MASS 0.48 KG', 'VOL 0.031 M3', 'ROUTE 0x3F.11', 'TEMP < 25 C'].forEach((t, i) => ctx.fillText(t, w * 0.64, h * 0.12 + (0.32 + i * 0.08) * ppu));
    }
    if (face === 'front') {
      ctx.fillStyle = skin.accent2;
      ctx.fillRect(w * 0.06, h * 0.06, 0.12 * ppu, 0.12 * ppu);
    }
  },
  // barcode-like stripe blocks
  stripes(ctx, w, h, ppu, r, face) {
    if (face === 'lid') return;
    ctx.fillStyle = skin.ink;
    const x0 = face === 'side' ? w * 0.55 : w * 0.08, y0 = h * 0.08;
    let x = x0;
    while (x < x0 + 0.9 * ppu) {
      const bw = (0.006 + r() * 0.03) * ppu;
      ctx.fillRect(x, y0, bw, 0.22 * ppu);
      x += bw + (0.006 + r() * 0.02) * ppu;
    }
  },
  // route markers: arrows with stop numbers
  route(ctx, w, h, ppu, r, face) {
    if (face !== 'front' && face !== 'back') return;
    ctx.fillStyle = skin.ink;
    ctx.font = `bold ${0.07 * ppu}px ${MONO}`;
    const y = h * 0.08 + 0.36 * ppu;
    for (let k = 0; k < 4; k++) {
      const x = w * 0.08 + k * 0.32 * ppu;
      ctx.beginPath();
      ctx.moveTo(x, y - 0.035 * ppu);
      ctx.lineTo(x + 0.08 * ppu, y);
      ctx.lineTo(x, y + 0.035 * ppu);
      ctx.fill();
      ctx.fillText(String(k + 1).padStart(2, '0'), x + 0.11 * ppu, y + 0.025 * ppu);
    }
  },
  // dense technical captions
  tech(ctx, w, h, ppu, r, face) {
    ctx.fillStyle = skin.micro;
    ctx.font = `${0.045 * ppu}px ${MONO}`;
    const hex = () => Math.floor(r() * 65536).toString(16).toUpperCase().padStart(4, '0');
    const x = face === 'side' ? w * 0.62 : w * 0.08;
    for (let i = 0; i < 5; i++) ctx.fillText(`${hex()}.${hex()}  SEC ${String(i + 1).padStart(2, '0')}  ${(r() * 99).toFixed(2)} / ${face.toUpperCase()}`, x, h * 0.86 - i * 0.06 * ppu);
  },
  // diagonal hazard band along the foot
  hazard(ctx, w, h, ppu, r, face) {
    if (face === 'lid') return;
    const [a, b] = skin.hazard;
    const bh = 0.16 * ppu, y = h - bh - 0.04 * ppu;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, w, bh);
    ctx.clip();
    ctx.fillStyle = b;
    ctx.fillRect(0, y, w, bh);
    ctx.fillStyle = a;
    for (let x = -bh; x < w + bh; x += bh * 1.2) {
      ctx.beginPath();
      ctx.moveTo(x, y + bh);
      ctx.lineTo(x + bh * 0.6, y + bh);
      ctx.lineTo(x + bh * 1.2, y);
      ctx.lineTo(x + bh * 0.6, y);
      ctx.fill();
    }
    ctx.restore();
  },
  // big stencil cargo lettering (letters split by stencil bridges)
  stencil(ctx, w, h, ppu, r, face) {
    if (face !== 'back' && face !== 'front' && face !== 'lid') return;
    const text = face === 'lid' ? 'THIS SIDE UP' : 'CARGO';
    const px = face === 'front' ? Math.min(0.42 * ppu, h * 0.16) : Math.min(0.6 * ppu, h * 0.22);
    const c = canvas(w, h);
    const s = c.getContext('2d');
    s.fillStyle = skin.ink;
    s.font = `900 ${px}px Impact, "DejaVu Sans", sans-serif`;
    s.textBaseline = 'top';
    const x = face === 'front' ? w * 0.06 : w * 0.08, y = face === 'front' ? h * 0.1 : h * 0.12;
    s.fillText(text, x, y);
    s.globalCompositeOperation = 'destination-out';
    const tw = s.measureText(text).width;
    for (let k = 1; k < text.length * 2; k++) s.fillRect(x + (tw * k) / (text.length * 2) + px * 0.05, y, px * 0.05, px * 1.1);
    s.fillRect(x, y + px * 0.45, tw, px * 0.05);
    ctx.globalAlpha = 0.85;
    ctx.drawImage(c, 0, 0);
    ctx.globalAlpha = 1;
  },
  // grime, scuffs and scratches
  worn(ctx, w, h, ppu, r) {
    for (let i = 0; i < 14; i++) {
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, (0.1 + r() * 0.4) * ppu);
      g.addColorStop(0, `rgba(60,55,35,${0.1 + r() * 0.12})`);
      g.addColorStop(1, 'rgba(60,55,35,0)');
      ctx.save();
      ctx.translate(r() * w, r() * h);
      ctx.fillStyle = g;
      ctx.fillRect(-ppu, -ppu, 2 * ppu, 2 * ppu);
      ctx.restore();
    }
    ctx.strokeStyle = 'rgba(245,243,225,0.35)';
    for (let i = 0; i < 40; i++) {
      const x = r() * w, y = r() * h, a = r() * Math.PI, l = (0.05 + r() * 0.3) * ppu;
      ctx.lineWidth = 0.5 + r();
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      ctx.stroke();
    }
  },
  // clinical thin frame with corner ticks and accent bars
  lines(ctx, w, h, ppu, r, face) {
    const m = 0.08 * ppu;
    ctx.strokeStyle = skin.ink;
    ctx.lineWidth = Math.max(1, 0.006 * ppu);
    ctx.strokeRect(m, m, w - 2 * m, h - 2 * m);
    ctx.fillStyle = skin.acid;
    ctx.fillRect(m, h - m - 0.12 * ppu, w * 0.3, 0.12 * ppu);
    ctx.fillStyle = skin.accent2;
    ctx.fillRect(w - m - w * 0.12, h - m - 0.12 * ppu, w * 0.12, 0.12 * ppu);
    ctx.fillStyle = skin.ink;
    ctx.font = `${0.05 * ppu}px ${COND}`;
    ctx.fillText(`TEST ITEM · ${face.toUpperCase()} PANEL · HANDLE PER PROTOCOL`, m + 0.03 * ppu, m + 0.08 * ppu);
  },
  // made-up test-chamber pictograms in a row of rounded squares
  picto(ctx, w, h, ppu, r, face) {
    if (face === 'lid') return;
    const u = Math.min(0.5 * ppu, h * 0.14);
    const x0 = face === 'side' ? w * 0.4 : w * 0.07, y0 = face === 'side' ? h * 0.1 : h * 0.14;
    const icons = [
      (s) => { s.fillRect(0.2, 0.55, 0.3, 0.3); s.beginPath(); s.arc(0.7, 0.3, 0.09, 0, 7); s.fill(); s.fillRect(0.64, 0.42, 0.12, 0.42); }, // figure + cube
      (s) => { s.beginPath(); s.moveTo(0.5, 0.15); s.lineTo(0.75, 0.55); s.lineTo(0.25, 0.55); s.fill(); s.fillRect(0.45, 0.6, 0.1, 0.25); }, // falling
      (s) => { for (const x of [0.3, 0.5, 0.7]) { s.beginPath(); s.arc(x, 0.6, 0.08, 0, 7); s.moveTo(x, 0.35); s.lineTo(x + 0.08, 0.6); s.lineTo(x - 0.08, 0.6); s.fill(); } }, // drops
      (s) => { s.lineWidth = 0.08; s.beginPath(); s.ellipse(0.5, 0.5, 0.3, 0.18, 0, 0, 7); s.stroke(); }, // ring
      (s) => { s.fillRect(0.2, 0.7, 0.6, 0.08); s.beginPath(); s.moveTo(0.3, 0.65); s.lineTo(0.5, 0.25); s.lineTo(0.7, 0.65); s.fill(); }, // launch
    ];
    icons.forEach((draw, k) => {
      ctx.save();
      ctx.translate(x0 + k * u * 1.15, y0);
      ctx.scale(u, u);
      ctx.fillStyle = k % 2 ? skin.accent2 : skin.ink;
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      ctx.roundRect(0.03, 0.03, 0.94, 0.94, 0.12);
      ctx.stroke();
      draw(ctx);
      ctx.restore();
    });
  },
};
// skin and texture resolution of the carton being built; set by the Carton constructor, which generates all
// textures synchronously. res < 1 shrinks every canvas (cartons that are only seen from a distance).
let skin = SKINS.kraft;
let res = 1;

// seeded PRNG (cyrb-ish hash -> mulberry32) so a release's carton looks the same on every load
function rng(seed) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 3432918353), h = (h << 13) | (h >>> 19);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w, h) {
  return Object.assign(document.createElement('canvas'), { width: Math.max(2, Math.round(w)), height: Math.max(2, Math.round(h)) });
}

// ---------- textures ----------
const tiles = new Map(); // skin -> 512 px repeating board tile
function boardTile(sk) {
  if (tiles.has(sk)) return tiles.get(sk);
  const n = 512;
  const c = canvas(n, n);
  const ctx = c.getContext('2d');
  const r = rng('kraft');
  ctx.fillStyle = sk.board;
  ctx.fillRect(0, 0, n, n);
  const img = ctx.getImageData(0, 0, n, n);
  const p = img.data;
  for (let i = 0; i < p.length; i += 4) {
    const v = (r() - 0.5) * sk.grain;
    p[i] += v;
    p[i + 1] += v * 0.9;
    p[i + 2] += v * 0.75;
  }
  ctx.putImageData(img, 0, 0);
  // fibres, mostly along the paper grain; drawn wrapped so the tile repeats seamlessly
  for (let i = 0; i < 3200; i++) {
    const x = r() * n, y = r() * n, len = 3 + r() * 18, a = (r() - 0.5) * 0.8;
    const dark = r() < 0.6;
    ctx.strokeStyle = dark ? `rgba(${sk.fibreDark},${(0.07 + r() * 0.16) * sk.fibre})` : `rgba(${sk.fibreLight},${(0.07 + r() * 0.18) * sk.fibre})`;
    ctx.lineWidth = 0.5 + r() * 0.9;
    const dx = Math.cos(a) * len, dy = Math.sin(a) * len;
    for (const ox of [0, -n]) for (const oy of [0, -n]) {
      ctx.beginPath();
      ctx.moveTo(x + ox, y + oy);
      ctx.quadraticCurveTo(x + ox + dx / 2, y + oy + dy / 2 + (r() - 0.5) * 3, x + ox + dx, y + oy + dy);
      ctx.stroke();
    }
  }
  for (let i = 0; i < 500; i++) {
    ctx.fillStyle = `rgba(${sk.speck},${(0.15 + r() * 0.35) * sk.fibre})`;
    ctx.fillRect(r() * n, r() * n, 0.8 + r() * 1.6, 0.8 + r() * 1.2);
  }
  tiles.set(sk, c);
  return c;
}

function finishTexture(c, aniso) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}

// one face of a board panel: the skin's board (inside: plain kraft), faint flute shadows along `flutes` ('x' | 'y')
function boardTexture(w, h, { inner = false, flutes = 'y', seed = '', print = null, face = '', aniso = 1 }) {
  const sk = inner ? SKINS.kraft : skin;
  const s = Math.min(1, (1024 * res) / (Math.max(w, h) * PPU));
  const ppu = PPU * s;
  const c = canvas(w * ppu, h * ppu);
  const ctx = c.getContext('2d');
  const r = rng(seed);
  ctx.save();
  ctx.translate(-r() * 512, -r() * 512);
  ctx.scale(s, s);
  ctx.fillStyle = ctx.createPattern(boardTile(sk), 'repeat');
  ctx.fillRect(0, 0, (c.width + 512) / s, (c.height + 512) / s);
  ctx.restore();
  if (inner) {
    ctx.fillStyle = 'rgba(238,214,176,0.22)';
    ctx.fillRect(0, 0, c.width, c.height);
  }
  // the flutes behind the liner show through as faint stripes
  const pitch = FLUTE * ppu;
  const along = flutes === 'y' ? c.width : c.height;
  ctx.fillStyle = sk.flute;
  for (let x = r() * pitch; x < along; x += pitch) {
    if (flutes === 'y') ctx.fillRect(x, 0, pitch * 0.45, c.height);
    else ctx.fillRect(0, x, c.width, pitch * 0.45);
  }
  if (!inner && face) for (const m of skin.marks ?? []) MARKS[m](ctx, c.width, c.height, ppu, r, face);
  print?.(ctx, c.width, c.height, ppu, r);
  return finishTexture(c, aniso);
}

// cut edge of corrugated board: two liners with the fluted medium between, repeating along u
const fluteCanvases = new Map(); // skin -> canvas
function fluteTexture(aniso) {
  if (!fluteCanvases.has(skin)) {
    const w = 256, h = 64, period = w / 4;
    const c = canvas(w, h);
    const ctx = c.getContext('2d');
    ctx.fillStyle = skin.edge.cavity;
    ctx.fillRect(0, 0, w, h);
    const liner = h * 0.17;
    ctx.strokeStyle = skin.edge.medium;
    ctx.lineWidth = h * 0.09;
    ctx.beginPath();
    for (let x = 0; x <= w; x++) {
      const y = h / 2 + Math.sin((x / period) * Math.PI * 2) * (h / 2 - liner - ctx.lineWidth / 2);
      x ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke();
    ctx.fillStyle = skin.edge.liner;
    ctx.fillRect(0, 0, w, liner);
    ctx.fillRect(0, h - liner, w, liner);
    ctx.fillStyle = 'rgba(60,35,12,0.35)';
    ctx.fillRect(0, liner, w, 1.5);
    ctx.fillRect(0, h - liner - 1.5, w, 1.5);
    fluteCanvases.set(skin, c);
  }
  const t = finishTexture(fluteCanvases.get(skin), aniso);
  t.wrapS = THREE.RepeatWrapping;
  return t;
}
const FLUTE_TILE = FLUTE * 4;

function stamp(ctx, r, draw) {
  // rubber-stamp look: draw, then knock random specks out of the ink
  const c = canvas(ctx.canvas.width, ctx.canvas.height);
  const s = c.getContext('2d');
  draw(s);
  s.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < c.width * c.height / 90; i++) {
    s.fillStyle = `rgba(0,0,0,${0.3 + r() * 0.7})`;
    s.fillRect(r() * c.width, r() * c.height, 1 + r() * 2.5, 1 + r() * 2);
  }
  ctx.drawImage(c, 0, 0);
}

function upArrows(ctx, w, h, ppu, r, { x = 0.5, y = 0.3, size = 0.55, cap = 0.32 } = {}) {
  const u = Math.min(size * ppu, h * cap);
  const x0 = w * x, y0 = h * y;
  stamp(ctx, r, (s) => {
    s.strokeStyle = skin.arrows;
    s.fillStyle = skin.arrows;
    s.lineWidth = u * 0.06;
    s.strokeRect(x0 - u * 0.75, y0 - u * 0.55, u * 1.5, u * 1.1);
    for (const dx of [-0.3, 0.3]) {
      const x = x0 + dx * u;
      s.fillRect(x - u * 0.06, y0 - u * 0.2, u * 0.12, u * 0.6);
      s.beginPath();
      s.moveTo(x - u * 0.2, y0 - u * 0.15);
      s.lineTo(x, y0 - u * 0.45);
      s.lineTo(x + u * 0.2, y0 - u * 0.15);
      s.closePath();
      s.fill();
    }
    s.font = `bold ${u * 0.22}px system-ui, sans-serif`;
    s.textAlign = 'center';
    s.fillText('THIS WAY UP', x0, y0 + u * 0.95);
  });
}

function recycleMark(ctx, x0, y0, rad, r) {
  stamp(ctx, r, (s) => {
    s.strokeStyle = skin.ink;
    s.fillStyle = skin.ink;
    s.lineWidth = rad * 0.16;
    for (let k = 0; k < 3; k++) {
      // three chasing arrows on a circle
      const a0 = -Math.PI / 2 + (k * 2 * Math.PI) / 3 + 0.3;
      const a1 = a0 + (2 * Math.PI) / 3 - 0.75;
      s.beginPath();
      s.arc(x0, y0, rad, a0, a1);
      s.stroke();
      const hx = x0 + Math.cos(a1) * rad, hy = y0 + Math.sin(a1) * rad;
      const tx = -Math.sin(a1), ty = Math.cos(a1), nx = Math.cos(a1), ny = Math.sin(a1);
      s.beginPath();
      s.moveTo(hx + tx * rad * 0.45, hy + ty * rad * 0.45);
      s.lineTo(hx + nx * rad * 0.3, hy + ny * rad * 0.3);
      s.lineTo(hx - nx * rad * 0.3, hy - ny * rad * 0.3);
      s.closePath();
      s.fill();
    }
    s.font = `bold ${rad * 0.42}px system-ui, sans-serif`;
    s.textAlign = 'center';
    s.textBaseline = 'top';
    s.fillText('RECYCLABLE', x0, y0 + rad * 1.45);
  });
}

// lot / batch code printed on the carton, derived from the release id
export function lotCode(id) {
  const r = rng(id + 'lot');
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += a[Math.floor(r() * a.length)];
  return `${s.slice(0, 3)}-${s.slice(3)}`;
}

function certificate(ctx, w, h, ppu, r) {
  const rad = Math.min(0.7 * ppu, h * 0.3);
  const x0 = w * 0.28, y0 = h * 0.55;
  stamp(ctx, r, (s) => {
    s.strokeStyle = skin.ink;
    s.fillStyle = skin.ink;
    s.lineWidth = rad * 0.04;
    s.beginPath();
    s.arc(x0, y0, rad, 0, Math.PI * 2);
    s.stroke();
    s.beginPath();
    s.arc(x0, y0, rad * 0.62, 0, Math.PI * 2);
    s.stroke();
    s.textAlign = 'center';
    s.textBaseline = 'middle';
    s.font = `bold ${rad * 0.15}px system-ui, sans-serif`;
    const ring = (text, radius, start, dir) => {
      const step = (dir * 0.95 * Math.PI) / text.length;
      [...text].forEach((ch, i) => {
        const a = start + step * (i + 0.5);
        s.save();
        s.translate(x0 + Math.cos(a) * radius, y0 + Math.sin(a) * radius);
        s.rotate(a + (dir > 0 ? -Math.PI / 2 : Math.PI / 2));
        s.fillText(ch, 0, 0);
        s.restore();
      });
    };
    ring('BOX CERTIFICATE', rad * 0.81, Math.PI * 1.03, 1);
    ring('SINGLE WALL · B FLUTE', rad * 0.81, Math.PI * 0.97, -1);
    s.font = `bold ${rad * 0.12}px system-ui, sans-serif`;
    s.fillText('BURSTING', x0, y0 - rad * 0.22);
    s.fillText('TEST', x0, y0 - rad * 0.06);
    s.font = `bold ${rad * 0.2}px system-ui, sans-serif`;
    s.fillText('200', x0, y0 + rad * 0.14);
    s.font = `${rad * 0.1}px system-ui, sans-serif`;
    s.fillText('LBS PER SQ IN', x0, y0 + rad * 0.33);
  });
}

function fragile(ctx, w, h, ppu, r) {
  const u = Math.min(0.42 * ppu, h * 0.2);
  stamp(ctx, r, (s) => {
    s.translate(w * 0.06 + u * 2.6, h * 0.5);
    s.rotate(deg(-5));
    s.strokeStyle = skin.accent;
    s.fillStyle = skin.accent;
    s.lineWidth = u * 0.08;
    s.strokeRect(-u * 2.5, -u * 0.75, u * 5, u * 1.5);
    s.textAlign = 'center';
    s.textBaseline = 'middle';
    s.font = `900 ${u * 0.62}px system-ui, sans-serif`;
    s.fillText('FRAGILE', 0, -u * 0.18);
    s.font = `bold ${u * 0.26}px system-ui, sans-serif`;
    s.fillText('PHOTOGRAPHIC FILM · KEEP COOL', 0, u * 0.42);
  });
}

// Label text, the same fields for every carton (release pack, sealed pack, shipper):
// { seed, kicker, date, title, line, right: [two short lines], code, big (tag labels: the big number) }
const labelScale = () => (res >= 0.7 ? 1 : 0.5);

// stark black-on-white tag with a big index number (skin label: 'tag')
function tagLabelTexture(L, aniso) {
  const W = 1200, H = 800, k = labelScale();
  const c = canvas(W * k, H * k);
  const ctx = c.getContext('2d');
  ctx.scale(k, k);
  const r = rng(L.seed + 'label');
  const mono = (px, weight = 'bold') => `${weight} ${px}px "DejaVu Sans Mono", Menlo, Consolas, monospace`;
  ctx.fillStyle = '#fafafa';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#0c0c0c';
  ctx.font = '900 520px "DejaVu Sans", Impact, sans-serif';
  ctx.fillText(L.big, 40, 560, 700);
  ctx.fillRect(40, 600, W - 80, 10);
  ctx.font = mono(34);
  ctx.fillText(L.title.toUpperCase().slice(0, 40), 40, 660);
  ctx.font = mono(26, 'normal');
  ctx.fillText(`${L.date} · ${L.line}`, 40, 705);
  ctx.fillText(`FILM PACKAGING ARCHIVE / ${L.kicker}`, 40, 745);
  // vertical stripe block on the right
  let x = 760;
  while (x < W - 50) {
    const bw = 4 + r() * 26;
    ctx.fillRect(x, 60, bw, 470);
    x += bw + 4 + r() * 18;
  }
  ctx.font = mono(22, 'normal');
  ctx.save();
  ctx.translate(W - 30, 60);
  ctx.rotate(Math.PI / 2);
  ctx.fillText(`IDX ${lotCode(L.seed)} · REV 1.0`, 0, 0);
  ctx.restore();
  return finishTexture(c, aniso);
}

// thermal shipping label, drawn at 2x for crisp text
function labelTexture(L, aniso) {
  const W = 1200, H = 800, k = labelScale();
  const c = canvas(W * k, H * k);
  const ctx = c.getContext('2d');
  ctx.scale(k, k);
  const r = rng(L.seed + 'label');
  ctx.fillStyle = '#f3f0e8';
  ctx.fillRect(0, 0, W, H);
  const mono = (px, weight = 'bold') => `${weight} ${px}px "DejaVu Sans Mono", Menlo, Consolas, monospace`;
  const sans = (px, weight = 'bold') => `${weight} ${px}px "Arial Narrow", "Roboto Condensed", "DejaVu Sans Condensed", system-ui, sans-serif`;
  const fit = (text, font, px, maxW) => {
    for (; px > 10; px -= 2) {
      ctx.font = font(px);
      if (ctx.measureText(text).width <= maxW) break;
    }
    return px;
  };
  ctx.fillStyle = '#161616';
  ctx.strokeStyle = '#161616';
  ctx.lineWidth = 8;
  ctx.strokeRect(24, 24, W - 48, H - 48);
  // header band
  ctx.fillRect(24, 24, W - 48, 120);
  ctx.fillStyle = '#f3f0e8';
  ctx.textBaseline = 'middle';
  ctx.font = sans(fit('FILM PACKAGING ARCHIVE', sans, 78, W - 120));
  ctx.fillText('FILM PACKAGING ARCHIVE', 60, 86);
  ctx.fillStyle = '#161616';
  ctx.font = mono(30);
  ctx.fillText(L.kicker, 60, 186);
  ctx.textAlign = 'right';
  ctx.fillText(L.date, W - 60, 186);
  ctx.textAlign = 'left';
  ctx.font = sans(fit(L.title.toUpperCase(), sans, 150, W - 120), 900);
  ctx.fillText(L.title.toUpperCase(), 56, 296);
  ctx.fillRect(24, 382, W - 48, 6);
  ctx.font = mono(64);
  ctx.fillText(L.line, 60, 446, 680);
  ctx.textAlign = 'right';
  ctx.font = mono(30, 'normal');
  ctx.fillText(L.right[0], W - 60, 432);
  ctx.fillText(L.right[1], W - 60, 470);
  ctx.textAlign = 'left';
  ctx.fillRect(24, 508, W - 48, 6);
  // fake barcode
  const bx0 = 70, bx1 = W - 70, by = 540, bh = 160;
  const modules = [];
  for (let n = 0; n < 200 && modules.reduce((a, b) => a + b, 0) < 190;) modules.push(1 + Math.floor(r() * 3)), n++;
  const total = modules.reduce((a, b) => a + b, 0);
  const mw = (bx1 - bx0) / total;
  let x = bx0;
  modules.forEach((m, i) => {
    if (i % 2 === 0) ctx.fillRect(Math.round(x), by, Math.round(m * mw), bh);
    x += m * mw;
  });
  ctx.font = mono(30, 'normal');
  ctx.textAlign = 'center';
  ctx.fillText(L.code.split('').join(' '), W / 2, by + bh + 32);
  // thermal print: faded streaks and specks
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.05 + r() * 0.08})`;
    ctx.fillRect(0, r() * H, W, 2 + r() * 6);
  }
  ctx.globalCompositeOperation = 'source-over';
  const bg = canvas(W * k, H * k).getContext('2d');
  bg.scale(k, k);
  bg.fillStyle = '#f3f0e8';
  bg.fillRect(0, 0, W, H);
  bg.drawImage(c, 0, 0, W, H);
  for (let i = 0; i < 1800; i++) {
    bg.fillStyle = r() < 0.5 ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.35)';
    bg.fillRect(r() * W, r() * H, 1.5, 1.5);
  }
  return finishTexture(bg.canvas, aniso);
}

// ---------- micrographics: fine print listing the contents ----------
const MONO = '"DejaVu Sans Mono", Menlo, Consolas, monospace';
const COND = '"DejaVu Sans Condensed", "Arial Narrow", "Roboto Condensed", system-ui, sans-serif';

// ink-only canvas (transparent background) of w x h world units at up to `ppu` px per unit, long side <= max px
function inkCanvas(w, h, ppu, max) {
  const s = Math.min(ppu * res, (max * Math.max(res, 0.25)) / w, (max * Math.max(res, 0.25)) / h);
  const c = canvas(w * s, h * s);
  const ctx = c.getContext('2d');
  ctx.fillStyle = ctx.strokeStyle = skin.micro;
  return { c, ctx, W: c.width, H: c.height };
}

const itemName = (it) => boxName(it).toUpperCase();
export const contentsLine = (items) => items.map(itemName).join('  ·  ') + '  ·  ';

// short format for the packing list: "Instant Pack Film" -> "PACK"
const shortFormat = (f) => String(f).toUpperCase().split(/\s+/).filter((w) => !['INSTANT', 'FILM'].includes(w)).join(' ').slice(0, 8) || String(f).toUpperCase().slice(0, 8);

// packing list for a side wall: numbered lines (brand/product, format, ISO), two columns past 10 items.
// w = panel width; the height follows the content, at most maxH. Returns { texture, h }.
function manifestTexture(release, items, lot, w, maxH, aniso) {
  const n = items.length;
  const cols = n > 10 ? 2 : 1;
  const perCol = Math.ceil(n / cols);
  const rows = items.map((it, i) => [String(i + 1).padStart(2, '0'), itemName(it), shortFormat(it.format), `ISO ${it.iso}`]);
  const wName = Math.max(...rows.map((r) => r[1].length), 15);
  const wFmt = Math.max(...rows.map((r) => r[2].length), 3);
  const wIso = Math.max(...rows.map((r) => r[3].length));
  const chars = 3 + wName + 2 + wFmt + 2 + wIso;
  const lines = perCol + 6.2; // title, sub, rule, column heads, rows, rule, footer
  // font size in world units: as large as the width allows, then the height follows
  const probe = canvas(2, 2).getContext('2d');
  probe.font = `100px ${MONO}`;
  const emU = probe.measureText('M').width / 100;
  const padU = w * 0.035, gapU = w * 0.04;
  const fsU = Math.min((w - 2 * padU - gapU * (cols - 1)) / cols / (chars * emU), (maxH - 2 * padU) / (lines * 1.32));
  const h = Math.min(maxH, 2 * padU + lines * 1.32 * fsU);
  const { c, ctx, W, H } = inkCanvas(w, h, 1100, 2048);
  const px = W / w;
  const pad = padU * px, gap = gapU * px, fs = fsU * px;
  const colW = (W - 2 * pad - gap * (cols - 1)) / cols;
  const em = emU;
  const lh = fs * 1.32;
  ctx.lineWidth = Math.max(2, fs * 0.12);
  ctx.strokeRect(ctx.lineWidth, ctx.lineWidth, W - 2 * ctx.lineWidth, H - 2 * ctx.lineWidth);
  ctx.textBaseline = 'top';
  let y = pad;
  ctx.font = `bold ${fs * 1.25}px ${COND}`;
  ctx.fillText('PACKING LIST · CONTENTS', pad, y);
  ctx.textAlign = 'right';
  ctx.fillText(`REL ${release.id.toUpperCase()}`, W - pad, y);
  ctx.textAlign = 'left';
  y += lh * 1.25;
  ctx.font = `${fs}px ${MONO}`;
  ctx.fillText(`${n} ITEM${n === 1 ? '' : 'S'} · LOT ${lot} · PACKED ${release.date} · FILM PACKAGING ARCHIVE`, pad, y, W - 2 * pad);
  y += lh;
  ctx.fillRect(pad, y + lh * 0.2, W - 2 * pad, Math.max(1.5, fs * 0.08));
  y += lh * 0.6;
  const cell = (r, x, yy) => {
    let cx = x;
    for (const [text, width] of [[r[0], 3], [r[1], wName + 2], [r[2], wFmt + 2], [r[3], wIso]]) {
      ctx.fillText(text.length > width ? text.slice(0, width - 1) + '…' : text, cx, yy);
      cx += width * em * fs;
    }
  };
  for (let k = 0; k < cols; k++) {
    const x = pad + k * (colW + gap);
    ctx.font = `bold ${fs}px ${MONO}`;
    cell(['NO', 'BRAND / PRODUCT', 'FMT', 'ISO'], x, y);
    ctx.font = `${fs}px ${MONO}`;
    rows.slice(k * perCol, (k + 1) * perCol).forEach((r, i) => cell(r, x, y + lh * (i + 1.2)));
    if (k) ctx.fillRect(x - gap / 2, y, Math.max(1, fs * 0.06), lh * (perCol + 1.2));
  }
  y += lh * (perCol + 1.5);
  ctx.fillRect(pad, y, W - 2 * pad, Math.max(1.5, fs * 0.08));
  y += lh * 0.35;
  ctx.font = `${fs * 0.8}px ${COND}`;
  ctx.fillText('SCANS: FILM-PACKAGING ARCHIVE (DEKUNUKEM & CONTRIBUTORS) · BOX DESIGNS © THEIR MAKERS · HANDLE WITH CARE · KEEP DRY · KEEP COOL', pad, y, W - 2 * pad);
  return { texture: finishTexture(c, aniso), h };
}

// text repeated along a line from (0, 0) to (len, 0), clipped to a band of height b
function repeatText(ctx, text, len, b) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, -b / 2, len, b);
  ctx.clip();
  const step = ctx.measureText(text).width;
  for (let x = 0; x < len; x += step) ctx.fillText(text, x, 0);
  ctx.restore();
}

// border band of repeated contents text around the shipping label (w x h includes the band of width m)
function frameBandTexture(text, w, h, m, aniso) {
  const { c, ctx, W, H } = inkCanvas(w, h, 900, 2048);
  const b = (m / w) * W;
  ctx.font = `600 ${b * 0.62}px ${COND}`;
  ctx.textBaseline = 'middle';
  for (const [x, y, a, len] of [[b, b / 2, 0, W - 2 * b], [W - b / 2, b, Math.PI / 2, H - 2 * b],
    [W - b, H - b / 2, Math.PI, W - 2 * b], [b / 2, H - b, -Math.PI / 2, H - 2 * b]]) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    repeatText(ctx, text, len, b);
    ctx.restore();
  }
  for (const [x, y] of [[0, 0], [W - b, 0], [0, H - b], [W - b, H - b]]) ctx.fillRect(x + b * 0.2, y + b * 0.2, b * 0.6, b * 0.6);
  return finishTexture(c, aniso);
}

// a strip of repeated contents text between two hairlines (flap edges)
function edgeBandTexture(text, w, h, aniso) {
  const { c, ctx, W, H } = inkCanvas(w, h, 900, 4096);
  const rule = Math.max(1, H * 0.06);
  ctx.fillRect(0, 0, W, rule);
  ctx.fillRect(0, H - rule, W, rule);
  ctx.font = `600 ${H * 0.6}px ${COND}`;
  ctx.textBaseline = 'middle';
  ctx.translate(0, H / 2);
  repeatText(ctx, text, W, H);
  return finishTexture(c, aniso);
}

function tapeTexture(zigzag, aniso) {
  const w = 128, h = 256;
  const c = canvas(w, h);
  const ctx = c.getContext('2d');
  const r = rng('tape');
  const t = skin.tape;
  ctx.fillStyle = t.fill;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 26; i++) {
    ctx.fillStyle = r() < 0.5 ? `rgba(${t.light},0.10)` : `rgba(${t.dark},0.08)`;
    ctx.fillRect(r() * w, 0, 1 + r() * 3, h); // lengthwise sheen streaks (v runs along the tape)
  }
  ctx.fillStyle = t.edge;
  ctx.fillRect(0, 0, 3, h);
  ctx.fillRect(w - 3, 0, 3, h);
  if (t.text) {
    // micro-text printed along the tape
    ctx.save();
    ctx.translate(w / 2, 0);
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = t.text;
    ctx.font = `bold 13px ${MONO}`;
    ctx.textBaseline = 'middle';
    for (let x = 0; x < h; x += 150) ctx.fillText('CARGO · 0451 · HANDLE WITH CARE ·', x, 0);
    ctx.restore();
  }
  if (zigzag) {
    // dispenser-cut end at v = 0 (canvas bottom)
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.moveTo(0, h);
    const teeth = 7;
    for (let i = 0; i <= teeth * 2; i++) ctx.lineTo((i / (teeth * 2)) * w, h - (i % 2 ? 12 : 2));
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  }
  return finishTexture(c, aniso);
}

// ---------- geometry ----------
// A board slab: `thin` = axis index of its thickness, `outer` = sign of the printed side along that axis.
// Faces across the thickness show the fluted cut edge.
function slab(size, thin, outer, outerMat, innerMat, edgeMat) {
  const g = new THREE.BoxGeometry(...size);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  const mats = [];
  for (let f = 0; f < 6; f++) {
    const axis = f >> 1;
    const sign = f & 1 ? -1 : 1;
    if (axis === thin) {
      mats.push(sign === outer ? outerMat : innerMat);
      continue;
    }
    mats.push(edgeMat);
    const along = [0, 1, 2].find((a) => a !== thin && a !== axis);
    for (let i = f * 4; i < f * 4 + 4; i++) {
      const p = [pos.getX(i), pos.getY(i), pos.getZ(i)];
      uv.setXY(i, p[along] / FLUTE_TILE, (p[thin] + size[thin] / 2) / size[thin]);
    }
  }
  const m = new THREE.Mesh(g, mats);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// ---------- packing ----------
// Film boxes lie print-up in layers; each layer is shelf-packed (rows across the carton). For every candidate
// footprint the boxes go, biggest first, into the first layer/row with room. The winner uses the least board
// with little empty space, and is not much taller than wide (cube-ish, like a real shipping carton).
// dims: closed film box sizes [w, h, d] standing (x, y, z; front = +z).
export function packLayout(dims) {
  const items = dims.map(([w, h, d], i) => ({ i, d, long: Math.max(w, h), short: Math.min(w, h), turned: w < h }))
    .sort((a, b) => b.long * b.short - a.long * a.short || b.d - a.d);
  const minSide = Math.max(...items.map((it) => it.short));
  const maxW = Math.max(...items.map((it) => it.long)) * 3.2;
  const volume = items.reduce((s, it) => s + it.long * it.short * it.d, 0);
  let best = null;
  for (let W = minSide; W <= maxW; W += 0.1) {
    for (let D = minSide; D <= W + 1e-6; D += 0.1) {
      const layers = [];
      let ok = true;
      for (const it of items) {
        // long side along x if it fits, else across
        const opts = [[it.long, it.short, false], [it.short, it.long, true]].filter(([fx, fz]) => fx <= W + 1e-6 && fz <= D + 1e-6);
        if (!opts.length) { ok = false; break; }
        let done = false;
        for (const layer of [...layers, null]) {
          const L = layer ?? { rows: [], depth: -GAP, thick: 0, items: [] };
          for (const [fx, fz, rot] of opts) {
            let row = L.rows.find((r) => r.w + GAP + fx <= W + 1e-6 && fz <= r.d + 1e-6);
            if (!row && L.depth + GAP + fz <= D + 1e-6) {
              row = { w: -GAP, d: fz, z: L.depth + GAP, items: [] };
              L.rows.push(row);
              L.depth = row.z + fz;
            }
            if (!row) continue;
            row.items.push({ it, fx, fz, x: row.w + GAP, rot });
            row.w += GAP + fx;
            L.thick = Math.max(L.thick, it.d);
            done = true;
            break;
          }
          if (done) {
            if (!layer) layers.push(L);
            break;
          }
        }
      }
      if (!ok) continue;
      const width = Math.max(...layers.flatMap((L) => L.rows.map((r) => r.w)));
      const depth = Math.max(...layers.map((L) => L.depth));
      const H = layers.reduce((s, L) => s + L.thick + GAP, -GAP);
      const [cw, cd, ch] = [width + 2 * CLEAR, depth + 2 * CLEAR, H + CLEAR];
      const cost = (2 * (cw * cd + cw * ch + cd * ch) + 0.6 * (cw * cd * ch - volume)) * (1 + 0.6 * Math.max(0, ch / cd - 0.9));
      if (best && cost >= best.cost) continue;
      // centre every row across and every layer front to back
      const placed = [];
      let y = 0;
      for (const L of layers) {
        for (const r of L.rows) {
          for (const o of r.items) {
            placed.push({ i: o.it.i, x: o.x + o.fx / 2 - r.w / 2, y: y + o.it.d / 2, z: r.z + r.d / 2 - L.depth / 2, yaw: o.rot !== o.it.turned });
          }
        }
        y += L.thick + GAP;
      }
      best = { cost, W: cw, D: cd, H: ch, placed };
    }
  }
  // the carton's long side runs along x
  if (best.D > best.W) {
    for (const p of best.placed) [p.x, p.z, p.yaw] = [p.z, -p.x, !p.yaw];
    [best.W, best.D] = [best.D, best.W];
  }
  return best;
}

// Contents taken out: standing on the ground in front of the carton, fronts to +z, arranged by size so that every
// box stays in sight and easy to tap: the tallest boxes in the back row, the smallest in the front (rows of at most
// 7, each further row nearer the viewer); within a row the tallest stand in the middle with the others outwards,
// and the shorter a box, the further forward it stands (a shallow stagger: big ones behind). Size: standing height
// (what hides what from the camera, which looks down at the rows), then volume. z0: the first row's back edge is
// ROW_GAP in front of it. Returns { at: pose per item, order: items in display order (back row left -> right,
// then the rows in front), which is also the browse order }.
export function rowLayout(dims, z0, perRow = 7) {
  const GX = 0.45, GZ = 0.9, STAGGER = 0.7;
  const vol = (i) => dims[i][0] * dims[i][1] * dims[i][2];
  const bySize = dims.map((d, i) => i).sort((a, b) => dims[b][1] - dims[a][1] || vol(b) - vol(a) || a - b);
  const at = [];
  const order = [];
  let z = z0 + ROW_GAP;
  for (let r = 0; r * perRow < dims.length; r++) {
    const ids = bySize.slice(r * perRow, (r + 1) * perRow);
    const row = [];
    ids.forEach((i, k) => (k % 2 ? row.unshift(i) : row.push(i))); // tallest in the middle, then outwards
    const top = dims[ids[0]][1];
    const forward = (i) => (1 - dims[i][1] / top) * STAGGER;
    const depth = Math.max(...ids.map((i) => dims[i][2] + forward(i)));
    let x = -(row.reduce((s, i) => s + dims[i][0], 0) + GX * (row.length - 1)) / 2;
    for (const i of row) {
      at[i] = { pos: new THREE.Vector3(x + dims[i][0] / 2, dims[i][1] / 2, z + forward(i) + dims[i][2] / 2), quat: new THREE.Quaternion() };
      x += dims[i][0] + GX;
    }
    order.push(...row);
    z += depth + GZ;
  }
  return { at, order };
}

// reference-counted textures shared between cartons (see Carton: faces that carry nothing carton-specific)
const sharedTextures = new Map(); // key -> { tex, refs }
function sharedTexture(key, make) {
  let e = sharedTextures.get(key);
  if (!e) {
    e = { tex: make(), refs: 0 };
    e.tex.userData.shared = key;
    sharedTextures.set(key, e);
  }
  e.refs++;
  return e.tex;
}
function releaseShared(tex) {
  const e = sharedTextures.get(tex.userData.shared);
  if (e && --e.refs === 0) {
    e.tex.dispose();
    sharedTextures.delete(tex.userData.shared);
  }
}

// Things printed or stuck on a board face sit in separate layers above it, far enough apart for the depth buffer
// at the distances cartons are seen from (no flicker in motion): bands, tape, packing list; labels and tape tabs;
// knife cuts on the tape. Their materials are also pulled forward in depth (polygonOffset) as a backstop.
const LIFT = [0.004, 0.008, 0.012];
const DECAL_OFFSET = (layer) => ({ polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -4 * layer });

// ---------- cartons ----------
// A regular slotted carton: walls, floor, four top flaps, tape, label, marks. Used for release packs, sealed
// (not yet released) packs and the weekly master shippers.
// W, D, Hin: inner size. label: label fields (see labelTexture). lot, lotLine: lot code + the line under it on the
// left end wall. band: fine print along the flap edges and around the label (null: none). manifest(mw, maxH):
// packing-list decal { texture, h } for the right end wall (null: none). fragile: the FRAGILE stamp.
// res: texture resolution scale (cartons only seen from afar use less).
export class Carton {
  constructor({ W, D, Hin, skin: skinName = 'kraft', seed, label: labelSpec, lot, lotLine, band = null, manifest = null,
    fragile: withFragile = true, aniso = 1, res: resolution = 1 }) {
    skin = SKINS[skinName] ?? SKINS.kraft;
    res = resolution;
    this.skin = skin;
    this.root = new THREE.Group();
    this.disposables = [];
    this.shared = [];
    const X = W / 2 + T, Z = D / 2 + T;
    const top = T + Hin;          // side walls' top edge; minor flaps lie on it, major flaps on those
    this.size = { W, D, Hin, X, Z, top, H: top + 2 * T };
    // faces that don't carry anything of this carton (inside faces, unprinted or skin-only prints, edges, tape)
    // are shared by all cartons of the same skin, size and resolution; only per-carton prints get their own canvas
    const share = (key, make) => {
      const t = sharedTexture(`${skinName}|${res}|${aniso}|${key}`, make);
      this.shared.push(t);
      return t;
    };
    const tex = (w, h, o, key) => (key
      ? share(`${o.inner ? 'inner' : key}|${w.toFixed(3)}|${h.toFixed(3)}|${o.flutes}|${o.face}`, () => boardTexture(w, h, { aniso, ...o, seed: `${key}${w}${h}` }))
      : this.keep(boardTexture(w, h, { aniso, ...o })));
    const mat = (o) => this.keep(new THREE.MeshStandardMaterial({ roughness: 0.92, ...o }));
    const edge = mat({ map: share('flute', () => fluteTexture(aniso)) });
    // prints.key: the outer print doesn't depend on this carton (shareable); no key with a print: carton-specific
    const board = (w, h, prints = {}, flutes = 'y', face = '') => [
      mat({ map: tex(w, h, { seed: seed + w + h + 'o', print: prints.outer, flutes, face }, prints.outer && !prints.key ? null : prints.key ?? 'plain'), roughness: skin.roughness ?? 0.92 }),
      mat({ map: tex(w, h, { seed: seed + w + h + 'i', inner: true, flutes }, 'inner') }),
    ];

    // micrographics: ink-only decals with their own high-res canvases (the board textures are too coarse)
    const contents = band;
    const decal = (map, w, h) => {
      const m = new THREE.Mesh(this.keep(new THREE.PlaneGeometry(w, h)),
        mat({ map: this.keep(map), transparent: true, depthWrite: false, ...DECAL_OFFSET(1) }));
      m.receiveShadow = true;
      return m;
    };

    // walls (front/back one board thicker so the major flaps hinge above the minor ones) and floor
    const fbH = top + T;
    const [frontO, frontI] = board(2 * X, fbH, { outer: withFragile ? fragile : null, key: withFragile ? 'fragile' : 'plain' }, 'y', 'front');
    const front = slab([2 * X, fbH, T], 2, 1, frontO, frontI, edge);
    front.position.set(0, fbH / 2, D / 2 + T / 2);
    const [backO, backI] = board(2 * X, fbH, { outer: certificate, key: 'certificate' }, 'y', 'back');
    const back = slab([2 * X, fbH, T], 2, -1, backO, backI, edge);
    back.position.set(0, fbH / 2, -D / 2 - T / 2);
    // right side wall: packing list under small "this way up" arrows; left: big arrows, recycle mark, lot code
    const sidePrints = {
      // arrows sit off-centre: the tape tab covers the middle of the end walls
      1: (ctx, w, h, ppu, r) => upArrows(ctx, w, h, ppu, r, { x: 0.2, y: 0.13, size: 0.4, cap: 0.17 }),
      [-1]: (ctx, w, h, ppu, r) => {
        upArrows(ctx, w, h, ppu, r, { x: 0.25 });
        const rad = Math.min(0.22 * ppu, h * 0.08);
        recycleMark(ctx, w * 0.2, h * 0.78, rad, r);
        stamp(ctx, r, (s) => {
          s.fillStyle = skin.ink;
          s.textAlign = 'right';
          s.font = `bold ${rad * 0.55}px ${MONO}`;
          s.fillText(`LOT ${lot}`, w * 0.92, h * 0.8);
          s.font = `${rad * 0.42}px ${MONO}`;
          s.fillText(lotLine, w * 0.92, h * 0.8 + rad * 0.6);
        });
      },
    };
    const sides = [1, -1].map((s) => {
      const [o, i] = board(D, top, { outer: sidePrints[s], key: s > 0 ? 'arrows' : null }, 'y', 'side');
      const m = slab([T, top, D], 0, s, o, i, edge);
      m.position.set(s * (W / 2 + T / 2), top / 2, 0);
      return m;
    });
    if (manifest) {
      const mw = D * 0.86;
      const { texture: manifestTex, h: mh } = manifest(mw, Math.min(top * 0.6, mw * 0.8));
      const m = decal(manifestTex, mw, mh);
      m.rotation.y = Math.PI / 2;
      m.position.set(X + LIFT[0], top * 0.36, 0); // centre of the area below the arrows
      this.root.add(m);
    }
    const [floorO, floorI] = board(W, D, {}, 'x');
    const floor = slab([W, T, D], 1, -1, floorO, floorI, edge);
    floor.position.set(0, T / 2, 0);
    front.name = 'front';
    back.name = 'back';
    [sides[0].name, sides[1].name] = ['right', 'left'];
    floor.name = 'floor';
    this.root.add(front, back, ...sides, floor);

    // top flaps: pivot on the wall's outer top edge, slab lying inwards in the closed pose
    const flapD = D / 2 + T;
    this.flaps = [];
    const flap = (pivotPos, size, offset, axis, sign, openDeg, t0) => {
      const pivot = new THREE.Group();
      pivot.position.copy(pivotPos);
      const [o, i] = board(size[0], size[2], {}, axis === 'x' ? 'x' : 'y', 'lid');
      const m = slab(size, 1, 1, o, i, edge);
      m.name = `flap ${axis === 'x' ? (sign > 0 ? 'front' : 'back') : sign < 0 ? 'right' : 'left'}`;
      m.position.copy(offset);
      pivot.add(m);
      this.root.add(pivot);
      const f = { pivot, axis, sign, open: deg(openDeg), t0, t1: t0 + 0.2 };
      this.flaps.push(f);
      return f;
    };
    const minorDepth = Math.min(flapD, W / 2);
    for (const s of [1, -1]) {
      flap(new THREE.Vector3(s * X, top, 0), [minorDepth, T, D], new THREE.Vector3(-s * minorDepth / 2, T / 2, 0), 'z', -s, 122, 0.2 + (s > 0 ? 0.03 : 0));
    }
    const major = [1, -1].map((s) =>
      flap(new THREE.Vector3(0, top + T, s * Z), [2 * X, T, flapD], new THREE.Vector3(0, T / 2, -s * flapD / 2), 'x', s, s > 0 ? 118 : 112, s > 0 ? 0.1 : 0.14));

    // packing tape along the seam, over the end walls; it is slit along the seam first
    const tw = Math.min(0.75, D * 0.26);
    const tapeMat = mat({ map: share('tape', () => tapeTexture(false, aniso)), transparent: true, roughness: skin.tape.roughness, depthWrite: false, ...DECAL_OFFSET(1) });
    const tabMat = mat({ map: share('tape-tab', () => tapeTexture(true, aniso)), transparent: true, roughness: skin.tape.roughness, depthWrite: false, ...DECAL_OFFSET(2) });
    const plane = (w, h, m) => {
      const p = new THREE.Mesh(this.keep(new THREE.PlaneGeometry(w, h)), m);
      p.receiveShadow = true;
      return p;
    };
    const tabLen = (this.tabLen = Math.min(0.7, top * 0.45));
    this.tapeHalves = [];
    major.forEach((f, k) => {
      const s = k ? -1 : 1;
      // on the flap top, from the seam half a tape width outwards (flap-local: seam at z = -s * flapD)
      const half = plane(tw / 2, 2 * X, tapeMat);
      half.rotation.set(-Math.PI / 2, 0, Math.PI / 2); // tape texture runs along v
      half.position.set(0, T + LIFT[0], -s * (flapD - tw / 4));
      f.pivot.add(half);
      // over the flap's end edges, down to the side wall top
      for (const e of [1, -1]) {
        const lip = plane(tw / 2, 2 * T, tapeMat);
        lip.rotation.y = e * Math.PI / 2;
        lip.position.set(e * (X + LIFT[0]), 0, -s * (flapD - tw / 4));
        f.pivot.add(lip);
      }
      this.tapeHalves.push(half);
      // contents fine print along the flap's hinge edge
      if (!contents) return;
      const bh = Math.min(0.085, flapD * 0.08);
      const band = decal(edgeBandTexture(contents, 2 * X * 0.92, bh, aniso), 2 * X * 0.92, bh);
      band.rotation.set(-Math.PI / 2, 0, s > 0 ? 0 : Math.PI);
      band.position.set(0, T + LIFT[0], -s * (0.05 + bh / 2));
      f.pivot.add(band);
    });
    for (const e of [1, -1]) {
      const tab = plane(tw, tabLen, tabMat);
      tab.rotation.y = e * Math.PI / 2;
      tab.position.set(e * (X + LIFT[1]), top - tabLen / 2, 0); // over the packing list, if they meet
      this.root.add(tab);
    }
    // the knife cut: a dark line that runs along the seam and down the tabs
    const cutMat = mat({ color: 0x2a1a0c, roughness: 1, ...DECAL_OFFSET(3) });
    const cutGeo = this.keep(new THREE.PlaneGeometry(1, 0.014).translate(0.5, 0, 0));
    this.cut = plane(1, 1, cutMat);
    this.cut.geometry = cutGeo;
    this.cut.rotation.x = -Math.PI / 2;
    this.cut.position.set(-X, top + 2 * T + LIFT[1], 0);
    this.cutLen = 2 * X;
    this.root.add(this.cut);
    this.tabCuts = [1, -1].map((e) => {
      const c = new THREE.Mesh(cutGeo, cutMat);
      c.rotation.set(0, e * Math.PI / 2, -Math.PI / 2);
      c.position.set(e * (X + LIFT[2]), top + 2 * T, 0);
      this.root.add(c);
      return c;
    });

    // shipping label on the front wall
    let lh = Math.min(fbH * 0.62, 1.7);
    let lw = lh * 1.5;
    if (lw > X * 0.9) (lw = X * 0.9), (lh = lw / 1.5);
    const label = new THREE.Mesh(this.keep(new THREE.PlaneGeometry(lw, lh)),
      mat({ map: this.keep((skin.label === 'tag' ? tagLabelTexture : labelTexture)(labelSpec, aniso)), roughness: 0.55, ...DECAL_OFFSET(2) }));
    label.position.set(X - lw / 2 - Math.min(0.35, X * 0.12), fbH * 0.48, Z + LIFT[1]);
    label.rotation.z = deg(rng(seed)() * 3 - 1.5);
    label.receiveShadow = true;
    this.root.add(label);
    // printed band of contents fine print around the label
    if (contents) {
      const m = Math.min(0.11, lh * 0.08);
      const [fw, fh] = [lw + 2 * m + 0.06, lh + 2 * m + 0.06];
      const frameBand = decal(frameBandTexture(contents, fw, fh, m, aniso), fw, fh);
      frameBand.position.set(label.position.x, label.position.y, Z + LIFT[0]);
      this.root.add(frameBand);
    }
    this.flapD = flapD;
    this.setOpen(0);
  }

  keep(o) {
    this.disposables.push(o);
    return o;
  }

  // 0 - 0.1: the tape is slit; 0.1 - 0.43: the flaps swing open (majors first, slight overshoot)
  setOpen(t) {
    this.t = t;
    const c = stage(t, 0, 0.07);
    const flapsMoving = t > 0.1;
    this.cut.visible = c > 0 && !flapsMoving;
    this.cut.scale.x = Math.max(1e-3, c * this.cutLen);
    for (const tc of this.tabCuts) {
      const k = stage(t, 0.05, 0.1);
      tc.visible = k > 0 && !flapsMoving;
      tc.scale.x = Math.max(1e-3, k * (this.tabLen + 2 * T));
    }
    for (const f of this.flaps) {
      const k = stage(t, f.t0, f.t1);
      const a = f.open * (k ? outBack(k) : 0);
      f.pivot.rotation.set(0, 0, 0);
      f.pivot.rotation[f.axis] = f.sign * a;
    }
  }

  // local bounds, closed (open: with the flaps up)
  box(open = false) {
    const { X, Z, H } = this.size;
    return new THREE.Box3(new THREE.Vector3(-X, 0, -Z), new THREE.Vector3(X, H + (open ? this.flapD * 0.9 : 0), Z));
  }

  dispose() {
    this.root.traverse((o) => o.geometry?.dispose());
    for (const o of this.disposables) o.dispose();
    for (const t of this.shared) releaseShared(t);
    this.shared = [];
  }
}

// ---------- the release pack ----------
// A carton holding one release's film boxes (packed print-up in layers); opening flies them out into a display
// above it. items: [{ id, dims: [w, h, d], brand, product, format, iso }] in release order.
export class ReleasePack {
  constructor(release, items, { aniso = 1, skin: skinName = 'kraft', res: resolution = 1 } = {}) {
    this.release = release;
    this.items = items;
    const dims = items.map((it) => it.dims);
    // round items (tins, canisters) are packed, carried and set down upright, lid up: in the carton they stand on
    // their bottoms (footprint d × d, layer height h) where cartons lie print-up
    const upright = items.map((it) => it.model === 'round');
    const pack = packLayout(dims.map(([w, h, d], i) => (upright[i] ? [w, d, h] : [w, h, d])));
    const n = items.length;
    const lot = lotCode(release.id);
    this.carton = new Carton({
      W: pack.W, D: pack.D, Hin: pack.H, skin: skinName, seed: release.id, aniso, res: resolution,
      label: {
        seed: release.id, kicker: 'RELEASE PACK', date: release.date, title: release.title, line: `${n} BOX${n === 1 ? '' : 'ES'}`,
        right: ['FRAGILE · FILM', 'NO X-RAY'], code: `FPA ${release.id.toUpperCase()} ${String(n).padStart(3, '0')}`, big: String(n),
      },
      lot, lotLine: `${release.date} · ${n} PCS`, band: contentsLine(items),
      manifest: (mw, maxH) => manifestTexture(release, items, lot, mw, maxH, aniso),
    });
    this.root = this.carton.root;
    this.size = this.carton.size;
    const { Z } = this.size;

    // the open carton's flaps: what a film box taken out has to clear, and how far the front one leans out
    this.carton.setOpen(OPEN);
    this.root.updateMatrixWorld(true);
    const flaps = new THREE.Box3();
    for (const f of this.carton.flaps) flaps.expandByObject(f.pivot);
    this.carton.setOpen(0);
    // film boxes travel with their bottoms above this: over the open flaps and over the boxes already standing in
    // the rows (the tallest stand at the back, the others pass over them)
    this.clearY = Math.max(flaps.max.y, ...dims.map((d) => d[1])) + CLEARANCE + CORNER;

    // film box slots, in display (= browse) order: packed pose (lying print-up / upright, snug) and taken-out pose
    // (standing in the rows in front, by size, clear of the open front flap)
    const lie = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    const fan = rowLayout(dims, Math.max(Z, flaps.max.z + CLEARANCE - ROW_GAP));
    const slotOf = []; // item index -> slot index
    fan.order.forEach((i, k) => (slotOf[i] = k));
    this.order = [...pack.placed].sort((a, b) => b.y - a.y || b.z - a.z || a.x - b.x).map((p) => slotOf[p.i]); // top layer leaves first
    this.slots = [];
    for (const p of pack.placed) {
      const holder = new THREE.Group();
      this.root.add(holder);
      const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw ? Math.PI / 2 : 0);
      this.slots[slotOf[p.i]] = {
        id: items[p.i].id, holder, dims: dims[p.i], model: null,
        from: new THREE.Vector3(p.x, T + p.y, p.z), fromQ: upright[p.i] ? yaw : yaw.multiply(lie),
        to: fan.at[p.i].pos, toQ: fan.at[p.i].quat, k: 0,
      };
    }
    // an inspected film box comes forward out of its row into a lane in front of the whole display
    this.laneZ = Math.max(...this.slots.map((s) => s.to.z + s.dims[2] / 2)) + 0.6;
    this.setOpen(0);
  }

  // Taking the film boxes out (top layer first): each goes straight up until it clears the open flaps, turns upright
  // on its way across and comes straight down onto its spot in the row; each starts as soon as it can't meet one
  // that went before (or one still in the carton). Planned on first use, the same for every carton of a release.
  plan() {
    if (this.planned) return;
    this.planned = true;
    const key = `${this.release.id}|${this.items.map((it) => it.id)}`;
    let p = plans.get(key);
    if (!p) {
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), size = new THREE.Vector3();
      const zero = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
      const paths = this.slots.map((s) => {
        // highest the box reaches below its centre while it turns upright: its centre travels that far above clearY
        let hy = 0;
        for (let i = 0; i <= 16; i++) {
          m.makeRotationFromQuaternion(q.slerpQuaternions(s.fromQ, s.toQ, i / 16));
          const r = m.elements;
          hy = Math.max(hy, (Math.abs(r[1]) * s.dims[0] + Math.abs(r[5]) * s.dims[1] + Math.abs(r[9]) * s.dims[2]) / 2);
        }
        return liftPath(s.from, s.to, this.clearY + hy, CORNER);
      });
      const starts = stagger(this.order, this.slots.map(() => 1), (i, k, b) => {
        const s = this.slots[i];
        this.pose(s, paths[i], k, v, q);
        b.setFromCenterAndSize(zero, size.fromArray(s.dims).addScalar(-2 * TOUCH)).applyMatrix4(m.compose(v, q, one));
      }, { gap: 0.05, step: 0.02 });
      // the first one starts once the flaps are past upright, the last one lands at t = 1
      const span = (1 - OUT) / (Math.max(...starts) + 1);
      p = { paths, t0: starts.map((u) => OUT + u * span), span };
      plans.set(key, p);
    }
    this.slots.forEach((s, i) => Object.assign(s, { path: p.paths[i], t0: p.t0[i], t1: p.t0[i] + p.span }));
  }

  // position and orientation of a film box at progress k along its path
  pose(s, path, k, pos, quat) {
    const d = inOut(k) * path.length;
    path.at(d, pos);
    const [a, b] = path.marks;
    return quat.slerpQuaternions(s.fromQ, s.toQ, smooth(stage(d, a, b)));
  }

  // a loaded film box model (fold 1); its bounds are centred on the slot's holder
  setModel(i, model) {
    const slot = this.slots[i];
    slot.model?.dispose();
    if (slot.model) slot.holder.remove(slot.model.root);
    const bb = model.bounds();
    if (!model.centered) model.root.position.y -= (bb.min.y + bb.max.y) / 2;
    model.root.traverse((o) => (o.userData.releaseSlot = i));
    slot.holder.add(model.root);
    slot.model = model;
  }

  // drop the film box models (textures) again, e.g. when the pack is closed and put back
  clearModels() {
    for (const s of this.slots) {
      if (!s.model) continue;
      s.holder.remove(s.model.root);
      s.model.dispose();
      s.model = null;
    }
  }

  setOpen(t) {
    this.t = t;
    this.carton.setOpen(t);
    if (t > 0) this.plan();
    for (const s of this.slots) {
      s.k = this.planned ? stage(t, s.t0, s.t1) : 0;
      if (s.k === 0) {
        s.holder.position.copy(s.from);
        s.holder.quaternion.copy(s.fromQ);
      } else this.pose(s, s.path, s.k, s.holder.position, s.holder.quaternion);
    }
  }

  // what the camera keeps in view at open state t: the closed carton, then the carton with its flaps up,
  // then the whole display while the boxes come out
  extent(t = 1) {
    const { X, Z, top } = this.size;
    const margin = Math.max(X, Z, top) * 0.15;
    const closed = new THREE.Box3(new THREE.Vector3(-X, 0, -Z), new THREE.Vector3(X, top + 2 * T, Z)).expandByScalar(margin);
    const flaps = new THREE.Box3(new THREE.Vector3(-X - Z * 0.5, 0, -Z * 1.5), new THREE.Vector3(X + Z * 0.5, top + 2 * T + Z * 0.95, Z * 1.5));
    const b = new THREE.Box3(new THREE.Vector3(-X, 0, -Z), new THREE.Vector3(X, top + 2 * T + Z * 0.9, Z));
    for (const s of this.slots) {
      const [w, h, d] = s.dims;
      b.expandByPoint(s.to.clone().add(new THREE.Vector3(w / 2, h / 2, d / 2))).expandByPoint(s.to.clone().sub(new THREE.Vector3(w / 2, h / 2, d / 2)));
    }
    flaps.expandByScalar(margin * 0.5);
    const lerp = (a, c, k) => {
      a.min.lerp(c.min, k);
      a.max.lerp(c.max, k);
      return a;
    };
    return lerp(lerp(closed, flaps, smooth(stage(t, 0.04, 0.26))), b, smooth(stage(t, 0.34, 0.8)));
  }

  // slot index under the ray, only for boxes that are out of the carton. Meshes only: three's raycaster reports
  // lines within a whole unit of the ray (the loading wireframes), which made a neighbour win the tap; hidden faces
  // still count (a box that is still loading is tapped through its wireframe)
  pick(raycaster) {
    const targets = this.slots.filter((s) => s.model && s.k > 0.9 && s.holder.visible).map((s) => s.holder);
    const hit = raycaster.intersectObjects(targets, true).find((h) => h.object.isMesh);
    return hit ? hit.object.userData.releaseSlot : -1;
  }

  dispose() {
    for (const s of this.slots) s.model?.dispose();
    this.carton.dispose();
  }
}
