/* Table geometry. A table is a list of parts: { type, op, ... }.
 *   type 'rect': { x, y, w, h } (inches; x/y is the lower-left corner)
 *   op 'add' adds area, op 'cut' removes it (cut-outs; not exposed in the UI yet).
 * Other part types (angled polygons, arcs) can be added by giving them entries in
 * PART_TYPES. Everything outside this module asks only: contains(), fitsTrack(),
 * bounds(), corners() and trace(). */
(function (root) {
  'use strict';

  const PART_TYPES = {
    rect: {
      contains: (p, x, y) => x >= p.x - 1e-6 && x <= p.x + p.w + 1e-6 && y >= p.y - 1e-6 && y <= p.y + p.h + 1e-6,
      bounds: p => ({ minX: p.x, minY: p.y, maxX: p.x + p.w, maxY: p.y + p.h }),
      corners: p => [[p.x, p.y], [p.x + p.w, p.y], [p.x + p.w, p.y + p.h], [p.x, p.y + p.h]],
      // Straight sides with their outward normals: [x0, y0, x1, y1, nx, ny].
      sides: p => [
        [p.x, p.y, p.x + p.w, p.y, 0, -1], [p.x + p.w, p.y, p.x + p.w, p.y + p.h, 1, 0],
        [p.x + p.w, p.y + p.h, p.x, p.y + p.h, 0, 1], [p.x, p.y + p.h, p.x, p.y, -1, 0],
      ],
      trace: (ctx, p) => ctx.rect(p.x, p.y, p.w, p.h),
      describe: p => `${r1(p.w)}" × ${r1(p.h)}"`,
    },
  };

  const r1 = v => Math.round(v * 10) / 10;

  const PRESETS = {
    rect: { label: 'Rectangle 6′ × 3′', parts: [[0, 0, 72, 36]] },
    door: { label: 'Door 80″ × 36″', parts: [[0, 0, 80, 36]] },
    sheet: { label: 'Sheet 8′ × 4′', parts: [[0, 0, 96, 48]] },
    L: { label: 'L shape', parts: [[0, 0, 96, 30], [0, 30, 30, 42]] },
    U: { label: 'U shape', parts: [[0, 0, 96, 30], [0, 30, 30, 42], [66, 30, 30, 42]] },
    T: { label: 'T shape', parts: [[0, 42, 96, 30], [33, 0, 30, 42]] },
  };

  let nextId = 1;
  const rect = (x, y, w, h, op) => ({ id: 'p' + (nextId++) + Date.now().toString(36), type: 'rect', op: op || 'add', x, y, w, h });

  function fromPreset(key) {
    return { parts: PRESETS[key].parts.map(a => rect(...a)) };
  }

  // Accept the old { w, h } form as well as { parts }.
  function normalize(t) {
    if (t && Array.isArray(t.parts) && t.parts.length) {
      return { parts: t.parts.filter(p => PART_TYPES[p.type]).map(p => ({ op: 'add', ...p, id: p.id || rect(0, 0, 0, 0).id })) };
    }
    const w = t && +t.w > 0 ? +t.w : 72, h = t && +t.h > 0 ? +t.h : 36;
    return { parts: [rect(0, 0, w, h)] };
  }

  const adds = t => t.parts.filter(p => p.op !== 'cut');
  const cuts = t => t.parts.filter(p => p.op === 'cut');

  function contains(t, x, y) {
    let inside = false;
    for (const p of adds(t)) if (PART_TYPES[p.type].contains(p, x, y)) { inside = true; break; }
    if (!inside) return false;
    // A point on a cut-out's edge is still on the table.
    for (const p of cuts(t)) {
      const b = PART_TYPES[p.type].bounds(p);
      if (x > b.minX + 1e-6 && x < b.maxX - 1e-6 && y > b.minY + 1e-6 && y < b.maxY - 1e-6 && PART_TYPES[p.type].contains(p, x, y)) return false;
    }
    return true;
  }

  function bounds(t) {
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of adds(t)) {
      const q = PART_TYPES[p.type].bounds(p);
      b.minX = Math.min(b.minX, q.minX); b.minY = Math.min(b.minY, q.minY);
      b.maxX = Math.max(b.maxX, q.maxX); b.maxY = Math.max(b.maxY, q.maxY);
    }
    if (!isFinite(b.minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0 };
    return { ...b, w: b.maxX - b.minX, h: b.maxY - b.minY };
  }

  // Inside corners of the outline (where track could clip the table edge even
  // though both of its edges are on the table).
  function corners(t) {
    const out = [], e = 0.01, seen = new Set();
    for (const p of t.parts) {
      for (const [x, y] of PART_TYPES[p.type].corners(p)) {
        const k = Math.round(x * 100) + ',' + Math.round(y * 100);
        if (seen.has(k)) continue;
        seen.add(k);
        let n = 0;
        for (const [dx, dy] of [[e, e], [-e, e], [e, -e], [-e, -e]]) if (contains(t, x + dx, y + dy)) n++;
        if (n === 3) out.push({ x, y });
      }
    }
    return out;
  }

  // Outer edges of the table facing one way ('bottom', 'top', 'left', 'right'), as
  // straight segments { x0, y0, x1, y1, nx, ny } with the outward normal (the parts
  // of section sides that are inside the table or shared between sections are left out).
  const SIDE_NORMALS = { bottom: [0, -1], top: [0, 1], left: [-1, 0], right: [1, 0] };
  function edges(t, side) {
    const want = SIDE_NORMALS[side], out = [], step = 0.5, e = 0.05;
    for (const p of adds(t)) {
      const sides = PART_TYPES[p.type].sides ? PART_TYPES[p.type].sides(p) : [];
      for (const [x0, y0, x1, y1, nx, ny] of sides) {
        if (want && (Math.abs(nx - want[0]) > 1e-6 || Math.abs(ny - want[1]) > 1e-6)) continue;
        const L = Math.hypot(x1 - x0, y1 - y0), n = Math.max(1, Math.ceil(L / step));
        let run = null;
        for (let k = 0; k <= n; k++) {
          const f = k / n, x = x0 + (x1 - x0) * f, y = y0 + (y1 - y0) * f;
          // Sample just inside the corners so they don't count as outside.
          const g = Math.min(Math.max(f, e / L), 1 - e / L), sx = x0 + (x1 - x0) * g, sy = y0 + (y1 - y0) * g;
          const outer = !contains(t, sx + nx * e, sy + ny * e) && contains(t, sx - nx * e, sy - ny * e);
          if (outer) { if (!run) run = { x0: x, y0: y }; run.x1 = x; run.y1 = y; }
          if ((!outer || k === n) && run) {
            if (Math.hypot(run.x1 - run.x0, run.y1 - run.y0) > 0.01) out.push({ ...run, nx, ny });
            run = null;
          }
        }
      }
    }
    return out;
  }

  // Does a disc of radius r around (x, y) lie on the table? Exact for outlines made of
  // axis-aligned edges: test the four axis points and the inside corners.
  function fitsTrack(t, x, y, r, cornerList) {
    if (!contains(t, x, y) || !contains(t, x + r, y) || !contains(t, x - r, y) || !contains(t, x, y + r) || !contains(t, x, y - r)) return false;
    const cs = cornerList || corners(t), r2 = r * r;
    for (const c of cs) { const dx = c.x - x, dy = c.y - y; if (dx * dx + dy * dy < r2) return false; }
    return true;
  }

  function trace(ctx, t, op) {
    for (const p of t.parts) if ((p.op === 'cut') === (op === 'cut')) PART_TYPES[p.type].trace(ctx, p);
  }

  // Parts that don't touch or overlap the first part's group.
  function disconnected(t) {
    const ps = adds(t);
    if (ps.length < 2) return [];
    const bs = ps.map(p => PART_TYPES[p.type].bounds(p));
    const touch = (a, b) => {
      const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
      const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
      return ox >= -1e-6 && oy >= -1e-6 && (ox > 1e-6 || oy > 1e-6); // share an edge, not just a corner
    };
    const seen = new Set([0]), stack = [0];
    while (stack.length) {
      const i = stack.pop();
      for (let j = 0; j < ps.length; j++) if (!seen.has(j) && touch(bs[i], bs[j])) { seen.add(j); stack.push(j); }
    }
    return ps.filter((_, i) => !seen.has(i));
  }

  function describe(t) {
    const b = bounds(t), n = adds(t).length;
    return n === 1 ? `${r1(b.w)}" × ${r1(b.h)}"` : `${r1(b.w)}" × ${r1(b.h)}" overall, ${n} sections`;
  }

  root.SlotTable = { PART_TYPES, PRESETS, rect, fromPreset, normalize, contains, bounds, corners, edges, fitsTrack, trace, disconnected, describe };
})(typeof window !== 'undefined' ? window : globalThis);
