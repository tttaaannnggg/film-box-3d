#!/usr/bin/env python3
"""Turn flat film-box scans + annotations.json into assets/<id>.webp (RGBA) and boxes.json.

Usage: tools/prep.py --scans DIR [--csv archive_database.csv] [--debug DIR] [ID ...]
Stdlib + Pillow only.
"""
import argparse
import csv
import json
import os
import sys
import time

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_LONG = 2560   # output texture longest side
WORK_LONG = 1400  # flood-fill working resolution
GRAD_T = 7        # 3x3 morphological gradient above this = edge (barrier)
SAT_T = 40        # background is grey: HSV saturation below this
VAL_T = 165       # ... and bright: HSV value above this
UNIT = 1000.0     # scan pixels per world unit
INSET = 0.004     # world-unit step between flap layers inside the end caps
GRAIN_K = 1.5     # paper-grain barrier: grain > border median * K + ADD
GRAIN_ADD = 5
STAGES = {"strip": [0.0, 0.45], "dust": [0.42, 0.62], "tuck": [0.58, 0.78], "cap": [0.74, 1.0]}
SOURCE_URL = "https://github.com/dekuNukem/Film-Packaging/blob/master/film_packaging/archive/{}"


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


def background_mask(im):
    """L image at im.size: 255 where white scanner bed is reachable from the image border."""
    s = WORK_LONG / max(im.size)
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
    return bg.resize(im.size, Image.BILINEAR)


def convex_hull(points):
    """Andrew's monotone chain; points: list of (x, y)."""
    pts = sorted(set(points))
    if len(pts) < 3:
        return pts

    def half(seq):
        out = []
        for p in seq:
            while len(out) >= 2 and (out[-1][0] - out[-2][0]) * (p[1] - out[-2][1]) - (out[-1][1] - out[-2][1]) * (p[0] - out[-2][0]) <= 0:
                out.pop()
            out.append(p)
        return out[:-1]

    return half(pts) + half(reversed(pts))


def hull_region(alpha, rect, step=4):
    """Replace the mask inside `rect` with the convex hull of its kept pixels. Die-cut flaps are
    convex, so this repairs bites where the background fill leaked into white card."""
    x0, y0, x1, y1 = rect
    sub = alpha.crop(rect)
    small = sub.resize((max(1, (x1 - x0) // step), max(1, (y1 - y0) // step)), Image.BOX)
    small = threshold(small, 127).filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(5))
    w, h = small.size
    # keep only the component under the rect centre: annotations are ±20px, so a rect can clip
    # a sliver of the neighbouring panel, which would otherwise blow up the hull
    if small.getpixel((w // 2, h // 2)) == 255:
        ImageDraw.floodfill(small, (w // 2, h // 2), 128)
    px = small.load()
    pts = []
    for y in range(h):
        xs = [x for x in range(w) if px[x, y] == 128]
        if xs:
            pts += [(xs[0], y), (xs[-1] + 1, y), (xs[0], y + 1), (xs[-1] + 1, y + 1)]
    hull = Image.new("L", sub.size, 0)
    if len(pts) >= 3:
        ImageDraw.Draw(hull).polygon([(x * step, y * step) for x, y in convex_hull(pts)], fill=255)
    alpha.paste(hull, rect[:2])


def build_alpha(im, panels):
    keep = Image.new("L", im.size, 0)
    d = ImageDraw.Draw(keep)
    for p in panels:
        x0, y0, x1, y1 = p["rect"]
        d.rectangle((x0, y0, x1 - 1, y1 - 1), fill=255)
    alpha = ImageChops.subtract(keep, threshold(background_mask(im), 127))
    # open then close to drop specks and fill hairline gaps
    alpha = alpha.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    alpha = alpha.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))
    for p in panels:  # white-card tuck flaps are where the background fill can leak in
        if p["kind"] == "tuck":
            hull_region(alpha, tuple(p["rect"]))
    return alpha.filter(ImageFilter.GaussianBlur(0.8))


def load_meta(csv_path, filename):
    with open(csv_path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row["filename"] == filename:
                exp = row["expiry_date"].strip()
                return {
                    "brand": row["brand"],
                    "product": row["product"],
                    "format": row["film_format"],
                    "iso": row["film_speed_iso"],
                    "process": row["process"],
                    "expiry": f"{exp[:4]}-{exp[4:6]}" if len(exp) == 6 and exp.isdigit() else exp,
                    "contributor": row["author"],
                    "source": SOURCE_URL.format(filename),
                }
    raise SystemExit(f"{filename} not in {csv_path}")


def extent(p):
    """Panel extent (scan px) perpendicular to its hinge; root: height."""
    x0, y0, x1, y1 = p["rect"]
    return (x1 - x0) if p.get("hinge") in ("left", "right") else (y1 - y0)


def geometry(box, scan_w, scan_h):
    panels = box["panels"]
    by_id = {p["id"]: p for p in panels}
    groups = {}
    for p in panels:
        if "snap" in p:
            groups.setdefault(p["snap"], []).append(extent(p))
    snapped = {g: sum(v) / len(v) for g, v in groups.items()}

    out, size = [], {}
    for p in panels:  # parents are listed before children
        x0, y0, x1, y1 = p["rect"]
        perp = snapped[p["snap"]] if "snap" in p else extent(p)
        hinge = p.get("hinge")
        if hinge is None:
            w, h = x1 - x0, perp
        else:
            pw, ph = size[p["parent"]]
            w, h = (pw, perp) if hinge in ("top", "bottom") else (perp, ph)
        size[p["id"]] = (w, h)
        out.append({
            "id": p["id"],
            "parent": p.get("parent"),
            "hinge": hinge,
            "kind": p["kind"],
            "uv": [round(x0 / scan_w, 5), round(y0 / scan_h, 5), round(x1 / scan_w, 5), round(y1 / scan_h, 5)],
            "size": [round(w / UNIT, 4), round(h / UNIT, 4)],
            "stage": p.get("stage", STAGES[p["kind"]]),
            "inset": round(p.get("layer", 0) * INSET, 4),
        })
        assert p.get("parent") is None or p["parent"] in by_id
    return out, {g: round(v / UNIT, 4) for g, v in snapped.items()}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scans", required=True, help="directory with the archive scan JPGs")
    ap.add_argument("--csv", default=os.path.join(ROOT, "archive_database.csv"))
    ap.add_argument("--debug", help="write mask overlay previews here")
    ap.add_argument("ids", nargs="*")
    args = ap.parse_args()

    with open(os.path.join(ROOT, "annotations.json"), encoding="utf-8") as f:
        ann = json.load(f)
    out_path = os.path.join(ROOT, "boxes.json")
    boxes = {}
    if os.path.exists(out_path):
        with open(out_path, encoding="utf-8") as f:
            boxes = {b["id"]: b for b in json.load(f)["boxes"]}
    os.makedirs(os.path.join(ROOT, "assets"), exist_ok=True)

    for box in ann["boxes"]:
        if args.ids and box["id"] not in args.ids:
            continue
        t0 = time.time()
        im = Image.open(os.path.join(args.scans, box["file"])).convert("RGB")
        alpha = build_alpha(im, box["panels"])
        s = OUT_LONG / max(im.size)
        size = (round(im.width * s), round(im.height * s))
        rgba = im.resize(size, Image.LANCZOS)
        rgba.putalpha(alpha.resize(size, Image.LANCZOS))
        tex = f"assets/{box['id']}.webp"
        rgba.save(os.path.join(ROOT, tex), quality=90, method=6)
        if args.debug:
            os.makedirs(args.debug, exist_ok=True)
            prev = Image.new("RGB", size, (255, 0, 255))
            prev.paste(rgba, mask=rgba.getchannel("A"))
            prev.save(os.path.join(args.debug, f"{box['id']}_mask.jpg"), quality=85)
        panels, dims = geometry(box, im.width, im.height)
        boxes[box["id"]] = {
            "id": box["id"],
            "file": box["file"],
            **load_meta(args.csv, box["file"]),
            "texture": tex,
            "dims": dims,
            "panels": panels,
        }
        print(f"{box['id']}: {im.size} -> {size} in {time.time() - t0:.1f}s, dims {dims}", file=sys.stderr)

    with open(out_path, "w", encoding="utf-8") as f:
        json.dump({"boxes": [boxes[k] for k in sorted(boxes)]}, f, indent=1)
        f.write("\n")


if __name__ == "__main__":
    main()
