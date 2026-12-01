// Beacon Run records board of a ShiftRoom (M3-W1-T05): ranks every Contract member's stored best per course (names from
// the profile, ticks from the authoritative sim) and hands the rows to the room, which sends `beacon_run_board`.
// Requests are coalesced: a seat asking on join and a finished run asking for everyone cost at most one DB read per
// BEACON_BOARD_MIN_INTERVAL_MS, and never run on the tick (the room calls `flushDue` once a second). Present members'
// live sim records override their stored profile (a run just finished is not in the DB yet). Cold path only.

import { BEACON_RUN_MAX_RECORDS, BeaconRunPlayerRecordsSchema } from "@moon-cleanup/shared";
import type { BeaconRunBoardRow, BeaconRunRecord } from "@moon-cleanup/shared";

/** One Contract member as the board loader returns it (stored profile side). */
export interface BeaconBoardSource {
  readonly playerId: string;
  readonly displayName: string;
  /** Stored `ProfileMeta` JSON (null = never written). */
  readonly meta: Readonly<Record<string, unknown>> | null;
}

/** Reads the active members of a Contract with their stored ProfileMeta (`requesterId` must be a member). */
export type BeaconBoardLoader = (contractId: string, requesterId: string) => Promise<readonly BeaconBoardSource[]>;

/** Live (in-room) records of a present member, or undefined when not present. */
export type BeaconLiveRecords = (playerId: string) => readonly BeaconRunRecord[] | undefined;

export interface BeaconBoardLogger {
  warn(obj: object, msg: string): void;
}

/** At most one board build per this interval (ms). */
export const BEACON_BOARD_MIN_INTERVAL_MS = 5000;
/** Rows kept per course (the room holds at most 6 members). */
export const BEACON_BOARD_ROWS_PER_COURSE = 6;
/** Rows per message (the shared payload cap, `BEACON_RUN_BOARD_MAX_ROWS`). */
export const BEACON_BOARD_MAX_ROWS = 96;

/**
 * Ranks `sources` into board rows: per course the fastest `BEACON_BOARD_ROWS_PER_COURSE` bests (ties by earlier name),
 * courses in key order, capped at `maxRows`. A member's stored value that does not parse is skipped.
 */
export function buildBeaconBoardRows(
  sources: readonly BeaconBoardSource[],
  live: BeaconLiveRecords,
  maxRows: number = BEACON_BOARD_MAX_ROWS,
): BeaconRunBoardRow[] {
  interface Entry {
    name: string;
    ticks: number;
    ms: number;
    medal: BeaconRunRecord["medal"];
  }
  const byCourse = new Map<string, Entry[]>();
  for (const src of sources) {
    let records: readonly BeaconRunRecord[] | undefined = live(src.playerId);
    if (records === undefined || records.length === 0) {
      const parsed = BeaconRunPlayerRecordsSchema.safeParse(src.meta?.["beaconRun"] ?? {});
      records = parsed.success ? parsed.data.records : [];
    }
    const name = src.displayName.slice(0, 32);
    if (name.length === 0) continue;
    for (const r of records.slice(0, BEACON_RUN_MAX_RECORDS)) {
      let list = byCourse.get(r.courseKey);
      if (list === undefined) byCourse.set(r.courseKey, (list = []));
      list.push({ name, ticks: r.bestTicks, ms: r.bestMs, medal: r.medal });
    }
  }
  const rows: BeaconRunBoardRow[] = [];
  for (const key of [...byCourse.keys()].sort()) {
    const list = byCourse.get(key)!;
    list.sort((a, b) => a.ticks - b.ticks || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const n = Math.min(list.length, BEACON_BOARD_ROWS_PER_COURSE);
    for (let i = 0; i < n; i++) {
      if (rows.length >= maxRows) return rows;
      const e = list[i]!;
      rows.push({ courseKey: key, rank: i + 1, displayName: e.name, timeTicks: e.ticks, timeMs: e.ms, medal: e.medal });
    }
  }
  return rows;
}

export class ShiftBeaconBoard {
  private pendingAll = false;
  private readonly pendingSeats = new Set<number>();
  private inFlight = false;
  private lastBuildMs = 0;
  /** Seats whose clients left while a build was running are dropped by the sender (it checks presence). */

  constructor(
    private readonly contractId: string,
    private readonly load: BeaconBoardLoader | undefined,
    private readonly live: BeaconLiveRecords,
    /** Sends `rows` to `seats` (null = every present seat). */
    private readonly send: (seats: readonly number[] | null, rows: BeaconRunBoardRow[]) => void,
    /** Player id of any present member (the loader's membership check). Undefined = nobody present. */
    private readonly anyMember: () => string | undefined,
    private readonly logger?: BeaconBoardLogger,
  ) {}

  /** A seat joined: send it the board at the next `flushDue`. */
  requestSeat(seat: number): void {
    if (this.load !== undefined) this.pendingSeats.add(seat);
  }

  /** A run finished: send every seat the board at the next `flushDue`. */
  requestAll(): void {
    if (this.load !== undefined) this.pendingAll = true;
  }

  /** Called about once a second by the room. Builds at most one board per `BEACON_BOARD_MIN_INTERVAL_MS`. */
  flushDue(nowMs: number): void {
    const load = this.load;
    if (load === undefined || this.inFlight) return;
    if (!this.pendingAll && this.pendingSeats.size === 0) return;
    if (nowMs - this.lastBuildMs < BEACON_BOARD_MIN_INTERVAL_MS) return;
    const requester = this.anyMember();
    if (requester === undefined) {
      this.pendingAll = false;
      this.pendingSeats.clear();
      return;
    }
    this.lastBuildMs = nowMs;
    const all = this.pendingAll;
    const seats = [...this.pendingSeats];
    this.pendingAll = false;
    this.pendingSeats.clear();
    this.inFlight = true;
    void load(this.contractId, requester)
      .then((sources) => {
        const rows = buildBeaconBoardRows(sources, this.live);
        this.send(all ? null : seats, rows);
      })
      .catch((err: unknown) => {
        this.logger?.warn({ err: String(err) }, "Beacon Run board load failed");
      })
      .finally(() => {
        this.inFlight = false;
      });
  }
}
