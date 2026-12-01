// The vehicles of one room: Motor Pool purchases, calling / returning / entering / leaving a Trundle, driving it from the
// input command, vehicle strokes into the ledger, unloading the hopper at a Dump Plate (a plate against a Receiving Gate
// pays the Gate directly), snapshot / ShiftState records and the META keys of the checkpoint.
//
// Wire: no new intent kinds. Purchases ride the existing `purchase` intent (`piece.motor_pool`, `vehicle.trundle`,
// `vehicle_upgrade.<line>`); driving uses the input command (driver column of INPUT_BUTTON_MEANING: moveY throttle, moveX
// steer, jump handbrake, boost, laneLock Throttle Lock, lampCycle Running Lamps, holsterNext Wide Mouth cycle, interact
// exit). On foot, `interact` (edge)
// within reach of your Trundle's handle sits you down, and `seatSwitch` (edge; unused on foot so far) near the Motor Pool
// calls your Trundle out or sends it home. A contracts bump should name that meaning of `seatSwitch` on foot.
//
// The class is allocation-free per tick (typed stores, pooled intents); events and snapshots allocate like the room's own.

import type {
  ActorSlot,
  EntityId,
  PlayerId,
  SimEventMap,
  SimEventName,
  Tick,
  VehicleComponent,
  VehicleInfo,
} from "@moon-cleanup/shared";
import { MAX_PLAYERS_PER_ROOM } from "@moon-cleanup/shared";
import type { GameData } from "@moon-cleanup/game-data";
import type { SimConfig } from "../config/sim-config";
import { Fnv1a32, quantize } from "../math/quantize";
import type { SimGround } from "../movement/avatar";
import type { MutableStroke } from "../tools/tool";
import type { DustLedgerPort } from "../dust/ledger-port";
import { DUMP_PLATE_RADIUS_M } from "../economy/selling";
import { hopperFill01, hopperLevel4, stepVehicleIntake, VehicleIntakeOut } from "./intake";
import {
  buildMotorPool,
  buyUpgrade,
  buyVehicle,
  exitVehicle,
  MotorPoolState,
  motorPoolReturn,
  motorPoolSpawn,
  quoteUpgradeLm,
  quoteVehicleLm,
  vehicleHandlePoint,
  VehicleStore,
} from "./motor-pool";
import { RIDE_WALK_BEHIND, resolveVehicleTuning, VehicleBoardMods, vehicleKindOf, type VehicleTuning } from "./tuning";
import { VEHICLE_MAX_SEATS } from "./handling";
import type { CargoStore } from "../cargo/pucks";
import {
  giveCarriedUnit,
  nearestLooseUnit,
  newestCarriedCount,
  placeLooseUnit,
  takeCarriedUnit,
  takeLooseUnit,
} from "../cargo/pucks";
import type {
  VehicleCargoKind,
  VehicleEventMap,
  VehicleEventName,
  VehicleRejectReason,
  VehicleSimEvent,
} from "./intents";
import {
  fillVehicleIntent,
  GEAR_LOCKED,
  refreshVehicleStats,
  hashVehicle,
  stepVehicle,
  VEHICLE_AIRBORNE,
  VEHICLE_GROUNDED,
  VehicleIntent,
  vehicleBasis,
  type VehicleState,
} from "./vehicle";
import type { PlotGrid } from "@moon-cleanup/shared";

/** Entity ids of vehicles: base + store index (far above cargo ids, below the outpost services). */
export const VEHICLE_ENTITY_ID_BASE = 0x7ffe0000;
/** Vehicles that can be out at once (store size; Motor Pools x vehiclesOutPerMotorPool is the real limit). */
export const MAX_VEHICLES_OUT = MAX_PLAYERS_PER_ROOM;
/** Motor Pools the shift may own. */
export const MAX_MOTOR_POOLS = 4;
/** Copies of one vehicle kind the shift may own. */
export const MAX_VEHICLE_COPIES = 8;
/** An avatar within this distance of a Motor Pool can call a vehicle out or send it home, metres. */
export const MOTOR_POOL_REACH_M = 20; // slots spawn spread +-15 m around the stand-in pool until the outpost layout exists
/** A vehicle spawns this far ahead of the avatar, metres. */
export const VEHICLE_SPAWN_AHEAD_M = 2.5;
/** A vehicle unloads at a Dump Plate within this reach of a Receiving Gate (the plate radius plus the chassis), metres. */
export const VEHICLE_DUMP_REACH_M = DUMP_PLATE_RADIUS_M + 1;
/** Unloading needs the vehicle stopped (the intake works above the same speed, so no dust arrives while it tips), m/s. */
export const VEHICLE_DUMP_MAX_SPEED_MPS = 0.05;

/** Item ids of the Motor Pool (purchase intent). */
export const MOTOR_POOL_ITEM_ID = "piece.motor_pool";

/** META key prefixes (all keys <= 64 printable ASCII, level byte 0..255). */
export const VEH_KEY_POOLS = "veh.pools";
const VEH_KEY_COPIES = "veh.cp.";
const VEH_KEY_LEVEL = "veh.lv.";
const VEH_KEY_HOPPER = "veh.h"; // veh.h0.<slot>, veh.h1.<slot>, veh.h2.<slot>: little-endian bytes of the hopper grams

export type VehicleReject = "unknown_item" | "prereq_missing" | "max_level" | "cap_reached";

/** Cargo carry META keys: veh.k0.<slot> .. veh.k2.<slot> little-endian grams aboard vehicles that went home. */
const VEH_KEY_CARGO = "veh.k";

/** What a purchase item id means to the vehicles. */
export class VehicleItem {
  /** 0 = Motor Pool, 1 = vehicle, 2 = upgrade line. */
  type = 0;
  kind = -1;
  line = -1;
}

/** What the room gives the vehicles (bound closures: private room methods stay private). */
export interface VehicleHost {
  readonly config: SimConfig;
  readonly ground: SimGround;
  readonly grid: PlotGrid;
  readonly ledger: DustLedgerPort;
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  /** True when (x, y, z) is within `reachM` of a Receiving Gate. */
  gateNear(x: number, y: number, z: number, reachM: number): boolean;
  /** Credits a dust sale at the Gate (wallet, Railshot, `cargo.sold`). */
  sellAtGate(owner: number, grams: number, tick: number): void;
  /** True when (x, y, z) stands on a Steep plot (vehicles may not enter Steep ground); absent without a Steep set. */
  steepAt?(x: number, y: number, z: number): boolean;
  /** A vehicle stroke was applied to the ledger: pay the plot events and hand the stroke to the host pool. */
  strokeApplied(stroke: MutableStroke, tick: number): void;
  /** Pucks and Puck Stacks of the room (vehicle cargo loads from / unloads into it); absent = no vehicle cargo. */
  readonly cargo?: CargoStore;
  /** Credits a trick payout to the shared wallet; returns the wallet after. Absent = tricks pay nothing. */
  creditLm?(lm: number): number;
}

export interface RoomVehiclesOptions {
  /** Vehicle ids sold (default: MVP_SCOPE.vehicleIds). Only kinds with a handling table can be driven. */
  readonly offeredKindIds: readonly string[];
  /**
   * Upgrade lines sold. Absent = every line of `vehicle-upgrades.json` (owner decision 2026-11-17: all 7 lines are in
   * scope); `[]` sells none.
   */
  readonly offeredLineIds?: readonly string[];
  /** Motor Pools the shift starts with (the MVP slice has one pre-built). */
  readonly motorPoolsBuilt: number;
  /** Motor Pool positions (unit directions); a pool beyond the list sits at the last point. */
  readonly motorPoolPoints: readonly { readonly x: number; readonly y: number; readonly z: number }[];
}

const tmp = new Float64Array(3);
/** Convoy unload: clearance behind the chassis and lateral spacing of successive drops, metres (layout, not balance). */
const CONVOY_DROP_CLEARANCE_M = 1.2;
const CONVOY_DROP_SPREAD_M = 0.9;
const basisTmp = new Float64Array(9);

export class RoomVehicles {
  readonly tuning: VehicleTuning;
  readonly pool: MotorPoolState;
  readonly store: VehicleStore;
  /** Per actor: store index of the vehicle being driven, or -1. */
  readonly driving = new Int8Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  /** Grams of dust an owner's vehicle held when it left the world (checkpoint restore, owner left); next spawn gets it. */
  readonly hopperCarry = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly defaultPools: number;
  private readonly offeredKind: Uint8Array;
  private readonly offeredLine: Uint8Array;
  private readonly poolX: Float64Array;
  private readonly poolY: Float64Array;
  private readonly poolZ: Float64Array;
  /** Driver intents by store index (filled in the driver's actor step, consumed by `step`). */
  private readonly intents: VehicleIntent[] = [];
  private readonly intakeOut = new VehicleIntakeOut();
  private readonly itemOut = new VehicleItem();
  /**
   * Per actor: night relief of the driver's own Crown Lamp (lamp on x level x relief per level), written by the room
   * every driven tick; the vehicle's strokes use the larger of it and its lit Running Lamps.
   */
  readonly driverRelief = new Float64Array(MAX_PLAYERS_PER_ROOM);
  /** Counters (rejected, never thrown). */
  readonly counters = {
    intakeHopperFull: 0,
    spawnsRefused: 0,
    returnsRefused: 0,
    entersRefused: 0,
    steepBlocked: 0,
    exitsRefused: 0,
    cargoRefused: 0,
    tricksCapped: 0,
  };
  /** Per actor: store index of the vehicle ridden in any seat (driver or passenger), or -1; and the seat. */
  readonly riding = new Int8Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  readonly seatOf = new Int8Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  /** Per actor: kind code the actor calls out with `seatSwitch` (last bought / summoned), -1 = first owned. */
  readonly callPref = new Int8Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  /** Grams of puck / stack cargo an owner's vehicle held when it went home (checkpoint, owner left). */
  readonly cargoCarry = new Int32Array(MAX_PLAYERS_PER_ROOM);
  /** Board vehicle stats (Master Stroke, Second Wind, Smooth Handoff, unload time). */
  readonly board = new VehicleBoardMods();
  /** Trick caps: Lumens paid in the current window per driver and per shift, and the window starts (ticks). */
  private readonly trickPaid = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly trickWindowStart = new Int32Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private trickShiftPaid = 0;
  private trickShiftWindowStart = -1;
  private readonly listeners: ((e: VehicleSimEvent) => void)[] = [];
  private readonly unitScratch = new Int32Array(2);
  private readonly ptTmp = new Float64Array(3);
  private readonly fromTmp = new Float64Array(3);
  /** Host of the current `step` (the multi-lane stroke callback reads it). */
  private stepHost: VehicleHost | null = null;
  private readonly onLaneStroke = (stroke: MutableStroke, tick: number): void => {
    this.stepHost?.strokeApplied(stroke, tick);
  };

  constructor(
    data: GameData,
    private readonly cfg: SimConfig,
    options: RoomVehiclesOptions,
  ) {
    this.tuning = resolveVehicleTuning(data, cfg);
    this.pool = new MotorPoolState(this.tuning);
    this.pool.poolsBuilt = Math.max(0, Math.min(MAX_MOTOR_POOLS, Math.floor(options.motorPoolsBuilt)));
    this.defaultPools = this.pool.poolsBuilt;
    this.store = new VehicleStore(MAX_VEHICLES_OUT, this.tuning.lines.length);
    for (let k = 0; k < MAX_VEHICLES_OUT; k++) this.intents.push(new VehicleIntent());
    this.offeredKind = new Uint8Array(this.tuning.kinds.length);
    for (const id of options.offeredKindIds) {
      const k = vehicleKindOf(this.tuning, id);
      if (k >= 0 && this.tuning.kinds[k]!.handling) this.offeredKind[k] = 1;
    }
    this.offeredLine = new Uint8Array(this.tuning.lines.length);
    for (const id of options.offeredLineIds ?? this.tuning.lines.map((l) => l.id)) {
      const l = this.tuning.lines.findIndex((x) => x.id === id);
      if (l >= 0) this.offeredLine[l] = 1;
    }
    const pts = options.motorPoolPoints.length > 0 ? options.motorPoolPoints : [{ x: 0, y: 1, z: 0 }];
    this.poolX = new Float64Array(MAX_MOTOR_POOLS);
    this.poolY = new Float64Array(MAX_MOTOR_POOLS);
    this.poolZ = new Float64Array(MAX_MOTOR_POOLS);
    for (let p = 0; p < MAX_MOTOR_POOLS; p++) {
      const pt = pts[Math.min(p, pts.length - 1)]!;
      const l = Math.sqrt(pt.x * pt.x + pt.y * pt.y + pt.z * pt.z) || 1;
      this.poolX[p] = pt.x / l;
      this.poolY[p] = pt.y / l;
      this.poolZ[p] = pt.z / l;
    }
  }

  // ---- Purchases ----

  /** What `itemId` means to the vehicles (Motor Pool, vehicle, upgrade line), or null. The result is reused. */
  classify(itemId: string): VehicleItem | null {
    const o = this.itemOut;
    if (itemId === MOTOR_POOL_ITEM_ID) {
      o.type = 0;
      o.kind = o.line = -1;
      return o;
    }
    if (itemId.startsWith("vehicle_upgrade.")) {
      // `vehicle_upgrade.<line>` (the kind is inferred) or `vehicle_upgrade.<line>.<vehicle>` (per vehicle, M2-W3).
      let l = this.tuning.lines.findIndex((x) => x.id === itemId);
      let kind = -1;
      if (l < 0) {
        const dot = itemId.lastIndexOf(".");
        l = this.tuning.lines.findIndex((x) => x.id === itemId.slice(0, dot));
        kind = vehicleKindOf(this.tuning, `vehicle.${itemId.slice(dot + 1)}`);
        if (l < 0 || kind < 0 || !this.tuning.kinds[kind]!.lineCodes.includes(l)) return null;
      }
      o.type = 2;
      o.line = l;
      o.kind = kind >= 0 ? kind : this.upgradeKind(l);
      return o;
    }
    if (itemId.startsWith("vehicle.")) {
      const k = vehicleKindOf(this.tuning, itemId);
      if (k < 0) return null;
      o.type = 1;
      o.kind = k;
      o.line = -1;
      return o;
    }
    return null;
  }

  /** The vehicle an upgrade line is bought for: the first offered kind that offers the line, owned, else the first offered. */
  private upgradeKind(line: number): number {
    let first = -1;
    for (const k of this.tuning.kinds) {
      if (!this.offeredKind[k.code] || !k.lineCodes.includes(line)) continue;
      if (first < 0) first = k.code;
      if (this.pool.copies[k.code]! > 0) return k.code;
    }
    return first;
  }

  /**
   * Price of a vehicle item for the next purchase, whole Lumens after the Rebate, or a negative VehicleReject code
   * index (-1 unknown_item, -2 prereq_missing, -3 max_level, -4 cap_reached).
   */
  quote(item: VehicleItem, rebateFrac: number): number {
    const t = this.tuning;
    if (item.type === 0) {
      if (this.pool.poolsBuilt >= MAX_MOTOR_POOLS) return -4;
      return t.motorPool.priceLm; // the Rebate covers tools, Cells and vehicles; the Motor Pool pays list
    }
    if (item.kind < 0 || !this.offeredKind[item.kind]) return -1;
    if (item.type === 1) {
      if (this.pool.poolsBuilt <= 0) return -2;
      if (this.pool.copies[item.kind]! >= MAX_VEHICLE_COPIES) return -4;
      return quoteVehicleLm(t, this.pool, item.kind, rebateFrac);
    }
    if (!this.offeredLine[item.line]) return -1;
    if (this.pool.copies[item.kind]! <= 0) return -2;
    const p = quoteUpgradeLm(t, this.pool, item.kind, item.line, rebateFrac);
    return p < 0 ? -3 : p;
  }

  /** Applies a paid purchase; returns the level now owned (pools built, copies, or line level). */
  apply(item: VehicleItem): number {
    if (item.type === 0) {
      buildMotorPool(this.pool);
      return this.pool.poolsBuilt;
    }
    if (item.type === 1) {
      buyVehicle(this.pool, item.kind);
      return this.pool.copies[item.kind]!;
    }
    buyUpgrade(this.tuning, this.pool, this.store, item.kind, item.line);
    return this.pool.levelOf(item.kind, item.line);
  }

  /** True when the build sells (and can drive) vehicle kind `code`. */
  isOffered(code: number): boolean {
    return this.offeredKind[code] === 1;
  }

  // ---- Events (sim-local, see ./intents) ----

  /** Subscribes to the M2-W3 vehicle events; returns the unsubscribe. */
  onEvent(listener: (e: VehicleSimEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const k = this.listeners.indexOf(listener);
      if (k >= 0) this.listeners.splice(k, 1);
    };
  }

  private emitLocal<K extends VehicleEventName>(name: K, payload: VehicleEventMap[K]): void {
    if (this.listeners.length === 0) return;
    const e = { name, payload } as VehicleSimEvent;
    for (const l of this.listeners) l(e);
  }

  // ---- Board stats ----

  /** Brightside Refit of vehicle slot `index` (entity id - VEHICLE_ENTITY_ID_BASE). Config / purchase time only. */
  setRefit(index: number, widthMult: number, payloadMult: number): void {
    const v = this.store.vehicles[index];
    if (!v) return;
    v.refitWidthMult = widthMult > 0 ? widthMult : 1;
    v.refitPayloadMult = payloadMult > 0 ? payloadMult : 1;
    if (v.active) refreshVehicleStats(this.tuning, v);
  }

  /** Applies the board's vehicle stats (progression-mods) to every vehicle, out or not. Config / purchase time only. */
  setBoardMods(widthMult: number, tripTimeMult: number, unloadTimeMult: number): void {
    const b = this.board;
    b.widthMult = widthMult > 0 ? widthMult : 1;
    b.tripTimeMult = tripTimeMult > 0 ? tripTimeMult : 1;
    b.unloadTimeMult = unloadTimeMult > 0 ? unloadTimeMult : 1;
    for (const v of this.store.vehicles) {
      v.boardWidthMult = b.widthMult;
      v.boardTripTimeMult = b.tripTimeMult;
      v.boardUnloadTimeMult = b.unloadTimeMult;
      if (v.active) refreshVehicleStats(this.tuning, v);
    }
  }

  /** True when the crew owns at least one copy of vehicle kind `code`. */
  ownsKind(code: number): boolean {
    return code >= 0 && code < this.pool.copies.length && this.pool.copies[code]! > 0;
  }

  /**
   * Equipment Tuning (M4-20) multipliers per kind (index = kind code), applied to the pool and every vehicle of that
   * kind, out or not. Config / purchase / restore time only.
   */
  setTreeMods(widthMult: ArrayLike<number>, payloadMult: ArrayLike<number>, unloadTimeMult: ArrayLike<number>): void {
    const p = this.pool;
    for (let k = 0; k < p.treeWidthMult.length; k++) {
      p.treeWidthMult[k] = widthMult[k]! > 0 ? widthMult[k]! : 1;
      p.treePayloadMult[k] = payloadMult[k]! > 0 ? payloadMult[k]! : 1;
      p.treeUnloadTimeMult[k] = unloadTimeMult[k]! > 0 ? unloadTimeMult[k]! : 1;
    }
    for (const v of this.store.vehicles) {
      if (!v.active) continue;
      const k = v.kindCode;
      v.treeWidthMult = p.treeWidthMult[k]!;
      v.treePayloadMult = p.treePayloadMult[k]!;
      v.treeUnloadTimeMult = p.treeUnloadTimeMult[k]!;
      refreshVehicleStats(this.tuning, v);
    }
  }

  /** Records which kind `slot` calls out next (a purchase or summon by that actor). */
  notePreferred(slot: number, kindCode: number): void {
    if (slot >= 0 && slot < MAX_PLAYERS_PER_ROOM && kindCode >= 0) this.callPref[slot] = kindCode;
  }

  // ---- Calling, returning, entering, leaving ----

  /** Index of the nearest Motor Pool within reach of (x, y, z), or -1. Unit-direction distance scaled to metres. */
  private poolNear(x: number, y: number, z: number): number {
    const l = Math.sqrt(x * x + y * y + z * z);
    if (l === 0) return -1;
    const r = MOTOR_POOL_REACH_M / this.cfg.moonRadiusM;
    for (let p = 0; p < this.pool.poolsBuilt; p++) {
      const dx = x / l - this.poolX[p]!;
      const dy = y / l - this.poolY[p]!;
      const dz = z / l - this.poolZ[p]!;
      if (dx * dx + dy * dy + dz * dz <= r * r) return p;
    }
    return -1;
  }

  /** The kind `slot` calls: its preferred kind when the shift owns it, else the first offered kind owned. */
  private callKind(slot: number): number {
    const pref = slot >= 0 && slot < MAX_PLAYERS_PER_ROOM ? this.callPref[slot]! : -1;
    if (pref >= 0 && this.offeredKind[pref] && this.pool.copies[pref]! > 0) return pref;
    for (const k of this.tuning.kinds) if (this.offeredKind[k.code] && this.pool.copies[k.code]! > 0) return k.code;
    return -1;
  }

  /** Store index of any vehicle owned by `slot`, or -1. */
  private ownedOut(slot: number): number {
    const vs = this.store.vehicles;
    for (let i = 0; i < vs.length; i++) if (vs[i]!.active && vs[i]!.ownerSlot === slot) return i;
    return -1;
  }

  /**
   * `seatSwitch` on foot. With no vehicle of yours out and a Motor Pool within reach, calls your vehicle out ahead of
   * you; with one out and both you and it within reach of a Motor Pool, sends it home (the hopper unloads into the
   * pool's included Dump Plate: it must be against a Receiving Gate, else the vehicle stays out). True on a change.
   */
  callOrReturn(
    slot: number,
    ax: number,
    ay: number,
    az: number,
    fx: number,
    fy: number,
    fz: number,
    tick: number,
    host: VehicleHost,
  ): boolean {
    if (this.ownedOut(slot) >= 0) {
      if (this.poolNear(ax, ay, az) < 0) {
        this.counters.returnsRefused++;
        return false;
      }
      return this.storeVehicle(slot, tick, host) === null;
    }
    return this.summon(slot, -1, ax, ay, az, fx, fy, fz, tick, host) === null;
  }

  /**
   * Calls a vehicle of `kindCode` (-1 = preferred) out ahead of the avatar. A different vehicle of yours parked at the
   * pool goes home first. Returns null on success or the reject reason.
   */
  summon(
    slot: number,
    kindCode: number,
    ax: number,
    ay: number,
    az: number,
    fx: number,
    fy: number,
    fz: number,
    tick: number,
    host: VehicleHost,
  ): VehicleRejectReason | null {
    if (this.poolNear(ax, ay, az) < 0) {
      this.counters.spawnsRefused++;
      return "not_at_motor_pool";
    }
    const kind = kindCode >= 0 ? kindCode : this.callKind(slot);
    if (kind < 0 || !this.offeredKind[kind] || this.pool.copies[kind]! <= 0) {
      this.counters.spawnsRefused++;
      return "not_owned";
    }
    const mine = this.ownedOut(slot);
    if (mine >= 0) {
      if (this.store.vehicles[mine]!.kindCode === kind) {
        this.counters.spawnsRefused++;
        return "busy";
      }
      const r = this.storeVehicle(slot, tick, host);
      if (r !== null) return r;
    }
    // Spawn ahead of the avatar along its facing (bigger vehicles further out so the chassis clears the avatar).
    const hnd = this.tuning.kinds[kind]!.handling;
    const ahead = VEHICLE_SPAWN_AHEAD_M + (hnd && kind !== 0 ? Math.max(0, -hnd.def.probeForwardM[1]!) : 0);
    const at = this.ptTmp;
    at[0] = ax + fx * ahead;
    at[1] = ay + fy * ahead;
    at[2] = az + fz * ahead;
    // A wall of the base in between: it comes out on the avatar's side of it (`spawnVehicle` then clears the wall).
    const shell = host.ground.obstacles?.shell;
    if (shell) {
      const from = this.fromTmp;
      from[0] = ax;
      from[1] = ay;
      from[2] = az;
      if (shell.near(from) && shell.crosses(from, at)) at.set(from);
    }
    const idx = motorPoolSpawn(
      this.pool,
      this.store,
      this.tuning,
      host.config,
      host.ground,
      kind,
      slot,
      at[0]!,
      at[1]!,
      at[2]!,
      fx,
      fy,
      fz,
    );
    if (idx < 0) {
      this.counters.spawnsRefused++;
      return idx === -3 ? "limit_out" : "busy";
    }
    this.notePreferred(slot, kind);
    const v = this.store.vehicles[idx]!;
    // Dust an earlier vehicle of this owner left behind rides along (conserved mass).
    const carry = this.hopperCarry[slot]!;
    if (carry > 0 && v.stats.payloadGrams > 0) {
      const take = Math.min(carry, v.stats.payloadGrams);
      v.hopperGrams = take;
      this.hopperCarry[slot] = carry - take;
    }
    this.restoreCargoCarry(slot, v);
    this.emitLocal("vehicle.spawned", {
      tick,
      vehicleId: VEHICLE_ENTITY_ID_BASE + idx,
      kindId: this.tuning.kinds[kind]!.id,
      ownerSlot: slot,
    });
    return null;
  }

  /** Re-loads cargo carried over from a vehicle that went home, as stacks (up to the cargo capacity). */
  private restoreCargoCarry(slot: number, v: VehicleState): void {
    let g = this.cargoCarry[slot]!;
    if (g <= 0) return;
    const c = this.cfg.cargo;
    while (g > 0) {
      const grams = g < c.stackMaxGrams ? g : c.stackMaxGrams;
      const count = Math.max(1, Math.ceil(grams / c.puckGrams));
      if (!this.stow(v, grams, count)) break;
      g -= grams;
    }
    this.cargoCarry[slot] = g;
  }

  /**
   * Sends `slot`'s vehicle home (it must be parked within reach of a Motor Pool). Hopper dust sells at a Gate in reach;
   * otherwise it waits in the Motor Pool with the cargo aboard, and the owner's next call brings both along (conserved
   * mass, nothing paid). Null on success.
   */
  storeVehicle(slot: number, tick: number, host: VehicleHost): VehicleRejectReason | null {
    const out = this.ownedOut(slot);
    if (out < 0) {
      this.counters.returnsRefused++;
      return "not_owned";
    }
    const v = this.store.vehicles[out]!;
    if (this.poolNear(v.px, v.py, v.pz) < 0) {
      this.counters.returnsRefused++;
      return "not_at_motor_pool";
    }
    if (v.driverSlot >= 0 || this.hasPassengers(v)) {
      this.counters.returnsRefused++;
      return "busy";
    }
    const before = v.hopperGrams;
    const sold = before > 0 && host.gateNear(v.px, v.py, v.pz, VEHICLE_DUMP_REACH_M) ? before : 0;
    // What the Gate does not take stays the owner's (it rides along on the next call).
    this.hopperCarry[slot] = this.hopperCarry[slot]! + (before - sold);
    v.hopperGrams = sold;
    if (!motorPoolReturn(this.store, out, { accept: (g: number): number => g })) {
      this.counters.returnsRefused++;
      return "busy";
    }
    if (sold > 0) host.sellAtGate(slot, sold, tick);
    // Cargo aboard waits in the Motor Pool for the owner's next call (conserved mass).
    let cg = 0;
    for (let k = 0; k < v.cargoUnits; k++) cg += v.cargoGrams[k]!;
    this.cargoCarry[slot] = this.cargoCarry[slot]! + cg;
    v.cargoUnits = v.cargoLoad = 0;
    this.emitLocal("vehicle.stored", {
      tick,
      vehicleId: VEHICLE_ENTITY_ID_BASE + out,
      kindId: this.tuning.kinds[v.kindCode]!.id,
      ownerSlot: slot,
      soldGrams: sold,
    });
    return null;
  }

  private hasPassengers(v: VehicleState): boolean {
    for (let s = 1; s < VEHICLE_MAX_SEATS; s++) if (v.seatSlot[s]! >= 0) return true;
    return false;
  }

  /** Seat marker of seat `seat` of `v` (moon-centred metres, chassis ground point radius) into `out`. */
  seatMarker(v: VehicleState, seat: number, out: Float64Array): void {
    const kind = this.tuning.kinds[v.kindCode]!;
    const s = seat >= 0 && seat < kind.seatCount ? seat : 0;
    vehicleBasis(v, basisTmp);
    const a = kind.seatForwardM[s]!;
    const b = kind.seatRightM[s]!;
    out[0] = v.px + basisTmp[3]! * a + basisTmp[6]! * b;
    out[1] = v.py + basisTmp[4]! * a + basisTmp[7]! * b;
    out[2] = v.pz + basisTmp[5]! * a + basisTmp[8]! * b;
  }

  /**
   * `interact` on foot (or the `vehicle_mount` intent): sits down in a vehicle within reach. `vehicleIndex` -1 = any;
   * `seat` -1 = the driver seat when allowed and free (owner, or shared with the driver permission), else the nearest
   * free passenger seat. Null on success or the reject reason.
   */
  mount(
    slot: number,
    ax: number,
    ay: number,
    az: number,
    shared: boolean,
    vehicleIndex: number,
    seat: number,
    tick: number,
    host: VehicleHost,
  ): VehicleRejectReason | null {
    if (this.riding[slot]! >= 0) return "busy";
    let bestI = -1;
    let bestS = -1;
    let bestD = Infinity;
    let why: VehicleRejectReason = "out_of_reach";
    const vs = this.store.vehicles;
    for (let i = 0; i < vs.length; i++) {
      if (vehicleIndex >= 0 && i !== vehicleIndex) continue;
      const v = vs[i]!;
      if (!v.active) continue;
      const kind = this.tuning.kinds[v.kindCode]!;
      const reach = kind.handling!.def.enterReachM;
      for (let s = 0; s < kind.seatCount; s++) {
        if (seat >= 0 && s !== seat) continue;
        if (v.seatSlot[s]! >= 0 || (s === 0 && v.driverSlot >= 0)) {
          why = "seat_taken";
          continue;
        }
        if (s === 0 && v.ownerSlot !== slot && !shared) {
          why = "not_allowed";
          continue;
        }
        this.seatMarker(v, s, this.ptTmp);
        const dx = ax - this.ptTmp[0]!;
        const dy = ay - this.ptTmp[1]!;
        const dz = az - this.ptTmp[2]!;
        let d = dx * dx + dy * dy + dz * dz;
        if (d > reach * reach) continue;
        // The driver seat wins when allowed ("E Drive"); passengers take the nearest free seat otherwise.
        if (s === 0 && seat < 0) d = -1;
        if (d < bestD) {
          bestD = d;
          bestI = i;
          bestS = s;
        }
      }
    }
    if (bestI < 0) {
      this.counters.entersRefused++;
      return why;
    }
    const v = vs[bestI]!;
    v.seatSlot[bestS] = slot;
    if (bestS === 0) {
      v.driverSlot = slot;
      this.driving[slot] = bestI;
    }
    this.riding[slot] = bestI;
    this.seatOf[slot] = bestS;
    host.emit("vehicle.entered", {
      tick: tick as Tick,
      actorSlot: slot,
      vehicleId: (VEHICLE_ENTITY_ID_BASE + bestI) as EntityId,
      kindId: this.tuning.kinds[v.kindCode]!.id,
      seat: bestS,
    });
    return null;
  }

  /** `interact` on foot: sit down at the handle / seat of a vehicle within reach. */
  tryEnter(
    slot: number,
    ax: number,
    ay: number,
    az: number,
    shared: boolean,
    tick: number,
    host: VehicleHost,
  ): boolean {
    return this.mount(slot, ax, ay, az, shared, -1, -1, tick, host) === null;
  }

  /** Passenger `seatSwitch`: moves to the next free passenger seat (wrapping). False when none is free. */
  nextSeat(slot: number, tick: number): boolean {
    const i = this.riding[slot]!;
    const cur = this.seatOf[slot]!;
    if (i < 0 || cur <= 0) return false;
    const v = this.store.vehicles[i]!;
    const n = this.tuning.kinds[v.kindCode]!.seatCount;
    for (let k = 1; k < n - 1; k++) {
      const s = 1 + ((cur - 1 + k) % (n - 1));
      if (v.seatSlot[s]! >= 0) continue;
      v.seatSlot[cur] = -1;
      v.seatSlot[s] = slot;
      this.seatOf[slot] = s;
      this.emitLocal("vehicle.seat_changed", { tick, vehicleId: VEHICLE_ENTITY_ID_BASE + i, actorSlot: slot, seat: s });
      return true;
    }
    return false;
  }

  /** The rider lets go (exit button, `vehicle_dismount`); `force` skips the airborne rule. Null on success. */
  dismount(slot: number, tick: number, host: VehicleHost, force = false): VehicleRejectReason | null {
    const i = this.riding[slot]!;
    if (i < 0) return "not_riding";
    const v = this.store.vehicles[i]!;
    if (!force && v.moveState === VEHICLE_AIRBORNE && this.tuning.kinds[v.kindCode]!.ride !== RIDE_WALK_BEHIND) {
      this.counters.exitsRefused++;
      return "airborne";
    }
    const seat = this.seatOf[slot]!;
    this.riding[slot] = -1;
    this.seatOf[slot] = -1;
    if (seat >= 0 && seat < VEHICLE_MAX_SEATS && v.seatSlot[seat] === slot) v.seatSlot[seat] = -1;
    if (seat === 0) {
      this.driving[slot] = -1;
      exitVehicle(v, slot);
    }
    host.emit("vehicle.exited", {
      tick: tick as Tick,
      actorSlot: slot,
      vehicleId: (VEHICLE_ENTITY_ID_BASE + i) as EntityId,
      kindId: this.tuning.kinds[v.kindCode]!.id,
    });
    return null;
  }

  /** The rider lets go unconditionally (leaving the room, restore). */
  leave(slot: number, tick: number, host: VehicleHost): void {
    this.dismount(slot, tick, host, true);
  }

  /**
   * Exit spot of `slot`'s seat (seat marker + `exitLeftM` toward the near side, on the ground) into `out`; false for a
   * walk-behind vehicle (the avatar already stands at the handle) or when `slot` rides nothing.
   */
  exitPoint(slot: number, ground: SimGround, out: Float64Array): boolean {
    const i = this.riding[slot]!;
    if (i < 0) return false;
    const v = this.store.vehicles[i]!;
    const kind = this.tuning.kinds[v.kindCode]!;
    if (kind.ride === RIDE_WALK_BEHIND) return false;
    const seat = this.seatOf[slot]!;
    this.seatMarker(v, seat, out);
    vehicleBasis(v, basisTmp);
    const side = seat >= 0 && seat < kind.seatCount && kind.seatRightM[seat]! > 0 ? 1 : -1;
    out[0] = out[0]! + basisTmp[6]! * kind.exitLeftM * side;
    out[1] = out[1]! + basisTmp[7]! * kind.exitLeftM * side;
    out[2] = out[2]! + basisTmp[8]! * kind.exitLeftM * side;
    // Vehicles stay outside the base hall, so riders step out outside it too (never through its wall).
    ground.obstacles?.shell?.pushOut(out);
    const x = out[0]!;
    const y = out[1]!;
    const z = out[2]!;
    const l = Math.sqrt(x * x + y * y + z * z);
    const rg = this.cfg.moonRadiusM + ground.heightAtXYZ(x / l, y / l, z / l);
    out[0] = quantize((x / l) * rg);
    out[1] = quantize((y / l) * rg);
    out[2] = quantize((z / l) * rg);
    return true;
  }

  /** An actor left the room: it lets go, and its vehicles go home (dust that cannot be sold is kept for the slot). */
  removeActor(slot: number, tick: number, host: VehicleHost): void {
    this.leave(slot, tick, host);
    this.callPref[slot] = -1;
    for (let i = 0; i < this.store.vehicles.length; i++) {
      const v = this.store.vehicles[i]!;
      if (!v.active || v.ownerSlot !== slot) continue;
      for (let s = 0; s < VEHICLE_MAX_SEATS; s++) {
        const r = v.seatSlot[s]!;
        if (r >= 0) this.leave(r, tick, host);
      }
      if (v.driverSlot >= 0) this.leave(v.driverSlot, tick, host);
      this.hopperCarry[slot] = this.hopperCarry[slot]! + v.hopperGrams;
      v.hopperGrams = 0;
      let cg = 0;
      for (let k = 0; k < v.cargoUnits; k++) cg += v.cargoGrams[k]!;
      this.cargoCarry[slot] = this.cargoCarry[slot]! + cg;
      v.cargoUnits = v.cargoLoad = 0;
      v.active = false;
    }
  }

  // ---- Cargo (puck slots, Carryall flatbed) ----

  /** Half length of the chassis (front probe distance), metres. */
  private halfLength(v: VehicleState): number {
    const h = this.tuning.kinds[v.kindCode]!.handling;
    return h ? Math.abs(h.def.probeForwardM[0]!) : 1;
  }

  private cargoNear(v: VehicleState, x: number, y: number, z: number): boolean {
    const r = this.tuning.kinds[v.kindCode]!.cargoReachM + this.halfLength(v);
    const dx = x - v.px;
    const dy = y - v.py;
    const dz = z - v.pz;
    return dx * dx + dy * dy + dz * dz <= r * r;
  }

  private cargoEvent(
    name: "vehicle.cargo_loaded" | "vehicle.cargo_unloaded",
    i: number,
    slot: number,
    count: number,
    grams: number,
    tick: number,
  ): void {
    const v = this.store.vehicles[i]!;
    const cap = this.tuning.kinds[v.kindCode]!.cargoCapacity;
    this.emitLocal(name, {
      tick,
      vehicleId: VEHICLE_ENTITY_ID_BASE + i,
      actorSlot: slot,
      cargoKind: count > 1 ? "stack" : "puck",
      grams,
      units: count,
      load01: cap > 0 ? v.cargoLoad / cap : 0,
    });
  }

  /** True when a unit of `count` pucks fits aboard. */
  private fits(v: VehicleState, count: number): boolean {
    const kind = this.tuning.kinds[v.kindCode]!;
    const w = count > 1 ? kind.stackWeight : 1;
    return v.cargoUnits < kind.cargoCapacity && v.cargoLoad + w <= kind.cargoCapacity;
  }

  /** Puts a unit (grams / count) aboard; false when it does not fit. */
  private stow(v: VehicleState, grams: number, count: number): boolean {
    if (!this.fits(v, count)) return false;
    v.cargoGrams[v.cargoUnits] = grams;
    v.cargoCount[v.cargoUnits] = count;
    v.cargoUnits++;
    v.cargoLoad += count > 1 ? this.tuning.kinds[v.kindCode]!.stackWeight : 1;
    return true;
  }

  /** Newest unit aboard of `want` ("puck" = count 1, "stack" = count > 1, null = any), or -1. */
  private newestAboard(v: VehicleState, want: VehicleCargoKind | null): number {
    for (let k = v.cargoUnits - 1; k >= 0; k--) {
      const c = v.cargoCount[k]!;
      if (want === null || (want === "puck" ? c === 1 : c > 1)) return k;
    }
    return -1;
  }

  /** Removes unit `k` aboard (keeps the order of the rest). */
  private unstow(v: VehicleState, k: number): void {
    v.cargoLoad -= v.cargoCount[k]! > 1 ? this.tuning.kinds[v.kindCode]!.stackWeight : 1;
    for (let j = k; j < v.cargoUnits - 1; j++) {
      v.cargoGrams[j] = v.cargoGrams[j + 1]!;
      v.cargoCount[j] = v.cargoCount[j + 1]!;
    }
    v.cargoUnits--;
    v.cargoGrams[v.cargoUnits] = 0;
    v.cargoCount[v.cargoUnits] = 0;
  }

  /**
   * `vehicle_cargo` from an avatar on foot within reach: `load` puts the actor's newest carried unit (of the kind)
   * aboard; `unload` hands the newest unit of the kind aboard to the actor. Riders cannot load. Null on success.
   */
  cargoIntent(
    slot: number,
    ax: number,
    ay: number,
    az: number,
    vehicleIndex: number,
    action: "load" | "unload",
    cargoKind: VehicleCargoKind,
    tick: number,
    host: VehicleHost,
  ): VehicleRejectReason | null {
    const c = host.cargo;
    const v = this.store.vehicles[vehicleIndex];
    if (!c || !v || !v.active) return "unknown_vehicle";
    if (cargoKind === "bale") return "invalid_target"; // Bales arrive with the Bale Chute (M2-W5)
    if (this.riding[slot]! >= 0) {
      this.counters.cargoRefused++;
      return "not_allowed";
    }
    if (!this.cargoNear(v, ax, ay, az)) {
      this.counters.cargoRefused++;
      return "out_of_reach";
    }
    if (action === "load") {
      const n = newestCarriedCount(c, slot);
      if (n === 0 || (cargoKind === "puck" ? n !== 1 : n <= 1)) {
        this.counters.cargoRefused++;
        return "empty";
      }
      if (!this.fits(v, n)) {
        this.counters.cargoRefused++;
        return "full";
      }
      const u = this.unitScratch;
      takeCarriedUnit(c, slot, u);
      this.stow(v, u[0]!, u[1]!);
      this.cargoEvent("vehicle.cargo_loaded", vehicleIndex, slot, u[1]!, u[0]!, tick);
      return null;
    }
    const k = this.newestAboard(v, cargoKind);
    if (k < 0) {
      this.counters.cargoRefused++;
      return "empty";
    }
    const grams = v.cargoGrams[k]!;
    const count = v.cargoCount[k]!;
    if (giveCarriedUnit(this.cfg, c, slot, grams, count) === 0) {
      this.counters.cargoRefused++;
      return "full";
    }
    this.unstow(v, k);
    this.cargoEvent("vehicle.cargo_unloaded", vehicleIndex, slot, count, grams, tick);
    return null;
  }

  /**
   * Driver `seatSwitch` (INPUT_BUTTON_MEANING driver column "load / unload pucks and stacks"): loads the nearest loose
   * unit within reach of the vehicle; with none (or no room), lays the newest unit aboard on the ground at the exit spot.
   */
  driverCargo(slot: number, tick: number, host: VehicleHost): boolean {
    const i = this.driving[slot]!;
    const c = host.cargo;
    if (i < 0 || !c) return false;
    const v = this.store.vehicles[i]!;
    const kind = this.tuning.kinds[v.kindCode]!;
    if (kind.cargoCapacity <= 0) return false;
    const u = nearestLooseUnit(c, v.px, v.py, v.pz, kind.cargoReachM + this.halfLength(v));
    if (u >= 0 && this.fits(v, c.count[u]!)) {
      const count = c.count[u]!;
      const grams = takeLooseUnit(c, u);
      this.stow(v, grams, count);
      this.cargoEvent("vehicle.cargo_loaded", i, slot, count, grams, tick);
      return true;
    }
    const k = this.newestAboard(v, null);
    if (k < 0) {
      this.counters.cargoRefused++;
      return false;
    }
    const p = this.ptTmp;
    if (!this.exitPoint(slot, host.ground, p)) this.seatPoint(v, 0, host.ground, p);
    const grams = v.cargoGrams[k]!;
    const count = v.cargoCount[k]!;
    if (placeLooseUnit(this.cfg, c, slot, grams, count, p[0]!, p[1]!, p[2]!, tick, host.ground) === 0) {
      this.counters.cargoRefused++;
      return false;
    }
    this.unstow(v, k);
    this.cargoEvent("vehicle.cargo_unloaded", i, slot, count, grams, tick);
    return true;
  }

  // ---- Per tick ----

  /** Fills the driver's intent for the vehicle it drives (store index `i`) from its input command. */
  driverIntent(
    i: number,
    moveX: number,
    moveY: number,
    buttons: number,
    prevButtons: number,
    speedMult = 1,
    boostCapMult = 1,
  ): void {
    const it = this.intents[i]!;
    fillVehicleIntent(it, moveX, moveY, buttons, prevButtons);
    it.speedMult = speedMult > 0 ? speedMult : 1;
    it.boostCapMult = boostCapMult > 0 ? boostCapMult : 1;
  }

  /** Self-driving intent (Carryall Convoy autopilot) for an undriven vehicle: throttle / steer -1..1, no buttons. */
  autopilotIntent(i: number, throttle: number, steer: number): void {
    const it = this.intents[i];
    const v = this.store.vehicles[i];
    if (!it || !v?.active || v.driverSlot >= 0) return;
    it.throttle = throttle > 1 ? 1 : throttle < -1 ? -1 : throttle;
    it.steer = steer > 1 ? 1 : steer < -1 ? -1 : steer;
    it.boost = it.handbrake = it.lockPressed = it.lightsPressed = it.cycleIntakePressed = false;
    it.speedMult = 1;
    it.boostCapMult = 1;
  }

  /**
   * Convoy cargo step at a route end for an undriven vehicle: `load` stows the nearest loose unit within reach,
   * `unload` lays the newest unit aboard on the ground behind the flatbed (tailgate), successive drops (`dropIndex`)
   * fanned left / centre / right so they do not stack (counted against `slot`'s loose cap). True when a unit moved.
   */
  autoCargo(i: number, mode: "load" | "unload", slot: number, tick: number, host: VehicleHost, dropIndex = 0): boolean {
    const c = host.cargo;
    const v = this.store.vehicles[i];
    if (!c || !v?.active) return false;
    const kind = this.tuning.kinds[v.kindCode]!;
    if (kind.cargoCapacity <= 0) return false;
    if (mode === "load") {
      const u = nearestLooseUnit(c, v.px, v.py, v.pz, kind.cargoReachM + this.halfLength(v));
      if (u < 0 || !this.fits(v, c.count[u]!)) return false;
      const count = c.count[u]!;
      const grams = takeLooseUnit(c, u);
      this.stow(v, grams, count);
      this.cargoEvent("vehicle.cargo_loaded", i, slot, count, grams, tick);
      return true;
    }
    const k = this.newestAboard(v, null);
    if (k < 0) return false;
    const p = this.ptTmp;
    this.tailgatePoint(v, dropIndex, host.ground, p);
    const grams = v.cargoGrams[k]!;
    const count = v.cargoCount[k]!;
    if (placeLooseUnit(this.cfg, c, slot, grams, count, p[0]!, p[1]!, p[2]!, tick, host.ground) === 0) return false;
    this.unstow(v, k);
    this.cargoEvent("vehicle.cargo_unloaded", i, slot, count, grams, tick);
    return true;
  }

  /**
   * Steps every vehicle (ascending store index), its intake, the Dump Plate unload and trick detection, then moves
   * every rider to its seat (`onRiderMoved(slot, v, seat)`).
   */
  step(
    tick: number,
    night: boolean,
    host: VehicleHost,
    onRiderMoved: (slot: number, v: VehicleState, seat: number) => void,
  ): void {
    const vs = this.store.vehicles;
    this.stepHost = host;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i]!;
      if (!v.active) continue;
      const steepAt = host.steepAt;
      const ox = v.px;
      const oy = v.py;
      const oz = v.pz;
      stepVehicle(v, this.intents[i]!, this.tuning, this.cfg, host.ground);
      // Steep ground is closed to vehicles: a step that would enter it is undone (a vehicle already on Steep may leave).
      if (
        steepAt !== undefined &&
        v.moveState === VEHICLE_GROUNDED &&
        steepAt(v.px, v.py, v.pz) &&
        !steepAt(ox, oy, oz)
      ) {
        v.px = ox;
        v.py = oy;
        v.pz = oz;
        v.speed = 0;
        v.latSpeed = 0;
        this.counters.steepBlocked++;
      }
      // Clear the intent edges and axes of the next tick when nobody refreshes them (driver gone).
      if (v.driverSlot < 0) {
        const it = this.intents[i]!;
        it.throttle = it.steer = 0;
        it.boost = it.handbrake = it.lockPressed = it.lightsPressed = it.cycleIntakePressed = false;
      }
      const out = this.intakeOut;
      const relief = v.driverSlot >= 0 ? this.driverRelief[v.driverSlot]! : 0;
      stepVehicleIntake(
        v,
        this.tuning,
        this.cfg,
        host.grid,
        host.ground,
        host.ledger,
        tick,
        i,
        night,
        out,
        relief,
        this.onLaneStroke,
      );
      if (out.rejectedFull > 0) {
        this.counters.intakeHopperFull += out.rejectedFull;
        out.rejectedFull = 0;
      }
      this.stepTip(v, i, tick, host);
      if (v.landed) this.stepTrick(v, i, tick, host);
      if (v.driverSlot >= 0) onRiderMoved(v.driverSlot, v, 0);
      for (let s = 1; s < VEHICLE_MAX_SEATS; s++) {
        const r = v.seatSlot[s]!;
        if (r >= 0) onRiderMoved(r, v, s);
      }
    }
    this.stepHost = null;
  }

  /**
   * Hang Time / Moonshot! at landing (game-feel section 5.4; Lunar Loop / Corkscrew need air rotation, not simulated
   * yet). Driver only, ride-on vehicles only; payouts from economy.json, capped per driver and per shift per window.
   */
  private stepTrick(v: VehicleState, i: number, tick: number, host: VehicleHost): void {
    const kind = this.tuning.kinds[v.kindCode]!;
    const slot = v.driverSlot;
    if (!kind.scoresTricks || slot < 0) return;
    const T = this.tuning.tricks;
    const air = v.lastAirTicks;
    if (air < T.minAirTicks) return;
    let trickId: string;
    let lm: number;
    if (air >= T.moonshotTicks || v.airApexM >= T.moonshotApexM) {
      trickId = T.moonshotId;
      lm = T.moonshotLm;
    } else if (air >= T.hangTimeTicks && v.airApexM >= T.hangTimeApexM) {
      trickId = T.hangTimeId;
      lm = T.hangTimeLm;
    } else return;
    if (this.trickWindowStart[slot]! < 0 || tick - this.trickWindowStart[slot]! >= T.capWindowTicks) {
      this.trickWindowStart[slot] = tick;
      this.trickPaid[slot] = 0;
    }
    if (this.trickShiftWindowStart < 0 || tick - this.trickShiftWindowStart >= T.capWindowTicks) {
      this.trickShiftWindowStart = tick;
      this.trickShiftPaid = 0;
    }
    const room = Math.min(T.capPerDriverLm - this.trickPaid[slot]!, T.capPerShiftLm - this.trickShiftPaid);
    let paid = Math.floor(lm);
    if (paid > room) paid = room > 0 ? room : 0;
    if (paid < lm) this.counters.tricksCapped++;
    if (paid > 0 && host.creditLm !== undefined) {
      host.creditLm(paid);
      this.trickPaid[slot] = this.trickPaid[slot]! + paid;
      this.trickShiftPaid += paid;
    } else paid = 0;
    host.emit("vehicle.trick_landed", {
      tick: tick as Tick,
      vehicleId: (VEHICLE_ENTITY_ID_BASE + i) as EntityId,
      actorSlot: slot,
      trickId,
      combo: 1,
      lm: paid as never,
    });
  }

  /**
   * Dump Plate (Fast Tip): a loaded vehicle that stops, grounded, at a plate against a Gate tips its hopper for
   * `stats.tipTicks` (feel tip time x Fast Tip x the board's unload time); the dust is sold when the tip completes.
   * Moving off (or lifting off) before then cancels the tip and keeps the dust aboard (mass is never lost).
   */
  private stepTip(v: VehicleState, i: number, tick: number, host: VehicleHost): void {
    const atPlate =
      v.hopperGrams > 0 &&
      v.moveState === VEHICLE_GROUNDED &&
      v.speed < VEHICLE_DUMP_MAX_SPEED_MPS &&
      v.speed > -VEHICLE_DUMP_MAX_SPEED_MPS &&
      host.gateNear(v.px, v.py, v.pz, VEHICLE_DUMP_REACH_M);
    if (!atPlate) {
      v.tipTicksLeft = 0;
      return;
    }
    if (v.tipTicksLeft === 0) v.tipTicksLeft = v.stats.tipTicks;
    v.tipTicksLeft--;
    if (v.tipTicksLeft > 0) return;
    const grams = v.hopperGrams;
    v.hopperGrams = 0;
    host.sellAtGate(v.ownerSlot, grams, tick);
    this.emitLocal("vehicle.hopper_unloaded", {
      tick,
      vehicleId: VEHICLE_ENTITY_ID_BASE + i,
      ownerSlot: v.ownerSlot,
      grams,
    });
  }

  /** Ground point behind the chassis (Convoy unload), fanned sideways by `dropIndex` (0 centre, 1 left, 2 right, ...). */
  private tailgatePoint(v: VehicleState, dropIndex: number, ground: SimGround, out: Float64Array): void {
    const b = basisTmp;
    vehicleBasis(v, b);
    const back = this.halfLength(v) + CONVOY_DROP_CLEARANCE_M;
    const m = dropIndex % 3;
    const side = (m === 1 ? -1 : m === 2 ? 1 : 0) * CONVOY_DROP_SPREAD_M;
    const x = v.px - b[3]! * back + b[6]! * side;
    const y = v.py - b[4]! * back + b[7]! * side;
    const z = v.pz - b[5]! * back + b[8]! * side;
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    const ux = x / l;
    const uy = y / l;
    const uz = z / l;
    const rg = this.cfg.moonRadiusM + ground.heightAtXYZ(ux, uy, uz);
    out[0] = quantize(ux * rg);
    out[1] = quantize(uy * rg);
    out[2] = quantize(uz * rg);
  }

  /** The driver's standing point (the handle / driver seat) into `out[0..2]`, on the ground. */
  handlePoint(v: VehicleState, ground: SimGround, out: Float64Array): void {
    this.seatPoint(v, 0, ground, out);
  }

  /** Seat `seat`'s point (walk-behind: the handle) into `out[0..2]`, on the ground under the seat marker. */
  seatPoint(v: VehicleState, seat: number, ground: SimGround, out: Float64Array): void {
    if (this.tuning.kinds[v.kindCode]!.ride === RIDE_WALK_BEHIND) vehicleHandlePoint(v, this.tuning, tmp);
    else this.seatMarker(v, seat, tmp);
    const l = Math.sqrt(tmp[0]! * tmp[0]! + tmp[1]! * tmp[1]! + tmp[2]! * tmp[2]!);
    const ux = tmp[0]! / l;
    const uy = tmp[1]! / l;
    const uz = tmp[2]! / l;
    const rg = this.cfg.moonRadiusM + ground.heightAtXYZ(ux, uy, uz);
    out[0] = quantize(ux * rg);
    out[1] = quantize(uy * rg);
    out[2] = quantize(uz * rg);
  }

  // ---- State hash, snapshot, checkpoint ----

  /** True when anything differs from a fresh shift (hash and checkpoint skip the vehicles otherwise). */
  get dirty(): boolean {
    if (this.pool.poolsBuilt !== this.defaultPools) return true;
    for (let k = 0; k < this.pool.copies.length; k++) if (this.pool.copies[k]! > 0) return true;
    for (let k = 0; k < this.hopperCarry.length; k++) if (this.hopperCarry[k]! > 0) return true;
    for (let k = 0; k < this.cargoCarry.length; k++) if (this.cargoCarry[k]! > 0) return true;
    return false;
  }

  hash(h: Fnv1a32): void {
    h.int(0x60000 | this.pool.poolsBuilt);
    for (let k = 0; k < this.pool.copies.length; k++)
      if (this.pool.copies[k]! > 0) h.int(0x61000 | (k << 8) | this.pool.copies[k]!);
    for (let k = 0; k < this.pool.levels.length; k++)
      if (this.pool.levels[k]! > 0) h.int(0x62000 | (k << 8) | this.pool.levels[k]!);
    for (let s = 0; s < this.hopperCarry.length; s++) {
      if (this.hopperCarry[s]! <= 0) continue;
      h.int(0x63000 | s);
      h.int(this.hopperCarry[s]!);
    }
    for (let s = 0; s < this.cargoCarry.length; s++) {
      if (this.cargoCarry[s]! <= 0) continue;
      h.int(0x65000 | s);
      h.int(this.cargoCarry[s]!);
    }
    const vs = this.store.vehicles;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i]!;
      if (!v.active) continue;
      h.int(0x64000 | i);
      h.int(v.ownerSlot);
      hashVehicle(v, h);
    }
  }

  /** Snapshot records of the vehicles out. */
  components(out: VehicleComponent[], entityIds: EntityId[]): void {
    const vs = this.store.vehicles;
    const b = new Float64Array(9);
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i]!;
      if (!v.active) continue;
      vehicleBasis(v, b);
      const id = (VEHICLE_ENTITY_ID_BASE + i) as EntityId;
      entityIds.push(id);
      const kind = this.tuning.kinds[v.kindCode]!;
      // Body axes: x = right, y = up, z = backward (three.js convention: forward is -z).
      const q = quatFromAxes(b[6]!, b[7]!, b[8]!, b[0]!, b[1]!, b[2]!, -b[3]!, -b[4]!, -b[5]!);
      out.push({
        entityId: id,
        kindId: kind.id,
        ownerSlot: v.ownerSlot as ActorSlot,
        driverSlot: v.driverSlot >= 0 ? (v.driverSlot as ActorSlot) : null,
        transform: { position: { x: v.px, y: v.py, z: v.pz }, orientation: q },
        linearVelocity: {
          x: b[3]! * v.speed + b[6]! * v.latSpeed + b[0]! * v.vr,
          y: b[4]! * v.speed + b[7]! * v.latSpeed + b[1]! * v.vr,
          z: b[5]! * v.speed + b[8]! * v.latSpeed + b[2]! * v.vr,
        },
        angularVelocity: { x: 0, y: 0, z: 0 },
        steer: v.steer,
        speed: v.speed as never,
        gear: (["neutral", "drive", "reverse", "locked"] as const)[v.gear] ?? "neutral",
        boosting: v.boosting,
        lights: v.lights,
        intake: v.intakeDown,
        hopperLevel: hopperLevel4(v),
      });
    }
  }

  /** ShiftState vehicle records (owner id looked up by the caller). */
  shiftRecords(ownerOf: (slot: number) => PlayerId, out: VehicleInfo[]): void {
    const vs = this.store.vehicles;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i]!;
      if (!v.active) continue;
      const upgrades: Record<string, number> = {};
      for (let l = 0; l < this.tuning.lines.length; l++) {
        if (v.levels[l]! > 0) upgrades[this.tuning.lines[l]!.id] = v.levels[l]!;
      }
      out.push({
        entityId: VEHICLE_ENTITY_ID_BASE + i,
        type: this.tuning.kinds[v.kindCode]!.id,
        ownerPlayerId: ownerOf(v.ownerSlot),
        upgrades,
        occupied: v.driverSlot >= 0,
      });
    }
  }

  /** Motor Pool rows for the UI (SCR-12): every kind with copies, price and its upgrade lines. Allocates. */
  motorPoolRows(slot: number, rebateFrac: number): MotorPoolKindRow[] {
    const t = this.tuning;
    const item = new VehicleItem();
    return t.kinds.map((k) => {
      item.type = 1;
      item.kind = k.code;
      item.line = -1;
      const priceLm = this.quote(item, rebateFrac);
      return {
        kindId: k.id,
        tier: k.tier,
        offered: this.offeredKind[k.code] === 1,
        copies: this.pool.copies[k.code]!,
        priceLm,
        outIndex: this.store.indexOfOwner(slot, k.code),
        lines: k.lineCodes.map((lc) => {
          item.type = 2;
          item.kind = k.code;
          item.line = lc;
          const line = t.lines[lc]!;
          return {
            lineId: line.id,
            itemId: `${line.id}.${k.id.slice("vehicle.".length)}`,
            level: this.pool.levelOf(k.code, lc),
            maxLevel: line.costMult.length,
            priceLm: this.quote(item, rebateFrac),
          };
        }),
      };
    });
  }

  /** Vehicle kinds the shift owns (for `PlayerInfo.vehicleIds`). */
  ownedKindIds(): string[] {
    const ids: string[] = [];
    for (const k of this.tuning.kinds) if (this.pool.copies[k.code]! > 0) ids.push(k.id);
    return ids;
  }

  /** Per-actor read-out of the vehicle being driven (HUD), false when on foot. */
  readout(slot: number, out: VehicleReadout): boolean {
    const i = this.riding[slot]!;
    if (i < 0) return false;
    const v = this.store.vehicles[i]!;
    const kind = this.tuning.kinds[v.kindCode]!;
    const hnd = kind.handling!;
    out.vehicleId = VEHICLE_ENTITY_ID_BASE + i;
    out.seat = this.seatOf[slot]!;
    out.driver = out.seat === 0;
    out.seatCount = kind.seatCount;
    let occ = 0;
    for (let s = 0; s < kind.seatCount; s++) if (v.seatSlot[s]! >= 0) occ++;
    out.occupied = occ;
    out.ride = kind.ride;
    out.head = kind.head;
    out.cargoUnits = v.cargoUnits;
    out.cargoCapacity = kind.cargoCapacity;
    out.cargo01 = kind.cargoCapacity > 0 ? v.cargoLoad / kind.cargoCapacity : 0;
    out.hopperGrams = v.hopperGrams;
    out.payloadGrams = v.stats.payloadGrams;
    out.widthM = v.stats.widthM;
    out.kindId = this.tuning.kinds[v.kindCode]!.id;
    out.speed01 = Math.min(1, Math.abs(v.speed) / (v.stats.cruiseMps * v.stats.speedMult));
    out.hopper01 = hopperFill01(v);
    out.boost01 = hnd.boostMeterMs > 0 ? Math.min(1, v.boostMeterMs / hnd.boostMeterMs) : 0;
    out.boosting = v.boosting;
    out.locked = v.gear === GEAR_LOCKED;
    out.airborne = v.moveState === VEHICLE_AIRBORNE;
    out.intakeDown = v.intakeDown;
    out.lights = v.lights;
    out.hasLamps = v.stats.lampRangeM > 0;
    out.lockAvailable = v.stats.cruiseControl;
    out.tip01 = v.tipTicksLeft > 0 ? 1 - v.tipTicksLeft / v.stats.tipTicks : 0;
    out.intakeLevel = this.intakeLevel(v);
    out.tripTimeMult = v.stats.tripTimeMult;
    out.unloadTimeMult = v.stats.unloadTimeMult;
    out.tipS = v.stats.tipTicks * this.cfg.dt;
    return true;
  }

  /** Selected Wide Mouth level (0 = base width) of a vehicle. */
  private intakeLevel(v: VehicleState): number {
    let lv = 0;
    for (let l = 0; l < this.tuning.lines.length; l++) {
      if (this.tuning.lines[l]!.intakeBound && v.effLevels[l]! > lv) lv = v.effLevels[l]!;
    }
    return lv;
  }

  // ---- Checkpoint META keys ----

  /** Max level of every key this module writes (registered so validateCheckpointMeta accepts them). */
  registerKeys(max: Map<string, number>): void {
    max.set(VEH_KEY_POOLS, MAX_MOTOR_POOLS);
    for (const k of this.tuning.kinds) {
      max.set(`${VEH_KEY_COPIES}${k.code}`, MAX_VEHICLE_COPIES);
      for (const lc of k.lineCodes) max.set(`${VEH_KEY_LEVEL}${k.code}.${lc}`, this.tuning.lines[lc]!.costMult.length);
    }
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++)
      for (let d = 0; d < 3; d++) {
        max.set(`${VEH_KEY_HOPPER}${d}.${s}`, 255);
        max.set(`${VEH_KEY_CARGO}${d}.${s}`, 255);
      }
  }

  /**
   * META keys of the current state (only what differs from a fresh shift). Vehicles out are saved as their owner's
   * carried hopper dust: on restore they are back in the Motor Pool and the owner's next call brings the dust along.
   */
  captureKeys(): Record<string, number> {
    const out: Record<string, number> = {};
    if (this.pool.poolsBuilt !== this.defaultPools) out[VEH_KEY_POOLS] = this.pool.poolsBuilt;
    for (const k of this.tuning.kinds) {
      const c = this.pool.copies[k.code]!;
      if (c > 0) out[`${VEH_KEY_COPIES}${k.code}`] = c;
      for (const lc of k.lineCodes) {
        const lv = this.pool.levelOf(k.code, lc);
        if (lv > 0) out[`${VEH_KEY_LEVEL}${k.code}.${lc}`] = lv;
      }
    }
    const carry = new Int32Array(MAX_PLAYERS_PER_ROOM);
    carry.set(this.hopperCarry);
    for (const v of this.store.vehicles) if (v.active) carry[v.ownerSlot] = carry[v.ownerSlot]! + v.hopperGrams;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const g = carry[s]!;
      if (g <= 0) continue;
      for (let d = 0; d < 3; d++) out[`${VEH_KEY_HOPPER}${d}.${s}`] = (g >>> (8 * d)) & 0xff;
    }
    // Cargo aboard vehicles out is saved as the owner's carried cargo (back aboard on the next call). Additive keys.
    const cc = new Int32Array(MAX_PLAYERS_PER_ROOM);
    cc.set(this.cargoCarry);
    for (const v of this.store.vehicles) {
      if (!v.active) continue;
      for (let k = 0; k < v.cargoUnits; k++) cc[v.ownerSlot] = cc[v.ownerSlot]! + v.cargoGrams[k]!;
    }
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const g = Math.min(cc[s]!, 0xffffff);
      if (g <= 0) continue;
      for (let d = 0; d < 3; d++) out[`${VEH_KEY_CARGO}${d}.${s}`] = (g >>> (8 * d)) & 0xff;
    }
    return out;
  }

  /** Restores from validated META keys (consumed ones are deleted from `gear`). Vehicles out go home. */
  restoreKeys(gear: Record<string, number>): void {
    this.pool.poolsBuilt = gear[VEH_KEY_POOLS] ?? this.defaultPools;
    delete gear[VEH_KEY_POOLS];
    this.pool.copies.fill(0);
    this.pool.levels.fill(0);
    for (const k of this.tuning.kinds) {
      const ck = `${VEH_KEY_COPIES}${k.code}`;
      this.pool.copies[k.code] = gear[ck] ?? 0;
      delete gear[ck];
      for (const lc of k.lineCodes) {
        const lk = `${VEH_KEY_LEVEL}${k.code}.${lc}`;
        this.pool.levels[k.code * this.tuning.lines.length + lc] = gear[lk] ?? 0;
        delete gear[lk];
      }
    }
    for (const v of this.store.vehicles) {
      v.active = false;
      v.driverSlot = -1;
      v.seatSlot.fill(-1);
      v.cargoUnits = v.cargoLoad = 0;
    }
    this.driving.fill(-1);
    this.riding.fill(-1);
    this.seatOf.fill(-1);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      let g = 0;
      for (let d = 0; d < 3; d++) {
        const key = `${VEH_KEY_CARGO}${d}.${s}`;
        g |= (gear[key] ?? 0) << (8 * d);
        delete gear[key];
      }
      this.cargoCarry[s] = g;
    }
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      let g = 0;
      for (let d = 0; d < 3; d++) {
        const key = `${VEH_KEY_HOPPER}${d}.${s}`;
        g |= (gear[key] ?? 0) << (8 * d);
        delete gear[key];
      }
      this.hopperCarry[s] = g;
    }
  }
}

/** HUD read-out of the driven vehicle (reused by the caller). */
export class VehicleReadout {
  kindId = "";
  speed01 = 0;
  hopper01 = 0;
  boost01 = 0;
  boosting = false;
  locked = false;
  airborne = false;
  intakeDown = false;
  /** Running Lamps on / owned; Throttle Lock owned (HUD-15 pills). */
  lights = false;
  hasLamps = false;
  lockAvailable = false;
  /** Hopper tip progress at a Dump Plate, 0 .. 1 (0 = not tipping): drives the hopper tip animation. */
  tip01 = 0;
  /** Selected Wide Mouth level (HUD-15 pips; 0 = base width). */
  intakeLevel = 0;
  // ---- M2-W3 ----
  vehicleId = 0;
  /** Seat of the reading actor (0 = driver / handle) and whether it drives. */
  seat = 0;
  driver = true;
  seatCount = 1;
  /** Seats taken (driver included). */
  occupied = 0;
  /** RIDE_* / HEAD_* codes (tuning.ts). */
  ride = 0;
  head = 0;
  /** Cargo aboard: units, capacity (puck-equivalents), load 0 .. 1. */
  cargoUnits = 0;
  cargoCapacity = 0;
  cargo01 = 0;
  hopperGrams = 0;
  payloadGrams = 0;
  /** Cleaning width with Wide Mouth and the board, metres. */
  widthM = 0;
  // ---- M2-W9 (Fast Tip) ----
  /**
   * Round-trip time multiplier of the owned lines (`vehicleTripTimeMult`: Fast Tip x0.6 / x0.3, Afterburner, Throttle
   * Lock) times the board's. The balance model's aggregate: the sim realises it through the effects themselves (tip
   * time, boost, cruise lock, board trip cruise), so it is a read-out, never applied to speed a second time.
   */
  tripTimeMult = 1;
  /** Hopper tip time multiplier (`vehicleUnloadTimeMult`: Fast Tip x0.6 / x0.3, times the board's). */
  unloadTimeMult = 1;
  /** Hopper tip at a Dump Plate, seconds (what Fast Tip shortens). */
  tipS = 0;
}

/** One upgrade line of a Motor Pool row. */
export interface MotorPoolLineRow {
  readonly lineId: string;
  /** Purchase item id of this line for this vehicle (`vehicle_upgrade.<line>.<vehicle>`). */
  readonly itemId: string;
  readonly level: number;
  readonly maxLevel: number;
  readonly priceLm: number;
}

/** Motor Pool row of one vehicle kind (UI; allocates, never on the tick path). */
export interface MotorPoolKindRow {
  readonly kindId: string;
  readonly tier: number;
  readonly offered: boolean;
  readonly copies: number;
  /** Next copy price after the Rebate, or a negative VehicleReject code. */
  readonly priceLm: number;
  /** Store index of the asking actor's vehicle of this kind that is out, or -1. */
  readonly outIndex: number;
  readonly lines: readonly MotorPoolLineRow[];
}

/** Unit quaternion of the rotation whose columns are the body axes x, y, z (rotation matrix to quaternion). */
function quatFromAxes(
  xx: number,
  xy: number,
  xz: number,
  yx: number,
  yy: number,
  yz: number,
  zx: number,
  zy: number,
  zz: number,
): { x: number; y: number; z: number; w: number } {
  // Matrix rows: m00 = xx, m01 = yx, m02 = zx; m10 = xy, m11 = yy, m12 = zy; m20 = xz, m21 = yz, m22 = zz.
  const tr = xx + yy + zz;
  let x: number;
  let y: number;
  let z: number;
  let w: number;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s;
    x = (yz - zy) / s;
    y = (zx - xz) / s;
    z = (xy - yx) / s;
  } else if (xx > yy && xx > zz) {
    const s = Math.sqrt(1 + xx - yy - zz) * 2;
    w = (yz - zy) / s;
    x = 0.25 * s;
    y = (yx + xy) / s;
    z = (zx + xz) / s;
  } else if (yy > zz) {
    const s = Math.sqrt(1 + yy - xx - zz) * 2;
    w = (zx - xz) / s;
    x = (yx + xy) / s;
    y = 0.25 * s;
    z = (zy + yz) / s;
  } else {
    const s = Math.sqrt(1 + zz - xx - yy) * 2;
    w = (xy - yx) / s;
    x = (zx + xz) / s;
    y = (zy + yz) / s;
    z = 0.25 * s;
  }
  const n = Math.sqrt(x * x + y * y + z * z + w * w) || 1;
  return { x: x / n, y: y / n, z: z / n, w: w / n };
}
