// Vehicle suspension visuals (M4-23): a lunar spring-damper on top of the sim chassis pose, shared by the Trundle and
// the vehicle kits (Skiff, Carryall, Bulldust, Behemoth). Pure consumer and pure math (no three, no DOM): it reads the
// chassis ground point, heading and speed each frame and produces
//   - a terrain tilt (slopePitch / slopeRoll): the whole vehicle conforms to the ground under it, from a tangent-plane
//     ground-gradient estimate learnt from the chassis' own radial motion (the forward component is observed while
//     moving; the lateral one is kept from earlier headings and forgotten over distance),
//   - a sprung body (heave / pitch / roll): squat on acceleration, dive on braking, outward roll in turns, a rock when the
//     terrain tilt changes (bumps, crests; tall handles sway), a soft unload over crests and a compress-and-rebound on
//     landing after low-gravity air time (free fall detected from the radial acceleration),
//   - droop01: wheel extension while airborne,
//   - a rough-ground chatter (bumpHeave / bumpPitch / bumpRoll): small high-frequency bounce from deterministic value
//     noise of the distance travelled (never of time: a parked vehicle is still, the same patch of ground replays the
//     same bumps), sampled per wheel corner so the front and rear axles hit a bump a wheelbase apart (pitch) and the
//     left and right tracks differ (roll); scaled by ground speed and faded out in the air.
// Springs are deliberately low and under-damped (floaty, long settle). `reduced` (Settings > Reduce motion) zeroes the
// sprung body, kicks and droop; the terrain tilt stays (it keeps wheels on the slope, it is not decorative).
// Allocation-free; never feeds anything back into the sim.

export interface SuspensionTuning {
  /** Body springs: natural frequency (Hz) and damping ratio. */
  readonly heaveHz: number;
  readonly heaveZeta: number;
  readonly pitchHz: number;
  readonly pitchZeta: number;
  readonly rollHz: number;
  readonly rollZeta: number;
  /** Travel limits: heave (m), pitch / roll (rad). Kicks may reach 1.5x, never more. */
  readonly heaveMax: number;
  readonly pitchMax: number;
  readonly rollMax: number;
  /** Targets per m/s^2: pitch from forward accel (nose up), roll from lateral accel, heave from radial accel. */
  readonly pitchPerAccel: number;
  readonly rollPerAccel: number;
  readonly heavePerAccel: number;
  /** Fraction of a terrain-tilt change the body lags behind (0 = rigid, 1 = stays level and springs back). */
  readonly bodyLag: number;
  /** Landing: heave velocity (m/s) and nose-down pitch velocity (rad/s) per m/s of impact speed. */
  readonly landHeavePerMps: number;
  readonly landPitchPerMps: number;
  /** Terrain tilt follow time constant (s) and limit (rad). */
  readonly slopeTau: number;
  readonly slopeMax: number;
  /** Distance (m) over which the unobserved (lateral) gradient component is forgotten. */
  readonly slopeForgetM: number;
  /** Ground-gradient sample spacing (m): the estimate updates once the chassis has moved this far. */
  readonly slopeSampleM: number;
  /** Acceleration low-pass time constant (s): tick-stepped poses must not ring the springs. */
  readonly accelTau: number;
  /** Surface gravity (m/s^2) for the free-fall test. */
  readonly gravity: number;
  /** Wheel droop rate toward full extension while airborne / back while grounded (1/s). */
  readonly droopRate: number;
  /** Rough-ground chatter amplitudes at full speed: heave (m), pitch / roll (rad). Optional (0 = off). */
  readonly roughHeaveM?: number;
  readonly roughPitchRad?: number;
  readonly roughRollRad?: number;
  /** Bump wavelength (m) of the main noise octave, and the axle spacing (m) between front and rear samples. */
  readonly roughWaveM?: number;
  readonly roughBaseM?: number;
  /** Ground speed (m/s) at which the chatter reaches full amplitude. */
  readonly roughSpeedRef?: number;
}

/**
 * Trundle (walk-behind push cart): light, tall handle, floaty. Damping and body lag tuned on the terrain worksite
 * (2026-11-20 capture): lower values kept the body ringing nonstop on rough ground (5 deg handle wobble).
 */
export const TRUNDLE_SUSPENSION: SuspensionTuning = {
  heaveHz: 1.6,
  heaveZeta: 0.3,
  pitchHz: 1.4,
  pitchZeta: 0.32,
  rollHz: 1.05,
  rollZeta: 0.26,
  heaveMax: 0.05,
  pitchMax: 0.07,
  rollMax: 0.09,
  pitchPerAccel: 0.02,
  rollPerAccel: 0.03,
  heavePerAccel: 0.012,
  bodyLag: 0.3,
  landHeavePerMps: 0.22,
  landPitchPerMps: 0.25,
  slopeTau: 0.16,
  slopeMax: 0.6,
  slopeForgetM: 4,
  slopeSampleM: 0.06,
  accelTau: 0.06,
  gravity: 1.62,
  droopRate: 6,
  roughHeaveM: 0.012,
  roughPitchRad: 0.022,
  roughRollRad: 0.03,
  roughWaveM: 0.55,
  roughBaseM: 0.7,
  roughSpeedRef: 2.5,
};

/** Heavier wheeled / tracked kits: stiffer, smaller travel, still lunar (long settle). */
export const KIT_SUSPENSION: SuspensionTuning = {
  heaveHz: 1.25,
  heaveZeta: 0.26,
  pitchHz: 1.1,
  pitchZeta: 0.3,
  rollHz: 0.95,
  rollZeta: 0.24,
  heaveMax: 0.06,
  pitchMax: 0.045,
  rollMax: 0.05,
  pitchPerAccel: 0.012,
  rollPerAccel: 0.016,
  heavePerAccel: 0.012,
  bodyLag: 0.2,
  landHeavePerMps: 0.2,
  landPitchPerMps: 0.12,
  slopeTau: 0.18,
  slopeMax: 0.5,
  slopeForgetM: 6,
  slopeSampleM: 0.1,
  accelTau: 0.08,
  gravity: 1.62,
  droopRate: 4,
  roughHeaveM: 0.014,
  roughPitchRad: 0.011,
  roughRollRad: 0.014,
  roughWaveM: 1.3,
  roughBaseM: 2.2,
  roughSpeedRef: 7,
};

const TAU = Math.PI * 2;
/** Sustained free fall before the body counts as airborne (s). */
const AIR_CONFIRM_S = 0.1;
/** Fall speed (m/s) below which touching down is not a "landing" worth a kick. */
const LAND_MIN_MPS = 0.35;
/** Longer render steps than this (s) reset the suspension instead of integrating across the gap. */
const MAX_STEP_S = 0.25;

function clamp(x: number, m: number): number {
  return x > m ? m : x < -m ? -m : x;
}

/** Integer lattice hash -> [-1, 1) (deterministic across runs and machines). */
function hash1(i: number, seed: number): number {
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul((seed | 0) + 0x3c6ef372, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 2147483648 - 1;
}

/** Smooth 1D value noise in [-1, 1]: two octaves of smoothstep-interpolated lattice values. Pure. */
export function roughNoise(x: number, seed: number): number {
  return valueNoise(x, seed) * 0.7 + valueNoise(x * 2.71 + 17.3, seed + 101) * 0.3;
}

function valueNoise(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const a = hash1(i, seed);
  return a + (hash1(i + 1, seed) - a) * f * f * (3 - 2 * f);
}

export class VehicleSuspension {
  /** Sprung body offsets (m, rad), in the vehicle's local frame (+X right, +Y up, +Z forward). */
  heave = 0;
  pitch = 0;
  roll = 0;
  /** Terrain conformity tilt (rad): pitch about +X (positive = nose down), roll about +Z (positive = right side up). */
  slopePitch = 0;
  slopeRoll = 0;
  /** Wheel extension 0..1 (1 = fully drooped, airborne). */
  droop01 = 0;
  airborne = false;
  /** Settings > Reduce motion: no sprung body, kicks or droop. */
  reduced = false;
  /** Estimated ground rise per metre along the heading / to the right (for tests and debugging). */
  slopeF = 0;
  slopeR = 0;
  /** Rough-ground chatter (m, rad, rad), same frame and signs as heave / pitch / roll; add on top of them. */
  bumpHeave = 0;
  bumpPitch = 0;
  bumpRoll = 0;
  /** Ground distance travelled (m, unsigned): drives the chatter noise. */
  odometer = 0;
  /** Per-vehicle noise seed (e.g. the vehicle id) so a convoy does not bounce in lockstep. */
  seed = 0;

  private simValid = false;
  private simF = 0;
  private simR = 0;
  private simAir = false;
  private vHeave = 0;
  private vPitch = 0;
  private vRoll = 0;
  private aLong = 0;
  private aLat = 0;
  private aRad = 0;
  private vrF = 0;
  private lastVrF = 0;
  private freeFallS = 0;
  private minVr = 0;
  private lastSpeed = 0;
  private lastR = 0;
  private lastFx = 0;
  private lastFy = 0;
  private lastFz = 0;
  private has = false;
  // Ground-gradient estimate (tangent vector, rise per metre) and its sample anchor.
  private gx = 0;
  private gy = 0;
  private gz = 0;
  private ax = 0;
  private ay = 0;
  private az = 0;
  private ar = 0;

  constructor(readonly tuning: SuspensionTuning = TRUNDLE_SUSPENSION) {}

  /** Snaps everything level and at rest (teleport, a vehicle appearing). */
  reset(): void {
    this.heave = this.pitch = this.roll = 0;
    this.vHeave = this.vPitch = this.vRoll = 0;
    this.slopePitch = this.slopeRoll = this.slopeF = this.slopeR = 0;
    this.aLong = this.aLat = this.aRad = this.vrF = this.lastVrF = 0;
    this.gx = this.gy = this.gz = 0;
    this.droop01 = 0;
    this.bumpHeave = this.bumpPitch = this.bumpRoll = 0;
    this.freeFallS = this.minVr = 0;
    this.airborne = false;
    this.simValid = false;
    this.has = false;
  }

  /**
   * Ground read from the sim for the next `step` (rise per m along the heading and along the model's +X = up x
   * forward, and the air state): replaces the motion-based slope estimate and free-fall detection for that frame.
   */
  setGround(slopeF: number, slopeR: number, airborne: boolean): void {
    this.simValid = true;
    this.simF = Number.isFinite(slopeF) ? slopeF : 0;
    this.simR = Number.isFinite(slopeR) ? slopeR : 0;
    this.simAir = airborne;
  }

  /** Adds body velocity (m/s, rad/s, rad/s): enter / exit and other one-off jolts. Ignored under reduced motion. */
  kick(heaveV: number, pitchV: number, rollV: number): void {
    if (this.reduced) return;
    this.vHeave += heaveV;
    this.vPitch += pitchV;
    this.vRoll += rollV;
  }

  private land(): void {
    const t = this.tuning;
    this.freeFallS = 0;
    const impact = -this.minVr;
    this.minVr = 0;
    if (impact > LAND_MIN_MPS && !this.reduced) {
      this.vHeave -= impact * t.landHeavePerMps;
      this.vPitch += impact * t.landPitchPerMps;
      // A real landing jars the body more than the low-passed accel shows: drop the radial memory.
      this.aRad = 0;
    }
  }

  /**
   * One rendered frame: chassis ground point (moon-centred m, includes any air height), unit heading, signed ground
   * speed (m/s) and the render step (s).
   */
  step(px: number, py: number, pz: number, fx: number, fy: number, fz: number, speed: number, dt: number): void {
    if (!(dt > 0)) return;
    // Real dt (not the clamped one): the odometer is distance, frame-rate independent.
    this.odometer += Math.abs(speed) * dt;
    // A long gap (tab resume, hitch): the pose deltas span seconds; start over level rather than read a fake jolt.
    if (dt > MAX_STEP_S) {
      this.reset();
      return;
    }
    const t = this.tuning;
    const d = dt > 0.05 ? 0.05 : dt;
    const r = Math.hypot(px, py, pz) || 1;
    const ux = px / r;
    const uy = py / r;
    const uz = pz / r;
    if (!this.has) {
      this.has = true;
      this.lastSpeed = speed;
      this.lastR = r;
      this.lastFx = fx;
      this.lastFy = fy;
      this.lastFz = fz;
      this.ax = px;
      this.ay = py;
      this.az = pz;
      this.ar = r;
      return;
    }
    // Local accelerations: forward (speed change), lateral (turn rate x speed), radial (filtered twice). Differences span
    // the real dt (the clamped `d` only steps the springs).
    const a = 1 - Math.exp(-d / t.accelTau);
    const along = (speed - this.lastSpeed) / dt;
    const cx = this.lastFy * fz - this.lastFz * fy;
    const cy = this.lastFz * fx - this.lastFx * fz;
    const cz = this.lastFx * fy - this.lastFy * fx;
    const yawRate = (cx * ux + cy * uy + cz * uz) / dt;
    const vr = (r - this.lastR) / dt;
    this.vrF += (vr - this.vrF) * a;
    const ar = (this.vrF - this.lastVrF) / dt;
    this.lastVrF = this.vrF;
    this.aLong += (along - this.aLong) * a;
    this.aLat += (yawRate * speed - this.aLat) * a;
    this.aRad += (ar - this.aRad) * a;
    this.lastSpeed = speed;
    this.lastR = r;
    this.lastFx = fx;
    this.lastFy = fy;
    this.lastFz = fz;

    // Air time: sustained free fall (radial accel near -g) means the wheels left the ground.
    const g = t.gravity;
    const falling = this.aRad < -0.5 * g && this.aRad > -1.6 * g;
    const sim = this.simValid;
    this.simValid = false;
    if (sim) {
      if (this.simAir && !this.airborne) this.minVr = 0;
      if (this.airborne && this.vrF < this.minVr) this.minVr = this.vrF;
      if (this.airborne && !this.simAir) this.land();
      this.airborne = this.simAir;
    } else if (!this.airborne) {
      this.freeFallS = falling ? this.freeFallS + d : 0;
      if (this.freeFallS >= AIR_CONFIRM_S) {
        this.airborne = true;
        this.minVr = 0;
      }
    } else {
      if (this.vrF < this.minVr) this.minVr = this.vrF;
      // Touchdown: the fall stops (radial speed back near zero after falling) or a long hang ends anyway.
      if ((this.minVr < -0.15 && this.vrF > -0.1) || this.freeFallS > 8) {
        this.airborne = false;
        this.land();
      } else this.freeFallS += d;
    }

    // Ground gradient: once the chassis has moved a sample step on the ground, fit the rise along the move.
    if (sim) {
      if (!this.airborne) {
        // Store the sim slope as the tangent gradient so a later motion-based frame continues from it.
        const rx0 = uy * fz - uz * fy;
        const ry0 = uz * fx - ux * fz;
        const rz0 = ux * fy - uy * fx;
        this.gx = fx * this.simF + rx0 * this.simR;
        this.gy = fy * this.simF + ry0 * this.simR;
        this.gz = fz * this.simF + rz0 * this.simR;
      }
      this.ax = px;
      this.ay = py;
      this.az = pz;
      this.ar = r;
    } else if (!this.airborne) {
      let dx = px - this.ax;
      let dy = py - this.ay;
      let dz = pz - this.az;
      const dn = dx * ux + dy * uy + dz * uz;
      dx -= dn * ux;
      dy -= dn * uy;
      dz -= dn * uz;
      const dist2 = dx * dx + dy * dy + dz * dz;
      if (dist2 >= t.slopeSampleM * t.slopeSampleM) {
        const dist = Math.sqrt(dist2);
        // Keep g tangent, then forget the part not along this move (it was learnt on an older heading / spot).
        const gn = this.gx * ux + this.gy * uy + this.gz * uz;
        let gx = this.gx - gn * ux;
        let gy = this.gy - gn * uy;
        let gz = this.gz - gn * uz;
        const mx = dx / dist;
        const my = dy / dist;
        const mz = dz / dist;
        const along0 = gx * mx + gy * my + gz * mz;
        const keep = Math.exp(-dist / t.slopeForgetM);
        gx = (gx - along0 * mx) * keep + along0 * mx;
        gy = (gy - along0 * my) * keep + along0 * my;
        gz = (gz - along0 * mz) * keep + along0 * mz;
        // Observed rise per metre along the move replaces the along component.
        const rise = (r - this.ar) / dist;
        const obs = rise > 3 ? 3 : rise < -3 ? -3 : rise;
        const e = obs - (gx * mx + gy * my + gz * mz);
        this.gx = gx + e * mx;
        this.gy = gy + e * my;
        this.gz = gz + e * mz;
        this.ax = px;
        this.ay = py;
        this.az = pz;
        this.ar = r;
      }
    } else {
      // Airborne: re-anchor so the first ground sample after touchdown is a clean one.
      this.ax = px;
      this.ay = py;
      this.az = pz;
      this.ar = r;
    }
    // Along the heading and to the right (right = up x forward, as the presenters' basis).
    const rx = uy * fz - uz * fy;
    const ry = uz * fx - ux * fz;
    const rz = ux * fy - uy * fx;
    this.slopeF = this.gx * fx + this.gy * fy + this.gz * fz;
    this.slopeR = this.gx * rx + this.gy * ry + this.gz * rz;
    // Terrain tilt (held while airborne). Uphill ahead = nose up (negative X rotation); rise to the right = right up.
    const prevP = this.slopePitch;
    const prevR = this.slopeRoll;
    if (!this.airborne) {
      const k = 1 - Math.exp(-d / t.slopeTau);
      this.slopePitch += (clamp(-Math.atan(this.slopeF), t.slopeMax) - this.slopePitch) * k;
      this.slopeRoll += (clamp(Math.atan(this.slopeR), t.slopeMax) - this.slopeRoll) * k;
    }

    if (this.reduced) {
      this.heave = this.pitch = this.roll = 0;
      this.vHeave = this.vPitch = this.vRoll = 0;
      this.droop01 = 0;
      this.bumpHeave = this.bumpPitch = this.bumpRoll = 0;
      return;
    }
    // Body inertia: it lags the terrain tilt change, then springs back (bump rock, handle sway).
    this.pitch -= (this.slopePitch - prevP) * t.bodyLag;
    this.roll -= (this.slopeRoll - prevR) * t.bodyLag;
    const dr = 1 - Math.exp(-t.droopRate * d);
    this.droop01 += ((this.airborne ? 1 : 0) - this.droop01) * dr;

    // Targets: accelerating squats the tail (nose up), turning rolls outward, rising ground compresses; in the air the
    // body floats free (no radial target).
    const pitchT = clamp(-this.aLong * t.pitchPerAccel, t.pitchMax);
    const rollT = clamp(this.aLat * t.rollPerAccel, t.rollMax);
    const heaveT = this.airborne ? 0 : clamp(-this.aRad * t.heavePerAccel, t.heaveMax);
    const wh = TAU * t.heaveHz;
    const wp = TAU * t.pitchHz;
    const wr = TAU * t.rollHz;
    // Two semi-implicit substeps (stable while w * dt < 2).
    const h = d * 0.5;
    for (let i = 0; i < 2; i++) {
      this.vHeave += (-wh * wh * (this.heave - heaveT) - 2 * t.heaveZeta * wh * this.vHeave) * h;
      this.heave += this.vHeave * h;
      this.vPitch += (-wp * wp * (this.pitch - pitchT) - 2 * t.pitchZeta * wp * this.vPitch) * h;
      this.pitch += this.vPitch * h;
      this.vRoll += (-wr * wr * (this.roll - rollT) - 2 * t.rollZeta * wr * this.vRoll) * h;
      this.roll += this.vRoll * h;
    }
    // Hard travel limits (a bump-stop: clamp and bleed the velocity).
    const hm = t.heaveMax * 1.5;
    if (this.heave > hm || this.heave < -hm) {
      this.heave = clamp(this.heave, hm);
      this.vHeave *= -0.3;
    }
    const pm = t.pitchMax * 1.5;
    if (this.pitch > pm || this.pitch < -pm) {
      this.pitch = clamp(this.pitch, pm);
      this.vPitch *= -0.3;
    }
    const rm = t.rollMax * 1.5;
    if (this.roll > rm || this.roll < -rm) {
      this.roll = clamp(this.roll, rm);
      this.vRoll *= -0.3;
    }
    this.chatter(speed);
  }

  /** Rough-ground chatter from the odometer: four wheel-corner samples (front / rear a wheelbase apart, left / right). */
  private chatter(speed: number): void {
    const t = this.tuning;
    const hm = t.roughHeaveM ?? 0;
    const pm = t.roughPitchRad ?? 0;
    const rm = t.roughRollRad ?? 0;
    const ref = t.roughSpeedRef ?? 1;
    const s01 = Math.min(1, Math.abs(speed) / (ref > 0 ? ref : 1));
    const amp = Math.sqrt(s01) * (1 - this.droop01);
    if (!(amp > 1e-4) || (hm === 0 && pm === 0 && rm === 0)) {
      this.bumpHeave = this.bumpPitch = this.bumpRoll = 0;
      return;
    }
    const inv = 1 / (t.roughWaveM ?? 1);
    const x = this.odometer * inv;
    const xb = (this.odometer - (t.roughBaseM ?? 1)) * inv;
    const sl = this.seed * 2;
    const sr = sl + 1;
    const fl = roughNoise(x, sl);
    const rl = roughNoise(xb, sl);
    const fr = roughNoise(x, sr);
    const rr = roughNoise(xb, sr);
    this.bumpHeave = (fl + rl + fr + rr) * 0.25 * hm * amp;
    // Front higher than rear = nose up = negative pitch; right higher than left = positive roll.
    this.bumpPitch = (rl + rr - fl - fr) * 0.5 * pm * amp;
    this.bumpRoll = (fr + rr - fl - rl) * 0.5 * rm * amp;
  }
}
