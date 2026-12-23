import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * Shape library for the 3D lab.
 *
 * Every shape is assembled from primitives and merged into ONE vertex-coloured
 * geometry, so each object costs a single draw call and needs no downloads.
 *
 * Shapes are looked up by the generic `model` name in lab_layout_3d.json, never
 * by machine_id. Local space: metres, base at y = 0, front faces +z.
 */

const C = {
  yellow: "#f5c518",
  black: "#23282e",
  dark: "#3a4149",
  grey: "#8f979f",
  light: "#c9d0d6",
  white: "#eef1f4",
  red: "#c8232c",
  blue: "#1f66c9",
  sky: "#3b9be8",
  orange: "#ef7d1a",
  green: "#1f9d6b",
  wood: "#b98a55",
  screen: "#49c5f0",
  top: "#aeb6bd",
};

const HALF = Math.PI / 2;

/** Collects coloured primitives. `y` is the BOTTOM of box/cyl, the CENTRE of the rest. */
export class Builder {
  parts = [];

  add(geometry, x, y, z, color, rot) {
    if (rot) geometry.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rot)));
    geometry.translate(x, y, z);
    geometry.deleteAttribute("uv");
    const c = new THREE.Color(color);
    const n = geometry.attributes.position.count;
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(colors, i * 3);
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    this.parts.push(geometry);
    return this;
  }
  box(w, h, d, x, y, z, color, rot) {
    return this.add(new THREE.BoxGeometry(w, h, d), x, y + h / 2, z, color, rot);
  }
  cyl(r, h, x, y, z, color, rTop = r) {
    return this.add(new THREE.CylinderGeometry(rTop, r, h, 18), x, y + h / 2, z, color);
  }
  cylX(r, len, x, y, z, color) {
    return this.add(new THREE.CylinderGeometry(r, r, len, 18), x, y, z, color, [0, 0, HALF]);
  }
  cylZ(r, len, x, y, z, color) {
    return this.add(new THREE.CylinderGeometry(r, r, len, 18), x, y, z, color, [HALF, 0, 0]);
  }
  rod(r, len, x, y, z, color, rot) {
    return this.add(new THREE.CylinderGeometry(r, r, len, 12), x, y, z, color, rot);
  }
  ball(r, x, y, z, color) {
    return this.add(new THREE.SphereGeometry(r, 16, 12), x, y, z, color);
  }
  ring(r, tube, x, y, z, color, rot) {
    return this.add(new THREE.TorusGeometry(r, tube, 8, 24), x, y, z, color, rot);
  }
  /** Append an already built geometry (used to bake furniture into one mesh). */
  geometry(g) {
    this.parts.push(g);
    return this;
  }
  build() {
    const merged = mergeGeometries(this.parts);
    this.parts.forEach((p) => p.dispose());
    return merged;
  }
}

// ── Reusable pieces ───────────────────────────────────────────────────────────

function table(b, w, d) {
  b.box(w, 0.05, d, 0, 0.77, 0, C.yellow);
  b.box(w - 0.1, 0.02, d - 0.1, 0, 0.815, 0, C.top);
  b.box(w - 0.3, 0.12, 0.03, 0, 0.65, d / 2 - 0.03, C.yellow);
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) b.box(0.05, 0.77, 0.05, sx * (w / 2 - 0.07), 0, sz * (d / 2 - 0.07), C.black);
  b.box(w - 0.12, 0.03, d - 0.12, 0, 0.18, 0, C.black);
}

function bins(b, x0, rows, cols, color, z = 0) {
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      b.box(0.13, 0.09, 0.15, x0 + c * 0.145, 0.3 + r * 0.13, z, color);
      b.box(0.11, 0.01, 0.1, x0 + c * 0.145, 0.386 + r * 0.13, z + 0.02, C.dark);
    }
}

function cabinet(b, x) {
  b.box(0.9, 1.9, 0.42, x, 0, 0, C.white);
  for (const sx of [-1, 1])
    for (const y of [0.1, 1.0]) {
      b.box(0.36, 0.8, 0.02, x + sx * 0.21, y, 0.21, "#7f93a3");
      for (const k of [0, 1, 2])
        b.box(0.28, 0.1, 0.012, x + sx * 0.21, y + 0.08 + k * 0.24, 0.222, [C.wood, C.yellow, C.blue][(k + (sx > 0 ? 1 : 0)) % 3]);
    }
}

function welder(b, y, color) {
  b.box(0.3, 0.34, 0.5, 0, y, 0, color);
  b.box(0.26, 0.14, 0.02, 0, y + 0.17, 0.25, C.black);
  b.cylZ(0.03, 0.04, 0.05, y + 0.24, 0.27, C.white);
  b.cylZ(0.03, 0.05, -0.08, y + 0.07, 0.27, C.dark);
  b.cylZ(0.03, 0.05, 0.08, y + 0.07, 0.27, C.dark);
  b.box(0.04, 0.05, 0.34, 0, y + 0.36, 0, C.black);
  b.ring(0.12, 0.02, 0.3, y + 0.03, 0.12, C.black, [HALF, 0, 0]);
}

// ── Library ───────────────────────────────────────────────────────────────────

const SHAPES = {
  // Furniture
  bench(b) {
    table(b, 1.4, 0.75);
    b.box(1.3, 0.5, 0.03, 0, 0.88, -0.35, C.black);
  },
  bench_plain: (b) => table(b, 1.4, 0.75),
  table: (b) => table(b, 1.7, 0.85),
  chair(b) {
    b.box(0.46, 0.06, 0.46, 0, 0.42, 0, C.black);
    b.box(0.44, 0.42, 0.05, 0, 0.52, -0.23, C.black, [-0.12, 0, 0]);
    for (const s of [-1, 1]) {
      b.box(0.03, 0.42, 0.03, s * 0.22, 0, 0.2, C.grey);
      b.box(0.03, 0.03, 0.46, s * 0.22, 0, 0, C.grey);
      b.box(0.04, 0.03, 0.34, s * 0.25, 0.64, 0, C.black);
    }
  },
  cart(b) {
    for (const y of [0.15, 0.5, 0.85]) b.box(0.5, 0.08, 0.6, 0, y, 0, C.yellow);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(0.03, 0.95, 0.03, sx * 0.24, 0, sz * 0.29, C.black);
  },
  trolley(b) {
    b.box(0.6, 0.05, 1.0, 0, 0.14, 0, C.sky);
    b.box(0.56, 0.7, 0.03, 0, 0.19, -0.48, C.light);
  },
  cabinet: (b) => cabinet(b, 0),
  cabinet_pair(b) {
    cabinet(b, -0.47);
    cabinet(b, 0.47);
  },
  tool_chest(b) {
    b.box(0.72, 0.9, 0.48, 0, 0.08, 0, C.black);
    for (let i = 0; i < 5; i++) b.box(0.62, 0.015, 0.02, 0, 0.22 + i * 0.16, 0.245, C.light);
    b.box(0.68, 0.02, 0.44, 0, 0.98, 0, C.grey);
  },
  computer_desk(b) {
    table(b, 1.2, 0.8);
    b.box(0.6, 0.36, 0.03, 0, 0.95, -0.15, C.black);
    b.box(0.55, 0.31, 0.01, 0, 0.975, -0.13, C.screen);
    b.box(0.05, 0.14, 0.05, 0, 0.83, -0.17, C.dark);
    b.box(0.42, 0.02, 0.14, 0, 0.835, 0.15, C.white);
  },
  plywood(b) {
    b.box(2.0, 1.2, 0.04, 0, 0, 0, C.wood, [-0.15, 0, 0]);
    b.box(1.4, 1.0, 0.04, -0.2, 0, 0.12, "#cfa56d", [-0.18, 0, 0]);
  },

  // Electronics
  instrument(b, o) {
    b.box(0.36, 0.15, 0.3, 0, 0.01, 0, o.color || C.light);
    b.box(0.17, 0.08, 0.01, -0.07, 0.05, 0.151, C.screen);
    b.cylZ(0.022, 0.03, 0.08, 0.1, 0.155, C.dark);
    b.cylZ(0.022, 0.03, 0.14, 0.1, 0.155, C.dark);
    b.cylZ(0.012, 0.03, 0.08, 0.045, 0.155, C.red);
    b.cylZ(0.012, 0.03, 0.14, 0.045, 0.155, C.black);
  },
  oscilloscope(b) {
    b.box(0.42, 0.24, 0.16, 0, 0.02, 0, C.white);
    b.box(0.25, 0.17, 0.01, -0.06, 0.06, 0.081, "#0d2233");
    b.box(0.22, 0.012, 0.012, -0.06, 0.14, 0.083, C.yellow, [0, 0, 0.25]);
    b.box(0.22, 0.012, 0.012, -0.06, 0.12, 0.083, C.screen, [0, 0, -0.2]);
    for (let i = 0; i < 6; i++) b.cylZ(0.014, 0.03, 0.12 + (i % 2) * 0.05, 0.09 + Math.floor(i / 2) * 0.055, 0.09, C.dark);
    [C.yellow, C.sky, C.red, C.green].forEach((c, i) => b.cylZ(0.012, 0.03, -0.15 + i * 0.06, 0.04, 0.09, c));
  },
  power_supply(b) {
    for (const x of [-0.2, 0.2]) {
      b.box(0.26, 0.24, 0.32, x, 0.01, 0, C.light);
      b.box(0.2, 0.07, 0.01, x, 0.15, 0.161, "#3b0d0d");
      b.cylZ(0.02, 0.03, x - 0.06, 0.09, 0.17, C.dark);
      b.cylZ(0.02, 0.03, x + 0.06, 0.09, 0.17, C.dark);
      b.cylZ(0.012, 0.03, x - 0.04, 0.04, 0.17, C.red);
      b.cylZ(0.012, 0.03, x + 0.04, 0.04, 0.17, C.black);
    }
  },
  charger(b) {
    b.box(0.42, 0.44, 0.34, 0, 0.02, 0, C.red);
    b.box(0.13, 0.1, 0.01, -0.09, 0.3, 0.171, C.white);
    b.box(0.13, 0.1, 0.01, 0.09, 0.3, 0.171, C.white);
    b.cylZ(0.035, 0.04, 0, 0.18, 0.18, C.black);
    b.cylZ(0.02, 0.04, -0.12, 0.08, 0.18, C.black);
    b.cylZ(0.02, 0.04, 0.12, 0.08, 0.18, C.yellow);
  },
  coil_winder(b) {
    b.box(0.55, 0.12, 0.42, 0, 0, 0, C.blue);
    b.box(0.3, 0.13, 0.03, 0, 0.06, 0.2, C.black, [-0.5, 0, 0]);
    b.box(0.16, 0.07, 0.02, 0, 0.1, 0.225, C.screen, [-0.5, 0, 0]);
    b.box(0.08, 0.38, 0.12, -0.22, 0.12, -0.08, C.blue);
    b.box(0.08, 0.38, 0.12, 0.22, 0.12, -0.08, C.blue);
    b.cylX(0.025, 0.42, 0, 0.42, -0.08, C.light);
    b.cylX(0.075, 0.16, 0, 0.42, -0.08, "#c77b3a");
    b.cylX(0.1, 0.015, -0.09, 0.42, -0.08, C.light);
    b.cylX(0.1, 0.015, 0.09, 0.42, -0.08, C.light);
  },
  soldering(b) {
    b.box(0.2, 0.13, 0.22, -0.18, 0.01, 0, C.sky);
    b.box(0.12, 0.05, 0.01, -0.18, 0.07, 0.111, "#3b0d0d");
    b.cyl(0.05, 0.05, 0.06, 0, 0.02, C.dark);
    b.rod(0.014, 0.24, 0.08, 0.13, 0.04, C.orange, [0.6, 0, -0.5]);
    b.box(0.22, 0.01, 0.16, 0.28, 0.0, 0.08, C.green);
    b.box(0.05, 0.02, 0.05, 0.27, 0.01, 0.08, C.black);
  },
  microscope(b) {
    b.box(0.26, 0.03, 0.26, 0, 0, 0, C.dark);
    b.cyl(0.018, 0.42, 0, 0.03, -0.09, C.light);
    b.box(0.05, 0.05, 0.16, 0, 0.32, -0.02, C.dark);
    b.cyl(0.035, 0.2, 0, 0.18, 0.05, C.black, 0.045);
    b.box(0.24, 0.16, 0.02, 0, 0.42, 0.03, C.black);
    b.box(0.21, 0.13, 0.01, 0, 0.435, 0.042, C.screen);
  },
  scale(b) {
    b.box(0.3, 0.07, 0.32, 0, 0, 0, C.white);
    b.box(0.27, 0.015, 0.2, 0, 0.075, -0.04, C.light);
    b.box(0.16, 0.04, 0.01, 0, 0.02, 0.161, "#123b2a");
  },
  case(b) {
    b.box(0.42, 0.2, 0.32, 0, 0, 0, C.black);
    b.box(0.43, 0.015, 0.33, 0, 0.12, 0, C.dark);
    b.box(0.14, 0.03, 0.03, 0, 0.13, 0.17, C.grey);
    b.box(0.05, 0.16, 0.05, 0.12, 0.2, 0, C.light);
    b.box(0.14, 0.06, 0.05, 0.12, 0.34, 0.01, C.sky);
  },
  printer_3d(b) {
    b.box(0.5, 0.08, 0.5, 0, 0, 0, C.black);
    for (const s of [-1, 1]) b.box(0.035, 0.56, 0.035, s * 0.22, 0.08, -0.05, C.dark);
    b.box(0.48, 0.035, 0.04, 0, 0.62, -0.05, C.dark);
    b.box(0.46, 0.03, 0.03, 0, 0.36, -0.03, C.light);
    b.box(0.07, 0.1, 0.07, 0.06, 0.29, 0.01, C.orange);
    b.box(0.3, 0.012, 0.3, 0, 0.1, 0.02, C.grey);
    b.cyl(0.05, 0.12, 0.02, 0.112, 0.02, C.green, 0.03);
    b.cylX(0.09, 0.06, -0.1, 0.75, -0.05, C.sky);
  },
  vinyl_cutter(b) {
    b.box(0.85, 0.14, 0.18, 0, 0.06, 0, C.white);
    b.box(0.14, 0.18, 0.2, -0.42, 0.04, 0, C.red);
    b.box(0.14, 0.18, 0.2, 0.42, 0.04, 0, C.red);
    b.cylX(0.05, 0.64, 0, 0.07, -0.14, C.sky);
    b.box(0.62, 0.006, 0.26, 0, 0.055, 0.17, C.sky, [0.12, 0, 0]);
  },
  telescope(b) {
    for (const a of [0, 2.09, 4.19])
      b.rod(0.018, 1.2, Math.sin(a) * 0.22, 0.56, Math.cos(a) * 0.22, C.light, [-Math.cos(a) * 0.38, 0, Math.sin(a) * 0.38]);
    b.box(0.12, 0.14, 0.12, 0, 1.08, 0, C.orange);
    b.rod(0.065, 0.95, 0, 1.32, 0.05, "#1c2f63", [1.15, 0, 0]);
    b.rod(0.078, 0.14, 0, 1.51, 0.48, C.black, [1.15, 0, 0]);
  },

  // Wall-mounted storage
  tool_wall(b, o) {
    b.box(2.4, 0.85, 0.04, 0, 1.2, -0.08, C.black);
    for (let i = 0; i < 4; i++) {
      b.box(0.04, 0.5, 0.03, -1.0 + i * 0.22, 1.35, -0.04, C.dark);
      b.box(0.14, 0.08, 0.05, -0.96 + i * 0.22, 1.85, -0.04, C.yellow);
    }
    for (let i = 0; i < 5; i++) b.ring(0.07, 0.016, 0.15 + i * 0.22, 1.72, -0.03, i % 2 ? C.red : C.sky);
    for (let i = 0; i < 4; i++) b.box(0.03, 0.24, 0.02, 0.2 + i * 0.25, 1.3, -0.04, [C.red, C.yellow, C.sky, C.orange][i]);
    b.box(1.8, 0.05, 0.05, 0, 1.09, 0.0, C.yellow);
    b.box(1.8, 0.8, 0.03, 0, 0.28, -0.02, C.light);
    bins(b, -0.82, 6, 6, o.color || C.red, 0.07);
    bins(b, 0.1, 6, 6, C.grey, 0.07);
  },
  bin_racks(b) {
    [C.green, C.grey, C.blue, C.blue].forEach((c, i) => {
      const x = -1.5 + i * 1.0;
      b.box(0.92, 0.95, 0.03, x, 0.25, -0.1, C.light);
      b.box(0.92, 0.05, 0.05, x, 1.2, -0.08, C.yellow);
      bins(b, x - 0.36, 7, 6, c);
      for (const s of [-1, 1]) b.box(0.04, 0.04, 0.4, x + s * 0.4, 0, 0.02, C.white);
      for (const s of [-1, 1]) b.box(0.04, 0.26, 0.04, x + s * 0.4, 0, -0.1, C.white);
    });
  },

  // Welding
  chop_saw(b) {
    b.box(0.32, 0.06, 0.5, 0, 0, 0, C.black);
    b.box(0.24, 0.08, 0.08, 0, 0.06, 0.12, C.dark);
    b.cylX(0.17, 0.03, 0, 0.27, 0.0, C.light);
    b.cylX(0.18, 0.05, 0, 0.32, -0.04, C.yellow);
    b.cylX(0.06, 0.22, 0.12, 0.3, -0.06, C.yellow);
    b.rod(0.018, 0.26, 0, 0.5, 0.12, C.black, [1.0, 0, 0]);
  },
  welder: (b, o) => welder(b, 0, o.color || C.red),
  welder_stand(b, o) {
    b.box(0.46, 0.04, 0.6, 0, 0.1, 0, C.black);
    b.box(0.46, 0.04, 0.6, 0, 0.52, 0, C.black);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(0.035, 0.56, 0.035, sx * 0.21, 0, sz * 0.28, C.black);
    welder(b, 0.56, o.color || C.red);
  },
  gas_cylinders(b) {
    b.box(0.72, 0.05, 0.4, 0, 0, 0, C.green);
    b.cyl(0.13, 0.75, -0.18, 0.05, 0, "#a4552a");
    b.ball(0.13, -0.18, 0.8, 0, "#a4552a");
    b.cyl(0.12, 1.25, 0.18, 0.05, 0, C.black);
    b.ball(0.12, 0.18, 1.3, 0, C.black);
    b.cyl(0.03, 0.12, -0.18, 0.9, 0, C.yellow);
    b.cyl(0.03, 0.12, 0.18, 1.4, 0, C.yellow);
    b.cylZ(0.045, 0.03, -0.18, 1.02, 0.05, C.white);
    b.cylZ(0.045, 0.03, 0.18, 1.52, 0.05, C.white);
    b.ring(0.2, 0.02, 0.1, 0.1, 0.32, "#d2475c", [HALF, 0, 0]);
  },

  // Pneumatics
  compressor(b) {
    b.cylX(0.19, 0.75, 0, 0.32, 0, C.black);
    b.ball(0.19, -0.375, 0.32, 0, C.black);
    b.ball(0.19, 0.375, 0.32, 0, C.black);
    b.box(0.26, 0.24, 0.24, -0.12, 0.5, 0, C.dark);
    b.cylX(0.1, 0.24, 0.17, 0.6, 0, C.grey);
    for (const s of [-1, 1]) b.cylX(0.1, 0.05, 0.28, 0.1, s * 0.18, C.dark);
    b.cylZ(0.035, 0.03, 0.32, 0.54, 0.1, C.white);
    b.box(0.5, 0.03, 0.03, 0, 0.8, 0, C.grey);
  },
  pneumatic_arm(b) {
    b.box(0.06, 0.8, 0.06, 0, 0, -0.32, C.dark);
    b.box(0.08, 0.08, 0.5, 0, 0.78, -0.1, C.black);
    b.cylZ(0.07, 0.1, 0, 0.8, 0.16, C.black);
    for (let i = 0; i < 9; i++) b.ring(0.035, 0.008, 0, 0.72 - i * 0.055, 0.14, i < 5 ? C.yellow : C.sky, [HALF, 0, 0]);
    b.box(0.07, 0.2, 0.06, 0, 0.03, 0.14, C.orange);
    b.cylX(0.035, 0.24, 0.08, 0.2, 0.14, C.dark);
    b.box(0.22, 0.09, 0.14, -0.34, 0, 0.05, C.green);
  },
  hydraulic_press(b) {
    for (const s of [-1, 1]) {
      b.box(0.08, 1.35, 0.1, s * 0.3, 0.05, 0, C.red);
      b.box(0.08, 0.06, 0.55, s * 0.3, 0, 0, C.red);
    }
    b.box(0.7, 0.12, 0.12, 0, 1.35, 0, C.red);
    b.box(0.66, 0.1, 0.16, 0, 0.5, 0, C.red);
    b.cyl(0.07, 0.4, 0, 0.98, 0, C.dark);
    b.cyl(0.035, 0.24, 0, 0.75, 0, C.light);
    b.cylZ(0.06, 0.04, 0.14, 1.55, 0, C.white);
    b.box(0.2, 0.05, 0.14, 0, 0.6, 0, C.grey);
  },

  // Woodwork & machining
  wood_lathe(b) {
    b.box(3.2, 0.05, 0.95, 0, 0, 0, C.white);
    b.box(0.42, 0.75, 0.38, -1.25, 0.05, 0, C.blue);
    b.box(0.34, 0.6, 0.34, 1.3, 0.05, 0, C.blue);
    b.box(2.95, 0.14, 0.24, 0, 0.72, 0, C.grey);
    b.box(0.46, 0.34, 0.32, -1.2, 0.86, 0, C.blue);
    b.cylX(0.17, 0.05, -1.48, 1.04, 0, C.sky);
    b.cylX(0.07, 0.12, -0.92, 1.04, 0, C.light);
    b.cylX(0.05, 1.5, -0.12, 1.04, 0, C.wood);
    b.box(0.26, 0.28, 0.2, 0.78, 0.86, 0, C.blue);
    b.cylX(0.12, 0.04, 1.0, 1.04, 0, C.sky);
    b.box(0.36, 0.05, 0.06, -0.1, 0.96, 0.18, C.dark);
    b.box(0.05, 0.12, 0.05, -0.1, 0.86, 0.18, C.dark);
    b.box(0.14, 0.18, 0.05, -1.2, 0.95, 0.18, C.white);
  },
  laser_cutter(b) {
    b.box(2.0, 0.55, 1.2, 0, 0.32, 0, C.white);
    for (const s of [-1, 1]) b.box(0.3, 0.32, 1.1, s * 0.8, 0, 0, C.white);
    b.box(1.75, 0.16, 1.0, -0.06, 0.86, -0.04, C.dark);
    b.box(0.62, 0.02, 0.5, -0.45, 1.015, 0, "#7fa8bf");
    b.box(0.62, 0.02, 0.5, 0.35, 1.015, 0, "#7fa8bf");
    b.box(1.7, 0.26, 0.02, -0.06, 0.52, 0.605, C.dark);
    b.box(0.3, 0.02, 0.04, -0.06, 0.62, 0.63, C.light);
    b.box(0.2, 0.05, 0.3, 0.89, 0.87, 0.35, C.black);
    b.box(0.14, 0.02, 0.18, 0.89, 0.915, 0.38, C.screen);
    b.cyl(0.03, 0.05, 0.89, 0.92, 0.22, C.red);
  },
  sewing(b) {
    b.box(1.15, 0.05, 0.6, 0, 0.74, 0, C.white);
    b.box(1.15, 0.03, 0.02, 0, 0.75, 0.3, C.red);
    for (const s of [-1, 1]) {
      b.box(0.05, 0.74, 0.06, s * 0.48, 0, 0, C.white);
      b.box(0.06, 0.05, 0.55, s * 0.48, 0, 0, C.white);
    }
    b.box(0.4, 0.03, 0.25, 0, 0.12, 0.05, C.red);
    b.box(0.46, 0.05, 0.18, 0, 0.79, 0, C.light);
    b.box(0.12, 0.26, 0.15, 0.18, 0.84, 0, C.white);
    b.box(0.44, 0.1, 0.14, 0, 1.04, 0, C.white);
    b.box(0.08, 0.17, 0.11, -0.2, 0.89, 0, C.white);
    b.cylX(0.07, 0.03, 0.27, 1.0, 0, C.dark);
    b.cyl(0.03, 0.09, 0.1, 1.14, 0, C.sky);
  },
  drill_press(b, o) {
    b.box(0.26, 0.04, 0.34, 0, 0, 0, C.dark);
    b.cyl(0.032, 0.62, 0, 0.04, -0.1, C.light);
    b.box(0.2, 0.025, 0.2, 0, 0.2, 0.04, C.grey);
    b.box(0.18, 0.2, 0.34, 0, 0.5, 0.0, o.color || C.red);
    b.box(0.2, 0.06, 0.38, 0, 0.7, -0.01, C.black);
    b.cyl(0.028, 0.12, 0, 0.38, 0.1, C.dark);
    b.cyl(0.007, 0.1, 0, 0.28, 0.1, C.light);
    b.rod(0.008, 0.28, 0.12, 0.55, 0.08, C.light, [0.9, 0, 0]);
  },
  mini_lathe(b) {
    b.box(0.85, 0.06, 0.28, 0, 0, 0, C.dark);
    b.box(0.78, 0.07, 0.14, 0, 0.06, 0, C.grey);
    b.box(0.22, 0.24, 0.22, -0.3, 0.06, 0, C.red);
    b.cylX(0.065, 0.07, -0.16, 0.22, 0, C.light);
    b.box(0.14, 0.08, 0.24, 0.04, 0.13, 0.02, C.black);
    b.box(0.12, 0.13, 0.12, 0.32, 0.12, 0, C.red);
    b.cylX(0.045, 0.02, 0.42, 0.2, 0, C.light);
    b.cyl(0.03, 0.42, 0.04, 0.2, -0.13, C.light);
    b.box(0.13, 0.24, 0.17, 0.04, 0.42, -0.04, C.red);
  },
  circular_saw(b) {
    b.box(0.32, 0.015, 0.2, 0, 0, 0, C.light);
    b.box(0.26, 0.12, 0.09, 0, 0.05, -0.02, C.yellow);
    b.cylZ(0.09, 0.02, 0.03, 0.09, 0.06, C.grey);
    b.box(0.22, 0.04, 0.05, -0.02, 0.2, -0.02, C.black);
    b.box(0.04, 0.06, 0.05, 0.07, 0.15, -0.02, C.black);
  },
  router(b) {
    b.cyl(0.1, 0.02, 0, 0, 0, C.dark);
    b.cyl(0.06, 0.2, 0, 0.06, 0, C.black);
    b.cyl(0.05, 0.05, 0, 0.26, 0, C.yellow);
    b.ball(0.035, -0.11, 0.12, 0, C.yellow);
    b.ball(0.035, 0.11, 0.12, 0, C.yellow);
    bins(b, -0.42, 1, 2, C.blue, -0.05);
  },
  anvil(b) {
    b.box(0.2, 0.05, 0.14, 0, 0, 0, C.dark);
    b.box(0.1, 0.08, 0.09, 0, 0.05, 0, C.dark);
    b.box(0.26, 0.06, 0.11, 0.02, 0.13, 0, C.grey);
    b.add(new THREE.ConeGeometry(0.045, 0.16, 14), -0.18, 0.16, 0, C.grey, [0, 0, HALF]);
  },
  height_gauge(b) {
    b.box(0.14, 0.05, 0.12, 0, 0, 0, C.dark);
    b.box(0.03, 0.48, 0.015, 0, 0.05, 0, C.light);
    b.box(0.08, 0.08, 0.04, 0, 0.26, 0.015, C.black);
    b.box(0.05, 0.03, 0.01, 0, 0.29, 0.036, C.screen);
    b.box(0.02, 0.015, 0.1, 0, 0.25, 0.08, C.light);
  },
  table_saw(b) {
    b.box(0.65, 0.35, 0.6, 0, 0.42, 0, C.yellow);
    b.box(0.85, 0.04, 0.72, 0, 0.77, 0, C.grey);
    b.cylX(0.13, 0.012, 0, 0.83, 0, C.white);
    b.box(0.04, 0.06, 0.7, 0.25, 0.81, 0, C.black);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(0.04, 0.44, 0.04, sx * 0.3, 0, sz * 0.26, C.black);
  },
  sander(b) {
    b.box(0.5, 0.05, 0.28, 0, 0, 0, C.black);
    b.box(0.2, 0.18, 0.2, -0.02, 0.05, 0, C.red);
    b.box(0.44, 0.09, 0.12, -0.05, 0.26, 0, C.dark);
    b.box(0.4, 0.012, 0.11, -0.05, 0.35, 0, C.wood);
    b.cylX(0.1, 0.025, 0.2, 0.18, 0, C.wood);
  },
  scroll_saw(b) {
    b.box(0.6, 0.06, 0.28, 0, 0, 0, C.black);
    b.box(0.34, 0.025, 0.3, -0.1, 0.2, 0, C.grey);
    b.box(0.12, 0.38, 0.14, 0.24, 0.06, 0, C.yellow);
    b.box(0.52, 0.07, 0.07, 0, 0.38, 0, C.yellow);
    b.box(0.06, 0.14, 0.07, -0.24, 0.3, 0, C.black);
    b.cyl(0.005, 0.12, -0.24, 0.2, 0, C.white);
  },
  bench_grinder(b) {
    b.box(0.2, 0.06, 0.18, 0, 0, 0, C.black);
    b.cylX(0.085, 0.24, 0, 0.15, 0, C.yellow);
    for (const s of [-1, 1]) {
      b.cylX(0.095, 0.04, s * 0.18, 0.15, 0, C.grey);
      b.cylX(0.102, 0.03, s * 0.18, 0.165, -0.01, C.black);
    }
  },
  hand_grinder(b) {
    b.cylX(0.036, 0.26, 0.04, 0.06, 0, C.yellow);
    b.cylX(0.04, 0.07, -0.12, 0.06, 0, C.dark);
    b.cyl(0.07, 0.012, -0.17, 0.01, 0, C.grey);
    b.cylZ(0.016, 0.13, -0.12, 0.07, 0.1, C.black);
  },
  cordless_drill(b) {
    b.box(0.13, 0.07, 0.1, 0, 0, 0, C.black);
    b.box(0.05, 0.14, 0.06, 0, 0.06, 0, C.yellow);
    b.cylX(0.042, 0.19, -0.02, 0.22, 0, C.yellow);
    b.cylX(0.028, 0.07, -0.15, 0.22, 0, C.black);
    b.cylX(0.006, 0.1, -0.22, 0.22, 0, C.light);
  },
  sheet_cutter(b) {
    b.box(0.55, 0.01, 0.34, 0, 0, 0, C.green);
    b.box(0.05, 0.03, 0.26, -0.16, 0.01, 0, C.orange, [0, 0.4, 0]);
    b.box(0.04, 0.025, 0.24, 0.02, 0.01, 0, C.red, [0, -0.3, 0]);
    b.box(0.36, 0.012, 0.035, 0.05, 0.01, 0.13, C.light);
  },
};

/** Build a shape by model name. Unknown names get a neutral box instead of failing. */
export function buildShape(name, options = {}) {
  const b = new Builder();
  const shape = SHAPES[name];
  if (shape) shape(b, options);
  else b.box(0.4, 0.4, 0.4, 0, 0, 0, options.color || C.grey);
  return b.build();
}
