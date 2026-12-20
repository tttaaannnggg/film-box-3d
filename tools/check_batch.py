#!/usr/bin/env python3
"""Gate for auto-merging a nightly batch PR: tools/check_batch.py <base-ref> <head-ref> [--today YYYY-MM-DD]

Compares two commits with git plumbing only (nothing is checked out, so it is safe to run from a trusted checkout of
main against an untrusted PR head) and passes only if the head merely adds future-dated content:

- head descends from base (a squash merge then lands exactly the tree that was checked);
- only allowed paths change (ALLOWED); nothing is deleted;
- boxes.json: every base entry is identical on head (canonical JSON), except that an undated entry may gain a `drop`;
- every new or newly dated box has a `drop` strictly after today (America/Los_Angeles) and is in exactly one release
  with that date; base releases are unchanged; no release dated today or earlier is added;
- link pages / cards under drops/d/<date>/ and drops/og/<date>.jpg change only for today or a future release, and a
  future page names none of its boxes' brands or products;
- assets new boxes reference exist on head; base assets are untouched; added assets < 60 MB, every file <= 10 MB;
- boxes.json and releases.json parse, ids unique.

Exit 0 = PASS (summary on stdout), 1 = FAIL (one line per violation), 2 = usage / git error. Stdlib only.
"""
import argparse
import datetime as dt
import json
import re
import subprocess
import sys
from zoneinfo import ZoneInfo

TZ = ZoneInfo("America/Los_Angeles")
ALLOWED = ("annotations/", "assets/", "boxes.json", "releases.json", "queue.txt", "skipped.txt", "drops/d/", "drops/og/")
MAX_FILE = 10 * 1024 * 1024
MAX_ASSETS = 60 * 1024 * 1024
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}$")
PAGE_RE = re.compile(r"drops/d/(\d{4}-\d{2}-\d{2})/")
CARD_RE = re.compile(r"drops/og/(\d{4}-\d{2}-\d{2})\.jpg$")


class GitError(Exception):
    pass


class Repo:
    def __init__(self, cwd=None):
        self.cwd = cwd

    def run(self, *args):
        p = subprocess.run(["git", *args], cwd=self.cwd, capture_output=True)
        if p.returncode:
            raise GitError(f"git {' '.join(args)}: {p.stderr.decode(errors='replace').strip()}")
        return p.stdout

    def commit(self, ref):
        return self.run("rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}").decode().strip()

    def is_ancestor(self, a, b):
        return subprocess.run(["git", "merge-base", "--is-ancestor", a, b], cwd=self.cwd).returncode == 0

    def diff(self, base, head):
        """[(status, path)] with renames split into delete + add."""
        out = self.run("diff", "--name-status", "-z", "--no-renames", "--no-ext-diff", base, head).decode().split("\0")
        return [(out[i][0], out[i + 1]) for i in range(0, len(out) - 1, 2)]

    def sizes(self, rev):
        """{path: blob size} for the whole tree."""
        res = {}
        for line in self.run("ls-tree", "-r", "-l", "-z", rev).decode().split("\0"):
            if line:
                meta, path = line.split("\t", 1)
                size = meta.split()[3]
                res[path] = int(size) if size != "-" else 0
        return res

    def blob(self, rev, path):
        return self.run("cat-file", "blob", f"{rev}:{path}")


def canon(x):
    return json.dumps(x, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def parse_list(repo, rev, path, key, label, errors):
    """The `key` list of the JSON file at rev:path as {id: entry}, or None (errors appended)."""
    try:
        data = json.loads(repo.blob(rev, path))
    except GitError:
        errors.append(f"{path} missing on {label}")
        return None
    except ValueError as e:
        errors.append(f"{path} on {label} does not parse: {e}")
        return None
    items = data.get(key) if isinstance(data, dict) else None
    if not isinstance(items, list) or not all(isinstance(x, dict) and isinstance(x.get("id"), str) for x in items):
        errors.append(f"{path} on {label}: expected {{\"{key}\": [{{\"id\": ...}}, ...]}}")
        return None
    res = {}
    for x in items:
        if x["id"] in res:
            errors.append(f"{path} on {label}: duplicate id {x['id']}")
        res[x["id"]] = x
    return res


def asset_refs(entry):
    """Every `assets/...` path a boxes.json entry references (any depth)."""
    if isinstance(entry, dict):
        return {r for v in entry.values() for r in asset_refs(v)}
    if isinstance(entry, list):
        return {r for v in entry for r in asset_refs(v)}
    return {entry} if isinstance(entry, str) and entry.startswith("assets/") else set()


def valid_date(s):
    if not isinstance(s, str) or not DATE_RE.match(s):
        return False
    try:
        dt.date.fromisoformat(s)
    except ValueError:
        return False
    return True


def leaks(html, names):
    """The names (case-insensitive, whole words) that occur in html."""
    low = html.lower()
    return sorted(n for n in names if re.search(r"(?<![0-9a-z])" + re.escape(n.lower()) + r"(?![0-9a-z])", low))


def check(base_ref, head_ref, today, repo=None):
    """(errors, summary lines). today: 'YYYY-MM-DD' in America/Los_Angeles."""
    repo = repo or Repo()
    errors, summary = [], []
    base, head = repo.commit(base_ref), repo.commit(head_ref)
    summary.append(f"base {base[:12]} ({base_ref}), head {head[:12]} ({head_ref}), today {today} (America/Los_Angeles)")
    if not repo.is_ancestor(base, head):
        errors.append(f"head does not contain {base_ref} ({base[:12]}): rebase the branch onto it")

    # paths
    changes = repo.diff(base, head)
    base_sizes, head_sizes = repo.sizes(base), repo.sizes(head)
    added_assets = 0
    page_dates = {}  # date -> changed page paths
    for status, path in changes:
        if not path.startswith(ALLOWED) and path not in ALLOWED:
            errors.append(f"{path}: not a batch path (only {', '.join(ALLOWED)}); a human merges this")
            continue
        if status == "D":
            errors.append(f"{path}: deleted")
            continue
        size = head_sizes.get(path, 0)
        if size > MAX_FILE:
            errors.append(f"{path}: {size / 2**20:.1f} MB > {MAX_FILE // 2**20} MB")
        if path.startswith("assets/"):
            if path in base_sizes:
                errors.append(f"{path}: existing asset modified")
            else:
                added_assets += size
        m = PAGE_RE.match(path) or CARD_RE.match(path)
        if path.startswith("drops/d/") and not PAGE_RE.match(path):
            errors.append(f"{path}: not a dated link page (drops/d/<YYYY-MM-DD>/...)")
        elif m:
            date = m.group(1)
            if not valid_date(date):
                errors.append(f"{path}: invalid date {date}")
            elif date < today:
                errors.append(f"{path}: link page/card of a past drop ({date}) changed")
            elif date > today:
                page_dates.setdefault(date, []).append(path)
    if added_assets >= MAX_ASSETS:
        errors.append(f"added assets total {added_assets / 2**20:.1f} MB >= {MAX_ASSETS // 2**20} MB")
    summary.append(f"{len(changes)} changed paths, all under {', '.join(ALLOWED)}; nothing deleted")
    summary.append(f"added assets {added_assets / 2**20:.1f} MB (< {MAX_ASSETS // 2**20} MB), no file > "
                   f"{MAX_FILE // 2**20} MB, no base asset modified or deleted")

    # boxes.json
    bb = parse_list(repo, base, "boxes.json", "boxes", "base", errors)
    hb = parse_list(repo, head, "boxes.json", "boxes", "head", errors)
    br = parse_list(repo, base, "releases.json", "releases", "base", errors)
    hr = parse_list(repo, head, "releases.json", "releases", "head", errors)
    if None in (bb, hb, br, hr):
        return errors, summary
    added = []
    for bid, old in bb.items():
        new = hb.get(bid)
        if new is None:
            errors.append(f"boxes.json: {bid} removed")
        elif canon(new) != canon(old):
            if "drop" not in old and "drop" in new and canon({k: v for k, v in new.items() if k != "drop"}) == canon(old):
                added.append(bid)
            else:
                diff = sorted(k for k in set(old) | set(new) if canon(old.get(k)) != canon(new.get(k)))
                errors.append(f"boxes.json: existing box {bid} changed ({', '.join(diff)})")
    newly_dated = list(added)
    new_boxes = [bid for bid in hb if bid not in bb]
    added += new_boxes

    # releases.json
    for rid, old in br.items():
        if rid not in hr:
            errors.append(f"releases.json: release {rid} removed")
        elif canon(hr[rid]) != canon(old):
            errors.append(f"releases.json: existing release {rid} changed")
    in_releases = {}
    for rid, rel in hr.items():
        boxes = rel.get("boxes")
        if not isinstance(boxes, list):
            errors.append(f"releases.json: release {rid} has no box list")
            continue
        for bid in boxes:
            in_releases.setdefault(bid, []).append(rel)
    new_rel = [rid for rid in hr if rid not in br]
    for rid in new_rel:
        rel = hr[rid]
        date = rel.get("date")
        if not valid_date(date):
            errors.append(f"releases.json: new release {rid} has no valid date ({date!r})")
            continue
        if date <= today:
            errors.append(f"releases.json: new release {rid} is dated {date}, not after today {today}")
        for bid in rel.get("boxes") or []:
            if bid not in hb:
                errors.append(f"releases.json: release {rid} lists unknown box {bid}")
            elif hb[bid].get("drop") != date:
                errors.append(f"releases.json: release {rid} ({date}) lists {bid} whose drop is {hb[bid].get('drop')}")
    for bid in added:
        drop = hb[bid].get("drop")
        rels = in_releases.get(bid, [])
        if not valid_date(drop):
            errors.append(f"boxes.json: new box {bid} has no valid drop date ({drop!r})")
            continue
        if drop <= today:
            errors.append(f"boxes.json: {bid} drops {drop}, not after today {today}")
        if len(rels) != 1:
            errors.append(f"releases.json: {bid} is in {len(rels)} releases ({', '.join(r['id'] for r in rels)}), "
                          "expected exactly 1")
        elif rels[0].get("date") != drop:
            errors.append(f"releases.json: {bid} drops {drop} but its release {rels[0]['id']} is dated "
                          f"{rels[0].get('date')}")
        for ref in sorted(asset_refs(hb[bid])):
            if ref not in head_sizes:
                errors.append(f"boxes.json: {bid} references missing {ref}")
    dates = sorted({hb[b].get("drop") for b in added if isinstance(hb[b].get("drop"), str)})
    summary.append(f"boxes.json: {len(new_boxes)} new, {len(newly_dated)} newly dated, all {len(bb)} base entries "
                   f"otherwise identical; drops {', '.join(dates) or '-'} (all after today), each in exactly one "
                   f"release of that date; referenced assets present")
    summary.append(f"releases.json: {len(new_rel)} new ({', '.join(sorted(new_rel)) or '-'}), {len(br)} base "
                   f"releases unchanged")

    # link pages / cards of future dates
    by_date = {}
    for rel in hr.values():
        if isinstance(rel.get("date"), str):
            by_date.setdefault(rel["date"], []).extend(rel.get("boxes") or [])
    for date, paths in sorted(page_dates.items()):
        if date not in by_date:
            errors.append(f"{paths[0]}: no release dated {date}")
            continue
        names = {s.strip() for bid in by_date[date] if bid in hb
                 for s in (hb[bid].get("brand"), hb[bid].get("product")) if isinstance(s, str) and s.strip()}
        for path in paths:
            if path.endswith(".html"):
                hit = leaks(repo.blob(head, path).decode(errors="replace"), names)
                if hit:
                    errors.append(f"{path}: sealed page names {', '.join(hit)}")
    summary.append(f"sealed link pages checked for brand/product names: {', '.join(sorted(page_dates)) or '-'}; "
                   f"no past page changed")
    return errors, summary


def la_today():
    return dt.datetime.now(TZ).date().isoformat()


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("base")
    ap.add_argument("head")
    ap.add_argument("--today", help="YYYY-MM-DD (default: today in America/Los_Angeles)")
    a = ap.parse_args(argv)
    today = a.today or la_today()
    if not valid_date(today):
        ap.error(f"--today: invalid date {today}")
    try:
        errors, summary = check(a.base, a.head, today)
    except GitError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2
    if errors:
        print(f"FAIL: {len(errors)} problem(s)")
        for e in errors:
            print(f"- {e}")
        return 1
    print("PASS")
    for s in summary:
        print(f"- {s}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
