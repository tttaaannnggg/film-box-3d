#!/usr/bin/env python3
"""Register a box's inside scan (archive `film_box_inside`) to its outside scan and store the transform in
annotations/<id>.json as `"inside": {...}`; writes the check overlay shots/inside_<id>.jpg.

Usage: tools/inside.py [--scans DIR] [--csv archive_database.csv] [--overlay-only] [ID ...]

The inside scan shows the unprinted side, so it is a mirror image of the outside at another scale/offset/angle.
Transform (outside deskewed full-res px p -> inside scan full-res px q):  q = scale * R(angle) * F(mirror) * p + offset,
F = diag(-1, 1) for mirror "x", diag(1, -1) for "y"; angle in degrees, counter-clockwise in image coordinates
(y down), i.e. R = [[cos, sin], [-sin, cos]].
Auto fit: card masks of both scans (outside: prep's texture alpha; inside: background removal), area/centroid start
for all 4 right-angle turns, then a pattern search maximising mask IoU at two working resolutions.
Manual: `"points": [[ox, oy, ix, iy], ...]` (>= 3, with `"mirror"`) -> least-squares similarity.
Multi-scan boxes (`scans`): `"inside": {"files": [{...}, {...}]}`, one inside scan + transform per outside scan, each
in that outside scan's own deskewed frame (default: the item's film_box_inside rows in CSV order); overlays
shots/inside_<id>_<n>.jpg.
`"inside": false` disables it. Stdlib + Pillow only.
"""
import argparse
import cmath
import csv
import math
import os
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageStat

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dieline as dl  # noqa: E402
from overlay import font  # noqa: E402
from prep import build_alpha  # noqa: E402

FIT_LONG = (320, 900)   # IoU working resolutions (longest side of the outside mask), coarse -> fine
IOU_WARN = 0.9          # below this the overlay needs a careful look


def find_insides(csv_path, box_id):
    """All film_box_inside scans of the same archive item, in CSV order."""
    idx = str(int(box_id.split("_")[0]))
    with open(csv_path, newline="", encoding="utf-8-sig") as f:
        return [r["filename"] for r in csv.DictReader(f) if r["index"] == idx and r["item_type"] == "film_box_inside"]


def normalise(scale, angle, offset, mirror="x"):
    """Fold the angle into (-90, 90] by swapping the mirror axis (mirror y = mirror x turned 180 degrees)."""
    angle = (angle + 180) % 360 - 180
    if abs(angle) > 90:
        mirror = "y" if mirror == "x" else "x"
        angle = (angle + 360) % 360 - 180
    return {"mirror": mirror, "scale": round(scale, 5), "angle": round(angle, 3),
            "offset": [round(offset[0], 1), round(offset[1], 1)]}


def fit_points(points, mirror):
    """Least-squares similarity (complex form q = a * F(p) + b) from [[ox, oy, ix, iy], ...]."""
    assert len(points) >= 3, "inside.points needs >= 3 correspondences"
    fx, fy = (-1, 1) if mirror == "x" else (1, -1)
    # image y is down: with z = x + iy a CCW-on-screen angle t multiplies by e^{-it}
    p = [complex(fx * ox, fy * oy) for ox, oy, _, _ in points]
    q = [complex(ix, iy) for _, _, ix, iy in points]
    pm, qm = sum(p) / len(p), sum(q) / len(q)
    a = sum((qi - qm) * (pi - pm).conjugate() for pi, qi in zip(p, q)) / sum(abs(pi - pm) ** 2 for pi in p)
    b = qm - a * pm
    res = max(abs(a * pi + b - qi) for pi, qi in zip(p, q))
    return normalise(abs(a), -math.degrees(cmath.phase(a)), (b.real, b.imag), mirror), res


def outside_cards(box, scans):
    """Per outside scan: (deskewed RGB, card mask = prep alpha, panels in that scan's own frame)."""
    _, ims, offsets = dl.open_atlas(box, scans)
    panels = dl.normalize(box, offsets)
    out = []
    for i, im in enumerate(ims):
        ps = dl.scan_panels(panels, i, offsets)
        out.append((im, dl.threshold(build_alpha(im, ps), 127), ps))
    return out


def inside_card(scans, inside_file):
    """Inside scan RGB and its card mask (bg removal at dl.WORK_LONG)."""
    in_im = Image.open(os.path.join(scans, inside_file)).convert("RGB")
    in_mask = dl.background_mask(in_im, full=False).point(lambda v: 0 if v > 127 else 255)
    in_mask = in_mask.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    return in_im, in_mask


class Fitter:
    def __init__(self, out_mask, in_mask, in_full_size):
        self.out_full = out_mask
        self.in_mask = in_mask
        self.k_in = in_mask.width / in_full_size[0]
        self.levels = {}
        self.moments = None

    def level(self, long_side):
        if long_side not in self.levels:
            k = long_side / max(self.out_full.size)
            size = (round(self.out_full.width * k), round(self.out_full.height * k))
            self.levels[long_side] = (k, self.out_full.resize(size, Image.BOX))
        return self.levels[long_side]

    def warp_mask(self, ins, size, k):
        """Inside card mask in the outside frame: `size` px at k x outside full-res."""
        return self.in_mask.transform(size, Image.AFFINE, dl.warp_data(dl.inside_matrix(ins), k, self.k_in),
                                      Image.BILINEAR)

    def warped(self, ins, long_side):
        k, om = self.level(long_side)
        return self.warp_mask(ins, om.size, k)

    def iou(self, ins, long_side):
        _, om = self.level(long_side)
        wm = self.warped(ins, long_side)
        inter = ImageStat.Stat(ImageChops.darker(om, wm)).sum[0]
        union = ImageStat.Stat(ImageChops.lighter(om, wm)).sum[0]
        return inter / union if union else 0.0

    def start(self, angle, mirror="x"):
        """Similarity that maps the outside card's area/centroid onto the inside card's."""
        def moments(m, k):
            """Area and centroid in full-res px of a mask sampled at k x full-res."""
            small = m.resize((max(1, m.width // 2), max(1, m.height // 2)), Image.BOX)
            px, n, sx, sy = small.load(), 0, 0, 0
            for y in range(small.height):
                for x in range(small.width):
                    v = px[x, y]
                    n += v
                    sx += v * (x + 0.5)
                    sy += v * (y + 0.5)
            f = small.width / m.width * k  # small px per full-res px
            return n / 255 / f / f, (sx / n / f, sy / n / f)
        if self.moments is None:
            k, om = self.level(FIT_LONG[-1])
            self.moments = moments(om, k), moments(self.in_mask, self.k_in)
        (a_out, c_out), (a_in, c_in) = self.moments
        s = math.sqrt(a_in / a_out)
        (a, b), (d, e) = dl.linear(s, angle, mirror)
        return {"mirror": mirror, "scale": s, "angle": angle,
                "offset": [c_in[0] - a * c_out[0] - b * c_out[1], c_in[1] - d * c_out[0] - e * c_out[1]]}

    def refine(self, ins, long_side, steps):
        """Pattern search on (scale, angle, tx, ty); steps halve until below a tenth of the start."""
        best, score = dict(ins), self.iou(ins, long_side)
        steps = dict(steps)
        floor = {k: v / 10 for k, v in steps.items()}
        while any(steps[k] > floor[k] for k in steps):
            improved = False
            for key in steps:
                for sign in (1, -1):
                    cand = dict(best, offset=list(best["offset"]))
                    if key == "tx":
                        cand["offset"][0] += sign * steps[key]
                    elif key == "ty":
                        cand["offset"][1] += sign * steps[key]
                    else:
                        cand[key] += sign * steps[key]
                    sc = self.iou(cand, long_side)
                    if sc > score:
                        best, score, improved = cand, sc, True
                        break
            if not improved:
                steps = {k: v / 2 for k, v in steps.items()}
        return best, score

    def auto(self):
        tries = []
        for angle in (0, 90, 180, 270):
            ins = self.start(angle)
            tries.append((self.iou(ins, FIT_LONG[0]), ins))
        _, ins = max(tries, key=lambda t: t[0])
        # coarse grid on angle/scale around the moment start (bent flaps skew area and centroid)
        grid = []
        for da in (-4, -2, 0, 2, 4):
            for ds in (0.94, 0.97, 1.0, 1.03, 1.06):
                cand = self.start(ins["angle"] + da)
                cand["scale"] = cand["scale"] * ds
                grid.append((self.iou(cand, FIT_LONG[0]), cand))
        _, ins = max(grid, key=lambda t: t[0])
        span = max(self.in_mask.size) / self.k_in  # inside full-res px
        for i, long_side in enumerate(FIT_LONG):
            f = 1 if i == 0 else 0.15
            ins, score = self.refine(ins, long_side, {"scale": 0.02 * ins["scale"] * f, "angle": 1.0 * f,
                                                      "tx": 0.01 * span * f, "ty": 0.01 * span * f})
        return ins, score


def draw_overlay(box, out_im, out_mask, in_im, fitter, ins, iou, panels, width=1600):
    """Top: outside scan with the warped inside card edge (magenta) and the outside card edge (green).
    Bottom: the inside scan warped into the outside frame with the panel outlines."""
    k = width / out_im.width
    size = (width, round(out_im.height * k))
    top = out_im.resize(size, Image.LANCZOS)
    om = out_mask.resize(size, Image.BOX).point(lambda v: 255 if v > 127 else 0)
    wm = fitter.warp_mask(ins, size, k)
    wm = wm.point(lambda v: 255 if v > 127 else 0)

    def edge(m):
        return ImageChops.subtract(m.filter(ImageFilter.MaxFilter(3)), m.filter(ImageFilter.MinFilter(3)))
    top.paste((0, 200, 0), mask=edge(om))
    top.paste((255, 0, 255), mask=edge(wm))
    k_src = min(1.0, 2 * k / ins["scale"])
    src = in_im.resize((round(in_im.width * k_src), round(in_im.height * k_src)), Image.BOX)
    bottom = src.transform(size, Image.AFFINE, dl.warp_data(dl.inside_matrix(ins), k, k_src), Image.BICUBIC,
                           fillcolor=(128, 128, 128))
    d = ImageDraw.Draw(bottom)
    for p in panels:
        if p["poly"]:
            d.polygon([(x * k, y * k) for x, y in p["poly"]], outline=(255, 0, 0), width=2)
        else:
            d.rectangle(tuple(v * k for v in p["rect"]), outline=(255, 0, 0), width=2)
    sheet = Image.new("RGB", (width, size[1] * 2 + 8), (255, 255, 255))
    sheet.paste(top, (0, 0))
    sheet.paste(bottom, (0, size[1] + 8))
    head = (f"{box['id']} <- {ins['file']}  mirror {ins['mirror']}  scale {ins['scale']:.4f}  angle {ins['angle']:.2f}"
            f"  IoU {iou:.3f}" + ("  (points)" if ins.get("points") else ""))
    ImageDraw.Draw(sheet).text((8, 8), head, fill=(0, 0, 0), font=font(max(14, width // 80)),
                               stroke_width=3, stroke_fill=(255, 255, 255))
    return sheet


def main():
    ap = argparse.ArgumentParser()
    dl.scans_arg(ap)
    ap.add_argument("--csv", default=os.path.join(dl.ROOT, "archive_database.csv"))
    ap.add_argument("--overlay-only", action="store_true", help="keep the stored transform, redraw the overlay")
    ap.add_argument("ids", nargs="*")
    args = ap.parse_args()
    os.makedirs(os.path.join(dl.ROOT, "shots"), exist_ok=True)
    for box_id in args.ids or dl.box_ids():
        box = dl.load_box(box_id)
        if box.get("model") == "round":  # tins and caps: one lid photo, no inside print
            continue
        cur = box.get("inside")
        if cur is False:
            print(f"{box_id}: inside disabled")
            continue
        n = len(dl.scan_files(box))
        found = find_insides(args.csv, box_id)
        if n == 1:
            subs = [cur or {}]
            subs[0].setdefault("file", found[0] if found else None)
        else:
            subs = (cur or {}).get("files") or [{"file": f} for f in found]
        if not subs or not all(sub and sub.get("file") for sub in subs):
            continue
        assert len(subs) == n, f"{box_id}: inside.files needs one entry per outside scan ({n})"
        fitted = []
        for i, (sub, (out_im, out_mask, panels)) in enumerate(zip(subs, outside_cards(box, args.scans))):
            file = sub["file"]
            in_im, in_mask = inside_card(args.scans, file)
            fitter = Fitter(out_mask, in_mask, in_im.size)
            note = ""
            if args.overlay_only:
                ins = dict(sub)
            elif sub.get("points"):
                ins, res = fit_points(sub["points"], sub.get("mirror", "x"))
                ins = {"file": file, **ins, "points": sub["points"]}
                note = f", max point residual {res:.1f} px"
            else:
                ins, _ = fitter.auto()
                ins = {"file": file, **normalise(ins["scale"], ins["angle"], ins["offset"], ins["mirror"])}
            iou = fitter.iou(ins, FIT_LONG[-1])
            ins["iou"] = round(iou, 3)
            fitted.append(ins)
            out = os.path.join(dl.ROOT, "shots", f"inside_{box_id}.jpg" if n == 1 else f"inside_{box_id}_{i}.jpg")
            draw_overlay(box, out_im, out_mask, in_im, fitter, ins, iou, panels).save(out, quality=85)
            warn = "  <- check overlay" if iou < IOU_WARN else ""
            print(f"{box_id}{'' if n == 1 else f' scan {i}'}: {file} mirror {ins['mirror']} scale {ins['scale']} "
                  f"angle {ins['angle']} IoU {iou:.3f}{note} -> {out}{warn}")
        if not args.overlay_only:
            dl.set_key(box_id, "inside", fitted[0] if n == 1 else {"files": fitted})


if __name__ == "__main__":
    main()
