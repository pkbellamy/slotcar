# Slot Car Track Designer

A browser-based designer for slot car layouts. Tell it how big your table is and
which track pieces you own, then build a layout by hand or let it suggest loops
that fit. Defaults target **Tyco HO** track.

For where the project started, where it stands and how it got here, see
[docs/PROJECT-HISTORY.md](docs/PROJECT-HISTORY.md).

## Running

No build step: open `index.html` in a browser (works from `file://`), or serve
the folder with any static server, e.g. `python3 -m http.server`.

## Features

- **Table shape**: sections that add area and cut-outs that remove it (presets for
  rectangle, door, 4×8 sheet, L, U and T). Edit sizes and positions as numbers, or
  open the **Table view** (Table | 2D | 3D): drag shapes from the palette onto the
  table (rectangle, cut-out, L/U/T, 45° angled piece, circle, D end, curved corner,
  round hole) or draw any straight-edged shape with the Polygon tool. Select (Shift
  for several), move, nudge with the arrow keys, duplicate (Ctrl+D) and delete. The
  selected part has handles: resize, rotate (15° steps), corner radius on
  rectangles, radius on circles, and on polygons a handle per point (drag a side's
  + to add one, double-click a point to remove it); "Convert to polygon" turns a
  rectangle into points you can clip or move. Moves
  snap to a 1" or ½" grid, to other parts' edges (with guide lines) and to the
  origin; hold Alt to place freely. A properties panel gives exact numbers,
  section or cut-out, and the table's size and area, and flags parts that don't
  touch the rest, parts too thin for track, and track left off the table. Your
  track shows faintly while you edit. Pieces hanging off the table turn red.
- **Anchors**: from the same palette, place **Touch** (the track must pass within
  its radius), **Encircle** (the loop must go around it, clear of its radius: a
  mountain, a building) and **Avoid** (no track inside: scenery, a support post)
  points. Drag to move, the ◆ handle sets the radius, and the properties panel
  gives kind, position and radius. Anchors are drawn in the 2D and 3D views and on
  thumbnails; track inside an avoid or encircle circle turns red and is flagged.
- **Inventory**: quantity owned for each piece, live "used / owned" counts, and
  custom straights or curves (any length, radius, angle).
- **Crossovers**: 90° and 45° crossover pieces. Pass through a crossover twice
  at its crossing angle and the two passes are matched into one physical piece.
- **Bridges**: each joint has a height. Track may pass over other track with
  enough clearance; grades steeper than the limit are flagged, and support piers
  are counted. "Make bridge here" raises a piece and ramps both sides at the
  maximum grade.
- **Lanes**: 2, 4, 6 or 8. Each pair of lanes is one Tyco track; extra tracks run
  3" apart outside the track you design, with the same straights (each track gets
  its own terminal) and curves 3" larger in radius (3" smaller on reverse bends).
  Curve sizes the inventory lacks are flagged and listed as "to buy". Fit,
  overlap and inventory checks cover every track. Clicking a piece selects it on
  every track; the selection panel lists each track's piece (length, grade, used
  vs owned) and highlights the track you clicked. Outer-track pieces can't be
  changed on their own: edit the inner track.
- **Lane lengths**: every lane's length (including slopes), numbered from the
  inside out, and the spread between the longest and shortest.
- **Manual editor**: add pieces after the selected piece (or at the open end),
  flip curves, delete, drag to move the layout, rotate 45°, center on table,
  undo/redo, pan and zoom. Deleting a piece, or a range (click one piece,
  Shift-click another), **leaves a gap**: the track after it stays where it is.
  Gaps show as a dashed orange line with their width; clicking one selects the
  piece before it, so new pieces grow from there, and the gap closes itself when
  the new end meets the far side.
- **Checks**: loop closure (gap and angle), table fit, self-overlap, and
  pieces needed beyond what you own.
- **Suggest layouts**: searches for distinct closed loops and figure-8s (through
  a crossover) that fit the table using only owned pieces, optionally requiring
  the terminal track. Click a result to load it; undo restores your layout.
  With more than 2 lanes it only uses curves whose larger outer-track copies you
  own, leaves room for the outer tracks, checks the whole multi-track layout and
  skips figure-8s; min/max pieces then count per track.
  Options: min/max pieces (physical pieces; a crossover counts once) and a goal:
  Variety, Most pieces or Longest track. The maximize goals keep only layouts
  near the best found (within 2 pieces / 5% of length), and periodically "grow"
  the best ones by splitting pieces into smaller ones on the same path or
  inserting matching straights on opposite sides of the loop.
  **Max bridges** (0 to one per table section, e.g. 2 on an L table) lets layouts
  pass over themselves: the crossing must be at least 35° and the upper track is
  level at the clearance height over the lower one, which stays on the table.
  Ramps use the max grade, may curve, and climb at half the grade over their
  first and last 9". Support piers are not limited.
  Layouts start at right angles and, on rotated or angled tables, also along the
  directions of the table's straight edges, so track can run parallel to them.
  **Terminal near** puts the terminal track (where the power pack and controllers
  plug in) along a side of the table (bottom, top, left, right), along any one
  straight edge you click (angled edges included; it highlights as you hover),
  or centered near a point you click on the table, within the distance you give;
  the target is shaded on the table. If the table changes so a picked edge is no
  longer on it, the finder asks you to pick again. The
  finder uses one terminal per pair of lanes and never uses spares as straights;
  the editor warns if a layout has more terminals than lane pairs.
  **Use the whole table** (Prefer, Require or Off) makes the finder use every
  section of the table (the track reaches at least halfway into each, measured
  from where it joins the rest) and every touch and encircle anchor. Prefer
  steers half the searches toward them and lists layouts that use more of the
  table first; Require keeps only layouts that use all of it, and says up front
  if the pieces allowed can't reach that far. Thumbnails are tagged "whole table"
  or "misses N"; the status panel's **Table use** row names what the current
  layout misses, and those sections and anchors are outlined in orange. Near
  misses are rerouted: the finder keeps most of such a loop and searches a new
  path through the part it missed. When Require finds nothing, the finder works
  out what it would take: first a higher Max pieces with the pieces you own (with
  a button to set it), then which pieces to add and how many; the layouts it
  found are shown, tagged "your pieces" or "needs N more".
  **Extend this layout** keeps the closed loop in the editor, breaks it open by 4
  to 12 pieces (around the selected piece, or next to unused table space when none
  is selected) and searches for an extension with your spare pieces, preferring
  track that reaches unused table space. With "Allow new bridges" the extension
  may cross over your track, or under raised parts of it, with ramps at the max
  grade and planned supports; your track's positions and heights are kept.
  Results show the added length and inches in new space; if nothing fits, it
  says which pieces to buy.
  **Fill gap** (shown while the layout is open, with one gap or an open seam)
  searches for ways to connect the two ends with spare pieces, fewest new pieces
  first, passing under raised track or over track where needed. **Fill with more
  detail** looks for fills with a full 360° loop and at least one bridge (over
  the new track itself or over your track), ranked by track in unused table
  space; it needs room for the loop and its ramps, so it works best on a gap of
  5 or more pieces next to open table. Your track stays where it is.
- **Save / load**: named saves in the browser (layout, table, settings), and
  JSON export/import of the whole project including inventory. Files carry a
  version (4 since gaps, 3 since table anchors, 2 since the table builder; older files load unchanged); importing
  a newer file, or one with table parts this version doesn't know, says so.
- **Print**: a page with the numbered layout diagram, parts list (needed, owned,
  to buy, support piers), lane lengths and design checks.
- The working state is autosaved in the browser's local storage.

- **Supports**: raised track gets a pier at each joint (and extra ones so no
  raised stretch is longer than 12" unsupported). A pier that would stand on
  lower track is turned diagonally (up to 45°, made longer to still span the
  track) or slid up to 6" along the track to a clear spot; failing that it is
  left out if its neighbours are within 12", or replaced by a straddling support
  (legs either side of the lower track, crossbeam under the upper one, with
  room for cars underneath), listed in the parts list as something to build.
  Spots that still can't be supported are marked ✕ and flagged; the layout
  finder rejects layouts with any.
- **3D view**: the 2D | 3D switch on the toolbar shows the layout in 3D (view
  only; switch back to 2D to edit). The table, track (rails, slots, colored
  edges), bridges at true height and support piers are drawn with shadows;
  problem pieces are tinted as in 2D. Table anchors appear as colored rings on the
  felt with a prop (a flag for Touch, a hill for Encircle, a striped post for Avoid)
  and an A1, A2, ... label; ones the layout misses get an orange ring. The
  **Anchors** checkbox hides them (remembered). **Orbit**: drag to rotate, right-drag or
  Shift-drag to pan, scroll to zoom, Reset view to start over. **Ride**: the
  camera travels a chosen lane at car height; play/pause, a speed slider (or
  scroll), drag to look around, double-click to look ahead again.

## Track geometry

Default Tyco HO pieces (centerline, inches): terminal 9" straight; 15", 9", 6"
and 3" straights; 6" and 9" radius 1/4 curves; 9", 12" and 15" radius 1/8
curves; 9" crossovers at 90° and 45°. Track is 3" wide with lanes 1.5" apart. These are nominal values; edit
or add pieces to match your own track. Bridge defaults: 15% maximum grade and
3" clearance (editable).

With 9" crossovers, a symmetric figure-8 needs a 4.5" length offset that 3"/6"/9"/15"
straights cannot make, so figure-8s are rarer with the default parts.

## Code layout

- `js/table.js`: table shape: parts (rectangles with optional rotation and rounded
  corners, polygons, circles and sectors) that add or cut, compiled into one outline
  for fit and edge checks
- `js/geometry.js`: piece placement, sampling, closure/fit/overlap analysis
- `js/catalog.js`: default Tyco inventory
- `js/coverage.js`: table coverage: which sections and anchors a layout reaches (a 1" grid with walking-distance fields the finder steers by)
- `js/generator.js`: randomized DFS layout search (loops, figure-8s and bridged loops) with a closing-tail lookup table
- `js/tableview.js`: the Table view's canvas tool (palette drops, selection, move, resize, snapping)
- `js/editor.js`: canvas rendering and mouse interaction
- `js/view3d.js`: 3D view (orbit camera and ride-along) built with Three.js
- `js/vendor/three.min.js`: Three.js r159 (MIT licence, see `js/vendor/three.LICENSE.txt`), bundled so the app works offline and from a file
- `js/vendor/polygon-clipping.min.js`: polygon-clipping 0.15.7 (MIT licence, see `js/vendor/polygon-clipping.LICENSE.txt`), used to merge table parts
- `js/app.js`: state, panels, undo, persistence
