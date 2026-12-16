#!/usr/bin/env python3
"""Turn flat film-box scans + annotations/<id>.json into assets/<id>.webp (RGBA), assets/<id>_thumb.webp
and boxes.json. Round items (`"model": "round"`: tins, canister caps) go through round_model.prep_entry.

Usage: tools/prep.py [--scans DIR] [--csv archive_database.csv] [--debug DIR] [ID ...]
Stdlib + Pillow only.
"""
import argparse
import csv
import fcntl
import json
import os
import sys
import time

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageStat

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dieline as dl  # noqa: E402
import release  # noqa: E402
import round_model  # noqa: E402
from release import apply_drops  # noqa: E402

OUT_LONG = 2560   # output texture longest side (multi-scan boxes: per scan)
ATLAS_LONG = 4096  # cap on a multi-scan atlas texture's longest side (WebGL-safe)
MD_LONG = 1024    # the medium variant (<id>_md.webp): loaded first, and all the viewer needs for small boxes
INSIDE_QUALITY = 80  # webp quality of the inside texture (same size as the outside one)
THUMB_LONG = 160
UNIT = 1000.0     # scan pixels per world unit
INSET = 0.004     # world-unit step per flap layer (hinge slides inwards so flaps tuck inside without z-fighting)
# fold timing (fraction of the 0..1 slider) per role; dust flaps fold deepest layer first
STAGES = {"wall": [0.0, 0.45], "glue": [0.0, 0.3], "tuck": [0.6, 0.8], "cap": [0.72, 1.0], "hanger": [0.72, 1.0]}
SOURCE_URL = "https://github.com/dekuNukem/Film-Packaging/blob/master/film_packaging/archive/{}"


def stage(p):
    if "stage" in p:
        return p["stage"]
    if p["role"] == "dust":
        s = round(0.62 - 0.08 * p["layer"], 3)
        return [s, round(s + 0.2, 3)]
    return STAGES[p["role"]]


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
    small = dl.threshold(small, 127).filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(5))
    w, h = small.size
    # keep only the component under the rect centre: a rect can clip a sliver of a neighbouring
    # panel, which would otherwise blow up the hull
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
    def keep_mask(ps):
        m = Image.new("L", im.size, 0)
        d = ImageDraw.Draw(m)
        for p in ps:
            if p["poly"]:
                d.polygon([tuple(v) for v in p["poly"]], fill=255)
            else:
                x0, y0, x1, y1 = p["rect"]
                d.rectangle((x0, y0, x1 - 1, y1 - 1), fill=255)
        return m

    alpha = ImageChops.subtract(keep_mask(panels), dl.threshold(dl.background_mask(im), 127))
    # open then close to drop specks and fill hairline gaps
    alpha = alpha.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    alpha = alpha.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))
    for p in panels:  # white card is where the background fill can leak in
        if p["hull"] and p["mask"]:
            hull_region(alpha, tuple(p["rect"]))
    if any(p["poly"] for p in panels):  # hulls may have spilled over a polygon outline
        alpha = ImageChops.multiply(alpha, keep_mask(panels))
    # mask:false panels (white card on a white bed, where background removal fails): rect/poly fully opaque
    unmasked = [p for p in panels if not p["mask"]]
    if unmasked:
        alpha = ImageChops.lighter(alpha, keep_mask(unmasked))
    return alpha.filter(ImageFilter.GaussianBlur(0.8))


def box_alpha(ims, offsets, panels, size):
    """Texture alpha in the atlas frame (dl.open_atlas). Each scan is background-masked on its own (own bed
    colour and border) with its panels moved back into its own frame."""
    if len(ims) == 1:
        return build_alpha(ims[0], panels)
    alpha = Image.new("L", size, 0)
    for i, (im, off) in enumerate(zip(ims, offsets)):
        alpha.paste(build_alpha(im, dl.scan_panels(panels, i, offsets)), off)
    return alpha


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


def geometry(panels, scan_w, scan_h):
    axis = dl.strip_axis(panels)
    groups = {}
    for p in panels:
        if p["snap"]:
            groups.setdefault(p["snap"], []).append(dl.extent(p, axis))
    snapped = {g: sum(v) / len(v) for g, v in groups.items()}

    out, size = [], {}
    for p in panels:  # parents are listed before children
        x0, y0, x1, y1 = p["rect"]
        perp = snapped[p["snap"]] if p["snap"] else dl.extent(p, axis)
        hinge = p["hinge"]
        if hinge is None:
            w, h = ((x1 - x0), perp) if axis == "y" else (perp, (y1 - y0))
        else:
            pw, ph = size[p["parent"]]
            w, h = (pw, perp) if hinge in ("top", "bottom") else (perp, ph)
        size[p["id"]] = (w, h)
        out.append({
            "id": p["id"],
            "parent": p["parent"],
            "hinge": hinge,
            "role": p["role"],
            "fold": p["fold"],
            "uv": [round(x0 / scan_w, 5), round(y0 / scan_h, 5), round(x1 / scan_w, 5), round(y1 / scan_h, 5)],
            "size": [round(w / UNIT, 4), round(h / UNIT, 4)],
            "stage": stage(p),
            "inset": round(p["layer"] * INSET, 4),
        })
    return out, {g: round(v / UNIT, 4) for g, v in snapped.items()}


def write_thumb(rgba, root_rect, scale, roll, path):
    x0, y0, x1, y1 = (round(v * scale) for v in root_rect)
    face = rgba.crop((x0, y0, x1, y1))
    if roll:
        face = face.rotate(roll, Image.BICUBIC, expand=True)
    face.thumbnail((THUMB_LONG, THUMB_LONG), Image.LANCZOS)
    bg = Image.new("RGB", face.size, (255, 255, 255))
    bg.paste(face, mask=face.getchannel("A"))
    bg.save(path, quality=80)


def warp_inside(ins, scans, size, k, offset=(0, 0)):
    """The inside scan resampled into the outside texture frame (`size` px at k x outside full-res): each pixel
    holds the other side of the same card point, so it shares the outside UVs. Parts of the card the inside
    scan doesn't cover get the inside card's median colour. `offset`: the outside scan's place in a multi-scan
    atlas (the fitted transform is in that scan's own frame)."""
    im = Image.open(os.path.join(scans, ins["file"])).convert("RGB")
    k_src = min(1.0, k / ins["scale"])  # ~1 source px per output px; BOX-shrink first so the warp doesn't alias
    if k_src < 1:
        im = im.resize((round(im.width * k_src), round(im.height * k_src)), Image.BOX)
    m = dl.inside_matrix(ins)
    if offset != (0, 0):
        a, b, c, d, e, f = m
        m = (a, b, c - a * offset[0] - b * offset[1], d, e, f - d * offset[0] - e * offset[1])
    data = dl.warp_data(m, k, k_src)
    out = im.transform(size, Image.AFFINE, data, Image.BICUBIC)
    valid = Image.new("L", im.size, 255).transform(size, Image.AFFINE, data, Image.NEAREST)
    if valid.getextrema()[0] == 0:
        fill = tuple(round(v) for v in ImageStat.Stat(out, mask=valid).median)
        out = Image.composite(out, Image.new("RGB", size, fill), valid)
    return out


def warp_insides(ins, scans, size, k, ims, offsets):
    """Inside texture of a box: one inside scan, or (`"files"`) one per outside scan of a multi-scan box, each
    warped with its own transform and kept to its outside scan's region of the atlas."""
    if "files" not in ins:
        return warp_inside(ins, scans, size, k)
    subs = ins["files"]
    assert len(subs) == len(ims) and all(sub and "scale" in sub for sub in subs), \
        "inside.files needs a fitted transform per scan, run tools/inside.py"
    back = None
    for sub, im, (ox, oy) in zip(subs, ims, offsets):
        warped = warp_inside(sub, scans, size, k, (ox, oy))
        if back is None:
            back = warped
            continue
        region = Image.new("L", size, 0)
        ImageDraw.Draw(region).rectangle((round(ox * k), round(oy * k), round((ox + im.width) * k),
                                          round((oy + im.height) * k)), fill=255)
        back.paste(warped, mask=region)
    return back


def merge_boxes(out_path, entries):
    """Read-modify-write boxes.json under a lock so parallel prep runs don't clobber each other."""
    with open(out_path + ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        boxes = {}
        if os.path.exists(out_path):
            with open(out_path, encoding="utf-8") as f:
                boxes = {b["id"]: b for b in json.load(f)["boxes"]}
        boxes.update(entries)
        boxes = {k: v for k, v in boxes.items() if k in set(dl.box_ids())}  # drop deleted annotations
        apply_drops(boxes.values(), release.load())  # `drop`: the date of the release a box belongs to (viewers filter)
        tmp = out_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"boxes": [boxes[k] for k in sorted(boxes)]}, f, indent=1)
            f.write("\n")
        os.replace(tmp, out_path)


def main():
    ap = argparse.ArgumentParser()
    dl.scans_arg(ap)
    ap.add_argument("--csv", default=os.path.join(dl.ROOT, "archive_database.csv"))
    ap.add_argument("--debug", help="write mask overlay previews here")
    ap.add_argument("ids", nargs="*")
    args = ap.parse_args()

    os.makedirs(os.path.join(dl.ROOT, "assets"), exist_ok=True)
    entries = {}
    for box_id in args.ids or dl.box_ids():
        t0 = time.time()
        box = dl.load_box(box_id)
        if box.get("model") == "round":
            row = round_model.csv_row(args.csv, box["file"])
            meta = {**load_meta(args.csv, box["file"]), "subtype": row["item_subtype"].strip()}
            entries[box_id] = e = round_model.prep_entry(box_id, box, args.scans, dl.ROOT, meta)
            print(f"{box_id}: round {box['kind']} in {time.time() - t0:.1f}s, {e['round']}", file=sys.stderr)
            continue
        im, ims, offsets = dl.open_atlas(box, args.scans)
        panels = dl.normalize(box, offsets)
        alpha = box_alpha(ims, offsets, panels, im.size)
        # each scan keeps the single-scan resolution (OUT_LONG on its long side), the atlas capped at ATLAS_LONG
        s = min(OUT_LONG / max(max(i.size) for i in ims), ATLAS_LONG / max(im.size))
        size = (round(im.width * s), round(im.height * s))
        rgba = im.resize(size, Image.LANCZOS)
        rgba.putalpha(alpha.resize(size, Image.LANCZOS))
        tex = f"assets/{box_id}.webp"
        tex_md = f"assets/{box_id}_md.webp"
        thumb = f"assets/{box_id}_thumb.webp"
        # md: MD_LONG on the long side of a scan (single scan: of the texture), so atlases keep per-scan detail
        md_base = max(size) if len(ims) == 1 else max(max(i.size) for i in ims) * s
        md_size = tuple(round(v * MD_LONG / md_base) for v in size)
        rgba.save(os.path.join(dl.ROOT, tex), quality=90, method=6)
        rgba.resize(md_size, Image.LANCZOS).save(os.path.join(dl.ROOT, tex_md), quality=90, method=6)
        write_thumb(rgba, panels[0]["rect"], s, box.get("roll", 0), os.path.join(dl.ROOT, thumb))
        inside, ins = f"assets/{box_id}_in.webp", box.get("inside")
        inside_md = f"assets/{box_id}_in_md.webp"
        if ins:
            assert "scale" in ins or "files" in ins, \
                f"{box_id}: inside transform not fitted yet, run tools/inside.py {box_id}"
            back = warp_insides(ins, args.scans, size, s, ims, offsets)
            back.putalpha(rgba.getchannel("A"))
            back.save(os.path.join(dl.ROOT, inside), quality=INSIDE_QUALITY, method=6)
            back.resize(md_size, Image.LANCZOS).save(os.path.join(dl.ROOT, inside_md), quality=INSIDE_QUALITY, method=6)
        else:  # disabled with "inside": false
            for p in (inside, inside_md):
                if os.path.exists(os.path.join(dl.ROOT, p)):
                    os.remove(os.path.join(dl.ROOT, p))
        if args.debug:
            os.makedirs(args.debug, exist_ok=True)
            prev = Image.new("RGB", size, (255, 0, 255))
            prev.paste(rgba, mask=rgba.getchannel("A"))
            prev.save(os.path.join(args.debug, f"{box_id}_mask.jpg"), quality=85)
        geo, dims = geometry(panels, im.width, im.height)
        files = dl.scan_files(box)
        file = files[0]
        entries[box_id] = {
            "id": box_id,
            "file": file,
            **({"scans": files} if len(files) > 1 else {}),
            **load_meta(args.csv, file),
            "texture": tex,
            "texture_md": tex_md,
            "thumb": thumb,
            **({"inside": inside, "inside_md": inside_md} if ins else {}),
            "roll": box.get("roll", 0),
            "dims": dims,
            "panels": geo,
        }
        print(f"{box_id}: {im.size} -> {size} in {time.time() - t0:.1f}s, dims {dims}", file=sys.stderr)
    merge_boxes(os.path.join(dl.ROOT, "boxes.json"), entries)


if __name__ == "__main__":
    main()
