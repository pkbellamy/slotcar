# Design note: extending an existing layout

Status: agreed and built 8 Dec 2026. Related:
[TABLE-COVERAGE-DESIGN.md](TABLE-COVERAGE-DESIGN.md) (rerouting near misses uses
the same machinery).

## Request

Start from the layout in the editor, break it open by 4 to 12 pieces (2 to 8 at first), and add an
extension or loop. The extension may use bridges, raised track, supports and
unused table space.

## Decisions (from review)

1. **Where to break:** if a piece is selected, the break is centred on it (the
   finder tries windows of 4 to 12 pieces around it). With nothing selected, the
   finder chooses: it breaks next to the parts of the table the layout doesn't use.
2. **What is best:** reaching unused table space first, then longer track.
3. **Heights:** the kept track stays exactly as it is, raised parts included. New
   track may climb over or pass under it, with ramps at the max grade; supports
   are planned as usual.
4. **Pieces:** spares (owned minus used, plus the pieces taken out at the break).
   If nothing fits, the parts advisor says what to buy.

## How it works (js/generator.js, `opts.extend`)

- **Input:** the layout's pieces (with heights) and start, the selected piece
  index or none, and whether new bridges are allowed (up to 2 new crossings).
- **Checks first:** the layout must be a closed loop with no problems; a break may
  not split a crossover's two passes or remove the terminal.
- **Unused space:** usable cells of the coverage grid (1") farther than 9" (plus
  the outer tracks' width) from the existing track. They become a synthetic
  coverage target with a walking-distance field, so steering works as for
  sections and anchors.
- **Each restart** is a reroute: keep the loop except a window of 4 to 12 pieces (always leaving at least 3 kept)
  (around the selected piece, or around a piece close to the unused space), lay
  the kept pieces as a fixed prefix (no collision checks among them: they are
  your layout), then search a new path from the break's start back to its end,
  closing with the same total turn as the original loop. Most restarts must reach
  the unused space; some need not.
- **Crossings:** in bridge mode the new path may cross kept track (steeply, as
  in the finder). It may not cross itself.
- **Heights of the new path:** fixed at both ends by the kept track. At each
  crossing it either passes over (kept height + clearance, level across the
  crossing) or, where the kept track is raised at least the clearance, under at
  table level. Heights are the highest of: ramps down from each end and from each
  crossing at the max grade, or table level. Every over/under choice is tried
  (at most 4); the first that passes `analyze` (fit, overlaps with clearance,
  grades, supports, anchors) is kept.
- **Scoring:** inches of new centre line in unused space, then total length.
  Extensions that add less than 3" are dropped (the gap refilled as it was).
- **Start and order:** any loop closes within a small tolerance (0.3", 0.5°), and
  both the old loop and the new path have one. Results keep your original start
  and piece order (so build numbers stay familiar) when that version passes every
  check on its own; otherwise the layout starts at the first kept piece after the
  break, where every kept piece sits exactly as before.

## In the app

- An **Extend this layout** button in the finder panel, with "Allow new bridges". A
  hint says where it will break ("around piece 7" or "next to unused space").
  It uses the search time setting.
- Results appear as thumbnails, tagged with the added length and "+N" in unused
  space"; clicking loads one (undo restores yours).
- Nothing found: the parts advisor runs with more pieces and lists what to buy.

## Results

Node checks on the L and T tables (6 s searches, default inventory): every result
closed and passed fit, overlap, grade and support checks, kept pieces stayed in
place (within the closing tolerance) with their heights unchanged.

| Base layout | Results | With a new bridge | Best added |
|---|---|---|---|
| 8-piece loop, L table | 85 to 180 | 0 to 5 | 6' 10" |
| 24-piece loop with a bridge, L table | 87 to 114 | 5 to 11 | 4' 5" |
| 6-piece loop, T table, 4 lanes | 43 | 0 | 5' 1" |

What made it work:

- Where the new path joins the kept track is not a crossing (it was counted as one).
- A path that crosses the loop once turns 360° more or less in all, so with
  bridges the gap may close at the original total turn ± 360°.
- Bridge heights are level across whole pieces (heights are set at joints), and
  crossings closer to either end of the gap than a ramp's length are pruned while
  searching.
- About a third of the restarts aim for space on the far side of the existing
  track, which is what produces bridges; up to 12 bridged results are always
  among those shown.
- With no spare pieces, the advisor considers extensions at least half as long as
  the longest it found, then the fewest pieces to buy.

### Break widened to 4-12 pieces (8 Dec 2026)

On request, the break now takes out 4 to 12 pieces (always leaving at least 3 kept,
so a 10-piece loop breaks by 4 to 7). Same base layouts, 6 s searches: the
8-piece L loop gave 193 results (best +131", was +116"); the 24-piece bridged loop
66 to 84 results with 2 to 7 bridged (best +71" with a 12-piece break). Every
result kept the untouched run of pieces exactly, heights included; breaks of every
size from 4 to 12 were used.

## Risks

- Kept heights constrain bridges a lot; layouts with many raised parts may get
  few results.
- Bigger breaks give the search more to rebuild, so each search finds a little
  fewer results on large layouts; a longer search time helps.
