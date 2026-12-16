#!/usr/bin/env python3
"""Draw a box annotation on its scan -> shots/overlay_<id>.jpg.

Usage: tools/overlay.py [--scans DIR] [--ann FILE] [--mask] [--width PX] ID [ID ...]
Rect outlines are coloured by role, the hinge edge is drawn thick, labels show id/role/fold.
--ann draws another annotation file (e.g. a detect.py draft); --mask tints what the texture alpha drops.
Multi-scan boxes (`scans`) are drawn on prep's atlas: the scans packed side by side or stacked.
Round items (`"model": "round"`): the lid outline (green), the rim ring (orange), the print's up direction (magenta).
"""
import argparse
import json
import os
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dieline as dl  # noqa: E402
import round_model  # noqa: E402

COLOURS = {"wall": (230, 30, 30), "cap": (20, 90, 255), "dust": (0, 170, 60), "tuck": (230, 0, 200),
           "glue": (255, 140, 0), "hanger": (0, 190, 200)}


def font(size):
    for path in ("/usr/share/fonts/TTF/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
                 "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf"):
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size)


def draw(box, scans, width, mask=False):
    im, ims, offsets = dl.open_atlas(box, scans)
    panels = dl.normalize(box, offsets)
    if mask:  # tint everything the final texture drops (prep's actual alpha, incl. hull/poly/mask:false)
        from prep import box_alpha
        cut = box_alpha(ims, offsets, panels, im.size).point(lambda v: 255 if v < 128 else 0)
        im = Image.composite(ImageChops.multiply(im, Image.new("RGB", im.size, (255, 120, 255))), im, cut)
    s = width / im.width
    im = im.resize((width, round(im.height * s)), Image.LANCZOS)
    d = ImageDraw.Draw(im)
    f = font(max(11, width // 110))
    by_id = {p["id"]: p for p in panels}
    for p in panels:
        x0, y0, x1, y1 = (v * s for v in p["rect"])
        c = COLOURS[p["role"]]
        if p["poly"]:
            d.polygon([(x * s, y * s) for x, y in p["poly"]], outline=c, width=2)
        d.rectangle((x0, y0, x1, y1), outline=c, width=2)
        if p["hinge"]:
            edge = {"top": (x0, y1, x1, y1), "bottom": (x0, y0, x1, y0),
                    "left": (x1, y0, x1, y1), "right": (x0, y0, x0, y1)}[p["hinge"]]
            d.line(edge, fill=c, width=7)
            # small arrow from the panel centre to its parent
            px0, py0, px1, py1 = (v * s for v in by_id[p["parent"]]["rect"])
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            d.line((cx, cy, (px0 + px1) / 2 * 0.25 + cx * 0.75, (py0 + py1) / 2 * 0.25 + cy * 0.75), fill=c, width=3)
        label = f"{p['id']}\n{p['role']}" + (f" {p['fold']}°" if p["fold"] != 90 else "") + \
            (f" L{p['layer']}" if p["layer"] else "") + (f" {p['snap']}" if p["snap"] else "")
        if not p["hinge"]:
            label += "\nROOT" + (f" roll {box['roll']}" if box.get("roll") else "")
        d.multiline_text(((x0 + x1) / 2, (y0 + y1) / 2), label, fill=c, font=f, anchor="mm", align="center",
                         stroke_width=3, stroke_fill=(255, 255, 255))
    head = f"{box['id']}  rotate={box.get('rotate', 0)}  roll={box.get('roll', 0)}"
    d.text((8, 8), head, fill=(0, 0, 0), font=f, stroke_width=3, stroke_fill=(255, 255, 255))
    return im


def main():
    ap = argparse.ArgumentParser()
    dl.scans_arg(ap)
    ap.add_argument("--ann", help="annotation JSON to draw instead of annotations/<id>.json")
    ap.add_argument("--mask", action="store_true", help="tint what the texture alpha drops")
    ap.add_argument("--width", type=int, default=1600)
    ap.add_argument("--out", help="output path (single id)")
    ap.add_argument("ids", nargs="+")
    args = ap.parse_args()
    os.makedirs(os.path.join(dl.ROOT, "shots"), exist_ok=True)
    for box_id in args.ids:
        if args.ann:
            with open(args.ann, encoding="utf-8") as f:
                box = json.load(f)
        else:
            box = dl.load_box(box_id)
        out = args.out or os.path.join(dl.ROOT, "shots", f"overlay_{box_id}.jpg")
        im = round_model.draw(box, args.scans, args.width) if box.get("model") == "round" else \
            draw(box, args.scans, args.width, args.mask)
        im.save(out, quality=85)
        print(out)


if __name__ == "__main__":
    main()
