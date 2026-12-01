// Vehicle Yard model (yard.ts draws it): the open-front garage with three bays, the service kiosk, the apron toward
// the hall and its lamp posts, built from the game-data layout (`VEHICLE_YARD`). Same builder, palette and materials as the
// hall. Yard frame: x = f (forward, out of the garage, toward the hall), y = up, z = r (right of someone looking along f).

import type { BufferGeometry, Vector3 } from "three/webgpu";
import { VEHICLE_YARD } from "@moon-cleanup/game-data";
import { sphereDrop } from "../lookdev/cap-geometry";
import {
  GLOW_CONST,
  GLOW_NIGHT,
  GlowBuilder,
  HallBuilder,
  rgb,
  type BakeFn,
  type Frame,
  type Rgb,
  type V3,
} from "./hall-builder";
import { LAMP, PAL, SHADOW_SKIRT_Y, serviceCounter } from "./hall-geometry";
import { SignBuilder } from "./hall-signs";

const Y = VEHICLE_YARD;
const W = Y.garageHalfWidthM;
const DEPTH = Y.garageDepthM;
const H = Y.garageHeightM;
const T = Y.wallThicknessM / 2;
const SUNK = -0.3;
/** Deck above the ground (the garage reaches past the dust-free pad, so a little more than the hall's). */
export const YARD_LIFT_M = 0.04;
const RIDGE = 5.95;
const FRONT = 1.1;
const BACK = -DEPTH - T - 0.15;
const ICE_LINE: Rgb = [0.42, 0.78, 1.02];
/**
 * The solid deck ends here (f): the Landing Apron plot in front of the yard (from f 1.16) carries dust the player must see
 * and sweep, so past this line there is no floor, paint or light pool, only slim posts. The kiosk patch runs further.
 */
export const YARD_DECK_F = 1;
export const YARD_KIOSK_PATCH = { f: 4.8, r0: -13.6, r1: -9.3 } as const;
/** Lamp posts at the deck's outer corners (game-data layout, solid in the sim): |r| and f. */
const YARD_LAMPS = { r: Math.abs(Y.lampPosts[0]!.r), f: [Y.lampPosts[0]!.f] };
/** Reflector stakes marking the drive lane toward the hall: |r| and f. */
const YARD_STAKES = { r: 3.6, f: [4, 7, 10, 13] } as const;

/** Frames: t along the wall, d outward. */
const FACE: Frame = { at: (t, y, d) => [d, y, t] }; // seen from the front (d = f)
const RIGHT: Frame = { at: (t, y, d) => [t, y, d] }; // t = f, d = r
const LEFT: Frame = { at: (t, y, d) => [t, y, -d] };
const REAR: Frame = { at: (t, y, d) => [-d, y, t] }; // outward = -f
/** Kiosk: d = metres behind the customer's standing point; t to the reader's right. */
const KIOSK: Frame = { at: (t, y, d) => [Y.kiosk.f - d, y, Y.kiosk.r - t] };

const bake: BakeFn = (x, y, z, nx, ny, nz, out: Vector3) => {
  const a = 0.2 * (0.8 + 0.2 * ny);
  out.set(a, a * 0.96, a * 0.9);
  const add = (lx: number, ly: number, lz: number, i: number, c: Rgb): void => {
    const dx = lx - x;
    const dy = ly - y;
    const dz = lz - z;
    const d2 = dx * dx + dy * dy + dz * dz;
    const k = ((dx * nx + dy * ny + dz * nz) / Math.sqrt(Math.max(d2, 1e-6)) + 0.25) / 1.25;
    if (k <= 0) return;
    const e = (i * k) / (d2 + 2);
    out.x += c[0] * e;
    out.y += c[1] * e;
    out.z += c[2] * e;
  };
  for (const b of Y.bays) add(b.f, 4.6, b.r, 4.2, [1, 0.88, 0.7]);
  if (y < 0.7) out.multiplyScalar(0.65 + (0.35 * Math.max(0, y)) / 0.7);
};
const bakeOut: BakeFn = (x, y, z, nx, ny, nz, out: Vector3) => {
  out.set(0, 0, 0);
  const add = (lx: number, ly: number, lz: number, i: number): void => {
    const dx = lx - x;
    const dy = ly - y;
    const dz = lz - z;
    const d2 = dx * dx + dy * dy + dz * dz;
    const k = (dx * nx + dy * ny + dz * nz) / Math.sqrt(Math.max(d2, 1e-6));
    if (k <= 0) return;
    const e = (i * k) / (d2 + 0.6);
    out.x += e;
    out.y += e * 0.74;
    out.z += e * 0.44;
  };
  for (const s of [-1, 1]) for (const f of [-7, -4, -1]) add(f, 2.9, s * (W + 0.9), 0.14);
  for (const r of [-5.7, 0, 5.7]) add(FRONT + 1.2, 6.2, r, 0.5);
  add(Y.kiosk.f + 0.6, 2.4, Y.kiosk.r, 1.1);
};

/** Wall with panels outside and inside; `t0..t1` is the clear run of the centre line. */
function wall(b: HallBuilder, f: Frame, t0: number, t1: number, d: number, cols: number): void {
  b.inside = 0;
  b.bake = bakeOut;
  b.rect(f, t0, t1, SUNK, H, d + T, 1, PAL.graphite);
  b.rect(f, t0, t1, SUNK, 0.5, d + T + 0.08, 1, PAL.graphiteDark);
  b.rect(f, t0, t1, 4.0, H, d + T + 0.06, 1, PAL.teal);
  b.rect(f, t0, t1, 3.9, 4.0, d + T + 0.02, 1, PAL.black, ICE_LINE);
  const step = (t1 - t0 - 0.6) / cols;
  for (let k = 0; k < cols; k++) {
    const a = t0 + 0.3 + step * k + 0.04;
    const c = t0 + 0.3 + step * (k + 1) - 0.04;
    b.panel(f, a, c, 0.64, 2.2, d + T, 1, 0.05, 0.05, PAL.ivory);
    b.panel(f, a, c, 2.28, 3.82, d + T, 1, 0.05, 0.05, PAL.ivory);
  }
  b.inside = 1;
  b.bake = bake;
  b.rect(f, t0, t1, SUNK, H, d - T, -1, PAL.graphite);
  for (let k = 0; k < cols; k++) {
    const a = t0 + 0.3 + step * k + 0.04;
    const c = t0 + 0.3 + step * (k + 1) - 0.04;
    b.panel(f, a, c, 0.4, 1.2, d - T, -1, 0.035, 0.035, PAL.tealDark);
    b.panel(f, a, c, 1.28, 4.3, d - T, -1, 0.035, 0.035, PAL.ivoryDim, 1, 3);
  }
  b.rect(f, t0, t1, 4.42, 4.54, d - T - 0.03, -1, PAL.black, LAMP.warm);
}

/** Block digits painted on the deck, 1.5 m tall, read from the lane. */
const SEGMENTS: Readonly<Record<number, readonly (readonly [number, number, number, number])[]>> = {
  1: [
    [0.28, 0, 0.52, 1.5],
    [0.08, 1.2, 0.28, 1.4],
  ],
  2: [
    [0, 1.26, 0.8, 1.5],
    [0.56, 0.87, 0.8, 1.26],
    [0, 0.63, 0.8, 0.87],
    [0, 0.24, 0.24, 0.63],
    [0, 0, 0.8, 0.24],
  ],
  3: [
    [0, 1.26, 0.8, 1.5],
    [0.56, 0.24, 0.8, 1.26],
    [0.16, 0.63, 0.56, 0.87],
    [0, 0, 0.8, 0.24],
  ],
};

/** Bay numbers run left to right for someone looking into the garage (from +r to -r). */
const bayNumber = (i: number): number => Y.bays.length - i;

function digit(b: HallBuilder, n: number, r: number, radius: number): void {
  // Reader stands in front (+f) looking at -f: up on the page = -f, right = -r.
  for (const [x0, y0, x1, y1] of SEGMENTS[n] ?? []) {
    const p = (x: number, y: number): V3 => {
      const f = -0.6 - y * 0.9;
      const z = r - (x - 0.4) * 1.1;
      return [f, sphereDrop(Math.hypot(f, z), radius) + YARD_LIFT_M + 0.012, z];
    };
    b.quad(p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1), [0, 1, 0], rgb(0xe6e2d4));
  }
}

function gables(b: HallBuilder): void {
  const n = Y.bays.length;
  const span = (2 * (W + T + 0.2)) / n;
  for (let k = 0; k < n; k++) {
    const r0 = -(W + T + 0.2) + span * k;
    const r1 = r0 + span;
    const mid = (r0 + r1) / 2;
    b.inside = 0;
    b.bake = bakeOut;
    // One curved pressure shell per service bay. The end caps, folded lip and
    // ceiling share the roof profile, so the arch holds together from inside.
    const profile = (u: number) => H + (RIDGE - H) * (1 - u * u);
    const normal = (u: number, sign: number): V3 => [0, sign, (sign * 4 * (RIDGE - H) * u) / span];
    for (let i = 0; i < 10; i++) {
      const u = i / 5 - 1,
        v = (i + 1) / 5 - 1;
      const a = mid + span * 0.5 * u,
        c = mid + span * 0.5 * v;
      const y = profile(u),
        z = profile(v);
      b.inside = 0;
      b.bake = bakeOut;
      b.quad(
        [BACK, y, a],
        [FRONT, y, a],
        [FRONT, z, c],
        [BACK, z, c],
        [0, 1, 0],
        k === 1 ? PAL.ivory : PAL.teal,
        null,
        1,
        1,
        [normal(u, 1), normal(u, 1), normal(v, 1), normal(v, 1)],
      );
      b.quad([FRONT, H, a], [FRONT, H, c], [FRONT, z, c], [FRONT, y, a], [1, 0, 0], PAL.tealDark);
      b.quad([BACK, H, c], [BACK, H, a], [BACK, y, a], [BACK, z, c], [-1, 0, 0], PAL.ivoryDim);
      b.quad(
        [FRONT + 0.01, y - 0.12, a],
        [FRONT + 0.01, z - 0.12, c],
        [FRONT + 0.01, z, c],
        [FRONT + 0.01, y, a],
        [1, 0, 0],
        PAL.amber,
      );
      b.inside = 1;
      b.bake = bake;
      b.quad(
        [BACK, y - 0.14, a],
        [FRONT, y - 0.14, a],
        [FRONT, z - 0.14, c],
        [BACK, z - 0.14, c],
        [0, -1, 0],
        PAL.ceiling,
        null,
        2,
        1,
        [normal(u, -1), normal(u, -1), normal(v, -1), normal(v, -1)],
      );
    }
    // Bay light: a long warm bar under each ridge.
    b.box(FACE, mid - 0.2, mid + 0.2, 5.0, 5.12, -8, -1, PAL.graphite, "tTY");
    b.quad(
      [-8, 5.0, mid - 0.2],
      [-1, 5.0, mid - 0.2],
      [-1, 5.0, mid + 0.2],
      [-8, 5.0, mid + 0.2],
      [0, -1, 0],
      PAL.black,
      LAMP.warm,
    );
  }
  b.inside = 0;
  b.bake = bakeOut;
  const e = W + T + 0.2;
  // Fascia beam across the open front, with Boreal's ice line and amber edge.
  b.box(FACE, -e, e, H - 0.62, H + 0.04, FRONT - 0.5, FRONT, PAL.teal, "tTyDd");
  b.rect(FACE, -e, e, H - 0.16, H - 0.06, FRONT + 0.01, 1, PAL.black, ICE_LINE);
  for (const bay of Y.bays) b.rect(FACE, bay.r - 1.0, bay.r + 1.0, H - 0.55, H - 0.42, FRONT + 0.01, 1, PAL.amber);
  for (const s of [-1, 1] as const) {
    const side = s > 0 ? RIGHT : LEFT;
    b.rect(side, BACK, FRONT, H - 0.2, H, e, 1, PAL.ivory);
    // Front pillars at the wall ends.
    b.box(
      FACE,
      Math.min(s * (W - 0.34), s * (W + 0.46)),
      Math.max(s * (W - 0.34), s * (W + 0.46)),
      SUNK,
      H - 0.4,
      -0.1,
      0.42,
      PAL.teal,
      "tTD",
    );
    for (let k = 0; k < 8; k++)
      b.rect(
        FACE,
        s * (W - 0.24),
        s * (W + 0.36),
        0.2 + k * 0.17,
        0.37 + k * 0.17,
        0.43,
        1,
        k % 2 ? PAL.black : PAL.amber,
      );
    b.rect(FACE, s * (W - 0.08), s * (W + 0.2), 2.0, 3.6, 0.43, 1, PAL.black, LAMP.warm);
  }
  // Post legs of the big sign board.
  for (const t of [-2.4, 2.4]) b.box(FACE, t - 0.08, t + 0.08, H, 6.5, FRONT - 0.1, FRONT + 0.02, PAL.graphite, "tTD");
  b.box(FACE, -3.3, 3.3, 6.28, 7.4, FRONT - 0.2, FRONT + 0.06, PAL.teal);
}

/** Workshop read: tool boards between the bays, tyre stack, tool chest, gantry hoist, charge posts. */
function workshop(b: HallBuilder): void {
  b.inside = 1;
  b.bake = bake;
  const wallF = -DEPTH + T;
  for (const r of [-2.85, 2.85]) {
    b.box(FACE, r - 1.0, r + 1.0, 1.3, 2.9, wallF, wallF + 0.1, PAL.graphiteDark, "tTyYD");
    b.box(FACE, r - 1.05, r + 1.05, 2.9, 3.0, wallF, wallF + 0.24, PAL.teal, "tTyYD");
    b.rect(FACE, r - 0.95, r + 0.95, 2.92, 2.97, wallF + 0.245, 1, PAL.black, LAMP.warm);
    // Spanners and a mallet.
    for (let k = 0; k < 5; k++) {
      const t = r - 0.72 + k * 0.36;
      const len = 0.5 + 0.12 * k;
      b.box(FACE, t - 0.03, t + 0.03, 2.7 - len, 2.7, wallF + 0.1, wallF + 0.16, rgb(0xa2abb0), "tTyYD");
      b.box(
        FACE,
        t - 0.09,
        t + 0.09,
        2.66,
        2.78,
        wallF + 0.1,
        wallF + 0.18,
        k % 2 ? PAL.amber : rgb(0xa2abb0),
        "tTyYD",
      );
      b.box(FACE, t - 0.07, t + 0.07, 2.62 - len, 2.72 - len, wallF + 0.1, wallF + 0.17, rgb(0xa2abb0), "tTyYD");
    }
    // Tool chest under the board.
    b.box(FACE, r - 0.8, r + 0.8, 0.12, 1.02, wallF, wallF + 0.62, PAL.teal, "tTYD");
    for (let k = 0; k < 3; k++)
      b.panel(FACE, r - 0.74, r + 0.74, 0.18 + k * 0.28, 0.42 + k * 0.28, wallF + 0.62, 1, 0.03, 0.03, PAL.ivory);
    b.box(FACE, r - 0.84, r + 0.84, 1.02, 1.08, wallF, wallF + 0.68, PAL.graphite, "tTYD");
  }
  // Gantry hoist across the bays, hook over the middle one.
  b.box(FACE, -W + T, W - T, 4.28, 4.5, -6.0, -5.7, PAL.amber);
  for (const r of [-W + T, W - T])
    b.box(
      FACE,
      Math.min(r, r - Math.sign(r) * 0.24),
      Math.max(r, r - Math.sign(r) * 0.24),
      0,
      4.28,
      -6.0,
      -5.7,
      PAL.graphite,
      "tTdD",
    );
  b.box(FACE, 1.6, 2.3, 4.02, 4.3, -6.08, -5.62, PAL.graphite);
  b.tube([-5.85, 4.02, 1.95], [-5.85, 3.3, 1.95], 0.03, 0.03, PAL.graphiteDark, 4);
  b.box(FACE, 1.82, 2.08, 3.12, 3.32, -5.93, -5.77, PAL.amber);
  // Tyre rack along the right wall.
  for (let k = 0; k < 3; k++)
    for (let j = 0; j < 2; j++) {
      const f = -2.2 - k * 1.25;
      const y = 0.58 + j * 1.2;
      b.tube([f, y, W - T], [f, y, W - T - 0.34], 0.5, 0.5, PAL.black, 10, true);
      b.tube([f, y, W - T - 0.34], [f, y, W - T - 0.36], 0.26, 0.24, j ? PAL.ivory : PAL.teal, 8, true);
    }
  // Charge posts along the left wall, one lit cell each.
  for (let k = 0; k < 3; k++) {
    const f = -2 - k * 2.2;
    b.box(LEFT, f - 0.3, f + 0.3, 0, 1.7, W - T - 0.34, W - T, PAL.ivory, "tTYd");
    b.rect(LEFT, f - 0.16, f + 0.16, 0.9, 1.5, W - T - 0.35, -1, PAL.black, LAMP.teal);
    b.box(LEFT, f - 0.34, f + 0.34, 0, 0.14, W - T - 0.4, W - T, PAL.graphiteDark, "tTYd");
  }
}

function kiosk(b: HallBuilder): void {
  // Open booth: counter, back wall with the rover screen, canopy on two posts, sign on the canopy's edge.
  b.inside = 1;
  b.bake = (x, y, z, nx, ny, nz, out: Vector3) => {
    const a = 0.24 * (0.8 + 0.2 * ny);
    out.set(a, a * 0.96, a * 0.88);
    const p = KIOSK.at(0, 2.5, 0.8);
    const dx = p[0] - x;
    const dy = p[1] - y;
    const dz = p[2] - z;
    const d2 = dx * dx + dy * dy + dz * dz;
    const k = Math.max(0, (dx * nx + dy * ny + dz * nz) / Math.sqrt(Math.max(d2, 1e-6)) + 0.25);
    const e = (1.5 * k) / (d2 + 1);
    out.x += e;
    out.y += e * 0.86;
    out.z += e * 0.62;
  };
  serviceCounter(b, KIOSK, 1.35, 0.8, 1.6, [0.35, 0.85, 1.3]);
  b.box(KIOSK, -1.7, 1.7, SUNK, 2.7, 2.2, 2.4, PAL.ivory, "tTdD");
  b.box(KIOSK, -1.4, 1.4, 1.2, 2.5, 2.12, 2.2, PAL.graphiteDark, "tTyYd");
  for (const s of [-1, 1] as const) {
    b.box(KIOSK, Math.min(s * 1.7, s * 1.84), Math.max(s * 1.7, s * 1.84), SUNK, 2.7, 0.5, 2.4, PAL.teal, "tTd");
    b.panel(
      KIOSK,
      Math.min(s * 1.7, s * 1.84) + 0.01,
      Math.max(s * 1.7, s * 1.84) - 0.01,
      0.3,
      2.5,
      0.5,
      -1,
      0.02,
      0.02,
      PAL.teal,
    );
  }
  b.box(KIOSK, -2.1, 2.1, 2.7, 2.86, 0.3, 2.6, PAL.tealDark);
  b.box(KIOSK, -2.1, 2.1, 2.86, 3.5, 0.34, 0.5, PAL.teal, "tTYdD");
  b.quad(
    KIOSK.at(-1.3, 2.695, 0.8),
    KIOSK.at(1.3, 2.695, 0.8),
    KIOSK.at(1.3, 2.695, 1.0),
    KIOSK.at(-1.3, 2.695, 1.0),
    [0, -1, 0],
    PAL.black,
    LAMP.warm,
  );
  // Counter dressing: spare wheel and key board.
  b.tube(KIOSK.at(0.9, 1.1, 1.2), KIOSK.at(0.9, 1.32, 1.2), 0.28, 0.28, PAL.black, 9, true);
  b.tube(KIOSK.at(0.9, 1.32, 1.2), KIOSK.at(0.9, 1.34, 1.2), 0.14, 0.12, PAL.teal, 7, true);
  b.box(KIOSK, -1.0, -0.4, 1.09, 1.5, 1.3, 1.36, PAL.graphite, "tTYd");
  b.rect(KIOSK, -0.95, -0.45, 1.14, 1.46, 1.295, -1, PAL.black, [0.2, 0.55, 0.8]);
}

function lampPosts(b: HallBuilder): void {
  b.inside = 0;
  b.bake = bakeOut;
  for (const f of YARD_LAMPS.f)
    for (const s of [-1, 1]) {
      const r = s * YARD_LAMPS.r;
      const g = -0.05 - (f * f + r * r) / 4000;
      b.tube([f, g, r], [f, g + 0.4, r], 0.24, 0.16, PAL.graphiteDark, 6, true);
      b.tube([f, g + 0.3, r], [f, 4.0, r], 0.07, 0.055, PAL.teal, 6);
      b.box(RIGHT, f - 0.16, f + 0.16, 3.98, 4.14, r - (s > 0 ? 0.95 : 0.1), r + (s > 0 ? 0.1 : 0.95), PAL.ivory);
      const in0 = r - s * 0.9;
      const in1 = r - s * 0.2;
      b.quad(
        [f - 0.13, 3.975, in0],
        [f + 0.13, 3.975, in0],
        [f + 0.13, 3.975, in1],
        [f - 0.13, 3.975, in1],
        [0, -1, 0],
        PAL.black,
        LAMP.warm,
      );
      b.tube([f, 2.0, r], [f, 2.12, r], 0.1, 0.1, PAL.black, 6, false, [0.42, 0.78, 1.02]);
    }
}

/** Slim lane markers: teal rod, amber reflector band, lit cap. */
function laneStakes(b: HallBuilder, radius: number): void {
  b.inside = 0;
  b.bake = bakeOut;
  for (const f of YARD_STAKES.f)
    for (const s of [-1, 1]) {
      const r = s * YARD_STAKES.r;
      const g = sphereDrop(Math.hypot(f, r), radius);
      b.tube([f, g - 0.3, r], [f, g + 0.86, r], 0.035, 0.03, PAL.teal, 5);
      b.tube([f, g + 0.6, r], [f, g + 0.74, r], 0.045, 0.045, PAL.amber, 5);
      b.tube([f, g + 0.86, r], [f, g + 0.94, r], 0.045, 0.04, PAL.black, 5, true, LAMP.amber);
    }
}

/** Garage, kiosk and lamps in one vertex-lit piece. */
export function buildYard(radius: number): BufferGeometry {
  const b = new HallBuilder();
  // Contract centre lines: back f = -DEPTH (r -W..W), sides r = +-W (f -DEPTH..0).
  wall(b, REAR, -W - T, W + T, DEPTH, 8);
  wall(b, RIGHT, -DEPTH, 0.05, W, 4);
  wall(b, LEFT, -DEPTH, 0.05, W, 4);
  gables(b);
  workshop(b);
  b.inside = 1;
  b.bake = bake;
  Y.bays.forEach((bay, i) => digit(b, bayNumber(i), bay.r, radius));
  kiosk(b);
  lampPosts(b);
  laneStakes(b, radius);
  return b.build();
}

/** Shadow caster of Medium and up: walls, roof, kiosk canopy. */
export function buildYardShadow(): BufferGeometry {
  const b = new HallBuilder();
  b.box(REAR, -W - T, W + T, SHADOW_SKIRT_Y, H, DEPTH - T, DEPTH + T, PAL.black);
  b.box(RIGHT, -DEPTH, 0, SHADOW_SKIRT_Y, H, W - T, W + T, PAL.black);
  b.box(LEFT, -DEPTH, 0, SHADOW_SKIRT_Y, H, W - T, W + T, PAL.black);
  const e = W + T + 0.2;
  b.box(FACE, -e, e, H - 0.1, H + 0.6, BACK, FRONT, PAL.black);
  b.box(FACE, -3.3, 3.3, 6.28, 7.4, FRONT - 0.2, FRONT + 0.06, PAL.black);
  b.box(KIOSK, -1.84, 1.84, SHADOW_SKIRT_Y, 2.8, 2.2, 2.4, PAL.black);
  b.box(KIOSK, -2.1, 2.1, 2.7, 2.86, 0.3, 2.6, PAL.black);
  b.box(KIOSK, -1.35, 1.35, SHADOW_SKIRT_Y, 1.1, 0.8, 1.6, PAL.black);
  for (const f of YARD_LAMPS.f)
    for (const s of [-1, 1])
      b.tube([f, SHADOW_SKIRT_Y, s * YARD_LAMPS.r], [f, 4, s * YARD_LAMPS.r], 0.07, 0.07, PAL.black, 4);
  return b.build();
}

/** Additive light: garage mouth spill on the deck, lamp cones. */
export function buildYardGlow(radius: number): BufferGeometry {
  const g = new GlowBuilder();
  const ground = (f: number, r: number): V3 => [f, sphereDrop(Math.hypot(f, r), radius) + YARD_LIFT_M + 0.02, r];
  const warm = (k: number): Rgb => [k, 0.72 * k, 0.42 * k];
  const zero: Rgb = [0, 0, 0];
  // Light lying on the apron in front of the open bays.
  const rows: readonly [number, number, number][] = [
    [0.3, 8.7, 0.16],
    [0.6, 8.8, 0.1],
    [YARD_DECK_F, 8.9, 0],
  ];
  for (let i = 0; i + 1 < rows.length; i++) {
    const [f0, h0, a0] = rows[i]!;
    const [f1, h1, a1] = rows[i + 1]!;
    g.quad(
      [ground(f0, -h0), ground(f0, h0), ground(f1, h1), ground(f1, -h1)],
      [warm(a0), warm(a0), warm(a1), warm(a1)],
      GLOW_NIGHT,
    );
  }
  for (const f of YARD_LAMPS.f)
    for (const s of [-1, 1]) {
      const r = s * (YARD_LAMPS.r - 0.55);
      const n = 8;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        const c = ((k + 1) / n) * Math.PI * 2;
        const p = (ang: number, rad: number, y: number): V3 => [f + Math.cos(ang) * rad, y, r + Math.sin(ang) * rad];
        g.quad(
          [p(a, 0.2, 3.95), p(c, 0.2, 3.95), p(c, 1.0, 0.4), p(a, 1.0, 0.4)],
          [warm(0.05), warm(0.05), zero, zero],
          GLOW_NIGHT,
        );
      }
    }
  // Faint glow at the mouth of the bays, so the open front reads lit by day too.
  const lip: Rgb = [0.014, 0.011, 0.007];
  g.quad(
    [
      [0.2, 0.1, -W + T],
      [0.2, 0.1, W - T],
      [0.2, 4.3, W - T],
      [0.2, 4.3, -W + T],
    ],
    [zero, zero, lip, lip],
    GLOW_CONST,
  );
  return g.build();
}

/** Yard signs: the big board, bay numbers on the gables and back wall, kiosk sign and screen. */
export function buildYardSigns(): BufferGeometry {
  const s = new SignBuilder();
  s.onFrame("yard", FACE, -3.2, 3.2, 6.34, 7.34, FRONT + 0.07, 1);
  Y.bays.forEach((bay, i) => {
    const id = (["bay1", "bay2", "bay3"] as const)[bayNumber(i) - 1];
    if (!id) return;
    s.onFrame(id, FACE, bay.r - 0.36, bay.r + 0.36, 5.0, 5.8, FRONT + 0.02, 1);
    s.onFrame(id, FACE, bay.r - 0.65, bay.r + 0.65, 2.5, 3.95, -DEPTH + T + 0.05, 1);
  });
  s.onFrame("yard", KIOSK, -2.0, 2.0, 2.89, 3.47, 0.33, -1);
  s.onFrame("blueprint", KIOSK, -1.0, 1.0, 1.24, 2.46, 2.11, -1);
  return s.build();
}

/** Deck: garage floor, a short apron and the kiosk patch, following the moon's curve. Nothing past `YARD_DECK_F` but the patch. */
export function buildYardFloor(radius: number): BufferGeometry {
  const b = new HallBuilder();
  const p = (f: number, r: number): V3 => [f, sphereDrop(Math.hypot(f, r), radius) + YARD_LIFT_M, r];
  const slab = (f0: number, f1: number, r0: number, r1: number, nu: number): void =>
    b.quad(p(f0, r0), p(f0, r1), p(f1, r1), p(f1, r0), [0, 1, 0], PAL.graphite, null, nu, 1);
  const k = YARD_KIOSK_PATCH;
  // Inside the garage the deck ends under the walls' centre lines, so none of its lit edge shows along their outer foot.
  const rows = [-DEPTH, -6, -3, 0];
  for (let i = 0; i + 1 < rows.length; i++) slab(rows[i]!, rows[i + 1]!, -W, W, 6);
  slab(0, YARD_DECK_F, -9.3, 9.3, 6);
  slab(0.6, YARD_DECK_F, k.r0, k.r1, 2);
  slab(YARD_DECK_F, k.f, k.r0, k.r1, 2);
  return b.build();
}
