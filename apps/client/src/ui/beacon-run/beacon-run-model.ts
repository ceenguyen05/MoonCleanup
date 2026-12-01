// Pure helpers of the Beacon Run UI: course preview (mirrors the sim's `buildBeaconCourse` so the picker shows exactly the
// gates the sim will build), course keys, tick/ms conversion and the split text. No React, no store; unit-testable.

import { BEACON_COUNT, BEACON_RUN_MAX_GATES, beaconRunCourseKey, type BeaconRunCourseMode } from "@moon-cleanup/shared";
import { BEACON_RUN_STRINGS as S, formatBr } from "./beacon-run-strings";

/** Default sim rate when the host has not told us (SIM_TICK_HZ default). */
export const DEFAULT_SIM_HZ = 20;

export const COURSE_MODES: readonly BeaconRunCourseMode[] = ["leg", "course", "circuit"];

/** One Flare Beacon direction as the progression read-out carries it (`beaconDirs`). */
export type BeaconDirList = readonly (readonly [number, number, number] | null)[] | undefined;

/** Which of the 12 slots are placed. */
export function placedSet(dirs: BeaconDirList): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < BEACON_COUNT; i++) out.push(dirs?.[i] != null);
  return out;
}

export function placedList(set: readonly boolean[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < BEACON_COUNT; i++) if (set[i] === true) out.push(i);
  return out;
}

/** Next placed beacon from `current` in direction `dir` (wraps; `current` when nothing else is placed). */
export function stepPlaced(set: readonly boolean[], current: number, dir: 1 | -1): number {
  for (let i = 1; i <= BEACON_COUNT; i++) {
    const candidate = (current + dir * i + BEACON_COUNT * 2) % BEACON_COUNT;
    if (set[candidate] === true) return candidate;
  }
  return current;
}

/**
 * Gates of a course (start first), or null when it cannot be built from the placed beacons. Same rules as the sim:
 * `leg` from -> to; `course` from -> every placed beacon strictly between walking up (wrapping) -> to; `circuit` from -> every
 * other placed beacon walking up (wrapping) -> from (`to` ignored).
 */
export function previewCourse(
  mode: BeaconRunCourseMode,
  from: number,
  to: number,
  set: readonly boolean[],
): number[] | null {
  if (set[from] !== true) return null;
  const gates: number[] = [from];
  if (mode === "circuit") {
    for (let k = 1; k < BEACON_COUNT; k++) {
      const i = (from + k) % BEACON_COUNT;
      if (set[i] === true) gates.push(i);
    }
    if (gates.length < 2) return null;
    gates.push(from);
    return gates;
  }
  if (from === to || set[to] !== true) return null;
  if (mode === "course") {
    for (let i = (from + 1) % BEACON_COUNT; i !== to; i = (i + 1) % BEACON_COUNT) {
      if (set[i] === true && gates.length < BEACON_RUN_MAX_GATES - 1) gates.push(i);
    }
  }
  gates.push(to);
  return gates;
}

export function courseKeyOf(mode: BeaconRunCourseMode, gates: readonly number[]): string {
  return beaconRunCourseKey(mode, gates);
}

export function ticksToMs(ticks: number, hz: number): number {
  return Math.round((ticks * 1000) / (hz > 0 ? hz : DEFAULT_SIM_HZ));
}

/** "m:ss.t" (minutes only from one minute on), tenths floored like the run timer. */
export function formatRunMs(ms: number): string {
  const tenths = Math.max(0, Math.floor(ms / 100));
  const minutes = Math.floor(tenths / 600);
  const seconds = Math.floor((tenths % 600) / 10);
  const t = tenths % 10;
  return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, "0")}.${t}` : `${seconds}.${t}`;
}

/** Result times show hundredths ("1:02.34") so close runs stay distinguishable. */
export function formatRunMsPrecise(ms: number): string {
  const total = Math.max(0, Math.round(ms / 10));
  const minutes = Math.floor(total / 6000);
  const seconds = Math.floor((total % 6000) / 100);
  const h = total % 100;
  const hh = String(h).padStart(2, "0");
  return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, "0")}.${hh}` : `${seconds}.${hh}`;
}

export function beaconName(index: number, placed: boolean): string {
  return formatBr(placed ? S.beacon : S.beaconOff, { n: index + 1 });
}

export function modeName(mode: BeaconRunCourseMode): string {
  return S.modes[mode];
}

/** "1 - 4 - 7" route text (beacon numbers, 1-based). */
export function routeText(gates: readonly number[]): string {
  return gates.map((g) => g + 1).join(" - ");
}

/** Split vs the runner's best split: signed text ("-0.4" ahead, "+0.8" behind) plus the long form for screen readers. */
export interface SplitDelta {
  readonly ahead: boolean;
  readonly short: string;
  readonly long: string;
}

export function splitDelta(deltaTicks: number | null, hz: number): SplitDelta | null {
  if (deltaTicks === null) return null;
  const time = formatRunMs(Math.abs(ticksToMs(deltaTicks, hz)));
  const ahead = deltaTicks <= 0;
  return {
    ahead,
    short: formatBr(ahead ? S.splitAheadShort : S.splitBehindShort, { time }),
    long: formatBr(ahead ? S.splitAhead : S.splitBehind, { time }),
  };
}

/** Rotation of the next-gate arrow (degrees clockwise from straight ahead) from absolute and heading bearings. */
export function relativeBearingDeg(bearingDeg: number, headingDeg: number): number {
  let d = (bearingDeg - headingDeg) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** Word for a relative bearing, so the arrow is never the only cue. */
export function arrowWord(relDeg: number): string {
  const a = Math.abs(relDeg);
  if (a <= 25) return S.hudArrowAhead;
  if (a >= 155) return S.hudArrowBehind;
  return relDeg < 0 ? S.hudArrowLeft : S.hudArrowRight;
}
