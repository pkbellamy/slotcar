/* Track geometry. World units are inches; +x right, +y up; headings in degrees
 * (0 = +x, counter-clockwise positive). A curve placed with dir=+1 turns left,
 * dir=-1 turns right (curves are reversible). Straights and crossovers ignore dir.
 * Each layout item may carry `z`: the height (inches) of the joint at its end. */
(function (root) {
  'use strict';
  const DEG = Math.PI / 180;

  // Tyco HO nominal dimensions (inches).
  const TRACK = { width: 3, laneSpacing: 1.5 };
  const DEFAULT_SETTINGS = { maxGrade: 15, clearance: 3 };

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

  // Lay out a chain of pieces. Returns placed pieces, closure, heights, lane lengths
  // and crossover pairings.
  function computeLayout(layout, defsById) {
    const placed = [];
    let pose = { x: layout.start.x, y: layout.start.y, h: layout.start.h };
    let length = 0;
    layout.pieces.forEach((p, index) => {
      const def = defsById[p.defId];
      if (!def) return;
      const end = advance(pose, def, isCurve(def) ? p.dir : 1);
      placed.push({ index, def, dir: isCurve(def) ? p.dir : 1, pose, end, s0: length, z1: +p.z || 0, partner: -1 });
      length += pieceLength(def);
      pose = end;
    });
    const gap = Math.hypot(pose.x - layout.start.x, pose.y - layout.start.y);
    const headingErr = normDeg(pose.h - layout.start.h);
    const closed = placed.length > 1 && gap < 0.3 && Math.abs(headingErr) < 1;

    // Heights: a piece starts at the height the previous one ended at. The first
    // piece starts at the last piece's end height on a closed loop, else at table level.
    placed.forEach((p, i) => {
      p.z0 = i ? placed[i - 1].z1 : (closed ? placed[placed.length - 1].z1 : 0);
    });

    // Lane lengths (left/right of travel), including slope.
    const half = TRACK.laneSpacing / 2;
    let laneL = 0, laneR = 0;
    for (const p of placed) {
      const dz = p.z1 - p.z0;
      laneL += Math.hypot(laneLength(p.def, p.dir, half), dz);
      laneR += Math.hypot(laneLength(p.def, p.dir, -half), dz);
    }

    // Pair crossover passes.
    const xs = placed.filter(p => p.def.kind === 'crossover');
    let pairs = 0;
    for (let i = 0; i < xs.length; i++) {
      if (xs[i].partner >= 0) continue;
      for (let j = i + 1; j < xs.length; j++) {
        if (xs[j].partner < 0 && crossesAt(xs[i], xs[j])) {
          xs[i].partner = xs[j].index; xs[j].partner = xs[i].index; pairs++;
          break;
        }
      }
    }

    // Physical pieces used, per piece type (a crossover pair is one piece).
    const used = {};
    for (const p of placed) {
      if (p.partner >= 0 && p.partner < p.index) continue;
      used[p.def.id] = (used[p.def.id] || 0) + 1;
    }

    return { placed, end: pose, gap, headingErr, closed, length, laneL, laneR, pairs, used };
  }

  // Off-table pieces, overlaps (allowing paired crossovers and bridges with enough
  // clearance), grade problems, unpaired crossovers, support piers and bounding box.
  // `table` is a SlotTable table (or null to skip the table checks).
  function analyze(result, table, settings) {
    settings = settings || DEFAULT_SETTINGS;
    const T = root.SlotTable;
    const half = TRACK.width / 2, step = 1;
    const off = new Set(), overlap = new Set(), steep = new Set(), unlevel = new Set(), unpaired = new Set();
    const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const pts = [];
    const byIndex = {};
    for (const p of result.placed) byIndex[p.index] = p;

    for (const p of result.placed) {
      for (const o of [-half, half]) {
        for (const q of samples(p.pose, p.def, p.dir, step, o)) {
          bbox.minX = Math.min(bbox.minX, q.x); bbox.maxX = Math.max(bbox.maxX, q.x);
          bbox.minY = Math.min(bbox.minY, q.y); bbox.maxY = Math.max(bbox.maxY, q.y);
          if (table && !T.contains(table, q.x, q.y)) off.add(p.index);
        }
      }
      const n = sampleCount(p.def, step), L = pieceLength(p.def);
      for (let i = 0; i <= n; i++) {
        const q = pointAt(p.pose, p.def, p.dir, i / n, 0);
        pts.push({ x: q.x, y: q.y, z: p.z0 + (p.z1 - p.z0) * i / n, s: p.s0 + (L * i) / n, index: p.index, partner: p.partner });
      }
      if (Math.abs(p.z1 - p.z0) / L > settings.maxGrade / 100 + 1e-6) steep.add(p.index);
      if (p.def.kind === 'crossover') {
        if (p.partner < 0) unpaired.add(p.index);
        else {
          const q = byIndex[p.partner];
          if (Math.abs(p.z1 - p.z0) > 0.01 || Math.abs(q.z0 - p.z0) > 0.01 || Math.abs(q.z1 - p.z1) > 0.01) unlevel.add(p.index);
        }
      }
    }

    // Track clipping an inside corner of the table outline.
    if (table) {
      for (const c of T.corners(table)) {
        for (const p of result.placed) if (!off.has(p.index) && distanceTo(p, c) < half - 0.01) off.add(p.index);
      }
    }

    const total = result.length, minD2 = (TRACK.width - 0.1) ** 2, clear = settings.clearance - 0.01;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j];
        if (a.index === b.index || a.partner === b.index) continue;
        let ds = Math.abs(a.s - b.s);
        if (result.closed) ds = Math.min(ds, total - ds);
        if (ds < 6) continue;
        const dx = a.x - b.x, dy = a.y - b.y;
        if (dx * dx + dy * dy >= minD2) continue;
        if (Math.abs(a.z - b.z) >= clear) continue; // one passes over the other
        overlap.add(a.index); overlap.add(b.index);
      }
    }

    // A support pier under every raised joint.
    const piers = [];
    result.placed.forEach((p, i) => {
      if (p.z1 > 0.01) piers.push({ ...p.end, z: p.z1, index: p.index });
    });

    return { off, overlap, steep, unlevel, unpaired, piers, bbox: result.placed.length ? bbox : null };
  }

  // Distance from a point to a placed piece's centerline.
  function distanceTo(p, pt) {
    let best = Infinity;
    for (const q of samples(p.pose, p.def, p.dir, 0.5, 0)) best = Math.min(best, Math.hypot(q.x - pt.x, q.y - pt.y));
    return best;
  }

  root.SlotGeom = {
    DEG, TRACK, DEFAULT_SETTINGS, isCurve, normDeg, curveCenter, pieceLength, chord, laneLength,
    pointAt, advance, samples, sampleCount, crossesAt, computeLayout, analyze, distanceTo,
  };
})(typeof window !== 'undefined' ? window : globalThis);
