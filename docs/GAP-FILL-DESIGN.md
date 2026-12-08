# Gaps and gap filling

Status: built.

## The problem

The layout was one chain of pieces: each piece starts where the one before it
ends. Deleting a piece therefore pulled every later piece back to close the hole,
so the owner could not cut a section out and rebuild it, by hand or with the
designer.

## What the owner asked for

- **Delete leaves a gap.** Pieces after a deleted piece stay where they are.
- **Range delete.** Click a piece, Shift-click another, Delete removes everything
  between them as one gap.
- **Three ways to fill a gap:**
  - by hand: add pieces from the gap's upstream end; the gap closes itself when
    the new end meets the far side;
  - **Fill gap** (designer): connections between the two ends from spare pieces;
  - **Fill with more detail** (designer): uses more track and more unused table
    space, and must add at least one full 360° loop and at least one bridge.

## Data model

`layout.pieces` stays one array, so piece indexes, selection, heights and
everything that reads `placed[k].index` keep working. Two optional fields:

- `layout.breaks: [{ at, x, y, h, z }]`: piece `at` does not continue from piece
  `at - 1`; it starts at pose (x, y, h) and height z instead. The pose is in the
  frame of `layout.start` (x along the start heading, y to its left, h relative),
  so moving, rotating or centring the layout moves the gaps with it. Kept sorted;
  `0 < at < pieces.length`.
- `layout.start.z`: the height the first piece starts at when the layout is not
  a closed loop (0 if absent). Needed when the first piece is deleted from a
  raised section.

A run is a stretch of pieces between breaks. A layout with any break is not
closed. File version 4; older files have no breaks and load unchanged.

## Deleting

For the pieces a..b (one piece or a Shift-click range):

- In the middle: piece b+1 gets a break at its current pose and start height
  (replacing any break it had); breaks inside a..b go; later breaks shift down.
- At the start (a = 0): `layout.start` moves to piece b+1's pose and height, and
  the remaining breaks are re-expressed in the new start frame. On a closed loop
  this opens it at the seam, between the last piece and the new first one.
- At the end: the pieces are removed; nothing else moves.
- If what is left of a run is empty, the two breaks merge (the later one wins).

## Filling by hand

Select the last piece before a gap (or click the gap's dashed line, which selects
it) and add pieces: they are inserted before the break, so they grow from the
upstream end and the downstream run stays put. After each change, a gap whose
upstream end meets the far side (0.3" and 1°, the same tolerance as closing a
loop) is joined: the break is dropped. The seam closes as before.

## Drawing

Each gap: a dashed orange line between its two ends, an open-end tick at each,
and its width ("gap 14.2\"") at the middle. Status: "Loop: Open, 2 gaps". In 3D
the ride camera jumps across a gap.

## Designer fill

Reuses the Extend search (docs/LAYOUT-EXTEND-DESIGN.md) with no pieces cut:

- Needs exactly one opening: one break, or none and an open seam. With more, it
  asks to fill or close the others first. The app rotates the pieces so the
  chain runs from the gap's downstream start round to its upstream end, and
  passes that chain and its start pose and height.
- Every restart lays the whole chain as the fixed prefix and searches for a path
  from the upstream end back to the downstream start, with spare pieces (owned
  minus used). Heights are worked out as for Extend (ramps from both ends, over
  or under crossed track).
- Closing turn: a closed loop turns a multiple of 360° in all (0° and 720° need
  a crossing). **Fill gap** may close at any of -720° to +720°. **More detail**
  only where the new path turns a full 360° more than the least it could (a loop
  in it), and keeps only results with at least one bridge.
- More detail also: lets the new path cross itself (one pass rises over the
  other; heights worked out with the rest); lays a "curl" part-way along the new
  path (curves through 270°, straights across its own way in, 90° more), which
  backtracking takes out like any other pieces; crosses the existing track on
  60% of restarts (the far-side target from Extend); and wanders unguided on half
  of its restarts. It does not need the Allow new bridges box.
- Underpasses near the gap ends: a crossing within ramp length of a gap end is
  allowed when the existing track there is raised at least the clearance above
  that end (the new track passes under it at its end height). Without this,
  putting back the same pieces under a bridge next to the gap was impossible.
- Ranking: Fill gap, fewest new pieces first; More detail, new track in unused
  space, then total length.
- Output: the layout starts at the gap's downstream end. Every closed loop has
  one joint that carries its closing tolerance (up to 0.3"); starting there keeps
  the run after the gap exactly in place and the rest within the old loop's own
  tolerance. Rotating back to the original first piece was tried, but it adds the
  new joint's tolerance to the old one (0.5" seen in tests).
- Nothing found: the parts advisor runs (more straights and curves) and says what
  to add.

## Limits

- Hand filling grows from the upstream end only.
- The designer fills one gap at a time.
- More detail needs room for a loop and its ramps (about 30" each way at a 15%
  grade and 3" clearance). In tests it found nothing on gaps of 2-4 pieces in
  tight spots, and found loops adding 58-113" of track on gaps of 5-8 pieces next
  to open table. The message then suggests a wider gap.
