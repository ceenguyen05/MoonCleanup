// Break Room read-out: plain data (structured-clone and JSON safe) riding on the progression read-out
// (`ProgressionReadout.breakRoom`). Solo: sampled from the sim (`sim-host/break-room-readout.ts`). Online: no server read-out
// yet, so every field is optional and the UI learns from the `puck_toss.*` / `notice.*` events alone.

import type { NoticeRow, PuckTossBoardRow } from "@moon-cleanup/shared";

export interface BreakRoomReadout {
  /** The Contract's Puck Toss board, best round per member, ranked. */
  readonly board?: readonly PuckTossBoardRow[] | undefined;
  /** Pinned notices, oldest first. */
  readonly notices?: readonly NoticeRow[] | undefined;
}
