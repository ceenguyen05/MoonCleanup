// CleanUp Crew HQ: the enclosed home base around the home outpost's Assay Counter. One layout for the sim's wall colliders,
// the client's hall model and the shop counters, so what the player sees, bumps into and uses always agrees.
//
// Frame: metres east / north of the Assay Counter on the outpost's pad tangent plane (`outpostLocalToUnit`).
// Plan: a regular octagon (apothem `apothemM`) with sides facing N, NE, E, SE, S, SW, W, NW. The four cardinal sides
// carry a doorway in the middle, in line with the Receiving Gates outside (15 m); the four diagonal sides are solid and
// hold one counter each, facing the centre.

/** What a counter sells; each opens its own shop screen. */
export type BaseCounterKind = "sweeper_rack" | "upgrade_bench" | "vehicle_bay" | "promotions_board";

export interface BaseCounterDef {
  readonly kind: BaseCounterKind;
  /** Where the customer stands to use it (reach is measured from here). */
  readonly eastM: number;
  readonly northM: number;
  /** Unit direction from the counter toward the hall centre. */
  readonly frontEast: number;
  readonly frontNorth: number;
  readonly reachM: number;
}

export interface BaseWallSegment {
  readonly e0: number;
  readonly n0: number;
  readonly e1: number;
  readonly n1: number;
}

export interface BaseHallDef {
  readonly outpostId: string;
  readonly apothemM: number;
  readonly wallHeightM: number;
  readonly wallThicknessM: number;
  /** Clear width of each doorway. */
  readonly doorWidthM: number;
  readonly doorHeightM: number;
  /** Highest point of the roof. */
  readonly roofPeakM: number;
  /** Spacing of the wall collider circles along a wall. */
  readonly colliderSpacingM: number;
  readonly counters: readonly BaseCounterDef[];
}

const COUNTER_DISTANCE_M = 9;
const COUNTER_REACH_M = 2.6;
const D = Math.SQRT1_2;

function counter(kind: BaseCounterKind, east: -1 | 1, north: -1 | 1): BaseCounterDef {
  return {
    kind,
    eastM: east * COUNTER_DISTANCE_M * D,
    northM: north * COUNTER_DISTANCE_M * D,
    frontEast: -east * D,
    frontNorth: -north * D,
    reachM: COUNTER_REACH_M,
  };
}

export const BASE_HALL: BaseHallDef = {
  outpostId: "outpost.boreal",
  apothemM: 12,
  wallHeightM: 4.6,
  wallThicknessM: 0.6,
  doorWidthM: 5,
  doorHeightM: 3.6,
  roofPeakM: 7.2,
  colliderSpacingM: 0.7,
  counters: [
    counter("sweeper_rack", 1, 1),
    counter("upgrade_bench", 1, -1),
    counter("vehicle_bay", -1, -1),
    counter("promotions_board", -1, 1),
  ],
};

/** Solid wall runs of the hall (centre lines): one per diagonal side, two per doorway side. */
export function baseHallWalls(hall: BaseHallDef = BASE_HALL): BaseWallSegment[] {
  const out: BaseWallSegment[] = [];
  const half = hall.apothemM * Math.tan(Math.PI / 8);
  const door = hall.doorWidthM / 2;
  for (let side = 0; side < 8; side++) {
    // Side 0 faces north, then clockwise: (nE, nN) is the outward normal, (tE, tN) runs along the wall.
    const a = (side * Math.PI) / 4;
    const nE = Math.sin(a);
    const nN = Math.cos(a);
    const tE = nN;
    const tN = -nE;
    const run = (from: number, to: number): void => {
      out.push({
        e0: nE * hall.apothemM + tE * from,
        n0: nN * hall.apothemM + tN * from,
        e1: nE * hall.apothemM + tE * to,
        n1: nN * hall.apothemM + tN * to,
      });
    };
    if (side % 2 === 1) run(-half, half);
    else {
      run(-half, -door);
      run(door, half);
    }
  }
  return out;
}

/** Centre points of the wall collider circles (radius `wallThicknessM / 2`), no gap wider than `colliderSpacingM`. */
export function baseHallColliders(
  hall: BaseHallDef = BASE_HALL,
): { readonly eastM: number; readonly northM: number }[] {
  const out: { eastM: number; northM: number }[] = [];
  const r = hall.wallThicknessM / 2;
  for (const w of baseHallWalls(hall)) {
    const len = Math.hypot(w.e1 - w.e0, w.n1 - w.n0);
    // Inset by the radius, so a doorway keeps its clear width.
    const usable = Math.max(0, len - 2 * r);
    const n = Math.max(1, Math.ceil(usable / hall.colliderSpacingM));
    for (let k = 0; k <= n; k++) {
      const t = (r + (usable * k) / n) / len;
      out.push({ eastM: w.e0 + (w.e1 - w.e0) * t, northM: w.n0 + (w.n1 - w.n0) * t });
    }
  }
  return out;
}

/** True when a point (metres east / north of the Assay Counter) is inside the hall's walls. */
export function insideBaseHall(eastM: number, northM: number, hall: BaseHallDef = BASE_HALL): boolean {
  const a = hall.apothemM - hall.wallThicknessM / 2;
  const e = Math.abs(eastM);
  const n = Math.abs(northM);
  return e < a && n < a && (e + n) * D < a;
}
