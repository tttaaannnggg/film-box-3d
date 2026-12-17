#!/usr/bin/env python3
"""Headless Chrome screenshots, ONE Chrome at a time (this machine has little RAM).

Usage: tools/headless.py URL OUT.png [--size 1400,900] [--dpr 1] [--budget 8000] [--log OUT.log]

Every caller (tools/shoot.sh, tools/release_media.py, ad-hoc checks) goes through here: an exclusive lock
file serialises Chrome instances across processes, each run gets its own temporary --user-data-dir (removed
afterwards), and the whole Chrome process group is killed when the screenshot is done or times out, so no
Chrome processes are left behind. SwiftShader WebGL, as before.
"""
import argparse
import fcntl
import os
import shutil
import signal
import subprocess
import sys
import tempfile

# machine-wide: every job that runs headless Chrome on this machine takes the same lock (here TMPDIR is
# ~/.hermes/cache/scratch, i.e. /home/mari/.hermes/cache/scratch/film-box-3d-chrome.lock); FB3D_CHROME_LOCK overrides
LOCK = os.environ.get("FB3D_CHROME_LOCK") or os.path.join(tempfile.gettempdir(), "film-box-3d-chrome.lock")
CHROME = shutil.which("google-chrome-stable") or shutil.which("google-chrome") or shutil.which("chromium")


def screenshot(url, out, size=(1400, 900), budget=8000, log=None, timeout=75, attempts=3, dpr=1):
    """Render `url` into `out`; returns Chrome's stderr text. Raises RuntimeError if no file was written.

    Headless Chrome with a virtual-time budget occasionally never finishes (seen with SwiftShader on heavy pages);
    such a run is killed after `timeout` seconds and retried, up to `attempts` times."""
    if not CHROME:
        raise RuntimeError("google-chrome-stable / chromium not found")
    out = os.path.abspath(out)
    text = ""
    for _ in range(attempts):
        if os.path.exists(out):
            os.unlink(out)
        text = _run(url, out, size, budget, timeout, dpr)
        if os.path.exists(out):
            break
    if log:
        with open(log, "w") as f:
            f.write(text)
    if not os.path.exists(out):
        raise RuntimeError(f"chrome wrote no screenshot for {url} in {attempts} attempts:\n{text[-2000:]}")
    return text


def _run(url, out, size, budget, timeout, dpr=1):
    with open(LOCK, "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        profile = tempfile.mkdtemp(prefix="fb3d-chrome-")
        err = tempfile.TemporaryFile(mode="w+")
        try:
            p = subprocess.Popen(
                [CHROME, "--headless=new", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
                 "--hide-scrollbars", "--no-first-run", "--disable-extensions", "--renderer-process-limit=1",
                 f"--window-size={size[0]},{size[1]}", f"--virtual-time-budget={budget}",
                 *([f"--force-device-scale-factor={dpr}"] if dpr != 1 else []),
                 "--enable-logging=stderr", "--v=0", f"--user-data-dir={profile}", f"--screenshot={out}", url],
                stdout=subprocess.DEVNULL, stderr=err, start_new_session=True)
            try:
                p.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                pass
            finally:
                try:
                    os.killpg(p.pid, signal.SIGKILL)  # helpers (gpu, renderer, crashpad) share the session
                except ProcessLookupError:
                    pass
                p.wait()
        finally:
            shutil.rmtree(profile, ignore_errors=True)
        err.seek(0)
        text = err.read()
        err.close()
    return text


def console_lines(text):
    return [line for line in text.splitlines() if "CONSOLE" in line or ":ERROR:" in line and "gpu" not in line.lower()]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("url")
    ap.add_argument("out")
    ap.add_argument("--size", default="1400,900")
    ap.add_argument("--budget", type=int, default=8000, help="--virtual-time-budget in ms")
    ap.add_argument("--dpr", type=float, default=1, help="device pixel ratio (phone shots: --size 390,844 --dpr 3)")
    ap.add_argument("--log")
    a = ap.parse_args()
    # a SIGTERM (e.g. from `timeout`) unwinds through screenshot()'s finally, which kills Chrome's process group
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    try:
        text = screenshot(a.url, a.out, tuple(int(v) for v in a.size.split(",")), a.budget, a.log, dpr=a.dpr)
    except RuntimeError as e:
        sys.exit(str(e))
    for line in console_lines(text):
        print(line)


if __name__ == "__main__":
    main()
