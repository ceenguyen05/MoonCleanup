// Beacon Run courses (M3-W1-T03; contract sim/beacon-run). A course is an ordered list of Flare Beacon indexes ("gates"):
// start, checkpoints, finish. Pure functions over the placed beacons; no allocation beyond the caller's out-buffer.
import type { BeaconRunCourseMode, MetaEndingRejectReason } from "@moon-cleanup/shared";
import { BEACON_COUNT, BEACON_RUN_MAX_GATES } from "@moon-cleanup/shared";

/** Unit-vector reader of a placed beacon (the room's `EndingController.beaconDirOf`). */
export type BeaconDirReader = (index: number, out: { x: number; y: number; z: number }) => boolean;

/**
 * Builds the gates of a course into `out` (length >= BEACON_RUN_MAX_GATES). Returns the gate count (>= 2), or the
 * reject code. `leg`: from -> to. `course`: from -> every placed beacon with an index strictly between them walking up
 * (wrapping past 11) -> to. `circuit`: from -> every other placed beacon walking up (wrapping) -> from; `to` is ignored.
 */
export function buildBeaconCourse(
  mode: BeaconRunCourseMode,
  from: number,
  to: number,
  isSet: (index: number) => boolean,
  out: Int8Array | number[],
): number | MetaEndingRejectReason {
  if (!(Number.isInteger(from) && from >= 0 && from < BEACON_COUNT)) return "unknown_id";
  if (mode !== "circuit" && !(Number.isInteger(to) && to >= 0 && to < BEACON_COUNT)) return "unknown_id";
  if (!isSet(from)) return "beacon_not_set";
  let n = 0;
  out[n++] = from;
  if (mode === "circuit") {
    for (let k = 1; k < BEACON_COUNT; k++) {
      const i = (from + k) % BEACON_COUNT;
      if (isSet(i)) out[n++] = i;
    }
    if (n < 2) return "beacon_not_set";
    out[n++] = from;
    return n;
  }
  if (from === to) return "same_beacon";
  if (!isSet(to)) return "beacon_not_set";
  if (mode === "course") {
    for (let i = (from + 1) % BEACON_COUNT; i !== to; i = (i + 1) % BEACON_COUNT) {
      if (isSet(i) && n < BEACON_RUN_MAX_GATES - 1) out[n++] = i;
    }
  }
  out[n++] = to;
  return n;
}

const A = { x: 0, y: 1, z: 0 };
const B = { x: 0, y: 1, z: 0 };

/**
 * Great-circle length of each leg into `legsOut[0 .. count-2]`; returns the total in metres, or -1 when a gate's beacon
 * is not placed. Called once per start (cosmetic par only; timing never depends on it).
 */
export function courseLegsM(
  gates: ArrayLike<number>,
  count: number,
  dirOf: BeaconDirReader,
  radiusM: number,
  legsOut: Float64Array | number[],
): number {
  let total = 0;
  for (let g = 0; g + 1 < count; g++) {
    if (!dirOf(gates[g]!, A) || !dirOf(gates[g + 1]!, B)) return -1;
    const dot = A.x * B.x + A.y * B.y + A.z * B.z;
    const m = Math.acos(Math.max(-1, Math.min(1, dot))) * radiusM;
    legsOut[g] = m;
    total += m;
  }
  return total;
}
