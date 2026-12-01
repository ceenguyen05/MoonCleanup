// The solid parts of the home base (2026-11-23): CleanUp Crew HQ (game-data `BASE_HALL`) and the Vehicle Yard garage
// (`VEHICLE_YARD`). `WorksiteObstacles` carries their circle colliders like any other authored obstacle; this shell adds
// what vertical circles cannot express (flat walls, doorways under a lintel, roofs). Both movers, both client predictors
// and the third-person cameras use it.
//
// Avatar (per sub-step, from the position only, so every host and predictor agrees):
//   - wall runs are capsules of any height (smooth sliding, no hopping over them onto a roof);
//   - a doorway (or the garage front) is open up to its lintel: a body that would only graze it ducks under, a higher
//     one is kept out;
//   - indoors the feet stay below the roof (hall: a pyramid from the wall top to the peak, under any roof drawn over it;
//     garage: flat).
// Vehicle: the hall is solid (convex push-out along the nearest side, any height), so a vehicle stops at its doorways and
// one inside it (an old save) is moved out to the nearest side; nothing can tunnel through 24 m of solid in one tick. The
// garage is walls only: the bays are driven into. The chassis counts as its wheel rectangle (never less than the
// obstacle circle), so a long vehicle does not poke through a wall.
//
// Yard fixtures (the kiosk block and the lamp posts) are solid for avatars and loose items only: as vehicle colliders
// they wedged vehicles against the garage wall. A body above their top passes over.
//
// Loose items (pucks, stacks) collide like a very short avatar. Robots route around the walls (`route`, base-nav.ts) and
// the Albatross only hops where its arc clears the roofs (`hopClear`). `blocksBuild` is the footprint test of the Assembly
// Gun, the rails and the machines.
//
// Frame: metres east / north of the outpost's Assay Counter on the pad tangent plane, as both layouts. Allocation-free
// after construction: operands travel in typed arrays (see movement/avatar.ts).

import {
  BASE_HALL,
  baseHallColliders,
  baseHallWalls,
  outpostFrame,
  outpostLocalToUnit,
  VEHICLE_YARD,
  vehicleYardColliders,
  vehicleYardForward,
  vehicleYardPoint,
  vehicleYardWalls,
  WORKSITE_COLLISION,
  type BaseHallDef,
  type OutpostDef,
  type Vec3Like,
  type VehicleYardDef,
  type WorldContent,
} from "@moon-cleanup/game-data";
import type { SimGround } from "../movement/avatar";
import type { SimShell } from "../movement/obstacles";
import { BaseNav } from "./base-nav";

const D = Math.SQRT1_2;
/** A body this little above the lintel line (m, one sub-step) ducks under it instead of being pushed back. */
const DUCK_M = 0.15;
/** Head clearance under a roof (m). */
const ROOF_CLEAR_M = 0.1;
/** Points further than this (m) outside a building's walls never touch it: longest chassis, one tick, a camera boom. */
const NEAR_MARGIN_M = 8;
/** An avatar that comes down onto the kiosk slides off it by at most this much per sub-step (m). */
const SLIDE_OFF_M = 0.3;
/** Keep-out in front of the garage and of the kiosk counter (m): their floor and the customer's spot stay free. */
const FORECOURT_M = 1;
const COUNTER_FRONT_M = 1.2;
/** Roof structures above the wall top of the garage (gables, sign board), metres. */
const GARAGE_TOP_M = 2.5;
/** Deliveries land this far (m) outside the wall faces, within this much of the middle of the side. */
const DELIVERY_OUT_M = 0.8;
const DELIVERY_SPREAD_M = 2.5;
/** Clearance (m) of an Albatross over a roof. */
const HOP_OVER_M = 1;
/** Hops whose ends are both further than this (m) from the base cross it high up. */
const HOP_FAR_M = 400;
const BODY_AVATAR = 0;
const BODY_VEHICLE = 1;
const BODY_ITEM = 2;
/** Counter block: distance behind the customer's standing point, circle radius, offsets along the block, height (m). */
export const HALL_COUNTER_BACK_M = 1.2;
export const HALL_COUNTER_RADIUS_M = 0.4;
export const HALL_COUNTER_OFFSETS_M: readonly number[] = [-0.7, 0, 0.7];
export const HALL_COUNTER_HEIGHT_M = 1.1;

type Pad = Pick<OutpostDef, "latDeg" | "lonDeg">;

/** One authored base collider: unit direction of the centre, radius and height (m). */
export interface BaseCollider {
  readonly at: Vec3Like;
  readonly radiusM: number;
  readonly heightM: number;
}

/** Circle colliders of the base: hall walls, three per counter, garage walls. Cold path. */
export function baseColliders(
  pad: Pad,
  moonRadiusM: number,
  hall: BaseHallDef | null = BASE_HALL,
  yard: VehicleYardDef | null = VEHICLE_YARD,
): BaseCollider[] {
  const out: BaseCollider[] = [];
  const add = (e: number, n: number, radiusM: number, heightM: number): void => {
    out.push({ at: outpostLocalToUnit(pad, e, n, moonRadiusM), radiusM, heightM });
  };
  if (hall !== null) {
    for (const c of baseHallColliders(hall)) add(c.eastM, c.northM, hall.wallThicknessM / 2, hall.wallHeightM);
    for (const c of hall.counters) {
      for (const off of HALL_COUNTER_OFFSETS_M) {
        // Behind the standing point (away from the centre), spread along the wall (the front turned a quarter).
        const e = c.eastM - c.frontEast * HALL_COUNTER_BACK_M - c.frontNorth * off;
        const n = c.northM - c.frontNorth * HALL_COUNTER_BACK_M + c.frontEast * off;
        add(e, n, HALL_COUNTER_RADIUS_M, HALL_COUNTER_HEIGHT_M);
      }
    }
  }
  if (yard !== null) {
    for (const c of vehicleYardColliders(yard)) add(c.eastM, c.northM, yard.wallThicknessM / 2, yard.garageHeightM);
  }
  return out;
}

/** Unit direction of the Vehicle Yard centre (the Motor Pool point), or null without its outpost. */
export function vehicleYardDirection(
  content: Pick<WorldContent, "outposts">,
  moonRadiusM: number,
  yard: VehicleYardDef = VEHICLE_YARD,
): Vec3Like | null {
  const o = content.outposts.find((x) => x.id === yard.outpostId);
  return o === undefined ? null : outpostLocalToUnit(o, yard.eastM, yard.northM, moonRadiusM);
}

/** Wall record: start e, n, unit tangent e, n, length, height of its underside (0 = a wall, else a lintel). */
const SEG = 6;

class Building {
  readonly segs: Float64Array;
  /** Circle around the building (centre e, n; radius incl. `NEAR_MARGIN_M`). */
  readonly nearM: number;

  constructor(
    readonly ce: number,
    readonly cn: number,
    readonly half: number,
    /** Vehicles cannot enter: solid octagon of apothem `halfF`. */
    readonly solid: boolean,
    /** Octagon (hall) or oriented rectangle (garage) footprint of the roof. */
    readonly octagon: boolean,
    /** Rectangle forward axis; half extents along it and across (octagon: both the apothem). */
    readonly fe: number,
    readonly fn: number,
    readonly halfF: number,
    readonly halfR: number,
    readonly wallTopM: number,
    /** Roof rise per metre inward from the wall's inner face (0 = flat). */
    readonly roofSlope: number,
    /** e0, n0, e1, n1, underside height. */
    walls: readonly (readonly [number, number, number, number, number])[],
  ) {
    const s: number[] = [];
    let far = 0;
    for (const [e0, n0, e1, n1, under] of walls) {
      const len = Math.sqrt((e1 - e0) * (e1 - e0) + (n1 - n0) * (n1 - n0));
      s.push(e0, n0, (e1 - e0) / len, (n1 - n0) / len, len, under);
      for (const [e, n] of [
        [e0, n0],
        [e1, n1],
      ] as const) {
        far = Math.max(far, Math.sqrt((e - ce) * (e - ce) + (n - cn) * (n - cn)));
      }
    }
    this.segs = Float64Array.from(s);
    this.nearM = far + half + NEAR_MARGIN_M;
  }
}

function hallBuilding(hall: BaseHallDef): Building {
  const half = hall.wallThicknessM / 2;
  const A = hall.apothemM;
  const corner = A * Math.sqrt(4 - 2 * Math.SQRT2); // A / cos(22.5 degrees)
  const walls: [number, number, number, number, number][] = [];
  for (const w of baseHallWalls(hall)) {
    // Doorway ends are inset by the half thickness (the rounded end keeps the clear width); octagon corners are not.
    const len = Math.sqrt((w.e1 - w.e0) * (w.e1 - w.e0) + (w.n1 - w.n0) * (w.n1 - w.n0));
    const te = (w.e1 - w.e0) / len;
    const tn = (w.n1 - w.n0) / len;
    const a = Math.sqrt(w.e0 * w.e0 + w.n0 * w.n0) < corner - 0.1 ? half : 0;
    const b = Math.sqrt(w.e1 * w.e1 + w.n1 * w.n1) < corner - 0.1 ? half : 0;
    walls.push([w.e0 + te * a, w.n0 + tn * a, w.e1 - te * b, w.n1 - tn * b, 0]);
  }
  const g = hall.doorWidthM / 2 + half;
  for (const [e, n] of [
    [0, 1],
    [1, 0],
    [0, -1],
    [-1, 0],
  ] as const) {
    walls.push([e * A - n * g, n * A + e * g, e * A + n * g, n * A - e * g, hall.doorHeightM]);
  }
  const slope = (hall.roofPeakM - hall.wallHeightM) / (A - half);
  return new Building(0, 0, half, true, true, 1, 0, A, A, hall.wallHeightM, slope, walls);
}

function yardBuilding(yard: VehicleYardDef): Building {
  const half = yard.wallThicknessM / 2;
  const f = vehicleYardForward(yard);
  const c = vehicleYardPoint(-yard.garageDepthM / 2, 0, yard);
  const walls: [number, number, number, number, number][] = [];
  for (const w of vehicleYardWalls(yard)) walls.push([w.e0, w.n0, w.e1, w.n1, 0]);
  const l = vehicleYardPoint(0, -yard.garageHalfWidthM, yard);
  const r = vehicleYardPoint(0, yard.garageHalfWidthM, yard);
  walls.push([l.eastM, l.northM, r.eastM, r.northM, yard.garageHeightM]);
  return new Building(
    c.eastM,
    c.northM,
    half,
    false,
    false,
    f.eastM,
    f.northM,
    yard.garageDepthM / 2,
    yard.garageHalfWidthM,
    yard.garageHeightM,
    0,
    walls,
  );
}

/** Convex ground area of a building: corners (e, n) clockwise (east right, north up), and its highest part (m). */
interface Footprint {
  readonly corners: Float64Array;
  readonly topM: number;
}

function rectangle(yard: VehicleYardDef, f0: number, f1: number, r0: number, r1: number): Float64Array {
  const out = new Float64Array(8);
  const at = [f0, r0, f1, r0, f1, r1, f0, r1];
  for (let i = 0; i < 4; i++) {
    const p = vehicleYardPoint(at[2 * i]!, at[2 * i + 1]!, yard);
    out[2 * i] = p.eastM;
    out[2 * i + 1] = p.northM;
  }
  return out;
}

function hallFootprint(hall: BaseHallDef): Footprint {
  const a = hall.apothemM + hall.wallThicknessM / 2;
  const t = a * (Math.SQRT2 - 1); // tan(22.5 degrees)
  return { corners: Float64Array.of(-t, a, t, a, a, t, a, -t, t, -a, -t, -a, -a, -t, -a, t), topM: hall.roofPeakM };
}

function yardFootprints(yard: VehicleYardDef): Footprint[] {
  const half = yard.wallThicknessM / 2;
  const w = yard.garageHalfWidthM + half;
  const k = yard.kioskBox;
  return [
    {
      corners: rectangle(yard, -yard.garageDepthM - half, FORECOURT_M, -w, w),
      topM: yard.garageHeightM + GARAGE_TOP_M,
    },
    { corners: rectangle(yard, k.f0, k.f1 + COUNTER_FRONT_M, k.r0, k.r1), topM: yard.kioskHeightM },
  ];
}

/**
 * Default Motor Pool point of a room: the Vehicle Yard of its world content, else of the base on its ground (a room hosted
 * without world content still stands on the same worksite), else null (the caller keeps its spawn point).
 */
export function defaultMotorPoolPoint(
  content: Pick<WorldContent, "outposts"> | null | undefined,
  ground: SimGround,
  moonRadiusM: number,
): Vec3Like | null {
  if (content !== null && content !== undefined) return vehicleYardDirection(content, moonRadiusM);
  return ground.obstacles?.shell?.motorPool ?? null;
}

export class BaseShell implements SimShell {
  readonly motorPool: Vec3Like | null;
  /** up (0..2), east (3..5), north (6..8) of the outpost. */
  private readonly f = new Float64Array(9);
  private readonly buildings: readonly Building[];
  private readonly nearCos: number;
  /** Local coordinates of `near` / `crosses` (e, n, h). */
  private readonly q = new Float64Array(6);
  /** Working position of a resolve: e, n, ceiling of the feet. */
  private readonly w = new Float64Array(3);
  /** Up at the body of the running resolve. */
  private readonly u = new Float64Array(3);
  /** Yard frame of the fixtures: centre e, n, forward e, n; kiosk block f0, f1, r0, r1, height; post radius, height. */
  private readonly fx = new Float64Array(11);
  /** Lamp post feet (e, n). */
  private readonly posts: Float64Array;
  private readonly footprints: readonly Footprint[];
  private readonly nav: BaseNav;
  /** Operands of `nav.route` / `hopClear` and the piece corners of `blocksBuild`. */
  private readonly io = new Float64Array(8);
  private readonly rect = new Float64Array(8);

  /** `padRadiusM`: distance of the base's floor from the moon centre. */
  constructor(
    pad: Pad,
    readonly moonRadiusM: number,
    readonly padRadiusM: number = moonRadiusM,
    readonly hall: BaseHallDef | null = BASE_HALL,
    readonly yard: VehicleYardDef | null = VEHICLE_YARD,
    private readonly avatarRadiusM: number = WORKSITE_COLLISION.avatarRadiusM,
  ) {
    const fr = outpostFrame(pad);
    this.f.set([fr.up.x, fr.up.y, fr.up.z, fr.east.x, fr.east.y, fr.east.z, fr.north.x, fr.north.y, fr.north.z]);
    this.motorPool = yard === null ? null : outpostLocalToUnit(pad, yard.eastM, yard.northM, moonRadiusM);
    const list: Building[] = [];
    if (hall !== null) list.push(hallBuilding(hall));
    if (yard !== null) list.push(yardBuilding(yard));
    this.buildings = list;
    const posts: number[] = [];
    const prints: Footprint[] = [];
    if (hall !== null) prints.push(hallFootprint(hall));
    if (yard !== null) {
      const d = vehicleYardForward(yard);
      const k = yard.kioskBox;
      this.fx.set([yard.eastM, yard.northM, d.eastM, d.northM, k.f0, k.f1, k.r0, k.r1, yard.kioskHeightM]);
      this.fx[9] = yard.lampPostRadiusM;
      this.fx[10] = yard.lampPostHeightM;
      for (const l of yard.lampPosts) {
        const p = vehicleYardPoint(l.f, l.r, yard);
        posts.push(p.eastM, p.northM);
      }
      prints.push(...yardFootprints(yard));
    }
    this.posts = Float64Array.from(posts);
    this.footprints = prints;
    this.nav = new BaseNav(hall, yard);
    let far = 0;
    for (const b of list) far = Math.max(far, Math.sqrt(b.ce * b.ce + b.cn * b.cn) + b.nearM);
    const a = (far + 1) / moonRadiusM;
    this.nearCos = 1 - 0.5 * a * a;
  }

  near(p: Float64Array): boolean {
    const f = this.f;
    const x = p[0]!;
    const y = p[1]!;
    const z = p[2]!;
    const d = x * f[0]! + y * f[1]! + z * f[2]!;
    if (!(d > 0 && d * d > this.nearCos * this.nearCos * (x * x + y * y + z * z))) return false;
    const q = this.q;
    this.toLocal(p, q);
    const bs = this.buildings;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i]!;
      const de = q[0]! - b.ce;
      const dn = q[1]! - b.cn;
      if (de * de + dn * dn < b.nearM * b.nearM) return true;
    }
    return false;
  }

  toLocal(p: Float64Array, out: Float64Array): void {
    const f = this.f;
    const x = p[0]!;
    const y = p[1]!;
    const z = p[2]!;
    const k = this.moonRadiusM / (x * f[0]! + y * f[1]! + z * f[2]!);
    out[0] = (x * f[3]! + y * f[4]! + z * f[5]!) * k;
    out[1] = (x * f[6]! + y * f[7]! + z * f[8]!) * k;
    out[2] = Math.sqrt(x * x + y * y + z * z) - this.padRadiusM;
  }

  distance(io: Float64Array): void {
    const e = io[0]!;
    const n = io[1]!;
    const h = io[2]!;
    let best = 1e12;
    const bs = this.buildings;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i]!;
      const S = b.segs;
      const over = h > b.wallTopM ? h - b.wallTopM : 0;
      for (let o = 0; o < S.length; o += SEG) {
        const dx = e - S[o]!;
        const dy = n - S[o + 1]!;
        const t = Math.max(0, Math.min(S[o + 4]!, dx * S[o + 2]! + dy * S[o + 3]!));
        const qx = dx - t * S[o + 2]!;
        const qy = dy - t * S[o + 3]!;
        const flat = Math.max(Math.sqrt(qx * qx + qy * qy) - b.half, 0);
        const dz = h < S[o + 5]! ? S[o + 5]! - h : over;
        best = Math.min(best, flat * flat + dz * dz);
      }
      // Roof sheet.
      const de = e - b.ce;
      const dn = n - b.cn;
      let m: number;
      let outside: number;
      if (b.octagon) {
        const ae = Math.abs(de);
        const an = Math.abs(dn);
        m = Math.max(ae, an, (ae + an) * D);
        outside = m - b.halfF - b.half;
      } else {
        m = 0;
        const a = Math.abs(de * b.fe + dn * b.fn) - b.halfF;
        const c = Math.abs(de * b.fn - dn * b.fe) - b.halfR;
        outside = Math.max(a, c) - b.half;
      }
      const s = b.roofSlope;
      const roof = b.wallTopM + s * (b.halfF - b.half - m);
      const dz = Math.max(Math.abs(h - roof) / Math.sqrt(1 + s * s) - ROOF_CLEAR_M, 0);
      const dx = Math.max(outside, 0);
      best = Math.min(best, dx * dx + dz * dz);
    }
    io[3] = Math.sqrt(best);
  }

  crosses(a: Float64Array, b: Float64Array): boolean {
    const q = this.q;
    this.toLocal(a, q);
    const e0 = q[0]!;
    const n0 = q[1]!;
    this.toLocal(b, q);
    const de = q[0]! - e0;
    const dn = q[1]! - n0;
    const bs = this.buildings;
    for (let i = 0; i < bs.length; i++) {
      const S = bs[i]!.segs;
      for (let o = 0; o < S.length; o += SEG) {
        if (S[o + 5]! > 0) continue;
        const te = S[o + 2]!;
        const tn = S[o + 3]!;
        const det = te * dn - tn * de;
        if (det > -1e-9 && det < 1e-9) continue;
        const re = e0 - S[o]!;
        const rn = n0 - S[o + 1]!;
        const along = (re * dn - rn * de) / det;
        const t = (re * tn - rn * te) / det;
        if (along >= 0 && along <= S[o + 4]! && t >= 0 && t <= 1) return true;
      }
    }
    return false;
  }

  resolveAvatar(st: Float64Array): number {
    return this.resolve(st, BODY_AVATAR);
  }

  resolveVehicle(st: Float64Array): number {
    return this.resolve(st, BODY_VEHICLE);
  }

  resolveItem(st: Float64Array): number {
    return this.resolve(st, BODY_ITEM);
  }

  blocksBuild(io: Float64Array): boolean {
    const f = this.f;
    if (!(io[0]! * f[0]! + io[1]! * f[1]! + io[2]! * f[2]! > 0.5)) return false;
    const q = this.q;
    this.toLocal(io, q);
    const e = q[0]!;
    const n = q[1]!;
    let he = io[3]! * f[3]! + io[4]! * f[4]! + io[5]! * f[5]!;
    let hn = io[3]! * f[6]! + io[4]! * f[7]! + io[5]! * f[8]!;
    const hl = Math.sqrt(he * he + hn * hn);
    if (hl > 1e-9) {
      he /= hl;
      hn /= hl;
    } else {
      he = 0;
      hn = 1;
    }
    const w = io[6]!;
    const d = io[7]!;
    // Corners of the piece; right of heading (e, n) is (n, -e).
    const c = this.rect;
    for (let i = 0; i < 4; i++) {
      const a = i === 0 || i === 3 ? -w : w;
      const b = i < 2 ? d : -d;
      c[2 * i] = e + hn * a + he * b;
      c[2 * i + 1] = n - he * a + hn * b;
    }
    for (let k = 0; k < this.footprints.length; k++) {
      const p = this.footprints[k]!;
      if (io[8]! >= p.topM) continue;
      if (!separated(p.corners, c) && !separated(c, p.corners)) return true;
    }
    return false;
  }

  deliverySpot(io: Float64Array): boolean {
    const f = this.f;
    if (!(io[0]! * f[0]! + io[1]! * f[1]! + io[2]! * f[2]! > 0)) return false;
    const q = this.q;
    this.toLocal(io, q);
    const w = this.w;
    const u = this.u;
    const hall = this.hall;
    const yard = this.yard;
    const body = this.avatarRadiusM;
    if (hall !== null) {
      const lim = hall.apothemM + hall.wallThicknessM / 2 + body;
      const ae = Math.abs(q[0]!);
      const an = Math.abs(q[1]!);
      if (ae < lim && an < lim && (ae + an) * D < lim) {
        // A solid (diagonal) side, so nothing is put in a doorway.
        const se = q[0]! < 0 ? -D : D;
        const sn = q[1]! < 0 ? -D : D;
        const along = -q[0]! * sn + q[1]! * se;
        const t = Math.max(-DELIVERY_SPREAD_M, Math.min(DELIVERY_SPREAD_M, along));
        const out = lim + DELIVERY_OUT_M;
        w[0] = se * out - sn * t;
        w[1] = sn * out + se * t;
        u[0] = se;
        u[1] = sn;
        this.writeOut(io);
        return true;
      }
    }
    if (yard !== null) {
      const X = this.fx;
      const de = q[0]! - X[0]!;
      const dn = q[1]! - X[1]!;
      const ff = de * X[2]! + dn * X[3]!;
      const rr = de * X[3]! - dn * X[2]!;
      const half = yard.wallThicknessM / 2 + body;
      const wide = yard.garageHalfWidthM + half;
      if (ff > -yard.garageDepthM - half && ff < FORECOURT_M && rr > -wide && rr < wide) {
        const out = FORECOURT_M + DELIVERY_OUT_M;
        w[0] = X[0]! + X[2]! * out + X[3]! * rr;
        w[1] = X[1]! + X[3]! * out - X[2]! * rr;
        u[0] = X[2]!;
        u[1] = X[3]!;
        this.writeOut(io);
        return true;
      }
    }
    return false;
  }

  /** `io[0..2]` = the local point `w[0..1]` at its old distance, `io[3..5]` = the tangent of the local direction `u[0..1]`. */
  private writeOut(io: Float64Array): void {
    const f = this.f;
    const u = this.u;
    const l = Math.sqrt(io[0]! * io[0]! + io[1]! * io[1]! + io[2]! * io[2]!);
    this.write(io, l);
    const x = f[3]! * u[0]! + f[6]! * u[1]!;
    const y = f[4]! * u[0]! + f[7]! * u[1]!;
    const z = f[5]! * u[0]! + f[8]! * u[1]!;
    const d = (x * io[0]! + y * io[1]! + z * io[2]!) / (l * l);
    const tx = x - d * io[0]!;
    const ty = y - d * io[1]!;
    const tz = z - d * io[2]!;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    io[3] = tx / tl;
    io[4] = ty / tl;
    io[5] = tz / tl;
  }

  route(io: Float64Array): boolean {
    const f = this.f;
    const ax = io[0]!;
    const ay = io[1]!;
    const az = io[2]!;
    const wa = ax * f[0]! + ay * f[1]! + az * f[2]!;
    if (!(wa > this.nearCos)) return false;
    // A far target: any nearer point of the same great circle leads the same way.
    let s = 1;
    const wb = io[3]! * f[0]! + io[4]! * f[1]! + io[5]! * f[2]!;
    for (let k = 0; k < 12 && wa + (wb - wa) * s < 0.5; k++) s *= 0.5;
    const g = this.io;
    const R = this.moonRadiusM;
    g[0] = ((ax * f[3]! + ay * f[4]! + az * f[5]!) * R) / wa;
    g[1] = ((ax * f[6]! + ay * f[7]! + az * f[8]!) * R) / wa;
    const bx = ax + (io[3]! - ax) * s;
    const by = ay + (io[4]! - ay) * s;
    const bz = az + (io[5]! - az) * s;
    const w = bx * f[0]! + by * f[1]! + bz * f[2]!;
    g[2] = ((bx * f[3]! + by * f[4]! + bz * f[5]!) * R) / w;
    g[3] = ((bx * f[6]! + by * f[7]! + bz * f[8]!) * R) / w;
    if (!this.nav.route(g)) return false;
    const x = f[0]! + (f[3]! * g[4]! + f[6]! * g[5]!) / R;
    const y = f[1]! + (f[4]! * g[4]! + f[7]! * g[5]!) / R;
    const z = f[2]! + (f[5]! * g[4]! + f[8]! * g[5]!) / R;
    const l = Math.sqrt(x * x + y * y + z * z);
    io[6] = x / l;
    io[7] = y / l;
    io[8] = z / l;
    return true;
  }

  hopClear(io: Float64Array): boolean {
    const f = this.f;
    const R = this.moonRadiusM;
    const far = HOP_FAR_M / R;
    const cosFar = 1 - 0.5 * far * far;
    const wa = io[0]! * f[0]! + io[1]! * f[1]! + io[2]! * f[2]!;
    const wb = io[3]! * f[0]! + io[4]! * f[1]! + io[5]! * f[2]!;
    if (wa < cosFar && wb < cosFar) return true;
    const dx = io[3]! - io[0]!;
    const dy = io[4]! - io[1]!;
    const dz = io[5]! - io[2]!;
    const peak = 4 * Math.min(io[6]!, io[7]! * Math.sqrt(dx * dx + dy * dy + dz * dz) * R);
    // The part of the chord on the base's side of the Moon: s0 .. s1.
    let s0 = 0;
    let s1 = 1;
    for (let k = 0; k < 12 && wa + (wb - wa) * s0 < 0.5; k++) s0 = 1 - (1 - s0) * 0.5;
    for (let k = 0; k < 12 && wa + (wb - wa) * s1 < 0.5; k++) s1 *= 0.5;
    const w0 = wa + (wb - wa) * s0;
    const w1 = wa + (wb - wa) * s1;
    const g = this.io;
    g[0] = ((io[0]! + dx * s0) * f[3]! + (io[1]! + dy * s0) * f[4]! + (io[2]! + dz * s0) * f[5]!) * (R / w0);
    g[1] = ((io[0]! + dx * s0) * f[6]! + (io[1]! + dy * s0) * f[7]! + (io[2]! + dz * s0) * f[8]!) * (R / w0);
    g[2] = ((io[0]! + dx * s1) * f[3]! + (io[1]! + dy * s1) * f[4]! + (io[2]! + dz * s1) * f[5]!) * (R / w1);
    g[3] = ((io[0]! + dx * s1) * f[6]! + (io[1]! + dy * s1) * f[7]! + (io[2]! + dz * s1) * f[8]!) * (R / w1);
    for (let k = 0; k < this.footprints.length; k++) {
      const p = this.footprints[k]!;
      if (!this.clip(p.corners)) continue;
      // Chord parameter of both crossings (the projection bends it); the arc is lowest at one of them.
      for (let i = 4; i < 6; i++) {
        const t = g[i]!;
        const m = (t * w0) / (t * w0 + (1 - t) * w1);
        const s = s0 + (s1 - s0) * m;
        if (peak * s * (1 - s) < p.topM + HOP_OVER_M) return false;
      }
    }
    return true;
  }

  /** Part of the local leg `io[0..1]` - `io[2..3]` inside a convex area into `io[4..5]` (0 .. 1); false when none. */
  private clip(c: Float64Array): boolean {
    const g = this.io;
    let t0 = 0;
    let t1 = 1;
    const n = c.length;
    for (let i = 0; i < n; i += 2) {
      const j = (i + 2) % n;
      const ne = c[j + 1]! - c[i + 1]!;
      const nn = c[i]! - c[j]!;
      // Inward distance of both ends (scaled).
      const a = (g[0]! - c[i]!) * ne + (g[1]! - c[i + 1]!) * nn;
      const b = (g[2]! - c[i]!) * ne + (g[3]! - c[i + 1]!) * nn;
      if (a < 0 && b < 0) return false;
      if (a < 0) t0 = Math.max(t0, a / (a - b));
      else if (b < 0) t1 = Math.min(t1, a / (a - b));
    }
    if (t0 >= t1) return false;
    g[4] = t0;
    g[5] = t1;
    return true;
  }

  pushOut(p: Float64Array): void {
    const bs = this.buildings;
    const q = this.q;
    this.toLocal(p, q);
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i]!;
      if (!b.solid) continue;
      const w = this.w;
      w[0] = q[0]!;
      w[1] = q[1]!;
      const ae = Math.abs(w[0]!);
      const an = Math.abs(w[1]!);
      const lim = b.halfF + b.half + this.avatarRadiusM;
      const diag = (ae + an) * D;
      const m = Math.max(ae, an, diag);
      if (m >= lim) continue;
      if (diag === m) {
        w[0] = w[0]! + Math.sign(w[0]!) * D * (lim - m);
        w[1] = w[1]! + Math.sign(w[1]!) * D * (lim - m);
      } else if (ae === m) w[0] = w[0]! < 0 ? -lim : lim;
      else w[1] = w[1]! < 0 ? -lim : lim;
      this.write(p, q[2]! + this.padRadiusM);
    }
  }

  /** `st[0..2]` = the working local position at distance `r` from the moon centre. Cold path only (double argument). */
  private write(st: Float64Array, r: number): void {
    const f = this.f;
    const w = this.w;
    const R = this.moonRadiusM;
    const x = f[0]! + (f[3]! * w[0]! + f[6]! * w[1]!) / R;
    const y = f[1]! + (f[4]! * w[0]! + f[7]! * w[1]!) / R;
    const z = f[2]! + (f[5]! * w[0]! + f[8]! * w[1]!) / R;
    const k = r / Math.sqrt(x * x + y * y + z * z);
    st[0] = x * k;
    st[1] = y * k;
    st[2] = z * k;
  }

  /** See `SimShell`. One body against every building it is near. */
  private resolve(st: Float64Array, bodyKind: number): number {
    const vehicle = bodyKind === BODY_VEHICLE;
    const f = this.f;
    const R = this.moonRadiusM;
    const px = st[0]!;
    const py = st[1]!;
    const pz = st[2]!;
    const l = Math.sqrt(px * px + py * py + pz * pz);
    const ux = px / l;
    const uy = py / l;
    const uz = pz / l;
    this.u[0] = ux;
    this.u[1] = uy;
    this.u[2] = uz;
    const k = R / (px * f[0]! + py * f[1]! + pz * f[2]!);
    let e = (px * f[3]! + py * f[4]! + pz * f[5]!) * k;
    let n = (px * f[6]! + py * f[7]! + pz * f[8]!) * k;
    const h = l - this.padRadiusM;
    const body = st[6]!;
    const height = st[8]!;
    // Chassis rectangle (0 for an avatar): heading in the local frame, half length, half width.
    const he = st[9]! * f[3]! + st[10]! * f[4]! + st[11]! * f[5]!;
    const hn = st[9]! * f[6]! + st[10]! * f[7]! + st[11]! * f[8]!;
    const L = st[12]!;
    const W = st[13]!;
    const w = this.w;
    w[2] = 1e9;
    let hits = 0;
    const bs = this.buildings;
    if (!vehicle) {
      const X = this.fx;
      // Kiosk block: the body circle leaves it by the shortest way.
      if (h < X[8]!) {
        const de = e - X[0]!;
        const dn = n - X[1]!;
        const ff = de * X[2]! + dn * X[3]!;
        const rr = de * X[3]! - dn * X[2]!;
        const df = ff < X[4]! ? ff - X[4]! : ff > X[5]! ? ff - X[5]! : 0;
        const dr = rr < X[6]! ? rr - X[6]! : rr > X[7]! ? rr - X[7]! : 0;
        const d2 = df * df + dr * dr;
        if (d2 < body * body) {
          let nf = 0;
          let nr = 0;
          let push = 0;
          if (d2 > 1e-12) {
            const d = Math.sqrt(d2);
            nf = df / d;
            nr = dr / d;
            push = body - d;
          } else {
            const back = ff - X[4]!;
            const front = X[5]! - ff;
            const left = rr - X[6]!;
            const right = X[7]! - rr;
            const least = Math.min(back, front, left, right);
            if (least === front) nf = 1;
            else if (least === back) nf = -1;
            else if (least === left) nr = -1;
            else nr = 1;
            push = least + body;
          }
          if (bodyKind === BODY_AVATAR && push > SLIDE_OFF_M) push = SLIDE_OFF_M;
          const ne = nf * X[2]! + nr * X[3]!;
          const nn = nf * X[3]! - nr * X[2]!;
          e += ne * push;
          n += nn * push;
          hits++;
          w[0] = ne;
          w[1] = nn;
          this.slide(st);
        }
      }
      if (h < X[10]!) {
        const P = this.posts;
        const reach = body + X[9]!;
        for (let o = 0; o < P.length; o += 2) {
          const de = e - P[o]!;
          const dn = n - P[o + 1]!;
          const d2 = de * de + dn * dn;
          if (d2 >= reach * reach) continue;
          const d = Math.sqrt(d2);
          const ne = d > 1e-6 ? de / d : X[2]!;
          const nn = d > 1e-6 ? dn / d : X[3]!;
          e += ne * (reach - d);
          n += nn * (reach - d);
          hits++;
          w[0] = ne;
          w[1] = nn;
          this.slide(st);
        }
      }
    }
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i]!;
      const be = e - b.ce;
      const bn = n - b.cn;
      if (be * be + bn * bn > b.nearM * b.nearM) continue;
      if (vehicle && b.solid) {
        // Solid octagon: out along the side with the least overlap.
        let pen = 1e9;
        let ne = 0;
        let nn = 0;
        for (let s = 0; s < 8; s++) {
          const odd = (s & 1) === 1;
          const ae = odd ? (s === 1 || s === 7 ? D : -D) : s === 0 ? 1 : s === 4 ? -1 : 0;
          const an = odd ? (s < 4 ? D : -D) : s === 2 ? 1 : s === 6 ? -1 : 0;
          const c = Math.abs(he * ae + hn * an);
          const sup = c * L + Math.sqrt(Math.max(0, 1 - c * c)) * W;
          const p = b.halfF + b.half + (sup > body ? sup : body) - ((e - b.ce) * ae + (n - b.cn) * an);
          if (p < pen) {
            pen = p;
            ne = ae;
            nn = an;
          }
        }
        if (pen <= 0) continue;
        e += ne * pen;
        n += nn * pen;
        hits++;
        w[0] = ne;
        w[1] = nn;
        this.slide(st);
        continue;
      }
      const S = b.segs;
      const diag = Math.sqrt(L * L + W * W);
      const far = b.half + (diag > body ? diag : body);
      for (let pass = 0; pass < 2; pass++) {
        let moved = false;
        for (let o = 0; o < S.length; o += SEG) {
          const te = S[o + 2]!;
          const tn = S[o + 3]!;
          const dx = e - S[o]!;
          const dy = n - S[o + 1]!;
          let t = dx * te + dy * tn;
          if (t < 0) t = 0;
          else if (t > S[o + 4]!) t = S[o + 4]!;
          const qx = dx - t * te;
          const qy = dy - t * tn;
          const d2 = qx * qx + qy * qy;
          if (d2 >= far * far) continue;
          const d = Math.sqrt(d2);
          const ne = d > 1e-6 ? qx / d : -tn;
          const nn = d > 1e-6 ? qy / d : te;
          const c = Math.abs(he * ne + hn * nn);
          const sup = c * L + Math.sqrt(Math.max(0, 1 - c * c)) * W;
          const reach = b.half + (sup > body ? sup : body);
          if (d >= reach) continue;
          const under = S[o + 5]!;
          if (under > 0 && h <= under - height + DUCK_M) {
            // Below the lintel (or grazing it): the doorway is open, the head stays under it.
            if (under - height < w[2]!) w[2] = under - height;
            continue;
          }
          e += ne * (reach - d);
          n += nn * (reach - d);
          hits++;
          moved = true;
          w[0] = ne;
          w[1] = nn;
          this.slide(st);
        }
        if (!moved) break;
      }
      // Roof over the feet.
      const de = e - b.ce;
      const dn = n - b.cn;
      let cap = 1e9;
      if (b.octagon) {
        const ae = Math.abs(de);
        const an = Math.abs(dn);
        const m = Math.max(ae, an, (ae + an) * D);
        if (m < b.halfF) {
          const inner = b.halfF - b.half;
          cap = b.wallTopM - height - ROOF_CLEAR_M + (m < inner ? b.roofSlope * (inner - m) : 0);
        }
      } else if (Math.abs(de * b.fe + dn * b.fn) < b.halfF && Math.abs(de * b.fn - dn * b.fe) < b.halfR)
        cap = b.wallTopM - height - ROOF_CLEAR_M;
      if (cap < w[2]!) w[2] = cap;
    }
    const capped = h > w[2]!;
    if (hits === 0 && !capped) return 0;
    const top = capped ? this.padRadiusM + w[2]! : l;
    const x = f[0]! + (f[3]! * e + f[6]! * n) / R;
    const y = f[1]! + (f[4]! * e + f[7]! * n) / R;
    const z = f[2]! + (f[5]! * e + f[8]! * n) / R;
    const s = top / Math.sqrt(x * x + y * y + z * z);
    st[0] = x * s;
    st[1] = y * s;
    st[2] = z * s;
    if (capped) {
      hits++;
      const vr = st[3]! * ux + st[4]! * uy + st[5]! * uz;
      if (vr > 0) {
        st[3] = st[3]! - vr * ux;
        st[4] = st[4]! - vr * uy;
        st[5] = st[5]! - vr * uz;
      }
    }
    return hits;
  }

  /** Drops the velocity `st[3..5]` into a wall whose outward normal is (w[0] east, w[1] north), tangent at `u`. */
  private slide(st: Float64Array): void {
    const f = this.f;
    const ux = this.u[0]!;
    const uy = this.u[1]!;
    const uz = this.u[2]!;
    const ne = this.w[0]!;
    const nn = this.w[1]!;
    let x = f[3]! * ne + f[6]! * nn;
    let y = f[4]! * ne + f[7]! * nn;
    let z = f[5]! * ne + f[8]! * nn;
    const d = x * ux + y * uy + z * uz;
    x -= d * ux;
    y -= d * uy;
    z -= d * uz;
    const l = Math.sqrt(x * x + y * y + z * z);
    const vn = (st[3]! * x + st[4]! * y + st[5]! * z) / l;
    if (vn < 0) {
      const g = vn / l;
      st[3] = st[3]! - g * x;
      st[4] = st[4]! - g * y;
      st[5] = st[5]! - g * z;
    }
  }
}

/** Some edge of the convex area `a` has all of the convex area `b` on its outer side (both listed clockwise). */
function separated(a: Float64Array, b: Float64Array): boolean {
  const n = a.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    const ne = a[j + 1]! - a[i + 1]!;
    const nn = a[i]! - a[j]!;
    let out = true;
    for (let k = 0; k < b.length; k += 2) {
      if ((b[k]! - a[i]!) * ne + (b[k + 1]! - a[i + 1]!) * nn > 0) {
        out = false;
        break;
      }
    }
    if (out) return true;
  }
  return false;
}
