#!/usr/bin/env python3
"""Build queue.txt: archive items not yet annotated, interleaved by brand
(one box per brand per round, big brands first) so daily batches mix brands.
Usage: tools/queue.py [--csv archive_database.csv] [--exclude-file FILE]   -> rewrites queue.txt
--exclude-file: also leave out the ids listed in FILE (first word per line), e.g. boxes prepared on another branch."""
import csv, os, sys
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
path = sys.argv[sys.argv.index('--csv') + 1] if '--csv' in sys.argv else os.path.join(root, 'archive_database.csv')
done = {f[:-5] for f in os.listdir(os.path.join(root, 'annotations')) if f.endswith('.json')}
skip_path = os.path.join(root, 'skipped.txt')
skipped = set()
if os.path.exists(skip_path):
    skipped = {l.split()[0] for l in open(skip_path) if l.strip() and not l.startswith('#')}
excluded = set()
if '--exclude-file' in sys.argv:
    excluded = {l.split()[0] for l in open(sys.argv[sys.argv.index('--exclude-file') + 1]) if l.strip() and not l.startswith('#')}
by_brand = {}
for r in csv.DictReader(open(path, encoding='utf-8-sig')):
    if r['item_type'] != 'film_box_outside':
        continue
    fid = r['filename'].rsplit('.', 1)[0]
    if fid in done or fid in skipped or fid in excluded:
        continue
    by_brand.setdefault(r['brand'].strip(), []).append((int(r['index']), fid, r['brand'].strip(), r['product'].strip()))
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
