// Deterministic selenographic geometry for the sim (M2-W1-T02). Mirrors game-data `latLonToUnit` / `outpostFrame` /
// `outpostLocalToUnit` but uses the sim's table trig (math/trig), so the server, the Solo worker and tests place
// outposts, Relay Pad arrivals, Stray Cargo and Survey Points bit-identically on every engine. Construction-time only.

import { cosTurn, sinTurn, TURN_UNITS } from "../math/trig";

const DEG_TO_TURN = TURN_UNITS / 360;

/** Unit direction of a selenographic lat/lon (east-positive; +Y north, +X lon 0, -Z 90E) into out[o .. o+2]. */
export function unitOfLatLon(latDeg: number, lonDeg: number, out: Float64Array, o: number): void {
  const lat = latDeg * DEG_TO_TURN;
  const lon = lonDeg * DEG_TO_TURN;
  const cl = cosTurn(lat);
  out[o] = cl * cosTurn(lon);
  out[o + 1] = sinTurn(lat);
  out[o + 2] = -cl * sinTurn(lon);
}

/**
 * Tangent frame of a site into `out` (9 floats: up xyz, east xyz, north xyz). Same convention as game-data
 * `outpostFrame`: at the poles local north is -Z and east = north x up (Boreal +X, Austral -X).
 */
export function frameOfLatLon(latDeg: number, lonDeg: number, out: Float64Array): void {
  unitOfLatLon(latDeg, lonDeg, out, 0);
  if (Math.abs(latDeg) > 89.999) {
    out[3] = out[1]! > 0 ? 1 : -1;
    out[4] = 0;
    out[5] = 0;
    out[6] = 0;
    out[7] = 0;
    out[8] = -1;
    return;
  }
  const lat = latDeg * DEG_TO_TURN;
  const lon = lonDeg * DEG_TO_TURN;
  const sl = sinTurn(lat);
  const cl = cosTurn(lat);
  const so = sinTurn(lon);
  const co = cosTurn(lon);
  out[3] = -so;
  out[4] = 0;
  out[5] = -co;
  out[6] = -sl * co;
  out[7] = cl;
  out[8] = sl * so;
}

/** Unit direction of a point `eastM` / `northM` metres from a frame's origin on a Moon of `radiusM`, into out[o..]. */
export function frameLocalToUnit(
  frame: Float64Array,
  eastM: number,
  northM: number,
  radiusM: number,
  out: Float64Array,
  o: number,
): void {
  const x = frame[0]! + (frame[3]! * eastM + frame[6]! * northM) / radiusM;
  const y = frame[1]! + (frame[4]! * eastM + frame[7]! * northM) / radiusM;
  const z = frame[2]! + (frame[5]! * eastM + frame[8]! * northM) / radiusM;
  const l = Math.sqrt(x * x + y * y + z * z);
  out[o] = x / l;
  out[o + 1] = y / l;
  out[o + 2] = z / l;
}

/**
 * Squared chord (unit sphere) between the direction of a moon-centred point (x, y, z) and unit direction d[o..o+2].
 * Returns +Infinity for the origin. Compare against `chordSq(metres, radiusM)`.
 */
export function chordSqTo(x: number, y: number, z: number, d: Float64Array, o: number): number {
  const l = Math.sqrt(x * x + y * y + z * z);
  if (!(l > 0)) return Number.POSITIVE_INFINITY;
  const dx = x / l - d[o]!;
  const dy = y / l - d[o + 1]!;
  const dz = z / l - d[o + 2]!;
  return dx * dx + dy * dy + dz * dz;
}

/** Squared unit-sphere chord of a ground distance (small-angle: the same approximation the sell points use). */
export function chordSq(metres: number, radiusM: number): number {
  const r = metres / radiusM;
  return r * r;
}
