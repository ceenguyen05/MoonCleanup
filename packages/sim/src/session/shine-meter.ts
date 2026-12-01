// Shine meter (M2-W9): the shift's Shine Index read-out plus who earned it. Shine = (Polished + Empty) / plot count
// (WDS section 4.2); the numerator is the dust ledger's (authoritative), this module only adds the per-contributor split
// and the milestone position for the HUD. Shine never decays: no rule in the design or in economy.json takes it down
// (a Polished plot is latched), so the meter only gains, one plot per Inspector's Stamp.
//
// Observational: never part of stateHash (hash-neutral). Saved through additive META keys `sh<c><b>` (contributor c =
// slot 0..5 or `f` for the flock / shift, byte b = 0..3 of the u32 count; only non-zero bytes are written).
import { MAX_PLAYERS_PER_ROOM } from "@moon-cleanup/shared";

/** Contributor index of the flock / shift (robots, vehicles without a credited player). */
export const SHINE_FLOCK_INDEX = MAX_PLAYERS_PER_ROOM;
/** Contributors tracked: one per slot plus the flock. */
export const SHINE_CONTRIBUTORS = MAX_PLAYERS_PER_ROOM + 1;
/** META key prefix of the contributor counts. */
export const SHINE_SAVE_KEY_PREFIX = "sh";

function contributorKey(c: number, b: number): string {
  return `${SHINE_SAVE_KEY_PREFIX}${c === SHINE_FLOCK_INDEX ? "f" : String(c)}${b}`;
}

/** HUD read-out of the Shine meter. Mutable, reused by the caller. */
export class ShineReadout {
  /** Shine numerator: Polished + Empty plots. */
  shinePlots = 0;
  totalPlots = 0;
  /** 0 .. 1 and 0 .. 100. */
  frac = 0;
  pct = 0;
  /** Highest milestone percent reached (1, 5, 10, 25, 50, 75, 100), 0 before the first. */
  milestonePct = 0;
  /** Next milestone percent, or 0 once Contract Fulfilled (100) is reached. */
  nextMilestonePct = 0;
  /** Shine numerator the next milestone needs, and plots still missing (0 when none is left). */
  nextMilestonePlots = 0;
  plotsToNextMilestone = 0;
  /** 0 .. 1 progress from the reached milestone to the next one (1 when none is left). */
  progressToNext01 = 1;
  /**
   * Polished plots credited per contributor: index 0..5 = slot, index 6 = flock / shift (robots). Plots counted in
   * Shine without a credit (Empty pads, plots polished before the save had these keys) are `unattributedPlots`.
   */
  readonly creditedPlots = new Uint32Array(SHINE_CONTRIBUTORS);
  unattributedPlots = 0;
  /** Shine percent points one plot is worth (100 / plot count): contributor pct = creditedPlots[c] * pctPerPlot. */
  pctPerPlot = 0;
}

export class ShineMeter {
  /** Polished plots credited per contributor (slot 0..5, flock 6). */
  readonly credited = new Uint32Array(SHINE_CONTRIBUTORS);

  /** One plot polished; `creditSlot` = player slot, or -1 for the flock / shift. */
  credit(creditSlot: number): void {
    const c = creditSlot >= 0 && creditSlot < MAX_PLAYERS_PER_ROOM ? creditSlot : SHINE_FLOCK_INDEX;
    this.credited[c] = (this.credited[c]! + 1) >>> 0;
  }

  reset(): void {
    this.credited.fill(0);
  }

  /** Every META key this module may write, with its max (validateCheckpointMeta accepts them). */
  registerKeys(max: Map<string, number>): void {
    for (let c = 0; c < SHINE_CONTRIBUTORS; c++) for (let b = 0; b < 4; b++) max.set(contributorKey(c, b), 0xff);
  }

  /** Non-zero bytes of the contributor counts as META keys. */
  captureKeys(): Record<string, number> {
    const out: Record<string, number> = {};
    for (let c = 0; c < SHINE_CONTRIBUTORS; c++) {
      const n = this.credited[c]!;
      if (n === 0) continue;
      for (let b = 0; b < 4; b++) {
        const v = (n >>> (8 * b)) & 0xff;
        if (v !== 0) out[contributorKey(c, b)] = v;
      }
    }
    return out;
  }

  /** Restores from validated META keys (consumed keys are deleted); absent keys mean 0 (older saves). */
  restoreKeys(gear: Record<string, number>): void {
    for (let c = 0; c < SHINE_CONTRIBUTORS; c++) {
      let n = 0;
      for (let b = 0; b < 4; b++) {
        const key = contributorKey(c, b);
        n |= ((gear[key] ?? 0) & 0xff) << (8 * b);
        delete gear[key];
      }
      this.credited[c] = n >>> 0;
    }
  }

  /**
   * Fills `out` from the ledger numerator and the room's milestone table (`thresholds` ascending Shine numerators,
   * `pcts` the percent each announces). Allocation-free.
   */
  readout(
    shinePlots: number,
    totalPlots: number,
    thresholds: readonly number[],
    pcts: readonly number[],
    out: ShineReadout,
  ): void {
    out.shinePlots = shinePlots;
    out.totalPlots = totalPlots;
    out.frac = totalPlots > 0 ? shinePlots / totalPlots : 0;
    out.pct = out.frac * 100;
    out.pctPerPlot = totalPlots > 0 ? 100 / totalPlots : 0;
    let k = 0;
    while (k < thresholds.length && shinePlots >= thresholds[k]!) k++;
    out.milestonePct = k > 0 ? pcts[k - 1]! : 0;
    if (k < thresholds.length) {
      const prev = k > 0 ? thresholds[k - 1]! : 0;
      const next = thresholds[k]!;
      out.nextMilestonePct = pcts[k]!;
      out.nextMilestonePlots = next;
      out.plotsToNextMilestone = next - shinePlots;
      out.progressToNext01 = next > prev ? Math.min(1, Math.max(0, (shinePlots - prev) / (next - prev))) : 1;
    } else {
      out.nextMilestonePct = 0;
      out.nextMilestonePlots = 0;
      out.plotsToNextMilestone = 0;
      out.progressToNext01 = 1;
    }
    let sum = 0;
    for (let c = 0; c < SHINE_CONTRIBUTORS; c++) {
      const n = this.credited[c]!;
      out.creditedPlots[c] = n;
      sum += n;
    }
    out.unattributedPlots = shinePlots > sum ? shinePlots - sum : 0;
  }
}
