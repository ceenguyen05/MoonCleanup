// Trundle body motion (M1-W8-T02, M4-23 suspension; animation-spec 5.1 / 5.2): a cosmetic lunar suspension on top of the
// sim chassis pose. The presenter places `trundle_root` from the sim (never smoothed here); this then
//   - tilts the whole Trundle onto the slope under it (post-multiplies the root matrix the presenter just wrote),
//   - rides the `chassis` (body, hopper and the tall T-handle, so roll reads as handle sway) and `lamps` on the shared
//     VehicleSuspension springs (accel squat / brake dive / turn roll / bump rock / crest unload / landing rebound),
//   - droops the wheels while airborne, and adds the intake spin to the drum.
// Pure consumer: reads the pose, writes only visual nodes. Allocation-free per frame.

import { Euler, Matrix4, Quaternion, Vector3, type Object3D } from "three/webgpu";
import { TRUNDLE_SUSPENSION, VehicleSuspension, type SuspensionTuning } from "./vehicle-suspension";

/** The node subset of the Trundle parts this module moves (vfx `TrundleParts` satisfies it). */
export interface TrundleMotionParts {
  readonly root: Object3D;
  readonly chassis: Object3D;
  readonly lamps: Object3D;
  readonly drumPivot: Object3D;
  readonly wheelPivot: Object3D;
}

/** Pose read each frame (vfx `TrundlePoseOut` satisfies it): moon-centred chassis point, heading, speed, intake. */
export interface TrundleMotionPose {
  readonly px: number;
  readonly py: number;
  readonly pz: number;
  readonly fx: number;
  readonly fy: number;
  readonly fz: number;
  readonly speed: number;
  readonly work01: number;
  /** Optional sim ground read (predicted vehicle state): slopes per m along heading / sim right (f x n), air state. */
  readonly simGround?: boolean;
  readonly slopeF?: number;
  readonly slopeR?: number;
  readonly airborne?: boolean;
}

export interface TrundleMotionTuning {
  readonly suspension: SuspensionTuning;
  /** Body pivot height above the ground point (m). */
  readonly pivotY: number;
  /** Wheel droop at full extension while airborne (m). */
  readonly droopM: number;
  /** Intake spin added to the drum while working (rad/s, spec: 9). */
  readonly intakeSpin: number;
}

export const TRUNDLE_MOTION_TUNING: TrundleMotionTuning = {
  suspension: TRUNDLE_SUSPENSION,
  pivotY: 0.4,
  droopM: 0.06,
  intakeSpin: 9,
};

const TAU = Math.PI * 2;
/** A pose jump farther than this (m) between frames (respawn, relay, recall) snaps the springs instead of ringing them. */
export const TRUNDLE_SNAP_M = 8;

export class TrundleMotion {
  readonly susp: VehicleSuspension;
  private intakeRad = 0;
  private intakeSpeed = 0;
  private wheelRestY = Number.NaN;
  private wheelFor: Object3D | null = null;
  private readonly euler = new Euler(0, 0, 0, "XYZ");
  private readonly q = new Quaternion();
  private readonly v = new Vector3();
  private readonly tilt = new Matrix4();
  /**
   * Skip the slope tilt of the root (remote Trundles: the interpolated network rotation already carries the
   * authoritative ground tilt, tilting again would double it). The sprung body, chatter and droop still run.
   */
  skipSlopeTilt = false;
  private hasPrev = false;
  private prevX = 0;
  private prevY = 0;
  private prevZ = 0;

  constructor(readonly tuning: TrundleMotionTuning = TRUNDLE_MOTION_TUNING) {
    this.susp = new VehicleSuspension(tuning.suspension);
  }

  get heave(): number {
    return this.susp.heave;
  }
  get pitch(): number {
    return this.susp.pitch;
  }
  get roll(): number {
    return this.susp.roll;
  }

  /** Settings > Reduce motion (or the OS setting): no body spring, kicks or droop; the slope tilt stays. */
  set reducedMotion(on: boolean) {
    this.susp.reduced = on;
  }
  get reducedMotion(): boolean {
    return this.susp.reduced;
  }

  /** Snaps the springs (teleport, parked pose appearing). */
  reset(): void {
    this.susp.reset();
    this.hasPrev = false;
    this.intakeSpeed = 0;
  }

  /** Grab the handle (`vehicle.entered`): the back dips, nose up, then floats back. */
  kickEnter(): void {
    this.susp.kick(-0.22, -0.35, 0.12);
  }

  /** Let go (`vehicle.exited`): a small rebound and a handle wobble. */
  kickExit(): void {
    this.susp.kick(0.1, 0.2, -0.15);
  }

  /** One frame: pose from the sim, `dt` render step. Call right after the presenter wrote the root matrix. */
  update(parts: TrundleMotionParts, pose: TrundleMotionPose, dt: number): void {
    const t = this.tuning;
    if (!(dt > 0)) return;
    const s = this.susp;
    if (this.hasPrev && Math.hypot(pose.px - this.prevX, pose.py - this.prevY, pose.pz - this.prevZ) > TRUNDLE_SNAP_M)
      s.reset();
    this.prevX = pose.px;
    this.prevY = pose.py;
    this.prevZ = pose.pz;
    this.hasPrev = true;
    // The sim's right is f x n, the model's +X is n x f: flip the lateral slope.
    if (pose.simGround === true) s.setGround(pose.slopeF ?? 0, -(pose.slopeR ?? 0), pose.airborne === true);
    s.step(pose.px, pose.py, pose.pz, pose.fx, pose.fy, pose.fz, pose.speed, dt);

    // Whole vehicle onto the slope: rotate about the chassis ground point (wheels and drum stay on the ground line).
    const e = this.euler;
    const q = this.q;
    if (!this.skipSlopeTilt && (s.slopePitch !== 0 || s.slopeRoll !== 0)) {
      e.set(s.slopePitch, 0, s.slopeRoll, "XYZ");
      parts.root.matrix.multiply(this.tilt.makeRotationFromEuler(e));
      parts.root.matrixWorldNeedsUpdate = true;
    }
    // Sprung body plus the rough-ground chatter about the pivot (0, pivotY, 0): position = c - R c + heave.
    e.set(s.pitch + s.bumpPitch, 0, s.roll + s.bumpRoll, "XYZ");
    q.setFromEuler(e);
    const v = this.v.set(0, t.pivotY, 0).applyQuaternion(q);
    const ch = parts.chassis;
    ch.quaternion.copy(q);
    ch.position.set(-v.x, t.pivotY - v.y + s.heave + s.bumpHeave, -v.z);
    const lm = parts.lamps;
    lm.quaternion.copy(q);
    lm.position.copy(ch.position);
    // Wheels hang down while airborne (rest height captured per wheel pivot; the GLB swap brings a new one).
    const wp = parts.wheelPivot;
    if (this.wheelFor !== wp) {
      this.wheelFor = wp;
      this.wheelRestY = wp.position.y;
    }
    wp.position.y = this.wheelRestY - s.droop01 * t.droopM;
    // Intake spin on top of the presenter's rolling spin (it rewrites rotation.x each frame).
    const target = t.intakeSpin * pose.work01;
    const rate = target > this.intakeSpeed ? 14 : 7;
    const response = -Math.expm1(-rate * dt);
    // Integrate motor speed through spin-up and coast-down so the comb travels equally far at different frame rates.
    this.intakeRad = (this.intakeRad + target * dt + ((this.intakeSpeed - target) * response) / rate) % TAU;
    this.intakeSpeed += (target - this.intakeSpeed) * response;
    parts.drumPivot.rotation.x += this.intakeRad;
  }
}
