/* Application state, side panels and wiring. */
(function () {
  'use strict';
  const G = window.SlotGeom, C = window.SlotCatalog, E = window.SlotEditor, T = window.SlotTable;
  const STORE = 'slotcar-designer-v1';
  const SAVES = 'slotcar-designer-saves';
  // Saved files and saves: version 1 had rectangle tables only; version 2 adds cut-outs,
  // rotation, rounded corners, polygons and circles (see SlotTable). Version 1 files
  // load unchanged.
  const FILE_VERSION = 4;   // 4: gaps (layout.breaks, start.z), 3: table anchors
  const $ = id => document.getElementById(id);
  const clone = o => JSON.parse(JSON.stringify(o));
  const r2 = v => Math.round(v * 100) / 100;
  const r1 = v => Math.round(v * 10) / 10;

  function defaultState() {
    return {
      table: T.fromPreset('rect'),
      settings: { ...G.DEFAULT_SETTINGS },
      inventory: clone(C.DEFAULT_PIECES),
      layout: { start: { x: 24, y: 8, h: 0 }, pieces: [] },
      name: '',
      selected: -1,
    };
  }

  const app = {
    state: null, computed: null, history: [], future: [], editor: null,
    tableEdit: false, selParts: [], selAnchor: -1, view: '2d',

    init() {
      // Hosted as a claude.ai artifact, file saves go through the downloads capability.
      this.downloads = window.claude && typeof window.claude.use === 'function'
        ? Promise.resolve(window.claude.use('downloads')).catch(() => null) : Promise.resolve(null);
      this.state = this.load() || defaultState();
      this.colorize();
      this.recompute();
      this.editor = new E.Editor($('canvas'), this);
      this.bindUI();
      this.renderInventory();
      this.renderSaves();
      this.refresh();
    },

    load() {
      try {
        const s = JSON.parse(localStorage.getItem(STORE));
        if (s && s.table && Array.isArray(s.inventory) && s.layout) {
          // Add piece types introduced since the state was saved (owned 0).
          for (const d of C.DEFAULT_PIECES) if (!s.inventory.some(x => x.id === d.id)) s.inventory.push({ ...d, owned: 0 });
          return { settings: { ...G.DEFAULT_SETTINGS }, name: '', ...s, table: T.normalize(s.table), selected: -1 };
        }
      } catch (e) { /* ignore */ }
      return null;
    },
    save() {
      try {
        const { table, settings, inventory, layout, name } = this.state;
        localStorage.setItem(STORE, JSON.stringify({ table, settings, inventory, layout, name }));
      } catch (e) { /* storage unavailable */ }
    },

    colorize() {
      this.state.inventory.forEach((d, i) => { if (!d.color) d.color = C.COLORS[i % C.COLORS.length]; });
    },
    defsById() { return Object.fromEntries(this.state.inventory.map(d => [d.id, d])); },

    lanes() { return [2, 4, 6, 8].includes(+this.state.settings.lanes) ? +this.state.settings.lanes : 2; },
    recompute() {
      this.joinGaps();
      const result = G.computeAll(this.state.layout, this.defsById(), this.lanes());
      const analysis = G.analyze(result, this.state.table, this.state.settings);
      analysis.missing = result.missing;
      this.computed = { result, analysis, used: result.used };
    },

    // Redraw everything after a state change.
    refresh() {
      this.recompute();
      this.updateUsed();
      this.renderStatus();
      this.renderSelection();
      this.editor.draw();
      this.renderTableProps();
      if (this.view3d && this.view3d.active) this.view3d.rebuild();
      $('undo').disabled = !this.history.length;
      $('redo').disabled = !this.future.length;
    },
    commit() { this.save(); this.refresh(); this.clampBridges(); },

    // Undo history holds the layout and the table together.
    snap() { return clone({ layout: this.state.layout, table: this.state.table }); },
    restore(h) {
      const tableChanged = JSON.stringify(h.table) !== JSON.stringify(this.state.table);
      this.state.layout = h.layout; this.state.table = h.table;
      this.state.selected = -1;
      this.selParts = this.selParts.filter(i => i < this.state.table.parts.length);
      if (this.selAnchor >= (this.state.table.anchors || []).length) this.selAnchor = -1;
      this.renderTableParts();
      this.commit();
      if (tableChanged) this.editor.draw();
    },
    pushHistory() {
      this.history.push(this.snap());
      if (this.history.length > 200) this.history.shift();
      this.future = [];
    },
    undo() {
      if (!this.history.length) return;
      this.future.push(this.snap());
      this.restore(this.history.pop());
    },
    redo() {
      if (!this.future.length) return;
      this.history.push(this.snap());
      this.restore(this.future.pop());
    },

    select(i, track, extend) {
      const n = this.state.layout.pieces.length, prev = this.state.selected;
      this.state.selected = i >= 0 && i < n ? i : -1;
      // Shift-click: a range from the piece selected before (docs/GAP-FILL-DESIGN.md).
      if (extend && prev >= 0 && this.state.selected >= 0) { if (this.rangeFrom === undefined || this.rangeFrom < 0) this.rangeFrom = prev; }
      else this.rangeFrom = this.state.selected;
      // The track whose copy was clicked (0 = inner); kept when selecting from the keyboard.
      if (track !== undefined) this.selTrack = track;
      this.refresh();
    },

    // Pose at which a newly added piece will start.
    insertionPose() {
      const res = this.computed.result, sel = this.state.selected;
      const p = res.placed.find(q => q.index === sel);
      if (p) return p.end;
      return res.placed.length ? res.end : this.state.layout.start;
    },

    // The selected pieces as [first, last] (a Shift-click range, or the one piece).
    selRange() {
      const s = this.state.selected, n = this.state.layout.pieces.length;
      if (s < 0) return null;
      const f = this.rangeFrom >= 0 && this.rangeFrom < n ? this.rangeFrom : s;
      return [Math.min(f, s), Math.max(f, s)];
    },
    breaks() { return this.state.layout.breaks || (this.state.layout.breaks = []); },

    // Join gaps whose two ends meet (0.3" and 1°, as for closing a loop). Base track only.
    joinGaps() {
      const L = this.state.layout;
      if (!L.breaks || !L.breaks.length) { if (L.breaks) delete L.breaks; return; }
      const n = L.pieces.length;
      L.breaks = L.breaks.filter(b => b.at > 0 && b.at < n).sort((a, b) => a.at - b.at);
      const res = G.computeLayout(L, this.defsById(), { pair: false });
      const meet = new Set(res.gaps.filter(g => g.dist < 0.3 && Math.abs(G.normDeg(g.from.h - g.to.h)) < 1).map(g => g.at));
      // The joint takes the far side's height, so the track after the gap is unchanged.
      for (const b of L.breaks) if (meet.has(b.at)) { const q = L.pieces[b.at - 1]; if (b.z > 0.005) q.z = b.z; else delete q.z; }
      if (meet.size) L.breaks = L.breaks.filter(b => !meet.has(b.at));
      if (!L.breaks.length) delete L.breaks;
    },

    addPiece(defId, dir) {
      if (this.tableEdit) this.setTableEdit(false);
      this.pushHistory();
      const pieces = this.state.layout.pieces;
      const at = this.state.selected >= 0 ? this.state.selected + 1 : pieces.length;
      // Gaps after the new piece move along with their pieces; one at `at` stays with
      // the piece after it, so a piece added at a gap grows from its upstream end.
      for (const b of this.state.layout.breaks || []) if (b.at >= at) b.at++;
      // A new piece continues at the height of the joint it attaches to.
      const prev = pieces[at - 1];
      const item = { defId, dir };
      if (prev && prev.z) item.z = prev.z;
      pieces.splice(at, 0, item);
      this.state.selected = at; this.rangeFrom = at;
      this.commit();
    },
    // Delete the selected piece (or Shift-click range) and leave a gap: the pieces
    // after it stay where they are (docs/GAP-FILL-DESIGN.md).
    removeSelected() {
      const r = this.selRange();
      if (!r) return;
      const [a, b] = r, L = this.state.layout, n = L.pieces.length;
      const placed = this.computed.result.base.placed;
      const at = k => placed.find(p => p.index === k);
      this.pushHistory();
      // An open layout's first piece starts at start.z: keep its height when the loop opens.
      if (this.computed.result.closed && placed[0] && placed[0].z0 > 0.005) L.start = { ...L.start, z: Math.round(placed[0].z0 * 100) / 100 };
      const w = b - a + 1, next = at(b + 1);
      let breaks = (L.breaks || []).filter(x => x.at <= a || x.at > b + 1);
      if (b + 1 < n && next) {
        if (a === 0) {
          // The first piece goes: the layout now starts where piece b+1 is, and the
          // other gaps keep their places in the new start frame.
          const world = breaks.map(x => G.breakToWorld(L.start, x));
          L.start = { x: next.pose.x, y: next.pose.y, h: next.pose.h };
          if (next.z0 > 0.005) L.start.z = Math.round(next.z0 * 100) / 100;
          breaks = world.map(x => ({ ...G.poseToLocal(L.start, x), at: x.at, z: x.z }));
        } else {
          breaks = breaks.filter(x => x.at !== b + 1);
          const loc = G.poseToLocal(L.start, next.pose);
          breaks.push({ at: b + 1, x: loc.x, y: loc.y, h: loc.h, z: Math.round(next.z0 * 100) / 100 });
        }
      }
      L.pieces.splice(a, w);
      breaks = breaks.map(x => (x.at > b ? { ...x, at: x.at - w } : x)).filter(x => x.at > 0 && x.at < L.pieces.length);
      for (const x of breaks) { x.x = Math.round(x.x * 1e4) / 1e4; x.y = Math.round(x.y * 1e4) / 1e4; x.h = Math.round(x.h * 1e4) / 1e4; if (!(x.z > 0.005)) delete x.z; }
      // Two gaps on one spot (an emptied run): the later one holds the pieces' pose.
      const byAt = new Map();
      for (const x of breaks.sort((p, q) => p.at - q.at)) byAt.set(x.at, x);
      if (byAt.size) L.breaks = [...byAt.values()]; else delete L.breaks;
      if (!L.pieces.length) { delete L.breaks; delete L.start.z; }
      this.state.selected = Math.min(a - 1, L.pieces.length - 1); this.rangeFrom = this.state.selected;
      this.commit();
    },
    flipSelected() {
      const p = this.state.layout.pieces[this.state.selected];
      if (!p || this.defsById()[p.defId].kind !== 'curve') return;
      this.pushHistory();
      p.dir = -p.dir;
      this.commit();
    },

    // ---- Heights ------------------------------------------------------------

    setHeight(i, z) {
      const p = this.state.layout.pieces[i];
      if (!p) return;
      z = Math.max(0, r2(z));
      if ((p.z || 0) === z) return;
      this.pushHistory();
      if (z) p.z = z; else delete p.z;
      this.commit();
    },

    // Raise the selected piece to bridge-clearance height and ramp the track on both
    // sides down to the table at the maximum grade.
    makeBridge(i) {
      const pieces = this.state.layout.pieces, n = pieces.length;
      const placed = this.computed.result.base.placed;
      if (!pieces[i] || placed.length !== n) return;
      const closed = this.computed.result.closed;
      const H = this.state.settings.clearance, g = (this.state.settings.maxGrade / 100) * 0.98;
      const len = k => G.pieceLength(placed[k].def);
      const z = pieces.map(p => p.z || 0);
      const raise = (j, v) => { z[j] = Math.max(z[j], r2(v)); };
      // A piece after a gap starts at the gap's height: the ramps stop there.
      const brk = new Map((this.state.layout.breaks || []).map(b => [b.at, { ...b }]));
      const raiseGap = (k, v) => { const b = brk.get(k); b.z = Math.max(+b.z || 0, r2(v)); };
      const startJoint = brk.has(i) ? -1 : i > 0 ? i - 1 : (closed ? n - 1 : -1);
      raise(i, H);
      if (brk.has(i)) raiseGap(i, H);
      if (startJoint >= 0) raise(startJoint, H);
      // Walk backwards from the start joint.
      let j = startJoint, dist = 0;
      while (j >= 0) {
        dist += len(j);                     // piece j lies between joints j-1 and j
        if (brk.has(j)) { if (H - g * dist > 0.01) raiseGap(j, H - g * dist); break; }
        j = j - 1;
        if (j < 0) { if (!closed) break; j = n - 1; }
        if (j === i) break;
        const v = H - g * dist;
        if (v <= 0.01) break;
        raise(j, v);
      }
      // Walk forwards from the end joint.
      j = i; dist = 0;
      for (let k = 0; k < n; k++) {
        const next = j + 1;
        if (next >= n) { if (!closed) break; }
        if (brk.has(next)) break;           // the next piece starts across a gap
        const pj = next % n;                // piece pj lies between joints j and pj
        dist += len(pj);
        if (pj === startJoint || pj === i) break;
        const v = H - g * dist;
        if (v <= 0.01) break;
        raise(pj, v);
        j = pj;
      }
      this.pushHistory();
      pieces.forEach((p, k) => { if (z[k]) p.z = z[k]; else delete p.z; });
      if (brk.size) this.state.layout.breaks = [...brk.values()];
      this.commit();
    },

    flatten() {
      const L = this.state.layout;
      if (!L.pieces.some(p => p.z) && !(L.breaks || []).some(b => b.z) && !L.start.z) return;
      this.pushHistory();
      this.state.layout.pieces.forEach(p => delete p.z);
      for (const b of this.state.layout.breaks || []) delete b.z;
      delete this.state.layout.start.z;
      this.commit();
    },

    // ---- Placement ----------------------------------------------------------

    setStart(start, live) {
      const z = this.state.layout.start.z;
      this.state.layout.start = z && start.z === undefined ? { ...start, z } : start;
      if (live) this.refresh(); else this.commit();
    },
    layoutCenter() {
      const bb = this.computed.analysis.bbox;
      if (!bb) return null;
      return { x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 };
    },
    rotate(deg) {
      const c = this.layoutCenter() || this.state.layout.start;
      const s = this.state.layout.start, a = deg * G.DEG;
      const dx = s.x - c.x, dy = s.y - c.y;
      this.pushHistory();
      this.setStart({
        x: c.x + dx * Math.cos(a) - dy * Math.sin(a),
        y: c.y + dx * Math.sin(a) + dy * Math.cos(a),
        h: G.normDeg(s.h + deg),
      });
      this.centerOnTable(false);
    },
    centerOnTable(record = true) {
      const c = this.layoutCenter();
      if (!c) return;
      if (record) this.pushHistory();
      const b = T.bounds(this.state.table), s = this.state.layout.start;
      const q = v => Math.round(v * 4) / 4;
      this.setStart({ x: q(s.x + (b.minX + b.maxX) / 2 - c.x), y: q(s.y + (b.minY + b.maxY) / 2 - c.y), h: s.h });
    },
    loadPieces(pieces, start) {
      this.pushHistory();
      this.state.layout = { start: start ? { ...start } : { x: 0, y: 0, h: 0 }, pieces: clone(pieces) };
      this.state.selected = -1;
      if (start) this.commit();
      else { this.recompute(); this.centerOnTable(false); }
    },

    // ---- Table shape --------------------------------------------------------

    setTableEdit(on) { this.setView(on ? 'table' : '2d'); },
    tableSnap() { return +this.state.settings.tableSnap === 0.5 ? 0.5 : 1; },
    setPartSelection(sel) {
      this.selParts = [...new Set(sel)].filter(i => i >= 0 && i < this.state.table.parts.length);
      if (this.selParts.length) this.selAnchor = -1;
      this.renderTableParts();
      this.editor.draw();
    },
    selectPart(i) { this.setPartSelection(i >= 0 ? [i] : []); },

    // ---- Anchors (docs/TABLE-COVERAGE-DESIGN.md) --------------------------------

    selectAnchor(k) {
      this.selAnchor = k >= 0 && k < (this.state.table.anchors || []).length ? k : -1;
      if (this.selAnchor >= 0) this.selParts = [];
      this.renderTableParts();
      this.editor.draw();
    },
    addAnchor(a) {
      this.pushHistory();
      const t = this.state.table;
      if (!t.anchors) t.anchors = [];
      t.anchors.push({ id: T.newId(), kind: a.kind, x: a.x, y: a.y, r: a.r });
      this.selParts = []; this.selAnchor = t.anchors.length - 1;
      this.commitTable(false);
    },
    setAnchor(k, key, v) {
      const a = (this.state.table.anchors || [])[k];
      if (!a) return;
      if (key === 'kind') { if (!T.ANCHOR_KINDS.includes(v) || a.kind === v) return; }
      else { if (!isFinite(v)) return; if (key === 'r') v = Math.max(0.5, v); }
      this.pushHistory();
      a[key] = v;
      this.commitTable(false);
    },
    removeAnchor(k) {
      const t = this.state.table;
      if (!t.anchors || !t.anchors[k]) return;
      this.pushHistory();
      t.anchors.splice(k, 1);
      this.selAnchor = -1;
      this.commitTable(false);
    },
    duplicateAnchor(k) {
      const a = (this.state.table.anchors || [])[k];
      if (a) this.addAnchor({ ...a, x: a.x + 2 * a.r + 2 });
    },
    nudgeAnchor(k, dx, dy) {
      const a = (this.state.table.anchors || [])[k];
      if (!a) return;
      if (!this.nudging) this.pushHistory();
      clearTimeout(this.nudging); this.nudging = setTimeout(() => { this.nudging = null; }, 600);
      a.x = Math.round((a.x + dx) * 100) / 100; a.y = Math.round((a.y + dy) * 100) / 100;
      this.commitTable(false);
    },

    // How well the current layout uses the table: the coverage model (cached per
    // table and track count) and, for a closed layout, what it meets and misses.
    tableUse() {
      if (!window.SlotCover) return null;
      const t = this.state.table, K = this.lanes() / 2;
      const sig = JSON.stringify([t.parts, t.anchors || [], K]);
      if (!this._cover || this._cover.sig !== sig) {
        // Not while a table part is being dragged: rebuilding takes tens of ms.
        if (this.editor && this.editor.drag && this.editor.drag.table && this.editor.drag.moved) return null;
        this._cover = { sig, model: SlotCover.build(t, K) };
      }
      const model = this._cover.model, res = this.computed.result;
      if (!model.targets.length) return { model, meas: null };
      if (this._cover.res !== res) {
        this._cover.res = res;
        this._cover.meas = res.closed && res.placed.length ? SlotCover.measure(model, SlotCover.centreLine(res.base ? res.base.placed : res.placed)) : null;
      }
      return { model, meas: this._cover.meas };
    },
    // During a drag (live) only recompute and redraw; otherwise save too.
    tableChanged(live) {
      if (live) this.refresh(); else this.commitTable(false);
    },
    // Save and redraw after a table change. Sections may sit anywhere, including
    // at negative coordinates; nothing is shifted back to the origin.
    commitTable(fit) {
      this.renderTableParts();
      this.commit();
      if (fit) this.editor.fit();
    },
    // Problem parts, by index: not joined to the rest, or too narrow for track.
    tableFlags() {
      const t = this.state.table;
      if (this._flags && this._flags.sig === JSON.stringify(t.parts)) return this._flags;
      const loose = new Set(T.disconnected(t).map(p => t.parts.indexOf(p)));
      const thin = new Set();
      t.parts.forEach((p, i) => {
        if (p.op === 'cut') return;
        const b = T.PART_TYPES[p.type].bounds(p);
        if (Math.min(b.maxX - b.minX, b.maxY - b.minY) < G.TRACK.width + 1) thin.add(i);
      });
      this._flags = { sig: JSON.stringify(t.parts), loose, thin };
      return this._flags;
    },
    setPart(i, key, v) {
      const p = this.state.table.parts[i];
      if (!p || !isFinite(v)) return;
      if ((key === 'w' || key === 'h') && v < 3) v = 3;
      if (key === 'r' && p.type === 'circle' && v < 1.5) v = 1.5;
      if (key === 'r' && p.type === 'rect') v = Math.max(0, Math.min(v, p.w / 2, p.h / 2));
      if (key === 'angle' || key === 'start' || key === 'end') { v = ((v % 360) + 360) % 360; if (v > 180) v -= 360; }
      if (p[key] === r2(v) || (!p[key] && !v && (key === 'angle' || key === 'r'))) { this.renderTableProps(); return; }
      this.pushHistory();
      p[key] = r2(v);
      if (p.type === 'rect' && (key === 'angle' || key === 'r') && !p[key]) delete p[key];
      this.commitTable(false);
    },
    // A polygon point (k) coordinate, or remove it.
    setPoint(i, k, axis, v) {
      const p = this.state.table.parts[i];
      if (!p || p.type !== 'poly' || !isFinite(v) || p.points[k][axis] === r2(v)) return;
      this.pushHistory();
      p.points[k][axis] = r2(v);
      this.commitTable(false);
    },
    removePoint(i, k) {
      const p = this.state.table.parts[i];
      if (!p || p.type !== 'poly') return;
      if (p.points.length <= 3) { this.notify('A shape needs at least 3 points.', 'bad'); return; }
      this.pushHistory();
      p.points.splice(k, 1);
      this.commitTable(false);
    },
    // Turn a rectangle into a polygon with the same corners, so corners can be moved or clipped.
    toPolygon(i) {
      const p = this.state.table.parts[i];
      if (!p || p.type !== 'rect') return;
      this.pushHistory();
      const pts = T.PART_TYPES.rect.ring({ ...p, r: 0 }).map(([x, y]) => [r2(x), r2(y)]);
      this.state.table.parts[i] = { id: p.id, type: 'poly', op: p.op, points: pts };
      this.commitTable(false);
    },
    // Circle <-> arc (sector).
    setArc(i, arc) {
      const p = this.state.table.parts[i];
      if (!p || p.type !== 'circle' || arc === (p.start !== undefined)) return;
      this.pushHistory();
      if (arc) { p.start = -90; p.end = 90; } else { delete p.start; delete p.end; }
      this.commitTable(false);
    },
    setPartOp(idx, op) {
      const parts = this.state.table.parts;
      if (idx.every(i => parts[i].op === op)) return;
      if (op === 'cut' && parts.every((p, i) => p.op === 'cut' || idx.includes(i))) {
        this.notify('The table needs at least one section that adds area.', 'bad'); return;
      }
      this.pushHistory();
      for (const i of idx) parts[i].op = op;
      this.commitTable(false);
    },
    addParts(parts) {
      this.pushHistory();
      const t = this.state.table, n = t.parts.length;
      t.parts.push(...parts);
      this.selParts = parts.map((_, k) => n + k);
      this.commitTable(false);
    },
    addPart() {
      const b = T.bounds(this.state.table);
      this.addParts([T.rect(b.maxX, b.minY, 24, Math.min(24, b.h || 24))]);
      this.editor.fit();
    },
    removeParts(idx) {
      const t = this.state.table, drop = new Set(idx);
      if (!drop.size) return;
      if (!t.parts.some((p, i) => !drop.has(i) && p.op !== 'cut')) {
        this.notify('The table needs at least one section, so the last one stays.', 'bad'); return;
      }
      this.pushHistory();
      t.parts = t.parts.filter((_, i) => !drop.has(i));
      this.selParts = [];
      this.commitTable(false);
    },
    removePart(i) { this.removeParts([i]); },
    // Copies go right next to the originals (to their right), ready to move.
    duplicateParts(idx) {
      if (!idx.length) return;
      const src = idx.map(i => this.state.table.parts[i]);
      const b = SlotTableView.groupBounds(src);
      this.addParts(src.map(p => T.clonePart(p, b.maxX - b.minX, 0)));
    },
    nudgeParts(idx, dx, dy) {
      if (!idx.length) return;
      if (!this.nudging) this.pushHistory();
      clearTimeout(this.nudging); this.nudging = setTimeout(() => { this.nudging = null; }, 600); // one undo step per burst
      for (const i of idx) this.state.table.parts[i] = T.translate(this.state.table.parts[i], dx, dy);
      this.commitTable(false);
    },
    // Move a part up (toward the end, drawn and numbered last) or down the list.
    reorderPart(i, by) {
      const parts = this.state.table.parts, j = Math.max(0, Math.min(parts.length - 1, i + by));
      if (i === j) return;
      this.pushHistory();
      const [p] = parts.splice(i, 1); parts.splice(j, 0, p);
      this.selParts = [j];
      this.commitTable(false);
    },
    applyPreset(key) {
      if (!T.PRESETS[key]) return;
      this.pushHistory();
      this.state.table = T.fromPreset(key);
      this.selParts = [];
      this.commitTable(true);
      if (this.computed.result.placed.length) this.centerOnTable(false);
    },

    // Palette buttons above the canvas: drag onto the table, or click to add in the middle.
    buildPalette() {
      const box = $('palette'), V = SlotTableView;
      const icon = parts => {
        const b = V.groupBounds(parts), k = Math.min(20 / (b.maxX - b.minX), 14 / (b.maxY - b.minY));
        const ox = (22 - (b.maxX - b.minX) * k) / 2, oy = (16 - (b.maxY - b.minY) * k) / 2;
        const r = parts.map(p => {
          const d = T.PART_TYPES[p.type].ring(p).map(([x, y], n) => `${n ? 'L' : 'M'}${(ox + (x - b.minX) * k).toFixed(1)} ${(oy + (b.maxY - y) * k).toFixed(1)}`).join('') + 'Z';
          return `<path d="${d}" fill="${p.op === 'cut' ? 'none' : '#4f8a5b'}" stroke="${p.op === 'cut' ? '#f0c08a' : '#8fb996'}" stroke-width="1" ${p.op === 'cut' ? 'stroke-dasharray="2 1.5"' : ''}/>`;
        }).join('');
        return `<svg viewBox="0 0 22 16" aria-hidden="true">${r}</svg>`;
      };
      for (const [key, it] of Object.entries(V.PALETTE)) {
        const btn = document.createElement('button');
        const isCut = it.make().every(p => p.op === 'cut');
        btn.className = 'pal' + (isCut ? ' cut' : '');
        if (key === 'tri' || key === 'circle') box.appendChild(Object.assign(document.createElement('span'), { className: 'pal-sep' }));
        if (it.draw) {
          btn.title = it.title;
          btn.innerHTML = `${icon(it.make())}<span>${it.label}</span>`;
          btn.onclick = () => this.editor.tool.startDrawing('add');
          box.appendChild(btn);
          continue;
        }
        btn.draggable = true; btn.title = it.title + ' · drag onto the table, or click to add';
        btn.innerHTML = `${icon(it.make())}<span>${it.label}</span>`;
        btn.addEventListener('dragstart', e => {
          this.editor.paletteKey = key;
          e.dataTransfer.setData('application/x-slot-part', key);
          e.dataTransfer.effectAllowed = 'copy';
        });
        btn.addEventListener('dragend', () => { this.editor.paletteKey = null; this.editor.tool.dragEnd(); });
        btn.onclick = () => {
          const ed = this.editor, c = { x: (ed.w / 2 - 130 - ed.view.ox) / ed.view.s, y: (ed.view.oy - ed.h / 2) / ed.view.s };
          this.addParts(ed.tool.place(key, c, false));
        };
        box.appendChild(btn);
      }
      // Anchors: points the layout finder must touch, go around, or keep out of.
      box.appendChild(Object.assign(document.createElement('span'), { className: 'pal-sep' }));
      for (const [kind, it] of Object.entries(V.ANCHORS)) {
        const btn = document.createElement('button'), col = E.ANCHOR_COLOR[kind];
        btn.className = 'pal anchor';
        btn.draggable = true; btn.title = it.title + ' · drag onto the table, or click to add';
        const mark = kind === 'avoid' ? `<path d="M7 3L15 13M11 3L15 8M7 8L11 13" stroke="${col}" stroke-width="1"/>`
          : kind === 'encircle' ? `<path d="M17 4A7 6 0 1 1 13 2" fill="none" stroke="${col}" stroke-width="1"/>` : `<circle cx="11" cy="8" r="1.4" fill="${col}"/>`;
        btn.innerHTML = `<svg viewBox="0 0 22 16" aria-hidden="true"><circle cx="11" cy="8" r="5" fill="${col}33" stroke="${col}" stroke-width="1.2" ${kind === 'touch' ? 'stroke-dasharray="2 1.2"' : ''}/>${mark}</svg><span>${it.label}</span>`;
        btn.addEventListener('dragstart', e => {
          this.editor.paletteKey = 'anchor:' + kind;
          e.dataTransfer.setData('application/x-slot-part', 'anchor:' + kind);
          e.dataTransfer.effectAllowed = 'copy';
        });
        btn.addEventListener('dragend', () => { this.editor.paletteKey = null; this.editor.tool.dragEnd(); });
        btn.onclick = () => {
          const ed = this.editor, c = { x: (ed.w / 2 - 130 - ed.view.ox) / ed.view.s, y: (ed.view.oy - ed.h / 2) / ed.view.s };
          this.addAnchor(ed.tool.placeAnchor(kind, c, false));
        };
        box.appendChild(btn);
      }
      // Keep the properties panel below the palette bar, however many rows it takes.
      new ResizeObserver(() => { $('tblProps').style.top = ($('tblBar').offsetHeight + 16) + 'px'; }).observe($('tblBar'));
      const snap = $('tblSnap');
      snap.value = String(this.tableSnap());
      snap.onchange = () => { this.state.settings.tableSnap = +snap.value; this.save(); };
    },

    // Properties of the selected parts, or a summary of the table when none is selected.
    renderTableProps() {
      const box = $('tblProps');
      if (!this.tableEdit) return;
      if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return; // don't disturb typing
      const t = this.state.table, sel = this.selParts, flags = this.tableFlags();
      const b = T.bounds(t), area = T.area(t), n = t.parts.filter(p => p.op !== 'cut').length, cuts = t.parts.length - n;
      const an = this.computed.analysis, off = an.off ? an.off.size : 0, pieces = this.computed.result.placed.length;
      const nm = i => `#${i + 1}`;
      let h = '';
      const name = p => p.op === 'cut' ? 'Cut-out' : 'Section';
      const shape = p => ({ rect: p.angle ? 'rotated rectangle' : p.r ? 'rounded rectangle' : 'rectangle', poly: 'polygon', circle: p.start === undefined ? 'circle' : 'arc' }[p.type]);
      const ak = this.selAnchor, anc = ak >= 0 && (t.anchors || [])[ak];
      if (anc) {
        const st = this.tableSnap(), V = SlotTableView;
        h += `<h3>A${ak + 1} Anchor <span class="hint">(${V.ANCHORS[anc.kind].label.toLowerCase()})</span></h3>
          <span class="seg">${T.ANCHOR_KINDS.map(k => `<button data-akind="${k}" class="${anc.kind === k ? 'on' : ''}" title="${esc(V.ANCHORS[k].title)}">${V.ANCHORS[k].label}</button>`).join('')}</span>
          <div class="grid">${[['x', 'Centre X'], ['y', 'Centre Y'], ['r', 'Radius']].map(([k, l]) => `<label for="ta_${k}">${l}</label><input id="ta_${k}" type="number" step="${st}" ${k === 'r' ? 'min="0.5"' : ''} data-ak="${k}" value="${anc[k]}">`).join('')}</div>
          <p class="hint">${anc.kind === 'touch' ? 'The track must pass within the radius.' : anc.kind === 'encircle' ? 'The loop must go around the centre, keeping the whole circle clear.' : 'No track inside the circle.'}
          ${anc.kind === 'avoid' ? 'Always applies.' : 'Applies when "Use the whole table" is Prefer or Require in the layout finder.'}</p>
          <div class="btns"><button data-aact="dup" title="Copy it, placed alongside (Ctrl+D)">Duplicate</button><button data-aact="del" class="danger" title="Delete (Del)">Delete</button></div>`;
      } else if (sel.length === 1) {
        const i = sel[0], p = t.parts[i];
        h += `<h3>${nm(i)} ${name(p)} <span class="hint">(${shape(p)})</span></h3>
          <span class="seg"><button data-op="add" class="${p.op !== 'cut' ? 'on' : ''}" title="This part adds table area">Section</button><button data-op="cut" class="${p.op === 'cut' ? 'on' : ''}" title="This part removes area (a hole or notch)">Cut-out</button></span>`;
        const st = this.tableSnap();
        const fields = p.type === 'rect' ? [['x', 'X (left)', st], ['y', 'Y (bottom)', st], ['w', 'Width', st], ['h', 'Depth', st], ['angle', 'Rotation °', 15], ['r', 'Corner radius', st]]
          : p.type === 'circle' ? [['x', 'Centre X', st], ['y', 'Centre Y', st], ['r', 'Radius', st], ...(p.start !== undefined ? [['start', 'From °', 15], ['end', 'To °', 15]] : [])] : [];
        if (fields.length) h += `<div class="grid">${fields.map(([k, l, stp]) => `<label for="tp_${k}">${l}</label><input id="tp_${k}" type="number" step="${stp}" data-k="${k}" value="${p[k] || 0}">`).join('')}</div>`;
        if (p.type === 'rect' && p.angle) h += `<p class="hint">X and Y are the corner before rotation; it turns about its centre.</p>`;
        if (p.type === 'circle') h += `<label class="check"><input type="checkbox" data-arc ${p.start !== undefined ? 'checked' : ''}> Part circle (an arc from one angle to another; 0° points right, 90° up)</label>`;
        if (p.type === 'poly') {
          h += `<p class="hint">Drag a point to move it, drag a side's + to add one, double-click a point to remove it.</p><div class="pts">` +
            p.points.map(([x, y], k) => `<span class="no">${k + 1}</span><input type="number" step="${st}" data-pt="${k}" data-ax="0" value="${x}" aria-label="Point ${k + 1} x">
              <input type="number" step="${st}" data-pt="${k}" data-ax="1" value="${y}" aria-label="Point ${k + 1} y"><button class="del" data-rmpt="${k}" title="Remove this point" ${p.points.length <= 3 ? 'disabled' : ''}>✕</button>`).join('') + `</div>`;
        }
        if (p.type === 'rect' && !p.r) h += `<div class="btns"><button data-act="poly" title="Make this a polygon, so its corners can be moved or clipped">Convert to polygon</button></div>`;
        h += `<div class="btns"><button data-act="dup" title="Copy it, placed alongside (Ctrl+D)">Duplicate</button><button data-act="del" class="danger" title="Delete (Del)">Delete</button>
          <button data-act="back" title="Move earlier in the list" ${i === 0 ? 'disabled' : ''}>Send back</button><button data-act="fwd" title="Move later in the list" ${i === t.parts.length - 1 ? 'disabled' : ''}>Bring forward</button></div>`;
        if (flags.loose.has(i)) h += `<p class="bad">This section doesn't touch the rest of the table.</p>`;
        if (flags.thin.has(i)) h += `<p class="warn">Narrower than ${G.TRACK.width + 1}": too thin to carry track.</p>`;
      } else if (sel.length > 1) {
        const ops = new Set(sel.map(i => t.parts[i].op === 'cut' ? 'cut' : 'add'));
        h += `<h3>${sel.length} parts selected</h3>
          <span class="seg"><button data-op="add" class="${ops.size === 1 && ops.has('add') ? 'on' : ''}">Sections</button><button data-op="cut" class="${ops.size === 1 && ops.has('cut') ? 'on' : ''}">Cut-outs</button></span>
          <div class="btns"><button data-act="dup">Duplicate</button><button data-act="del" class="danger">Delete</button></div>
          <p class="hint">Drag any of them to move them together; Shift-click to add or remove one.</p>`;
      } else {
        h += `<h3>Table</h3><p class="hint">Click a part to edit it, or drag a shape from the bar above onto the table. Anchors mark spots the layout finder must touch, go around, or avoid.</p>`;
      }
      h += `<h3 style="margin-top:12px">Whole table</h3>
        <div class="kv"><span>Size</span><span>${r1(b.w)}" × ${r1(b.h)}" (${E.fmtFt(b.w)} × ${E.fmtFt(b.h)})</span></div>
        <div class="kv"><span>Area</span><span>${(area / 144).toFixed(1)} sq ft</span></div>
        <div class="kv"><span>Parts</span><span>${n} section${n === 1 ? '' : 's'}${cuts ? `, ${cuts} cut-out${cuts === 1 ? '' : 's'}` : ''}</span></div>`;
      if (flags.loose.size) h += `<p class="bad">${[...flags.loose].map(nm).join(', ')} ${flags.loose.size === 1 ? "doesn't" : "don't"} touch the rest of the table.</p>`;
      if (flags.thin.size) h += `<p class="warn">${[...flags.thin].map(nm).join(', ')} ${flags.thin.size === 1 ? 'is' : 'are'} too thin to carry track.</p>`;
      const nA = (t.anchors || []).length, use = this.tableUse();
      if (nA) h += `<div class="kv"><span>Anchors</span><span>${T.ANCHOR_KINDS.map(k => [k, t.anchors.filter(a => a.kind === k).length]).filter(([, c]) => c).map(([k, c]) => `${c} ${k}`).join(', ')}</span></div>`;
      if (use) {
        const nt = use.model.targets.length;
        h += `<div class="kv"><span>Finder targets</span><span>${nt ? `${nt} (${use.model.targets.map(x => x.kind === 'section' ? x.label.replace('section ', '') : 'A' + (x.anchor + 1)).join(', ')})` : 'none'}</span></div>`;
        for (const note of use.model.notes) h += `<p class="warn">${esc(note[0].toUpperCase() + note.slice(1))}.</p>`;
        if (nt && use.meas && !use.meas.all) h += `<p class="warn">Your layout misses ${esc(use.meas.missed.map(x => x.label).join(', '))}.</p>`;
      }
      if (pieces) h += off ? `<p class="warn">${off} track piece${off === 1 ? ' is' : 's are'} now off the table (shown in the 2D view).</p>`
        : `<p class="ok" style="margin:6px 0 0">Your track still fits.</p>`;
      box.innerHTML = h;
      box.querySelectorAll('input[data-k]').forEach(inp => inp.addEventListener('change', () => {
        this.setPart(sel[0], inp.dataset.k, parseFloat(inp.value)); inp.blur(); this.renderTableProps();
      }));
      box.querySelectorAll('input[data-ak]').forEach(inp => inp.addEventListener('change', () => {
        this.setAnchor(ak, inp.dataset.ak, parseFloat(inp.value)); inp.blur(); this.renderTableProps();
      }));
      box.querySelectorAll('button[data-akind]').forEach(btn => btn.onclick = () => this.setAnchor(ak, 'kind', btn.dataset.akind));
      box.querySelectorAll('button[data-aact]').forEach(btn => btn.onclick = () => (btn.dataset.aact === 'dup' ? this.duplicateAnchor(ak) : this.removeAnchor(ak)));
      box.querySelectorAll('input[data-pt]').forEach(inp => inp.addEventListener('change', () => {
        this.setPoint(sel[0], +inp.dataset.pt, +inp.dataset.ax, parseFloat(inp.value)); inp.blur(); this.renderTableProps();
      }));
      box.querySelectorAll('button[data-rmpt]').forEach(btn => btn.onclick = () => this.removePoint(sel[0], +btn.dataset.rmpt));
      const arc = box.querySelector('input[data-arc]');
      if (arc) arc.onchange = () => this.setArc(sel[0], arc.checked);
      box.querySelectorAll('button[data-op]').forEach(btn => btn.onclick = () => this.setPartOp(sel, btn.dataset.op));
      box.querySelectorAll('button[data-act]').forEach(btn => btn.onclick = () => {
        const a = btn.dataset.act;
        if (a === 'dup') this.duplicateParts(sel);
        else if (a === 'del') this.removeParts(sel);
        else if (a === 'poly') this.toPolygon(sel[0]);
        else this.reorderPart(sel[0], a === 'fwd' ? 1 : -1);
      });
    },
    renderTableParts() {
      const box = $('tableParts'), t = this.state.table;
      box.innerHTML = '';
      t.parts.forEach((p, i) => {
        const row = document.createElement('div');
        row.className = 'part' + (this.selParts.includes(i) ? ' sel' : '') + (p.op === 'cut' ? ' cut' : '');
        if (p.type !== 'rect' || p.angle || p.r) {
          // Other shapes are edited in the Table view; list them here.
          row.innerHTML = `<span class="no" title="Select">#${i + 1}</span><span class="kind">${p.op === 'cut' ? 'cut-out: ' : ''}${esc(T.PART_TYPES[p.type].describe(p))}</span>
            ${t.parts.length > 1 ? '<button class="del" title="Remove">✕</button>' : ''}`;
          row.querySelector('.no').onclick = () => this.selectPart(i);
          const del = row.querySelector('.del');
          if (del) del.onclick = () => this.removePart(i);
          box.appendChild(row);
          return;
        }
        row.innerHTML = `<span class="no" title="${p.op === 'cut' ? 'Cut-out · select' : 'Select'}">${p.op === 'cut' ? '✂' : '#'}${i + 1}</span>
          <input type="number" step="0.5" min="3" data-k="w" title="Width (in)"><span class="x">×</span>
          <input type="number" step="0.5" min="3" data-k="h" title="Depth (in)"><span class="x">at</span>
          <input type="number" step="0.5" data-k="x" title="X position (in)"><span class="x">,</span>
          <input type="number" step="0.5" data-k="y" title="Y position (in)">
          ${t.parts.length > 1 ? '<button class="del" title="Remove section">✕</button>' : ''}`;
        row.querySelectorAll('input').forEach(inp => {
          inp.value = p[inp.dataset.k];
          inp.addEventListener('change', () => this.setPart(i, inp.dataset.k, parseFloat(inp.value)));
          inp.addEventListener('focus', () => {
            if (this.selParts.length === 1 && this.selParts[0] === i) return;
            this.selParts = [i]; this.editor.draw(); this.renderTableProps();
            box.querySelectorAll('.part').forEach((r, k) => r.classList.toggle('sel', k === i));
          });
        });
        row.querySelector('.no').onclick = () => this.selectPart(i);
        const del = row.querySelector('.del');
        if (del) del.onclick = () => this.removePart(i);
        box.appendChild(row);
      });
      const loose = [...this.tableFlags().loose];
      const ft = $('tableFt');
      ft.textContent = loose.length
        ? `Section ${loose.map(i => '#' + (i + 1)).join(', ')} doesn't touch the rest of the table.`
        : `${T.describe(t)} · width × depth at x, y (inches)`;
      ft.classList.toggle('bad', loose.length > 0);
      this.renderTableProps();
    },

    notify(msg, kind) {
      const el = $('toast');
      el.textContent = msg;
      el.className = 'show ' + (kind || '');
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => { el.className = ''; }, 4500);
    },

    // ---- Save / load --------------------------------------------------------

    snapshot() {
      const { table, settings, inventory, layout, name } = this.state;
      return clone({ app: 'slotcar-track-designer', version: FILE_VERSION, name, table, settings, inventory, layout });
    },
    readSaves() {
      try { return JSON.parse(localStorage.getItem(SAVES)) || []; } catch (e) { return []; }
    },
    writeSaves(list) {
      try { localStorage.setItem(SAVES, JSON.stringify(list)); return true; } catch (e) { this.notify('Could not save: browser storage is unavailable or full. Use Export file instead.', 'bad'); return false; }
    },
    saveNamed() {
      const name = $('saveName').value.trim();
      if (!name) { $('saveName').focus(); return; }
      this.state.name = name;
      const list = this.readSaves().filter(s => s.name !== name);
      list.unshift({ ...this.snapshot(), savedAt: Date.now() });
      if (this.writeSaves(list)) { this.save(); this.renderSaves(); this.notify(`Saved "${name}".`); }
    },
    // Apply a saved/imported project. Browser saves restore table, settings and layout
    // and add any missing piece types; files (`full`) also replace the inventory.
    applyProject(p, full) {
      if (!p || !p.table || !p.layout || !Array.isArray(p.layout.pieces)) throw new Error('Not a slot car layout file.');
      this.pushHistory();
      this.state.table = T.normalize(p.table);
      const dropped = Array.isArray(p.table.parts) ? p.table.parts.length - this.state.table.parts.length : 0;
      const notes = [];
      if (+p.version > FILE_VERSION) notes.push(`This file was made by a newer version of the designer (file version ${p.version}); some things may not load.`);
      if (dropped > 0) notes.push(`${dropped} table part(s) of a kind this version doesn't know were left out.`);
      this.state.settings = { ...G.DEFAULT_SETTINGS, ...(p.settings || {}) };
      if (full && Array.isArray(p.inventory) && p.inventory.length) {
        this.state.inventory = clone(p.inventory);
      } else if (Array.isArray(p.inventory)) {
        for (const d of p.inventory) {
          if (!this.state.inventory.some(x => x.id === d.id)) this.state.inventory.push({ ...clone(d), owned: 0 });
        }
      }
      const known = new Set(this.state.inventory.map(d => d.id));
      const missing = p.layout.pieces.filter(x => !known.has(x.defId)).length;
      this.state.layout = clone(p.layout);
      this.state.name = p.name || '';
      this.state.selected = -1;
      this.colorize();
      this.syncInputs();
      this.renderInventory();
      this.commit();
      this.editor.fit();
      if (missing) notes.push(`${missing} piece(s) refer to track types not in the inventory and were skipped.`);
      if (notes.length) this.notify(notes.join(' '), 'bad');
    },
    loadNamed(name) {
      const s = this.readSaves().find(x => x.name === name);
      if (s) this.applyProject(s, false);
    },
    deleteNamed(name) {
      this.writeSaves(this.readSaves().filter(s => s.name !== name));
      this.renderSaves();
    },
    renderSaves() {
      const box = $('saves');
      box.innerHTML = '';
      const list = this.readSaves();
      if (!list.length) { box.innerHTML = '<p class="hint">No saved layouts yet.</p>'; return; }
      for (const s of list) {
        const row = document.createElement('div');
        row.className = 'save';
        row.innerHTML = '<span class="nm" title="Load"></span><span class="when"></span><button title="Delete">✕</button>';
        row.querySelector('.nm').textContent = s.name;
        row.querySelector('.when').textContent = s.savedAt ? new Date(s.savedAt).toLocaleDateString() : '';
        row.querySelector('.nm').onclick = () => this.loadNamed(s.name);
        // Click twice to delete.
        const del = row.querySelector('button');
        del.onclick = () => {
          if (del.dataset.armed) return this.deleteNamed(s.name);
          del.dataset.armed = '1'; del.textContent = 'Delete?'; del.classList.add('danger');
          setTimeout(() => { if (del.isConnected) { delete del.dataset.armed; del.textContent = '✕'; del.classList.remove('danger'); } }, 3000);
        };
        box.appendChild(row);
      }
    },
    async exportFile() {
      const data = JSON.stringify(this.snapshot(), null, 2);
      const filename = (this.state.name || 'slotcar-layout').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.json';
      const dl = await this.downloads;
      if (dl) {
        try { await dl.save({ filename, data }); this.notify('Layout file saved.'); }
        catch (e) { if (e && e.code !== 'declined') this.notify('Could not save the file here' + (e.message ? `: ${e.message}` : '.'), 'bad'); }
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
      a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
    importFile(file) {
      const rd = new FileReader();
      rd.onload = () => {
        try { this.applyProject(JSON.parse(rd.result), true); }
        catch (e) { this.notify('Could not import: ' + e.message, 'bad'); }
      };
      rd.readAsText(file);
    },

    // ---- Panels -------------------------------------------------------------

    // ---- 3D view ------------------------------------------------------------------

    bindView3d() {
      $('viewTable').onclick = () => this.setView('table');
      $('view2d').onclick = () => this.setView('2d');
      $('view3d').onclick = () => this.setView('3d');
      $('v3dOrbit').onclick = () => { this.view3d.setMode('orbit'); this.syncView3dUI(); };
      $('v3dRide').onclick = () => { this.view3d.setMode('ride'); this.syncView3dUI(); };
      $('v3dReset').onclick = () => { this.view3d.resetView(); this.syncView3dUI(); };
      $('v3dPlay').onclick = () => { this.view3d.ride.playing = !this.view3d.ride.playing; this.syncView3dUI(); };
      $('v3dLane').onchange = e => { this.view3d.ride.lane = +e.target.value; this.view3d.buildRidePath(); this.view3d.dirty = true; };
      $('v3dAnchors').onchange = e => this.view3d.setShowAnchors(e.target.checked);
      $('v3dSpeed').oninput = e => { this.view3d.ride.speed = +e.target.value; this.syncView3dUI(); };
    },
    setView3d(on) { this.setView(on ? '3d' : '2d'); },
    // Table: build the table (track shown faintly) · 2D: edit the track · 3D: look around.
    setView(mode) {
      if (mode === '3d' && !this.view3d) this.view3d = new SlotView3D.View3D($('canvasWrap'), this);
      if (mode === '3d' && !this.view3d.show(true)) { this.notify('The 3D view needs WebGL, which this browser has turned off.', 'bad'); return; }
      if (mode !== '3d' && this.view3d) this.view3d.show(false);
      const was = this.view;
      this.view = mode; this.is3d = mode === '3d';
      this.tableEdit = mode === 'table';
      if (this.tableEdit) { this.state.selected = -1; this.pickingTerm = false; this.syncTermUI(); }
      else { this.selParts = []; this.selAnchor = -1; }
      document.body.classList.toggle('mode-table', this.tableEdit);
      $('canvas').style.display = this.is3d ? 'none' : '';
      $('v3dBar').hidden = !this.is3d; $('hint3d').hidden = !this.is3d;
      $('tblBar').hidden = !this.tableEdit; $('tblProps').hidden = !this.tableEdit; $('hintTable').hidden = !this.tableEdit;
      $('hint2d').hidden = mode !== '2d';
      $('viewTable').classList.toggle('on', this.tableEdit);
      $('view2d').classList.toggle('on', mode === '2d'); $('view3d').classList.toggle('on', this.is3d);
      $('editTable').classList.toggle('on', this.tableEdit);
      $('editTable').textContent = this.tableEdit ? 'Done editing table' : 'Table view';
      this.renderTableParts();
      this.refresh();
      if (this.is3d) this.syncView3dUI();
      else { this.editor.resize(false); if ((was === 'table') !== this.tableEdit) this.editor.fit(); else this.editor.draw(); }
    },
    syncView3dUI() {
      const v = this.view3d;
      if (!v || !this.is3d) return;
      const ride = v.mode === 'ride', canRide = !!v.ride.path;
      $('v3dOrbit').classList.toggle('on', !ride); $('v3dRide').classList.toggle('on', ride);
      $('v3dRide').disabled = !canRide;
      $('v3dRide').title = canRide ? 'Ride along a lane at car height' : 'Add some track to ride along';
      $('v3dRideCtl').style.display = ride ? '' : 'none';
      $('v3dAnchorsL').hidden = !(this.state.table.anchors || []).length;
      $('v3dAnchors').checked = v.showAnchors;
      const sel = $('v3dLane'), n = v.laneCount();
      if (sel.options.length !== n) sel.innerHTML = Array.from({ length: n }, (_, i) => `<option value="${i}">${i + 1}</option>`).join('');
      sel.value = String(v.ride.lane);
      $('v3dPlay').textContent = v.ride.playing ? '⏸ Pause' : '▶ Play';
      $('v3dSpeed').value = Math.round(v.ride.speed);
      $('v3dSpeedTxt').textContent = `${(v.ride.speed / 12).toFixed(1)} ft/s`;
    },

    // ---- Terminal placement (layout finder) ------------------------------------

    // { mode: 'edge', side, within } or { mode: 'point', point, within }, or null for anywhere.
    terminalTarget() {
      const at = $('gTermAt').value, within = Math.max(0, parseFloat($('gTermWithin').value) || 0);
      if (at === 'point') {
        const m = /^(-?[\d.]+),(-?[\d.]+)$/.exec($('gTermPoint').value);
        return m ? { mode: 'point', point: { x: +m[1], y: +m[2] }, within } : null;
      }
      if (at === 'edge') {
        let e = null;
        try { e = JSON.parse($('gTermEdge').value || 'null'); } catch (err) { /* none */ }
        if (!e) return null;
        // Still an edge of the table? (It may have moved since it was picked.)
        const stale = T.distanceToEdge(this.state.table, (e.x0 + e.x1) / 2, (e.y0 + e.y1) / 2) > 0.05;
        return { mode: 'edge', edge: e, within, stale };
      }
      return at === 'any' ? null : { mode: 'edge', side: at, within };
    },
    // The straight table edge nearest a point, if within `tol` inches.
    edgeNear(pt, tol) {
      let best = null;
      for (const e of T.edges(this.state.table)) {
        const dx = e.x1 - e.x0, dy = e.y1 - e.y0, L2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((pt.x - e.x0) * dx + (pt.y - e.y0) * dy) / L2));
        const d = Math.hypot(pt.x - (e.x0 + t * dx), pt.y - (e.y0 + t * dy));
        if (d <= tol && (!best || d < best.d)) best = { ...e, d };
      }
      if (!best) return null;
      // Full precision: the terminal's heading follows this edge exactly.
      return { x0: best.x0, y0: best.y0, x1: best.x1, y1: best.y1, nx: best.nx, ny: best.ny };
    },
    setTermEdge(e) {
      $('gTermEdge').value = JSON.stringify(e);
      this.pickingTerm = false;
      this.hoverEdge = null;
      this.syncTermUI();
      this.saveGen && this.saveGen();
      const len = Math.hypot(e.x1 - e.x0, e.y1 - e.y0);
      const term = this.state.inventory.find(d => d.terminal);
      if (term && len < term.length) this.notify(`That edge is only ${r1(len)}" long, shorter than the ${term.length}" terminal track (curved edges are made of short straight pieces).`, 'bad');
    },
    setTermPoint(pt) {
      const q = v => Math.round(v * 2) / 2;
      $('gTermPoint').value = `${q(pt.x)},${q(pt.y)}`;
      this.pickingTerm = false;
      this.syncTermUI();
      this.saveGen && this.saveGen();
    },
    syncTermUI() {
      const on = $('gTerm').checked, at = $('gTermAt').value;
      $('gTermAtRow').style.display = on ? '' : 'none';
      $('gTermWithinLabel').style.display = at === 'any' ? 'none' : '';
      const picks = at === 'point' || at === 'edge';
      $('gTermPickRow').style.display = on && picks ? '' : 'none';
      if (!picks) this.pickingTerm = false;
      if (this.pickingTerm) this.pickingTerm = at;   // 'point' or 'edge'
      const t = this.terminalTarget(), what = at === 'edge' ? 'edge' : 'point';
      const have = t && (at === 'edge' ? !!t.edge : t.mode === 'point');
      $('gTermPick').textContent = this.pickingTerm ? (at === 'edge' ? 'Click a table edge… (cancel)' : 'Click the table… (cancel)') : have ? 'Pick again' : `Pick ${what} on table`;
      $('gTermPick').classList.toggle('primary', !!this.pickingTerm);
      const fmtE = e => `${r1(Math.hypot(e.x1 - e.x0, e.y1 - e.y0))}" edge from ${r1(e.x0)}, ${r1(e.y0)} to ${r1(e.x1)}, ${r1(e.y1)}`;
      const ptxt = $('gTermPointTxt');
      ptxt.textContent = at === 'edge'
        ? (t && t.edge ? (t.stale ? 'That edge is no longer on the table: pick it again.' : fmtE(t.edge)) : 'no edge picked yet')
        : (t && t.mode === 'point' ? `at ${t.point.x}", ${t.point.y}"` : 'no point picked yet');
      ptxt.classList.toggle('bad', !!(t && t.stale));
      if (this.editor) { this.editor.canvas.style.cursor = this.pickingTerm ? 'crosshair' : ''; this.editor.draw(); }
    },
    // What to show on the table: the chosen edge band or point circle (finder option).
    terminalOverlay() {
      if (!$('gTerm') || !$('gTerm').checked) return null;
      const t = this.terminalTarget();
      if (!t) return null;
      if (t.mode === 'point') return t;
      if (t.edge) return t.stale ? null : { ...t, edges: [t.edge] };
      return { ...t, edges: T.edges(this.state.table, t.side) };
    },

    // Bridges allowed in the layout finder: at most one per table section.
    clampBridges() {
      const n = Math.max(1, this.state.table.parts.filter(p => p.op !== 'cut').length);
      const el = $('gBridges');
      if (!el) return 0;
      el.max = n;
      const v = Math.max(0, Math.min(n, parseInt(el.value, 10) || 0));
      el.value = v;
      $('gBridgesHint').textContent = `up to ${n} (one per table section)` +
        (v ? ` · ramps at up to ${this.state.settings.maxGrade}% to clear ${this.state.settings.clearance}"` : '');
      return v;
    },

    syncInputs() {
      const st = this.state.settings;
      this.renderTableParts();
      this.clampBridges();
      $('maxGrade').value = st.maxGrade; $('clearance').value = st.clearance;
      const lanes = this.lanes();
      $('lanes').value = String(lanes);
      $('lanesHint').textContent = lanes > 2 ? `${lanes / 2} tracks, 3" apart, outside the one you design` : '';
      document.querySelectorAll('.perTrack').forEach(el => { el.textContent = el.textContent.replace(/ per track$/, '') + (lanes > 2 ? ' per track' : ''); });
      $('gCross').disabled = lanes > 2;
      $('saveName').value = this.state.name || '';
    },

    renderInventory() {
      const box = $('inventory');
      box.innerHTML = '';
      for (const d of this.state.inventory) {
        const row = document.createElement('div');
        row.className = 'inv';
        row.dataset.id = d.id;
        const addBtns = d.kind === 'curve'
          ? `<button data-add="1" title="Add, turning left">↺</button><button data-add="-1" title="Add, turning right">↻</button>`
          : `<button data-add="1" title="${d.kind === 'crossover' ? 'Add a pass through a crossover (pass through it twice to cross)' : 'Add'}">+</button>`;
        row.innerHTML = `
          <div class="sw" style="background:${d.color}"></div>
          <div><div class="nm"></div>${d.kind !== 'straight' ? `<div class="spec">${C.describe(d)}</div>` : ''}</div>
          <input type="number" min="0" value="${d.owned}" title="Owned">
          <div class="used" title="Used in layout / owned"></div>
          <div class="btns">${addBtns}<button class="del" title="Remove piece type">✕</button></div>`;
        row.querySelector('.nm').textContent = d.name;
        row.querySelector('input').addEventListener('change', e => {
          d.owned = Math.max(0, parseInt(e.target.value, 10) || 0);
          e.target.value = d.owned;
          this.commit();
        });
        row.querySelectorAll('[data-add]').forEach(b =>
          b.addEventListener('click', () => this.addPiece(d.id, +b.dataset.add)));
        row.querySelector('.del').addEventListener('click', () => {
          if (this.state.layout.pieces.some(p => p.defId === d.id)) return;
          this.state.inventory = this.state.inventory.filter(x => x !== d);
          this.renderInventory();
          this.commit();
        });
        box.appendChild(row);
      }
      this.updateUsed();
    },

    updateUsed() {
      for (const row of document.querySelectorAll('#inventory .inv')) {
        const d = this.state.inventory.find(x => x.id === row.dataset.id);
        if (!d) continue;
        const u = this.computed.used[d.id] || 0;
        const el = row.querySelector('.used');
        el.textContent = `${u}/${d.owned}`;
        el.classList.toggle('over', u > d.owned);
        const inUse = this.state.layout.pieces.some(p => p.defId === d.id);
        const del = row.querySelector('.del');
        del.disabled = inUse;
        del.title = inUse ? 'In use in the layout' : 'Remove piece type';
      }
    },

    // Parts list: needed vs owned per piece type, plus support piers by height.
    billOfMaterials() {
      const used = this.computed.used;
      const virt = Object.values(this.computed.result.virtualDefs || {});
      const rows = this.state.inventory.concat(virt).filter(d => used[d.id])
        .map(d => ({ def: d, need: used[d.id], owned: d.owned, buy: Math.max(0, used[d.id] - d.owned) }));
      const piers = {}, straddles = {};
      for (const p of this.computed.analysis.piers) {
        const h = Math.round(p.z * 4) / 4;
        if (p.kind === 'straddle') {
          const w = Math.ceil(p.span * 2) / 2, k = `${w}|${h}`;
          straddles[k] = (straddles[k] || 0) + 1;
        } else piers[h] = (piers[h] || 0) + 1;
      }
      return {
        rows,
        piers: Object.entries(piers).map(([h, n]) => ({ h: +h, n })).sort((a, b) => a.h - b.h),
        straddles: Object.entries(straddles).map(([k, n]) => { const [w, h] = k.split('|'); return { w: +w, h: +h, n }; }).sort((a, b) => a.h - b.h || a.w - b.w),
      };
    },

    issues() {
      const { result, analysis } = this.computed;
      const out = [];
      const n = result.placed.length;
      if (!n) return out;
      if (!result.closed) out.push(['warn', `Track is open: ${result.gap.toFixed(1)}" gap, ${Math.abs(result.headingErr).toFixed(0)}° off`]);
      if (analysis.off.size) out.push(['bad', `${analysis.off.size} piece(s) hang off the table`]);
      if (analysis.blocked && analysis.blocked.size) out.push(['bad', `${analysis.blocked.size} piece(s) run into an avoid or encircle anchor's circle`]);
      if (analysis.overlap.size) out.push(['bad', `${analysis.overlap.size} pieces overlap (cross only at a crossover or with ${this.state.settings.clearance}" clearance)`]);
      if (analysis.steep.size) out.push(['bad', `${analysis.steep.size} piece(s) steeper than ${this.state.settings.maxGrade}%`]);
      if (analysis.unsupported.size) out.push(['bad', `${analysis.unsupportedAt.length} raised spot(s) can't be supported: no clear place for a pier (even diagonal) within reach, and no room for a straddling support. Marked ✕ on the plan.`]);
      if (analysis.unlevel.size) out.push(['bad', 'A crossover is not level (both passes must be flat and at the same height)']);
      if (analysis.unpaired.size) out.push(['warn', `${analysis.unpaired.size} crossover pass(es) not crossed: pass through it a second time at the crossing angle`]);
      const short = this.state.inventory.filter(d => (this.computed.used[d.id] || 0) > d.owned);
      if (short.length) out.push(['bad', 'Need more: ' + short.map(d => `${this.computed.used[d.id] - d.owned}× ${d.name}`).join(', ')]);
      const virt = Object.values(result.virtualDefs || {}).filter(d => this.computed.used[d.id]);
      if (virt.length) out.push(['bad', 'Outer tracks need curves not in the inventory: ' + virt.map(d => `${this.computed.used[d.id]}× ${d.name}`).join(', ')]);
      const nTerm = result.placed.filter(p => p.def.terminal).length, tracks = this.lanes() / 2;
      if (nTerm > tracks) out.push(['warn', `${nTerm} terminal tracks for ${tracks} pair(s) of lanes: wire only one per pair (the others act as plain straights)`]);
      const tight = result.placed.some(p => p.track && p.def.radius <= G.TRACK.width / 2 + 0.01);
      if (tight) out.push(['bad', 'A reverse bend is too tight for the outer tracks (curve radius would be under 1.5")']);
      return out;
    },

    renderStatus() {
      const { result, analysis } = this.computed;
      const n = result.placed.length;
      const rows = [];
      const stat = (k, v, cls) => rows.push(`<div class="stat"><span>${k}</span><span class="${cls || ''}">${v}</span></div>`);
      const pieces = Object.values(this.computed.used).reduce((a, b) => a + b, 0);
      const perTrack = result.base.placed.length;
      stat('Pieces', n ? `${pieces}` + (result.K > 1 ? ` (${perTrack} per track × ${result.K})` : result.pairs ? ` (${n} passes)` : '') : '0');
      stat('Track length', n ? `${E.fmtFt(Math.round(result.length))} (${result.length.toFixed(1)}")` : '—');
      if (n) {
        // Lanes from the inside out.
        result.lanes.forEach((L, k) => stat(`Lane ${k + 1}`, `${E.fmtFt(Math.round(L))} (${L.toFixed(1)}")`));
        const mx = Math.max(...result.lanes), mn = Math.min(...result.lanes);
        const diff = mx - mn, longest = result.lanes.indexOf(mx) + 1, shortest = result.lanes.indexOf(mn) + 1;
        stat('Lane difference', diff < 0.05 ? 'Equal ✓' : `${diff.toFixed(1)}" (lane ${longest} vs ${shortest})`, diff < 0.05 ? 'ok' : '');
      }
      if (!n) stat('Loop', '—');
      else if (result.closed) stat('Loop', result.pairs ? `Closed ✓ (${result.pairs} crossing${result.pairs > 1 ? 's' : ''})` : 'Closed ✓', 'ok');
      else if (result.gaps && result.gaps.length) stat('Loop', `Open: ${result.gaps.length} gap${result.gaps.length > 1 ? "s" : ""}`, 'warn');
      else stat('Loop', `Open: gap ${result.gap.toFixed(1)}", ${Math.abs(result.headingErr).toFixed(0)}° off`, 'warn');
      stat('Table fit', analysis.off.size ? `${analysis.off.size} piece(s) off table` : (n ? 'Fits ✓' : '—'), analysis.off.size ? 'bad' : 'ok');
      stat('Overlaps', analysis.overlap.size ? `${analysis.overlap.size} pieces overlap` : (n ? 'None ✓' : '—'), analysis.overlap.size ? 'bad' : 'ok');
      const gradeBad = analysis.steep.size + analysis.unlevel.size;
      if (analysis.piers.length || gradeBad) {
        stat('Grades', gradeBad ? `${gradeBad} problem(s)` : 'OK ✓', gradeBad ? 'bad' : 'ok');
        const nStr = analysis.piers.filter(p => p.kind === 'straddle').length, nDiag = analysis.piers.filter(p => p.rot).length;
        stat('Support piers', `${analysis.piers.length - nStr}${nDiag ? ` (${nDiag} diagonal)` : ''}${nStr ? ` + ${nStr} straddling` : ''}`);
        if (analysis.unsupported.size) stat('Supports', `${analysis.unsupportedAt.length} spot(s) unsupported`, 'bad');
      }
      const use = this.tableUse();
      if (use && use.model.targets.length && n) {
        const m = use.meas;
        if (!m) stat('Table use', 'Close the loop to check', 'warn');
        else stat('Table use', m.all ? `Whole table ✓ (${m.total} target${m.total > 1 ? 's' : ''})` : `${m.met.length} of ${m.total}: misses ${m.missed.map(x => x.label).join(', ')}`, m.all ? 'ok' : 'warn');
      }
      const short = this.state.inventory.some(d => (this.computed.used[d.id] || 0) > d.owned) ||
        Object.keys(result.virtualDefs || {}).some(id => this.computed.used[id]);
      stat('Inventory', short ? 'Short' : (n ? 'Enough ✓' : '—'), short ? 'bad' : 'ok');
      const bb = analysis.bbox;
      if (bb) stat('Footprint', `${(bb.maxX - bb.minX).toFixed(1)}" × ${(bb.maxY - bb.minY).toFixed(1)}"`);
      const notes = this.issues().filter(([, t]) => !t.startsWith('Track is open'));
      for (const [cls, t] of notes) rows.push(`<p class="hint ${cls}">${esc(t)}</p>`);
      $('status').innerHTML = rows.join('');
      this.renderExtendHint();
    },

    // Per-track view of the selected piece (read-only: outer tracks always copy the
    // inner one, with curve radii shifted to stay 3" apart).
    trackBreakdown(i) {
      const res = this.computed.result, K = res.K || 1;
      if (K < 2) return '';
      const sel = Math.min(K - 1, this.selTrack || 0), used = this.computed.used;
      const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
      const rows = res.tracks.map((t, k) => {
        const q = t.placed.find(x => x.index === i);
        if (!q) return '';
        const d = q.def, L = G.pieceLength(d), grade = (Math.abs(q.z1 - q.z0) / L) * 100;
        const lanes = `${k * 2 + 1}–${k * 2 + 2}`;
        const u = used[d.id] || 0, own = d.virtual ? 0 : d.owned || 0;
        const tight = q.track && G.isCurve(d) && d.radius <= G.TRACK.width / 2 + 0.01;
        const stock = d.virtual ? '<span class="bad">not in inventory</span>' : tight ? '<span class="bad">too tight</span>'
          : `<span class="${u > own ? 'bad' : 'ok'}">${u}/${own}</span>`;
        return `<tr class="${k === sel ? 'cur' : ''}"><td><b>${k + 1}</b><br><span class="hint nw">lanes ${lanes}</span></td>` +
          `<td>${esc(d.name || d.id)}</td><td class="n">${r2(L)}"</td><td class="n">${grade.toFixed(1)}%</td><td class="n">${stock}</td></tr>`;
      }).join('');
      return `<table class="tracks"><thead><tr><th>Track</th><th>Piece</th><th class="n">Length</th><th class="n">Grade</th><th class="n" title="Pieces of this type the whole layout uses / pieces you own">Used/own</th></tr></thead>
        <tbody>${rows}</tbody></table>
        <p class="hint">Track 1 is the inner track. Highlighted: the track you clicked. Outer tracks always copy the inner one (curves 3" larger or smaller); change the piece on the inner track.</p>`;
    },

    renderSelection() {
      const i = this.state.selected, box = $('selection');
      const p = this.state.layout.pieces[i];
      const placed = this.computed.result.placed.find(q => q.index === i);
      if (!p || !placed) {
        box.innerHTML = '<p class="hint">No piece selected: new pieces are added at the open end of the track.</p>';
        return;
      }
      const d = placed.def, L = G.pieceLength(d);
      const grade = (Math.abs(placed.z1 - placed.z0) / L) * 100;
      const pp = placed.partner;
      const partner = pp >= 0 ? ` · crosses #${(pp % 100000) + 1}${pp >= 100000 ? ` (track ${Math.floor(pp / 100000) + 1})` : ''}` : (d.kind === 'crossover' ? ' · not crossed yet' : '');
      box.innerHTML = `<div><b>#${i + 1}</b> <span class="sel-name"></span>
          ${d.kind === 'curve' ? `<span class="hint">(${p.dir > 0 ? 'left' : 'right'})</span>` : ''}<span class="hint">${partner}</span></div>
        <p class="hint">New pieces are inserted after this one.${this.computed.result.K > 1 ? ` Repeated on all ${this.computed.result.K} tracks.` : ''}${(() => { const r = this.selRange(); return r && r[1] > r[0] ? ` <b>${r[1] - r[0] + 1} pieces selected</b> (#${r[0] + 1} to #${r[1] + 1}): Remove takes them all out.` : ''; })()} Removing leaves a gap; the rest of the track stays put.</p>
        <div class="btns">
          ${d.kind === 'curve' ? '<button id="selFlip">Flip (F)</button>' : ''}
          <button id="selDel" class="danger">Remove (Del)</button>
          <button id="selNone">Deselect (Esc)</button>
        </div>
        <div class="height">
          <label>Height at end <input id="selZ" type="number" min="0" step="0.25" value="${placed.z1}"> in</label>
          <span class="hint">starts at ${r2(placed.z0)}" · grade ${grade.toFixed(1)}%</span>
        </div>
        <div class="btns"><button id="selBridge" title="Raise this piece to ${this.state.settings.clearance}&quot; and ramp the track on both sides">Make bridge here</button></div>
        ${this.trackBreakdown(i)}`;
      box.querySelector('.sel-name').textContent = d.name;
      if ($('selFlip')) $('selFlip').onclick = () => this.flipSelected();
      $('selDel').onclick = () => this.removeSelected();
      $('selNone').onclick = () => this.select(-1);
      $('selZ').onchange = e => this.setHeight(i, parseFloat(e.target.value) || 0);
      $('selBridge').onclick = () => this.makeBridge(i);
    },

    // ---- Print --------------------------------------------------------------

    print() {
      const { result, analysis } = this.computed;
      if (!result.placed.length) { this.notify('Nothing to print: the layout is empty.', 'bad'); return; }
      const t = this.state.table;
      const cv = document.createElement('canvas');
      const tbb = T.bounds(t);
      cv.width = 2000; cv.height = Math.round(Math.min(2000 * (tbb.h / tbb.w), 2600) + 80);
      E.drawPrint(cv, result, analysis, t);
      const bom = this.billOfMaterials();
      const bb = analysis.bbox;
      const name = this.state.name || 'Slot car layout';
      const issues = this.issues();
      const fmt = v => `${E.fmtFt(Math.round(v))} (${v.toFixed(1)}")`;
      const html = `
        <div class="pv-bar">
          <b>Print preview</b>
          <span class="hint">If Print does nothing here, open the app's index.html directly in your browser to print.</span>
          <span class="grow"></span>
          <button id="pvPrint" class="primary">🖨 Print</button>
          <button id="pvClose">Close</button>
        </div>
        <h1>${esc(name)}</h1>
        <div class="meta">Tyco HO · ${this.lanes()} lanes · table ${esc(T.describe(t))} (${E.fmtFt(tbb.w)} × ${E.fmtFt(tbb.h)}) ·
          footprint ${(bb.maxX - bb.minX).toFixed(1)}" × ${(bb.maxY - bb.minY).toFixed(1)}" · printed ${new Date().toLocaleDateString()}</div>
        <img alt="Layout diagram">
        <div class="cols">
          <div>
            <h2>Parts list</h2>
            <table><thead><tr><th>Piece</th><th class="n">Needed</th><th class="n">Owned</th><th class="n">To buy</th></tr></thead><tbody>
            ${bom.rows.map(r => `<tr><td>${esc(r.def.name)}</td><td class="n">${r.need}</td><td class="n">${r.owned}</td>
              <td class="n ${r.buy ? 'buy' : ''}">${r.buy || '—'}</td></tr>`).join('')}
            ${bom.piers.map(p => `<tr><td>Support pier, ${p.h}" high</td><td class="n">${p.n}</td><td class="n">—</td><td class="n">—</td></tr>`).join('')}
            ${bom.straddles.map(p => `<tr><td>Build: straddling support, ${p.w}" wide × ${p.h}" high (legs either side of the lower track)</td><td class="n">${p.n}</td><td class="n">—</td><td class="n">—</td></tr>`).join('')}
            </tbody></table>
          </div>
          <div>
            <h2>Track</h2>
            <table><tbody>
              <tr><td>Pieces</td><td class="n">${bom.rows.reduce((a, r) => a + r.need, 0)}</td></tr>
              <tr><td>Tracks</td><td class="n">${result.K} (${this.lanes()} lanes)</td></tr>
              <tr><td>Track length</td><td class="n">${fmt(result.length)}</td></tr>
              ${result.lanes.map((L, k) => `<tr><td>Lane ${k + 1}</td><td class="n">${fmt(L)}</td></tr>`).join('')}
              <tr><td>Crossings</td><td class="n">${result.pairs}</td></tr>
              <tr><td>Max grade allowed</td><td class="n">${this.state.settings.maxGrade}%</td></tr>
            </tbody></table>
            <h2>Checks</h2>
            ${issues.length ? `<ul>${issues.map(([, s]) => `<li>${esc(s)}</li>`).join('')}</ul>` : '<p>Closed loop, fits the table, no overlaps, enough pieces. ✓</p>'}
            <p class="meta">Numbers on the diagram give the build order; a crossover shows both passes (e.g. 3/11). Heights are in inches above the table.</p>
          </div>
        </div>`;
      const pv = $('printView');
      pv.innerHTML = html;
      pv.classList.add('open');
      $('pvClose').onclick = () => pv.classList.remove('open');
      $('pvPrint').onclick = () => { try { window.print(); } catch (e) { /* blocked */ } };
      pv.querySelector('img').src = cv.toDataURL('image/png');
    },

    // ---- Generator ----------------------------------------------------------

    runGenerator() {
      if (this.gen) { this.gen.cancel(); return; }
      const tt = $('gTerm').checked && this.terminalTarget();
      if (tt && tt.stale) { this.notify('The terminal edge you picked is no longer an edge of the table: pick it again.', 'bad'); return; }
      if ($('gTerm').checked && ['point', 'edge'].includes($('gTermAt').value) && !tt) { this.notify(`Pick the terminal ${$('gTermAt').value} on the table first.`, 'bad'); return; }
      const btn = $('gRun'), prog = $('gProgress'), out = $('gResults');
      out.innerHTML = '';
      btn.textContent = 'Stop';
      prog.textContent = 'Searching…';
      const inventory = clone(this.state.inventory), table = clone(this.state.table), lanes = this.lanes();
      const allowX = $('gCross').checked && this.lanes() === 2;
      const goal = $('gGoal').value;
      let minP = Math.max(0, parseInt($('gMin').value, 10) || 0), maxP = Math.max(2, parseInt($('gMax').value, 10) || 24);
      if (minP > maxP) { minP = maxP; $('gMin').value = minP; }
      const hasX = inventory.some(d => d.kind === 'crossover' && d.owned > 0);
      const gopts = {
        inventory, table,
        maxPieces: maxP,
        minPieces: minP,
        goal,
        lanes: this.lanes(),
        timeLimit: parseFloat($('gTime').value) || 8,
        requireTerminal: $('gTerm').checked,
        terminalAt: $('gTerm').checked ? this.terminalTarget() : null,
        allowCrossovers: allowX,
        maxBridges: this.clampBridges(),
        maxGrade: this.state.settings.maxGrade,
        clearance: this.state.settings.clearance,
        coverage: $('gCover').value,
      };
      this.gen = SlotGen.generate(gopts, {
        progress: p => {
          const bestTxt = !p.best ? '' : p.goal === 'count' ? ` · best ${p.best} pieces` : ` · best ${E.fmtFt(Math.round(p.best))}`;
          prog.textContent = `${p.growing ? 'Growing the best layouts' : 'Searching'}… ${p.found} layouts found${bestTxt} (${(p.elapsed / 1000).toFixed(1)} s)`;
        },
        done: r => {
          this.gen = null;
          btn.textContent = 'Find layouts';
          if (r.error) {
            prog.textContent = r.error;
            if (r.coverageShort) this.adviseCoverage(gopts, r.error);
            return;
          }
          const eights = r.results.filter(x => x.crossovers), bridged = r.results.filter(x => !x.crossovers && x.bridges);
          const loops = r.results.filter(x => !x.crossovers && !x.bridges);
          // Variety: keep figure-8s and bridged layouts visible by showing the longest of each kind.
          // Maximize: the generator already returns the near-best layouts, best first.
          let shown = r.results.slice(0, 40);
          const cv = r.coverage || { mode: 'off', targets: [], notes: [] }, covOn = cv.mode !== 'off' && cv.targets.length > 0;
          const met = x => (x.cover ? x.cover.met : 0);
          if (goal === 'any') {
            const e = eights.slice(0, 12), b = bridged.slice(0, 12);
            shown = e.concat(b, loops.slice(0, 40 - e.length - b.length)).sort((x, y) => (covOn ? met(y) - met(x) : 0) || y.length - x.length);
          }
          const what = goal === 'count' ? ` with the most pieces (best ${r.best}${lanes > 2 ? ' per track' : ''}, showing those within 2)`
            : goal === 'length' ? ` with the longest track (best ${E.fmtFt(Math.round(r.best))}, showing those within 5%)` : '';
          let msg = r.results.length
            ? `${loops.length} loop(s), ${eights.length} figure-8(s)${r.maxBridges ? ` and ${bridged.length} layout(s) with bridges` : ''} found${what}. ` +
              `Click one to load it (undo restores your layout).`
            : `No closed layouts found${minP ? ` with at least ${minP} pieces` : ''}. Try a lower minimum, a bigger table, a longer search, or unchecking the terminal requirement.` +
              (this.terminalTarget() && $('gTerm').checked ? ' A terminal close to a corner or another edge leaves little room: try a larger "within" distance or another spot.' : '');
          const noneWhole = covOn && cv.mode === 'require' && !r.results.length;
          if (noneWhole) msg = 'No layout in this search used the whole table.';
          if (goal !== 'any' && r.results.length) msg += ' Longer searches usually find bigger layouts.';
          if (covOn) {
            const full = r.results.filter(x => x.cover && !x.cover.missed.length).length;
            if (cv.mode === 'prefer' && r.results.length) msg += ` ${full} of them use the whole table (${cv.targets.length} target${cv.targets.length > 1 ? 's' : ''}); those are listed first.`;
            if (cv.mode === 'require' && r.results.length) msg += ` All of them use the whole table (${cv.targets.length} target${cv.targets.length > 1 ? 's' : ''}).`;
          }
          if (cv.notes.length) msg += ' Note: ' + cv.notes.join('; ') + '.';
          if (lanes > 2) msg += ` Planned for ${lanes / 2} parallel tracks; figure-8s are skipped with more than 2 lanes.`;
          if (goal === 'any' && allowX && hasX && eights.length < 3 && !noneWhole) {
            msg += ' Few figure-8s: with 9" crossovers, figure-8s usually need a 4.5" length offset that 3"/6"/9"/15" straights can\'t make. Try a longer search, more 1/8 curves, or a custom piece that matches your track.';
          }
          prog.textContent = msg;
          this.showResults(shown, inventory, table, lanes);
          if (noneWhole) this.adviseCoverage(gopts, msg);
        },
      });
    },

    // ---- Extending the current layout (docs/LAYOUT-EXTEND-DESIGN.md) -------------

    renderExtendHint() {
      const res = this.computed.result, n = this.state.layout.pieces.length, sel = this.state.selected;
      const ok = res.closed && n >= 4;
      // Gap filling: shown while the layout is open.
      const open = !res.closed && n >= 2;
      $('gFillRow').hidden = !open; $('gFillHint').hidden = !open;
      if (open) {
        const g = this.gapChain();
        $('gFill').disabled = $('gFillMore').disabled = !!g.error && !this.gen;
        $('gFillHint').textContent = g.error || `Fills the ${g.seam ? 'opening between the last piece and the first' : `gap after piece ${g.after}`} (${r1(g.dist)}") with spare pieces. More detail adds a full loop and at least one bridge, into unused table space: it needs room for the loop and its ramps, so it works best on a wider gap (5 or more pieces) next to open table.`;
      }
      $('gExtend').disabled = !ok && !this.gen;
      $('gExtHint').textContent = !ok ? 'Extending needs a closed loop in the editor.'
        : sel >= 0 ? `Breaks open around piece ${sel + 1} (selected).` : 'Breaks open next to unused table space; select a piece to choose the spot.';
    },
    // The one opening to fill (docs/GAP-FILL-DESIGN.md): the chain of pieces from
    // its far end round to its near end, and where that chain starts and its height.
    gapChain() {
      const L = this.state.layout, n = L.pieces.length, res = this.computed.result.base;
      const breaks = L.breaks || [], seamOpen = !res.seamJoined;
      if (n < 2) return { error: 'Add some track first.' };
      if (breaks.length + (seamOpen ? 1 : 0) > 1) return { error: `The layout has ${breaks.length + (seamOpen ? 1 : 0)} openings: the designer fills one at a time. Fill or close the others by hand first.` };
      if (!breaks.length) return { pieces: L.pieces, start: { ...L.start }, seam: true, dist: res.gap };
      const m = breaks[0].at, w = G.breakToWorld(L.start, breaks[0]), g = res.gaps[0];
      return { pieces: L.pieces.slice(m).concat(L.pieces.slice(0, m)), start: { x: w.x, y: w.y, h: w.h, z: w.z }, after: m, dist: g ? g.dist : 0 };
    },
    fillGap(kind) {
      if (this.gen) { this.gen.cancel(); return; }
      const g = this.gapChain(), prog = $('gProgress'), out = $('gResults');
      if (g.error) { prog.textContent = g.error; return; }
      const btn = $(kind === 'more' ? 'gFillMore' : 'gFill'), idle = btn.textContent;
      const inventory = clone(this.state.inventory), table = clone(this.state.table), lanes = this.lanes();
      out.innerHTML = '';
      btn.textContent = 'Stop';
      const what = kind === 'more' ? 'fills with a loop and a bridge' : 'ways to fill the gap';
      prog.textContent = `Looking for ${what}…`;
      const gopts = {
        inventory, table, lanes, goal: 'any', minPieces: 0,
        maxPieces: g.pieces.length + 32,
        timeLimit: parseFloat($('gTime').value) || 8,
        requireTerminal: false, terminalAt: null, allowCrossovers: false, maxBridges: 0,
        maxGrade: this.state.settings.maxGrade, clearance: this.state.settings.clearance,
        coverage: 'off',
        extend: { pieces: clone(g.pieces), start: g.start, fill: kind === 'more' ? 'more' : 'plain', bridges: $('gExtBridges').checked },
      };
      const done = r => {
        this.gen = null; btn.textContent = idle;
        if (r.error) { prog.textContent = r.error; this.renderExtendHint(); return; }
        const res = r.results;
        for (const x of res) x.fill = kind;
        if (!res.length) {
          const msg = kind === 'more' ? 'No fill with a full loop and a bridge fitted with your spare pieces. A loop and its ramps need room: try a wider gap (delete a few more pieces next to open table), a longer search, or Fill gap.'
            : 'Nothing fitted the gap with your spare pieces.';
          prog.textContent = msg;
          this.adviseCoverage(gopts, msg, kind);
          return;
        }
        const br = res.filter(x => x.bridges).length;
        prog.textContent = `${res.length} way(s) to fill the gap found${br && kind !== 'more' ? `, ${br} with a bridge` : ''}` +
          (kind === 'more' ? `, each with a full loop and a bridge${res[0].gain ? `; the best puts ${res[0].gain}" of track into unused table space` : ''}` : ', fewest new pieces first') +
          '. Click one to load it (undo restores your layout). Your track stays where it is, heights included.';
        this.showResults(res.slice(0, 40), inventory, table, lanes);
      };
      this.gen = SlotGen.generate(gopts, {
        progress: p => { prog.textContent = `Looking for ${what}… ${p.found} found (${(p.elapsed / 1000).toFixed(1)} s)`; },
        done,
      });
    },
    extendLayout() {
      if (this.gen) { this.gen.cancel(); return; }
      const btn = $('gExtend'), prog = $('gProgress'), out = $('gResults');
      const inventory = clone(this.state.inventory), table = clone(this.state.table), lanes = this.lanes();
      const layout = clone(this.state.layout), sel = this.state.selected;
      out.innerHTML = '';
      btn.textContent = 'Stop';
      prog.textContent = 'Looking for extensions…';
      const gopts = {
        inventory, table, lanes, goal: 'any', minPieces: 0,
        maxPieces: layout.pieces.length + 32,
        timeLimit: parseFloat($('gTime').value) || 8,
        requireTerminal: false, terminalAt: null, allowCrossovers: false, maxBridges: 0,
        maxGrade: this.state.settings.maxGrade, clearance: this.state.settings.clearance,
        coverage: 'off',
        extend: { pieces: layout.pieces, start: layout.start, at: sel, bridges: $('gExtBridges').checked },
      };
      const done = r => {
        this.gen = null; btn.textContent = 'Extend this layout';
        if (r.error) { prog.textContent = r.error; this.renderExtendHint(); return; }
        const res = r.results, br = res.filter(x => x.bridges).length;
        if (!res.length) {
          const msg = 'No extension fitted with your spare pieces.';
          prog.textContent = msg;
          this.adviseCoverage(gopts, msg, 'extend');
          return;
        }
        const best = res[0];
        prog.textContent = `${res.length} extension(s) found${br ? `, ${br} with a bridge` : ''}: up to ${E.fmtFt(Math.round(Math.max(...res.map(x => x.added))))} more track` +
          (r.extend && r.extend.space ? `, best reaching ${best.gain}" into unused table space` : '') + '. Click one to load it (undo restores your layout). Your track stays where it is, heights included.';
        // Keep bridged extensions in view: up to 12 of them among the 40 shown.
        const bridged = res.filter(x => x.bridges).slice(0, 12), flat = res.filter(x => !x.bridges);
        const shown = bridged.concat(flat.slice(0, 40 - bridged.length)).sort((x, y) => y.gain - x.gain || y.added - x.added);
        this.showResults(shown, inventory, table, lanes);
      };
      this.gen = SlotGen.generate(gopts, {
        progress: p => { prog.textContent = `Looking for extensions… ${p.found} found (${(p.elapsed / 1000).toFixed(1)} s)`; },
        done,
      });
    },

    // Require found nothing: search again with a higher piece limit, then with more
    // pieces, and say what it would take to use the whole table
    // (docs/TABLE-COVERAGE-DESIGN.md, parts advisor).
    adviseCoverage(gopts, before, kind) {
      const fillK = kind === 'fill' || kind === 'more', ext = kind === 'extend' || fillK;
      const btn = fillK ? $(kind === 'more' ? 'gFillMore' : 'gFill') : ext ? $('gExtend') : $('gRun'), prog = $('gProgress');
      const idle = fillK ? (kind === 'more' ? 'Fill with more detail' : 'Fill gap') : ext ? 'Extend this layout' : 'Find layouts';
      const owned = Object.fromEntries(gopts.inventory.map(d => [d.id, d.owned]));
      const totalOwned = gopts.inventory.reduce((a, d) => a + d.owned, 0);
      const K = gopts.lanes / 2, time = Math.max(4, gopts.timeLimit * 0.6);
      const plain = d => (d.kind === 'straight' && !d.terminal) || d.kind === 'curve';
      const stages = [];
      // 1. Your pieces, with a higher limit on how many a layout may use.
      if (!ext && gopts.maxPieces * K < totalOwned) stages.push({ label: 'a higher piece limit', inventory: gopts.inventory, maxPieces: Math.floor(totalOwned / K) });
      // 2. More of each straight and curve you have (three times, at least 4).
      stages.push({
        label: 'more pieces',
        inventory: gopts.inventory.map(d => (plain(d) ? { ...d, owned: Math.max(3 * d.owned, 4) } : { ...d })),
        maxPieces: ext ? gopts.maxPieces : Math.round(Math.max(gopts.maxPieces, totalOwned / K) * 1.75),
      });
      const names = Object.fromEntries(gopts.inventory.map(d => [d.id, d.name]));
      const run = k => {
        const st = stages[k];
        if (!st) {
          this.gen = null; btn.textContent = idle;
          prog.textContent = fillK ? `${before} Even with three times the straights and curves, nothing fitted the gap: try a longer search${kind === 'more' ? ', or Fill gap without the extra loop' : ', or allowing bridges'}.`
            : ext ? `${before} Even with three times the straights and curves, nothing fitted: try another spot (select a piece), a longer search, or allowing bridges.`
            : `${before} Even with three times the straights and curves, no layout in this search used the whole table. ` +
            'Try a longer search, or check the table: a section track can barely get into, or anchors far apart, can make it impossible.';
          return;
        }
        btn.textContent = 'Stop';
        prog.textContent = `${before} Checking what it would take (${st.label})…`;
        let stopped = false;
        const h = SlotGen.generate({ ...gopts, inventory: st.inventory, maxPieces: st.maxPieces, minPieces: 0, timeLimit: time }, {
          progress: p => { prog.textContent = `${before} Checking what it would take (${st.label})… ${p.found} found (${(p.elapsed / 1000).toFixed(1)} s)`; },
          done: r => {
            const full = (r.results || []).filter(x => ext || (x.cover && !x.cover.missed.length));
            if (!full.length && stopped) { this.gen = null; btn.textContent = idle; prog.textContent = `${before} Stopped.`; return; }
            if (!full.length) { run(k + 1); return; }
            const byId = Object.fromEntries(st.inventory.map(d => [d.id, d]));
            for (const x of full) {
              const used = G.computeAll({ start: x.start, pieces: x.pieces }, byId, gopts.lanes).used;
              x.buy = Object.entries(used).map(([id, u]) => [id, u - (owned[id] || 0)]).filter(([, n]) => n > 0);
              x.buyN = x.buy.reduce((a, [, n]) => a + n, 0);
            }
            if (ext && kind !== 'fill') {
              // Worthwhile extensions only (at least half as long as the longest), then fewest to buy.
              const top = Math.max(...full.map(x => x.added));
              full.splice(0, full.length, ...full.filter(x => x.added >= top / 2));
            }
            full.sort((a, b) => a.buyN - b.buyN || (kind === 'fill' ? a.newPieces - b.newPieces : ext ? b.gain - a.gain || b.added - a.added : (a.count - a.crossovers) - (b.count - b.crossovers)));
            const bestX = full[0], need = bestX.count - (bestX.crossovers || 0);
            const limit = !ext && need > gopts.maxPieces ? ` set Max pieces to at least ${need}${K > 1 ? ' (per track)' : ''}` : '';
            let adv;
            if (!bestX.buyN) adv = `Your pieces can do it:${limit}.`;
            else adv = `To ${fillK ? 'fill the gap' : ext ? 'extend it' : 'use the whole table'}, add ${bestX.buy.map(([id, n]) => `${n}× ${names[id] || id}`).join(', ')}${limit ? ', and' + limit : ''}.`;
            this.gen = null; btn.textContent = idle;
            prog.textContent = `${before} ${adv} Layouts that would work are shown below, fewest extra pieces first` +
              (bestX.buyN ? '; loading one lists what to buy in the status panel.' : '.');
            if (!ext && need > gopts.maxPieces) {
              const set = document.createElement('button');
              set.textContent = `Set Max pieces to ${need}`; set.className = 'link-btn';
              set.onclick = () => { $('gMax').value = need; $('gMax').dispatchEvent(new Event('change')); set.remove(); };
              prog.append(' ', set);
            }
            $('gResults').innerHTML = '';
            if (fillK) for (const x of full) x.fill = kind;
            this.showResults(full.slice(0, 24), st.inventory, gopts.table, gopts.lanes);
          },
        });
        this.gen = { cancel() { stopped = true; h.cancel(); } };
      };
      run(0);
    },

    showResults(results, inventory, table, lanes) {
      const out = $('gResults');
      const byId = Object.fromEntries(inventory.map(d => [d.id, d]));
      for (const r of results) {
        const placed = G.computeAll({ start: r.start, pieces: r.pieces }, byId, lanes).placed;
        const div = document.createElement('div');
        div.className = 'result';
        const cv = document.createElement('canvas');
        const tb = T.bounds(table);
        cv.width = 260; cv.height = Math.max(60, Math.min(260, Math.round(260 * tb.h / tb.w)));
        E.drawThumb(cv, placed, table);
        div.appendChild(cv);
        const meta = document.createElement('div');
        meta.className = 'meta';
        meta.innerHTML = `${r.count - (r.crossovers || 0)} pieces${lanes > 2 ? ` × ${lanes / 2} tracks` : ''} · ${E.fmtFt(Math.round(r.length))}` +
          (r.crossovers ? ' · <span class="tag">figure-8</span>' : '') +
          (r.bridges ? ` · <span class="tag">${r.bridges > 1 ? r.bridges + ' bridges' : 'bridge'}</span>` : '') +
          (r.fill ? ` · <span class="tag full">${r.newPieces} new piece${r.newPieces === 1 ? '' : 's'}</span>${r.gain ? ` · ${r.gain}" new space` : ''}`
            : r.added !== undefined ? ` · <span class="tag full">+${E.fmtFt(Math.max(0, Math.round(r.added)))}</span>${r.gain ? ` · ${r.gain}" new space` : ''}` : '') +
          (r.buy ? (r.buyN ? ` · <span class="tag miss" title="${esc('Buy ' + r.buy.map(([id, n]) => `${n}× ${byId[id] ? byId[id].name : id}`).join(', '))}">needs ${r.buyN} more</span>` : ' · <span class="tag full">your pieces</span>') : '') +
          (r.cover && r.cover.total && !r.buy ? (r.cover.missed.length ? ` · <span class="tag miss" title="${esc('Misses ' + r.cover.missed.join(', '))}">misses ${r.cover.missed.length}</span>`
            : ' · <span class="tag full">whole table</span>') : '');
        div.appendChild(meta);
        div.title = 'Load this layout';
        div.addEventListener('click', () => this.loadPieces(r.pieces, r.start));
        out.appendChild(div);
      }
    },

    // ---- Wiring -------------------------------------------------------------

    bindUI() {
      this.syncInputs();
      const st = this.state.settings;
      const preset = $('tablePreset');
      for (const [k, v] of Object.entries(T.PRESETS)) {
        const o = document.createElement('option'); o.value = k; o.textContent = v.label; preset.appendChild(o);
      }
      preset.addEventListener('change', () => { this.applyPreset(preset.value); preset.value = ''; });
      $('editTable').onclick = () => this.setView(this.tableEdit ? '2d' : 'table');
      this.buildPalette();
      $('addPart').onclick = () => this.addPart();
      const updSettings = () => {
        const s = this.state.settings;
        s.maxGrade = Math.min(100, Math.max(1, parseFloat($('maxGrade').value) || st.maxGrade));
        s.clearance = Math.max(0.5, parseFloat($('clearance').value) || st.clearance);
        this.syncInputs();
        this.commit();
      };
      $('maxGrade').addEventListener('change', updSettings);
      $('lanes').addEventListener('change', () => {
        this.state.settings.lanes = +$('lanes').value;
        this.syncInputs();
        this.commit();
      });
      $('clearance').addEventListener('change', updSettings);

      $('undo').onclick = () => this.undo();
      $('redo').onclick = () => this.redo();
      $('rotL').onclick = () => this.rotate(45);
      $('rotR').onclick = () => this.rotate(-45);
      $('centerBtn').onclick = () => this.centerOnTable();
      $('fit').onclick = () => this.editor.fit();
      $('flatten').onclick = () => this.flatten();
      $('print').onclick = () => this.print();
      $('clear').onclick = () => {
        if (!this.state.layout.pieces.length) return;
        this.pushHistory();
        this.state.layout.pieces = [];
        this.state.selected = -1;
        this.commit();
      };

      $('saveBtn').onclick = () => this.saveNamed();
      $('saveName').addEventListener('keydown', e => { if (e.key === 'Enter') this.saveNamed(); });
      $('saveName').addEventListener('change', e => { this.state.name = e.target.value.trim(); this.save(); });
      $('exportBtn').onclick = () => this.exportFile();
      $('importBtn').onclick = () => $('importFile').click();
      $('importFile').addEventListener('change', e => {
        const f = e.target.files[0];
        if (f) this.importFile(f);
        e.target.value = '';
      });

      const kindSel = $('cKind');
      const updKind = () => document.querySelectorAll('.c-straight, .c-curve, .c-crossover').forEach(el => {
        el.style.display = el.classList.contains('c-' + kindSel.value) ? '' : 'none';
      });
      kindSel.addEventListener('change', updKind); updKind();
      $('cAdd').onclick = () => {
        const kind = kindSel.value, owned = Math.max(0, parseInt($('cOwned').value, 10) || 0);
        let d;
        if (kind === 'straight') {
          const length = parseFloat($('cLength').value);
          if (!(length > 0)) return;
          d = { kind, length, name: `Straight ${length}"` };
        } else if (kind === 'crossover') {
          const length = parseFloat($('cLength').value), crossAngle = parseFloat($('cCross').value);
          if (!(length > 0) || !(crossAngle > 0 && crossAngle <= 90)) return;
          d = { kind, length, crossAngle, name: `Crossover ${crossAngle}° ${length}"` };
        } else {
          const radius = parseFloat($('cRadius').value), angle = parseFloat($('cAngle').value);
          if (!(radius > G.TRACK.width / 2) || !(angle > 0 && angle <= 180)) return;
          d = { kind, radius, angle, name: `${radius}" radius ${angle}° curve` };
        }
        d.id = 'custom-' + Date.now().toString(36);
        d.owned = owned;
        this.state.inventory.push(d);
        this.colorize();
        this.renderInventory();
        this.commit();
      };
      $('resetInv').onclick = () => {
        const inUse = new Set(this.state.layout.pieces.map(p => p.defId));
        const defaults = clone(C.DEFAULT_PIECES);
        const keep = this.state.inventory.filter(d => inUse.has(d.id) && !defaults.some(x => x.id === d.id));
        this.state.inventory = defaults.concat(keep);
        this.colorize();
        this.renderInventory();
        this.commit();
      };

      $('gExtend').onclick = () => this.extendLayout();
      $('gFill').onclick = () => this.fillGap('fill');
      $('gFillMore').onclick = () => this.fillGap('more');
      $('gRun').onclick = () => this.runGenerator();
      this.bindView3d();
      const hints = {
        any: 'A wide mix of layouts, longest first.',
        count: 'Uses as many of your pieces as it can; smaller layouts are skipped as bigger ones turn up.',
        length: 'Uses as much track length as it can; shorter layouts are skipped as longer ones turn up.',
      };
      // Remember the generator options between visits.
      const gIds = ['gGoal', 'gTime', 'gMin', 'gMax', 'gTerm', 'gCross', 'gBridges', 'gTermAt', 'gTermWithin', 'gTermPoint', 'gTermEdge', 'gCover', 'gExtBridges'];
      try {
        const g = JSON.parse(localStorage.getItem('slotcar-designer-gen') || '{}');
        for (const id of gIds) if (id in g) { if ($(id).type === 'checkbox') $(id).checked = g[id]; else $(id).value = g[id]; }
      } catch (e) { /* ignore */ }
      const saveGen = () => {
        $('gGoalHint').textContent = hints[$('gGoal').value];
        try { localStorage.setItem('slotcar-designer-gen', JSON.stringify(Object.fromEntries(gIds.map(id => [id, $(id).type === 'checkbox' ? $(id).checked : $(id).value])))); } catch (e) { /* ignore */ }
      };
      gIds.forEach(id => $(id).addEventListener('change', saveGen));
      $('gBridges').addEventListener('change', () => { this.clampBridges(); saveGen(); });
      this.saveGen = saveGen;
      for (const id of ['gTerm', 'gTermAt', 'gTermWithin']) $(id).addEventListener('change', () => this.syncTermUI());
      $('gTermPick').onclick = () => {
        if (this.tableEdit || this.is3d) this.setView('2d');
        this.pickingTerm = this.pickingTerm ? false : $('gTermAt').value; this.hoverEdge = null; this.syncTermUI();
      };
      this.syncTermUI();
      this.clampBridges();
      $('gGoalHint').textContent = hints[$('gGoal').value];

      window.addEventListener('keydown', e => {
        const tag = (e.target.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
        const n = this.state.layout.pieces.length, sel = this.state.selected;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.shiftKey ? this.redo() : this.undo(); e.preventDefault(); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { this.redo(); e.preventDefault(); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') { this.print(); e.preventDefault(); }
        else if (e.key === 'Escape' && $('printView').classList.contains('open')) $('printView').classList.remove('open');
        else if (this.is3d) return;
        else if (this.tableEdit) {
          // Table view keys.
          if (this.editor.tool.onKey(e)) { e.preventDefault(); return; }
          const sel = this.selParts, k = e.key, step = this.tableSnap() * (e.shiftKey ? 6 : 1);
          const nudge = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[k];
          const ak = this.selAnchor;
          if (ak >= 0 && (k === 'Delete' || k === 'Backspace')) this.removeAnchor(ak);
          else if (ak >= 0 && nudge) this.nudgeAnchor(ak, ...nudge);
          else if (ak >= 0 && (e.ctrlKey || e.metaKey) && k.toLowerCase() === 'd') this.duplicateAnchor(ak);
          else if (ak >= 0 && k === 'Escape') this.selectAnchor(-1);
          else if (k === 'Delete' || k === 'Backspace') this.removeParts(sel);
          else if (nudge && sel.length) this.nudgeParts(sel, ...nudge);
          else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'd') this.duplicateParts(sel);
          else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'a') this.setPartSelection(this.state.table.parts.map((_, i) => i));
          else if (k === 'Escape') { if (sel.length) this.setPartSelection([]); else this.setView('2d'); }
          else return;
          e.preventDefault();
        }
        else if (e.key === 'Delete' || e.key === 'Backspace') { this.removeSelected(); e.preventDefault(); }
        else if (e.key === 'f' || e.key === 'F') this.flipSelected();
        else if (e.key === 'Escape') this.select(-1);
        else if (e.key === 'ArrowLeft' && n) { this.select(sel <= 0 ? n - 1 : sel - 1); e.preventDefault(); }
        else if (e.key === 'ArrowRight' && n) { this.select(sel < 0 || sel >= n - 1 ? 0 : sel + 1); e.preventDefault(); }
        else if ((e.key === 'PageUp' || e.key === 'PageDown') && sel >= 0) {
          const z = this.state.layout.pieces[sel].z || 0;
          this.setHeight(sel, z + (e.key === 'PageUp' ? 0.25 : -0.25));
          e.preventDefault();
        }
      });
    },
  };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  window.slotApp = app;
  app.init();
})();
