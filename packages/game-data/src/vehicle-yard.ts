// Vehicle Yard: the open garage and service kiosk outside CleanUp Crew HQ where vehicles are bought, upgraded, called out and
// stored. One layout for the sim (Motor Pool point, wall, kiosk and lamp post colliders), the client model and the kiosk
// prompt.
//
// Frame: metres east / north of the Assay Counter (as base-hall.ts). Local axes of the yard: `f` forward (out of the
// garage, toward the hall), `r` to the right of someone looking along `f`.

import type { BaseWallSegment } from "./base-hall";

export interface YardPoint {
  readonly eastM: number;
  readonly northM: number;
}

export interface VehicleYardDef {
  readonly outpostId: string;
  /** Yard centre: the Motor Pool point of the sim (call / store reach is measured from here). */
  readonly eastM: number;
  readonly northM: number;
  /** Half width (along r) and depth (behind the centre, along -f) of the garage; the front is open. */
  readonly garageHalfWidthM: number;
  readonly garageDepthM: number;
  readonly garageHeightM: number;
  readonly wallThicknessM: number;
  readonly colliderSpacingM: number;
  /** Parking bays inside the garage, as (f, r) of their centres. */
  readonly bays: readonly { readonly f: number; readonly r: number }[];
  readonly bayWidthM: number;
  readonly bayLengthM: number;
  /** Service kiosk: where the customer stands, as (f, r), and its reach. */
  readonly kiosk: { readonly f: number; readonly r: number; readonly reachM: number };
  /** The kiosk's solid block (counter, side walls, back wall) as (f, r) ranges, and its height. */
  readonly kioskBox: { readonly f0: number; readonly f1: number; readonly r0: number; readonly r1: number };
  readonly kioskHeightM: number;
  /** Free-standing lamp posts, as (f, r) of their foot. */
  readonly lampPosts: readonly { readonly f: number; readonly r: number }[];
  readonly lampPostRadiusM: number;
  readonly lampPostHeightM: number;
}

export const VEHICLE_YARD: VehicleYardDef = {
  outpostId: "outpost.boreal",
  eastM: 30,
  northM: 26,
  garageHalfWidthM: 9,
  garageDepthM: 9,
  garageHeightM: 5,
  wallThicknessM: 0.6,
  colliderSpacingM: 0.7,
  bays: [
    { f: -4.6, r: -5.7 },
    { f: -4.6, r: 0 },
    { f: -4.6, r: 5.7 },
  ],
  bayWidthM: 5.2,
  bayLengthM: 7.6,
  kiosk: { f: 3, r: -11.5, reachM: 3 },
  kioskBox: { f0: 0.6, f1: 2.5, r0: -13.34, r1: -9.66 },
  kioskHeightM: 3.5,
  lampPosts: [
    { f: 1.9, r: -8.9 },
    { f: 1.9, r: 8.9 },
  ],
  lampPostRadiusM: 0.16,
  lampPostHeightM: 4.1,
};

/** Unit forward (toward the hall centre) of the yard. */
export function vehicleYardForward(yard: VehicleYardDef = VEHICLE_YARD): YardPoint {
  const l = Math.hypot(yard.eastM, yard.northM);
  return { eastM: -yard.eastM / l, northM: -yard.northM / l };
}

/** East / north of a local (f, r) point. Right of forward (e, n) is (n, -e). */
export function vehicleYardPoint(f: number, r: number, yard: VehicleYardDef = VEHICLE_YARD): YardPoint {
  const d = vehicleYardForward(yard);
  return { eastM: yard.eastM + d.eastM * f + d.northM * r, northM: yard.northM + d.northM * f - d.eastM * r };
}

/** Garage walls (centre lines): back, left, right. */
export function vehicleYardWalls(yard: VehicleYardDef = VEHICLE_YARD): BaseWallSegment[] {
  const w = yard.garageHalfWidthM;
  const b = -yard.garageDepthM;
  const seg = (f0: number, r0: number, f1: number, r1: number): BaseWallSegment => {
    const p = vehicleYardPoint(f0, r0, yard);
    const q = vehicleYardPoint(f1, r1, yard);
    return { e0: p.eastM, n0: p.northM, e1: q.eastM, n1: q.northM };
  };
  return [seg(b, -w, b, w), seg(b, -w, 0, -w), seg(b, w, 0, w)];
}

/** Centre points of the wall collider circles (radius `wallThicknessM / 2`). */
export function vehicleYardColliders(yard: VehicleYardDef = VEHICLE_YARD): YardPoint[] {
  const out: YardPoint[] = [];
  for (const s of vehicleYardWalls(yard)) {
    const n = Math.ceil(Math.hypot(s.e1 - s.e0, s.n1 - s.n0) / yard.colliderSpacingM);
    for (let k = 0; k <= n; k++)
      out.push({ eastM: s.e0 + ((s.e1 - s.e0) * k) / n, northM: s.n0 + ((s.n1 - s.n0) * k) / n });
  }
  return out;
}
