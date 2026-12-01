// Animator -> blockout custodian adapter (M1-W3-T07, hooks the M1-W5-T04 logic layer onto the blockout rig).
//
// The blockout has no skeleton: its shader rotates rigid limbs (thigh, shin, upper arm, forearm) about the asset's
// pivot nodes, in the sagittal plane only (material.ts). This adapter is the blockout's "mixer": it reads a stepped
// `AvatarAnimator` (rig-agnostic `AvatarPose`, foot-IK targets, tool layer) and writes the custodian's joint fields:
//
// - Body: pelvis offset (gait bounce + landing compression + IK pelvis), lean (pitch / bank + slope stance) and tool
//   twist, pivoting about the hips (not the feet) so the planted soles stay put.
// - Legs: each ankle target (foot-IK sole target, or the placeholder gait when IK is off at far LOD buckets) is moved
//   into the leaning body's space and solved with a planar two-bone; the knee points forward.
// - Arms: counter-swing from the legs while walking, a hold pose for the held tool, and the Desk Duster work pose:
//   standing still the custodian drops to hands and knees and scrubs, the bristle tips IK-pinned to a stroke point on
//   the ground that follows the sim's push / lift cycle (tool layer clip phase), left palm planted. While walking with
//   the tool down it bends over and reaches toward the ground instead (the v0 arm cannot touch the ground standing).
// - Crescent Squeegee: a one-knee work kneel (left foot planted ahead, right knee down, left hand on the left knee); the
//   wrist holds the blade pitched so its crescent face turns up and back toward a chase camera while the rubber edge
//   rides the stroke point.
// - Bristle / Lane Broom: standing push stroke with a staggered stance; the shaft pitch is solved so the head rides the
//   stroke point (glued to the sim head) while the right grip stays in reach; the left hand rides the shaft (Bristle
//   Broom) or the T-bar (Lane Broom) at any hold weight. The arms get a shoulder adduction (frontal swing) and a wrist,
//   so the hands can meet on a shaft in front of the body; the right glove closes on any held handle.
// - Air: legs tuck and split, arms rise.
//
// Frames: the animator's local frame is (right, up, forward); the asset's is (left = +X, up = +Y, forward = +Z), so
// x flips sign. Angles are "forward" angles measured from hanging straight down (-Y) toward +Z, as in motion.ts.
// Hot path: `apply()` allocates nothing: plain arithmetic on Float64Array scratch, no doubles through calls.

import type { Quaternion, Vector3 } from "three/webgpu";
import {
  AIR_APEX,
  BASE,
  LOCO_IDLE,
  STRAFE_IDLE,
  TOOL_CLASS,
  type AvatarAnimator,
  type RigProfile,
} from "../../../animation";
import type { LoadedAsset } from "./assets";
import { TOOL_GRIP_OFFSET_X, type BlockoutCustodian } from "./custodian";
import { WRIST_FROM_HAND } from "./material";

/** Joint positions of the blockout in asset space (metres), read from its pivot / socket nodes. */
export interface BlockoutRigGeometry {
  /** Hip joint height and lateral offset (|x|), knee pivot height / forward offset. */
  readonly hipY: number;
  readonly hipX: number;
  readonly kneeY: number;
  readonly kneeZ: number;
  /** Ankle height above the sole (the shin is rigid down to the sole; animation-spec 4.3: 0.095). */
  readonly ankleY: number;
  readonly shoulderY: number;
  readonly shoulderX: number;
  readonly elbowY: number;
  readonly elbowZ: number;
  /** Hand socket (glove centre): |x|, height, forward offset. */
  readonly handX: number;
  readonly handY: number;
  readonly handZ: number;
  /** Right-hand tool contact (Desk Duster bristle tips) at bind; the glove centre when there is no tool. */
  readonly tipY: number;
  readonly tipZ: number;
  /** Wrist pivot (derived from the hand socket, see material.ts `WRIST_FROM_HAND`): |x|, height, forward offset. */
  readonly wristX: number;
  readonly wristY: number;
  readonly wristZ: number;
  /**
   * Held-tool contact (`socket_contact`) per animation tool class in the hand-socket (tool) frame, metres, including
   * the class grip shift: [class * 3 + 0..2]. `toolHas[class]` is false when the class has no model / contact.
   */
  readonly toolContacts: Float64Array;
  readonly toolHas: readonly boolean[];
}

function sock(asset: LoadedAsset, name: string): { position: Vector3; quaternion: Quaternion } {
  const s = asset.sockets.get(name);
  if (s === undefined) throw new Error(`${asset.id}: ${name} missing`);
  return s;
}

/** Reads the rig geometry from the loaded assets (cold path; allocates). `tools`: held models by tool class. */
export function blockoutRigGeometry(
  custodian: LoadedAsset,
  duster: LoadedAsset | null,
  tools?: ReadonlyMap<number, LoadedAsset>,
): BlockoutRigGeometry {
  const hip = sock(custodian, "pivot_hip_R").position;
  const knee = sock(custodian, "pivot_knee_R").position;
  const shoulder = sock(custodian, "pivot_shoulder_R").position;
  const elbow = sock(custodian, "pivot_elbow_R").position;
  const hand = sock(custodian, "socket_hand_R");
  const tip = hand.position.clone();
  const contact = duster?.sockets.get("socket_contact");
  if (contact !== undefined) tip.add(contact.position.clone().applyQuaternion(hand.quaternion));
  const toolContacts = new Float64Array(TOOL_SLOTS * 3);
  const toolHas: boolean[] = new Array<boolean>(TOOL_SLOTS).fill(false);
  const byClass = new Map<number, LoadedAsset>(tools ?? []);
  if (!byClass.has(TOOL_CLASS.palm) && duster !== null) byClass.set(TOOL_CLASS.palm, duster);
  for (const [cls, asset] of byClass) {
    const c = asset.sockets.get("socket_contact");
    if (c === undefined || cls < 0 || cls >= TOOL_SLOTS) continue;
    toolContacts[cls * 3] = c.position.x + (TOOL_GRIP_OFFSET_X[cls] ?? 0);
    toolContacts[cls * 3 + 1] = c.position.y;
    toolContacts[cls * 3 + 2] = c.position.z;
    toolHas[cls] = true;
  }
  return {
    hipY: hip.y,
    hipX: Math.abs(hip.x),
    kneeY: knee.y,
    kneeZ: knee.z,
    ankleY: 0.095,
    shoulderY: shoulder.y,
    shoulderX: Math.abs(shoulder.x),
    elbowY: elbow.y,
    elbowZ: elbow.z,
    handX: Math.abs(hand.position.x),
    handY: hand.position.y,
    handZ: hand.position.z,
    tipY: tip.y,
    tipZ: tip.z,
    wristX: Math.abs(hand.position.x + WRIST_FROM_HAND[0]),
    wristY: hand.position.y + WRIST_FROM_HAND[1],
    wristZ: hand.position.z + WRIST_FROM_HAND[2],
    toolContacts,
    toolHas,
  };
}

/** Tool class slots (TOOL_CLASS codes 0..7). */
const TOOL_SLOTS = 8;
/** Bind tilt of the hand socket about X (rad; the tool frame, `socket_hand_R`). */
const SOCKET_TILT = Math.PI / 6;
/** Hand orientation (shoulder + elbow, rad) of the hold pose the long tools were modelled in (ctm_production.py). */
const ASSET_HOLD_PHI = 1.35;
/** Tool frame -> hold-world frame rotation about X (ctm_production HOLD_DEG, rad). */
const HOLD_RAD = SOCKET_TILT - ASSET_HOLD_PHI;

/** Rest knee softness: the hip sits this far below its bind height so the IK never runs the legs fully straight. */
export const STANCE_DROP_M = 0.025;

/** `RigProfile` for the animator built from the blockout's own joints (pass to `AvatarAnimator.rig`). */
export function blockoutRigProfile(g: BlockoutRigGeometry): RigProfile {
  const thigh = Math.hypot(g.hipY - g.kneeY, g.kneeZ);
  const calf = Math.hypot(g.kneeY - g.ankleY, g.kneeZ);
  return {
    id: "rig.custodian.blockout",
    hipHeightM: g.hipY - STANCE_DROP_M,
    hipHalfWidthM: g.hipX,
    thighM: thigh,
    calfM: calf,
    ankleHeightM: g.ankleY,
    shoulderHeightM: g.shoulderY,
    shoulderHalfWidthM: g.shoulderX,
    upperArmM: Math.hypot(g.shoulderY - g.elbowY, g.elbowZ),
    forearmM: Math.hypot(g.elbowY - g.handY, g.handZ - g.elbowZ),
  };
}

/** Posing constants (tuning estimates for the blockout; the production rig gets clips instead). */
export interface PoserTuning {
  /** Kneel-to-scrub weight rates (1/s, exponential) and the locomotion weight above which the custodian stands. */
  readonly kneelInRate: number;
  readonly kneelOutRate: number;
  readonly kneelMaxMoving: number;
  /** Hands-and-knees pose: hip height, torso pitch (rad), ankle (shin flat behind) height and back offset. */
  readonly kneelHipY: number;
  readonly kneelPitch: number;
  readonly kneelAnkleY: number;
  readonly kneelAnkleZ: number;
  /** Scrub stroke: centre of the stroke ahead of the feet, stroke length along forward, lift height on return. */
  readonly kneelWorkZ: number;
  readonly strokeLenM: number;
  readonly strokeLiftM: number;
  /** Bristle contact height above the ground (bristle tuft radius). */
  readonly contactY: number;
  /** Left palm plant: height of the glove centre, forward offset from the shoulder. */
  readonly palmY: number;
  readonly palmAheadM: number;
  /** Walking with the tool down: torso pitch, hip drop and stroke centre. */
  readonly bendPitch: number;
  readonly bendDropM: number;
  readonly bendWorkZ: number;
  /** Arm counter-swing gain (fraction of the leg swing) and the walking elbow bend. */
  readonly armSwing: number;
  readonly elbowWalk: number;
  /** Tool hold pose of the right arm (shoulder / elbow forward angles). */
  readonly holdShoulder: number;
  readonly holdElbow: number;
  /** Air: foot tuck height, fore / aft foot split, arm rise. */
  readonly airTuckM: number;
  readonly airSplitM: number;
  readonly airArms: number;
  /**
   * Tool-head glue: blend rate (1/s) toward the sim head, the kneeling body's crawl toward the stroke centre (rate 1/s,
   * forward limits and lateral limit, metres) so the right hand works over the dust contact. `glueWorkZ` is where the
   * stroke centre sits ahead of the kneeling feet; `rockM` the body's fore / aft rock with the push (the shoulders
   * lead the stroke, so a long sim push stays within the arm's reach).
   */
  readonly glueRate: number;
  readonly glueWorkZ: number;
  readonly rockM: number;
  readonly crawlRate: number;
  readonly crawlBackM: number;
  readonly crawlFwdM: number;
  readonly crawlSideM: number;
  /**
   * Crescent Squeegee one-knee kneel: hip height, torso pitch, planted left foot ahead (m), stroke centre ahead of the
   * feet and to the right (m), stroke length, glue work distance, and the blade face pitch below horizontal (rad; the
   * crescent face normal tips the same angle back toward a chase camera).
   */
  readonly bladeHipY: number;
  readonly bladePitch: number;
  readonly bladeFootZ: number;
  readonly bladeWorkZ: number;
  readonly bladeSideM: number;
  readonly bladeStrokeLenM: number;
  readonly bladeGlueWorkZ: number;
  readonly bladeFaceRad: number;
  /**
   * Bristle / Lane Broom push stroke: torso lean and hip drop, stroke centre and length ahead of the feet, return lift,
   * hip rock with the push, foot stagger (fore / aft, m), torso twist scale (of the tool layer twist), preferred grip
   * height and the grip's forward band relative to the hips (m).
   */
  readonly longLean: number;
  readonly longDropM: number;
  readonly longWorkZ: number;
  readonly longStrokeLenM: number;
  readonly longLiftM: number;
  readonly longRockM: number;
  readonly longStaggerM: number;
  readonly longTwistScale: number;
  readonly longGripY: number;
  readonly longGripZMin: number;
  readonly longGripZMax: number;
  /** Left hand on a Bristle Broom shaft: distance down the shaft from the right grip (m); on the Lane Broom T-bar: x. */
  readonly shaftHandM: number;
  readonly barHandX: number;
  /** Left glove centre offset outward from the shaft it holds (m; the palm wraps the shaft). */
  readonly palmWrapM: number;
  /** Wrist flexion limit (rad). */
  readonly wristMax: number;
}

export const DEFAULT_POSER_TUNING: PoserTuning = {
  kneelInRate: 7,
  kneelOutRate: 9,
  kneelMaxMoving: 0.35,
  kneelHipY: 0.5,
  kneelPitch: 1.3,
  kneelAnkleY: 0.11,
  kneelAnkleZ: -0.4,
  kneelWorkZ: 0.56,
  strokeLenM: 0.2,
  strokeLiftM: 0.045,
  contactY: 0.012,
  palmY: 0.06,
  palmAheadM: 0.02,
  bendPitch: 0.42,
  bendDropM: 0.1,
  bendWorkZ: 0.6,
  armSwing: 0.85,
  elbowWalk: 0.3,
  holdShoulder: 0.3,
  holdElbow: 1.05,
  airTuckM: 0.14,
  airSplitM: 0.1,
  airArms: 0.45,
  glueRate: 14,
  glueWorkZ: 0.45,
  rockM: 0.14,
  crawlRate: 6,
  crawlBackM: 0.15,
  crawlFwdM: 0.6,
  crawlSideM: 0.5,
  bladeHipY: 0.6,
  bladePitch: 0.8,
  bladeFootZ: 0.3,
  bladeWorkZ: 0.78,
  bladeSideM: 0.12,
  bladeStrokeLenM: 0.3,
  bladeGlueWorkZ: 0.62,
  bladeFaceRad: 0.8,
  longLean: 0.16,
  longDropM: 0.04,
  longWorkZ: 1.0,
  longStrokeLenM: 0.4,
  longLiftM: 0.03,
  longRockM: 0.1,
  longStaggerM: 0.12,
  longTwistScale: 0.35,
  longGripY: 0.98,
  longGripZMin: 0.15,
  longGripZMax: 0.5,
  shaftHandM: 0.32,
  barHandX: 0.115,
  palmWrapM: 0.03,
  wristMax: 1.3,
};

// Scratch layout of the planar two-bone (no double crosses a call; AN-M1-09 style).
const IO_RY = 0;
const IO_RZ = 1;
const IO_TY = 2;
const IO_TZ = 3;
const IO_A = 4;
const IO_B = 5;
const IO_BEND = 6;
const IO_P1 = 7;
const IO_P2 = 8;
const IO_REACH = 9;

/**
 * Planar two-bone in the sagittal (y, z) plane: root io[0..1], target io[2..3], segment lengths io[4..5], bend io[6]
 * (+1 middle joint ahead of the root-target line: knee; -1 behind: elbow). Writes the forward angles of the two
 * segments to io[7], io[8] and the reach used (after clamping to the reachable band) to io[9].
 */
export function planarTwoBoneIO(io: Float64Array): void {
  const dy = io[IO_TY]! - io[IO_RY]!;
  const dz = io[IO_TZ]! - io[IO_RZ]!;
  const a = io[IO_A]!;
  const b = io[IO_B]!;
  let d = Math.sqrt(dy * dy + dz * dz);
  const lo = Math.abs(a - b) + 1e-4;
  const hi = (a + b) * 0.9995;
  if (d < lo) d = lo;
  else if (d > hi) d = hi;
  const phi = Math.atan2(dz, -dy);
  let ca = (a * a + d * d - b * b) / (2 * a * d);
  let cb = (b * b + d * d - a * a) / (2 * b * d);
  ca = ca > 1 ? 1 : ca < -1 ? -1 : ca;
  cb = cb > 1 ? 1 : cb < -1 ? -1 : cb;
  const alpha = Math.acos(ca);
  const beta = Math.acos(cb);
  const s = io[IO_BEND]! >= 0 ? 1 : -1;
  io[IO_P1] = phi + s * alpha;
  io[IO_P2] = phi - s * beta;
  io[IO_REACH] = d;
}

// Per-update scalars of the poser (indices into BlockoutPoser.k), so its step methods exchange no doubles.
const K_DT = 0;
const K_AIR = 1;
const K_MOVING = 2;
const K_KNEEL = 3;
const K_BEND = 4;
const K_SWEEP = 5;
const K_HOLD = 6;
const K_GLUE = 7;
/** Stroke reach at the clip phase (0 pulled back .. 1 full push), no anticipation lead. */
const K_REACH = 8;
/** Body pitch of this update (rad). */
const K_PITCH = 9;
/** Vehicle pose weight (eased grab / release, 0..1) and the walk-behind / seated split (0 walk-behind .. 1 seated). */
const K_VEH = 10;
const K_SEAT = 11;

/** Seat kinds of the vehicle pose (animation-spec 2.7): Trundle is walk-behind; ride-on seats are v1. */
export const VEHICLE_SEAT = { walkBehind: 0, seated: 1 } as const;

/**
 * Vehicle pose (M1-W8-T02): walk-behind push (hands on the T-handle, torso leaning 5..17 degrees with speed; legs keep
 * the foot-IK gait) and a seated pose (hips on the seat, feet forward on the footrest, hands on the steering grips).
 * Grab 0.40 s / release 0.35 s (animation-spec 5.3) in object-frame metres from the feet.
 */
export const VEHICLE_POSE = {
  grabS: 0.4,
  releaseS: 0.35,
  pushLean: 0.09,
  pushLeanAtSpeed: 0.21,
  pushFullSpeed: 3.0,
  pushHipDropM: 0.03,
  // Trundle T-bar grips (assets/models/vehicles/trundle.py): x = +-0.35, y = 1.33, z = -0.8 from the chassis origin; the
  // feet stand on the handle point `handleBackM` (0.9 m) behind it, so the grip is 0.1 m ahead of the feet.
  gripX: 0.35,
  gripY: 1.33,
  gripZ: 0.1,
  seatHipY: 0.66,
  seatPitch: -0.06,
  seatFootY: 0.16,
  seatFootZ: 0.5,
  seatGripX: 0.22,
  seatGripY: 0.98,
  seatGripZ: 0.44,
} as const;

// Arm solve scratch (BlockoutPoser.ar): in side (+1 left, -1 right), target xyz (body frame), forearm length, forearm
// bind angle, lateral bind offset of the forearm end (outward); out shoulder, elbow, adduction; wrist (tool solve).
const AR_SIDE = 0;
const AR_TX = 1;
const AR_TY = 2;
const AR_TZ = 3;
const AR_LEN = 4;
const AR_LEN0 = 5;
const AR_OFF = 6;
const AR_SH = 7;
const AR_EL = 8;
const AR_AD = 9;
const AR_WR = 10;

function isLong(cls: number): boolean {
  return cls === TOOL_CLASS.broom || cls === TOOL_CLASS.bar;
}

/** Per-custodian adapter state (smoothed work weights) and scratch. */
export class BlockoutPoser {
  /** Frame step (s) for the adapter's own smoothing; set before `apply` (a field, so no double crosses the call). */
  dt = 1 / 60;
  /** Smoothed hands-and-knees weight and the bent-over walking weight (0..1). */
  kneel = 0;
  bend = 0;
  /**
   * Tool-head target in the custodian's object frame (asset axes, metres from the feet): the sim's head point at render
   * time and the middle of its stroke (set by the view from the animator pose). While valid, the bristle tips are
   * IK-pinned to the head (glue) and the kneeling body crawls so the right hand works over the stroke centre.
   */
  readonly headLocal = new Float64Array(3);
  readonly centreLocal = new Float64Array(3);
  headValid = false;
  /** Smoothed tool-head glue weight (0..1) and the kneeling crawl offset (object frame x, z; metres). */
  glue = 0;
  crawlX = 0;
  crawlZ = 0;
  /** Debug: distance (m) the bristle tips could not cover to the stroke target in the last update. */
  reachErrorM = 0;
  /** Vehicle pose: seat kind (VEHICLE_SEAT), linear grab ramp 0..1 and its eased weight (read by the view). */
  seatKind: number = VEHICLE_SEAT.walkBehind;
  vehicleRamp = 0;
  vehicle = 0;
  /** Smoothed root ground speed (m/s) from the pose root's motion (walk-behind lean). */
  rootSpeed = 0;
  private readonly prevRoot = new Float64Array(3);
  private hasPrevRoot = false;

  private readonly io = new Float64Array(10);
  private readonly k = new Float64Array(12);
  private readonly ar = new Float64Array(11);
  /** Right-hand FK scratch: in shoulder, elbow, adduction, wrist; out hand socket xyz (body frame) at 4..6. */
  private readonly fk = new Float64Array(7);
  /** Tool contact target (object frame). */
  private readonly cv = new Float64Array(3);
  /** Knee positions (body frame y, z) per leg from the last leg solve. */
  private readonly kneeB = new Float64Array(4);
  /** Body rotation (three Euler XYZ, column-major 3 x 3) and translation in the object frame. */
  private readonly rm = new Float64Array(9);
  private readonly tr = new Float64Array(3);
  /** Point scratch: [0..2] in, [3..5] out. */
  private readonly pt = new Float64Array(6);
  private readonly hipAngles = new Float64Array(2);
  // Planar segment lengths and bind angles (from the geometry).
  private readonly thigh: number;
  private readonly calf: number;
  private readonly thigh0: number;
  private readonly shin0: number;
  private readonly upper: number;
  private readonly upper0: number;
  private readonly tipLen: number;
  private readonly tip0: number;
  private readonly handLen: number;
  private readonly hand0: number;
  private readonly wristLen: number;
  private readonly wrist0: number;

  constructor(
    readonly geo: BlockoutRigGeometry,
    readonly tuning: PoserTuning = DEFAULT_POSER_TUNING,
  ) {
    const g = geo;
    this.thigh = Math.hypot(g.hipY - g.kneeY, g.kneeZ);
    this.calf = Math.hypot(g.kneeY - g.ankleY, g.kneeZ);
    this.thigh0 = Math.atan2(g.kneeZ, g.hipY - g.kneeY);
    this.shin0 = Math.atan2(-g.kneeZ, g.kneeY - g.ankleY);
    this.upper = Math.hypot(g.shoulderY - g.elbowY, g.elbowZ);
    this.upper0 = Math.atan2(g.elbowZ, g.shoulderY - g.elbowY);
    this.tipLen = Math.hypot(g.elbowY - g.tipY, g.tipZ - g.elbowZ);
    this.tip0 = Math.atan2(g.tipZ - g.elbowZ, g.elbowY - g.tipY);
    this.handLen = Math.hypot(g.elbowY - g.handY, g.handZ - g.elbowZ);
    this.hand0 = Math.atan2(g.handZ - g.elbowZ, g.elbowY - g.handY);
    this.wristLen = Math.hypot(g.elbowY - g.wristY, g.wristZ - g.elbowZ);
    this.wrist0 = Math.atan2(g.wristZ - g.elbowZ, g.elbowY - g.wristY);
  }

  /** Forgets the smoothed weights (spawn, teleport). */
  reset(): void {
    this.kneel = 0;
    this.bend = 0;
    this.glue = 0;
    this.crawlX = 0;
    this.crawlZ = 0;
    this.vehicleRamp = 0;
    this.vehicle = 0;
    this.rootSpeed = 0;
    this.hasPrevRoot = false;
  }

  /**
   * Poses `c` from the animator's last step and writes it (`c.applyPose()`). `this.dt` drives only the adapter's own
   * smoothing. The caller places `c.object` at `animator.pose.root` with the pose's tangent frame. No allocation.
   */
  apply(animator: AvatarAnimator, c: BlockoutCustodian): void {
    const d = this.dt;
    this.k[K_DT] = d > 0 ? (d < 0.1 ? d : 0.1) : 0;
    this.stepWeights(animator);
    this.stepBody(animator, c);
    this.stepLegs(animator, c);
    this.stepArms(animator, c);
    c.applyPose();
  }

  private stepWeights(animator: AvatarAnimator): void {
    const t = this.tuning;
    const pose = animator.pose;
    const tl = animator.tool;
    const k = this.k;
    const base = pose.base;
    // Vehicle: the sim's seated state drives the base layer; the grab / release ramp is the adapter's own timing.
    {
      const rt = pose.root;
      const pr = this.prevRoot;
      if (this.hasPrevRoot && k[K_DT]! > 0) {
        const dx = rt[0]! - pr[0]!;
        const dy = rt[1]! - pr[1]!;
        const dz = rt[2]! - pr[2]!;
        let v = Math.sqrt(dx * dx + dy * dy + dz * dz) / k[K_DT]!;
        v = v > 20 ? 0 : v; // teleport / recentre
        this.rootSpeed += (v - this.rootSpeed) * (1 - Math.exp(-8 * k[K_DT]!));
      }
      pr[0] = rt[0]!;
      pr[1] = rt[1]!;
      pr[2] = rt[2]!;
      this.hasPrevRoot = true;
      const want = base[BASE.vehicle]! >= 0.5;
      const step = k[K_DT]! / (want ? VEHICLE_POSE.grabS : VEHICLE_POSE.releaseS);
      let r = this.vehicleRamp + (want ? step : -step);
      r = r < 0 ? 0 : r > 1 ? 1 : r;
      this.vehicleRamp = r;
      this.vehicle = r * r * (3 - 2 * r);
      k[K_VEH] = this.vehicle;
      k[K_SEAT] = this.seatKind === VEHICLE_SEAT.seated ? 1 : 0;
    }
    let air = base[BASE.air]! + base[BASE.landPrep]!;
    air = (air > 1 ? 1 : air) * (1 - this.vehicle);
    const mix = pose.strafeMix;
    let moving = 1 - (pose.loco1D[LOCO_IDLE]! * (1 - mix) + pose.loco2D[STRAFE_IDLE]! * mix);
    moving = (moving < 0 ? 0 : moving > 1 ? 1 : moving) * base[BASE.locomotion]!;
    const sweep = tl.sweepWeight * (1 - this.vehicle);
    let kneelTarget = 0;
    if (tl.toolClass === TOOL_CLASS.palm || tl.toolClass === TOOL_CLASS.blade) {
      // smoothstep(0.1, kneelMaxMoving, moving): the custodian stands up once it really walks.
      const e0 = 0.1;
      const x = moving <= e0 ? 0 : moving >= t.kneelMaxMoving ? 1 : (moving - e0) / (t.kneelMaxMoving - e0);
      kneelTarget = sweep * (1 - x * x * (3 - 2 * x)) * (1 - air);
    }
    const rate = kneelTarget > this.kneel ? t.kneelInRate : t.kneelOutRate;
    this.kneel += (kneelTarget - this.kneel) * (1 - Math.exp(-rate * k[K_DT]!));
    const kneel = this.kneel;
    this.bend = sweep * (1 - kneel) * (1 - air);
    k[K_AIR] = air;
    k[K_MOVING] = moving;
    k[K_KNEEL] = kneel;
    k[K_BEND] = this.bend;
    k[K_SWEEP] = sweep;
    k[K_HOLD] = tl.holdWeight * (1 - this.vehicle);
    // Glue toward the sim head while it is valid and the tool works; fades from the last head point otherwise.
    const glueTarget = this.headValid && sweep > 1e-3 ? 1 : 0;
    this.glue += (glueTarget - this.glue) * (1 - Math.exp(-t.glueRate * k[K_DT]!));
    if (this.glue < 1e-4) this.glue = 0;
    k[K_GLUE] = this.glue;
    {
      const cf = tl.inContactFrac;
      const ph = tl.clipPhase - Math.floor(tl.clipPhase);
      let u = ph < cf ? (cf > 0 ? ph / cf : 1) : 1 - (cf < 1 ? (ph - cf) / (1 - cf) : 1);
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      k[K_REACH] = u * u * (3 - 2 * u);
    }
    // Crawl: the right hand (object x = -handX) over the stroke centre, the stroke centred on the kneeling reach.
    if (this.headValid) {
      let cx = this.centreLocal[0]! + this.geo.handX;
      cx = cx < -t.crawlSideM ? -t.crawlSideM : cx > t.crawlSideM ? t.crawlSideM : cx;
      let cz = this.centreLocal[2]! - (tl.toolClass === TOOL_CLASS.blade ? t.bladeGlueWorkZ : t.glueWorkZ);
      cz = cz < -t.crawlBackM ? -t.crawlBackM : cz > t.crawlFwdM ? t.crawlFwdM : cz;
      const a = 1 - Math.exp(-t.crawlRate * k[K_DT]!);
      this.crawlX += (cx - this.crawlX) * a;
      this.crawlZ += (cz - this.crawlZ) * a;
    }
  }

  /** Body offset, lean and twist about the hip centre; caches the body transform (rm, tr). */
  private stepBody(animator: AvatarAnimator, c: BlockoutCustodian): void {
    const t = this.tuning;
    const g = this.geo;
    const k = this.k;
    const pose = animator.pose;
    const ik = animator.ik;
    const m = c.motion;
    const useIk = animator.ikEnabled;
    const kneel = k[K_KNEEL]!;
    const bend = k[K_BEND]!;
    const cls = animator.tool.toolClass;
    const long = isLong(cls);
    const blade = cls === TOOL_CLASS.blade;
    const kneelPitch = blade ? t.bladePitch : t.kneelPitch;
    const kneelHip = blade ? t.bladeHipY : t.kneelHipY;
    const bendPitch = long ? t.longLean : t.bendPitch;
    const bendDrop = long ? t.longDropM : t.bendDropM;
    const veh = k[K_VEH]!;
    const seat = k[K_SEAT]!;
    let pitch = pose.leanPitch + (useIk ? ik.slopeLean[0]! : 0) + kneel * kneelPitch + bend * bendPitch;
    const roll = pose.leanBank + (useIk ? ik.slopeLean[1]! : 0);
    const twist = pose.toolTwist * (1 - 0.6 * kneel) * (long ? t.longTwistScale : 1) * (1 - veh);
    const standHip = g.hipY - STANCE_DROP_M + pose.pelvisY - bend * bendDrop;
    let hipY = standHip + (kneelHip - standHip) * kneel;
    if (veh > 0) {
      // Walk-behind: lean into the handle, more with speed (spec 5.3: 12 degrees at 3 m/s). Seated: hips on the seat.
      const vp = VEHICLE_POSE;
      let sp = this.rootSpeed / vp.pushFullSpeed;
      sp = sp < 0 ? 0 : sp > 1 ? 1 : sp;
      const pushPitch = vp.pushLean + vp.pushLeanAtSpeed * sp;
      const pushTarget = pitch + pushPitch;
      const vehPitch = pushTarget + (vp.seatPitch - pushTarget) * seat;
      const pushHip = hipY - vp.pushHipDropM;
      const vehHip = pushHip + (vp.seatHipY - pushHip) * seat;
      pitch += (vehPitch - pitch) * veh;
      hipY += (vehHip - hipY) * veh;
    }
    k[K_PITCH] = pitch;
    // three Euler XYZ (Object3D.rotation order) as a column-major 3 x 3 (Matrix4.makeRotationFromEuler).
    const a = Math.cos(pitch);
    const b = Math.sin(pitch);
    const cy = Math.cos(twist);
    const dy = Math.sin(twist);
    const e = Math.cos(roll);
    const f = Math.sin(roll);
    const ae = a * e;
    const af = a * f;
    const be = b * e;
    const bf = b * f;
    const r = this.rm;
    r[0] = cy * e;
    r[3] = -cy * f;
    r[6] = dy;
    r[1] = af + be * dy;
    r[4] = ae - bf * dy;
    r[7] = -b * cy;
    r[2] = bf - ae * dy;
    r[5] = be + af * dy;
    r[8] = a * cy;
    // Translation so the hip centre (0, hipY_bind, 0) lands at (shift x, hipY, shift z): t = target - R * hip.
    const h = g.hipY;
    const tr = this.tr;
    const crawl = kneel * k[K_GLUE]!;
    // Rock with the stroke itself (not the anticipated body curve, which already pulls back before the push ends).
    const rock = (k[K_REACH]! - 0.5) * t.rockM;
    tr[0] = (useIk ? -ik.pelvisShift[0]! : 0) + this.crawlX * crawl - r[3]! * h;
    tr[1] = hipY - r[4]! * h;
    // Push broom: the hips ride fore / aft with the push (standing).
    const push = long ? (k[K_REACH]! - 0.5) * t.longRockM * bend : 0;
    tr[2] = (useIk ? ik.pelvisShift[1]! : 0) + (this.crawlZ + rock) * crawl + push - r[5]! * h;
    m.yaw = 0;
    m.pitch = pitch;
    m.roll = roll;
    m.twist = twist;
    m.bodyX = tr[0]!;
    m.bob = tr[1]!;
    m.bodyZ = tr[2]!;
  }

  /** pt[0..2] (object frame) -> pt[3..5] (body frame): R^T (p - t). */
  private toBody(): void {
    const p = this.pt;
    const r = this.rm;
    const x = p[0]! - this.tr[0]!;
    const y = p[1]! - this.tr[1]!;
    const z = p[2]! - this.tr[2]!;
    p[3] = r[0]! * x + r[1]! * y + r[2]! * z;
    p[4] = r[3]! * x + r[4]! * y + r[5]! * z;
    p[5] = r[6]! * x + r[7]! * y + r[8]! * z;
  }

  /** pt[0..2] (body frame) -> pt[3..5] (object frame): R p + t. */
  private toObject(): void {
    const p = this.pt;
    const r = this.rm;
    const x = p[0]!;
    const y = p[1]!;
    const z = p[2]!;
    p[3] = r[0]! * x + r[3]! * y + r[6]! * z + this.tr[0]!;
    p[4] = r[1]! * x + r[4]! * y + r[7]! * z + this.tr[1]!;
    p[5] = r[2]! * x + r[5]! * y + r[8]! * z + this.tr[2]!;
  }

  private stepLegs(animator: AvatarAnimator, c: BlockoutCustodian): void {
    const t = this.tuning;
    const g = this.geo;
    const k = this.k;
    const pose = animator.pose;
    const m = c.motion;
    const io = this.io;
    const pt = this.pt;
    const src = animator.ikEnabled ? animator.ik.soleTarget : animator.leg.sole;
    const air = k[K_AIR]!;
    const kneel = k[K_KNEEL]!;
    const glue = k[K_GLUE]!;
    const cls = animator.tool.toolClass;
    const blade = cls === TOOL_CLASS.blade;
    // Push broom stance: left foot ahead, right foot back, while working in place.
    const stagger = isLong(cls) ? k[K_SWEEP]! * (1 - k[K_MOVING]!) * (1 - air) * t.longStaggerM : 0;
    const split = air * t.airSplitM;
    const tuck = air * t.airTuckM * (0.6 + 0.4 * pose.air[AIR_APEX]!);
    for (let s = 0; s < 2; s++) {
      const o = s * 3;
      let tx = -src[o]!;
      let ty = src[o + 1]! + g.ankleY + tuck;
      let tz = src[o + 2]! + (s === 0 ? split + stagger : -split * 0.8 - stagger);
      if (kneel > 0) {
        // The knees come along with the crawl (the body shift is kneel x glue x crawl, see stepBody). Squeegee: the
        // left foot plants ahead (one-knee kneel), the right knee goes down.
        const side = (s === 0 ? g.hipX : -g.hipX) + this.crawlX * glue;
        const footUp = blade && s === 0;
        tx += (side - tx) * kneel;
        ty += ((footUp ? g.ankleY : t.kneelAnkleY) - ty) * kneel;
        tz += ((footUp ? t.bladeFootZ : t.kneelAnkleZ) + this.crawlZ * glue - tz) * kneel;
      }
      const seated = k[K_VEH]! * k[K_SEAT]!;
      if (seated > 0) {
        // Seated: feet forward on the footrest, knees up.
        const side = s === 0 ? g.hipX : -g.hipX;
        tx += (side - tx) * seated;
        ty += (VEHICLE_POSE.seatFootY + g.ankleY - ty) * seated;
        tz += (VEHICLE_POSE.seatFootZ - tz) * seated;
      }
      pt[0] = tx;
      pt[1] = ty;
      pt[2] = tz;
      this.toBody();
      io[IO_RY] = g.hipY;
      io[IO_RZ] = 0;
      io[IO_TY] = pt[4]!;
      io[IO_TZ] = pt[5]!;
      io[IO_A] = this.thigh;
      io[IO_B] = this.calf;
      io[IO_BEND] = 1;
      planarTwoBoneIO(io);
      this.kneeB[s * 2] = g.hipY - this.thigh * Math.cos(io[IO_P1]!);
      this.kneeB[s * 2 + 1] = this.thigh * Math.sin(io[IO_P1]!);
      const hip = io[IO_P1]! - this.thigh0;
      const knee = this.shin0 + hip - io[IO_P2]!;
      this.hipAngles[s] = hip;
      if (s === 0) {
        m.hipL = hip;
        m.kneeL = knee;
      } else {
        m.hipR = hip;
        m.kneeR = knee;
      }
    }
  }

  private stepArms(animator: AvatarAnimator, c: BlockoutCustodian): void {
    const t = this.tuning;
    const g = this.geo;
    const k = this.k;
    const tl = animator.tool;
    const m = c.motion;
    const io = this.io;
    const pt = this.pt;
    const ar = this.ar;
    const air = k[K_AIR]!;
    const moving = k[K_MOVING]!;
    const kneel = k[K_KNEEL]!;
    const sweep = k[K_SWEEP]!;
    const hold = k[K_HOLD]!;
    const cls = tl.toolClass;
    const long = isLong(cls) && g.toolHas[cls] === true;
    const blade = cls === TOOL_CLASS.blade && g.toolHas[cls] === true;
    // Swing (left arm against the left leg), air rise, then the right hand's tool hold.
    const swing = (this.hipAngles[0]! - this.hipAngles[1]!) * 0.5 * t.armSwing * moving * (1 - air);
    const elbowBase = 0.15 + t.elbowWalk * moving + air * 0.4;
    let shL = -swing + air * t.airArms;
    let elL = elbowBase;
    let shR = swing + air * t.airArms;
    let elR = elbowBase;
    let adL = 0;
    let adR = 0;
    let wrR = 0;
    let gripL = 0;
    // The right glove closes on any held handle.
    const gripR = cls !== TOOL_CLASS.none ? hold : 0;
    shR += (t.holdShoulder - shR) * hold;
    elR += (t.holdElbow - elR) * hold;

    this.reachErrorM = 0;
    if (sweep > 1e-3) {
      const cf = tl.inContactFrac;
      const ph = tl.clipPhase - Math.floor(tl.clipPhase);
      let u: number;
      let ret = -1;
      if (ph < cf) u = cf > 0 ? ph / cf : 1;
      else {
        ret = cf < 1 ? (ph - cf) / (1 - cf) : 1;
        u = 1 - ret;
      }
      const reach = u * u * (3 - 2 * u);
      const glue = k[K_GLUE]!;
      const crawl = kneel * glue;
      if (blade || long) {
        // Tool contact target: procedural stroke, glued to the sim head (x too: the head rides the aim line).
        const hl = this.headLocal;
        const cv = this.cv;
        let cx: number;
        let cz: number;
        let len: number;
        let liftM: number;
        if (long) {
          cx = 0;
          cz = t.longWorkZ;
          len = t.longStrokeLenM;
          liftM = t.longLiftM;
        } else {
          cx = -t.bladeSideM + this.crawlX * crawl;
          cz = t.bendWorkZ + (t.bladeWorkZ - t.bendWorkZ) * kneel + this.crawlZ * crawl;
          len = t.bladeStrokeLenM;
          liftM = t.strokeLiftM;
        }
        const lift = ret >= 0 ? Math.sin(Math.PI * ret) * liftM : 0;
        const pz = cz + (reach - 0.5) * len;
        cv[0] = cx + (hl[0]! - cx) * glue;
        cv[1] = t.contactY + lift + hl[1]! * glue;
        cv[2] = pz + (hl[2]! - pz) * glue;
        if (long) this.solveLongTool(cls);
        else this.solveBladeTool();
        shR += (ar[AR_SH]! - shR) * sweep;
        elR += (ar[AR_EL]! - elR) * sweep;
        adR = ar[AR_AD]! * sweep;
        wrR = ar[AR_WR]! * sweep;
      } else {
        // Desk Duster: bristle tips IK'd to the stroke point (push along the ground, lifted return).
        const lift = ret >= 0 ? Math.sin(Math.PI * ret) * t.strokeLiftM : 0;
        const centre = t.bendWorkZ + (t.kneelWorkZ - t.bendWorkZ) * kneel + this.crawlZ * crawl;
        // Procedural stroke, then glued to the sim head point (the dust contact), wobble and lift kept on top.
        const pz = centre + (reach - 0.5) * t.strokeLenM;
        const hl = this.headLocal;
        pt[0] = -g.handX + this.crawlX * crawl;
        pt[1] = t.contactY + lift + hl[1]! * glue;
        pt[2] = pz + (hl[2]! - pz) * glue + tl.wobbleZ;
        this.toBody();
        io[IO_RY] = g.shoulderY;
        io[IO_RZ] = 0;
        io[IO_TY] = pt[4]!;
        io[IO_TZ] = pt[5]!;
        io[IO_A] = this.upper;
        io[IO_B] = this.tipLen;
        io[IO_BEND] = -1;
        planarTwoBoneIO(io);
        const dy = pt[4]! - g.shoulderY;
        const dz = pt[5]!;
        this.reachErrorM = Math.sqrt(dy * dy + dz * dz) - io[IO_REACH]!;
        const s = io[IO_P1]! - this.upper0;
        const e = io[IO_P2]! - this.tip0 - s;
        shR += (s - shR) * sweep;
        elR += (e - elR) * sweep;
      }
    }

    if (kneel > 1e-3 && cls === TOOL_CLASS.palm) {
      // Left arm: palm planted just ahead of the shoulder while kneeling.
      pt[0] = g.shoulderX;
      pt[1] = g.shoulderY;
      pt[2] = 0;
      this.toObject();
      pt[0] = g.shoulderX;
      pt[1] = t.palmY;
      pt[2] = pt[5]! + t.palmAheadM;
      this.toBody();
      io[IO_RY] = g.shoulderY;
      io[IO_RZ] = 0;
      io[IO_TY] = pt[4]!;
      io[IO_TZ] = pt[5]!;
      io[IO_A] = this.upper;
      io[IO_B] = this.handLen;
      io[IO_BEND] = -1;
      planarTwoBoneIO(io);
      const s = io[IO_P1]! - this.upper0;
      const e = io[IO_P2]! - this.hand0 - s;
      shL += (s - shL) * kneel;
      elL += (e - elL) * kneel;
    } else if (kneel > 1e-3 && blade) {
      // Squeegee kneel: the left hand rests on top of the raised left knee.
      ar[AR_SIDE] = 1;
      ar[AR_TX] = g.hipX + 0.03;
      ar[AR_TY] = this.kneeB[0]! + 0.09;
      ar[AR_TZ] = this.kneeB[1]! - 0.02;
      ar[AR_LEN] = this.handLen;
      ar[AR_LEN0] = this.hand0;
      ar[AR_OFF] = g.handX - g.shoulderX;
      this.solveArm();
      shL += (ar[AR_SH]! - shL) * kneel;
      elL += (ar[AR_EL]! - elL) * kneel;
      adL = ar[AR_AD]! * kneel;
      gripL = 0.35 * kneel;
    } else if (long && hold > 1e-3) {
      // Two-handed: the left glove rides the shaft / T-bar of the tool where the right hand actually holds it.
      const fk = this.fk;
      fk[0] = shR;
      fk[1] = elR;
      fk[2] = adR;
      fk[3] = wrR;
      this.fkHandR();
      const phi = shR + elR + wrR;
      let sx: number;
      let sy: number;
      let sz: number;
      let wrap: number;
      if (cls === TOOL_CLASS.bar) {
        sx = t.barHandX;
        sy = 0.02;
        sz = 0;
        wrap = 0;
      } else {
        const o = cls * 3;
        const cx = g.toolContacts[o]!;
        const cy = g.toolContacts[o + 1]!;
        const cz = g.toolContacts[o + 2]!;
        const ch = Math.cos(HOLD_RAD);
        const sh = Math.sin(HOLD_RAD);
        const hy = cy * ch - cz * sh;
        const hz = cy * sh + cz * ch;
        const n = t.shaftHandM / Math.max(1e-3, Math.sqrt(cx * cx + hy * hy + hz * hz));
        sx = cx * n;
        sy = hy * n;
        sz = hz * n;
        wrap = t.palmWrapM;
      }
      // Hold frame -> body frame: Rx(ASSET_HOLD_PHI - phi).
      const a = ASSET_HOLD_PHI - phi;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      ar[AR_SIDE] = 1;
      ar[AR_TX] = fk[4]! + sx + wrap;
      ar[AR_TY] = fk[5]! + sy * ca - sz * sa;
      ar[AR_TZ] = fk[6]! + sy * sa + sz * ca;
      ar[AR_LEN] = this.handLen;
      ar[AR_LEN0] = this.hand0;
      ar[AR_OFF] = g.handX - g.shoulderX;
      this.solveArm();
      const w = hold * (1 - air);
      shL += (ar[AR_SH]! - shL) * w;
      elL += (ar[AR_EL]! - elL) * w;
      adL = ar[AR_AD]! * w;
      gripL = w;
    }
    let gripRv = gripR;
    const veh = k[K_VEH]!;
    if (veh > 1e-3) {
      // Both gloves on the handle / steering grips (object frame), solved per arm and blended by the grab weight.
      const vp = VEHICLE_POSE;
      const seat = k[K_SEAT]!;
      const gx = vp.gripX + (vp.seatGripX - vp.gripX) * seat;
      const gy = vp.gripY + (vp.seatGripY - vp.gripY) * seat;
      const gz = vp.gripZ + (vp.seatGripZ - vp.gripZ) * seat;
      for (let s = 0; s < 2; s++) {
        const side = s === 0 ? 1 : -1;
        pt[0] = side * gx;
        pt[1] = gy;
        pt[2] = gz;
        this.toBody();
        ar[AR_SIDE] = side;
        ar[AR_TX] = pt[3]!;
        ar[AR_TY] = pt[4]!;
        ar[AR_TZ] = pt[5]!;
        ar[AR_LEN] = this.handLen;
        ar[AR_LEN0] = this.hand0;
        ar[AR_OFF] = g.handX - g.shoulderX;
        this.solveArm();
        if (s === 0) {
          shL += (ar[AR_SH]! - shL) * veh;
          elL += (ar[AR_EL]! - elL) * veh;
          adL += (ar[AR_AD]! - adL) * veh;
        } else {
          shR += (ar[AR_SH]! - shR) * veh;
          elR += (ar[AR_EL]! - elR) * veh;
          adR += (ar[AR_AD]! - adR) * veh;
          wrR *= 1 - veh;
        }
      }
      gripL += (1 - gripL) * veh;
      gripRv += (1 - gripRv) * veh;
    }
    m.shoulderL = shL;
    m.elbowL = elL;
    m.shoulderR = shR;
    m.elbowR = elR;
    m.adductL = adL;
    m.adductR = adR;
    m.wristL = 0;
    m.wristR = wrR;
    m.gripL = gripL;
    m.gripR = gripRv;
  }

  /**
   * Arm IK with a shoulder adduction: target ar[TX..TZ] (body frame) for side ar[SIDE]. The arm plane is tilted about
   * the forward axis through the shoulder so it contains the target, then the planar two-bone solves inside it.
   * Writes shoulder / elbow (forward angles, motion.ts conventions) and the adduction (toward the midline).
   */
  private solveArm(): void {
    const g = this.geo;
    const ar = this.ar;
    const io = this.io;
    const side = ar[AR_SIDE]! >= 0 ? 1 : -1;
    const dx = ar[AR_TX]! - side * g.shoulderX;
    const dy = ar[AR_TY]! - g.shoulderY;
    const dz = ar[AR_TZ]!;
    // Outward lateral coordinate, less the arm's own outward bind offset.
    const du = side * dx - ar[AR_OFF]!;
    const r = Math.sqrt(du * du + dy * dy);
    let ad = (dy >= 0 ? 0.5 * Math.PI : -0.5 * Math.PI) - Math.atan2(dy, du);
    if (ad > Math.PI) ad -= 2 * Math.PI;
    else if (ad < -Math.PI) ad += 2 * Math.PI;
    // The plane is undefined for targets on the forward axis: fade the adduction out there; clamp to a human range.
    const f = r <= 0.03 ? 0 : r >= 0.12 ? 1 : (r - 0.03) / 0.09;
    ad *= f * f * (3 - 2 * f);
    ad = ad < -0.5 ? -0.5 : ad > 1.4 ? 1.4 : ad;
    io[IO_RY] = 0;
    io[IO_RZ] = 0;
    io[IO_TY] = du * Math.sin(ad) + dy * Math.cos(ad);
    io[IO_TZ] = dz;
    io[IO_A] = this.upper;
    io[IO_B] = ar[AR_LEN]!;
    io[IO_BEND] = -1;
    planarTwoBoneIO(io);
    const s = io[IO_P1]! - this.upper0;
    ar[AR_SH] = s;
    ar[AR_EL] = io[IO_P2]! - ar[AR_LEN0]! - s;
    ar[AR_AD] = ad;
  }

  /**
   * Right arm to a hand-socket target ar[TX..TZ] (body frame) held at hand orientation ar[WR] (shoulder + elbow + wrist
   * about X, rad): moves the target to the wrist, solves the arm, and writes the wrist that completes the orientation.
   */
  private solveToolWrist(): void {
    const g = this.geo;
    const ar = this.ar;
    const phi = ar[AR_WR]!;
    const cb = Math.cos(-phi);
    const sb = Math.sin(-phi);
    const wy = WRIST_FROM_HAND[1];
    const wz = WRIST_FROM_HAND[2];
    ar[AR_TX] = ar[AR_TX]! - (g.wristX - g.handX);
    ar[AR_TY] = ar[AR_TY]! + wy * cb - wz * sb;
    ar[AR_TZ] = ar[AR_TZ]! + wy * sb + wz * cb;
    ar[AR_SIDE] = -1;
    ar[AR_LEN] = this.wristLen;
    ar[AR_LEN0] = this.wrist0;
    ar[AR_OFF] = g.wristX - g.shoulderX;
    this.solveArm();
    const lim = this.tuning.wristMax;
    let w = phi - ar[AR_SH]! - ar[AR_EL]!;
    w = w < -lim ? -lim : w > lim ? lim : w;
    ar[AR_WR] = w;
  }

  /** Crescent Squeegee: rubber edge on the contact target (cv, object frame), blade face pitched toward the camera. */
  private solveBladeTool(): void {
    const g = this.geo;
    const t = this.tuning;
    const pt = this.pt;
    const ar = this.ar;
    const cv = this.cv;
    const o = TOOL_CLASS.blade * 3;
    const cx = g.toolContacts[o]!;
    const cy = g.toolContacts[o + 1]!;
    const cz = g.toolContacts[o + 2]!;
    // Tool forward pitched bladeFaceRad below horizontal in the object frame (body pitch removed).
    const phi = this.k[K_PITCH]! + SOCKET_TILT - t.bladeFaceRad;
    pt[0] = cv[0]!;
    pt[1] = cv[1]!;
    pt[2] = cv[2]!;
    this.toBody();
    // Contact relative to the hand socket in the body frame: Rx(SOCKET_TILT - phi) c.
    const a = SOCKET_TILT - phi;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    ar[AR_TX] = pt[3]! - cx;
    ar[AR_TY] = pt[4]! - (cy * ca - cz * sa);
    ar[AR_TZ] = pt[5]! - (cy * sa + cz * ca);
    ar[AR_WR] = phi;
    this.solveToolWrist();
  }

  /**
   * Bristle / Lane Broom: the head contact on the target (cv, object frame). The shaft pitch is chosen so the grip sits
   * near the preferred height, kept inside a forward band ahead of the hips; the rigid tool fixes the rest.
   */
  private solveLongTool(cls: number): void {
    const g = this.geo;
    const t = this.tuning;
    const pt = this.pt;
    const ar = this.ar;
    const cv = this.cv;
    const o = cls * 3;
    const cx = g.toolContacts[o]!;
    const cy = g.toolContacts[o + 1]!;
    const cz = g.toolContacts[o + 2]!;
    // Contact in the hold frame (the frame the tool was modelled in): length R, angle th0 from straight down.
    const ch = Math.cos(HOLD_RAD);
    const sh = Math.sin(HOLD_RAD);
    const hy = cy * ch - cz * sh;
    const hz = cy * sh + cz * ch;
    const R = Math.max(0.05, Math.sqrt(hy * hy + hz * hz));
    const th0 = Math.atan2(hz, -hy);
    let cosT = (t.longGripY - cv[1]!) / R;
    cosT = cosT < 0.15 ? 0.15 : cosT > 1 ? 1 : cosT;
    let gz = cv[2]! - R * Math.sin(Math.acos(cosT));
    const hipZ = this.tr[2]! + this.rm[5]! * g.hipY;
    const lo = hipZ + t.longGripZMin;
    const hi = hipZ + t.longGripZMax;
    gz = gz < lo ? lo : gz > hi ? hi : gz;
    let sT = (cv[2]! - gz) / R;
    sT = sT < -0.3 ? -0.3 : sT > 0.995 ? 0.995 : sT;
    const th = Math.asin(sT);
    pt[0] = cv[0]! - cx;
    pt[1] = cv[1]! + R * Math.cos(th);
    pt[2] = cv[2]! - R * sT;
    this.toBody();
    ar[AR_TX] = pt[3]!;
    ar[AR_TY] = pt[4]!;
    ar[AR_TZ] = pt[5]!;
    // Hand orientation that turns the hold frame forward by (th - th0) in the object frame.
    ar[AR_WR] = ASSET_HOLD_PHI + (th - th0) + this.k[K_PITCH]!;
    this.solveToolWrist();
  }

  /** Right hand socket (body frame) from fk[0..3] (shoulder, elbow, adduction, wrist) -> fk[4..6]; as applyPose. */
  private fkHandR(): void {
    const fk = this.fk;
    const g = this.geo;
    const sh = fk[0]!;
    const el = fk[1]!;
    let c = Math.cos(-el);
    let s = Math.sin(-el);
    let y = g.wristY - g.elbowY;
    let z = g.wristZ - g.elbowZ;
    const y2 = y * c - z * s + g.elbowY - g.shoulderY;
    const z2 = y * s + z * c + g.elbowZ;
    c = Math.cos(-sh);
    s = Math.sin(-sh);
    y = y2 * c - z2 * s;
    z = y2 * s + z2 * c;
    const x0 = g.shoulderX - g.wristX;
    c = Math.cos(fk[2]!);
    s = Math.sin(fk[2]!);
    const wx = x0 * c - y * s - g.shoulderX;
    const wy = x0 * s + y * c + g.shoulderY;
    const phi = sh + el + fk[3]!;
    c = Math.cos(-phi);
    s = Math.sin(-phi);
    const dy = -WRIST_FROM_HAND[1];
    const dz = -WRIST_FROM_HAND[2];
    fk[4] = wx + g.wristX - g.handX;
    fk[5] = wy + dy * c - dz * s;
    fk[6] = z + dy * s + dz * c;
  }
}
