# Film box 3D viewer (prototype)

Renders flat-unfolded film box scans from [dekuNukem/Film-Packaging](https://github.com/dekuNukem/Film-Packaging)
as foldable 3D boxes in the browser (three.js, no build step). Each panel of the dieline is a textured plane
hung on a hinge pivot; folding = rotating pivots. A slider / Play button animates flat dieline ⇄ closed box
(strip wrap, then dust flaps, tuck flaps, end caps).

Two boxes so far: Efiniti UXi Super 200 (`00002_000`) and Konica Infrared 750nm (`00036_000`).

## Layout

| Path | What |
| --- | --- |
| `annotations.json` | hand-annotated panel rects (scan px), parent/hinge tree, kind, snap groups, flap layers |
| `tools/prep.py` | scan → `assets/<id>.webp` (RGBA, background removed) + `boxes.json` (UVs, sizes, timing, metadata) |
| `tools/shoot.sh` | headless Chrome screenshot of `?box=<id>&fold=<0..1>&az=<deg>` into `shots/` |
| `boxes.json` | generated geometry + metadata consumed by the viewer |
| `index.html`, `app.js` | viewer; `vendor/` holds three.js r180 + OrbitControls (MIT) |
| `archive_database.csv` | archive metadata (brand, product, format, ISO, expiry, contributor) |

`assets/` and `shots/` are gitignored: the scans are copyrighted packaging designs, see below.

## Run

```sh
python3 tools/prep.py --scans /path/to/Film-Packaging/film_packaging/archive   # writes assets/ + boxes.json
python3 -m http.server 8799 --bind 127.0.0.1                                   # any static server, any subpath
# http://127.0.0.1:8799/?box=00036_000&fold=1&az=35   (fold 0 = flat, 1 = closed; az/el in degrees)
tools/shoot.sh 00036_000 0.5                                                   # optional headless screenshot
```

## Adding a box

1. Find the `film_box_outside` scan in the archive CSV (`filename` column).
2. Add an entry to `annotations.json`: one rect `[x0,y0,x1,y1]` per panel in full-res scan pixels.
   - The root panel (no `parent`) is the box front. Every other panel names its `parent` and the parent edge
     it folds around (`hinge`: `top|bottom|left|right`). Parents must be listed before children.
   - `kind`: `strip` (tube walls), `cap` (end caps), `dust` / `tuck` (flaps) — drives fold timing; `tuck` flaps
     also get a convex-hull mask cleanup (white card on a white scanner bed is the hard case).
   - `snap`: panels in the same group get the averaged extent perpendicular to their hinge so the tube closes
     (opposite walls equal, end caps = tube depth). Use `height` for front/back, `depth` for top/bottom/caps.
   - `layer` (flaps): inset order inside the end caps, higher = deeper, avoids z-fighting.
   - Flap rects are bounding boxes; their real outline comes from the alpha mask.
3. `python3 tools/prep.py --scans DIR <id>` (merges into `boxes.json`; `--debug DIR` writes a mask preview).
4. Check with `tools/shoot.sh <id> 1` / `0.5` / `0`.

## Credits / disclaimer

Scans, metadata and the box designs come from the [Film-Packaging archive](https://github.com/dekuNukem/Film-Packaging)
by dekuNukem and contributors. The archive's MIT license covers its code only; the packaging artwork belongs to
the respective manufacturers. This repo therefore ships no scans or derived textures — generate them locally with
`tools/prep.py`. Each box in the viewer links to its source scan.
