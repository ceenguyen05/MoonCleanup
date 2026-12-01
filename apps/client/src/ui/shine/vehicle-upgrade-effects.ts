// Pure view-model of the time effects on a vehicle upgrade line (Fast Tip trip time and unload time; Afterburner and Throttle
// Lock trip time). Multipliers come straight from `vehicle-upgrades.json` (`vehicleTripTimeMult`, `vehicleUnloadTimeMult`).
// Owning level N activates level N's effects and replaces the lower levels (common.schema), so the multiplier "now" is the
// one on the owned level, not a product. No React, no DOM.

import { loadGameData } from "@moon-cleanup/game-data";
import { formatString, STRINGS } from "../strings";

const S = STRINGS.shine.vehicleUpgrade;

const LINES = loadGameData()["vehicle-upgrades"].lines;

export type TimeStat = "trip" | "unload";

const STAT_ID: Readonly<Record<TimeStat, string>> = { trip: "vehicleTripTimeMult", unload: "vehicleUnloadTimeMult" };

/** Multiplier of `stat` on `level` (1-based) of the line; `1` for level 0, `null` when the line has no such effect there. */
export function timeMultAtLevel(lineId: string, stat: TimeStat, level: number): number | null {
  if (level <= 0) return 1;
  const line = LINES.find((candidate) => candidate.id === lineId);
  if (line === undefined) return null;
  const owned = line.levels[Math.min(level, line.levels.length) - 1];
  if (owned === undefined) return null;
  for (const effect of owned.effects) {
    if ("stat" in effect && effect.stat === STAT_ID[stat] && "value" in effect && typeof effect.value === "number") {
      return effect.value;
    }
  }
  return null;
}

/** Whole percent faster for a time multiplier (0.6 -> 40). */
export function percentFaster(mult: number): number {
  return Math.round((1 - mult) * 100);
}

function multText(mult: number): string {
  return formatString(S.mult, { mult: Number(mult.toFixed(2)) });
}

/** "Standard" at level 0 / x1, else "x0.6, 40% faster". */
export function timeEffectText(mult: number): string {
  if (mult >= 1) return S.standard;
  return `${multText(mult)}, ${formatString(S.faster, { pct: percentFaster(mult) })}`;
}

export interface TimeEffectRow {
  readonly stat: TimeStat;
  readonly label: string;
  /** Multiplier on the owned level (1 = none yet). */
  readonly nowMult: number;
  readonly now: string;
  /** Multiplier on the next level, or `null` at the top level. */
  readonly nextMult: number | null;
  readonly next: string | null;
  /** 0..1 fill of the "faster" bar for the owned level (1 - mult). */
  readonly nowFill: number;
  readonly nextFill: number | null;
  readonly aria: string;
}

/**
 * Rows to show on an upgrade line's card: one per time stat the line touches (Fast Tip: trip + unload). Empty for lines
 * with no time effect (Gear Ratio, Wide Mouth ...), so the caller renders nothing.
 */
export function deriveTimeEffectRows(lineId: string, level: number, maxLevel: number): readonly TimeEffectRow[] {
  const rows: TimeEffectRow[] = [];
  const stats: readonly TimeStat[] = ["trip", "unload"];
  for (const stat of stats) {
    // The line touches this stat if any level defines it.
    let touches = false;
    for (let l = 1; l <= maxLevel; l++) {
      if (timeMultAtLevel(lineId, stat, l) !== null) touches = true;
    }
    if (!touches) continue;
    const nowMult = timeMultAtLevel(lineId, stat, level) ?? 1;
    const nextMult = level < maxLevel ? (timeMultAtLevel(lineId, stat, level + 1) ?? nowMult) : null;
    const label = stat === "trip" ? S.tripTime : S.unloadTime;
    const now = timeEffectText(nowMult);
    const next = nextMult === null ? null : timeEffectText(nextMult);
    rows.push({
      stat,
      label,
      nowMult,
      now,
      nextMult,
      next,
      nowFill: Math.min(1, Math.max(0, 1 - nowMult)),
      nextFill: nextMult === null ? null : Math.min(1, Math.max(0, 1 - nextMult)),
      aria: next === null ? formatString(S.rowMax, { label, now }) : formatString(S.rowNext, { label, now, next }),
    });
  }
  return rows;
}
