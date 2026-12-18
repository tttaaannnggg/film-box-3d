# Film box 3D viewer

Renders flat-unfolded film box scans from [dekuNukem/Film-Packaging](https://github.com/dekuNukem/Film-Packaging)
as foldable 3D boxes in the browser (three.js, no build step). Each panel of the dieline is a textured plane
hung on a hinge pivot; folding = rotating pivots. A slider / Play button animates flat dieline ⇄ closed box
(strip wrap + glue flap, then dust flaps, tuck flaps, end caps).

Boxes: the first 20 `film_box_outside` items of the archive (indices 0–20; there is no index 3) plus Konica
Infrared 750nm (`00036_000`), and the daily batches since. Besides folded cartons there is a second model type,
**round** (`"model": "round"`): bulk-film tins and 35 mm canister caps photographed top-down as a circle (see
[Round items](#round-items-tins-and-canister-caps)).

## Layout

| Path | What |
| --- | --- |
| `annotations/<id>.json` | panel tree per box (scan px), see below |
| `tools/prep.py` | scan → `assets/<id>.webp` (RGBA, background removed, 2560 px), `assets/<id>_md.webp` (1024 px), `assets/<id>_thumb.webp`, `assets/<id>_in.webp` + `_in_md.webp` (inside print, if registered), `boxes.json`; round items via `tools/round_model.py` |
| `tools/round_model.py` | round items: finds the lid outline (ellipse) → draft `annotations/<id>.json` + check image `shots/round_<id>.jpg`; prep's rectified lid texture and boxes.json entry |
| `tools/inside.py` | registers the archive's `film_box_inside` scan to the outside scan → `"inside"` in the annotation + check overlay `shots/inside_<id>.jpg` |
| `tools/detect.py` | proposes a draft panel tree from the scan (deskew, strip + fold lines, caps/flaps) |
| `tools/overlay.py` | draws an annotation on its scan → `shots/overlay_<id>.jpg` (round items: lid outline, rim ring, print up direction) |
| `tools/shoot.sh` | headless Chrome screenshot of `?box=<id>&fold=<0..1>&az=<deg>[&el=<deg>]&preview=1` into `shots/` (args: `id fold [az] [el]`; `el` may be negative; `preview=1` so boxes not scheduled yet render too) |
| `tools/headless.py` | the one way tools run headless Chrome: a lock file allows ONE instance at a time (little RAM), temp profile removed, process group killed afterwards; `--size 390,844 --dpr 3` for phone shots |
| `releases.json`, `tools/release.py` | releases, dropped and scheduled (newest first); `release.py schedule <box ids...>` (5 per day after the latest), `schedule --list`, `unschedule <date>`, `add <id> <box ids...> [--title T] [--date D]`, `rm <id>`, `list`, `weeks` |
| `tools/release_media.py` | a release's preview still `shots/release_<id>.png` (1200×630, as at 00:01 LA on its drop date); `--og` writes the committed link page `drops/d/<date>/` + card `drops/og/<date>.jpg` (sealed until the drop, by the real clock); `--sheet` a QA frame sheet; `--timeline` the drops page card |
| `tools/sheet.py` | labelled contact sheet of images (e.g. `shots/sheet_closed.jpg`) |
| `tools/dieline.py` | shared: annotation loading/validation, scan loading + deskew, background mask, inside-scan transform |
| `tools/check_batch.py`, `.github/workflows/batch-automerge.yml` | the auto-merge gate for nightly batch PRs and the daily workflow that runs it (see [Nightly batches & auto-merge](#nightly-batches--auto-merge)); tests in `tests/` |
| `boxes.json` | generated geometry + metadata consumed by the viewer; `drop` = the date of the release a box belongs to |
| `index.html`, `app.js`, `archive-view.js` | archive viewer (one film box at a time: its one view, picker, die, fold slider); `vendor/` holds three.js r180 + OrbitControls (MIT) |
| `viewer.js` | shared by both pages: renderer/scene/orbit with the underneath lift, render on demand, framing, the film item models with lazy textures (wireframe shimmer while loading; `FilmModel` → `BoxModel` foldable carton, `RoundModel` tin / canister, `makeModel(info)` picks one), `?debug` overlay |
| `drop-clock.js` | shared by both pages: drop times (00:00 America/Los_Angeles), the local-only `?now=` fake clock and `?preview=` |
| `router.js` | shared by both pages: views (screen states) and the router (URL <-> view, history, transitions) |
| `label.js`, `label-style.js` | shared by both pages: the labeller, floating labels for any item (anchored in 3D, leader line to a dot on it, placed clear of the screen edges, the item and the controls); the one label look, also used by the week labels printed on the drops lane |
| `drops/` | drops page: `drops.js` (router + per-frame loop), `views/` (timeline, shipment, pack, box), `scene.js` (tweens, posing, loaders, residency), `ui.js` (controls, input), `world.js` (timeline, shipments, packs), `release.js` (procedural cartons, skins), `path.js` (collision-free paths + staggering), `collide.js` (`?debug=collide` check), `schedule.js` + `schedule.json` (weeks) |
| `docs/architecture.md` | how the pages are put together: views, router, items, labeller, loaders, animation paths; adding a view or an item kind |
| `archive_database.csv` | archive metadata (brand, product, format, ISO, expiry, contributor) |

`assets/` holds the processed box textures the viewer loads (committed so GitHub Pages can serve them); `shots/` is gitignored. See the disclaimer below.

## Run

```sh
export FP_SCANS=/path/to/Film-Packaging/film_packaging/archive    # or pass --scans DIR to each tool
python3 tools/inside.py                                           # boxes with an inside scan: fit + overlay (once)
python3 tools/prep.py                                             # all boxes (or: prep.py <id> ...)
python3 -m http.server 8799 --bind 127.0.0.1                      # any static server, any subpath
# http://127.0.0.1:8799/?box=00036_000&fold=1&az=35   (fold 0 = flat, 1 = closed; az/el in degrees)
tools/shoot.sh 00036_000 1 -145                                   # optional headless screenshot
```

Nothing is fetched before it is needed. The selected box shows up at once as a wireframe of its panels (right
shape and fold state) with a shimmer band sweeping across it; its 1024 px texture (`_md`) fleshes the faces out
along the same sweep, then the full 2560 px texture crossfades in. The inside print is fetched only once the box
is unfolded, or straight away for boxes with a hang tab (its inside face shows when closed); boxes without one get
a plain card colour inside. Failed or stalled texture loads (20 s) are retried with backoff, alternating sizes,
so a box never stays a wireframe. The picker is paginated (48 cards at a time as you scroll) and a thumbnail is
requested only when its card scrolls into view. With `prefers-reduced-motion` the wireframe is static and the
faces simply fade in. The URL tracks
`box`, `fold`, `az`, `el`, so any view can be shared. Without `?box=` the page opens on a random dropped box (not
the one shown last time) and writes it into the URL, so a reload keeps it; the die next to the picker loads another
random one (never the same twice in a row). On narrow screens the controls move to a bottom
sheet and the box is framed above it. The camera orbits all the way underneath: below ~5° elevation the model
floats up off the ground (its shadow fades) so you can look at its bottom; `el` may be negative (`el=-60`
starts lifted). The scene renders on demand, only when something changes (or a box is loading). The camera's
near/far planes follow the orbit distance, panels that are covered when a box is closed (dust, tuck and glue
flaps) aren't drawn, and the layer spacing grows with the box, so folded layers don't z-fight (phones included);
the shadow frustum is fitted to what is on stage and texel-snapped, so shadows stay sharp and still in motion.
A small floating label (brand product / format · ISO · expiry) points at the box when it is loaded or picked; it
fades out after a few seconds of orbiting and comes back on a tap.

`?debug=1` (both pages) shows draw calls, triangles, GPU geometries/textures (`renderer.info.memory`), bytes
fetched and the JS heap; `?debug=slow` delays every film-box texture by 1.5 s (preview hosts only) to look at
the loading state.

## Drops

Boxes are scheduled ahead of time: `tools/release.py schedule <ids>` puts them in releases on the next free days
(5 per day, skin from the weekly rotation) and writes each box's `drop` date into `boxes.json` (prep keeps it).
A release **drops at 00:00 America/Los_Angeles on its date**, whatever the viewer's time zone. Until then the
archive doesn't list its boxes (`?box=<id>` acts like an unknown id; no thumbnail or texture is requested) and
the drops page shows it as a sealed pack with only its date and skin (label "CONTENTS SEALED"; no names, item
count or lot derived from its contents). The drops page re-checks every minute and reloads into the same
place when something drops. The data is in the public repo; only the pages hide it. For checking, `?now=<ISO
8601>` sets a running fake clock on both pages, honoured only on 127.0.0.1, localhost and the tailnet preview
100.122.218.15 (`PREVIEW_HOSTS` in `drop-clock.js`).

Items that are in no release yet (boxes.json entries without `drop`) are hidden on the real site. On the preview
hosts only, `?preview=1` shows them anyway: the archive lists them (`?box=<id>&preview=1`), and the drops page
adds one extra released pack, release id `preview`, on the day after the last scheduled release, holding all of
them (`drops/?release=preview&preview=1`); `?preview=<id>,<id>,...` makes that pack of exactly those items (any
items, e.g. a tin next to some cartons). Both pages keep `preview` in the URL while you browse.

`drops/` shows the releases. Every week is a **shipment**: one plain master shipper (brown kraft in
even weeks counted from the launch week, white in odd weeks) holding a **pack** per day of the week (the launch
week starts on the launch day), all packed snugly inside it: released days' packs show slit tape, days not
dropped yet are sealed packs. All shipments up to the last scheduled week stand closed along a timeline lane;
it opens on the current week. Everything is derived from `releases.json` dates and `drops/schedule.json`
(launch date, pack-skin rotation, shipper colours); `drops/schedule.js` and `tools/release.py` implement the
same rules.

Two modes, repeated at every level: **browse** a row (←/→, the ‹ › buttons, scroll, swipe) and **inspect** the
focused item (click/tap it, Enter). Inspecting a container comes forward and opens it, and its contents come
out one by one and settle spaced out in a row in front of it — the row you browse next: shipments along the
timeline → a shipment's packs → a pack's film boxes → a film box (brought out of its row, with a fold slider,
credit and "open in archive" `../?box=<id>`). Back (Esc, ↑, browser back) reverses it exactly: contents go back
into their slots, flaps close. You can orbit/zoom at every level, also from underneath. Sealed packs can be
inspected but don't open. Tapping the opened pack's carton (or its label) packs it up: the film boxes go back in
and it returns to the shipment, exactly like Back; the same for the opened shipper (back to the timeline). Film
boxes and packs in front of them win the tap; on desktop the pointer shows what can be tapped, and hovering an
open container labels it (`TE PACK · CLOSE`).
An opened pack's film boxes are arranged by size so that every one stays in sight and easy to tap (`rowLayout` in
`drops/release.js`): by standing height, the tallest in the back row and the smallest in front (rows of at most 7);
within a row the tallest stand in the middle with the others outwards, and shorter boxes stand a little further
forward. Browsing (←/→, swipe) follows that arrangement: the back row left to right, then the next row forward.
Every box of every scheduled pack is tappable when opened on a 390×844 phone (the smallest tap area: about 20×20 px
in the 21-box launch display, none hidden; release order left some launch boxes fully behind others).
Nothing passes through anything while it moves (`drops/path.js`): packs and film boxes leave their container
straight up until they clear its walls and open flaps (real bounding boxes + a margin), travel above everything,
and come straight down onto their spot, which sits clear of the open front flap; their starts are staggered so
that no two swept volumes meet (planned once per shipment / release), and going back in plays the same paths in
reverse (last out, first in). A pack brought forward first slides straight out of its row; siblings glide away
from it (packs still in the shipper ride along with it). An inspected film box comes straight forward into a lane
in front of the display once the boxes in front of it have slid aside, and goes back refolded first; browsing
at that level slides the boxes along the lane. With `prefers-reduced-motion` things move into place at once.
A floating label points at the focused item once the camera has settled on it, in the look of the week labels
printed on the lane (plain text, no panel or halo: bold title, small uppercase subtitle, thin grey rule): shipment
`2026-W51` / `15–20 DEC · 6 PACKS`; pack `2026-12-16` / `TE PACK · 5 BOXES` (sealed: `SEALED`, nothing about its
contents); film box `KODAK GOLD 200` / `35MM · ISO 200 · EXP 2013-10` (the archive's label too). It stays legible
by where it sits: over empty background, clear of the item, the other things on stage and the controls (above,
lifted above what stands behind, below or beside; else the clear spot nearest the item). A leader line runs from
its underline to a dot on the item; it hides as soon as anything moves or the selection changes, follows the item
while you orbit, and a tap on it does what tapping the item does.
The focused level gets the whole stage: when you inspect, the other weeks / the shipper and sibling packs /
sibling film boxes glide out of frame and stop rendering (no draw calls, shadows or picking) until you step back.
Loading follows the stage: the timeline and shipments fetch no film-box assets (cartons are procedural); a pack
fetches its film boxes' `_md` textures when it is opened (wireframes until they arrive); an inspected box gets its
full texture, the inside print only once it is unfolded, and the next box's full texture is prefetched when the
browser is idle; put back, it returns to `_md`. Film boxes off stage for 20 s give their textures back (and the
longest-hidden go first beyond 12 loaded boxes); they reload, wireframe first, when they come back on stage.
Cartons off stage for 20 s free their GPU copies, and a pack that was brought forward goes back to the low
carton resolution. Carton faces that carry nothing pack-specific (inside faces, plain and skin-only prints,
edges, tape) are one shared texture per skin and size.

URLs: `drops/` (timeline; `?at=<week>`), `drops/?week=2026-W51[&day=<date>]` (shipment, focused pack),
`drops/?release=<id>` (pack; a deep link plays its unload from the shipper, or starts opened with
`prefers-reduced-motion`), `drops/?release=<id>&box=<box id>`, `drops/?week=<week>&sealed=<date>`; `t=<0..1>`
scrubs a pack's unload + opening deterministically (media frames), `az`/`el` set the camera, `ui=0` hides the
controls, `debug=1` exposes draw calls and visible meshes per frame as `globalThis.__drops`; `debug=collide`
(preview hosts only) samples every animation the page starts (the page jumps to its end) and logs any two film
boxes / carton slabs (walls, floor, flaps) whose oriented bounding boxes meet, with ids and time
(`globalThis.__collide`; `drops/collide.js`). Relative URLs only, so it works under any subpath.

Sharing a drop: the drop is experienced in the browser, so messages link `drops/d/<date>/`, a small static page
with Open Graph / Twitter card meta (title, description, a 1200×630 card) that redirects to
`drops/?release=<id>`. `tools/release_media.py <date> --og` writes it; until the date has dropped (real clock) the
card is the sealed pack and the text only names the date, so the page can be pushed ahead; re-run after the
drop for the opened pack and its film boxes. `drops/index.html` carries the page's own card (`drops/og/drops.jpg`,
closed shippers only).

### Carton skins and the weekly rotation

Skins (`SKINS` in `drops/release.js`): `kraft` (brown kraft), `white` (white-lined, black print, clear tape),
`te` (warm grey, black + signal orange), `kodak` (yellow, red + black), `fuji` (green, white print), `ilford`
(matte black, white print, silver tape), plus fictional-world styles (evoked, no real marks): `marathon` (bone
white, acid yellow-green blocks, registration crosses, hazard bars, tag label with the item count), `nostromo`
(dirty pale olive, stencil, hazard chevrons, grime, green micro-text), `aperture` (glossy white, thin lines,
made-up test pictograms, orange + blue). The shipping label stays white.

Pack skins rotate weekly through `rotation` in `drops/schedule.json` (te, marathon, kodak, aperture, fuji,
nostromo, ilford; kraft and white are the shipper colours). `release.py add` writes the skin into the entry
(`--skin` overrides, any skin; re-adding keeps it), so a later change to the rotation never repaints past
releases.

```sh
python3 tools/release.py schedule 00021_000 00022_000 00093_000 00029_000 00163_000   # next free day, its skin
python3 tools/release.py schedule --list            # calendar: date, skin, dropped/scheduled, boxes; days ahead
python3 tools/release.py --now 2026-12-16T00:01-08:00 weeks   # weeks -> shipment -> days, as at that time
python3 tools/release.py which 2026-12-21           # marathon
python3 tools/release_media.py 2026-12-16 --og      # link page + card (sealed until it drops) + shots/ still; ~1 min
```

## Nightly batches & auto-merge

The nightly job (3am PT) prepares boxes on a branch `batch-YYYY-MM-DD`, schedules them into future drops and opens
a PR to `main`. `.github/workflows/batch-automerge.yml` runs once a day at 20:00 PT (cron `0 4 * * *` in UTC, so
21:00 PT during daylight saving time; also runnable by hand: Actions → Batch auto-merge → Run workflow). It takes the
open, non-draft `batch-*` PRs from this repo by the repo owner without the label `hold`, oldest first, and runs the gate
`tools/check_batch.py origin/main <head sha>` from main's copy (a PR's own tree is never executed). The gate passes
only if the PR merely adds future content:

- the branch contains current `main` (else: rebase), and only `annotations/`, `assets/`, `boxes.json`,
  `releases.json`, `queue.txt`, `skipped.txt`, `drops/d/`, `drops/og/` change, nothing is deleted. Any other file
  (code, HTML outside `drops/d/`, `tools/`, this README, workflows) means a human merges;
- every existing `boxes.json` entry is unchanged, except that an undated one may gain a `drop`; every new or newly
  dated box drops strictly after today (America/Los_Angeles) and is in exactly one release of that date; existing
  releases are unchanged and no release dated today or earlier is added;
- link pages and cards change only for today's drop and future drops, and a future (sealed) page names none of its
  boxes' brands or products;
- every asset a new box references exists, no existing asset is modified or deleted, added assets total < 60 MB and
  no file is over 10 MB; both JSON files parse with unique ids.

Passing and mergeable: squash-merged (`--match-head-commit`, branch deleted), a comment with the gate's summary, then a
Pages build is requested. Failing (or not mergeable): one comment with the failures (not repeated while the PR head and
`main` stay the same) and the label `needs-review`; merge it by hand after looking (`gh pr merge <n> --squash
--delete-branch`) or fix the branch and the next run checks it again. To keep a batch out, add the label `hold`
(`gh pr edit <n> --add-label hold`); remove it to let the next run take it. The workflow creates both labels if
missing.

Run the gate locally (stdlib only; `--today` replays a past check) and its tests:

```sh
git fetch origin && python3 tools/check_batch.py origin/main origin/batch-2026-12-18
python3 tools/check_batch.py 7ce7d78^ 7ce7d78 --today 2026-12-16     # PR #5 as checked on its day: PASS
python3 -m unittest discover -s tests
```

## Annotation format (`annotations/<id>.json`)

```json
{
  "id": "00002_000", "file": "00002_000.jpg",
  "rotate": -0.15,  "roll": 0,
  "panels": [
    {"id": "C", "rect": [1200, 2244, 2990, 3330], "role": "wall"},
    {"id": "B", "rect": [1200, 1100, 2990, 2244], "role": "wall", "parent": "C", "hinge": "top"},
    {"id": "endL", "rect": [80, 2244, 1200, 3330], "role": "cap", "parent": "C", "hinge": "left"},
    {"id": "B_dustL", "rect": [300, 1100, 1200, 2244], "role": "dust", "parent": "B", "hinge": "left", "layer": 2}
  ]
}
```

- `rotate` (optional): deskew in degrees, counter-clockwise, applied to the scan before anything else; all
  coordinates are in the deskewed frame. `roll` (optional): turns the closed box about the root panel's normal
  (degrees CCW) so the front print reads upright.
- Panels form a tree. The first panel is the root (the box front, a wall). Every other panel names its
  `parent` (listed earlier) and the parent edge it folds around: `hinge` = `top|bottom|left|right`.
- `rect` = `[x0,y0,x1,y1]` in full-res scan pixels. A child's span along its hinge is always taken from the
  parent, so only its extent away from the hinge matters. Optional `poly` = `[[x,y],...]` restricts the panel
  to a polygon (rect defaults to its bounding box) for non-rectangular cuts.
- `role`: `wall` (tube strip), `cap` (end closure), `dust` (dust flap), `tuck` (tuck flap, usually on a cap's
  free edge), `glue` (glue flap; folds inside the neighbouring wall), `hanger` (hang tab, stays flat).
  The role sets fold timing and defaults.
- `fold` (deg, default 90; hanger 0): positive folds towards the unprinted side.
- `layer` (default dust 2, tuck/glue 1, else 0): the hinge slides `layer × 0.004` inwards when folded, so flaps
  stack inside caps/walls without z-fighting; deeper layers fold earlier (dust).
- Snapping: walls alternate between snap groups `w0`/`w1` along the strip and caps join the group opposite
  their wall, so opposite walls get equal size and caps equal the tube depth. Override with `"snap": "name"`
  or `"snap": false`.
- `hull` (default true except walls/hangers): replace the panel's mask with its convex hull (repairs white
  card that the background removal ate into). Set false for concave cuts (notches, hanger holes).
- `mask` (default true): false makes the panel's rect/`poly` fully opaque, skipping background removal and hull —
  for white card on the white scanner bed where the flood fill eats whole panels (use a tight `poly` for flaps).
- `stage` (`[t0,t1]`) overrides fold timing.
- `detached: true`: the panel is a separate piece scanned elsewhere on the sheet (e.g. the glued-on back of a
  multi-pack): its own `rect` is kept instead of taking the parent's span, then it hangs on `hinge` like any child.
  Place it so its print reads the way it would if it were cut in one piece with the parent (same span length).

### Inside scan (`"inside"`)

Many archive items also have a `film_box_inside` scan (`<index>_001.jpg`) of the unprinted side, with printed
instructions, hang-tab backs etc. It is a mirror image of the outside scan at another scale/offset/angle.
`tools/inside.py <id>` finds it in the CSV, fits the transform and writes it into the annotation (one line):

```json
"inside": {"file": "00008_001.jpg", "mirror": "x", "scale": 1.51365, "angle": 1.537, "offset": [10652.5, 389.0], "iou": 0.859}
```

- Transform from outside px (deskewed frame) to inside-scan px: `q = scale · R(angle) · F(mirror) · p + offset`,
  `F` flips x (`"x"`) or y (`"y"`); `angle` in degrees, counter-clockwise on screen.
- Auto fit: card masks of both scans (outside: prep's texture alpha; inside: background removal), area/centroid
  start for each right-angle turn, then a pattern search over scale/angle/offset maximising mask IoU at low resolution.
  `iou` is the final mask IoU (0.92–0.98 on most of the first 12). It is a lower bound on fit quality: inside scans of white
  card on a white bed get ragged masks, so always check `shots/inside_<id>.jpg` (top: inside card edge in magenta
  over the outside scan; bottom: the warped inside scan under the panel outlines — fold lines must line up).
- Manual override when the auto fit is off: `"inside": {"file": ..., "mirror": "x", "points": [[ox, oy, ix, iy], ...]}`
  (≥ 3 correspondences: outside px in the deskewed frame, inside-scan px; die-cut notch tips at fold lines work
  well). `tools/inside.py <id>` then fits a least-squares similarity, prints the worst residual, and stores the
  result next to the points (re-running refits from the points).
- `"inside": false` disables it (prep removes a stale `assets/<id>_in.webp`; the viewer falls back to plain card).
- `tools/inside.py --overlay-only <id>` redraws the overlay from the stored transform.
- Multi-scan boxes (below): `"inside": {"files": [{"file": ..., ...}, {"file": ..., ...}]}`, one entry per outside scan
  with its own transform (or `points`) in that outside scan's own deskewed frame. Defaults to the item's
  `film_box_inside` rows in CSV order; overlays go to `shots/inside_<id>_<n>.jpg`. Each inside scan is kept to its
  outside scan's part of the atlas; outside-card parts an inside scan doesn't cover get its median card colour.

### Two-scan boxes (`"scans"`)

Big cartons (Polaroid instant film) are often scanned in two halves, e.g. front half in `00156_000.jpg`, back half in
`00156_001.jpg`. One annotation (named after the first scan) covers both:

```json
{
  "id": "00156_000", "scans": ["00156_000.jpg", "00156_001.jpg"], "rotate": [-0.15, 180],
  "panels": [
    {"id": "F", "rect": [565, 1177, 3595, 4955], "role": "wall"},
    {"id": "B", "scan": 1, "rect": [637, 0, 3719, 559], "role": "wall", "parent": "F", "hinge": "bottom", "detached": true},
    {"id": "K", "scan": 1, "rect": [637, 559, 3719, 4465], "role": "wall", "parent": "B", "hinge": "bottom"}
  ]
}
```

- `scans` replaces `file`; `rotate` may be a list (one deskew per scan; 180 turns a half scanned upside down so the
  strip continues the same way as in the first scan).
- `scale` (optional, one factor per scan, default 1): resizes a scan after its `rotate`, for halves the archive stored
  at different resolutions (e.g. both resized to 5000 px tall); its `rect`/`poly` are then in the resized pixels.
- `scan` (default 0): which scan the panel's `rect`/`poly` refer to, in that scan's own pixels after its `rotate`.
- A panel on another scan than its parent must be `detached` (its span can't come from the other scan); panels
  hanging off a parent on the same scan behave as usual.
- prep background-masks each scan on its own, packs them into one atlas (side by side or stacked, whichever has
  less area, 64 px apart) and writes the usual `assets/<id>.webp` / `_thumb` / `_in` and boxes.json entry (plus
  `"scans"`), so the viewer needs nothing new. Each scan keeps single-scan resolution (2560 px on its long side),
  with the atlas capped at 4096 px.
- overlay.py draws the atlas with every panel; inside.py fits one inside scan per outside scan (see above);
  detect.py stays single-scan (run it on each scan for a starting grid, then merge by hand).
- If both halves are cut at the shared fold (a few px of a wall missing), keep it: wall snapping evens out the sizes.

## Round items: tins and canister caps

Bulk-film tins (lid photographed) and 35 mm canister caps are scanned top-down as a circle. They are a second model
type, `"model": "round"`: a cylinder standing lid up, the lid's top and rolled rim textured with the rectified lid
photo; walls, bottom and inside aren't in the scan and are synthesised (tins: brushed metal, lid wall in the rim's
colour when the rim is coloured; caps: a black or translucent grey canister with the cap on top). Opening (the
fold slider, labelled "Lid") lifts the lid off, carries it across and sets it down top-up beside the base; inside
a tin lies a dark wound film roll on its core, inside a canister a film cassette with its spool end. On the drops
page they are packed, carried and displayed upright (their bounding box for packing, paths and `?debug=collide`).

```json
{
  "id": "00374_000", "file": "00374_000.jpg", "model": "round", "kind": "tin",
  "ellipse": {"cx": 1282.9, "cy": 1291.4, "a": 1035.3, "b": 1027.3, "angle": 114.5},
  "roll": 0, "diameter_mm": 43.7, "height_mm": 40.0, "lid_mm": 9.0, "rim": 0.05, "contents": "roll"
}
```

- `kind`: `tin` | `cap`. `ellipse` = the lid's outline in scan px (centre, semi-axes `a` ≥ `b`, `angle` of `a` in
  degrees, image axes); or `"circle": {"cx", "cy", "r"}`. prep maps the ellipse onto a circle (slight perspective
  taken out) → `assets/<id>.webp` (2048 px square, transparent outside the lid), `_md` (1024 px), `_thumb`.
- `roll`: turns the print (degrees CCW) so it reads upright with the item's front towards the viewer.
- `diameter_mm` (the lid), `height_mm` (closed, overall), `lid_mm` (lid depth), `rim` (the rolled rim's width as a
  fraction of the lid radius; it and the ring next to it give the lid wall's colour). round_model.py proposes them:
  caps 32.5 × 51 mm (lid 8); a tin for one cassette 38 × 55 mm (lid 12); bulk tins from the CSV's
  quantity/unit/notes (100 ft → ~97 mm, longer rolls bigger, ≥ 50 mm; height = film width + 5 mm; lid 9). On
  flatbed scans with a believable DPI the measured diameter wins when it is within −20/+25 % of that.
- `contents` (`roll` | `cassette`, default by kind/subtype) and `body` (`metal` | `black` | `translucent`, default:
  tins metal, caps black when the cap's rim is dark) are optional overrides.
- Scale: 31.75 mm per world unit (1000 px of an 800 dpi scan), the same as the carton models.
- boxes.json: `"model": "round"`, `kind`, `subtype` (the CSV's item_subtype; "Bulk Roll" makes the label
  `35MM BULK · …`) and `round` (world units: `d`, `base_d`, `h`, `lid_h`, `rim`, `contents`, `body`, `lid_wall`)
  instead of `panels`/`dims`.

## Adding a box

1. Find the `film_box_outside` scan in the archive CSV (`filename` column).
2. `tools/detect.py --write <id>` → draft `annotations/<id>.json` (+ `shots/draft_<id>.jpg`). On the 19 boxes
   added so far it got the strip orientation right on 13 and the wall-to-wall fold lines within ~50 px on most
   of those, but the strip's side folds (wall ↔ caps/flaps), root, roles and missing flaps needed hand fixes
   on every box. Treat it as a starting grid, not an answer.
3. `tools/overlay.py <id>` and look at `shots/overlay_<id>.jpg` (`--mask` tints what will be cut away).
4. If the item has an inside scan: `tools/inside.py <id>` and look at `shots/inside_<id>.jpg`; fix with `points`
   or set `"inside": false` (see above).
5. `tools/prep.py <id>`, then `tools/shoot.sh <id> 1 35` and `tools/shoot.sh <id> 1 -145`.

Round item (a tin or canister cap photographed top-down, see above; `queue.py` lists `film_cartridge` rows with
`[cartridge]`, and bulk-film tins are also filed as `film_box_outside`, e.g. 00171, 00175, 00179, 00183, 00185, 00531,
00532, 00581):

1. `tools/round_model.py --write <id>` (`--kind cap` for a canister cap; it guesses from the CSV) → draft
   `annotations/<id>.json` + `shots/round_<id>.jpg`. Check the green ellipse hugs the lid's outer edge all round
   (rays that met a shadow or the scan border are dropped by the fit; its rms is printed); set `roll` if the print
   isn't upright; check the proposed size against the CSV (quantity/unit/notes) and fix by hand if needed.
2. `tools/prep.py <id>`, then `tools/shoot.sh <id> 1 35`, `tools/shoot.sh <id> 1 35 -60` (underside) and
   `tools/shoot.sh <id> 0 30 45` (open); look for a lid print that reads upright and fills the top to its rim.
3. Not round and not a carton (cartridges, foil wraps, side photos of a cassette, flat labels): skipped.txt.
   A `film_cartridge` row that is really a flat carton goes in `CARTONS` in queue.py (queued untagged).

## Credits / disclaimer

Scans, metadata and the box designs come from the [Film-Packaging archive](https://github.com/dekuNukem/Film-Packaging)
by dekuNukem and contributors. The archive's MIT license covers its code only; the packaging artwork belongs to
the respective manufacturers and trademark holders. The textures in `assets/` are cut-outs of those public scans,
provided for reference and educational purposes, the same terms the archive uses. Use at your own risk. Each box in
the viewer links to its source scan and credits its contributor. Rights holders who want an item removed can open an
issue.

The MIT license in this repo covers the code only (not the images in `assets/`).