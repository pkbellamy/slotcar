# Design note: drag-and-drop table builder

Status: **proposal for review, 7 Dec 2026. Nothing is built yet.**

## Scope (agreed)

- **Shapes:** rectangles, cut-outs, angled sections and clipped corners, and
  rounded or curved edges.
- **Where:** a separate **Table** view, switched like 2D and 3D
  (`Table | 2D | 3D`). The track is hidden or shown faintly while editing.
- **Process:** this note first; build only after approval.

Already done: sections may sit at negative coordinates, and table edit mode shows
the origin axes (commit `1ab9f4a`).

## Feasibility in short

**Feasible.** `js/table.js` was written for this. The rest of the app only asks a
table five questions:
- `contains` and `fitsTrack`: is a point on the table, and does a track width fit there;
- `bounds`;
- `corners`;
- `edges`;
- `trace` (to draw it).

The work is in three places:
1. Making those questions exact for any shape, not just axis-aligned rectangles.
2. Building the editor UI.
3. A few features that assume square tables: the finder's start headings,
   terminal placement by "bottom, top, left, right", and the 3D table slabs.

Estimated size: about 1,500 to 1,800 new or changed lines, in four phases that can
each be reviewed and published on their own.

## 1. Data model

A table stays a list of parts with `op: 'add' | 'cut'`. New part types:

| Type | Fields | Covers |
|---|---|---|
| `rect` (extended) | `x, y, w, h`, plus optional `angle` (rotation about its centre) and `r` (corner radius) | Rectangles, rotated sections, rounded corners |
| `poly` | `points: [[x, y], ...]` | Angled sections, clipped corners, any straight-edged shape |
| `circle` | `x, y, r`, optional `start, end` angles for an arc or sector | Round tables, D-shaped ends, curved bays |

- Existing saved tables (plain `rect`) stay valid; a `version` field is added to
  exported files.
- A **section** (for the "one bridge per section" rule) stays as one `add` part.

## 2. Geometry core (the main technical risk)

Each part becomes a polygon, with curves split into short straight pieces (no more
than 0.05" from the true curve). The table outline is then:

    union(all add parts) − union(all cut parts)

That gives polygons with holes. It needs a polygon clipping library:
**polygon-clipping** 0.15.7 (MIT, about 29 KB minified, no runtime dependencies in
the UMD build), bundled under `js/vendor/` like Three.js.

From the outline, compiled once per table change and cached:

| Question | New implementation |
|---|---|
| `contains(x, y)` | Point in polygon with holes (even-odd rule), using an edge grid for speed. |
| `fitsTrack(x, y, r)` | `contains` and distance to the nearest boundary edge ≥ `r`. Exact for any shape, replacing today's "four axis points plus inside corners" test. |
| `corners()` | No longer needed. The analysis off-table check becomes "track sample closer than half a track width to the boundary". |
| `edges(side)` | Boundary segments with outward normals. Terminal placement can then choose an edge by clicking it, not only by bottom, top, left or right. |
| `trace(ctx)` | Draw the outline polygons, with holes, using the even-odd fill rule. |

**Performance:** the layout finder builds its 0.25"-grid fit map once per search
(about 74,000 cells on an 8′ × 4′ table). With a grid of boundary edges, each
distance query looks at only a few edges, so this stays well under a second.
**Check:** time the fit map on a complex table before going further.

## 3. Table view UI

**Layout:** a shape palette on the left, the canvas in the middle, and a properties
panel on the right.

- **Palette (drag onto the canvas):**
  - Rectangle, rounded rectangle, L, U and T presets (made of rectangles).
  - Polygon (click points; double-click to finish).
  - Circle, half circle (D end), quarter circle (curved corner).
  - Cut-out versions: rectangle, rounded rectangle, circle, polygon.
- **Direct manipulation:**
  - Select, multi-select (Shift), move by dragging.
  - Eight resize handles and a rotate handle that snaps to 15° (Alt for free rotation).
  - A corner-radius handle on rectangles; drag vertices on polygons; insert or
    remove vertices.
- **Snapping:**
  - A 1" grid, with a ½" option.
  - Edges and corners of other sections.
  - Alignment guides, and the origin axes.
- **Properties panel:** exact numbers (x, y, width, depth, angle, radius, points),
  add or cut, duplicate, delete, bring forward or send back.
- **Feedback:**
  - Live overall size and area.
  - Sections that don't connect to the rest are flagged.
  - Parts too thin for track are flagged.
  - If a change leaves the current layout off the table, the next 2D view shows it.
- **Shared with the rest of the app:** undo and redo (already shared between table
  and layout), presets, save, export.
- The numeric section list in the left panel stays as a compact summary; the Table
  view replaces "Edit on canvas".

## 4. Other parts of the app

| Area | Change |
|---|---|
| 2D editor and print | Draw the compiled outline, with holes and curves. |
| 3D view | Extrude the outline with holes (`THREE.Shape` and `ExtrudeGeometry`) instead of one box per section; seams between sections stay as faint lines. |
| Layout finder | Today every start heading is a multiple of 90° (which also keeps its maths fast). On rotated tables, also try start headings parallel to the table's longest edges. |
| Terminal placement | Edge choice by clicking any outer edge; the four named sides are kept as shortcuts. |
| Bridges per section | Count `add` parts as today. |
| Checks | Off-table and fit use the new distance-to-boundary test. |

## 5. Plan and effort

| Phase | Content | Size (lines, rough) |
|---|---|---|
| 1. Geometry core | polygon-clipping, compiled outline, `contains`, `fitsTrack`, `edges`, `trace`; analysis switched over; Node checks comparing old and new results on today's rectangle tables | ~400 |
| 2. Table view basics | View switch, palette with rectangles and cut-outs, select, move, resize, snapping, properties panel, undo | ~600 |
| 3. More shapes | Rotation, rounded corners, polygons and vertex editing, circles and arcs | ~350 |
| 4. Integration | 3D extrusion with holes, print, terminal edge picking, finder start headings, file versioning, README and history | ~300 |

After phase 1 the app should behave exactly as it does now on existing
rectangle tables; that's the regression check before any UI work.

## 6. Risks

- **Finder speed on complex outlines.** Mitigated by the edge grid; measured in
  phase 1.
- **Rotated or curved tables yield fewer layouts**, because track pieces are
  built around 90° and 45° turns. Starting headings along table edges helps but
  won't remove the effect.
- **Tiny slivers and near-touching parts** from free-form editing. Mitigated by
  snapping, a minimum part size, and flagging disconnected parts.
- **Another vendored library.** Small, MIT licensed, and used only for building
  the outline.

## 7. Questions for review

1. Is polygon-clipping (bundled, MIT) acceptable, as Three.js was?
2. What should the default snap be: a 1" grid with ½" optional, and rotation in 15° steps?
3. Should the Table view show the current track faintly while editing, or hide it completely?
4. Is the phase order right, or should a phase (for example rounded corners) come earlier?

### Answers (agreed)

1. Yes, bundle polygon-clipping.
2. Default 1" snap, with ½" as an option. Rotation snaps to 15° steps; hold Alt for free rotation.
3. Show the current track faintly while editing the table.
4. The phase order is fine.

## Progress

- **Phase 1 (geometry core): done.** `js/table.js` compiles the parts into one
  outline (union of adds minus union of cut-outs) with polygon-clipping, and
  answers `contains`, `distanceToEdge`, `fitsTrack`, `edges` and `outline` from
  it, using a segment grid and y-bands for speed. Part types: `rect` (optional
  `angle` and corner radius `r`), `poly` and `circle` (optional sector). Checks
  against the old code: identical results on every preset; on overlapping
  rectangles the new code fixes inside corners the old code missed. The finder
  takes about 0.1 s to build its fit map on a sheet and about 0.8 s on a complex
  table (circle, rounded cut-out, rotated part). The 2D view, print and 3D view
  draw the real outline, holes included. The table panel still lists only
  rectangles until phase 2 replaces it.
- **Phase 2 (Table view basics): done.** A Table tab beside 2D and 3D
  (`js/tableview.js` plus the Table section of `js/app.js`):
  - A palette bar: Section, Cut-out, L, U and T. Drag one onto the canvas (a ghost
    shows where it lands, snapped) or click it to add one in the middle of the view.
  - Selection: click, or Shift-click to add or remove a part; Ctrl+A selects all;
    where parts overlap, a click picks the smallest (so cut-outs can be picked).
  - Move by dragging (the whole selection), nudge with the arrow keys (Shift for
    6 steps), and resize plain or rounded rectangles with eight handles (min 3").
  - Snapping: grid (1" default, ½" option, saved in settings), other parts' edges
    with magenta guide lines, and the origin axes; Alt places freely.
  - Properties panel: section or cut-out, X/Y/width/depth (centre and radius for
    circles), duplicate (placed alongside), delete, send back, bring forward; the
    whole table's size, area and part counts; warnings for parts not touching the
    rest, parts narrower than 4" and track pieces now off the table.
  - The current track is drawn faintly. Undo and redo cover every change (a burst
    of arrow-key nudges is one step). The left panel keeps the number list, now
    also listing non-rectangular parts and cut-outs.
  - Rotated rectangles, circles and polygons can be selected, moved and edited by
    number where they have fields; their handles come in phase 3.
- **Phase 3 (more shapes): done.**
  - Palette additions: Angled (24" 45° triangle), Polygon… (draw tool: click each
    corner, double-click, Enter or click the first point to finish, Backspace
    removes the last point, Esc cancels), Circle, D end (half circle), Curved corner
    (quarter circle) and Round hole (circle cut-out).
  - Rectangles: a rotate handle (15° steps, Alt for free, angle shown while
    turning); resizing a rotated rectangle keeps the opposite side in place and
    snaps sizes to the grid; a corner-radius handle (diamond) inside the top-right
    corner; rotation and corner radius fields; "Convert to polygon".
  - Circles: a radius handle; "Part circle" turns a circle into an arc (sector)
    with From/To angles and a rotate handle.
  - Polygons: point handles (snap to the grid and to other parts' edges and
    corners), a "+" on each side that adds a point when dragged, double-click a
    point to remove it (or a side to add one), a rotate handle, and a numeric
    point list with remove buttons.
- **Phase 4 (integration): done.** The builder is complete.
  - Terminal placement: "An edge I pick" in the finder's Terminal near list. Click
    any straight table edge (highlighted on hover); the band inside it is shaded.
    A picked edge that no longer lies on the table (after a table change) is
    flagged, and the finder won't run until it is picked again. Edges shorter
    than the terminal track (e.g. bits of a curve) get a warning.
  - Finder start headings: besides right angles, the directions of the table's
    straight edges (6" or longer), weighted by their total length, with right
    angles kept at 25% or more. This also fixed a bug: a terminal along an angled
    edge used a heading rounded to the nearest right angle. Measured on a 96" × 40"
    table rotated 30° and 45°: about the same number and length of layouts as
    before (within run-to-run noise), but now aligned with the table.
  - File versioning: exports and saves are version 2. Version 1 files load
    unchanged; a newer version or unknown or damaged table parts give a notice,
    and those parts are left out (`SlotTable.normalize` checks each part's fields).
  - Already covered earlier: 3D extrusion with holes and print (phase 1), docs.
    Not done: faint seams between sections in 3D (the 2D view has them).
