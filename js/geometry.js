/* Track geometry. World units are inches; +x right, +y up; headings in degrees
 * (0 = +x, counter-clockwise positive). A curve placed with dir=+1 turns left,
 * dir=-1 turns right (curves are reversible). Straights and crossovers ignore dir.
 * Each layout item may carry `z`: the height (inches) of the joint at its end. */
(function (root) {
  'use strict';
  const DEG = Math.PI / 180;

  // Tyco HO nominal dimensions (inches).
  const TRACK = { width: 3, laneSpacing: 1.5 };
  const DEFAULT_SETTINGS = { maxGrade: 15, clearance: 3, lanes: 2 };

  const isCurve = def => def.kind === 'curve';

  function normDeg(a) {
    a = ((a % 360) + 360) % 360;
    return a > 180 ? a - 360 : a;
  }

  function curveCenter(pose, def, dir) {
    const a = (pose.h + 90 * dir) * DEG;
    return { x: pose.x + def.radius * Math.cos(a), y: pose.y + def.radius * Math.sin(a) };
  }

  function pieceLength(def) {
    return isCurve(def) ? def.radius * def.angle * DEG : def.length;
  }

  function chord(def) {
    return isCurve(def) ? 2 * def.radius * Math.sin((def.angle * DEG) / 2) : def.length;
  }

  // Length of the lane offset o inches to the left of travel.
  function laneLength(def, dir, o) {
    return isCurve(def) ? (def.radius - o * dir) * def.angle * DEG : def.length;
  }

  // Point at fraction t (0..1) along the piece, offset o inches to the left of travel.
  function pointAt(pose, def, dir, t, o) {
    o = o || 0;
    if (!isCurve(def)) {
      const h = pose.h * DEG, d = def.length * t;
      return {
        x: pose.x + d * Math.cos(h) - o * Math.sin(h),
        y: pose.y + d * Math.sin(h) + o * Math.cos(h),
      };
    }
    const c = curveCenter(pose, def, dir);
    const a = (pose.h - 90 * dir + dir * def.angle * t) * DEG;
    const r = def.radius - o * dir;
    return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
  }

  function advance(pose, def, dir) {
    const p = pointAt(pose, def, dir, 1, 0);
    return { x: p.x, y: p.y, h: isCurve(def) ? pose.h + dir * def.angle : pose.h };
  }

  function sampleCount(def, step) {
    return Math.max(1, Math.ceil(pieceLength(def) / step));
  }

  // Points along a piece (t = 0..1 inclusive) at roughly `step` spacing.
  function samples(pose, def, dir, step, o) {
    const n = sampleCount(def, step), out = [];
    for (let i = 0; i <= n; i++) out.push(pointAt(pose, def, dir, i / n, o));
    return out;
  }

  // Two passes of the same crossover piece type form one physical crossover when
  // their centers coincide and they cross at the piece's crossing angle.
  function crossesAt(a, b) {
    if (a.def.id !== b.def.id) return false;
    const ma = pointAt(a.pose, a.def, 1, 0.5), mb = pointAt(b.pose, b.def, 1, 0.5);
    if (Math.hypot(ma.x - mb.x, ma.y - mb.y) > 0.3) return false;
    const d = Math.abs(normDeg(a.pose.h - b.pose.h));
    return Math.abs(Math.min(d, 180 - d) - (a.def.crossAngle || 90)) < 1;
  }

  // Gaps (docs/GAP-FILL-DESIGN.md): layout.breaks holds { at, x, y, h, z }, piece
  // `at` starting at that pose and height instead of where piece at-1 ends. The
  // pose is in the frame of layout.start, so the gaps move with the layout.
  function breakToWorld(start, b) {
    const h = start.h * DEG, c = Math.cos(h), s = Math.sin(h);
    return { at: b.at, x: start.x + b.x * c - b.y * s, y: start.y + b.x * s + b.y * c, h: normDeg(start.h + b.h), z: +b.z || 0 };
  }
  function poseToLocal(start, q) {
    const h = start.h * DEG, c = Math.cos(h), s = Math.sin(h), dx = q.x - start.x, dy = q.y - start.y;
    return { x: dx * c + dy * s, y: -dx * s + dy * c, h: normDeg(q.h - start.h) };
  }
  function worldBreaks(layout) { return (layout.breaks || []).map(b => breakToWorld(layout.start, b)); }

  // Lay out a chain of pieces. Returns placed pieces, closure, heights, lane lengths
  // and crossover pairings. opts.breaks overrides the layout's breaks (world poses).
  function computeLayout(layout, defsById, opts) {
    const placed = [];
    let pose = { x: layout.start.x, y: layout.start.y, h: layout.start.h };
    let length = 0;
    const brk = new Map();
    for (const b of (opts && opts.breaks) || worldBreaks(layout)) if (b.at > 0 && b.at < layout.pieces.length) brk.set(b.at, b);
    const gaps = [];
    layout.pieces.forEach((p, index) => {
      const def = defsById[p.defId];
      if (!def) return;
      const b = brk.get(index);
      if (b) {
        gaps.push({ at: index, from: pose, to: { x: b.x, y: b.y, h: b.h }, z: b.z, dist: Math.hypot(b.x - pose.x, b.y - pose.y) });
        pose = { x: b.x, y: b.y, h: b.h };
      }
      const end = advance(pose, def, isCurve(def) ? p.dir : 1);
      placed.push({ index, def, dir: isCurve(def) ? p.dir : 1, pose, end, s0: length, z1: +p.z || 0, partner: -1 });
      length += pieceLength(def);
      pose = end;
    });
    const gap = Math.hypot(pose.x - layout.start.x, pose.y - layout.start.y);
    const headingErr = normDeg(pose.h - layout.start.h);
    // The last piece meets the first (closed unless there's a gap elsewhere).
    const seamJoined = placed.length > 1 && gap < 0.3 && Math.abs(headingErr) < 1;
    const closed = seamJoined && !gaps.length;

    // Heights: a piece starts at the height the previous one ended at, or at its
    // gap's height. The first piece starts at the last piece's end height on a
    // closed loop, else at the start height (table level unless set).
    placed.forEach((p, i) => {
      const b = brk.get(p.index);
      p.z0 = b ? b.z : i ? placed[i - 1].z1 : (seamJoined ? placed[placed.length - 1].z1 : +layout.start.z || 0);
    });

    // Lane lengths (left/right of travel), including slope.
    const half = TRACK.laneSpacing / 2;
    let laneL = 0, laneR = 0;
    for (const p of placed) {
      const dz = p.z1 - p.z0;
      laneL += Math.hypot(laneLength(p.def, p.dir, half), dz);
      laneR += Math.hypot(laneLength(p.def, p.dir, -half), dz);
    }

    placed.forEach(p => { p.track = 0; p.uid = p.index; });
    const result = { placed, end: pose, gap, headingErr, closed, seamJoined, gaps, length, laneL, laneR, pairs: 0, used: {} };
    if (!opts || opts.pair !== false) finishPairs(result, placed);
    return result;
  }

  // Pair crossover passes (across all tracks) and count physical pieces used per
  // piece type; a crossover pair is one piece. `partner` holds the other pass's uid.
  function finishPairs(result, placed) {
    const xs = placed.filter(p => p.def.kind === 'crossover');
    let pairs = 0;
    for (let i = 0; i < xs.length; i++) {
      if (xs[i].partner >= 0) continue;
      for (let j = i + 1; j < xs.length; j++) {
        if (xs[j].partner < 0 && crossesAt(xs[i], xs[j])) {
          xs[i].partner = xs[j].uid; xs[j].partner = xs[i].uid; pairs++;
          break;
        }
      }
    }
    const used = {};
    for (const p of placed) {
      if (p.partner >= 0 && p.partner < p.uid) continue;
      used[p.def.id] = (used[p.def.id] || 0) + 1;
    }
    result.pairs = pairs; result.used = used;
    return result;
  }

  // ---- Multi-lane layouts ---------------------------------------------------
  // 2N lanes = N parallel 2-lane tracks, TRACK.width apart, outside the designed
  // (inner) track. Each extra track repeats the designed pieces: the same straights
  // and crossovers, and curves with the radius shifted by the offset.

  // Total turning of a chain (degrees); positive = counter-clockwise.
  function totalTurn(layout, defsById) {
    let t = 0;
    for (const p of layout.pieces) { const d = defsById[p.defId]; if (d && isCurve(d)) t += p.dir * d.angle; }
    return t;
  }

  // Curve type with the given radius and angle: one from the inventory, else a
  // "virtual" piece the inventory lacks.
  function findCurve(defsById, radius, angle) {
    let best = null;
    for (const d of Object.values(defsById)) {
      if (!isCurve(d) || d.virtual || Math.abs(d.radius - radius) > 0.01 || Math.abs(d.angle - angle) > 0.01) continue;
      if (!best || (d.owned > 0 && !(best.owned > 0))) best = d;
    }
    if (best) return best;
    const r = Math.round(radius * 100) / 100;
    return { id: `virtual-${r}-${angle}`, kind: 'curve', radius: r, angle, virtual: true, owned: 0,
      name: `${r}" radius ${angle}° curve`, color: '#ff4d4d' };
  }

  function computeAll(layout, defsById, lanes) {
    const K = Math.max(1, Math.min(4, Math.round((lanes || 2) / 2)));
    const bw = worldBreaks(layout);
    const base = computeLayout(layout, defsById, { pair: false, breaks: bw });
    // Outside is to the right of travel on a counter-clockwise loop, left on a clockwise one.
    const side = totalTurn(layout, defsById) >= 0 ? -1 : 1;
    const tracks = [base], virtualDefs = {}, missing = new Set();
    for (let k = 1; k < K; k++) {
      const o = side * TRACK.width * k;
      const defs = Object.assign({}, defsById);
      const pieces = layout.pieces.map(p => {
        const d = defsById[p.defId];
        if (!d || !isCurve(d)) return { ...p };
        const nd = findCurve(defsById, d.radius - o * p.dir, d.angle);
        if (nd.virtual) virtualDefs[nd.id] = nd;
        defs[nd.id] = nd;
        return { ...p, defId: nd.id };
      });
      const h = layout.start.h * DEG;
      const start = { x: layout.start.x - o * Math.sin(h), y: layout.start.y + o * Math.cos(h), h: layout.start.h };
      start.z = layout.start.z;
      const breaks = bw.map(b => ({ ...b, x: b.x - o * Math.sin(b.h * DEG), y: b.y + o * Math.cos(b.h * DEG) }));
      const res = computeLayout({ start, pieces }, defs, { pair: false, breaks });
      res.placed.forEach(p => {
        p.track = k; p.uid = k * 100000 + p.index;
        if (p.def.virtual || p.def.radius <= TRACK.width / 2) missing.add(p.index);
      });
      tracks.push(res);
    }
    const placed = [].concat(...tracks.map(t => t.placed));
    // Lanes numbered from the inside out.
    const laneList = [];
    for (const t of tracks) {
      if (side < 0) laneList.push(t.laneL, t.laneR); else laneList.push(t.laneR, t.laneL);
    }
    const result = {
      placed, base, tracks, K, side,
      end: base.end, gap: base.gap, headingErr: base.headingErr, gaps: base.gaps,
      closed: tracks.every(t => t.closed), seamJoined: tracks.every(t => t.seamJoined),
      length: tracks.reduce((a, t) => a + t.length, 0),
      laneL: base.laneL, laneR: base.laneR, lanes: laneList,
      virtualDefs, missing,
    };
    return finishPairs(result, placed);
  }

  // Off-table pieces, overlaps (allowing paired crossovers and bridges with enough
  // clearance), grade problems, unpaired crossovers, support piers and bounding box.
  // `table` is a SlotTable table (or null to skip the table checks).
  function analyze(result, table, settings) {
    settings = settings || DEFAULT_SETTINGS;
    const T = root.SlotTable;
    const half = TRACK.width / 2, step = 1;
    const off = new Set(), overlap = new Set(), steep = new Set(), unlevel = new Set(), unpaired = new Set();
    // Track inside an avoid anchor's circle or an encircle anchor's object.
    const blocked = new Set();
    const keepOut = table && table.anchors ? table.anchors.filter(a => a.kind === 'avoid' || a.kind === 'encircle') : [];
    const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const pts = [];
    const byUid = {};
    for (const p of result.placed) byUid[p.uid] = p;

    for (const p of result.placed) {
      for (const o of [-half, half]) {
        for (const q of samples(p.pose, p.def, p.dir, step, o)) {
          bbox.minX = Math.min(bbox.minX, q.x); bbox.maxX = Math.max(bbox.maxX, q.x);
          bbox.minY = Math.min(bbox.minY, q.y); bbox.maxY = Math.max(bbox.maxY, q.y);
          if (table && !T.contains(table, q.x, q.y)) off.add(p.index);
          if (keepOut.length && !blocked.has(p.index) && keepOut.some(a => Math.hypot(q.x - a.x, q.y - a.y) < a.r - 0.01)) blocked.add(p.index);
        }
      }
      const n = sampleCount(p.def, step), L = pieceLength(p.def);
      for (let i = 0; i <= n; i++) {
        const q = pointAt(p.pose, p.def, p.dir, i / n, 0);
        pts.push({ x: q.x, y: q.y, z: p.z0 + (p.z1 - p.z0) * i / n, s: p.s0 + (L * i) / n, index: p.index, uid: p.uid, track: p.track || 0, partner: p.partner,
          h: p.pose.h + (isCurve(p.def) ? p.dir * p.def.angle * i / n : 0) });
      }
      if (Math.abs(p.z1 - p.z0) / L > settings.maxGrade / 100 + 1e-6) steep.add(p.index);
      if (p.def.kind === 'crossover') {
        if (p.partner < 0) unpaired.add(p.index);
        else {
          const q = byUid[p.partner];
          if (Math.abs(p.z1 - p.z0) > 0.01 || Math.abs(q.z0 - p.z0) > 0.01 || Math.abs(q.z1 - p.z1) > 0.01) unlevel.add(p.index);
        }
      }
    }

    // Track whose edges are on the table but which still crosses the outline (an
    // inside corner, a cut-out, a curved edge): its centreline comes closer to an
    // edge than half the track width.
    if (table) {
      for (const p of result.placed) {
        if (off.has(p.index)) continue;
        for (const q of samples(p.pose, p.def, p.dir, 0.5, 0)) {
          if (T.distanceToEdge(table, q.x, q.y) < half - 0.01) { off.add(p.index); break; }
        }
      }
    }

    const minD2 = (TRACK.width - 0.1) ** 2, clear = settings.clearance - 0.01;
    const trackLen = result.tracks ? result.tracks.map(t => t.length) : [result.length];
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j];
        if (a.uid === b.uid || a.partner === b.uid) continue;
        if (a.track === b.track) {
          let ds = Math.abs(a.s - b.s);
          if (result.closed || result.seamJoined) ds = Math.min(ds, trackLen[a.track] - ds);
          if (ds < 6) continue;
        }
        const dx = a.x - b.x, dy = a.y - b.y;
        if (dx * dx + dy * dy >= minD2) continue;
        if (Math.abs(a.z - b.z) >= clear) continue; // one passes over the other
        overlap.add(a.index); overlap.add(b.index);
      }
    }

    const sup = planSupports(result, table, pts, trackLen);

    return { off, blocked, overlap, steep, unlevel, unpaired, piers: sup.piers, unsupported: sup.unsupported, unsupportedAt: sup.unsupportedAt,
      bbox: result.placed.length ? bbox : null };
  }

  // ---- Supports under raised track ----------------------------------------------
  // Each raised joint gets a pier. A pier that would stand on lower track is slid
  // along the upper track (up to 6") to a clear spot; failing that it is left out
  // if the supports either side are close enough (SUPPORT.maxSpan), or replaced by a
  // straddling support (two legs either side of the lower track and a crossbeam
  // under the upper one). Gaps longer than maxSpan get extra supports the same way.
  // What still can't be supported is reported in `unsupported` (piece indices).
  const SUPPORT = {
    maxSpan: 12,      // longest unsupported stretch of raised track (inches)
    slide: 6,         // how far a joint's pier may move along the track
    pierLen: 1,       // pier footprint along the track
    pierOver: 0.6,    // pier overhang each side of the track
    legSize: 0.75,    // straddling support leg (square)
    beamT: 0.25,      // crossbeam thickness
    headroom: 1.3,    // room needed for cars on the lower track under a crossbeam
    trackT: 0.3,      // track thickness
    minHeight: 0.25,  // track lower than this rests on the table (no pier)
    turns: [0, 15, -15, 30, -30, 45, -45], // pier angles tried (0 = square across the track)
  };

  function planSupports(result, table, pts, trackLen) {
    const T = root.SlotTable, half = TRACK.width / 2;
    const piers = [], unsupported = new Set(), unsupportedAt = [];
    if (!result.placed.some(p => p.z1 >= SUPPORT.minHeight)) return { piers, unsupported, unsupportedAt };

    // Spatial hash of every track sample (1" apart).
    const CELL = 3, grid = new Map(), key = (x, y) => Math.floor(x / CELL) * 73856093 ^ Math.floor(y / CELL) * 19349663;
    pts.forEach((q, i) => { const k = key(q.x, q.y); let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(i); });
    const near = (x, y, r, fn) => {
      const n = Math.ceil(r / CELL);
      const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
      for (let ox = -n; ox <= n; ox++) for (let oy = -n; oy <= n; oy++) {
        const a = grid.get((cx + ox) * 73856093 ^ (cy + oy) * 19349663);
        if (!a) continue;
        for (const i of a) { const q = pts[i]; if ((q.x - x) ** 2 + (q.y - y) ** 2 < r * r && fn(q) === false) return false; }
      }
      return true;
    };
    // Lowest lower-track sample under a spot (track more than 1/2" below `z`), or null.
    // `self` = { track, s, L, closed }: ignore that track's own samples within 6"
    // of position s (the ramp a support stands under).
    let self = null;
    const lowerAt = (x, y, z, pad) => {
      let hit = null;
      near(x, y, half + pad, q => {
        if (q.z >= z - 0.5) return;
        if (self && q.track === self.track) {
          let d = Math.abs(q.s - self.s);
          if (self.closed) d = Math.min(d, self.L - d);
          if (d < 6) return;
        }
        if (!hit || q.z > hit.z) hit = q;
      });
      return hit;
    };
    const onTable = (x, y) => !table || T.contains(table, x, y);

    // Is the footprint of a pier at (x, y) under track heading h clear of lower track?
    // A pier normally lies square across the track; turned by `rot` degrees (diagonal)
    // it is made longer so it still spans the full track width.
    const pierClear = (x, y, h, z, rot) => {
      const a0 = (h + (rot || 0)) * DEG, c = Math.cos(a0), s = Math.sin(a0);
      const w = (half + SUPPORT.pierOver) / Math.cos((rot || 0) * DEG);
      for (const a of [-SUPPORT.pierLen / 2, 0, SUPPORT.pierLen / 2]) {
        for (const b of [-w, -w / 2, 0, w / 2, w]) {
          if (lowerAt(x + a * c - b * s, y + a * s + b * c, z, 0.5)) return false;
        }
      }
      return true;
    };

    // A straddling support at (x, y) under track at height z: legs either side of
    // the lower track, across it.
    const straddle = (x, y, h, z, idx) => {
      const w = half + SUPPORT.pierOver, c = Math.cos(h * DEG), s = Math.sin(h * DEG);
      let low = null;
      for (const b of [0, -w / 2, w / 2, -w, w]) { low = lowerAt(x - b * s, y + b * c, z, 0.5); if (low) break; }
      if (!low) return null;
      const m = { x: -Math.sin(low.h * DEG), y: Math.cos(low.h * DEG) };
      const leg = SUPPORT.legSize, step = 0.25;
      let zLow = low.z, ends = [];
      for (const dir of [1, -1]) {
        let u = 0, clearRun = 0, found = null;
        for (; u <= 30; u += step) {
          const px = x + m.x * u * dir, py = y + m.y * u * dir;
          const q = lowerAt(px, py, z, leg / 2 + 0.3);
          if (q) { zLow = Math.max(zLow, q.z); clearRun = 0; continue; }
          clearRun += step;
          if (clearRun >= leg) { found = u - leg / 2; break; }
        }
        if (found === null) return null;
        const lx = x + m.x * found * dir, ly = y + m.y * found * dir;
        if (!onTable(lx, ly)) return null;
        ends.push({ x: lx, y: ly, u: found * dir });
      }
      if (z - SUPPORT.beamT - (zLow + SUPPORT.trackT) < SUPPORT.headroom) return null;
      return { kind: 'straddle', x, y, h, z, index: idx, legs: ends.map(e => ({ x: e.x, y: e.y })),
        beamH: Math.atan2(m.y, m.x) / DEG, span: Math.abs(ends[0].u - ends[1].u) + leg };
    };

    const tracks = new Map();
    for (const p of result.placed) {
      const k = p.track || 0;
      if (!tracks.has(k)) tracks.set(k, []);
      tracks.get(k).push(p);
    }
    for (const [k, list] of tracks) {
      list.sort((a, b) => a.index - b.index);
      const L = trackLen[k] || list.reduce((a, p) => a + pieceLength(p.def), 0), closed = !!(result.closed || result.seamJoined);
      // Point on this track at arc position s.
      const at = s => {
        if (closed) s = ((s % L) + L) % L; else s = Math.max(0, Math.min(L, s));
        let p = list[list.length - 1];
        for (const q of list) if (s <= q.s0 + pieceLength(q.def) + 1e-9) { p = q; break; }
        const len = pieceLength(p.def), t = Math.max(0, Math.min(1, (s - p.s0) / len));
        const pt = pointAt(p.pose, p.def, p.dir, t, 0);
        return { x: pt.x, y: pt.y, z: p.z0 + (p.z1 - p.z0) * t, h: p.pose.h + (isCurve(p.def) ? p.dir * p.def.angle * t : 0), p, s };
      };
      const tryPier = (s, slide) => {
        for (let o = 0; o <= slide + 1e-9; o += 0.5) {
          for (const sg of o ? [1, -1] : [1]) {
            const q = at(s + o * sg);
            if (q.z < SUPPORT.minHeight) continue;
            self = { track: k, s: q.s, L, closed };
            for (const rot of SUPPORT.turns) {
              if (pierClear(q.x, q.y, q.h, q.z, rot)) {
                return { kind: 'pier', x: q.x, y: q.y, h: q.h, z: q.z, index: q.p.index, s: q.s, rot,
                  len: 2 * (half + SUPPORT.pierOver) / Math.cos(rot * DEG) };
              }
            }
          }
        }
        return null;
      };
      const fail = q => { unsupported.add(q.p.index); unsupportedAt.push({ x: q.x, y: q.y, z: q.z, index: q.p.index }); };

      // Supports: points where the track rests on the table, plus piers.
      const sups = [];
      if (!closed) sups.push({ s: 0, ground: true }, { s: L, ground: true });
      const blocked = [];
      for (const p of list) {
        const s = p.s0 + pieceLength(p.def);
        if (p.z1 < SUPPORT.minHeight) { sups.push({ s, ground: true }); continue; }
        const pr = tryPier(s, SUPPORT.slide);
        if (pr) { sups.push(pr); piers.push(pr); } else blocked.push(s);
      }
      const gapAround = s => {
        let prev = -Infinity, next = Infinity;
        for (const q of sups) {
          let d = q.s - s;
          if (closed) d = ((d % L) + L) % L;
          if (d > 1e-6 && d < next) next = d;
          let e = s - q.s;
          if (closed) e = ((e % L) + L) % L;
          if (e > 1e-6 && -e > prev) prev = -e;
        }
        return next - prev;
      };
      for (const s of blocked) {
        if (gapAround(s) <= SUPPORT.maxSpan) continue; // neighbours carry it
        const q = at(s);
        self = { track: k, s: q.s, L, closed };
        const st = straddle(q.x, q.y, q.h, q.z, q.p.index);
        if (st) { st.s = q.s; sups.push(st); piers.push(st); } else fail(q);
      }
      // Extra supports where raised track spans too far.
      const order = sups.slice().sort((a, b) => a.s - b.s);
      const pairs = [];
      for (let i = 0; i + 1 < order.length; i++) pairs.push([order[i], order[i + 1].s - order[i].s]);
      if (closed && order.length) pairs.push([order[order.length - 1], L - order[order.length - 1].s + order[0].s]);
      if (closed && !order.length) pairs.push([{ s: 0 }, L]);
      for (const [a, gap] of pairs) {
        if (gap <= SUPPORT.maxSpan + 1e-6) continue;
        const n = Math.ceil(gap / SUPPORT.maxSpan) - 1, seg = gap / (n + 1);
        for (let i = 1; i <= n; i++) {
          const s = a.s + seg * i, q = at(s);
          if (q.z <= SUPPORT.trackT) continue; // practically on the table
          let pr = tryPier(s, Math.min(3, seg / 2 - 0.5));
          if (!pr) { self = { track: k, s: q.s, L, closed }; pr = straddle(q.x, q.y, q.h, q.z, q.p.index); }
          if (pr) piers.push(pr); else fail(q);
        }
      }
    }
    return { piers, unsupported, unsupportedAt };
  }

  // Distance from a point to a placed piece's centerline.
  function distanceTo(p, pt) {
    let best = Infinity;
    for (const q of samples(p.pose, p.def, p.dir, 0.5, 0)) best = Math.min(best, Math.hypot(q.x - pt.x, q.y - pt.y));
    return best;
  }

  root.SlotGeom = {
    DEG, TRACK, DEFAULT_SETTINGS, SUPPORT, isCurve, normDeg, curveCenter, pieceLength, chord, laneLength,
    pointAt, advance, samples, sampleCount, crossesAt, computeLayout, computeAll, totalTurn,
    breakToWorld, poseToLocal, worldBreaks, findCurve, analyze, distanceTo,
  };
})(typeof window !== 'undefined' ? window : globalThis);
