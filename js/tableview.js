/* Table view: build the table on the canvas. Drag shapes in from the palette,
 * select (Shift adds to the selection), move, and resize rectangles by their
 * handles. Moves and resizes snap to the grid (1" or 1/2"), to the edges of other
 * parts and to the origin axes; hold Alt to place freely. The Editor hands its
 * mouse events and drawing to this tool while the Table view is open. */
(function (root) {
  'use strict';
  const T = root.SlotTable;
  const HANDLE = 5;     // handle half-size, px
  const SNAP_PX = 8;    // edge snapping distance, px
  const MIN_SIZE = 3;   // smallest width or depth, in

  // Palette shapes. Each makes parts with their lower-left corner at 0, 0.
  const PALETTE = {
    section: { label: 'Section', title: 'A rectangular table section (24" × 24")', make: () => [T.rect(0, 0, 24, 24)] },
    cut: { label: 'Cut-out', title: 'A rectangular hole in the table (12" × 12")', make: () => [T.rect(0, 0, 12, 12, 'cut')] },
    L: { label: 'L', title: 'L-shaped table (two sections)', make: () => T.fromPreset('L').parts },
    U: { label: 'U', title: 'U-shaped table (three sections)', make: () => T.fromPreset('U').parts },
    T: { label: 'T', title: 'T-shaped table (two sections)', make: () => T.fromPreset('T').parts },
  };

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
  const roundTo = (v, step) => Math.round(Math.round(v / step) * step * 100) / 100;
  // Rectangles that can be resized by handles (rotated ones come later).
  const resizable = p => p && p.type === 'rect' && !p.angle;

  class TableTool {
    constructor(editor, app) {
      this.ed = editor; this.app = app;
      this.guides = [];    // [{ axis: 'x' | 'y', v }] alignment lines to draw
      this.ghost = null;   // parts being dragged in from the palette
    }
    get parts() { return this.app.state.table.parts; }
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

    // ---- Hit testing ----------------------------------------------------------

    handles() {
      const sel = this.app.selParts;
      if (sel.length !== 1 || !resizable(this.parts[sel[0]])) return [];
      const p = this.parts[sel[0]], out = [];
      for (const hx of [-1, 0, 1]) for (const hy of [-1, 0, 1]) {
        if (!hx && !hy) continue;
        out.push({ hx, hy, x: p.x + (hx + 1) / 2 * p.w, y: p.y + (hy + 1) / 2 * p.h });
      }
      return out;
    }
    hitHandle(sx, sy) {
      for (const h of this.handles()) {
        const q = this.toScreen(h.x, h.y);
        if (Math.abs(q.x - sx) <= HANDLE + 2 && Math.abs(q.y - sy) <= HANDLE + 2) return h;
      }
      return null;
    }
    // The part under the point; where parts overlap, the smallest (so cut-outs and
    // small sections on a big one can be picked).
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
      const h = e.button === 0 ? this.hitHandle(pt.sx, pt.sy) : null;
      if (h) {
        const i = this.app.selParts[0];
        return { mode: 'resize', h, i, base: { ...this.parts[i] } };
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
      return { mode: 'part', hit, toggle, sel, shift: e.shiftKey, base: sel.map(i => ({ ...this.parts[i], points: this.parts[i].points && this.parts[i].points.map(q => q.slice()) })) };
    }

    onMove(e, d, dx, dy) {
      const s = this.s, free = e.altKey;
      if (d.mode === 'part') {
        const b = groupBounds(d.base);
        const m = this.snapMove(b, dx / s, -dy / s, new Set(d.sel), free);
        d.sel.forEach((i, k) => { this.parts[i] = T.translate(d.base[k], m.dx, m.dy); });
        this.app.tableChanged(true);
      } else if (d.mode === 'resize') {
        const p = this.parts[d.i], b = d.base, { xs, ys } = this.targets(new Set([d.i]));
        this.guides = [];
        const edge = (v, ts, axis) => {
          const r = this.snap([v], ts, free);
          if (r.at !== undefined) this.guides.push({ axis, v: r.at });
          return Math.round((v + r.d) * 100) / 100;
        };
        if (d.h.hx === 1) p.w = Math.max(MIN_SIZE, edge(b.x + b.w + dx / s, xs, 'x') - b.x);
        if (d.h.hx === -1) { const l = Math.min(b.x + b.w - MIN_SIZE, edge(b.x + dx / s, xs, 'x')); p.x = l; p.w = Math.round((b.x + b.w - l) * 100) / 100; }
        if (d.h.hy === 1) p.h = Math.max(MIN_SIZE, edge(b.y + b.h - dy / s, ys, 'y') - b.y);
        if (d.h.hy === -1) { const l = Math.min(b.y + b.h - MIN_SIZE, edge(b.y - dy / s, ys, 'y')); p.y = l; p.h = Math.round((b.y + b.h - l) * 100) / 100; }
        this.app.tableChanged(true);
      }
    }

    onUp(d) {
      this.guides = [];
      const app = this.app;
      if (!d.moved) {
        if (d.mode === 'pan' && d.clear) app.setPartSelection([]);
        else if (d.mode === 'part' && d.toggle) app.setPartSelection(d.sel.filter(i => i !== d.hit));
        else if (d.mode === 'part' && !d.toggle && !d.shift && d.sel.length > 1) app.setPartSelection([d.hit]);
        this.ed.draw();
        return;
      }
      if (d.mode === 'part' || d.mode === 'resize') app.commitTable(false);
    }

    cursorAt(pt) {
      const h = this.hitHandle(pt.sx, pt.sy);
      if (h) return h.hx && h.hy ? (h.hx === h.hy ? 'nesw-resize' : 'nwse-resize') : h.hx ? 'ew-resize' : 'ns-resize';
      return this.hitPart(pt) >= 0 ? 'move' : '';
    }

    // ---- Palette (drag in, or click to add in the middle of the view) ----------

    // Parts for palette shape `key`, centred on pt and snapped.
    place(key, pt, free) {
      const made = PALETTE[key].make(), b = groupBounds(made);
      const dx0 = pt.x - (b.minX + b.maxX) / 2, dy0 = pt.y - (b.minY + b.maxY) / 2;
      const m = this.snapMove(b, dx0, dy0, new Set(), free);
      return made.map(p => T.translate(p, m.dx, m.dy));
    }
    dragOver(key, pt, free) { this.ghost = this.place(key, pt, free); this.ed.draw(); }
    dragEnd() { this.ghost = null; this.guides = []; this.ed.draw(); }
    drop(key, pt, free) {
      const parts = this.place(key, pt, free);
      this.ghost = null; this.guides = [];
      this.app.addParts(parts);
    }

    // ---- Drawing ----------------------------------------------------------------

    // World space (transform set by the Editor): highlights, problem parts and the ghost.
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
      const label = (p, txt, hi) => {
        const b = partBounds(p), c = this.toScreen((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2);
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
      order.forEach(i => { const p = this.parts[i]; label(p, `#${i + 1}${p.op === 'cut' ? ' cut' : ''}  ${T.PART_TYPES[p.type].describe(p)}`,
        app.selParts.includes(i) ? '#ffd23f' : p.op === 'cut' ? '#e0a96d' : '#e6e6e6'); });
      if (this.ghost) { const g = groupBounds(this.ghost); label({ type: 'rect', x: g.minX, y: g.minY, w: g.maxX - g.minX, h: g.maxY - g.minY }, `${+(g.maxX - g.minX).toFixed(2)}" × ${+(g.maxY - g.minY).toFixed(2)}" at ${+g.minX.toFixed(2)}, ${+g.minY.toFixed(2)}`, '#9fc3ff'); }

      // Resize handles.
      for (const hd of this.handles()) {
        const q = this.toScreen(hd.x, hd.y);
        ctx.fillStyle = '#15171a'; ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 1.5;
        ctx.fillRect(q.x - HANDLE, q.y - HANDLE, HANDLE * 2, HANDLE * 2);
        ctx.strokeRect(q.x - HANDLE, q.y - HANDLE, HANDLE * 2, HANDLE * 2);
      }
      ctx.restore();
    }
  }

  root.SlotTableView = { TableTool, PALETTE, groupBounds, MIN_SIZE };
})(typeof window !== 'undefined' ? window : globalThis);
