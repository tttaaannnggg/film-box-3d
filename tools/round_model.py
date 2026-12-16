#!/usr/bin/env python3
"""Round items: bulk-film tins (lid photographed top-down) and 35 mm canister caps (`"model": "round"`).

Usage: tools/round_model.py [--scans DIR] [--csv archive_database.csv] [--kind tin|cap] [--write] ID [ID ...]

Finds the lid outline in the scan (the item against the scanner bed, outermost edge along rays from the centre,
refined to sub-pixel on the full-resolution gradient, RANSAC ellipse fit), proposes the item's size from the CSV
(quantity / unit / subtype) and, for flatbed scans with a trustworthy DPI, from the measured diameter, and draws
the result on the scan -> shots/round_<id>.jpg. --write stores it as annotations/<id>.json (keeps hand-set
keys of an existing annotation except the outline). prep.py turns the annotation into the rectified lid texture
and the boxes.json entry (prep_entry below); overlay.py draws it.
Stdlib + Pillow only.
"""
import argparse
import colorsys
import csv
import json
import math
import os
import random
import re
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageStat

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dieline as dl  # noqa: E402

KINDS = ("tin", "cap")
CONTENTS = ("roll", "cassette")
BODIES = ("metal", "black", "translucent")
# world units: the carton models are 1000 scan px per unit and the archive's scans are mostly 800 dpi, so one unit
# is ~31.75 mm (a 35 mm film carton is ~1.1 units across); round items use the same scale
MM_PER_UNIT = 25.4 * 1000 / 800
TEX = 2048       # rectified lid texture (square)
TEX_MD = 1024
THUMB = 160
WORK = 900       # detection working resolution (long side)
RAYS = 360
# defaults per kind (mm): lid diameter, total height, lid depth, the lid's rolled rim (fraction of its radius),
# how much the base is narrower than the lid (radius, mm)
CAP = {"diameter": 32.5, "height": 51.0, "lid": 8.0, "rim": 0.07, "step": 0.9}       # 35 mm canister + snap cap
CASSETTE_TIN = {"diameter": 38.0, "height": 55.0, "lid": 12.0, "rim": 0.06, "step": 0.6}  # tin for one cassette
BULK_TIN = {"lid": 9.0, "rim": 0.05, "step": 0.6}  # diameter / height from the film length / width
FT = 0.3048


def font(size):
    for path in ("/usr/share/fonts/TTF/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"):
        if os.path.exists(path):
            from PIL import ImageFont
            return ImageFont.truetype(path, size)
    from PIL import ImageFont
    return ImageFont.load_default(size)


# ---------- CSV ----------

def csv_row(csv_path, filename):
    with open(csv_path, newline="", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            if row["filename"] == filename:
                return row
    raise SystemExit(f"{filename} not in {csv_path}")


def film_length_m(row):
    """Film length in metres from quantity/unit/notes ("5 m", "110 ft", "100ft"), or None."""
    q, unit = row.get("quantity", "").strip(), row.get("unit", "").strip().lower()
    try:
        v = float(q)
    except ValueError:
        v = None
    if v is not None and unit in ("m", "ft"):
        return v * (FT if unit == "ft" else 1)
    m = re.search(r"(\d+(?:\.\d+)?)\s*(m|ft|feet)\b", row.get("notes", ""), re.I)
    if m:
        return float(m.group(1)) * (1 if m.group(2).lower() == "m" else FT)
    return None


def film_width_mm(row):
    m = re.match(r"(\d+)\s*mm", row.get("film_format", "").strip().lower())
    return float(m.group(1)) if m else 35.0


def default_size(row, kind):
    """{diameter, height, lid, rim, step, contents, body} in mm for an item of `kind`, from its CSV row."""
    if kind == "cap":
        return {**CAP, "contents": "cassette"}
    length = film_length_m(row)
    if row.get("item_subtype", "").strip() == "Bulk Roll" or (length and length > 2):
        # a 100 ft (30.5 m) roll of 35 mm film comes in a ~97 mm tin; the wound roll's area grows with its length
        d = max(50.0, 97.0 * math.sqrt((length or 30.5) / 30.5))
        return {**BULK_TIN, "diameter": round(d, 1), "height": round(film_width_mm(row) + 5, 1), "contents": "roll"}
    return {**CASSETTE_TIN, "contents": "cassette"}


# ---------- outline detection ----------

def _bilinear(px, w, h, x, y):
    x = min(max(x, 0), w - 1.001)
    y = min(max(y, 0), h - 1.001)
    x0, y0 = int(x), int(y)
    fx, fy = x - x0, y - y0
    a, b = px[x0, y0], px[x0 + 1, y0]
    c, d = px[x0, y0 + 1], px[x0 + 1, y0 + 1]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def _solve(m, v):
    """Gaussian elimination with partial pivoting (small dense systems)."""
    n = len(v)
    a = [row[:] + [v[i]] for i, row in enumerate(m)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(a[r][c]))
        if abs(a[p][c]) < 1e-12:
            return None
        a[c], a[p] = a[p], a[c]
        for r in range(n):
            if r != c:
                f = a[r][c] / a[c][c]
                for k in range(c, n + 1):
                    a[r][k] -= f * a[c][k]
    return [a[i][n] / a[i][i] for i in range(n)]


def _fit_conic(pts):
    """Least-squares conic A x² + B xy + C y² + D x + E y = 1 (points in a frame whose origin lies inside)."""
    rows = [(x * x, x * y, y * y, x, y) for x, y in pts]
    m = [[sum(r[i] * r[j] for r in rows) for j in range(5)] for i in range(5)]
    v = [sum(r[i] for r in rows) for i in range(5)]
    return _solve(m, v)


def _conic_ellipse(k):
    """(cx, cy, a, b, angle deg) of the conic A x² + B xy + C y² + D x + E y - 1 = 0, or None if not an ellipse."""
    A, B, C, D, E = k
    F = -1.0
    det = 4 * A * C - B * B
    if det <= 0:
        return None
    x0 = (B * E - 2 * C * D) / det
    y0 = (B * D - 2 * A * E) / det
    f0 = F + (D * x0 + E * y0) / 2
    tr, dd = A + C, math.sqrt((A - C) ** 2 + B * B)
    l1, l2 = (tr - dd) / 2, (tr + dd) / 2   # eigenvalues of [[A, B/2], [B/2, C]], l1 <= l2
    if l1 <= 0 or f0 >= 0:
        return None
    a, b = math.sqrt(-f0 / l1), math.sqrt(-f0 / l2)  # a: the long axis, along l1's eigenvector
    ang = 0.5 * math.atan2(B, A - C) + math.pi / 2  # direction of the l1 eigenvector
    return x0, y0, a, b, math.degrees(ang) % 180


def _ellipse_dist(e, x, y):
    """Approximate distance of (x, y) from ellipse e (radial, in the ellipse's own frame)."""
    cx, cy, a, b, ang = e
    t = math.radians(ang)
    dx, dy = x - cx, y - cy
    u = dx * math.cos(t) + dy * math.sin(t)
    v = -dx * math.sin(t) + dy * math.cos(t)
    r = math.hypot(u, v)
    if r == 0:
        return a
    phi = math.atan2(v / b, u / a)
    return r - math.hypot(a * math.cos(phi), b * math.sin(phi))


def fit_ellipse(pts, tol, iters=400, seed=1):
    """RANSAC + least squares. pts: [(x, y)]. Returns (ellipse, inliers)."""
    mx = sum(p[0] for p in pts) / len(pts)
    my = sum(p[1] for p in pts) / len(pts)
    sc = max(1e-9, max(math.hypot(x - mx, y - my) for x, y in pts))
    norm = [((x - mx) / sc, (y - my) / sc) for x, y in pts]

    def to_px(e):
        cx, cy, a, b, ang = e
        return cx * sc + mx, cy * sc + my, a * sc, b * sc, ang

    rnd = random.Random(seed)
    best, best_in = None, []
    for _ in range(iters):
        k = _fit_conic(rnd.sample(norm, 5))
        e = k and _conic_ellipse(k)
        if not e:
            continue
        e = to_px(e)
        if not (0.8 < e[3] / e[2] <= 1.0):  # lids are near-circles
            continue
        inl = [p for p in pts if abs(_ellipse_dist(e, *p)) < tol]
        if len(inl) > len(best_in):
            best, best_in = e, inl
    for _ in range(3):  # refine on the inliers
        mx2 = sum(p[0] for p in best_in) / len(best_in)
        my2 = sum(p[1] for p in best_in) / len(best_in)
        k = _fit_conic([((x - mx2) / sc, (y - my2) / sc) for x, y in best_in])
        e = k and _conic_ellipse(k)
        if not e:
            break
        cx, cy, a, b, ang = e
        best = (cx * sc + mx2, cy * sc + my2, a * sc, b * sc, ang)
        best_in = [p for p in pts if abs(_ellipse_dist(best, *p)) < tol]
    return best, best_in


def detect(im):
    """Lid outline of a round item photographed top-down on a plain bed. Returns ({cx, cy, a, b, angle} in scan px,
    stats). Rays from the item's centre find the outermost pixel that differs from the bed colour; each hit is
    refined to the strongest luminance edge nearby at full resolution (sub-pixel, parabolic); a RANSAC ellipse
    fit drops rays that met a shadow, a label or the scan border."""
    s = WORK / max(im.size)
    small = im.resize((round(im.width * s), round(im.height * s)), Image.BOX).filter(ImageFilter.GaussianBlur(1))
    w, h = small.size
    bg = dl.bed_colour(small)
    r, g, b = ImageChops.difference(small, Image.new("RGB", small.size, bg)).split()
    dist = ImageChops.lighter(ImageChops.lighter(r, g), b)
    border = [dist.getpixel((x, y)) for x in range(0, w, 3) for y in (1, h - 2)] + \
        [dist.getpixel((x, y)) for y in range(0, h, 3) for x in (1, w - 2)]
    border.sort()
    thr = max(22, border[len(border) // 2] * 3 + 10)
    mask = dist.point(lambda v: 255 if v > thr else 0).filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(5))
    box = mask.getbbox()
    assert box, "no item found against the bed"
    cx0, cy0 = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    r0 = max(box[2] - box[0], box[3] - box[1]) / 2
    dpx = dist.load()
    hits = []
    for k in range(RAYS):
        t = 2 * math.pi * k / RAYS
        c, sn = math.cos(t), math.sin(t)
        rr = r0 * 1.3
        x, y = cx0 + rr * c, cy0 + rr * sn
        if not (1 <= x < w - 1 and 1 <= y < h - 1):  # the item reaches (nearly) the scan border here
            rr = min(rr, *(((w - 2 - cx0) / c,) if c > 1e-6 else ()), *(((1 - cx0) / c,) if c < -1e-6 else ()),
                     *(((h - 2 - cy0) / sn,) if sn > 1e-6 else ()), *(((1 - cy0) / sn,) if sn < -1e-6 else ()))
        if dpx[int(cx0 + rr * c), int(cy0 + rr * sn)] > thr:
            continue  # starts inside the item: clipped by the scan border
        run = 0
        while rr > r0 * 0.4:
            if dpx[int(cx0 + rr * c), int(cy0 + rr * sn)] > thr:
                run += 1
                if run == 3:
                    hits.append((t, rr + 1.0))
                    break
            else:
                run = 0
            rr -= 0.5
    # refine on the full-resolution luminance gradient: strongest edge within ±2.5 working px of the hit
    lum = im.convert("L").filter(ImageFilter.GaussianBlur(max(1.0, 0.6 / s)))
    lpx, W, H = lum.load(), lum.width, lum.height
    pts = []
    win, step = 2.5 / s, 0.5
    for t, rr in hits:
        c, sn = math.cos(t), math.sin(t)
        R = rr / s
        cxf, cyf = cx0 / s, cy0 / s
        n = int(2 * win / step) + 1
        prof = [_bilinear(lpx, W, H, cxf + (R - win + i * step) * c, cyf + (R - win + i * step) * sn) for i in range(n)]
        grad = [abs(prof[i + 1] - prof[i - 1]) for i in range(1, n - 1)]
        i = max(range(len(grad)), key=grad.__getitem__)
        off = 0.0
        if 0 < i < len(grad) - 1:
            a_, b_, c_ = grad[i - 1], grad[i], grad[i + 1]
            den = a_ - 2 * b_ + c_
            off = 0.5 * (a_ - c_) / den if den else 0.0
        rf = R - win + (i + 1 + off) * step
        pts.append((cxf + rf * c, cyf + rf * sn))
    assert len(pts) >= 20, f"only {len(pts)} outline points"
    e, inl = fit_ellipse(pts, tol=1.5 / s)
    rms = math.sqrt(sum(_ellipse_dist(e, *p) ** 2 for p in inl) / len(inl))
    cx, cy, a, b, ang = e
    return ({"cx": round(cx, 1), "cy": round(cy, 1), "a": round(a, 1), "b": round(b, 1), "angle": round(ang, 1)},
            {"rays": RAYS, "hits": len(pts), "inliers": len(inl), "rms_px": round(rms, 2)})


# ---------- annotation ----------

def outline(ann):
    """(cx, cy, a, b, angle deg) from `ellipse` or `circle` {cx, cy, r}."""
    if "ellipse" in ann:
        e = ann["ellipse"]
        return e["cx"], e["cy"], e["a"], e["b"], e.get("angle", 0)
    c = ann["circle"]
    return c["cx"], c["cy"], c["r"], c["r"], 0


def validate(ann):
    assert ann.get("model") == "round", f"{ann['id']}: not a round item"
    assert ann.get("kind") in KINDS, f"{ann['id']}: kind must be one of {KINDS}"
    assert ("ellipse" in ann) != ("circle" in ann), f"{ann['id']}: needs exactly one of ellipse / circle"
    for k in ("diameter_mm", "height_mm", "lid_mm"):
        assert ann.get(k, 0) > 0, f"{ann['id']}: {k}"
    assert ann["lid_mm"] < ann["height_mm"], f"{ann['id']}: lid deeper than the item"
    assert 0 <= ann.get("rim", 0) < 0.3, f"{ann['id']}: rim is a fraction of the lid radius"
    assert ann.get("contents", "roll") in CONTENTS and ann.get("body", "metal") in BODIES


def measured_diameter(im, e, expect):
    """Lid diameter in mm from the scan's DPI (flatbed scans), if it is plausible for the item, else None."""
    dpi = im.info.get("dpi")
    if not dpi or dpi[0] < 200 or abs(dpi[0] - 72) < 1:
        return None
    d = (e[2] + e[3]) / dpi[0] * 25.4  # mean of both axes
    return round(d, 1) if 0.8 * expect <= d <= 1.25 * expect else None


def propose(box_id, scans, csv_path, kind=None, old=None):
    """A new annotation for box_id (old: an existing one, its hand-set keys are kept)."""
    old = old or {}
    file = old.get("file", f"{box_id}.jpg")
    im = Image.open(os.path.join(scans, file))
    row = csv_row(csv_path, file)
    kind = kind or old.get("kind") or ("cap" if row["film_format"].strip() == "35mm" and
                                       row.get("item_subtype", "").strip() in ("Refill",) else "tin")
    ell, stats = detect(im.convert("RGB"))
    size = default_size(row, kind)
    e = (ell["cx"], ell["cy"], ell["a"], ell["b"], ell["angle"])
    meas = measured_diameter(im, e, size["diameter"])
    ann = {
        "id": box_id, "file": file, "model": "round", "kind": kind,
        "ellipse": ell, "roll": old.get("roll", 0),
        "diameter_mm": old.get("diameter_mm", meas or size["diameter"]),
        "height_mm": old.get("height_mm", size["height"]),
        "lid_mm": old.get("lid_mm", size["lid"]),
        "rim": old.get("rim", size["rim"]),
        "contents": old.get("contents", size["contents"]),
    }
    if "body" in old:
        ann["body"] = old["body"]
    return ann, {**stats, "measured_mm": meas, "default_mm": size["diameter"]}


def save(ann, path=None):
    """One key per line, the outline on one line (like the carton annotations' panels)."""
    lines = [f"  {json.dumps(k)}: {json.dumps(v)}" for k, v in ann.items()]
    with open(path or os.path.join(dl.ANN_DIR, f"{ann['id']}.json"), "w", encoding="utf-8") as f:
        f.write("{\n" + ",\n".join(lines) + "\n}\n")


# ---------- texture ----------

def rectify(im, ann, size):
    """The lid as a square RGBA texture: the outline's ellipse mapped onto the inscribed circle (slight perspective
    or a non-square scan pixel taken out), turned by `roll` (degrees CCW, print upright). Outside the circle:
    transparent, RGB = the rim colour (no bed colour bleeding into mipmaps)."""
    cx, cy, a, b, ang = outline(ann)
    t, r = math.radians(ang), math.radians(ann.get("roll", 0))
    ct, st = math.cos(t), math.sin(t)
    # scan = c + R(t) diag(a, b) R(-t) R(-roll) · unit, unit = (u, v), image axes (v down), |unit| <= 1 on the lid
    m00 = a * ct * ct + b * st * st
    m01 = (a - b) * ct * st
    m11 = a * st * st + b * ct * ct
    cr, sr = math.cos(r), math.sin(r)  # output = scan turned CCW by roll: source = R_cw(roll) · output (y down)
    n00, n01 = m00 * cr + m01 * sr, -m00 * sr + m01 * cr
    n10, n11 = m01 * cr + m11 * sr, -m01 * sr + m11 * cr

    def affine(n):  # Pillow AFFINE data for an n x n output: unit u = (X + 0.5) * 2 / n - 1
        k = 2.0 / n
        return (n00 * k, n01 * k, cx + (n00 + n01) * (0.5 * k - 1),
                n10 * k, n11 * k, cy + (n10 + n11) * (0.5 * k - 1))

    # supersample 2x when the lid is much bigger than the texture, then shrink (no aliasing)
    ss = 2 if max(a, b) * 2 > size * 1.4 else 1
    rgb = im.transform((size * ss, size * ss), Image.AFFINE, affine(size * ss), Image.BICUBIC)
    if ss > 1:
        rgb = rgb.resize((size, size), Image.LANCZOS)
    alpha = circle_mask(size, 1.0)
    rim = rim_colour(rgb, ann.get("rim", 0.05))
    out = Image.new("RGB", (size, size), rim)
    out.paste(rgb, mask=circle_mask(size, 1.0 + 3.0 / size))  # a hair past the edge: no fringe at alpha 0.5
    out.putalpha(alpha)
    return out, rim


def circle_mask(size, rad, ss=4):
    """Anti-aliased disc of radius `rad` (1 = the inscribed circle)."""
    big = size * ss
    m = Image.new("L", (big, big), 0)
    r = rad * big / 2
    ImageDraw.Draw(m).ellipse((big / 2 - r, big / 2 - r, big / 2 + r, big / 2 + r), fill=255)
    return m.resize((size, size), Image.BOX)


def rim_colour(rgb, rim):
    """Median colour of the lid's outer ring (the rolled rim and what is printed next to it)."""
    size = rgb.width
    ring = ImageChops.subtract(circle_mask(size, 0.985), circle_mask(size, max(0.6, 1 - 2.5 * max(rim, 0.03))))
    return tuple(round(v) for v in ImageStat.Stat(rgb, mask=ring.point(lambda v: 255 if v > 200 else 0)).median)


def lid_wall(rim_rgb, kind):
    """The lid's side wall isn't in the scan: the rim's colour, bare metal on a tin unless the rim is coloured
    (painted); a cap's wall is plastic of the rim's colour."""
    r, g, b = (v / 255 for v in rim_rgb)
    _, s, v = colorsys.rgb_to_hsv(r, g, b)
    return {"color": "#%02x%02x%02x" % rim_rgb, "metal": kind == "tin" and not (s > 0.35 and v > 0.25)}


def default_body(ann, rim_rgb):
    if ann["kind"] == "tin":
        return "metal"
    return "black" if sum(rim_rgb) / 3 < 90 else "translucent"


def prep_entry(box_id, ann, scans, out_dir, meta):
    """Write assets/<id>.webp (2048 px), _md (1024 px), _thumb and return the boxes.json entry."""
    validate(ann)
    im = Image.open(os.path.join(scans, ann["file"])).convert("RGB")
    tex, rim = rectify(im, ann, TEX)
    paths = {k: f"assets/{box_id}{suffix}.webp" for k, suffix in (("texture", ""), ("texture_md", "_md"), ("thumb", "_thumb"))}
    tex.save(os.path.join(out_dir, paths["texture"]), quality=90, method=6)
    tex.resize((TEX_MD, TEX_MD), Image.LANCZOS).save(os.path.join(out_dir, paths["texture_md"]), quality=90, method=6)
    th = tex.resize((THUMB, THUMB), Image.LANCZOS)
    bg = Image.new("RGB", th.size, (255, 255, 255))
    bg.paste(th, mask=th.getchannel("A"))
    bg.save(os.path.join(out_dir, paths["thumb"]), quality=80)
    kind = ann["kind"]
    step = (CAP if kind == "cap" else BULK_TIN)["step"]
    u = lambda mm: round(mm / MM_PER_UNIT, 4)  # noqa: E731
    return {
        "id": box_id, "model": "round", "kind": kind, "file": ann["file"], **meta, **paths,
        "roll": ann.get("roll", 0),
        "round": {
            "d": u(ann["diameter_mm"]), "base_d": u(ann["diameter_mm"] - 2 * step), "h": u(ann["height_mm"]),
            "lid_h": u(ann["lid_mm"]), "rim": ann.get("rim", 0.05), "contents": ann.get("contents", "roll"),
            "body": ann.get("body", default_body(ann, rim)), "lid_wall": lid_wall(rim, kind),
        },
    }


# ---------- overlay ----------

def draw(ann, scans, width):
    """The outline on the scan (green), its centre, the rim ring (orange), the print's up direction (roll)."""
    validate(ann)
    im = Image.open(os.path.join(scans, ann["file"])).convert("RGB")
    s = width / im.width
    im = im.resize((width, round(im.height * s)), Image.LANCZOS)
    d = ImageDraw.Draw(im)
    cx, cy, a, b, ang = outline(ann)
    t = math.radians(ang)

    def ell(k):
        pts = []
        for i in range(181):
            p = 2 * math.pi * i / 180
            u, v = a * k * math.cos(p), b * k * math.sin(p)
            pts.append(((cx + u * math.cos(t) - v * math.sin(t)) * s, (cy + u * math.sin(t) + v * math.cos(t)) * s))
        return pts

    d.line(ell(1), fill=(0, 220, 60), width=3)
    d.line(ell(1 - ann.get("rim", 0.05)), fill=(255, 150, 0), width=2)
    x, y = cx * s, cy * s
    d.line((x - 12, y, x + 12, y), fill=(0, 220, 60), width=2)
    d.line((x, y - 12, x, y + 12), fill=(0, 220, 60), width=2)
    up = math.radians(90 + ann.get("roll", 0))
    L = 0.6 * b * s
    d.line((x, y, x + L * math.cos(up), y - L * math.sin(up)), fill=(255, 0, 200), width=3)
    f = font(max(11, width // 70))
    head = (f"{ann['id']}  {ann['kind']}  {ann['diameter_mm']}×{ann['height_mm']} mm  lid {ann['lid_mm']} mm  "
            f"rim {ann.get('rim', 0.05)}  roll {ann.get('roll', 0)}  a/b {a:.0f}/{b:.0f} px  {ang:.0f}°")
    d.text((8, 8), head, fill=(0, 0, 0), font=f, stroke_width=3, stroke_fill=(255, 255, 255))
    return im


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    dl.scans_arg(ap)
    ap.add_argument("--csv", default=os.path.join(dl.ROOT, "archive_database.csv"))
    ap.add_argument("--kind", choices=KINDS)
    ap.add_argument("--write", action="store_true", help="write annotations/<id>.json")
    ap.add_argument("ids", nargs="+")
    args = ap.parse_args()
    os.makedirs(os.path.join(dl.ROOT, "shots"), exist_ok=True)
    for box_id in args.ids:
        path = os.path.join(dl.ANN_DIR, f"{box_id}.json")
        old = dl.load_box(box_id) if os.path.exists(path) else None
        assert not old or old.get("model") == "round", f"{box_id}: annotation exists and is a carton"
        ann, stats = propose(box_id, args.scans, args.csv, args.kind, old)
        out = os.path.join(dl.ROOT, "shots", f"round_{box_id}.jpg")
        draw(ann, args.scans, 1200).save(out, quality=85)
        print(json.dumps(ann["ellipse"]), json.dumps(stats), out)
        if args.write:
            save(ann, path)
            print("wrote", path)


if __name__ == "__main__":
    main()
