// Built floors at the home outpost (CleanUp Crew HQ, the Vehicle Yard) as convex polygons in a patch's render space: plot
// borders, the current plot's glow and its corner posts stop at them, because a deck is not dust to clean. The shapes come
// from the same game-data layout the model and the colliders use. Pure (no three.js); nothing allocates after construction.

import { BASE_HALL, VEHICLE_YARD, WORLD_CONTENT, outpostLocalToUnit, vehicleYardPoint } from "@moon-cleanup/game-data";

/** Clear distance (m) kept round every floor. */
export const FOOTPRINT_MARGIN_M = 0.3;
/** Door sill of the hall beyond its walls (m; the model's deck). */
const HALL_SILL_M = 0.36;
/** Drive apron and lane of the yard deck in front of the garage (m along the yard's forward axis, half width; the model). */
const YARD_APRON_F_M = [4.8, 8.6] as const;
const YARD_LANE_END_M = 16;
const YARD_LANE_HALF_M = 3.6;
/** The kiosk patch reaches this far past the customer spot on the far side. */
const YARD_KIOSK_SIDE_M = 2.1;
/** Deck edge beyond the garage walls. */
const YARD_WALL_M = 0.3;

const MAX_POLYGONS = 8;
const MAX_CORNERS = 8;

/** Maps a unit direction to render (x, z); false when it is out of reach. */
export type ProjectFn = (x: number, y: number, z: number) => boolean;

/** Corner rings (unit directions, x y z per corner) of the floors at the home outpost on a Moon of `radiusM`. */
export function baseFloorPolygons(radiusM: number): readonly Float64Array[] {
  const out: Float64Array[] = [];
  const hall = WORLD_CONTENT.outposts.find((o) => o.id === BASE_HALL.outpostId);
  if (hall !== undefined) {
    const apothem = BASE_HALL.apothemM + BASE_HALL.wallThicknessM / 2 + HALL_SILL_M + FOOTPRINT_MARGIN_M;
    const r = apothem / Math.cos(Math.PI / 8);
    const ring: [number, number][] = [];
    for (let k = 0; k < 8; k++) {
      const a = ((k + 0.5) * Math.PI) / 4;
      ring.push([Math.sin(a) * r, Math.cos(a) * r]);
    }
    out.push(toRing(ring, hall, radiusM));
  }
  const base = WORLD_CONTENT.outposts.find((o) => o.id === VEHICLE_YARD.outpostId);
  if (base !== undefined) {
    const y = VEHICLE_YARD;
    const m = FOOTPRINT_MARGIN_M;
    const w = y.garageHalfWidthM + YARD_WALL_M + m;
    const back = -(y.garageDepthM + YARD_WALL_M + m);
    const kiosk = y.kiosk.r - YARD_KIOSK_SIDE_M - m;
    const lane = YARD_LANE_HALF_M + m;
    const [a0, a1] = YARD_APRON_F_M;
    const shapes: readonly (readonly (readonly [number, number])[])[] = [
      // Garage floor.
      [
        [back, -w],
        [back, w],
        [m, w],
        [m, -w],
      ],
      // Apron with the kiosk patch, narrowing to the drive lane.
      [
        [-m, kiosk],
        [a0 + m, kiosk],
        [a1 + m, -lane],
        [a1 + m, lane],
        [a0 + m, w - 0.6],
        [-m, w],
      ],
      // Drive lane.
      [
        [a1 - 0.5, -lane],
        [a1 - 0.5, lane],
        [YARD_LANE_END_M + m, lane],
        [YARD_LANE_END_M + m, -lane],
      ],
    ];
    for (const shape of shapes) {
      out.push(
        toRing(
          shape.map(([f, r]) => {
            const p = vehicleYardPoint(f, r, y);
            return [p.eastM, p.northM] as const;
          }),
          base,
          radiusM,
        ),
      );
    }
  }
  return out;
}

function toRing(
  points: readonly (readonly [number, number])[],
  outpost: (typeof WORLD_CONTENT.outposts)[number],
  radiusM: number,
): Float64Array {
  const ring = new Float64Array(points.length * 3);
  points.forEach(([e, n], i) => {
    const u = outpostLocalToUnit(outpost, e, n, radiusM);
    ring[i * 3] = u.x;
    ring[i * 3 + 1] = u.y;
    ring[i * 3 + 2] = u.z;
  });
  return ring;
}

/** Floor polygons projected into one patch frame: half-planes nx x + nz z <= d, per polygon. */
export class FloorMask {
  /** Polygons in reach of the current frame. */
  active = 0;
  /** Outside runs found by `outside`: t0, t1 pairs. */
  readonly runs = new Float64Array(2 * (MAX_POLYGONS + 1));
  private readonly planes: Float64Array;
  private readonly counts = new Int32Array(MAX_POLYGONS);
  private readonly cuts = new Float64Array(2 * MAX_POLYGONS);

  constructor(private readonly polygons: readonly Float64Array[]) {
    if (polygons.length > MAX_POLYGONS) throw new RangeError("too many floor polygons");
    this.planes = new Float64Array(MAX_POLYGONS * MAX_CORNERS * 3);
  }

  /** Re-projects every polygon. `project` writes its result to `at.x` / `at.z`. */
  setFrame(project: ProjectFn, at: { readonly x: number; readonly z: number }): void {
    this.active = 0;
    const xs = this.xs;
    const zs = this.zs;
    for (const ring of this.polygons) {
      const n = ring.length / 3;
      let ok = true;
      for (let k = 0; k < n && ok; k++) {
        ok = project(ring[k * 3]!, ring[k * 3 + 1]!, ring[k * 3 + 2]!);
        xs[k] = at.x;
        zs[k] = at.z;
      }
      if (!ok) continue;
      let area = 0;
      for (let k = 0; k < n; k++) {
        const j = (k + 1) % n;
        area += xs[k]! * zs[j]! - xs[j]! * zs[k]!;
      }
      const turn = area > 0 ? 1 : -1;
      const base = this.active * MAX_CORNERS * 3;
      for (let k = 0; k < n; k++) {
        const j = (k + 1) % n;
        const dx = xs[j]! - xs[k]!;
        const dz = zs[j]! - zs[k]!;
        const l = Math.sqrt(dx * dx + dz * dz);
        const nx = (turn * dz) / l;
        const nz = (-turn * dx) / l;
        this.planes[base + k * 3] = nx;
        this.planes[base + k * 3 + 1] = nz;
        this.planes[base + k * 3 + 2] = nx * xs[k]! + nz * zs[k]!;
      }
      this.counts[this.active++] = n;
    }
  }

  /** Distance (m) from render (x, z) to the nearest floor: negative inside, at most a little short near corners. */
  distance(x: number, z: number): number {
    let best = Number.POSITIVE_INFINITY;
    for (let p = 0; p < this.active; p++) {
      const base = p * MAX_CORNERS * 3;
      let d = Number.NEGATIVE_INFINITY;
      for (let k = 0; k < this.counts[p]!; k++) {
        const o = base + k * 3;
        const e = this.planes[o]! * x + this.planes[o + 1]! * z - this.planes[o + 2]!;
        if (e > d) d = e;
      }
      if (d < best) best = d;
    }
    return best;
  }

  /** The parts of segment a -> b outside every floor, as t0, t1 pairs in `runs`; returns how many. No allocation. */
  outside(ax: number, az: number, bx: number, bz: number): number {
    const runs = this.runs;
    const cuts = this.cuts;
    let n = 0;
    for (let p = 0; p < this.active; p++) {
      const base = p * MAX_CORNERS * 3;
      let t0 = 0;
      let t1 = 1;
      for (let k = 0; k < this.counts[p]! && t0 < t1; k++) {
        const o = base + k * 3;
        const da = this.planes[o]! * ax + this.planes[o + 1]! * az - this.planes[o + 2]!;
        const db = this.planes[o]! * bx + this.planes[o + 1]! * bz - this.planes[o + 2]!;
        if (da > 0 && db > 0) t1 = -1;
        else if (da > 0) t0 = Math.max(t0, da / (da - db));
        else if (db > 0) t1 = Math.min(t1, da / (da - db));
      }
      if (t0 >= t1) continue;
      // Sorted insertion by start.
      let i = n++;
      while (i > 0 && cuts[(i - 1) * 2]! > t0) {
        cuts[i * 2] = cuts[(i - 1) * 2]!;
        cuts[i * 2 + 1] = cuts[(i - 1) * 2 + 1]!;
        i--;
      }
      cuts[i * 2] = t0;
      cuts[i * 2 + 1] = t1;
    }
    let found = 0;
    let at = 0;
    for (let i = 0; i < n; i++) {
      if (cuts[i * 2]! > at) {
        runs[found * 2] = at;
        runs[found * 2 + 1] = cuts[i * 2]!;
        found++;
      }
      if (cuts[i * 2 + 1]! > at) at = cuts[i * 2 + 1]!;
    }
    if (at < 1) {
      runs[found * 2] = at;
      runs[found * 2 + 1] = 1;
      found++;
    }
    return found;
  }

  private readonly xs = new Float64Array(MAX_CORNERS);
  private readonly zs = new Float64Array(MAX_CORNERS);
}
