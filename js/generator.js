/* Layout generator: randomized depth-first search for closed, non-overlapping
 * loops that fit the table using only the pieces in the inventory.
 * Runs in short time slices so the page stays responsive. */
(function (root) {
  'use strict';
  const G = root.SlotGeom;

  const STEP = 1;            // sample spacing (inches) for collision/bbox checks
  const CELL = 3;            // spatial hash cell size
  const POS_TOL = 0.3;       // loop-closure position tolerance (inches)
  const ARC_GAP = 6;         // ignore collisions between points this close along the track
  const NODES_PER_RESTART = 4000;

  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // Shape key: merges runs of straights (by total length) and runs of same-radius,
  // same-direction curves (by total angle), then takes the minimal rotation over
  // the sequence and its reverse, so equivalent loops collapse to one result.
  function shapeKey(seq, defs) {
    const toks = [];
    for (const m of seq) {
      const d = defs[m.i];
      const last = toks[toks.length - 1];
      if (d.kind === 'straight') {
        if (last && last.k === 'S') last.v += d.length; else toks.push({ k: 'S', v: d.length });
      } else if (last && last.k === 'C' && last.r === d.radius && last.dir === m.dir) {
        last.v += d.angle;
      } else toks.push({ k: 'C', r: d.radius, dir: m.dir, v: d.angle });
    }
    // Merge wrap-around run.
    if (toks.length > 1) {
      const a = toks[0], b = toks[toks.length - 1];
      if (a.k === b.k && (a.k === 'S' || (a.r === b.r && a.dir === b.dir))) { a.v += b.v; toks.pop(); }
    }
    const str = toks.map(t => t.k === 'S' ? `S${t.v}` : `C${t.r}${t.dir > 0 ? 'L' : 'R'}${t.v}`);
    const rotMin = arr => {
      let best = null;
      for (let i = 0; i < arr.length; i++) {
        const k = arr.slice(i).concat(arr.slice(0, i)).join(',');
        if (best === null || k < best) best = k;
      }
      return best || '';
    };
    const fwd = rotMin(str), rev = rotMin(str.slice().reverse());
    return fwd < rev ? fwd : rev;
  }

  function generate(opts, cb) {
    const table = opts.table;
    const maxPieces = Math.max(2, opts.maxPieces | 0 || 24);
    const timeLimit = (opts.timeLimit || 8) * 1000;
    const maxKeep = 2000;
    const defs = opts.inventory.filter(d => d.owned > 0);
    const half = G.TRACK.width / 2;
    const W = table.w - 2 * half, H = table.h - 2 * half;

    const termIdx = opts.requireTerminal ? defs.findIndex(d => d.terminal) : -1;
    if (opts.requireTerminal && termIdx < 0) {
      setTimeout(() => cb.done({ results: [], error: 'No terminal track piece in the inventory.' }), 0);
      return { cancel() {} };
    }
    if (W <= 0 || H <= 0 || !defs.length) {
      setTimeout(() => cb.done({ results: [], error: 'Nothing to search: check table size and inventory.' }), 0);
      return { cancel() {} };
    }

    const moves = [];
    defs.forEach((d, i) => {
      moves.push({ i, dir: 1 });
      if (d.kind === 'curve') moves.push({ i, dir: -1 });
    });
    const chords = defs.map(G.chord);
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

    // Search state, indexed by depth.
    const D = maxPieces + 1;
    const px = new Float64Array(D), py = new Float64Array(D), ph = new Float64Array(D);
    const turn = new Float64Array(D), sLen = new Float64Array(D), sc = new Int32Array(D);
    const bMinX = new Float64Array(D), bMaxX = new Float64Array(D), bMinY = new Float64Array(D), bMaxY = new Float64Array(D);
    const orders = new Array(D), idx = new Int32Array(D), seq = new Array(D);
    const cap2 = D * 64;
    const sx = new Float64Array(cap2), sy = new Float64Array(cap2), ss = new Float64Array(cap2);
    let grid = new Map();
    let depth = -1;

    const cellKey = (cx, cy) => cx * 73856093 ^ cy * 19349663;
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

    function restart() {
      for (let i = 0; i < counts.length; i++) counts[i] = defs[i].owned;
      grid = new Map();
      px[0] = py[0] = ph[0] = turn[0] = sLen[0] = 0; sc[0] = 1;
      sx[0] = 0; sy[0] = 0; ss[0] = 0; gridAdd(0);
      bMinX[0] = bMaxX[0] = bMinY[0] = bMaxY[0] = 0;
      orders[0] = termIdx >= 0 ? [moves.findIndex(m => m.i === termIdx)] : shuffle(moves.map((_, k) => k));
      idx[0] = 0; depth = 0; restartNodes = 0; restarts++;
    }

    function record(d, lastMove, total) {
      const s = seq.slice(0, d).concat([lastMove]);
      const key = shapeKey(s, defs);
      if (found.has(key) || found.size >= maxKeep) return;
      found.set(key, {
        pieces: s.map(m => ({ defId: defs[m.i].id, dir: m.dir })),
        length: total,
        count: s.length,
      });
    }

    // Try to place move `mv` at depth d (state for depth d must be current).
    // Returns 0 = rejected, 1 = closes the loop, 2 = committed into depth d+1.
    function place(d, mv) {
      if (counts[mv.i] <= 0) return 0;
      const r = rel(mv.i, mv.dir, ph[d]);
      const x0 = px[d], y0 = py[d];
      const nx = x0 + r.ex, ny = y0 + r.ey, nt = turn[d] + r.dh;

      // Bounding box of the centerline must fit the table (minus track half-widths).
      let minX = bMinX[d], maxX = bMaxX[d], minY = bMinY[d], maxY = bMaxY[d];
      for (let k = 1; k <= r.n; k++) {
        const qx = x0 + r.xs[k], qy = y0 + r.ys[k];
        if (qx < minX) minX = qx; if (qx > maxX) maxX = qx;
        if (qy < minY) minY = qy; if (qy > maxY) maxY = qy;
      }
      if (maxX - minX > W || maxY - minY > H) return 0;

      const dist = Math.hypot(nx, ny);
      const closes = Math.abs(nt - 360) < 0.5 && dist < POS_TOL;
      if (!closes) {
        // Must still be able to turn back to +360 degrees and reach the start.
        counts[mv.i]--;
        const slots = maxPieces - d - 1;
        const ok = Math.abs(360 - nt) <= cap(byAngle, angles, slots) + 0.5 &&
                   dist <= cap(byChord, chords, slots) + POS_TOL;
        counts[mv.i]++;
        if (!ok) return 0;
      }

      // Collision check of the new piece's samples against the track laid so far.
      const base = sc[d], s0 = sLen[d], segLen = lengths[mv.i];
      const nearStart = dist < ARC_GAP;
      for (let k = 1; k <= r.n; k++) {
        const qx = x0 + r.xs[k], qy = y0 + r.ys[k], qs = s0 + (segLen * k) / r.n;
        const cx = Math.floor(qx / CELL), cy = Math.floor(qy / CELL);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
          const a = grid.get(cellKey(cx + ox, cy + oy));
          if (!a) continue;
          for (let m = 0; m < a.length; m++) {
            const j = a[m];
            if (j >= base) continue;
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

      counts[mv.i]--;
      seq[d] = mv;
      const d1 = d + 1;
      let w = base;
      for (let k = 1; k <= r.n; k++) {
        sx[w] = x0 + r.xs[k]; sy[w] = y0 + r.ys[k]; ss[w] = s0 + (segLen * k) / r.n;
        gridAdd(w); w++;
      }
      sc[d1] = w; sLen[d1] = s0 + segLen;
      px[d1] = nx; py[d1] = ny; ph[d1] = ph[d] + r.dh; turn[d1] = nt;
      bMinX[d1] = minX; bMaxX[d1] = maxX; bMinY[d1] = minY; bMaxY[d1] = maxY;
      return 2;
    }

    // Closing tails: every sequence of up to TAIL_LEN moves, indexed by start heading,
    // total turn and displacement, so each node can look up ways to close the loop.
    const TAIL_LEN = 4, Q = 0.25;
    const tailTables = new Map();
    const tailKey = (t, dx, dy) => Math.round(t * 10) + '|' + Math.round(dx / Q) + '|' + Math.round(dy / Q);
    function tailTable(h) {
      const hk = Math.round(h * 100);
      let tbl = tailTables.get(hk);
      if (tbl) return tbl;
      tbl = new Map();
      const path = [];
      (function rec(x, y, hh, t) {
        if (path.length) {
          const k = tailKey(t, x, y);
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

    function tryTails(d) {
      const tbl = tailTable(ph[d]);
      const need = 360 - turn[d];
      const tx = -px[d], ty = -py[d];
      const kt = Math.round(need * 10), kx = Math.round(tx / Q), ky = Math.round(ty / Q);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
        const list = tbl.get(kt + '|' + (kx + ox) + '|' + (ky + oy));
        if (!list) continue;
        for (const tail of list) {
          if (d + tail.length > maxPieces) continue;
          let dd = d, ok = false;
          const used = [];
          for (let k = 0; k < tail.length; k++) {
            const mv = moves[tail[k]];
            const st = place(dd, mv);
            if (st === 1 && k === tail.length - 1) { record(dd, mv, sLen[dd] + lengths[mv.i]); ok = true; break; }
            if (st !== 2) break;
            used.push(mv.i); dd++;
          }
          for (const i of used) counts[i]++;
          if (ok && found.size >= maxKeep) return;
        }
      }
    }

    // One search node. Returns false when the search space for this restart is exhausted.
    function stepOnce() {
      if (depth < 0) return false;
      const order = orders[depth];
      if (idx[depth] >= order.length) {
        depth--;
        if (depth >= 0) counts[seq[depth].i]++;
        return true;
      }
      const mv = moves[order[idx[depth]++]];
      nodes++; restartNodes++;
      const st = place(depth, mv);
      if (st === 1) record(depth, mv, sLen[depth] + lengths[mv.i]);
      if (st !== 2) return true;
      depth++;
      tryTails(depth);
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
            // A restart with a fixed first piece that exhausts the tree has seen everything.
            if (restarts === 1) { exhausted = true; break outer; }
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
