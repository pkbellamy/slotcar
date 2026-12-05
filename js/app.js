/* Application state, side panels and wiring. */
(function () {
  'use strict';
  const G = window.SlotGeom, C = window.SlotCatalog, E = window.SlotEditor;
  const STORE = 'slotcar-designer-v1';
  const $ = id => document.getElementById(id);
  const clone = o => JSON.parse(JSON.stringify(o));

  function defaultState() {
    const table = { w: 72, h: 36 };
    return {
      table,
      inventory: clone(C.DEFAULT_PIECES),
      layout: { start: { x: table.w / 2 - 12, y: 8, h: 0 }, pieces: [] },
      selected: -1,
    };
  }

  const app = {
    state: null, computed: null, history: [], future: [], editor: null,

    init() {
      this.state = this.load() || defaultState();
      this.colorize();
      this.recompute();
      this.editor = new E.Editor($('canvas'), this);
      this.bindUI();
      this.renderInventory();
      this.refresh();
    },

    load() {
      try {
        const s = JSON.parse(localStorage.getItem(STORE));
        if (s && s.table && Array.isArray(s.inventory) && s.layout) return { ...s, selected: -1 };
      } catch (e) { /* ignore */ }
      return null;
    },
    save() {
      try {
        const { table, inventory, layout } = this.state;
        localStorage.setItem(STORE, JSON.stringify({ table, inventory, layout }));
      } catch (e) { /* storage unavailable */ }
    },

    colorize() {
      this.state.inventory.forEach((d, i) => { if (!d.color) d.color = C.COLORS[i % C.COLORS.length]; });
    },
    defsById() { return Object.fromEntries(this.state.inventory.map(d => [d.id, d])); },

    recompute() {
      const result = G.computeLayout(this.state.layout, this.defsById());
      const analysis = G.analyze(result, this.state.table);
      const used = {};
      for (const p of this.state.layout.pieces) used[p.defId] = (used[p.defId] || 0) + 1;
      this.computed = { result, analysis, used };
    },

    // Redraw everything after a state change.
    refresh() {
      this.recompute();
      this.updateUsed();
      this.renderStatus();
      this.renderSelection();
      this.editor.draw();
      $('undo').disabled = !this.history.length;
      $('redo').disabled = !this.future.length;
    },
    commit() { this.save(); this.refresh(); },

    pushHistory() {
      this.history.push(clone(this.state.layout));
      if (this.history.length > 200) this.history.shift();
      this.future = [];
    },
    undo() {
      if (!this.history.length) return;
      this.future.push(clone(this.state.layout));
      this.state.layout = this.history.pop();
      this.state.selected = -1;
      this.commit();
    },
    redo() {
      if (!this.future.length) return;
      this.history.push(clone(this.state.layout));
      this.state.layout = this.future.pop();
      this.state.selected = -1;
      this.commit();
    },

    select(i) {
      const n = this.state.layout.pieces.length;
      this.state.selected = i >= 0 && i < n ? i : -1;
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
      this.pushHistory();
      const pieces = this.state.layout.pieces;
      const at = this.state.selected >= 0 ? this.state.selected + 1 : pieces.length;
      pieces.splice(at, 0, { defId, dir });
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
      const t = this.state.table, s = this.state.layout.start;
      const q = v => Math.round(v * 4) / 4;
      this.setStart({ x: q(s.x + t.w / 2 - c.x), y: q(s.y + t.h / 2 - c.y), h: s.h });
    },
    loadPieces(pieces) {
      this.pushHistory();
      this.state.layout = { start: { x: 0, y: 0, h: 0 }, pieces: clone(pieces) };
      this.state.selected = -1;
      this.recompute();
      this.centerOnTable(false);
    },

    // ---- Panels -------------------------------------------------------------

    renderInventory() {
      const box = $('inventory');
      box.innerHTML = '';
      for (const d of this.state.inventory) {
        const row = document.createElement('div');
        row.className = 'inv';
        row.dataset.id = d.id;
        const addBtns = d.kind === 'straight'
          ? `<button data-add="1" title="Add">+</button>`
          : `<button data-add="1" title="Add, turning left">↺</button><button data-add="-1" title="Add, turning right">↻</button>`;
        row.innerHTML = `
          <div class="sw" style="background:${d.color}"></div>
          <div><div class="nm"></div>${d.kind === 'curve' ? `<div class="spec">${C.describe(d)}</div>` : ''}</div>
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
          if (this.computed.used[d.id]) return;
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
        const del = row.querySelector('.del');
        del.disabled = u > 0;
        del.title = u > 0 ? 'In use in the layout' : 'Remove piece type';
      }
    },

    renderStatus() {
      const { result, analysis, used } = this.computed;
      const n = result.placed.length;
      const rows = [];
      const stat = (k, v, cls) => rows.push(`<div class="stat"><span>${k}</span><span class="${cls || ''}">${v}</span></div>`);
      stat('Pieces', n);
      stat('Track length', n ? `${E.fmtFt(Math.round(result.length))} (${result.length.toFixed(1)}")` : '—');
      if (!n) stat('Loop', '—');
      else if (result.closed) stat('Loop', 'Closed ✓', 'ok');
      else stat('Loop', `Open: gap ${result.gap.toFixed(1)}", ${Math.abs(result.headingErr).toFixed(0)}° off`, 'warn');
      stat('Table fit', analysis.off.size ? `${analysis.off.size} piece(s) off table` : (n ? 'Fits ✓' : '—'), analysis.off.size ? 'bad' : 'ok');
      stat('Overlaps', analysis.overlap.size ? `${analysis.overlap.size} pieces overlap` : (n ? 'None ✓' : '—'), analysis.overlap.size ? 'bad' : 'ok');
      const short = this.state.inventory.filter(d => (used[d.id] || 0) > d.owned)
        .map(d => `${(used[d.id] || 0) - d.owned}× ${d.name}`);
      stat('Inventory', short.length ? 'Short' : (n ? 'Enough ✓' : '—'), short.length ? 'bad' : 'ok');
      if (short.length) rows.push(`<p class="hint">Need more: ${short.map(esc).join(', ')}</p>`);
      const bb = analysis.bbox;
      if (bb) stat('Footprint', `${(bb.maxX - bb.minX).toFixed(1)}" × ${(bb.maxY - bb.minY).toFixed(1)}"`);
      $('status').innerHTML = rows.join('');
    },

    renderSelection() {
      const i = this.state.selected, box = $('selection');
      const p = this.state.layout.pieces[i];
      if (!p) {
        box.innerHTML = '<p class="hint">No piece selected: new pieces are added at the open end of the track.</p>';
        return;
      }
      const d = this.defsById()[p.defId];
      box.innerHTML = `<div><b>#${i + 1}</b> <span class="sel-name"></span>
          ${d.kind === 'curve' ? `<span class="hint">(${p.dir > 0 ? 'left' : 'right'})</span>` : ''}</div>
        <p class="hint">New pieces are inserted after this one.</p>
        <div class="btns">
          ${d.kind === 'curve' ? '<button id="selFlip">Flip (F)</button>' : ''}
          <button id="selDel" class="danger">Remove (Del)</button>
          <button id="selNone">Deselect (Esc)</button>
        </div>`;
      box.querySelector('.sel-name').textContent = d.name;
      if ($('selFlip')) $('selFlip').onclick = () => this.flipSelected();
      $('selDel').onclick = () => this.removeSelected();
      $('selNone').onclick = () => this.select(-1);
    },

    // ---- Generator ----------------------------------------------------------

    runGenerator() {
      if (this.gen) { this.gen.cancel(); return; }
      const btn = $('gRun'), prog = $('gProgress'), out = $('gResults');
      out.innerHTML = '';
      btn.textContent = 'Stop';
      prog.textContent = 'Searching…';
      const inventory = clone(this.state.inventory), table = { ...this.state.table };
      this.gen = SlotGen.generate({
        inventory, table,
        maxPieces: parseInt($('gMax').value, 10) || 24,
        timeLimit: parseFloat($('gTime').value) || 8,
        requireTerminal: $('gTerm').checked,
      }, {
        progress: p => { prog.textContent = `Searching… ${p.found} layouts found (${(p.elapsed / 1000).toFixed(1)} s)`; },
        done: r => {
          this.gen = null;
          btn.textContent = 'Find layouts';
          if (r.error) { prog.textContent = r.error; return; }
          const shown = r.results.slice(0, 40);
          prog.textContent = r.results.length
            ? `${r.results.length} distinct layouts found${r.exhausted ? ' (all possibilities searched)' : ''}. ` +
              `Showing ${shown.length}, longest first. Click one to load it (undo restores your layout).`
            : 'No closed layouts found. Try more pieces, a bigger table, a longer search, or unchecking the terminal requirement.';
          this.showResults(shown, inventory, table);
        },
      });
    },

    showResults(results, inventory, table) {
      const out = $('gResults');
      const byId = Object.fromEntries(inventory.map(d => [d.id, d]));
      for (const r of results) {
        const res = G.computeLayout({ start: { x: 0, y: 0, h: 0 }, pieces: r.pieces }, byId);
        const an = G.analyze(res, { w: 1e6, h: 1e6 });
        const bb = an.bbox, sh = { x: table.w / 2 - (bb.minX + bb.maxX) / 2, y: table.h / 2 - (bb.minY + bb.maxY) / 2 };
        const placed = G.computeLayout({ start: { x: sh.x, y: sh.y, h: 0 }, pieces: r.pieces }, byId).placed;
        const div = document.createElement('div');
        div.className = 'result';
        const cv = document.createElement('canvas');
        cv.width = 260; cv.height = Math.max(60, Math.round(260 * table.h / table.w));
        E.drawThumb(cv, placed, table);
        div.appendChild(cv);
        const meta = document.createElement('div');
        meta.className = 'meta';
        meta.textContent = `${r.count} pieces · ${E.fmtFt(Math.round(r.length))}`;
        div.appendChild(meta);
        div.title = 'Load this layout';
        div.addEventListener('click', () => this.loadPieces(r.pieces));
        out.appendChild(div);
      }
    },

    // ---- Wiring -------------------------------------------------------------

    bindUI() {
      const t = this.state.table;
      $('tableW').value = t.w; $('tableH').value = t.h;
      const updTable = () => {
        t.w = Math.max(12, parseFloat($('tableW').value) || t.w);
        t.h = Math.max(12, parseFloat($('tableH').value) || t.h);
        $('tableFt').textContent = `${E.fmtFt(t.w)} × ${E.fmtFt(t.h)}`;
        this.commit();
        this.editor.fit();
      };
      $('tableFt').textContent = `${E.fmtFt(t.w)} × ${E.fmtFt(t.h)}`;
      $('tableW').addEventListener('change', updTable);
      $('tableH').addEventListener('change', updTable);

      $('undo').onclick = () => this.undo();
      $('redo').onclick = () => this.redo();
      $('rotL').onclick = () => this.rotate(45);
      $('rotR').onclick = () => this.rotate(-45);
      $('centerBtn').onclick = () => this.centerOnTable();
      $('fit').onclick = () => this.editor.fit();
      $('clear').onclick = () => {
        if (!this.state.layout.pieces.length) return;
        this.pushHistory();
        this.state.layout.pieces = [];
        this.state.selected = -1;
        this.commit();
      };

      const kindSel = $('cKind');
      const updKind = () => document.querySelectorAll('.c-straight, .c-curve').forEach(el => {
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

      window.addEventListener('keydown', e => {
        const tag = (e.target.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
        const n = this.state.layout.pieces.length, sel = this.state.selected;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.shiftKey ? this.redo() : this.undo(); e.preventDefault(); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { this.redo(); e.preventDefault(); }
        else if (e.key === 'Delete' || e.key === 'Backspace') { this.removeSelected(); e.preventDefault(); }
        else if (e.key === 'f' || e.key === 'F') this.flipSelected();
        else if (e.key === 'Escape') this.select(-1);
        else if (e.key === 'ArrowLeft' && n) { this.select(sel <= 0 ? n - 1 : sel - 1); e.preventDefault(); }
        else if (e.key === 'ArrowRight' && n) { this.select(sel < 0 || sel >= n - 1 ? 0 : sel + 1); e.preventDefault(); }
      });
    },
  };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  window.slotApp = app;
  app.init();
})();
