// @contract sim/beacon-run v1 (M3-W0-T01 Beacon Run part, additive; no PROTOCOL_VERSION / SAVE_FORMAT_VERSION bump)
// @consumers packages/sim (beacon-run/: builds courses, times runs in ticks, keeps the bests), apps/client/src/{ui,sim-host}
//   (Beacon Run HUD / records board), apps/server/src/{net,persistence} (per-player records, later worker)
//
// Beacon Run time trials (M3-W1-T03): a course built from the placed Flare Beacons, driven in any vehicle, timed by the
// deterministic sim in ticks. Rewards are cosmetic only (Beacon Run points, medals; never Lumens). Modes:
//   - `leg`      start beacon -> finish beacon (the M2-W11 Showcase leg);
//   - `course`   start beacon -> every placed beacon with an index between them (ascending, wrapping) -> finish beacon;
//   - `circuit`  start beacon -> every other placed beacon in ascending (wrapping) index order -> back to the start.
// The start intent is `beacon_run_start` (sim/meta-ending) with the optional `course` field; absent = `leg`.

import { z } from "zod";
import type { BeaconRunMedal } from "./meta-ending";
import { BEACON_COUNT } from "./shift-state";

const U32 = z.int().min(0).max(0xffff_ffff);

export const BEACON_RUN_COURSE_MODES = ["leg", "course", "circuit"] as const;
export type BeaconRunCourseMode = (typeof BEACON_RUN_COURSE_MODES)[number];
export const BeaconRunCourseModeSchema = z.enum(BEACON_RUN_COURSE_MODES);

/** Gates of one course: start + checkpoints + finish. A circuit visits every beacon and returns to the start. */
export const BEACON_RUN_MAX_GATES = BEACON_COUNT + 1;
/** Records kept per player (and saved per room). */
export const BEACON_RUN_MAX_RECORDS = 64;

/** Mode letter of a course key. */
export const BEACON_RUN_MODE_LETTER = { leg: "l", course: "c", circuit: "r" } as const satisfies Record<
  BeaconRunCourseMode,
  string
>;

/**
 * Course key: mode letter + one base-36 digit (0..b) per gate, e.g. `l03` (leg 0 -> 3), `c0137` (0 -> 1 -> 3 -> 7),
 * `r01350` (circuit from 0). Same key = same course, so bests compare like for like.
 */
export const BEACON_RUN_COURSE_KEY_RE = /^[lcr][0-9ab]{2,13}$/;
export const BeaconRunCourseKeySchema = z.string().regex(BEACON_RUN_COURSE_KEY_RE);
export type BeaconRunCourseKey = string;

/** Course key of `gates` (beacon indexes 0..11, at least two). */
export function beaconRunCourseKey(
  mode: BeaconRunCourseMode,
  gates: ArrayLike<number>,
  count: number = gates.length,
): string {
  let key: string = BEACON_RUN_MODE_LETTER[mode];
  for (let i = 0; i < count; i++) key += (gates[i]! | 0).toString(36);
  return key;
}

/** Mode and gates of a course key; null when malformed. */
export function parseBeaconRunCourseKey(
  key: string,
): { readonly mode: BeaconRunCourseMode; readonly gates: number[] } | null {
  if (!BEACON_RUN_COURSE_KEY_RE.test(key)) return null;
  const letter = key[0];
  const mode: BeaconRunCourseMode = letter === "l" ? "leg" : letter === "c" ? "course" : "circuit";
  const gates: number[] = [];
  for (let i = 1; i < key.length; i++) gates.push(parseInt(key[i]!, 36));
  if (mode === "leg" && gates.length !== 2) return null;
  return { mode, gates };
}

const BeaconIndexSchema = z
  .int()
  .min(0)
  .max(BEACON_COUNT - 1);
const BEACON_RUN_MEDAL_VALUES = ["gold", "silver", "bronze", "none"] as const satisfies readonly BeaconRunMedal[];

/**
 * One best time on one course (per player; the room keeps one per course too). `splitTicks[i]` is the elapsed tick
 * count when gate `i + 1` was reached (the last entry equals `bestTicks`). Ticks are authoritative; ms is derived.
 */
export const BeaconRunRecordSchema = z.object({
  courseKey: BeaconRunCourseKeySchema,
  mode: BeaconRunCourseModeSchema,
  gates: z.array(BeaconIndexSchema).min(2).max(BEACON_RUN_MAX_GATES),
  bestTicks: U32.min(1),
  bestMs: U32,
  splitTicks: z
    .array(U32)
    .max(BEACON_RUN_MAX_GATES - 1)
    .default([]),
  medal: z.enum(BEACON_RUN_MEDAL_VALUES),
});
export type BeaconRunRecord = z.output<typeof BeaconRunRecordSchema>;
export type BeaconRunRecordInput = z.input<typeof BeaconRunRecordSchema>;

export const BeaconRunRecordsSchema = z.array(BeaconRunRecordSchema).max(BEACON_RUN_MAX_RECORDS);

/** Per-player Beacon Run records (profile-side DTO; the host seeds the sim with them and writes them back). */
export const BeaconRunPlayerRecordsSchema = z.object({
  records: BeaconRunRecordsSchema.default([]),
  runsFinished: U32.default(0),
});
export type BeaconRunPlayerRecords = z.output<typeof BeaconRunPlayerRecordsSchema>;
export type BeaconRunPlayerRecordsInput = z.input<typeof BeaconRunPlayerRecordsSchema>;

/** One row of a course records board (server-side list; names come from the profile, never from the sim). */
export const BeaconRunBoardRowSchema = z.object({
  courseKey: BeaconRunCourseKeySchema,
  rank: z.int().min(1).max(1000),
  displayName: z.string().min(1).max(32),
  timeTicks: U32.min(1),
  timeMs: U32,
  medal: z.enum(BEACON_RUN_MEDAL_VALUES),
});
export type BeaconRunBoardRow = z.output<typeof BeaconRunBoardRowSchema>;

/** Active run of one member (sim readout, never saved). */
export interface BeaconRunActiveView {
  readonly mode: BeaconRunCourseMode;
  readonly courseKey: string;
  readonly gates: readonly number[];
  /** Index into `gates` of the next gate to reach (1 .. gates.length - 1). */
  readonly nextGate: number;
  readonly elapsedTicks: number;
  readonly elapsedS: number;
  readonly courseM: number;
  readonly parTimeS: number;
  /** Elapsed ticks at each gate reached so far (after the start). */
  readonly splitTicks: readonly number[];
  /** The member's best on this course in ticks (0 = none). */
  readonly bestTicks: number;
}
