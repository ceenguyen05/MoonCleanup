// Construction-time snapping of authored sites to baked terrain (M2-W1-T02): samples a centre point plus rings around a
// site (deterministic table trig) and picks the best sample. Never on the tick path.

import { TURN_UNITS, cosTurn, sinTurn } from "../math/trig";
import { frameLocalToUnit, frameOfLatLon, unitOfLatLon } from "../world-travel/geo";

/** Rings and bearings per ring of a snap search (centre first, then outward). */
export const SNAP_RINGS = 4;
export const SNAP_BEARINGS = 8;

const frame = new Float64Array(9);
const sample = new Float64Array(3);

/**
 * Visits the centre of a lat/lon site, then `SNAP_RINGS` rings out to `radiusM` with `SNAP_BEARINGS` samples each
 * (unit directions). `visit` returns true to stop. Writes the stopping sample (or the centre when none stops) to out.
 */
export function searchAround(
  latDeg: number,
  lonDeg: number,
  radiusM: number,
  moonRadiusM: number,
  visit: (ux: number, uy: number, uz: number) => boolean,
  out: Float64Array,
  o: number,
): boolean {
  unitOfLatLon(latDeg, lonDeg, out, o);
  if (visit(out[o]!, out[o + 1]!, out[o + 2]!)) return true;
  if (!(radiusM > 0)) return false;
  frameOfLatLon(latDeg, lonDeg, frame);
  for (let r = 1; r <= SNAP_RINGS; r++) {
    const ringM = (radiusM * r) / SNAP_RINGS;
    for (let b = 0; b < SNAP_BEARINGS; b++) {
      // Offset every other ring by half a step so rings do not line up.
      const turn = ((b + (r & 1) * 0.5) * TURN_UNITS) / SNAP_BEARINGS;
      frameLocalToUnit(frame, ringM * cosTurn(turn), ringM * sinTurn(turn), moonRadiusM, sample, 0);
      if (visit(sample[0]!, sample[1]!, sample[2]!)) {
        out[o] = sample[0]!;
        out[o + 1] = sample[1]!;
        out[o + 2] = sample[2]!;
        return true;
      }
    }
  }
  return false;
}

/**
 * Best sample by score (highest wins; ties keep the earlier, nearer sample) within `radiusM` of a site, into out.
 */
export function bestAround(
  latDeg: number,
  lonDeg: number,
  radiusM: number,
  moonRadiusM: number,
  score: (ux: number, uy: number, uz: number) => number,
  out: Float64Array,
  o: number,
): void {
  let best = Number.NEGATIVE_INFINITY;
  let bx = 0;
  let by = 0;
  let bz = 0;
  searchAround(
    latDeg,
    lonDeg,
    radiusM,
    moonRadiusM,
    (x, y, z) => {
      const s = score(x, y, z);
      if (s > best) {
        best = s;
        bx = x;
        by = y;
        bz = z;
      }
      return false;
    },
    out,
    o,
  );
  if (best > Number.NEGATIVE_INFINITY) {
    out[o] = bx;
    out[o + 1] = by;
    out[o + 2] = bz;
  }
}
