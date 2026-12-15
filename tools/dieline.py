"""Shared helpers for the film-box tools: annotation loading/normalisation, scan loading, background mask.
Stdlib + Pillow only."""
import glob
import json
import math
import os

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANN_DIR = os.path.join(ROOT, "annotations")
SCANS_ENV = "FP_SCANS"

ROLES = ("wall", "cap", "dust", "tuck", "glue", "hanger")
HINGES = ("top", "bottom", "left", "right")
DEFAULT_LAYER = {"wall": 0, "cap": 0, "hanger": 0, "dust": 2, "tuck": 1, "glue": 1}

WORK_LONG = 1400  # flood-fill working resolution
GRAD_T = 7        # 3x3 morphological gradient above this = edge (barrier)
SAT_T = 40        # background is grey: HSV saturation below this
VAL_T = 165       # ... and bright: HSV value above this
GRAIN_K = 1.5     # paper-grain barrier: grain > border median * K + ADD
GRAIN_ADD = 5


def scans_arg(ap):
    env = os.environ.get(SCANS_ENV)
    ap.add_argument("--scans", default=env, required=env is None,
                    help=f"directory with the archive scan JPGs (default: ${SCANS_ENV})")


def box_ids():
    return sorted(os.path.basename(p)[:-5] for p in glob.glob(os.path.join(ANN_DIR, "*.json")))


def load_box(box_id):
    with open(os.path.join(ANN_DIR, f"{box_id}.json"), encoding="utf-8") as f:
        return json.load(f)


def save_box(box, path=None):
    """Compact JSON: one panel per line."""
    panels = ",\n".join("    " + json.dumps(p) for p in box["panels"])
    head = {k: v for k, v in box.items() if k != "panels"}
    text = json.dumps(head, indent=2)[:-2] + ',\n  "panels": [\n' + panels + "\n  ]\n}\n"
    with open(path or os.path.join(ANN_DIR, f"{box['id']}.json"), "w", encoding="utf-8") as f:
        f.write(text)


def set_key(box_id, key, value):
    """Write one top-level key of annotations/<id>.json on a single line, keeping the rest of the file's
    hand formatting (save_box would reflow it). Replaces the key's existing (possibly multi-line) value,
    else inserts it before "panels"."""
    path = os.path.join(ANN_DIR, f"{box_id}.json")
    with open(path, encoding="utf-8") as f:
        lines = f.read().split("\n")
    new = f"  {json.dumps(key)}: {json.dumps(value)},"
    start = next((i for i, line in enumerate(lines) if line.startswith(f"  {json.dumps(key)}:")), None)
    if start is None:
        lines.insert(next(i for i, line in enumerate(lines) if line.startswith('  "panels":')), new)
    else:
        end, depth = start, 0
        while True:  # extend to the line where the value's brackets close
            depth += sum(lines[end].count(c) for c in "[{") - sum(lines[end].count(c) for c in "]}")
            if depth <= 0:
                break
            end += 1
        lines[start:end + 1] = [new]
    text = "\n".join(lines)
    assert json.loads(text)[key] == value, f"{box_id}: could not set {key}"
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def open_scan(box, scans):
    """Scan as RGB, deskewed by the box's `rotate` (degrees, counter-clockwise) if set."""
    im = Image.open(os.path.join(scans, box.get("file", box["id"] + ".jpg"))).convert("RGB")
    rot = box.get("rotate", 0)
    if rot:
        im = im.rotate(rot, Image.BICUBIC, fillcolor=bed_colour(im))
    return im


def bed_colour(im):
    small = im.resize((64, 64), Image.BOX)
    px = sorted(small.getpixel((x, y)) for x in range(64) for y in (0, 63))
    return px[len(px) // 2]


def _bbox(pts):
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return [min(xs), min(ys), max(xs), max(ys)]


def normalize(box):
    """Validate the panel tree and fill defaults. Returns new panel dicts with: id, parent, hinge, role,
    rect (child's span along its hinge forced to the parent's), poly (or None), fold (deg), layer, hull, snap."""
    out, by_id = [], {}
    for raw in box["panels"]:
        p = dict(raw)
        pid = p["id"]
        assert pid not in by_id, f"{box['id']}: duplicate panel {pid}"
        role = p.setdefault("role", "wall")
        assert role in ROLES, f"{box['id']}/{pid}: role {role}"
        if "rect" not in p:
            p["rect"] = _bbox(p["poly"])
        p.setdefault("poly", None)
        x0, y0, x1, y1 = p["rect"]
        assert x1 > x0 and y1 > y0, f"{box['id']}/{pid}: empty rect"
        parent = p.get("parent")
        if parent is None:
            assert not out, f"{box['id']}: root {pid} must be listed first"
            p["hinge"] = None
        else:
            assert parent in by_id, f"{box['id']}/{pid}: parent {parent} must be listed before it"
            assert p.get("hinge") in HINGES, f"{box['id']}/{pid}: hinge"
            px0, py0, px1, py1 = by_id[parent]["rect"]
            if p.get("detached"):  # separate piece placed on this hinge: keeps its own rect (span length must match)
                pass
            elif p["hinge"] in ("top", "bottom"):
                p["rect"] = [px0, y0, px1, y1]
            else:
                p["rect"] = [x0, py0, x1, py1]
        p["parent"] = parent
        p.setdefault("fold", 0 if role == "hanger" else 90)
        p.setdefault("layer", DEFAULT_LAYER[role])
        p.setdefault("hull", role not in ("wall", "hanger"))
        p.setdefault("mask", True)
        out.append(p)
        by_id[pid] = p
    _auto_snap(out, by_id)
    return out


def _auto_snap(panels, by_id):
    """Walls alternate between two snap groups along the strip; caps take the group opposite to their
    wall (cap depth = the neighbouring walls' extent). Explicit `snap` (name or false) wins."""
    parity = {}
    for p in panels:
        par = by_id.get(p["parent"]) if p["parent"] else None
        if p["role"] == "wall":
            parity[p["id"]] = 0 if par is None else 1 - parity.get(par["id"], 0)
        if "snap" in p:
            continue
        if p["role"] == "wall":
            p["snap"] = f"w{parity[p['id']]}"
        elif p["role"] == "cap" and par is not None and par["id"] in parity:
            p["snap"] = f"w{1 - parity[par['id']]}"
        else:
            p["snap"] = False


def strip_axis(panels):
    """'y' if the wall strip runs vertically in the scan (walls hinged top/bottom), else 'x'."""
    for p in panels:
        if p["role"] == "wall" and p["hinge"]:
            return "y" if p["hinge"] in ("top", "bottom") else "x"
    return "y"


def extent(p, axis):
    """Scan-px extent perpendicular to the hinge (root: along the strip axis)."""
    x0, y0, x1, y1 = p["rect"]
    h = p["hinge"]
    if h is None:
        return (y1 - y0) if axis == "y" else (x1 - x0)
    return (x1 - x0) if h in ("left", "right") else (y1 - y0)


# ---------- background mask ----------

def threshold(img, t):
    return img.point(lambda v: 255 if v > t else 0)


def grain_map(im, size):
    """Local paper grain (mean |high-pass| x16) at `size`. The scanner bed is far smoother than
    card stock, which separates white card from white background where colour can't."""
    g = im.convert("L")
    hp = ImageChops.difference(g, g.filter(ImageFilter.GaussianBlur(2))).point(lambda v: min(255, v * 16))
    return hp.resize(size, Image.BOX).filter(ImageFilter.GaussianBlur(2))


def border_median(img):
    w, h = img.size
    hist = [0] * 256
    for strip in ((0, 0, w, 3), (0, h - 3, w, h), (0, 0, 3, h), (w - 3, 0, w, h)):
        hist = [a + b for a, b in zip(hist, img.crop(strip).histogram())]
    half, acc = sum(hist) / 2, 0
    for v, n in enumerate(hist):
        acc += n
        if acc >= half:
            return v


def background_mask(im, work_long=WORK_LONG, full=True):
    """L image, 255 where white scanner bed is reachable from the image border.
    full=True: at im.size; else at the working resolution."""
    s = work_long / max(im.size)
    size = (round(im.width * s), round(im.height * s))
    work = im.resize(size, Image.LANCZOS).filter(ImageFilter.GaussianBlur(1))
    lum = work.convert("L")
    grad = ImageChops.subtract(lum.filter(ImageFilter.MaxFilter(3)), lum.filter(ImageFilter.MinFilter(3)))
    grain = grain_map(im, size)
    grain_t = border_median(grain) * GRAIN_K + GRAIN_ADD
    _, sat, val = work.convert("HSV").split()
    passable = threshold(grad, GRAD_T).point(lambda v: 255 - v)
    passable = ImageChops.multiply(passable, threshold(grain, grain_t).point(lambda v: 255 - v))
    passable = ImageChops.multiply(passable, sat.point(lambda v: 255 if v < SAT_T else 0))
    passable = ImageChops.multiply(passable, threshold(val, VAL_T))
    # close pinholes in the barrier so the fill can't leak through broken card edges
    passable = passable.filter(ImageFilter.MinFilter(3))
    framed = Image.new("L", (work.width + 2, work.height + 2), 255)
    framed.paste(passable, (1, 1))
    ImageDraw.floodfill(framed, (0, 0), 128)
    bg = framed.crop((1, 1, work.width + 1, work.height + 1)).point(lambda v: 255 if v == 128 else 0)
    bg = bg.filter(ImageFilter.MaxFilter(5))  # swallow the barrier ring (edge shadow + grain blur)
    return bg.resize(im.size, Image.BILINEAR) if full else bg


# ---------- inside scan transform (tools/inside.py fits it, prep.py applies it) ----------

def linear(scale, angle, mirror):
    """2x2 matrix [[a, b], [c, d]] of scale * R(angle) * F(mirror)."""
    t = math.radians(angle)
    ca, sa = math.cos(t) * scale, math.sin(t) * scale
    fx, fy = (-1, 1) if mirror == "x" else (1, -1)
    return [[ca * fx, sa * fy], [-sa * fx, ca * fy]]


def inside_matrix(ins):
    """Affine (a, b, c, d, e, f): inside = (a*x + b*y + c, d*x + e*y + f) for outside full-res (x, y)."""
    (a, b), (d, e) = linear(ins["scale"], ins["angle"], ins["mirror"])
    return a, b, ins["offset"][0], d, e, ins["offset"][1]


def warp_data(m, k_out, k_in):
    """Pillow AFFINE data for an output image at k_out x outside full-res sampling an input at k_in x inside full-res."""
    a, b, c, d, e, f = m
    return (a * k_in / k_out, b * k_in / k_out, c * k_in, d * k_in / k_out, e * k_in / k_out, f * k_in)
