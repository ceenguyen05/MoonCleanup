// Pure view-model helpers for the W9 UI: Shine milestone ticks, Spot Check result text and the Requisition ping crossings.
// Numbers come from game-data (`plot-bonus.shineMilestonesFrac`, `economy.spotCheck`, `economy.requisitionPingFracs`); text
// from `STRINGS.shine`. No React, no DOM.

import { loadGameData } from "@moon-cleanup/game-data";
import { formatString, STRINGS } from "../strings";

const S = STRINGS.shine;

const GAME_DATA = loadGameData();

// ---- Shine milestones ------------------------------------------------------------------------------------------------

/** Every Shine milestone the sim celebrates, as whole percent (1, 5, 10, 25, 50, 75). */
export const SHINE_MILESTONE_PCTS: readonly number[] = GAME_DATA["plot-bonus"].shineMilestonesFrac.map((frac) =>
  Math.round(frac * 100),
);

/** Ticks drawn on the meter: milestones from 5 % up (1 % sits on the left edge of a linear 0-100 scale). */
export const SHINE_TICK_PCTS: readonly number[] = SHINE_MILESTONE_PCTS.filter((pct) => pct >= 5);

/** Most crew rows the shared-Shine strip shows (room cap 6). */
export const SHINE_CONTRIBUTOR_MAX = 6;

/** Next tick above `pct` (Shine percent, 0-100), or `null` once the last tick is passed. */
export function nextTickPct(pct: number): number | null {
  for (const tick of SHINE_TICK_PCTS) if (pct < tick) return tick;
  return null;
}

/** Previous tick at or below `pct`, or 0. */
export function previousTickPct(pct: number): number {
  let previous = 0;
  for (const tick of SHINE_TICK_PCTS) if (pct >= tick) previous = tick;
  return previous;
}

export function isTickReached(pct: number, tick: number): boolean {
  return pct >= tick;
}

/**
 * Milestone track stops: 0, every tick, then 100. The track is evenly stepped between stops (not linear in percent), so the
 * 5 % and 10 % diamonds and their labels are as far apart as 25 % and 50 % instead of ten pixels apart.
 */
const TRACK_STOPS: readonly number[] = [0, ...SHINE_TICK_PCTS, 100].filter(
  (pct, i, all) => i === 0 || pct > (all[i - 1] ?? 0),
);

/** Where a tick sits on the milestone track, 0..1 (even steps between stops). */
export function tickFraction(tick: number): number {
  const index = TRACK_STOPS.indexOf(tick);
  return index < 0 ? Math.min(1, Math.max(0, tick / 100)) : index / (TRACK_STOPS.length - 1);
}

/** Fill of the milestone track for a 0..100 Shine value: linear inside each step so it reaches each diamond exactly. */
export function trackFraction(pct: number): number {
  const value = Math.min(100, Math.max(0, pct));
  for (let i = 1; i < TRACK_STOPS.length; i++) {
    const hi = TRACK_STOPS[i] as number;
    if (value <= hi) {
      const lo = TRACK_STOPS[i - 1] as number;
      return (i - 1 + (value - lo) / (hi - lo)) / (TRACK_STOPS.length - 1);
    }
  }
  return 1;
}

/** "Next milestone: 5% Shine" or the all-done line. */
export function nextMilestoneText(pct: number): string {
  const next = nextTickPct(pct);
  return next === null ? S.milestones.allDone : formatString(S.milestones.nextValue, { pct: next });
}

export function milestoneLabel(pct: number): string {
  return formatString(S.milestones.progressLabel, { pct: pct.toFixed(2), next: nextMilestoneText(pct) });
}

export function tickLabel(tick: number, reached: boolean): string {
  return formatString(reached ? S.milestones.tickReached : S.milestones.tickPending, { pct: tick });
}

/** One cheerful line per milestone; falls back to the generic line for an unknown value. */
export function stampLine(pct: number): string {
  const lines: Readonly<Record<string, string>> = S.stamp.lines;
  return lines[String(pct)] ?? S.stamp.fallback;
}

export function stampTitle(pct: number): string {
  return formatString(S.stamp.title, { pct });
}

// ---- Co-op Shine -----------------------------------------------------------------------------------------------------

export interface ShineContributor {
  readonly id: string;
  readonly name: string;
  /** This crew member's share of the moon's Shine, in Shine percent points (0.0123 = 0.0123 %). */
  readonly pct: number;
  readonly local: boolean;
}

/** "You 1.20%" / "Ana 0.80%": two decimals keep the chip stable while the sim feeds fine progress. */
export function contributorText(row: ShineContributor): string {
  return formatString(S.milestones.contribution, {
    name: row.local ? S.milestones.you : row.name,
    pct: row.pct.toFixed(2),
  });
}

export function sameContributors(a: readonly ShineContributor[], b: readonly ShineContributor[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (
      x.id !== y.id ||
      x.name !== y.name ||
      x.local !== y.local ||
      Math.round(x.pct * 100) !== Math.round(y.pct * 100)
    ) {
      return false;
    }
  }
  return true;
}

// ---- Spot Check ------------------------------------------------------------------------------------------------------

/** Base Spot Check range in metres (economy table; Finisher Certification raises it via `setSpotCheckRange`). */
export const SPOT_CHECK_BASE_RANGE_M: number = GAME_DATA.economy.spotCheck.baseRangeM;

const EIGHT_WIND = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;

/** Eight-point compass name of an absolute bearing in degrees (0 = north, clockwise). */
export function bearingName(deg: number): string {
  const wrapped = ((deg % 360) + 360) % 360;
  return EIGHT_WIND[Math.round(wrapped / 45) % 8]!;
}

export function distanceText(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(0, Math.round(m))} m`;
}

// ---- Requisition pings -----------------------------------------------------------------------------------------------

/** Funded fractions at which the Next Requisition tracker pings (economy table: 0.25, 0.5, 0.75). */
export const REQUISITION_PING_FRACS: readonly number[] = GAME_DATA.economy.requisitionPingFracs;

/**
 * Index into `fracs` of the highest ping fraction crossed going from `previous` to `next` (both 0..1), or -1 when none
 * was crossed (including funding that went down).
 */
export function crossedPingIndex(
  previous: number,
  next: number,
  fracs: readonly number[] = REQUISITION_PING_FRACS,
): number {
  let found = -1;
  for (let i = 0; i < fracs.length; i++) {
    const frac = fracs[i]!;
    if (previous < frac && next >= frac) found = i;
  }
  return found;
}

export function pingTitle(frac: number): string {
  return formatString(S.ping.title, { pct: Math.round(frac * 100) });
}
