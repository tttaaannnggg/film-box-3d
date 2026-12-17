# Architecture

Two static pages, no build step: the **archive** (`index.html`, `app.js`) shows one film box at a time; **drops**
(`drops/`) is one 3D world of weekly shipments, daily packs and film boxes that you drill into. Both are made of the
same pieces:

| Piece | Module | Knows about |
| --- | --- | --- |
| stage | `viewer.js` `createStage` | renderer, camera + orbit, render on demand (`invalidate`, `loop`, `onRender`), framing, lift, shadows |
| film item models | `viewer.js` `FilmModel`, `BoxModel`, `RoundModel`, `makeModel` | lazy textures (base); a foldable box from its dieline; a round tin / canister whose lid comes off |
| views | `archive-view.js`, `drops/views/*.js` | one screen state each: what is on stage, its items, URL, camera framing |
| router | `router.js` | URL <-> view, history, transitions (generic) |
| items | returned by views | something selectable: a descriptor (below) |
| labeller | `label.js` | floating labels for items (generic, no film boxes or packs) |
| drops scene | `drops/scene.js` | the drops world's animation state (tweens), posing, loaders, residency |
| paths | `drops/path.js` | collision-free move paths and their staggering |

## Views

A view is one screen state. Interface (`router.js`):

```js
{
  id, depth,              // kind of view; going deeper = inspecting (pushes a history entry)
  enter(from, ctx),       // becoming current: load what it needs, frame, ...
  exit(to, ctx),          // no longer current: free what only it needed
  items(),                // its selectable items (descriptors)
  focused(),              // the item in focus
  focus(item),            // the same view focused on another item (browse)
  onSelect(item),         // the view selecting `item` leads to (inspect / focus), or null
  parent(),               // one level up (back), or null
  url(),                  // URLSearchParams for this view
  framing(item?),         // world Box3 the camera keeps in view
}
```

Views are cheap value objects: browsing makes a new view (`view.focus(item)`, `view.move(±1)`), the router makes it
current.

**Archive**: one view, `ArchiveView` (one item; `enter` builds and loads its model (`makeModel`) and frames it, `exit`
frees it). Picking a box or the die is `router.go(new ArchiveView(stage, info))`.

**Drops**: four views over one world, `Timeline` (depth 0, focus `w`) -> `Shipment` (1, `p`) -> `Pack` (2, `b`, -1 =
the whole display) -> `Box` (3, `b`); `drops/views/view.js` is their base (focus, `with()`, `move()`, item
helper). A drops view also carries what the URL asked for on arrival (`t` media frames, `replay`, `fold`, `az`,
`el`), not carried over when browsing. Nothing is swapped out between them: every level of the world is always
somewhere, so a transition sets the tweens of **every** level for the new view. Each view module has a static
`stage(sc, from, to, ctx)` for its level, and `drops.js` runs all four in order on every transition:

| Level | `stage()` sets |
| --- | --- |
| `Timeline` | the other weeks glide away along the lane (`g.on`) |
| `Shipment` | the shipper's lid (`g.tw`), packs out of the shipper and back (`p.out`, staggered, see paths) |
| `Pack` | the inspected pack brought forward and opened (`p.tw`); the shipper and sibling packs leave (`g.shipOn`, `p.on`) |
| `Box` | film boxes held out put back (refold, then back into the row); the carton and sibling boxes leave (`p.cartonOn`, `p.slotOn`) |

`enter` / `exit` are for what belongs to being *current*: `Pack.enter` sharpens a new pack's carton and loads its
film boxes, `Box.enter` brings the box out (`sc.held`, `sc.fold`) with full textures, `Box.exit` drops the fold
slider's entry. Drops views also provide `index`, `focusAt(i)`, `move(d)`, `inspect()`, `title()`, `pick(raycaster)`,
`stageBox()` (what the shadows cover), `control()` (slider + Play, or null), `camera` (az, el, fog, margin).
`pick(raycaster)` returns the item under the pointer (a tap calls its `activate`): the row's items first, then the
open container behind them (`Shipment.shipperItem()`, `Pack.cartonItem()`: `back: true`, activating it is
`router.back()`, so the contents go back in; an opened pack's whole display is focused as its carton).

## Router

`createRouter({ resolve, key, keep, hooks })`:

- `resolve(location)` -> view (each page parses its own URL; `?box=` on the archive, `?week= / ?release= / ...` on
  drops). The browser's back / forward go to `resolve(location)`.
- `go(view, opts)`: `from.exit(to)` -> `hooks.transition(from, to, ctx)` -> `to.enter(from)` -> history ->
  `hooks.after(from, to, ctx)`; `ctx` carries `opts` (`immediate`: no animation, deep links and media frames).
  Going deeper pushes a history entry marked with `key`; everything else replaces the current entry.
- `back()`: pops our own entry if the current one is ours (so back / Esc doesn't stack entries), else replaces with
  `parent()`.
- `sync()`: the current view's state changed without a transition (fold slider, camera): rewrite the URL.
- `keep`: query parameters carried over on every URL (`ui`, `now`, `debug` on drops).

## Items

Every view returns its selectable things as descriptors:

```js
{
  id, kind,               // e.g. '2026-12-16', 'pack'
  index,                  // position in the view's row (-1: the pack inspected as a whole)
  object3D,               // what it is in the scene (the label's dot sits on its visible meshes)
  anchor(),               // world-space Box3 (or a Vector3 point) the label points at
  label(),                // { title, subtitle } | null
  sealed?,                // sealed packs: the label shows the date only
  activate,               // () => select it (what a tap does), or null if selecting it does nothing now
}
```

Objects can be rebuilt under an item (a pack's carton is remade when it is sharpened), so drops items use getters
(`get object3D()`) and look their objects up when called.

## Labeller

`label.js` renders whatever an item's `label()` returns; it knows nothing about packs or boxes. Its look comes from
`label-style.js` (`LABEL_STYLE`, `labelCssVars()`), which the ground labels on the drops lane are drawn with too
(`drawLabel()` on a canvas), so the two can't drift; label text is terse and uppercase, parts joined by " · "
(`labelLine()`). Labels are plain text (no panel, no halo); they stay legible by placement: over empty background,
clear of the item, of `obstacles` (world boxes of everything else on stage; drops: `scene.obstacles`) and of the
`avoid` elements, falling back to the clear spot nearest the item.

```js
const labels = createLabeller({
  camera, canvas, requestRender,  // canvas: the renderer's canvas; requestRender: stage.invalidate
  obstacles: () => [Box3],        // the other things on stage, world space: labels keep off them
  avoid: [elements],              // safe areas (bottom bar, buttons): labels keep clear of them
  margin, gap, offset,            // px: viewport edges / item / dot to the tag's near end
  placement: 'auto',              // 'auto' (above, flips below / beside) | 'above' | 'below'
  text: { title: 15, subtitle: 10.5 }, // px sizes (the rest of the look: label-style.js)
  line: { color, width, dot },    // leader line (default: the shared rule colour, 1 px)
  fade: { in: 150, out: 400, rise: 4 },
  reducedMotion,                  // MediaQueryList; no rise while it matches
});
stage.onRender(() => labels.update()); // follows the items in the same frame as the render, no frames of its own
labels.show(item, { id: 'main' });     // several labels at once: one per id (pinned + hover ...)
labels.hide('main', { fade: true });
```

When a label is shown is the page's policy: drops shows the focused item once the camera has settled and nothing
moves, and hides it on any change; the archive shows it when a box is loaded, fades it after a few seconds of
orbiting and brings it back on a tap.

## Loaders and residency

Film-item textures are lazy (`FilmModel.load('md' | 'full')`, `wantInside`): a wireframe with a shimmer first, then the
medium texture, then the full one, the inside scan only once a box is unfolded; failed loads retry. On drops, what
loads follows the stage: a pack's film boxes when it is opened (`Pack.enter` -> `scene.loadPackModels`), an
inspected box's full texture (`Box.enter` -> `scene.loadFullBox`, which also prefetches the next one when idle), back
to medium when it is put back. `scene.js` residency runs every second: film boxes off stage for 20 s unload, at most
12 loaded sets, cartons off stage free their GPU copies, sharpened cartons go back to the far resolution.

## Animation paths and the collision check

The drops world is posed from tweens every frame (`scene.placeAll`); `stage.loop` renders only while something
moves (or loads). Moves never pass through anything (`drops/path.js`): a pack or film box rises straight out of its
container until it clears the walls and the open flaps (their real bounding boxes + a margin), travels above
everything, and comes straight down onto its spot, which sits clear of the open front flap; corners are rounded
inside that clearance. `stagger()` starts several such moves one after the other, each as soon as its swept
boxes can't meet one started before (or one still waiting at its start); going back in replays the same timeline
in reverse (last out, first in). Plans: `WeekGroup` (packs out of a shipper, at construction) and
`ReleasePack.plan()` (film boxes out of a pack, on first opening, cached per release). Sibling items leaving the
stage slide along their rows away from the inspected one; an inspected film box comes forward into a lane in front
of the display once the boxes in front of it are out of the way. A pack's film boxes land in rows arranged by size
(`rowLayout`: tallest at the back, centre-out, shorter ones staggered forward); `ReleasePack.slots` (and
`PackItem.infos`) are in that display order, which is the browse order, while the carton's prints keep release
order. Film boxes travel above the tallest box already standing in the rows as well as above the flaps.

`?debug=collide` (preview hosts only) loads `drops/collide.js`: after every transition (and Play) the animation is
sampled every <= 16 ms (the page jumps to its end), the oriented boxes of film boxes and carton slabs (walls, floor,
flaps) on stage are tested pairwise, and any meeting is logged with ids and time (`globalThis.__collide`).

## Adding a view

1. Write the view: `id`, `depth`, `items()`, `focused()`, `focus()`, `onSelect()`, `parent()`, `url()`,
   `framing()`, `enter()` / `exit()` (on drops: extend `View` from `drops/views/view.js`, add `camera`, `title()`,
   `pick()`, `control()` as needed).
2. Make it reachable: `resolve()` maps its URL to it; the view above returns it from `onSelect()` / `inspect()`,
   it returns that one from `parent()`. On drops add it to `sc.views` (views construct each other through it, so
   view modules don't import each other) and, if it adds a level to the world, its `stage()` to `LEVELS`.
3. If it moves things: tweens in `scene.js` (set in `stage()`), posed in `placeAll`; give moves paths and a stagger
   so that `?debug=collide` stays clean.

## Adding an item kind

Return descriptors for it from a view's `items()` / `focused()` (an `anchor()`, a `label()`, an `object3D` for the
dot, `activate` via the view's `onSelect`). The labeller, the label policy and tapping need no changes.

## Adding a model type

Film items come in model types (`"model"` in boxes.json: cartons by default, `"round"` for tins and caps). A type is a
`FilmModel` subclass in `viewer.js` with the same interface everything else uses: `root`, `load(level)` / `unload()`
/ `wantInside()` (the base class: lazy textures, retries, flesh-out, crossfade), `setFold(t)` (1 = closed; `closed`),
`bounds()`, `dispose()`, `centered`. It fills `outsides` / `backs` / `materials` with its textured materials
(`fleshMaterial`, sharing `fx`), and `vis()` shows faces once textured and the wireframe (`wireMaterial`) while loading.
`makeModel(info)` picks the class; `closedDims(info)` (its closed bounding box, standing) is what packing, the row
layout, paths and `?debug=collide` use, so they need nothing new. The drops pack carries round items upright
(`ReleasePack`: footprint d × d, no lie-down turn); a new type that must not lie print-up says so there.
`foldLabel(info)` names the slider; prep writes the type's boxes.json entry (`tools/round_model.py` for round).
