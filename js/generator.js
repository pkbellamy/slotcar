/* Layout generator: randomized depth-first search for closed, non-overlapping
 * layouts that fit the table using only the pieces in the inventory.
 *
 * Two kinds of search alternate between restarts:
 *  - loops: a simple counter-clockwise loop (total turn 360°);
 *  - figure-8s: the first piece is the first pass through a crossover. The search
 *    wanders until a short "tail" can bring the track to the start of the second
 *    pass, crosses, then wanders again until a tail closes the loop.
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
  const TAIL_LEN = 4, Q = 0.25;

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
    const maxPieces = Math.max(2, opts.maxPieces | 0 || 24);
    const timeLimit = (opts.timeLimit || 8) * 1000;
    const maxKeep = 2000;
    const defs = opts.inventory.filter(d => d.owned > 0);
    const half = G.TRACK.width / 2;
    const tb = T.bounds(table), tCorners = T.corners(table);
    const fail = msg => { setTimeout(() => cb.done({ results: [], error: msg }), 0); return { cancel() {} }; };

    const termIdx = defs.findIndex(d => d.terminal);
    if (opts.requireTerminal && termIdx < 0) return fail('No terminal track piece in the inventory.');
    if (tb.w <= G.TRACK.width || tb.h <= G.TRACK.width || !defs.length) return fail('Nothing to search: check table size and inventory.');

    // Moves used while wandering: straights and curves (crossovers are placed explicitly).
    const moves = [];
    defs.forEach((d, i) => {
      if (d.kind === 'crossover') return;
      moves.push({ i, dir: 1 });
      if (d.kind === 'curve') moves.push({ i, dir: -1 });
    });
    if (!moves.length) return fail('The inventory needs straights or curves.');
    const xDefs = opts.allowCrossovers ? defs.map((d, i) => i).filter(i => defs[i].kind === 'crossover') : [];
    const isX = defs.map(d => d.kind === 'crossover');

    const chords = defs.map((d, i) => (isX[i] ? 0 : G.chord(d)));
    const angles = defs.map(d => (d.kind === 'curve' ? d.angle : 0));
    const lengths = defs.map(G.pieceLength);
    const byChord = defs.map((_, i) => i).sort((a, b) => chords[b] - chords[a]);
    const byAngle = defs.map((_, i) => i).filter(i => angles[i] > 0).sort((a, b) => angles[b] - angles[a]);
    const counts = defs.map(d => d.owned);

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
        const xs = new Float64Array(pts.length), ys = new Float64Array(pts.length);
        pts.forEach((p, k) => { xs[k] = p.x; ys[k] = p.y; });
        c = { xs, ys, n: pts.length - 1, ex: end.x, ey: end.y, dh: end.h - h };
        cache.set(key, c);
      }
      return c;
    }

    // The search works relative to the start pose (origin, heading 0); each restart
    // picks a new start somewhere on the table and maps samples into table space.
    const S = { x: 0, y: 0, h: 0, c: 1, s: 0 };
    function pickStart() {
      for (let k = 0; k < 400; k++) {
        const x = tb.minX + Math.random() * tb.w, y = tb.minY + Math.random() * tb.h;
        if (!T.fitsTrack(table, x, y, half, tCorners)) continue;
        S.x = Math.round(x * 4) / 4; S.y = Math.round(y * 4) / 4; S.h = 90 * ((Math.random() * 4) | 0);
        S.c = Math.round(Math.cos(S.h * G.DEG)); S.s = Math.round(Math.sin(S.h * G.DEG));
        if (onTable(0, 0)) return true;
      }
      return false;
    }
    // Precomputed fit grid (0.25" cells, tested with a slightly larger radius so the
    // lookup is conservative).
    const GR = 0.25, gw = Math.ceil(tb.w / GR) + 1, gh = Math.ceil(tb.h / GR) + 1;
    const fitGrid = new Uint8Array(gw * gh);
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
      fitGrid[j * gw + i] = T.fitsTrack(table, tb.minX + i * GR, tb.minY + j * GR, half + GR * 0.71, tCorners) ? 1 : 0;
    }
    const onTable = (rx, ry) => {
      const i = Math.round((S.x + S.c * rx - S.s * ry - tb.minX) / GR), j = Math.round((S.y + S.s * rx + S.c * ry - tb.minY) / GR);
      return i >= 0 && j >= 0 && i < gw && j < gh && fitGrid[j * gw + i] === 1;
    };

    // Search state, indexed by depth.
    const D = maxPieces + 1;
    const px = new Float64Array(D), py = new Float64Array(D), ph = new Float64Array(D);
    const turn = new Float64Array(D), sLen = new Float64Array(D), sc = new Int32Array(D);
    const phase = new Int8Array(D), consumed = new Uint8Array(D);
    const orders = new Array(D), idx = new Int32Array(D), seq = new Array(D);
    const cap2 = D * 64;
    const sx = new Float64Array(cap2), sy = new Float64Array(cap2), ss = new Float64Array(cap2), sOwn = new Int32Array(cap2);
    let grid = new Map();
    let depth = -1;

    // Current search mode: 'loop' or 'x' (figure-8); for 'x', the targets of phase 0
    // (start poses of the crossover's second pass).
    let mode = 'loop', xIdx = -1, bTargets = [];
    const LOOP_TARGET = [{ x: 0, y: 0, turns: [360] }];
    const X_CLOSE_TARGET = [{ x: 0, y: 0, turns: [0, 360, -360] }];
    const targetsAt = d => (mode === 'loop' ? LOOP_TARGET : phase[d] ? X_CLOSE_TARGET : bTargets);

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
      const s = seq.slice(0, d).concat([lastMove]);
      if (opts.requireTerminal && !s.some(m => m.i === termIdx)) return;
      const key = shapeKey(s, defs);
      if (found.has(key) || found.size >= maxKeep) return;
      found.set(key, {
        pieces: s.map(m => ({ defId: defs[m.i].id, dir: m.dir })),
        start: { x: S.x, y: S.y, h: S.h },
        length: total,
        count: s.length,
        crossovers: s.filter(m => isX[m.i]).length / 2,
      });
    }

    // Try to place move `mv` at depth d (state for depth d must be current).
    // `partner` is the depth of the crossover pass this move crosses (or -1); such a
    // pass uses no extra inventory and may overlap its partner.
    // Returns 0 = rejected, 1 = closes the layout, 2 = committed into depth d+1.
    function place(d, mv, partner) {
      if (partner < 0 && counts[mv.i] <= 0) return 0;
      const r = rel(mv.i, mv.dir, ph[d]);
      const x0 = px[d], y0 = py[d];
      const nx = x0 + r.ex, ny = y0 + r.ey, nt = turn[d] + r.dh;

      // The whole track width must stay on the table.
      for (let k = 1; k <= r.n; k++) if (!onTable(x0 + r.xs[k], y0 + r.ys[k])) return 0;

      // Closing (only toward the start pose, in the final phase).
      const targets = targetsAt(d);
      const final = mode === 'loop' || phase[d] === 1;
      const dist0 = Math.hypot(nx, ny);
      const closes = final && dist0 < POS_TOL && targets[0].turns.some(t => Math.abs(nt - t) < 0.5);

      if (!closes) {
        // Must still be able to reach a target pose with a matching total turn.
        if (partner < 0) counts[mv.i]--;
        const slots = maxPieces - d - 1;
        const tc = cap(byAngle, angles, slots) + 0.5, rc = cap(byChord, chords, slots) + POS_TOL;
        if (partner < 0) counts[mv.i]++;
        let ok = false;
        for (const tg of targets) {
          if (Math.hypot(nx - tg.x, ny - tg.y) > rc) continue;
          if (tg.turns.some(t => Math.abs(t - nt) <= tc)) { ok = true; break; }
        }
        if (!ok) return 0;
      }

      // Collision check of the new piece's samples against the track laid so far.
      const base = sc[d], s0 = sLen[d], segLen = lengths[mv.i];
      const nearStart = dist0 < ARC_GAP;
      for (let k = 1; k <= r.n; k++) {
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
            return 0; // collision
          }
        }
      }

      if (closes) return 1;
      if (d + 1 >= maxPieces) return 0;

      if (partner < 0) counts[mv.i]--;
      consumed[d] = partner < 0 ? 1 : 0;
      seq[d] = mv;
      const d1 = d + 1;
      let w = base;
      for (let k = 1; k <= r.n; k++) {
        sx[w] = x0 + r.xs[k]; sy[w] = y0 + r.ys[k]; ss[w] = s0 + (segLen * k) / r.n; sOwn[w] = d;
        gridAdd(w); w++;
      }
      sc[d1] = w; sLen[d1] = s0 + segLen;
      px[d1] = nx; py[d1] = ny; ph[d1] = ph[d] + r.dh; turn[d1] = nt;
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
        if (list) for (const tail of list) if (d + tail.length <= maxPieces) yield tail;
      }
    }

    function undoCounts(from, to) {
      for (let k = from; k < to; k++) if (consumed[k]) counts[seq[k].i]++;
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
            orders[depth] = shuffle(moves.map((_, k) => k)); idx[depth] = 0;
            return true;
          }
        }
      }
      return false;
    }

    function restart() {
      for (let i = 0; i < counts.length; i++) counts[i] = defs[i].owned;
      grid = new Map();
      px[0] = py[0] = ph[0] = turn[0] = sLen[0] = 0; sc[0] = 1;
      sx[0] = 0; sy[0] = 0; ss[0] = 0; sOwn[0] = -1; gridAdd(0);
      phase[0] = 0;
      restartNodes = 0; restarts++;
      if (!pickStart()) { depth = -1; return; }
      mode = xDefs.length && restarts % 2 === 0 ? 'x' : 'loop';
      if (mode === 'loop') {
        orders[0] = opts.requireTerminal ? [moves.findIndex(m => m.i === termIdx)] : shuffle(moves.map((_, k) => k));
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
      orders[1] = shuffle(moves.map((_, k) => k)); idx[1] = 0;
    }

    // One search node. Returns false when the search space for this restart is exhausted.
    function stepOnce() {
      if (depth < 0) return false;
      const order = orders[depth];
      if (idx[depth] >= order.length) {
        depth--;
        if (depth >= 0 && consumed[depth]) counts[seq[depth].i]++;
        return true;
      }
      const mv = moves[order[idx[depth]++]];
      nodes++; restartNodes++;
      const st = place(depth, mv, -1);
      if (st === 1) record(depth, mv, sLen[depth] + lengths[mv.i]);
      if (st !== 2) return true;
      depth++;
      if (mode === 'x' && phase[depth] === 0) {
        if (tryCrossing(depth)) return true;
      } else tryClosingTails(depth);
      orders[depth] = shuffle(moves.map((_, k) => k)); idx[depth] = 0;
      return true;
    }

    let exhausted = false;
    function finish() {
      const results = Array.from(found.values()).sort((a, b) => b.length - a.length || a.count - b.count);
      cb.done({ results, nodes, restarts, exhausted, elapsed: performance.now() - t0 });
    }

    function slice() {
      if (cancelled) return finish();
      const end = performance.now() + 25;
      outer: while (performance.now() < end) {
        for (let k = 0; k < 2000; k++) {
          if (!stepOnce()) {
            // A loop-only search whose first restart exhausts its tree has seen everything.
            if (restarts === 1 && !xDefs.length) { exhausted = true; break outer; }
            restart();
          } else if (restartNodes >= NODES_PER_RESTART) restart();
        }
      }
      const elapsed = performance.now() - t0;
      if (cb.progress) cb.progress({ nodes, found: found.size, elapsed });
      if (exhausted || elapsed >= timeLimit || found.size >= maxKeep) return finish();
      setTimeout(slice, 0);
    }

    restart();
    setTimeout(slice, 0);
    return { cancel() { cancelled = true; } };
  }

  root.SlotGen = { generate, shapeKey };
})(typeof window !== 'undefined' ? window : globalThis);
