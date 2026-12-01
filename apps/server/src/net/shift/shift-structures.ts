// Assembly Gun structures -> Schema `ShiftState.structures` (online building read-out). Runs on frame ticks only; once the
// map is warm it allocates nothing while nothing changes (the cost is one read-out per slot and a few comparisons).
// The sim stays authoritative: this only mirrors `sim.buildingStructureReadout` for the clients (encode once, no StateView).

import { StructureReadout, type MoonRoomSim } from "@moon-cleanup/sim";
import { StructureState, type ShiftStateSchemaClass } from "./shift-state";

/** Same cap as the Solo read-out (`BLD_MAX`). */
export const SHIFT_STRUCTURES_MAX = 4096;

function eq32(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-6;
}

export class ShiftStructureSync {
  private readonly readout = new StructureReadout();
  private readonly rows = new Map<number, { row: StructureState; stamp: number }>();
  private stamp = 0;

  /** Mirrors the sim's structures into `state.structures` (add, update changed fields, delete removed). */
  sync(sim: MoonRoomSim, state: ShiftStateSchemaClass): void {
    const B = sim.building;
    if (B.count === 0 && this.rows.size === 0) return;
    const stamp = ++this.stamp;
    const sr = this.readout;
    const slots = sim.buildingStructureSlots;
    let n = 0;
    for (let k = 0; k < slots && n < SHIFT_STRUCTURES_MAX; k++) {
      if (!sim.buildingStructureReadout(k, sr)) continue;
      n++;
      const id = sr.structureId;
      let entry = this.rows.get(id);
      if (entry === undefined) {
        const row = new StructureState();
        row.id = id;
        this.fill(row, sim, sr, true);
        state.structures.set(String(id), row);
        entry = { row, stamp };
        this.rows.set(id, entry);
      } else {
        entry.stamp = stamp;
        this.fill(entry.row, sim, sr, false);
      }
    }
    if (this.rows.size > n) {
      for (const [id, entry] of this.rows) {
        if (entry.stamp === stamp) continue;
        state.structures.delete(String(id));
        this.rows.delete(id);
      }
    }
  }

  private fill(row: StructureState, sim: MoonRoomSim, sr: StructureReadout, fresh: boolean): void {
    const piece = sim.building.tuning.piece(sr.pieceId)?.code ?? -1;
    if (fresh || row.piece !== piece) row.piece = piece;
    if (fresh || row.finish !== sr.finish) row.finish = sr.finish;
    if (fresh || row.tint !== sr.tint) row.tint = sr.tint;
    if (fresh || row.px !== sr.x) row.px = sr.x;
    if (fresh || row.py !== sr.y) row.py = sr.y;
    if (fresh || row.pz !== sr.z) row.pz = sr.z;
    if (fresh || !eq32(row.fx, sr.fx)) row.fx = sr.fx;
    if (fresh || !eq32(row.fy, sr.fy)) row.fy = sr.fy;
    if (fresh || !eq32(row.fz, sr.fz)) row.fz = sr.fz;
    if (fresh || !eq32(row.ux, sr.ux)) row.ux = sr.ux;
    if (fresh || !eq32(row.uy, sr.uy)) row.uy = sr.uy;
    if (fresh || !eq32(row.uz, sr.uz)) row.uz = sr.uz;
    const flags = sr.state === "settling" ? 1 : 0;
    if (fresh || row.flags !== flags) row.flags = flags;
    const settle = Math.max(0, Math.min(255, Math.round(sr.settle01 * 255)));
    if (fresh || row.settle !== settle) row.settle = settle;
    const author = Math.max(-1, Math.min(127, sr.authorSlot));
    if (fresh || row.author !== author) row.author = author;
    const paid = Math.max(0, Math.min(0xffff_ffff, Math.round(sr.paidLm)));
    if (fresh || row.paid !== paid) row.paid = paid;
    if (fresh || !eq32(row.height, sr.heightM)) row.height = sr.heightM;
  }
}
