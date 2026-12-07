# Design note: using the whole table (sections and anchors)

Status: agreed and built 7 Dec 2026, including the U-table follow-up (see below). Related:
[TABLE-BUILDER-DESIGN.md](TABLE-BUILDER-DESIGN.md), [PROJECT-HISTORY.md](PROJECT-HISTORY.md).

## Problem

The layout finder often ignores whole parts of a table. Measured on the stock
presets with the default inventory, counting a section as used when at least 12"
of track runs in the part of it that belongs to no other section:

| Table | Layouts found | Use every section |
|---|---|---|
| L (2 sections) | 98 | 29% |
| T (2 sections) | 84 | 45% |
| U (3 sections) | 83 | 0% |

Filtering results afterwards can't fix the U: the search has to be steered.

## Decisions (from review)

1. **A section is used** when the track reaches at least halfway into it,
   measured from where it joins the rest of the table.
2. **Required or preferred**, chosen in the finder: *Prefer* (rank layouts that
   use more of the table first) or *Require* (keep only layouts that use all of
   it), plus *Off*.
3. **Anchors** are points placed in the Table view, with a radius:
   - **Touch** (also covers "cross"): the track's centre line passes within the
     radius of the point.
   - **Encircle**: the loop goes around the point and keeps clear of a circle of
     that radius (a mountain, a building, a table leg).
   - **Avoid**: no track inside the circle (scenery, a support post). Unlike a
     cut-out, the table stays there.
4. Touch and encircle anchors follow the same Prefer / Require setting as
   sections. Avoid is always a hard rule.

## Definitions

Everything works on a coverage model built once per table, track count and search:

- **Coarse grid** of 1" cells over the table. A cell is *usable* when the centre
  of the (inner) track can sit there: the track width, plus the outer tracks with
  4 or more lanes, fits on the table and clear of avoid and encircle circles.
- A section's **own area**: the part minus every other section.
- **Depth** of a usable cell in a section's own area: the shortest distance to it
  through usable cells from usable cells outside the own area (Dijkstra on the
  grid, 8 neighbours). A section is **reached** when the track's centre line
  enters a cell whose depth is at least half the section's greatest depth.
- Sections that need no rule: a table with one section; a section with no own
  area (covered by others); a section too small for track; a section track can't
  get into. The last two are reported, not silently dropped.
- A **touch** anchor is reached when the centre line enters a usable cell within
  its radius.
- An **encircle** anchor is met when the closed centre line winds around its
  centre (winding number not 0); clearance comes from the usable cells.
- **Targets** are the sections and touch anchors (each a set of goal cells) plus
  encircle anchors. Each target has a bit in a mask.

## How the finder uses it (js/generator.js)

- **Distance fields:** for each section or touch target, the walking distance
  (through usable cells) from its goal cells to every cell.
- **Incremental mask:** each placed piece ORs in the targets its samples reach;
  the mask is kept per search depth, so backtracking is free.
- **Require:**
  - a loop may close only when every section and touch target is reached;
  - a branch is cut when, for some unreached target, the distance to it plus
    its distance back to the start is more than the remaining pieces can span;
  - the closed layout is then checked in full, including encircle.
- **Steering (both Prefer and Require):** on guided restarts, moves are tried in
  order of their end point's distance to the nearest unreached target, with
  some randomness; starts are placed inside a target's goal cells (or beside an
  encircle anchor, heading around it). Prefer guides half of the restarts so
  plain layouts still appear.
- **Up-front feasibility:** a loop through targets A and B is at least twice
  their distance apart; if the longest such pair needs more track than the
  pieces allowed can give, Require stops with an explanation and Prefer adds a
  note.
- **Avoid and encircle circles** are removed from the finder's fit grid, so it
  never lays track there.
- **Results** carry which targets they meet. Prefer sorts more complete layouts
  first; thumbnails show "uses whole table" or what they miss.

## Elsewhere in the app

| Area | Change |
|---|---|
| Data | `table.anchors: [{ id, kind: 'touch' \| 'encircle' \| 'avoid', x, y, r }]`, saved with the table; file version 3. |
| Table view | An Anchors group in the palette (Touch, Encircle, Avoid); select, move (snapped), a radius handle, properties (kind, x, y, radius), duplicate and delete. |
| 2D view | Anchors drawn; sections and anchors the current layout misses are outlined. Track inside an avoid or encircle circle turns red. |
| Status | "Table use": which sections and anchors are reached, which are missed. |
| Checks | `analyze` flags pieces in avoid or encircle circles (`blocked`); the finder rejects such layouts. |
| Finder | "Use the whole table: Prefer / Require / Off". |
| Code | New `js/coverage.js` builds the model and measures a layout; used by the finder and the app. |

## Plan

1. Coverage model, measuring, and analyze checks, with Node tests on L, U, T.
2. Finder: masks, Require pruning, steering, starts, feasibility, result tags.
3. UI: finder option, status rows, 2D drawing, anchors in the Table view.
4. Docs, commit, publish.

## Results

Six-second searches, default inventory, 2 lanes, no terminal placement; "full"
means the layout reaches every section:

| Table | Off: found / full | Prefer: found / full (full in top 10) | Require: found (all full) |
|---|---|---|---|
| L | 105 / 0 | 106 / 18 (10) | 25 |
| T | 68 / 2 | 83 / 19 (10) | 53 |
| U | 86 / 0 | 81 / 0 | 0 to 2 |

No layout from any mode broke a fit, overlap or anchor rule. Tuning that
mattered: steering by walking distance back to the start (not straight-line, which
pointed across the U's gap), a penalty for pieces that end at right angles to the
way to go (greedy steering made spirals), and giving up on a guided restart after
1,500 search steps instead of 4,000. With a larger inventory (12" and 15" curves
added, three times the straights) Require finds about 5 U layouts in 6 s. Touch
anchors on a rectangle: 24 layouts for one, 5 for two plus an avoid.

## Follow-up: U tables and "what would it take" (agreed 7 Dec 2026)

Require on a U table with the stock pieces finds 0 to 2 layouts. Decisions: plan a
route, grow near misses into missed sections, and when nothing is found, say which
pieces (and how many) would do it. Any shape that reaches every section counts.

1. **Route plan.** At each guided restart, order the targets to visit (shortest
   tour from the start through every reach target and back, by walking distance
   between targets; exact for up to 7 targets, nearest-next beyond). Steering aims
   at the next unmet target in that order instead of the nearest one.
2. **Reroute near misses.** Closed layouts that pass every check but miss a target
   (Require drops them today) go into a small pool, best first. Some guided
   restarts take one, cut out a run of 2 to 8 pieces next to the missed target,
   keep the rest of the loop fixed in place, and search a new path for the gap,
   steered through the missed target. This grows hairpins ("fingers") into arms
   as well as horseshoes. In Prefer, near misses come from the results.
3. **Parts advisor.** When Require finds nothing (or the up-front check says the
   pieces can't reach), the finder runs a second, short search with a larger
   inventory: every plain straight and curve in your inventory at three times
   your count (at least 4 of each), and the piece limit raised by 75%. From the
   layouts that use the whole table it picks the one that needs the fewest pieces
   you don't own, and reports: "To use the whole table, add 2× Straight 15",
   4× 9" radius 1/4 curve (and allow up to 30 pieces)". Those layouts are shown,
   tagged "needs N more"; loading one shows the shortfall in the status panel.
   If even that finds nothing, it says so and suggests a longer search.

Done when the advisor gives a concrete list for the U with the stock pieces, and
route plus reroute raise the Require count on U, L and T (measured as above).

### Follow-up results

- **Rerouting is what made the difference.** Under Require, near misses used to
  be thrown away the moment the loop closed; now they are recorded, kept as a
  pool of up to 80, and about half the guided restarts reroute one. Average
  Require layouts per 6 s run (4 runs in parallel): L 12 → 112 to 140, T 35 → 166
  to 250. Two touch anchors plus an avoid on a rectangle: 5 → 47. Prefer finds
  two to three times more whole-table layouts on L and T.
- **The route plan is about neutral** on these tables (two or three targets, where
  nearest-first already gives the best order). It stays for tables with several
  anchors. A tour and its reverse tie, so it starts with the nearer target.
- **The U is limited by the piece count, not the pieces.** With the stock
  inventory and a 24-piece limit, Require finds 0 to 30 U layouts in 8 s (a single
  run often finds 0). With a 40-piece limit it finds 50 or more. So the advisor
  first tries a higher piece limit with the pieces you own ("Your pieces can do
  it: set Max pieces to at least 26", with a button that sets it), and only then
  more pieces ("add 4× Straight 15", 1× Straight 3"").
- In Prefer, a rerouted loop must keep what it met and reach its target, so a
  reroute never produces a worse loop.
- Check runs: no layout from any mode broke a fit, overlap, anchor or terminal
  rule (L, T with 4 lanes, U, with the terminal on the bottom edge).

## Risks

- **Guided search may find fewer layouts overall**; Prefer keeps half the
  restarts unguided for this reason.
- **The default inventory may be too short** for big U tables; the feasibility
  note says so instead of searching in vain.
- **Encircle can't be steered precisely**; it relies on starts beside the anchor.
