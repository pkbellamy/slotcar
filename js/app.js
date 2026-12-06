/* Application state, side panels and wiring. */
(function () {
  'use strict';
  const G = window.SlotGeom, C = window.SlotCatalog, E = window.SlotEditor, T = window.SlotTable;
  const STORE = 'slotcar-designer-v1';
  const SAVES = 'slotcar-designer-saves';
  const $ = id => document.getElementById(id);
  const clone = o => JSON.parse(JSON.stringify(o));
  const r2 = v => Math.round(v * 100) / 100;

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
    tableEdit: false, selPart: -1,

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
      if (this.selPart >= this.state.table.parts.length) this.selPart = -1;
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

    select(i, track) {
      const n = this.state.layout.pieces.length;
      this.state.selected = i >= 0 && i < n ? i : -1;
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

    addPiece(defId, dir) {
      if (this.tableEdit) this.setTableEdit(false);
      this.pushHistory();
      const pieces = this.state.layout.pieces;
      const at = this.state.selected >= 0 ? this.state.selected + 1 : pieces.length;
      // A new piece continues at the height of the joint it attaches to.
      const prev = pieces[at - 1];
      const item = { defId, dir };
      if (prev && prev.z) item.z = prev.z;
      pieces.splice(at, 0, item);
      this.state.selected = at;
      this.commit();
    },
    removeSelected() {
      const i = this.state.selected;
      if (i < 0) return;
      this.pushHistory();
      this.state.layout.pieces.splice(i, 1);
      this.state.selected = i - 1;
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
      const startJoint = i > 0 ? i - 1 : (closed ? n - 1 : -1);
      raise(i, H);
      if (startJoint >= 0) raise(startJoint, H);
      // Walk backwards from the start joint.
      let j = startJoint, dist = 0;
      while (j >= 0) {
        dist += len(j);                     // piece j lies between joints j-1 and j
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
      this.commit();
    },

    flatten() {
      if (!this.state.layout.pieces.some(p => p.z)) return;
      this.pushHistory();
      this.state.layout.pieces.forEach(p => delete p.z);
      this.commit();
    },

    // ---- Placement ----------------------------------------------------------

    setStart(start, live) {
      this.state.layout.start = start;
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

    setTableEdit(on) {
      this.tableEdit = on;
      if (on) this.state.selected = -1;
      else this.selPart = -1;
      $('editTable').classList.toggle('on', on);
      $('editTable').textContent = on ? 'Done editing' : 'Edit on canvas';
      this.renderTableParts();
      this.refresh();
    },
    selectPart(i) {
      this.selPart = i;
      this.renderTableParts();
      this.editor.draw();
    },
    movePart(i, x, y) {
      const p = this.state.table.parts[i];
      if (!p) return;
      p.x = x; p.y = y;
      this.refresh();
    },
    // Keep the table's lower-left corner at the origin (moving the track with it),
    // then save and redraw.
    commitTable(fit) {
      const t = this.state.table, b = T.bounds(t);
      if (b.minX || b.minY) {
        for (const p of t.parts) { p.x = r2(p.x - b.minX); p.y = r2(p.y - b.minY); }
        const s = this.state.layout.start;
        this.state.layout.start = { ...s, x: s.x - b.minX, y: s.y - b.minY };
      }
      this.renderTableParts();
      this.commit();
      if (fit) this.editor.fit();
    },
    setPart(i, key, v) {
      const p = this.state.table.parts[i];
      if (!p || !isFinite(v)) return;
      if ((key === 'w' || key === 'h') && v < 3) v = 3;
      if (p[key] === v) return;
      this.pushHistory();
      p[key] = r2(v);
      this.commitTable(false);
    },
    addPart() {
      const b = T.bounds(this.state.table);
      this.pushHistory();
      this.state.table.parts.push(T.rect(b.maxX, b.minY, 24, Math.min(24, b.h || 24)));
      this.selPart = this.state.table.parts.length - 1;
      this.commitTable(true);
    },
    removePart(i) {
      if (this.state.table.parts.length < 2) return;
      this.pushHistory();
      this.state.table.parts.splice(i, 1);
      this.selPart = -1;
      this.commitTable(true);
    },
    applyPreset(key) {
      if (!T.PRESETS[key]) return;
      this.pushHistory();
      this.state.table = T.fromPreset(key);
      this.selPart = -1;
      this.commitTable(true);
      if (this.computed.result.placed.length) this.centerOnTable(false);
    },
    renderTableParts() {
      const box = $('tableParts'), t = this.state.table;
      box.innerHTML = '';
      t.parts.forEach((p, i) => {
        if (p.type !== 'rect') return;
        const row = document.createElement('div');
        row.className = 'part' + (i === this.selPart ? ' sel' : '');
        row.innerHTML = `<span class="no" title="Select">#${i + 1}</span>
          <input type="number" step="0.5" min="3" data-k="w" title="Width (in)"><span class="x">×</span>
          <input type="number" step="0.5" min="3" data-k="h" title="Depth (in)"><span class="x">at</span>
          <input type="number" step="0.5" data-k="x" title="X position (in)"><span class="x">,</span>
          <input type="number" step="0.5" data-k="y" title="Y position (in)">
          ${t.parts.length > 1 ? '<button class="del" title="Remove section">✕</button>' : ''}`;
        row.querySelectorAll('input').forEach(inp => {
          inp.value = p[inp.dataset.k];
          inp.addEventListener('change', () => this.setPart(i, inp.dataset.k, parseFloat(inp.value)));
          inp.addEventListener('focus', () => { if (this.selPart !== i) { this.selPart = i; this.editor.draw(); box.querySelectorAll('.part').forEach((r, k) => r.classList.toggle('sel', k === i)); } });
        });
        row.querySelector('.no').onclick = () => this.selectPart(i);
        const del = row.querySelector('.del');
        if (del) del.onclick = () => this.removePart(i);
        box.appendChild(row);
      });
      const loose = T.disconnected(t);
      const ft = $('tableFt');
      ft.textContent = loose.length
        ? `Section ${loose.map(p => '#' + (t.parts.indexOf(p) + 1)).join(', ')} doesn't touch the rest of the table.`
        : `${T.describe(t)} · width × depth at x, y (inches)`;
      ft.classList.toggle('bad', loose.length > 0);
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
      return clone({ app: 'slotcar-track-designer', version: 1, name, table, settings, inventory, layout });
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
      if (missing) this.notify(`${missing} piece(s) refer to track types not in the inventory and were skipped.`, 'bad');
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
      $('view2d').onclick = () => this.setView3d(false);
      $('view3d').onclick = () => this.setView3d(true);
      $('v3dOrbit').onclick = () => { this.view3d.setMode('orbit'); this.syncView3dUI(); };
      $('v3dRide').onclick = () => { this.view3d.setMode('ride'); this.syncView3dUI(); };
      $('v3dReset').onclick = () => { this.view3d.resetView(); this.syncView3dUI(); };
      $('v3dPlay').onclick = () => { this.view3d.ride.playing = !this.view3d.ride.playing; this.syncView3dUI(); };
      $('v3dLane').onchange = e => { this.view3d.ride.lane = +e.target.value; this.view3d.buildRidePath(); this.view3d.dirty = true; };
      $('v3dSpeed').oninput = e => { this.view3d.ride.speed = +e.target.value; this.syncView3dUI(); };
    },
    setView3d(on) {
      if (on && !this.view3d) this.view3d = new SlotView3D.View3D($('canvasWrap'), this);
      if (on && !this.view3d.show(true)) { this.notify('The 3D view needs WebGL, which this browser has turned off.', 'bad'); return; }
      if (!on && this.view3d) this.view3d.show(false);
      this.is3d = on;
      $('canvas').style.display = on ? 'none' : '';
      $('v3dBar').hidden = !on; $('hint3d').hidden = !on; $('hint2d').hidden = on;
      $('view2d').classList.toggle('on', !on); $('view3d').classList.toggle('on', on);
      if (on) this.syncView3dUI(); else this.editor.resize(true);
    },
    syncView3dUI() {
      const v = this.view3d;
      if (!v || !this.is3d) return;
      const ride = v.mode === 'ride', canRide = !!v.ride.path;
      $('v3dOrbit').classList.toggle('on', !ride); $('v3dRide').classList.toggle('on', ride);
      $('v3dRide').disabled = !canRide;
      $('v3dRide').title = canRide ? 'Ride along a lane at car height' : 'Add some track to ride along';
      $('v3dRideCtl').style.display = ride ? '' : 'none';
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
      return at === 'any' ? null : { mode: 'edge', side: at, within };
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
      $('gTermPickRow').style.display = on && at === 'point' ? '' : 'none';
      if (at !== 'point') this.pickingTerm = false;
      const t = this.terminalTarget();
      $('gTermPick').textContent = this.pickingTerm ? 'Click the table… (cancel)' : t && t.mode === 'point' ? 'Pick again' : 'Pick point on table';
      $('gTermPick').classList.toggle('primary', !!this.pickingTerm);
      $('gTermPointTxt').textContent = t && t.mode === 'point' ? `at ${t.point.x}", ${t.point.y}"` : 'no point picked yet';
      if (this.editor) { this.editor.canvas.style.cursor = this.pickingTerm ? 'crosshair' : ''; this.editor.draw(); }
    },
    // What to show on the table: the chosen edge band or point circle (finder option).
    terminalOverlay() {
      if (!$('gTerm') || !$('gTerm').checked) return null;
      const t = this.terminalTarget();
      if (!t) return null;
      return t.mode === 'point' ? t : { ...t, edges: T.edges(T.normalize(this.state.table), t.side) };
    },

    // Bridges allowed in the layout finder: at most one per table section.
    clampBridges() {
      const n = Math.max(1, T.normalize(this.state.table).parts.filter(p => p.op !== 'cut').length);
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
      const short = this.state.inventory.some(d => (this.computed.used[d.id] || 0) > d.owned) ||
        Object.keys(result.virtualDefs || {}).some(id => this.computed.used[id]);
      stat('Inventory', short ? 'Short' : (n ? 'Enough ✓' : '—'), short ? 'bad' : 'ok');
      const bb = analysis.bbox;
      if (bb) stat('Footprint', `${(bb.maxX - bb.minX).toFixed(1)}" × ${(bb.maxY - bb.minY).toFixed(1)}"`);
      const notes = this.issues().filter(([, t]) => !t.startsWith('Track is open'));
      for (const [cls, t] of notes) rows.push(`<p class="hint ${cls}">${esc(t)}</p>`);
      $('status').innerHTML = rows.join('');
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
        <p class="hint">New pieces are inserted after this one.${this.computed.result.K > 1 ? ` Repeated on all ${this.computed.result.K} tracks.` : ''}</p>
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
      this.gen = SlotGen.generate({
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
      }, {
        progress: p => {
          const bestTxt = !p.best ? '' : p.goal === 'count' ? ` · best ${p.best} pieces` : ` · best ${E.fmtFt(Math.round(p.best))}`;
          prog.textContent = `${p.growing ? 'Growing the best layouts' : 'Searching'}… ${p.found} layouts found${bestTxt} (${(p.elapsed / 1000).toFixed(1)} s)`;
        },
        done: r => {
          this.gen = null;
          btn.textContent = 'Find layouts';
          if (r.error) { prog.textContent = r.error; return; }
          const eights = r.results.filter(x => x.crossovers), bridged = r.results.filter(x => !x.crossovers && x.bridges);
          const loops = r.results.filter(x => !x.crossovers && !x.bridges);
          // Variety: keep figure-8s and bridged layouts visible by showing the longest of each kind.
          // Maximize: the generator already returns the near-best layouts, best first.
          let shown = r.results.slice(0, 40);
          if (goal === 'any') {
            const e = eights.slice(0, 12), b = bridged.slice(0, 12);
            shown = e.concat(b, loops.slice(0, 40 - e.length - b.length)).sort((x, y) => y.length - x.length);
          }
          const what = goal === 'count' ? ` with the most pieces (best ${r.best}${lanes > 2 ? ' per track' : ''}, showing those within 2)`
            : goal === 'length' ? ` with the longest track (best ${E.fmtFt(Math.round(r.best))}, showing those within 5%)` : '';
          let msg = r.results.length
            ? `${loops.length} loop(s), ${eights.length} figure-8(s)${r.maxBridges ? ` and ${bridged.length} layout(s) with bridges` : ''} found${what}. ` +
              `Click one to load it (undo restores your layout).`
            : `No closed layouts found${minP ? ` with at least ${minP} pieces` : ''}. Try a lower minimum, a bigger table, a longer search, or unchecking the terminal requirement.` +
              (this.terminalTarget() && $('gTerm').checked ? ' A terminal close to a corner or another edge leaves little room: try a larger "within" distance or another spot.' : '');
          if (goal !== 'any' && r.results.length) msg += ' Longer searches usually find bigger layouts.';
          if (lanes > 2) msg += ` Planned for ${lanes / 2} parallel tracks; figure-8s are skipped with more than 2 lanes.`;
          if (goal === 'any' && allowX && hasX && eights.length < 3) {
            msg += ' Few figure-8s: with 9" crossovers, figure-8s usually need a 4.5" length offset that 3"/6"/9"/15" straights can\'t make. Try a longer search, more 1/8 curves, or a custom piece that matches your track.';
          }
          prog.textContent = msg;
          this.showResults(shown, inventory, table, lanes);
        },
      });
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
          (r.bridges ? ` · <span class="tag">${r.bridges > 1 ? r.bridges + ' bridges' : 'bridge'}</span>` : '');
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
      $('editTable').onclick = () => this.setTableEdit(!this.tableEdit);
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

      $('gRun').onclick = () => this.runGenerator();
      this.bindView3d();
      const hints = {
        any: 'A wide mix of layouts, longest first.',
        count: 'Uses as many of your pieces as it can; smaller layouts are skipped as bigger ones turn up.',
        length: 'Uses as much track length as it can; shorter layouts are skipped as longer ones turn up.',
      };
      // Remember the generator options between visits.
      const gIds = ['gGoal', 'gTime', 'gMin', 'gMax', 'gTerm', 'gCross', 'gBridges', 'gTermAt', 'gTermWithin', 'gTermPoint'];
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
      $('gTermPick').onclick = () => { this.pickingTerm = !this.pickingTerm; this.syncTermUI(); };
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
        else if (e.key === 'Delete' || e.key === 'Backspace') {
          if (this.tableEdit) { if (this.selPart >= 0) this.removePart(this.selPart); } else this.removeSelected();
          e.preventDefault();
        }
        else if (e.key === 'f' || e.key === 'F') this.flipSelected();
        else if (e.key === 'Escape') {
          if ($('printView').classList.contains('open')) $('printView').classList.remove('open');
          else if (this.tableEdit) this.setTableEdit(false);
          else this.select(-1);
        }
        else if (this.tableEdit) return; // track editing keys are off while editing the table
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
