// Camera rig and tool aim (M1-W3-T05), three-free math in moon-centred metres.
//
// - Follows the avatar pose with frame-rate independent exponential smoothing (absorbs the 20 Hz authoritative steps
//   under variable frame time); snaps on teleports. Look (yaw / pitch) is the LIVE input angle, so mouse look reaches
//   the screen on the next rendered frame (E13 first visual) without waiting for a sim tick.
// - Heading frame: the same north/east basis as the sim (`headingBasis`, yaw 0 = frame north, + toward east), so the
//   camera's forward is exactly the direction the sim moves on `moveY`.
// - First person (default, the reference's work feel) or a third-person chase view (placeholder avatar visible).
// - Tool aim: the look ray meets the local tangent plane at the feet; the distance, clamped to the equipped tool's
//   reach, is the input `toolParam` (0..255 = 0..reach) and the aim point drives the placeholder tool-head marker.
// - Render mapping is a port: the app chooses a floating-origin tangent frame (y up) or a scene's own plot frame.

import { AvatarState, headingBasis, type SimGround } from "@moon-cleanup/sim";
import { INPUT_TOOL_PARAM_MAX } from "@moon-cleanup/shared";
import { ShellCameraClamp } from "./shell-clamp";

/** Live look angles (InputState satisfies it). */
export interface LookAngles {
  readonly yawRad: number;
  readonly pitchRad: number;
}

export const CAMERA_MODES = ["first", "third"] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];

export interface CameraRigSettings {
  /** Eye height above the feet (m). */
  eyeHeightM: number;
  /** Follow rate (1/s); 1 - exp(-rate dt) of the remaining gap is closed per frame. */
  followRate: number;
  /** Vertical follow rate (1/s): softer, so low-g landings ease instead of jolting. */
  verticalRate: number;
  /** A jump larger than this (m) snaps (teleport, respawn, restore). */
  snapDistanceM: number;
  /** Third-person distance behind and height above the eye (m). */
  chaseDistanceM: number;
  chaseHeightM: number;
  /** Reduced motion: no eased vertical lag, bob, landing dip or kick (the camera sits exactly at the eye). */
  reducedMotion: boolean;
  /** First/third person transition spring (rad/s, critically damped); the chase offset glides instead of cutting. */
  chaseRate: number;
  /** Landing dip of the eye: depth per impact m/s, cap (m), and the impact below which there is none (m/s). */
  landDipPerMps: number;
  landDipMaxM: number;
  landDipMinMps: number;
  /** Stride bob of the eye at lope speed: vertical and sideways amplitude (m); 0 turns it off. */
  bobHeightM: number;
  bobSwayM: number;
  /** Third person: the camera stays at least this far (m) above the terrain under it. */
  groundClearanceM: number;
  /**
   * View lean (M4-25): a small roll into turns (per rad/s of live yaw rate) and strafes (per m/s^2 of sideways
   * acceleration), eased at `leanRate` (1/s) and capped at `leanMaxRad`. Roll only: the view axis, crosshair and aim
   * stay exactly on the live look, so the ease adds no input lag. 0 turns a term off.
   */
  leanPerYawRate: number;
  leanPerLatAccel: number;
  leanMaxRad: number;
  leanRate: number;
  /**
   * Impact shake (M4-25): a short decaying wobble, mostly roll (does not move the aim) with a little pitch. Peak roll /
   * pitch at full strength (rad); `shakeScale` scales both (0 = off). Hard on-foot landings shake from
   * `shakeLandMinMps` (none below) to full strength at `shakeLandFullMps`.
   */
  shakeRollRad: number;
  shakePitchRad: number;
  shakeScale: number;
  shakeLandMinMps: number;
  shakeLandFullMps: number;
}

export const DEFAULT_CAMERA_RIG: Readonly<CameraRigSettings> = {
  eyeHeightM: 1.55,
  followRate: 36,
  verticalRate: 14,
  snapDistanceM: 6,
  chaseDistanceM: 4.2,
  chaseHeightM: 0.44,
  reducedMotion: false,
  chaseRate: 14,
  landDipPerMps: 0.02,
  landDipMaxM: 0.14,
  landDipMinMps: 1.5,
  bobHeightM: 0.009,
  bobSwayM: 0.004,
  groundClearanceM: 0.3,
  leanPerYawRate: 0.0011,
  leanPerLatAccel: 0.0008,
  leanMaxRad: 0.006,
  leanRate: 7,
  shakeRollRad: 0.011,
  shakePitchRad: 0.0035,
  shakeScale: 0.45,
  shakeLandMinMps: 2.4,
  shakeLandFullMps: 5,
};

/** Speed (m/s) of the full-amplitude bob (the lope node of the locomotion blend). */
const BOB_FULL_SPEED_MPS = 5;
/** Camera kick spring (critically damped, rad/s) and the stability cap on its integration step (s). */
const KICK_OMEGA = 26;
const KICK_MAX_STEP_S = 1 / 40;
/** Largest kick (rad) either axis accepts, so a burst of events cannot throw the view. */
const KICK_MAX_RAD = 0.06;

/** Default reach of a hand tool (m) until the equipped tool's reach is supplied. */
export const DEFAULT_TOOL_REACH_M = 2.2;
/** Pitch at or above this (rad, i.e. looking nearly level or up) aims at full reach. */
const LEVEL_PITCH_RAD = -0.02;
const TWO_PI = Math.PI * 2;
const FX_HSPEED = 0;
const FX_BOBPHASE = 1;
const FX_BOBAMP = 2;
const FX_PREVLEN = 3;
const FX_CAMLIFT = 4;
/** Ease-out rate (1/s) of the terrain lift once the ground under the chase camera falls away again. */
const LIFT_DECAY_RATE = 9;
/** The avatar is shown once the chase blend passes this (the camera has left the head) and hidden again below it. */
const CHASE_SHOW = 0.1;
/** A wall pushed the chase eye this close to the head (m): the avatar is hidden (it would fill the view), shown again past the second. */
const PULLED_HIDE_M = 0.55;
const PULLED_SHOW_M = 0.75;
/** Landing dip: ease-out to depth, then a damped spring (rad/s, damping ratio). */
const DIP_REACH_S = 0.07;
const DIP_OMEGA = 2 * Math.PI * 2.1;
const DIP_ZETA = 0.5;
const DIP_DAMPED = Math.sqrt(1 - DIP_ZETA * DIP_ZETA);
const FX_LEAN = 5;
const FX_PREVYAW = 6;
const FX_LATV = 7;
const FX_LATA = 8;
const FX_SHAKEAMP = 9;
const FX_SHAKET = 10;
const FX_SHAKEROLL = 11;
const FX_SHAKEPITCH = 12;
const FX_YAWD = 13;
const FX_LATVRAW = 14;
const FX_LEANT = 15;
const FX_COUNT = 16;
/** Impact shake: decay time constant (s), wobble frequencies (Hz) and the time after which it is dropped (s). */
const SHAKE_TAU_S = 0.11;
const SHAKE_ROLL_HZ = 13;
const SHAKE_PITCH_HZ = 17.5;
const SHAKE_END_S = 0.6;

/** Tool aim distance (m) on flat ground for an eye `eyeHeightM` above the feet, clamped to `reachM`. */
export function aimDistanceM(pitchRad: number, eyeHeightM: number, reachM: number): number {
  if (pitchRad >= LEVEL_PITCH_RAD) return reachM;
  const d = eyeHeightM / Math.tan(-pitchRad);
  return d > reachM ? reachM : d < 0 ? 0 : d;
}

/** Aim distance -> input `toolParam` code (0..255 = 0..reach). */
export function toolParamFor(distanceM: number, reachM: number): number {
  if (reachM <= 0) return 0;
  const c = Math.round((distanceM / reachM) * INPUT_TOOL_PARAM_MAX);
  return c < 0 ? 0 : c > INPUT_TOOL_PARAM_MAX ? INPUT_TOOL_PARAM_MAX : c;
}

export class CameraRig {
  readonly settings: CameraRigSettings = { ...DEFAULT_CAMERA_RIG };
  /** The avatar is on the ground (set by the gameplay module before `update`); drives the landing dip and the bob. */
  airborne = false;
  /** Chase offset blend 0 (first person) .. 1 (third person); eased, so the toggle glides. */
  chase = 0;
  toolReachM = DEFAULT_TOOL_REACH_M;
  /** Outputs (moon-centred metres / unit vectors), valid after `update` returned true. */
  readonly eye = new Float64Array(3);
  readonly forward = new Float64Array(3);
  readonly up = new Float64Array(3);
  /** Smoothed feet position and the tool aim point on the tangent plane. */
  readonly feet = new Float64Array(3);
  readonly aim = new Float64Array(3);
  /** Horizontal (tangent) look direction. */
  readonly heading = new Float64Array(3);
  /** Final camera axes for presentation (`applyView`): forward with the shake pitch, up with lean and shake roll. */
  readonly viewForward = new Float64Array(3);
  readonly viewUp = new Float64Array(3);
  /** Driving: the vehicle camera owns the view, so the turn / strafe lean eases out (impact shake still applies). */
  driving = false;
  aimDistanceM = 0;
  toolParam = 0;
  private has = false;
  private readonly frame = new AvatarState();
  private readonly basis = new Float64Array(9);
  private modeWanted: CameraMode = "first";
  private modeShown: CameraMode = "first";
  // Landing dip, stride bob and kick state (presentation only; none of it reaches feet, aim or the sim).
  /** Per-frame scalars (typed array: a double field written every frame can box). */
  private readonly fx = new Float64Array(FX_COUNT);
  private peakDown = 0;
  private wasAirborne = false;
  private dipT = 1e9;
  private dipDepth = 0;
  private kickPitch = 0;
  private kickPitchV = 0;
  private kickYaw = 0;
  private kickYawV = 0;
  private chaseV = 0;
  private ground: SimGround | null = null;
  private moonRadiusM = 0;
  /** Home base: the chase eye stays out of its walls and roofs. */
  private readonly clamp = new ShellCameraClamp();
  private readonly head = new Float64Array(3);
  private pulled = false;

  /**
   * Terrain for the third-person camera: it is lifted off the ground it would otherwise sink into, and kept out of the
   * walls and roofs of the base standing on it. `ground` is the sim's
   * own height function (H above the reference sphere at a unit direction); null (or radius 0) turns the check off.
   */
  setGround(ground: SimGround | null, moonRadiusM: number): void {
    this.ground = ground;
    this.moonRadiusM = moonRadiusM;
    this.clamp.shell = ground?.obstacles?.shell ?? null;
  }

  /**
   * Requested view. Setting it starts a glide of the chase offset; reading it returns the view the camera has
   * effectively reached (first person until the camera has left the head, back to first once it is inside it), so the
   * local avatar is shown exactly while the camera can see it.
   */
  get mode(): CameraMode {
    return this.pulled ? "first" : this.modeShown;
  }

  set mode(m: CameraMode) {
    this.modeWanted = m;
    if (!this.has) this.modeShown = m;
  }

  /** The view last requested (what a toggle flips). */
  get modeRequested(): CameraMode {
    return this.modeWanted;
  }

  toggleMode(): void {
    this.mode = this.modeWanted === "first" ? "third" : "first";
  }

  /**
   * Adds a short view kick (tool recoil, hop thrust): `pitchRad` + up, `yawRad` + right, as a velocity impulse that a
   * critically damped spring returns to rest (peak about the given angle). Ignored under reduced motion.
   */
  kick(pitchRad: number, yawRad: number): void {
    if (this.settings.reducedMotion) return;
    const p = pitchRad > KICK_MAX_RAD ? KICK_MAX_RAD : pitchRad < -KICK_MAX_RAD ? -KICK_MAX_RAD : pitchRad;
    const y = yawRad > KICK_MAX_RAD ? KICK_MAX_RAD : yawRad < -KICK_MAX_RAD ? -KICK_MAX_RAD : yawRad;
    this.kickPitchV += p * KICK_OMEGA * Math.E;
    this.kickYawV += y * KICK_OMEGA * Math.E;
  }

  /**
   * Impact shake of `strength01` (0..1, clamped; a stronger shake replaces a weaker one in flight, a weaker one is
   * ignored). Ignored under reduced motion or `shakeScale` 0. Hard on-foot landings call it from `update`; the app
   * calls it for vehicle landings.
   */
  shake(strength01: number): void {
    const s = this.settings;
    if (s.reducedMotion || !(s.shakeScale > 0) || !(strength01 > 0)) return;
    const k = strength01 > 1 ? 1 : strength01;
    const fx = this.fx;
    const t = fx[FX_SHAKET]!;
    const live = t < SHAKE_END_S ? fx[FX_SHAKEAMP]! * Math.exp(-t / SHAKE_TAU_S) : 0;
    if (k <= live) return;
    fx[FX_SHAKEAMP] = k;
    fx[FX_SHAKET] = 0;
  }

  /**
   * Final camera axes: `src` forward (the rig's, or the drive mix) gets the shake pitch, the radial up gets the lean
   * and shake roll about that axis. Writes `viewForward` / `viewUp`. Allocation-free.
   */
  applyView(src: Float64Array): void {
    const fx = this.fx;
    const up = this.up;
    const vf = this.viewForward;
    const vu = this.viewUp;
    let fx0 = src[0]!;
    let fy0 = src[1]!;
    let fz0 = src[2]!;
    const pitch = fx[FX_SHAKEPITCH]!;
    // Right = forward x up (normalised); pitch rotates forward toward the view-plane up about it.
    let rx = fy0 * up[2]! - fz0 * up[1]!;
    let ry = fz0 * up[0]! - fx0 * up[2]!;
    let rz = fx0 * up[1]! - fy0 * up[0]!;
    const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (pitch !== 0 && rl > 1e-6) {
      rx /= rl;
      ry /= rl;
      rz /= rl;
      const ux = ry * fz0 - rz * fy0;
      const uy = rz * fx0 - rx * fz0;
      const uz = rx * fy0 - ry * fx0;
      const c = Math.cos(pitch);
      const sn = Math.sin(pitch);
      fx0 = fx0 * c + ux * sn;
      fy0 = fy0 * c + uy * sn;
      fz0 = fz0 * c + uz * sn;
    }
    vf[0] = fx0;
    vf[1] = fy0;
    vf[2] = fz0;
    const roll = fx[FX_LEAN]! + fx[FX_SHAKEROLL]!;
    if (roll === 0) {
      vu[0] = up[0]!;
      vu[1] = up[1]!;
      vu[2] = up[2]!;
      return;
    }
    // Rodrigues: rotate the radial up about the view axis by `roll` (+ = toward the right, i.e. banking into a right turn).
    const vx = up[0]!;
    const vy = up[1]!;
    const vz = up[2]!;
    const c = Math.cos(roll);
    const sn = Math.sin(roll);
    const kd = (fx0 * vx + fy0 * vy + fz0 * vz) * (1 - c);
    vu[0] = vx * c + (fy0 * vz - fz0 * vy) * sn + fx0 * kd;
    vu[1] = vy * c + (fz0 * vx - fx0 * vz) * sn + fy0 * kd;
    vu[2] = vz * c + (fx0 * vy - fy0 * vx) * sn + fz0 * kd;
  }

  /** Current view roll (lean + shake, rad). */
  viewRoll(): number {
    return this.fx[FX_LEAN]! + this.fx[FX_SHAKEROLL]!;
  }

  /** Current shake pitch (rad). */
  viewShakePitch(): number {
    return this.fx[FX_SHAKEPITCH]!;
  }

  /** Forget the smoothed pose (next update snaps). */
  reset(): void {
    this.has = false;
    this.wasAirborne = false;
    this.peakDown = 0;
    this.dipT = 1e9;
    this.fx[FX_HSPEED] = 0;
    this.fx[FX_BOBAMP] = 0;
    this.fx[FX_CAMLIFT] = 0;
    this.clamp.reset();
    this.pulled = false;
    this.kickPitch = this.kickPitchV = this.kickYaw = this.kickYawV = 0;
    this.fx[FX_LEAN] = this.fx[FX_LATV] = this.fx[FX_LATA] = 0;
    this.fx[FX_SHAKEAMP] = this.fx[FX_SHAKEROLL] = this.fx[FX_SHAKEPITCH] = 0;
    this.fx[FX_SHAKET] = 1e9;
  }

  /**
   * One rendered frame: `target` is the avatar's feet (moon-centred m), `look` the live look angles. Objects, not
   * doubles, cross this call (a double argument to a non-inlined call is boxed: measured 32 B per frame).
   */
  update(target: Float64Array, look: LookAngles, t: { readonly dt: number }): void {
    const s = this.settings;
    const yawRad = look.yawRad;
    const pitchRad = look.pitchRad;
    const dtS = t.dt;
    const reduced = s.reducedMotion;
    const f = this.feet;
    const tx = target[0]!;
    const ty = target[1]!;
    const tz = target[2]!;
    const ox = f[0]!;
    const oy = f[1]!;
    const oz = f[2]!;
    let fresh = false;
    const dx = tx - f[0]!;
    const dy = ty - f[1]!;
    const dz = tz - f[2]!;
    if (!this.has || dx * dx + dy * dy + dz * dz > s.snapDistanceM * s.snapDistanceM) {
      f[0] = tx;
      f[1] = ty;
      f[2] = tz;
      this.has = true;
      fresh = true;
      this.chaseV = 0;
      this.chase = this.modeWanted === "third" ? 1 : 0;
      this.modeShown = this.modeWanted;
      this.fx[FX_PREVLEN] = Math.sqrt(tx * tx + ty * ty + tz * tz);
      this.peakDown = 0;
      this.wasAirborne = this.airborne;
      this.dipT = 1e9;
      this.fx[FX_HSPEED] = 0;
      this.fx[FX_CAMLIFT] = 0;
      this.clamp.reset();
      this.fx[FX_PREVYAW] = yawRad;
      this.fx[FX_LATV] = this.fx[FX_LATA] = 0;
    } else {
      // Split the gap into radial (vertical) and tangent parts so height eases slower than travel.
      const len = Math.sqrt(tx * tx + ty * ty + tz * tz);
      const ux = tx / len;
      const uy = ty / len;
      const uz = tz / len;
      const vertical = dx * ux + dy * uy + dz * uz;
      const kh = 1 - Math.exp(-s.followRate * dtS);
      const kv = s.reducedMotion ? kh : 1 - Math.exp(-s.verticalRate * dtS);
      const hx = dx - vertical * ux;
      const hy = dy - vertical * uy;
      const hz = dz - vertical * uz;
      f[0] = f[0]! + hx * kh + vertical * ux * kv;
      f[1] = f[1]! + hy * kh + vertical * uy * kv;
      f[2] = f[2]! + hz * kh + vertical * uz * kv;
    }

    // Presentation-only feel (landing dip, stride bob, kick, view glide). Nothing here reaches feet, aim or the sim.
    const live = dtS > 1e-4 && !fresh;
    const gdt = dtS > KICK_MAX_STEP_S ? KICK_MAX_STEP_S : dtS;
    const flen = Math.sqrt(f[0]! * f[0]! + f[1]! * f[1]! + f[2]! * f[2]!);
    // Radial speed of the raw target (m/s, + up): the impact speed of a landing is the fall's peak.
    const tlen = Math.sqrt(tx * tx + ty * ty + tz * tz);
    const vRad = live ? (tlen - this.fx[FX_PREVLEN]!) / dtS : 0;
    this.fx[FX_PREVLEN] = tlen;
    if (this.airborne) {
      if (!this.wasAirborne) this.peakDown = 0;
      if (-vRad > this.peakDown) this.peakDown = -vRad;
    } else if (this.wasAirborne) {
      const imp = this.peakDown;
      this.peakDown = 0;
      if (imp >= s.landDipMinMps && !reduced) {
        const d = imp * s.landDipPerMps;
        this.dipDepth = d > s.landDipMaxM ? s.landDipMaxM : d;
        this.dipT = 0;
      }
      if (imp >= s.shakeLandMinMps && !reduced) {
        const span = s.shakeLandFullMps - s.shakeLandMinMps;
        this.shake(span > 0 ? 0.35 + (0.65 * (imp - s.shakeLandMinMps)) / span : 1);
      }
    }
    this.wasAirborne = this.airborne;
    let dip = 0;
    if (this.dipT < 5) {
      this.dipT += dtS;
      const tt = this.dipT;
      let x: number;
      if (tt < DIP_REACH_S) {
        const u = 1 - tt / DIP_REACH_S;
        x = 1 - u * u;
      } else {
        const ts = tt - DIP_REACH_S;
        const wd = DIP_OMEGA * DIP_DAMPED;
        const env = Math.exp(-DIP_ZETA * DIP_OMEGA * ts);
        x = env * (Math.cos(wd * ts) + ((DIP_ZETA * DIP_OMEGA) / wd) * Math.sin(wd * ts));
        if (env < 0.01) {
          this.dipT = 1e9;
          x = 0;
        }
      }
      dip = this.dipDepth * x;
    }
    // Horizontal speed of the smoothed feet (tangent part of their motion), low-passed.
    let hs = 0;
    if (live) {
      const mx = f[0]! - ox;
      const my = f[1]! - oy;
      const mz = f[2]! - oz;
      const rad = flen > 0 ? (mx * f[0]! + my * f[1]! + mz * f[2]!) / flen : 0;
      const t2 = mx * mx + my * my + mz * mz - rad * rad;
      hs = t2 > 0 ? Math.sqrt(t2) / dtS : 0;
    }
    this.fx[FX_HSPEED] = this.fx[FX_HSPEED]! + (hs - this.fx[FX_HSPEED]!) * (1 - Math.exp(-12 * dtS));
    const hSpeed = this.fx[FX_HSPEED];
    const bobOn = !reduced && !this.airborne && hSpeed > 0.4 && s.bobHeightM > 0;
    const bobTarget = bobOn ? (hSpeed >= BOB_FULL_SPEED_MPS ? 1 : hSpeed / BOB_FULL_SPEED_MPS) : 0;
    this.fx[FX_BOBAMP] = this.fx[FX_BOBAMP]! + (bobTarget - this.fx[FX_BOBAMP]!) * (1 - Math.exp(-8 * dtS));
    if (bobTarget === 0 && this.fx[FX_BOBAMP] < 1e-3) this.fx[FX_BOBAMP] = 0;
    let bobHz = 1.3 - 0.095 * hSpeed;
    if (bobHz < 0.6) bobHz = 0.6;
    this.fx[FX_BOBPHASE] = this.fx[FX_BOBPHASE]! + TWO_PI * bobHz * dtS;
    if (this.fx[FX_BOBPHASE] > 1e4)
      this.fx[FX_BOBPHASE] = this.fx[FX_BOBPHASE]! - 1e4 * Math.floor(this.fx[FX_BOBPHASE] / 1e4);
    // Kick: critically damped spring on the pitch and yaw offsets of the view direction.
    if (reduced) {
      this.kickPitch = this.kickPitchV = this.kickYaw = this.kickYawV = 0;
    } else if (this.kickPitch !== 0 || this.kickPitchV !== 0 || this.kickYaw !== 0 || this.kickYawV !== 0) {
      const w2 = KICK_OMEGA * KICK_OMEGA;
      const c2 = 2 * KICK_OMEGA;
      this.kickPitchV += (-w2 * this.kickPitch - c2 * this.kickPitchV) * gdt;
      this.kickPitch += this.kickPitchV * gdt;
      this.kickYawV += (-w2 * this.kickYaw - c2 * this.kickYawV) * gdt;
      this.kickYaw += this.kickYawV * gdt;
      if (
        Math.abs(this.kickPitch) < 1e-5 &&
        Math.abs(this.kickPitchV) < 1e-4 &&
        Math.abs(this.kickYaw) < 1e-5 &&
        Math.abs(this.kickYawV) < 1e-4
      ) {
        this.kickPitch = this.kickPitchV = this.kickYaw = this.kickYawV = 0;
      }
    }
    // View glide: critically damped spring of the chase blend toward 0 (first) / 1 (third).
    const chaseTarget = this.modeWanted === "third" ? 1 : 0;
    if (reduced) {
      this.chase = chaseTarget;
      this.chaseV = 0;
    } else if (this.chase !== chaseTarget || this.chaseV !== 0) {
      const w = s.chaseRate;
      this.chaseV += (w * w * (chaseTarget - this.chase) - 2 * w * this.chaseV) * gdt;
      let c = this.chase + this.chaseV * gdt;
      if (c < 0) c = 0;
      else if (c > 1) c = 1;
      this.chase = c;
      if (Math.abs(chaseTarget - c) < 0.002 && Math.abs(this.chaseV) < 0.02) {
        this.chase = chaseTarget;
        this.chaseV = 0;
        if (chaseTarget === 0) this.fx[FX_CAMLIFT] = 0; // back in the head: forget the terrain lift
      }
    }
    // View lean and impact shake (roll about the view axis, a little shake pitch); presented by `applyView` only.
    // Inputs go through typed slots (doubles crossing a call box); the step lives in its own method.
    const fxa = this.fx;
    fxa[FX_YAWD] = live ? yawRad - fxa[FX_PREVYAW]! : 0;
    fxa[FX_PREVYAW] = yawRad;
    if (live && !this.driving && !reduced) {
      const hb = this.basis;
      const syw = Math.sin(yawRad);
      const cyw = Math.cos(yawRad);
      // Right of the heading (east cos - north sin) from last frame's basis: ample for a lean.
      const rgx = hb[6]! * cyw - hb[3]! * syw;
      const rgy = hb[7]! * cyw - hb[4]! * syw;
      const rgz = hb[8]! * cyw - hb[5]! * syw;
      fxa[FX_LATVRAW] = ((f[0]! - ox) * rgx + (f[1]! - oy) * rgy + (f[2]! - oz) * rgz) / dtS;
    }
    this.stepViewFx(t, live, reduced);
    const chase = this.chase;
    if (this.modeWanted === "third") {
      if (chase > CHASE_SHOW) this.modeShown = "third";
    } else if (chase < CHASE_SHOW) this.modeShown = "first";
    const near = 1 - chase;

    // Heading basis of the sim at the smoothed feet: n, north, east.
    const a = this.frame;
    a.px = f[0]!;
    a.py = f[1]!;
    a.pz = f[2]!;
    const b = this.basis;
    headingBasis(a, b);
    const nx = b[0]!;
    const ny = b[1]!;
    const nz = b[2]!;
    const cy = Math.cos(yawRad);
    const sy = Math.sin(yawRad);
    const hx = b[3]! * cy + b[6]! * sy;
    const hy = b[4]! * cy + b[7]! * sy;
    const hz = b[5]! * cy + b[8]! * sy;
    const h = this.heading;
    h[0] = hx;
    h[1] = hy;
    h[2] = hz;
    const cp = Math.cos(pitchRad);
    const sp = Math.sin(pitchRad);
    const fw = this.forward;
    const bx = hx * cp + nx * sp;
    const by = hy * cp + ny * sp;
    const bz = hz * cp + nz * sp;
    const kp = this.kickPitch * near;
    const ky = this.kickYaw * near;
    if (kp === 0 && ky === 0) {
      fw[0] = bx;
      fw[1] = by;
      fw[2] = bz;
    } else {
      // Kicked view direction (the heading and the tool aim keep the real look).
      const yk = yawRad + ky;
      const cyk = Math.cos(yk);
      const syk = Math.sin(yk);
      const hkx = b[3]! * cyk + b[6]! * syk;
      const hky = b[4]! * cyk + b[7]! * syk;
      const hkz = b[5]! * cyk + b[8]! * syk;
      const pk = pitchRad + kp;
      const cpk = Math.cos(pk);
      const spk = Math.sin(pk);
      fw[0] = hkx * cpk + nx * spk;
      fw[1] = hky * cpk + ny * spk;
      fw[2] = hkz * cpk + nz * spk;
    }
    const up = this.up;
    up[0] = nx;
    up[1] = ny;
    up[2] = nz;

    // Eye: feet + eye height, minus the landing dip, plus the stride bob (first person); the chase offset glides in.
    const eh = s.eyeHeightM;
    const bobAmp = this.fx[FX_BOBAMP] * near;
    const upM = eh - dip * near - Math.cos(2 * this.fx[FX_BOBPHASE]) * s.bobHeightM * bobAmp;
    const sway = -Math.cos(this.fx[FX_BOBPHASE]) * s.bobSwayM * bobAmp;
    const rx = b[6]! * cy - b[3]! * sy;
    const ry = b[7]! * cy - b[4]! * sy;
    const rz = b[8]! * cy - b[5]! * sy;
    const e = this.eye;
    e[0] = f[0]! + nx * upM + rx * sway;
    e[1] = f[1]! + ny * upM + ry * sway;
    e[2] = f[2]! + nz * upM + rz * sway;
    if (chase <= 0) this.pulled = false;
    else {
      const back = s.chaseDistanceM * chase;
      const lift = s.chaseHeightM * chase;
      e[0] = e[0]! - bx * back + nx * lift;
      e[1] = e[1]! - by * back + ny * lift;
      e[2] = e[2]! - bz * back + nz * lift;
      // Terrain: keep the chase eye above the ground under it (radial lift: instant when it would clip, eased out when the
      // ground falls away). Inline on purpose: no double crosses a call of ours (the ground call itself aside).
      const g = this.ground;
      let liftUp = this.fx[FX_CAMLIFT]!;
      if (g !== null && this.moonRadiusM > 0 && chase > 0.02) {
        const ex = e[0]!;
        const ey = e[1]!;
        const ez = e[2]!;
        const elen = Math.sqrt(ex * ex + ey * ey + ez * ez);
        if (elen > 1e-6) {
          const need = this.moonRadiusM + g.heightAtXYZ(ex / elen, ey / elen, ez / elen) + s.groundClearanceM - elen;
          liftUp =
            need > liftUp ? need : liftUp + ((need > 0 ? need : 0) - liftUp) * (1 - Math.exp(-LIFT_DECAY_RATE * dtS));
          if (liftUp < 1e-4) liftUp = 0;
        }
      } else liftUp = 0;
      this.fx[FX_CAMLIFT] = liftUp;
      if (liftUp > 0) {
        e[0] = e[0]! + nx * liftUp;
        e[1] = e[1]! + ny * liftUp;
        e[2] = e[2]! + nz * liftUp;
      }
      // Home base: pulled in before a wall or roof (from the head, which the sim keeps clear of both);
      // last, so the terrain lift cannot raise it into one.
      if (this.clamp.shell !== null) {
        const hd = this.head;
        hd[0] = f[0]! + nx * eh;
        hd[1] = f[1]! + ny * eh;
        hd[2] = f[2]! + nz * eh;
        this.clamp.apply(hd, e, t, reduced);
        const st = this.clamp.state;
        if (st[0]! <= 0) this.pulled = false;
        else if (st[1]! < PULLED_HIDE_M) this.pulled = true;
        else if (st[1]! > PULLED_SHOW_M) this.pulled = false;
      }
    }

    const dist = aimDistanceM(pitchRad, eh, this.toolReachM);
    this.aimDistanceM = dist;
    this.toolParam = toolParamFor(dist, this.toolReachM);
    const m = this.aim;
    m[0] = f[0]! + hx * dist;
    m[1] = f[1]! + hy * dist;
    m[2] = f[2]! + hz * dist;
  }

  /** Lean and shake step (see `update`); reads `FX_YAWD` / `FX_LATVRAW` written by it. */
  private stepViewFx(t: { readonly dt: number }, live: boolean, reduced: boolean): void {
    const s = this.settings;
    const fxa = this.fx;
    const dtS = t.dt;
    if (reduced) {
      fxa[FX_LEAN] = fxa[FX_SHAKEROLL] = fxa[FX_SHAKEPITCH] = fxa[FX_SHAKEAMP] = 0;
      fxa[FX_SHAKET] = 1e9;
      return;
    }
    fxa[FX_LEANT] = 0;
    if (live && !this.driving && dtS > 0) {
      let yawD = fxa[FX_YAWD]!;
      // Live yaw rate (wrapped) and the low-passed sideways acceleration of the smoothed feet.
      if (yawD > Math.PI) yawD -= TWO_PI;
      else if (yawD < -Math.PI) yawD += TWO_PI;
      const latV = fxa[FX_LATVRAW]!;
      const latA = (latV - fxa[FX_LATV]!) / dtS;
      fxa[FX_LATV] = latV;
      fxa[FX_LATA] = fxa[FX_LATA]! + (latA - fxa[FX_LATA]!) * (1 - Math.exp(-10 * dtS));
      const lm = s.leanMaxRad;
      const want = (yawD / dtS) * s.leanPerYawRate + fxa[FX_LATA]! * s.leanPerLatAccel;
      fxa[FX_LEANT] = Math.max(-lm, Math.min(lm, want));
    }
    if (dtS > 0) fxa[FX_LEAN] = fxa[FX_LEAN]! + (fxa[FX_LEANT]! - fxa[FX_LEAN]!) * (1 - Math.exp(-s.leanRate * dtS));
    if (Math.abs(fxa[FX_LEAN]!) < 1e-6) fxa[FX_LEAN] = 0;
    const st = fxa[FX_SHAKET]!;
    if (st < SHAKE_END_S && s.shakeScale > 0) {
      const nt = st + dtS;
      fxa[FX_SHAKET] = nt;
      const amp = fxa[FX_SHAKEAMP]! * s.shakeScale * Math.exp(-nt / SHAKE_TAU_S);
      fxa[FX_SHAKEROLL] = amp * s.shakeRollRad * Math.sin(TWO_PI * SHAKE_ROLL_HZ * nt);
      fxa[FX_SHAKEPITCH] = -amp * s.shakePitchRad * Math.sin(TWO_PI * SHAKE_PITCH_HZ * nt + 0.7);
    } else {
      fxa[FX_SHAKEROLL] = fxa[FX_SHAKEPITCH] = fxa[FX_SHAKEAMP] = 0;
      fxa[FX_SHAKET] = 1e9;
    }
  }
}

/** Moon-centred metres -> render space (y up). Implementations must not allocate. */
export interface RenderMapper {
  /** Point `src[so..so+2]`: writes render x, y, z into `out[o..o+2]`. */
  point(src: Float64Array, so: number, out: Float64Array, o: number): void;
  /** Direction (no translation). */
  direction(src: Float64Array, so: number, out: Float64Array, o: number): void;
  /** The mapping is a reflection (left-handed); the input layer then flips turning and strafing. */
  readonly mirrored?: boolean;
}

/**
 * Floating-origin tangent frame at `origin` (moon-centred m): render x = east, y = up, z = -north (right-handed, as
 * three expects), in metres relative to the origin. `recenter` moves the origin (call it when the avatar is far from
 * it, so float32 render precision stays at millimetres).
 */
export class TangentPlaneMapper implements RenderMapper {
  readonly origin = new Float64Array(3);
  /** east (0..2), up (3..5), north (6..8). */
  readonly axes = new Float64Array(9);
  private readonly tmp = new AvatarState();
  private readonly b = new Float64Array(9);

  constructor(origin?: ArrayLike<number>) {
    this.recenter(origin?.[0] ?? 0, origin?.[1] ?? 0, origin?.[2] ?? 1);
  }

  recenter(x: number, y: number, z: number): void {
    this.origin[0] = x;
    this.origin[1] = y;
    this.origin[2] = z;
    const t = this.tmp;
    t.px = x;
    t.py = y;
    t.pz = z;
    t.yawFrame = 0;
    headingBasis(t, this.b);
    const b = this.b;
    const a = this.axes;
    a[0] = b[6]!;
    a[1] = b[7]!;
    a[2] = b[8]!;
    a[3] = b[0]!;
    a[4] = b[1]!;
    a[5] = b[2]!;
    a[6] = b[3]!;
    a[7] = b[4]!;
    a[8] = b[5]!;
  }

  point(src: Float64Array, so: number, out: Float64Array, o: number): void {
    const g = this.origin;
    this.write(src[so]! - g[0]!, src[so + 1]! - g[1]!, src[so + 2]! - g[2]!, out, o);
  }

  direction(src: Float64Array, so: number, out: Float64Array, o: number): void {
    this.write(src[so]!, src[so + 1]!, src[so + 2]!, out, o);
  }

  private write(x: number, y: number, z: number, out: Float64Array, o: number): void {
    const a = this.axes;
    out[o] = x * a[0]! + y * a[1]! + z * a[2]!;
    out[o + 1] = x * a[3]! + y * a[4]! + z * a[5]!;
    out[o + 2] = -(x * a[6]! + y * a[7]! + z * a[8]!);
  }
}

/** What `PlotFrameMapper.fromGrid` needs of a plot grid (packages/world `IcoPlotGrid`, structural). */
export interface PlotFrameGrid {
  fromPlotLocal(
    id: never,
    uMm: number,
    vMm: number,
    out: { x: number; y: number; z: number },
  ): { x: number; y: number; z: number };
}

/**
 * The flat look-scene frame of `?scene=dust` and the game worksite (visuals/dust/flat-lookup.ts): render x = the site
 * plot's gnomonic plot-local u (east), z = -v (south), in metres (packages/world `toPlotLocal`, mm / 1000), y = height
 * above the moon radius. Built from the plot's centre n, east e and north t (unit vectors). The frame (e, n, -t) is the
 * scene's, so strokes land under the avatar's feet; for the standard grid it is right-handed (`mirrored` false).
 *
 * The site can move (the game worksite follows the player): `requestSite(plot)` stages a new site and the next
 * `point()` call (the gameplay present, first in the frame) applies it, so every consumer of that frame (camera,
 * avatar, dust ground) sees one site; `siteVersion` counts the applied moves.
 */
export class PlotFrameMapper implements RenderMapper {
  /** n (0..2), e (3..5), t (6..8). */
  readonly axes = new Float64Array(9);
  /** det(e, n, -t) < 0: the scene frame is a mirror image (input then flips turning and strafing). */
  readonly mirrored: boolean;
  /** Site plot of the frame (-1 when built from bare axes). */
  site = -1;
  /** Applied site moves. */
  siteVersion = 0;
  private grid: PlotFrameGrid | null = null;
  private pendingSite = -1;

  constructor(
    n: ArrayLike<number>,
    e: ArrayLike<number>,
    t: ArrayLike<number>,
    readonly radiusM: number,
  ) {
    this.setAxes(n, e, t);
    const cx = e[1]! * n[2]! - e[2]! * n[1]!;
    const cy = e[2]! * n[0]! - e[0]! * n[2]!;
    const cz = e[0]! * n[1]! - e[1]! * n[0]!;
    this.mirrored = -(cx * t[0]! + cy * t[1]! + cz * t[2]!) < 0;
  }

  /** From a plot grid's `fromPlotLocal` (axes by 1 m finite differences, exact to about 1e-7). */
  static fromGrid(grid: PlotFrameGrid, plot: number, radiusM: number): PlotFrameMapper {
    const ax = plotAxes(grid, plot);
    const m = new PlotFrameMapper(ax.slice(0, 3), ax.slice(3, 6), ax.slice(6, 9), radiusM);
    m.grid = grid;
    m.site = plot;
    return m;
  }

  /** Stages a move of the frame to `plot` (applied by the next `point()` or `applyPendingSite()`). Grid-built only. */
  requestSite(plot: number): void {
    if (this.grid === null || plot === this.site) return;
    this.pendingSite = plot;
  }

  /** A staged site move is waiting. */
  get sitePending(): boolean {
    return this.pendingSite >= 0;
  }

  /** Applies a staged site move now (cold path: a few `fromPlotLocal` calls); false when none is staged. */
  applyPendingSite(): boolean {
    const plot = this.pendingSite;
    const grid = this.grid;
    if (plot < 0 || grid === null) return false;
    this.pendingSite = -1;
    const ax = plotAxes(grid, plot);
    this.setAxes(ax.slice(0, 3), ax.slice(3, 6), ax.slice(6, 9));
    this.site = plot;
    this.siteVersion++;
    return true;
  }

  private setAxes(n: ArrayLike<number>, e: ArrayLike<number>, t: ArrayLike<number>): void {
    for (let i = 0; i < 3; i++) {
      this.axes[i] = n[i]!;
      this.axes[3 + i] = e[i]!;
      this.axes[6 + i] = t[i]!;
    }
  }

  point(src: Float64Array, so: number, out: Float64Array, o: number): void {
    if (this.pendingSite >= 0) this.applyPendingSite();
    const a = this.axes;
    const x = src[so]!;
    const y = src[so + 1]!;
    const z = src[so + 2]!;
    const len = Math.sqrt(x * x + y * y + z * z);
    const dn = (x * a[0]! + y * a[1]! + z * a[2]!) / len;
    const qx = x / len / dn - a[0]!;
    const qy = y / len / dn - a[1]!;
    const qz = z / len / dn - a[2]!;
    const r = this.radiusM;
    out[o] = r * (qx * a[3]! + qy * a[4]! + qz * a[5]!);
    out[o + 1] = len - r;
    out[o + 2] = -r * (qx * a[6]! + qy * a[7]! + qz * a[8]!);
  }

  direction(src: Float64Array, so: number, out: Float64Array, o: number): void {
    const a = this.axes;
    const x = src[so]!;
    const y = src[so + 1]!;
    const z = src[so + 2]!;
    out[o] = x * a[3]! + y * a[4]! + z * a[5]!;
    out[o + 1] = x * a[0]! + y * a[1]! + z * a[2]!;
    out[o + 2] = -(x * a[6]! + y * a[7]! + z * a[8]!);
  }
}

/** n, e, t of `plot` (9 numbers) from the grid's `fromPlotLocal` by 1 m finite differences. Cold path. */
function plotAxes(grid: PlotFrameGrid, plot: number): number[] {
  const c = { x: 0, y: 0, z: 0 };
  const pu = { x: 0, y: 0, z: 0 };
  const pv = { x: 0, y: 0, z: 0 };
  grid.fromPlotLocal(plot as never, 0, 0, c);
  grid.fromPlotLocal(plot as never, 1000, 0, pu);
  grid.fromPlotLocal(plot as never, 0, 1000, pv);
  const unit = (x: number, y: number, z: number): number[] => {
    const l = Math.hypot(x, y, z);
    return [x / l, y / l, z / l];
  };
  return [c.x, c.y, c.z, ...unit(pu.x - c.x, pu.y - c.y, pu.z - c.z), ...unit(pv.x - c.x, pv.y - c.y, pv.z - c.z)];
}
