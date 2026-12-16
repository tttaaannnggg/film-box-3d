// The one look of every label: the ground labels printed on the drops lane (canvas textures) and the floating labels
// (label.js, HTML). No panel: dark-grey text on whatever is behind it (floating labels get a paper-coloured halo),
// a bold title with tight tracking, a small uppercase subtitle with wide tracking in a lighter grey, a thin grey rule.
// Text is terse: IDs, dates, counts joined by " · " (labelLine).

export const LABEL_STYLE = {
  font: 'system-ui, sans-serif',
  ink: '40, 36, 30',        // rgb of the text and the rule
  paper: '232, 230, 225',   // rgb of the scene background (the halo)
  title: { weight: 600, alpha: 0.86, tracking: -0.01 },          // tracking in em
  subtitle: { weight: 500, alpha: 0.62, tracking: 0.08, scale: 0.54 }, // scale: size relative to the title
  rule: { alpha: 0.75 },
};

const S = LABEL_STYLE;
export const ink = (alpha) => `rgba(${S.ink}, ${alpha})`;

// "15–20 Dec", "6 packs" -> "15–20 DEC · 6 PACKS"
export const labelLine = (...parts) => parts.filter(Boolean).join(' · ').toUpperCase();

// CSS custom properties for HTML labels (label.js); sizes in px (on screen a subtitle at its ground-label share of the
// title would be too small to read)
export function labelCssVars({ title = 15, subtitle = 10.5 } = {}) {
  return [
    `--lbl-font:${S.font}`, `--lbl-title-size:${title}px`, `--lbl-sub-size:${subtitle}px`,
    `--lbl-title-weight:${S.title.weight}`, `--lbl-sub-weight:${S.subtitle.weight}`,
    `--lbl-title-color:${ink(S.title.alpha)}`, `--lbl-sub-color:${ink(S.subtitle.alpha)}`, `--lbl-rule:${ink(S.rule.alpha)}`,
    `--lbl-title-track:${S.title.tracking}em`, `--lbl-sub-track:${S.subtitle.tracking}em`,
    `--lbl-halo:0 0 2px rgba(${S.paper}, 0.6), 0 0 6px rgba(${S.paper}, 0.45)`,
    `--lbl-stroke:rgba(${S.paper}, 0.8)`,
  ].join(';');
}

// text with tracking, glyph by glyph (canvas letterSpacing isn't everywhere; the advance is measured, so glyphs and
// the spaces around separators never run into each other); returns the width drawn
function tracked(ctx, text, x, y, tracking) {
  let at = x;
  for (const ch of text) {
    ctx.fillText(ch, at, y);
    at += ctx.measureText(ch).width + tracking;
  }
  return at - x - tracking;
}

// a ground label on a canvas: the rule across the top, the title, the subtitle; size = title px
export function drawLabel(ctx, { title, subtitle }, { size, width }) {
  ctx.textBaseline = 'top';
  ctx.fillStyle = ink(S.rule.alpha);
  ctx.fillRect(0, 0, width, Math.round(size * 0.1));
  ctx.fillStyle = ink(S.title.alpha);
  ctx.font = `${S.title.weight} ${size}px ${S.font}`;
  tracked(ctx, title, 0, size * 0.38, S.title.tracking * size);
  const sub = size * S.subtitle.scale;
  ctx.fillStyle = ink(S.subtitle.alpha);
  ctx.font = `${S.subtitle.weight} ${sub}px ${S.font}`;
  tracked(ctx, subtitle, size * 0.04, size * 1.63, S.subtitle.tracking * sub);
}
