// Composition glue only: host notifications -> audio bus, cached Solo vehicle readouts -> presentation motion.
// No decoding, sim writes, network imports or allocations in pump(). Audio-disabled launches never create this.
import {
  AUDIO_EVENT_CUES,
  type EntityId,
  type EventBus,
  type EventMap,
  type RoomHost,
  type RoomHostService,
  type RoomSimEvent,
  type Tick,
  type Unsubscribe,
} from "@moon-cleanup/shared";

/**
 * Sim world events the audio EventRouter subscribes to beyond the shared catalog (its AUDIO_WORLD_EVENTS; the robot ones
 * carry the nest deposit / plot start / delivery / molt / Nest placement cues). Not exported by the audio barrel, so the
 * subset forwarded here is listed by name.
 */
const WORLD_AUDIO_EVENTS: ReadonlySet<string> = new Set([
  "robot.nest_placed",
  "robot.molted",
  "robot.delivered",
  "robot.plot_started",
  "robot.bale_dropped",
  "robot.upgraded",
  "robot.roost_resited",
  "structure.placed",
  "structure.reclaimed",
  "build.rejected",
  "machine.state_changed",
  "machine.output",
  "rail.item_delivered",
  "review.sealed",
  "brief.progress",
  "flight_plan.bought",
  "refit.bought",
  "grade.bought",
  "work_front.changed",
  "core_sample.found",
  "remote_assay.started",
  "remote_assay.completed",
  "docket.goal_done",
  "docket.completed",
  "tenure.level_up",
  "commendations.awarded",
  "commendations.spent",
  "cert.equipped",
  "final_walkthrough.beacons",
  "brief.completed",
  "closing_bonus.paid",
  "monument.tier_built",
  "convoy.recording",
  "convoy.recorded",
  "convoy.cleared",
  "convoy.started",
  "convoy.stopped",
  "convoy.arrived",
  "renewal.started",
  "renewal.cancelled",
  "renewal.ready",
  "beacon.changed",
  "benefit.applied",
  "puck_toss.thrown",
  "puck_toss.landed",
  "puck_toss.finished",
  "notice.posted",
  // Micrometeor showers (M4-21): the router's whoosh / own-hit thump never fired without these.
  "hazard.shower",
  "hazard.impact",
]);

interface Motion {
  readonly tick: number;
  readonly vehicleId: number;
  readonly kindId: string;
  readonly speed01: number;
  readonly load01: number;
  readonly workIntensity01: number;
}

/** Listener = the camera, in the sim's moon-centred metres (structural subset of the gameplay CameraRig). */
export interface AudioListenerPose {
  readonly eye: ArrayLike<number>;
  readonly forward: ArrayLike<number>;
  readonly up: ArrayLike<number>;
}

/** The open online room as the remote-vehicle audio feed sees it (structural subset of `OnlineRoom`). */
export interface RemoteVehicleAudioSource {
  readonly vehicles: {
    readonly count: number;
    /** x y z, qx qy qz qw per vehicle (sim, moon-centred m). */
    readonly pose: ArrayLike<number>;
    readonly driverSlot: ArrayLike<number>;
  };
  remoteVehicleMotion(
    i: number,
    out: {
      vehicleId: number;
      kindId: string;
      actorSlot: number | null;
      speed01: number;
      load01: number;
      workIntensity01: number;
    },
  ): void;
}

export interface AudioBridgeRemoteOptions {
  /** The open online room, or null (solo: one null check per 10 Hz pump, nothing else). */
  readonly room: () => RemoteVehicleAudioSource | null;
  /** The camera pose, or null when none exists yet. */
  readonly listener: () => AudioListenerPose | null;
}

/** Most remote vehicles voiced at once from one pump (the audio router budgets individual machines itself). */
const REMOTE_VEHICLE_VOICES = 16;

type MutableMotion = {
  -readonly [K in keyof EventMap["vehicle.motion"]]: EventMap["vehicle.motion"][K];
};

export class AudioBridge {
  private host: RoomHost | null = null;
  // Remote vehicle audio (online rooms only): scratch payload, placement and the ids voiced by the last pump.
  private readonly remoteMotion = {
    vehicleId: 0,
    kindId: "",
    actorSlot: null as number | null,
    speed01: 0,
    load01: 0,
    workIntensity01: 0,
  };
  private readonly remotePlacement = { distanceM: 0, pan: 0 };
  private readonly remotePayload: MutableMotion = {
    tick: 0 as Tick,
    vehicleId: 0 as EntityId,
    kindId: "",
    actorSlot: null,
    speed01: 0,
    load01: 0,
    workIntensity01: 0,
  } as MutableMotion;
  private remoteIds = new Float64Array(REMOTE_VEHICLE_VOICES);
  private remoteKinds: string[] = new Array<string>(REMOTE_VEHICLE_VOICES).fill("");
  private remoteCount = 0;
  private remoteNextIds = new Float64Array(REMOTE_VEHICLE_VOICES);
  private remoteNextKinds: string[] = new Array<string>(REMOTE_VEHICLE_VOICES).fill("");
  private offEvent: Unsubscribe | null = null;
  private offChange: Unsubscribe | null = null;
  private seat: EventMap["vehicle.entered"] | null = null;
  private lastMs = -Infinity;
  private moving = false;
  private lastSeatTick = -1;
  private exited = false;
  private readonly motion = {
    tick: 0,
    vehicleId: 0,
    kindId: "",
    actorSlot: 0,
    speed01: 0,
    load01: 0,
    workIntensity01: 0,
  } as {
    -readonly [K in keyof Omit<EventMap["vehicle.motion"], "placement">]: EventMap["vehicle.motion"][K];
  };

  constructor(
    private readonly bus: EventBus,
    private readonly mySlot: () => number,
    private readonly remote: AudioBridgeRemoteOptions | null = null,
  ) {}

  follow(service: RoomHostService): void {
    this.setHost(service.current);
    this.offChange = service.onChange((host) => this.setHost(host));
  }

  private setHost(host: RoomHost | null): void {
    if (host === this.host) return;
    this.offEvent?.();
    this.offEvent = null;
    this.endSeat();
    this.stopRemoteVehicles();
    this.host = host;
    this.lastMs = -Infinity;
    this.lastSeatTick = -1;
    this.exited = false;
    if (host !== null) this.offEvent = host.onEvent((event) => this.forward(event));
  }

  private forward(event: RoomSimEvent): void {
    // Only the audio catalog (plus the sim world events the router also voices): unrelated host notifications keep their
    // existing owners and delivery semantics.
    if (!Object.hasOwn(AUDIO_EVENT_CUES, event.name) && !WORLD_AUDIO_EVENTS.has(event.name as string)) return;
    if (event.name === "vehicle.entered" && event.payload.actorSlot === this.mySlot()) {
      this.seat = event.payload;
      this.lastSeatTick = event.payload.tick;
      this.exited = false;
    } else if (event.name === "vehicle.exited" && event.payload.actorSlot === this.mySlot()) {
      this.zero(event.payload.tick);
      this.seat = null;
      this.lastSeatTick = event.payload.tick;
      this.exited = true;
    }
    this.bus.emit(event.name, event.payload);
  }

  /** Called in the audio frame slot. Reads the existing worker cache at most 10 Hz. */
  pump(nowMs: number): void {
    if (nowMs - this.lastMs < 100) return;
    this.lastMs = nowMs;
    const host = this.host;
    if (host === null || host.state !== "running") {
      this.endSeat();
      this.stopRemoteVehicles();
      return;
    }
    // Solo's cache already contains the true speed, hopper and intake; an online room voices the other players'
    // Trundles from the interpolated vehicle records (placement relative to the camera).
    if (host.kind === "remote") {
      this.pumpRemoteVehicles(host.state === "running");
      return;
    }
    if (host.kind !== "local" || !("readouts" in host)) return;
    const source = host as RoomHost & { readonly readouts: { readonly vehicleMotion?: Motion | null } };
    const v = source.readouts.vehicleMotion;
    if (v === undefined) return; // no first sample yet
    // A pre-enter sample can still be cached when vehicle.entered arrives. Reliable exit notifications close the
    // seat; an old null readout must not undo a newer enter notification.
    if (v === null) return;
    // Event and readout messages use separate deliveries. Never resurrect a seat from a pre-exit cache sample.
    if (v.tick < this.lastSeatTick || (this.exited && v.tick <= this.lastSeatTick)) return;
    if (this.seat?.vehicleId !== v.vehicleId) {
      this.endSeat();
      // A restored/already-running host can be subscribed after its seat notification. Seed from authoritative cache.
      this.seat = {
        tick: v.tick as Tick,
        actorSlot: this.mySlot(),
        vehicleId: v.vehicleId as EntityId,
        kindId: v.kindId,
        seat: 0,
      };
      this.bus.emit("vehicle.entered", this.seat);
    }
    const p = this.motion;
    p.tick = v.tick as Tick;
    p.vehicleId = v.vehicleId as EntityId;
    p.kindId = v.kindId;
    p.actorSlot = this.mySlot();
    p.speed01 = v.speed01;
    p.load01 = v.load01;
    p.workIntensity01 = v.workIntensity01;
    const active = p.speed01 > 0 || p.workIntensity01 > 0;
    if (active) this.bus.emit("vehicle.motion", p);
    else if (this.moving) this.zero(p.tick);
    this.moving = active;
  }

  /** Emits a silent `vehicle.motion` (no placement) for one previously voiced remote vehicle. */
  private silenceRemote(id: number, kindId: string): void {
    const q = this.remotePayload;
    q.vehicleId = id as EntityId;
    q.kindId = kindId;
    q.actorSlot = null;
    q.speed01 = q.load01 = q.workIntensity01 = 0;
    q.placement = undefined;
    this.bus.emit("vehicle.motion", q);
  }

  private stopRemoteVehicles(): void {
    for (let k = 0; k < this.remoteCount; k++) this.silenceRemote(this.remoteIds[k]!, this.remoteKinds[k]!);
    this.remoteCount = 0;
  }

  /**
   * Online rooms: every moving remote Trundle (not the one the local player drives) becomes a placed `vehicle.motion`
   * (distance and pan against the camera). Vehicles that stopped or left interest get one silent motion so the router
   * ends their loop. Allocation-free: scratch payloads and id arrays are reused.
   */
  private pumpRemoteVehicles(running: boolean): void {
    const opts = this.remote;
    const room = opts === null || !running ? null : opts.room();
    const listener = room === null || opts === null ? null : opts.listener();
    if (room === null || listener === null) {
      if (this.remoteCount > 0) this.stopRemoteVehicles();
      return;
    }
    const veh = room.vehicles;
    const e = listener.eye;
    const f = listener.forward;
    const u = listener.up;
    // right = forward x up
    let rx = f[1]! * u[2]! - f[2]! * u[1]!;
    let ry = f[2]! * u[0]! - f[0]! * u[2]!;
    let rz = f[0]! * u[1]! - f[1]! * u[0]!;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl;
    ry /= rl;
    rz /= rl;
    const me = this.mySlot();
    const m = this.remoteMotion;
    const q = this.remotePayload;
    const place = this.remotePlacement;
    let nextN = 0;
    const n = Math.min(veh.count, REMOTE_VEHICLE_VOICES);
    for (let i = 0; i < n; i++) {
      if (veh.driverSlot[i] === me) continue; // own vehicle: the seat events and the solo-style loops own it
      room.remoteVehicleMotion(i, m);
      if (m.speed01 <= 0.02 && m.workIntensity01 <= 0.02) continue;
      const o = i * 7;
      const dx = veh.pose[o]! - e[0]!;
      const dy = veh.pose[o + 1]! - e[1]!;
      const dz = veh.pose[o + 2]! - e[2]!;
      const dist = Math.hypot(dx, dy, dz);
      place.distanceM = dist as typeof place.distanceM;
      const pan = dist > 1e-6 ? (dx * rx + dy * ry + dz * rz) / dist : 0;
      place.pan = pan < -1 ? -1 : pan > 1 ? 1 : pan;
      q.vehicleId = m.vehicleId as EntityId;
      q.kindId = m.kindId;
      q.actorSlot = m.actorSlot;
      q.speed01 = m.speed01;
      q.load01 = m.load01;
      q.workIntensity01 = m.workIntensity01;
      q.placement = place;
      this.bus.emit("vehicle.motion", q);
      this.remoteNextIds[nextN] = m.vehicleId;
      this.remoteNextKinds[nextN] = m.kindId;
      nextN++;
    }
    // Voiced last pump but not now: silence once.
    for (let k = 0; k < this.remoteCount; k++) {
      const id = this.remoteIds[k]!;
      let still = false;
      for (let j = 0; j < nextN; j++) {
        if (this.remoteNextIds[j] === id) {
          still = true;
          break;
        }
      }
      if (!still) this.silenceRemote(id, this.remoteKinds[k]!);
    }
    const ids = this.remoteIds;
    this.remoteIds = this.remoteNextIds;
    this.remoteNextIds = ids;
    const kinds = this.remoteKinds;
    this.remoteKinds = this.remoteNextKinds;
    this.remoteNextKinds = kinds;
    this.remoteCount = nextN;
  }

  private zero(tick: EventMap["vehicle.motion"]["tick"]): void {
    if (!this.moving) return;
    this.motion.tick = tick;
    this.motion.speed01 = this.motion.load01 = this.motion.workIntensity01 = 0;
    this.bus.emit("vehicle.motion", this.motion);
    this.moving = false;
  }

  private endSeat(): void {
    if (this.seat === null) return;
    this.zero(this.seat.tick);
    this.bus.emit("vehicle.exited", this.seat);
    this.seat = null;
  }

  dispose(): void {
    this.offChange?.();
    this.offEvent?.();
    this.offChange = this.offEvent = null;
    this.endSeat();
    this.stopRemoteVehicles();
    this.host = null;
  }
}
