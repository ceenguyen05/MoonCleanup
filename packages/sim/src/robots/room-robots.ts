// RoomRobots (M2-W4-T01 + M2-W5-T01): Roosts with their Sandpiper / Plover, the global Albatross, Nests with Bale
// Chutes. Deterministic and environment-agnostic; hash- and allocation-neutral while the shift owns no robot (every
// per-plot table is allocated lazily on the first deployment).
//
// Work model (WDS section 4.8): a robot works one plot at a time in lanes parallel to the plot's u axis, spacing
// 0.9 x width, rows v ascending, alternating direction; each lane's extent is probed against the plot grid when the
// lane starts. The ledger gets one flat segment per chunk (1 s, shorter for fast units) at depth 255 (robots are
// depth-agnostic), actor = shift. Lane speed = rate / spacing, so foraging removes fresh ground at the calibrated base
// rate; travel, molting and Re-site make the uptime. Chunks per tick are capped (`chunkBudget`): over budget a robot
// waits (slows down) instead of the tick growing.
//
// Local units (Sandpiper 2 rings, Plover 3 rings): nearest non-Polished patch plot first; Crop full -> Inbound ->
// Molting (bin into the Roost store; with Roost Uplink, the MVP stand-in for rails, the dust sells on arrival);
// store full without Uplink -> Roost Brimming / Crop Full; patch done -> Patch Picked Clean. Albatross: nearest Grimy
// or Opened plot by neighbour BFS (2,000 plots), else an incremental whole-Moon scan; a full 20 kg crop hops to the
// nearest Nest whose group (Nests within 100 m) is under 80 % full; a Nest next to a Receiving Gate has a Bale Chute
// (sells on arrival, no limit), others output through the rail stand-in at 2 Bales/s while their Uplink is on.
//
// Home base (2026-11-24): walking robots take the shortest way round the HQ and garage walls (through the doorways;
// `SimShell.route`), a lane that would cross a wall is walked round to its far side, and an Albatross whose hop would
// not clear a roof walks instead.

import type { EntityId, PlotGrid, PlotId, SimEventMap, SimEventName, StructureId, Tick } from "@moon-cleanup/shared";
import { PlotState, STROKE_NON_PLAYER_ACTOR_SLOT_MIN, STROKE_ACTOR_SLOT_MAX } from "@moon-cleanup/shared";
import type { GameData } from "@moon-cleanup/game-data";
import type { SimConfig } from "../config/sim-config";
import type { DustLedgerPort } from "../dust/ledger-port";
import { StrokeApplyResult } from "../dust/ledger-port";
import type { Fnv1a32 } from "../math/quantize";
import type { SimGround } from "../movement/avatar";
import type { SimShell } from "../movement/obstacles";
import { MutableStroke } from "../tools/tool";
import {
  ALBATROSS_BFS_MAX_VISITED,
  ALBATROSS_SCAN_PER_TICK,
  BALE_CHUTE_REACH_M,
  DEFAULT_ROBOT_CHUNKS_PER_TICK,
  LANE_PROBE_STEP_M,
  MAX_NESTS,
  MAX_PASSES_WITH_STATES,
  MAX_PASSES_WITHOUT_STATES,
  NEST_STRUCTURE_OFFSET,
  ROBOT_DEPTH16,
  ROBOT_ENTITY_ID_BASE,
  ROBOT_KIND_ALBATROSS,
  ROBOT_KIND_PLOVER,
  ROBOT_KIND_SANDPIPER,
  ROBOT_STRUCTURE_ID_BASE,
  RobotTuning,
} from "./tuning";
import {
  robotLightClass,
  robotStateAlerts,
  ROBOT_UI_STATE_IDS,
  RS_CROP_FULL,
  RS_FLYING,
  RS_FORAGING,
  RS_GROUNDED,
  RS_INBOUND,
  RS_MOLTING,
  RS_PATCH_PICKED_CLEAN,
  RS_RESTING,
  RS_ROOST_BRIMMING,
  type RobotEventMap,
  type RobotEventName,
  type RobotRejectReason,
  type RobotSimEvent,
} from "./events";
import { NestReadout, RobotCapsReadout, RobotPlotIntent, RobotReadout, RoostReadout } from "./readouts";

/** What the room gives the robots (bound closures; private room methods stay private). */
export interface RobotHost {
  readonly grid: PlotGrid;
  readonly ground: SimGround;
  readonly ledger: DustLedgerPort;
  /** PlotState code of `plot`, or -1 when the ledger has no plot states. */
  plotState(plot: number): number;
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  /** Sells robot dust for the shift: through Receiving Gate `gateK`, or the Uplink / rail stand-in when -1. */
  sellRobotDust(grams: number, tick: number, gateK: number): void;
  /** Index of a Receiving Gate within `reachM` of the unit direction, or -1. */
  gateIndexNear(ux: number, uy: number, uz: number, reachM: number): number;
  /** A robot chunk was applied to the ledger: pay the plot events, hand the stroke to the host pool. */
  strokeApplied(stroke: MutableStroke, tick: number): void;
  /**
   * Glide Rails (M2-W6): grams of one unit (kind 1 Puck Stack, 2 Bale) accepted onto the rail of Roost / Nest
   * `structureId` (0 when the entry is full), or -1 when it has no rail. Absent: no rails (Uplink / stand-in only).
   */
  railOutput?(structureId: number, grams: number, kind: number, tick: number): number;
  /** The structure outputs onto a rail (its store holds for the rail instead of the Uplink / stand-in). */
  railed?(structureId: number): boolean;
  /** A Roost landed after a Re-site (logistics extends its feeder rail; `auto`: Auto-Relocate rate). */
  homeMoved?(structureId: number, ux: number, uy: number, uz: number, tick: number, auto: boolean): void;
  /**
   * Auto-Relocate: true when Roost `structureId` may re-site to `plot` (its rail extension is in reach and affordable).
   * Absent: always allowed.
   */
  autoResiteOk?(structureId: number, plot: number): boolean;
  /** False: unrailed Roosts / Nests hold their output instead of using the Uplink / rail stand-in. */
  readonly standInFallback?: boolean;
  /** Clean-up Orders (M2-W10): flagged plot count and the k-th flagged plot; the nearest Albatross takes one next. */
  flaggedCount?(): number;
  flaggedAt?(k: number): number;
  /** Brightside Work Fronts (M2-CP-T03): active fronts, unit direction of front k, dot threshold of the radius. */
  workFrontCount?(): number;
  workFrontDir?(k: number, out: { x: number; y: number; z: number }): boolean;
  workFrontCos?(): number;
}

// Phases (internal; the UI state is kept separately).
const PH_IDLE = 0;
const PH_TRAVEL = 1;
const PH_LANE = 2;
const PH_DOCK = 3;
const PH_RESITE = 4;
const PH_SCAN = 5;
// What a finished travel leads to.
const NEXT_LANE = 0;
const NEXT_HOME = 1;
const NEXT_NEST = 2;
// Roost / robot flags.
const F_GROUNDED = 1;
const F_UPLINK_OFF = 2;
const MAX_LANES = 64;
/** Save key prefix (checkpoint META data keys; the key text carries the records). */
export const ROBOT_SAVE_KEY_PREFIX = "rb:";
const ROOST_RECORDS_PER_KEY = 7;
const NEST_RECORDS_PER_KEY = 8;
const B36 = "0123456789abcdefghijklmnopqrstuvwxyz";
/** Albatross hop lift: 4 s (1 - s) x min(HOP_LIFT_MAX_M, HOP_LIFT_FRAC x span), as `readout` draws it. */
const HOP_LIFT_MAX_M = 60;
const HOP_LIFT_FRAC = 0.25;

export class RoomRobots {
  readonly tuning: RobotTuning;
  private readonly grid: PlotGrid;
  private readonly R: number;
  private readonly hz: number;
  /** Robot ledger chunks allowed per tick (server scheduler hook). */
  chunkBudget = DEFAULT_ROBOT_CHUNKS_PER_TICK;
  /** Chunks deferred by the budget (counted, never thrown). */
  chunksDeferred = 0;
  private readonly plotCircumMm: number;
  private readonly laneMmPerTick: Int32Array;
  /** Bin capacity per kind, grams (Flight Plan Deep Crop multiplies it). */
  private readonly binCapGrams: Int32Array;
  /** Flight Plan extra Roost rings (0..FLIGHT_RINGS_ADD_MAX) and Albatross hop speed multiplier (Brightside). */
  private ringsAdd = 0;
  private hopSpeedMult = 1;
  /** Brightside flock behaviour: formation (0 spread, 1 sweepLine, 2 ring), Homing flags, Auto-Relocate range (m). */
  private formation = 0;
  private straggler = false;
  private punchList = false;
  private autoRelocateM = 0;

  // ---- Roosts ----
  roostCount = 0;
  private readonly roostPlot: Int32Array;
  private readonly roostUx: Float64Array;
  private readonly roostUy: Float64Array;
  private readonly roostUz: Float64Array;
  private readonly roostKind: Uint8Array;
  private readonly roostFlags: Uint8Array;
  private readonly roostStore: Int32Array;
  private readonly roostResite: Int32Array;
  private readonly roostResiteTo: Int32Array;
  /** 1 while a Roost's Re-site was started by Auto-Relocate (its rail extension is charged at the item rate). */
  private readonly roostResiteAuto: Uint8Array;
  private readonly patch: Int32Array;
  private readonly patchLen: Uint8Array;

  // ---- Nests ----
  nestCount = 0;
  private readonly nestPlot = new Int32Array(MAX_NESTS);
  private readonly nestUx = new Float64Array(MAX_NESTS);
  private readonly nestUy = new Float64Array(MAX_NESTS);
  private readonly nestUz = new Float64Array(MAX_NESTS);
  private readonly nestBales = new Int32Array(MAX_NESTS);
  private readonly nestFlags = new Uint8Array(MAX_NESTS);
  /** Receiving Gate of the Bale Chute, or -1. */
  private readonly nestChute = new Int32Array(MAX_NESTS).fill(-1);
  private nestOutTimer = 0;

  // ---- Robots (index < roostCap: the Roost's unit; then Albatross) ----
  albatrossCount = 0;
  private readonly n: number;
  private readonly rActive: Uint8Array;
  private readonly rKind: Uint8Array;
  private readonly rFlags: Uint8Array;
  private readonly rPhase: Uint8Array;
  private readonly rNext: Uint8Array;
  private readonly rUi: Uint8Array;
  private readonly rUiTick: Int32Array;
  private readonly rX: Float64Array;
  private readonly rY: Float64Array;
  private readonly rZ: Float64Array;
  private readonly rFx: Float64Array;
  private readonly rFy: Float64Array;
  private readonly rFz: Float64Array;
  private readonly rTx: Float64Array;
  private readonly rTy: Float64Array;
  private readonly rTz: Float64Array;
  private readonly rOx: Float64Array;
  private readonly rOy: Float64Array;
  private readonly rOz: Float64Array;
  private readonly rHopTicks: Int32Array;
  private readonly rBin: Int32Array;
  private readonly rMg: Int32Array;
  private readonly rTarget: Int32Array;
  private readonly rNest: Int32Array;
  private readonly rLane: Int32Array;
  private readonly rLanes: Int32Array;
  private readonly rV0: Int32Array;
  private readonly rSpacing: Int32Array;
  private readonly rU: Int32Array;
  private readonly rUEnd: Int32Array;
  private readonly rChunkU: Int32Array;
  private readonly rChunkTimer: Int32Array;
  private readonly rTimer: Int32Array;
  private readonly rHint: Int32Array;
  private readonly rScanPos: Int32Array;
  private readonly rScanBest: Int32Array;
  private readonly rScanDot: Float64Array;

  // ---- Per-plot tables (lazy) ----
  private plotClaim: Uint8Array | null = null;
  private plotPasses: Uint8Array | null = null;
  private bfsStamp: Uint32Array | null = null;
  private bfsQueue: Int32Array | null = null;
  private bfsGen = 0;
  private maxPasses = MAX_PASSES_WITHOUT_STATES;

  // ---- Scratch ----
  private readonly dir = { x: 0, y: 1, z: 0 };
  private readonly local = { u: 0, v: 0 };
  private readonly stroke = new MutableStroke();
  private readonly result = new StrokeApplyResult();
  private readonly extent = new Int32Array(2);
  /** The base shell of the current step's ground (null: none), and the operands of its `route` / `crosses` calls. */
  private shell: SimShell | null = null;
  private readonly navIo = new Float64Array(9);
  private readonly navA = new Float64Array(3);
  private readonly navB = new Float64Array(3);
  private chunksLeft = 0;
  private scanLeft = 0;
  /** Plot starts of the last step (pooled; WDS `robot.plot` intents for the netcode). */
  private readonly intents: RobotPlotIntent[] = [];
  private intentCount = 0;
  private readonly listeners: ((e: RobotSimEvent) => void)[] = [];
  /** True once the shift owned any robot or Nest (hash folds robots in from then on). */
  dirty = false;

  constructor(data: GameData, cfg: SimConfig, grid: PlotGrid, roostCapOverride?: number) {
    const t = new RobotTuning(data, cfg, roostCapOverride);
    this.tuning = t;
    this.grid = grid;
    this.R = cfg.moonRadiusM;
    this.hz = cfg.tickHz;
    const area = (4 * Math.PI * grid.params.radiusM * grid.params.radiusM) / grid.count;
    this.plotCircumMm = Math.round(Math.sqrt((2 * area) / (3 * Math.sqrt(3))) * 1.05 * 1000);
    this.laneMmPerTick = new Int32Array(t.kinds.length);
    for (const k of t.kinds) this.laneMmPerTick[k.code] = Math.max(1, Math.round((k.laneMps * 1000) / cfg.tickHz));
    this.binCapGrams = new Int32Array(t.kinds.length);
    for (const k of t.kinds) this.binCapGrams[k.code] = k.binGrams;
    const rc = t.roostCap;
    this.roostPlot = new Int32Array(rc);
    this.roostUx = new Float64Array(rc);
    this.roostUy = new Float64Array(rc);
    this.roostUz = new Float64Array(rc);
    this.roostKind = new Uint8Array(rc);
    this.roostFlags = new Uint8Array(rc);
    this.roostStore = new Int32Array(rc);
    this.roostResite = new Int32Array(rc);
    this.roostResiteTo = new Int32Array(rc);
    this.roostResiteAuto = new Uint8Array(rc);
    this.patch = new Int32Array(rc * t.maxPatch);
    this.patchLen = new Uint8Array(rc);
    const n = rc + t.albatrossCap;
    this.n = n;
    this.rActive = new Uint8Array(n);
    this.rKind = new Uint8Array(n);
    this.rFlags = new Uint8Array(n);
    this.rPhase = new Uint8Array(n);
    this.rNext = new Uint8Array(n);
    this.rUi = new Uint8Array(n).fill(RS_RESTING);
    this.rUiTick = new Int32Array(n);
    this.rX = new Float64Array(n);
    this.rY = new Float64Array(n);
    this.rZ = new Float64Array(n);
    this.rFx = new Float64Array(n);
    this.rFy = new Float64Array(n);
    this.rFz = new Float64Array(n);
    this.rTx = new Float64Array(n);
    this.rTy = new Float64Array(n);
    this.rTz = new Float64Array(n);
    this.rOx = new Float64Array(n);
    this.rOy = new Float64Array(n);
    this.rOz = new Float64Array(n);
    this.rHopTicks = new Int32Array(n);
    this.rBin = new Int32Array(n);
    this.rMg = new Int32Array(n);
    this.rTarget = new Int32Array(n).fill(-1);
    this.rNest = new Int32Array(n).fill(-1);
    this.rLane = new Int32Array(n);
    this.rLanes = new Int32Array(n);
    this.rV0 = new Int32Array(n);
    this.rSpacing = new Int32Array(n);
    this.rU = new Int32Array(n);
    this.rUEnd = new Int32Array(n);
    this.rChunkU = new Int32Array(n);
    this.rChunkTimer = new Int32Array(n);
    this.rTimer = new Int32Array(n);
    this.rHint = new Int32Array(n);
    this.rScanPos = new Int32Array(n);
    this.rScanBest = new Int32Array(n).fill(-1);
    this.rScanDot = new Float64Array(n);
    for (let k = 0; k < DEFAULT_ROBOT_CHUNKS_PER_TICK * 2; k++) this.intents.push(new RobotPlotIntent());
  }

  /** Any robot or Nest exists. */
  get active(): boolean {
    return this.roostCount > 0 || this.albatrossCount > 0 || this.nestCount > 0;
  }

  get robotCapacity(): number {
    return this.n;
  }

  onEvent(listener: (e: RobotSimEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const k = this.listeners.indexOf(listener);
      if (k >= 0) this.listeners.splice(k, 1);
    };
  }

  private emitLocal<K extends RobotEventName>(name: K, payload: RobotEventMap[K]): void {
    if (this.listeners.length === 0) return;
    const e = { name, payload } as RobotSimEvent;
    for (const l of this.listeners) l(e);
  }

  private ensureTables(host: RobotHost): void {
    if (this.plotClaim !== null) return;
    const c = this.grid.count;
    this.plotClaim = new Uint8Array(c);
    this.plotPasses = new Uint8Array(c);
    this.maxPasses = host.plotState(0) >= 0 ? MAX_PASSES_WITH_STATES : MAX_PASSES_WITHOUT_STATES;
  }

  // ---- Purchases (the room charges the wallet; these place / upgrade) ------------------------------------------

  /** Price of the next Roost, or -1 at the cap. */
  quoteRoost(): number {
    if (this.roostCount >= this.tuning.roostCap || this.roostCount + this.albatrossCount >= this.tuning.hardCap)
      return -1;
    return this.tuning.roostPrice(this.roostCount);
  }

  /** Price of the next Albatross including a bundled Nest when the Nests are full; -1 at the cap. */
  quoteAlbatross(): number {
    const t = this.tuning;
    if (this.albatrossCount >= t.albatrossCap || this.roostCount + this.albatrossCount >= t.hardCap) return -1;
    return t.albatrossPrice(this.albatrossCount) + (this.needsNest() ? t.nestPriceLm : 0);
  }

  quoteNest(): number {
    return this.nestCount >= MAX_NESTS ? -1 : this.tuning.nestPriceLm;
  }

  /** Price of upgrading the Sandpiper Roost nearest (ux, uy, uz) to a Plover; -1 when none can be upgraded. */
  quotePlover(ux: number, uy: number, uz: number): number {
    if (this.tuning.ploverUpgradeLm <= 0) return -1;
    return this.nearestSandpiperRoost(ux, uy, uz) < 0 ? -1 : this.tuning.ploverUpgradeLm;
  }

  /** The next Albatross needs a bundled Nest. */
  needsNest(): boolean {
    return this.nestCount * this.tuning.nestPerUnits <= this.albatrossCount && this.nestCount < MAX_NESTS;
  }

  private nearestSandpiperRoost(ux: number, uy: number, uz: number): number {
    let best = -1;
    let bestDot = -2;
    for (let k = 0; k < this.roostCount; k++) {
      if (this.roostKind[k] !== ROBOT_KIND_SANDPIPER) continue;
      const d = ux * this.roostUx[k]! + uy * this.roostUy[k]! + uz * this.roostUz[k]!;
      if (d > bestDot) {
        bestDot = d;
        best = k;
      }
    }
    return best;
  }

  /** Places a new Roost (with its Sandpiper) on the plot under unit direction (ux, uy, uz). Returns its index. */
  addRoost(ux: number, uy: number, uz: number, tick: number, actor: number | null, host: RobotHost): number {
    this.ensureTables(host);
    const k = this.roostCount++;
    this.dirty = true;
    this.placeRoost(k, this.plotUnder(ux, uy, uz), host);
    this.roostKind[k] = ROBOT_KIND_SANDPIPER;
    this.roostFlags[k] = 0;
    this.roostStore[k] = 0;
    this.roostResite[k] = 0;
    this.deployRobot(k, ROBOT_KIND_SANDPIPER, this.roostUx[k]!, this.roostUy[k]!, this.roostUz[k]!);
    this.emitDeployed(k, tick, actor, host);
    return k;
  }

  /** Upgrades the Sandpiper Roost nearest (ux, uy, uz) (or Roost `index` when >= 0) to a Plover. */
  upgradeRoost(index: number, ux: number, uy: number, uz: number, tick: number, host: RobotHost): number {
    const k = index >= 0 ? index : this.nearestSandpiperRoost(ux, uy, uz);
    if (k < 0 || k >= this.roostCount || this.roostKind[k] !== ROBOT_KIND_SANDPIPER) return -1;
    this.roostKind[k] = ROBOT_KIND_PLOVER;
    this.rKind[k] = ROBOT_KIND_PLOVER;
    this.buildPatch(k);
    const from = this.tuning.kinds[ROBOT_KIND_SANDPIPER]!.id;
    const to = this.tuning.kinds[ROBOT_KIND_PLOVER]!.id;
    const sid = ROBOT_STRUCTURE_ID_BASE + k;
    const rid = ROBOT_ENTITY_ID_BASE + k;
    host.emit("robot.upgraded", {
      tick: tick as Tick,
      structureId: sid as StructureId,
      robotId: rid as EntityId,
      fromKindId: from,
      toKindId: to,
    });
    this.emitLocal("robot.upgraded", { tick, structureId: sid, robotId: rid, fromKindId: from, toKindId: to });
    return k;
  }

  /** Places a Nest on the plot under (ux, uy, uz). Returns its index or -1 at the Nest ceiling. */
  addNest(ux: number, uy: number, uz: number, tick: number, actor: number | null, host: RobotHost): number {
    if (this.nestCount >= MAX_NESTS) return -1;
    this.ensureTables(host);
    const k = this.nestCount++;
    this.dirty = true;
    this.placeNest(k, this.plotUnder(ux, uy, uz), host);
    this.nestBales[k] = 0;
    this.nestFlags[k] = 0;
    this.emitLocal("robot.nest_placed", {
      tick,
      structureId: ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + k,
      plotId: this.nestPlot[k]!,
      chute: this.nestChute[k]! >= 0,
      actorSlot: actor,
    });
    return k;
  }

  /** Adds an Albatross (call `addNest` first when `needsNest()`); it takes off from its Nest. */
  addAlbatross(tick: number, actor: number | null, host: RobotHost): number {
    this.ensureTables(host);
    const i = this.tuning.roostCap + this.albatrossCount++;
    this.dirty = true;
    const nk = this.nestCount > 0 ? (this.albatrossCount - 1) % this.nestCount : -1;
    if (nk >= 0) this.deployRobot(i, ROBOT_KIND_ALBATROSS, this.nestUx[nk]!, this.nestUy[nk]!, this.nestUz[nk]!);
    else this.deployRobot(i, ROBOT_KIND_ALBATROSS, 0, 1, 0);
    this.emitDeployed(i, tick, actor, host);
    return i;
  }

  private emitDeployed(i: number, tick: number, actor: number | null, host: RobotHost): void {
    const kindId = this.tuning.kinds[this.rKind[i]!]!.id;
    const rid = ROBOT_ENTITY_ID_BASE + i;
    const home = i < this.tuning.roostCap ? ROBOT_STRUCTURE_ID_BASE + i : -1;
    host.emit("robot.deployed", {
      tick: tick as Tick,
      robotId: rid as EntityId,
      kindId,
      roostId: home >= 0 ? (home as EntityId) : null,
      actorSlot: actor,
    });
    this.emitLocal("robot.deployed", { tick, robotId: rid, kindId, homeId: home, actorSlot: actor });
  }

  private deployRobot(i: number, kind: number, ux: number, uy: number, uz: number): void {
    this.rActive[i] = 1;
    this.rKind[i] = kind;
    this.rFlags[i] = 0;
    this.rPhase[i] = PH_IDLE;
    this.rUi[i] = RS_RESTING;
    this.rX[i] = ux;
    this.rY[i] = uy;
    this.rZ[i] = uz;
    this.rBin[i] = 0;
    this.rMg[i] = 0;
    this.rTarget[i] = -1;
    this.rNest[i] = -1;
    this.rTimer[i] = 0;
    this.rHopTicks[i] = 0;
    this.rScanBest[i] = -1;
    this.rHint[i] = 0;
  }

  private plotUnder(ux: number, uy: number, uz: number): number {
    const l = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    const d = this.dir;
    d.x = ux / l;
    d.y = uy / l;
    d.z = uz / l;
    return this.grid.plotAt(d);
  }

  private placeRoost(k: number, plot: number, host: RobotHost): void {
    void host;
    this.roostPlot[k] = plot;
    const c = this.grid.centerDirection(plot as PlotId);
    this.roostUx[k] = c.x;
    this.roostUy[k] = c.y;
    this.roostUz[k] = c.z;
    this.buildPatch(k);
  }

  private placeNest(k: number, plot: number, host: RobotHost): void {
    this.nestPlot[k] = plot;
    const c = this.grid.centerDirection(plot as PlotId);
    this.nestUx[k] = c.x;
    this.nestUy[k] = c.y;
    this.nestUz[k] = c.z;
    this.nestChute[k] = host.gateIndexNear(c.x, c.y, c.z, BALE_CHUTE_REACH_M);
  }

  /** Patch of Roost k: its plot and `rings` neighbour rings (BFS, neighbour order: deterministic). */
  private buildPatch(k: number): void {
    const t = this.tuning;
    const rings = Math.min(t.kinds[this.roostKind[k]!]!.rings + this.ringsAdd, t.maxRings);
    const base = k * t.maxPatch;
    const p = this.patch;
    p[base] = this.roostPlot[k]!;
    let len = 1;
    let ringStart = 0;
    for (let r = 0; r < rings; r++) {
      const ringEnd = len;
      for (let q = ringStart; q < ringEnd; q++) {
        const nb = this.grid.neighbors(p[base + q]! as PlotId);
        for (let j = 0; j < nb.length && len < t.maxPatch; j++) {
          const id = nb[j]!;
          let seen = false;
          for (let s = 0; s < len; s++) {
            if (p[base + s] === id) {
              seen = true;
              break;
            }
          }
          if (!seen) p[base + len++] = id;
        }
      }
      ringStart = ringEnd;
    }
    this.patchLen[k] = len;
  }

  // ---- Commands -----------------------------------------------------------------------------------------------

  /** Roost index of a structure id, or -1. */
  roostOfStructure(structureId: number): number {
    const k = structureId - ROBOT_STRUCTURE_ID_BASE;
    return k >= 0 && k < this.roostCount ? k : -1;
  }

  nestOfStructure(structureId: number): number {
    const k = structureId - ROBOT_STRUCTURE_ID_BASE - NEST_STRUCTURE_OFFSET;
    return k >= 0 && k < this.nestCount ? k : -1;
  }

  /** Albatross robot index of an entity id, or -1. */
  albatrossOfEntity(entityId: number): number {
    const i = entityId - ROBOT_ENTITY_ID_BASE;
    return i >= this.tuning.roostCap && i < this.tuning.roostCap + this.albatrossCount ? i : -1;
  }

  /** Grounds (switches off) or releases a Roost's unit / an Albatross. */
  setGrounded(structureOrEntityId: number, grounded: boolean): RobotRejectReason | null {
    const k = this.roostOfStructure(structureOrEntityId);
    if (k >= 0) {
      this.roostFlags[k] = grounded ? this.roostFlags[k]! | F_GROUNDED : this.roostFlags[k]! & ~F_GROUNDED;
      if (grounded) this.recallRobot(k);
      else if (this.rPhase[k] === PH_IDLE) this.rTimer[k] = 0;
      return null;
    }
    const i = this.albatrossOfEntity(structureOrEntityId);
    if (i < 0) return "unknown_structure";
    this.rFlags[i] = grounded ? this.rFlags[i]! | F_GROUNDED : this.rFlags[i]! & ~F_GROUNDED;
    if (grounded) this.unclaim(i);
    if (grounded && (this.rPhase[i] === PH_LANE || this.rPhase[i] === PH_SCAN)) this.rPhase[i] = PH_IDLE;
    this.rTimer[i] = 0;
    return null;
  }

  /** Roost Uplink / Nest output stand-in on or off. */
  toggleUplink(structureId: number): RobotRejectReason | null {
    const k = this.roostOfStructure(structureId);
    if (k >= 0) {
      this.roostFlags[k] = this.roostFlags[k]! ^ F_UPLINK_OFF;
      this.rTimer[k] = 0;
      return null;
    }
    const nk = this.nestOfStructure(structureId);
    if (nk < 0) return "unknown_structure";
    this.nestFlags[nk] = this.nestFlags[nk]! ^ F_UPLINK_OFF;
    return null;
  }

  /**
   * Re-site Roost `structureId` to `plot` (>= 0), or to the nearest plot with work within resiteMaxM (plot < 0).
   * Free; the Roost packs for resiteDowntimeS, then lands and its unit resumes.
   */
  resite(structureId: number, plot: number, tick: number, host: RobotHost): RobotRejectReason | null {
    const k = this.roostOfStructure(structureId);
    if (k < 0) return "unknown_structure";
    if (this.roostResite[k]! > 0) return "busy";
    const grid = this.grid;
    let to = plot;
    if (to >= 0) {
      if (to >= grid.count) return "invalid_target";
      if (
        this.chordM(this.roostUx[k]!, this.roostUy[k]!, this.roostUz[k]!, grid.centerDirection(to as PlotId)) >
        this.tuning.resiteMaxM
      ) {
        return "invalid_target";
      }
    } else {
      to = this.nearestWorkWithin(this.roostPlot[k]!, this.tuning.resiteMaxM, host);
      if (to < 0) return "invalid_target";
    }
    if (to === this.roostPlot[k]) return "invalid_target";
    this.recallRobot(k);
    this.unclaim(k);
    this.rX[k] = this.roostUx[k]!;
    this.rY[k] = this.roostUy[k]!;
    this.rZ[k] = this.roostUz[k]!;
    this.rPhase[k] = PH_RESITE;
    this.roostResite[k] = Math.max(1, this.tuning.resiteTicks);
    this.roostResiteTo[k] = to;
    this.roostResiteAuto[k] = 0;
    this.setUi(k, RS_FLYING, tick, host);
    this.emitLocal("robot.roost_resited", {
      tick,
      structureId,
      fromPlotId: this.roostPlot[k]!,
      toPlotId: to,
      started: true,
    });
    return null;
  }

  private recallRobot(k: number): void {
    this.unclaim(k);
    const ph = this.rPhase[k]!;
    if (ph === PH_LANE || ph === PH_TRAVEL || ph === PH_IDLE) {
      this.startTravelHome(k);
    }
  }

  private chordM(
    ux: number,
    uy: number,
    uz: number,
    c: { readonly x: number; readonly y: number; readonly z: number },
  ): number {
    const dx = ux - c.x;
    const dy = uy - c.y;
    const dz = uz - c.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz) * this.R;
  }

  /** BFS from `start` for the nearest plot with robot work within `maxM` (bounded). */
  private nearestWorkWithin(start: number, maxM: number, host: RobotHost): number {
    this.ensureBfs();
    const stamp = this.bfsStamp!;
    const q = this.bfsQueue!;
    const gen = ++this.bfsGen;
    const s = this.grid.centerDirection(start as PlotId);
    const sx = s.x;
    const sy = s.y;
    const sz = s.z;
    let head = 0;
    let tail = 0;
    q[tail++] = start;
    stamp[start] = gen;
    while (head < tail) {
      const p = q[head++]!;
      if (p !== start && !this.plotDone(p, host)) return p;
      const nb = this.grid.neighbors(p as PlotId);
      for (let j = 0; j < nb.length; j++) {
        const id = nb[j]!;
        if (stamp[id] === gen || tail >= q.length) continue;
        stamp[id] = gen;
        if (this.chordM(sx, sy, sz, this.grid.centerDirection(id)) > maxM) continue;
        q[tail++] = id;
      }
    }
    return -1;
  }

  private ensureBfs(): void {
    if (this.bfsStamp !== null) return;
    this.bfsStamp = new Uint32Array(this.grid.count);
    this.bfsQueue = new Int32Array(ALBATROSS_BFS_MAX_VISITED + 8);
  }

  // ---- Step -----------------------------------------------------------------------------------------------------

  step(tick: number, host: RobotHost): void {
    this.intentCount = 0;
    if (!this.active) return;
    this.chunksLeft = this.chunkBudget;
    this.scanLeft = ALBATROSS_SCAN_PER_TICK;
    const obs = host.ground.obstacles;
    this.shell = obs === undefined || obs === null || obs.shell === undefined ? null : obs.shell;
    const rc = this.tuning.roostCap;
    for (let k = 0; k < this.roostCount; k++) {
      if (this.roostResite[k]! > 0 && --this.roostResite[k]! === 0) this.landResite(k, tick, host);
    }
    for (let i = 0; i < this.n; i++) {
      if (this.rActive[i] !== 1) continue;
      if (i < rc) this.stepLocal(i, tick, host);
      else this.stepAlbatross(i, tick, host);
    }
    if (host.railOutput !== undefined && this.roostCount > 0) this.stepRoostRails(tick, host);
    this.stepNests(tick, host);
  }

  private landResite(k: number, tick: number, host: RobotHost): void {
    const from = this.roostPlot[k]!;
    this.placeRoost(k, this.roostResiteTo[k]!, host);
    this.rX[k] = this.roostUx[k]!;
    this.rY[k] = this.roostUy[k]!;
    this.rZ[k] = this.roostUz[k]!;
    this.rPhase[k] = PH_IDLE;
    this.rTimer[k] = 0;
    const sid = ROBOT_STRUCTURE_ID_BASE + k;
    host.emit("robot.roost_resited", {
      tick: tick as Tick,
      structureId: sid as StructureId,
      fromPlotId: from as PlotId,
      toPlotId: this.roostPlot[k]! as PlotId,
    });
    this.emitLocal("robot.roost_resited", {
      tick,
      structureId: sid,
      fromPlotId: from,
      toPlotId: this.roostPlot[k]!,
      started: false,
    });
    const auto = this.roostResiteAuto[k] === 1;
    this.roostResiteAuto[k] = 0;
    host.homeMoved?.(sid, this.roostUx[k]!, this.roostUy[k]!, this.roostUz[k]!, tick, auto);
  }

  private stepLocal(i: number, tick: number, host: RobotHost): void {
    switch (this.rPhase[i]) {
      case PH_RESITE:
        return;
      case PH_IDLE:
        if (this.rTimer[i]! > 0) {
          this.rTimer[i]!--;
          return;
        }
        this.decideLocal(i, tick, host);
        return;
      case PH_TRAVEL:
        if (this.travel(i)) this.arrive(i, tick, host);
        return;
      case PH_LANE:
        this.stepLane(i, tick, host);
        return;
      case PH_DOCK:
        if (--this.rTimer[i]! > 0) return;
        this.finishMolt(i, tick, host);
        this.decideLocal(i, tick, host);
        return;
      default:
        this.rPhase[i] = PH_IDLE;
    }
  }

  /** At the Roost: molt, wait on a full store, or go to work. */
  private decideLocal(i: number, tick: number, host: RobotHost): void {
    const t = this.tuning;
    const kind = t.kinds[this.rKind[i]!]!;
    const flags = this.roostFlags[i]!;
    const home = this.atHome(i);
    if (!home) {
      this.startTravelHome(i);
      this.setUi(i, RS_INBOUND, tick, host);
      return;
    }
    const direct = this.sellsDirect(i, flags, host);
    // Uplink on: whatever sits in the store sells now (pays on arrival).
    if (direct && this.roostStore[i]! > 0) {
      const g = this.roostStore[i]!;
      this.roostStore[i] = 0;
      this.deliver(ROBOT_STRUCTURE_ID_BASE + i, g, tick, -1, host);
    }
    if ((flags & F_GROUNDED) !== 0) {
      this.rPhase[i] = PH_IDLE;
      this.rTimer[i] = t.idleRecheckTicks;
      this.setUi(i, RS_GROUNDED, tick, host);
      return;
    }
    if (this.rBin[i]! > 0) {
      const room = kind.storeGrams - this.roostStore[i]!;
      if (direct || room > 0) {
        this.rPhase[i] = PH_DOCK;
        this.rTimer[i] = kind.dockTicks;
        this.setUi(i, RS_MOLTING, tick, host);
        return;
      }
      if (this.rBin[i]! >= this.binCapGrams[kind.code]!) {
        this.rPhase[i] = PH_IDLE;
        this.rTimer[i] = t.idleRecheckTicks;
        this.setUi(i, RS_CROP_FULL, tick, host);
        return;
      }
      if (this.rTarget[i]! < 0) {
        this.rPhase[i] = PH_IDLE;
        this.rTimer[i] = t.idleRecheckTicks;
        this.setUi(i, RS_ROOST_BRIMMING, tick, host);
        return;
      }
    }
    if (this.rTarget[i]! >= 0 && !this.plotDone(this.rTarget[i]!, host)) {
      this.resumeLane(i, tick, host);
      return;
    }
    this.unclaim(i);
    const p = this.pickPatchTarget(i, host);
    if (p >= 0) {
      this.beginPlot(i, p, tick, host);
      return;
    }
    // Auto-Relocate (Brightside Flight Plan item): a picked-clean patch re-sites its Roost to the nearest work in range.
    if (this.autoRelocateM > 0 && i < this.roostCount && this.roostResite[i] === 0) {
      const to = this.nearestWorkWithin(this.roostPlot[i]!, this.autoRelocateM, host);
      const sid = ROBOT_STRUCTURE_ID_BASE + i;
      // The rail extension is charged on landing (2 LM/m); skip a move the shift cannot pay or that would drop the rail.
      if (to >= 0 && to !== this.roostPlot[i] && (host.autoResiteOk === undefined || host.autoResiteOk(sid, to))) {
        if (this.resite(sid, to, tick, host) === null) {
          this.roostResiteAuto[i] = 1;
          return;
        }
      }
    }
    this.rPhase[i] = PH_IDLE;
    this.rTimer[i] = t.idleRecheckTicks;
    const ui = this.rUi[i]!;
    this.setUi(
      i,
      ui === RS_FORAGING || ui === RS_INBOUND || ui === RS_MOLTING || ui === RS_FLYING || ui === RS_PATCH_PICKED_CLEAN
        ? RS_PATCH_PICKED_CLEAN
        : RS_RESTING,
      tick,
      host,
    );
  }

  private finishMolt(i: number, tick: number, host: RobotHost): void {
    const kind = this.tuning.kinds[this.rKind[i]!]!;
    const bin = this.rBin[i]!;
    if (bin <= 0) return;
    const sid = ROBOT_STRUCTURE_ID_BASE + i;
    if (this.sellsDirect(i, this.roostFlags[i]!, host)) {
      this.rBin[i] = 0;
      this.emitLocal("robot.molted", {
        tick,
        robotId: ROBOT_ENTITY_ID_BASE + i,
        structureId: sid,
        grams: bin,
        storeGrams: 0,
      });
      this.deliver(sid, bin, tick, -1, host);
      return;
    }
    const moved = Math.min(bin, Math.max(0, kind.storeGrams - this.roostStore[i]!));
    this.rBin[i] = bin - moved;
    this.roostStore[i] = this.roostStore[i]! + moved;
    this.emitLocal("robot.molted", {
      tick,
      robotId: ROBOT_ENTITY_ID_BASE + i,
      structureId: sid,
      grams: moved,
      storeGrams: this.roostStore[i]!,
    });
  }

  /**
   * Roost k sells its store / molt straight away: Uplink on and no rail (with a rail the store holds and drains onto
   * the rail as Puck Stacks; with `standInFallback` false an unrailed Roost holds too).
   */
  private sellsDirect(k: number, flags: number, host: RobotHost): boolean {
    if ((flags & F_UPLINK_OFF) !== 0) return false;
    if (host.railed !== undefined && host.railed(ROBOT_STRUCTURE_ID_BASE + k)) return false;
    return host.standInFallback !== false;
  }

  /** Railed Roosts drain their store onto the rail (one Puck Stack per accepted push; the rail caps the rate). */
  private stepRoostRails(tick: number, host: RobotHost): void {
    const out = host.railOutput;
    if (out === undefined) return;
    for (let k = 0; k < this.roostCount; k++) {
      const store = this.roostStore[k]!;
      if (store <= 0 || this.roostResite[k]! > 0) continue;
      const sid = ROBOT_STRUCTURE_ID_BASE + k;
      const took = out.call(host, sid, store, 1, tick);
      if (took > 0) {
        this.roostStore[k] = store - took;
        this.emitLocal("robot.delivered", { tick, structureId: sid, grams: took, uplink: false });
      }
    }
  }

  /** Unit direction of Roost / Nest `structureId` into `out`; false when unknown. */
  homeDir(structureId: number, out: { x: number; y: number; z: number }): boolean {
    const k = this.roostOfStructure(structureId);
    if (k >= 0) {
      out.x = this.roostUx[k]!;
      out.y = this.roostUy[k]!;
      out.z = this.roostUz[k]!;
      return true;
    }
    const nk = this.nestOfStructure(structureId);
    if (nk < 0) return false;
    out.x = this.nestUx[nk]!;
    out.y = this.nestUy[nk]!;
    out.z = this.nestUz[nk]!;
    return true;
  }

  /** Re-checks the Bale Chutes of every Nest (a Field Gate was placed). */
  refreshChutes(host: RobotHost): void {
    for (let k = 0; k < this.nestCount; k++) {
      this.nestChute[k] = host.gateIndexNear(this.nestUx[k]!, this.nestUy[k]!, this.nestUz[k]!, BALE_CHUTE_REACH_M);
    }
  }

  private deliver(structureId: number, grams: number, tick: number, gateK: number, host: RobotHost): void {
    if (grams <= 0) return;
    host.sellRobotDust(grams, tick, gateK);
    this.emitLocal("robot.delivered", { tick, structureId, grams, uplink: gateK < 0 });
  }

  private atHome(i: number): boolean {
    const dx = this.rX[i]! - this.roostUx[i]!;
    const dy = this.rY[i]! - this.roostUy[i]!;
    const dz = this.rZ[i]! - this.roostUz[i]!;
    return dx * dx + dy * dy + dz * dz < 1e-14;
  }

  private startTravelHome(i: number): void {
    this.rTx[i] = this.roostUx[i]!;
    this.rTy[i] = this.roostUy[i]!;
    this.rTz[i] = this.roostUz[i]!;
    this.rNext[i] = NEXT_HOME;
    this.rHopTicks[i] = 0;
    this.rPhase[i] = PH_TRAVEL;
  }

  /** Nearest patch plot with work, unclaimed (dot with the robot position). */
  private pickPatchTarget(i: number, host: RobotHost): number {
    const base = i * this.tuning.maxPatch;
    const len = this.patchLen[i]!;
    const claim = this.plotClaim!;
    const x = this.rX[i]!;
    const y = this.rY[i]!;
    const z = this.rZ[i]!;
    let best = -1;
    let bestDot = -Infinity;
    // Formation: ring scores by distance from the Roost plot (outermost first); sweepLine by one fixed axis.
    const form = this.formation;
    const home = form === 2 && len > 0 ? this.grid.centerDirection(this.patch[base]! as PlotId) : null;
    const hx = home?.x ?? 0;
    const hy = home?.y ?? 0;
    const hz = home?.z ?? 0;
    for (let s = 0; s < len; s++) {
      const p = this.patch[base + s]!;
      if (claim[p] !== 0 || this.plotDone(p, host)) continue;
      const c = this.grid.centerDirection(p as PlotId);
      const d = form === 1 ? -c.x : form === 2 ? -(hx * c.x + hy * c.y + hz * c.z) : x * c.x + y * c.y + z * c.z;
      if (d > bestDot) {
        bestDot = d;
        best = p;
      }
    }
    return best;
  }

  /** Polished / Empty, or given up on after the pass limit. */
  private plotDone(p: number, host: RobotHost): boolean {
    if (this.plotPasses![p]! >= this.maxPasses) return true;
    const st = host.plotState(p);
    if (st === PlotState.Polished || st === PlotState.Empty) return true;
    return host.ledger.isEmptyPlot(p as PlotId);
  }

  private unclaim(i: number): void {
    const p = this.rTarget[i]!;
    if (p >= 0 && this.plotClaim !== null) this.plotClaim[p] = 0;
    this.rTarget[i] = -1;
  }

  /** Claims `plot`, plans its lanes and travels to the first lane. */
  private beginPlot(i: number, plot: number, tick: number, host: RobotHost): void {
    const kind = this.tuning.kinds[this.rKind[i]!]!;
    this.plotClaim![plot] = 1;
    this.rTarget[i] = plot;
    const spacing = Math.max(1, Math.round(kind.spacingM * 1000));
    const lanes = Math.min(MAX_LANES, Math.floor((2 * this.plotCircumMm) / spacing) + 1);
    this.rLanes[i] = lanes;
    this.rSpacing[i] = spacing;
    this.rV0[i] = -Math.round(((lanes - 1) * spacing) / 2);
    this.rLane[i] = -1;
    if (this.intentCount < this.intents.length) {
      const it = this.intents[this.intentCount++]!;
      it.robotId = ROBOT_ENTITY_ID_BASE + i;
      it.plotId = plot;
      it.startTick = tick;
      it.widthCm = kind.widthCm;
      it.depth16 = ROBOT_DEPTH16;
      it.speedCmPerS = Math.round(kind.laneMps * 100);
      it.lanes = lanes;
      it.v0Mm = this.rV0[i]!;
      it.spacingMm = spacing;
    }
    this.emitLocal("robot.plot_started", { tick, robotId: ROBOT_ENTITY_ID_BASE + i, plotId: plot, lanes });
    this.nextLane(i, tick, host);
  }

  /** Advances to the next lane with a non-empty extent and travels to its start; finishes the plot after the last. */
  private nextLane(i: number, tick: number, host: RobotHost): void {
    const plot = this.rTarget[i]!;
    const lanes = this.rLanes[i]!;
    let lane = this.rLane[i]! + 1;
    for (; lane < lanes; lane++) {
      const v = this.rV0[i]! + lane * this.rSpacing[i]!;
      if (this.laneExtent(plot, v)) break;
    }
    if (lane >= lanes) {
      this.finishPlot(i, tick, host);
      return;
    }
    this.rLane[i] = lane;
    const ext = this.extent;
    const forward = (lane & 1) === 0;
    this.rU[i] = forward ? ext[0]! : ext[1]!;
    this.rUEnd[i] = forward ? ext[1]! : ext[0]!;
    this.rChunkU[i] = this.rU[i]!;
    this.rChunkTimer[i] = 0;
    this.travelToLanePoint(i);
  }

  private travelToLanePoint(i: number): void {
    const d = this.dir;
    this.grid.fromPlotLocal(
      this.rTarget[i]! as PlotId,
      this.rU[i]!,
      this.rV0[i]! + this.rLane[i]! * this.rSpacing[i]!,
      d,
    );
    this.rTx[i] = d.x;
    this.rTy[i] = d.y;
    this.rTz[i] = d.z;
    this.rNext[i] = NEXT_LANE;
    this.startTravel(i);
  }

  private startTravel(i: number): void {
    this.rPhase[i] = PH_TRAVEL;
    if (this.rKind[i] !== ROBOT_KIND_ALBATROSS) {
      this.rHopTicks[i] = 0;
      return;
    }
    // Albatross: one ballistic hop (no gliding), duration from the distance within the hop bounds.
    const t = this.tuning;
    const dx = this.rTx[i]! - this.rX[i]!;
    const dy = this.rTy[i]! - this.rY[i]!;
    const dz = this.rTz[i]! - this.rZ[i]!;
    const distM = Math.sqrt(dx * dx + dy * dy + dz * dz) * this.R;
    if (distM < 5) {
      this.rHopTicks[i] = 0;
      return;
    }
    const kind = t.kinds[ROBOT_KIND_ALBATROSS]!;
    const shell = this.shell;
    if (shell !== null) {
      // A hop that would not clear a roof (or starts / ends in a building) walks round instead.
      const io = this.navIo;
      io[0] = this.rX[i]!;
      io[1] = this.rY[i]!;
      io[2] = this.rZ[i]!;
      io[3] = this.rTx[i]!;
      io[4] = this.rTy[i]!;
      io[5] = this.rTz[i]!;
      io[6] = HOP_LIFT_MAX_M;
      io[7] = HOP_LIFT_FRAC;
      if (!shell.hopClear(io)) {
        this.rHopTicks[i] = 0;
        return;
      }
    }
    const ticks = Math.min(
      t.hopMaxTicks,
      Math.max(t.hopMinTicks, Math.round((distM / (kind.travelMps * this.hopSpeedMult)) * this.hz)),
    );
    this.rHopTicks[i] = ticks;
    this.rTimer[i] = ticks;
    this.rOx[i] = this.rX[i]!;
    this.rOy[i] = this.rY[i]!;
    this.rOz[i] = this.rZ[i]!;
  }

  /** Resume the claimed plot at the current lane point (after molting / a Bale drop). */
  private resumeLane(i: number, tick: number, host: RobotHost): void {
    if (this.rLane[i]! < 0) {
      this.nextLane(i, tick, host);
      return;
    }
    this.travelToLanePoint(i);
    this.setUi(i, RS_FLYING, tick, host);
  }

  /** Lane extent at row v (mm) into `extent` (u min, u max); false when the lane misses the plot. */
  private laneExtent(plot: number, v: number): boolean {
    if (!this.inPlot(plot, 0, v)) return false;
    const step = LANE_PROBE_STEP_M * 1000;
    const lim = this.plotCircumMm;
    let hi = 0;
    while (hi + step <= lim && this.inPlot(plot, hi + step, v)) hi += step;
    let lo = 0;
    while (lo - step >= -lim && this.inPlot(plot, lo - step, v)) lo -= step;
    const half = step >> 1;
    this.extent[0] = Math.max(-lim, lo - half);
    this.extent[1] = Math.min(lim, hi + half);
    return this.extent[1]! > this.extent[0]!;
  }

  private inPlot(plot: number, u: number, v: number): boolean {
    const d = this.dir;
    this.grid.fromPlotLocal(plot as PlotId, u, v, d);
    return this.grid.plotAt(d, plot as PlotId) === plot;
  }

  private finishPlot(i: number, tick: number, host: RobotHost): void {
    const p = this.rTarget[i]!;
    if (p >= 0) {
      const passes = this.plotPasses!;
      if (passes[p]! < 255) passes[p] = passes[p]! + 1;
    }
    this.unclaim(i);
    this.rLane[i] = -1;
    if (this.rKind[i] === ROBOT_KIND_ALBATROSS) {
      this.decideAlbatross(i, tick, host);
      return;
    }
    const next = this.pickPatchTarget(i, host);
    if (next >= 0 && (this.roostFlags[i]! & F_GROUNDED) === 0) {
      this.beginPlot(i, next, tick, host);
      this.setUi(i, RS_FLYING, tick, host);
      return;
    }
    this.startTravelHome(i);
    this.setUi(i, RS_INBOUND, tick, host);
  }

  /** Walk / hop one tick toward the travel target; true on arrival. */
  private travel(i: number): boolean {
    const hop = this.rHopTicks[i]!;
    if (hop > 0) {
      const left = --this.rTimer[i]!;
      if (left <= 0) {
        this.setPos(i, this.rTx[i]!, this.rTy[i]!, this.rTz[i]!);
        this.rHopTicks[i] = 0;
        return true;
      }
      const s = 1 - left / hop;
      const ox = this.rOx[i]!;
      const oy = this.rOy[i]!;
      const oz = this.rOz[i]!;
      this.setPos(i, ox + (this.rTx[i]! - ox) * s, oy + (this.rTy[i]! - oy) * s, oz + (this.rTz[i]! - oz) * s);
      return false;
    }
    const kind = this.tuning.kinds[this.rKind[i]!]!;
    // Next corner or doorway of the way round the base walls, else straight at the target.
    const io = this.navIo;
    let routed = false;
    if (this.shell !== null) {
      io[0] = this.rX[i]!;
      io[1] = this.rY[i]!;
      io[2] = this.rZ[i]!;
      io[3] = this.rTx[i]!;
      io[4] = this.rTy[i]!;
      io[5] = this.rTz[i]!;
      routed = this.shell.route(io);
    }
    if (!routed) {
      io[6] = this.rTx[i]!;
      io[7] = this.rTy[i]!;
      io[8] = this.rTz[i]!;
    }
    const dx = io[6]! - this.rX[i]!;
    const dy = io[7]! - this.rY[i]!;
    const dz = io[8]! - this.rZ[i]!;
    const chord = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const stepRad = kind.travelMps / this.hz / this.R;
    if (chord <= stepRad) {
      if (routed) {
        this.setPos(i, io[6]!, io[7]!, io[8]!);
        return false;
      }
      this.rX[i] = this.rTx[i]!;
      this.rY[i] = this.rTy[i]!;
      this.rZ[i] = this.rTz[i]!;
      return true;
    }
    const f = stepRad / chord;
    this.setPos(i, this.rX[i]! + dx * f, this.rY[i]! + dy * f, this.rZ[i]! + dz * f);
    return false;
  }

  /** Normalised position write; the forward vector follows the motion. */
  private setPos(i: number, x: number, y: number, z: number): void {
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    const nx = x / l;
    const ny = y / l;
    const nz = z / l;
    const fx = nx - this.rX[i]!;
    const fy = ny - this.rY[i]!;
    const fz = nz - this.rZ[i]!;
    const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
    if (fl > 1e-12) {
      this.rFx[i] = fx / fl;
      this.rFy[i] = fy / fl;
      this.rFz[i] = fz / fl;
    }
    this.rX[i] = nx;
    this.rY[i] = ny;
    this.rZ[i] = nz;
  }

  private arrive(i: number, tick: number, host: RobotHost): void {
    switch (this.rNext[i]) {
      case NEXT_LANE:
        if (this.rTarget[i]! < 0) {
          if (this.rKind[i] === ROBOT_KIND_ALBATROSS) this.decideAlbatross(i, tick, host);
          else this.decideLocal(i, tick, host);
          return;
        }
        this.rPhase[i] = PH_LANE;
        this.setUi(i, RS_FORAGING, tick, host);
        return;
      case NEXT_HOME:
        this.rPhase[i] = PH_IDLE;
        this.rTimer[i] = 0;
        this.decideLocal(i, tick, host);
        return;
      case NEXT_NEST:
        this.rPhase[i] = PH_DOCK;
        this.rTimer[i] = this.tuning.kinds[ROBOT_KIND_ALBATROSS]!.dockTicks;
        this.setUi(i, RS_MOLTING, tick, host);
        return;
      default:
        this.rPhase[i] = PH_IDLE;
    }
  }

  /** One tick along the lane; a ledger chunk when due (budget permitting). */
  private stepLane(i: number, tick: number, host: RobotHost): void {
    const kind = this.tuning.kinds[this.rKind[i]!]!;
    const u = this.rU[i]!;
    const end = this.rUEnd[i]!;
    const dirSign = end >= u ? 1 : -1;
    const timer = this.rChunkTimer[i]! + 1;
    const due = timer >= kind.chunkTicks;
    if (due && this.chunksLeft <= 0) {
      // Over budget: the robot waits a tick (slows down) instead of the tick growing.
      this.chunksDeferred++;
      return;
    }
    let nu = u + dirSign * this.laneMmPerTick[kind.code]!;
    const reached = dirSign > 0 ? nu >= end : nu <= end;
    if (reached) nu = end;
    this.rU[i] = nu;
    this.rChunkTimer[i] = timer;
    const v = this.rV0[i]! + this.rLane[i]! * this.rSpacing[i]!;
    const d = this.dir;
    const plot = this.rTarget[i]!;
    this.grid.fromPlotLocal(plot as PlotId, nu, v, d);
    if (this.laneCrossesWall(i, d.x, d.y, d.z)) {
      // Clean what was swept up to the wall, then walk round to the lane's far side and go on from there.
      if (this.chunksLeft > 0 && u !== this.rChunkU[i]) {
        this.chunksLeft--;
        this.applyChunk(i, kind.code, plot, this.rChunkU[i]!, u, v, tick, host);
      }
      this.rChunkU[i] = nu;
      this.rChunkTimer[i] = 0;
      if (reached) {
        this.nextLane(i, tick, host);
        return;
      }
      this.travelToLanePoint(i);
      return;
    }
    this.setPos(i, d.x, d.y, d.z);
    if ((due || reached) && this.chunksLeft > 0) {
      this.chunksLeft--;
      this.applyChunk(i, kind.code, plot, this.rChunkU[i]!, nu, v, tick, host);
      this.rChunkU[i] = nu;
      this.rChunkTimer[i] = 0;
    }
    if (this.rBin[i]! >= this.binCapGrams[kind.code]!) {
      if (reached) this.advanceLaneMarker(i);
      if (kind.code === ROBOT_KIND_ALBATROSS) this.decideAlbatross(i, tick, host);
      else {
        this.startTravelHome(i);
        this.setUi(i, RS_INBOUND, tick, host);
      }
      return;
    }
    if (reached) this.nextLane(i, tick, host);
  }

  /** A wall of the base stands between robot `i` and the unit direction (x, y, z). */
  private laneCrossesWall(i: number, x: number, y: number, z: number): boolean {
    const shell = this.shell;
    if (shell === null) return false;
    const a = this.navA;
    a[0] = this.rX[i]!;
    a[1] = this.rY[i]!;
    a[2] = this.rZ[i]!;
    if (!shell.near(a)) return false;
    const b = this.navB;
    b[0] = x;
    b[1] = y;
    b[2] = z;
    return shell.crosses(a, b);
  }

  /** A full bin at the end of a lane: resume from the next lane (lane index stays, u at the end means done). */
  private advanceLaneMarker(i: number): void {
    // Resuming re-enters this lane at its end point: nothing left on it; mark it consumed by setting u = end.
    this.rU[i] = this.rUEnd[i]!;
    this.rChunkU[i] = this.rU[i]!;
  }

  private applyChunk(
    i: number,
    kindCode: number,
    plot: number,
    u0: number,
    u1: number,
    v: number,
    tick: number,
    host: RobotHost,
  ): void {
    if (u0 === u1 || host.ledger.isEmptyPlot(plot as PlotId)) return;
    const kind = this.tuning.kinds[kindCode]!;
    const st = this.stroke;
    st.anchor = plot as PlotId;
    st.startUMm = u0;
    st.startVMm = v;
    st.endUMm = u1;
    st.endVMm = v;
    st.widthCm = kind.widthCm;
    st.depth16 = ROBOT_DEPTH16;
    st.toolCode = kind.toolCode;
    st.tick = tick as Tick;
    st.actorSlot = Math.min(STROKE_NON_PLAYER_ACTOR_SLOT_MIN + 6 + (i % 40), STROKE_ACTOR_SLOT_MAX);
    st.inputSeq = 0;
    const res = this.result;
    res.clear();
    host.ledger.applyStroke(st, res);
    const mg = this.rMg[i]! + res.milligrams;
    const g = Math.floor(mg / 1000);
    this.rMg[i] = mg - g * 1000;
    this.rBin[i] = this.rBin[i]! + g;
    host.strokeApplied(st, tick);
  }

  // ---- Albatross --------------------------------------------------------------------------------------------------

  private stepAlbatross(i: number, tick: number, host: RobotHost): void {
    switch (this.rPhase[i]) {
      case PH_IDLE:
        if (this.rTimer[i]! > 0) {
          this.rTimer[i]!--;
          return;
        }
        this.decideAlbatross(i, tick, host);
        return;
      case PH_TRAVEL:
        if (this.travel(i)) this.arrive(i, tick, host);
        return;
      case PH_LANE:
        this.stepLane(i, tick, host);
        return;
      case PH_DOCK:
        if (--this.rTimer[i]! > 0) return;
        this.dropBale(i, tick, host);
        this.decideAlbatross(i, tick, host);
        return;
      case PH_SCAN:
        this.stepScan(i, tick, host);
        return;
      default:
        this.rPhase[i] = PH_IDLE;
    }
  }

  private decideAlbatross(i: number, tick: number, host: RobotHost): void {
    const t = this.tuning;
    if ((this.rFlags[i]! & F_GROUNDED) !== 0) {
      this.unclaim(i);
      this.rPhase[i] = PH_IDLE;
      this.rTimer[i] = t.idleRecheckTicks;
      this.setUi(i, RS_GROUNDED, tick, host);
      return;
    }
    if (this.rBin[i]! >= t.baleGrams) {
      const nk = this.pickNest(i);
      if (nk < 0) {
        this.rPhase[i] = PH_IDLE;
        this.rTimer[i] = t.idleRecheckTicks;
        this.setUi(i, RS_CROP_FULL, tick, host);
        return;
      }
      this.rNest[i] = nk;
      this.rTx[i] = this.nestUx[nk]!;
      this.rTy[i] = this.nestUy[nk]!;
      this.rTz[i] = this.nestUz[nk]!;
      this.rNext[i] = NEXT_NEST;
      this.startTravel(i);
      this.setUi(i, RS_INBOUND, tick, host);
      return;
    }
    if (this.rTarget[i]! >= 0 && !this.plotDone(this.rTarget[i]!, host)) {
      this.resumeLane(i, tick, host);
      return;
    }
    this.unclaim(i);
    const f = this.flaggedTarget(i, host);
    const w = f >= 0 ? -1 : this.workFrontTarget(i, host);
    const p = f >= 0 ? f : w >= 0 ? w : this.bfsTarget(i, host);
    if (p >= 0) {
      this.beginPlot(i, p, tick, host);
      this.setUi(i, RS_FLYING, tick, host);
      return;
    }
    this.rPhase[i] = PH_SCAN;
    this.rScanPos[i] = 0;
    this.rScanBest[i] = -1;
    this.rScanDot[i] = -2;
    this.setUi(i, RS_RESTING, tick, host);
  }

  /**
   * Clean-up Order: the first unclaimed flagged plot with work for which Albatross `i` is the nearest ungrounded
   * Albatross (GDD 7.5: "the nearest Albatross cleans the flagged plot next"); -1 when none. No allocation.
   */
  private flaggedTarget(i: number, host: RobotHost): number {
    const n = host.flaggedCount?.() ?? 0;
    if (n === 0 || host.flaggedAt === undefined) return -1;
    this.ensureBfs();
    const claim = this.plotClaim!;
    const a0 = this.tuning.roostCap;
    const a1 = a0 + this.albatrossCount;
    for (let k = 0; k < n; k++) {
      const p = host.flaggedAt(k);
      if (!(p >= 0 && p < this.grid.count) || claim[p] !== 0 || this.plotDone(p, host)) continue;
      const c = this.grid.centerDirection(p as PlotId);
      const mine = this.rX[i]! * c.x + this.rY[i]! * c.y + this.rZ[i]! * c.z;
      let nearest = true;
      for (let j = a0; j < a1 && nearest; j++) {
        if (j === i || (this.rFlags[j]! & F_GROUNDED) !== 0) continue;
        const dot = this.rX[j]! * c.x + this.rY[j]! * c.y + this.rZ[j]! * c.z;
        if (dot > mine || (dot === mine && j < i)) nearest = false;
      }
      if (nearest) return p;
    }
    return -1;
  }

  /**
   * Brightside Flight Plan multipliers (1 / 0 = baseline). Rates scale lane speed; bins scale the dock threshold; rings
   * rebuild every Roost patch. Called between ticks (purchase, restore); never changes anything at baseline values.
   */
  setFlightMods(
    localRateMult: number,
    albatrossRateMult: number,
    binMult: number,
    ringsAdd: number,
    hopSpeedMult: number,
  ): void {
    const t = this.tuning;
    for (const k of t.kinds) {
      const m = k.code === ROBOT_KIND_ALBATROSS ? albatrossRateMult : localRateMult;
      this.laneMmPerTick[k.code] = Math.max(1, Math.round((k.laneMps * (m > 0 ? m : 1) * 1000) / this.hz));
      this.binCapGrams[k.code] = Math.max(1, Math.round(k.binGrams * (binMult > 0 ? binMult : 1)));
    }
    this.hopSpeedMult = hopSpeedMult > 0 ? hopSpeedMult : 1;
    const r = Math.max(0, Math.floor(ringsAdd));
    if (r !== this.ringsAdd) {
      this.ringsAdd = r;
      for (let k = 0; k < this.roostCount; k++) this.buildPatch(k);
    }
  }

  /**
   * Work Front (Brightside): nearest unclaimed plot with work within the radius of the Work Front nearest to
   * Albatross `i` (BFS from the front, bounded like bfsTarget); -1 when no front or nothing in reach. No allocation.
   */
  /**
   * Brightside flock behaviour. Formations change the order local units take their patch plots (spread: nearest;
   * sweepLine: along one axis; ring: outermost ring inward); Homing I (`straggler`) makes Albatrosses prefer plots a
   * robot already started; Homing II (`punchList`) lets Albatrosses retry plots given up after the pass limit (up to 2x);
   * Auto-Relocate re-sites a Roost whose patch is picked clean to the nearest work within `autoRelocateM`.
   */
  setFlockBehaviour(formation: number, straggler: boolean, punchList: boolean, autoRelocateM: number): void {
    this.formation = formation === 1 || formation === 2 ? formation : 0;
    this.straggler = straggler;
    this.punchList = punchList;
    this.autoRelocateM = autoRelocateM > 0 ? autoRelocateM : 0;
  }

  /** Done for an Albatross target: Punch List sweep ignores the pass limit up to twice the limit. */
  private albDone(p: number, host: RobotHost): boolean {
    if (!this.punchList) return this.plotDone(p, host);
    if (this.plotPasses![p]! >= 2 * this.maxPasses) return true;
    const st = host.plotState(p);
    if (st === PlotState.Polished || st === PlotState.Empty) return true;
    return host.ledger.isEmptyPlot(p as PlotId);
  }

  private workFrontTarget(i: number, host: RobotHost): number {
    const n = host.workFrontCount?.() ?? 0;
    if (n === 0 || host.workFrontDir === undefined) return -1;
    const d = this.dir;
    let bestDot = -2;
    let bx = 0;
    let by = 1;
    let bz = 0;
    for (let k = 0; k < n; k++) {
      if (!host.workFrontDir(k, d)) continue;
      const dot = this.rX[i]! * d.x + this.rY[i]! * d.y + this.rZ[i]! * d.z;
      if (dot > bestDot) {
        bestDot = dot;
        bx = d.x;
        by = d.y;
        bz = d.z;
      }
    }
    if (bestDot < -1) return -1;
    const cos = host.workFrontCos?.() ?? 1;
    this.ensureBfs();
    const stamp = this.bfsStamp!;
    const q = this.bfsQueue!;
    const claim = this.plotClaim!;
    const gen = ++this.bfsGen;
    d.x = bx;
    d.y = by;
    d.z = bz;
    const start = this.grid.plotAt(d);
    let head = 0;
    let tail = 0;
    q[tail++] = start;
    stamp[start] = gen;
    let visited = 0;
    while (head < tail && visited < ALBATROSS_BFS_MAX_VISITED) {
      const p = q[head++]!;
      visited++;
      const c = this.grid.centerDirection(p as PlotId);
      if (c.x * bx + c.y * by + c.z * bz < cos) continue;
      if (claim[p] === 0 && !this.albDone(p, host)) return p;
      const nb = this.grid.neighbors(p as PlotId);
      for (let j = 0; j < nb.length; j++) {
        const id = nb[j]!;
        if (stamp[id] === gen || tail >= q.length) continue;
        stamp[id] = gen;
        q[tail++] = id;
      }
    }
    return -1;
  }

  private bfsTarget(i: number, host: RobotHost): number {
    this.ensureBfs();
    const stamp = this.bfsStamp!;
    const q = this.bfsQueue!;
    const claim = this.plotClaim!;
    const gen = ++this.bfsGen;
    const d = this.dir;
    d.x = this.rX[i]!;
    d.y = this.rY[i]!;
    d.z = this.rZ[i]!;
    const start = this.grid.plotAt(d, this.rHint[i]! as PlotId);
    this.rHint[i] = start;
    let head = 0;
    let tail = 0;
    q[tail++] = start;
    stamp[start] = gen;
    let visited = 0;
    let first = -1;
    while (head < tail && visited < ALBATROSS_BFS_MAX_VISITED) {
      const p = q[head++]!;
      visited++;
      if (claim[p] === 0 && !this.albDone(p, host)) {
        // Homing I: a started plot (passes > 0) wins; otherwise the nearest plain one after the bounded search.
        if (!this.straggler || this.plotPasses![p]! > 0) return p;
        if (first < 0) first = p;
      }
      const nb = this.grid.neighbors(p as PlotId);
      for (let j = 0; j < nb.length; j++) {
        const id = nb[j]!;
        if (stamp[id] === gen || tail >= q.length) continue;
        stamp[id] = gen;
        q[tail++] = id;
      }
    }
    return first;
  }

  /** Incremental whole-Moon scan for the nearest plot with work (shared per-tick budget). */
  private stepScan(i: number, tick: number, host: RobotHost): void {
    const count = this.grid.count;
    const claim = this.plotClaim!;
    let pos = this.rScanPos[i]!;
    const stop = Math.min(count, pos + this.scanLeft);
    const x = this.rX[i]!;
    const y = this.rY[i]!;
    const z = this.rZ[i]!;
    for (; pos < stop; pos++) {
      if (claim[pos] !== 0 || this.plotDone(pos, host)) continue;
      const c = this.grid.centerDirection(pos as PlotId);
      const dt = x * c.x + y * c.y + z * c.z;
      if (dt > this.rScanDot[i]!) {
        this.rScanDot[i] = dt;
        this.rScanBest[i] = pos;
      }
    }
    this.scanLeft -= stop - this.rScanPos[i]!;
    this.rScanPos[i] = pos;
    if (pos < count) return;
    const best = this.rScanBest[i]!;
    if (best >= 0 && claim[best] === 0 && !this.plotDone(best, host)) {
      this.beginPlot(i, best, tick, host);
      this.setUi(i, RS_FLYING, tick, host);
      return;
    }
    // The whole Moon is done (or everything is claimed): rest and look again later.
    this.rPhase[i] = PH_IDLE;
    this.rTimer[i] = this.tuning.idleRecheckTicks;
    this.setUi(i, RS_RESTING, tick, host);
  }

  /** Nearest Nest with room whose group (Nests within groupRadiusM) is under fullFrac; -1 when none. */
  private pickNest(i: number): number {
    const t = this.tuning;
    let best = -1;
    let bestDot = -2;
    for (let k = 0; k < this.nestCount; k++) {
      if (this.nestBales[k]! >= t.nestCapacityBales && this.nestChute[k]! < 0) continue;
      if (this.groupFill(k) >= t.nestFullFrac && this.nestChute[k]! < 0) continue;
      const d = this.rX[i]! * this.nestUx[k]! + this.rY[i]! * this.nestUy[k]! + this.rZ[i]! * this.nestUz[k]!;
      if (d > bestDot) {
        bestDot = d;
        best = k;
      }
    }
    return best;
  }

  private groupFill(k: number): number {
    const t = this.tuning;
    const r = t.nestGroupRadiusM / this.R;
    const r2 = r * r;
    let bales = 0;
    let cap = 0;
    for (let o = 0; o < this.nestCount; o++) {
      const dx = this.nestUx[o]! - this.nestUx[k]!;
      const dy = this.nestUy[o]! - this.nestUy[k]!;
      const dz = this.nestUz[o]! - this.nestUz[k]!;
      if (dx * dx + dy * dy + dz * dz > r2) continue;
      bales += this.nestBales[o]!;
      cap += t.nestCapacityBales;
    }
    return cap > 0 ? bales / cap : 1;
  }

  private dropBale(i: number, tick: number, host: RobotHost): void {
    const t = this.tuning;
    const nk = this.rNest[i]!;
    this.rNest[i] = -1;
    if (nk < 0 || nk >= this.nestCount) return;
    const grams = Math.min(this.rBin[i]!, t.baleGrams);
    if (grams <= 0) return;
    const chute = this.nestChute[nk]!;
    if (chute < 0 && this.nestBales[nk]! >= t.nestCapacityBales) return; // filled meanwhile: decide picks another
    this.rBin[i] = this.rBin[i]! - grams;
    const sid = ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + nk;
    if (chute >= 0) this.deliver(sid, grams, tick, chute, host);
    else this.nestBales[nk] = this.nestBales[nk]! + 1;
    const rid = ROBOT_ENTITY_ID_BASE + i;
    host.emit("robot.bale_dropped", {
      tick: tick as Tick,
      robotId: rid as EntityId,
      nestId: sid as StructureId,
      bales: this.nestBales[nk]!,
    });
    this.emitLocal("robot.bale_dropped", { tick, robotId: rid, nestId: sid, bales: this.nestBales[nk]!, grams });
  }

  /**
   * Nest output: a railed Nest pushes a Bale onto its Glide Rail whenever the rail entry has room (the rail caps it at
   * 2 units/s); unrailed Nests keep the stand-in (rail rate) unless `standInFallback` is false.
   */
  private stepNests(tick: number, host: RobotHost): void {
    if (this.nestCount === 0) return;
    const out = host.railOutput;
    if (out !== undefined) {
      for (let k = 0; k < this.nestCount; k++) {
        if (this.nestBales[k]! <= 0 || (this.nestFlags[k]! & F_UPLINK_OFF) !== 0) continue;
        const sid = ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + k;
        if (out.call(host, sid, this.tuning.baleGrams, 2, tick) > 0) {
          this.nestBales[k] = this.nestBales[k]! - 1;
          this.emitLocal("robot.delivered", { tick, structureId: sid, grams: this.tuning.baleGrams, uplink: false });
        }
      }
    }
    if (host.standInFallback === false) return;
    if (++this.nestOutTimer < this.tuning.nestOutputTicks) return;
    this.nestOutTimer = 0;
    for (let k = 0; k < this.nestCount; k++) {
      if (this.nestBales[k]! <= 0 || (this.nestFlags[k]! & F_UPLINK_OFF) !== 0) continue;
      if (host.railed !== undefined && host.railed(ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + k)) continue;
      this.nestBales[k] = this.nestBales[k]! - 1;
      this.deliver(ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + k, this.tuning.baleGrams, tick, -1, host);
    }
  }

  // ---- UI state ---------------------------------------------------------------------------------------------------

  private setUi(i: number, state: number, tick: number, host: RobotHost): void {
    const prev = this.rUi[i]!;
    if (prev === state) return;
    this.rUi[i] = state;
    this.rUiTick[i] = tick;
    const kindId = this.tuning.kinds[this.rKind[i]!]!.id;
    const rid = ROBOT_ENTITY_ID_BASE + i;
    const alert = robotStateAlerts(state);
    host.emit("robot.state_changed", {
      tick: tick as Tick,
      robotId: rid as EntityId,
      kindId,
      state: ROBOT_UI_STATE_IDS[state]!,
      previous: ROBOT_UI_STATE_IDS[prev]!,
      alert,
    });
    this.emitLocal("robot.state_changed", { tick, robotId: rid, kindId, state, previous: prev, alert });
  }

  // ---- Read-outs --------------------------------------------------------------------------------------------------

  /** Plot starts of the last step (WDS robot.plot intents). */
  get plotIntentCount(): number {
    return this.intentCount;
  }

  plotIntentAt(k: number): RobotPlotIntent {
    return this.intents[k]!;
  }

  /** Robot `index` into `out` (false when no robot lives there). */
  readout(index: number, tick: number, ground: SimGround, out: RobotReadout): boolean {
    if (index < 0 || index >= this.n || this.rActive[index] !== 1) return false;
    const t = this.tuning;
    const kind = t.kinds[this.rKind[index]!]!;
    out.index = index;
    out.entityId = ROBOT_ENTITY_ID_BASE + index;
    out.kindCode = kind.code;
    out.kindId = kind.id;
    const s = this.rUi[index]!;
    out.state = s;
    out.stateId = ROBOT_UI_STATE_IDS[s]!;
    out.lightClass = robotLightClass(s);
    out.stateAgeS = Math.max(0, tick - this.rUiTick[index]!) / this.hz;
    out.alert = robotStateAlerts(s);
    const ux = this.rX[index]!;
    const uy = this.rY[index]!;
    const uz = this.rZ[index]!;
    const hopTicks = this.rHopTicks[index]!;
    const hop01 = this.rPhase[index] === PH_TRAVEL && hopTicks > 0 ? 1 - this.rTimer[index]! / hopTicks : 0;
    let lift = 0;
    if (hop01 > 0) {
      const dx = this.rTx[index]! - this.rOx[index]!;
      const dy = this.rTy[index]! - this.rOy[index]!;
      const dz = this.rTz[index]! - this.rOz[index]!;
      const span = Math.sqrt(dx * dx + dy * dy + dz * dz) * this.R;
      lift = 4 * hop01 * (1 - hop01) * Math.min(HOP_LIFT_MAX_M, HOP_LIFT_FRAC * span);
    }
    const r = this.R + ground.heightAtXYZ(ux, uy, uz) + lift;
    out.x = ux * r;
    out.y = uy * r;
    out.z = uz * r;
    out.fx = this.rFx[index]!;
    out.fy = this.rFy[index]!;
    out.fz = this.rFz[index]!;
    out.binGrams = this.rBin[index]!;
    out.bin01 = Math.min(1, this.rBin[index]! / kind.binGrams);
    out.homeId = index < t.roostCap ? ROBOT_STRUCTURE_ID_BASE + index : -1;
    out.targetPlotId = this.rTarget[index]!;
    out.hop01 = hop01;
    out.sweeping = this.rPhase[index] === PH_LANE;
    out.moving = this.rPhase[index] === PH_LANE || this.rPhase[index] === PH_TRAVEL;
    return true;
  }

  roostReadout(k: number, host: RobotHost | null, out: RoostReadout): boolean {
    if (k < 0 || k >= this.roostCount) return false;
    const t = this.tuning;
    const kind = t.kinds[this.roostKind[k]!]!;
    out.index = k;
    out.structureId = ROBOT_STRUCTURE_ID_BASE + k;
    out.plotId = this.roostPlot[k]!;
    out.kindCode = kind.code;
    out.kindId = kind.id;
    out.robotEntityId = ROBOT_ENTITY_ID_BASE + k;
    out.state = this.rUi[k]!;
    out.storeGrams = this.roostStore[k]!;
    out.storeCapGrams = kind.storeGrams;
    out.binGrams = this.rBin[k]!;
    out.binCapGrams = kind.binGrams;
    out.rateM2ps = kind.rateM2ps;
    out.rings = kind.rings;
    out.patchPlots = this.patchLen[k]!;
    let done = 0;
    if (host !== null && this.plotPasses !== null) {
      const base = k * t.maxPatch;
      for (let s = 0; s < this.patchLen[k]!; s++) if (this.plotDone(this.patch[base + s]!, host)) done++;
    }
    out.patchDone = done;
    out.uplink = (this.roostFlags[k]! & F_UPLINK_OFF) === 0;
    out.grounded = (this.roostFlags[k]! & F_GROUNDED) !== 0;
    out.resiteRemainingS = this.roostResite[k]! / this.hz;
    out.upgradeLm = kind.code === ROBOT_KIND_SANDPIPER ? t.ploverUpgradeLm : 0;
    out.ux = this.roostUx[k]!;
    out.uy = this.roostUy[k]!;
    out.uz = this.roostUz[k]!;
    return true;
  }

  nestReadout(k: number, out: NestReadout): boolean {
    if (k < 0 || k >= this.nestCount) return false;
    out.index = k;
    out.structureId = ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + k;
    out.plotId = this.nestPlot[k]!;
    out.bales = this.nestBales[k]!;
    out.capacityBales = this.tuning.nestCapacityBales;
    out.groupFill01 = this.groupFill(k);
    out.chute = this.nestChute[k]! >= 0;
    out.uplink = (this.nestFlags[k]! & F_UPLINK_OFF) === 0;
    out.ux = this.nestUx[k]!;
    out.uy = this.nestUy[k]!;
    out.uz = this.nestUz[k]!;
    return true;
  }

  caps(out: RobotCapsReadout): void {
    const t = this.tuning;
    out.roostsUsed = this.roostCount;
    out.roostsCap = t.roostCap;
    let plovers = 0;
    for (let k = 0; k < this.roostCount; k++) if (this.roostKind[k] === ROBOT_KIND_PLOVER) plovers++;
    out.ploversUsed = plovers;
    out.albatrossUsed = this.albatrossCount;
    out.albatrossCap = t.albatrossCap;
    out.nests = this.nestCount;
    out.nestsNeeded = Math.ceil(this.albatrossCount / t.nestPerUnits);
    out.hardCap = t.hardCap;
    out.nextRoostLm = this.quoteRoost();
    out.nextAlbatrossLm = this.quoteAlbatross();
    out.nestLm = t.nestPriceLm;
    out.ploverUpgradeLm = t.ploverUpgradeLm;
  }

  /** Owned counts by unit id (ShiftState.robotCounts). */
  counts(out: Record<string, number>): void {
    let plovers = 0;
    for (let k = 0; k < this.roostCount; k++) if (this.roostKind[k] === ROBOT_KIND_PLOVER) plovers++;
    const t = this.tuning;
    if (this.roostCount > 0) out[t.kinds[ROBOT_KIND_SANDPIPER]!.id] = this.roostCount;
    if (plovers > 0) out[t.kinds[ROBOT_KIND_PLOVER]!.id] = plovers;
    if (this.albatrossCount > 0) out[t.kinds[ROBOT_KIND_ALBATROSS]!.id] = this.albatrossCount;
  }

  // ---- Hash -------------------------------------------------------------------------------------------------------

  hash(h: Fnv1a32): void {
    h.int(0x7a000000 | (this.roostCount << 16) | (this.albatrossCount << 8) | this.nestCount);
    for (let k = 0; k < this.roostCount; k++) {
      h.int(this.roostPlot[k]!);
      h.int(this.roostKind[k]! | (this.roostFlags[k]! << 8));
      h.int(this.roostStore[k]!);
      h.int(this.roostResite[k]!);
      if (this.roostResite[k]! > 0) h.int(this.roostResiteTo[k]!);
    }
    for (let k = 0; k < this.nestCount; k++) {
      h.int(this.nestPlot[k]!);
      h.int(this.nestBales[k]! | (this.nestFlags[k]! << 16));
    }
    h.int(this.nestOutTimer);
    for (let i = 0; i < this.n; i++) {
      if (this.rActive[i] !== 1) continue;
      h.int(i | (this.rPhase[i]! << 8) | (this.rNext[i]! << 12) | (this.rUi[i]! << 16) | (this.rFlags[i]! << 24));
      h.real(this.rX[i]! * this.R);
      h.real(this.rY[i]! * this.R);
      h.real(this.rZ[i]! * this.R);
      h.int(this.rBin[i]!);
      h.int(this.rMg[i]!);
      h.int(this.rTarget[i]!);
      h.int(this.rLane[i]!);
      h.int(this.rU[i]!);
      h.int(this.rUEnd[i]!);
      h.int(this.rChunkU[i]!);
      h.int(this.rChunkTimer[i]!);
      h.int(this.rTimer[i]!);
      h.int(this.rHopTicks[i]!);
      h.int(this.rNest[i]!);
      if (this.rPhase[i] === PH_SCAN) {
        h.int(this.rScanPos[i]!);
        h.int(this.rScanBest[i]!);
      }
    }
  }

  // ---- Save (checkpoint META data keys `rb:...`; the key text carries the records) ---------------------------------

  /**
   * Save keys of the current state. Roost record (8 chars): plot (4 base-36), kind | flags << 1 (1), store hectograms
   * (3); the robot's bin is folded into its store. Nest record (7): plot (4), bales (2), flags (1). Albatross key:
   * count (2) then per Albatross crop hectograms * 2 + grounded (2). Value byte = record count.
   */
  captureKeys(): Record<string, number> {
    const out: Record<string, number> = {};
    const t = this.tuning;
    for (let g = 0; g * ROOST_RECORDS_PER_KEY < this.roostCount; g++) {
      let s = "";
      let c = 0;
      for (let k = g * ROOST_RECORDS_PER_KEY; k < Math.min(this.roostCount, (g + 1) * ROOST_RECORDS_PER_KEY); k++) {
        const kind = t.kinds[this.roostKind[k]!]!;
        const store = Math.min(kind.storeGrams, this.roostStore[k]! + this.rBin[k]!);
        s +=
          b36(this.roostPlot[k]!, 4) +
          b36(this.roostKind[k]! | (this.roostFlags[k]! << 1), 1) +
          b36(Math.floor(store / 100), 3);
        c++;
      }
      out[`${ROBOT_SAVE_KEY_PREFIX}r${g}:${s}`] = c;
    }
    for (let g = 0; g * NEST_RECORDS_PER_KEY < this.nestCount; g++) {
      let s = "";
      let c = 0;
      for (let k = g * NEST_RECORDS_PER_KEY; k < Math.min(this.nestCount, (g + 1) * NEST_RECORDS_PER_KEY); k++) {
        s += b36(this.nestPlot[k]!, 4) + b36(Math.min(this.nestBales[k]!, 1295), 2) + b36(this.nestFlags[k]!, 1);
        c++;
      }
      out[`${ROBOT_SAVE_KEY_PREFIX}n${g}:${s}`] = c;
    }
    if (this.albatrossCount > 0) {
      let s = b36(this.albatrossCount, 2);
      for (let a = 0; a < this.albatrossCount; a++) {
        const i = t.roostCap + a;
        const hg = Math.min(600, Math.floor(this.rBin[i]! / 100));
        s += b36(hg * 2 + (this.rFlags[i]! & F_GROUNDED), 2);
      }
      out[`${ROBOT_SAVE_KEY_PREFIX}a:${s}`] = this.albatrossCount;
    }
    return out;
  }

  /**
   * Restores from validated META (consumes `rb:` keys from `gear`). `roostCount` is the saved Roost count (M1 key);
   * Roosts without a record (M1 saves) stand around `fallbackPlot`. Invalid records are dropped (counted).
   */
  restoreKeys(gear: Record<string, number>, roostCount: number, fallbackPlot: number, host: RobotHost): number {
    const t = this.tuning;
    let rejected = 0;
    this.reset();
    const roostRecs: string[] = [];
    const nestRecs: string[] = [];
    let albRec = "";
    for (const key of Object.keys(gear)) {
      if (!key.startsWith(ROBOT_SAVE_KEY_PREFIX)) continue;
      const body = key.slice(ROBOT_SAVE_KEY_PREFIX.length);
      delete gear[key];
      const colon = body.indexOf(":");
      if (colon < 0) {
        rejected++;
        continue;
      }
      const tag = body.slice(0, colon);
      const data = body.slice(colon + 1);
      if (tag.startsWith("r")) {
        const g = Number.parseInt(tag.slice(1), 10);
        if (!(g >= 0) || data.length % 8 !== 0) {
          rejected++;
          continue;
        }
        for (let k = 0; k * 8 < data.length; k++)
          roostRecs[g * ROOST_RECORDS_PER_KEY + k] = data.slice(k * 8, k * 8 + 8);
      } else if (tag.startsWith("n")) {
        const g = Number.parseInt(tag.slice(1), 10);
        if (!(g >= 0) || data.length % 7 !== 0) {
          rejected++;
          continue;
        }
        for (let k = 0; k * 7 < data.length; k++) nestRecs[g * NEST_RECORDS_PER_KEY + k] = data.slice(k * 7, k * 7 + 7);
      } else if (tag === "a") albRec = data;
      else rejected++;
    }
    const nRoosts = Math.min(Math.max(roostCount, 0), t.roostCap);
    const grid = this.grid;
    if (nRoosts > 0 || nestRecs.length > 0 || albRec.length > 0) this.ensureTables(host);
    for (let k = 0; k < nRoosts; k++) {
      const rec = roostRecs[k];
      let plot = -1;
      let kf = 0;
      let storeHg = 0;
      if (rec !== undefined) {
        plot = unb36(rec.slice(0, 4));
        kf = unb36(rec.slice(4, 5));
        storeHg = unb36(rec.slice(5, 8));
        if (plot < 0 || plot >= grid.count || kf < 0 || kf > 7 || storeHg < 0) {
          rejected++;
          plot = -1;
          kf = 0;
          storeHg = 0;
        }
      }
      if (plot < 0) {
        const fb = Math.min(Math.max(fallbackPlot, 0), grid.count - 1);
        const nb = grid.neighbors(fb as PlotId);
        plot = k === 0 ? fb : nb[(k - 1) % nb.length]!;
      }
      this.roostCount = k + 1;
      this.roostKind[k] = (kf & 1) === 1 ? ROBOT_KIND_PLOVER : ROBOT_KIND_SANDPIPER;
      this.roostFlags[k] = (kf >> 1) & (F_GROUNDED | F_UPLINK_OFF);
      this.placeRoost(k, plot, host);
      this.roostStore[k] = Math.min(t.kinds[this.roostKind[k]!]!.storeGrams, storeHg * 100);
      this.roostResite[k] = 0;
      this.deployRobot(k, this.roostKind[k]!, this.roostUx[k]!, this.roostUy[k]!, this.roostUz[k]!);
    }
    for (let k = 0; k < Math.min(nestRecs.length, MAX_NESTS); k++) {
      const rec = nestRecs[k];
      if (rec === undefined) break;
      const plot = unb36(rec.slice(0, 4));
      const bales = unb36(rec.slice(4, 6));
      const flags = unb36(rec.slice(6, 7));
      if (plot < 0 || plot >= grid.count || bales < 0 || flags < 0) {
        rejected++;
        continue;
      }
      const nk = this.nestCount++;
      this.placeNest(nk, plot, host);
      this.nestBales[nk] = Math.min(bales, t.nestCapacityBales);
      this.nestFlags[nk] = flags & F_UPLINK_OFF;
    }
    if (albRec.length >= 2) {
      const count = Math.min(unb36(albRec.slice(0, 2)), t.albatrossCap, t.hardCap - this.roostCount);
      for (let a = 0; a < count; a++) {
        const i = this.addAlbatrossQuiet();
        const v = unb36(albRec.slice(2 + 2 * a, 4 + 2 * a));
        if (v > 0) {
          this.rBin[i] = Math.floor(v / 2) * 100;
          this.rFlags[i] = v & F_GROUNDED;
        }
      }
    }
    this.dirty = this.active;
    return rejected;
  }

  private addAlbatrossQuiet(): number {
    const i = this.tuning.roostCap + this.albatrossCount++;
    const nk = this.nestCount > 0 ? (this.albatrossCount - 1) % this.nestCount : -1;
    if (nk >= 0) this.deployRobot(i, ROBOT_KIND_ALBATROSS, this.nestUx[nk]!, this.nestUy[nk]!, this.nestUz[nk]!);
    else this.deployRobot(i, ROBOT_KIND_ALBATROSS, 0, 1, 0);
    return i;
  }

  /** Back to a shift without robots. */
  reset(): void {
    this.roostCount = 0;
    this.nestCount = 0;
    this.albatrossCount = 0;
    this.rActive.fill(0);
    this.rTarget.fill(-1);
    this.rUi.fill(RS_RESTING);
    this.nestChute.fill(-1);
    this.nestOutTimer = 0;
    this.plotClaim?.fill(0);
    this.plotPasses?.fill(0);
    this.intentCount = 0;
    this.dirty = false;
  }
}

function b36(v: number, width: number): string {
  let x = Math.max(0, Math.floor(v));
  let s = "";
  for (let k = 0; k < width; k++) {
    s = B36[x % 36]! + s;
    x = Math.floor(x / 36);
  }
  return s;
}

/** Fixed-width base-36 digits; -1 on any invalid character. */
function unb36(s: string): number {
  if (s.length === 0) return -1;
  let v = 0;
  for (let k = 0; k < s.length; k++) {
    const d = B36.indexOf(s[k]!);
    if (d < 0) return -1;
    v = v * 36 + d;
  }
  return v;
}
