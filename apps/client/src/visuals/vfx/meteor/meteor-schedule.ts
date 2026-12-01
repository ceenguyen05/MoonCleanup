// Micrometeor shower schedule (M4-21 presentation): pure, three-free, allocation-free. Turns the shower phase, the
// quality preset and reduced motion into how many sky streaks and decorative impacts to spawn this frame. Render-only:
// the sim's `hazard.impact` carries no position, so impacts are decorative and scattered near (never on) the player.

export type MeteorPhase = "idle" | "incoming" | "active";
export type MeteorPreset = "low" | "medium" | "high" | "ultra";

export interface MeteorRates {
  /** Sky streaks per second while impacts fall. */
  readonly streaksPerS: number;
  /** Sky streaks per second during the heads-up (a faint few). */
  readonly incomingPerS: number;
  /** Decorative ground impacts per second (each preceded by its own short streak). */
  readonly impactsPerS: number;
}

/** Per-preset rates: Low a handful, Medium modest, High/Ultra more (one instanced draw either way). */
export const METEOR_RATES: Readonly<Record<MeteorPreset, MeteorRates>> = {
  low: { streaksPerS: 3, incomingPerS: 0.4, impactsPerS: 0.6 },
  medium: { streaksPerS: 6, incomingPerS: 0.8, impactsPerS: 1 },
  high: { streaksPerS: 12, incomingPerS: 1.2, impactsPerS: 1.6 },
  ultra: { streaksPerS: 18, incomingPerS: 1.6, impactsPerS: 2.2 },
};

/** Reduced motion: fewer and shorter streaks, fewer impacts. */
export const METEOR_REDUCED_RATE = 0.4;
export const METEOR_REDUCED_LIFE = 0.6;
/** Safety: a missed `ended` / `started` event never leaves a shower running forever (s). */
export const METEOR_ACTIVE_TIMEOUT_S = 60;
export const METEOR_INCOMING_GRACE_S = 15;
/** Most spawns of one kind in a single frame (a long hitch never bursts the pool). */
const MAX_PER_FRAME = 4;

export interface MeteorSpawns {
  streaks: number;
  impacts: number;
}

export class MeteorSchedule {
  phase: MeteorPhase = "idle";
  preset: MeteorPreset = "medium";
  reducedMotion = false;
  private phaseAge = 0;
  private leadS = 0;
  private streakAcc = 0;
  private impactAcc = 0;
  private readonly out: MeteorSpawns = { streaks: 0, impacts: 0 };

  /** Sim `hazard.shower` phase change. */
  onPhase(phase: "incoming" | "started" | "ended", leadS = 0): void {
    this.phase = phase === "incoming" ? "incoming" : phase === "started" ? "active" : "idle";
    this.phaseAge = 0;
    this.leadS = Math.max(0, leadS);
    if (this.phase === "idle") {
      this.streakAcc = 0;
      this.impactAcc = 0;
    }
  }

  /** Streak life multiplier (reduced motion shortens them). */
  get lifeScale(): number {
    return this.reducedMotion ? METEOR_REDUCED_LIFE : 1;
  }

  /** Advances by `dt` and returns the spawn counts for this frame (the result object is reused). */
  step(dt: number): MeteorSpawns {
    const out = this.out;
    out.streaks = 0;
    out.impacts = 0;
    if (this.phase === "idle" || !(dt > 0)) return out;
    this.phaseAge += dt;
    const limit = this.phase === "active" ? METEOR_ACTIVE_TIMEOUT_S : this.leadS + METEOR_INCOMING_GRACE_S;
    if (this.phaseAge > limit) {
      this.onPhase("ended");
      return out;
    }
    const r = METEOR_RATES[this.preset];
    const k = this.reducedMotion ? METEOR_REDUCED_RATE : 1;
    if (this.phase === "incoming") {
      // A faint few that thicken toward the start.
      const ramp = this.leadS > 0 ? Math.min(1, 0.35 + (0.65 * this.phaseAge) / this.leadS) : 1;
      this.streakAcc += r.incomingPerS * k * ramp * dt;
    } else {
      this.streakAcc += r.streaksPerS * k * dt;
      this.impactAcc += r.impactsPerS * k * dt;
    }
    while (this.streakAcc >= 1 && out.streaks < MAX_PER_FRAME) {
      this.streakAcc -= 1;
      out.streaks++;
    }
    while (this.impactAcc >= 1 && out.impacts < MAX_PER_FRAME) {
      this.impactAcc -= 1;
      out.impacts++;
    }
    if (this.streakAcc > 1) this.streakAcc = 1;
    if (this.impactAcc > 1) this.impactAcc = 1;
    return out;
  }
}

/** Integer streak count a shower of `durationS` spawns on a preset (tests and budget notes). */
export function expectedStreaks(preset: MeteorPreset, durationS: number, reducedMotion = false): number {
  return Math.floor(METEOR_RATES[preset].streaksPerS * (reducedMotion ? METEOR_REDUCED_RATE : 1) * durationS);
}
