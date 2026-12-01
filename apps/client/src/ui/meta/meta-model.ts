// Pure view-model of the meta UI (M2-W11): the ending timeline (letter lines, salute count, phase captions), the Showcase
// Moon and Beacon Run (timer text, medal thresholds, leg keys), the Locker rows (equipped / owned / buyable / earned-only
// with how to earn them) and the reject texts. Numbers come from game-data `ending.json` / `meta.json`; no React, no DOM.

import { loadCustomProgression, displayName } from "@moon-cleanup/game-data";
import type {
  BeaconRunCancelReason,
  BeaconRunMedal,
  EndingPhaseId,
  EndingStats,
  EndingStatKey,
  EndingTable,
  EndingViewPhase,
  LockerItemDef,
  MetaEndingRejectReason,
} from "@moon-cleanup/shared";
import { formatString, STRINGS } from "../strings";

const SE = STRINGS.ending;
const SS = STRINGS.showcase;
const SL = STRINGS.locker;

// ---- Tables -------------------------------------------------------------------------------------------------------

export function endingTable(): EndingTable {
  return loadCustomProgression().ending;
}

export function lockerTable(): readonly LockerItemDef[] {
  return loadCustomProgression().meta.locker;
}

// ---- Ending -------------------------------------------------------------------------------------------------------

/** Rewards of the Fulfilment payout (`contract.rewards_granted`), as display text. */
export interface EndingRewards {
  readonly achievementName: string;
  readonly lockerName: string;
  readonly tenureBonusXp: number;
  readonly commendations: number;
  readonly pendingOffline: number;
}

export interface EndingState {
  readonly phase: EndingViewPhase;
  /** Local clock (ms) when the current phase began; the overlay derives every animation from it. */
  readonly phaseStartedAtMs: number;
  readonly durationS: number;
  readonly skippable: boolean;
  readonly stats: EndingStats | null;
  readonly rewards: EndingRewards | null;
  readonly skippedByAll: boolean;
  /** The Continue button was pressed; waiting for `showcase.opened`. */
  readonly continuing: boolean;
  /** Gamepad skip: the first B press arms, a second one before this local time skips. */
  readonly skipArmedUntilMs: number;
}

export const IDLE_ENDING: EndingState = {
  phase: "none",
  phaseStartedAtMs: 0,
  durationS: 0,
  skippable: false,
  stats: null,
  rewards: null,
  skippedByAll: false,
  continuing: false,
  skipArmedUntilMs: 0,
};

/** A running Contract Renewal countdown (`renewal.started`), as a local-clock end time. */
export interface RenewalState {
  readonly endsAtMs: number;
  /** `renewal.ready` arrived: the host is opening the next Contract. */
  readonly ready: boolean;
}

/** Whole seconds left of a Renewal countdown at local time `nowMs`. */
export function renewalSecondsLeft(renewal: RenewalState, nowMs: number): number {
  return Math.max(0, Math.ceil((renewal.endsAtMs - nowMs) / 1000));
}

/** The timeline (not the card) is playing. */
export function timelineActive(phase: EndingViewPhase): phase is EndingPhaseId {
  return phase !== "none" && phase !== "card";
}

export function phaseDef(table: EndingTable, phase: EndingPhaseId): { startS: number; durationS: number } {
  const def = table.sequence.phases.find((candidate) => candidate.id === phase);
  return def === undefined ? { startS: 0, durationS: 1 } : { startS: def.startS, durationS: def.durationS };
}

const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const ONE_DECIMAL = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatStat(key: EndingStatKey, value: number): string {
  const label = SE.stats[key];
  if (key === "activeHours") return `${label}: ${ONE_DECIMAL.format(value)} ${SE.statUnits.activeHours}`;
  if (key === "kgCleaned") return `${label}: ${NUMBER.format(value)} ${SE.statUnits.kgCleaned}`;
  return `${label}: ${NUMBER.format(value)}`;
}

/** Every line of the DOT performance letter, in order. */
export function letterLines(stats: EndingStats | null, statKeys: readonly EndingStatKey[]): string[] {
  const lines: string[] = [SE.letterHeading, SE.letterFrom, "", SE.letterGreeting, SE.letterIntro];
  if (stats !== null) for (const key of statKeys) lines.push(formatStat(key, stats[key]));
  lines.push("", ...SE.letterClosing, SE.letterSign);
  return lines;
}

/** How many letter lines are typed after `elapsedS` seconds in the phase (`letterMsPerLine` per line). */
export function revealedLines(elapsedS: number, msPerLine: number, total: number): number {
  if (!(msPerLine > 0)) return total;
  return Math.max(0, Math.min(total, Math.floor((elapsedS * 1000) / msPerLine) + 1));
}

/** Railshots fired by the salute after `elapsedS` seconds in the phase. */
export function saluteShots(elapsedS: number, intervalS: number, total: number): number {
  if (!(intervalS > 0)) return total;
  return Math.max(0, Math.min(total, Math.floor(elapsedS / intervalS) + 1));
}

/** Pullback caption: one line per equal slice of the phase. */
export function pullbackLine(elapsedS: number, durationS: number): string {
  const lines = SE.pullbackLines;
  const index = Math.min(lines.length - 1, Math.max(0, Math.floor((elapsedS / Math.max(durationS, 1)) * lines.length)));
  return lines[index] ?? "";
}

export function phaseCaption(phase: EndingPhaseId): string {
  return formatString(SE.phaseCaption, { phase: SE.phases[phase] });
}

export function rejectLine(code: MetaEndingRejectReason): string {
  return formatString(SE.rejectLine, {
    why: (SE.rejects as Readonly<Record<string, string>>)[code] ?? SE.rejects.unknown_id,
  });
}

// ---- Showcase and Beacon Run --------------------------------------------------------------------------------------

export const BEACON_SLOTS = 12;

/** The local player's active Beacon Run. */
export interface BeaconRunActive {
  readonly fromBeacon: number;
  readonly toBeacon: number;
  readonly legM: number;
  readonly parTimeS: number;
  /** Local clock (ms) of the start. */
  readonly startedAtMs: number;
}

export interface BeaconRunResult {
  readonly seq: number;
  readonly fromBeacon: number;
  readonly toBeacon: number;
  readonly timeMs: number;
  readonly medal: BeaconRunMedal;
  readonly trickPoints: number;
  readonly points: number;
  readonly personalBest: boolean;
}

export interface ShowcaseState {
  /** Free roam is open (`showcase.opened` / the `showcaseOpen` save key). */
  readonly open: boolean;
  readonly panelOpen: boolean;
  /** Best time per leg in ms, key `"<from>-<to>"`. */
  readonly bests: Readonly<Record<string, number>>;
  readonly points: number;
  /** Flare Beacon slots 0..11 that are placed. */
  readonly beaconsSet: readonly boolean[];
}

export const IDLE_SHOWCASE: ShowcaseState = {
  open: false,
  panelOpen: false,
  bests: {},
  points: 0,
  beaconsSet: [],
};

export function legKey(from: number, to: number): string {
  return `${from}-${to}`;
}

/** "m:ss.t" (minutes only from one minute on). */
export function formatTimeMs(ms: number): string {
  const tenths = Math.max(0, Math.floor(ms / 100));
  const minutes = Math.floor(tenths / 600);
  const seconds = Math.floor((tenths % 600) / 10);
  const t = tenths % 10;
  return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, "0")}.${t}` : `${seconds}.${t}`;
}

export interface MedalTimes {
  readonly gold: number;
  readonly silver: number;
  readonly bronze: number;
}

/** Medal cut-off times in seconds (par x `medalParMult`, lower is better). */
export function medalTimes(parTimeS: number, table: EndingTable = endingTable()): MedalTimes {
  const mult = table.showcase.beaconRun.medalParMult;
  return { gold: parTimeS * mult.gold, silver: parTimeS * mult.silver, bronze: parTimeS * mult.bronze };
}

/** The medal the run would earn if it finished now. */
export function paceMedal(elapsedS: number, times: MedalTimes): BeaconRunMedal {
  if (elapsedS <= times.gold) return "gold";
  if (elapsedS <= times.silver) return "silver";
  if (elapsedS <= times.bronze) return "bronze";
  return "none";
}

export function paceText(medal: BeaconRunMedal): string {
  return SS.medalPace[medal];
}

export function beaconLabel(index: number, placed: boolean): string {
  return formatString(placed ? SS.runBeacon : SS.runBeaconOff, { n: index + 1 });
}

/** The next placed beacon from `current` in `dir` (wraps; `current` when fewer than two are placed). */
export function stepBeacon(set: readonly boolean[], current: number, dir: 1 | -1): number {
  for (let i = 1; i <= BEACON_SLOTS; i++) {
    const candidate = (current + dir * i + BEACON_SLOTS * 2) % BEACON_SLOTS;
    if (set[candidate] === true) return candidate;
  }
  return current;
}

export function placedBeacons(set: readonly boolean[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < BEACON_SLOTS; i++) if (set[i] === true) out.push(i);
  return out;
}

export function cancelText(reason: BeaconRunCancelReason): string {
  return SS.cancelReasons[reason];
}

export function startedText(parTimeS: number): string {
  return formatString(SS.started, { time: formatTimeMs(parTimeS * 1000) });
}

// ---- Locker -------------------------------------------------------------------------------------------------------

export interface LockerProfile {
  readonly owned: readonly string[];
  readonly equipped: string | null;
  readonly tenureLevel: number;
  readonly commendations: number;
}

export const EMPTY_LOCKER_PROFILE: LockerProfile = { owned: [], equipped: null, tenureLevel: 0, commendations: 0 };

export type LockerRowState = "equipped" | "owned" | "buyable" | "earned";

export interface LockerRowView {
  readonly id: string;
  readonly name: string;
  readonly state: LockerRowState;
  readonly costComm: number;
  /** How an earned-only item is earned (or the Tenure level it is free at); null for plain rows. */
  readonly note: string | null;
  /** Why the action is refused (null = the action will be sent). Earned-only rows are always blocked. */
  readonly refusal: string | null;
  readonly earnedOnly: boolean;
}

const ACHIEVEMENT_NAMES: Readonly<Record<string, string>> = STRINGS.achievements.names;

function noteFor(item: LockerItemDef): string | null {
  const parts: string[] = [];
  if (item.earnedOnly === true) parts.push(SL.earnedBy[item.id as keyof typeof SL.earnedBy] ?? SL.earnedDefault);
  if (item.tenureFree !== undefined) parts.push(formatString(SL.tenureFree, { n: item.tenureFree }));
  if (item.unlockAchievementId !== undefined) {
    parts.push(
      formatString(SL.achievementUnlock, {
        name: ACHIEVEMENT_NAMES[item.unlockAchievementId] ?? displayName(item.unlockAchievementId),
      }),
    );
  }
  return parts.length === 0 ? null : parts.join(". ");
}

export function deriveLockerRows(items: readonly LockerItemDef[], profile: LockerProfile): LockerRowView[] {
  const owned = new Set(profile.owned);
  return items.map((item): LockerRowView => {
    const isOwned = owned.has(item.id) || item.defaultOwned === true;
    const earnedOnly = item.earnedOnly === true;
    let state: LockerRowState;
    let refusal: string | null = null;
    if (profile.equipped === item.id) state = "equipped";
    else if (isOwned) state = "owned";
    else if (earnedOnly) {
      state = "earned";
      refusal = SL.earnedBy[item.id as keyof typeof SL.earnedBy] ?? SL.earnedDefault;
    } else {
      state = "buyable";
      if (profile.commendations < item.costComm) refusal = SL.notEnough;
    }
    return {
      id: item.id,
      name: displayName(item.id),
      state,
      costComm: item.costComm,
      note: noteFor(item),
      refusal,
      earnedOnly,
    };
  });
}

export function lockerUnlockedNotice(itemId: string): string {
  return formatString(SL.unlockedNotice, { name: displayName(itemId) });
}

export function lockerEquippedNotice(itemId: string | null): string {
  return itemId === null ? SL.unequippedNotice : formatString(SL.equippedNotice, { name: displayName(itemId) });
}
