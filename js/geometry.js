/* Track geometry. World units are inches; +x right, +y up; headings in degrees
 * (0 = +x, counter-clockwise positive). A piece placed with dir=+1 turns left,
 * dir=-1 turns right (curves are reversible, straights ignore dir). */
(function (root) {
  'use strict';
  const DEG = Math.PI / 180;

  // Tyco HO nominal dimensions (inches).
  const TRACK = { width: 3, laneSpacing: 1.5 };

  function normDeg(a) {
    a = ((a % 360) + 360) % 360;
    return a > 180 ? a - 360 : a;
  }

  function curveCenter(pose, def, dir) {
    const a = (pose.h + 90 * dir) * DEG;
    return { x: pose.x + def.radius * Math.cos(a), y: pose.y + def.radius * Math.sin(a) };
  }

  function pieceLength(def) {
    return def.kind === 'straight' ? def.length : def.radius * def.angle * DEG;
  }

  function chord(def) {
    return def.kind === 'straight' ? def.length : 2 * def.radius * Math.sin((def.angle * DEG) / 2);
  }

  // Point at fraction t (0..1) along the piece, offset o inches to the left of travel.
  function pointAt(pose, def, dir, t, o) {
    o = o || 0;
    if (def.kind === 'straight') {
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
    return { x: p.x, y: p.y, h: def.kind === 'straight' ? pose.h : pose.h + dir * def.angle };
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

  // Lay out a chain of pieces. Returns placed pieces and loop-closure info.
  function computeLayout(layout, defsById) {
    const placed = [];
    let pose = { x: layout.start.x, y: layout.start.y, h: layout.start.h };
    let length = 0;
    layout.pieces.forEach((p, index) => {
      const def = defsById[p.defId];
      if (!def) return;
      const end = advance(pose, def, p.dir);
      placed.push({ index, def, dir: p.dir, pose, end, s0: length });
      length += pieceLength(def);
      pose = end;
    });
    const gap = Math.hypot(pose.x - layout.start.x, pose.y - layout.start.y);
    const headingErr = normDeg(pose.h - layout.start.h);
    const closed = placed.length > 1 && gap < 0.3 && Math.abs(headingErr) < 1;
    return { placed, end: pose, gap, headingErr, closed, length };
  }

  // Off-table pieces, self-overlapping pieces and the bounding box of the track edges.
  function analyze(result, table) {
    const half = TRACK.width / 2, step = 1;
    const off = new Set(), overlap = new Set();
    const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const pts = [];
    for (const p of result.placed) {
      for (const o of [-half, half]) {
        for (const q of samples(p.pose, p.def, p.dir, step, o)) {
          bbox.minX = Math.min(bbox.minX, q.x); bbox.maxX = Math.max(bbox.maxX, q.x);
          bbox.minY = Math.min(bbox.minY, q.y); bbox.maxY = Math.max(bbox.maxY, q.y);
          if (q.x < -0.01 || q.y < -0.01 || q.x > table.w + 0.01 || q.y > table.h + 0.01) off.add(p.index);
        }
      }
      const n = sampleCount(p.def, step), L = pieceLength(p.def);
      for (let i = 0; i <= n; i++) {
        const q = pointAt(p.pose, p.def, p.dir, i / n, 0);
        pts.push({ x: q.x, y: q.y, s: p.s0 + (L * i) / n, index: p.index });
      }
    }
    // Two centerline points closer than a track width, that are far apart along the
    // track, mean the pieces overlap (crossovers are not supported).
    const total = result.length, minD2 = (TRACK.width - 0.1) ** 2;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j];
        if (a.index === b.index) continue;
        let ds = Math.abs(a.s - b.s);
        if (result.closed) ds = Math.min(ds, total - ds);
        if (ds < 6) continue;
        const dx = a.x - b.x, dy = a.y - b.y;
        if (dx * dx + dy * dy < minD2) { overlap.add(a.index); overlap.add(b.index); }
      }
    }
    return { off, overlap, bbox: result.placed.length ? bbox : null };
  }

  // Distance from a point to a placed piece's centerline.
  function distanceTo(p, pt) {
    let best = Infinity;
    for (const q of samples(p.pose, p.def, p.dir, 0.5, 0)) best = Math.min(best, Math.hypot(q.x - pt.x, q.y - pt.y));
    return best;
  }

  root.SlotGeom = {
    DEG, TRACK, normDeg, curveCenter, pieceLength, chord, pointAt, advance,
    samples, sampleCount, computeLayout, analyze, distanceTo,
  };
})(typeof window !== 'undefined' ? window : globalThis);
