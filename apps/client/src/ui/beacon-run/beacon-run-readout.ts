// Beacon Run records read-out: plain data (structured-clone and JSON safe) that rides on the progression read-out
// (`ProgressionReadout.beaconRun`). Solo: sampled from the sim's own accessors (`sim-host/beacon-run-readout.ts`). Online: built
// from the server's `beacon_run_board` rows (`app/online-session-readouts.ts`). The picker merges it with the bests learned from
// events (the better time wins), so it works with or without either source. Types and pure helpers only.

import type { BeaconRunMedal } from "@moon-cleanup/shared";

/** [courseKey, bestTicks]. */
export type BeaconRunTimeEntry = readonly [string, number];

/** One board line (online): rank within the course, profile name, authoritative ticks. */
export interface BeaconRunBoardEntry {
  readonly rank: number;
  readonly name: string;
  readonly ticks: number;
  readonly medal: BeaconRunMedal;
  /** The row is the local player's (name match against the roster). */
  readonly own: boolean;
}

export interface BeaconRunReadout {
  /** The local player's best per course. */
  readonly own: readonly BeaconRunTimeEntry[];
  /** The room's best per course. */
  readonly room: readonly BeaconRunTimeEntry[];
  /** Top times per course (online only; absent in Solo). */
  readonly board?: Readonly<Record<string, readonly BeaconRunBoardEntry[]>> | undefined;
}

/** Courses listed in the picker board and rows kept per course. */
export const BOARD_ROWS_PER_COURSE = 5;

function find(list: readonly BeaconRunTimeEntry[] | undefined, key: string): number {
  if (list === undefined) return 0;
  for (const e of list) if (e[0] === key) return e[1];
  return 0;
}

/** Smaller non-zero tick count (0 = no time). */
export function betterTicks(a: number, b: number): number {
  if (a <= 0) return b > 0 ? b : 0;
  if (b <= 0) return a;
  return a < b ? a : b;
}

/** Own / room best of a course from the read-out merged with the event-learned bests. */
export function mergedBest(
  readout: BeaconRunReadout | undefined,
  learned: { readonly bestTicks: number; readonly roomBestTicks: number } | undefined,
  courseKey: string,
): { readonly bestTicks: number; readonly roomBestTicks: number } {
  return {
    bestTicks: betterTicks(find(readout?.own, courseKey), learned?.bestTicks ?? 0),
    roomBestTicks: betterTicks(find(readout?.room, courseKey), learned?.roomBestTicks ?? 0),
  };
}

/**
 * Online: board rows -> read-out. `ownName` is the local player's profile name (roster `self`); the room best is the best row
 * of each course, the own best the best row carrying the own name.
 */
export function readoutFromBoard(
  rows: readonly {
    readonly courseKey: string;
    readonly rank: number;
    readonly displayName: string;
    readonly timeTicks: number;
    readonly medal: BeaconRunMedal;
  }[],
  ownName: string,
): BeaconRunReadout | undefined {
  if (rows.length === 0) return undefined;
  const own = new Map<string, number>();
  const room = new Map<string, number>();
  const board: Record<string, BeaconRunBoardEntry[]> = {};
  for (const r of rows) {
    const isOwn = ownName !== "" && r.displayName === ownName;
    room.set(r.courseKey, betterTicks(room.get(r.courseKey) ?? 0, r.timeTicks));
    if (isOwn) own.set(r.courseKey, betterTicks(own.get(r.courseKey) ?? 0, r.timeTicks));
    const list = (board[r.courseKey] ??= []);
    if (list.length < BOARD_ROWS_PER_COURSE) {
      list.push({ rank: r.rank, name: r.displayName, ticks: r.timeTicks, medal: r.medal, own: isOwn });
    }
  }
  const sorted = (m: Map<string, number>): BeaconRunTimeEntry[] =>
    [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const list of Object.values(board)) list.sort((a, b) => a.rank - b.rank || a.ticks - b.ticks);
  return { own: sorted(own), room: sorted(room), board };
}
