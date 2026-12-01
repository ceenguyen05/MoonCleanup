// Break Room boards of a ShiftRoom (M3-W3): the Puck Toss board and the Notice Board go to clients as `puck_toss_board` and
// `notice_board`. Same shape as the Beacon Run board (./shift-beacon-board): a seat asking on join and a change asking for
// everyone are coalesced to at most one send per BREAK_ROOM_BOARDS_MIN_INTERVAL_MS, and nothing runs on the tick (the
// room calls `flushDue` once a second). Unlike the Beacon Run board there is no database read: both boards live in the
// sim (and ride the room's META save), so a flush is a read of <= 10 + 16 small rows.

import type { NoticeRow, PuckTossBoardRow } from "@moon-cleanup/shared";

/** At most one send per board per this interval (ms). */
export const BREAK_ROOM_BOARDS_MIN_INTERVAL_MS = 2000;

interface Pending {
  all: boolean;
  readonly seats: Set<number>;
  lastSendMs: number;
}

export class ShiftBreakRoomBoards {
  private readonly puck: Pending = { all: false, seats: new Set(), lastSendMs: 0 };
  private readonly notices: Pending = { all: false, seats: new Set(), lastSendMs: 0 };

  constructor(
    private readonly readPuck: () => PuckTossBoardRow[],
    private readonly readNotices: () => NoticeRow[],
    /** Sends the Puck Toss rows to `seats` (null = every present seat). */
    private readonly sendPuck: (seats: readonly number[] | null, rows: PuckTossBoardRow[]) => void,
    /** Sends the notices to `seats` (null = every present seat). */
    private readonly sendNotices: (seats: readonly number[] | null, notices: NoticeRow[]) => void,
  ) {}

  /** A seat joined: both boards go to it at the next `flushDue`. */
  requestSeat(seat: number): void {
    this.puck.seats.add(seat);
    this.notices.seats.add(seat);
  }

  /** A Puck Toss round finished (board or someone's personal best may have changed): send every seat. */
  puckChanged(): void {
    this.puck.all = true;
  }

  /** A notice was posted, removed or evicted: send every seat. */
  noticesChanged(): void {
    this.notices.all = true;
  }

  /** A seat's own stored best changed (its `own` field); send just that seat. */
  puckSeatChanged(seat: number): void {
    this.puck.seats.add(seat);
  }

  /** Called about once a second by the room. */
  flushDue(nowMs: number): void {
    this.flush(this.puck, nowMs, (seats) => this.sendPuck(seats, this.readPuck()));
    this.flush(this.notices, nowMs, (seats) => this.sendNotices(seats, this.readNotices()));
  }

  private flush(p: Pending, nowMs: number, send: (seats: readonly number[] | null) => void): void {
    if (!p.all && p.seats.size === 0) return;
    if (nowMs - p.lastSendMs < BREAK_ROOM_BOARDS_MIN_INTERVAL_MS) return;
    p.lastSendMs = nowMs;
    const all = p.all;
    const seats = [...p.seats];
    p.all = false;
    p.seats.clear();
    send(all ? null : seats);
  }
}
