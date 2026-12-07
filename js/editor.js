/* Canvas rendering and mouse interaction for the layout editor. */
(function (root) {
  'use strict';
  const G = root.SlotGeom, T = root.SlotTable;
  const DEG = G.DEG;

  // Draw the table top: outer edge, surface, grid (clipped to the table) and the
  // seams between sections. `px` is the size of one screen pixel in inches.
  function drawTable(ctx, table, px, c) {
    ctx.save();
    ctx.beginPath(); T.trace(ctx, table, 'add');
    ctx.lineWidth = 4 * px; ctx.strokeStyle = c.edge; ctx.lineJoin = 'miter'; ctx.stroke();
    ctx.fillStyle = c.fill; ctx.fill();
    ctx.beginPath(); T.trace(ctx, table, 'cut');
    ctx.fillStyle = c.bg; ctx.fill(); ctx.lineWidth = 2 * px; ctx.stroke();
    ctx.beginPath(); T.trace(ctx, table, 'add'); ctx.clip();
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
        if (an.off.has(p.index) || an.overlap.has(p.index)) band = '#7a2e2e';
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
      const b = T.bounds(this.app.state.table), m = 50;
      const s = Math.max(0.5, Math.min((this.w - 2 * m) / b.w, (this.h - 2 * m) / b.h));
      this.view = { s, ox: (this.w - b.w * s) / 2 - b.minX * s, oy: (this.h + b.h * s) / 2 + b.minY * s };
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
      return best;
    }

    onDown(e) {
      if (e.button !== 0 && e.button !== 1) return;
      const pt = this.toWorld(e);
      if (this.app.pickingTerm && e.button === 0) {
        if (T.contains(this.app.state.table, pt.x, pt.y)) this.app.setTermPoint(pt);
        else this.app.notify && this.app.notify('Pick a point on the table.', 'bad');
        e.preventDefault();
        return;
      }
      if (this.app.tableEdit) {
        const parts = this.app.state.table.parts;
        let hit = -1;
        if (e.button === 0) for (let i = parts.length - 1; i >= 0; i--) if (T.PART_TYPES[parts[i].type].contains(parts[i], pt.x, pt.y)) { hit = i; break; }
        this.drag = { mode: hit >= 0 ? 'part' : 'pan', x: e.clientX, y: e.clientY, moved: false, hit,
          view: { ...this.view }, part: hit >= 0 ? { ...parts[hit] } : null };
        this.canvas.style.cursor = 'grabbing';
        e.preventDefault();
        return;
      }
      const hit = e.button === 0 ? this.hitTest(pt) : -1;
      this.drag = { mode: hit >= 0 ? 'move' : 'pan', x: e.clientX, y: e.clientY, moved: false, hit, track: this.hitTrack || 0,
        view: { ...this.view }, start: { ...this.app.state.layout.start } };
      this.canvas.style.cursor = 'grabbing';
      e.preventDefault();
    }

    onMove(e) {
      const d = this.drag;
      if (!d) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      if (!d.moved && (d.mode === 'move' || d.mode === 'part')) this.app.pushHistory();
      d.moved = true;
      if (d.mode === 'part') {
        const p = d.part, s = this.view.s;
        let nx = p.x + dx / s, ny = p.y - dy / s;
        // Snap the section's edges to other sections' edges, else to whole inches.
        const others = this.app.state.table.parts.filter((_, i) => i !== d.hit);
        const snap = (v, size, edges) => {
          let best = null, bd = 10 / s;
          for (const t of edges) for (const cand of [t, t - size]) {
            const dd = Math.abs(v - cand);
            if (dd < bd) { bd = dd; best = cand; }
          }
          return best !== null ? best : Math.round(v);
        };
        nx = snap(nx, p.w, others.flatMap(o => [o.x, o.x + o.w]));
        ny = snap(ny, p.h, others.flatMap(o => [o.y, o.y + o.h]));
        this.app.movePart(d.hit, nx, ny);
      } else if (d.mode === 'pan') {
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
      if (d.mode === 'part' || (this.app.tableEdit && !d.moved)) {
        if (!d.moved) this.app.selectPart(d.hit);
        else this.app.commitTable(false);
        return;
      }
      if (!d.moved) this.app.select(d.hit, d.track);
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
          ctx.fillStyle = 'rgba(255,210,63,.16)';
          for (const ed of tov.edges) {
            const xs = [ed.x0, ed.x1, ed.x1 - ed.nx * band, ed.x0 - ed.nx * band], ys = [ed.y0, ed.y1, ed.y1 - ed.ny * band, ed.y0 - ed.ny * band];
            ctx.fillRect(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
          }
        }
        ctx.restore();
      }

      const res = comp.result;
      drawTrack(ctx, res.placed, { analysis: comp.analysis });

      ctx.globalAlpha = 1;
      if (app.tableEdit) {
        const sp = t.parts[app.selPart];
        if (sp) {
          ctx.beginPath(); T.PART_TYPES[sp.type].trace(ctx, sp);
          ctx.fillStyle = 'rgba(255,210,63,.18)'; ctx.fill();
          ctx.lineWidth = 2 / view.s; ctx.strokeStyle = '#ffd23f'; ctx.stroke();
        }
      }

      // Selection highlight.
      const sels = app.tableEdit ? [] : res.placed.filter(p => p.index === app.state.selected);
      const sel = sels[0];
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
      const tb = T.bounds(t), sx = x => view.ox + x * view.s, sy = y => view.oy - y * view.s;
      ctx.fillStyle = '#8b939c'; ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(`${r1(tb.w)}" (${fmtFt(tb.w)})`, sx((tb.minX + tb.maxX) / 2), sy(tb.maxY) - 8);
      ctx.save();
      ctx.translate(sx(tb.minX) - 10, sy((tb.minY + tb.maxY) / 2)); ctx.rotate(-Math.PI / 2);
      ctx.fillText(`${r1(tb.h)}" (${fmtFt(tb.h)})`, 0, 0);
      ctx.restore();
      if (app.tableEdit) {
        // Origin axes, so positions (including negative ones) can be read off.
        const o = { x: sx(0), y: sy(0) };
        ctx.save();
        ctx.strokeStyle = 'rgba(255,210,63,.55)'; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.moveTo(0, o.y); ctx.lineTo(this.w, o.y); ctx.moveTo(o.x, 0); ctx.lineTo(o.x, this.h); ctx.stroke();
        ctx.setLineDash([]); ctx.fillStyle = '#ffd23f'; ctx.font = '11px system-ui, sans-serif';
        ctx.textAlign = 'left'; ctx.textBaseline = 'top';
        ctx.fillText('0, 0', o.x + 4, o.y + 3); ctx.fillText('x →', this.w - 28, o.y + 3); ctx.fillText('↑ y', o.x + 4, 4);
        ctx.restore();
        // Size of each section, at its center.
        ctx.font = '600 12px system-ui, sans-serif'; ctx.textBaseline = 'middle';
        t.parts.forEach((p, i) => {
          const b = T.PART_TYPES[p.type].bounds(p);
          const txt = `#${i + 1}  ${T.PART_TYPES[p.type].describe(p)}`;
          const cx = sx((b.minX + b.maxX) / 2), cy = sy((b.minY + b.maxY) / 2), w = ctx.measureText(txt).width + 10;
          ctx.fillStyle = 'rgba(20,22,26,.85)'; ctx.fillRect(cx - w / 2, cy - 10, w, 20);
          ctx.fillStyle = i === app.selPart ? '#ffd23f' : '#e6e6e6'; ctx.fillText(txt, cx, cy);
        });
      }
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

  root.SlotEditor = { Editor, drawTrack, drawThumb, drawPrint, fmtFt };
})(typeof window !== 'undefined' ? window : globalThis);
