# Slot Car Track Designer: where we started, where we are, how we got here

Written for the project owner and future developers. For using the app, see the
[README](../README.md). The published page is
<https://claude.ai/artifact/DYCEN26f9PwX7QjtRhDSU5>.

## 1. Where we started

**The request (5 Dec 2026):** a web-based slot car race track designer. A user
gives it the table space and an inventory of track parts, and gets track designs
that fit. Defaults: Tyco brand, HO scale.

**Early decisions** (made together at the start):
- Both a manual editor and an automatic layout generator.
- Plain HTML and JavaScript, no build step, so the app opens from `file://`.
- The common Tyco piece set as the default inventory.
- Extras (bridges, crossovers and so on) were skipped at first and added in round two.

**First version:** a rectangular table, an inventory with owned counts, a 2D canvas
editor (click to add pieces, drag the layout), loop closure checks, and a
randomized layout search.

## 2. Where we are now

A single-page app of about 5,000 lines, with no build step and two bundled
libraries (Three.js for the 3D view, polygon-clipping for table outlines).

| Area | What it does today |
|---|---|
| **Table** | Built in a Table view (Table \| 2D \| 3D) from sections and cut-outs: rectangles (rotated, rounded corners), polygons, circles and arcs, plus L, U and T presets. Drag from a palette, move, resize, rotate, edit points, snap to a grid and other parts, exact numbers in a properties panel; problems (loose or too-thin parts, track left off the table) are flagged. |
| **Inventory** | Tyco HO set by default (straights, a terminal, 6", 9", 12" and 15" curves, 90° and 45° 9" crossovers). Counts and custom pieces are editable. No upper limit on counts or layout size. |
| **Editor** | Add pieces at the open end or after the selection, flip curves, drag to move, undo and redo, rotate, centre on the table. |
| **Lanes** | 2, 4, 6 or 8 lanes. Each pair is a parallel track 3" apart outside the one you design. Outer tracks are strict copies of the inner one with curve radii shifted. Selecting a piece shows each track's copy (read-only). |
| **Checks** | Loop closure, table fit (including inside corners), overlaps, grades, crossover pairing and levelness, inventory shortfalls, missing or too-tight outer-track curves, terminal count. |
| **Elevation** | Per-joint heights, "Make bridge here" with ramps at the max grade, flatten, clearance checks. |
| **Supports** | Piers at raised joints, turned diagonally or slid along the track to keep clear of lower track; skipped when neighbours are close; straddling supports when needed; 12" maximum unsupported span. Unsupportable spots are marked and flagged. |
| **Table use** | Anchors (touch, encircle, avoid) placed in the Table view. The finder can prefer or require layouts that reach every section and anchor; the status panel and 2D view show what a layout misses. |
| **Layout finder** | Randomized depth-first search with restarts, a closing-tail lookup table, figure-8s through crossovers, bridged loops (up to one bridge per table section), goals (Variety, Most pieces, Longest track) with an adaptive near-best filter and a "grow" phase, min and max pieces, a terminal-placement option (a side, a picked edge or a picked point), one terminal per lane pair, start headings along rotated table edges. |
| **3D view** | Orbit, pan and zoom, plus a ride-along camera on any lane. Bridges, piers and straddling supports at true height with shadows. |
| **Output** | Lane lengths, printable diagram with a numbered build order and parts list (including piers and straddling supports to build), save and load in the browser, export and import as JSON. |

**Code layout** (classic scripts sharing globals, so `file://` works):

| File | Role |
|---|---|
| `js/table.js` | Table geometry as a list of parts (`rect`, `poly`, `circle`; `add` or `cut`), compiled into one outline with polygon-clipping. The rest of the app asks only `contains`, `fitsTrack`, `distanceToEdge`, `bounds`, `edges`, `outline`. |
| `js/tableview.js` | The Table view's canvas tool: palette drops, polygon drawing, selection, handles, snapping. |
| `js/geometry.js` | Piece geometry, layout computation (`computeLayout`, `computeAll` for lanes), crossover pairing, analysis, support planning. |
| `js/catalog.js` | Default Tyco inventory. |
| `js/coverage.js` | Table coverage model: usable 1" cells, section and anchor targets, walking-distance fields, `measure` for a closed layout. |
| `js/generator.js` | The layout search. |
| `js/editor.js` | 2D canvas drawing and mouse handling. |
| `js/view3d.js` | The Three.js scene and cameras. |
| `js/app.js` | State, UI wiring, status panel, parts list, print, generator UI. |
| `js/vendor/three.min.js` | Three.js r159 (MIT). |
| `js/vendor/polygon-clipping.min.js` | polygon-clipping 0.15.7 (MIT). |

**Conventions that matter when changing code:** world units are inches with y up;
headings are degrees; `dir = +1` is a left turn; a crossover is drawn and counted
as two passes of one piece; the search lays the inner track and checks every outer
track through `evaluate`.

## 3. How we got here

Each step below was a user request; the commit is in brackets.

### 5 Dec 2026

1. **Initial build** [`5962218`]. Editor, geometry, checks, generator. First
   generator bug: it found nothing, because depth-first search almost never closed
   a loop. Fixed with a **closing-tail lookup table** (short sequences of pieces
   indexed by heading, turn and displacement) so each node can test whether it can
   close.
2. **Revisit the skipped extras** [`f896f77`]. 90° and 45° crossovers, elevation per
   piece with bridges, figure-8 generation using crossovers, printed diagram and
   parts list, save and load, lane lengths. Crossovers needed a pairing model: two
   passes of one piece whose midpoints coincide at the crossing angle.
3. **Publish for testing** [`14bca74`]. The artifact sandbox blocks `alert`,
   `confirm`, `print` and downloads, so those were replaced with an in-page toast,
   a print preview and a declared downloads capability.
4. **Custom table geometry** [`55e4e0c`]. We compared a separate table designer,
   locking tables together, and rectangle sections. The owner chose rectangles, kept
   modular for future cut-outs, angles and curves, so `table.js` hides the shape
   behind a small interface.
5. **Min pieces and Maximize modes** [`4f0a053`]. A user-selectable goal with
   "adaptive" strictness: skip layouts more than 2 pieces (or 5% of length) below the
   best. Early attempts to steer the search toward the goal did worse than uniform
   random search with filtering, so steering was reverted and a periodic "grow"
   phase (split a piece into smaller ones, insert matching straights on opposite
   sides) was added.

### 6 Dec 2026

6. **Selectable lanes** [`393f658`]. 2, 4, 6 or 8 lanes as nested parallel tracks
   outside the designed one, planned for by the generator. Needed multi-track
   geometry, per-track fit checks, "virtual" curve sizes for pieces the inventory
   lacks, and a per-lane length readout.
7. **Remove the piece cap** [`e0efe0e`]. Confirmed there was no deliberate limit; a
   hidden 80-piece field cap and a fixed sample buffer (which dropped data with long
   pieces) were removed.
8. **Found layouts dropping to zero** [`5f4ca9c`]. Two causes: the progress count
   included every stored candidate while the final list keeps only near-best ones
   (display fixed), and in multi-lane maximize runs a layout that later failed the
   multi-lane check still raised the "best so far", filtering out every real result
   (bug fixed; best now rises only for stored layouts).
9. **Bridges in the layout finder** [`1a69e84`]. Max bridges field, capped at one per
   table section. Decisions: use the Max grade setting, allow ramps on curves, ease
   the first and last 9" at half grade, keep the bridge level over the crossing,
   keep the lower track at table level, supports unlimited. Bridge loops cross at
   35° or steeper; heights are then assigned and the whole layout is fully checked.
10. **Terminal placement and one terminal per lane pair** [`ed6e340`, `768a7fd`].
    Terminal near a chosen edge or a picked point, shown shaded on the table.
    Found along the way: crossover pieces were not being drawn on the canvas (an
    old bug, fixed).
11. **Per-track selection details** [`090f48e`]. Selecting a piece with 4 or more
    lanes lists each track's copy and highlights the clicked track; outer tracks
    stay read-only.
12. **3D view** [`1080eaf`]. 2D | 3D switch, orbit and ride cameras, clean model,
    Three.js bundled.
13. **Support planning** [`9118185`]. Piers had been placed on lower track. Now
    they are turned diagonally, slid, skipped or replaced by straddling supports,
    and the finder rejects layouts it can't support.

### 7 Dec 2026

14. **Project history and track-piece research documented** [`b41218a`, `0debbaf`].
    The research is incomplete (the sources' hosts are blocked from this
    environment); see [TRACK-PIECE-RESEARCH.md](TRACK-PIECE-RESEARCH.md).
15. **Negative table coordinates** [`1ab9f4a`]. Sections may sit left of or below
    the origin; origin axes show in table editing.
16. **Table builder design** [`9caac45`], then built in four phases:
    geometry core with polygon-clipping [`509fe53`]; the Table view [`f7641cf`];
    rotation, corners, polygons, circles and arcs [`6e5c9b3`]; integration:
    terminal edge picking, start headings along rotated edges and file version 2
    (this commit). Details and measurements in
    [TABLE-BUILDER-DESIGN.md](TABLE-BUILDER-DESIGN.md).
17. **Using the whole table** [`e9a71d6` design, then this commit]. Layouts often
    ignored extra table sections (0% of U-table layouts used all three). New
    anchors (touch, encircle, avoid) in the Table view, and a finder option "Use
    the whole table: Prefer / Require / Off" that steers the search with walking-
    distance fields. Measured results are in
    [TABLE-COVERAGE-DESIGN.md](TABLE-COVERAGE-DESIGN.md). File version 3.
18. **U tables and a parts advisor** [`eff7008` design, then this commit]. Route
    plan, rerouting near misses (Require layouts on L and T up 5 to 10 times), and
    an advisor that says what it would take when Require finds nothing. On the U
    the limit turned out to be the 24-piece maximum, not the stock pieces.

### 8 Dec 2026

19. **Extend this layout** [`c809701` design, then this commit]. Break the loop in
    the editor open by 2-8 pieces, later 4-12 (at the selected piece or next to unused space)
    and search for an extension with spare pieces, over or under the existing
    track with its heights kept; a parts advisor when nothing fits. See
    [LAYOUT-EXTEND-DESIGN.md](LAYOUT-EXTEND-DESIGN.md).
20. **Anchors in 3D**. Rings and discs on the felt as in 2D (dashed Touch, hatched
    Avoid), a prop for each (a flag, moved off the track if it runs over the centre;
    a hill; a striped post), on-screen-size labels drawn over everything, an orange
    ring for missed anchors, and an Anchors checkbox in the 3D toolbar. After review: markings
    clipped to the table outline; hills shrink and hills or posts are left out where
    track or the table edge is in the way; the flag's pole and cloth pick the clearest
    spot and direction.
21. **Gaps and gap filling**. Deleting a piece (or a Shift-click range) leaves a
    gap and the later pieces stay put (`layout.breaks`, poses in the start's frame;
    file version 4). Fill by hand from the gap's near end (it joins itself when the
    ends meet), or with **Fill gap** / **Fill with more detail** (a full loop and a
    bridge), which reuse the Extend search with nothing cut. See
    [GAP-FILL-DESIGN.md](GAP-FILL-DESIGN.md).

### Questions answered along the way (no code change)

- **Why runs differ:** the set of designs is finite but far too large to
  enumerate; the finder samples random starts and orders, so each run explores a
  different part of it.
- **Why some loops are never shown:** same-shape deduplication, the near-best
  filter in maximize modes, a 2,000-layout store cap and a 40-layout display cap.
- **What the terminal is for:** where the power pack and controllers connect; one
  per pair of lanes.
- **The small triangle on an empty table:** the insertion marker.

## 4. Known limitations

- The finder is random, not exhaustive; results differ between runs.
- Figure-8s need a 4.5" length offset with 9" crossovers, so they are rare with the
  stock straights. They are skipped with more than 2 lanes, and rarer when terminal
  placement is on.
- Bridge, support and terminal values are fixed constants: 35° minimum bridge
  crossing, 9" ramp easing, 12" maximum unsupported span, 6" support slide, 45°
  maximum support angle.
- The 3D view is view-only; ride mode on an open track restarts at the end.
- Rotated parts snap their sizes to the grid but not their edges to other parts.
- 3D shows the merged table without the faint seams between sections.
- Straddling supports are not stock Tyco parts, so they appear as items to build.
- No automated test suite: checks so far have been Node scripts and browser runs
  kept outside the repo.

## 5. Open items and ideas

- **Show or record all found layouts** (the owner asked about this; four
  questions are still open): what "all" means (distinct shapes or every placement),
  how to record them (JSON download, saved layouts, or both), an optional random
  seed for repeatable runs, and an exhaustive mode for small inventories.
- Settings fields for support span, slide and angle, ramp easing and crossing angle.
- Table builder follow-ups: seams in 3D, edge snapping for rotated parts.
- Editing in 3D, or a split 2D and 3D view.
- Move the test scripts into the repo as an automated suite.
- **More track pieces** (lane changer, banked curves, lap counter): research started,
  see [TRACK-PIECE-RESEARCH.md](TRACK-PIECE-RESEARCH.md). It is incomplete: the primary
  sources could not be read.
