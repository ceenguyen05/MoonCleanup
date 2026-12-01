// First-person held tool for the own player (M1 animation follow-up). In first person the local custodian is hidden
// (the camera sits in its helmet), so this draws only the held tool, in world (render) space:
//
// - The grip rests at a camera-space anchor (lower right of the view); the tool head points at a rest point (hand
//   tools: ahead and down in the view; long tools: on the ground ahead of the feet).
// - While the tool works, the head blends to the sim's tool head (`pose.headTarget`, the dust contact) with the lift of
//   the return stroke on top, and the grip slides along the line toward it when the rigid tool is too short to reach
//   from the anchor, so the contact always lands on the cleaned point.
// - The tool's lateral axis follows the camera's right, so broom heads lie across the view and the squeegee's crescent
//   face turns toward the eye.
//
// Pure consumer of animation output (tool layer + pose); visual smoothing only. No allocation per frame.

import { Group, Matrix4, Mesh, Quaternion, Vector3, type PerspectiveCamera } from "three/webgpu";
import { BASE, TOOL_CLASS, type AvatarAnimator } from "../../../animation";
import { TOOL_GRIP_OFFSET_X } from "./custodian";
import { createGripGlove } from "./grip-glove";
import type { LoadedAsset } from "./assets";
import { createShading, type CustodianMaterial, type CustodianShading } from "./material";
import { playerSlot, PLAYER_COLORS, srgbHexToLinear } from "./palette";

/** Moon-centred metres -> render space (gameplay `RenderMapper` satisfies it). */
interface FpPoseMapper {
  point(src: Float64Array, so: number, out: Float64Array, o: number): void;
  direction(src: Float64Array, so: number, out: Float64Array, o: number): void;
}

export interface FpToolTuning {
  /** Grip anchor in camera space (m: right, up, forward) for hand tools and for long (broom) tools. */
  readonly handGrip: readonly [number, number, number];
  readonly longGrip: readonly [number, number, number];
  /** Hand-tool rest: the head points along camera forward tipped down by this ratio (down / forward). */
  readonly handRestDown: number;
  /** Long-tool rest: head on the ground this far ahead of the feet (m). */
  readonly longRestM: number;
  /** Procedural work point ahead of the feet when the sim head is not valid (m) and its stroke length. */
  readonly workM: number;
  readonly workStrokeM: number;
  /** Head lift at the middle of the return stroke (m). */
  readonly liftM: number;
  /** Contact smoothing rate (1/s; visual only). */
  readonly smoothRate: number;
  /** Furthest the grip may slide from its anchor toward the head (m) for hand / long tools. */
  readonly handExtendM: number;
  readonly longExtendM: number;
}

/**
 * Viewmodel life (polish pass 2026-11-20), camera-space metres unless noted. All of it is visual only and dropped under
 * Settings > Reduce motion except the equip raise and the stroke anticipation (they are the tool's own motion).
 */
export const FP_SWAY = {
  /** Look lag: grip offset per rad/s of camera yaw / pitch rate, and its clamp. */
  lagPerYawRate: 0.011,
  lagPerPitchRate: 0.008,
  lagMaxM: 0.045,
  /** Sway spring: natural frequency (Hz) and damping ratio (a little overshoot so a stop settles). */
  springHz: 2.6,
  springZeta: 0.5,
  /** Low-g float: the tool lags the body's vertical speed in the air (m per m/s, clamped). */
  floatPerVUp: 0.012,
  floatMaxM: 0.04,
  /** Landing: share of the pelvis compression the grip follows (down) and the forward tuck per metre of it. */
  landDown: 0.5,
  landFwd: 0.18,
  /** Breathing at idle (up / sideways). */
  breathUpM: 0.0045,
  breathSideM: 0.0015,
  /** Stroke impulses (m/s): overshoot along the view at each reversal, a bite down on contact. */
  turnKickMps: 0.2,
  contactKickMps: 0.14,
  /** Arm leads the stroke: grip fore / aft by (body reach - 0.5) x this while sweeping. */
  anticipationM: 0.035,
  /** Equip / swap / stow: time to raise the tool into view (s), drop below the view and pull back when lowered. */
  raiseS: 0.24,
  raiseDropM: 0.2,
  raiseBackM: 0.07,
  /** Nearest the grip may come to the eye along the view (m; the near plane is 0.05-0.1 m). */
  minForwardM: 0.15,
} as const;

export const DEFAULT_FP_TOOL_TUNING: FpToolTuning = {
  handGrip: [0.205, -0.135, 0.4],
  longGrip: [0.2, -0.3, 0.36],
  handRestDown: -0.12,
  longRestM: 0.95,
  workM: 1.2,
  workStrokeM: 0.3,
  liftM: 0.05,
  smoothRate: 30,
  handExtendM: 2.2,
  longExtendM: 1.2,
};

interface FpModel {
  readonly group: Group;
  /** Contact in the tool frame (grip shift included) and its length. */
  readonly contact: Vector3;
  readonly length: number;
  /** Inverse of the tool's own basis (contact direction, lateral, normal). */
  readonly basisInv: Quaternion;
}

export class FirstPersonToolView {
  readonly root = new Group();
  readonly shading: CustodianShading;
  private readonly models = new Map<number, FpModel>();
  private shown = -1;
  private player = -1;
  private hasContact = false;
  /** Pipeline warm-up in progress: every model stays drawn and `update` / `hide` leave the view alone. */
  private warming = false;
  private readonly smoothed = new Vector3();
  private readonly glove = createGripGlove();
  private readonly elbowDirection = new Vector3();
  private readonly f = new Float64Array(6);
  private readonly right = new Vector3();
  private readonly camUp = new Vector3();
  private readonly fwd = new Vector3();
  private readonly eye = new Vector3();
  private readonly worldUp = new Vector3();
  private readonly ground = new Vector3();
  private readonly heading = new Vector3();
  private readonly grip = new Vector3();
  private readonly rest = new Vector3();
  private readonly work = new Vector3();
  private readonly dir = new Vector3();
  private readonly lat = new Vector3();
  private readonly nrm = new Vector3();
  private readonly basis = new Matrix4();
  private readonly q = new Quaternion();
  /** Settings > Reduce motion: no sway, bob, lag, float or kicks (set by the owner every frame). */
  reducedMotion = false;
  /** Sway spring offset and velocity in camera axes (right, up, forward). */
  private readonly sway = new Float64Array(6);
  private readonly prevFwd = new Vector3();
  private hasPrevFwd = false;
  /** Equip / swap raise progress 0..1. */
  private raise = 0;

  constructor(
    tools: ReadonlyMap<number, LoadedAsset>,
    duster: LoadedAsset | null,
    material: CustodianMaterial,
    readonly tuning: FpToolTuning = DEFAULT_FP_TOOL_TUNING,
  ) {
    this.root.name = "mc:fp-tool";
    this.glove.scale.setScalar(0.87);
    this.glove.castShadow = false;
    this.glove.receiveShadow = true;
    this.root.add(this.glove);
    this.root.visible = false;
    this.shading = createShading(0);
    this.root.userData["custodian"] = this.shading;
    const assets = new Map<number, LoadedAsset>(tools);
    if (!assets.has(TOOL_CLASS.palm) && duster !== null) assets.set(TOOL_CLASS.palm, duster);
    for (const [cls, asset] of assets) {
      const geometry = asset.levels[0];
      const socket = asset.sockets.get("socket_contact");
      if (geometry === undefined || socket === undefined) continue;
      const shift = TOOL_GRIP_OFFSET_X[cls] ?? 0;
      const mesh = new Mesh(geometry, material.material);
      mesh.name = `mc:fp-tool-${asset.id}`;
      // Viewmodel never casts: its camera-space pose floats free of the body and, at low sun, stretches into a long
      // dark smear. The shadow-only body (avatar-view, M4-05) casts the player's shadow, held tool included.
      mesh.castShadow = false;
      // Receives, so the tool darkens with the player in crater / outpost shade instead of glowing sunlit.
      mesh.receiveShadow = true;
      mesh.position.x = shift;
      const group = new Group();
      group.name = `mc:fp-tool-${asset.id}-grip`;
      group.visible = false;
      group.add(mesh);
      this.root.add(group);
      const contact = socket.position.clone().setX(socket.position.x + shift);
      const length = contact.length();
      if (length < 1e-3) continue;
      // Tool basis: x = contact direction, y = the tool's lateral axis made orthogonal, z = x cross y.
      const a = contact.clone().divideScalar(length);
      const t = new Vector3(1, 0, 0).addScaledVector(a, -a.x);
      if (t.lengthSq() < 1e-6) t.set(0, 0, 1).addScaledVector(a, -a.z);
      t.normalize();
      const b = new Vector3().crossVectors(a, t);
      const basisInv = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(a, t, b)).invert();
      this.models.set(cls, { group, contact, length, basisInv });
    }
    this.setPlayer(0);
  }

  /** Player colour slot of the own player (cheap when unchanged). */
  setPlayer(index: number): void {
    const slot = playerSlot(index);
    if (slot === this.player) return;
    this.player = slot;
    const lin = srgbHexToLinear(PLAYER_COLORS[slot]!);
    this.shading.color.setRGB(lin[0], lin[1], lin[2]);
    this.shading.glyph = slot;
  }

  hide(): void {
    if (this.warming) return;
    this.root.visible = false;
    this.hasContact = false;
    // The next show raises the tool into view again from rest.
    this.raise = 0;
    this.hasPrevFwd = false;
    this.sway.fill(0);
  }

  /**
   * Pipeline warm-up source (render `addWarmupSource`): while active every held-tool model is drawn, culling off, so its
   * scene and shadow pipelines are built behind the Clock In screen instead of on the first frame a tool shows (measured
   * 2026-11-19: 1.2-1.4 s hitch right after Clock In on UHD 620 / D3D12). The next `update` restores the real state.
   */
  setWarmup(active: boolean): void {
    this.warming = active;
    for (const model of this.models.values()) {
      model.group.visible = active || model === this.models.get(this.shown);
      const mesh = model.group.children[0];
      if (mesh !== undefined) mesh.frustumCulled = !active;
    }
    if (active) this.root.visible = true;
    else this.hide();
  }

  /**
   * Places the held tool for this frame. `animator`: the own player's (after the pool update); `camera` in render
   * space; `mapper` maps the pose (moon-centred metres) to render space. No allocation.
   */
  update(animator: AvatarAnimator, camera: PerspectiveCamera, mapper: FpPoseMapper, dt: number, vehicle = 0): void {
    if (this.warming) return;
    const tl = animator.tool;
    const cls = tl.toolClass;
    const model = this.models.get(cls);
    // Stowed while the hands are on a vehicle handle (as the third-person custodian, avatar-view).
    if (model === undefined || tl.holdWeight <= 0.02 || vehicle >= 0.5) {
      this.hide();
      return;
    }
    if (cls !== this.shown) {
      this.hasContact = false;
      this.raise = 0;
      const previous = this.models.get(this.shown);
      if (previous !== undefined) previous.group.visible = false;
      model.group.visible = true;
      this.shown = cls;
    }
    this.root.visible = true;
    const tu = this.tuning;
    const long = cls === TOOL_CLASS.broom || cls === TOOL_CLASS.bar;
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    const right = this.right.set(e[0]!, e[1]!, e[2]!).normalize();
    const camUp = this.camUp.set(e[4]!, e[5]!, e[6]!).normalize();
    const fwd = this.fwd.set(-e[8]!, -e[9]!, -e[10]!).normalize();
    const eye = this.eye.set(e[12]!, e[13]!, e[14]!);
    const pose = animator.pose;
    const f = this.f;
    mapper.direction(pose.frame.up, 0, f, 0);
    mapper.point(pose.root, 0, f, 3);
    const up = this.worldUp.set(f[0]!, f[1]!, f[2]!).normalize();
    const ground = this.ground.set(f[3]!, f[4]!, f[5]!);
    const heading = this.heading.copy(fwd).addScaledVector(up, -fwd.dot(up));
    if (heading.lengthSq() < 1e-6) heading.copy(camUp).addScaledVector(up, -camUp.dot(up));
    heading.normalize();

    // Grip anchor (camera space -> render space).
    const ga = long ? tu.longGrip : tu.handGrip;
    const grip = this.grip.copy(eye).addScaledVector(right, ga[0]).addScaledVector(camUp, ga[1]);
    grip.addScaledVector(fwd, ga[2]);
    const sweepW = tl.sweepWeight;
    const live = this.reducedMotion ? 0 : 1;
    // Carry weight transfers across the body on each planted foot. Settle into
    // the work pose as the head takes load so the stroke stays on its target.
    const stride = pose.gaitPhase * Math.PI * 2;
    const carry = (1 - pose.loco1D[0]!) * (1 - sweepW) * (long ? 0.55 : 1) * live;
    grip.addScaledVector(right, Math.sin(stride) * carry * 0.017);
    grip.addScaledVector(camUp, pose.gaitBounceY * carry * 0.22);
    grip.addScaledVector(fwd, Math.cos(2 * stride) * carry * 0.009);
    grip.addScaledVector(right, -pose.leanBank * 0.035 * (1 - sweepW) * live);
    this.stepSway(animator, fwd, right, camUp, dt, live);
    const sw = this.sway;
    const S = FP_SWAY;
    // Breathing at idle, landing squash (follows the pelvis compression spring), then the sway spring (look lag, low-g
    // float, stroke overshoot / contact bite).
    const breath = pose.breath * pose.idleWeight * live;
    const land = animator.landing.offset * live;
    grip.addScaledVector(camUp, breath * S.breathUpM + land * S.landDown + sw[1]!);
    grip.addScaledVector(right, breath * S.breathSideM + sw[0]!);
    grip.addScaledVector(fwd, -land * S.landFwd + sw[2]! + (tl.bodyReach - 0.5) * S.anticipationM * sweepW);
    // Equip / swap raise from below the view, and the stow as the hold weight fades.
    this.raise = Math.min(1, this.raise + Math.max(0, dt) / S.raiseS);
    const ru = 1 - this.raise;
    let lowered = ru * ru * ru;
    const stow = 1 - tl.holdWeight;
    if (stow > lowered) lowered = stow;
    if (lowered > 0) {
      grip.addScaledVector(camUp, -lowered * S.raiseDropM);
      grip.addScaledVector(fwd, -lowered * S.raiseBackM);
    }
    // Rest point.
    const rest = this.rest;
    if (long) rest.copy(ground).addScaledVector(heading, tu.longRestM);
    else {
      rest.copy(fwd).addScaledVector(camUp, -tu.handRestDown).addScaledVector(right, -1.45).normalize();
      rest.multiplyScalar(model.length).add(grip);
    }
    // Work point: the sim head (dust contact), else a procedural stroke ahead; lift on the return.
    const work = this.work;
    if (pose.headValid) {
      mapper.point(pose.headTarget, 0, f, 0);
      work.set(f[0]!, f[1]!, f[2]!);
    } else work.copy(ground).addScaledVector(heading, tu.workM + (tl.bodyReach - 0.5) * tu.workStrokeM);
    const cf = tl.inContactFrac;
    const ph = tl.clipPhase - Math.floor(tl.clipPhase);
    if (ph >= cf && cf < 1) work.addScaledVector(up, Math.sin((Math.PI * (ph - cf)) / (1 - cf)) * tu.liftM);
    const sweep = sweepW * sweepW * (3 - 2 * sweepW);
    // Filter only the contact point. Filtering the camera-relative rest point
    // in world space made the brush swing away from the glove on quick turns.
    if (!this.hasContact) this.smoothed.copy(work);
    else if (pose.headValid || tl.inActive) this.smoothed.lerp(work, 1 - Math.exp(-tu.smoothRate * Math.max(0, dt)));
    this.hasContact = sweep > 0;
    // A short brush works below a standing camera. Bring its contact forward
    // along the eye-to-surface ray so the tip covers the same screen pixel and
    // the wrist stays connected to the sleeve. Long tools span the real reach.
    work.copy(this.smoothed);
    if (!long) {
      work.sub(eye);
      const depth = work.dot(fwd);
      if (depth > 0.49) work.multiplyScalar(0.49 / depth);
      work.add(eye);
    }
    const c = rest.lerp(work, sweep);

    // Retract as well as extend: when the surface is inside the tool length,
    // the old one-way reach drove the blade through its contact point.
    const dir = this.dir.subVectors(c, grip);
    const d = dir.length();
    if (d > 1e-4) dir.divideScalar(d);
    else dir.copy(fwd);
    const maxExt = long ? tu.longExtendM : tu.handExtendM;
    const reach = d - model.length;
    grip.addScaledVector(dir, reach < 0 ? reach * sweep : Math.min(maxExt, reach));
    // A target inside the tool length retracts the grip toward the eye: never past the near plane.
    const ahead = (grip.x - eye.x) * fwd.x + (grip.y - eye.y) * fwd.y + (grip.z - eye.z) * fwd.z;
    if (ahead < FP_SWAY.minForwardM) grip.addScaledVector(fwd, FP_SWAY.minForwardM - ahead);
    // Orientation: tool contact direction -> dir, tool lateral -> camera right (made orthogonal).
    const lat = this.lat.copy(right).addScaledVector(dir, -right.dot(dir));
    // The palm brush has bristles on its underside. Roll that face toward
    // the ground as the handle moves across the view.
    if (cls === TOOL_CLASS.palm && Math.abs(up.dot(dir)) < 0.999) lat.crossVectors(up, dir);
    if (lat.lengthSq() < 1e-6) lat.copy(camUp).addScaledVector(dir, -camUp.dot(dir));
    lat.normalize();
    // Pronation about the grip-to-head axis changes the blade angle without
    // moving its point of contact. Long floor tools stay nearly level.
    lat.applyAxisAngle(dir, pose.toolTwist * (long ? 0.12 : 0.55));
    const nrm = this.nrm.crossVectors(dir, lat);
    this.q.setFromRotationMatrix(this.basis.makeBasis(dir, lat, nrm)).multiply(model.basisInv);
    const gr = model.group;
    gr.position.copy(grip);
    gr.quaternion.copy(this.q);
    // The sleeve returns toward the right shoulder even when the hand reaches
    // down to sweep. Use camera axes so the arm follows the local lunar up.
    const sleeve = this.elbowDirection.copy(eye).addScaledVector(right, 0.33).addScaledVector(camUp, -0.31).sub(grip);
    if (sleeve.lengthSq() < 1e-6) sleeve.copy(fwd).negate();
    sleeve.normalize();
    lat.copy(right).addScaledVector(sleeve, -right.dot(sleeve)).normalize();
    lat.applyAxisAngle(sleeve, pose.toolTwist * (long ? 0.08 : 0.32));
    nrm.crossVectors(sleeve, lat);
    this.glove.position.copy(grip);
    this.glove.quaternion.setFromRotationMatrix(this.basis.makeBasis(lat, nrm, sleeve));
  }

  /**
   * Sway spring (camera axes right / up / forward): the target is the look lag (camera angular rate) plus the low-g
   * float in the air; stroke reversals and contact add velocity. Semi-implicit, two substeps. No allocation.
   */
  private stepSway(
    animator: AvatarAnimator,
    fwd: Vector3,
    right: Vector3,
    camUp: Vector3,
    dt: number,
    live: number,
  ): void {
    const sw = this.sway;
    const S = FP_SWAY;
    const d = dt > 0.05 ? 0.05 : dt > 0 ? dt : 0;
    if (live === 0 || d === 0) {
      if (live === 0) sw.fill(0);
      this.prevFwd.copy(fwd);
      this.hasPrevFwd = true;
      return;
    }
    let yawRate = 0;
    let pitchRate = 0;
    if (this.hasPrevFwd) {
      const p = this.prevFwd;
      const dx = fwd.x - p.x;
      const dy = fwd.y - p.y;
      const dz = fwd.z - p.z;
      yawRate = (dx * right.x + dy * right.y + dz * right.z) / d;
      pitchRate = (dx * camUp.x + dy * camUp.y + dz * camUp.z) / d;
    }
    this.prevFwd.copy(fwd);
    this.hasPrevFwd = true;
    const pose = animator.pose;
    const tl = animator.tool;
    const work = 1 - 0.5 * tl.sweepWeight;
    const m = S.lagMaxM;
    let tx = -yawRate * S.lagPerYawRate * work;
    let ty = -pitchRate * S.lagPerPitchRate * work;
    tx = tx > m ? m : tx < -m ? -m : tx;
    ty = ty > m ? m : ty < -m ? -m : ty;
    // Airborne: the tool trails the body's vertical motion (drops on take-off, floats up on the way down).
    let air = pose.base[BASE.air]! + pose.base[BASE.landPrep]!;
    air = air > 1 ? 1 : air;
    let fl = -pose.vUp * S.floatPerVUp * air;
    fl = fl > S.floatMaxM ? S.floatMaxM : fl < -S.floatMaxM ? -S.floatMaxM : fl;
    ty += fl;
    if (tl.sweepWeight > 0.05) {
      if (tl.turn !== 0) sw[5] = sw[5]! + tl.turn * S.turnKickMps;
      if (tl.contactEdge > 0) sw[4] = sw[4]! - S.contactKickMps;
    }
    const w = 2 * Math.PI * S.springHz;
    const c = 2 * S.springZeta * w;
    const k = w * w;
    const h = d * 0.5;
    for (let i = 0; i < 2; i++) {
      sw[3] = sw[3]! + (-k * (sw[0]! - tx) - c * sw[3]!) * h;
      sw[4] = sw[4]! + (-k * (sw[1]! - ty) - c * sw[4]!) * h;
      sw[5] = sw[5]! + (-k * sw[2]! - c * sw[5]!) * h;
      sw[0] = sw[0]! + sw[3]! * h;
      sw[1] = sw[1]! + sw[4]! * h;
      sw[2] = sw[2]! + sw[5]! * h;
    }
    // Hard stop well inside the view (a 180 degree flick must not throw the tool off screen).
    const lim = m * 1.5;
    for (let i = 0; i < 3; i++) {
      const v = sw[i]!;
      if (v > lim || v < -lim) {
        sw[i] = v > 0 ? lim : -lim;
        sw[i + 3] = 0;
      }
    }
  }

  dispose(): void {
    this.glove.geometry.dispose();
    this.glove.material.dispose();
    this.root.removeFromParent();
    // Geometry and material are shared (owned by the asset set).
  }
}
