// Other players' Trundles in an online room: a pooled set of Trundle models posed from the room's interpolated vehicle
// records (OnlineRoom.vehicles), with wheel/drum spin from the wire speed, lamps from the lights flag, and the brush-drum
// spray plus sparks/vent gas shared on one grain layer and one spark layer. Presentation only; lives in the cold
// trundle-wiring chunk and costs nothing in solo (the room is null: one check per frame, nothing is built).

import { Matrix4, Vector3, type Object3D, type WebGPURenderer } from "three/webgpu";
import {
  DrumSpray,
  TRUNDLE_DRUM_FRONT_M,
  TRUNDLE_DRUM_RADIUS_M,
  TRUNDLE_WHEEL_RADIUS_M,
  TrundleFx,
  buildTrundle,
  disposeTrundle,
  trundleBasis,
  type TrundleMapper,
  type TrundleParts,
} from "../visuals/vfx/vehicles";
import { GrainLayer } from "../visuals/vfx/grains";
import { TrundleMotion } from "../animation/trundle-motion";
import { SparkLayer } from "../visuals/vfx/sparks";

/** What the renderer needs of the open room (structural subset of `OnlineRoom`). */
export interface RemoteTrundleSource {
  readonly vehicles: {
    readonly count: number;
    readonly entityId: ArrayLike<number>;
    /** x y z, qx qy qz qw per vehicle (sim, moon-centred m). */
    readonly pose: ArrayLike<number>;
    readonly speedMps: ArrayLike<number>;
    readonly flags: ArrayLike<number>;
    readonly driverSlot: ArrayLike<number>;
  };
  /** Kind of remote vehicle `i` (structural subset of `OnlineRoom.remoteVehicleMotion`). */
  remoteVehicleMotion(i: number, out: RemoteTrundleMotion): void;
}

/** Scratch the kind lookup fills (structurally `RemoteVehicleAudioMotion`). */
export interface RemoteTrundleMotion {
  vehicleId: number;
  kindId: string;
  actorSlot: number | null;
  speed01: number;
  load01: number;
  workIntensity01: number;
}

/** Most remote Trundles drawn (matches the room's per-seat vehicle records). */
const MAX_REMOTE_TRUNDLES = 16;
/** Wire flag bits (see net/remote-vehicles.ts). */
const FLAG_LIGHTS = 1;
const FLAG_INTAKE = 4;

const defaultLoad = async (): Promise<TrundleParts> =>
  (await import("../visuals/vfx/vehicles/trundle-glb")).loadTrundleGlb();

interface Entry {
  parts: TrundleParts;
  id: number;
  inUse: boolean;
  wasVisible: boolean;
  spin: number;
  /** Previous wire position and last travel sign (+1 forward / -1 reverse) for signed wheel spin. */
  prevX: number;
  prevY: number;
  prevZ: number;
  hasPrev: boolean;
  dirSign: number;
  /** Lunar suspension body, rough-ground chatter and intake spin; slope tilt skipped (the wire rotation has it). */
  readonly motion: TrundleMotion;
  readonly spray: DrumSpray;
  readonly fx: TrundleFx;
}

export class RemoteTrundles {
  /** Replace the authored-model loader (tests); null keeps the procedural model. */
  loadAuthored: (() => Promise<TrundleParts>) | null = defaultLoad;
  private readonly entries: Entry[] = [];
  private grains: GrainLayer | null = null;
  private sparks: SparkLayer | null = null;
  private world: Object3D | null = null;
  private vfx: Object3D | null = null;
  private disposed = false;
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
  private readonly motion: RemoteTrundleMotion = {
    vehicleId: 0,
    kindId: "",
    actorSlot: null,
    speed01: 0,
    load01: 0,
    workIntensity01: 0,
  };

  /** Settings > Reduce motion: no body spring, chatter or kicks on remote Trundles. */
  reducedMotion: () => boolean = () => false;
  /** Pose scratch handed to the per-entry TrundleMotion (reused every call). */
  private readonly motionPose = { px: 0, py: 0, pz: 0, fx: 0, fy: 0, fz: 1, speed: 0, work01: 0 };

  constructor(private readonly mapper: TrundleMapper) {}

  attach(world: Object3D, vfx: Object3D): void {
    this.world = world;
    this.vfx = vfx;
  }

  /** Once per rendered frame after `OnlineRoom.frame()`. `ownSlot`: the local player's actor slot (never drawn here). */
  update(dt: number, room: RemoteTrundleSource | null, ownSlot: number, renderer: WebGPURenderer | null): void {
    if (this.disposed) return;
    const veh = room === null ? null : room.vehicles;
    if (veh === null && this.entries.length === 0) return; // solo: nothing built, nothing to do
    for (let k = 0; k < this.entries.length; k++) this.entries[k]!.inUse = false;
    if (room !== null && veh !== null && this.world !== null) {
      const n = Math.min(veh.count, MAX_REMOTE_TRUNDLES);
      for (let i = 0; i < n; i++) {
        if (veh.driverSlot[i] === ownSlot) continue; // the own driven chassis is drawn by the own-Trundle presenter
        room.remoteVehicleMotion(i, this.motion);
        if (this.motion.kindId !== "vehicle.trundle") continue; // other kinds are drawn by the vehicle-kit presenter
        const e = this.entryFor(veh.entityId[i]!);
        if (e !== null) this.pose(e, veh, i, dt);
      }
    }
    for (let k = 0; k < this.entries.length; k++) {
      const e = this.entries[k]!;
      if (e.inUse || !e.wasVisible) continue;
      e.wasVisible = false;
      e.parts.root.visible = false;
      e.fx.reset();
      if (this.grains !== null) e.spray.step(this.grains.pool, dt, 0, 0, 0, 0, 0, 0, 0, 0);
    }
    const sparks = this.sparks;
    if (sparks !== null) sparks.update(dt, renderer);
    const grains = this.grains;
    if (grains !== null) {
      if (grains.pool.live() > 0) {
        grains.mesh.visible = true;
        grains.update(dt, renderer);
      } else if (grains.mesh.visible) grains.mesh.visible = false;
    }
  }

  private entryFor(id: number): Entry | null {
    let free: Entry | null = null;
    for (let k = 0; k < this.entries.length; k++) {
      const e = this.entries[k]!;
      if (e.id === id && e.wasVisible) {
        e.inUse = true;
        return e;
      }
      if (free === null && !e.inUse && !e.wasVisible) free = e;
    }
    if (free === null) {
      if (this.entries.length >= MAX_REMOTE_TRUNDLES || this.world === null) return null;
      free = this.create();
    }
    free.id = id;
    free.inUse = true;
    free.spin = 0;
    free.hasPrev = false;
    free.dirSign = 1;
    free.fx.reset();
    free.motion.reset();
    return free;
  }

  private create(): Entry {
    const parts = buildTrundle();
    parts.root.matrixAutoUpdate = false;
    parts.root.visible = false;
    this.world!.add(parts.root);
    if (this.grains === null && this.vfx !== null) {
      this.grains = new GrainLayer({ capacity: 512, seed: 17 });
      this.grains.mesh.visible = false;
      this.grains.attachTo(this.vfx);
      this.sparks = new SparkLayer({ capacity: 128, seed: 19 });
      this.sparks.attachTo(this.vfx);
    }
    const e: Entry = {
      parts,
      id: -1,
      inUse: false,
      wasVisible: false,
      spin: 0,
      prevX: 0,
      prevY: 0,
      prevZ: 0,
      hasPrev: false,
      dirSign: 1,
      motion: new TrundleMotion(),
      spray: new DrumSpray(),
      fx: new TrundleFx(),
    };
    e.motion.skipSlopeTilt = true;
    this.entries.push(e);
    if (this.loadAuthored !== null) void this.upgrade(e, this.loadAuthored);
    return e;
  }

  /** Cold path: swaps one entry's blockout for the authored GLB; any failure keeps the procedural model. */
  private async upgrade(e: Entry, load: () => Promise<TrundleParts>): Promise<void> {
    let next: TrundleParts;
    try {
      next = await load();
    } catch (error) {
      console.warn(`[remote-trundles] authored model unavailable, keeping the procedural one: ${String(error)}`);
      return;
    }
    if (this.disposed || this.world === null) {
      disposeTrundle(next);
      return;
    }
    const old = e.parts;
    next.root.matrixAutoUpdate = false;
    next.root.matrix.copy(old.root.matrix);
    next.root.matrixWorldNeedsUpdate = true;
    next.root.visible = old.root.visible;
    this.world.add(next.root);
    old.root.removeFromParent();
    disposeTrundle(old);
    e.parts = next;
  }

  private pose(e: Entry, veh: RemoteTrundleSource["vehicles"], i: number, dt: number): void {
    const o = i * 7;
    const px = veh.pose[o]!;
    const py = veh.pose[o + 1]!;
    const pz = veh.pose[o + 2]!;
    const qx = veh.pose[o + 3]!;
    const qy = veh.pose[o + 4]!;
    const qz = veh.pose[o + 5]!;
    const qw = veh.pose[o + 6]!;
    // Body axes of the wire quaternion: right = X, up = Y, forward = -Z (as the sim snapshot).
    const ux = 2 * (qx * qy - qw * qz);
    const uy = 1 - 2 * (qx * qx + qz * qz);
    const uz = 2 * (qy * qz + qw * qx);
    const fx = -2 * (qx * qz + qw * qy);
    const fy = -2 * (qy * qz - qw * qx);
    const fz = -(1 - 2 * (qx * qx + qy * qy));
    const speed = veh.speedMps[i]!;
    const flags = veh.flags[i]!;
    const work01 = (flags & FLAG_INTAKE) !== 0 && Math.abs(speed) > 0.05 ? 1 : 0;

    this.src[0] = px;
    this.src[1] = py;
    this.src[2] = pz;
    this.mapper.point(this.src, 0, this.pos, 0);
    this.src[0] = fx;
    this.src[1] = fy;
    this.src[2] = fz;
    this.mapper.direction(this.src, 0, this.dir, 0);
    this.src[0] = ux;
    this.src[1] = uy;
    this.src[2] = uz;
    this.mapper.direction(this.src, 0, this.up, 0);
    const b = this.basis;
    trundleBasis(this.dir[0]!, this.dir[1]!, this.dir[2]!, this.up[0]!, this.up[1]!, this.up[2]!, b);
    this.right.set(b[0]!, b[1]!, b[2]!);
    this.upV.set(b[3]!, b[4]!, b[5]!);
    this.fwdV.set(b[6]!, b[7]!, b[8]!);
    this.posV.set(this.pos[0]!, this.pos[1]!, this.pos[2]!);
    this.m.makeBasis(this.right, this.upV, this.fwdV).setPosition(this.posV);
    const parts = e.parts;
    parts.root.matrix.copy(this.m);
    parts.root.matrixWorldNeedsUpdate = true;
    parts.root.visible = true;
    e.wasVisible = true;
    // Rolling: the wire speed is unsigned, so the direction comes from dot(pose delta, forward); a near-zero delta
    // keeps the last sign so a stopping Trundle does not flip.
    if (e.hasPrev) {
      const along = (px - e.prevX) * fx + (py - e.prevY) * fy + (pz - e.prevZ) * fz;
      if (Math.abs(along) > 1e-4) e.dirSign = along >= 0 ? 1 : -1;
    }
    e.prevX = px;
    e.prevY = py;
    e.prevZ = pz;
    e.hasPrev = true;
    e.spin = (e.spin + (e.dirSign * Math.abs(speed) * dt) / TRUNDLE_DRUM_RADIUS_M) % (Math.PI * 2);
    parts.drumPivot.rotation.x = e.spin;
    parts.wheelPivot.rotation.x = ((e.spin * TRUNDLE_DRUM_RADIUS_M) / TRUNDLE_WHEEL_RADIUS_M) % (Math.PI * 2);
    parts.lamps.visible = (flags & FLAG_LIGHTS) !== 0;
    // Sprung body, chatter, droop and intake spin on top of the authoritative wire pose (after the drum spin is set).
    const mp = this.motionPose;
    mp.px = px;
    mp.py = py;
    mp.pz = pz;
    mp.fx = fx;
    mp.fy = fy;
    mp.fz = fz;
    mp.speed = e.dirSign * Math.abs(speed);
    mp.work01 = work01;
    e.motion.reducedMotion = this.reducedMotion();
    e.motion.update(parts, mp, dt);
    const grains = this.grains;
    const sparks = this.sparks;
    if (grains === null || sparks === null) return;
    const fl = Math.hypot(this.fwdV.x, this.fwdV.z) || 1;
    e.spray.step(
      grains.pool,
      dt,
      speed,
      work01,
      this.pos[0]! + this.fwdV.x * TRUNDLE_DRUM_FRONT_M,
      this.pos[1]! + this.fwdV.y * TRUNDLE_DRUM_FRONT_M + 0.05,
      this.pos[2]! + this.fwdV.z * TRUNDLE_DRUM_FRONT_M,
      this.fwdV.x / fl,
      this.fwdV.z / fl,
      this.pos[1]!,
    );
    e.fx.step(
      sparks.pool,
      dt,
      speed,
      work01,
      this.pos[0]!,
      this.pos[1]!,
      this.pos[2]!,
      this.fwdV.x,
      this.fwdV.y,
      this.fwdV.z,
      this.upV.x,
      this.upV.y,
      this.upV.z,
      TRUNDLE_DRUM_FRONT_M,
      this.pos[1]!,
    );
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries) {
      e.parts.root.removeFromParent();
      disposeTrundle(e.parts);
    }
    this.entries.length = 0;
    this.grains?.dispose();
    this.sparks?.dispose();
    this.grains = null;
    this.sparks = null;
  }
}
