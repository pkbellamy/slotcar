/* Canvas rendering and mouse interaction for the layout editor. */
(function (root) {
  'use strict';
  const G = root.SlotGeom;
  const DEG = G.DEG;

  // Trace a piece's centerline (offset o to the left of travel) as a path.
  function tracePiece(ctx, p, o) {
    const a = G.pointAt(p.pose, p.def, p.dir, 0, o);
    if (p.def.kind === 'straight') {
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
        const h = pr.h * G.DEG;
        ctx.save(); ctx.translate(pr.x, pr.y); ctx.rotate(h);
        ctx.fillStyle = '#9aa4ae'; ctx.fillRect(-0.5, -half - 0.6, 1, G.TRACK.width + 1.2);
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
      const t = this.app.state.table, m = 50;
      const s = Math.max(0.5, Math.min((this.w - 2 * m) / t.w, (this.h - 2 * m) / t.h));
      this.view = { s, ox: (this.w - t.w * s) / 2, oy: (this.h + t.h * s) / 2 };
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
        if (z > bz + 0.01 || (Math.abs(z - bz) <= 0.01 && d < bd)) { bd = d; bz = z; best = p.index; }
      }
      return best;
    }

    onDown(e) {
      if (e.button !== 0 && e.button !== 1) return;
      const pt = this.toWorld(e);
      const hit = e.button === 0 ? this.hitTest(pt) : -1;
      this.drag = { mode: hit >= 0 ? 'move' : 'pan', x: e.clientX, y: e.clientY, moved: false, hit,
        view: { ...this.view }, start: { ...this.app.state.layout.start } };
      this.canvas.style.cursor = 'grabbing';
      e.preventDefault();
    }

    onMove(e) {
      const d = this.drag;
      if (!d) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      if (!d.moved && d.mode === 'move') this.app.pushHistory();
      d.moved = true;
      if (d.mode === 'pan') {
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
      if (!d.moved) this.app.select(d.hit);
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

      // Table and grid (6" minor, 12" major).
      ctx.fillStyle = '#2c4a33';
      ctx.fillRect(0, 0, t.w, t.h);
      for (let x = 0; x <= t.w; x += 6) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, t.h);
        ctx.lineWidth = (x % 12 ? 0.6 : 1.2) / view.s; ctx.strokeStyle = x % 12 ? '#36573e' : '#416849'; ctx.stroke();
      }
      for (let y = 0; y <= t.h; y += 6) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(t.w, y);
        ctx.lineWidth = (y % 12 ? 0.6 : 1.2) / view.s; ctx.strokeStyle = y % 12 ? '#36573e' : '#416849'; ctx.stroke();
      }
      ctx.lineWidth = 2 / view.s; ctx.strokeStyle = '#8fb996'; ctx.strokeRect(0, 0, t.w, t.h);

      const res = comp.result;
      drawTrack(ctx, res.placed, { analysis: comp.analysis });

      // Selection highlight.
      const sel = res.placed.find(p => p.index === app.state.selected);
      if (sel) {
        ctx.globalAlpha = 0.35;
        strokePiece(ctx, sel, 0, G.TRACK.width + 0.8, '#ffd23f');
        ctx.globalAlpha = 1;
      }

      // Insertion point marker: where the next piece will attach.
      const ins = app.insertionPose();
      if (!res.closed || sel) arrow(ctx, ins, 2.2, '#ffb347');
      if (!res.closed && res.placed.length) {
        const s = app.state.layout.start;
        ctx.beginPath(); ctx.arc(s.x, s.y, 0.8, 0, Math.PI * 2); ctx.fillStyle = '#7ddc7a'; ctx.fill();
      }

      // Dimension and height labels (screen space).
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      if (view.s > 3) drawHeights(ctx, comp.analysis, (x, y) => ({ x: view.ox + x * view.s, y: view.oy - y * view.s }));
      ctx.fillStyle = '#8b939c'; ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(`${t.w}" (${fmtFt(t.w)})`, view.ox + t.w * view.s / 2, view.oy - t.h * view.s - 8);
      ctx.save();
      ctx.translate(view.ox - 10, view.oy - t.h * view.s / 2); ctx.rotate(-Math.PI / 2);
      ctx.fillText(`${t.h}" (${fmtFt(t.h)})`, 0, 0);
      ctx.restore();
    }
  }

  function fmtFt(inches) {
    const ft = Math.floor(inches / 12), inch = Math.round((inches - ft * 12) * 10) / 10;
    return inch ? `${ft}' ${inch}"` : `${ft}'`;
  }

  // Render a layout thumbnail into a canvas, fitted to the table outline.
  function drawThumb(canvas, placed, table, bbox) {
    const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height, m = 4;
    const s = Math.min((w - 2 * m) / table.w, (h - 2 * m) / table.h);
    const ox = (w - table.w * s) / 2, oy = (h + table.h * s) / 2;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, h);
    ctx.setTransform(s, 0, 0, -s, ox, oy);
    ctx.fillStyle = '#2c4a33'; ctx.fillRect(0, 0, table.w, table.h);
    drawTrack(ctx, placed, { detail: false });
    ctx.lineWidth = 0.4;
    for (const p of placed) strokePiece(ctx, p, 0, 0.5, p.def.color || '#999');
  }

  // Print diagram: table, track and numbered pieces, fitted to the canvas.
  function drawPrint(canvas, result, analysis, table) {
    const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height, m = 40;
    const s = Math.min((w - 2 * m) / table.w, (h - 2 * m) / table.h);
    const ox = (w - table.w * s) / 2, oy = (h + table.h * s) / 2;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.setTransform(s, 0, 0, -s, ox, oy);
    ctx.fillStyle = '#eef3ee'; ctx.fillRect(0, 0, table.w, table.h);
    ctx.strokeStyle = '#cfdccf'; ctx.lineWidth = 1 / s;
    for (let x = 12; x < table.w; x += 12) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, table.h); ctx.stroke(); }
    for (let y = 12; y < table.h; y += 12) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(table.w, y); ctx.stroke(); }
    ctx.strokeStyle = '#333'; ctx.lineWidth = 2 / s; ctx.strokeRect(0, 0, table.w, table.h);
    drawTrack(ctx, result.placed, { analysis });

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const toS = (x, y) => ({ x: ox + x * s, y: oy - y * s });
    const fs = Math.max(11, Math.min(22, s * 1.6));
    ctx.font = `bold ${fs}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const boxes = [];
    for (const p of result.placed) {
      if (p.partner >= 0 && p.partner < p.index) continue;
      const q = G.pointAt(p.pose, p.def, p.dir, 0.5, 0), c = toS(q.x, q.y);
      const label = p.partner >= 0 ? `${p.index + 1}/${p.partner + 1}` : `${p.index + 1}`;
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
    ctx.fillText(`${table.w}" (${fmtFt(table.w)})`, ox + table.w * s / 2, oy - table.h * s - 16);
    ctx.save(); ctx.translate(ox - 16, oy - table.h * s / 2); ctx.rotate(-Math.PI / 2);
    ctx.fillText(`${table.h}" (${fmtFt(table.h)})`, 0, 0); ctx.restore();
  }

  root.SlotEditor = { Editor, drawTrack, drawThumb, drawPrint, fmtFt };
})(typeof window !== 'undefined' ? window : globalThis);
