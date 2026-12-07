/* Table geometry. A table is a list of parts: { type, op, ... }, where op 'add'
 * adds area (a section) and op 'cut' removes it (a cut-out). Part types:
 *   'rect':   { x, y, w, h, angle?, r? }  lower-left corner x/y, optional rotation
 *             (degrees, about the centre) and corner radius
 *   'poly':   { points: [[x, y], ...] }
 *   'circle': { x, y, r, start?, end? }  centre and radius; with start/end (degrees)
 *             a sector (for D-shaped ends or curved corners)
 * Every part becomes a polygon (curves split finely); the table outline is the union
 * of the sections minus the cut-outs, computed with polygon-clipping and cached.
 * Everything outside this module asks only: contains(), fitsTrack(), distanceToEdge(),
 * bounds(), edges(), trace()/traceOutline() and describe(). */
(function (root) {
  'use strict';
  const DEG = Math.PI / 180;
  const ARC_TOL = 0.05;   // curves are split so no point is further than this from the true curve

  const r1 = v => Math.round(v * 10) / 10;
  // Number of straight pieces for an arc of radius r through `deg` degrees.
  const arcSteps = (r, deg) => Math.max(2, Math.ceil((deg * DEG) / (2 * Math.acos(Math.max(-1, 1 - ARC_TOL / Math.max(r, ARC_TOL))))));

  // Counter-clockwise ring for each part type.
  function rectRing(p) {
    const w = p.w, h = p.h, rr = Math.max(0, Math.min(+p.r || 0, w / 2, h / 2));
    let pts;
    if (rr > 0) {
      pts = [];
      const corners = [[w - rr, rr, -90], [w - rr, h - rr, 0], [rr, h - rr, 90], [rr, rr, 180]];
      for (const [cx, cy, a0] of corners) {
        const n = arcSteps(rr, 90);
        for (let i = 0; i <= n; i++) {
          const a = (a0 + (90 * i) / n) * DEG;
          pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
        }
      }
    } else pts = [[0, 0], [w, 0], [w, h], [0, h]];
    const ang = (+p.angle || 0) * DEG, c = Math.cos(ang), s = Math.sin(ang);
    return pts.map(([x, y]) => {
      if (!ang) return [p.x + x, p.y + y];
      const dx = x - w / 2, dy = y - h / 2;
      return [p.x + w / 2 + dx * c - dy * s, p.y + h / 2 + dx * s + dy * c];
    });
  }
  function circleRing(p) {
    const full = p.start === undefined || p.end === undefined;
    let a0 = full ? 0 : +p.start, a1 = full ? 360 : +p.end;
    if (a1 <= a0) a1 += 360;
    const n = arcSteps(p.r, a1 - a0), pts = [];
    for (let i = 0; i <= (full ? n - 1 : n); i++) {
      const a = (a0 + ((a1 - a0) * i) / n) * DEG;
      pts.push([p.x + p.r * Math.cos(a), p.y + p.r * Math.sin(a)]);
    }
    if (!full) pts.push([p.x, p.y]);
    return pts;
  }
  const signedArea = ring => {
    let a = 0;
    for (let i = 0; i < ring.length; i++) { const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % ring.length]; a += x0 * y1 - x1 * y0; }
    return a / 2;
  };
  const ccw = ring => (signedArea(ring) < 0 ? ring.slice().reverse() : ring);

  function ringContains(ring, x, y) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function ringBounds(ring) {
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const [x, y] of ring) { b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x); b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y); }
    return b;
  }
  const ringSides = ring => ring.map(([x0, y0], i) => {
    const [x1, y1] = ring[(i + 1) % ring.length], L = Math.hypot(x1 - x0, y1 - y0) || 1;
    return [x0, y0, x1, y1, (y1 - y0) / L, -(x1 - x0) / L]; // outward normal of a CCW ring
  });
  const traceRing = (ctx, ring) => {
    ring.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  };

  // Each type: ring (CCW polygon), contains, bounds, sides, trace and describe.
  function typeFrom(ringOf, describe) {
    return {
      ring: p => ccw(ringOf(p)),
      contains: (p, x, y) => ringContains(ccw(ringOf(p)), x, y),
      bounds: p => ringBounds(ringOf(p)),
      corners: p => ringOf(p),
      sides: p => ringSides(ccw(ringOf(p))),
      trace: (ctx, p) => traceRing(ctx, ringOf(p)),
      describe,
    };
  }
  const PART_TYPES = {
    rect: Object.assign(typeFrom(rectRing, p => `${r1(p.w)}" × ${r1(p.h)}"${p.angle ? ` at ${r1(p.angle)}°` : ''}${p.r ? `, ${r1(p.r)}" corners` : ''}`), {
      // Plain rectangles keep the exact, fast tests.
      contains: (p, x, y) => (p.angle || p.r) ? ringContains(ccw(rectRing(p)), x, y)
        : x >= p.x - 1e-6 && x <= p.x + p.w + 1e-6 && y >= p.y - 1e-6 && y <= p.y + p.h + 1e-6,
    }),
    poly: typeFrom(p => p.points.map(([x, y]) => [x, y]), p => `${p.points.length}-sided shape`),
    circle: typeFrom(circleRing, p => (p.start === undefined ? `circle, ${r1(p.r)}" radius` : `${r1(p.r)}" radius arc`)),
  };

  const PRESETS = {
    rect: { label: 'Rectangle 6′ × 3′', parts: [[0, 0, 72, 36]] },
    door: { label: 'Door 80″ × 36″', parts: [[0, 0, 80, 36]] },
    sheet: { label: 'Sheet 8′ × 4′', parts: [[0, 0, 96, 48]] },
    L: { label: 'L shape', parts: [[0, 0, 96, 30], [0, 30, 30, 42]] },
    U: { label: 'U shape', parts: [[0, 0, 96, 30], [0, 30, 30, 42], [66, 30, 30, 42]] },
    T: { label: 'T shape', parts: [[0, 42, 96, 30], [33, 0, 30, 42]] },
  };

  let nextId = 1;
  const newId = () => 'p' + (nextId++) + Date.now().toString(36);
  const rect = (x, y, w, h, op) => ({ id: newId(), type: 'rect', op: op || 'add', x, y, w, h });

  function fromPreset(key) {
    return { parts: PRESETS[key].parts.map(a => rect(...a)) };
  }

  // Accept the old { w, h } form as well as { parts }.
  // A part with the fields its type needs (files from elsewhere may be damaged).
  const fin = v => typeof v === 'number' && isFinite(v);
  function validPart(p) {
    if (!p || !PART_TYPES[p.type]) return false;
    if (p.type === 'rect') return fin(p.x) && fin(p.y) && p.w > 0 && p.h > 0;
    if (p.type === 'circle') return fin(p.x) && fin(p.y) && p.r > 0 && (p.start === undefined || (fin(p.start) && fin(p.end)));
    return Array.isArray(p.points) && p.points.length >= 3 && p.points.every(q => Array.isArray(q) && fin(q[0]) && fin(q[1]));
  }
  // Anchors (docs/TABLE-COVERAGE-DESIGN.md): points with a radius that layouts should
  // touch or encircle, or keep clear of. They don't change the table's shape.
  const ANCHOR_KINDS = ['touch', 'encircle', 'avoid'];
  function normalizeAnchors(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(a => a && ANCHOR_KINDS.includes(a.kind) && fin(a.x) && fin(a.y) && fin(a.r) && a.r > 0)
      .map(a => ({ id: a.id || newId(), kind: a.kind, x: a.x, y: a.y, r: a.r }));
  }
  function normalize(t) {
    const parts = t && Array.isArray(t.parts) ? t.parts.filter(validPart) : [];
    const anchors = normalizeAnchors(t && t.anchors);
    if (parts.some(p => p.op !== 'cut')) {
      return { parts: parts.map(p => ({ op: 'add', ...p, id: p.id || newId() })), anchors };
    }
    const w = t && +t.w > 0 ? +t.w : 72, h = t && +t.h > 0 ? +t.h : 36;
    return { parts: [rect(0, 0, w, h)], anchors };
  }

  const adds = t => t.parts.filter(p => p.op !== 'cut');
  const cuts = t => t.parts.filter(p => p.op === 'cut');

  // ---- Compiled outline ----------------------------------------------------------
  // Union of sections minus cut-outs, as polygons with holes, plus indexes for fast
  // queries: boundary segments in a grid (distance) and in horizontal bands (inside
  // test). Cached per table and rebuilt when any part changes.
  const CELL = 4, BAND = 1;
  const cache = new WeakMap();
  const sigOf = t => t.parts.map(p => `${p.type}|${p.op}|${p.x}|${p.y}|${p.w}|${p.h}|${p.r}|${p.angle}|${p.start}|${p.end}|${p.points ? p.points.join(';') : ''}`).join('#');

  // Drop repeated and collinear points (where sections meet), so edges are whole.
  function tidy(ring) {
    const out = [];
    for (const pt of ring) {
      const last = out[out.length - 1];
      if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 1e-7) out.push([pt[0], pt[1]]);
    }
    if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-7) out.pop();
    let changed = true;
    while (changed && out.length > 3) {
      changed = false;
      for (let i = 0; i < out.length; i++) {
        const a = out[(i - 1 + out.length) % out.length], b = out[i], c = out[(i + 1) % out.length];
        const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
        const len = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
        if (Math.abs(cross) / len < 1e-7) { out.splice(i, 1); changed = true; break; }
      }
    }
    return out;
  }

  function compile(t) {
    const sig = sigOf(t);
    const hit = cache.get(t);
    if (hit && hit.sig === sig) return hit;
    const pc = root.polygonClipping;
    const ringsOf = list => list.map(p => [PART_TYPES[p.type].ring(p)]).filter(g => g[0].length >= 3);
    const A = ringsOf(adds(t)), C = ringsOf(cuts(t));
    let polys;
    if (!A.length) polys = [];
    else if (pc) {
      let u = pc.union(...A);
      if (C.length) u = pc.difference(u, ...C);
      polys = u;
    } else polys = A; // no clipping library: sections only (cut-outs ignored)
    // Outer rings counter-clockwise, holes clockwise, so the table is always on the left.
    const outline = polys.map(poly => poly.map((ring, k) => {
      let r = tidy(ring);
      const a = signedArea(r);
      if ((k === 0 && a < 0) || (k > 0 && a > 0)) r = r.reverse();
      return r;
    }).filter(r => r.length >= 3)).filter(p => p.length);

    const segs = [];
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const poly of outline) for (const ring of poly) {
      for (const s of ringSides(ring)) segs.push(s);
      const rb = ringBounds(ring);
      b.minX = Math.min(b.minX, rb.minX); b.maxX = Math.max(b.maxX, rb.maxX); b.minY = Math.min(b.minY, rb.minY); b.maxY = Math.max(b.maxY, rb.maxY);
    }
    const ok = isFinite(b.minX);
    const bounds = ok ? { ...b, w: b.maxX - b.minX, h: b.maxY - b.minY } : { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0 };
    // Segment grid (for distances) and y-bands (for the inside test).
    const gw = ok ? Math.ceil(bounds.w / CELL) + 1 : 1, gh = ok ? Math.ceil(bounds.h / CELL) + 1 : 1;
    const grid = Array.from({ length: gw * gh }, () => []);
    const nb = ok ? Math.ceil(bounds.h / BAND) + 1 : 1;
    const bands = Array.from({ length: nb }, () => []);
    segs.forEach((s, i) => {
      const [x0, y0, x1, y1] = s;
      const i0 = Math.floor((Math.min(x0, x1) - bounds.minX) / CELL), i1 = Math.floor((Math.max(x0, x1) - bounds.minX) / CELL);
      const j0 = Math.floor((Math.min(y0, y1) - bounds.minY) / CELL), j1 = Math.floor((Math.max(y0, y1) - bounds.minY) / CELL);
      for (let j = Math.max(0, j0); j <= Math.min(gh - 1, j1); j++) for (let ii = Math.max(0, i0); ii <= Math.min(gw - 1, i1); ii++) grid[j * gw + ii].push(i);
      const b0 = Math.floor((Math.min(y0, y1) - bounds.minY) / BAND), b1 = Math.floor((Math.max(y0, y1) - bounds.minY) / BAND);
      for (let k = Math.max(0, b0); k <= Math.min(nb - 1, b1); k++) bands[k].push(i);
    });
    const c = { sig, outline, segs, bounds, gw, gh, grid, bands };
    cache.set(t, c);
    return c;
  }

  function segDist2(s, x, y) {
    const [x0, y0, x1, y1] = s, dx = x1 - x0, dy = y1 - y0;
    const L2 = dx * dx + dy * dy;
    let u = L2 ? ((x - x0) * dx + (y - y0) * dy) / L2 : 0;
    u = Math.max(0, Math.min(1, u));
    const px = x0 + u * dx - x, py = y0 + u * dy - y;
    return px * px + py * py;
  }

  // Distance from (x, y) to the nearest table edge (outer edge or cut-out edge).
  function distanceToEdge(t, x, y) {
    const c = compile(t);
    if (!c.segs.length) return Infinity;
    const ci = Math.floor((x - c.bounds.minX) / CELL), cj = Math.floor((y - c.bounds.minY) / CELL);
    let best = Infinity;
    const maxK = Math.max(c.gw, c.gh) + Math.ceil(Math.max(Math.abs(ci), Math.abs(cj)));
    for (let k = 0; k <= maxK; k++) {
      // Cells on the ring at Chebyshev distance k.
      for (let j = cj - k; j <= cj + k; j++) {
        if (j < 0 || j >= c.gh) continue;
        const step = j === cj - k || j === cj + k ? 1 : 2 * k || 1;
        for (let i = ci - k; i <= ci + k; i += step) {
          if (i < 0 || i >= c.gw) continue;
          for (const si of c.grid[j * c.gw + i]) best = Math.min(best, segDist2(c.segs[si], x, y));
        }
      }
      // Everything within k*CELL of the point has been seen.
      if (best <= (k * CELL) ** 2) break;
    }
    return Math.sqrt(best);
  }

  // Inside the table (edges count as inside).
  function contains(t, x, y) {
    const c = compile(t), b = c.bounds;
    if (x < b.minX - 1e-6 || x > b.maxX + 1e-6 || y < b.minY - 1e-6 || y > b.maxY + 1e-6) return false;
    const k = Math.min(c.bands.length - 1, Math.max(0, Math.floor((y - b.minY) / BAND)));
    let inside = false;
    for (const si of c.bands[k]) {
      const [x0, y0, x1, y1] = c.segs[si];
      if ((y0 > y) !== (y1 > y) && x < ((x1 - x0) * (y - y0)) / (y1 - y0) + x0) inside = !inside;
    }
    return inside || distanceToEdge(t, x, y) < 1e-6;
  }

  function bounds(t) { return { ...compile(t).bounds }; }

  // Kept for older callers: fitsTrack no longer needs corner lists.
  function corners() { return []; }

  // Does a disc of radius r around (x, y) lie on the table? Exact for any outline.
  function fitsTrack(t, x, y, r) {
    if (distanceToEdge(t, x, y) < r - 1e-9) return false;
    return contains(t, x, y);
  }

  // Outer edges of the table facing one way ('bottom', 'top', 'left', 'right'), as
  // straight segments { x0, y0, x1, y1, nx, ny } with the outward normal. Edges of
  // cut-outs count too (their outward side faces into the hole).
  const SIDE_NORMALS = { bottom: [0, -1], top: [0, 1], left: [-1, 0], right: [1, 0] };
  function edges(t, side) {
    const want = SIDE_NORMALS[side];
    return compile(t).segs
      .filter(([, , , , nx, ny]) => !want || (Math.abs(nx - want[0]) < 0.02 && Math.abs(ny - want[1]) < 0.02))
      .map(([x0, y0, x1, y1, nx, ny]) => ({ x0, y0, x1, y1, nx, ny }));
  }

  // Trace the parts with the given op (each part's own shape).
  function trace(ctx, t, op) {
    for (const p of t.parts) if ((p.op === 'cut') === (op === 'cut')) PART_TYPES[p.type].trace(ctx, p);
  }
  // Trace the table outline with its holes (fill with 'evenodd' or the default rule).
  function traceOutline(ctx, t) {
    for (const poly of compile(t).outline) for (const ring of poly) traceRing(ctx, ring);
  }
  function outline(t) { return compile(t).outline; }

  // Sections that don't touch the first section's group (sharing an edge, not just a corner).
  function disconnected(t) {
    const ps = adds(t);
    if (ps.length < 2) return [];
    const pc = root.polygonClipping;
    const rings = ps.map(p => [PART_TYPES[p.type].ring(p)]);
    const touch = (i, j) => {
      if (pc) {
        // Joined when their union is one piece and they share more than a point.
        const u = pc.union(rings[i], rings[j]);
        if (u.length !== 1) return false;
        const area = poly => poly.reduce((a, r, k) => a + (k ? -1 : 1) * Math.abs(signedArea(r)), 0);
        return Math.abs(area(u[0]) - (Math.abs(signedArea(rings[i][0])) + Math.abs(signedArea(rings[j][0])))) > 1e-6 ||
          sharesEdge(rings[i][0], rings[j][0]);
      }
      const a = PART_TYPES[ps[i].type].bounds(ps[i]), b = PART_TYPES[ps[j].type].bounds(ps[j]);
      const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX), oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
      return ox >= -1e-6 && oy >= -1e-6 && (ox > 1e-6 || oy > 1e-6);
    };
    const seen = new Set([0]), stack = [0];
    while (stack.length) {
      const i = stack.pop();
      for (let j = 0; j < ps.length; j++) if (!seen.has(j) && touch(i, j)) { seen.add(j); stack.push(j); }
    }
    return ps.filter((_, i) => !seen.has(i));
  }
  // Two rings share a stretch of edge (collinear, overlapping by more than a hair).
  function sharesEdge(a, b) {
    for (const [ax0, ay0, ax1, ay1] of ringSides(a)) {
      const dx = ax1 - ax0, dy = ay1 - ay0, L = Math.hypot(dx, dy);
      if (!L) continue;
      for (const [bx0, by0, bx1, by1] of ringSides(b)) {
        const c0 = (dx * (by0 - ay0) - dy * (bx0 - ax0)) / L, c1 = (dx * (by1 - ay1) - dy * (bx1 - ax1)) / L;
        if (Math.abs(c0) > 1e-6 || Math.abs(c1) > 1e-6) continue;
        const u0 = ((bx0 - ax0) * dx + (by0 - ay0) * dy) / L, u1 = ((bx1 - ax0) * dx + (by1 - ay0) * dy) / L;
        if (Math.min(L, Math.max(u0, u1)) - Math.max(0, Math.min(u0, u1)) > 1e-6) return true;
      }
    }
    return false;
  }

  // Area inside the outline (square inches).
  function area(t) {
    return outline(t).reduce((a, poly) => a + poly.reduce((b, ring, k) => b + (k ? -1 : 1) * Math.abs(signedArea(ring)), 0), 0);
  }
  // A copy of a part moved by dx, dy (same id); clonePart gives the copy a new id.
  const r2 = v => Math.round(v * 100) / 100;
  function translate(p, dx, dy) {
    const q = JSON.parse(JSON.stringify(p));
    if (Array.isArray(q.points)) q.points = q.points.map(([x, y]) => [r2(x + dx), r2(y + dy)]);
    else { q.x = r2(q.x + dx); q.y = r2(q.y + dy); }
    return q;
  }
  const clonePart = (p, dx, dy) => Object.assign(translate(p, dx || 0, dy || 0), { id: newId() });

  function describe(t) {
    const b = bounds(t), n = adds(t).length;
    return n === 1 ? `${r1(b.w)}" × ${r1(b.h)}"` : `${r1(b.w)}" × ${r1(b.h)}" overall, ${n} sections`;
  }

  root.SlotTable = {
    PART_TYPES, PRESETS, rect, fromPreset, normalize, contains, bounds, corners, edges, fitsTrack, distanceToEdge,
    trace, traceOutline, outline, disconnected, describe, area, translate, clonePart, ANCHOR_KINDS, newId,
  };
})(typeof window !== 'undefined' ? window : globalThis);
