/* Table view: build the table on the canvas. Drag shapes in from the palette,
 * select (Shift adds to the selection), move, and edit the selected part with its
 * handles:
 *   rectangles  eight size handles, a rotate handle (15° steps) and a corner-radius handle
 *   circles     a radius handle, and for arcs a rotate handle
 *   polygons    a handle on each point (double-click one to remove it), a "+" in the
 *               middle of each side (drag it to add a point) and a rotate handle
 * Polygons are drawn point by point with the Polygon tool. Moves and resizes snap
 * to the grid (1" or 1/2"), to the edges of other parts and to the origin axes;
 * hold Alt to place or rotate freely. The Editor hands its mouse events and
 * drawing to this tool while the Table view is open. */
(function (root) {
  'use strict';
  const T = root.SlotTable;
  const DEG = Math.PI / 180;
  const HANDLE = 5;     // handle half-size, px
  const SNAP_PX = 8;    // edge snapping distance, px
  const ROT_PX = 28;    // rotate handle distance outside the part, px
  const RAD_PX = 14;    // corner-radius handle inset, px
  const MIN_SIZE = 3;   // smallest width or depth, in
  const ROT_STEP = 15;  // rotation snap, degrees
  const K45 = 1 - Math.SQRT1_2;

  const poly = (points, op) => T.clonePart({ type: 'poly', op: op || 'add', points }, 0, 0);
  const circle = (r, op, start, end) => T.clonePart(start === undefined
    ? { type: 'circle', op: op || 'add', x: 0, y: 0, r } : { type: 'circle', op: op || 'add', x: 0, y: 0, r, start, end }, 0, 0);

  // Palette shapes; `draw` starts the polygon tool instead of placing a shape.
  const PALETTE = {
    section: { label: 'Rect', title: 'A rectangular table section (24" × 24")', make: () => [T.rect(0, 0, 24, 24)] },
    cut: { label: 'Cut-out', title: 'A rectangular hole in the table (12" × 12")', make: () => [T.rect(0, 0, 12, 12, 'cut')] },
    L: { label: 'L', title: 'L-shaped table (two sections)', make: () => T.fromPreset('L').parts },
    U: { label: 'U', title: 'U-shaped table (three sections)', make: () => T.fromPreset('U').parts },
    T: { label: 'T', title: 'T-shaped table (two sections)', make: () => T.fromPreset('T').parts },
    tri: { label: 'Angled', title: 'A 45° angled section (24" triangle), for clipped or angled corners', make: () => [poly([[0, 0], [24, 0], [0, 24]])] },
    poly: { label: 'Polygon…', title: 'Draw any straight-edged shape: click each corner, then double-click (or press Enter) to finish', draw: true,
      make: () => [poly([[0, 0], [24, 0], [30, 14], [12, 24], [0, 16]])] },
    circle: { label: 'Circle', title: 'A round section (18" radius)', make: () => [circle(18)] },
    dend: { label: 'D end', title: 'A half circle (18" radius), for rounded table ends', make: () => [circle(18, 'add', -90, 90)] },
    corner: { label: 'Curved corner', title: 'A quarter circle (24" radius), for a rounded corner', make: () => [circle(24, 'add', 0, 90)] },
    hole: { label: 'Round hole', title: 'A round hole in the table (6" radius)', make: () => [circle(6, 'cut')] },
  };

  // Anchors the layout finder must touch, go around, or keep out of (radius 6").
  const ANCHORS = {
    touch: { label: 'Touch', title: 'Touch anchor: the track must pass within its radius' },
    encircle: { label: 'Encircle', title: 'Encircle anchor: the loop must go around it, clear of its radius (a mountain, a building)' },
    avoid: { label: 'Avoid', title: 'Avoid anchor: no track inside its radius (scenery, a support post)' },
  };
  const ANCHOR_R = 6;

  const partBounds = p => T.PART_TYPES[p.type].bounds(p);
  function groupBounds(parts) {
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of parts) {
      const q = partBounds(p);
      b.minX = Math.min(b.minX, q.minX); b.minY = Math.min(b.minY, q.minY);
      b.maxX = Math.max(b.maxX, q.maxX); b.maxY = Math.max(b.maxY, q.maxY);
    }
    return b;
  }
  const r2 = v => Math.round(v * 100) / 100;
  const roundTo = (v, step) => r2(Math.round(v / step) * step);
  const normDeg = a => { a = ((a % 360) + 360) % 360; return r2(a > 180 ? a - 360 : a); };
  const copy = p => JSON.parse(JSON.stringify(p));

  // A rectangle's own frame: centre and rotation. u runs along its width, v along its depth.
  function frame(p) {
    const a = (+p.angle || 0) * DEG;
    return { cx: p.x + p.w / 2, cy: p.y + p.h / 2, c: Math.cos(a), s: Math.sin(a) };
  }
  const toW = (f, u, v) => ({ x: f.cx + u * f.c - v * f.s, y: f.cy + u * f.s + v * f.c });
  const toL = (f, x, y) => { const dx = x - f.cx, dy = y - f.cy; return { u: dx * f.c + dy * f.s, v: -dx * f.s + dy * f.c }; };
  const isSector = p => p.type === 'circle' && p.start !== undefined && p.end !== undefined;
  const midAngle = p => { let a1 = +p.end; if (a1 <= +p.start) a1 += 360; return (+p.start + a1) / 2; };

  class TableTool {
    constructor(editor, app) {
      this.ed = editor; this.app = app;
      this.guides = [];     // [{ axis: 'x' | 'y', v }] alignment lines to draw
      this.ghost = null;    // parts being dragged in from the palette
      this.drawing = null;  // polygon being drawn: { op, pts, hover }
    }
    get parts() { return this.app.state.table.parts; }
    get anchors() { return this.app.state.table.anchors || []; }
    get step() { return this.app.tableSnap(); }
    get s() { return this.ed.view.s; }
    toScreen(x, y) { const v = this.ed.view; return { x: v.ox + x * v.s, y: v.oy - y * v.s }; }

    // Snap positions `vals` (edges of what is moving) to `targets`, else the first to the grid.
    // Returns the shift to apply and the target snapped to (for a guide line).
    snap(vals, targets, free) {
      if (free) return { d: 0 };
      let best = null;
      const tol = SNAP_PX / this.s;
      for (const v of vals) for (const t of targets) {
        const d = t - v;
        if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t };
      }
      return best || { d: roundTo(vals[0], this.step) - vals[0] };
    }
    targets(skip) {
      const xs = [0], ys = [0];
      this.parts.forEach((p, i) => {
        if (skip.has(i)) return;
        const b = partBounds(p);
        xs.push(b.minX, b.maxX); ys.push(b.minY, b.maxY);
        if (p.type === 'poly') for (const [x, y] of p.points) { xs.push(x); ys.push(y); }
      });
      return { xs, ys };
    }
    // Shift (dx, dy) that snaps a group with bounds b, moved by (dx, dy), into place.
    snapMove(b, dx, dy, skip, free) {
      const { xs, ys } = this.targets(skip);
      const sx = this.snap([b.minX + dx, b.maxX + dx], xs, free), sy = this.snap([b.minY + dy, b.maxY + dy], ys, free);
      this.guides = [];
      if (sx.at !== undefined) this.guides.push({ axis: 'x', v: sx.at });
      if (sy.at !== undefined) this.guides.push({ axis: 'y', v: sy.at });
      return { dx: dx + sx.d, dy: dy + sy.d };
    }
    // A single point snapped to other parts' edges and corners, else the grid.
    snapPoint(x, y, skip, free) {
      const { xs, ys } = this.targets(skip);
      const sx = this.snap([x], xs, free), sy = this.snap([y], ys, free);
      this.guides = [];
      if (sx.at !== undefined) this.guides.push({ axis: 'x', v: sx.at });
      if (sy.at !== undefined) this.guides.push({ axis: 'y', v: sy.at });
      return { x: r2(x + sx.d), y: r2(y + sy.d) };
    }

    // ---- Handles ----------------------------------------------------------------

    // Handles of the selected part (one part selected): { kind, x, y, ... } in world units.
    handles() {
      const ak = this.app.selAnchor, a = ak >= 0 && this.anchors[ak];
      if (a && !this.drawing) return [{ kind: 'arad', x: a.x + a.r, y: a.y }];
      const sel = this.app.selParts;
      if (sel.length !== 1 || this.drawing) return [];
      const i = sel[0], p = this.parts[i], s = this.s, out = [];
      if (!p) return out;
      if (p.type === 'rect') {
        const f = frame(p), w = p.w / 2, h = p.h / 2;
        for (const hx of [-1, 0, 1]) for (const hy of [-1, 0, 1]) {
          if (hx || hy) out.push({ kind: 'size', hx, hy, ...toW(f, hx * w, hy * h) });
        }
        out.push({ kind: 'rot', ...toW(f, 0, h + ROT_PX / s), from: toW(f, 0, h) });
        const r = Math.min(+p.r || 0, w, h), inset = r * K45 + RAD_PX / s;
        out.push({ kind: 'corner', ...toW(f, w - inset, h - inset) });
      } else if (p.type === 'circle') {
        const a = (isSector(p) ? midAngle(p) : 0) * DEG, c = Math.cos(a), sn = Math.sin(a);
        out.push({ kind: 'radius', x: p.x + p.r * c, y: p.y + p.r * sn });
        if (isSector(p)) out.push({ kind: 'rot', x: p.x + (p.r + ROT_PX / s) * c, y: p.y + (p.r + ROT_PX / s) * sn, from: { x: p.x + p.r * c, y: p.y + p.r * sn } });
      } else if (p.type === 'poly') {
        const n = p.points.length;
        p.points.forEach(([x, y], k) => {
          out.push({ kind: 'vtx', k, x, y });
          const [x1, y1] = p.points[(k + 1) % n];
          out.push({ kind: 'mid', k, x: (x + x1) / 2, y: (y + y1) / 2 });
        });
        const b = partBounds(p), cx = (b.minX + b.maxX) / 2;
        out.push({ kind: 'rot', x: cx, y: b.maxY + ROT_PX / s, from: { x: cx, y: b.maxY } });
      }
      return out;
    }
    hitHandle(sx, sy) {
      // Points and rotate handles win over side midpoints if they overlap.
      const hs = this.handles().sort((a, b) => (a.kind === 'mid') - (b.kind === 'mid'));
      for (const h of hs) {
        const q = this.toScreen(h.x, h.y);
        if (Math.abs(q.x - sx) <= HANDLE + 2 && Math.abs(q.y - sy) <= HANDLE + 2) return h;
      }
      return null;
    }
    // The part under the point; where parts overlap, the smallest (so cut-outs and
    // small sections on a big one can be picked).
    // The anchor under the point (its circle, or near its centre); the smallest wins.
    hitAnchor(pt) {
      let best = -1, br = Infinity;
      this.anchors.forEach((a, k) => {
        const d = Math.hypot(pt.x - a.x, pt.y - a.y);
        if ((d <= a.r || d * this.s <= 8) && a.r < br) { br = a.r; best = k; }
      });
      return best;
    }
    hitPart(pt) {
      let best = -1, ba = Infinity;
      this.parts.forEach((p, i) => {
        if (!T.PART_TYPES[p.type].contains(p, pt.x, pt.y)) return;
        const b = partBounds(p), a = (b.maxX - b.minX) * (b.maxY - b.minY);
        if (a < ba - 1e-9) { ba = a; best = i; }
      });
      return best;
    }

    // ---- Mouse ----------------------------------------------------------------

    onDown(e, pt) {
      if (this.drawing) {
        if (e.button === 0) this.addDrawPoint(pt, e.altKey);
        return { mode: e.button === 0 ? 'draw' : 'pan' };
      }
      const h = e.button === 0 ? this.hitHandle(pt.sx, pt.sy) : null;
      if (h && h.kind === 'arad') return { mode: 'arad', k: this.app.selAnchor, base: copy(this.anchors[this.app.selAnchor]), p0: { x: pt.x, y: pt.y } };
      if (h) {
        const i = this.app.selParts[0], base = copy(this.parts[i]);
        const d = { mode: h.kind, h, i, base, p0: { x: pt.x, y: pt.y } };
        if (h.kind === 'rot') {
          d.c = base.type === 'rect' ? { x: frame(base).cx, y: frame(base).cy }
            : base.type === 'circle' ? { x: base.x, y: base.y }
              : (b => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }))(partBounds(base));
          d.a0 = Math.atan2(pt.y - d.c.y, pt.x - d.c.x) / DEG;
        }
        return d;
      }
      const ah = e.button === 0 ? this.hitAnchor(pt) : -1;
      if (ah >= 0) {
        this.app.selectAnchor(ah);
        return { mode: 'anchor', k: ah, base: copy(this.anchors[ah]) };
      }
      const hit = e.button === 0 ? this.hitPart(pt) : -1;
      if (hit < 0) return { mode: 'pan', clear: e.button === 0 && !e.shiftKey };
      const app = this.app;
      let sel = app.selParts.slice(), toggle = false;
      if (e.shiftKey) {
        // Shift-click adds or removes a part; a drag still moves the whole selection.
        if (sel.includes(hit)) toggle = true; else sel.push(hit);
      } else if (!sel.includes(hit)) sel = [hit];
      app.setPartSelection(sel);
      return { mode: 'part', hit, toggle, sel, shift: e.shiftKey, base: sel.map(i => copy(this.parts[i])) };
    }

    onMove(e, d, dx, dy) {
      const s = this.s, free = e.altKey;
      const m = d.p0 && { x: d.p0.x + dx / s, y: d.p0.y - dy / s };   // mouse, world
      const parts = this.parts;
      if (d.mode === 'anchor') {
        const a = this.anchors[d.k], q = this.snapPoint(d.base.x + dx / s, d.base.y - dy / s, new Set(), free);
        a.x = q.x; a.y = q.y;
        this.app.tableChanged(true);
        return;
      }
      if (d.mode === 'arad') {
        const a = this.anchors[d.k];
        let r = Math.max(0.5, Math.hypot(m.x - d.base.x, m.y - d.base.y));
        if (!free) r = Math.max(0.5, roundTo(r, this.step));
        a.r = r2(r);
        this.app.tableChanged(true);
        return;
      }
      if (d.mode === 'part') {
        const b = groupBounds(d.base);
        const mv = this.snapMove(b, dx / s, -dy / s, new Set(d.sel), free);
        d.sel.forEach((i, k) => { parts[i] = T.translate(d.base[k], mv.dx, mv.dy); });
      } else if (d.mode === 'size') {
        if (+d.base.angle) this.resizeRotated(parts[d.i], d.base, d.h, m, free);
        else this.resizeStraight(parts[d.i], d.base, d.h, d.i, dx, dy, free);
      } else if (d.mode === 'rot') {
        let delta = Math.atan2(m.y - d.c.y, m.x - d.c.x) / DEG - d.a0;
        const p = parts[d.i], b = d.base;
        if (b.type === 'rect') {
          let a = (+b.angle || 0) + delta;
          if (!free) a = Math.round(a / ROT_STEP) * ROT_STEP;
          p.angle = normDeg(a);
          if (!p.angle) delete p.angle;
        } else {
          if (!free) delta = Math.round(delta / ROT_STEP) * ROT_STEP;
          if (b.type === 'circle') { p.start = normDeg(b.start + delta); p.end = normDeg(b.end + delta); }
          else {
            const c = Math.cos(delta * DEG), sn = Math.sin(delta * DEG);
            p.points = b.points.map(([x, y]) => [r2(d.c.x + (x - d.c.x) * c - (y - d.c.y) * sn), r2(d.c.y + (x - d.c.x) * sn + (y - d.c.y) * c)]);
          }
        }
        this.rotInfo = { deg: b.type === 'rect' ? (p.angle || 0) : normDeg(delta), at: d.c };
      } else if (d.mode === 'corner') {
        const p = parts[d.i], b = d.base, f = frame(b), l = toL(f, m.x, m.y);
        const t = ((b.w / 2 - l.u) + (b.h / 2 - l.v)) / 2 - RAD_PX / s;
        let r = Math.max(0, Math.min(t / K45, b.w / 2, b.h / 2));
        if (!free) r = Math.min(roundTo(r, this.step), b.w / 2, b.h / 2);
        if (r > 0) p.r = r2(r); else delete p.r;
      } else if (d.mode === 'radius') {
        const p = parts[d.i];
        let r = Math.max(MIN_SIZE / 2, Math.hypot(m.x - d.base.x, m.y - d.base.y));
        if (!free) r = Math.max(MIN_SIZE / 2, roundTo(r, this.step));
        p.r = r2(r);
      } else if (d.mode === 'vtx' || d.mode === 'mid') {
        const p = parts[d.i];
        if (d.mode === 'mid') {
          // Dragging a side's "+" adds a point there, then moves it.
          d.mode = 'vtx'; d.h = { kind: 'vtx', k: d.h.k + 1 };
          p.points.splice(d.h.k, 0, [0, 0]);
        }
        const q = this.snapPoint(m.x, m.y, new Set([d.i]), free);
        p.points[d.h.k] = [q.x, q.y];
      }
      this.app.tableChanged(true);
    }

    // Axis-aligned rectangle: edges snap to other parts' edges and the grid.
    resizeStraight(p, b, h, i, dx, dy, free) {
      const s = this.s, { xs, ys } = this.targets(new Set([i]));
      this.guides = [];
      const edge = (v, ts, axis) => {
        const r = this.snap([v], ts, free);
        if (r.at !== undefined) this.guides.push({ axis, v: r.at });
        return r2(v + r.d);
      };
      if (h.hx === 1) p.w = Math.max(MIN_SIZE, r2(edge(b.x + b.w + dx / s, xs, 'x') - b.x));
      if (h.hx === -1) { const l = Math.min(b.x + b.w - MIN_SIZE, edge(b.x + dx / s, xs, 'x')); p.x = l; p.w = r2(b.x + b.w - l); }
      if (h.hy === 1) p.h = Math.max(MIN_SIZE, r2(edge(b.y + b.h - dy / s, ys, 'y') - b.y));
      if (h.hy === -1) { const l = Math.min(b.y + b.h - MIN_SIZE, edge(b.y - dy / s, ys, 'y')); p.y = l; p.h = r2(b.y + b.h - l); }
    }
    // Rotated rectangle: the opposite side stays put; sizes snap to the grid.
    resizeRotated(p, b, h, m, free) {
      const f = frame(b), l = toL(f, m.x, m.y);
      let L = -b.w / 2, R = b.w / 2, B = -b.h / 2, U = b.h / 2;
      const size = v => Math.max(MIN_SIZE, free ? v : roundTo(v, this.step));
      if (h.hx === 1) R = L + size(l.u - L);
      if (h.hx === -1) L = R - size(R - l.u);
      if (h.hy === 1) U = B + size(l.v - B);
      if (h.hy === -1) B = U - size(U - l.v);
      const c = toW(f, (L + R) / 2, (B + U) / 2), w = R - L, hh = U - B;
      p.w = r2(w); p.h = r2(hh); p.x = r2(c.x - w / 2); p.y = r2(c.y - hh / 2);
    }

    onUp(d) {
      this.guides = []; this.rotInfo = null;
      const app = this.app;
      if (d.mode === 'draw') { this.ed.draw(); return; }
      if (!d.moved) {
        if (d.mode === 'pan' && d.clear) { app.setPartSelection([]); app.selectAnchor(-1); }
        else if (d.mode === 'part' && d.toggle) app.setPartSelection(d.sel.filter(i => i !== d.hit));
        else if (d.mode === 'part' && !d.toggle && !d.shift && d.sel.length > 1) app.setPartSelection([d.hit]);
        this.ed.draw();
        return;
      }
      if (d.mode !== 'pan') app.commitTable(false);
    }

    // Double-click: finish a polygon being drawn; on a polygon's point, remove it;
    // on a polygon's side, add a point there.
    onDblClick(pt) {
      if (this.drawing) { this.finishDrawing(); return; }
      const sel = this.app.selParts, p = sel.length === 1 && this.parts[sel[0]];
      if (!p || p.type !== 'poly') return;
      const h = this.hitHandle(pt.sx, pt.sy);
      if (h && h.kind === 'vtx') {
        if (p.points.length <= 3) { this.app.notify('A shape needs at least 3 points.', 'bad'); return; }
        this.app.pushHistory();
        p.points.splice(h.k, 1);
        this.app.commitTable(false);
        return;
      }
      // Nearest side within a few pixels.
      let best = null;
      p.points.forEach(([x0, y0], k) => {
        const [x1, y1] = p.points[(k + 1) % p.points.length], L2 = (x1 - x0) ** 2 + (y1 - y0) ** 2 || 1;
        const t = Math.max(0, Math.min(1, ((pt.x - x0) * (x1 - x0) + (pt.y - y0) * (y1 - y0)) / L2));
        const qx = x0 + t * (x1 - x0), qy = y0 + t * (y1 - y0), dd = Math.hypot(pt.x - qx, pt.y - qy) * this.s;
        if (dd < 8 && (!best || dd < best.dd)) best = { k, dd, x: qx, y: qy };
      });
      if (!best) return;
      this.app.pushHistory();
      p.points.splice(best.k + 1, 0, [r2(best.x), r2(best.y)]);
      this.app.commitTable(false);
    }

    // Hover: cursor, and the rubber band while drawing a polygon.
    onHover(pt, e) {
      if (this.drawing) {
        this.drawing.hover = this.snapPoint(pt.x, pt.y, new Set(), e.altKey);
        this.ed.draw();
        return 'crosshair';
      }
      const h = this.hitHandle(pt.sx, pt.sy);
      if (h) {
        if (h.kind === 'size') {
          const p = this.parts[this.app.selParts[0]];
          const a = Math.atan2(h.hy * p.h, h.hx * p.w) / DEG + (+p.angle || 0);
          const k = ((Math.round(a / 45) % 4) + 4) % 4;
          return ['ew-resize', 'nesw-resize', 'ns-resize', 'nwse-resize'][k];
        }
        return h.kind === 'rot' ? 'grab' : h.kind === 'mid' ? 'copy' : h.kind === 'arad' ? 'ew-resize' : 'crosshair';
      }
      return this.hitAnchor(pt) >= 0 || this.hitPart(pt) >= 0 ? 'move' : '';
    }

    // ---- Polygon tool -------------------------------------------------------------

    startDrawing(op) {
      this.drawing = { op: op || 'add', pts: [], hover: null };
      this.app.setPartSelection([]);
      this.app.notify('Click each corner of the shape; double-click or press Enter to finish, Esc to cancel.');
      this.ed.canvas.style.cursor = 'crosshair';
    }
    addDrawPoint(pt, free) {
      const dr = this.drawing, q = this.snapPoint(pt.x, pt.y, new Set(), free);
      const first = dr.pts[0];
      // Clicking the first point again closes the shape.
      if (first && dr.pts.length >= 3 && Math.hypot(q.x - first[0], q.y - first[1]) * this.s < 8) { this.finishDrawing(); return; }
      const last = dr.pts[dr.pts.length - 1];
      if (!last || last[0] !== q.x || last[1] !== q.y) dr.pts.push([q.x, q.y]);
      this.ed.draw();
    }
    finishDrawing() {
      const dr = this.drawing;
      this.drawing = null; this.guides = [];
      const pts = dr.pts.filter((q, k) => !k || q[0] !== dr.pts[k - 1][0] || q[1] !== dr.pts[k - 1][1]);
      const area = pts.reduce((a, [x0, y0], k) => { const [x1, y1] = pts[(k + 1) % pts.length]; return a + x0 * y1 - x1 * y0; }, 0) / 2;
      if (pts.length < 3 || Math.abs(area) < 1) { this.app.notify('A shape needs at least 3 corners.', 'bad'); this.ed.draw(); return; }
      this.app.addParts([poly(pts, dr.op)]);
    }
    cancelDrawing() { this.drawing = null; this.guides = []; this.ed.draw(); }
    // Keys while drawing. Returns true if the key was used.
    onKey(e) {
      if (!this.drawing) return false;
      if (e.key === 'Enter') this.finishDrawing();
      else if (e.key === 'Escape') this.cancelDrawing();
      else if (e.key === 'Backspace' || e.key === 'Delete') { this.drawing.pts.pop(); this.ed.draw(); }
      else return false;
      return true;
    }

    // ---- Palette (drag in, or click to add in the middle of the view) ----------

    // Parts for palette shape `key`, centred on pt and snapped.
    place(key, pt, free) {
      const made = PALETTE[key].make(), b = groupBounds(made);
      const dx0 = pt.x - (b.minX + b.maxX) / 2, dy0 = pt.y - (b.minY + b.maxY) / 2;
      const m = this.snapMove(b, dx0, dy0, new Set(), free);
      return made.map(p => T.translate(p, m.dx, m.dy));
    }
    // An anchor of kind `kind` centred on pt, snapped.
    placeAnchor(kind, pt, free) {
      const q = this.snapPoint(pt.x, pt.y, new Set(), free);
      return { kind, x: q.x, y: q.y, r: ANCHOR_R };
    }
    dragOver(key, pt, free) {
      if (key.startsWith('anchor:')) { this.ghost = null; this.ghostAnchor = this.placeAnchor(key.slice(7), pt, free); }
      else this.ghost = this.place(key, pt, free);
      this.ed.draw();
    }
    dragEnd() { this.ghost = null; this.ghostAnchor = null; this.guides = []; this.ed.draw(); }
    drop(key, pt, free) {
      if (key.startsWith('anchor:')) {
        const a = this.placeAnchor(key.slice(7), pt, free);
        this.ghostAnchor = null; this.guides = [];
        this.app.addAnchor(a);
        return;
      }
      const parts = this.place(key, pt, free);
      this.ghost = null; this.guides = [];
      this.app.addParts(parts);
    }

    // ---- Drawing ----------------------------------------------------------------

    // World space (transform set by the Editor): highlights, problem parts, the ghost
    // and a polygon being drawn.
    drawWorld(ctx) {
      const s = this.s, app = this.app, flags = app.tableFlags();
      ctx.save();
      this.parts.forEach((p, i) => {
        const cut = p.op === 'cut', sel = app.selParts.includes(i), bad = flags.loose.has(i) || flags.thin.has(i);
        ctx.beginPath(); T.PART_TYPES[p.type].trace(ctx, p);
        if (sel) { ctx.fillStyle = 'rgba(255,210,63,.16)'; ctx.fill(); }
        ctx.setLineDash(cut ? [6 / s, 4 / s] : []);
        ctx.lineWidth = (sel ? 2 : 1) / s;
        ctx.strokeStyle = sel ? '#ffd23f' : bad ? '#ff6b6b' : cut ? '#e0a96d' : 'rgba(200,230,205,.55)';
        ctx.stroke();
      });
      if (this.ghost) {
        for (const p of this.ghost) {
          ctx.beginPath(); T.PART_TYPES[p.type].trace(ctx, p);
          ctx.fillStyle = p.op === 'cut' ? 'rgba(21,23,26,.6)' : 'rgba(111,168,255,.22)'; ctx.fill();
          ctx.setLineDash([5 / s, 4 / s]); ctx.lineWidth = 1.5 / s; ctx.strokeStyle = '#6fa8ff'; ctx.stroke();
        }
      }
      const ak = app.selAnchor, sa = ak >= 0 && this.anchors[ak];
      if (sa) {
        ctx.beginPath(); ctx.arc(sa.x, sa.y, sa.r + 3 / s, 0, Math.PI * 2);
        ctx.setLineDash([]); ctx.lineWidth = 2 / s; ctx.strokeStyle = '#ffd23f'; ctx.stroke();
      }
      if (this.ghostAnchor) root.SlotEditor.drawAnchors(ctx, [this.ghostAnchor], 1 / s);
      const dr = this.drawing;
      if (dr && dr.pts.length) {
        const pts = dr.hover ? [...dr.pts, [dr.hover.x, dr.hover.y]] : dr.pts;
        ctx.beginPath(); pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        if (pts.length > 2) { ctx.closePath(); ctx.fillStyle = 'rgba(111,168,255,.18)'; ctx.fill(); }
        ctx.setLineDash([]); ctx.lineWidth = 1.5 / s; ctx.strokeStyle = '#6fa8ff'; ctx.stroke();
      }
      ctx.restore();
    }

    // Screen space: origin axes, guides, labels and handles.
    drawScreen(ctx) {
      const ed = this.ed, app = this.app, w = ed.w, h = ed.h;
      const o = this.toScreen(0, 0);
      ctx.save();
      ctx.strokeStyle = 'rgba(255,210,63,.45)'; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(0, o.y); ctx.lineTo(w, o.y); ctx.moveTo(o.x, 0); ctx.lineTo(o.x, h); ctx.stroke();
      ctx.setLineDash([]); ctx.fillStyle = '#ffd23f'; ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText('0, 0', o.x + 4, o.y + 3);

      // Alignment guides.
      ctx.strokeStyle = '#ff5fd2'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (const g of this.guides) {
        if (g.axis === 'x') { const x = this.toScreen(g.v, 0).x; ctx.moveTo(x, 0); ctx.lineTo(x, h); }
        else { const y = this.toScreen(0, g.v).y; ctx.moveTo(0, y); ctx.lineTo(w, y); }
      }
      ctx.stroke(); ctx.setLineDash([]);

      // Number and size of each part at its centre.
      ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const boxes = [];
      const label = (b, txt, hi) => {
        const c = this.toScreen((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2);
        const tw = ctx.measureText(txt).width + 10;
        // Move down past labels already drawn (e.g. a cut-out in the middle of a section).
        for (let k = 0; k < 8 && boxes.some(q => Math.abs(q.x - c.x) < (q.w + tw) / 2 && Math.abs(q.y - c.y) < 22); k++) c.y += 24;
        boxes.push({ x: c.x, y: c.y, w: tw });
        ctx.fillStyle = 'rgba(20,22,26,.85)'; ctx.fillRect(c.x - tw / 2, c.y - 10, tw, 20);
        ctx.fillStyle = hi; ctx.fillText(txt, c.x, c.y);
      };
      // Smaller parts first, so a cut-out keeps its label and the section's moves aside.
      const area = p => { const b = partBounds(p); return (b.maxX - b.minX) * (b.maxY - b.minY); };
      const order = this.parts.map((p, i) => i).sort((i, j) => area(this.parts[i]) - area(this.parts[j]));
      order.forEach(i => {
        const p = this.parts[i];
        label(partBounds(p), `#${i + 1}${p.op === 'cut' ? ' cut' : ''}  ${T.PART_TYPES[p.type].describe(p)}`,
          app.selParts.includes(i) ? '#ffd23f' : p.op === 'cut' ? '#e0a96d' : '#e6e6e6');
      });
      const sa = app.selAnchor >= 0 && this.anchors[app.selAnchor];
      if (sa) {
        const q = this.toScreen(sa.x, sa.y), txt = `r ${r2(sa.r)}"  at ${r2(sa.x)}, ${r2(sa.y)}`;
        const tw = ctx.measureText(txt).width + 10, y = q.y + sa.r * this.s + 18;
        ctx.fillStyle = 'rgba(20,22,26,.85)'; ctx.fillRect(q.x - tw / 2, y - 10, tw, 20);
        ctx.fillStyle = '#ffd23f'; ctx.fillText(txt, q.x, y);
      }
      if (this.ghost) { const g = groupBounds(this.ghost); label(g, `${r2(g.maxX - g.minX)}" × ${r2(g.maxY - g.minY)}" at ${r2(g.minX)}, ${r2(g.minY)}`, '#9fc3ff'); }

      // Handles of the selected part.
      for (const hd of this.handles()) {
        const q = this.toScreen(hd.x, hd.y);
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#ffd23f'; ctx.fillStyle = '#15171a';
        if (hd.kind === 'rot') {
          const f = this.toScreen(hd.from.x, hd.from.y);
          ctx.beginPath(); ctx.moveTo(f.x, f.y); ctx.lineTo(q.x, q.y); ctx.stroke();
          ctx.beginPath(); ctx.arc(q.x, q.y, HANDLE + 1, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.beginPath(); ctx.arc(q.x, q.y, HANDLE - 2, -2.4, 1.6); ctx.stroke();   // ⟳ mark
        } else if (hd.kind === 'corner' || hd.kind === 'radius' || hd.kind === 'arad') {
          ctx.beginPath(); ctx.moveTo(q.x, q.y - HANDLE - 1); ctx.lineTo(q.x + HANDLE + 1, q.y); ctx.lineTo(q.x, q.y + HANDLE + 1); ctx.lineTo(q.x - HANDLE - 1, q.y); ctx.closePath();
          ctx.fillStyle = '#ffd23f'; ctx.fill();
        } else if (hd.kind === 'vtx') {
          ctx.beginPath(); ctx.arc(q.x, q.y, HANDLE, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        } else if (hd.kind === 'mid') {
          ctx.globalAlpha = 0.8; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(q.x - 4, q.y); ctx.lineTo(q.x + 4, q.y); ctx.moveTo(q.x, q.y - 4); ctx.lineTo(q.x, q.y + 4); ctx.stroke();
          ctx.globalAlpha = 1;
        } else {
          ctx.fillRect(q.x - HANDLE, q.y - HANDLE, HANDLE * 2, HANDLE * 2);
          ctx.strokeRect(q.x - HANDLE, q.y - HANDLE, HANDLE * 2, HANDLE * 2);
        }
      }
      // Angle readout while rotating.
      if (this.rotInfo) {
        const c = this.toScreen(this.rotInfo.at.x, this.rotInfo.at.y), txt = `${r2(this.rotInfo.deg)}°`;
        ctx.font = '600 13px system-ui, sans-serif';
        const tw = ctx.measureText(txt).width + 12;
        ctx.fillStyle = '#ffd23f'; ctx.fillRect(c.x - tw / 2, c.y - 34, tw, 22);
        ctx.fillStyle = '#111'; ctx.fillText(txt, c.x, c.y - 23);
      }
      // Polygon being drawn: its points.
      if (this.drawing) {
        ctx.fillStyle = '#6fa8ff';
        for (const [x, y] of this.drawing.pts) { const q = this.toScreen(x, y); ctx.beginPath(); ctx.arc(q.x, q.y, 4, 0, Math.PI * 2); ctx.fill(); }
      }
      ctx.restore();
    }
  }

  root.SlotTableView = { TableTool, PALETTE, ANCHORS, ANCHOR_R, groupBounds, MIN_SIZE };
})(typeof window !== 'undefined' ? window : globalThis);
