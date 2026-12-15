# Film box 3D viewer

Renders flat-unfolded film box scans from [dekuNukem/Film-Packaging](https://github.com/dekuNukem/Film-Packaging)
as foldable 3D boxes in the browser (three.js, no build step). Each panel of the dieline is a textured plane
hung on a hinge pivot; folding = rotating pivots. A slider / Play button animates flat dieline ⇄ closed box
(strip wrap + glue flap, then dust flaps, tuck flaps, end caps).

Boxes: the first 20 `film_box_outside` items of the archive (indices 0–20; there is no index 3) plus Konica
Infrared 750nm (`00036_000`).

## Layout

| Path | What |
| --- | --- |
| `annotations/<id>.json` | panel tree per box (scan px), see below |
| `tools/prep.py` | scan → `assets/<id>.webp` (RGBA, background removed), `assets/<id>_thumb.webp`, `boxes.json` |
| `tools/detect.py` | proposes a draft panel tree from the scan (deskew, strip + fold lines, caps/flaps) |
| `tools/overlay.py` | draws an annotation on its scan → `shots/overlay_<id>.jpg` |
| `tools/shoot.sh` | headless Chrome screenshot of `?box=<id>&fold=<0..1>&az=<deg>` into `shots/` |
| `tools/sheet.py` | labelled contact sheet of images (e.g. `shots/sheet_closed.jpg`) |
| `tools/dieline.py` | shared: annotation loading/validation, scan loading + deskew, background mask |
| `boxes.json` | generated geometry + metadata consumed by the viewer |
| `index.html`, `app.js` | viewer; `vendor/` holds three.js r180 + OrbitControls (MIT) |
| `archive_database.csv` | archive metadata (brand, product, format, ISO, expiry, contributor) |

`assets/` holds the processed box textures the viewer loads (committed so GitHub Pages can serve them); `shots/` is gitignored. See the disclaimer below.

## Run

```sh
export FP_SCANS=/path/to/Film-Packaging/film_packaging/archive    # or pass --scans DIR to each tool
python3 tools/prep.py                                             # all boxes (or: prep.py <id> ...)
python3 -m http.server 8799 --bind 127.0.0.1                      # any static server, any subpath
# http://127.0.0.1:8799/?box=00036_000&fold=1&az=35   (fold 0 = flat, 1 = closed; az/el in degrees)
tools/shoot.sh 00036_000 1 -145                                   # optional headless screenshot
```

The viewer only fetches the selected box's texture; thumbnails load when the picker opens. The URL tracks
`box`, `fold`, `az`, `el`, so any view can be shared. On narrow screens the controls move to a bottom
sheet and the box is framed above it.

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

## Adding a box

1. Find the `film_box_outside` scan in the archive CSV (`filename` column).
2. `tools/detect.py --write <id>` → draft `annotations/<id>.json` (+ `shots/draft_<id>.jpg`). On the 19 boxes
   added so far it got the strip orientation right on 13 and the wall-to-wall fold lines within ~50 px on most
   of those, but the strip's side folds (wall ↔ caps/flaps), root, roles and missing flaps needed hand fixes
   on every box. Treat it as a starting grid, not an answer.
3. `tools/overlay.py <id>` and look at `shots/overlay_<id>.jpg` (`--mask` tints what will be cut away).
4. `tools/prep.py <id>`, then `tools/shoot.sh <id> 1 35` and `tools/shoot.sh <id> 1 -145`.

## Credits / disclaimer

Scans, metadata and the box designs come from the [Film-Packaging archive](https://github.com/dekuNukem/Film-Packaging)
by dekuNukem and contributors. The archive's MIT license covers its code only; the packaging artwork belongs to
the respective manufacturers and trademark holders. The textures in `assets/` are cut-outs of those public scans,
provided for reference and educational purposes, the same terms the archive uses. Use at your own risk. Each box in
the viewer links to its source scan and credits its contributor. Rights holders who want an item removed can open an
issue.

The MIT license in this repo covers the code only (not the images in `assets/`).