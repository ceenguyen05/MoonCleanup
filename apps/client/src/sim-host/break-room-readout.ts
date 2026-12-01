// Break Room read-out of the Solo worker: the Puck Toss board and the pinned notices, read from the sim's `puckTossBoard()` /
// `noticeBoard()`. Both only change on a finished round / a post / a removal, so the sim is read at most every `RESAMPLE_EVERY`
// calls (the progression sampler runs at the 10 Hz read-out cadence) and the SAME object is returned until the content changed
// (change key). Returns undefined while both are empty.

import type { MoonRoomSim } from "@moon-cleanup/sim";
import type { BreakRoomReadout } from "../ui/break-room/break-room-readout";

const RESAMPLE_EVERY = 3;

export class BreakRoomReadoutSampler {
  private cached: BreakRoomReadout | undefined = undefined;
  private lastKey = "";
  private calls = RESAMPLE_EVERY;

  reset(): void {
    this.cached = undefined;
    this.lastKey = "";
    this.calls = RESAMPLE_EVERY;
  }

  sample(sim: MoonRoomSim): BreakRoomReadout | undefined {
    if (++this.calls < RESAMPLE_EVERY) return this.cached;
    this.calls = 0;
    const board = sim.puckTossBoard();
    const notices = sim.noticeBoard();
    if (board.length === 0 && notices.length === 0) {
      this.cached = undefined;
      this.lastKey = "";
      return undefined;
    }
    const key =
      board.map((r) => `${r.rank}:${r.score}:${r.bulls}:${r.medal}:${r.displayName}`).join(",") +
      "|" +
      notices.map((n) => `${n.messageId}:${n.authorSlot}:${n.phraseId ?? ""}:${n.text ?? ""}`).join(",");
    if (key !== this.lastKey || this.cached === undefined) {
      this.lastKey = key;
      this.cached = { board, notices };
    }
    return this.cached;
  }
}
