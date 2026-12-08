/* Canvas rendering and mouse interaction for the layout editor. */
(function (root) {
  'use strict';
  const G = root.SlotGeom, T = root.SlotTable;
  const DEG = G.DEG;

  // Draw the table top: outer edge, surface, grid (clipped to the table) and the
  // seams between sections. `px` is the size of one screen pixel in inches.
  function drawTable(ctx, table, px, c) {
    ctx.save();
    // The outline is the sections merged, minus cut-outs (holes fill with the background).
    ctx.beginPath(); T.traceOutline(ctx, table);
    ctx.lineWidth = 4 * px; ctx.strokeStyle = c.edge; ctx.lineJoin = 'miter'; ctx.stroke();
    ctx.fillStyle = c.fill; ctx.fill('evenodd');
    ctx.beginPath(); T.traceOutline(ctx, table); ctx.clip('evenodd');
    const b = T.bounds(table);
    if (c.grid) {
      for (const [step, col, lw] of c.grid) {
        ctx.strokeStyle = col; ctx.lineWidth = lw * px;
        ctx.beginPath();
        for (let x = Math.ceil(b.minX / step) * step; x <= b.maxX; x += step) { ctx.moveTo(x, b.minY); ctx.lineTo(x, b.maxY); }
        for (let y = Math.ceil(b.minY / step) * step; y <= b.maxY; y += step) { ctx.moveTo(b.minX, y); ctx.lineTo(b.maxX, y); }
        ctx.stroke();
      }
    }
    if (table.parts.length > 1 && c.seam) {
      ctx.setLineDash([6 * px, 5 * px]); ctx.strokeStyle = c.seam; ctx.lineWidth = 1.5 * px;
      ctx.beginPath(); T.trace(ctx, table, 'add'); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.restore();
  }

  // Trace a piece's centerline (offset o to the left of travel) as a path.
  function tracePiece(ctx, p, o) {
    const a = G.pointAt(p.pose, p.def, p.dir, 0, o);
    if (!G.isCurve(p.def)) { // straights and crossover passes
      const b = G.pointAt(p.pose, p.def, p.dir, 1, o);
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    } else {
      const c = G.curveCenter(p.pose, p.def, p.dir);
      const a0 = (p.pose.h - 90 * p.dir) * DEG;
      const a1 = a0 + p.dir * p.def.angle * DEG;
      ctx.moveTo(a.x, a.y);
      ctx.arc(c.x, c.y, p.def.radius - o * p.dir, a0, a1, p.dir < 0);
    }
  }

  function strokePiece(ctx, p, o, width, color) {
    ctx.beginPath(); tracePiece(ctx, p, o);
    ctx.lineWidth = width; ctx.strokeStyle = color; ctx.stroke();
  }

  const maxZ = p => Math.max(p.z0 || 0, p.z1 || 0);

  // Draw placed pieces in world coordinates (transform already set). Raised pieces
  // are drawn last, with a shadow, so bridges sit on top of the track below.
  function drawTrack(ctx, placed, opts) {
    const half = G.TRACK.width / 2, lane = G.TRACK.laneSpacing / 2;
    opts = opts || {};
    const an = opts.analysis;
    ctx.lineCap = 'butt';
    const order = placed.slice().sort((a, b) => maxZ(a) - maxZ(b));
    const piers = an ? an.piers : [];
    let piersDrawn = false;
    const drawPiers = () => {
      if (piersDrawn || opts.detail === false) return;
      piersDrawn = true;
      for (const pr of piers) {
        ctx.save();
        ctx.fillStyle = '#9aa4ae';
        if (pr.kind === 'straddle') {
          // Crossbeam over the lower track, with a leg each side.
          const a = pr.legs[0], b = pr.legs[1];
          ctx.strokeStyle = '#c9b48a'; ctx.lineWidth = 1; ctx.lineCap = 'butt';
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          const s = G.SUPPORT.legSize;
          ctx.fillStyle = '#d9c49a';
          for (const l of pr.legs) ctx.fillRect(l.x - s / 2, l.y - s / 2, s, s);
        } else {
          ctx.translate(pr.x, pr.y); ctx.rotate((pr.h + (pr.rot || 0)) * G.DEG);
          const len = pr.len || G.TRACK.width + 1.2;
          ctx.fillRect(-0.5, -len / 2, 1, len);
        }
        ctx.restore();
      }
    };
    for (const p of order) {
      const z = maxZ(p);
      if (z > 0.01) {
        drawPiers();
        // Shadow cast down-right, longer for higher pieces.
        const off = Math.min(2.5, 0.35 + z * 0.3);
        ctx.save(); ctx.translate(off, -off); ctx.globalAlpha = 0.45;
        strokePiece(ctx, p, 0, G.TRACK.width, '#000');
        ctx.restore();
      }
      let band = z > 0.01 ? '#4a4f57' : '#3a3d42';
      if (an) {
        if (an.off.has(p.index) || an.overlap.has(p.index) || (an.blocked && an.blocked.has(p.index))) band = '#7a2e2e';
        else if (an.missing && an.missing.has(p.index) && (p.def.virtual || p.def.radius <= G.TRACK.width / 2)) band = '#7a2e5a';
        else if (an.steep.has(p.index) || an.unlevel.has(p.index)) band = '#80561c';
        else if (an.unpaired.has(p.index)) band = '#5d4a73';
      }
      strokePiece(ctx, p, 0, G.TRACK.width, band);
      if (opts.detail === false) continue;
      const edge = p.def.color || '#888';
      strokePiece(ctx, p, half - 0.15, 0.3, edge);
      strokePiece(ctx, p, -half + 0.15, 0.3, edge);
      for (const o of [lane, -lane]) {
        strokePiece(ctx, p, o + 0.28, 0.08, '#b9bec6');
        strokePiece(ctx, p, o - 0.28, 0.08, '#b9bec6');
        strokePiece(ctx, p, o, 0.22, '#0c0d0f');
      }
      // Joint at the start of the piece.
      const a = G.pointAt(p.pose, p.def, p.dir, 0, half), b = G.pointAt(p.pose, p.def, p.dir, 0, -half);
      ctx.strokeStyle = '#1b1d21'; ctx.lineWidth = 0.15;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    drawPiers();
    // Raised track that can't be supported.
    if (an && an.unsupportedAt && opts.detail !== false) {
      ctx.strokeStyle = '#ff5252'; ctx.lineWidth = 0.6; ctx.lineCap = 'round';
      for (const u of an.unsupportedAt) {
        ctx.beginPath(); ctx.moveTo(u.x - 1.6, u.y - 1.6); ctx.lineTo(u.x + 1.6, u.y + 1.6);
        ctx.moveTo(u.x - 1.6, u.y + 1.6); ctx.lineTo(u.x + 1.6, u.y - 1.6); ctx.stroke();
      }
    }
  }

  // Height labels at raised joints (screen-space text; `toScreen` maps world to CSS px).
  function drawHeights(ctx, analysis, toScreen, font) {
    ctx.font = font || '11px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const pr of analysis.piers) {
      const q = toScreen(pr.x, pr.y);
      const t = `${+pr.z.toFixed(2)}"`;
      const w = ctx.measureText(t).width + 6;
      ctx.fillStyle = 'rgba(20,22,26,.85)'; ctx.fillRect(q.x - w / 2, q.y - 16 - 7, w, 14);
      ctx.fillStyle = '#9fd3ff'; ctx.fillText(t, q.x, q.y - 16);
    }
  }

  function arrow(ctx, pose, size, color) {
    const h = pose.h * DEG, c = Math.cos(h), s = Math.sin(h);
    ctx.beginPath();
    ctx.moveTo(pose.x + c * size, pose.y + s * size);
    ctx.lineTo(pose.x - s * size * 0.6, pose.y + c * size * 0.6);
    ctx.lineTo(pose.x + s * size * 0.6, pose.y - c * size * 0.6);
    ctx.closePath(); ctx.fillStyle = color; ctx.fill();
  }

  // Anchors (docs/TABLE-COVERAGE-DESIGN.md): touch (blue ring), encircle (violet ring
  // with an arrow around it) and avoid (red, hatched). `px` is one screen pixel in
  // inches; `missed` holds the indexes of anchors the current layout misses.
  const ANCHOR_COLOR = { touch: '#5cb8ff', encircle: '#c792ff', avoid: '#ff6b6b' };
  function drawAnchors(ctx, anchors, px, opts) {
    opts = opts || {};
    const missed = opts.missed || new Set();
    (anchors || []).forEach((a, k) => {
      const col = ANCHOR_COLOR[a.kind] || '#ccc';
      ctx.save();
      ctx.beginPath(); ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
      ctx.globalAlpha = 0.18; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1;
      if (a.kind === 'avoid') {
        ctx.save(); ctx.clip();
        ctx.strokeStyle = col; ctx.lineWidth = 1.2 * px; ctx.globalAlpha = 0.7;
        ctx.beginPath();
        const step = Math.max(1.5, 7 * px);
        for (let d = -2 * a.r; d <= 2 * a.r; d += step) { ctx.moveTo(a.x + d - a.r, a.y - a.r); ctx.lineTo(a.x + d + a.r, a.y + a.r); }
        ctx.stroke(); ctx.restore();
      }
      ctx.beginPath(); ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
      ctx.lineWidth = (opts.thin ? 1 : 2) * px; ctx.strokeStyle = col; ctx.setLineDash(a.kind === 'touch' ? [5 * px, 3 * px] : []); ctx.stroke();
      ctx.setLineDash([]);
      if (a.kind === 'encircle' && !opts.thin) {
        // A counter-clockwise arrow around the circle.
        const R = a.r + Math.max(1.2, 6 * px), a0 = 0.3, a1 = 1.9;
        ctx.beginPath(); ctx.arc(a.x, a.y, R, a0, a1); ctx.lineWidth = 1.5 * px; ctx.stroke();
        const ex = a.x + R * Math.cos(a1), ey = a.y + R * Math.sin(a1), tx = -Math.sin(a1), ty = Math.cos(a1), hl = Math.max(0.8, 6 * px);
        ctx.beginPath(); ctx.moveTo(ex + tx * hl, ey + ty * hl);
        ctx.lineTo(ex - ty * hl * 0.6, ey + tx * hl * 0.6); ctx.lineTo(ex + ty * hl * 0.6, ey - tx * hl * 0.6); ctx.closePath();
        ctx.fillStyle = col; ctx.fill();
      }
      if (!opts.thin) { ctx.beginPath(); ctx.arc(a.x, a.y, Math.max(0.3, 2.5 * px), 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill(); }
      if (missed.has(k)) {
        ctx.beginPath(); ctx.arc(a.x, a.y, a.r + 4 * px, 0, Math.PI * 2);
        ctx.setLineDash([4 * px, 3 * px]); ctx.lineWidth = 2 * px; ctx.strokeStyle = '#ffb347'; ctx.stroke();
      }
      ctx.restore();
    });
  }
  // Anchor labels (A1, A2, ...) in screen space.
  function drawAnchorLabels(ctx, anchors, toScreen, sel) {
    ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    (anchors || []).forEach((a, k) => {
      const q = toScreen(a.x, a.y), t = `A${k + 1}`;
      ctx.fillStyle = k === sel ? '#ffd23f' : ANCHOR_COLOR[a.kind] || '#ccc';
      ctx.fillText(t, q.x + 6, q.y - 8);
    });
  }
  // Sections the current layout misses: an orange dashed outline.
  function drawMissedParts(ctx, table, idx, px) {
    if (!idx || !idx.length) return;
    ctx.save();
    ctx.setLineDash([6 * px, 4 * px]); ctx.lineWidth = 2.5 * px; ctx.strokeStyle = '#ffb347';
    for (const i of idx) {
      const p = table.parts[i];
      if (!p) continue;
      ctx.beginPath(); T.PART_TYPES[p.type].trace(ctx, p); ctx.stroke();
    }
    ctx.restore();
  }

  class Editor {
    constructor(canvas, app) {
      this.canvas = canvas; this.app = app;
      this.ctx = canvas.getContext('2d');
      this.view = { s: 8, ox: 0, oy: 0 };
      this.drag = null;
      new ResizeObserver(() => this.resize(true)).observe(canvas.parentElement);
      canvas.addEventListener('mousedown', e => this.onDown(e));
      window.addEventListener('mousemove', e => this.onMove(e));
      window.addEventListener('mouseup', e => this.onUp(e));
      canvas.addEventListener('wheel', e => this.onWheel(e), { passive: false });
      canvas.addEventListener('contextmenu', e => e.preventDefault());
      // Table view: its tool handles part editing, and shapes dragged in from the palette.
      this.tool = new root.SlotTableView.TableTool(this, app);
      const dragKey = e => this.app.tableEdit && e.dataTransfer && [...e.dataTransfer.types].includes('application/x-slot-part') ? this.paletteKey : null;
      canvas.addEventListener('dragover', e => {
        const key = dragKey(e);
        if (!key) return;
        e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
        this.tool.dragOver(key, this.toWorld(e), e.altKey);
      });
      canvas.addEventListener('dragleave', () => this.tool.dragEnd());
      canvas.addEventListener('dblclick', e => { if (this.app.tableEdit) { this.tool.onDblClick(this.toWorld(e)); e.preventDefault(); } });
      canvas.addEventListener('drop', e => {
        const key = dragKey(e);
        if (!key) return;
        e.preventDefault();
        this.tool.drop(key, this.toWorld(e), e.altKey);
      });
      this.resize(false);
      this.fit();
    }

    resize(redraw) {
      const r = this.canvas.parentElement.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const first = !this.w;
      this.w = r.width; this.h = r.height;
      this.canvas.width = Math.round(r.width * dpr); this.canvas.height = Math.round(r.height * dpr);
      this.dpr = dpr;
      if (first && this.w) this.fit();
      if (redraw) this.draw();
    }

    fit() {
      // In the Table view, leave room for the palette (top) and properties (right).
      const b = T.bounds(this.app.state.table), m = 50, te = this.app.tableEdit;
      const bar = document.getElementById('tblBar');
      const mr = te ? 270 : m, mt = te ? (bar ? bar.offsetHeight : 40) + 40 : m;
      const s = Math.max(0.5, Math.min((this.w - m - mr) / b.w, (this.h - m - mt) / b.h));
      this.view = { s, ox: m + (this.w - m - mr - b.w * s) / 2 - b.minX * s, oy: mt + (this.h - m - mt + b.h * s) / 2 + b.minY * s };
      this.draw();
    }

    toWorld(e) {
      const r = this.canvas.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      return { x: (sx - this.view.ox) / this.view.s, y: (this.view.oy - sy) / this.view.s, sx, sy };
    }

    hitTest(pt) {
      const placed = this.app.computed.result.placed;
      let best = -1, bd = G.TRACK.width / 2 + 0.3;
      let bz = -1;
      for (const p of placed) {
        const d = G.distanceTo(p, pt);
        if (d >= G.TRACK.width / 2 + 0.3) continue;
        const z = maxZ(p);
        // Prefer the topmost piece, then the closest.
        if (z > bz + 0.01 || (Math.abs(z - bz) <= 0.01 && d < bd)) { bd = d; bz = z; best = p.index; this.hitTrack = p.track || 0; }
      }
      if (best >= 0) return best;
      // A gap's dashed line selects the piece before it, where new pieces attach.
      for (const g of this.app.computed.result.gaps || []) {
        const ax = g.from.x, ay = g.from.y, dx = g.to.x - ax, dy = g.to.y - ay, L2 = dx * dx + dy * dy;
        const t = L2 ? Math.max(0, Math.min(1, ((pt.x - ax) * dx + (pt.y - ay) * dy) / L2)) : 0;
        if (Math.hypot(pt.x - ax - t * dx, pt.y - ay - t * dy) < Math.max(1.5, 8 / this.view.s)) { this.hitTrack = 0; return g.at - 1; }
      }
      return best;
    }

    onDown(e) {
      if (e.button !== 0 && e.button !== 1) return;
      const pt = this.toWorld(e);
      if (this.app.pickingTerm && e.button === 0) {
        if (this.app.pickingTerm === 'edge') {
          const ed = this.app.edgeNear(pt, 12 / this.view.s);
          if (ed) this.app.setTermEdge(ed);
          else this.app.notify('Click on an edge of the table.', 'bad');
        } else if (T.contains(this.app.state.table, pt.x, pt.y)) this.app.setTermPoint(pt);
        else this.app.notify && this.app.notify('Pick a point on the table.', 'bad');
        e.preventDefault();
        return;
      }
      if (this.app.tableEdit) {
        this.drag = { ...this.tool.onDown(e, pt), table: true, x: e.clientX, y: e.clientY, moved: false, view: { ...this.view } };
        this.canvas.style.cursor = this.drag.mode === 'pan' ? 'grabbing' : this.canvas.style.cursor;
        this.draw();
        e.preventDefault();
        return;
      }
      const hit = e.button === 0 ? this.hitTest(pt) : -1;
      this.drag = { mode: hit >= 0 ? 'move' : 'pan', x: e.clientX, y: e.clientY, moved: false, hit, track: this.hitTrack || 0, shift: e.shiftKey,
        view: { ...this.view }, start: { ...this.app.state.layout.start } };
      this.canvas.style.cursor = 'grabbing';
      e.preventDefault();
    }

    onMove(e) {
      const d = this.drag;
      if (!d) {
        // Table view: show what a press would do.
        if (this.app.tableEdit && e.target === this.canvas) this.canvas.style.cursor = this.tool.onHover(this.toWorld(e), e);
        else if (this.app.pickingTerm === 'edge') {
          // Highlight the edge a click would pick.
          const ed = e.target === this.canvas ? this.app.edgeNear(this.toWorld(e), 12 / this.view.s) : null;
          if (JSON.stringify(ed) !== JSON.stringify(this.app.hoverEdge)) { this.app.hoverEdge = ed; this.draw(); }
        }
        return;
      }
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      if (!d.moved && (d.mode === 'move' || (d.table && d.mode !== 'pan' && d.mode !== 'draw'))) this.app.pushHistory();
      d.moved = true;
      if (d.table && d.mode === 'draw') return;
      if (d.table && d.mode !== 'pan') this.tool.onMove(e, d, dx, dy);
      else if (d.mode === 'pan') {
        this.view.ox = d.view.ox + dx; this.view.oy = d.view.oy + dy;
        this.draw();
      } else {
        // Snap layout moves to 1/4 inch.
        const q = v => Math.round(v * 4) / 4;
        this.app.setStart({ x: q(d.start.x + dx / this.view.s), y: q(d.start.y - dy / this.view.s), h: d.start.h }, true);
      }
    }

    onUp() {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      this.canvas.style.cursor = '';
      if (d.table) { this.tool.onUp(d); return; }
      if (!d.moved) this.app.select(d.hit, d.track, d.shift);
      else if (d.mode === 'move') this.app.commit();
    }

    onWheel(e) {
      e.preventDefault();
      const pt = this.toWorld(e);
      const f = Math.exp(-e.deltaY * 0.0015);
      const s = Math.min(80, Math.max(0.5, this.view.s * f));
      this.view.s = s;
      this.view.ox = pt.sx - pt.x * s;
      this.view.oy = pt.sy + pt.y * s;
      this.draw();
    }

    draw() {
      const { ctx, view } = this;
      if (!this.w) return;
      const app = this.app, t = app.state.table, comp = app.computed;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.w, this.h);
      ctx.setTransform(this.dpr * view.s, 0, 0, -this.dpr * view.s, this.dpr * view.ox, this.dpr * view.oy);

      // Table, grid (6" minor, 12" major) and section seams.
      drawTable(ctx, t, 1 / view.s, {
        fill: '#2c4a33', edge: '#8fb996', bg: '#15171a', seam: '#5f8f68',
        grid: [[6, '#36573e', 0.6], [12, '#416849', 1.2]],
      });
      if (app.tableEdit) ctx.globalAlpha = 0.3;

      // Where the layout finder should put the terminal track.
      const tov = app.terminalOverlay && app.terminalOverlay();
      if (tov && !app.tableEdit) {
        ctx.save();
        const band = G.TRACK.width + tov.within;
        if (tov.mode === 'point') {
          ctx.beginPath(); ctx.arc(tov.point.x, tov.point.y, Math.max(tov.within, 0.6), 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255,210,63,.15)'; ctx.fill();
          ctx.setLineDash([1, 0.8]); ctx.lineWidth = 0.25; ctx.strokeStyle = '#ffd23f'; ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath(); ctx.arc(tov.point.x, tov.point.y, 0.7, 0, Math.PI * 2); ctx.fillStyle = '#ffd23f'; ctx.fill();
        } else {
          // A band inside each chosen edge, as deep as the track plus the allowed distance.
          ctx.fillStyle = 'rgba(255,210,63,.16)';
          ctx.beginPath();
          for (const ed of tov.edges) {
            ctx.moveTo(ed.x0, ed.y0); ctx.lineTo(ed.x1, ed.y1);
            ctx.lineTo(ed.x1 - ed.nx * band, ed.y1 - ed.ny * band); ctx.lineTo(ed.x0 - ed.nx * band, ed.y0 - ed.ny * band); ctx.closePath();
          }
          ctx.fill();
          if (tov.edge) {
            ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 0.6; ctx.lineCap = 'round';
            ctx.beginPath(); ctx.moveTo(tov.edge.x0, tov.edge.y0); ctx.lineTo(tov.edge.x1, tov.edge.y1); ctx.stroke();
          }
        }
        ctx.restore();
      }

      const hov = app.pickingTerm === 'edge' && app.hoverEdge;
      if (hov) {
        ctx.save(); ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 6 / view.s; ctx.lineCap = 'round'; ctx.globalAlpha = 0.9;
        ctx.beginPath(); ctx.moveTo(hov.x0, hov.y0); ctx.lineTo(hov.x1, hov.y1); ctx.stroke(); ctx.restore();
      }

      const res = comp.result;
      drawTrack(ctx, res.placed, { analysis: comp.analysis });

      ctx.globalAlpha = 1;
      // Anchors, and the parts of the table this layout doesn't use.
      const use = !app.tableEdit && app.tableUse && app.tableUse();
      if (use && use.meas) drawMissedParts(ctx, t, use.meas.missed.filter(x => x.kind === 'section').map(x => x.part), 1 / view.s);
      drawAnchors(ctx, t.anchors, 1 / view.s, { missed: use && use.meas ? new Set(use.meas.missed.filter(x => x.anchor !== undefined).map(x => x.anchor)) : null });
      if (app.tableEdit) this.tool.drawWorld(ctx);

      // Selection highlight.
      const sels = app.tableEdit ? [] : res.placed.filter(p => p.index === app.state.selected);
      const sel = sels[0];
      // A Shift-click range: every piece in it.
      const rg = !app.tableEdit && app.selRange && app.selRange();
      if (rg && rg[1] > rg[0]) {
        ctx.globalAlpha = 0.25;
        for (const q of res.placed) if (q.index >= rg[0] && q.index <= rg[1] && q.index !== app.state.selected) strokePiece(ctx, q, 0, G.TRACK.width + 0.8, '#ffd23f');
        ctx.globalAlpha = 1;
      }
      if (sel) {
        ctx.globalAlpha = 0.35;
        for (const q of sels) strokePiece(ctx, q, 0, G.TRACK.width + 0.8, '#ffd23f');
        ctx.globalAlpha = 1;
        // With several tracks, outline the one that was clicked.
        const clicked = sels.length > 1 && sels.find(q => (q.track || 0) === (app.selTrack || 0));
        if (clicked) {
          const hw = (G.TRACK.width + 0.8) / 2;
          for (const o of [hw, -hw]) strokePiece(ctx, clicked, o, 0.35, '#ffd23f');
        }
      }

      // Gaps: a dashed line between the two open ends, and a tick across each end.
      if (!app.tableEdit) for (const g of res.gaps || []) {
        ctx.save();
        ctx.strokeStyle = '#ffb347'; ctx.lineWidth = 2.5 / view.s; ctx.setLineDash([6 / view.s, 4 / view.s]);
        ctx.beginPath(); ctx.moveTo(g.from.x, g.from.y); ctx.lineTo(g.to.x, g.to.y); ctx.stroke();
        ctx.setLineDash([]); ctx.lineWidth = 0.5;
        for (const q of [g.from, g.to]) {
          const a = G.pointAt(q, { kind: 'straight', length: 0 }, 1, 0, G.TRACK.width / 2 + 0.6), b = G.pointAt(q, { kind: 'straight', length: 0 }, 1, 0, -G.TRACK.width / 2 - 0.6);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
        ctx.restore();
      }

      // Insertion point marker: where the next piece will attach.
      const ins = app.insertionPose();
      if (!app.tableEdit && (!res.closed || sel)) arrow(ctx, ins, 2.2, '#ffb347');
      if (!app.tableEdit && !res.closed && res.placed.length) {
        const s = app.state.layout.start;
        ctx.beginPath(); ctx.arc(s.x, s.y, 0.8, 0, Math.PI * 2); ctx.fillStyle = '#7ddc7a'; ctx.fill();
      }

      // Dimension and height labels (screen space).
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      if (view.s > 3) drawHeights(ctx, comp.analysis, (x, y) => ({ x: view.ox + x * view.s, y: view.oy - y * view.s }));
      drawAnchorLabels(ctx, t.anchors, (x, y) => ({ x: view.ox + x * view.s, y: view.oy - y * view.s }), app.tableEdit ? app.selAnchor : -1);
      if (!app.tableEdit) for (const g of res.gaps || []) {
        const t = `gap ${r1(g.dist)}"`, x = view.ox + ((g.from.x + g.to.x) / 2) * view.s, y = view.oy - ((g.from.y + g.to.y) / 2) * view.s;
        ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const w = ctx.measureText(t).width + 8;
        ctx.fillStyle = 'rgba(20,22,26,.85)'; ctx.fillRect(x - w / 2, y - 18, w, 15);
        ctx.fillStyle = '#ffb347'; ctx.fillText(t, x, y - 10.5);
      }
      const tb = T.bounds(t), sx = x => view.ox + x * view.s, sy = y => view.oy - y * view.s;
      ctx.fillStyle = '#8b939c'; ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(`${r1(tb.w)}" (${fmtFt(tb.w)})`, sx((tb.minX + tb.maxX) / 2), sy(tb.maxY) - 8);
      ctx.save();
      ctx.translate(sx(tb.minX) - 10, sy((tb.minY + tb.maxY) / 2)); ctx.rotate(-Math.PI / 2);
      ctx.fillText(`${r1(tb.h)}" (${fmtFt(tb.h)})`, 0, 0);
      ctx.restore();
      if (app.tableEdit) this.tool.drawScreen(ctx);
    }
  }

  const r1 = v => Math.round(v * 10) / 10;

  function fmtFt(inches) {
    const ft = Math.floor(inches / 12), inch = Math.round((inches - ft * 12) * 10) / 10;
    return inch ? `${ft}' ${inch}"` : `${ft}'`;
  }

  // Render a layout thumbnail into a canvas, fitted to the table outline.
  function drawThumb(canvas, placed, table, bbox) {
    const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height, m = 4;
    const tb = T.bounds(table);
    const s = Math.min((w - 2 * m) / tb.w, (h - 2 * m) / tb.h);
    const ox = (w - tb.w * s) / 2 - tb.minX * s, oy = (h + tb.h * s) / 2 + tb.minY * s;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, h);
    ctx.setTransform(s, 0, 0, -s, ox, oy);
    drawTable(ctx, table, 1 / s, { fill: '#2c4a33', edge: '#2c4a33', bg: '#15171a' });
    drawAnchors(ctx, table.anchors, 1 / s, { thin: true });
    drawTrack(ctx, placed, { detail: false });
    ctx.lineWidth = 0.4;
    for (const p of placed) strokePiece(ctx, p, 0, 0.5, p.def.color || '#999');
  }

  // Print diagram: table, track and numbered pieces, fitted to the canvas.
  function drawPrint(canvas, result, analysis, table) {
    const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height, m = 40;
    const tb = T.bounds(table);
    const s = Math.min((w - 2 * m) / tb.w, (h - 2 * m) / tb.h);
    const ox = (w - tb.w * s) / 2 - tb.minX * s, oy = (h + tb.h * s) / 2 + tb.minY * s;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.setTransform(s, 0, 0, -s, ox, oy);
    drawTable(ctx, table, 1 / s, { fill: '#eef3ee', edge: '#333', bg: '#fff', seam: '#9ab39a', grid: [[12, '#cfdccf', 1]] });
    drawAnchors(ctx, table.anchors, 1 / s);
    drawTrack(ctx, result.placed, { analysis });

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const toS = (x, y) => ({ x: ox + x * s, y: oy - y * s });
    const fs = Math.max(11, Math.min(22, s * 1.6));
    ctx.font = `bold ${fs}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const boxes = [];
    for (const p of result.placed) {
      if (p.track) continue; // numbers go on the designed (inner) track only
      const pi = p.partner >= 0 && p.partner < 100000 ? p.partner : -1;
      if (pi >= 0 && pi < p.index) continue;
      const q = G.pointAt(p.pose, p.def, p.dir, 0.5, 0), c = toS(q.x, q.y);
      const label = pi >= 0 ? `${p.index + 1}/${pi + 1}` : `${p.index + 1}`;
      const tw = ctx.measureText(label).width + 8;
      // Nudge labels that would cover an earlier one (e.g. where track crosses).
      for (let k = 0; k < 6 && boxes.some(b => Math.abs(b.x - c.x) < (b.w + tw) / 2 && Math.abs(b.y - c.y) < fs * 1.3); k++) c.y += fs * 1.4;
      boxes.push({ x: c.x, y: c.y, w: tw });
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#333'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.rect(c.x - tw / 2, c.y - fs * 0.65, tw, fs * 1.3); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#111'; ctx.fillText(label, c.x, c.y + 1);
    }
    drawHeights(ctx, analysis, toS, `${Math.round(fs * 0.8)}px system-ui, sans-serif`);
    ctx.fillStyle = '#333'; ctx.font = '14px system-ui, sans-serif';
    ctx.fillText(`${r1(tb.w)}" (${fmtFt(tb.w)})`, ox + (tb.minX + tb.maxX) / 2 * s, oy - tb.maxY * s - 16);
    ctx.save(); ctx.translate(ox + tb.minX * s - 16, oy - (tb.minY + tb.maxY) / 2 * s); ctx.rotate(-Math.PI / 2);
    ctx.fillText(`${r1(tb.h)}" (${fmtFt(tb.h)})`, 0, 0); ctx.restore();
  }

  root.SlotEditor = { Editor, drawTrack, drawThumb, drawPrint, drawAnchors, fmtFt, ANCHOR_COLOR };
})(typeof window !== 'undefined' ? window : globalThis);
