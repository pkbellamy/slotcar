/* Layout generator: randomized depth-first search for closed, non-overlapping
 * layouts that fit the table using only the pieces in the inventory.
 *
 * Two kinds of search alternate between restarts:
 *  - loops: a simple counter-clockwise loop (total turn 360°);
 *  - figure-8s: the first piece is the first pass through a crossover. The search
 *    wanders until a short "tail" can bring the track to the start of the second
 *    pass, crosses, then wanders again until a tail closes the loop.
 *  - bridge loops (when bridges are allowed): the track may cross over itself at a
 *    steep enough angle and far enough along the track for ramps; heights are then
 *    worked out for the closed layout (see assignHeights) and fully checked.
 * A precomputed table of short tails (indexed by heading, turn and displacement)
 * lets every node check cheaply whether it can reach its target.
 * Runs in short time slices so the page stays responsive. */
(function (root) {
  'use strict';
  const G = root.SlotGeom, T = root.SlotTable;

  const STEP = 1;            // sample spacing (inches) for collision/bbox checks
  const CELL = 3;            // spatial hash cell size
  const POS_TOL = 0.3;       // closure position tolerance (inches)
  const ARC_GAP = 6;         // ignore collisions between points this close along the track
  const NODES_PER_RESTART = 4000;
  const GUIDED_NODES = 1500;        // guided restarts give up sooner: their first choices matter most
  const Q = 0.25;
  const MIN_X_ANGLE = 35;    // a bridge must cross the track below at least this steeply
  const EASE = 9;            // ramps climb at half the grade over their first and last 9"

  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // Shape key: merges runs of straights (by total length) and runs of same-radius,
  // same-direction curves (by total angle), then takes the minimal rotation over the
  // sequence, its reverse and their mirror images, so equivalent layouts collapse.
  function shapeKey(seq, defs) {
    const toks = [];
    for (const m of seq) {
      const d = defs[m.i];
      const last = toks[toks.length - 1];
      if (d.kind === 'straight') {
        if (last && last.k === 'S') last.v += d.length; else toks.push({ k: 'S', v: d.length });
      } else if (d.kind === 'crossover') {
        toks.push({ k: 'X', v: d.crossAngle });
      } else if (last && last.k === 'C' && last.r === d.radius && last.dir === m.dir) {
        last.v += d.angle;
      } else toks.push({ k: 'C', r: d.radius, dir: m.dir, v: d.angle });
    }
    if (toks.length > 1) {
      const a = toks[0], b = toks[toks.length - 1];
      if (a.k === b.k && (a.k === 'S' || (a.k === 'C' && a.r === b.r && a.dir === b.dir))) { a.v += b.v; toks.pop(); }
    }
    const str = mirror => toks.map(t =>
      t.k === 'C' ? `C${t.r}${(t.dir > 0) !== mirror ? 'L' : 'R'}${t.v}` : `${t.k}${t.v}`);
    const rotMin = arr => {
      let best = null;
      for (let i = 0; i < arr.length; i++) {
        const k = arr.slice(i).concat(arr.slice(0, i)).join(',');
        if (best === null || k < best) best = k;
      }
      return best || '';
    };
    const cands = [];
    for (const m of [false, true]) { const s = str(m); cands.push(rotMin(s), rotMin(s.slice().reverse())); }
    return cands.sort()[0];
  }

  function generate(opts, cb) {
    const table = T.normalize(opts.table);
    // Piece limits count physical pieces (a crossover passed twice is one piece).
    const maxPieces = Math.max(2, opts.maxPieces | 0 || 24);
    const minPieces = Math.min(maxPieces, Math.max(0, opts.minPieces | 0));
    // Goal: 'any' (variety), 'count' (most pieces) or 'length' (longest track).
    const goal = opts.goal === 'count' || opts.goal === 'length' ? opts.goal : 'any';
    const margin = best => (goal === 'count' ? 2 : best * 0.05);
    let best = 0;
    const timeLimit = (opts.timeLimit || 8) * 1000;
    const maxKeep = 2000;
    // One terminal per track (pair of lanes): spare terminals are not used as straights.
    const nTracks = Math.max(1, Math.min(4, Math.round((opts.lanes || 2) / 2)));
    const defs = opts.inventory.filter(d => d.owned > 0).map(d => (d.terminal ? { ...d, owned: Math.min(d.owned, nTracks) } : d));
    const half = G.TRACK.width / 2;
    const tb = T.bounds(table);
    // Bridges: at most one per table section; the lower track stays on the table and
    // the upper one is level at the clearance height where it passes over.
    const settings = { maxGrade: opts.maxGrade || G.DEFAULT_SETTINGS.maxGrade, clearance: opts.clearance || G.DEFAULT_SETTINGS.clearance };
    const nSections = table.parts.filter(p => p.op !== 'cut').length;
    // Extending a layout: up to 2 new crossings, wherever they are.
    const maxBridges = opts.extend ? (opts.extend.bridges || opts.extend.fill === 'more' ? 2 : 0) : Math.max(0, Math.min(nSections, opts.maxBridges | 0));
    const H = settings.clearance, gr = (settings.maxGrade / 100) * 0.98;
    const rampLen = H <= gr * EASE ? (2 * H) / gr : H / gr + EASE;
    // Height of a ramp at distance d from the end of a bridge's level top.
    const rampAt = d => {
      if (d >= rampLen) return 0;
      if (H <= gr * EASE) return H - (gr / 2) * d;
      if (d <= EASE) return H - (gr / 2) * d;
      if (d <= rampLen - EASE) return H - (gr / 2) * EASE - gr * (d - EASE);
      return (rampLen - d) * (gr / 2);
    };
    // Terminal placement: { mode: 'edge'|'point', side, point: {x, y}, within } (inches).
    const tpo = opts.terminalAt;
    // At least 1/2": the track needs a hair of room to sit fully on the table.
    const termWithin = Math.max(0.5, tpo ? +tpo.within || 0 : 0);
    // An edge is one side of the table ('bottom' etc.: every edge facing that way) or
    // one straight edge picked on the table ({ x0, y0, x1, y1, nx, ny }).
    const placeTerm = !!(opts.requireTerminal && tpo && (tpo.mode === 'point' ? tpo.point : tpo.mode === 'edge' && (tpo.side || tpo.edge)));
    const termEdges = placeTerm && tpo.mode === 'edge'
      ? (tpo.edge ? [tpo.edge] : T.edges(table, tpo.side)).map(e => ({ ...e, len: Math.hypot(e.x1 - e.x0, e.y1 - e.y0) })) : [];
    // Is a terminal on some track centered near the chosen edge (running along it) or point?
    function terminalPlaced(pieces, start) {
      const N = termWithin, tol = 0.35;
      const res = G.computeAll({ start, pieces }, byId, K * 2);
      for (const p of res.placed) {
        if (!p.def.terminal) continue;
        const c = G.pointAt(p.pose, p.def, p.dir, 0.5, 0);
        if (tpo.mode === 'point') {
          if (Math.hypot(c.x - tpo.point.x, c.y - tpo.point.y) <= N + tol) return true;
          continue;
        }
        for (const e of termEdges) {
          const ux = (e.x1 - e.x0) / e.len, uy = (e.y1 - e.y0) / e.len;
          if (Math.abs(Math.sin(p.pose.h * G.DEG) * ux - Math.cos(p.pose.h * G.DEG) * uy) > 0.02) continue; // not along the edge
          const along = (c.x - e.x0) * ux + (c.y - e.y0) * uy, dist = -((c.x - e.x0) * e.nx + (c.y - e.y0) * e.ny);
          if (along >= -tol && along <= e.len + tol && dist >= half - tol && dist <= half + N + tol) return true;
        }
      }
      return false;
    }
    const fail = (msg, extra) => { setTimeout(() => cb.done({ results: [], error: msg, ...extra }), 0); return { cancel() {} }; };

    const termIdx = defs.findIndex(d => d.terminal);
    if (opts.requireTerminal && termIdx < 0) return fail('No terminal track piece in the inventory.');
    if (placeTerm && tpo.mode === 'edge' && !termEdges.length) return fail(`The table has no ${tpo.side} edge.`);
    if (placeTerm && tpo.edge && T.distanceToEdge(table, (tpo.edge.x0 + tpo.edge.x1) / 2, (tpo.edge.y0 + tpo.edge.y1) / 2) > 0.05) return fail('The picked terminal edge is no longer an edge of the table: pick it again.');
    if (placeTerm && tpo.mode === 'point' && !T.contains(table, tpo.point.x, tpo.point.y)) return fail('The terminal point is off the table: pick it again.');
    if (tb.w <= G.TRACK.width || tb.h <= G.TRACK.width || !defs.length) return fail('Nothing to search: check table size and inventory.');

    // Lanes: K parallel tracks; the search lays the inner track of a counter-clockwise
    // loop, and each move also uses the matching piece of every outer track (curves
    // 3" larger turning left, 3" smaller turning right).
    const K = nTracks;
    function needsFor(i, dir) {
      const d = defs[i], out = {};
      for (let k = 0; k < K; k++) {
        let j = i;
        if (d.kind === 'curve' && k) {
          const r = d.radius + G.TRACK.width * k * dir;
          j = defs.findIndex(c => c.kind === 'curve' && Math.abs(c.radius - r) < 0.01 && Math.abs(c.angle - d.angle) < 0.01);
          if (j < 0 || r <= half) return null;
        }
        out[j] = (out[j] || 0) + 1;
      }
      return Object.entries(out).map(([j, n]) => [+j, n]);
    }

    // Moves used while wandering: straights and curves (crossovers are placed explicitly).
    const moves = [];
    defs.forEach((d, i) => {
      if (d.kind === 'crossover') return;
      for (const dir of d.kind === 'curve' ? [1, -1] : [1]) {
        const needs = needsFor(i, dir);
        if (needs) moves.push({ i, dir, needs });
      }
    });
    if (opts.requireTerminal && defs[termIdx].owned < K) {
      return fail(`Each track needs its own terminal: ${K * 2} lanes need ${K} terminal straights and the inventory has ${defs[termIdx].owned}. Add terminals or uncheck "Must include a terminal track".`);
    }
    if (!moves.length) return fail(K > 1 ? `No pieces can be repeated on ${K} parallel tracks: the outer tracks need curves 3" larger than the inner ones.` : 'The inventory needs straights or curves.');
    // Closing tails of up to 4 moves; 3 when there are many move types, so the
    // lookup table (moves^length entries per heading) stays quick to build.
    const TAIL_LEN = moves.length > 18 ? 3 : 4;
    const xDefs = opts.allowCrossovers && K === 1 ? defs.map((d, i) => i).filter(i => defs[i].kind === 'crossover') : [];
    const isX = defs.map(d => d.kind === 'crossover');
    // Restarts take turns between the search modes; bridge loops get more turns.
    const modeCycle = ['loop'];
    if (maxBridges) modeCycle.push('b');
    if (xDefs.length) modeCycle.push('x');
    if (maxBridges) modeCycle.push('b');

    // The search tries moves in a random order whatever the goal: wide exploration
    // finds bigger layouts than steering toward the goal does.
    const orderMoves = () => shuffle(moves.map((_, k) => k));

    const chords = defs.map((d, i) => (isX[i] ? 0 : G.chord(d)));
    const angles = defs.map(d => (d.kind === 'curve' ? d.angle : 0));
    const lengths = defs.map(G.pieceLength);
    const byChord = defs.map((_, i) => i).sort((a, b) => chords[b] - chords[a]);
    const byAngle = defs.map((_, i) => i).filter(i => angles[i] > 0).sort((a, b) => angles[b] - angles[a]);
    const lens = defs.map((d, i) => (isX[i] ? 0 : G.pieceLength(d)));
    const ones = defs.map((_, i) => (isX[i] ? 0 : 1));
    const byLen = defs.map((_, i) => i).sort((a, b) => lens[b] - lens[a]);
    const counts = defs.map(d => d.owned);
    const needsOf = mv => mv.needs || (mv.needs = needsFor(mv.i, mv.dir) || [[mv.i, 1]]);
    const canTake = mv => needsOf(mv).every(([j, n]) => counts[j] >= n);
    const take = mv => { for (const [j, n] of needsOf(mv)) counts[j] -= n; };
    const give = mv => { for (const [j, n] of needsOf(mv)) counts[j] += n; };

    function cap(sorted, values, slots) {
      let s = 0, left = slots;
      for (const i of sorted) {
        if (left <= 0) break;
        const take = Math.min(counts[i], left);
        s += take * values[i]; left -= take;
      }
      return s;
    }

    // Relative sample cache keyed by piece/direction/heading.
    const cache = new Map();
    function rel(i, dir, h) {
      const key = i * 2 + (dir > 0 ? 0 : 1) + ':' + Math.round(h * 100);
      let c = cache.get(key);
      if (!c) {
        const pose = { x: 0, y: 0, h };
        const pts = G.samples(pose, defs[i], dir, STEP, 0);
        const end = G.advance(pose, defs[i], dir);
        const xs = new Float64Array(pts.length), ys = new Float64Array(pts.length), hs = new Float64Array(pts.length);
        const n = pts.length - 1, turnBy = G.isCurve(defs[i]) ? dir * defs[i].angle : 0;
        pts.forEach((p, k) => { xs[k] = p.x; ys[k] = p.y; hs[k] = h + (n ? (turnBy * k) / n : 0); });
        c = { xs, ys, hs, n, ex: end.x, ey: end.y, dh: end.h - h };
        cache.set(key, c);
      }
      return c;
    }

    // The search works relative to the start pose (origin, heading 0); each restart
    // picks a new start somewhere on the table and maps samples into table space.
    const S = { x: 0, y: 0, h: 0, c: 1, s: 0 };
    const setHeading = h => {
      S.h = G.normDeg(h);
      const r9 = v => Math.round(v * 1e9) / 1e9; // exact 0 / ±1 at right angles
      S.c = r9(Math.cos(S.h * G.DEG)); S.s = r9(Math.sin(S.h * G.DEG));
    };
    // Start headings: right angles, plus the directions of the table's straight edges
    // (so track can run along a rotated or angled section), weighted by edge length.
    const headOffsets = (() => {
      const w = new Map();
      let total = 0;
      for (const e of T.edges(table)) {
        const len = Math.hypot(e.x1 - e.x0, e.y1 - e.y0);
        if (len < 6) continue; // short pieces of curved edges
        let a = ((Math.atan2(e.y1 - e.y0, e.x1 - e.x0) / G.DEG) % 90 + 90) % 90;
        a = Math.round(a * 2) / 2;
        if (a < 0.5 || a > 89.5) a = 0;
        w.set(a, (w.get(a) || 0) + len); total += len;
      }
      // Keep the right-angle grid in play even on a fully rotated table.
      w.set(0, Math.max(w.get(0) || 0, 0.25 * total));
      return [...w.entries()];
    })();
    const headWeight = headOffsets.reduce((a, [, l]) => a + l, 0);
    function randomHeading() {
      let u = Math.random() * headWeight, off = 0;
      for (const [a, l] of headOffsets) { if (u <= l) { off = a; break; } u -= l; }
      return off + 90 * ((Math.random() * 4) | 0);
    }
    function pickStart() {
      if (placeTerm && mode !== 'x') return pickTermStart();
      if (guided && Math.random() < 0.7 && pickGuidedStart()) return true;
      for (let k = 0; k < 400; k++) {
        const x = tb.minX + Math.random() * tb.w, y = tb.minY + Math.random() * tb.h;
        if (!T.fitsTrack(table, x, y, half)) continue;
        S.x = Math.round(x * 4) / 4; S.y = Math.round(y * 4) / 4;
        setHeading(randomHeading());
        if (onTable(0, 0)) return true;
      }
      return false;
    }
    // Terminal placement: the loop starts with the terminal, so put the start where
    // the terminal (of the outermost track) is near the chosen edge or point.
    function pickTermStart() {
      const tp = opts.terminalAt, N = termWithin, L = lengths[termIdx];
      const total = termEdges.reduce((a, e) => a + e.len, 0);
      for (let k = 0; k < 400; k++) {
        let cx, cy, h;
        if (tp.mode === 'point') {
          const a = Math.random() * 2 * Math.PI, r = N * Math.sqrt(Math.random());
          cx = tp.point.x + r * Math.cos(a); cy = tp.point.y + r * Math.sin(a);
          h = randomHeading();
        } else {
          if (!total) return false;
          let u = Math.random() * total, e = termEdges[0];
          for (const g of termEdges) { if (u <= g.len) { e = g; break; } u -= g.len; }
          const f = u / e.len, t = half + 0.2 + Math.random() * (N - 0.2);
          cx = e.x0 + (e.x1 - e.x0) * f - e.nx * t; cy = e.y0 + (e.y1 - e.y0) * f - e.ny * t;
          // Travel with the edge on the right: the outside of a counter-clockwise loop.
          h = G.normDeg(Math.atan2(e.ny, e.nx) / G.DEG + 90);
          if (K === 1 && Math.random() < 0.5) h = G.normDeg(h + 180);
        }
        setHeading(h);
        const c = S.c, s = S.s;
        // Shift from the outermost track (right of travel) to the inner one, then back
        // to the terminal's start.
        const off = G.TRACK.width * (K - 1);
        const x = cx - s * off - c * (L / 2), y = cy + c * off - s * (L / 2);
        if (!T.fitsTrack(table, x, y, half)) continue;
        S.x = Math.round(x * 4) / 4; S.y = Math.round(y * 4) / 4;
        if (onTable(0, 0)) return true;
      }
      return false;
    }

    // Precomputed fit grid (0.25" cells, tested with a slightly larger radius so the
    // lookup is conservative).
    const GR = 0.25, gw = Math.ceil(tb.w / GR) + 1, gh = Math.ceil(tb.h / GR) + 1;
    const fitGrid = new Uint8Array(gw * gh);
    const keepOut = (table.anchors || []).filter(a => a.kind === 'avoid' || a.kind === 'encircle');
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
      const x = tb.minX + i * GR, y = tb.minY + j * GR, rr = half + G.TRACK.width * (K - 1) + GR * 0.71;
      fitGrid[j * gw + i] = T.fitsTrack(table, x, y, rr) && !keepOut.some(a => Math.hypot(x - a.x, y - a.y) < a.r + rr) ? 1 : 0;
    }

    // Using the whole table (docs/TABLE-COVERAGE-DESIGN.md): sections to reach halfway
    // into, anchors to touch or encircle. 'prefer' steers half the restarts and ranks
    // fuller layouts first; 'require' steers every restart and keeps only layouts that
    // meet every target.
    const covMode = opts.coverage === 'require' || opts.coverage === 'prefer' ? opts.coverage : 'off';
    const cover = root.SlotCover ? root.SlotCover.build(table, K) : null;
    const covOn = !!(cover && cover.targets.length && covMode !== 'off');
    const mustAll = covOn && covMode === 'require';
    let REACH = covOn ? cover.reachBits : 0;
    const reachTargets = covOn ? cover.targets.filter(t => t.goal) : [];
    const encTargets = covOn ? cover.targets.filter(t => t.kind === 'encircle') : [];
    const vis = new Uint32Array(maxPieces + 3);   // targets reached, per search depth
    let guided = false, homeField = null, plan = [];
    const covNotes = cover ? cover.notes.slice() : [];
    if (covOn && cover.minLoop) {
      const budget = cap(byLen, lens, maxPieces);
      if (cover.minLoop * 0.9 > budget) {
        const msg = `Reaching every part of the table needs at least about ${Math.round(cover.minLoop)}" (${(cover.minLoop / 12).toFixed(1)} ft) of track; ` +
          `the pieces allowed (max ${maxPieces}) give at most ${Math.round(budget)}". Add track, raise the maximum pieces, or drop a section or anchor.`;
        if (mustAll) return fail(msg, { coverageShort: true });
        covNotes.push(msg);
      }
    }
    // Extending an existing layout (docs/LAYOUT-EXTEND-DESIGN.md).
    const ext = opts.extend ? initExtend() : null;
    if (ext && ext.error) return fail(ext.error);
    if (ext && ext.space) { REACH |= ext.space.bit; reachTargets.push(ext.space); }

    // World position of a point given relative to the start pose.
    const wx = (rx, ry) => S.x + S.c * rx - S.s * ry, wy = (rx, ry) => S.y + S.s * rx + S.c * ry;
    // Coverage of a closed layout (the inner track's centre line).
    function coverageOf(placed) {
      return root.SlotCover.measure(cover, root.SlotCover.centreLine(placed));
    }
    // Start inside a target: a goal cell of a section or touch anchor, or beside an
    // encircle anchor heading around it (loops turn counter-clockwise).
    function pickGuidedStart() {
      const all = reachTargets.length + encTargets.length;
      for (let k = 0; k < 60; k++) {
        const u = (Math.random() * all) | 0;
        let x, y, h;
        if (u < reachTargets.length) {
          const t = reachTargets[u], c = t.goal[(Math.random() * t.goal.length) | 0];
          x = cover.minX + (c % cover.cw) * root.SlotCover.CG + (Math.random() - 0.5);
          y = cover.minY + ((c / cover.cw) | 0) * root.SlotCover.CG + (Math.random() - 0.5);
          h = randomHeading();
        } else {
          const a = encTargets[u - reachTargets.length], th = Math.random() * 2 * Math.PI;
          const rho = a.r + half + G.TRACK.width * (K - 1) + 1 + Math.random() * 8;
          x = a.x + rho * Math.cos(th); y = a.y + rho * Math.sin(th);
          h = th / G.DEG + 90;
        }
        S.x = Math.round(x * 4) / 4; S.y = Math.round(y * 4) / 4;
        setHeading(h);
        if (onTable(0, 0)) return true;
      }
      return false;
    }
    // Move order at depth d: on guided restarts, toward the nearest target not yet
    // reached (then back toward the start), with some randomness.
    const NOISE = 10;
    function orderAt(d) {
      if (!guided) return orderMoves();
      const unmet = REACH & ~vis[d];
      const sc0 = moves.map((mv, k) => {
        const r = rel(mv.i, mv.dir, ph[d]), ex = px[d] + r.ex, ey = py[d] + r.ey;
        const X = wx(ex, ey), Y = wy(ex, ey), c = cover.cellAt(X, Y);
        let v = Infinity, field = null;
        if (c >= 0) {
          if (unmet) {
            // The next target on the planned route not yet reached.
            const t = plan.find(q => unmet & q.bit);
            if (t) { v = t.dist[c]; field = t.dist; }
          } else if (homeField) { v = homeField[c]; field = homeField; }
        }
        if (!field) v = unmet ? 1e6 : Math.hypot(ex, ey);
        else if (ALIGN) {
          // Prefer pieces that end heading down the distance field, not across it.
          const g = downhill(field, c);
          if (g) {
            const hw = (S.h + ph[d] + r.dh) * G.DEG;
            v += ALIGN * (1 - (Math.cos(hw) * g[0] + Math.sin(hw) * g[1]));
          }
        }
        return { k, v: (isFinite(v) ? v : 1e6) + Math.random() * NOISE };
      });
      return sc0.sort((a, b) => a.v - b.v).map(o => o.k);
    }
    const ALIGN = 12;                 // inches of penalty for a piece ending at right angles to the way
    // Unit vector (world) toward falling distance in a field, from the cell's neighbours.
    function downhill(field, c) {
      const cw = cover.cw, i = c % cw, j = (c / cw) | 0, f0 = field[c];
      let gx = 0, gy = 0;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        if (!ox && !oy) continue;
        const ni = i + ox, nj = j + oy;
        if (ni < 0 || nj < 0 || ni >= cw || nj >= cover.ch) continue;
        const f = field[nj * cw + ni];
        if (!isFinite(f)) continue;
        const drop = (f0 - f) / Math.hypot(ox, oy);
        gx += drop * ox; gy += drop * oy;
      }
      const L = Math.hypot(gx, gy);
      return L > 1e-9 ? [gx / L, gy / L] : null;
    }
    const onTable = (rx, ry) => {
      const i = Math.round((S.x + S.c * rx - S.s * ry - tb.minX) / GR), j = Math.round((S.y + S.s * rx + S.c * ry - tb.minY) / GR);
      return i >= 0 && j >= 0 && i < gw && j < gh && fitGrid[j * gw + i] === 1;
    };

    // Search state, indexed by depth.
    const D = maxPieces + 2;
    let maxChain = maxPieces;   // chain length limit (one more for a figure-8's second crossover pass)
    const px = new Float64Array(D), py = new Float64Array(D), ph = new Float64Array(D);
    const turn = new Float64Array(D), sLen = new Float64Array(D), sc = new Int32Array(D);
    const phase = new Int8Array(D), consumed = new Uint8Array(D);
    const orders = new Array(D), idx = new Int32Array(D), seq = new Array(D);
    // Sample buffer: room for the longest piece at every depth, whatever its length.
    const maxSamples = Math.max(1, ...defs.map(d => G.sampleCount(d, STEP)));
    const cap2 = D * maxSamples + 1;
    const sx = new Float64Array(cap2), sy = new Float64Array(cap2), ss = new Float64Array(cap2), sh = new Float64Array(cap2), sOwn = new Int32Array(cap2);
    // Bridge crossings made so far (a stack: crN[d] of them are in use at depth d).
    const crN = new Int32Array(D), crX = new Float64Array(64), crY = new Float64Array(64);
    const MERGE2 = (12 + 3 * K) ** 2, BRIDGE_GAP = rampLen + 3 * K + 3;
    let grid = new Map();
    let depth = -1;

    // Current search mode: 'loop', 'b' (loop that may bridge over itself) or 'x' (figure-8); for 'x', the targets of phase 0
    // (start poses of the crossover's second pass).
    let mode = 'loop', xIdx = -1, bTargets = [];
    const LOOP_TARGET = [{ x: 0, y: 0, turns: [360] }];
    const X_CLOSE_TARGET = [{ x: 0, y: 0, turns: [0, 360, -360] }];
    // A loop that crosses itself turns 0° (figure-8) or 720° (curl) in all, or 360° with two crossings.
    const B_TARGET = [{ x: 0, y: 0, turns: [0, 360, 720] }];
    let extTarget = null;   // extending: close with the original loop's total turn
    const targetsAt = d => extTarget || (mode === 'loop' ? LOOP_TARGET : mode === 'b' ? B_TARGET : phase[d] ? X_CLOSE_TARGET : bTargets);

    const cellKey = (cx, cy) => (cx * 73856093) ^ (cy * 19349663);
    function gridAdd(j) {
      const k = cellKey(Math.floor(sx[j] / CELL), Math.floor(sy[j] / CELL));
      let a = grid.get(k);
      if (!a) grid.set(k, (a = []));
      a.push(j);
    }

    const found = new Map();
    let nodes = 0, restartNodes = 0, restarts = 0, cancelled = false;
    const t0 = performance.now();
    const minD2 = (G.TRACK.width - 0.1) ** 2;

    function record(d, lastMove, total) {
      if (ext) { recordExt(d, lastMove); return; }
      const s = seq.slice(0, d).concat([lastMove]);
      if (opts.requireTerminal && !s.some(m => m.i === termIdx)) return;
      if (placeTerm && !terminalPlaced(s.map(m => ({ defId: defs[m.i].id, dir: m.dir })), { x: S.x, y: S.y, h: S.h })) return;
      const pairs = s.filter(m => isX[m.i]).length / 2, count = s.length - pairs;
      if (count < minPieces || count > maxPieces) return;
      const score = goal === 'count' ? count : total;
      if (goal !== 'any' && score < best - margin(best)) return;
      const start = { x: S.x, y: S.y, h: S.h };
      let ev = null;
      if (K > 1 || mode === 'b') {
        const key = shapeKey(s, defs);
        if (found.has(key) && goal === 'any') return;
        ev = evaluate(s.map(m => ({ defId: defs[m.i].id, dir: m.dir })), start, pairs);
        if (!ev) return;
      }
      let cov = null;
      if (cover && cover.targets.length) {
        const placed = ev ? ev.res.base.placed : G.computeLayout({ start, pieces: s.map(m => ({ defId: defs[m.i].id, dir: m.dir })) }, byId).placed;
        cov = coverageOf(placed);
        if (!cov.all && mode === 'loop' && !pairs && REACH) addNear(s, start, cov);
        if (mustAll && !cov.all) return;
      }
      // Raise the best only for a layout that passed every check and was stored;
      // otherwise a rejected layout could hide all the real ones at the end.
      if (addResult(s, total, start, ev, cov) && goal !== 'any' && score > best) best = score;
    }

    // Same-shape layouts collapse to one result; keep the one that scores better
    // (e.g. a 9" straight split into 6" + 3" has the same shape but more pieces).
    function addResult(s, total, start, ev, cov) {
      const key = shapeKey(s, defs);
      const old = found.get(key);
      if (old) {
        const pairs = s.filter(m => isX[m.i]).length / 2;
        const better = goal === 'count' ? s.length - pairs > old.count - old.crossovers : total > old.length + 0.01;
        if (!better) return false;
      } else if (found.size >= maxKeep) return false;
      found.set(key, {
        pieces: ev ? ev.pieces : s.map(m => ({ defId: defs[m.i].id, dir: m.dir })),
        start,
        length: total,
        count: s.length,
        crossovers: s.filter(m => isX[m.i]).length / 2,
        bridges: ev ? ev.bridges : 0,
        cover: cov ? { met: cov.met.length, total: cov.total, missed: cov.missed.map(t => t.label) } : null,
      });
      return true;
    }

    // Try to place move `mv` at depth d (state for depth d must be current).
    // `partner` is the depth of the crossover pass this move crosses (or -1); such a
    // pass uses no extra inventory and may overlap its partner.
    // Returns 0 = rejected, 1 = closes the layout, 2 = committed into depth d+1.
    function place(d, mv, partner) {
      if (partner < 0 && !canTake(mv)) return 0;
      const r = rel(mv.i, mv.dir, ph[d]);
      const x0 = px[d], y0 = py[d];
      const nx = x0 + r.ex, ny = y0 + r.ey, nt = turn[d] + r.dh;

      // The whole track width must stay on the table.
      for (let k = 1; k <= r.n; k++) if (!onTable(x0 + r.xs[k], y0 + r.ys[k])) return 0;
      // Targets reached so far, with this piece.
      let m = vis[d];
      if (REACH) for (let k = 1; k <= r.n; k++) m |= cover.maskAt(wx(x0 + r.xs[k], y0 + r.ys[k]), wy(x0 + r.xs[k], y0 + r.ys[k]));

      // Closing (only toward the start pose, in the final phase).
      const targets = targetsAt(d);
      const final = mode !== 'x' || phase[d] === 1;
      const dist0 = Math.hypot(nx, ny);
      const closes = final && dist0 < POS_TOL && targets[0].turns.some(t => Math.abs(nt - t) < 0.5);
      // (A closing loop that misses a target is still recorded under Require: it is
      // kept only as a near miss to reroute.) A rerouted loop must keep what it met
      // and reach the target it was rerouted for.
      if (closes && seedNeed && !mustAll && (m & seedNeed) !== seedNeed) return 0;

      if (!closes) {
        // Must still be able to reach a target pose with a matching total turn.
        if (partner < 0) take(mv);
        const slots = maxChain - d - 1;
        const tc = cap(byAngle, angles, slots) + 0.5, rc = cap(byChord, chords, slots) + POS_TOL;
        if (partner < 0) give(mv);
        let ok = false;
        for (const tg of targets) {
          if (Math.hypot(nx - tg.x, ny - tg.y) > rc) continue;
          if (tg.turns.some(t => Math.abs(t - nt) <= tc)) { ok = true; break; }
        }
        if (!ok) return 0;
        // Require: the pieces left must be able to reach every missing target and
        // get back to the start (walking distances, with a little slack for the grid).
        const unmet = (mustAll ? REACH : seedNeed) & ~m;
        if (unmet) {
          if (partner < 0) take(mv);
          const lenCap = cap(byLen, lens, maxChain - d - 1);
          if (partner < 0) give(mv);
          const X = wx(nx, ny), Y = wy(nx, ny);
          for (const t of reachTargets) {
            if (!(unmet & t.bit)) continue;
            if ((cover.distAt(t, X, Y) + t.home) * 0.9 - 3 > lenCap) return 0;
          }
        }
      }

      // Skip branches that can no longer reach the piece minimum.
      const s0 = sLen[d], segLen = lengths[mv.i];
      if (!closes && minPieces) {
        if (partner < 0) take(mv);
        const used = d + 1 - (mode === 'x' && (phase[d] || partner >= 0) ? 1 : 0);
        const ok = used + cap(byLen, ones, maxChain - d - 1) >= minPieces;
        if (partner < 0) give(mv);
        if (!ok) return 0;
      }

      // Collision check of the new piece's samples against the track laid so far.
      const base = sc[d];
      const nearStart = dist0 < ARC_GAP;
      let ncr = crN[d];
      for (let k = 1; k <= r.n && !prefixing; k++) {
        const qx = x0 + r.xs[k], qy = y0 + r.ys[k], qs = s0 + (segLen * k) / r.n;
        const cx = Math.floor(qx / CELL), cy = Math.floor(qy / CELL);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
          const a = grid.get(cellKey(cx + ox, cy + oy));
          if (!a) continue;
          for (let m = 0; m < a.length; m++) {
            const j = a[m];
            if (j >= base) continue;
            if (sOwn[j] === partner) continue;
            if (qs - ss[j] < ARC_GAP) continue;
            const dx = qx - sx[j], dy = qy - sy[j];
            if (dx * dx + dy * dy >= minD2) continue;
            if (nearStart && ss[j] < ARC_GAP && qx * qx + qy * qy < ARC_GAP * ARC_GAP) continue;
            if (mode !== 'b') return 0; // collision
            // An extension may not cross itself; a fill with More detail may (its loop).
            if (ext && sOwn[j] >= extP && ext.fill !== 'more') return 0;
            // ...and needs room for ramps from where it leaves the kept track and back to it,
            // unless it passes under kept track raised well above that end.
            // (A fill's own crossing is checked when its heights are worked out.)
            if (ext && sOwn[j] < extP) {
              const nearA = qs - sLen[extP] < rampLen + 6, nearB = qx * qx + qy * qy < (rampLen + 6) ** 2;
              if ((nearA || nearB) && !(ext.zLow[sOwn[j]] >= H + Math.max(nearA ? ext.zA : 0, nearB ? ext.zB : 0) - 0.01)) return 0;
            }
            // Bridge mode: allowed if it crosses steeply, far enough along the track for
            // a ramp, at an existing crossing or as a new one within the limit.
            const da = Math.abs(G.normDeg(r.hs[k] - sh[j])) % 180;
            if (Math.min(da, 180 - da) < MIN_X_ANGLE || qs - ss[j] < BRIDGE_GAP) return 0;
            let hit = false;
            for (let c = 0; c < ncr; c++) {
              const ex = qx - crX[c], ey = qy - crY[c];
              if (ex * ex + ey * ey < MERGE2) { hit = true; break; }
            }
            if (!hit) {
              if (ncr >= maxBridges || ncr >= crX.length) return 0;
              crX[ncr] = qx; crY[ncr] = qy; ncr++;
            }
          }
        }
      }

      if (closes) return 1;
      if (d + 1 >= maxChain) return 0;

      if (partner < 0) take(mv);
      consumed[d] = partner < 0 ? 1 : 0;
      seq[d] = mv;
      const d1 = d + 1;
      let w = base;
      for (let k = 1; k <= r.n; k++) {
        sx[w] = x0 + r.xs[k]; sy[w] = y0 + r.ys[k]; ss[w] = s0 + (segLen * k) / r.n; sh[w] = r.hs[k]; sOwn[w] = d;
        gridAdd(w); w++;
      }
      sc[d1] = w; sLen[d1] = s0 + segLen; crN[d1] = ncr;
      px[d1] = nx; py[d1] = ny; ph[d1] = ph[d] + r.dh; turn[d1] = nt; vis[d1] = m;
      phase[d1] = phase[d];
      return 2;
    }

    // Closing tails: every sequence of up to TAIL_LEN moves, indexed by start heading,
    // total turn and displacement.
    const tailTables = new Map();
    function tailTable(h) {
      const hk = Math.round(h * 100);
      let tbl = tailTables.get(hk);
      if (tbl) return tbl;
      tbl = new Map();
      const path = [];
      (function rec(x, y, hh, t) {
        if (path.length) {
          const k = Math.round(t * 10) + '|' + Math.round(x / Q) + '|' + Math.round(y / Q);
          let a = tbl.get(k);
          if (!a) tbl.set(k, (a = []));
          if (a.length < 8) a.push(path.slice());
        }
        if (path.length >= TAIL_LEN) return;
        for (let m = 0; m < moves.length; m++) {
          const r = rel(moves[m].i, moves[m].dir, hh);
          path.push(m);
          rec(x + r.ex, y + r.ey, hh + r.dh, t + r.dh);
          path.pop();
        }
      })(0, 0, h, 0);
      tailTables.set(hk, tbl);
      return tbl;
    }

    // Candidate tails from depth d to the target pose (tx, ty) with total turn `tt`.
    function* tailsTo(d, tx, ty, tt) {
      const tbl = tailTable(ph[d]);
      const kt = Math.round((tt - turn[d]) * 10);
      const kx = Math.round((tx - px[d]) / Q), ky = Math.round((ty - py[d]) / Q);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
        const list = tbl.get(kt + '|' + (kx + ox) + '|' + (ky + oy));
        if (list) for (const tail of list) if (d + tail.length <= maxChain) yield tail;
      }
    }

    function undoCounts(from, to) {
      for (let k = from; k < to; k++) if (consumed[k]) give(seq[k]);
    }

    // Try tails that close the layout from depth d (final phase).
    function tryClosingTails(d) {
      for (const tt of targetsAt(d)[0].turns) {
        for (const tail of tailsTo(d, 0, 0, tt)) {
          let dd = d;
          for (let k = 0; k < tail.length; k++) {
            const mv = moves[tail[k]];
            const st = place(dd, mv, -1);
            if (st === 1 && k === tail.length - 1) { record(dd, mv, sLen[dd] + lengths[mv.i]); break; }
            if (st !== 2) break;
            dd++;
          }
          undoCounts(d, dd);
          if (found.size >= maxKeep) return;
        }
      }
    }

    // Figure-8 phase 0: try tails from depth d to the start of the crossover's second
    // pass. On success the tail and the pass are committed onto the search stack and
    // the search continues in phase 1 from there.
    function tryCrossing(d) {
      for (const tg of bTargets) {
        for (const tt of tg.turns) {
          for (const tail of tailsTo(d, tg.x, tg.y, tt)) {
            let dd = d, ok = true;
            for (let k = 0; k < tail.length && ok; k++) {
              if (place(dd, moves[tail[k]], -1) === 2) dd++; else ok = false;
            }
            if (ok && (Math.hypot(px[dd] - tg.x, py[dd] - tg.y) > POS_TOL || Math.abs(turn[dd] - tt) > 0.5)) ok = false;
            if (ok) {
              phase[dd] = 1;
              ok = place(dd, { i: xIdx, dir: 1 }, 0) === 2;
            }
            if (!ok) { undoCounts(d, dd); continue; }
            for (let k = d; k <= dd; k++) { orders[k] = []; idx[k] = 0; }
            depth = dd + 1;
            tryClosingTails(depth);
            orders[depth] = orderAt(depth); idx[depth] = 0;
            return true;
          }
        }
      }
      return false;
    }

    // ---- Rerouting near misses (docs/TABLE-COVERAGE-DESIGN.md, follow-up) ----------
    // Closed layouts that pass every check but miss a target. A seeded restart keeps
    // such a loop in place except a run of pieces next to a missed target, and
    // searches a new path for the gap, steered through that target.
    const near = new Map(), NEAR_MAX = 80, SEED_P = 0.5;
    const moveAt = new Map();
    function addNear(s, start, cov) {
      const key = shapeKey(s, defs);
      if (near.has(key) || !cov.missed.some(t => t.goal)) return;
      if (near.size >= NEAR_MAX) {
        // Drop one of the least complete.
        let worst = null;
        for (const [k, e] of near) if (!worst || e.met < worst[1].met) worst = [k, e];
        if (worst[1].met > cov.met.length) return;
        near.delete(worst[0]);
      }
      near.set(key, { seq: s.slice(), start: { ...start }, met: cov.met.length, mask: cov.mask, missed: cov.missed.filter(t => t.goal) });
    }
    function seedRestart() {
      if (!moveAt.size) moves.forEach((m, k) => moveAt.set(m.i + '|' + m.dir, k));
      // Pick a near miss, favouring the more complete.
      const list = [...near.values()];
      let tot = 0;
      for (const e of list) tot += (e.met + 1) ** 2;
      let u = Math.random() * tot, e = list[0];
      for (const x of list) { u -= (x.met + 1) ** 2; if (u <= 0) { e = x; break; } }
      const n = e.seq.length, t = e.missed[(Math.random() * e.missed.length) | 0];
      const placed = G.computeLayout({ start: e.start, pieces: e.seq.map(m => ({ defId: defs[m.i].id, dir: m.dir })) }, byId).placed;
      if (placed.length !== n) return false;
      // The piece closest (walking distance) to the missed target.
      let c = 0, cd = Infinity;
      placed.forEach((p, k) => {
        const q = G.pointAt(p.pose, p.def, p.dir, 0.5, 0), d = cover.distAt(t, q.x, q.y);
        if (d < cd) { cd = d; c = k; }
      });
      const w = Math.min(n - 3, 2 + ((Math.random() * 7) | 0));
      if (w < 2) return false;
      const a = (c - ((Math.random() * w) | 0) + n) % n;
      const cut = new Set();
      for (let k = 0; k < w; k++) cut.add((a + k) % n);
      if (opts.requireTerminal && [...cut].some(k => e.seq[k].i === termIdx)) return false;
      const b = (a + w) % n, p0 = placed[b].pose;
      S.x = p0.x; S.y = p0.y; setHeading(p0.h);
      mode = 'loop';
      maxChain = maxPieces;
      vis[0] = REACH ? cover.maskAt(S.x, S.y) : 0;
      for (const q of reachTargets) q.home = cover.distAt(q, S.x, S.y);
      homeField = cover.fieldFrom(S.x, S.y);
      plan = [t];
      seedNeed = (e.mask | t.bit) & REACH;
      let d = 0;
      for (let k = 0; k < n - w; k++) {
        const m = e.seq[(b + k) % n], mi = moveAt.get(m.i + '|' + m.dir);
        if (mi === undefined || place(d, moves[mi], -1) !== 2) return false;
        orders[d] = []; idx[d] = 0; d++;
      }
      depth = d;
      seeded++;
      tryClosingTails(depth);
      orders[depth] = orderAt(depth); idx[depth] = 0;
      return true;
    }
    let seeded = 0, seedNeed = 0;

    // ---- Extending an existing layout (docs/LAYOUT-EXTEND-DESIGN.md) -----------------
    // Every restart keeps the layout except a window of 4-12 pieces, lays the kept
    // pieces as a fixed prefix (in place, heights kept) and searches a new path for
    // the gap. Heights of the new path are worked out when it closes.
    let prefixing = false, extP = 0, extWin = null, curlAt = Infinity, curlD = -1;
    const EXT_MIN = 4, EXT_MAX = 12;   // pieces taken out at the break
    // Filling a gap (docs/GAP-FILL-DESIGN.md) is an extension with nothing cut: the
    // chain from the gap's far end round to its near end is the fixed prefix.
    function initExtend() {
      const e = opts.extend, base = e.pieces || [], fill = e.fill || null;
      const di = Object.fromEntries(defs.map((d, i) => [d.id, i])), dm = Object.fromEntries(defs.map(d => [d.id, d]));
      if (base.length < (fill ? 2 : 4)) return { error: fill ? 'There is too little track to fill a gap in.' : 'There is no layout to extend: build or load a closed loop first.' };
      if (base.some(p => di[p.defId] === undefined)) return { error: 'The layout uses a piece that isn\'t in your inventory (or you own none).' };
      const res = G.computeAll({ start: e.start, pieces: base }, dm, K * 2);
      if (!fill && !res.closed) return { error: 'The layout must be a closed loop to extend it.' };
      if (fill && res.closed) return { error: 'There is no gap to fill: the loop is closed.' };
      for (const [id, u] of Object.entries(res.used)) if (!dm[id] || u > dm[id].owned) return { error: 'The layout already uses more pieces than you own: fix that first.' };
      if (res.missing.size) return { error: 'The outer tracks need curves that aren\'t in your inventory: fix that first.' };
      const an = G.analyze(res, table, settings);
      if (an.off.size || an.overlap.size || an.steep.size || an.unlevel.size || an.unpaired.size || an.unsupported.size || (an.blocked && an.blocked.size)) {
        return { error: `Fix the layout's problems first (see Checks in the status panel), then ${fill ? 'fill the gap' : 'extend it'}.` };
      }
      const placed = res.base.placed, n = placed.length;
      let T0 = 0;
      for (const p of placed) if (p.def.kind === 'curve') T0 += p.dir * p.def.angle;
      // Unused space: usable cells well clear of every track.
      let space = null;
      if (cover) {
        const pts = [];
        for (const p of res.placed) {
          const m = Math.max(1, Math.ceil(G.pieceLength(p.def)));
          for (let k = 0; k <= m; k++) pts.push(G.pointAt(p.pose, p.def, p.dir, k / m, 0));
        }
        const R = 9 + G.TRACK.width, goal = [];
        for (let c = 0; c < cover.usable.length; c++) {
          if (!cover.usable[c]) continue;
          const x = cover.minX + (c % cover.cw) * root.SlotCover.CG, y = cover.minY + ((c / cover.cw) | 0) * root.SlotCover.CG;
          if (pts.every(q => (q.x - x) ** 2 + (q.y - y) ** 2 > R * R)) goal.push(c);
        }
        if (goal.length >= 4) space = root.SlotCover.addTarget(cover, 'space', 'unused table space', goal);
        // Cells the existing track covers (for finding space on its far side).
        var onTrack = new Uint8Array(cover.usable.length), RT = G.TRACK.width * K;
        for (const q of pts) {
          const i0 = Math.round((q.x - cover.minX) / root.SlotCover.CG), j0 = Math.round((q.y - cover.minY) / root.SlotCover.CG), rr = Math.ceil(RT);
          for (let j = j0 - rr; j <= j0 + rr; j++) for (let i = i0 - rr; i <= i0 + rr; i++) {
            if (i < 0 || j < 0 || i >= cover.cw || j >= cover.ch) continue;
            if ((cover.minX + i - q.x) ** 2 + (cover.minY + j - q.y) ** 2 <= RT * RT) onTrack[j * cover.cw + i] = 1;
          }
        }
      }
      const at = fill ? n - 1 : Number.isInteger(e.at) && e.at >= 0 && e.at < n ? e.at : -1;
      // Without a chosen piece, break next to the unused space: pieces by distance to it.
      let near = null;
      if (at < 0 && space) {
        near = placed.map((p, k) => { const q = G.pointAt(p.pose, p.def, p.dir, 0.5, 0); return [k, cover.distAt(space, q.x, q.y)]; })
          .filter(([, d]) => isFinite(d)).sort((x, y) => x[1] - y[1]).map(([k]) => k);
        near = near.slice(0, Math.max(3, Math.ceil(near.length / 4)));
      }
      // A loop's total turn is a multiple of 360 (0 or 720 need a crossing). A fill
      // may close with any of them; More detail only where the new path turns a
      // full 360 more than the least it could (a loop in it).
      const totals = [-720, -360, 0, 360, 720], F0 = Math.min(...totals.map(o => Math.abs(o - T0)));
      const turns = !fill ? null : fill === 'more' ? totals.filter(o => Math.abs(o - T0) >= F0 + 359) : totals;
      return { n, pieces: base.map(p => ({ ...p })), start: { ...e.start }, placed, T0, space, at, near, di, dm, onTrack, across: new Map(), acrossT: null,
        baseLen: res.base.length, tries: 0, fails: 0, fill, turns, startZ: +e.start.z || 0 };
    }
    // Space on the far side of the existing track from piece c: clear cells that are
    // much farther to walk to without crossing the track than with it. Shares one
    // target bit, whose cells change with c (cached).
    function acrossFrom(c) {
      const e = ext;
      if (!cover || !e.onTrack) return null;
      let goal = e.across.get(c);
      if (!goal) {
        const p = e.placed[c], q = G.pointAt(p.pose, p.def, p.dir, 0.5, 0);
        const free = new Uint8Array(cover.usable.length);
        for (let k = 0; k < free.length; k++) {
          if (!cover.usable[k]) continue;
          const x = cover.minX + (k % cover.cw), y = cover.minY + ((k / cover.cw) | 0);
          // The gap at the break joins both sides: unblock around it.
          free[k] = !e.onTrack[k] || (x - q.x) ** 2 + (y - q.y) ** 2 < 144 ? 1 : 0;
        }
        const seed = cover.cellAt(q.x, q.y), far = seed < 0 ? null : root.SlotCover.walk(free, cover.cw, cover.ch, [seed]);
        goal = [];
        if (far) for (let k = 0; k < free.length; k++) {
          if (!free[k] || e.onTrack[k]) continue;
          const x = cover.minX + (k % cover.cw), y = cover.minY + ((k / cover.cw) | 0), eu = Math.hypot(x - q.x, y - q.y);
          if (eu > rampLen + 6 && (!isFinite(far[k]) || far[k] > eu * 1.3 + 12)) goal.push(k);
        }
        e.across.set(c, goal);
      }
      if (goal.length < 4) return null;
      let t = e.acrossT;
      if (!t) {
        t = e.acrossT = root.SlotCover.addTarget(cover, 'across', 'the far side of the track', goal);
        if (!t) return null;
        REACH |= t.bit; reachTargets.push(t);
        t.cur = goal;
      } else if (t.cur !== goal) {
        for (const k of t.cur) cover.cellMask[k] &= ~t.bit;
        for (const k of goal) cover.cellMask[k] |= t.bit;
        t.goal = goal; t.cur = goal; t.dist = root.SlotCover.walk(cover.usable, cover.cw, cover.ch, goal);
      }
      return t;
    }
    function extendRestart() {
      const e = ext, n = e.n;
      e.tries++;
      // A window of 4-12 pieces (fewer on a loop too small for that) around the
      // chosen piece that keeps the terminal and
      // doesn't split a crossover's two passes (a few tries).
      let c, w, a, b, cut = null;
      if (e.fill) { c = n - 1; w = 0; a = 0; b = 0; cut = new Set(); }
      for (let t = 0; t < 12 && !cut; t++) {
        c = e.at >= 0 ? e.at : e.near ? e.near[(Math.random() * e.near.length) | 0] : (Math.random() * n) | 0;
        w = Math.min(n - 3, EXT_MIN + ((Math.random() * (EXT_MAX - EXT_MIN + 1)) | 0));
        if (w < 2) break;
        a = (c - ((Math.random() * w) | 0) + n) % n; b = (a + w) % n;
        cut = new Set();
        for (let k = 0; k < w; k++) cut.add((a + k) % n);
        for (const k of cut) {
          const p = e.placed[k];
          if (p.def.terminal || (p.partner >= 0 && !cut.has(p.partner))) { cut = null; break; }
        }
      }
      if (!cut) { e.fails++; return false; }
      const p0 = e.placed[b].pose;
      S.x = p0.x; S.y = p0.y; setHeading(p0.h);
      mode = maxBridges ? 'b' : 'loop';
      // A path that crosses the loop once turns 360° more or less in all (a curl or a figure-8).
      extTarget = [{ x: 0, y: 0, turns: e.turns || (maxBridges ? [e.T0, e.T0 - 360, e.T0 + 360] : [e.T0]) }];
      maxChain = maxPieces;
      vis[0] = REACH ? cover.maskAt(S.x, S.y) : 0;
      for (const q of reachTargets) q.home = cover.distAt(q, S.x, S.y);
      homeField = cover ? cover.fieldFrom(S.x, S.y) : null;
      plan = e.space ? [e.space] : [];
      // Most restarts must reach the unused space; the rest may stay close. With
      // bridges, a third aim for space on the far side of the track instead.
      seedNeed = e.space && e.fill !== 'plain' && Math.random() < 0.7 ? e.space.bit : 0;
      if (e.fill === 'plain') plan = [];
      // (More detail: most restarts cross the track, which turns a full loop more.)
      const across = maxBridges && e.fill !== 'plain' && Math.random() < (e.fill === 'more' ? 0.6 : 0.35) ? acrossFrom(c) : null;
      if (across) { plan = [across]; seedNeed = across.bit; e.acrossN = (e.acrossN || 0) + 1; }
      const depthOf = new Map();
      let d = 0;
      // Heights at the gap's two ends, and each kept piece's lowest point (by depth).
      e.zA = +e.pieces[(a - 1 + n) % n].z || 0; e.zB = e.fill ? e.startZ : +e.pieces[(b - 1 + n) % n].z || 0;
      e.zLow = [];
      prefixing = true;
      for (let k = 0; k < n - w; k++) {
        const i = (b + k) % n, p = e.pieces[i], pl = e.placed[i];
        e.zLow[d] = Math.min(pl.z0, pl.z1);
        const mv = { i: e.di[p.defId], dir: pl.dir };
        const partner = pl.partner >= 0 && depthOf.has(pl.partner) ? depthOf.get(pl.partner) : -1;
        if (place(d, mv, partner) !== 2) { prefixing = false; e.fails++; return false; }
        depthOf.set(i, d);
        orders[d] = []; idx[d] = 0; d++;
      }
      prefixing = false;
      extP = d; extWin = { a, w, b };
      depth = d;
      // More detail: the search lays a curl (a loop that crosses itself) once the new
      // path is this long (see stepOnce).
      curlAt = e.fill === 'more' ? Math.random() * 72 : Infinity; curlD = -1;
      tryClosingTails(depth);
      orders[depth] = orderAt(depth); idx[depth] = 0;
      return true;
    }
    // A curl from depth d, fixed like the prefix: a short lead-in, curves through
    // 270°, straights across the lead-in (the crossing: the curl rises over its own
    // way in) and 90° more, all one way. Returns the depth after it, or d if it
    // didn't fit.
    function placeCurl(d) {
      const dir = Math.random() < 0.5 ? 1 : -1, d0 = d;
      const straights = moves.filter(m => defs[m.i].kind === 'straight' && !defs[m.i].terminal);
      const curves = moves.filter(m => defs[m.i].kind === 'curve' && m.dir === dir && 90 % defs[m.i].angle === 0);
      if (!straights.length || !curves.length) return d;
      const lay = mv => { if (place(d, mv, -1) !== 2) return false; orders[d] = []; idx[d] = 0; d++; return true; };
      // `len` inches of pieces from `pool` (any that fit on the table).
      const run = (pool, len) => {
        let got = 0;
        for (let t = 0; t < 24 && got < len; t++) {
          const mv = pool[(Math.random() * pool.length) | 0];
          if (!canTake(mv)) continue;
          if (lay(mv)) got += lengths[mv.i];
        }
        return got >= len;
      };
      // `deg` degrees of curves, one size where enough are left (mixed otherwise).
      const turnBy = deg => {
        let left = deg, cv = null;
        for (let t = 0; t < 24 && left > 0.01; t++) {
          if (!cv || !canTake(cv) || defs[cv.i].angle > left + 0.01) {
            const ok = curves.filter(m => canTake(m) && defs[m.i].angle <= left + 0.01);
            if (!ok.length) return false;
            cv = ok[(Math.random() * ok.length) | 0];
          }
          if (!lay(cv)) return false;
          left -= defs[cv.i].angle;
        }
        return left <= 0.01;
      };
      const W = G.TRACK.width * K, R = Math.max(...curves.map(m => defs[m.i].radius));
      // Lead-in, if the new path is still short: clear of the gap's joint, and long
      // enough to get down to the table.
      const lead = W + 3 + ext.zA / gr - (sLen[d] - sLen[extP]);
      let ok = lead <= 0 || run(moves.filter(m => !defs[m.i].terminal), lead);
      if (ok) ok = turnBy(270);
      if (ok) ok = run(straights, R + W + 2 + Math.random() * 9);
      if (ok) ok = turnBy(90);
      if (!ok) { undoCounts(d0, d); return d0; }
      return d;
    }
    // Heights for the new pieces (indexes from P on) of `pieces`, kept pieces keeping
    // theirs: ramps at the max grade down from both ends of the gap and from each
    // crossing. The new path passes over kept track (or under raised track); where it
    // crosses itself (a fill's loop), one pass rises over the other. Returns the
    // candidate piece lists, simplest first.
    function extHeights(pieces, P, zA, zB) {
      const res = G.computeAll({ start: { x: S.x, y: S.y, h: S.h }, pieces }, ext.dm, K * 2);
      if (!res.closed) return [];
      const base = res.base.placed, sAt = [];
      let L = 0;
      for (let k = P; k < base.length; k++) { sAt[k] = L; L += G.pieceLength(base[k].def); }
      const kept = [], fresh = [];
      for (const p of res.placed) {
        const m = Math.max(1, Math.ceil(G.pieceLength(p.def)));
        const bl = G.pieceLength(base[p.index].def);
        for (let k = 0; k <= m; k++) {
          const q = G.pointAt(p.pose, p.def, p.dir, k / m, 0);
          if (p.index < P) kept.push({ x: q.x, y: q.y, z: p.z0 + (p.z1 - p.z0) * (k / m), i: p.index });
          else fresh.push({ x: q.x, y: q.y, s: sAt[p.index] + bl * (k / m) });
        }
      }
      const W = G.TRACK.width + 0.2, hits = [], selfHits = [];
      for (const f of fresh) {
        let zMax = -1, zMin = Infinity;
        for (const q of kept) {
          // Where the gap joins the kept track is not a crossing.
          if ((q.i === P - 1 && f.s < ARC_GAP) || (q.i === 0 && f.s > L - ARC_GAP)) continue;
          if ((q.x - f.x) ** 2 + (q.y - f.y) ** 2 < W * W) { zMax = Math.max(zMax, q.z); zMin = Math.min(zMin, q.z); }
        }
        if (zMax >= 0) hits.push({ s: f.s, zMax, zMin });
        if (ext.fill) for (const g of fresh) {
          if (g.s > f.s - 2 * W && g.s < f.s + 2 * W) continue;
          if (g.s > f.s && (g.x - f.x) ** 2 + (g.y - f.y) ** 2 < W * W) selfHits.push([f.s, g.s]);
        }
      }
      hits.sort((x, y) => x.s - y.s);
      const merge = (list, key) => {
        const out = [];
        for (const h of list) {
          const sp = out[out.length - 1];
          if (sp && h.s - sp.s1 < 4) { sp.s1 = h.s; key(sp, h); } else out.push({ s0: h.s, s1: h.s, ...h });
        }
        return out;
      };
      const spans = merge(hits, (sp, h) => { sp.zMax = Math.max(sp.zMax, h.zMax); sp.zMin = Math.min(sp.zMin, h.zMin); });
      // Self-crossings: the two passes of each, merged by the first pass.
      const selfs = [];
      selfHits.sort((x, y) => x[0] - y[0]);
      for (const [a, b] of selfHits) {
        const c = selfs.find(x => a - x.a1 < 4 && Math.abs(b - x.b1) < 4 + W);
        if (c) { c.a1 = Math.max(c.a1, a); c.b0 = Math.min(c.b0, b); c.b1 = Math.max(c.b1, b); }
        else selfs.push({ a0: a, a1: a, b0: b, b1: b });
      }
      if (spans.length + selfs.length > Math.max(maxBridges, 0)) return [];
      // Level across whole pieces: heights are set at joints and run straight between.
      const ends = [];
      for (let k = P; k < base.length; k++) ends.push([sAt[k], sAt[k] + G.pieceLength(base[k].def)]);
      const level = (s0, s1) => {
        const a0 = s0 - G.TRACK.width, a1 = s1 + G.TRACK.width;
        const inner = ends.filter(([u, v]) => v > a0 && u < a1);
        if (inner.length) return [Math.min(...inner.map(([u]) => u)), Math.max(...inner.map(([, v]) => v))];
        return [Math.max(0, a0), Math.min(L, a1)];
      };
      for (const sp of spans) [sp.s0, sp.s1] = level(sp.s0, sp.s1);
      const sides = selfs.map(c => [level(c.a0, c.a1), level(c.b0, c.b1)]);
      const g = gr, out = [];
      const dist = (s, [u, v]) => (s < u ? u - s : s > v ? s - v : 0);
      const nS = spans.length, nC = sides.length;
      for (let mask = 0; mask < 1 << (nS + nC); mask++) {
        // Kept crossings, bit set: pass under (only below track raised at least the
        // clearance). Self-crossings, bit set: the second pass is the upper one.
        if (spans.some((sp, c) => (mask >> c) & 1 && sp.zMin < H)) continue;
        const ups = sides.map((sd, c) => sd[(mask >> (nS + c)) & 1]), lows = sides.map((sd, c) => sd[1 - ((mask >> (nS + c)) & 1)]);
        const z = s => {
          let v = Math.max(0, zA - g * s, zB - g * (L - s));
          spans.forEach((sp, c) => { if (!((mask >> c) & 1)) v = Math.max(v, sp.zMax + H - g * dist(s, [sp.s0, sp.s1])); });
          for (const u of ups) v = Math.max(v, H - g * dist(s, u));
          return v;
        };
        if (Math.abs(z(0) - zA) > 0.02 || Math.abs(z(L) - zB) > 0.02) continue;
        let ok = true;
        spans.forEach((sp, c) => {
          if (!((mask >> c) & 1)) return;
          for (let s = sp.s0; s <= sp.s1 && ok; s += 1) if (z(s) > sp.zMin - H + 0.01) ok = false;
        });
        // Each self-crossing: the lower pass clears the upper one.
        ups.forEach((u, c) => {
          let top = Infinity;
          for (let s = u[0]; s <= u[1]; s += 1) top = Math.min(top, z(s));
          for (let s = lows[c][0]; s <= lows[c][1] && ok; s += 1) if (z(s) > top - H + 0.01) ok = false;
        });
        if (!ok) continue;
        out.push({ bridges: nS + nC, pieces: pieces.map((p, k) => {
          if (k < P) return { ...p };
          const v = k === pieces.length - 1 ? zB : Math.round(z(sAt[k] + G.pieceLength(base[k].def)) * 100) / 100;
          const q = { defId: p.defId, dir: p.dir };
          if (v > 0.005) q.z = v;
          return q;
        }) });
      }
      return out;
    }
    function recordExt(d, lastMove) {
      const s = seq.slice(0, d).concat([lastMove]), P = extP, e = ext, n = e.n;
      if (s.length <= P) return;
      const { a, w, b } = extWin;
      const pieces = [];
      for (let k = 0; k < n - w; k++) pieces.push({ ...e.pieces[(b + k) % n] });
      for (const m of s.slice(P)) pieces.push({ defId: defs[m.i].id, dir: m.dir });
      const zA = +e.pieces[(a - 1 + n) % n].z || 0, zB = e.fill ? e.startZ : +e.pieces[(b - 1 + n) % n].z || 0;
      for (const cand of extHeights(pieces, P, zA, zB)) {
        const start = { x: S.x, y: S.y, h: S.h };
        const res = G.computeAll({ start, pieces: cand.pieces }, e.dm, K * 2);
        if (!res.closed || res.missing.size) continue;
        if (!e.fill && res.base.length - e.baseLen < 3) return; // not an extension: the gap refilled much as it was
        if (e.fill === 'more' && !cand.bridges) continue;  // More detail: at least one bridge
        if (Object.entries(res.used).some(([id, u]) => u > e.dm[id].owned)) continue;
        const an = G.analyze(res, table, settings);
        if (an.off.size || an.overlap.size || an.steep.size || an.unlevel.size || an.unpaired.size || an.unsupported.size || (an.blocked && an.blocked.size)) continue;
        // Inches of new centre line in unused space.
        let gain = 0;
        if (e.space) for (const p of res.base.placed) {
          if (p.index < P) continue;
          const m = Math.max(1, Math.round(G.pieceLength(p.def)));
          for (let k = 0; k < m; k++) { const q = G.pointAt(p.pose, p.def, p.dir, (k + 0.5) / m, 0); if (cover.maskAt(q.x, q.y) & e.space.bit) gain++; }
        }
        // Prefer your original start and piece order (when the first piece was kept):
        // the closing tolerances of the old loop and the new path then add up at the
        // start, so that version is checked again on its own. Otherwise the layout
        // starts at the first kept piece after the break.
        let outP = cand.pieces, outS = s, outStart = start;
        // A fill starts at the gap's far end instead: the run after the gap is then
        // laid exactly, and the rest is off by no more than your loop's own closing
        // tolerance (going back to your first piece would add the new joint's to it).
        if ((n - a) % n >= w && !e.fill) {
          const pos = (n - b) % n, st0 = e.start;
          const rp = outP.slice(pos).concat(outP.slice(0, pos));
          const r2 = G.computeAll({ start: st0, pieces: rp }, e.dm, K * 2);
          const a2 = r2.closed && !r2.missing.size && G.analyze(r2, table, settings);
          if (a2 && !(a2.off.size || a2.overlap.size || a2.steep.size || a2.unlevel.size || a2.unpaired.size || a2.unsupported.size || (a2.blocked && a2.blocked.size))) {
            outP = rp; outS = s.slice(pos).concat(s.slice(0, pos)); outStart = { x: st0.x, y: st0.y, h: st0.h };
          }
        }
        const crossings = outP.some(p => p.z) && cand.bridges ? cand.bridges : 0;
        if (addResult(outS, res.base.length, outStart, { pieces: outP, bridges: crossings }, null)) {
          const r = found.get(shapeKey(outS, defs));
          r.gain = gain; r.added = res.base.length - e.baseLen; r.cut = w; r.newPieces = s.length - P;
        }
        return;
      }
    }

    function restart() {
      for (let i = 0; i < counts.length; i++) counts[i] = defs[i].owned;
      grid = new Map();
      px[0] = py[0] = ph[0] = turn[0] = sLen[0] = 0; sc[0] = 1;
      sx[0] = 0; sy[0] = 0; ss[0] = 0; sOwn[0] = -1; gridAdd(0);
      phase[0] = 0; crN[0] = 0;
      restartNodes = 0; restarts++; seedNeed = 0;
      mode = modeCycle[restarts % modeCycle.length];
      guided = covOn && (mustAll || Math.random() < 0.5);
      extTarget = null;
      // (More detail: some restarts wander unguided, which finds loops more often.)
      if (ext) { guided = ext.fill !== 'more' || Math.random() < 0.5; if (!extendRestart()) depth = -1; return; }
      // Some guided restarts reroute a near miss instead of starting afresh.
      if (guided && near.size && Math.random() < SEED_P) {
        if (seedRestart()) return;
        seedNeed = 0; mode = modeCycle[restarts % modeCycle.length];
        for (let i = 0; i < counts.length; i++) counts[i] = defs[i].owned;
        grid = new Map(); gridAdd(0);
      }
      if (!pickStart()) { depth = -1; return; }
      vis[0] = REACH ? cover.maskAt(S.x, S.y) : 0;
      for (const t of reachTargets) t.home = cover.distAt(t, S.x, S.y);
      homeField = guided ? cover.fieldFrom(S.x, S.y) : null;
      plan = guided ? root.SlotCover.route(reachTargets.filter(t => !(vis[0] & t.bit) && isFinite(t.home))) : [];
      maxChain = maxPieces + (mode === 'x' ? 1 : 0);
      if (mode !== 'x') {
        orders[0] = opts.requireTerminal ? [moves.findIndex(m => m.i === termIdx)] : orderAt(0);
        idx[0] = 0; depth = 0;
        return;
      }
      // Figure-8: first pass through the crossover, heading +x from the origin.
      xIdx = xDefs[(Math.random() * xDefs.length) | 0];
      const xd = defs[xIdx], L = xd.length, a = xd.crossAngle;
      const hs = [...new Set([a, -a, 180 - a, a - 180].map(G.normDeg))];
      bTargets = hs.map(hb => ({
        x: L / 2 - (L / 2) * Math.cos(hb * G.DEG),
        y: -(L / 2) * Math.sin(hb * G.DEG),
        turns: [hb - 360, hb, hb + 360],
      }));
      orders[0] = []; idx[0] = 0; depth = 0;
      if (place(0, { i: xIdx, dir: 1 }, -1) !== 2) { depth = -1; return; }
      depth = 1;
      orders[1] = orderAt(1); idx[1] = 0;
    }

    // One search node. Returns false when the search space for this restart is exhausted.
    function stepOnce() {
      if (depth < 0) return false;
      const order = orders[depth];
      if (idx[depth] >= order.length) {
        depth--;
        if (depth >= 0 && consumed[depth]) give(seq[depth]);
        return true;
      }
      const mv = moves[order[idx[depth]++]];
      nodes++; restartNodes++;
      const st = place(depth, mv, -1);
      if (st === 1) record(depth, mv, sLen[depth] + lengths[mv.i]);
      if (st !== 2) return true;
      depth++;
      // A fill with More detail: lay a curl here (its pieces have no alternatives,
      // so backtracking takes it out again).
      if (curlD >= depth) curlD = -1;
      if (curlD < 0 && sLen[depth] - sLen[extP] >= curlAt && Math.random() < 0.5) {
        const d1 = placeCurl(depth);
        if (d1 > depth) { curlD = depth; depth = d1; }
      }
      if (mode === 'x' && phase[depth] === 0) {
        if (tryCrossing(depth)) return true;
      } else tryClosingTails(depth);
      orders[depth] = orderAt(depth); idx[depth] = 0;
      return true;
    }

    // ---- Growing (maximize modes) ---------------------------------------------
    // Grow the best layouts with edits that keep the loop closed: split a piece into
    // smaller ones on the same path, or insert the same straight at two points that
    // head in opposite directions.
    const byId = Object.fromEntries(defs.map(d => [d.id, d]));
    const idx0 = Object.fromEntries(defs.map((d, i) => [d.id, i]));
    const plain = defs.filter(d => d.kind === 'straight' && !d.terminal);
    const splits = {};
    for (const d of defs) {
      const out = [];
      if (d.kind === 'straight' && !d.terminal) {
        for (const a of plain) for (const b of plain) {
          if (a.length + b.length === d.length && a.length >= b.length) out.push([a.id, b.id]);
        }
      } else if (d.kind === 'curve') {
        const h = defs.find(c => c.kind === 'curve' && c.radius === d.radius && Math.abs(c.angle * 2 - d.angle) < 1e-6);
        if (h) out.push([h.id, h.id]);
      }
      if (out.length) splits[d.id] = out;
    }
    const score = r => (goal === 'count' ? r.count - r.crossovers : r.length);

    // Full check of a layout (all tracks). Heights are ignored and worked out again:
    // a layout that overlaps itself is kept only if bridges can lift it clear.
    function evaluate(pieces, start, pairs) {
      const flat = pieces.map(p => ({ defId: p.defId, dir: p.dir }));
      let res = G.computeAll({ start, pieces: flat }, byId, K * 2);
      if (!res.closed || res.pairs !== pairs * K || res.missing.size) return null;
      let n = 0;
      for (const [id, u] of Object.entries(res.used)) { if (!byId[id] || u > byId[id].owned) return null; n += u; }
      n = n / K;
      if (n > maxPieces) return null;
      const an = G.analyze(res, table, settings);
      if (an.off.size || an.unpaired.size || an.blocked.size) return null;
      if (!an.overlap.size) return { res, count: n, pieces: flat, bridges: 0 };
      if (!maxBridges) return null;
      const hb = assignHeights(flat, start, res);
      return hb ? { res: hb.res, count: n, pieces: hb.pieces, bridges: hb.bridges } : null;
    }

    // Find where the flat layout overlaps itself, group the overlaps into crossings,
    // and for each choice of which pass goes over: lift the upper pass to the
    // clearance height, level over the crossing, with eased ramps either side; the
    // lower pass must stay on the table. Returns the first choice that passes every
    // check, or null.
    function assignHeights(flat, start, res) {
      const base = res.base.placed, n = base.length;
      // Distances use each piece's shortest version across the tracks, so the
      // grade holds on every track.
      const len = base.map(p => {
        let m = G.pieceLength(p.def);
        for (const t of res.tracks) m = Math.min(m, G.pieceLength(t.placed[p.index].def));
        return m;
      });
      const s0 = new Float64Array(n), s1 = new Float64Array(n);
      let L = 0;
      for (let i = 0; i < n; i++) { s0[i] = L; L += len[i]; s1[i] = L; }
      // Centerline samples of every track, placed by their position along the base track.
      const pts = [], cells = new Map();
      for (const p of res.placed) {
        const m = G.sampleCount(p.def, STEP);
        for (let k = 0; k <= m; k++) {
          const q = G.pointAt(p.pose, p.def, p.dir, k / m, 0);
          const pt = { x: q.x, y: q.y, b: s0[p.index] + (len[p.index] * k) / m, i: p.index };
          const key = cellKey(Math.floor(q.x / CELL), Math.floor(q.y / CELL));
          let a = cells.get(key);
          if (!a) cells.set(key, (a = []));
          a.push(pts.length); pts.push(pt);
        }
      }
      const clusters = [], CL = 6 + 6 * K;
      for (let u = 0; u < pts.length; u++) {
        const a = pts[u], cx = Math.floor(a.x / CELL), cy = Math.floor(a.y / CELL);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
          const list = cells.get(cellKey(cx + ox, cy + oy));
          if (!list) continue;
          for (const v of list) {
            if (v <= u) continue;
            const b = pts[v];
            let ds = Math.abs(a.b - b.b);
            ds = Math.min(ds, L - ds);
            if (ds < 6) continue;
            const dx = a.x - b.x, dy = a.y - b.y;
            if (dx * dx + dy * dy >= minD2) continue;
            const [lo, hi] = a.b < b.b ? [a, b] : [b, a];
            let into = null;
            for (let c = 0; c < clusters.length; c++) {
              const C = clusters[c];
              if (lo.b < C.loMin - CL || lo.b > C.loMax + CL || hi.b < C.hiMin - CL || hi.b > C.hiMax + CL) continue;
              if (!into) into = C;
              else { // touches two groups: merge them
                into.loMin = Math.min(into.loMin, C.loMin); into.loMax = Math.max(into.loMax, C.loMax);
                into.hiMin = Math.min(into.hiMin, C.hiMin); into.hiMax = Math.max(into.hiMax, C.hiMax);
                C.lo.forEach(x => into.lo.add(x)); C.hi.forEach(x => into.hi.add(x));
                clusters.splice(c--, 1);
              }
            }
            if (!into) clusters.push(into = { loMin: lo.b, loMax: lo.b, hiMin: hi.b, hiMax: hi.b, lo: new Set(), hi: new Set() });
            into.loMin = Math.min(into.loMin, lo.b); into.loMax = Math.max(into.loMax, lo.b);
            into.hiMin = Math.min(into.hiMin, hi.b); into.hiMax = Math.max(into.hiMax, hi.b);
            into.lo.add(lo.i); into.hi.add(hi.i);
          }
        }
      }
      const m = clusters.length;
      if (!m || m > maxBridges) return null;
      // The stretch of track covered by a set of pieces (contiguous, maybe across the start).
      const span = set => {
        const ids = [...set].sort((x, y) => x - y);
        let gap = -1, at = 0;
        for (let k = 0; k < ids.length; k++) {
          const next = k + 1 < ids.length ? ids[k + 1] : ids[0] + n;
          if (next - ids[k] > gap) { gap = next - ids[k]; at = k; }
        }
        const first = ids[(at + 1) % ids.length], last = ids[at];
        const from = s0[first], to = s1[last];
        return { from, len: ((to - from) % L + L) % L || L };
      };
      const spans = clusters.map(C => [span(C.lo), span(C.hi)]);
      const distTo = (pos, sp) => {
        const u = ((pos - sp.from) % L + L) % L;
        return u <= sp.len + 1e-6 ? 0 : Math.min(u - sp.len, L - u);
      };
      for (let mask = 0; mask < 1 << m; mask++) {
        const z = new Float64Array(n);
        for (let j = 0; j < n; j++) {
          const pos = s1[j] % L;
          for (let c = 0; c < m; c++) z[j] = Math.max(z[j], rampAt(distTo(pos, spans[c][(mask >> c) & 1])));
        }
        let ok = true;
        for (let c = 0; c < m && ok; c++) {
          const low = spans[c][1 - ((mask >> c) & 1)];
          for (let j = 0; j < n && ok; j++) if (z[j] > 0.005 && distTo(s1[j] % L, low) === 0) ok = false;
        }
        if (!ok) continue;
        const pieces = flat.map((p, i) => (z[i] > 0.005 ? { ...p, z: Math.round(z[i] * 100) / 100 } : { ...p }));
        const r2 = G.computeAll({ start, pieces }, byId, K * 2);
        const an = G.analyze(r2, table, settings);
        if (an.off.size || an.overlap.size || an.steep.size || an.unlevel.size || an.unpaired.size || an.unsupported.size) continue;
        return { pieces, res: r2, bridges: m };
      }
      return null;
    }

    let growQueue = null, growSteps = 0;
    const grown = new Set();
    // Queue the best layouts that haven't been grown yet. Returns false if none.
    function startGrowing() {
      growQueue = Array.from(found.entries()).filter(([k]) => !grown.has(k))
        .sort((a, b) => score(b[1]) - score(a[1])).slice(0, 8)
        .map(([k, r]) => { grown.add(k); return { pieces: r.pieces.map(p => ({ ...p })), start: r.start, pairs: r.crossovers }; });
      return growQueue.length > 0;
    }
    function growStep() {
      const cur = growQueue[0];
      if (!cur) return false;
      const res = G.computeLayout({ start: cur.start, pieces: cur.pieces }, byId);
      const left = id => byId[id].owned - (res.used[id] || 0);
      const ops = [];
      if (goal === 'count') {
        cur.pieces.forEach((p, k) => {
          for (const [a, b] of splits[p.defId] || []) {
            if (a === b ? left(a) >= 2 : left(a) >= 1 && left(b) >= 1) ops.push({ k, a, b, dir: p.dir });
          }
        });
      }
      const pl = res.placed;
      for (let i = 0; i < pl.length; i++) for (let j = i + 1; j < pl.length; j++) {
        if (Math.abs(Math.abs(G.normDeg(pl[i].pose.h - pl[j].pose.h)) - 180) > 0.5) continue;
        for (const st of plain) if (left(st.id) >= 2) ops.push({ i: pl[i].index, j: pl[j].index, s: st.id });
      }
      shuffle(ops);
      for (const op of ops.slice(0, 60)) {
        const pieces = cur.pieces.slice();
        if (op.s) {
          pieces.splice(op.j, 0, { defId: op.s, dir: 1 });
          pieces.splice(op.i, 0, { defId: op.s, dir: 1 });
        } else {
          pieces.splice(op.k, 1, { defId: op.a, dir: op.dir }, { defId: op.b, dir: op.dir });
        }
        const ev = evaluate(pieces, cur.start, cur.pairs);
        if (!ev) continue;
        cur.pieces = pieces;
        growSteps++;
        const seq = pieces.map(p => ({ i: idx0[p.defId], dir: p.dir }));
        const sc = goal === 'count' ? ev.count : ev.res.base.length;
        const cov = cover && cover.targets.length ? coverageOf(ev.res.base.placed) : null;
        const stored = (opts.requireTerminal ? seq.some(m => m.i === termIdx) : true) && (!mustAll || cov.all) &&
          (!placeTerm || terminalPlaced(pieces, cur.start)) && addResult(seq, ev.res.base.length, { ...cur.start }, ev, cov);
        if (stored && sc > best) best = sc;
        return true;
      }
      growQueue.shift(); // no edit fits: this layout is done
      return growQueue.length > 0;
    }

    // Layouts that would be shown if the search ended now (maximize modes keep only
    // those near the best).
    const pc = r => r.count - r.crossovers;
    function shownCount() {
      if (goal === 'any') return found.size;
      let n = 0;
      for (const r of found.values()) if ((goal === 'count' ? pc(r) : r.length) >= best - margin(best)) n++;
      return n;
    }

    let exhausted = false;
    function finish() {
      let results = Array.from(found.values());
      if (goal === 'count') {
        results = results.filter(r => pc(r) >= best - margin(best)).sort((a, b) => pc(b) - pc(a) || b.length - a.length);
      } else if (goal === 'length') {
        results = results.filter(r => r.length >= best - margin(best)).sort((a, b) => b.length - a.length || pc(b) - pc(a));
      } else results.sort((a, b) => b.length - a.length || pc(a) - pc(b));
      // Prefer: layouts that use more of the table first (stable, so each group keeps its order).
      if (covOn) results.sort((a, b) => (b.cover ? b.cover.met : 0) - (a.cover ? a.cover.met : 0));
      // Extending: more track in unused space first, then longer.
      if (ext && ext.fill === 'plain') results.sort((a, b) => a.newPieces - b.newPieces || a.length - b.length);
      else if (ext) results.sort((a, b) => b.gain - a.gain || b.length - a.length);
      cb.done({ results, nodes, restarts, seeded, extend: ext ? { fill: ext.fill, tries: ext.tries, fails: ext.fails, across: ext.acrossN || 0, space: !!ext.space, baseLength: ext.baseLen } : null, nearMisses: near.size, exhausted, best, goal, growSteps, maxBridges, elapsed: performance.now() - t0,
        coverage: cover && cover.targets.length ? { mode: covMode, targets: cover.targets.map(t => t.label), notes: covNotes } : { mode: covMode, targets: [], notes: covNotes } });
    }

    // In a maximize mode the search pauses at checkpoints (every 20% of the time) to
    // grow its best new layouts, then carries on searching.
    let growing = false, nextGrow = timeLimit * 0.2;
    function slice() {
      if (cancelled) return finish();
      const end = performance.now() + 25;
      if (growing) {
        let more = true;
        while (more && performance.now() < end) more = growStep();
        const elapsed = performance.now() - t0;
        if (cb.progress) cb.progress({ nodes, found: shownCount(), elapsed, best, goal, growing: true });
        if (!more) growing = false;
        if (elapsed >= timeLimit || (!more && exhausted)) return finish();
        setTimeout(slice, 0);
        return;
      }
      while (performance.now() < end) {
        for (let k = 0; k < 2000; k++) {
          // Each restart starts somewhere new on the table, so an exhausted restart
          // never means everything has been searched: keep going until time runs out.
          if (!stepOnce() || restartNodes >= (guided ? GUIDED_NODES : NODES_PER_RESTART)) restart();
        }
      }
      const elapsed = performance.now() - t0;
      if (cb.progress) cb.progress({ nodes, found: shownCount(), elapsed, best, goal });
      if (goal !== 'any' && (exhausted || elapsed >= nextGrow || elapsed >= timeLimit)) {
        nextGrow = elapsed + timeLimit * 0.2;
        if (startGrowing()) { growing = true; setTimeout(slice, 0); return; }
      }
      if (exhausted || elapsed >= timeLimit || found.size >= maxKeep) return finish();
      setTimeout(slice, 0);
    }

    restart();
    setTimeout(slice, 0);
    return { cancel() { cancelled = true; } };
  }

  root.SlotGen = { generate, shapeKey };
})(typeof window !== 'undefined' ? window : globalThis);
