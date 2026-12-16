#!/usr/bin/env python3
"""Preview card and link page for a release. The drop itself is experienced in the browser: a link to
drops/?release=<id> plays the unload (the pack lifts out of the week's shipper, lands and opens) on load.

Usage:
  tools/release_media.py <release id> [--og] [--sheet] [--now ISO] [--base URL] [--site URL]
  tools/release_media.py --timeline [--site URL]

<release id>: renders shots/release_<id>.png, a 1200x630 still of the opened pack (the preview card for the
  morning message), as at --now (default: one minute after the release drops, 00:01 Los Angeles on its date) via
  the drops page's ?now= fake clock, so a scheduled release can be rendered the night before.
--og: also writes the committed link page drops/d/<date>/index.html (Open Graph / Twitter card meta, redirects
  to drops/?release=<id>) and its image drops/og/<date>.jpg. What they show depends on the REAL clock, never
  --now: before the drop the image is the sealed pack and the text only names the date (safe to push ahead);
  re-run after the drop to swap in the opened pack and its film boxes. Link the page in messages: it unfurls.
--sheet: a QA contact sheet of the unload (shots/release_<id>_frames.jpg; not a deliverable).
--timeline: drops/og/drops.jpg, the card of the drops page itself (closed shippers only).

Frames are headless Chrome screenshots (SwiftShader, via tools/headless.py: one Chrome at a time). Without --base
the repo is served on a free local port (the fake clock only works on the preview hosts in drop-clock.js).
Pillow only.
"""
import argparse
import datetime
import functools
import html
import http.server
import json
import os
import shutil
import signal
import sys
import tempfile
import threading
import urllib.parse

from PIL import Image, ImageChops, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from headless import screenshot  # noqa: E402
from release import DROP_TZ, drop_time  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "shots")
OG_DIR = os.path.join(ROOT, "drops", "og")
PAGE_DIR = os.path.join(ROOT, "drops", "d")
SITE = "https://tttaaannnggg.github.io/film-box-3d/"
CARD = (1200, 630)  # Open Graph size; rendered at 3x, cropped to the subject, downscaled


def serve():
    handler = functools.partial(QuietHandler, directory=ROOT)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{httpd.server_address[1]}/"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def fit(im, size, margin=0.22):
    """Crop to the subject (solid areas clearly off the background colour: cartons, boxes, their shadows; a min
    filter drops thin lane dashes and floor lettering), with a margin, at the card's aspect, then scale to `size`."""
    bg = Image.new("RGB", im.size, (0xE8, 0xE6, 0xE1))
    r, g, b = ImageChops.difference(im, bg).split()
    mask = ImageChops.lighter(ImageChops.lighter(r, g), b).point(lambda v: 255 if v > 40 else 0)
    box = mask.filter(ImageFilter.MinFilter(2 * (im.width // 500) + 1)).getbbox()
    if not box:
        return im.resize(size, Image.LANCZOS)
    x0, y0, x1, y1 = box
    w, h = (x1 - x0) * (1 + 2 * margin), (y1 - y0) * (1 + 2 * margin)
    aspect = size[0] / size[1]
    w, h = max(w, h * aspect, size[0]), max(h, w / aspect, size[1])
    w, h = min(w, im.width), min(h, im.height)
    w, h = (w, w / aspect) if w / h < aspect else (h * aspect, h)  # back to the aspect after clamping
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    left = min(max(0, cx - w / 2), im.width - w)
    top = min(max(0, cy - h / 2), im.height - h)
    return im.crop((round(left), round(top), round(left + w), round(top + h))).resize(size, Image.LANCZOS)


def shoot(url, out, size=CARD):
    """Render at 3x, crop to the subject and scale to `size`."""
    with tempfile.TemporaryDirectory() as tmp:
        big = os.path.join(tmp, "big.png")
        try:
            screenshot(url, big, (size[0] * 3, size[1] * 3), budget=12000)
        except RuntimeError as e:
            sys.exit(str(e))
        im = fit(Image.open(big).convert("RGB"), size)
    if out.endswith(".jpg"):
        im.save(out, quality=86, optimize=True, progressive=True)
    else:
        im.save(out)
    return im


def contact_sheet(frames, path, cell=320):
    h = round(cell * frames[0].height / frames[0].width)
    cols = 4
    sheet = Image.new("RGB", (cols * cell, -(-len(frames) // cols) * h), "white")
    for k, f in enumerate(frames):
        sheet.paste(f.resize((cell, h), Image.LANCZOS), ((k % cols) * cell, (k // cols) * h))
    sheet.save(path, quality=85)


def day_title(date):
    d = datetime.date.fromisoformat(date)
    return f"{d.strftime('%a')} {d.day} {d.strftime('%b')}"


def link_page(rel, site, dropped, boxes):
    """The committed link page: card meta + a redirect into the live drop."""
    date, rid = rel["date"], rel["id"]
    if dropped:
        named = rel.get("title") and not rel["title"].startswith("Release ")
        title = f"{day_title(date)} drop" + (f" · {rel['title']}" if named else "") + f" · {len(rel['boxes'])} film boxes"
        names = [f"{boxes[b]['brand']} {boxes[b]['product']}" for b in rel["boxes"] if b in boxes]
        desc = ", ".join(names[:6]) + (f" and {len(names) - 6} more" if len(names) > 6 else "") + ". Unpack them in 3D."
    else:
        title = f"{day_title(date)} drop"
        desc = "Sealed until midnight Pacific. Unpack it in 3D once it drops."
    target = f"../../?release={urllib.parse.quote(rid)}"
    url = f"{site}drops/d/{date}/"
    image = f"{site}drops/og/{date}.jpg"
    e = lambda s: html.escape(s, quote=True)  # noqa: E731
    meta = [("property", "og:type", "website"), ("property", "og:site_name", "Film box 3D viewer"),
            ("property", "og:title", title), ("property", "og:description", desc), ("property", "og:url", url),
            ("property", "og:image", image), ("property", "og:image:width", str(CARD[0])),
            ("property", "og:image:height", str(CARD[1])), ("name", "twitter:card", "summary_large_image"),
            ("name", "twitter:title", title), ("name", "twitter:description", desc), ("name", "twitter:image", image)]
    return "\n".join([
        "<!doctype html>", '<html lang="en">', "<head>", '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">', f"<title>{e(title)}</title>",
        f'<meta name="description" content="{e(desc)}">',
        *(f'<meta {k}="{v}" content="{e(c)}">' for k, v, c in meta),
        f'<meta http-equiv="refresh" content="0; url={e(target)}">',
        f"<script>location.replace({json.dumps(target)} + location.hash);</script>",
        "</head>", f'<body style="background:#e8e6e1;font:14px system-ui,sans-serif"><a href="{e(target)}">Open the drop</a></body>',
        "</html>", ""])


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("id", nargs="?")
    ap.add_argument("--og", action="store_true", help="write the link page + card image (committed)")
    ap.add_argument("--sheet", action="store_true", help="QA contact sheet of the unload")
    ap.add_argument("--timeline", action="store_true", help="the drops page's own card, drops/og/drops.jpg")
    ap.add_argument("--base", help="viewer URL (default: serve the repo on a free local port)")
    ap.add_argument("--site", default=SITE, help=f"public URL for the card meta (default {SITE})")
    ap.add_argument("--now", help="render the still as at this time (ISO 8601; default: 1 minute after the drop)")
    a = ap.parse_args()
    if not a.id and not a.timeline:
        ap.error("a release id or --timeline")
    # a SIGTERM (e.g. from `timeout`) unwinds through headless.screenshot()'s cleanup, which kills Chrome
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    if not shutil.which("google-chrome-stable") and not shutil.which("chromium"):
        sys.exit("google-chrome-stable / chromium not found")
    real_now = datetime.datetime.now(DROP_TZ)
    q = urllib.parse.quote
    httpd, base = (None, a.base) if a.base else serve()
    os.makedirs(SHOTS, exist_ok=True)
    os.makedirs(OG_DIR, exist_ok=True)
    try:
        if a.timeline:
            out = os.path.join(OG_DIR, "drops.jpg")
            shoot(f"{base}drops/?ui=0&now={q(real_now.isoformat())}", out)
            print(out)
        if not a.id:
            return
        with open(os.path.join(ROOT, "releases.json")) as f:
            rel = next((r for r in json.load(f)["releases"] if r["id"] == a.id), None)
        if not rel:
            sys.exit(f"no release {a.id!r} in releases.json")
        with open(os.path.join(ROOT, "boxes.json")) as f:
            boxes = {b["id"]: b for b in json.load(f)["boxes"]}
        after = a.now or (drop_time(rel["date"]) + datetime.timedelta(minutes=1)).isoformat()
        url = lambda t, now: f"{base}drops/?release={q(a.id)}&t={t:.4f}&ui=0&now={q(now)}"  # noqa: E731
        still = os.path.join(SHOTS, f"release_{a.id}.png")
        shoot(url(1, after), still)
        print(still)
        if a.sheet:
            frames = []
            with tempfile.TemporaryDirectory() as tmp:
                for k in range(12):
                    p = os.path.join(tmp, f"f{k:02d}.png")
                    frames.append(shoot(url(k / 11, after), p, (640, 336)))
            sheet = os.path.join(SHOTS, f"release_{a.id}_frames.jpg")
            contact_sheet(frames, sheet)
            print(sheet)
        if a.og:
            dropped = drop_time(rel["date"]) <= real_now  # the real clock: nothing about an undropped release ships
            card = os.path.join(OG_DIR, f"{rel['date']}.jpg")
            if dropped:
                Image.open(still).convert("RGB").save(card, quality=86, optimize=True, progressive=True)
            else:
                d = datetime.date.fromisoformat(rel["date"])
                week = f"{d.isocalendar().year}-W{d.isocalendar().week:02d}"
                before = (drop_time(rel["date"]) - datetime.timedelta(minutes=1)).isoformat()
                shoot(f"{base}drops/?week={week}&sealed={rel['date']}&ui=0&now={q(before)}", card)
            page = os.path.join(PAGE_DIR, rel["date"], "index.html")
            os.makedirs(os.path.dirname(page), exist_ok=True)
            with open(page, "w") as f:
                f.write(link_page(rel, a.site.rstrip("/") + "/", dropped, boxes))
            print(f"{page} ({'dropped' if dropped else 'sealed'})\n{card}")
    finally:
        if httpd:
            httpd.shutdown()


if __name__ == "__main__":
    main()
