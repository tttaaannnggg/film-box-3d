#!/usr/bin/env python3
"""Labelled contact sheet: tools/sheet.py OUT.jpg IMG [IMG ...] [--cols N] [--cell PX] [--crop]

Labels: the box id found in each file name, plus brand/product from boxes.json if known.
--crop trims each image to its non-background content (viewer screenshots), ignoring the top-left UI card.
"""
import argparse
import json
import os
import re
import sys

from PIL import Image, ImageChops, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dieline as dl  # noqa: E402
from overlay import font  # noqa: E402


def content(im):
    """Crop to the rendered box; the top-left UI card is painted over with the background first."""
    colour = im.getpixel((im.width - 2, im.height - 2))
    im = im.copy()
    ImageDraw.Draw(im).rectangle((0, 0, 400, 145), fill=colour)  # UI card
    bg = Image.new("RGB", im.size, colour)
    diff = ImageChops.difference(im, bg).convert("L").point(lambda v: 255 if v > 18 else 0)
    box = diff.getbbox()
    if not box:
        return im
    pad = 20
    return im.crop((max(0, box[0] - pad), max(0, box[1] - pad), min(im.width, box[2] + pad), min(im.height, box[3] + pad)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("images", nargs="+")
    ap.add_argument("--cols", type=int, default=6)
    ap.add_argument("--cell", type=int, default=420)
    ap.add_argument("--crop", action="store_true")
    args = ap.parse_args()
    meta = {}
    path = os.path.join(dl.ROOT, "boxes.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            meta = {b["id"]: f"{b['brand']} {b['product']}" for b in json.load(f)["boxes"]}
    cell, lab = args.cell, 44
    rows = -(-len(args.images) // args.cols)
    sheet = Image.new("RGB", (args.cols * cell, rows * (cell + lab)), (255, 255, 255))
    d = ImageDraw.Draw(sheet)
    f = font(15)
    for i, p in enumerate(args.images):
        im = Image.open(p).convert("RGB")
        if args.crop:
            im = content(im)
        im.thumbnail((cell - 8, cell - 8), Image.LANCZOS)
        x, y = (i % args.cols) * cell, (i // args.cols) * (cell + lab)
        sheet.paste(im, (x + (cell - im.width) // 2, y + (cell - im.height) // 2))
        m = re.search(r"\d{5}_\d{3}", os.path.basename(p))
        box_id = m.group(0) if m else os.path.basename(p)
        name = os.path.basename(p) if not m else box_id
        d.text((x + cell // 2, y + cell + 4), name, fill=(0, 0, 0), font=f, anchor="ma")
        if box_id in meta:
            d.text((x + cell // 2, y + cell + 22), meta[box_id][:44], fill=(80, 80, 80), font=f, anchor="ma")
    sheet.save(args.out, quality=85)
    print(args.out)


if __name__ == "__main__":
    main()
