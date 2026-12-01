// Steep plot rules (M2-W1-T02; GDD terrain classes, progression-and-economy "Steep slope" row, game-feel section 2.3).
//
// Steep plots (crater walls, rilles; slope > world.steepSlopeDeg) come from the terrain bake's plot classification
// (M2-W1-T01), handed to the room as plot ids. With a set present the room asks "is the plot under the feet Steep?"
// instead of probing the local slope (the M1 stand-in, still used without a set):
//   - hand tools sweep-walk at the tool's Steep multiplier (x0.6; 1.0 with Sure Footing / Charge),
//   - `plot.steep_entered` goes out once per slot on the first Steep stroke (unchanged),
//   - Inspector's Stamps on Steep plots by a player are counted per slot (`stampSteepByHand` Review goals),
//   - the Plot Card shows the "Steep · no vehicles" chip (PlotCardData.steep).
// Vehicles keep their slope traction model (they slide above 25 degrees); robots and the Hop Pack are unaffected.
//
// Reads are allocation-free; the per-slot grid hint is a cache that never changes a result.

import { MAX_PLAYERS_PER_ROOM, type PlotGrid, type PlotId } from "@moon-cleanup/shared";
import type { AvatarState } from "../movement/avatar";

export class SteepPlotSet {
  /** Bit per plot id. */
  private readonly bits: Uint8Array;
  readonly plotCount: number;
  /** Steep plots in the set. */
  readonly count: number;
  private readonly hint = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly dir = { x: 0, y: 1, z: 0 };
  /** Steep plots stamped by each slot's own work this shift (observational; not hashed). */
  readonly handStamps = new Int32Array(MAX_PLAYERS_PER_ROOM);

  /** `steepPlotIds`: the bake's Steep plot ids (out-of-range ids are ignored). */
  constructor(plotCount: number, steepPlotIds: ArrayLike<number>) {
    this.plotCount = plotCount;
    this.bits = new Uint8Array((plotCount + 7) >>> 3);
    let n = 0;
    for (let i = 0; i < steepPlotIds.length; i++) {
      const p = steepPlotIds[i]!;
      if (!(p >= 0 && p < plotCount && (p | 0) === p)) continue;
      const byte = p >>> 3;
      const bit = 1 << (p & 7);
      if ((this.bits[byte]! & bit) === 0) {
        this.bits[byte] = this.bits[byte]! | bit;
        n++;
      }
    }
    this.count = n;
  }

  has(plotId: number): boolean {
    if (!(plotId >= 0 && plotId < this.plotCount)) return false;
    return (this.bits[plotId >>> 3]! & (1 << (plotId & 7))) !== 0;
  }

  /** Plot under the avatar's feet (its position direction). */
  plotUnder(slot: number, a: AvatarState, grid: PlotGrid): number {
    const l = Math.sqrt(a.px * a.px + a.py * a.py + a.pz * a.pz);
    if (!(l > 0)) return -1;
    const d = this.dir;
    d.x = a.px / l;
    d.y = a.py / l;
    d.z = a.pz / l;
    const id = grid.plotAt(d, this.hint[slot]! as PlotId);
    this.hint[slot] = id;
    return id;
  }

  /** True when the avatar stands on a Steep plot. */
  underfoot(slot: number, a: AvatarState, grid: PlotGrid): boolean {
    return this.has(this.plotUnder(slot, a, grid));
  }

  /** Counts a player's Inspector's Stamp; true when the plot is Steep. */
  noteStamp(slot: number, plotId: number): boolean {
    if (!this.has(plotId) || slot < 0 || slot >= MAX_PLAYERS_PER_ROOM) return false;
    this.handStamps[slot] = this.handStamps[slot]! + 1;
    return true;
  }
}
