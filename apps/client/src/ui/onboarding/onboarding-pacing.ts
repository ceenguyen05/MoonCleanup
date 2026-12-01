// Data-driven pacing for first-run guidance (M3-W1-T02): how long a DOT bark is held (reading speed), when a stuck player is
// offered a longer hint, and the first-night staging. Pure functions and one tuning table; the components read these and
// own no magic numbers. Copy lives in `STRINGS.coach` (ui/strings.ts), never here.

/** Reading speed model for a subtitle: a base beat plus a per-character time, comfortable at about 18 characters a second. */
export const DOT_READ_BASE_MS = 1100;
export const DOT_READ_MS_PER_CHAR = 55;
/** With this many lines queued behind the current one, a line is held no longer than its own time (the queue moves on). */
export const DOT_BACKLOG_LINES = 2;

/** Time a subtitle of `chars` characters needs to read. */
export const readMs = (chars: number): number =>
  DOT_READ_BASE_MS + Math.max(0, Math.floor(chars)) * DOT_READ_MS_PER_CHAR;

/** Default time on one step without progress before the checklist offers its longer hint. */
export const STUCK_DEFAULT_MS = 45_000;

/** Per-step overrides (game-data step ids): steps that are quick to do are nudged sooner, walks and shopping later. */
export const STUCK_MS_BY_STEP: Readonly<Record<string, number>> = {
  "onboarding.first_stroke": 25_000,
  "onboarding.fill_cell": 60_000,
  "onboarding.pour_at_counter": 40_000,
  "onboarding.open_plot_card": 30_000,
  "onboarding.polish_apron_plot": 75_000,
  "onboarding.buy_crescent_squeegee": 60_000,
  "onboarding.buy_dust_cell": 60_000,
  "onboarding.find_near_parcel": 90_000,
};

export function stuckMsFor(labelId: string): number {
  return STUCK_MS_BY_STEP[labelId] ?? STUCK_DEFAULT_MS;
}

// ---- first night -----------------------------------------------------------------------------------------------------

/** Minutes before sundown at which the heads-up appears. */
export const DUSK_WARN_MINUTES = 2;
/** After night falls, DOT's own first-night line gets this long to land before the lamp reminder appears. */
export const NIGHT_LAMP_DELAY_MS = 7000;
export const NIGHT_TIP_HOLD_MS = 9000;
export const NIGHT_LAMP_ON_HOLD_MS = 3500;
export const FIRST_NIGHT_STORAGE_KEY = "mc.firstNightGuide";

export type NightTip = "dusk" | "lampOff" | "lampOn";

export interface NightFacts {
  readonly isDay: boolean;
  readonly minutesToTerminator: number;
  readonly lampLevel: number;
  readonly lampMode: string;
}

/** The tip the facts call for right now (before any delay or hold): `null` when none. */
export function nightTipFor(facts: NightFacts, lampWasOff: boolean): NightTip | null {
  if (facts.lampLevel <= 0) return null; // no lamp yet: nothing to switch on
  if (facts.isDay) {
    return facts.minutesToTerminator > 0 && facts.minutesToTerminator <= DUSK_WARN_MINUTES ? "dusk" : null;
  }
  if (facts.lampMode === "off") return "lampOff";
  return lampWasOff ? "lampOn" : null;
}
