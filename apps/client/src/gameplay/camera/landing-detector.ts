// Vehicle landing detector for the camera impact shake (M4-25). Presentation only: it watches the radial motion of the
// rendered driver point (moon-centred m) and reports a touchdown after real free fall (radial acceleration near -g for
// a short while), so slope changes and bumps at speed never count as landings. Allocation-free: scalars live in a typed
// array and the impact speed is read from `impactMps` after `step` returned true.

/** Surface gravity (m/s^2) used for the free-fall test. */
const MOON_G = 1.62;
/** Radial velocity / acceleration low-pass time constants (s): tick-stepped poses must not look like falls. */
const VR_TAU_S = 0.05;
const AR_TAU_S = 0.06;
/** Sustained free fall (s) before the vehicle counts as airborne. */
const AIR_CONFIRM_S = 0.12;
/** A hang longer than this (s) without a touchdown is dropped (teleport, respawn). */
const AIR_MAX_S = 10;
/** A jump of the point larger than this (m) in one frame resets the detector. */
const SNAP_M = 6;

const S_HAS = 0;
const S_LEN = 1;
const S_VR = 2;
const S_PVR = 3;
const S_AR = 4;
const S_FALL = 5;
const S_AIR = 6;
const S_MINVR = 7;
const S_COUNT = 8;

export class LandingDetector {
  /** Impact speed (m/s, downward speed at touchdown) of the last reported landing. */
  readonly impactMps = new Float64Array(1);
  private readonly s = new Float64Array(S_COUNT);

  reset(): void {
    this.s.fill(0);
  }

  /** One rendered frame of the driver point; true on the frame of a touchdown after air time. */
  step(p: Float64Array, t: { readonly dt: number }): boolean {
    const s = this.s;
    const dt = t.dt;
    const len = Math.sqrt(p[0]! * p[0]! + p[1]! * p[1]! + p[2]! * p[2]!);
    if (!(dt > 1e-4) || !(len > 0)) return false;
    if (s[S_HAS] === 0 || Math.abs(len - s[S_LEN]!) > SNAP_M) {
      s.fill(0);
      s[S_HAS] = 1;
      s[S_LEN] = len;
      return false;
    }
    const d = dt > 0.05 ? 0.05 : dt;
    const vr = (len - s[S_LEN]!) / dt;
    s[S_LEN] = len;
    s[S_VR] = s[S_VR]! + (vr - s[S_VR]!) * (1 - Math.exp(-d / VR_TAU_S));
    const ar = (s[S_VR]! - s[S_PVR]!) / d;
    s[S_PVR] = s[S_VR]!;
    s[S_AR] = s[S_AR]! + (ar - s[S_AR]!) * (1 - Math.exp(-d / AR_TAU_S));
    const falling = s[S_AR]! < -0.5 * MOON_G && s[S_AR]! > -1.8 * MOON_G;
    if (s[S_AIR] === 0) {
      s[S_FALL] = falling ? s[S_FALL]! + d : 0;
      if (s[S_FALL]! >= AIR_CONFIRM_S) {
        s[S_AIR] = 1;
        s[S_MINVR] = s[S_VR]!;
        s[S_FALL] = 0;
      }
      return false;
    }
    s[S_FALL] = s[S_FALL]! + d;
    if (vr < s[S_MINVR]!) s[S_MINVR] = vr;
    const minVr = s[S_MINVR]!;
    // Touchdown: the fall stops abruptly (raw radial speed back up by over half the peak fall speed).
    if (minVr < -0.2 && vr > minVr * 0.4) {
      s[S_AIR] = 0;
      s[S_FALL] = 0;
      s[S_AR] = 0;
      this.impactMps[0] = -minVr;
      return true;
    }
    if (s[S_FALL]! > AIR_MAX_S) {
      s[S_AIR] = 0;
      s[S_FALL] = 0;
    }
    return false;
  }
}
