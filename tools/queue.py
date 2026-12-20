#!/usr/bin/env python3
"""Build queue.txt: archive items not yet annotated, interleaved by brand
(one item per brand per round, big brands first) so daily batches mix brands.
Items: `film_box_outside` (cartons, and bulk-film tins filed as boxes) and `film_cartridge` (tins, canister caps,
cartridges); items that are neither a carton nor a round top-down item belong in skipped.txt. A line ends in
"[cartridge]" for film_cartridge rows: look at the scan, a round lid is a round item (tools/round_model.py),
anything else goes to skipped.txt (CARTONS: film_cartridge rows that are flat cartons, queued untagged).
Usage: tools/queue.py [--csv archive_database.csv] [--exclude-file FILE]   -> rewrites queue.txt
--exclude-file: also leave out the ids listed in FILE (first word per line), e.g. boxes prepared on another branch."""
import csv, json, os, sys
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
path = sys.argv[sys.argv.index('--csv') + 1] if '--csv' in sys.argv else os.path.join(root, 'archive_database.csv')
ann_dir = os.path.join(root, 'annotations')
done = {f[:-5] for f in os.listdir(ann_dir) if f.endswith('.json')}
used = set()  # later scans of two-scan boxes ("scans") belong to the annotation named after the first
for a in done:
    used.update(s.rsplit('.', 1)[0] for s in json.load(open(os.path.join(ann_dir, a + '.json'))).get('scans', []))
skip_path = os.path.join(root, 'skipped.txt')
skipped = set()
if os.path.exists(skip_path):
    skipped = {l.split()[0] for l in open(skip_path) if l.strip() and not l.startswith('#')}
excluded = set()
if '--exclude-file' in sys.argv:
    excluded = {l.split()[0] for l in open(sys.argv[sys.argv.index('--exclude-file') + 1]) if l.strip() and not l.startswith('#')}
CARTONS = {'00407_000'}  # filed as film_cartridge, but a flat-unfolded carton (GAF Color Slide)
by_brand = {}
for r in csv.DictReader(open(path, encoding='utf-8-sig')):
    if r['item_type'] not in ('film_box_outside', 'film_cartridge'):
        continue
    fid = r['filename'].rsplit('.', 1)[0]
    if fid in done or fid in used or fid in skipped or fid in excluded:
        continue
    tag = '  [cartridge]' if r['item_type'] == 'film_cartridge' and fid not in CARTONS else ''
    by_brand.setdefault(r['brand'].strip(), []).append((int(r['index']), fid, r['brand'].strip(), r['product'].strip() + tag))
brands = sorted(by_brand, key=lambda b: (-len(by_brand[b]), b.lower()))
for b in brands:
    by_brand[b].sort()
out, rnd = [], 0
while any(len(by_brand[b]) > rnd for b in brands):
    out += [by_brand[b][rnd] for b in brands if len(by_brand[b]) > rnd]
    rnd += 1
with open(os.path.join(root, 'queue.txt'), 'w') as f:
    f.write('# id  brand | product   (regenerate: tools/queue.py)\n')
    for _, fid, b, p in out:
        f.write(f'{fid}  {b} | {p}\n')
print(len(out), 'queued,', len(done), 'done,', len(skipped), 'skipped,', len(excluded), 'excluded')
