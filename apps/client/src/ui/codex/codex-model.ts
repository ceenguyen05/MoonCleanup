// Pure model of Field Milestones and the Codex: progress state, unlock rules (event -> counters -> unlocks), (de)serialising
// and view rows. No React, no store, no sim access: the app tracker feeds it RoomSimEvents of the local player's slot.
// Only rare, discrete events matter (nothing here runs per frame); no rule rewards idling.

import type { RoomSimEvent } from "@moon-cleanup/shared";
import {
  CODEX_ENTRIES,
  MILESTONES,
  MILESTONE_STATS,
  type CodexEntryDef,
  type CodexKind,
  type MilestoneCategory,
  type MilestoneDef,
  type MilestoneStat,
} from "./codex-defs";

/** Counters kept in the save; the `*Seen` / `gearOwned` stats are derived from `seen`. */
type StoredStat = Exclude<MilestoneStat, "toolsSeen" | "vehiclesSeen" | "robotsSeen" | "outpostsSeen" | "gearOwned">;

export interface CodexProgress {
  readonly v: 1;
  readonly stats: Readonly<Partial<Record<StoredStat, number>>>;
  /** Milestone id -> wall ms when unlocked. */
  readonly unlocked: Readonly<Record<string, number>>;
  /** Codex entry id (and owned `gear.*` ids) -> wall ms when first seen. */
  readonly seen: Readonly<Record<string, number>>;
}

export const EMPTY_PROGRESS: CodexProgress = { v: 1, stats: {}, unlocked: {}, seen: {} };

export const CODEX_STORAGE_KEY = "mc.codex.v1";

const DERIVED_PREFIX: Readonly<Record<string, string>> = {
  toolsSeen: "tool.",
  vehiclesSeen: "vehicle.",
  robotsSeen: "robot.",
  outpostsSeen: "outpost.",
  gearOwned: "gear.",
};

export function statValue(progress: CodexProgress, stat: MilestoneStat): number {
  const prefix = DERIVED_PREFIX[stat];
  if (prefix !== undefined) {
    let n = 0;
    for (const id of Object.keys(progress.seen)) if (id.startsWith(prefix)) n++;
    return n;
  }
  return progress.stats[stat as StoredStat] ?? 0;
}

export interface Step {
  readonly progress: CodexProgress;
  /** Milestone ids unlocked by this step, definition order. */
  readonly unlocked: readonly string[];
  /** Codex entry ids seen for the first time by this step. */
  readonly discovered: readonly string[];
}

const NOTHING: readonly string[] = [];

function checkUnlocks(progress: CodexProgress, nowMs: number): { progress: CodexProgress; unlocked: string[] } {
  const unlocked: string[] = [];
  let next = progress;
  for (const def of MILESTONES) {
    if (next.unlocked[def.id] !== undefined) continue;
    if (statValue(next, def.stat) < def.threshold) continue;
    next = { ...next, unlocked: { ...next.unlocked, [def.id]: nowMs } };
    unlocked.push(def.id);
  }
  return { progress: next, unlocked };
}

/** Marks a codex entry (or owned gear id) seen. A known id is a no-op. */
export function see(progress: CodexProgress, id: string, nowMs: number): Step {
  if (progress.seen[id] !== undefined) return { progress, unlocked: NOTHING, discovered: NOTHING };
  const withSeen: CodexProgress = { ...progress, seen: { ...progress.seen, [id]: nowMs } };
  const result = checkUnlocks(withSeen, nowMs);
  const isEntry = CODEX_ENTRIES.some((entry) => entry.id === id);
  return { progress: result.progress, unlocked: result.unlocked, discovered: isEntry ? [id] : NOTHING };
}

function bump(progress: CodexProgress, stat: StoredStat, by: number, nowMs: number): Step {
  const stats = { ...progress.stats, [stat]: (progress.stats[stat] ?? 0) + by };
  const result = checkUnlocks({ ...progress, stats }, nowMs);
  return { progress: result.progress, unlocked: result.unlocked, discovered: NOTHING };
}

function merge(a: Step, b: Step): Step {
  return {
    progress: b.progress,
    unlocked: [...a.unlocked, ...b.unlocked],
    discovered: [...a.discovered, ...b.discovered],
  };
}

const none = (progress: CodexProgress): Step => ({ progress, unlocked: NOTHING, discovered: NOTHING });

/**
 * One room event of any player. Only events of `me` (the local slot) count. Returns the new progress plus what just
 * unlocked / was discovered. Events the rules do not use return the same progress object.
 */
export function applyEvent(progress: CodexProgress, event: RoomSimEvent, me: number, nowMs: number): Step {
  switch (event.name) {
    case "cell.full":
      return event.payload.actorSlot === me ? bump(progress, "cellsFilled", 1, nowMs) : none(progress);
    case "plot.opened":
      return event.payload.creditedSlot === me ? bump(progress, "plotsOpened", 1, nowMs) : none(progress);
    case "plot.polished":
      return event.payload.creditedSlot === me && event.payload.charged
        ? bump(progress, "chargedFinishes", 1, nowMs)
        : none(progress);
    case "cargo.sold":
      return event.payload.actorSlot === me ? bump(progress, "sales", 1, nowMs) : none(progress);
    case "purchase.completed": {
      const p = event.payload;
      if (p.actorSlot !== me) return none(progress);
      if (p.itemId.startsWith("tool.")) {
        let step = see(progress, p.itemId, nowMs);
        if (p.level >= 2) step = merge(step, bump(step.progress, "toolUpgrades", 1, nowMs));
        return step;
      }
      if (p.itemId.startsWith("vehicle.") || p.itemId.startsWith("gear.")) return see(progress, p.itemId, nowMs);
      return none(progress);
    }
    case "vehicle.entered":
      return event.payload.actorSlot === me ? see(progress, event.payload.kindId, nowMs) : none(progress);
    case "vehicle.trick_landed":
      return event.payload.actorSlot === me ? bump(progress, "tricks", 1, nowMs) : none(progress);
    case "robot.deployed": {
      const slot = event.payload.actorSlot;
      // Robots deployed by the room itself (no slot) are the local shift's own flock.
      return slot === undefined || slot === null || slot === me
        ? see(progress, event.payload.kindId, nowMs)
        : none(progress);
    }
    case "travel.arrived": {
      const p = event.payload;
      if (p.actorSlot !== me) return none(progress);
      const trip = bump(progress, p.mode === "relay" ? "relayTrips" : "recallTrips", 1, nowMs);
      return merge(trip, see(trip.progress, p.outpostId, nowMs));
    }
    case "outpost.visited":
      return event.payload.actorSlot === me ? see(progress, event.payload.outpostId, nowMs) : none(progress);
    case "beacon_run.finished": {
      const p = event.payload;
      if (p.actorSlot !== me) return none(progress);
      const run = bump(progress, "beaconRuns", 1, nowMs);
      return p.medal === "none" ? run : merge(run, bump(run.progress, "beaconMedals", 1, nowMs));
    }
    case "docket.goal_done":
      return bump(progress, "docketSteps", 1, nowMs);
    case "docket.completed":
      return bump(progress, "dockets", 1, nowMs);
    case "suit.warning":
      return event.payload.actorSlot === me && event.payload.kind === "restored"
        ? bump(progress, "suitRecoveries", 1, nowMs)
        : none(progress);
    default:
      return none(progress);
  }
}

// ---- persistence ----------------------------------------------------------------------------------------------------

const MAX_KEYS = 200;

function numberMap(raw: unknown, accept: (key: string) => boolean): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof raw !== "object" || raw === null) return out;
  let n = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (n++ >= MAX_KEYS) break;
    if (accept(key) && typeof value === "number" && Number.isFinite(value) && value >= 0) out[key] = value;
  }
  return out;
}

/** Reads a saved snapshot; unknown ids, bad numbers and wrong shapes are dropped (never throws). */
export function parseProgress(text: string | null): CodexProgress {
  if (text === null) return EMPTY_PROGRESS;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null) return EMPTY_PROGRESS;
    const obj = raw as Record<string, unknown>;
    const stored = new Set<string>(MILESTONE_STATS.filter((s) => DERIVED_PREFIX[s] === undefined));
    const milestoneIds = new Set(MILESTONES.map((d) => d.id));
    const stats = numberMap(obj["stats"], (k) => stored.has(k));
    const unlocked = numberMap(obj["unlocked"], (k) => milestoneIds.has(k));
    const seen = numberMap(obj["seen"], (k) => /^(tool|vehicle|robot|outpost|gear)\.[a-z0-9_]+$/.test(k));
    return { v: 1, stats: stats as CodexProgress["stats"], unlocked, seen };
  } catch {
    return EMPTY_PROGRESS;
  }
}

export const serializeProgress = (progress: CodexProgress): string => JSON.stringify(progress);

// ---- view rows ------------------------------------------------------------------------------------------------------

export interface MilestoneRow {
  readonly def: MilestoneDef;
  readonly unlocked: boolean;
  readonly value: number;
  /** Whole percent toward the threshold, 100 when unlocked. */
  readonly pct: number;
}

export function milestoneRows(progress: CodexProgress): MilestoneRow[] {
  return MILESTONES.map((def) => {
    const unlocked = progress.unlocked[def.id] !== undefined;
    const value = Math.min(def.threshold, statValue(progress, def.stat));
    return { def, unlocked, value, pct: unlocked ? 100 : Math.floor((value / def.threshold) * 99) };
  });
}

export interface CodexRow {
  readonly entry: CodexEntryDef;
  readonly found: boolean;
}

export function codexRows(progress: CodexProgress, kind?: CodexKind): CodexRow[] {
  return CODEX_ENTRIES.filter((entry) => kind === undefined || entry.kind === kind).map((entry) => ({
    entry,
    found: progress.seen[entry.id] !== undefined,
  }));
}

export function milestoneCounts(progress: CodexProgress): { done: number; total: number } {
  return { done: MILESTONES.filter((d) => progress.unlocked[d.id] !== undefined).length, total: MILESTONES.length };
}

export function categoryRows(rows: readonly MilestoneRow[], category: MilestoneCategory): MilestoneRow[] {
  return rows.filter((r) => r.def.category === category);
}
