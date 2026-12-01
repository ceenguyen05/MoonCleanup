// Client-side achievement derivation (composition-root glue). The sim emits only first_light / stamped / shift_work
// (packages/sim economy/achievements.ts); every other game-data achievement is derived here from the local player's
// rare, discrete room events, so nothing runs per frame and idling earns nothing. Counters persist in localStorage
// under their own key (no PROTOCOL_VERSION / SAVE_FORMAT_VERSION bump).

import type { RoomSimEvent } from "@moon-cleanup/shared";

export const ACHIEVEMENT_STORAGE_KEY = "mc.achievements.v1";

export interface AchievementRule {
  readonly id: string;
  readonly stat: string;
  readonly threshold: number;
}

/** Achievements the sim already emits (kept out of the client path so a toast never doubles). */
export const SIM_OWNED_ACHIEVEMENTS: ReadonlySet<string> = new Set([
  "achievement.first_light",
  "achievement.stamped",
  "achievement.shift_work",
]);

/** Stats that keep a maximum (a fraction) instead of a running sum. */
const MAX_STATS: ReadonlySet<string> = new Set(["shineFrac"]);

export interface AchievementTally {
  counts: Record<string, number>;
  unlocked: string[];
  /** The local player is driving (set by vehicle.entered / exited): dust taken meanwhile counts as vehicle area. */
  mounted: boolean;
}

export const emptyTally = (): AchievementTally => ({ counts: {}, unlocked: [], mounted: false });

export function parseTally(text: string | null): AchievementTally {
  const tally = emptyTally();
  if (text === null) return tally;
  try {
    const raw = JSON.parse(text) as { counts?: unknown; unlocked?: unknown };
    if (typeof raw.counts === "object" && raw.counts !== null) {
      for (const [k, v] of Object.entries(raw.counts as Record<string, unknown>))
        if (typeof v === "number" && Number.isFinite(v) && v >= 0) tally.counts[k] = v;
    }
    if (Array.isArray(raw.unlocked))
      tally.unlocked = raw.unlocked.filter((x): x is string => typeof x === "string").slice(0, 64);
  } catch {
    // corrupt: start over
  }
  return tally;
}

export const serializeTally = (t: AchievementTally): string =>
  JSON.stringify({ counts: t.counts, unlocked: t.unlocked });

function add(t: AchievementTally, stat: string, by: number): void {
  if (by > 0) t.counts[stat] = (t.counts[stat] ?? 0) + by;
}

/** Feeds one room event into the counters (only the local slot `me` counts). Returns true when a counter changed. */
export function feedAchievementEvent(t: AchievementTally, event: RoomSimEvent, me: number): boolean {
  switch (event.name) {
    case "dust.collected": {
      const p = event.payload;
      if (p.actorSlot !== me) return false;
      add(t, "dustKgCleaned", p.grams / 1000);
      if (t.mounted) add(t, "vehicleAreaCleanedM2", 1);
      return true;
    }
    case "cargo.sold": {
      const p = event.payload;
      if (p.actorSlot !== me) return false;
      add(t, "sales", 1);
      add(t, "lumensEarned", p.lm);
      if (p.source === "assay_counter" || p.source === "remote_assay") add(t, "manualPours", 1);
      return true;
    }
    case "plot.opened":
      if (event.payload.creditedSlot !== me) return false;
      add(t, "plotsOpened", 1);
      return true;
    case "plot.polished": {
      const p = event.payload;
      if (p.creditedSlot !== me) return false;
      add(t, "plotsPolished", 1);
      add(t, "lumensEarned", p.stampLm);
      return true;
    }
    case "purchase.completed": {
      const p = event.payload;
      if (p.actorSlot !== me) return false;
      add(t, "lumensSpent", p.priceLm);
      if (p.itemId.startsWith("tool.")) add(t, "toolsBought", 1);
      else if (p.itemId.startsWith("piece.")) add(t, "piecesPlaced", 1);
      return true;
    }
    case "railshot.fired":
      add(t, "railshots", 1);
      return true;
    case "rail.item_delivered":
      add(t, "railDeliveries", 1);
      return true;
    case "puck_toss.finished":
      if (event.payload.actorSlot !== me) return false;
      add(t, "puckLoops", 1);
      return true;
    case "shine.milestone": {
      const frac = event.payload.pct / 100;
      if (frac <= (t.counts["shineFrac"] ?? 0)) return false;
      t.counts["shineFrac"] = frac;
      return true;
    }
    case "vehicle.entered":
      if (event.payload.actorSlot !== me) return false;
      t.mounted = true;
      return false;
    case "vehicle.exited":
      if (event.payload.actorSlot !== me) return false;
      t.mounted = false;
      return false;
    default:
      return false;
  }
}

/** Achievements whose threshold the counters now meet and that are not unlocked yet (marks them unlocked). */
export function newlyReached(t: AchievementTally, rules: readonly AchievementRule[]): string[] {
  const out: string[] = [];
  for (const rule of rules) {
    if (SIM_OWNED_ACHIEVEMENTS.has(rule.id) || t.unlocked.includes(rule.id)) continue;
    const have = t.counts[rule.stat] ?? 0;
    if (!MAX_STATS.has(rule.stat) && have <= 0) continue;
    if (have + 1e-9 < rule.threshold) continue;
    t.unlocked.push(rule.id);
    out.push(rule.id);
  }
  return out;
}
