# Slot Car Track Designer

A browser-based designer for slot car layouts. Tell it how big your table is and
which track pieces you own, then build a layout by hand or let it suggest loops
that fit. Defaults target **Tyco HO** track.

## Running

No build step: open `index.html` in a browser (works from `file://`), or serve
the folder with any static server, e.g. `python3 -m http.server`.

## Features

- **Table size**: width × depth in inches; pieces hanging off the table turn red.
- **Inventory**: quantity owned for each piece, live "used / owned" counts, and
  custom straights or curves (any length, radius, angle).
- **Manual editor**: add pieces after the selected piece (or at the open end),
  flip curves, delete, drag to move the layout, rotate 45°, center on table,
  undo/redo, pan and zoom.
- **Checks**: loop closure (gap and angle), table fit, self-overlap, and
  pieces needed beyond what you own.
- **Suggest layouts**: searches for distinct closed, non-overlapping loops that
  fit the table using only owned pieces (optionally requiring the terminal
  track), longest first. Click a result to load it; undo restores your layout.
- State (table, inventory, layout) is saved in the browser's local storage.

## Track geometry

Default Tyco HO pieces (centerline, inches): terminal 9" straight; 15", 9", 6"
and 3" straights; 6" and 9" radius 1/4 curves; 9", 12" and 15" radius 1/8
curves. Track is 3" wide with lanes 1.5" apart. These are nominal values; edit
or add pieces to match your own track.

## Code layout

- `js/geometry.js`: piece placement, sampling, closure/fit/overlap analysis
- `js/catalog.js`: default Tyco inventory
- `js/generator.js`: randomized DFS layout search with a closing-tail lookup table
- `js/editor.js`: canvas rendering and mouse interaction
- `js/app.js`: state, panels, undo, persistence
