/* Table coverage: does a layout use the whole table? (docs/TABLE-COVERAGE-DESIGN.md)
 *
 * Targets:
 *   section   each table section (an 'add' part), when the table has several: the
 *             track reaches at least halfway into the section's own area, measured
 *             from where it joins the rest of the table
 *   touch     anchor: the track's centre line passes within its radius
 *   encircle  anchor: the closed loop winds around it (and keeps clear of its radius)
 * Avoid anchors (and encircle circles) are areas no track may enter; see blockers().
 *
 * build() makes a model on a 1" grid of cells where the (inner) track's centre can
 * sit. Section and touch targets get a set of goal cells and a distance field (walking
 * distance through usable cells), which the layout finder uses to steer and prune.
 * measure() says which targets a closed centre line meets. */
(function (root) {
  'use strict';
  const T = root.SlotTable, G = root.SlotGeom;
  const CG = 1;                        // grid cell, inches
  const DIAG = Math.SQRT2;

  // Anchors that keep track out: avoid, and the object an encircle anchor goes around.
  const blockers = table => (table.anchors || []).filter(a => a.kind === 'avoid' || a.kind === 'encircle');
  // Clearance from a blocker's centre for a track centre line (one track; more lanes add more).
  const clearOf = (a, extra) => a.r + G.TRACK.width / 2 + (extra || 0);

  // Small binary heap for Dijkstra.
  function dijkstra(usable, cw, ch, seeds) {
    const n = cw * ch, dist = new Float64Array(n).fill(Infinity);
    const heap = [], hd = [];
    const push = (i, d) => {
      heap.push(i); hd.push(d);
      let k = heap.length - 1;
      while (k > 0) {
        const p = (k - 1) >> 1;
        if (hd[p] <= hd[k]) break;
        [heap[p], heap[k]] = [heap[k], heap[p]]; [hd[p], hd[k]] = [hd[k], hd[p]]; k = p;
      }
    };
    const pop = () => {
      const top = heap[0], td = hd[0], li = heap.pop(), ld = hd.pop();
      if (heap.length) {
        heap[0] = li; hd[0] = ld;
        let k = 0;
        for (;;) {
          const a = 2 * k + 1, b = a + 1;
          let m = k;
          if (a < heap.length && hd[a] < hd[m]) m = a;
          if (b < heap.length && hd[b] < hd[m]) m = b;
          if (m === k) break;
          [heap[m], heap[k]] = [heap[k], heap[m]]; [hd[m], hd[k]] = [hd[k], hd[m]]; k = m;
        }
      }
      return [top, td];
    };
    for (const i of seeds) { dist[i] = 0; push(i, 0); }
    while (heap.length) {
      const [i, d] = pop();
      if (d > dist[i]) continue;
      const x = i % cw, y = (i / cw) | 0;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        if (!ox && !oy) continue;
        const nx = x + ox, ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
        const j = ny * cw + nx;
        if (!usable[j]) continue;
        const nd = d + (ox && oy ? DIAG : 1) * CG;
        if (nd < dist[j]) { dist[j] = nd; push(j, nd); }
      }
    }
    return dist;
  }

  // Coverage model for a table and number of tracks (K = lanes / 2).
  function build(table, K) {
    K = Math.max(1, K || 1);
    const tb = T.bounds(table), W = G.TRACK.width, half = W / 2, outer = W * (K - 1);
    const minX = tb.minX, minY = tb.minY, cw = Math.ceil(tb.w / CG) + 1, ch = Math.ceil(tb.h / CG) + 1, n = cw * ch;
    const cx = i => minX + (i % cw) * CG, cy = i => minY + ((i / cw) | 0) * CG;
    const block = blockers(table);
    const usable = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const x = cx(i), y = cy(i);
      if (!T.fitsTrack(table, x, y, half + outer)) continue;
      if (block.some(a => Math.hypot(x - a.x, y - a.y) < clearOf(a, outer))) continue;
      usable[i] = 1;
    }
    const targets = [], notes = [];
    const adds = table.parts.map((p, i) => ({ p, i })).filter(o => o.p.op !== 'cut');
    if (adds.length > 1) {
      for (const { p, i } of adds) {
        const label = `section #${i + 1}`;
        const own = new Uint8Array(n);
        let any = false;
        for (let c = 0; c < n; c++) {
          if (!usable[c]) continue;
          const x = cx(c), y = cy(c);
          if (!T.PART_TYPES[p.type].contains(p, x, y)) continue;
          if (adds.some(o => o.i !== i && T.PART_TYPES[o.p.type].contains(o.p, x, y))) continue;
          own[c] = 1; any = true;
        }
        if (!any) {
          // No room of its own: covered by other sections, or too small for track.
          const b = T.PART_TYPES[p.type].bounds(p);
          if (Math.min(b.maxX - b.minX, b.maxY - b.minY) < W + outer) notes.push(`${label} is too narrow for track, so it isn't required`);
          continue;
        }
        const seeds = [];
        for (let c = 0; c < n; c++) if (usable[c] && !own[c]) seeds.push(c);
        const depth = dijkstra(usable, cw, ch, seeds);
        let dmax = 0;
        for (let c = 0; c < n; c++) if (own[c] && isFinite(depth[c])) dmax = Math.max(dmax, depth[c]);
        if (!dmax) { notes.push(`track can't get into ${label}, so it isn't required`); continue; }
        const goal = [];
        for (let c = 0; c < n; c++) if (own[c] && depth[c] >= dmax / 2 - 1e-6) goal.push(c);
        targets.push({ kind: 'section', label, part: i, goal, depth: dmax });
      }
    }
    (table.anchors || []).forEach((a, k) => {
      const label = `anchor A${k + 1} (${a.kind})`;
      if (a.kind === 'touch') {
        const goal = [];
        for (let c = 0; c < n; c++) if (usable[c] && Math.hypot(cx(c) - a.x, cy(c) - a.y) <= a.r) goal.push(c);
        if (!goal.length) { notes.push(`no track can reach ${label}`); return; }
        targets.push({ kind: 'touch', label, anchor: k, goal });
      } else if (a.kind === 'encircle') {
        targets.push({ kind: 'encircle', label, anchor: k, x: a.x, y: a.y, r: a.r });
      }
    });
    if (targets.length > 31) targets.length = 31;
    const cellMask = new Uint32Array(n);
    let reachBits = 0, allBits = 0;
    targets.forEach((t, b) => {
      t.bit = 1 << b; allBits |= t.bit;
      if (!t.goal) return;
      reachBits |= t.bit;
      for (const c of t.goal) cellMask[c] |= t.bit;
      t.dist = dijkstra(usable, cw, ch, t.goal);
    });
    const cellAt = (x, y) => {
      const i = Math.round((x - minX) / CG), j = Math.round((y - minY) / CG);
      return i < 0 || j < 0 || i >= cw || j >= ch ? -1 : j * cw + i;
    };
    // Shortest loop through the two targets farthest apart (a lower bound on any loop
    // that reaches them all).
    let minLoop = 0;
    const reach = targets.filter(t => t.goal);
    for (const a of reach) a.to = new Map();
    for (const a of reach) for (const b of reach) {
      if (a === b) continue;
      let d = Infinity;
      for (const c of b.goal) d = Math.min(d, a.dist[c]);
      a.to.set(b, d);
      if (isFinite(d)) minLoop = Math.max(minLoop, 2 * d);
      else notes.push(`${a.label} and ${b.label} aren't connected by any route track can take`);
    }
    const fields = new Map();
    return {
      targets, notes, usable, cellMask, reachBits, allBits, minLoop, cw, ch, minX, minY,
      cellAt,
      maskAt(x, y) { const c = cellAt(x, y); return c < 0 ? 0 : cellMask[c]; },
      // Walking distance from (x, y) to target t's goal cells (Infinity off the grid).
      distAt(t, x, y) { const c = cellAt(x, y); return c < 0 ? Infinity : t.dist[c]; },
      // Walking distance field from the point (x, y), cached by cell.
      fieldFrom(x, y) {
        const c = cellAt(x, y);
        if (c < 0) return null;
        if (!fields.has(c)) {
          if (fields.size > 200) fields.clear();
          fields.set(c, dijkstra(usable, cw, ch, [c]));
        }
        return fields.get(c);
      },
    };
  }

  // Add a reach target with goal cells `goal` to a model (e.g. unused table space
  // for extending a layout). Returns the target, or null if no bit is left.
  function addTarget(model, kind, label, goal) {
    const b = model.targets.length;
    if (b >= 31 || !goal.length) return null;
    const t = { kind, label, goal, bit: 1 << b, dist: dijkstra(model.usable, model.cw, model.ch, goal) };
    model.targets.push(t);
    model.reachBits |= t.bit; model.allBits |= t.bit;
    for (const c of goal) model.cellMask[c] |= t.bit;
    return t;
  }

  // Visiting order for `list` (reach targets) on a loop from and back to the point
  // whose distance to each target is t.home: the shortest tour by walking distance
  // between targets (every order up to 7 targets, nearest-next beyond).
  function route(list) {
    const n = list.length;
    if (n <= 1) return list.slice();
    const gap = (a, b) => (a.to && a.to.has(b) ? a.to.get(b) : Infinity);
    if (n > 7) {
      const out = [], left = new Set(list);
      let cur = null;
      while (left.size) {
        let best = null, bd = Infinity;
        for (const t of left) { const d = cur ? gap(cur, t) : t.home; if (d < bd || !best) { bd = d; best = t; } }
        out.push(best); left.delete(best); cur = best;
      }
      return out;
    }
    let best = null, bl = Infinity;
    const perm = (rest, path, len) => {
      if (len >= bl + 1) return;
      if (!rest.length) {
        // A tour and its reverse are the same length: start with the nearer target.
        const L = len + path[path.length - 1].home;
        if (L < bl - 1 || (L < bl + 1 && best && path[0].home < best[0].home)) { bl = Math.min(bl, L); best = path.slice(); }
        return;
      }
      for (let k = 0; k < rest.length; k++) {
        const t = rest[k], d = path.length ? gap(path[path.length - 1], t) : t.home;
        path.push(t); perm(rest.slice(0, k).concat(rest.slice(k + 1)), path, len + d); path.pop();
      }
    };
    perm(list, [], 0);
    return best || list.slice();
  }

  // Winding number of a closed polyline around (x, y).
  function winding(pts, x, y) {
    let sum = 0;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], b = pts[(k + 1) % pts.length];
      let d = Math.atan2(b.y - y, b.x - x) - Math.atan2(a.y - y, a.x - x);
      if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
      sum += d;
    }
    return Math.round(sum / (2 * Math.PI));
  }

  // Which targets a closed centre line (points no more than ~1" apart) meets.
  function measure(model, pts) {
    let mask = 0;
    for (const q of pts) mask |= model.maskAt(q.x, q.y);
    for (const t of model.targets) if (t.kind === 'encircle' && winding(pts, t.x, t.y) !== 0) mask |= t.bit;
    const met = model.targets.filter(t => mask & t.bit), missed = model.targets.filter(t => !(mask & t.bit));
    return { mask, met, missed, all: !missed.length, total: model.targets.length };
  }

  // Centre line of a placed layout (the inner track), sampled about every inch.
  function centreLine(placed) {
    const pts = [];
    for (const p of placed) {
      if (p.track) continue;
      const m = Math.max(1, Math.ceil(G.pieceLength(p.def)));
      for (let k = 0; k < m; k++) pts.push(G.pointAt(p.pose, p.def, p.dir, k / m, 0));
    }
    return pts;
  }

  root.SlotCover = { build, measure, route, addTarget, walk: dijkstra, centreLine, winding, blockers, clearOf, CG };
})(typeof window !== 'undefined' ? window : globalThis);
