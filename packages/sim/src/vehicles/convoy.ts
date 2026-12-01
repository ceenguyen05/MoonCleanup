// Carryall Convoy (Review 2 feature `carryall_convoy`; progression-and-economy "record a route once; a Carryall then
// shuttles Puck Stacks or Bales along it"). A driver records the Carryall's path as waypoint plots (`convoy_record`);
// `convoy_run` makes the undriven Carryall drive itself along the route: it loads loose cargo at the first point (load
// end), drives to the last point (unload end), lays the cargo down, and drives back, until stopped, driven, stored or
// stuck. Routes are saved in CustomProgressionState `convoyRoutes` (owned by the Brightside controller; this class keeps
// only runtime). Deterministic: integer plot waypoints, no transcendental steering, ascending route order.
// Cost: zero work without a running route or a recording; per running route O(1) per tick plus a nearest-loose-cargo
// scan every `cargoIntervalS` while dwelling at an end.

import type {
  ConvoyRecordIntent,
  ConvoyRouteState,
  ConvoyRunIntent,
  ConvoyStopReason,
  CustomProgressionRejectReason,
  CustomProgressionResult,
  CustomProgressionTuning,
  EntityId,
  PlotGrid,
  PlotId,
  SimEventMap,
  SimEventName,
  Tick,
} from "@moon-cleanup/shared";
import { CONVOY_MAX_POINTS, CONVOY_MAX_ROUTES, MAX_PLAYERS_PER_ROOM } from "@moon-cleanup/shared";
import { VEHICLE_ENTITY_ID_BASE, type RoomVehicles, type VehicleHost } from "./room-vehicles";
import { vehicleBasis } from "./vehicle";

/** Vehicle kind that may run a Convoy (naming bible id). */
export const CONVOY_KIND_ID = "vehicle.carryall";
/** `convoy_run` with vehicleId -1 picks the nearest routed Carryall within this distance of the actor, metres. */
export const CONVOY_PICK_RADIUS_M = 30;
/** Arrival radius at a route end with exact recorded ends (`ConvoyRouteState.ends`), metres (capped by arriveRadiusM). */
export const CONVOY_END_ARRIVE_M = 2.5;

export type ConvoyTuning = NonNullable<CustomProgressionTuning["convoy"]>;

/** Used only when custom-progression.json has no `tuning.convoy` block. */
export const DEFAULT_CONVOY_TUNING: ConvoyTuning = Object.freeze({
  recordSpacingM: 25,
  minRouteM: 60,
  maxPoints: CONVOY_MAX_POINTS,
  maxRoutes: 2,
  throttle: 0.75,
  arriveRadiusM: 8,
  dwellS: 6,
  cargoIntervalS: 0.5,
  stuckS: 8,
});

export interface ConvoyHost {
  readonly tickHz: number;
  readonly moonRadiusM: number;
  readonly grid: PlotGrid;
  readonly vehicles: RoomVehicles;
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  /** Module on and feature `carryall_convoy` open. */
  featureOpen(): boolean;
  /** Saved routes (mutable; Brightside `convoyRoutes`). */
  routes(): ConvoyRouteState[];
  /** Saved routes changed. */
  markDirty(): void;
  /** Present member allowed to drive shared vehicles. */
  canDrive(slot: number): boolean;
  /** Avatar position of `slot` (metres) into `out`; false when absent. */
  avatarPos(slot: number, out: Float64Array): boolean;
  vehicleHost(): VehicleHost;
}

interface RunState {
  /** Waypoint index driven toward. */
  target: number;
  /** +1 toward the unload end, -1 toward the load end. */
  dir: number;
  /** Ticks left at a route end (0 = driving). */
  dwell: number;
  dwellEnd: "load" | "unload";
  dwellUnits: number;
  stuckTicks: number;
}

export class ConvoyController {
  readonly tuning: ConvoyTuning;
  private readonly recVehicle = new Int32Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private readonly recPoints: number[][] = [];
  private readonly recLast = new Float64Array(3 * MAX_PLAYERS_PER_ROOM);
  /** Unit direction where each slot's recording started (the exact load end). */
  private readonly recStart = new Float64Array(3 * MAX_PLAYERS_PER_ROOM);
  private readonly runs = new Map<number, RunState>();
  private readonly basis = new Float64Array(9);
  private readonly pos = new Float64Array(3);
  private recording = 0;

  constructor(tuning: ConvoyTuning | undefined) {
    const t = tuning ?? DEFAULT_CONVOY_TUNING;
    this.tuning = Object.freeze({
      ...t,
      maxPoints: Math.max(2, Math.min(CONVOY_MAX_POINTS, t.maxPoints)),
      maxRoutes: Math.max(1, Math.min(CONVOY_MAX_ROUTES, t.maxRoutes)),
    });
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) this.recPoints.push([]);
  }

  /** Any member is recording (the room skips the step otherwise). */
  get isRecordingAny(): boolean {
    return this.recording > 0;
  }

  /** Slot is recording (UI). */
  isRecording(slot: number): boolean {
    return this.recVehicle[slot]! >= 0;
  }

  /** Waypoints recorded so far by `slot` (UI). */
  recordedPoints(slot: number): number {
    return this.recPoints[slot]?.length ?? 0;
  }

  apply(
    actor: number,
    intent: ConvoyRecordIntent | ConvoyRunIntent,
    tick: number,
    host: ConvoyHost,
  ): CustomProgressionResult {
    const requestId = intent.requestId;
    const no = (code: CustomProgressionRejectReason): CustomProgressionResult => ({ requestId, ok: false, code });
    if (!host.featureOpen()) return no("module_off");
    if (!(actor >= 0 && actor < MAX_PLAYERS_PER_ROOM) || !host.canDrive(actor)) return no("not_allowed");
    const V = host.vehicles;
    if (intent.kind === "convoy_record") {
      let idx = intent.vehicleId < 0 ? V.driving[actor]! : intent.vehicleId - VEHICLE_ENTITY_ID_BASE;
      if (intent.action === "clear") {
        if (idx < 0) idx = this.recVehicle[actor]!;
        const routes = host.routes();
        const k = routes.findIndex((r) => r.vehicleId === VEHICLE_ENTITY_ID_BASE + idx);
        if (k < 0) return no("no_route");
        if (routes[k]!.running) this.stop(idx, actor, "cleared", tick, host);
        routes.splice(k, 1);
        host.markDirty();
        host.emit("convoy.cleared", {
          tick: tick as Tick,
          actorSlot: actor,
          vehicleId: (VEHICLE_ENTITY_ID_BASE + idx) as EntityId,
        });
        return { requestId, ok: true };
      }
      if (intent.action === "start") {
        if (idx < 0 || V.driving[actor] !== idx) return no("not_driving");
        const v = V.store.vehicles[idx];
        if (!v?.active || V.tuning.kinds[v.kindCode]?.id !== CONVOY_KIND_ID) return no("invalid_target");
        if (this.recVehicle[actor]! >= 0) return no("busy");
        this.recVehicle[actor] = idx;
        this.recording++;
        const pts = this.recPoints[actor]!;
        pts.length = 0;
        this.sample(actor, v.px, v.py, v.pz, host, true);
        this.recStart[3 * actor] = this.recLast[3 * actor]!;
        this.recStart[3 * actor + 1] = this.recLast[3 * actor + 1]!;
        this.recStart[3 * actor + 2] = this.recLast[3 * actor + 2]!;
        host.emit("convoy.recording", {
          tick: tick as Tick,
          actorSlot: actor,
          vehicleId: (VEHICLE_ENTITY_ID_BASE + idx) as EntityId,
        });
        return { requestId, ok: true };
      }
      // finish
      if (this.recVehicle[actor]! < 0) return no("no_route");
      const code = this.finish(actor, tick, host);
      return code === null ? { requestId, ok: true } : no(code);
    }
    // convoy_run
    const routes = host.routes();
    let idx = intent.vehicleId - VEHICLE_ENTITY_ID_BASE;
    if (intent.vehicleId < 0) idx = this.nearestRouted(actor, host);
    const route = routes.find((r) => r.vehicleId === VEHICLE_ENTITY_ID_BASE + idx);
    if (route === undefined) return no("no_route");
    if (!intent.run) {
      if (!route.running) return { requestId, ok: true };
      this.stop(idx, actor, "requested", tick, host);
      return { requestId, ok: true };
    }
    const v = V.store.vehicles[idx];
    if (!v?.active) return no("invalid_target");
    if (v.driverSlot >= 0 || route.running) return no("busy");
    route.running = true;
    host.markDirty();
    this.runs.set(idx, this.freshRun(route, v.px, v.py, v.pz, host));
    host.emit("convoy.started", { tick: tick as Tick, actorSlot: actor, vehicleId: route.vehicleId as EntityId });
    return { requestId, ok: true };
  }

  /** A member left: drop their recording. Running routes keep running (room-owned machines). */
  removeSlot(slot: number): void {
    if (this.recVehicle[slot]! >= 0) {
      this.recVehicle[slot] = -1;
      this.recording--;
      this.recPoints[slot]!.length = 0;
    }
  }

  /** After a restore: runtime is rebuilt lazily from the saved routes. */
  resetRuntime(): void {
    this.runs.clear();
    this.recVehicle.fill(-1);
    this.recording = 0;
  }

  /** Before the vehicles step: recordings sample, running routes fill their autopilot intents. */
  step(tick: number, host: ConvoyHost): void {
    const V = host.vehicles;
    if (this.recording > 0) {
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
        const idx = this.recVehicle[s]!;
        if (idx < 0) continue;
        const v = V.store.vehicles[idx];
        if (!v?.active || V.driving[s] !== idx) {
          // Left the seat: keep what was driven when it is a valid route, else drop it.
          if (this.finish(s, tick, host) !== null) this.removeSlot(s);
          continue;
        }
        this.sample(s, v.px, v.py, v.pz, host, false);
        if (this.recPoints[s]!.length >= this.tuning.maxPoints && this.finish(s, tick, host) !== null)
          this.removeSlot(s);
      }
    }
    const routes = host.routes();
    for (let k = 0; k < routes.length; k++) {
      const r = routes[k]!;
      if (!r.running) continue;
      const idx = r.vehicleId - VEHICLE_ENTITY_ID_BASE;
      const v = V.store.vehicles[idx];
      if (!v?.active) {
        this.stop(idx, null, "stored", tick, host);
        continue;
      }
      if (v.driverSlot >= 0) {
        this.stop(idx, null, "driver", tick, host);
        continue;
      }
      let run = this.runs.get(idx);
      if (run === undefined) {
        run = this.freshRun(r, v.px, v.py, v.pz, host);
        this.runs.set(idx, run);
      }
      this.stepRun(idx, r, run, tick, host);
    }
  }

  private stepRun(idx: number, r: ConvoyRouteState, run: RunState, tick: number, host: ConvoyHost): void {
    const V = host.vehicles;
    const v = V.store.vehicles[idx]!;
    const t = this.tuning;
    if (run.dwell > 0) {
      V.autopilotIntent(idx, 0, 0);
      const every = Math.max(1, Math.round(t.cargoIntervalS * host.tickHz));
      if (
        run.dwell % every === 0 &&
        V.autoCargo(idx, run.dwellEnd, r.ownerSlot, tick, host.vehicleHost(), run.dwellUnits)
      ) {
        run.dwellUnits++;
      }
      run.dwell--;
      if (run.dwell === 0) {
        host.emit("convoy.arrived", {
          tick: tick as Tick,
          vehicleId: r.vehicleId as EntityId,
          end: run.dwellEnd,
          units: run.dwellUnits,
        });
        run.dwellUnits = 0;
      }
      return;
    }
    const n = r.points.length;
    if (n < 2) {
      this.stop(idx, null, "cleared", tick, host);
      return;
    }
    // Route ends park on the exact recorded spot when the route has one; inner waypoints steer to plot centres.
    const e = r.ends;
    const atEnd = e !== undefined && (run.target === 0 || run.target === n - 1);
    let cx: number;
    let cy: number;
    let cz: number;
    if (atEnd) {
      const o = run.target === 0 ? 0 : 3;
      cx = e[o]!;
      cy = e[o + 1]!;
      cz = e[o + 2]!;
    } else {
      const c = host.grid.centerDirection(r.points[run.target]! as PlotId);
      cx = c.x;
      cy = c.y;
      cz = c.z;
    }
    const R = host.moonRadiusM;
    const len = Math.sqrt(v.px * v.px + v.py * v.py + v.pz * v.pz) || 1;
    const dx = cx * len - v.px;
    const dy = cy * len - v.py;
    const dz = cz * len - v.pz;
    const b = this.basis;
    vehicleBasis(v, b);
    const up = dx * b[0]! + dy * b[1]! + dz * b[2]!;
    const tx = dx - up * b[0]!;
    const ty = dy - up * b[1]!;
    const tz = dz - up * b[2]!;
    const dist2 = tx * tx + ty * ty + tz * tz;
    const arrive = (atEnd ? Math.min(t.arriveRadiusM, CONVOY_END_ARRIVE_M) : t.arriveRadiusM) * (len / R);
    if (dist2 <= arrive * arrive) {
      const next = run.target + run.dir;
      if (next < 0 || next >= n) {
        // Route end: dwell, move cargo, turn back.
        run.dwellEnd = run.dir > 0 ? "unload" : "load";
        run.dir = -run.dir;
        run.target = Math.max(0, Math.min(n - 1, run.target + run.dir));
        run.dwell = Math.max(1, Math.round(t.dwellS * host.tickHz));
        run.dwellUnits = 0;
        run.stuckTicks = 0;
        V.autopilotIntent(idx, 0, 0);
        return;
      }
      run.target = next;
    }
    const fwd = tx * b[3]! + ty * b[4]! + tz * b[5]!;
    const right = tx * b[6]! + ty * b[7]! + tz * b[8]!;
    let steer: number;
    let throttle = t.throttle;
    if (fwd <= 0) {
      steer = right >= 0 ? 1 : -1;
      throttle *= 0.4;
    } else {
      steer = (2 * right) / (fwd + Math.abs(right));
      if (Math.abs(right) > fwd) throttle *= 0.6;
    }
    V.autopilotIntent(idx, throttle, steer);
    if (Math.abs(v.speed) < 0.3) {
      run.stuckTicks++;
      if (run.stuckTicks >= Math.round(t.stuckS * host.tickHz)) this.stop(idx, null, "stuck", tick, host);
    } else run.stuckTicks = 0;
  }

  private freshRun(r: ConvoyRouteState, px: number, py: number, pz: number, host: ConvoyHost): RunState {
    // Start toward the nearest waypoint; head for the unload end unless already there.
    const len = Math.sqrt(px * px + py * py + pz * pz) || 1;
    let best = 0;
    let bestDot = -2;
    for (let k = 0; k < r.points.length; k++) {
      const c = host.grid.centerDirection(r.points[k]! as PlotId);
      const d = (c.x * px + c.y * py + c.z * pz) / len;
      if (d > bestDot) {
        bestDot = d;
        best = k;
      }
    }
    const dir = best >= r.points.length - 1 ? -1 : 1;
    return { target: best, dir, dwell: 0, dwellEnd: "load", dwellUnits: 0, stuckTicks: 0 };
  }

  private stop(idx: number, actor: number | null, reason: ConvoyStopReason, tick: number, host: ConvoyHost): void {
    const id = VEHICLE_ENTITY_ID_BASE + idx;
    const r = host.routes().find((x) => x.vehicleId === id);
    if (r !== undefined && r.running) {
      r.running = false;
      host.markDirty();
    }
    this.runs.delete(idx);
    host.emit("convoy.stopped", { tick: tick as Tick, actorSlot: actor, vehicleId: id as EntityId, reason });
  }

  private sample(slot: number, px: number, py: number, pz: number, host: ConvoyHost, first: boolean): void {
    const len = Math.sqrt(px * px + py * py + pz * pz) || 1;
    const ux = px / len;
    const uy = py / len;
    const uz = pz / len;
    const o = 3 * slot;
    if (!first) {
      const dot = ux * this.recLast[o]! + uy * this.recLast[o + 1]! + uz * this.recLast[o + 2]!;
      // Chord length on the unit sphere times R ~ arc length for short steps (no acos on the tick path).
      const ch2 = Math.max(0, 2 - 2 * dot);
      const spacing = this.tuning.recordSpacingM / host.moonRadiusM;
      if (ch2 < spacing * spacing) return;
    }
    this.recLast[o] = ux;
    this.recLast[o + 1] = uy;
    this.recLast[o + 2] = uz;
    const p = this.pos;
    p[0] = ux;
    p[1] = uy;
    p[2] = uz;
    const plot = host.grid.plotAt({ x: ux, y: uy, z: uz });
    const pts = this.recPoints[slot]!;
    if (pts.length === 0 || pts[pts.length - 1] !== plot) pts.push(plot);
  }

  /** Stores the recording of `slot`; null on success (recording ends either way on success). */
  private finish(slot: number, tick: number, host: ConvoyHost): CustomProgressionRejectReason | null {
    const idx = this.recVehicle[slot]!;
    const pts = this.recPoints[slot]!;
    if (idx < 0) return "no_route";
    if (pts.length < 2) return "route_too_short";
    let lengthM = 0;
    for (let k = 1; k < pts.length; k++) {
      const a = host.grid.centerDirection(pts[k - 1]! as PlotId);
      const ax = a.x;
      const ay = a.y;
      const az = a.z;
      const b = host.grid.centerDirection(pts[k]! as PlotId);
      const dx = b.x - ax;
      const dy = b.y - ay;
      const dz = b.z - az;
      lengthM += Math.sqrt(dx * dx + dy * dy + dz * dz) * host.moonRadiusM;
    }
    if (lengthM < this.tuning.minRouteM) return "route_too_short";
    const routes = host.routes();
    const id = VEHICLE_ENTITY_ID_BASE + idx;
    const k = routes.findIndex((r) => r.vehicleId === id);
    if (k < 0 && routes.length >= this.tuning.maxRoutes) return "slot_full";
    // Exact ends: where recording started, and where the Carryall stands now (last sample when it is gone).
    const o = 3 * slot;
    const v = host.vehicles.store.vehicles[idx];
    let ex = this.recLast[o]!;
    let ey = this.recLast[o + 1]!;
    let ez = this.recLast[o + 2]!;
    if (v?.active) {
      const l = Math.sqrt(v.px * v.px + v.py * v.py + v.pz * v.pz) || 1;
      ex = v.px / l;
      ey = v.py / l;
      ez = v.pz / l;
    }
    const route: ConvoyRouteState = {
      vehicleId: id,
      ownerSlot: slot,
      points: pts.slice(0, this.tuning.maxPoints),
      running: false,
      ends: [this.recStart[o]!, this.recStart[o + 1]!, this.recStart[o + 2]!, ex, ey, ez],
    };
    if (k >= 0) {
      if (routes[k]!.running) this.stop(idx, slot, "cleared", tick, host);
      routes[k] = route;
    } else routes.push(route);
    host.markDirty();
    this.recVehicle[slot] = -1;
    this.recording--;
    pts.length = 0;
    host.emit("convoy.recorded", {
      tick: tick as Tick,
      actorSlot: slot,
      vehicleId: id as EntityId,
      points: route.points.length,
      lengthM: Math.round(lengthM),
    });
    return null;
  }

  private nearestRouted(actor: number, host: ConvoyHost): number {
    const p = this.pos;
    if (!host.avatarPos(actor, p)) return -1;
    let best = -1;
    let bestD = CONVOY_PICK_RADIUS_M * CONVOY_PICK_RADIUS_M;
    for (const r of host.routes()) {
      const idx = r.vehicleId - VEHICLE_ENTITY_ID_BASE;
      const v = host.vehicles.store.vehicles[idx];
      if (!v?.active) continue;
      const d = (v.px - p[0]!) ** 2 + (v.py - p[1]!) ** 2 + (v.pz - p[2]!) ** 2;
      if (d <= bestD) {
        bestD = d;
        best = idx;
      }
    }
    return best;
  }
}
