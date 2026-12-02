// Vehicle kit presenter (M2-W3): draws the authored Skiff, Carryall, Bulldust and Behemoth kits (app/vehicle-kits.ts) from
// the sim's fleet read-out (sim-host/readouts.ts, every active vehicle at 10 Hz). The own driven vehicle uses the predicted
// drive pose instead (full frame rate); the other poses are smoothed between read-outs. The Trundle keeps its own
// presenter (trundle-wiring.ts). Presentation only: nothing here decides gameplay. Each kit is pooled: the library's kit is
// instance 0 and `VehicleKit.clone()` makes more on demand (up to MAX_PER_KIND per kind), so several vehicles of one kind
// draw. Other players' vehicles in an online room come from the room's interpolated vehicle records (OnlineRoom.vehicles,
// kind from `remoteVehicleMotion`), mapped onto the same fleet layout as the local read-out.
//
// Hopper tip: FLEET_TIP (0..1 over the tip time) raises the front of the hinged hopper (Behemoth) or bed (Carryall); kits
// with no hinge (Skiff, Bulldust: the hopper is part of the body mesh) pitch the whole body slightly instead. The sim clears
// the hopper and resets the tip on `vehicle.hopper_unloaded`; the presenter holds the tilt and drains the dust fill for a
// moment on that event so the dump reads. Online the wire carries no tip progress (see the report), only the fill.

import type { ClientModule, EventBus, FrameInfo, ModuleContext, RoomHost, Unsubscribe } from "@moon-cleanup/shared";
import type { GameplayModule, RenderMapper } from "../gameplay";
import { trundleBasis, type VehicleKit, type VehicleKitId } from "../visuals/vfx/vehicles";
import { Euler, Matrix4, Vector3, type Object3D } from "three/webgpu";
import { KIT_SUSPENSION, VehicleSuspension } from "../animation/vehicle-suspension";
import {
  FLEET_DRIVER,
  FLEET_FLAGS,
  FLEET_FX,
  FLEET_FY,
  FLEET_FZ,
  FLEET_HEIGHT,
  FLEET_HOPPER,
  FLEET_ID,
  FLEET_PX,
  FLEET_PY,
  FLEET_PZ,
  FLEET_SPEED,
  FLEET_STEER,
  FLEET_STRIDE,
  FLEET_TIP,
  FLEET_WORK,
} from "../sim-host/messages";
import type { RemoteVehicleAudioMotion } from "./online-room";
import type { ClientServices } from "./services";
import type { VehicleKitLibrary } from "./vehicle-kits";

/** The fleet read-out of the local host (structurally `HostReadouts`). */
export interface FleetReadoutsView {
  readonly fleet?: readonly number[] | undefined;
  readonly fleetKinds?: readonly string[] | undefined;
}

/** The online room as far as the kit presenter reads it (structurally `OnlineRoom`). */
export interface RemoteKitSource {
  readonly vehicles: {
    readonly count: number;
    readonly entityId: ArrayLike<number>;
    /** x y z, qx qy qz qw per vehicle (sim, moon-centred m; body forward is -Z). */
    readonly pose: ArrayLike<number>;
    readonly speedMps: ArrayLike<number>;
    readonly steer: ArrayLike<number>;
    /** Bit 0 lights, 1 boost, 2 intake, bits 3..6 hopper level (0..15). */
    readonly flags: ArrayLike<number>;
    readonly driverSlot: ArrayLike<number>;
  };
  /** Kind id of remote vehicle `i` (and its work intensity) into `out`. */
  remoteVehicleMotion(i: number, out: RemoteVehicleAudioMotion): void;
}

/** `vehicle.<id>` -> kit (the Trundle has none: its own presenter draws it). */
export function kitIdOfKind(kindId: string): VehicleKitId | null {
  switch (kindId) {
    case "vehicle.skiff":
      return "skiff";
    case "vehicle.carryall":
      return "carryall";
    case "vehicle.bulldust":
      return "bulldust";
    case "vehicle.behemoth":
      return "behemoth";
    default:
      return null;
  }
}

const KIT_IDS = ["skiff", "carryall", "bulldust", "behemoth"] as const;
const TAU = Math.PI * 2;
/** Fallback radii (m) when a kit reports none (the real ones come from the GLB geometry: `VehicleKit.radii`). */
const WHEEL_RADIUS_M: Readonly<Record<string, number>> = {
  wheel: 0.45,
  roadwheel: 0.5,
  sprocket: 0.6,
  roller: 0.4,
};
const TREAD_PITCH_M = 0.45;
const MAX_STEER_RAD = 0.45;
const SNAP_DISTANCE_M = 8;
const POSE_RATE_PER_S = 18;
/** Steering smoothing: critically damped spring natural frequency (rad/s); ~0.25 s to settle on a new read-out. */
const STEER_OMEGA = 16;
/** Ground speed smoothing for the remote / auto-driven path (1/s): rate of the displayed speed toward the pose motion. */
const SPEED_RATE_PER_S = 10;
/** Most instances of one kit drawn at once (a room holds at most FLEET_MAX vehicles; online up to 16). */
const MAX_PER_KIND = 8;
/** How long the tilt is held and the fill drained after `vehicle.hopper_unloaded` (s). */
const UNLOAD_HOLD_S = 1;
const UNLOAD_DRAIN_PER_S = 1.25;
/** Whole-body nose-up pitch (rad) at full tip for kits without a hinged hopper. */
const BODY_TIP_PITCH_RAD = 0.07;
const REMOTE_MAX = 16;

interface Track {
  px: number;
  py: number;
  pz: number;
  fx: number;
  fy: number;
  fz: number;
  odometer: number;
  head: number;
  seen: boolean;
  /** Smoothed tip 0..1, displayed hopper fill, last non-empty fill, unload hold left (s). */
  tip: number;
  fill: number;
  lastFill: number;
  unload: number;
  /** Remote only: previous wire position and last travel sign (the wire speed is unsigned). */
  wx: number;
  wy: number;
  wz: number;
  hasWire: boolean;
  sign: number;
  stamp: number;
  /** Lunar suspension visuals (M4-23): slope tilt, body spring, landing rebound. */
  susp: VehicleSuspension;
  /** Displayed steer (-1..1) and its rate: critically damped toward the 10 Hz read-out. */
  steer: number;
  steerV: number;
  /** Displayed signed ground speed (m/s) for the non-own path (from the smoothed pose motion). */
  speed: number;
}

/**
 * One exact critically damped step of `x` toward `target` (velocity `v`, natural frequency `w`), returns the new x and
 * writes the new velocity into `out[0]`. Overshoot-free for any dt. Pure.
 */
export function criticalStep(x: number, v: number, target: number, w: number, dt: number, out: Float64Array): number {
  const x0 = x - target;
  const tmp = (v + w * x0) * dt;
  const e = Math.exp(-w * dt);
  out[0] = (v - w * tmp) * e;
  return target + (x0 + tmp) * e;
}

export interface DrivenPose {
  readonly px: number;
  readonly py: number;
  readonly pz: number;
  readonly fx: number;
  readonly fy: number;
  readonly fz: number;
  readonly speed: number;
}

export class VehicleKitPresenter {
  private readonly tracks = new Map<number, Track>();
  private readonly src = new Float64Array(3);
  private readonly pos = new Float64Array(3);
  private readonly dir = new Float64Array(3);
  private readonly up = new Float64Array(3);
  private readonly basis = new Float64Array(9);
  private readonly right = new Vector3();
  private readonly upV = new Vector3();
  private readonly fwdV = new Vector3();
  private readonly posV = new Vector3();
  private readonly m = new Matrix4();
  private readonly pitchM = new Matrix4();
  private readonly suspM = new Matrix4();
  private readonly suspE = new Euler(0, 0, 0, "XYZ");
  private readonly cdOut = new Float64Array(1);
  /** Settings > Reduce motion: no body spring or kicks (slope tilt stays). */
  reducedMotion: () => boolean = () => false;
  /** Instances of each kit; index 0 is the library's own kit, the rest are clones. */
  private readonly pools: Record<VehicleKitId, VehicleKit[]> = { skiff: [], carryall: [], bulldust: [], behemoth: [] };
  private readonly used: Record<VehicleKitId, number> = { skiff: 0, carryall: 0, bulldust: 0, behemoth: 0 };
  private world: Object3D | null = null;
  private frameNo = 0;
  /** One remote vehicle laid out as a fleet row, so the local and the online paths share `drive`. */
  private readonly row = new Float64Array(FLEET_STRIDE);
  private readonly motion: RemoteVehicleAudioMotion = {
    vehicleId: 0,
    kindId: "",
    actorSlot: null,
    speed01: 0,
    load01: 0,
    workIntensity01: 0,
  };

  constructor(
    private readonly library: VehicleKitLibrary,
    private readonly mapper: RenderMapper,
    private readonly fleet: () => FleetReadoutsView | null,
    /** Predicted pose of the own driven vehicle (full frame rate), or null on foot / passenger. */
    private readonly driven: () => DrivenPose | null,
    private readonly ownSlot: () => number,
    /** The open online room, or null (solo / not joined). */
    private readonly remote: () => RemoteKitSource | null = () => null,
  ) {}

  attach(world: Object3D): void {
    this.world = world;
  }

  /** `vehicle.hopper_unloaded`: hold the tip and drain the fill so the dump reads (no effect for unknown ids). */
  noteUnloaded(vehicleId: number): void {
    const t = this.tracks.get(vehicleId);
    if (t === undefined) return;
    t.unload = UNLOAD_HOLD_S;
    t.fill = t.lastFill;
  }

  update(dt: number): void {
    const world = this.world;
    if (world === null) return;
    this.frameNo++;
    for (const id of KIT_IDS) this.used[id] = 0;
    const view = this.fleet();
    const fleet = view?.fleet;
    const kinds = view?.fleetKinds;
    if (fleet !== undefined && kinds !== undefined) {
      const n = Math.min(kinds.length, Math.floor(fleet.length / FLEET_STRIDE));
      for (let i = 0; i < n; i++) {
        const id = kitIdOfKind(kinds[i]!);
        if (id === null) continue;
        const kit = this.acquire(id, world);
        if (kit !== null) this.drive(kit, fleet, i * FLEET_STRIDE, dt);
      }
    }
    const room = this.remote();
    if (room !== null) this.updateRemote(room, world, dt);
    for (const id of KIT_IDS) {
      const pool = this.pools[id];
      for (let k = this.used[id]; k < pool.length; k++) {
        const kit = pool[k]!;
        if (kit.root.parent === null) continue;
        if (k === 0) this.library.despawn(id);
        else kit.root.removeFromParent();
      }
    }
    if (this.tracks.size > 48)
      for (const [key, t] of this.tracks) if (t.stamp !== this.frameNo) this.tracks.delete(key);
  }

  dispose(): void {
    for (const id of KIT_IDS) {
      const pool = this.pools[id];
      this.library.despawn(id);
      for (let k = 1; k < pool.length; k++) {
        pool[k]!.root.removeFromParent();
        pool[k]!.dispose();
      }
      pool.length = 0;
    }
    this.tracks.clear();
    this.world = null;
  }

  /** The next free instance of a kit (cloned on first need), mounted in the world; null when the kit is unavailable. */
  private acquire(id: VehicleKitId, world: Object3D): VehicleKit | null {
    const pool = this.pools[id];
    const n = this.used[id];
    if (n >= MAX_PER_KIND) return null;
    let kit = pool[n];
    if (kit === undefined) {
      if (n === 0) {
        kit = this.library.get(id) ?? undefined;
        if (kit === undefined) return null;
      } else {
        kit = pool[0]!.clone();
      }
      pool[n] = kit;
    }
    this.used[id] = n + 1;
    if (kit.root.parent === null) {
      if (n === 0) this.library.spawn(id, world);
      else world.add(kit.root);
    }
    return kit;
  }

  private trackOf(vehicleId: number): Track {
    let t = this.tracks.get(vehicleId);
    if (t === undefined) {
      t = {
        px: 0,
        py: 0,
        pz: 0,
        fx: 1,
        fy: 0,
        fz: 0,
        odometer: 0,
        head: 0,
        seen: false,
        tip: 0,
        fill: 0,
        lastFill: 0,
        unload: 0,
        wx: 0,
        wy: 0,
        wz: 0,
        hasWire: false,
        sign: 1,
        stamp: 0,
        susp: new VehicleSuspension(KIT_SUSPENSION),
        steer: 0,
        steerV: 0,
        speed: 0,
      };
      t.susp.seed = vehicleId;
      this.tracks.set(vehicleId, t);
    }
    t.stamp = this.frameNo;
    return t;
  }

  /** Other players' vehicles from the room's interpolated records, as fleet rows. */
  private updateRemote(room: RemoteKitSource, world: Object3D, dt: number): void {
    const veh = room.vehicles;
    const n = Math.min(veh.count, REMOTE_MAX);
    const row = this.row;
    for (let i = 0; i < n; i++) {
      room.remoteVehicleMotion(i, this.motion);
      const id = kitIdOfKind(this.motion.kindId);
      if (id === null) continue; // Trundles: RemoteTrundles draws them
      const kit = this.acquire(id, world);
      if (kit === null) continue;
      const o = i * 7;
      const px = veh.pose[o]!;
      const py = veh.pose[o + 1]!;
      const pz = veh.pose[o + 2]!;
      const qx = veh.pose[o + 3]!;
      const qy = veh.pose[o + 4]!;
      const qz = veh.pose[o + 5]!;
      const qw = veh.pose[o + 6]!;
      // Body forward of the wire quaternion is -Z (as the sim snapshot).
      const fx = -2 * (qx * qz + qw * qy);
      const fy = -2 * (qy * qz - qw * qx);
      const fz = -(1 - 2 * (qx * qx + qy * qy));
      const entity = veh.entityId[i]!;
      const t = this.trackOf(entity);
      let speed = Math.abs(veh.speedMps[i]!);
      if (t.hasWire) {
        const along = (px - t.wx) * fx + (py - t.wy) * fy + (pz - t.wz) * fz;
        if (Math.abs(along) > 1e-4) t.sign = along >= 0 ? 1 : -1;
      }
      t.wx = px;
      t.wy = py;
      t.wz = pz;
      t.hasWire = true;
      speed *= t.sign;
      const flags = veh.flags[i]!;
      row[FLEET_ID] = entity;
      row[FLEET_PX] = px;
      row[FLEET_PY] = py;
      row[FLEET_PZ] = pz;
      row[FLEET_FX] = fx;
      row[FLEET_FY] = fy;
      row[FLEET_FZ] = fz;
      row[FLEET_SPEED] = speed;
      row[FLEET_STEER] = veh.steer[i]!;
      row[FLEET_HOPPER] = ((flags >>> 3) & 15) / 15;
      row[FLEET_TIP] = 0;
      row[FLEET_DRIVER] = veh.driverSlot[i]!;
      row[FLEET_FLAGS] = (flags & 1) | ((flags & 4) !== 0 ? 2 : 0) | ((flags & 2) !== 0 ? 4 : 0);
      row[FLEET_HEIGHT] = 0;
      row[FLEET_WORK] = this.motion.workIntensity01;
      this.drive(kit, row, 0, dt);
    }
  }

  private drive(kit: VehicleKit, f: ArrayLike<number>, o: number, dt: number): void {
    const vehicleId = f[o + FLEET_ID]!;
    const t = this.trackOf(vehicleId);
    let speed = f[o + FLEET_SPEED]!;
    const own = f[o + FLEET_DRIVER] === this.ownSlot() ? this.driven() : null;
    const ox = t.px;
    const oy = t.py;
    const oz = t.pz;
    const wasSeen = t.seen;
    let snapped = !wasSeen;
    if (own !== null) {
      // A jump of the own pose (respawn, relay, recall) snaps like a far read-out.
      if (wasSeen && Math.hypot(own.px - t.px, own.py - t.py, own.pz - t.pz) > SNAP_DISTANCE_M) {
        t.susp.reset();
        snapped = true;
      }
      t.px = own.px;
      t.py = own.py;
      t.pz = own.pz;
      t.fx = own.fx;
      t.fy = own.fy;
      t.fz = own.fz;
      speed = own.speed;
      t.speed = speed;
      t.seen = true;
    } else {
      const tx = f[o + FLEET_PX]!;
      const ty = f[o + FLEET_PY]!;
      const tz = f[o + FLEET_PZ]!;
      const far = Math.hypot(tx - t.px, ty - t.py, tz - t.pz) > SNAP_DISTANCE_M;
      const k = !t.seen || far ? 1 : 1 - Math.exp(-POSE_RATE_PER_S * dt);
      if (far) {
        t.susp.reset();
        snapped = true;
      }
      t.px += (tx - t.px) * k;
      t.py += (ty - t.py) * k;
      t.pz += (tz - t.pz) * k;
      t.fx += (f[o + FLEET_FX]! - t.fx) * k;
      t.fy += (f[o + FLEET_FY]! - t.fy) * k;
      t.fz += (f[o + FLEET_FZ]! - t.fz) * k;
      t.seen = true;
      // Displayed speed from the smoothed pose motion (the read-out speed steps at 10 Hz): wheels, squat and dive then
      // follow what the eye sees. Signed by the heading.
      if (!snapped && dt > 0) {
        const fl = Math.hypot(t.fx, t.fy, t.fz) || 1;
        const v = ((t.px - ox) * t.fx + (t.py - oy) * t.fy + (t.pz - oz) * t.fz) / fl / dt;
        t.speed += (v - t.speed) * (1 - Math.exp(-SPEED_RATE_PER_S * dt));
      } else t.speed = speed;
      speed = t.speed;
    }
    // Steering: critically damped toward the read-out (no 10 Hz steps); a snap jumps straight to it.
    const steerRead = f[o + FLEET_STEER]!;
    if (snapped) {
      t.steer = steerRead;
      t.steerV = 0;
    } else {
      t.steer = criticalStep(t.steer, t.steerV, steerRead, STEER_OMEGA, dt, this.cdOut);
      t.steerV = this.cdOut[0]!;
    }
    // Hopper tip and dust fill (see the header comment).
    const fillRead = f[o + FLEET_HOPPER]!;
    let tipTarget: number;
    if (t.unload > 0) {
      t.unload -= dt;
      t.fill = Math.max(0, t.fill - UNLOAD_DRAIN_PER_S * dt);
      tipTarget = 1;
    } else {
      t.fill = fillRead;
      if (fillRead > 0.001) t.lastFill = fillRead;
      const x = Math.min(1, Math.max(0, f[o + FLEET_TIP]!));
      tipTarget = x * x * (3 - 2 * x);
    }
    t.tip += (tipTarget - t.tip) * (1 - Math.exp(-(tipTarget > t.tip ? 7 : 3) * dt));
    const height = f[o + FLEET_HEIGHT]!;
    // Suspension from the placed chassis point (air height included, so jumps read as free fall and a landing).
    const susp = t.susp;
    susp.reduced = this.reducedMotion();
    const lift = height > 0 ? height / (Math.hypot(t.px, t.py, t.pz) || 1) : 0;
    susp.step(t.px * (1 + lift), t.py * (1 + lift), t.pz * (1 + lift), t.fx, t.fy, t.fz, speed, dt);
    this.place(kit, t, height, kit.hasTip ? 0 : -BODY_TIP_PITCH_RAD * t.tip);
    // Rolling distance: the own vehicle's predicted speed, otherwise the speed of the drawn (smoothed) motion, so wheel
    // and tread spin match the ground the eye sees. No spin on a snap.
    const dist = snapped ? 0 : speed * dt;
    t.odometer += dist;
    this.animate(kit, t, f, o, dist, dt);
  }

  private place(kit: VehicleKit, t: Track, height: number, pitch: number): void {
    this.src[0] = t.px;
    this.src[1] = t.py;
    this.src[2] = t.pz;
    this.mapper.point(this.src, 0, this.pos, 0);
    this.src[0] = t.fx;
    this.src[1] = t.fy;
    this.src[2] = t.fz;
    this.mapper.direction(this.src, 0, this.dir, 0);
    const rl = Math.hypot(t.px, t.py, t.pz) || 1;
    this.src[0] = t.px / rl;
    this.src[1] = t.py / rl;
    this.src[2] = t.pz / rl;
    this.mapper.direction(this.src, 0, this.up, 0);
    const b = this.basis;
    trundleBasis(this.dir[0]!, this.dir[1]!, this.dir[2]!, this.up[0]!, this.up[1]!, this.up[2]!, b);
    this.right.set(b[0]!, b[1]!, b[2]!);
    this.upV.set(b[3]!, b[4]!, b[5]!);
    this.fwdV.set(b[6]!, b[7]!, b[8]!);
    this.posV.set(this.pos[0]!, this.pos[1]!, this.pos[2]!).addScaledVector(this.upV, Math.max(0, height));
    this.m.makeBasis(this.right, this.upV, this.fwdV).setPosition(this.posV);
    if (pitch !== 0) this.m.multiply(this.pitchM.makeRotationX(pitch));
    // Slope tilt plus the sprung body (kits are one rigid root: the body spring moves the whole kit, kept small).
    const s = t.susp;
    const sp = s.slopePitch + s.pitch + s.bumpPitch;
    const sr = s.slopeRoll + s.roll + s.bumpRoll;
    const sh = s.heave + s.bumpHeave;
    if (sp !== 0 || sr !== 0 || sh !== 0) {
      this.suspM.makeRotationFromEuler(this.suspE.set(sp, 0, sr, "XYZ"));
      this.suspM.elements[13] = sh;
      this.m.multiply(this.suspM);
    }
    const root = kit.root;
    root.matrixAutoUpdate = false;
    root.matrix.copy(this.m);
    root.matrixWorldNeedsUpdate = true;
    root.visible = true;
  }

  private animate(kit: VehicleKit, t: Track, f: ArrayLike<number>, o: number, dist: number, dt: number): void {
    const flags = f[o + FLEET_FLAGS]!;
    const steer = t.steer;
    const work = f[o + FLEET_WORK]!;
    // Rolling parts turn with the ground speed (a forward roll is +X rotation).
    for (const name in kit.instanced) {
      if (name === "tread") continue;
      const spins = kit.instanced[name]!;
      const radius = kit.radii[name] ?? WHEEL_RADIUS_M[name] ?? 0.45;
      const intake = name === "roller";
      const delta = intake ? (flags & 2 ? 4 + work * 12 : 0) * dt : dist / radius;
      for (const g of spins) g.rotation.x = (g.rotation.x + delta) % TAU;
    }
    // Front wheel pair steers (Skiff, Carryall, Bulldust front axle).
    for (const [name, group] of kit.steers) {
      if (name.endsWith("_fl") || name.endsWith("_fr")) group.rotation.y = steer * MAX_STEER_RAD;
    }
    const rear = kit.nodes.get("rear_group");
    if (rear !== undefined) rear.rotation.y = -steer * 0.3;
    // Behemoth tracks: lower runs go -Z while the hull rolls +Z, upper runs +Z (kit contract).
    const treads = kit.instanced["tread"];
    if (treads !== undefined) {
      const phase = ((t.odometer % TREAD_PITCH_M) + TREAD_PITCH_M) % TREAD_PITCH_M;
      for (const g of treads) g.position.z = g.name.includes("upper") ? phase : -phase;
    }
    // Head: down while the intake works, raised otherwise (Behemoth).
    const head = kit.nodes.get("head_group");
    if (head !== undefined) {
      const target = flags & 2 ? 0 : -0.5;
      t.head += (target - t.head) * (1 - Math.exp(-6 * dt));
      head.rotation.x = t.head;
    }
    kit.setTip(t.tip);
    kit.setLamps((flags & 1) !== 0);
    kit.setDustFill(t.fill);
  }
}

/** Remote players' vehicles: the open online room (null in solo). */
export type RemoteKitRoom = () => RemoteKitSource | null;

/** Gameplay module wrapper: runs the presenter in the gameplay slot (after gameplay, before visuals / render). */
export function withVehicleKits(
  inner: ClientModule<ClientServices>,
  library: VehicleKitLibrary,
  gameplay: GameplayModule,
  mapper: RenderMapper,
  host: () => RoomHost | null,
  ownSlot: () => number,
  /** Optional: the online room, to draw other players' Skiff / Carryall / Bulldust / Behemoth (`() => online.current`). */
  remoteRoom?: RemoteKitRoom,
): ClientModule<ClientServices> {
  let presenter: VehicleKitPresenter | null = null;
  let offUnload: Unsubscribe | null = null;
  const fleet = (): FleetReadoutsView | null => {
    const h = host();
    return h !== null && h.kind === "local" && "readouts" in h ? (h as { readouts: FleetReadoutsView }).readouts : null;
  };
  const drivenOut = { px: 0, py: 0, pz: 0, fx: 1, fy: 0, fz: 0, speed: 0 };
  const driven = (): DrivenPose | null => {
    if (!(gameplay.drive.isActive || gameplay.drive.engaged)) return null;
    const v = gameplay.drive.vehiclePose;
    drivenOut.px = v.px;
    drivenOut.py = v.py;
    drivenOut.pz = v.pz;
    drivenOut.fx = v.fx;
    drivenOut.fy = v.fy;
    drivenOut.fz = v.fz;
    drivenOut.speed = v.speed;
    return drivenOut;
  };
  return {
    id: inner.id,
    init: async (ctx: ModuleContext<ClientServices>) => {
      await inner.init(ctx);
      const next = new VehicleKitPresenter(library, mapper, fleet, driven, ownSlot, remoteRoom);
      next.attach(ctx.services.get("sceneRoots").world);
      next.reducedMotion = () => gameplay.rig.settings.reducedMotion;
      presenter = next;
      const bus: EventBus = ctx.services.get("eventBus");
      offUnload = bus.on("vehicle.hopper_unloaded", (p) => next.noteUnloaded(p.vehicleId));
    },
    update: (frame: FrameInfo) => {
      inner.update(frame);
      presenter?.update(frame.dt);
    },
    ...(inner.resize !== undefined ? { resize: inner.resize.bind(inner) } : {}),
    dispose: () => {
      offUnload?.();
      offUnload = null;
      presenter?.dispose();
      presenter = null;
      inner.dispose();
    },
  };
}
