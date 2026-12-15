#!/usr/bin/env python3
"""Render a release's daily unload for Discord: the pack lifts out of the week's master shipper, lands in front
of it and opens (tape, flaps, film boxes fan out). Writes shots/release_<id>.gif (looping, ~640 px wide,
<= 8 MB), a still shots/release_<id>.png (final state) and, when ffmpeg is on PATH, shots/release_<id>.mp4.

Usage: tools/release_media.py <release id> [--frames 30] [--az DEG] [--el DEG] [--width 640] [--base URL] [--now ISO]

The page is rendered as at --now (default: one minute after the release drops, 00:01 Los Angeles on its date),
via the drops page's ?now= fake clock, so a scheduled release can be rendered the night before; the fake clock
only works on the preview hosts in drop-clock.js (the default local server is 127.0.0.1).

Frames are headless Chrome screenshots (SwiftShader, via tools/headless.py: one Chrome at a time) of
drops/?release=<id>&t=<0..1>&ui=0 (t scrubs the unload + opening deterministically), rendered at 2x and
downscaled. Also writes shots/release_<id>_frames.jpg, a contact sheet of every third frame for checking.
Without --base the repo is served on a free local port for the duration of the run. Pillow only.
"""
import argparse
import datetime
import urllib.parse
import functools
import http.server
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from headless import screenshot  # noqa: E402
from release import drop_time  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "shots")
SEQUENCE_SECONDS = 4.4    # drops: shipper opens, the pack comes out (first 28 %), forward, opens, film boxes come out
HOLD_START_MS = 600
HOLD_END_MS = 2200
MAX_BYTES = 8 * 1024 * 1024


def serve():
    handler = functools.partial(QuietHandler, directory=ROOT)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{httpd.server_address[1]}/"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def shoot(url, out, size):
    try:
        screenshot(url, out, size, budget=12000)
    except RuntimeError as e:
        sys.exit(str(e))


def contact_sheet(frames, path, every=3, cell=320):
    pick = frames[::every] + ([frames[-1]] if (len(frames) - 1) % every else [])
    h = round(cell * frames[0].height / frames[0].width)
    cols = 4
    sheet = Image.new("RGB", (cols * cell, -(-len(pick) // cols) * h), "white")
    for k, f in enumerate(pick):
        sheet.paste(f.resize((cell, h), Image.LANCZOS), ((k % cols) * cell, (k // cols) * h))
    sheet.save(path, quality=85)


def encode_gif(frames, durations, path, width):
    small = [f.resize((width, round(f.height * width / f.width)), Image.LANCZOS) for f in frames]
    for colors in (256, 192, 128, 96):
        pal = [im.quantize(colors=colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG) for im in small]
        pal[0].save(path, save_all=True, append_images=pal[1:], duration=durations, loop=0, optimize=True, disposal=1)
        if os.path.getsize(path) <= MAX_BYTES:
            return os.path.getsize(path)
    sys.exit(f"{path}: still over 8 MB at {colors} colours; use fewer --frames or a smaller --width")


def encode_mp4(frame_paths, durations, path):
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as lst:
        for p, d in zip(frame_paths, durations):
            lst.write(f"file '{p}'\nduration {d / 1000:.3f}\n")
        lst.write(f"file '{frame_paths[-1]}'\n")  # concat demuxer: the last duration needs a following entry
    try:
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst.name,
                        "-vf", "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        "-crf", "20", "-movflags", "+faststart", path], check=True)
    finally:
        os.unlink(lst.name)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("id")
    ap.add_argument("--frames", type=int, default=30)
    ap.add_argument("--az", type=float, help="camera azimuth (default: the drops page's)")
    ap.add_argument("--el", type=float, help="camera elevation (default: the drops page's)")
    ap.add_argument("--width", type=int, default=640)
    ap.add_argument("--base", help="viewer URL (default: serve the repo on a free local port)")
    ap.add_argument("--now", help="render the site as at this time (ISO 8601; default: 1 minute after the drop)")
    a = ap.parse_args()
    # a SIGTERM (e.g. from `timeout`) unwinds through headless.screenshot()'s cleanup, which kills Chrome
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    if not shutil.which("google-chrome-stable") and not shutil.which("chromium"):
        sys.exit("google-chrome-stable / chromium not found")
    with open(os.path.join(ROOT, "releases.json")) as f:
        rel = next((r for r in json.load(f)["releases"] if r["id"] == a.id), None)
    if not rel:
        sys.exit(f"no release {a.id!r} in releases.json")
    now = a.now or (drop_time(rel["date"]) + datetime.timedelta(minutes=1)).isoformat()

    httpd, base = (None, a.base) if a.base else serve()
    os.makedirs(SHOTS, exist_ok=True)
    size = (a.width * 2, round(a.width * 2 * 10 / 16))
    view = (f"&az={a.az:g}" if a.az is not None else "") + (f"&el={a.el:g}" if a.el is not None else "")
    url = lambda t: f"{base}drops/?release={a.id}&t={t:.4f}{view}&ui=0&now={urllib.parse.quote(now)}"  # noqa: E731
    ts = [i / (a.frames - 1) for i in range(a.frames)]
    with tempfile.TemporaryDirectory() as tmp:
        paths = [os.path.join(tmp, f"f{i:03d}.png") for i in range(a.frames)]
        still = os.path.join(SHOTS, f"release_{a.id}.png")
        jobs = [(url(t), p, size) for t, p in zip(ts, paths)] + [(url(1), still, (1600, 1000))]
        print(f"rendering {len(jobs)} frames, one headless Chrome at a time…", flush=True)
        try:
            for k, job in enumerate(jobs):
                shoot(*job)
                print(f"  {k + 1}/{len(jobs)}", flush=True)
        finally:
            if httpd:
                httpd.shutdown()

        frames = [Image.open(p).convert("RGB") for p in paths]
        step = round(SEQUENCE_SECONDS * 1000 / (a.frames - 1))
        durations = [HOLD_START_MS] + [step] * (a.frames - 2) + [HOLD_END_MS]
        gif = os.path.join(SHOTS, f"release_{a.id}.gif")
        n = encode_gif(frames, durations, gif, a.width)
        print(f"{gif}  {n / 1e6:.2f} MB, {a.frames} frames, {frames[0].width // 2}x{frames[0].height // 2}")
        print(still)
        sheet = os.path.join(SHOTS, f"release_{a.id}_frames.jpg")
        contact_sheet(frames, sheet)
        print(sheet)
        if shutil.which("ffmpeg"):
            mp4 = os.path.join(SHOTS, f"release_{a.id}.mp4")
            encode_mp4(paths, durations, mp4)
            print(f"{mp4}  {os.path.getsize(mp4) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
