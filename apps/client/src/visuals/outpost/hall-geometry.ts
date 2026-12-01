// CleanUp Crew HQ model (hall.ts draws it): the enclosed octagonal home base built from the game-data layout (`BASE_HALL`,
// `baseHallWalls`), so walls, doorways and counters stand exactly where the sim collides and the shops open.
//
// Four merged pieces, one draw each: shell (walls, portals, buttresses, roof), interior (shop stations, rafters, lamps),
// light (additive: skylights, light curtains, hologram, door spill) and signs. `buildHallShellFar` is the distant stand-in,
// `buildHallShadow` the plain closed shadow caster of Medium and up.

import type { BufferGeometry, Vector3 } from "three/webgpu";
import { BASE_HALL, baseHallWalls, type BaseCounterKind, type BaseWallSegment } from "@moon-cleanup/game-data";
import {
  GLOW_CONST,
  GLOW_NIGHT,
  GLOW_SPIN,
  GlowBuilder,
  HallBuilder,
  rgb,
  sideFrame,
  type BakeFn,
  type Frame,
  type Rgb,
  type V3,
} from "./hall-builder";
import { COUNTER_ACCENT, SignBuilder } from "./hall-signs";
import { sphereDrop } from "../lookdev/cap-geometry";

export const PAL = {
  ivory: rgb(0xdfeeea),
  ivoryDim: rgb(0xa7c2c7),
  teal: rgb(0x168b99),
  tealDark: rgb(0x215270),
  graphite: rgb(0x3d506c),
  graphiteDark: rgb(0x212f4a),
  ceiling: rgb(0x889bb1),
  amber: rgb(0xff995c),
  black: rgb(0x14181a),
} as const;
/** Emitters (display rgb). */
export const LAMP = {
  warm: [1.5, 1.14, 0.72] as Rgb,
  warmSoft: [0.95, 0.68, 0.38] as Rgb,
  ice: [0.75, 1.25, 1.6] as Rgb,
  teal: [0.35, 1.35, 1.25] as Rgb,
  amber: [1.6, 0.85, 0.2] as Rgb,
  red: [1.7, 0.2, 0.12] as Rgb,
} as const;

const TAN = Math.tan(Math.PI / 8);
const A = BASE_HALL.apothemM;
const HALF_T = BASE_HALL.wallThicknessM / 2;
/** Apothems of the wall faces. */
export const HALL_OUTER_M = A + HALF_T;
export const HALL_INNER_M = A - HALF_T;
const WALL_H = BASE_HALL.wallHeightM;
const DOOR_HALF = BASE_HALL.doorWidthM / 2;
const DOOR_H = BASE_HALL.doorHeightM;
const PEAK = BASE_HALL.roofPeakM;
/** Walls start below the floor: the moon drops 3.6 cm over the hall's radius. */
const SUNK = -0.2;
/**
 * Shadow proxies reach this far below the ground. The shadow kernel of the outer cascades is up to 0.8 m tall in the light's
 * view (Medium): at a low sun a proxy that ended just under the ground let its lower taps look beneath the wall, and the
 * foot of every wall showed a thin lit line. Nothing below the ground receives, so the skirt itself is never seen.
 */
export const SHADOW_SKIRT_Y = -2;
/** Roof: eave and ring of the slopes (apothem, height), ceiling below the outer skin, skylight cut-out along a slope. */
const EAVE = [12.35, WALL_H] as const;
const RING = [4.6, 6.5] as const;
const ROOF_T = 0.2;
const SKY_S = [0.3, 0.78] as const;
const SKY_HALF = 1.35;
const DRUM_TOP = 6.82;

/** Side (0 = north, clockwise) of each counter's wall. */
export const COUNTER_SIDE: Readonly<Record<BaseCounterKind, number>> = {
  sweeper_rack: 1,
  upgrade_bench: 3,
  vehicle_bay: 5,
  promotions_board: 7,
};
/** Vehicle bay hologram: distance from the centre along its side, and height of the rover's wheels. */
export const HOLO_D = 10.4;
export const HOLO_Y = 1.0;

const accent = (kind: BaseCounterKind): Rgb => rgb(COUNTER_ACCENT[kind]);
const scale = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k];

interface BakeLight {
  readonly p: V3;
  readonly c: Rgb;
  readonly i: number;
}

function bakeFrom(ambient: Rgb, lights: readonly BakeLight[], soft: number, floorAo: boolean): BakeFn {
  return (x, y, z, nx, ny, nz, out: Vector3) => {
    const a = 0.8 + 0.2 * ny;
    out.set(ambient[0] * a, ambient[1] * a, ambient[2] * a);
    for (const l of lights) {
      const dx = l.p[0] - x;
      const dy = l.p[1] - y;
      const dz = l.p[2] - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      const inv = 1 / Math.sqrt(Math.max(d2, 1e-6));
      const wrap = ((dx * nx + dy * ny + dz * nz) * inv + 0.25) / 1.25;
      if (wrap <= 0) continue;
      const e = (l.i * wrap) / (d2 + soft);
      out.x += l.c[0] * e;
      out.y += l.c[1] * e;
      out.z += l.c[2] * e;
    }
    if (floorAo) out.multiplyScalar(y < 0.7 ? 0.62 + (0.38 * Math.max(0, y)) / 0.7 : 1);
  };
}

/** Light inside the hall: the lantern, a warm cove lamp per doorway, an accent lamp per shop. */
export const insideBake: BakeFn = (() => {
  const lights: BakeLight[] = [{ p: [0, 5.6, 0], c: [1, 0.9, 0.74], i: 8 }];
  for (const side of [0, 2, 4, 6]) lights.push({ p: sideFrame(side).at(0, 3.5, 10.6), c: [1, 0.8, 0.55], i: 1.3 });
  for (const kind of Object.keys(COUNTER_SIDE) as BaseCounterKind[]) {
    const c = accent(kind);
    lights.push({
      p: sideFrame(COUNTER_SIDE[kind]).at(0, 3.1, 9.7),
      c: [0.55 + 0.45 * c[0], 0.55 + 0.45 * c[1], 0.55 + 0.45 * c[2]],
      i: 3.2,
    });
  }
  return bakeFrom([0.27, 0.262, 0.245], lights, 2.6, true);
})();

/** Light outside: only the warm lamps over the doorways (the sun and the Earth do the rest). */
const outsideBake: BakeFn = (() => {
  const lights: BakeLight[] = [];
  for (const side of [0, 2, 4, 6]) {
    lights.push({ p: sideFrame(side).at(0, 3.9, 13.4), c: [1, 0.74, 0.44], i: 0.55 });
    for (const t of [-4.2, 4.2]) lights.push({ p: sideFrame(side).at(t, 2.4, 13.0), c: [1, 0.74, 0.44], i: 0.16 });
  }
  for (const side of [1, 3, 5, 7])
    for (const t of [-3.3, 0, 3.3]) lights.push({ p: sideFrame(side).at(t, 2.9, 12.9), c: [1, 0.74, 0.44], i: 0.12 });
  return bakeFrom([0, 0, 0], lights, 0.35, false);
})();

/** Side index and t range of a contract wall run. */
export function wallRunOf(w: BaseWallSegment): { side: number; t0: number; t1: number } {
  const me = (w.e0 + w.e1) / 2;
  const mn = (w.n0 + w.n1) / 2;
  // The wall's outward normal is perpendicular to the run, away from the centre.
  let ne = w.n1 - w.n0;
  let nn = -(w.e1 - w.e0);
  if (ne * me + nn * mn < 0) {
    ne = -ne;
    nn = -nn;
  }
  const side = (Math.round(Math.atan2(ne, nn) / (Math.PI / 4)) + 8) % 8;
  const a = (side * Math.PI) / 4;
  const t = (e: number, n: number): number => e * Math.cos(a) - n * Math.sin(a);
  return { side, t0: t(w.e0, w.n0), t1: t(w.e1, w.n1) };
}

const CORNER_T = A * TAN;
/** t of a run end on the face at apothem `d` (the octagon corners mitre; doorway ends stay put). */
const faceT = (t: number, d: number): number => (Math.abs(Math.abs(t) - CORNER_T) < 1e-6 ? Math.sign(t) * d * TAN : t);

/** A wraparound glazed cabin window. Horizontal strips follow the rounded ends;
 * the lighter top edge reads as reflected sky at both shell detail levels. */
function observationWindow(b: HallBuilder, f: Frame, left: number, right: number, distant: boolean): void {
  const cy = 2.42;
  const radius = 0.65;
  const centreHalf = (right - left) / 2 - radius - 0.14;
  const centre = (left + right) / 2;
  const d = HALL_OUTER_M + 0.115;
  const cuts = distant ? 4 : 8;
  for (let i = 0; i < cuts; i++) {
    const lo = (i / cuts - 0.5) * Math.PI;
    const hi = ((i + 1) / cuts - 0.5) * Math.PI;
    const l = centreHalf + radius * Math.cos(lo);
    const h = centreHalf + radius * Math.cos(hi);
    const y0 = cy + radius * Math.sin(lo);
    const y1 = cy + radius * Math.sin(hi);
    // Letterbox reflection: teal horizon, dark upper sky and a cool catchlight.
    const glass = i === cuts - 1 ? rgb(0x87d8df) : i < cuts / 2 ? rgb(0x207889) : rgb(0x234367);
    b.quad(
      f.at(centre - l, y0, d),
      f.at(centre + l, y0, d),
      f.at(centre + h, y1, d),
      f.at(centre - h, y1, d),
      f.at(0, 0, 1),
      glass,
    );
  }
  for (const t of [-2.15, 2.15])
    b.rect(f, t - 0.05, t + 0.05, cy - radius, cy + radius, d + 0.012, 1, PAL.graphiteDark);
}

function wallRun(b: HallBuilder, side: number, t0: number, t1: number): void {
  const f = sideFrame(side);
  const diagonal = side % 2 === 1;
  const o0 = faceT(t0, HALL_OUTER_M);
  const o1 = faceT(t1, HALL_OUTER_M);
  const i0 = faceT(t0, HALL_INNER_M);
  const i1 = faceT(t1, HALL_INNER_M);
  // Outside: graphite core, kick band, ivory panels, teal fascia with Boreal's ice line.
  b.inside = 0;
  b.bake = outsideBake;
  b.rect(f, o0, o1, SUNK, 3.62, HALL_OUTER_M, 1, PAL.graphite);
  b.rect(f, o0, o1, SUNK, 0.5, HALL_OUTER_M + 0.1, 1, PAL.graphiteDark);
  b.quad(
    f.at(o0, 0.5, HALL_OUTER_M + 0.1),
    f.at(o1, 0.5, HALL_OUTER_M + 0.1),
    f.at(o1, 0.58, HALL_OUTER_M),
    f.at(o0, 0.58, HALL_OUTER_M),
    [0, 1, 0],
    PAL.teal,
  );
  b.rect(f, o0, o1, 3.72, WALL_H, HALL_OUTER_M + 0.06, 1, PAL.teal, null, diagonal ? 4 : 1, 1);
  b.rect(f, o0, o1, 3.62, 3.72, HALL_OUTER_M + 0.02, 1, PAL.black, [0.42, 0.78, 1.02]);
  const p0 = o0 + (Math.abs(o0) > 4.9 ? 0.42 : 0.5);
  const p1 = o1 - (Math.abs(o1) > 4.9 ? 0.42 : 0.5);
  b.panel(f, p0, p1, 0.64, 3.54, HALL_OUTER_M, 1, 0.16, 0.1, PAL.ivory, 2, 2);
  if (diagonal) observationWindow(b, f, p0, p1, false);
  // Inside: ivory panels over a graphite core, teal kick and fascia, warm cove light. The wall behind a shop is its accent.
  b.inside = 1;
  b.bake = insideBake;
  b.rect(f, i0, i1, SUNK, 3.55, HALL_INNER_M, -1, PAL.graphite);
  b.rect(f, i0, i1, SUNK, 0.28, HALL_INNER_M - 0.03, -1, PAL.tealDark, null, diagonal ? 4 : 1, 1);
  b.rect(f, i0, i1, 3.55, 4.32, HALL_INNER_M - 0.03, -1, PAL.teal, null, diagonal ? 6 : 1, 1);
  b.rect(f, i0, i1, 4.32, 4.44, HALL_INNER_M - 0.04, -1, PAL.black, LAMP.warm);
  b.rect(f, i0, i1, 4.44, WALL_H + 0.1, HALL_INNER_M, -1, PAL.graphite);
  const q0 = i0 + (Math.abs(i0) > 4.8 ? 0.34 : 0.3);
  const q1 = i1 - (Math.abs(i1) > 4.8 ? 0.34 : 0.3);
  const kind = (Object.keys(COUNTER_SIDE) as BaseCounterKind[]).find((c) => COUNTER_SIDE[c] === side);
  const inCols = diagonal ? 6 : 1;
  const inStep = (q1 - q0) / inCols;
  for (let k = 0; k < inCols; k++) {
    const a = q0 + inStep * k + 0.03;
    const c = q0 + inStep * (k + 1) - 0.03;
    const tint = kind !== undefined && k > 0 && k < inCols - 1 ? scale(accent(kind), 0.9) : PAL.ivory;
    b.panel(f, a, c, 0.36, 1.06, HALL_INNER_M, -1, 0.035, 0.035, PAL.ivoryDim, 1, 1);
    b.panel(f, a, c, 1.12, 3.46, HALL_INNER_M, -1, 0.035, 0.035, tint, 1, 3);
  }
}

/** Doorway: jamb linings with the light-curtain emitters, teal portal outside, hazard blocks, header. */
function doorway(b: HallBuilder, side: number): void {
  const f = sideFrame(side);
  const jamb = DOOR_HALF;
  for (const s of [-1, 1] as const) {
    b.inside = 1;
    b.bake = insideBake;
    // Lining across the wall's thickness.
    const toward = f.at(-s, 0, 0);
    b.quad(
      f.at(s * jamb, SUNK, HALL_INNER_M),
      f.at(s * jamb, SUNK, HALL_OUTER_M + 0.22),
      f.at(s * jamb, DOOR_H, HALL_OUTER_M + 0.22),
      f.at(s * jamb, DOOR_H, HALL_INNER_M),
      toward,
      PAL.ivoryDim,
      null,
      1,
      3,
    );
    for (const d of [HALL_INNER_M + 0.16, HALL_OUTER_M - 0.06]) {
      const e = s * (jamb - 0.012);
      b.quad(
        f.at(e, 0.12, d),
        f.at(e, 0.12, d + 0.09),
        f.at(e, DOOR_H - 0.1, d + 0.09),
        f.at(e, DOOR_H - 0.1, d),
        toward,
        PAL.black,
        LAMP.ice,
      );
    }
    // Inside trim.
    b.rect(f, s * jamb, s * (jamb + 0.28), 0, DOOR_H + 0.28, HALL_INNER_M - 0.045, -1, PAL.teal, null, 1, 3);
    // Portal outside: chunky teal leg with a chamfered face, hazard blocks low on it, lamp high on it.
    b.inside = 0;
    b.bake = outsideBake;
    const lo = Math.min(s * jamb, s * (jamb + 0.46));
    const hi = Math.max(s * jamb, s * (jamb + 0.46));
    b.box(f, lo, hi, SUNK, DOOR_H + 0.5, HALL_OUTER_M, HALL_OUTER_M + 0.22, PAL.teal, s > 0 ? "T" : "t");
    b.panel(f, lo, hi, SUNK, DOOR_H + 0.5, HALL_OUTER_M + 0.22, 1, 0.08, 0.08, PAL.teal, 1, 3);
    for (let k = 0; k < 8; k++)
      b.rect(
        f,
        lo + 0.1,
        hi - 0.1,
        0.2 + k * 0.17,
        0.2 + (k + 1) * 0.17,
        HALL_OUTER_M + 0.31,
        1,
        k % 2 ? PAL.black : PAL.amber,
      );
    b.rect(f, lo + 0.14, hi - 0.14, 2.5, 3.3, HALL_OUTER_M + 0.31, 1, PAL.black, LAMP.warm);
  }
  // Header: underside with a warm downlight bar, outside band, inside trim.
  b.inside = 1;
  b.bake = insideBake;
  b.quad(
    f.at(-jamb, DOOR_H, HALL_INNER_M),
    f.at(jamb, DOOR_H, HALL_INNER_M),
    f.at(jamb, DOOR_H, HALL_OUTER_M + 0.22),
    f.at(-jamb, DOOR_H, HALL_OUTER_M + 0.22),
    [0, -1, 0],
    PAL.graphite,
  );
  b.quad(
    f.at(-jamb + 0.3, DOOR_H - 0.01, A - 0.1),
    f.at(jamb - 0.3, DOOR_H - 0.01, A - 0.1),
    f.at(jamb - 0.3, DOOR_H - 0.01, A + 0.1),
    f.at(-jamb + 0.3, DOOR_H - 0.01, A + 0.1),
    [0, -1, 0],
    PAL.black,
    LAMP.warm,
  );
  b.rect(f, -jamb, jamb, DOOR_H, 3.8, HALL_INNER_M - 0.045, -1, PAL.teal);
  b.rect(f, -jamb, jamb, 3.8, 4.32, HALL_INNER_M - 0.03, -1, PAL.teal, null, 3, 1);
  b.rect(f, -jamb, jamb, 4.32, 4.44, HALL_INNER_M - 0.04, -1, PAL.black, LAMP.warm);
  b.rect(f, -jamb, jamb, 4.44, WALL_H + 0.1, HALL_INNER_M, -1, PAL.graphite);
  b.inside = 0;
  b.bake = outsideBake;
  b.rect(f, -jamb, jamb, DOOR_H, WALL_H, HALL_OUTER_M + 0.06, 1, PAL.teal, null, 3, 1);
  b.box(f, -jamb - 0.46, jamb + 0.46, DOOR_H, DOOR_H + 0.5, HALL_OUTER_M, HALL_OUTER_M + 0.34, PAL.ivory, "tTyYD");
  b.rect(f, -jamb + 0.2, jamb - 0.2, DOOR_H + 0.16, DOOR_H + 0.28, HALL_OUTER_M + 0.35, 1, PAL.black, LAMP.warm);
  entryCanopy(b, f);
}

/** Shallow arched sunshade above the open airlock. Its lip frames the door from the apron. */
function entryCanopy(b: HallBuilder, f: Frame, segments = 8): void {
  const front = HALL_OUTER_M + 0.92;
  const back = HALL_OUTER_M - 0.28;
  for (let i = 0; i < segments; i++) {
    const a = (Math.PI * i) / segments,
      c = (Math.PI * (i + 1)) / segments;
    const x0 = -3.18 * Math.cos(a),
      x1 = -3.18 * Math.cos(c);
    const y0 = WALL_H - 0.17 + 0.62 * Math.sin(a),
      y1 = WALL_H - 0.17 + 0.62 * Math.sin(c);
    b.quad(f.at(x0, y0, back), f.at(x1, y1, back), f.at(x1, y1, front), f.at(x0, y0, front), [0, 1, 0], PAL.ivory);
    b.quad(
      f.at(x0, y0, front),
      f.at(x1, y1, front),
      f.at(x1, y1 - 0.15, front),
      f.at(x0, y0 - 0.15, front),
      f.at(0, 0, 1),
      PAL.amber,
    );
    b.quad(
      f.at(x0, y0 - 0.15, front),
      f.at(x1, y1 - 0.15, front),
      f.at(x1, y1 - 0.15, back),
      f.at(x0, y0 - 0.15, back),
      [0, -1, 0],
      PAL.tealDark,
    );
  }
}

/** Point on the roof skin: side frame, s = 0 at the eave .. 1 at the ring, `u` metres along the wall. */
function roofPoint(f: Frame, s: number, u: number, drop: number): V3 {
  return f.at(u, EAVE[1] + (RING[1] - EAVE[1]) * s - drop, EAVE[0] + (RING[0] - EAVE[0]) * s);
}
const roofHalf = (s: number): number => (EAVE[0] + (RING[0] - EAVE[0]) * s) * TAN;

type Quad4 = readonly [V3, V3, V3, V3];
/** The four pieces of a slope around its skylight (or the whole slope), at `drop` below the skin. */
function slopePieces(f: Frame, skylight: boolean, drop: number): Quad4[] {
  const p = (s: number, u: number): V3 => roofPoint(f, s, u, drop);
  const h0 = roofHalf(0);
  const h1 = roofHalf(1);
  if (!skylight) return [[p(0, -h0), p(0, h0), p(1, h1), p(1, -h1)]];
  const [a, c] = SKY_S;
  const ha = roofHalf(a);
  const hc = roofHalf(c);
  return [
    [p(0, -h0), p(0, h0), p(a, ha), p(a, -ha)],
    [p(c, -hc), p(c, hc), p(1, h1), p(1, -h1)],
    [p(a, -ha), p(a, -SKY_HALF), p(c, -SKY_HALF), p(c, -hc)],
    [p(a, SKY_HALF), p(a, ha), p(c, hc), p(c, SKY_HALF)],
  ];
}

function roof(b: HallBuilder): void {
  for (let side = 0; side < 8; side++) {
    const f = sideFrame(side);
    const sky = side % 2 === 1;
    b.inside = 0;
    b.bake = outsideBake;
    const skin = sky ? PAL.tealDark : PAL.graphite;
    for (const [p, q, r, s] of slopePieces(f, sky, 0)) b.quad(p, q, r, s, [0, 1, 0], skin);
    // Cornice under the eave.
    const h = EAVE[0] * TAN;
    b.rect(f, -h, h, WALL_H - 0.16, WALL_H, EAVE[0], 1, PAL.ivory);
    b.quad(
      f.at(-h, WALL_H - 0.16, EAVE[0]),
      f.at(h, WALL_H - 0.16, EAVE[0]),
      f.at(h, WALL_H - 0.16, HALL_OUTER_M),
      f.at(-h, WALL_H - 0.16, HALL_OUTER_M),
      [0, -1, 0],
      PAL.ivory,
    );
    b.inside = 1;
    b.bake = insideBake;
    for (const [p, q, r, s] of slopePieces(f, sky, ROOF_T)) b.quad(p, q, r, s, [0, -1, 0], PAL.ceiling, null, 3, 3);
    // Purlins across the ceiling.
    for (const at of [0.14, 0.9]) {
      const h = roofHalf(at) - 0.05;
      const low = ROOF_T + 0.14;
      const [s0, s1] = [at - 0.014, at + 0.014];
      const bottom = [roofPoint(f, s0, -h, low), roofPoint(f, s0, h, low)] as const;
      const top = [roofPoint(f, s1, h, low), roofPoint(f, s1, -h, low)] as const;
      b.quad(bottom[0], bottom[1], top[0], top[1], [0, -1, 0], PAL.tealDark);
      for (const [e, dir] of [
        [s0, 1],
        [s1, -1],
      ] as const)
        b.quad(
          roofPoint(f, e, -h, ROOF_T),
          roofPoint(f, e, h, ROOF_T),
          roofPoint(f, e, h, low),
          roofPoint(f, e, -h, low),
          f.at(0, 0, dir),
          PAL.tealDark,
        );
    }
    if (sky) {
      // Reveal of the skylight, its lit frame and two mullions.
      const [a, c] = SKY_S;
      const corners: [number, number][] = [
        [a, -SKY_HALF],
        [a, SKY_HALF],
        [c, SKY_HALF],
        [c, -SKY_HALF],
      ];
      const mid = roofPoint(f, (a + c) / 2, 0, 0);
      for (let k = 0; k < 4; k++) {
        const [s0, u0] = corners[k]!;
        const [s1, u1] = corners[(k + 1) % 4]!;
        const p = roofPoint(f, s0, u0, ROOF_T + 0.05);
        const q = roofPoint(f, s1, u1, ROOF_T + 0.05);
        const t: V3 = [mid[0] - (p[0] + q[0]) / 2, 0, mid[2] - (p[2] + q[2]) / 2];
        b.quad(p, q, roofPoint(f, s1, u1, -0.06), roofPoint(f, s0, u0, -0.06), t, PAL.ivory);
      }
      for (const k of [1, 2]) {
        const s = a + ((c - a) * k) / 3;
        const p = roofPoint(f, s, -SKY_HALF, 0.02);
        const q = roofPoint(f, s, SKY_HALF, 0.02);
        b.tube(p, q, 0.05, 0.05, PAL.teal, 4);
      }
    }
    // Ring and drum: ceiling collar, lit strip facing down, drum walls.
    const r0 = RING[0] * TAN;
    const r1 = 4.3 * TAN;
    b.quad(
      f.at(-r0, RING[1] - ROOF_T - 0.22, RING[0]),
      f.at(r0, RING[1] - ROOF_T - 0.22, RING[0]),
      f.at(r1, RING[1] - ROOF_T - 0.22, 4.3),
      f.at(-r1, RING[1] - ROOF_T - 0.22, 4.3),
      [0, -1, 0],
      PAL.black,
      LAMP.warm,
    );
    b.rect(f, -r0, r0, RING[1] - ROOF_T - 0.22, RING[1] - ROOF_T + 0.05, RING[0], 1, PAL.teal);
    b.rect(f, -r1, r1, RING[1] - ROOF_T - 0.22, DRUM_TOP, 4.3, -1, PAL.ivory);
    b.inside = 0;
    b.bake = outsideBake;
    b.rect(f, -r0, r0, RING[1] - 0.02, DRUM_TOP, RING[0], 1, PAL.ivory);
    b.rect(f, -r0, r0, RING[1] + 0.1, RING[1] + 0.2, RING[0] + 0.01, 1, PAL.black, [0.42, 0.78, 1.02]);
    b.quad(
      f.at(-r0, DRUM_TOP, RING[0]),
      f.at(r0, DRUM_TOP, RING[0]),
      f.at(r1, DRUM_TOP, 4.3),
      f.at(-r1, DRUM_TOP, 4.3),
      [0, 1, 0],
      PAL.teal,
    );
    // Crown mullion and cap.
    const c0 = sideFrame(side + 0.5);
    const cos = Math.cos(Math.PI / 8);
    b.tube(c0.at(0, DRUM_TOP, 4.3 / cos), c0.at(0, PEAK - 0.04, 1 / cos), 0.06, 0.05, PAL.teal, 4);
    const k = TAN;
    b.quad(f.at(-k, PEAK, 1), f.at(k, PEAK, 1), [0, PEAK, 0], [0, PEAK, 0.001], [0, 1, 0], PAL.teal);
    b.quad(
      f.at(-k, PEAK - 0.1, 1),
      f.at(k, PEAK - 0.1, 1),
      [0, PEAK - 0.1, 0],
      [0, PEAK - 0.1, 0.001],
      [0, -1, 0],
      PAL.teal,
    );
    b.rect(f, -k, k, PEAK - 0.1, PEAK, 1, 1, PAL.ivory);
  }
  // Antenna on the cap: the beacon the player walks home to.
  b.inside = 0;
  b.tube([0, PEAK, 0], [0, PEAK + 2.3, 0], 0.07, 0.04, PAL.ivoryDim, 6);
  b.tube([-0.5, PEAK + 1.5, 0], [0.5, PEAK + 1.5, 0], 0.03, 0.03, PAL.ivoryDim, 4);
  b.tube([0, PEAK + 1.1, -0.4], [0, PEAK + 1.1, 0.4], 0.03, 0.03, PAL.ivoryDim, 4);
  b.ball([0, PEAK + 2.4, 0], 0.13, 0.13, 0.13, 6, 4, () => PAL.amber);
  b.tube([0, PEAK + 2.3, 0], [0, PEAK + 2.52, 0], 0.15, 0.15, PAL.black, 6, true, [1.5, 0.95, 0.35]);
}

/**
 * Roof sign on the south-east side, over the wall that faces the landing apron: the name in letters that read from the
 * spawn (57 m out), where both nearer doorway boards are seen at 45 degrees.
 */
const ROOF_SIGN = { side: 3, half: 4.6, y0: 5.0, y1: 7.0, d: 12.0 } as const;
function roofSign(b: HallBuilder): void {
  const f = sideFrame(ROOF_SIGN.side);
  const { half, y0, y1, d } = ROOF_SIGN;
  b.inside = 0;
  b.bake = outsideBake;
  b.box(f, -half - 0.12, half + 0.12, y0 - 0.12, y1 + 0.12, d - 0.24, d, PAL.teal);
  b.rect(f, -half, half, y1 + 0.02, y1 + 0.1, d + 0.01, 1, PAL.black, [0.42, 0.78, 1.02]);
  b.rect(f, -half, half, y0 - 0.1, y0 - 0.02, d + 0.01, 1, PAL.black, [0.42, 0.78, 1.02]);
  for (const t of [-3.6, -1.2, 1.2, 3.6]) {
    b.box(f, t - 0.08, t + 0.08, WALL_H - 0.1, y0 - 0.1, d - 0.2, d - 0.04, PAL.graphite, "tTdD");
    b.tube(f.at(t, y1 - 0.3, d - 0.24), f.at(t, 5.05, d - 1.5), 0.05, 0.05, PAL.graphite, 4);
  }
}

/** Corner buttress: teal leg leaning on the octagon corner, with a rib carried up the roof ridge. */
function corner(b: HallBuilder, k: number): void {
  const f = sideFrame(k + 0.5);
  const cos = Math.cos(Math.PI / 8);
  const r = HALL_OUTER_M / cos;
  b.inside = 0;
  b.bake = outsideBake;
  const w = 0.36;
  const base: V3[] = [
    f.at(-w, SUNK, r + 0.42),
    f.at(w, SUNK, r + 0.42),
    f.at(w, SUNK, r - 0.5),
    f.at(-w, SUNK, r - 0.5),
  ];
  const top: V3[] = [
    f.at(-w, 4.75, r + 0.12),
    f.at(w, 4.75, r + 0.12),
    f.at(w, 4.75, r - 0.5),
    f.at(-w, 4.75, r - 0.5),
  ];
  b.quad(base[0]!, base[1]!, top[1]!, top[0]!, f.at(0, 0, 1), PAL.teal);
  b.quad(base[1]!, base[2]!, top[2]!, top[1]!, f.at(1, 0, 0), PAL.teal);
  b.quad(base[3]!, base[0]!, top[0]!, top[3]!, f.at(-1, 0, 0), PAL.teal);
  b.quad(top[0]!, top[1]!, top[2]!, top[3]!, [0, 1, 0], PAL.teal);
  // Light slot on its face.
  b.quad(
    f.at(-0.1, 1.2, r + 0.36),
    f.at(0.1, 1.2, r + 0.36),
    f.at(0.1, 2.7, r + 0.265),
    f.at(-0.1, 2.7, r + 0.265),
    f.at(0, 0, 1),
    PAL.black,
    [0.42, 0.78, 1.02],
  );
  // Ridge rib outside.
  const e0 = EAVE[0] / cos;
  const e1 = RING[0] / cos;
  for (const s of [-1, 1] as const)
    b.quad(
      f.at(0, EAVE[1] + 0.16, e0),
      f.at(0, RING[1] + 0.16, e1),
      f.at(s * 0.26, RING[1] - 0.02, e1),
      f.at(s * 0.26, EAVE[1] - 0.02, e0),
      f.at(s, 1, 0),
      PAL.ivory,
    );
  // Rafter inside.
  b.inside = 1;
  b.bake = insideBake;
  const i0 = HALL_INNER_M / cos - 0.02;
  const y0 = 4.5;
  const y1 = RING[1] - ROOF_T - 0.1;
  const drop = 0.2;
  for (const s of [-1, 1] as const)
    b.quad(
      f.at(s * 0.13, y0 + 0.25, i0),
      f.at(s * 0.13, y1 + 0.1, e1),
      f.at(s * 0.13, y1 - drop, e1),
      f.at(s * 0.13, y0 - drop, i0),
      f.at(s, 0, 0),
      PAL.teal,
      null,
      3,
      1,
    );
  b.quad(
    f.at(-0.13, y0 - drop, i0),
    f.at(0.13, y0 - drop, i0),
    f.at(0.13, y1 - drop, e1),
    f.at(-0.13, y1 - drop, e1),
    [0, -1, 0],
    PAL.teal,
    null,
    1,
    3,
  );
  // Column in the corner with a lamp strip.
  b.box(f, -0.22, 0.22, SUNK, y0 - drop, i0 - 0.34, i0, PAL.teal, "tTd");
  b.rect(f, -0.05, 0.05, 0.7, 3.9, i0 - 0.35, -1, PAL.black, LAMP.warmSoft);
}

/** Roof communications dish, looking up and out over the apron. Both shell levels keep the reflector and feed silhouette. */
function relayDish(b: HallBuilder, distant: boolean): void {
  const f = sideFrame(3);
  const base = (x: number, y: number, z: number): V3 => f.at(-5.2 + x, 8.15 + y, 2.8 + z);
  // Dish-local horizontal, vertical and axial coordinates. The unit axis is (0, 0.8, 0.6).
  const face = (rad: number, angle: number, depth: number): V3 => {
    const v = rad * Math.sin(angle);
    return base(rad * Math.cos(angle), v * 0.6 + depth * 0.8, -v * 0.8 + depth * 0.6);
  };
  const segments = distant ? 8 : 20;
  const rings = distant ? 1 : 3;
  const radius = 2.05;
  const axial = f.at(0, 0.8, 0.6);
  b.inside = 0;
  b.bake = outsideBake;
  b.tube(base(0, -1.95, 0), base(0, -0.12, 0), 0.33, 0.21, PAL.graphite, distant ? 4 : 8, true);
  const feed = face(0, 0, 1.55);
  for (let sector = 0; sector < segments; sector++) {
    const a = (sector * Math.PI * 2) / segments;
    const c = ((sector + 1) * Math.PI * 2) / segments;
    for (let ring = 0; ring < rings; ring++) {
      const inner = ring / rings;
      const outer = (ring + 1) / rings;
      const rim = outer * outer * 0.67;
      b.quad(
        face(inner * radius, a, inner * inner * 0.67),
        face(outer * radius, a, rim),
        face(outer * radius, c, rim),
        face(inner * radius, c, inner * inner * 0.67),
        axial,
        !distant && sector % 5 === 0 ? PAL.ivoryDim : PAL.ivory,
      );
    }
    // A graphite back gives the bowl a solid silhouette from the yard.
    b.quad(
      face(0, 0, -0.16),
      face(radius, c, 0.67),
      face(radius, a, 0.67),
      face(0, 0, -0.16),
      f.at(0, -0.8, -0.6),
      PAL.graphite,
    );
    if (sector % (segments / 4) === 0) b.tube(face(radius * 0.93, a, 0.58), feed, 0.042, 0.032, PAL.graphite, 3);
  }
  b.tube(feed, face(0, 0, 1.76), 0.13, 0.1, PAL.amber, 5, true);
}

/** Walls, portals, buttresses and roof (near detail). Nothing here stands proud of the wall line by more than 5 cm inside. */
export function buildHallShell(): BufferGeometry {
  const b = new HallBuilder();
  for (const w of baseHallWalls()) {
    const { side, t0, t1 } = wallRunOf(w);
    wallRun(b, side, t0, t1);
  }
  for (const side of [0, 2, 4, 6]) doorway(b, side);
  roof(b);
  relayDish(b, false);
  roofSign(b);
  for (let k = 0; k < 8; k++) corner(b, k);
  return b.build();
}

/** Distant stand-in of the shell: same masses and colours without panels, ribs and trims. */
export function buildHallShellFar(): BufferGeometry {
  const b = new HallBuilder();
  b.bake = outsideBake;
  for (const w of baseHallWalls()) {
    const { side, t0, t1 } = wallRunOf(w);
    const f = sideFrame(side);
    const o0 = faceT(t0, HALL_OUTER_M);
    const o1 = faceT(t1, HALL_OUTER_M);
    b.inside = 0;
    b.bake = outsideBake;
    b.rect(f, o0, o1, SUNK, 0.6, HALL_OUTER_M, 1, PAL.graphiteDark);
    b.rect(f, o0, o1, 0.6, 3.6, HALL_OUTER_M, 1, PAL.ivory);
    b.rect(f, o0, o1, 3.6, WALL_H, HALL_OUTER_M, 1, PAL.teal);
    if (side % 2 === 1) observationWindow(b, f, o0 + 0.42, o1 - 0.42, true);
    b.inside = 1;
    b.bake = insideBake;
    b.rect(f, faceT(t0, HALL_INNER_M), faceT(t1, HALL_INNER_M), SUNK, WALL_H, HALL_INNER_M, -1, PAL.ivory);
  }
  for (let side = 0; side < 8; side++) {
    const f = sideFrame(side);
    b.inside = 0;
    b.bake = outsideBake;
    for (const [p, q, r, s] of slopePieces(f, false, 0))
      b.quad(p, q, r, s, [0, 1, 0], side % 2 === 1 ? PAL.tealDark : PAL.graphite);
    const r0 = RING[0] * TAN;
    b.rect(f, -r0, r0, RING[1], DRUM_TOP, RING[0], 1, PAL.ivory);
    b.quad(
      f.at(-r0, DRUM_TOP, RING[0]),
      f.at(r0, DRUM_TOP, RING[0]),
      [0, PEAK, 0],
      [0, PEAK, 0.001],
      [0, 1, 0],
      PAL.teal,
    );
    b.inside = 1;
    b.bake = insideBake;
    for (const [p, q, r, s] of slopePieces(f, false, ROOF_T)) b.quad(p, q, r, s, [0, -1, 0], PAL.ceiling);
    if (side % 2 === 1) continue;
    b.inside = 0;
    b.bake = outsideBake;
    for (const q of [-1, 1] as const) b.rect(f, q * 2.5, q * 2.96, SUNK, DOOR_H, HALL_OUTER_M + 0.3, 1, PAL.teal);
    b.box(f, -2.96, 2.96, DOOR_H, 4.1, HALL_OUTER_M, HALL_OUTER_M + 0.34, PAL.ivory, "tTyYD");
    b.rect(f, -DOOR_HALF, DOOR_HALF, 4.1, WALL_H, HALL_OUTER_M + 0.06, 1, PAL.teal);
    entryCanopy(b, f, 4);
  }
  b.inside = 0;
  roofSign(b);
  relayDish(b, true);
  b.tube([0, PEAK, 0], [0, PEAK + 2.4, 0], 0.09, 0.09, PAL.ivoryDim, 4, true, [1.2, 0.8, 0.35]);
  return b.build();
}

/** Closed shadow caster (Medium and up): wall slabs, lintels and the roof with its skylights open. */
export function buildHallShadow(): BufferGeometry {
  const b = new HallBuilder();
  for (const w of baseHallWalls()) {
    const { side, t0, t1 } = wallRunOf(w);
    b.box(sideFrame(side), t0, t1, SHADOW_SKIRT_Y, WALL_H, HALL_INNER_M, HALL_OUTER_M, PAL.black);
  }
  for (let side = 0; side < 8; side++) {
    const f = sideFrame(side);
    if (side % 2 === 0) {
      b.box(f, -DOOR_HALF, DOOR_HALF, DOOR_H, WALL_H, HALL_INNER_M, HALL_OUTER_M + 0.3, PAL.black);
      entryCanopy(b, f, 4);
    }
    const top = slopePieces(f, side % 2 === 1, 0);
    const low = slopePieces(f, side % 2 === 1, ROOF_T);
    top.forEach((q, i) => {
      const l = low[i]!;
      b.quad(q[0], q[1], q[2], q[3], [0, 1, 0], PAL.black);
      b.quad(l[0], l[1], l[2], l[3], [0, -1, 0], PAL.black);
      for (let k = 0; k < 4; k++) {
        const n = (k + 1) % 4;
        const c: V3 = [
          (q[0][0] + q[2][0]) / 2 - (q[k]![0] + q[n]![0]) / 2,
          0,
          (q[0][2] + q[2][2]) / 2 - (q[k]![2] + q[n]![2]) / 2,
        ];
        b.quad(q[k]!, q[n]!, l[n]!, l[k]!, [-c[0], 0, -c[2]], PAL.black);
      }
    });
    const r0 = RING[0] * TAN;
    const r1 = 4.3 * TAN;
    b.rect(f, -r0, r0, RING[1] - 0.4, DRUM_TOP, RING[0], 1, PAL.black);
    b.rect(f, -r1, r1, RING[1] - 0.4, DRUM_TOP, 4.3, -1, PAL.black);
    // Corner buttress.
    const cf = sideFrame(side + 0.5);
    const r = HALL_OUTER_M / Math.cos(Math.PI / 8);
    b.box(cf, -0.36, 0.36, SHADOW_SKIRT_Y, 4.75, r - 0.5, r + 0.25, PAL.black);
  }
  const rs = ROOF_SIGN;
  b.box(sideFrame(rs.side), -rs.half, rs.half, rs.y0, rs.y1, rs.d - 0.24, rs.d, PAL.black);
  b.tube([0, PEAK, 0], [0, PEAK + 2.4, 0], 0.09, 0.09, PAL.black, 4, true);
  return b.build();
}

/** Chunky service counter, same family as the kit's Requisitions Desk: ivory box, teal posts, yellow rail, lit strip. */
export function serviceCounter(b: HallBuilder, f: Frame, half: number, d0: number, d1: number, strip: Rgb): void {
  const h = 1.02;
  b.box(f, -half, half, 0, 0.14, d0 - 0.03, d1 + 0.03, PAL.graphiteDark, "tTdYD");
  b.box(f, -half + 0.12, half - 0.12, 0.14, h, d0 + 0.05, d1 - 0.05, PAL.ivory, "dD");
  for (const s of [-1, 1] as const) {
    const a = Math.min(s * half, s * (half - 0.16));
    const c = Math.max(s * half, s * (half - 0.16));
    b.box(f, a, c, 0.14, h, d0, d1, PAL.teal, "tTdD");
  }
  const n = 3;
  const w = (2 * half - 0.4) / n;
  for (let k = 0; k < n; k++)
    b.panel(
      f,
      -half + 0.2 + w * k + 0.02,
      -half + 0.2 + w * (k + 1) - 0.02,
      0.24,
      0.72,
      d0 + 0.05,
      -1,
      0.03,
      0.03,
      PAL.ivory,
    );
  b.rect(f, -half + 0.22, half - 0.22, 0.8, 0.9, d0 + 0.04, -1, PAL.black, strip);
  b.box(f, -half - 0.06, half + 0.06, h, h + 0.07, d0 - 0.08, d1 + 0.06, PAL.ivoryDim);
  b.tube(f.at(-half + 0.1, 0.76, d0 - 0.06), f.at(half - 0.1, 0.76, d0 - 0.06), 0.03, 0.03, PAL.amber, 5);
}

/** Overhead marquee: sign front and two angled icon wings, so each shop reads from every doorway. */
const MARQUEE = { half: 1.45, y0: 3.02, y1: 3.88, d: 10.55, wing: 0.86 } as const;
/** Plan (t, d) of a wing: from the front edge, swept 50 degrees back toward the wall. */
function marqueeWing(s: -1 | 1): { readonly in: [number, number]; readonly out: [number, number] } {
  const a = (50 * Math.PI) / 180;
  return {
    in: [s * MARQUEE.half, MARQUEE.d],
    out: [s * (MARQUEE.half + Math.cos(a) * MARQUEE.wing), MARQUEE.d + Math.sin(a) * MARQUEE.wing],
  };
}
function marquee(b: HallBuilder, kind: BaseCounterKind): void {
  const f = sideFrame(COUNTER_SIDE[kind]);
  const { half, y0, y1, d } = MARQUEE;
  const c = scale(accent(kind), 0.8);
  const ring = (pad: number): [number, number][] => {
    const l = marqueeWing(-1);
    const r = marqueeWing(1);
    return [
      [l.out[0] - pad, l.out[1]],
      [l.in[0], l.in[1] - pad],
      [r.in[0], r.in[1] - pad],
      [r.out[0] + pad, r.out[1]],
      [r.out[0] + pad, HALL_INNER_M - 0.04],
      [l.out[0] - pad, HALL_INNER_M - 0.04],
    ];
  };
  const pts = ring(0.02);
  // Box behind the sign faces, with accent lips above and below.
  for (let k = 0; k < 3; k++) {
    const p = pts[k]!;
    const q = pts[k + 1]!;
    const mx = (p[0] + q[0]) / 2;
    const toward = f.at(mx, 0, -1);
    const back = f.at(0, 0, 0);
    const dir: V3 = [toward[0] - back[0], 0, toward[2] - back[2]];
    b.quad(
      f.at(p[0], y1, p[1]),
      f.at(q[0], y1, q[1]),
      f.at(q[0], y1 + 0.12, q[1]),
      f.at(p[0], y1 + 0.12, p[1]),
      dir,
      c,
    );
    b.quad(
      f.at(p[0], y0 - 0.12, p[1]),
      f.at(q[0], y0 - 0.12, q[1]),
      f.at(q[0], y0, q[1]),
      f.at(p[0], y0, p[1]),
      dir,
      c,
    );
  }
  const lid = (y: number, up: number): void => {
    b.quad(
      f.at(pts[0]![0], y, pts[0]![1]),
      f.at(pts[1]![0], y, pts[1]![1]),
      f.at(pts[2]![0], y, pts[2]![1]),
      f.at(pts[3]![0], y, pts[3]![1]),
      [0, up, 0],
      up < 0 ? PAL.graphite : PAL.tealDark,
    );
    b.quad(
      f.at(pts[3]![0], y, pts[3]![1]),
      f.at(pts[4]![0], y, pts[4]![1]),
      f.at(pts[5]![0], y, pts[5]![1]),
      f.at(pts[0]![0], y, pts[0]![1]),
      [0, up, 0],
      PAL.tealDark,
    );
  };
  lid(y1 + 0.12, 1);
  lid(y0 - 0.12, -1);
  // Downlight bar over the counter.
  b.quad(
    f.at(-half + 0.2, y0 - 0.13, d + 0.1),
    f.at(half - 0.2, y0 - 0.13, d + 0.1),
    f.at(half - 0.2, y0 - 0.13, d + 0.24),
    f.at(-half + 0.2, y0 - 0.13, d + 0.24),
    [0, -1, 0],
    PAL.black,
    LAMP.warm,
  );
}

const TOOL = { wood: rgb(0xb4632c), steel: rgb(0x8f989d), bristle: rgb(0x2b3034) } as const;

/** A sweeper hanging head-down on the rack: handle from `yTop` to the head, head `w` wide. */
function hangingTool(
  b: HallBuilder,
  f: Frame,
  t: number,
  yTop: number,
  yHead: number,
  w: number,
  style: "brush" | "blade" | "broom" | "rake" | "ion",
): void {
  const d = 11.42;
  b.tube(f.at(t, yHead, d), f.at(t, yTop, d), 0.032, 0.032, style === "brush" ? TOOL.wood : PAL.teal, 5);
  b.tube(f.at(t, yTop - 0.28, d), f.at(t, yTop, d), 0.045, 0.045, PAL.amber, 5, true);
  const hw = w / 2;
  if (style === "blade") {
    b.box(f, t - hw, t + hw, yHead - 0.1, yHead, d - 0.07, d + 0.05, TOOL.steel);
    b.box(f, t - hw, t + hw, yHead - 0.2, yHead - 0.1, d - 0.02, d + 0.01, PAL.black);
  } else if (style === "rake") {
    b.box(f, t - hw, t + hw, yHead - 0.08, yHead, d - 0.06, d + 0.05, PAL.ivory);
    for (let k = 0; k < 7; k++) {
      const x = t - hw + 0.04 + ((w - 0.08) * k) / 6;
      b.box(f, x - 0.02, x + 0.02, yHead - 0.36, yHead - 0.08, d - 0.03, d + 0.01, TOOL.steel, "tTyd");
    }
  } else if (style === "ion") {
    b.box(f, t - hw, t + hw, yHead - 0.14, yHead, d - 0.1, d + 0.06, PAL.ivory);
    b.box(
      f,
      t - hw + 0.04,
      t + hw - 0.04,
      yHead - 0.3,
      yHead - 0.14,
      d - 0.03,
      d + 0.01,
      PAL.black,
      "tTydD",
      LAMP.teal,
    );
  } else {
    b.box(f, t - hw, t + hw, yHead - 0.1, yHead, d - 0.1, d + 0.08, style === "brush" ? TOOL.wood : PAL.ivory);
    b.box(f, t - hw + 0.03, t + hw - 0.03, yHead - 0.32, yHead - 0.1, d - 0.08, d + 0.06, TOOL.bristle, "tTyd");
  }
}

function sweeperStation(b: HallBuilder): void {
  const f = sideFrame(COUNTER_SIDE.sweeper_rack);
  serviceCounter(b, f, 1.2, 9.82, 10.62, LAMP.teal);
  // Pegboard wall with six sweepers, smallest to widest, each over a lit plinth.
  b.box(f, -2.7, 2.7, 0.86, 2.94, 11.56, 11.66, PAL.graphiteDark, "tTyYd");
  b.box(f, -2.8, 2.8, 2.86, 2.96, 11.4, 11.66, PAL.teal, "tTyYd");
  b.box(f, -2.8, 2.8, 0.82, 0.92, 11.3, 11.66, PAL.teal, "tTyYd");
  b.rect(f, -2.7, 2.7, 0.845, 0.895, 11.295, -1, PAL.black, LAMP.teal);
  b.rect(f, -2.66, 2.66, 2.89, 2.935, 11.395, -1, PAL.black, LAMP.warm);
  hangingTool(b, f, 2.4, 2.45, 2.0, 0.2, "brush");
  hangingTool(b, f, 1.78, 2.7, 1.75, 0.5, "blade");
  hangingTool(b, f, 1.02, 2.75, 1.6, 0.6, "broom");
  hangingTool(b, f, 0.1, 2.78, 1.5, 0.95, "broom");
  hangingTool(b, f, -0.95, 2.78, 1.55, 0.85, "rake");
  hangingTool(b, f, -2.05, 2.78, 1.5, 1.1, "ion");
  // A broom laid out on the counter and a bucket of brushes.
  b.tube(f.at(-0.75, 1.16, 10.15), f.at(0.35, 1.16, 10.35), 0.03, 0.03, PAL.teal, 5);
  b.box(f, 0.3, 0.44, 1.09, 1.26, 10.05, 10.6, PAL.ivory, "tTYdD");
  b.tube(f.at(0.9, 1.09, 10.2), f.at(0.9, 1.38, 10.2), 0.12, 0.15, PAL.amber, 7);
  for (const [x, z] of [
    [0.86, 10.16],
    [0.95, 10.22],
    [0.88, 10.26],
  ] as const)
    b.tube(f.at(x, 1.2, z), f.at(x * 1.04 - 0.02, 1.72, z + 0.06), 0.02, 0.035, TOOL.wood, 4, true);
}

function upgradeStation(b: HallBuilder): void {
  const f = sideFrame(COUNTER_SIDE.upgrade_bench);
  // Left: the suit on its stand. Right: the parts tower. The kit's Requisitions Desk is the counter between them.
  const t = -2.35;
  const d = 10.85;
  b.tube(f.at(t, 0, d), f.at(t, 0.16, d), 0.62, 0.56, PAL.graphiteDark, 8, true);
  b.tube(f.at(t, 0.17, d), f.at(t, 0.2, d), 0.5, 0.5, PAL.black, 8, true, LAMP.amber);
  b.box(f, t - 0.05, t + 0.05, 0.2, 2.2, d + 0.22, d + 0.32, PAL.graphite, "tTdD");
  for (const s of [-1, 1] as const) {
    b.tube(f.at(t + s * 0.14, 0.2, d), f.at(t + s * 0.15, 0.36, d - 0.03), 0.13, 0.12, PAL.teal, 6);
    b.tube(f.at(t + s * 0.15, 0.36, d), f.at(t + s * 0.14, 0.98, d), 0.12, 0.15, PAL.ivory, 6);
    b.tube(f.at(t + s * 0.36, 1.52, d), f.at(t + s * 0.46, 1.0, d - 0.04), 0.12, 0.1, PAL.ivory, 6);
    b.tube(f.at(t + s * 0.46, 1.0, d - 0.04), f.at(t + s * 0.47, 0.84, d - 0.06), 0.1, 0.08, PAL.teal, 6, true);
  }
  b.tube(f.at(t, 0.94, d), f.at(t, 1.6, d), 0.28, 0.34, PAL.ivory, 8, true);
  b.box(f, t - 0.16, t + 0.16, 1.22, 1.46, d - 0.36, d - 0.26, PAL.graphite, "tTyYd");
  b.rect(f, t - 0.1, t + 0.1, 1.28, 1.34, d - 0.365, -1, PAL.black, LAMP.amber);
  b.box(f, t - 0.26, t + 0.26, 1.02, 1.62, d + 0.24, d + 0.5, PAL.teal, "tTYyD");
  const visor = f.at(0, 0, -1);
  b.ball(f.at(t, 1.86, d), 0.27, 0.27, 0.27, 10, 6, (n) =>
    n[0] * visor[0] + n[2] * visor[2] > 0.9 && Math.abs(n[1]) < 1.1 ? PAL.amber : PAL.ivory,
  );
  // Parts tower: trays of Dust Cells (glowing caps) and boxed parts, a screw-gun arm over the bench.
  for (let k = 0; k < 4; k++) {
    const y = 0.2 + k * 0.6;
    b.box(f, 1.75, 3.05, y, y + 0.06, 10.75, 11.6, PAL.graphite, "tTyYd");
    for (let j = 0; j < 4; j++) {
      const x = 1.92 + j * 0.32;
      if ((j + k) % 2 === 0) {
        b.tube(f.at(x, y + 0.06, 11.0), f.at(x, y + 0.36, 11.0), 0.11, 0.11, PAL.ivory, 7);
        b.tube(f.at(x, y + 0.36, 11.0), f.at(x, y + 0.42, 11.0), 0.09, 0.09, PAL.black, 7, true, LAMP.teal);
      } else b.box(f, x - 0.12, x + 0.12, y + 0.06, y + 0.34, 10.9, 11.2, j % 2 ? PAL.amber : PAL.teal, "tTYd");
    }
  }
  for (const x of [1.72, 3.0]) b.box(f, x, x + 0.08, 0, 2.5, 10.72, 10.82, PAL.teal, "tTdD");
  b.tube(f.at(1.76, 2.5, 10.8), f.at(1.0, 2.85, 10.5), 0.05, 0.05, PAL.amber, 5);
  b.tube(f.at(1.0, 2.85, 10.5), f.at(0.9, 2.2, 10.2), 0.05, 0.04, PAL.amber, 5);
  b.tube(f.at(0.9, 2.2, 10.2), f.at(0.9, 1.95, 10.15), 0.08, 0.03, PAL.graphite, 6, true);
}

function vehicleStation(b: HallBuilder): void {
  const f = sideFrame(COUNTER_SIDE.vehicle_bay);
  // Round hologram plinth as the counter, two control lecterns, the blueprint screen on the wall.
  b.tube(f.at(0, 0, HOLO_D), f.at(0, 0.62, HOLO_D), 0.86, 0.76, PAL.ivory, 12);
  b.tube(f.at(0, 0.62, HOLO_D), f.at(0, 0.78, HOLO_D), 0.82, 0.86, PAL.teal, 12, true);
  b.tube(f.at(0, 0.785, HOLO_D), f.at(0, 0.8, HOLO_D), 0.76, 0.74, PAL.black, 12, true, [0.16, 0.5, 0.75]);
  b.tube(f.at(0, 0.8, HOLO_D), f.at(0, 0.82, HOLO_D), 0.56, 0.54, PAL.black, 12, true, [0.05, 0.16, 0.26]);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    b.box(
      { at: (t, y, d) => f.at(Math.cos(a) * 0.8 + t, y, HOLO_D + Math.sin(a) * 0.8 + d) },
      -0.06,
      0.06,
      0.2,
      0.4,
      -0.06,
      0.06,
      PAL.black,
      "tTdD",
      [0.5, 0.95, 1.3],
    );
  }
  for (const s of [-1, 1] as const) {
    const t = s * 2.15;
    b.box(f, t - 0.42, t + 0.42, 0, 0.92, 10.5, 10.95, PAL.ivory, "tTdD");
    b.box(f, t - 0.48, t + 0.48, 0, 0.12, 10.44, 11.0, PAL.graphiteDark, "tTYd");
    b.quad(
      f.at(t - 0.46, 0.92, 10.4),
      f.at(t + 0.46, 0.92, 10.4),
      f.at(t + 0.46, 1.2, 11.0),
      f.at(t - 0.46, 1.2, 11.0),
      [0, 1, 0],
      PAL.graphiteDark,
    );
    b.quad(
      f.at(t - 0.36, 0.975, 10.48),
      f.at(t + 0.36, 0.975, 10.48),
      f.at(t + 0.36, 1.18, 10.9),
      f.at(t - 0.36, 1.18, 10.9),
      [0, 1, 0],
      PAL.black,
      [0.2, 0.55, 0.8],
    );
  }
  // Stacked spare tyres beside the bay: the shop reads even with the hologram out of sight.
  for (let k = 0; k < 3; k++) {
    const y = 0.02 + k * 0.36;
    b.tube(f.at(3.35, y, 10.9), f.at(3.35, y + 0.34, 10.9), 0.52, 0.52, PAL.black, 10, k === 2);
    b.tube(f.at(3.35, y + 0.1, 10.9), f.at(3.35, y + 0.24, 10.9), 0.545, 0.545, PAL.graphite, 10);
  }
  b.tube(f.at(3.35, 1.1, 10.9), f.at(3.35, 1.13, 10.9), 0.24, 0.22, PAL.teal, 8, true);
  b.box(f, -2.35, 2.35, 1.2, 2.92, 11.5, 11.66, PAL.graphiteDark, "tTyYd");
}

function promotionsStation(b: HallBuilder): void {
  const f = sideFrame(COUNTER_SIDE.promotions_board);
  // The kit's Ops Console is the counter; beside it two lit rank boards, each over a plinth (cup, medal).
  for (const s of [-1, 1] as const) {
    const t = s * 3.35;
    b.box(f, t - 1.02, t + 1.02, 1.42, 2.86, 11.56, 11.66, PAL.graphite, "tTyYd");
    b.box(f, t - 1.06, t + 1.06, 2.86, 2.96, 11.42, 11.66, PAL.teal, "tTyYd");
    b.rect(f, t - 1.0, t + 1.0, 2.88, 2.93, 11.415, -1, PAL.black, LAMP.warm);
    b.tube(f.at(t, 0, 11.0), f.at(t, 0.78, 11.0), 0.36, 0.28, PAL.ivory, 8, true);
    b.tube(f.at(t, 0.79, 11.0), f.at(t, 0.83, 11.0), 0.24, 0.24, PAL.black, 8, true, LAMP.warm);
  }
  // Trophy cup (left) and a medal star (right).
  const cup = rgb(0xd9a441);
  b.tube(f.at(-3.35, 0.83, 11.0), f.at(-3.35, 1.0, 11.0), 0.15, 0.04, cup, 8);
  b.tube(f.at(-3.35, 1.0, 11.0), f.at(-3.35, 1.34, 11.0), 0.06, 0.22, cup, 8);
  b.tube(f.at(3.35, 0.83, 11.0), f.at(3.35, 0.98, 11.0), 0.12, 0.05, cup, 8);
  for (let k = 0; k < 5; k++) {
    const a = Math.PI / 2 + (k * Math.PI * 2) / 5;
    const p = (r: number, ang: number, d: number): V3 => f.at(3.35 + Math.cos(ang) * r, 1.22 + Math.sin(ang) * r, d);
    for (const side of [-1, 1] as const)
      b.quad(
        p(0.27, a, 11.0),
        p(0.11, a + (side * Math.PI) / 5, 11.0),
        f.at(3.35, 1.22, 10.93),
        f.at(3.35, 1.22, 10.9299),
        f.at(0, 0, -1),
        cup,
      );
  }
}

/** Shop stations, marquees and the lamp hung over the Assay Counter. */
export function buildHallInterior(): BufferGeometry {
  const b = new HallBuilder();
  b.inside = 1;
  b.bake = insideBake;
  sweeperStation(b);
  upgradeStation(b);
  vehicleStation(b);
  promotionsStation(b);
  for (const kind of Object.keys(COUNTER_SIDE) as BaseCounterKind[]) marquee(b, kind);
  // Pendant ring over the Assay Counter: two rods and an octagon of light.
  for (let side = 0; side < 8; side++) {
    const f = sideFrame(side);
    const r = 1.7;
    const t = r * TAN;
    b.box(f, -t, t, 4.62, 4.78, r - 0.16, r, PAL.teal, "dDY");
    b.quad(
      f.at(-t, 4.615, r - 0.16),
      f.at(t, 4.615, r - 0.16),
      f.at(t, 4.615, r),
      f.at(-t, 4.615, r),
      [0, -1, 0],
      PAL.black,
      LAMP.warm,
    );
    if (side % 2 === 0) b.tube(f.at(0, 4.78, r - 0.08), f.at(0, 6.3, 4.25), 0.02, 0.02, PAL.graphite, 4);
  }
  return b.build();
}

/** Rover hologram in plinth space (x forward, y up, z right): faint faces and bright edges. */
function rover(g: GlowBuilder, at: (x: number, y: number, z: number) => V3): void {
  const face: Rgb = [0.02, 0.06, 0.09];
  const line: Rgb = [0.22, 0.62, 0.9];
  const block = (x0: number, x1: number, y0: number, y1: number, z: number, inset: number): void => {
    const p: V3[] = [];
    for (const [x, y, k] of [
      [x0, y0, 1],
      [x1, y0, 1],
      [x1 - inset, y1, 1],
      [x0 + inset * 0.6, y1, 1],
    ] as const)
      p.push(at(x, y, z * k), at(x, y, -z * k));
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      g.flat(p[i * 2]!, p[j * 2]!, p[j * 2 + 1]!, p[i * 2 + 1]!, face, GLOW_SPIN);
      g.edge(p[i * 2]!, p[j * 2]!, 0.022, line, GLOW_SPIN);
      g.edge(p[i * 2 + 1]!, p[j * 2 + 1]!, 0.022, line, GLOW_SPIN);
      g.edge(p[i * 2]!, p[i * 2 + 1]!, 0.022, line, GLOW_SPIN);
    }
    for (const s of [0, 1]) g.flat(p[s]!, p[2 + s]!, p[4 + s]!, p[6 + s]!, face, GLOW_SPIN);
  };
  block(-0.72, 0.62, 0.2, 0.44, 0.36, 0.06);
  block(-0.3, 0.34, 0.44, 0.82, 0.3, 0.16);
  const wheel = (x: number, z: number, r: number, w: number): void => {
    const n = 8;
    for (const s of [-w, w])
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const c = ((i + 1) / n) * Math.PI * 2;
        g.edge(
          at(x + Math.cos(a) * r, r + Math.sin(a) * r, z + s),
          at(x + Math.cos(c) * r, r + Math.sin(c) * r, z + s),
          0.024,
          line,
          GLOW_SPIN,
        );
      }
  };
  for (const z of [-0.44, 0.44]) {
    wheel(-0.46, z, 0.23, 0.07);
    wheel(0.36, z, 0.23, 0.07);
  }
  wheel(0.82, 0, 0.16, 0.42); // front sweeping drum
}

/** Additive light: glass, light curtains, hologram, light spilling onto the ground outside the doorways. */
export function buildHallGlow(radius: number): BufferGeometry {
  const g = new GlowBuilder();
  const glass: Rgb = [0.02, 0.045, 0.052];
  const glint: Rgb = [0.06, 0.105, 0.115];
  for (let side = 0; side < 8; side++) {
    const f = sideFrame(side);
    if (side % 2 === 1) {
      const [a, c] = SKY_S;
      g.quad(
        [
          roofPoint(f, a, -SKY_HALF, 0.02),
          roofPoint(f, a, SKY_HALF, 0.02),
          roofPoint(f, c, SKY_HALF, 0.02),
          roofPoint(f, c, -SKY_HALF, 0.02),
        ],
        [glass, glint, glass, glint],
        GLOW_CONST,
      );
      continue;
    }
    // Light curtain: bright at the jambs and the header, nearly clear in the middle.
    const edge: Rgb = [0.1, 0.2, 0.24];
    const mid: Rgb = [0.008, 0.016, 0.02];
    const cols = [-DOOR_HALF, -DOOR_HALF + 0.35, 0, DOOR_HALF - 0.35, DOOR_HALF];
    const tone = (i: number): Rgb => (i === 0 || i === 4 ? edge : mid);
    for (let i = 0; i < 4; i++)
      g.quad(
        [
          f.at(cols[i]!, 0.05, A),
          f.at(cols[i + 1]!, 0.05, A),
          f.at(cols[i + 1]!, DOOR_H, A),
          f.at(cols[i]!, DOOR_H, A),
        ],
        [scale(tone(i), 0.4), scale(tone(i + 1), 0.4), tone(i + 1), tone(i)],
        GLOW_CONST,
      );
    // Spill: a fan on the ground, warm at the sill, gone 7 m out. Clears the ground by 3 cm.
    const rows: readonly [number, number, number][] = [
      [12.35, 2.5, 0.2],
      [14, 3.3, 0.12],
      [16.5, 4.5, 0.04],
      [19, 5.4, 0],
    ];
    for (let r = 0; r + 1 < rows.length; r++) {
      const [d0, h0, i0] = rows[r]!;
      const [d1, h1, i1] = rows[r + 1]!;
      const p = (t: number, d: number): V3 => {
        const q = f.at(t, 0, d);
        return [q[0], sphereDrop(Math.hypot(q[0], q[2]), radius) + 0.03, q[2]];
      };
      const warm = (k: number): Rgb => [1 * k, 0.7 * k, 0.4 * k];
      for (const s of [-1, 1] as const) {
        g.quad(
          [p(0, d0), p(s * h0 * 0.8, d0), p(s * h1 * 0.8, d1), p(0, d1)],
          [warm(i0), warm(i0), warm(i1), warm(i1)],
          GLOW_NIGHT,
        );
        g.quad(
          [p(s * h0 * 0.8, d0), p(s * h0 * 1.15, d0), p(s * h1 * 1.15, d1), p(s * h1 * 0.8, d1)],
          [warm(i0), warm(0), warm(0), warm(i1)],
          GLOW_NIGHT,
        );
      }
    }
  }
  // Crown glass.
  for (let side = 0; side < 8; side++) {
    const f = sideFrame(side);
    const h0 = 4.3 * TAN;
    const h1 = TAN;
    g.quad(
      [f.at(-h0, DRUM_TOP, 4.3), f.at(h0, DRUM_TOP, 4.3), f.at(h1, PEAK - 0.05, 1), f.at(-h1, PEAK - 0.05, 1)],
      [glass, glass, glint, glint],
      GLOW_CONST,
    );
  }
  const bay = sideFrame(COUNTER_SIDE.vehicle_bay);
  rover(g, (x, y, z) => bay.at(z * 0.85, HOLO_Y + y * 0.85, HOLO_D - x * 0.85));
  // Projection cone under the hologram.
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const c = ((k + 1) / 8) * Math.PI * 2;
    const p = (ang: number, r: number, y: number): V3 => bay.at(Math.cos(ang) * r, y, HOLO_D + Math.sin(ang) * r);
    const lo: Rgb = [0.05, 0.14, 0.2];
    const hi: Rgb = [0, 0, 0];
    g.quad([p(a, 0.54, 0.83), p(c, 0.54, 0.83), p(c, 0.9, 1.85), p(a, 0.9, 1.85)], [lo, lo, hi, hi], GLOW_CONST);
  }
  return g.build();
}

/** Textured quads: name boards, shop marquees, shop screens. */
export function buildHallSigns(): BufferGeometry {
  const s = new SignBuilder();
  {
    const { side, half, y0, y1, d } = ROOF_SIGN;
    s.onFrame("board", sideFrame(side), -half, half, y0, y1, d + 0.02, 1);
  }
  for (const kind of Object.keys(COUNTER_SIDE) as BaseCounterKind[]) {
    const f = sideFrame(COUNTER_SIDE[kind]);
    const { half, y0, y1, d } = MARQUEE;
    s.onFrame(kind, f, -half, half, y0, y1, d, -1);
    for (const q of [-1, 1] as const) {
      const w = marqueeWing(q);
      // Reader's left from the hall centre is low t: the wing's outer edge on the -t side, its inner edge on the +t side.
      const l = q < 0 ? w.out : w.in;
      const r = q < 0 ? w.in : w.out;
      s.face(`icon_${kind}`, f.at(l[0], y0, l[1]), f.at(r[0], y0, r[1]), f.at(r[0], y1, r[1]), f.at(l[0], y1, l[1]));
    }
  }
  for (const t of [-3.35, 3.35])
    s.onFrame("ranks", sideFrame(COUNTER_SIDE.promotions_board), t - 0.96, t + 0.96, 1.5, 2.8, 11.555, -1);
  s.onFrame("blueprint", sideFrame(COUNTER_SIDE.vehicle_bay), -2.2, 2.2, 1.28, 2.86, 11.49, -1);
  return s.build();
}

/** Height of the decks (hall, yard) above the ground. */
export const FLOOR_LIFT_M = 0.025;

/** Deck under the hall: an octagon fan following the moon's curve, `FLOOR_LIFT_M` above the ground. */
export function buildHallFloor(radius: number): BufferGeometry {
  const b = new HallBuilder();
  b.inside = 1;
  const rings = [0, 3, 6, 9, HALL_OUTER_M];
  const p = (f: Frame, t: number, d: number): V3 => {
    const q = f.at(t, 0, d);
    return [q[0], sphereDrop(Math.hypot(q[0], q[2]), radius) + FLOOR_LIFT_M, q[2]];
  };
  for (let side = 0; side < 8; side++) {
    const f = sideFrame(side);
    for (let r = 0; r + 1 < rings.length; r++) {
      const d0 = Math.max(rings[r]!, 0.001);
      const d1 = rings[r + 1]!;
      b.quad(
        p(f, -d0 * TAN, d0),
        p(f, d0 * TAN, d0),
        p(f, d1 * TAN, d1),
        p(f, -d1 * TAN, d1),
        [0, 1, 0],
        PAL.graphite,
        null,
        2,
        1,
      );
    }
    // Sill between the jambs and under the portal.
    if (side % 2 === 0)
      b.quad(
        p(f, -DOOR_HALF - 0.4, HALL_OUTER_M),
        p(f, DOOR_HALF + 0.4, HALL_OUTER_M),
        p(f, DOOR_HALF + 0.4, HALL_OUTER_M + 0.36),
        p(f, -DOOR_HALF - 0.4, HALL_OUTER_M + 0.36),
        [0, 1, 0],
        PAL.graphite,
      );
  }
  return b.build();
}
