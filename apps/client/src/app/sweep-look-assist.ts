// Sweep look assist (client-side only, no sim state): a hand tool lands at most `reach` metres ahead of the feet (Desk
// Duster 1.2 m). In first person with the view near level that point is below the bottom edge of the screen, so a new
// player holds the sweep button, hears the stroke and sees no ground change. When the sweep button goes down in first
// person and the tool's contact point is off-screen, the view eases down until it shows, once per press. Any look input
// of the player's own (the pitch moves away from what the assist last wrote) ends the assist at once.

export interface SweepLookAssistOptions {
  /** First-person camera and on foot (not seated in a vehicle). */
  readonly onFoot: () => boolean;
  /** The primary tool button is held. */
  readonly toolDown: () => boolean;
  readonly getPitch: () => number;
  readonly setPitch: (pitchRad: number) => void;
  /** Reach of the equipped hand tool (m). */
  readonly reachM: () => number;
  /** Eye height above the feet (m). */
  readonly eyeHeightM: () => number;
  /** Vertical field of view of the camera (degrees). */
  readonly vfovDeg: () => number;
  /** Reduced motion: jump straight to the target instead of easing. */
  readonly reducedMotion?: () => boolean;
}

/** The contact point is kept this far (rad) inside the bottom edge of the view. */
export const ASSIST_MARGIN_RAD = 0.14;
/** Ease rate (1/s) toward the target pitch. */
export const ASSIST_RATE = 15;
/** Never tilt the view further down than this (rad). */
export const ASSIST_MIN_PITCH_RAD = -1.1;

/**
 * Pitch (rad, + up) at which a point `reachM` ahead on flat ground sits `ASSIST_MARGIN_RAD` inside the bottom edge of a
 * view with vertical field of view `vfovDeg`. Returns 0 when the point is visible at any non-positive pitch.
 */
export function sweepAssistPitch(reachM: number, eyeHeightM: number, vfovDeg: number): number {
  if (!(reachM > 0) || !(eyeHeightM > 0) || !(vfovDeg > 0)) return 0;
  const below = Math.atan2(eyeHeightM, reachM); // angle of the contact point under the horizon
  const half = (vfovDeg * Math.PI) / 360;
  const p = -(below - half + ASSIST_MARGIN_RAD);
  if (p >= 0) return 0;
  return p < ASSIST_MIN_PITCH_RAD ? ASSIST_MIN_PITCH_RAD : p;
}

export class SweepLookAssist {
  private wasDown = false;
  private active = false;
  private target = 0;
  private startPitch = 0;
  private elapsedS = 0;
  private written = Number.NaN;
  private lastMs = Number.NaN;

  constructor(private readonly o: SweepLookAssistOptions) {}

  /** Whether the assist is easing the view right now. */
  get easing(): boolean {
    return this.active;
  }

  pump(nowMs: number): void {
    const down = this.o.toolDown() && this.o.onFoot();
    const dtS = Number.isFinite(this.lastMs) ? Math.min(0.1, Math.max(0, (nowMs - this.lastMs) / 1000)) : 0;
    this.lastMs = nowMs;
    if (down && !this.wasDown) {
      const target = sweepAssistPitch(this.o.reachM(), this.o.eyeHeightM(), this.o.vfovDeg());
      this.active = target < 0 && this.o.getPitch() > target + 1e-3;
      this.target = target;
      this.startPitch = this.o.getPitch();
      this.elapsedS = 0;
      this.written = Number.NaN;
    }
    this.wasDown = down;
    if (!down) {
      this.active = false;
      return;
    }
    if (!this.active) return;
    const pitch = this.o.getPitch();
    // The player looked on their own: hand the view back.
    if (Number.isFinite(this.written) && Math.abs(pitch - this.written) > 1e-4) {
      this.active = false;
      return;
    }
    let next: number;
    if (this.o.reducedMotion?.() === true) next = this.target;
    else {
      // Start from zero angular speed so a cleaning press glides into the work pose.
      this.elapsedS += dtS;
      const t = ASSIST_RATE * this.elapsedS;
      next = this.target + (this.startPitch - this.target) * (1 + t) * Math.exp(-t);
    }
    if (next - this.target < 0.005) next = this.target;
    this.o.setPitch(next);
    this.written = next;
    if (next === this.target) this.active = false;
  }
}
