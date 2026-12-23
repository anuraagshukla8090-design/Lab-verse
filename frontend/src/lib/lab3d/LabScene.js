import * as THREE from "three";
import { MapControls } from "three/examples/jsm/controls/MapControls.js";
import { Builder, buildShape } from "./shapes";

/**
 * LabScene — framework-free three.js engine behind Lab3DView.
 *
 * Two ways to look at the same building:
 *   overview  cut-away model (walls lowered) with map-style pan / zoom / rotate
 *   walk      first person at eye height, full walls, simple collisions
 *
 * Everything drawn comes from GET /lab-layout. Frames are rendered only when
 * something changed, so an idle view costs almost nothing.
 */

const EYE = 1.6;            // walking eye height (m)
const LOW = 1.1;            // cut-away wall height in overview (m)
const WALL = 0.14;          // wall thickness (m)
const SILL = 0.95;
const HEAD = 2.15;          // top of doors and windows
const BODY = 0.25;          // walker radius used for collisions
const WALK_SPEED = 2.6;     // m/s
const LABEL_DISTANCE = 36;  // closer than this, overview shows machine names
const FOV = { overview: 38, walk: 66 };
const MATERIAL = { vertexColors: true, roughness: 0.72, metalness: 0.06 };

const rad = THREE.MathUtils.degToRad;
const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const inRect = (r, x, z) => x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3];

export class LabScene {
  /**
   * @param {HTMLElement} container
   * @param {object} layout   GET /lab-layout response
   * @param {object} opts
   *   machineName(machine) / nodeName(id)   display names
   *   onPick({kind, index|id} | null)       something (or nothing) was clicked
   *   onCamera({x, z, yaw})                 walker moved
   */
  constructor(container, layout, opts) {
    this.container = container;
    this.layout = layout;
    this.opts = opts;
    this.mode = "overview";
    this.keys = new Set();
    this.pos = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.inset = 0;
    this.selected = null;
    this.hovered = null;
    this.tween = null;
    this.dirty = true;
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const xs = layout.zones.flatMap((z) => [z.rect[0], z.rect[2]]);
    const zs = layout.zones.flatMap((z) => [z.rect[1], z.rect[3]]);
    this.bounds = [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];

    this.initRenderer();
    this.obstacles = [];
    this.pickables = [];
    this.buildRooms();
    this.buildFurniture();
    this.buildMachines();
    this.buildNodes();
    this.buildLabels();
    this.initInput();

    this.resize();
    this.showAll(true);
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  // ── Setup ───────────────────────────────────────────────────────────────────

  initRenderer() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.autoUpdate = false; // the building is static
    this.renderer.shadowMap.needsUpdate = true;
    this.canvas = this.renderer.domElement;
    this.canvas.style.cssText = "display:block;touch-action:none;outline:none";
    this.container.appendChild(this.canvas);

    this.labelLayer = document.createElement("div");
    this.labelLayer.className = "lab3d-labels";
    this.container.appendChild(this.labelLayer);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#0c1420");
    this.camera = new THREE.PerspectiveCamera(FOV.overview, 1, 0.08, 250);

    const [x0, z0, x1, z1] = this.bounds;
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;
    this.scene.add(new THREE.HemisphereLight("#ffffff", "#9aa1a8", 2.2));
    const sun = new THREE.DirectionalLight("#fff6e8", 1.7);
    sun.position.set(cx - 14, 34, cz + 9);
    sun.target.position.set(cx, 0, cz);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    const half = Math.hypot(x1 - x0, z1 - z0) / 2 + 2;
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 90 });
    this.scene.add(sun, sun.target);

    this.controls = new MapControls(this.camera, this.canvas);
    Object.assign(this.controls, {
      enableDamping: true,
      dampingFactor: 0.12,
      maxPolarAngle: 1.3,
      minDistance: 2.2,
      maxDistance: 85,
      zoomToCursor: true,
    });
    this.controls.addEventListener("change", () => {
      this.clampTarget();
      this.invalidate();
    });

    this.material = {
      base: new THREE.MeshStandardMaterial(MATERIAL),
      hover: new THREE.MeshStandardMaterial({ ...MATERIAL, emissive: "#0e7490", emissiveIntensity: 0.3 }),
      selected: new THREE.MeshStandardMaterial({ ...MATERIAL, emissive: "#06b6d4", emissiveIntensity: 0.28 }),
    };
  }

  addStatic(builder, { shadow = true } = {}) {
    const mesh = new THREE.Mesh(builder.build(), this.material.base);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  buildRooms() {
    const H = this.layout.wall_height;

    // Floors: speckled tiles, tinted slightly by zone so rooms read at a glance.
    const tile = document.createElement("canvas");
    tile.width = tile.height = 128;
    const g = tile.getContext("2d");
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 500; i++) {
      g.fillStyle = `rgba(${i % 2 ? "0,0,0" : "255,255,255"},0.13)`;
      g.fillRect(Math.random() * 128, Math.random() * 128, 1.6, 1.6);
    }
    g.strokeStyle = "rgba(0,0,0,0.22)";
    g.strokeRect(0, 0, 128, 128);
    this.tile = new THREE.CanvasTexture(tile);
    this.tile.wrapS = this.tile.wrapT = THREE.RepeatWrapping;
    this.tile.colorSpace = THREE.SRGBColorSpace;
    this.tile.anisotropy = 8;

    this.floors = this.layout.zones.map((zone) => {
      const [x0, z0, x1, z1] = zone.rect;
      const geo = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (x1 - x0), uv.getY(i) * (z1 - z0));
      const color = new THREE.Color("#7e858c").lerp(new THREE.Color(zone.color), 0.14);
      const floor = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: this.tile, color, roughness: 0.5 }));
      floor.rotation.x = -Math.PI / 2;
      floor.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
      floor.receiveShadow = true;
      this.scene.add(floor);
      return floor;
    });

    // Walls exist twice: lowered for the overview, full height for walking.
    const low = new Builder();
    const full = new Builder();
    for (const wall of this.layout.walls) this.buildWall(wall, low, full, H);
    for (const { pos: [x, z], size: [w, d] } of this.layout.pillars) {
      low.box(w, LOW, d, x, 0, z, "#dfe4e8");
      full.box(w, H, d, x, 0, z, "#dfe4e8");
      this.obstacles.push([x - w / 2, z - d / 2, x + w / 2, z + d / 2]);
    }
    this.lowWalls = this.addStatic(low);
    this.fullWalls = this.addStatic(full, { shadow: false });
    this.fullWalls.visible = false;

    // Ceilings face down only, so they never hide the rooms from above.
    this.ceiling = new THREE.Group();
    this.ceiling.visible = false;
    const panelSpots = [];
    const ceilingMat = new THREE.MeshBasicMaterial({ color: "#c3c8cd" });
    for (const { rect: [x0, z0, x1, z1] } of this.layout.zones) {
      const c = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), ceilingMat);
      c.rotation.x = Math.PI / 2;
      c.position.set((x0 + x1) / 2, H, (z0 + z1) / 2);
      this.ceiling.add(c);
      const nx = Math.max(1, Math.round((x1 - x0) / 3));
      const nz = Math.max(1, Math.round((z1 - z0) / 3));
      for (let i = 0; i < nx; i++)
        for (let j = 0; j < nz; j++)
          panelSpots.push([x0 + ((i + 0.5) * (x1 - x0)) / nx, z0 + ((j + 0.5) * (z1 - z0)) / nz]);
    }
    const panels = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(0.9, 0.9).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: "#ffffff" }),
      panelSpots.length
    );
    panelSpots.forEach(([x, z], i) => panels.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, H - 0.01, z)));
    this.ceiling.add(panels);
    this.scene.add(this.ceiling);
  }

  /** Build one wall along local +x, then swing it into place. */
  buildWall(wall, low, full, H) {
    const [ax, az] = wall.a;
    const dx = wall.b[0] - ax;
    const dz = wall.b[1] - az;
    const length = Math.hypot(dx, dz);
    const color = wall.color || "#e6eaee";
    const thick = wall.thickness || WALL;
    const place = new THREE.Matrix4().makeRotationY(Math.atan2(-dz, dx)).setPosition(ax, 0, az);
    const L = new Builder();
    const F = new Builder();
    const span = (b, from, to, y, h, c, t = thick) => b.box(to - from, h, t, (from + to) / 2, y, 0, c);

    const block = (from, to) => {
      const p = new THREE.Vector3(from, 0, 0).applyMatrix4(place);
      const q = new THREE.Vector3(to, 0, 0).applyMatrix4(place);
      const t = thick / 2;
      this.obstacles.push([Math.min(p.x, q.x) - t, Math.min(p.z, q.z) - t, Math.max(p.x, q.x) + t, Math.max(p.z, q.z) + t]);
    };
    const solid = (from, to) => {
      if (to - from < 0.01) return;
      span(L, from, to, 0, LOW, color);
      span(F, from, to, 0, H, color);
      block(from, to);
    };

    let cursor = -WALL / 2;
    const openings = [...(wall.openings || [])].sort((p, q) => p.from - q.from);
    for (const o of openings) {
      solid(cursor, o.from);
      cursor = o.to;
      span(F, o.from, o.to, HEAD, H - HEAD, color);
      if (o.type === "window") {
        span(L, o.from, o.to, 0, LOW, "#9cc9e6");
        span(F, o.from, o.to, 0, SILL, color);
        span(F, o.from, o.to, SILL, HEAD - SILL, "#cfe6f5", 0.03);
        const slats = o.blind === "stripe" ? Math.round((o.to - o.from) / 0.13) : 0;
        for (let i = 0; i < slats; i++) {
          const w = (o.to - o.from) / slats;
          span(F, o.from + i * w, o.from + (i + 1) * w, SILL + 0.1, HEAD - SILL - 0.1, i % 2 ? "#d3b583" : "#3a2b25", WALL + 0.04);
        }
        if (o.blind === "cream")
          for (let i = 0; i < 9; i++) span(F, o.from, o.to, SILL + 0.14 + i * 0.117, 0.075, "#ecd9ae", WALL + 0.04);
        block(o.from, o.to);
      } else if (o.type === "door_closed") {
        span(L, o.from, o.to, 0, LOW, "#6b4a35");
        span(F, o.from, o.to, 0, HEAD, "#6b4a35");
        F.box(0.04, 0.2, WALL + 0.08, o.to - 0.12, 0.95, 0, "#c9d0d6");
        block(o.from, o.to);
      } else if (o.type === "hole") {
        // Window cut through a paint skin: the main wall draws the glass.
        span(L, o.from, o.to, 0, LOW, "#9cc9e6");
        span(F, o.from, o.to, 0, SILL, color);
      } else if (o.type === "door") {
        // Open double door: leaves folded back against the opening's edges.
        const leaf = (o.to - o.from) / 2;
        const z = (o.swing || -1) * (leaf / 2 + 0.05);
        for (const [b, h] of [[L, LOW], [F, HEAD]]) {
          b.box(0.05, h, leaf, o.from + 0.02, 0, z, "#6b4a35");
          b.box(0.05, h, leaf, o.to - 0.02, 0, z, "#6b4a35");
        }
      }
    }
    solid(cursor, length + WALL / 2);
    low.geometry(L.build().applyMatrix4(place));
    full.geometry(F.build().applyMatrix4(place));
  }

  placed(item) {
    const geo = buildShape(item.model, item);
    geo.rotateY(rad(item.rot || 0));
    geo.translate(item.pos[0], item.y || 0, item.pos[1]);
    geo.computeBoundingBox();
    if (!item.y) {
      const { min, max } = geo.boundingBox;
      this.obstacles.push([min.x, min.z, max.x, max.z]);
    }
    return geo;
  }

  buildFurniture() {
    const b = new Builder();
    for (const item of this.layout.fixtures) b.geometry(this.placed(item));
    this.addStatic(b);
  }

  /** Machines and inventory racks: one mesh each, with a roomier invisible hit box. */
  buildMachines() {
    const hitMat = new THREE.MeshBasicMaterial();
    const make = (item, pick) => {
      const geo = this.placed(item);
      const mesh = new THREE.Mesh(geo, this.material.base);
      mesh.castShadow = mesh.receiveShadow = true;
      const box = geo.boundingBox;
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const hit = new THREE.Mesh(
        new THREE.BoxGeometry(...size.toArray().map((s) => Math.max(s + 0.08, 0.36))),
        hitMat
      );
      hit.position.copy(center);
      hit.visible = false; // still raycast, never drawn
      hit.userData.pick = pick;
      this.scene.add(mesh, hit);
      this.pickables.push(hit);
      return { item, mesh, center, size, top: box.max.y };
    };
    this.machines = this.layout.machines.map((m, index) => make(m, { kind: "machine", index }));
    this.racks = this.layout.racks.map((r, index) => make(r, { kind: "rack", index }));

    this.pointer = new THREE.Mesh(
      new THREE.ConeGeometry(0.11, 0.24, 20).rotateX(Math.PI),
      new THREE.MeshBasicMaterial({ color: "#22d3ee", depthTest: false, transparent: true })
    );
    this.pointer.renderOrder = 5;
    this.pointer.visible = false;
    this.scene.add(this.pointer);
  }

  /** Floor discs marking where each 360° photo was taken. */
  buildNodes() {
    this.nodeMat = {
      base: new THREE.MeshBasicMaterial({ color: "#3b82f6" }),
      active: new THREE.MeshBasicMaterial({ color: "#34d399" }),
      hover: new THREE.MeshBasicMaterial({ color: "#93c5fd" }),
    };
    const hitGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.12, 12);
    this.nodes = {};
    for (const [id, [x, z]] of Object.entries(this.layout.nodes)) {
      const mesh = new THREE.Group();
      mesh.add(
        new THREE.Mesh(new THREE.CircleGeometry(0.12, 24), this.nodeMat.base),
        new THREE.Mesh(new THREE.RingGeometry(0.19, 0.26, 32), this.nodeMat.base)
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(x, 0.015, z);
      const hit = new THREE.Mesh(hitGeo);
      hit.position.set(x, 0.06, z);
      hit.visible = false;
      hit.userData.pick = { kind: "node", id };
      this.scene.add(mesh, hit);
      this.pickables.push(hit);
      this.nodes[id] = { mesh, center: new THREE.Vector3(x, 0.1, z), top: 0.15 };
    }
  }

  buildLabels() {
    const make = (kind, text, at, pick, color) => {
      const el = document.createElement("div");
      el.className = `lab3d-label lab3d-label--${kind}`;
      el.textContent = text;
      if (color) el.style.setProperty("--c", color);
      el.addEventListener("click", () => (kind === "zone" ? this.focusZone(pick.id) : this.opts.onPick(pick)));
      this.labelLayer.appendChild(el);
      return { el, kind, at, pick, w: el.offsetWidth, h: el.offsetHeight };
    };
    this.labels = [
      ...this.layout.zones.map((z) =>
        make("zone", z.short, new THREE.Vector3((z.rect[0] + z.rect[2]) / 2, 1.2, (z.rect[1] + z.rect[3]) / 2), { id: z.id }, z.color)
      ),
      ...this.machines.map((m, index) =>
        make("machine", this.opts.machineName(m.item), new THREE.Vector3(m.center.x, m.top + 0.14, m.center.z), { kind: "machine", index })
      ),
      ...this.racks.map((r, index) =>
        make("rack", r.item.name, new THREE.Vector3(r.center.x, r.top + 0.14, r.center.z), { kind: "rack", index })
      ),
      ...Object.entries(this.nodes).map(([id, n]) =>
        make("node", `360° · ${this.opts.nodeName(id)}`, new THREE.Vector3(n.center.x, 0.35, n.center.z), { kind: "node", id })
      ),
    ];
  }

  // ── Input ───────────────────────────────────────────────────────────────────

  initInput() {
    this.abort = new AbortController();
    const on = (target, type, fn, extra) =>
      target.addEventListener(type, fn, { signal: this.abort.signal, ...extra });
    let press = null;

    on(this.canvas, "pointerdown", (e) => {
      if (press) { press.moved = true; return; } // second finger: a gesture, not a click
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY, moved: false };
      if (this.mode === "walk") this.canvas.setPointerCapture(e.pointerId);
    });
    on(window, "pointermove", (e) => {
      if (press && e.pointerId === press.id) {
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) press.moved = true;
        if (this.mode === "walk" && !this.tween && press.moved) {
          this.yaw += (e.clientX - press.px) * 0.0042;
          this.pitch = THREE.MathUtils.clamp(this.pitch + (e.clientY - press.py) * 0.0036, -1.1, 0.9);
          this.invalidate();
        }
        press.px = e.clientX;
        press.py = e.clientY;
      } else if (!press && e.target === this.canvas && e.pointerType === "mouse") {
        this.hoverAt = e;
      }
    });
    on(window, "pointerup", (e) => {
      if (!press || e.pointerId !== press.id) return;
      const click = !press.moved && e.button === 0;
      press = null;
      if (click) this.click(e);
    });
    on(window, "pointercancel", () => (press = null));
    on(this.canvas, "pointerleave", () => this.setHover(null));

    const MOVE = ["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
    on(window, "keydown", (e) => {
      if (this.mode !== "walk" || !MOVE.includes(e.code) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest?.("input, textarea, select, [role=dialog]")) return;
      e.preventDefault();
      this.keys.add(e.code);
    });
    on(window, "keyup", (e) => this.keys.delete(e.code));
    on(window, "blur", () => this.keys.clear());

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.container);
  }

  cast(e) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray ??= new THREE.Raycaster();
    this.ray.setFromCamera(ndc, this.camera);
    const walls = this.mode === "walk" ? this.fullWalls : this.lowWalls;
    return this.ray.intersectObjects([...this.pickables, ...this.floors, walls], false)[0];
  }

  click(e) {
    if (this.tween) return;
    const hit = this.cast(e);
    if (hit?.object.userData.pick) return this.opts.onPick(hit.object.userData.pick);
    if (this.mode === "walk" && this.floors.includes(hit?.object)) return this.walkTo(hit.point.x, hit.point.z);
    this.opts.onPick(null);
  }

  setHover(pick) {
    const same = pick?.kind === this.hovered?.kind && pick?.index === this.hovered?.index && pick?.id === this.hovered?.id;
    if (same) return;
    this.hovered = pick;
    this.canvas.style.cursor = pick ? "pointer" : "";
    this.paint();
  }

  /** Apply hover / selection / current-node colours. */
  paint() {
    const is = (state, kind, key) => state?.kind === kind && (state.index ?? state.id) === key;
    const pickMat = (kind, i) =>
      is(this.selected, kind, i) ? this.material.selected : is(this.hovered, kind, i) ? this.material.hover : this.material.base;
    this.machines.forEach((m, i) => (m.mesh.material = pickMat("machine", i)));
    this.racks.forEach((r, i) => (r.mesh.material = pickMat("rack", i)));
    for (const [id, n] of Object.entries(this.nodes)) {
      const lit = is(this.selected, "node", id) || is(this.hovered, "node", id);
      const mat = lit ? this.nodeMat.hover : id === this.currentNode ? this.nodeMat.active : this.nodeMat.base;
      n.mesh.children.forEach((c) => (c.material = mat));
    }
    const target = this.lookup(this.selected);
    this.pointer.visible = Boolean(target);
    if (target) {
      const walk = this.mode === "walk";
      this.pointer.scale.setScalar(walk ? 0.5 : 1);
      this.pointer.position.set(target.center.x, target.top + (walk ? 0.38 : 0.6), target.center.z);
    }
    this.invalidate();
  }

  lookup(pick) {
    if (!pick) return null;
    if (pick.kind === "machine") return this.machines[pick.index];
    if (pick.kind === "rack") return this.racks[pick.index];
    return this.nodes[pick.id];
  }

  // ── Public navigation API ───────────────────────────────────────────────────

  select(pick) {
    this.selected = pick;
    this.paint();
  }

  setCurrentNode(id) {
    this.currentNode = id;
    this.paint();
  }

  /** Pixels covered by the side panel: the view is centred in what remains. */
  setInset(px) {
    this.inset = px;
    this.resize();
  }

  /** Bring a machine, rack or node into view, staying in the current mode. */
  focus(pick) {
    const t = this.lookup(pick);
    if (!t) return;
    const a = rad(t.item?.rot || 0);
    const front = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
    if (this.mode === "walk") {
      if (pick.kind === "node") return this.walkTo(t.center.x, t.center.z);
      const back = 1.7 + Math.max(t.size.x, t.size.z) * 0.5;
      const [x, z] = this.freeSpot(t.center.x + front.x * back, t.center.z + front.z * back);
      return this.fly(new THREE.Vector3(x, EYE, z), t.center.clone());
    }
    const reach = 3.2 + (t.size ? Math.max(...t.size.toArray()) : 1) * 0.9;
    const side = new THREE.Vector3(front.z, 0, -front.x);
    const eye = t.center.clone().addScaledVector(front, reach).addScaledVector(side, reach * 0.35);
    eye.y += reach * 0.75;
    this.fly(eye, t.center.clone());
  }

  focusZone(id) {
    const zone = this.layout.zones.find((z) => z.id === id);
    if (!zone) return;
    if (this.mode === "walk") {
      const [x, z] = this.layout.nodes[zone.start];
      const [x0, z0, x1, z1] = zone.rect;
      const look = new THREE.Vector3((x0 + x1) / 2, 1.3, (z0 + z1) / 2);
      if (Math.hypot(look.x - x, look.z - z) < 1) look.x += 3;
      return this.fly(new THREE.Vector3(x, EYE, z), look);
    }
    this.fitRect(zone.rect);
  }

  showAll(instant = false) {
    if (this.mode === "walk") this.setMode("overview");
    this.fitRect(this.bounds, instant);
  }

  /** Frame a floor rectangle, laying its long side across the screen. */
  fitRect(rect, instant) {
    const [x0, z0, x1, z1] = rect;
    const { clientWidth: w, clientHeight: h } = this.container;
    const landscape = w - this.inset > h * 0.8; // the bars eat into the height
    const fromWest = landscape === z1 - z0 > x1 - x0;
    const dir = (fromWest ? new THREE.Vector3(-0.7, 1, 0) : new THREE.Vector3(0, 1, 0.7)).normalize();
    const target = new THREE.Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2);

    const probe = new THREE.PerspectiveCamera(FOV.overview, Math.max(w - this.inset, 1) / Math.max(h, 1), 0.1, 500);
    let d = 4;
    for (; d < this.controls.maxDistance; d += 0.5) {
      probe.position.copy(target).addScaledVector(dir, d);
      probe.lookAt(target);
      probe.updateMatrixWorld();
      const fits = [[x0, z0], [x0, z1], [x1, z0], [x1, z1]].every(([x, z]) => {
        const p = new THREE.Vector3(x, 0, z).project(probe);
        return Math.abs(p.x) < 0.93 && p.y < 0.8 && p.y > (w < 768 ? -0.6 : -0.74); // room for the top and bottom bars
      });
      if (fits) break;
    }
    this.fly(target.clone().addScaledVector(dir, d), target, instant);
  }

  setMode(mode, node) {
    if (mode === this.mode) return;
    const walk = mode === "walk";
    // Mid-flight, go by where the camera is heading rather than where it was.
    const from = this.tween ? this.tween.l1.clone() : this.lookPoint();
    const eye = this.tween ? this.tween.p1 : this.camera.position;
    this.mode = mode;
    this.keys.clear();
    this.controls.enabled = false;
    this.lowWalls.visible = !walk;
    this.fullWalls.visible = this.ceiling.visible = walk;
    this.renderer.shadowMap.needsUpdate = true;
    this.paint();

    if (walk) {
      if (this.selected && this.selected.kind !== "node") return this.focus(this.selected);
      // Zoomed into a room: start there. Otherwise start at the given node.
      const near = eye.distanceTo(from) < LABEL_DISTANCE;
      const [x, z] = near
        ? Object.values(this.layout.nodes).sort(
            (p, q) => Math.hypot(p[0] - from.x, p[1] - from.z) - Math.hypot(q[0] - from.x, q[1] - from.z)
          )[0]
        : this.layout.nodes[node] || Object.values(this.layout.nodes)[0];
      const zone = this.layout.zones.find((zn) => inRect(zn.rect, x, z));
      const look = new THREE.Vector3((zone.rect[0] + zone.rect[2]) / 2, 1.35, (zone.rect[1] + zone.rect[3]) / 2);
      if (Math.hypot(look.x - x, look.z - z) < 1) look.x += 3;
      this.fly(new THREE.Vector3(x, EYE, z), look);
    } else {
      // Rise up behind where the walker was looking.
      const target = new THREE.Vector3(eye.x, 0, eye.z);
      const away = target.clone().sub(from).setY(0).normalize();
      this.fly(target.clone().addScaledVector(away, 7).setY(10), target);
    }
  }

  rotate(sign) {
    if (this.mode === "walk") return this.turn(sign);
    const target = this.controls.target.clone();
    const offset = this.camera.position.clone().sub(target).applyAxisAngle(THREE.Object3D.DEFAULT_UP, (sign * Math.PI) / 4);
    this.fly(target.clone().add(offset), target, false, 450);
  }

  turn(sign) {
    const yaw = this.yaw + (sign * Math.PI) / 4;
    const look = this.pos.clone().add(new THREE.Vector3(Math.sin(yaw) * 2, 0, Math.cos(yaw) * 2));
    this.fly(this.pos.clone(), look, false, 350);
  }

  zoom(factor) {
    const target = this.controls.target.clone();
    const offset = this.camera.position.clone().sub(target);
    offset.setLength(THREE.MathUtils.clamp(offset.length() * factor, this.controls.minDistance, this.controls.maxDistance));
    this.fly(target.clone().add(offset), target, false, 300);
  }

  walkTo(x, z) {
    const [fx, fz] = this.freeSpot(x, z);
    const to = new THREE.Vector3(fx, EYE, fz);
    const dir = this.lookPoint().sub(this.pos);
    this.fly(to, to.clone().add(dir), false, 350 + this.pos.distanceTo(to) * 130);
  }

  // ── Camera movement ─────────────────────────────────────────────────────────

  lookPoint() {
    if (this.mode === "overview") return this.controls.target.clone();
    const c = Math.cos(this.pitch);
    return this.pos.clone().add(
      new THREE.Vector3(Math.sin(this.yaw) * c, Math.sin(this.pitch), Math.cos(this.yaw) * c).multiplyScalar(2)
    );
  }

  fly(pos, look, instant = false, ms = 950) {
    this.controls.enabled = false;
    this.tween = {
      p0: this.camera.position.clone(),
      l0: this.tween ? this.tween.look.clone() : this.lastLook?.clone() ?? look.clone(),
      p1: pos,
      l1: look,
      f0: this.camera.fov,
      f1: FOV[this.mode],
      look: look.clone(),
      start: performance.now(),
      ms: instant || this.reducedMotion ? 0 : ms,
    };
    this.invalidate();
  }

  stepTween(now) {
    const t = this.tween;
    const k = t.ms ? Math.min(1, (now - t.start) / t.ms) : 1;
    const e = ease(Math.max(0, k));
    this.camera.position.lerpVectors(t.p0, t.p1, e);
    t.look.lerpVectors(t.l0, t.l1, e);
    this.camera.lookAt(t.look);
    this.camera.fov = THREE.MathUtils.lerp(t.f0, t.f1, e);
    this.camera.updateProjectionMatrix();
    this.lastLook = t.look.clone();
    if (k >= 1) {
      this.tween = null;
      this.pos.copy(this.camera.position);
      const d = t.l1.clone().sub(t.p1).normalize();
      this.yaw = Math.atan2(d.x, d.z);
      this.pitch = Math.asin(THREE.MathUtils.clamp(d.y, -1, 1));
      if (this.mode === "overview") {
        this.controls.target.copy(t.l1);
        this.controls.enabled = true;
        this.controls.update();
      }
    }
    this.invalidate();
  }

  stepWalk(dt) {
    const k = (...codes) => codes.some((c) => this.keys.has(c));
    if (this.keys.size) {
      const turn = k("ArrowLeft") - k("ArrowRight");
      const ahead = k("KeyW", "ArrowUp") - k("KeyS", "ArrowDown");
      const right = k("KeyD") - k("KeyA");
      this.yaw += turn * 1.9 * dt;
      const n = Math.hypot(ahead, right) || 1;
      const s = Math.sin(this.yaw);
      const c = Math.cos(this.yaw);
      const step = (WALK_SPEED * dt) / n;
      // Axis by axis, so the walker slides along walls instead of sticking.
      const nx = this.pos.x + (s * ahead - c * right) * step;
      if (!this.blocked(nx, this.pos.z)) this.pos.x = nx;
      const nz = this.pos.z + (c * ahead + s * right) * step;
      if (!this.blocked(this.pos.x, nz)) this.pos.z = nz;
      this.dirty = true;
    }
    if (this.dirty) {
      this.camera.position.copy(this.pos);
      this.lastLook = this.lookPoint();
      this.camera.lookAt(this.lastLook);
    }
  }

  blocked(x, z) {
    return (
      !this.layout.zones.some((zn) => inRect(zn.rect, x, z)) ||
      this.obstacles.some((o) => x > o[0] - BODY && x < o[2] + BODY && z > o[1] - BODY && z < o[3] + BODY)
    );
  }

  /** Nearest point to (x, z) where the walker can stand. */
  freeSpot(x, z) {
    for (let r = 0; r < 4; r += 0.12)
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 10) {
        const p = [x + Math.sin(a) * r, z + Math.cos(a) * r];
        if (!this.blocked(...p)) return p;
      }
    return [x, z];
  }

  clampTarget() {
    if (this.mode !== "overview" || this.tween) return;
    const t = this.controls.target;
    const [x0, z0, x1, z1] = this.bounds;
    const dx = THREE.MathUtils.clamp(t.x, x0, x1) - t.x;
    const dz = THREE.MathUtils.clamp(t.z, z0, z1) - t.z;
    t.x += dx;
    t.z += dz;
    this.camera.position.x += dx;
    this.camera.position.z += dz;
    this.lastLook = t.clone();
  }

  // ── Frame loop ──────────────────────────────────────────────────────────────

  invalidate() {
    this.dirty = true;
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.setViewOffset(w, h, -this.inset / 2, 0, w, h);
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  tick = (now) => {
    this.frame = requestAnimationFrame(this.tick);
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;

    if (this.tween) this.stepTween(now);
    else if (this.mode === "walk") this.stepWalk(dt);
    else this.controls.update();

    if (this.hoverAt && !this.tween) {
      this.setHover(this.cast(this.hoverAt)?.object.userData.pick ?? null);
      this.hoverAt = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.renderer.render(this.scene, this.camera);
    this.layoutLabels();
    this.opts.onCamera?.({ x: this.camera.position.x, z: this.camera.position.z, yaw: this.yaw });
  };

  /** Project labels to the screen, nearest first, dropping any that would overlap. */
  layoutLabels() {
    const { clientWidth: w, clientHeight: h } = this.container;
    const walk = this.mode === "walk";
    const cam = this.camera.position;
    const far = !walk && cam.distanceTo(this.lastLook ?? cam) > LABEL_DISTANCE;
    const here = walk && this.layout.zones.find((z) => inRect(z.rect, cam.x, cam.z));
    const same = (a, b) => a && b && a.kind === b.kind && (a.index ?? a.id) === (b.index ?? b.id);
    const v = new THREE.Vector3();
    const taken = [];

    const wanted = this.labels.map((label) => {
      const active = label.kind !== "zone" && (same(label.pick, this.selected) || same(label.pick, this.hovered));
      const dist = label.at.distanceTo(cam);
      let show = active;
      if (!active) {
        if (label.kind === "zone") show = far;
        else if (label.kind === "node") show = walk && dist < 5;
        else show = walk ? dist < 9 && here && inRect(here.rect, label.at.x, label.at.z) : !far;
      }
      return { label, active, dist, show };
    });
    wanted.sort((a, b) => b.active - a.active || a.dist - b.dist);

    for (const { label, active, show } of wanted) {
      let visible = false;
      if (show) {
        v.copy(label.at).project(this.camera);
        if (v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05) {
          const x = ((v.x + 1) / 2) * w;
          const y = ((1 - v.y) / 2) * h;
          const box = [x - label.w / 2 - 3, y - label.h - 2, x + label.w / 2 + 3, y + 2];
          visible = active || !taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1]);
          if (visible) {
            taken.push(box);
            label.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
          }
        }
      }
      label.el.classList.toggle("is-visible", visible);
      label.el.classList.toggle("is-active", active);
    }
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.abort.abort();
    this.observer.disconnect();
    this.controls.dispose();
    this.scene.traverse((o) => {
      o.geometry?.dispose();
      [].concat(o.material ?? []).forEach((m) => m.dispose());
    });
    this.tile.dispose();
    this.renderer.dispose();
    this.canvas.remove();
    this.labelLayer.remove();
  }
}
