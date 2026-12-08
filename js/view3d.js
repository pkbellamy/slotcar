/* 3D view of the layout (view only), drawn with Three.js.
 * World units are inches with z up, matching the plan: x right, y up the table,
 * z height above the table top. Two ways to look around:
 *  - orbit: drag to rotate around a target, right-drag (or Shift-drag) to pan,
 *    scroll to zoom;
 *  - ride: the camera travels along a chosen lane at car height.
 * The scene is rebuilt from the app's computed layout whenever it changes. */
(function (root) {
  'use strict';
  const G = root.SlotGeom, T = root.SlotTable;
  const DEG = Math.PI / 180;
  const BASE_T = 0.3;      // track thickness
  const TABLE_T = 1.5;     // table top thickness
  const EYE = 1.1;         // ride camera height above the track surface
  const LOOK_AHEAD = 6;    // ride camera looks this far ahead along the lane

  class View3D {
    constructor(wrap, app) {
      this.wrap = wrap; this.app = app;
      this.active = false; this.mode = 'orbit';
      this.orbit = null; this.ride = { lane: 0, playing: true, speed: 40, s: 0, path: null };
      this.dirty = true; this.last = 0;
      this.showAnchors = true;
      try { const v = JSON.parse(localStorage.getItem('slotcar-designer-3d') || '{}'); if (v.anchors === false) this.showAnchors = false; } catch (e) { /* ignore */ }
    }

    setShowAnchors(on) {
      this.showAnchors = !!on;
      try { localStorage.setItem('slotcar-designer-3d', JSON.stringify({ anchors: this.showAnchors })); } catch (e) { /* ignore */ }
      if (this.anchorGroup) this.anchorGroup.visible = this.showAnchors;
      this.dirty = true;
    }

    // Create the renderer on first use. Returns false if WebGL is unavailable.
    init() {
      if (this.renderer) return true;
      const THREE = root.THREE;
      if (!THREE) return false;
      let r;
      try { r = new THREE.WebGLRenderer({ antialias: true }); } catch (e) { return false; }
      if (!r.getContext()) return false;
      r.setPixelRatio(Math.min(2, root.devicePixelRatio || 1));
      r.shadowMap.enabled = true;
      r.shadowMap.type = THREE.PCFSoftShadowMap;
      r.domElement.id = 'canvas3d';
      r.domElement.style.display = 'none';
      this.wrap.appendChild(r.domElement);
      this.renderer = r;

      const scene = this.scene = new THREE.Scene();
      scene.background = new THREE.Color('#15171a');
      this.camera = new THREE.PerspectiveCamera(45, 1, 0.5, 5000);
      this.camera.up.set(0, 0, 1);

      scene.add(new THREE.HemisphereLight('#e4ecf3', '#2a2d31', 1.4));
      const sun = this.sun = new THREE.DirectionalLight('#fff6e8', 1.8);
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.bias = -0.0005;
      sun.shadow.normalBias = 0.02;
      scene.add(sun, sun.target);

      this.group = new THREE.Group();
      scene.add(this.group);

      this.bindControls(r.domElement);
      new ResizeObserver(() => this.resize()).observe(this.wrap);
      return true;
    }

    show(on) {
      if (on && !this.init()) return false;
      this.active = on;
      if (!this.renderer) return true;
      this.renderer.domElement.style.display = on ? '' : 'none';
      if (on) {
        this.rebuild();
        this.resize();
        if (!this.orbit) this.resetView();
        this.loop();
      }
      return true;
    }

    resize() {
      if (!this.renderer || !this.active) return;
      const w = this.wrap.clientWidth, h = this.wrap.clientHeight;
      if (!w || !h) return;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.dirty = true;
    }

    // ---- Scene ---------------------------------------------------------------

    rebuild() {
      if (!this.renderer || !this.active) return;
      const THREE = root.THREE;
      for (const o of this.group.children.slice()) {
        this.group.remove(o);
        o.traverse(m => {
          if (m.geometry) m.geometry.dispose();
          if (m.material) { if (m.material.map) m.material.map.dispose(); m.material.dispose(); }
        });
      }
      const app = this.app, table = T.normalize(app.state.table), comp = app.computed;
      const tb = T.bounds(table);
      this.tb = tb;

      // Table: the outline (sections merged, cut-outs as holes) extruded downward,
      // with a light 12" grid on top.
      const felt = new THREE.MeshStandardMaterial({ color: '#3d6b48', roughness: 0.95 });
      const gridPts = [];
      for (const poly of T.outline(table)) {
        const shape = new THREE.Shape(poly[0].map(([x, y]) => new THREE.Vector2(x, y)));
        for (const hole of poly.slice(1)) shape.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
        const geo = new THREE.ExtrudeGeometry(shape, { depth: TABLE_T, bevelEnabled: false, curveSegments: 1 });
        const m = new THREE.Mesh(geo, felt);
        m.position.z = -TABLE_T;
        m.receiveShadow = true;
        this.group.add(m);
      }
      // Grid lines, kept to the parts that are on the table.
      const line = (x0, y0, x1, y1) => {
        const L = Math.hypot(x1 - x0, y1 - y0), n = Math.max(1, Math.ceil(L / 0.5));
        let from = null;
        for (let i = 0; i <= n; i++) {
          const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * i) / n, on = T.contains(table, x, y);
          if (on && !from) from = [x, y];
          if ((!on || i === n) && from) {
            const px = on ? x : x0 + ((x1 - x0) * (i - 1)) / n, py = on ? y : y0 + ((y1 - y0) * (i - 1)) / n;
            if (px !== from[0] || py !== from[1]) gridPts.push(from[0], from[1], 0.01, px, py, 0.01);
            from = null;
          }
        }
      };
      for (let x = Math.ceil(tb.minX / 12) * 12; x <= tb.maxX; x += 12) line(x, tb.minY, x, tb.maxY);
      for (let y = Math.ceil(tb.minY / 12) * 12; y <= tb.maxY; y += 12) line(tb.minX, y, tb.maxX, y);
      if (gridPts.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(gridPts, 3));
        this.group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#4f8059', transparent: true, opacity: 0.55 })));
      }
      // Floor, for a sense of height.
      const span = Math.max(tb.w, tb.h, 24);
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(span * 6, span * 6), new THREE.MeshStandardMaterial({ color: '#202327', roughness: 1 }));
      floor.position.set((tb.minX + tb.maxX) / 2, (tb.minY + tb.maxY) / 2, -30);
      this.group.add(floor);

      this.group.add(this.trackMesh(comp.result.placed, comp.analysis));

      // Support piers under raised joints.
      const pierMat = new THREE.MeshStandardMaterial({ color: '#9aa4ae', roughness: 0.7 });
      const woodMat = new THREE.MeshStandardMaterial({ color: '#c9ae7c', roughness: 0.8 });
      const add = (geo, mat, x, y, z, rz) => {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(x, y, z); m.rotation.z = rz;
        m.castShadow = true; m.receiveShadow = true;
        this.group.add(m);
      };
      const S = G.SUPPORT;
      for (const pr of comp.analysis.piers) {
        if (pr.kind === 'straddle') {
          // Crossbeam just under the upper track, a leg at each end down to the table.
          const zb = pr.z - S.beamT / 2;
          add(new THREE.BoxGeometry(pr.span, 1, S.beamT), woodMat, (pr.legs[0].x + pr.legs[1].x) / 2, (pr.legs[0].y + pr.legs[1].y) / 2, zb, pr.beamH * DEG);
          for (const l of pr.legs) add(new THREE.BoxGeometry(S.legSize, S.legSize, pr.z - S.beamT), woodMat, l.x, l.y, (pr.z - S.beamT) / 2, pr.beamH * DEG);
        } else {
          add(new THREE.BoxGeometry(1, pr.len || G.TRACK.width + 1.2, pr.z), pierMat, pr.x, pr.y, pr.z / 2, (pr.h + (pr.rot || 0)) * DEG);
        }
      }
      // Table anchors: markings on the felt, a prop and a label for each.
      this.anchorGroup = this.anchorsMesh(table, comp.result);
      this.anchorGroup.visible = this.showAnchors;
      this.group.add(this.anchorGroup);

      // Raised track that can't be supported: a red ball under it.
      const warnMat = new THREE.MeshStandardMaterial({ color: '#ff4d4d', emissive: '#7a1010' });
      for (const u of comp.analysis.unsupportedAt || []) add(new THREE.SphereGeometry(0.9, 16, 12), warnMat, u.x, u.y, Math.max(0.9, u.z - 0.9), 0);

      // Light from the front-left, sized to the table.
      const cx = (tb.minX + tb.maxX) / 2, cy = (tb.minY + tb.maxY) / 2, R = Math.hypot(tb.w, tb.h) / 2 + 12;
      this.sun.position.set(cx - R * 0.6, cy - R * 0.8, R * 1.6);
      this.sun.target.position.set(cx, cy, 0);
      const sc = this.sun.shadow.camera;
      sc.left = -R; sc.right = R; sc.top = R; sc.bottom = -R; sc.near = 1; sc.far = R * 4;
      sc.updateProjectionMatrix();

      this.buildRidePath();
      this.app.syncView3dUI && this.app.syncView3dUI();
      this.dirty = true;
    }

    // All track as one mesh with vertex colors: base (top, sides, bottom), edge
    // stripes in the piece's color, rails and slots. Problem pieces are tinted as in 2D.
    trackMesh(placed, an) {
      const THREE = root.THREE;
      const pos = [], nor = [], col = [];
      const c = new THREE.Color();
      const rgb = hex => { c.setStyle(hex); return [c.r, c.g, c.b]; };
      const quad = (a, b, d, e, n1, n2, n3, n4, k) => {
        // a-b-e-d (two triangles: a b d, b e d)
        for (const [v, n] of [[a, n1], [b, n2], [d, n3], [b, n2], [e, n4], [d, n3]]) {
          pos.push(v[0], v[1], v[2]); nor.push(n[0], n[1], n[2]); col.push(k[0], k[1], k[2]);
        }
      };
      const half = G.TRACK.width / 2, lane = G.TRACK.laneSpacing / 2;
      const UP = [0, 0, 1], DOWN = [0, 0, -1];
      const railC = rgb('#c4c9d1'), slotC = rgb('#0b0c0e');

      for (const p of placed) {
        const d = p.def, curve = G.isCurve(d);
        const n = curve ? Math.max(2, Math.ceil(d.angle / 3)) : 1;
        const zAt = t => p.z0 + (p.z1 - p.z0) * t;
        const hAt = t => (p.pose.h + (curve ? p.dir * d.angle * t : 0)) * DEG;
        const at = (t, o, z) => { const q = G.pointAt(p.pose, d, p.dir, t, o); return [q.x, q.y, z]; };
        // Raise one pass of a crossover a hair so its stripes don't flicker against the other's.
        const lift = p.partner >= 0 && p.partner < p.uid ? 0.003 : 0;

        let band = (p.z0 > 0.01 || p.z1 > 0.01) ? '#5f646c' : '#55595f';
        if (an) {
          if (an.off.has(p.index) || an.overlap.has(p.index)) band = '#9a3a3a';
          else if (an.missing && an.missing.has(p.index) && (d.virtual || d.radius <= G.TRACK.width / 2)) band = '#9a3a72';
          else if (an.steep.has(p.index) || an.unlevel.has(p.index)) band = '#a06c22';
          else if (an.unpaired.has(p.index)) band = '#75608f';
        }
        const baseC = rgb(band), edgeC = rgb(d.color || '#888888');

        // A strip on top between offsets o1 and o2, `dz` above the surface.
        const strip = (o1, o2, dz, k) => {
          for (let i = 0; i < n; i++) {
            const t0 = i / n, t1 = (i + 1) / n, z0 = zAt(t0) + BASE_T + dz + lift, z1 = zAt(t1) + BASE_T + dz + lift;
            quad(at(t0, o1, z0), at(t0, o2, z0), at(t1, o1, z1), at(t1, o2, z1), UP, UP, UP, UP, k);
          }
        };
        strip(-half, half, 0, baseC);
        // Bottom face and side walls.
        for (let i = 0; i < n; i++) {
          const t0 = i / n, t1 = (i + 1) / n, z0 = zAt(t0) + lift, z1 = zAt(t1) + lift;
          quad(at(t0, half, z0), at(t0, -half, z0), at(t1, half, z1), at(t1, -half, z1), DOWN, DOWN, DOWN, DOWN, baseC);
          for (const s of [1, -1]) {
            const n0 = [-Math.sin(hAt(t0)) * s, Math.cos(hAt(t0)) * s, 0], n1 = [-Math.sin(hAt(t1)) * s, Math.cos(hAt(t1)) * s, 0];
            quad(at(t0, s * half, z0), at(t0, s * half, z0 + BASE_T), at(t1, s * half, z1), at(t1, s * half, z1 + BASE_T), n0, n0, n1, n1, baseC);
          }
        }
        strip(half - 0.3, half, 0.004, edgeC);
        strip(-half, -half + 0.3, 0.004, edgeC);
        for (const o of [lane, -lane]) {
          strip(o + 0.16, o + 0.3, 0.006, railC);
          strip(o - 0.3, o - 0.16, 0.006, railC);
          strip(o - 0.07, o + 0.07, 0.008, slotC);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.05, side: THREE.DoubleSide }));
      m.castShadow = true; m.receiveShadow = true;
      return m;
    }

    // ---- Anchors -------------------------------------------------------------------

    // Each anchor as in the 2D view: a translucent disc and a ring in its kind's color
    // (dashed for Touch, hatched for Avoid), plus a prop: a flag for Touch, a hill for
    // Encircle, a post for Avoid. Anchors the layout misses get an orange dashed ring.
    // Labels (A1, A2, ...) float above and are drawn over everything.
    anchorsMesh(table, res) {
      const THREE = root.THREE, E = root.SlotEditor;
      const grp = new THREE.Group();
      const anchors = table.anchors || [];
      if (!anchors.length) return grp;
      const COL = (E && E.ANCHOR_COLOR) || { touch: '#5cb8ff', encircle: '#c792ff', avoid: '#ff6b6b' };
      const use = this.app.tableUse && this.app.tableUse();
      const missed = new Set(use && use.meas ? use.meas.missed.filter(x => x.anchor !== undefined).map(x => x.anchor) : []);
      const Z = 0.03;
      // Track centre-line points, to keep a flag pole off the track.
      const pts = [];
      for (const p of res.placed || []) {
        const n = Math.max(1, Math.ceil(G.pieceLength(p.def) / 1));
        for (let i = 0; i <= n; i++) { const q = G.pointAt(p.pose, p.def, p.dir, i / n, 0); pts.push([q.x, q.y]); }
      }
      const clear = (x, y) => { let d = Infinity; for (const [px, py] of pts) d = Math.min(d, Math.hypot(px - x, py - y)); return d; };
      // res.placed holds every track's pieces, so one track's half-width plus a margin.
      const half = G.TRACK.width / 2 + 1;
      const lines = (arr, color, opacity) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
        return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity }));
      };
      const circle = (x, y, r, dash, gap) => {   // segments of a circle; dash/gap in inches (0: solid)
        const arr = [], n = Math.max(24, Math.ceil(2 * Math.PI * r / 0.5));
        for (let i = 0; i < n; i++) {
          const a0 = (i / n) * 2 * Math.PI, a1 = ((i + 1) / n) * 2 * Math.PI, s = r * (a0 + a1) / 2;
          if (dash && (s % (dash + gap)) > dash) continue;
          arr.push(x + r * Math.cos(a0), y + r * Math.sin(a0), Z, x + r * Math.cos(a1), y + r * Math.sin(a1), Z);
        }
        return arr;
      };
      const solid = (geo, color, x, y, z) => {
        const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.8 }));
        m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true;
        grp.add(m); return m;
      };

      // Markings are clipped to the table, as in 2D: shapes through the outline
      // (when the clipping library is there), line pieces by their midpoints.
      const pc = root.polygonClipping, tableOut = T.outline(table);
      const onTable = (x, y) => T.contains(table, x, y);
      const ringPts = (x, y, r, n) => Array.from({ length: n }, (_, i) => [x + r * Math.cos((i / n) * 2 * Math.PI), y + r * Math.sin((i / n) * 2 * Math.PI)]);
      // A flat shape (multipolygon of [x, y] rings) at height z.
      const flat = (mp, mat, z) => {
        for (const poly of mp) {
          if (!poly.length || poly[0].length < 3) continue;
          const shape = new THREE.Shape(poly[0].map(([x, y]) => new THREE.Vector2(x, y)));
          for (const h of poly.slice(1)) shape.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
          const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat);
          m.position.z = z; grp.add(m);
        }
      };
      const clipShape = mp => {
        if (!pc) return mp;
        try { return pc.intersection(mp, tableOut); } catch (e) { return mp; }
      };
      // Line segments (flat array x0 y0 z0 x1 y1 z1 ...) cut into pieces of at most
      // half an inch, keeping those whose midpoint is on the table.
      const clipLines = arr => {
        const out = [];
        for (let i = 0; i < arr.length; i += 6) {
          const [x0, y0, z0, x1, y1, z1] = arr.slice(i, i + 6);
          const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.5));
          for (let k = 0; k < n; k++) {
            const t0 = k / n, t1 = (k + 1) / n;
            const ax = x0 + (x1 - x0) * t0, ay = y0 + (y1 - y0) * t0, bx = x0 + (x1 - x0) * t1, by = y0 + (y1 - y0) * t1;
            if (onTable((ax + bx) / 2, (ay + by) / 2)) out.push(ax, ay, z0, bx, by, z1);
          }
        }
        return out;
      };
      const addLines = (arr, color, opacity) => { const c = clipLines(arr); if (c.length) grp.add(lines(c, color, opacity)); };
      // The largest radius up to R around (x, y) that stays on the table.
      const tableRoom = (x, y, R) => {
        if (!onTable(x, y)) return 0;
        for (let rr = R; rr > 0.4; rr *= 0.9) if (ringPts(x, y, rr, 24).every(([px, py]) => onTable(px, py))) return rr;
        return 0;
      };

      anchors.forEach((a, k) => {
        const col = COL[a.kind] || '#cccccc', r = a.r;
        // Disc, and a solid ring for Encircle and Avoid (Touch gets a dashed one).
        flat(clipShape([[ringPts(a.x, a.y, r, 48)]]), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide }), Z - 0.01);
        if (a.kind === 'touch') addLines(circle(a.x, a.y, r, 2, 1.2), col, 1);
        else {
          const band = [[ringPts(a.x, a.y, r + 0.25, 64), ringPts(a.x, a.y, Math.max(0.1, r - 0.25), 64).reverse()]];
          flat(clipShape(band), new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide }), Z);
        }
        if (a.kind === 'avoid') {
          // Diagonal hatching clipped to the circle.
          const arr = [], step = Math.max(1.5, r / 6), u = Math.SQRT1_2;
          for (let d = -r + step / 2; d < r; d += step) {
            const c = Math.sqrt(r * r - d * d);   // half-chord of the line at distance d
            const mx = a.x - d * u, my = a.y + d * u;   // foot of the perpendicular
            arr.push(mx - c * u, my - c * u, Z, mx + c * u, my + c * u, Z);
          }
          addLines(arr, col, 0.7);
        }
        if (missed.has(k)) addLines(circle(a.x, a.y, r + 1.5, 1.5, 1), '#ffb347', 1);

        // Prop. A hill or post shrinks or is left out where track runs through the
        // circle (a layout that breaks the anchor) or the table ends, so it never
        // pokes through the track or hangs in the air.
        let top = 1;
        const room = Math.min(clear(a.x, a.y) - half, tableRoom(a.x, a.y, r));
        if (a.kind === 'encircle' && Math.min(r * 0.85, room) >= 1.5) {
          // A rounded hill inside the circle.
          const R = Math.min(r * 0.85, room), H = Math.min(R * 0.8, 10);
          const prof = [];
          for (let i = 0; i <= 12; i++) { const t = i / 12; prof.push(new THREE.Vector2(R * Math.sin(t * Math.PI / 2), H * Math.cos(t * Math.PI / 2))); }
          const hill = solid(new THREE.LatheGeometry(prof.reverse(), 32), '#7d6a9c', a.x, a.y, 0);
          hill.rotation.x = Math.PI / 2;
          top = H;
        } else if (a.kind === 'avoid' && room >= Math.min(1, Math.max(0.4, r * 0.15))) {
          // A striped post.
          const pr = Math.min(1, Math.max(0.4, r * 0.15)), H = 7;
          for (let i = 0; i < 4; i++) {
            const m = solid(new THREE.CylinderGeometry(pr, pr, H / 4, 16), i % 2 ? '#f2f2f2' : col, a.x, a.y, (i + 0.5) * H / 4);
            m.rotation.x = Math.PI / 2;
          }
          top = H;
        } else if (a.kind === 'touch') {
          // A flag on a pole: at the centre if the pole and its cloth are clear of the
          // track there, else the clearest point on the ring; the 3" cloth points the
          // clearest way. Pole and cloth stay on the table.
          const FLAG = 3, score = (x, y, th) => {
            const cx = x + FLAG * Math.cos(th), cy = y + FLAG * Math.sin(th);
            if (!onTable(x, y) || !onTable(cx, cy)) return -Infinity;
            return Math.min(clear(x, y), clear(x + FLAG / 2 * Math.cos(th), y + FLAG / 2 * Math.sin(th)), clear(cx, cy));
          };
          const spots = [[a.x, a.y], ...ringPts(a.x, a.y, r, 24)];
          let best = null;
          for (const [x, y] of spots) {
            for (let d = 0; d < 8; d++) {
              const th = (d / 8) * 2 * Math.PI, sc = score(x, y, th);
              if (!best || sc > best.sc) best = { x, y, th, sc };
            }
            if (x === a.x && y === a.y && best.sc >= half) break;   // the centre will do
          }
          if (best && best.sc > -Infinity) {
            const H = 8, { x: fx, y: fy, th } = best;
            const pole = solid(new THREE.CylinderGeometry(0.15, 0.15, H, 8), '#d8dde3', fx, fy, H / 2);
            pole.rotation.x = Math.PI / 2;
            const holder = new THREE.Group();
            holder.position.set(fx, fy, 0); holder.rotation.z = th;
            const flag = new THREE.Mesh(new THREE.PlaneGeometry(FLAG, 2), new THREE.MeshStandardMaterial({ color: col, side: THREE.DoubleSide, roughness: 0.7 }));
            flag.position.set(FLAG / 2, 0, H - 1); flag.rotation.x = Math.PI / 2;
            flag.castShadow = true;
            holder.add(flag); grp.add(holder);
            a = Object.assign({}, a, { x: fx, y: fy });
            top = H;
          }
        }

        // Label.
        const label = `A${k + 1}`, cv = document.createElement('canvas');
        cv.width = 128; cv.height = 64;
        const cx = cv.getContext('2d');
        cx.font = '600 40px system-ui, sans-serif'; cx.textAlign = 'center'; cx.textBaseline = 'middle';
        cx.lineWidth = 8; cx.strokeStyle = 'rgba(0,0,0,0.75)'; cx.strokeText(label, 64, 34);
        cx.fillStyle = missed.has(k) ? '#ffb347' : col; cx.fillText(label, 64, 34);
        const tex = new THREE.CanvasTexture(cv);
        tex.colorSpace = THREE.SRGBColorSpace;   // canvas pixels are sRGB, like the ring colors
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
        // A fixed size on screen, drawn over everything.
        sp.scale.set(0.064, 0.032, 1); sp.position.set(a.x, a.y, top + 2.5); sp.renderOrder = 10;
        grp.add(sp);
      });
      return grp;
    }

    // ---- Ride along a lane -----------------------------------------------------

    // Lanes are numbered from the inside out, as in the status panel.
    laneCount() { const r = this.app.computed.result; return (r.K || 1) * 2; }

    buildRidePath() {
      const res = this.app.computed.result;
      const lanes = this.laneCount();
      if (this.ride.lane >= lanes) this.ride.lane = 0;
      const k = Math.floor(this.ride.lane / 2), first = this.ride.lane % 2 === 0;
      const track = res.tracks ? res.tracks[k] : res;
      const side = res.side || -1;
      // Inner lane of each track is on the inside of the loop.
      const o = (side < 0 ? 1 : -1) * (first ? 1 : -1) * (G.TRACK.laneSpacing / 2);
      const pts = [];
      // The camera jumps across a gap (docs/GAP-FILL-DESIGN.md).
      const gapAt = new Set((track && track.gaps || []).map(g => g.at));
      for (const p of (track ? track.placed : [])) {
        const n = Math.max(1, Math.ceil(G.pieceLength(p.def) / 0.5)), jump = gapAt.has(p.index);
        for (let i = pts.length && !jump ? 1 : 0; i <= n; i++) {
          const t = i / n, q = G.pointAt(p.pose, p.def, p.dir, t, o);
          pts.push({ x: q.x, y: q.y, z: p.z0 + (p.z1 - p.z0) * t + BASE_T, jump: jump && i === 0 });
        }
      }
      if (pts.length < 2) { this.ride.path = null; return; }
      const s = [0];
      for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + (pts[i].jump ? 0 : Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z)));
      this.ride.path = { pts, s, len: s[s.length - 1], closed: !!res.closed };
      this.ride.s = Math.min(this.ride.s, this.ride.path.len);
    }

    pathAt(s) {
      const P = this.ride.path, L = P.len;
      s = ((s % L) + L) % L;
      let lo = 0, hi = P.s.length - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (P.s[m] <= s) lo = m; else hi = m; }
      const a = P.pts[lo], b = P.pts[hi], f = (s - P.s[lo]) / ((P.s[hi] - P.s[lo]) || 1);
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f };
    }

    setMode(mode) {
      this.mode = mode === 'ride' && this.ride.path ? 'ride' : 'orbit';
      this.camera.fov = this.mode === 'ride' ? 70 : 45;
      this.camera.near = this.mode === 'ride' ? 0.05 : 0.5;
      this.camera.updateProjectionMatrix();
      if (this.mode === 'orbit') this.applyOrbit();
      this.dirty = true;
    }

    // ---- Orbit camera -----------------------------------------------------------

    resetView() {
      const tb = this.tb || { minX: 0, minY: 0, maxX: 72, maxY: 36, w: 72, h: 36 };
      this.orbit = {
        tx: (tb.minX + tb.maxX) / 2, ty: (tb.minY + tb.maxY) / 2, tz: 0,
        az: -90, el: 40, dist: Math.max(tb.w, tb.h * 1.6, 30) * 1.15,
      };
      if (this.mode !== 'orbit') this.setMode('orbit');
      this.applyOrbit();
    }

    applyOrbit() {
      const o = this.orbit, ce = Math.cos(o.el * DEG);
      this.camera.position.set(o.tx + o.dist * ce * Math.cos(o.az * DEG), o.ty + o.dist * ce * Math.sin(o.az * DEG), o.tz + o.dist * Math.sin(o.el * DEG));
      this.camera.lookAt(o.tx, o.ty, o.tz);
      this.dirty = true;
    }

    bindControls(el) {
      const ptrs = new Map();
      let drag = null;
      el.addEventListener('contextmenu', e => e.preventDefault());
      el.addEventListener('pointerdown', e => {
        el.setPointerCapture(e.pointerId);
        ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
        drag = { pan: e.button === 2 || e.button === 1 || e.shiftKey, pinch: ptrs.size >= 2 ? this.pinchState(ptrs) : null };
      });
      el.addEventListener('pointermove', e => {
        const prev = ptrs.get(e.pointerId);
        if (!prev || !drag) return;
        const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
        prev.x = e.clientX; prev.y = e.clientY;
        if (this.mode === 'ride') { // look around while riding
          this.ride.yaw = (this.ride.yaw || 0) - dx * 0.3;
          this.ride.pitch = Math.max(-60, Math.min(60, (this.ride.pitch || 0) - dy * 0.3));
          this.dirty = true;
          return;
        }
        const o = this.orbit;
        if (ptrs.size >= 2 && drag.pinch) {
          const now = this.pinchState(ptrs);
          o.dist = Math.max(4, Math.min(3000, o.dist * drag.pinch.d / Math.max(1, now.d)));
          this.panBy(now.x - drag.pinch.x, now.y - drag.pinch.y);
          drag.pinch = now;
        } else if (drag.pan) this.panBy(dx, dy);
        else {
          o.az -= dx * 0.4;
          o.el = Math.max(2, Math.min(89, o.el + dy * 0.3));
        }
        this.applyOrbit();
      });
      const up = e => {
        ptrs.delete(e.pointerId);
        drag = ptrs.size ? { pan: false, pinch: ptrs.size >= 2 ? this.pinchState(ptrs) : null } : null;
      };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('wheel', e => {
        e.preventDefault();
        if (this.mode === 'ride') { this.ride.speed = Math.max(5, Math.min(150, this.ride.speed * Math.exp(-e.deltaY * 0.001))); this.app.syncView3dUI(); return; }
        this.orbit.dist = Math.max(4, Math.min(3000, this.orbit.dist * Math.exp(e.deltaY * 0.0012)));
        this.applyOrbit();
      }, { passive: false });
      el.addEventListener('dblclick', () => { if (this.mode === 'ride') { this.ride.yaw = 0; this.ride.pitch = 0; this.dirty = true; } });
    }

    pinchState(ptrs) {
      const [a, b] = [...ptrs.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
    }

    // Move the orbit target across the table plane, following the mouse.
    panBy(dx, dy) {
      const o = this.orbit, k = o.dist * 0.0016;
      const ax = o.az * DEG;
      // Camera right (in the table plane) and forward (away from the camera).
      const rx = -Math.sin(ax), ry = Math.cos(ax), fx = -Math.cos(ax), fy = -Math.sin(ax);
      o.tx += (-dx * rx + dy * fx) * k;
      o.ty += (-dx * ry + dy * fy) * k;
      const tb = this.tb;
      if (tb) {
        o.tx = Math.max(tb.minX - tb.w, Math.min(tb.maxX + tb.w, o.tx));
        o.ty = Math.max(tb.minY - tb.h, Math.min(tb.maxY + tb.h, o.ty));
      }
    }

    // ---- Frame loop --------------------------------------------------------------

    loop() {
      if (this.looping) return;
      this.looping = true;
      const frame = now => {
        if (!this.active) { this.looping = false; return; }
        const dt = Math.min(0.1, this.last ? (now - this.last) / 1000 : 0);
        this.last = now;
        if (this.mode === 'ride' && this.ride.path) {
          if (this.ride.playing) {
            this.ride.s += this.ride.speed * dt;
            const P = this.ride.path;
            if (!P.closed && this.ride.s > P.len - LOOK_AHEAD) this.ride.s = 0; // open track: start over
          }
          const p = this.pathAt(this.ride.s), q = this.pathAt(this.ride.s + LOOK_AHEAD);
          let hx = q.x - p.x, hy = q.y - p.y;
          const yaw = (this.ride.yaw || 0) * DEG, pitch = ((this.ride.pitch || 0) - 8) * DEG;
          const c = Math.cos(yaw), s = Math.sin(yaw);
          [hx, hy] = [hx * c - hy * s, hx * s + hy * c];
          const hl = Math.hypot(hx, hy) || 1, dz = (q.z - p.z) + hl * Math.tan(pitch);
          this.camera.position.set(p.x, p.y, p.z + EYE);
          this.camera.lookAt(p.x + hx, p.y + hy, p.z + EYE + dz);
          this.dirty = true;
        }
        if (this.dirty) { this.renderer.render(this.scene, this.camera); this.dirty = false; }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }
  }

  root.SlotView3D = { View3D };
})(typeof window !== 'undefined' ? window : globalThis);
