# Design note: extending an existing layout

Status: agreed 8 Dec 2026, being built. Related:
[TABLE-COVERAGE-DESIGN.md](TABLE-COVERAGE-DESIGN.md) (rerouting near misses uses
the same machinery).

## Request

Start from the layout in the editor, break it open by 2 to 8 pieces, and add an
extension or loop. The extension may use bridges, raised track, supports and
unused table space.

## Decisions (from review)

1. **Where to break:** if a piece is selected, the break is centred on it (the
   finder tries windows of 2 to 8 pieces around it). With nothing selected, the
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
- **Each restart** is a reroute: keep the loop except a window of 2 to 8 pieces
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
  Results keep your original start and piece order where the first piece was
  kept, so build numbers stay familiar.

## In the app

- A **Extend layout** button in the finder panel, with "Allow new bridges". A
  hint says where it will break ("around piece 7" or "next to unused space").
  It uses the search time setting.
- Results appear as thumbnails, tagged with the added length and "+N" in unused
  space"; clicking loads one (undo restores yours).
- Nothing found: the parts advisor runs with more pieces and lists what to buy.

## Risks

- Kept heights constrain bridges a lot; layouts with many raised parts may get
  few results.
- A small break can't make a big extension; windows up to 8 pieces are the limit
  asked for.
