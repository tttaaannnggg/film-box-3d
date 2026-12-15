#!/usr/bin/env python3
"""Propose a draft panel tree for a flat film-box scan.

Usage: tools/detect.py [--scans DIR] [--write [--force]] ID [ID ...]
Writes shots/draft_<id>.json + shots/draft_<id>.jpg (overlay); --write also writes annotations/<id>.json.

Model: a tuck-end carton = a strip of 4 walls (alternating face/side extents, optional short glue flap at
one end) with side panels hanging off each wall on both sides of the strip (one end cap per side, dust
flaps elsewhere, optional tuck flap beyond a cap). Pipeline, all on the background mask at ~1000 px:
  1. deskew: rotation maximising the sharpness of the row/column occupancy profiles;
  2. strip: longest run of columns (or rows, for horizontal strips) that are foreground over the full box;
  3. fold lines across the strip: peaks of (step/dip in the side-panel extents) + (crease: rows where the
     luminance gradient spans most of the strip width), then the 3-4 cuts that best fit a/b/a/b(+glue);
  4. side panels: per wall and side, the extent of card beyond the strip; the fullest cell of plausible
     depth per side is the cap, anything beyond the cap's depth becomes its tuck flap.
Both strip orientations are tried; the better model fit wins. Expect to nudge the result (overlay.py).
"""
import argparse
import itertools
import json
import os
import sys

from PIL import Image, ImageChops, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dieline as dl  # noqa: E402
import overlay  # noqa: E402

WORK = 1000


def profile(mask, axis):
    """Mean of an L image per row (axis='y') or per column (axis='x'), 0..1."""
    w, h = mask.size
    p = mask.resize((1, h) if axis == "y" else (w, 1), Image.BOX)
    return [v / 255 for v in p.getdata()]


def sharpness(mask):
    s = 0.0
    for axis in ("x", "y"):
        p = profile(mask, axis)
        s += sum((a - b) ** 2 for a, b in zip(p, p[1:]))
    return s


def deskew(fg):
    def score(a):
        return sharpness(fg.rotate(a, Image.NEAREST))
    best = max((a / 4 for a in range(-12, 13)), key=score)
    best = max((best + d / 20 for d in range(-5, 6)), key=score)
    return round(best, 2) if abs(best) >= 0.1 else 0


def smooth(v, r):
    out, n = [], len(v)
    for i in range(n):
        lo, hi = max(0, i - r), min(n, i + r + 1)
        out.append(sum(v[lo:hi]) / (hi - lo))
    return out


def median(v):
    v = sorted(v)
    return v[len(v) // 2] if v else 0


def runs(flags, gap=2):
    """[(start, end)] of True runs, bridging gaps of up to `gap`."""
    out, start, last = [], None, None
    for i, f in enumerate(flags):
        if f:
            if start is None or i - last > gap + 1:
                if start is not None:
                    out.append((start, last + 1))
                start = i
            last = i
    if start is not None:
        out.append((start, last + 1))
    return out


def side_extent(row, x, step, limit, gap=3):
    """Length of the foreground run starting at x going in `step` direction (bridging small gaps)."""
    n, miss, best = 0, 0, 0
    while 0 <= x < limit:
        if row[x]:
            n += 1 + miss
            miss = 0
            best = n
        else:
            miss += 1
            if miss > gap:
                break
        x += step
    return best


def peaks(score, min_dist, k):
    idx = sorted(range(len(score)), key=lambda i: -score[i])
    out = []
    for i in idx:
        if score[i] <= 0:
            break
        if all(abs(i - j) >= min_dist for j in out):
            out.append(i)
        if len(out) >= k:
            break
    return sorted(out)


def analyze(fg, lum):
    """Vertical-strip model on a binary mask (L, 255 = card) + luminance. Returns dict or None."""
    W, H = fg.size
    bbox = fg.getbbox()
    if not bbox:
        return None
    bx0, by0, bx1, by1 = bbox
    # strip columns: card over (nearly) the whole box height in ONE run; flap columns are broken by the
    # cut gaps between neighbouring flaps (the background mask is dilated, so even V-notch apexes show)
    cols = fg.transpose(Image.TRANSPOSE).tobytes()
    single = []
    for x in range(W):
        col = cols[x * H + by0:x * H + by1]
        spans = runs([v > 127 for v in col], gap=1)
        big = max((b - a for a, b in spans), default=0)
        single.append(big >= 0.85 * (by1 - by0) and sum(b - a for a, b in spans) - big < 0.01 * (by1 - by0))
    cands = [r for r in runs(single, gap=2) if r[1] - r[0] >= 0.1 * (bx1 - bx0)]
    if not cands:
        return None
    sx0, sx1 = max(cands, key=lambda r: r[1] - r[0])
    rowcov = profile(fg.crop((sx0, 0, sx1, H)), "y")
    srun = max(runs([c > 0.5 for c in rowcov], gap=3), key=lambda r: r[1] - r[0])
    sy0, sy1 = srun
    L = sy1 - sy0
    data = fg.tobytes()
    rows = [data[y * W:(y + 1) * W] for y in range(H)]
    left = [side_extent(rows[y], sx0 - 1, -1, W) for y in range(H)]
    right = [side_extent(rows[y], sx1, 1, W) for y in range(H)]
    # crease: fraction of strip columns with a strong vertical luminance gradient
    m = max(2, (sx1 - sx0) // 20)
    strip = lum.crop((sx0 + m, 0, sx1 - m, H))
    up = strip.crop((0, 0, strip.width, H - 2))
    down = strip.crop((0, 2, strip.width, H))
    grad = ImageChops.difference(up, down).point(lambda v: 255 if v > 10 else 0)
    crease = [0.0] + profile(grad, "y") + [0.0]
    k = max(2, L // 60)
    sw = sx1 - sx0
    score = [0.0] * H
    for y in range(sy0 + k, sy1 - k):
        for ext in (left, right):
            before, after = median(ext[y - k:y - 1]), median(ext[y + 2:y + k])
            dip = max(0, min(before, after) - min(ext[y - 1:y + 2]))
            score[y] += (abs(after - before) + 0.7 * dip) / sw
        score[y] += 0.6 * crease[y]
    score = smooth(score, 1)
    cand = peaks(score, max(4, L // 25), 14)

    # fit the strip model: walls a,b,a,b (+ optional glue < 0.45*min at either end)
    best = None
    for n_cuts in (3, 4):
        for cuts in itertools.combinations(cand, n_cuts):
            edges = [sy0, *cuts, sy1]
            segs = [b - a for a, b in zip(edges, edges[1:])]
            for glue in ((None,) if n_cuts == 3 else ("first", "last")):
                walls = segs[1:] if glue == "first" else segs[:-1] if glue == "last" else segs
                g = segs[0] if glue == "first" else segs[-1] if glue == "last" else 0
                if min(walls) < 0.08 * L or (glue and (g > 0.45 * min(walls) or g < 0.015 * L)):
                    continue
                a = (walls[0] + walls[2]) / 2
                b = (walls[1] + walls[3]) / 2
                fit = abs(walls[0] - walls[2]) / a + abs(walls[1] - walls[3]) / b
                s = sum(score[c] for c in cuts) / n_cuts * 3 - 4 * fit - (0.15 if glue else 0)
                if best is None or s > best[0]:
                    best = (s, edges, glue)
    if best is None:
        return None
    s, edges, glue = best
    segs = list(zip(edges, edges[1:]))
    wall_segs = segs[1:] if glue == "first" else segs[:-1] if glue == "last" else segs
    glue_seg = segs[0] if glue == "first" else segs[-1] if glue == "last" else None
    ext_ab = [b - a for a, b in wall_segs]
    depths = [(ext_ab[(i + 1) % 2] + ext_ab[(i + 3) % 4]) / 2 for i in range(4)]  # neighbouring walls

    # Flaps cut edge-to-edge (no gap) make the single-run zone too wide. Candidate strip sides: the
    # strongest vertical creases/print borders in the outer 30% of the zone; a candidate that makes some
    # wall's side panel exactly one tube depth wide (= an end cap) gets a bonus.
    xgrad = ImageChops.difference(lum.crop((0, sy0, W - 2, sy1)), lum.crop((2, sy0, W, sy1)))
    xcrease = smooth([0.0] + profile(xgrad.point(lambda v: 255 if v > 10 else 0), "x") + [0.0], 1)
    span = int(0.3 * (sx1 - sx0))

    def pick(edge, lo, hi, ext, sign):
        xs = peaks([xcrease[i] if lo <= i < hi else 0 for i in range(W)], 4, 5)
        best_x, best_s = edge, 0.3
        for x in xs:
            shift = (x - edge) * sign  # >0: strip side moved inwards, side panels grow
            sc = xcrease[x]
            for (y0, y1), d in zip(wall_segs, depths):
                vals = ext[y0 + (y1 - y0) // 12:y1 - (y1 - y0) // 12]
                if vals and abs(max(vals) + shift - d) < 0.04 * d and sum(vals) / len(vals) > 0.8 * max(vals):
                    sc += 0.5
                    break
            if sc > best_s:
                best_x, best_s = x, sc
        return best_x

    sx0, sx1 = (pick(sx0, max(0, sx0 - 3), sx0 + span, left, 1),
                pick(sx1, sx1 - span, min(W, sx1 + 4), right, -1))
    sw = sx1 - sx0
    left = [side_extent(rows[y], sx0 - 1, -1, W) for y in range(H)]
    right = [side_extent(rows[y], sx1, 1, W) for y in range(H)]

    walls = []
    for i, (y0, y1) in enumerate(wall_segs):
        depth = (ext_ab[(i + 1) % 2] + ext_ab[(i + 3) % 4]) / 2  # extent of the neighbouring walls
        sides = {}
        for side, ext in (("left", left), ("right", right)):
            m2 = max(1, (y1 - y0) // 12)
            vals = ext[y0 + m2:y1 - m2]
            mx = max(vals) if vals else 0
            if mx < 0.03 * sw:
                continue
            cov = sum(vals) / len(vals) / mx
            sides[side] = {"w": mx, "cov": cov, "depth": depth}
        walls.append({"seg": (y0, y1), "sides": sides})
    for side in ("left", "right"):
        opts = [(w["sides"][side]["cov"], i) for i, w in enumerate(walls)
                if side in w["sides"] and w["sides"][side]["w"] > 0.75 * w["sides"][side]["depth"]
                and w["sides"][side]["cov"] > 0.7]
        if opts:
            walls[max(opts)[1]]["sides"][side]["cap"] = True
    # cartons carry a cap or flap on (nearly) every wall end, each at most ~1.5 tube depths long (cap +
    # tuck). In the wrong orientation the "side panels" are whole strip walls (longer) or missing.
    s += 1.5 * sum(len(w["sides"]) for w in walls) / 8
    s -= 1.0 * sum(sd["w"] > 1.5 * sd["depth"] for w in walls for sd in w["sides"].values())
    return {"score": s, "strip": (sx0, sx1), "walls": walls, "glue": glue_seg, "glue_end": glue}


def build_tree(res, axis, scale, box_id):
    """Panel list (full-res scan px) from an analyze() result; axis='x' means it was run transposed."""
    sx0, sx1 = res["strip"]
    walls = res["walls"]

    def rect(x0, y0, x1, y1):
        r = (x0, y0, x1, y1) if axis == "y" else (y0, x0, y1, x1)
        return [round(v / scale) for v in r]

    def hinge(h):
        return h if axis == "y" else {"top": "left", "bottom": "right", "left": "top", "right": "bottom"}[h]

    ext = [w["seg"][1] - w["seg"][0] for w in walls]
    face = 0 if ext[0] + ext[2] >= ext[1] + ext[3] else 1
    capped = [i for i, w in enumerate(walls) if any(s.get("cap") for s in w["sides"].values())]
    root = next((i for i in (1, 2, 0, 3) if i % 2 == face and i in capped), 1 if face == 1 else 2)
    names = ["A", "B", "C", "D"]
    panels = []
    seg = walls[root]["seg"]
    panels.append({"id": names[root], "rect": rect(sx0, seg[0], sx1, seg[1]), "role": "wall"})
    order = [root]
    for step, h in ((-1, "top"), (1, "bottom")):
        i = root + step
        while 0 <= i < 4:
            seg = walls[i]["seg"]
            panels.append({"id": names[i], "rect": rect(sx0, seg[0], sx1, seg[1]), "role": "wall",
                           "parent": names[i - step], "hinge": hinge(h)})
            order.append(i)
            i += step
    if res["glue"]:
        g0, g1 = res["glue"]
        first = res["glue_end"] == "first"
        panels.append({"id": "glue", "rect": rect(sx0, g0, sx1, g1), "role": "glue",
                       "parent": names[0 if first else 3], "hinge": hinge("top" if first else "bottom")})
    for side in ("left", "right"):
        cap_i = next((i for i in range(4) if walls[i]["sides"].get(side, {}).get("cap")), None)
        dust = []
        for i in order:
            sd = walls[i]["sides"].get(side)
            if not sd:
                continue
            y0, y1 = walls[i]["seg"]
            w = sd["w"]
            if side == "left":
                span = lambda a, b: (sx0 - b, sx0 - a)  # noqa: E731
            else:
                span = lambda a, b: (sx1 + a, sx1 + b)  # noqa: E731
            sfx = "L" if side == "left" else "R"
            if sd.get("cap"):
                d = sd["depth"]
                cw = w if w < 1.2 * d else d
                x0, x1 = span(0, cw)
                panels.append({"id": f"cap{sfx}", "rect": rect(x0, y0, x1, y1), "role": "cap",
                               "parent": names[i], "hinge": hinge(side)})
                if w >= 1.2 * d:
                    x0, x1 = span(cw, w)
                    panels.append({"id": f"tuck{sfx}", "rect": rect(x0, y0, x1, y1), "role": "tuck",
                                   "parent": f"cap{sfx}", "hinge": hinge(side)})
            else:
                x0, x1 = span(0, w)
                dist = abs(i - cap_i) if cap_i is not None else 1
                dust.append((dist, {"id": f"{names[i]}_dust{sfx}", "rect": rect(x0, y0, x1, y1), "role": "dust",
                                    "parent": names[i], "hinge": hinge(side)}))
        # dust flaps on the wall opposite the cap sit just under it (layer 1), the others deeper
        for layer, (_, p) in enumerate(sorted(dust, key=lambda t: -t[0]), 1):
            p["layer"] = layer
            panels.append(p)
    return {"id": box_id, "file": f"{box_id}.jpg", "panels": panels}


def detect(box_id, scans):
    im = dl.open_scan({"id": box_id}, scans)
    bg = dl.background_mask(im, WORK, full=False)
    fg = bg.point(lambda v: 0 if v > 127 else 255).filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    scale = fg.width / im.width
    lum = im.convert("L").resize(fg.size, Image.BOX)
    rot = deskew(fg)
    if rot:
        fg = fg.rotate(rot, Image.NEAREST)
        lum = lum.rotate(rot, Image.BILINEAR)
    results = []
    for axis in ("y", "x"):
        f, g = (fg, lum) if axis == "y" else (fg.transpose(Image.TRANSPOSE), lum.transpose(Image.TRANSPOSE))
        res = analyze(f, g)
        if res:
            results.append((res["score"], axis, res))
    if not results:
        raise SystemExit(f"{box_id}: no strip found")
    score, axis, res = max(results, key=lambda t: t[0])
    box = build_tree(res, axis, scale, box_id)
    if rot:
        box = {"id": box_id, "file": box["file"], "rotate": rot, "panels": box["panels"]}
    print(f"{box_id}: strip {'vertical' if axis == 'y' else 'horizontal'}, rotate {rot}, "
          f"{len(box['panels'])} panels, fit {score:.2f} (other: "
          f"{', '.join(f'{a}:{s:.2f}' for s, a, _ in results if a != axis) or '-'})", file=sys.stderr)
    return box


def main():
    ap = argparse.ArgumentParser()
    dl.scans_arg(ap)
    ap.add_argument("--write", action="store_true", help="also write annotations/<id>.json")
    ap.add_argument("--force", action="store_true", help="overwrite an existing annotation")
    ap.add_argument("ids", nargs="+")
    args = ap.parse_args()
    shots = os.path.join(dl.ROOT, "shots")
    os.makedirs(shots, exist_ok=True)
    for box_id in args.ids:
        box = detect(box_id, args.scans)
        draft = os.path.join(shots, f"draft_{box_id}.json")
        dl.save_box(box, draft)
        overlay.draw(box, args.scans, 1400).save(os.path.join(shots, f"draft_{box_id}.jpg"), quality=85)
        target = os.path.join(dl.ANN_DIR, f"{box_id}.json")
        if args.write:
            if os.path.exists(target) and not args.force:
                print(f"{target} exists, not overwritten (--force)", file=sys.stderr)
            else:
                dl.save_box(box, target)
        print(draft)


if __name__ == "__main__":
    main()
