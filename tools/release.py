#!/usr/bin/env python3
"""Maintain releases.json (newest first): the nightly release packs shown on the drops page (drops/).

Usage:
  tools/release.py add <id> <box id> [<box id> ...] [--title TITLE] [--date YYYY-MM-DD] [--skin NAME]
  tools/release.py rm <id>
  tools/release.py list
  tools/release.py which <YYYY-MM-DD>      print the pack skin a date gets
  tools/release.py weeks                   print weeks -> shipment -> days -> release ids / skins

`add` creates or replaces the entry <id>. Box ids must exist in boxes.json. The date defaults to <id> when it
is a YYYY-MM-DD date, else today; the title defaults to "Release <date>". The carton skin is --skin, else the
entry's previous skin, else the weekly rotation for the date; it is always written into the entry, so changing
the rotation never repaints past releases.

Weeks (drops/schedule.json, same rules as drops/schedule.js): Monday..Sunday, week 0 = the launch week, which
starts on the launch day. Pack skins rotate weekly through `rotation`; the week's shipment carton alternates
through `shippers` (kraft, white). A day without a release is a sealed pack. Stdlib only.
"""
import argparse
import datetime
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RELEASES = os.path.join(ROOT, "releases.json")
BOXES = os.path.join(ROOT, "boxes.json")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
SKINS = ("kraft", "white", "te", "kodak", "fuji", "ilford", "marathon", "nostromo", "aperture")  # keep in sync with SKINS in drops/release.js
with open(os.path.join(ROOT, "drops", "schedule.json")) as _f:
    SCHEDULE = json.load(_f)
LAUNCH = datetime.date.fromisoformat(SCHEDULE["launch"])
EPOCH = LAUNCH - datetime.timedelta(days=LAUNCH.weekday())  # Monday of week 0


def week_index(date):
    d = datetime.date.fromisoformat(date)
    return (d - datetime.timedelta(days=d.weekday()) - EPOCH).days // 7


def rotation_skin(date):
    """Pack skin for a YYYY-MM-DD date: one rotation step per week since the launch week."""
    rot = SCHEDULE["rotation"]
    return rot[week_index(date) % len(rot)]


def weeks(releases):
    """[(n, iso week id, shipper skin, pack skin, [(date, release or None, skin)])] up to the newest release."""
    by_date = {}
    for r in releases:
        by_date.setdefault(r["date"], r)
    last = max([0] + [week_index(r["date"]) for r in releases])
    out = []
    for n in range(last + 1):
        start = EPOCH + datetime.timedelta(days=7 * n)
        year, wk, _ = start.isocalendar()
        skin = SCHEDULE["rotation"][n % len(SCHEDULE["rotation"])]
        days = []
        for i in range(7):
            d = start + datetime.timedelta(days=i)
            if d < LAUNCH:
                continue
            r = by_date.get(d.isoformat())
            days.append((d.isoformat(), r, (r or {}).get("skin", skin)))
        out.append((n, f"{year}-W{wk:02d}", SCHEDULE["shippers"][n % len(SCHEDULE["shippers"])], skin, days))
    return out


def load():
    if not os.path.exists(RELEASES):
        return []
    with open(RELEASES) as f:
        return json.load(f)["releases"]


def save(releases):
    releases.sort(key=lambda r: r["date"], reverse=True)  # stable: same-day entries keep their order
    tmp = RELEASES + ".tmp"
    with open(tmp, "w") as f:
        f.write('{\n "releases": [\n')
        f.write(",\n".join("  " + json.dumps(r) for r in releases))
        f.write("\n ]\n}\n")
    os.replace(tmp, RELEASES)


def valid_date(s):
    if not DATE.match(s):
        raise argparse.ArgumentTypeError(f"not a YYYY-MM-DD date: {s}")
    datetime.date.fromisoformat(s)
    return s


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    add = sub.add_parser("add", help="create or replace a release")
    add.add_argument("id")
    add.add_argument("boxes", nargs="+")
    add.add_argument("--title")
    add.add_argument("--date", type=valid_date)
    add.add_argument("--skin", choices=SKINS)
    rm = sub.add_parser("rm", help="remove a release")
    rm.add_argument("id")
    sub.add_parser("list", help="print releases")
    which = sub.add_parser("which", help="print the rotation skin for a date")
    which.add_argument("date", type=valid_date)
    sub.add_parser("weeks", help="print weeks, shipments and their days")
    a = ap.parse_args()

    if a.cmd == "which":
        print(rotation_skin(a.date))
        return
    releases = load()
    if a.cmd == "list":
        for r in releases:
            print(f"{r['id']:12} {r['date']}  {len(r['boxes']):3} boxes  {r.get('skin', '-'):9} {r['title']}")
        return
    if a.cmd == "weeks":
        for n, wid, shipper, skin, days in weeks(releases):
            out = sum(1 for _, r, _ in days if r)
            print(f"{wid}  week {n}  shipment {shipper}, {len(days)} packs ({skin}): {out} unloaded, {len(days) - out} sealed")
            for date, r, s in days:
                wd = datetime.date.fromisoformat(date).strftime("%a")
                print(f"  {wd} {date}  " + (f"{r['id']:12} {s:9} {len(r['boxes'])} boxes" if r else f"{'(sealed)':12} {s}"))
        return
    if a.cmd == "rm":
        left = [r for r in releases if r["id"] != a.id]
        if len(left) == len(releases):
            sys.exit(f"no release {a.id!r}")
        save(left)
        print(f"removed {a.id}")
        return

    if not re.match(r"^[A-Za-z0-9._-]+$", a.id):
        sys.exit(f"bad release id {a.id!r} (letters, digits, . _ - only)")
    with open(BOXES) as f:
        known = {b["id"] for b in json.load(f)["boxes"]}
    missing = [b for b in a.boxes if b not in known]
    if missing:
        sys.exit(f"not in boxes.json: {' '.join(missing)}")
    if len(set(a.boxes)) != len(a.boxes):
        sys.exit("duplicate box ids")
    date = a.date or (a.id if DATE.match(a.id) else datetime.date.today().isoformat())
    old = next((r for r in releases if r["id"] == a.id), None)
    entry = {"id": a.id, "title": a.title or (old and old["title"]) or f"Release {date}", "date": date, "boxes": a.boxes}
    entry["skin"] = a.skin or (old and old.get("skin")) or rotation_skin(date)
    releases = [entry if r is old else r for r in releases] if old else [entry] + releases
    save(releases)
    print(f"{'updated' if old else 'added'} {a.id}: {len(a.boxes)} boxes")


if __name__ == "__main__":
    main()
