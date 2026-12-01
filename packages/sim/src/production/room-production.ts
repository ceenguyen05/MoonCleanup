// RoomProduction (M2-W7-T01): Bead Kiln and Tile Sinterer (one grade each, caps.json machine cap 14), the Remote Assay
// pedestal, power pieces (Sun Sprig, Sun Fan, Heliostat, Night Cell) and Power Poles on wireless radius grids
// (../power/power-grid). Deterministic and environment-agnostic; hash-, allocation- and work-neutral while the shift
// owns no production or power piece (`step` returns at once, nothing folds into the hash before the first placement).
//
// Machine model: one batch = production.json recipe x `batchScale` (PRODUCTION_TECH). A batch starts when every recipe
// input is in the hopper, the whole output fits the output buffer and the grid supplies at least `minPowerFrac`; its
// inputs are taken at the start, progress advances by the grid satisfaction per tick (linear slow-down down to
// minPowerFrac), the output lands at the end. States follow the shared MACHINE_STATES (idle = hopper empty, starved =
// a recipe input missing, output_full, no_power, low_power, running, off).
//
// Inputs: rail deliveries (`acceptInput`, W6 SINK_STRUCTURE hook), hand feed (`feed`: pour Dust Cells into the hopper),
// the rail stand-in chain. Outputs: one unit per tick onto the attached rail through `railPort` (W6 `railOutput`);
// with no rail attached (or no port bound) the rail stand-in moves the output into a machine within `chainReachM` whose
// recipe takes it (Kiln -> Sinterer), and sells the rest on the spot through the shift uplink (`standInSell`).
//
// Save: additive META keys `pd:m<g>` (machine record stream) and `pd:p<g>` (power node stream); no format bump.
// Author slots (Reclaim rights): additive `pd:a<g>` (machines) / `pd:b<g>` (nodes), one char per slot.

import type { PowerGridId, SaleSource, SimEventMap, SimEventName, StructureId, Tick } from "@moon-cleanup/shared";
import { MACHINE_STATES, MAX_PLAYERS_PER_ROOM } from "@moon-cleanup/shared";
import type { GameData } from "@moon-cleanup/game-data";
import type { SimConfig } from "../config/sim-config";
import type { Fnv1a32 } from "../math/quantize";
import { atan2Det, cosTurn, sinTurn, TURN_UNITS } from "../math/trig";
import type { SimGround } from "../movement/avatar";
import { brownoutEdge, PowerGrids, SolarFactors, solarFactorsAt } from "../power/power-grid";
import {
  type ProductionEventMap,
  type ProductionEventName,
  type ProductionRejectReason,
  type ProductionSimEvent,
} from "./events";
import { PowerGridReadout, ProductionStructureReadout, ProductionSummaryReadout, RemoteAssayReadout } from "./readouts";
import {
  POWER_NODE_STRUCTURE_OFFSET,
  PR_RELAY,
  PR_SOURCE,
  PRODUCTION_STRUCTURE_ID_BASE,
  ProductionTuning,
} from "./tuning";
import type { MachineKindTuning } from "./tuning";

/** What the room gives production (bound closures; private room methods stay private). */
export interface ProductionHost {
  readonly ground: SimGround;
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  /**
   * Sells `grams` of `materialId` at `lmPerKg` (x the payout multiplier) to the shared wallet for `seller` (-1 = the
   * shift); `source` is the sale source of the `cargo.sold` event. Returns the Lumens credited now.
   */
  sellMaterial(
    materialId: string,
    lmPerKg: number,
    grams: number,
    seller: number,
    tick: number,
    source: SaleSource,
  ): number;
  /** Takes up to `maxGrams` of dust from `actor`'s Dust Cells (equipped Cell first). Returns the grams taken. */
  takeCellDust(actor: number, maxGrams: number): number;
}

/**
 * Rail hook (bound by the room / integrator to RoomLogistics): machines register their hopper as a structure sink and
 * their output as a structure source, and push output units onto the attached rail.
 */
export interface ProductionRailPort {
  /** A machine was placed / restored: hopper at unit direction (ix, iy, iz), output point at (ox, oy, oz). */
  registerMachine(structureId: number, ix: number, iy: number, iz: number, ox: number, oy: number, oz: number): void;
  /** Offers one output unit: grams accepted (> 0), 0 when the attached rail is backed up, -1 when no rail is attached. */
  offerOutput(structureId: number, materialId: string, grams: number, tick: number): number;
}

// Machine state codes (index into MACHINE_STATES).
const MS_IDLE = 0;
const MS_RUNNING = 1;
const MS_STARVED = 2;
const MS_OUTPUT_FULL = 3;
const MS_NO_POWER = 4;
const MS_LOW_POWER = 5;
const MS_OFF = 6;

/** Save key prefix (checkpoint META data keys; the key text carries the record streams). */
export const PRODUCTION_SAVE_KEY_PREFIX = "pd:";
const SAVE_CHUNK = 56;
const B36 = "0123456789abcdefghijklmnopqrstuvwxyz";
/** Position characters per axis (octahedral unit vector): machines ~6 cm, power nodes ~2 m lattice. */
const MACHINE_POS_CHARS = 5;
const NODE_POS_CHARS = 4;
const YAW_STEPS = 1296;
const MACHINE_REC = 1 + 2 * MACHINE_POS_CHARS + 2 + 1 + 3 + 3 + 3 + 2;
const NODE_REC = 1 + 2 * NODE_POS_CHARS + 2 + 3;
const EMPTY_SLOT = "-";

function b36(v: number, width: number): string {
  let s = "";
  let x = Math.max(0, Math.floor(v));
  for (let k = 0; k < width; k++) {
    s = B36[x % 36]! + s;
    x = Math.floor(x / 36);
  }
  return s;
}
function unb36(s: string): number {
  let v = 0;
  for (let k = 0; k < s.length; k++) {
    const d = B36.indexOf(s[k]!);
    if (d < 0) return -1;
    v = v * 36 + d;
  }
  return v;
}

export class RoomProduction {
  readonly tuning: ProductionTuning;
  private readonly cfg: SimConfig;
  private readonly R: number;
  private readonly nMat: number;
  /** Rail hook; null until the room binds RoomLogistics (outputs then use the stand-in). */
  railPort: ProductionRailPort | null = null;
  /** True once any production / power piece existed (hash gate). */
  dirty = false;
  private topoDirty = false;

  // ---- Machines (slot tables) ----
  private readonly mMax: number;
  private mHigh = 0;
  machineCount = 0;
  assayCount = 0;
  private readonly mActive: Uint8Array;
  /** Author slot per machine slot (-1 none); saved in the additive `pd:a<g>` stream (one char per slot). */
  private readonly mAuthor: Int8Array;
  /** Author slot per power node slot (-1 none); saved in the additive `pd:b<g>` stream. */
  private readonly pAuthor: Int8Array;
  private readonly mKind: Uint8Array;
  private readonly mUx: Float64Array;
  private readonly mUy: Float64Array;
  private readonly mUz: Float64Array;
  private readonly mX: Float64Array;
  private readonly mY: Float64Array;
  private readonly mZ: Float64Array;
  private readonly mFx: Float64Array;
  private readonly mFy: Float64Array;
  private readonly mFz: Float64Array;
  private readonly mEnabled: Uint8Array;
  private readonly mState: Uint8Array;
  private readonly mBatch: Uint8Array;
  private readonly mProg: Float64Array;
  /** Brightside Grade per machine slot (0 = baseline row; never hashed: rows come from production.json). */
  private readonly mGrade: Uint8Array;
  /**
   * Buys Grade `grade` of a machine (room hook: Brightside `grade_buy` rules and wallet); null = bought. Absent: Grades
   * beyond the baseline answer `max_level` (reference mode).
   */
  gradeBuyer: ((structureId: number, grade: number) => ProductionRejectReason | null) | null = null;
  private readonly mPow: Float64Array;
  private readonly mGrid: Int16Array;
  private readonly mWant: Uint8Array;
  private readonly mIn: Float64Array;
  private readonly mOut: Float64Array;

  // ---- Power nodes ----
  private readonly pMax: number;
  private pHigh = 0;
  nodeCount = 0;
  private readonly pActive: Uint8Array;
  private readonly pKind: Uint8Array;
  private readonly pUx: Float64Array;
  private readonly pUy: Float64Array;
  private readonly pUz: Float64Array;
  private readonly pX: Float64Array;
  private readonly pY: Float64Array;
  private readonly pZ: Float64Array;
  private readonly pFx: Float64Array;
  private readonly pFy: Float64Array;
  private readonly pFz: Float64Array;
  private readonly pRadius: Float64Array;
  private readonly pCap: Float64Array;
  private readonly pStored: Float64Array;
  private readonly pKw: Float64Array;
  private readonly grids: PowerGrids;
  private readonly solar = new SolarFactors();

  // ---- Remote Assay uplinks (per player) ----
  private readonly aTicks = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly aHeld = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly aReadyAt = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private uplinks = 0;

  private readonly listeners: ((e: ProductionSimEvent) => void)[] = [];
  private readonly pose = { ux: 0, uy: 0, uz: 0, fx: 0, fy: 0, fz: 0, yawStep: 0 };
  private readonly dec = { x: 0, y: 0, z: 0 };
  /** Rejected / clamped inputs (counted, never thrown). */
  readonly counters = { restoreRejected: 0, railRefused: 0 };

  constructor(data: GameData, cfg: SimConfig) {
    const t = new ProductionTuning(data, cfg);
    this.tuning = t;
    this.cfg = cfg;
    this.R = cfg.moonRadiusM;
    this.nMat = Math.max(1, t.materialIds.length);
    const M = t.maxMachines;
    const P = t.maxPowerNodes;
    this.mMax = M;
    this.pMax = P;
    this.mActive = new Uint8Array(M);
    this.mAuthor = new Int8Array(M).fill(-1);
    this.mKind = new Uint8Array(M);
    this.mUx = new Float64Array(M);
    this.mUy = new Float64Array(M);
    this.mUz = new Float64Array(M);
    this.mX = new Float64Array(M);
    this.mY = new Float64Array(M);
    this.mZ = new Float64Array(M);
    this.mFx = new Float64Array(M);
    this.mFy = new Float64Array(M);
    this.mFz = new Float64Array(M);
    this.mEnabled = new Uint8Array(M);
    this.mState = new Uint8Array(M);
    this.mBatch = new Uint8Array(M);
    this.mProg = new Float64Array(M);
    this.mGrade = new Uint8Array(M);
    this.mPow = new Float64Array(M);
    this.mGrid = new Int16Array(M).fill(-1);
    this.mWant = new Uint8Array(M);
    this.mIn = new Float64Array(M * this.nMat);
    this.mOut = new Float64Array(M);
    this.pActive = new Uint8Array(P);
    this.pAuthor = new Int8Array(P).fill(-1);
    this.pKind = new Uint8Array(P);
    this.pUx = new Float64Array(P);
    this.pUy = new Float64Array(P);
    this.pUz = new Float64Array(P);
    this.pX = new Float64Array(P);
    this.pY = new Float64Array(P);
    this.pZ = new Float64Array(P);
    this.pFx = new Float64Array(P);
    this.pFy = new Float64Array(P);
    this.pFz = new Float64Array(P);
    this.pRadius = new Float64Array(P);
    this.pCap = new Float64Array(P);
    this.pStored = new Float64Array(P);
    this.pKw = new Float64Array(P);
    this.grids = new PowerGrids(P);
  }

  get active(): boolean {
    return this.mHigh > 0 || this.pHigh > 0;
  }

  onEvent(listener: (e: ProductionSimEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  private emitLocal<K extends ProductionEventName>(name: K, payload: ProductionEventMap[K]): void {
    if (this.listeners.length === 0) return;
    const e = { name, payload } as ProductionSimEvent;
    for (const l of this.listeners) l(e);
  }

  // ---- Ids --------------------------------------------------------------------------------------------------------

  machineStructureId(m: number): number {
    return PRODUCTION_STRUCTURE_ID_BASE + m;
  }
  nodeStructureId(p: number): number {
    return PRODUCTION_STRUCTURE_ID_BASE + POWER_NODE_STRUCTURE_OFFSET + p;
  }
  /** Machine slot of a structure id, or -1. */
  machineOf(structureId: number): number {
    const m = structureId - PRODUCTION_STRUCTURE_ID_BASE;
    return m >= 0 && m < this.mMax && this.mActive[m] === 1 ? m : -1;
  }
  /** Machine piece id (`piece.bead_kiln`) of a structure id, or null (Brightside Grades / Brief counters). */
  machinePieceId(structureId: number): string | null {
    const m = this.machineOf(structureId);
    return m < 0 ? null : (this.tuning.machines[this.mKind[m]!]?.id ?? null);
  }
  /** Active machine structure ids of a piece, ascending (free-issue Grade target). */
  machineStructuresOf(pieceId: string): number[] {
    const out: number[] = [];
    for (let m = 0; m < this.mHigh; m++) {
      if (this.mActive[m] === 1 && this.tuning.machines[this.mKind[m]!]?.id === pieceId)
        out.push(PRODUCTION_STRUCTURE_ID_BASE + m);
    }
    return out;
  }
  /** Sets a machine's Grade (Brightside buy / restore); clamped to the piece's grade rows. */
  setGradeLevel(structureId: number, grade: number): void {
    const m = this.machineOf(structureId);
    if (m < 0) return;
    const mk = this.tuning.machines[this.mKind[m]!]!;
    const g = Math.max(0, Math.min(mk.gradeBatchTicks.length - 1, Math.floor(grade)));
    // Keep the batch fraction when the batch length changes.
    const before = this.bt(m, mk);
    this.mGrade[m] = g;
    if (this.mBatch[m] === 1) this.mProg[m] = (this.mProg[m]! / before) * this.bt(m, mk);
  }
  gradeLevelOf(structureId: number): number {
    const m = this.machineOf(structureId);
    return m < 0 ? 0 : this.mGrade[m]!;
  }
  private bt(m: number, mk: MachineKindTuning): number {
    return mk.gradeBatchTicks[this.mGrade[m]!] ?? mk.batchTicks;
  }
  private pk(m: number, mk: MachineKindTuning): number {
    return mk.gradePowerKw[this.mGrade[m]!] ?? mk.powerKw;
  }
  /** Power node slot of a structure id, or -1. */
  nodeOf(structureId: number): number {
    const p = structureId - PRODUCTION_STRUCTURE_ID_BASE - POWER_NODE_STRUCTURE_OFFSET;
    return p >= 0 && p < this.pMax && this.pActive[p] === 1 ? p : -1;
  }
  isProductionStructure(structureId: number): boolean {
    return this.machineOf(structureId) >= 0 || this.nodeOf(structureId) >= 0;
  }
  /** Author slot of a live machine / power node (-1 none / unknown / placed before author tags). */
  authorOf(structureId: number): number {
    const m = this.machineOf(structureId);
    if (m >= 0) return this.mAuthor[m]!;
    const p = this.nodeOf(structureId);
    return p >= 0 ? this.pAuthor[p]! : -1;
  }

  // ---- Purchase / placement ------------------------------------------------------------------------------------------

  /** Price of the next `pieceId`, or -1 when it is not a production item or its cap / pool is full. */
  quote(pieceId: string): number {
    const t = this.tuning;
    const mk = t.machine(pieceId);
    if (mk !== undefined) {
      if (this.freeMachineSlot() < 0) return -1;
      if (mk.assay) return this.assayCount < t.assayMaxOwned ? mk.priceLm : -1;
      return this.machineCount < t.machineCap ? mk.priceLm : -1;
    }
    const pk = t.powerKind(pieceId);
    if (pk !== undefined) return this.freeNodeSlot() >= 0 ? pk.priceLm : -1;
    return -1;
  }

  /** Pieces of `pieceId` owned (purchase.completed level). */
  owned(pieceId: string): number {
    const t = this.tuning;
    let n = 0;
    const mk = t.machine(pieceId);
    if (mk !== undefined) {
      for (let m = 0; m < this.mHigh; m++) if (this.mActive[m] === 1 && this.mKind[m] === mk.code) n++;
      return n;
    }
    const pk = t.powerKind(pieceId);
    if (pk !== undefined)
      for (let p = 0; p < this.pHigh; p++) if (this.pActive[p] === 1 && this.pKind[p] === pk.code) n++;
    return n;
  }

  private freeMachineSlot(): number {
    for (let m = 0; m < this.mMax; m++) if (this.mActive[m] !== 1) return m;
    return -1;
  }
  private freeNodeSlot(): number {
    for (let p = 0; p < this.pMax; p++) if (this.pActive[p] !== 1) return p;
    return -1;
  }

  /**
   * Places `pieceId` ahead of a buyer at moon-centred (ax, ay, az) facing (fx, fy, fz): centre = buyer + facing x
   * (placeAheadM + depth / 2). Returns the structure id, or -1 (unknown piece / cap / pool full). Price is the room's.
   */
  placeAhead(
    pieceId: string,
    ax: number,
    ay: number,
    az: number,
    fx: number,
    fy: number,
    fz: number,
    tick: number,
    actor: number | null,
    priceLm: number,
    host: ProductionHost,
  ): number {
    const t = this.tuning;
    const mk = t.machine(pieceId);
    const pk = mk === undefined ? t.powerKind(pieceId) : undefined;
    if (mk === undefined && pk === undefined) return -1;
    const depth = mk !== undefined ? mk.depthM : pk!.depthM;
    const ahead = t.placeAheadM + depth / 2;
    return this.placeAt(
      pieceId,
      ax + fx * ahead,
      ay + fy * ahead,
      az + fz * ahead,
      fx,
      fy,
      fz,
      tick,
      actor,
      priceLm,
      host,
    );
  }

  /**
   * Places `pieceId` with its centre over moon-centred point / direction (x, y, z), facing the tangent (fx, fy, fz)
   * (W8 Assembly Gun hook). The pose is quantised to the save lattice first, so a restore is exact.
   */
  placeAt(
    pieceId: string,
    x: number,
    y: number,
    z: number,
    fx: number,
    fy: number,
    fz: number,
    tick: number,
    actor: number | null,
    priceLm: number,
    host: ProductionHost,
  ): number {
    const t = this.tuning;
    const mk = t.machine(pieceId);
    if (mk !== undefined) {
      if (mk.assay ? this.assayCount >= t.assayMaxOwned : this.machineCount >= t.machineCap) return -1;
      const m = this.freeMachineSlot();
      if (m < 0) return -1;
      this.quantizePose(x, y, z, fx, fy, fz, MACHINE_POS_CHARS);
      this.initMachine(m, mk.code, host.ground);
      this.mEnabled[m] = 1;
      this.mAuthor[m] = actor !== null && actor >= 0 ? actor : -1;
      const sid = this.machineStructureId(m);
      this.emitLocal("production.placed", { tick, structureId: sid, pieceId, priceLm, actorSlot: actor });
      return sid;
    }
    const pk = t.powerKind(pieceId);
    if (pk === undefined) return -1;
    const p = this.freeNodeSlot();
    if (p < 0) return -1;
    this.quantizePose(x, y, z, fx, fy, fz, NODE_POS_CHARS);
    this.initNode(p, pk.code, host.ground);
    this.pAuthor[p] = actor !== null && actor >= 0 ? actor : -1;
    const sid = this.nodeStructureId(p);
    this.emitLocal("production.placed", { tick, structureId: sid, pieceId, priceLm, actorSlot: actor });
    return sid;
  }

  private initMachine(m: number, kind: number, ground: SimGround): void {
    const q = this.pose;
    const mk = this.tuning.machines[kind]!;
    this.mActive[m] = 1;
    this.mAuthor[m] = -1;
    this.mKind[m] = kind;
    this.mGrade[m] = 0;
    this.mUx[m] = q.ux;
    this.mUy[m] = q.uy;
    this.mUz[m] = q.uz;
    const r = this.R + ground.heightAtXYZ(q.ux, q.uy, q.uz);
    this.mX[m] = q.ux * r;
    this.mY[m] = q.uy * r;
    this.mZ[m] = q.uz * r;
    this.mFx[m] = q.fx;
    this.mFy[m] = q.fy;
    this.mFz[m] = q.fz;
    this.mState[m] = MS_IDLE;
    this.mBatch[m] = 0;
    this.mProg[m] = 0;
    this.mPow[m] = 0;
    this.mGrid[m] = -1;
    this.mOut[m] = 0;
    for (let k = 0; k < this.nMat; k++) this.mIn[m * this.nMat + k] = 0;
    if (m >= this.mHigh) this.mHigh = m + 1;
    if (mk.assay) this.assayCount++;
    else this.machineCount++;
    this.dirty = true;
    this.topoDirty = true;
    if (!mk.assay) this.registerRail(m);
  }

  private registerRail(m: number): void {
    const port = this.railPort;
    if (port === null) return;
    const mk = this.tuning.machines[this.mKind[m]!]!;
    const off = mk.depthM / 2 + 0.5;
    const ux = this.mUx[m]!;
    const uy = this.mUy[m]!;
    const uz = this.mUz[m]!;
    const fx = this.mFx[m]!;
    const fy = this.mFy[m]!;
    const fz = this.mFz[m]!;
    const k = off / this.R;
    port.registerMachine(
      this.machineStructureId(m),
      ux - fx * k,
      uy - fy * k,
      uz - fz * k,
      ux + fx * k,
      uy + fy * k,
      uz + fz * k,
    );
  }

  /** Re-registers every machine with the rail port (call after binding `railPort` or restoring logistics). */
  registerAllRails(): void {
    for (let m = 0; m < this.mHigh; m++) {
      if (this.mActive[m] === 1 && !this.tuning.machines[this.mKind[m]!]!.assay) this.registerRail(m);
    }
  }

  private initNode(p: number, kind: number, ground: SimGround): void {
    const q = this.pose;
    const pk = this.tuning.power[kind]!;
    this.pActive[p] = 1;
    this.pAuthor[p] = -1;
    this.pKind[p] = kind;
    this.pUx[p] = q.ux;
    this.pUy[p] = q.uy;
    this.pUz[p] = q.uz;
    const r = this.R + ground.heightAtXYZ(q.ux, q.uy, q.uz);
    this.pX[p] = q.ux * r;
    this.pY[p] = q.uy * r;
    this.pZ[p] = q.uz * r;
    this.pFx[p] = q.fx;
    this.pFy[p] = q.fy;
    this.pFz[p] = q.fz;
    this.pRadius[p] = pk.radiusM;
    this.pCap[p] = pk.storageKwh;
    this.pStored[p] = 0;
    this.pKw[p] = 0;
    if (p >= this.pHigh) this.pHigh = p + 1;
    this.nodeCount++;
    this.dirty = true;
    this.topoDirty = true;
  }

  /** Removes a production / power structure (W8 Reclaim hook). Returns the list price to refund, or -1. */
  remove(structureId: number, tick: number): number {
    const t = this.tuning;
    const m = this.machineOf(structureId);
    if (m >= 0) {
      const mk = t.machines[this.mKind[m]!]!;
      this.mActive[m] = 0;
      if (mk.assay) this.assayCount--;
      else this.machineCount--;
      while (this.mHigh > 0 && this.mActive[this.mHigh - 1] !== 1) this.mHigh--;
      this.topoDirty = true;
      this.emitLocal("production.removed", { tick, structureId, pieceId: mk.id });
      return mk.priceLm;
    }
    const p = this.nodeOf(structureId);
    if (p < 0) return -1;
    const pk = t.power[this.pKind[p]!]!;
    this.pActive[p] = 0;
    this.nodeCount--;
    while (this.pHigh > 0 && this.pActive[this.pHigh - 1] !== 1) this.pHigh--;
    this.topoDirty = true;
    this.emitLocal("production.removed", { tick, structureId, pieceId: pk.id });
    return pk.priceLm;
  }

  // ---- Pose quantisation (save lattice) ---------------------------------------------------------------------------

  private quantizePose(x: number, y: number, z: number, fx: number, fy: number, fz: number, chars: number): void {
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    const s = octEncode(x / l, y / l, z / l, chars);
    octDecode(s, chars, this.dec);
    const q = this.pose;
    q.ux = this.dec.x;
    q.uy = this.dec.y;
    q.uz = this.dec.z;
    q.yawStep = yawStepOf(q.ux, q.uy, q.uz, fx, fy, fz);
    this.facingFromStep(q.yawStep);
  }

  /** Writes pose.f* from pose.u* and a yaw step. */
  private facingFromStep(step: number): void {
    const q = this.pose;
    let ex = q.uz;
    let ez = -q.ux;
    let el = Math.sqrt(ex * ex + ez * ez);
    if (el < 1e-9) {
      ex = 1;
      ez = 0;
      el = 1;
    }
    ex /= el;
    ez /= el;
    // north = up x east
    const nx = q.uy * ez;
    const ny = q.uz * ex - q.ux * ez;
    const nz = -q.uy * ex;
    const u = (step * TURN_UNITS) / YAW_STEPS;
    const c = cosTurn(u);
    const sn = sinTurn(u);
    q.fx = nx * c + ex * sn;
    q.fy = ny * c;
    q.fz = nz * c + ez * sn;
  }

  // ---- Inputs ---------------------------------------------------------------------------------------------------------

  /** Material code of the recipe input of machine kind `kind` that takes `mat` (-1 = none). */
  private recipeSlot(kind: number, mat: number): number {
    const ins = this.tuning.machines[kind]!.inMat;
    for (let k = 0; k < ins.length; k++) if (ins[k] === mat) return k;
    return -1;
  }

  /**
   * Rail delivery into a machine hopper (W6 SINK_STRUCTURE): accepts the whole unit or refuses (false: the item waits).
   * `materialId` null = unknown (rail items carry no material yet): it goes to the recipe input with the lowest fill.
   */
  acceptInput(structureId: number, materialId: string | null, grams: number): boolean {
    const m = this.machineOf(structureId);
    if (m < 0 || grams <= 0) return false;
    const mk = this.tuning.machines[this.mKind[m]!]!;
    if (mk.assay || this.mEnabled[m] !== 1) {
      this.counters.railRefused++;
      return false;
    }
    const base = m * this.nMat;
    let mat = -1;
    if (materialId !== null) {
      const code = this.tuning.materialIds.indexOf(materialId);
      if (code >= 0 && this.recipeSlot(mk.code, code) >= 0) mat = code;
    }
    if (mat < 0) {
      let best = 2;
      for (let k = 0; k < mk.inMat.length; k++) {
        const c = mk.inMat[k]!;
        const have = this.mIn[base + c]!;
        if (have + grams > mk.inputCapGrams) continue;
        const f = have / mk.inputCapGrams;
        if (f < best) {
          best = f;
          mat = c;
        }
      }
    }
    if (mat < 0 || this.mIn[base + mat]! + grams > mk.inputCapGrams) {
      this.counters.railRefused++;
      return false;
    }
    this.mIn[base + mat] = this.mIn[base + mat]! + grams;
    return true;
  }

  /** Nearest machine (slot) whose recipe takes dust and whose hopper has room, within reach of (x, y, z); -1. */
  private feedTarget(x: number, y: number, z: number): number {
    const t = this.tuning;
    let best = -1;
    let bestD = Infinity;
    for (let m = 0; m < this.mHigh; m++) {
      if (this.mActive[m] !== 1) continue;
      const mk = t.machines[this.mKind[m]!]!;
      if (this.recipeSlot(mk.code, t.dustMat) < 0) continue;
      const d = this.reachD2(m, x, y, z);
      if (d < bestD) {
        bestD = d;
        best = m;
      }
    }
    return best;
  }

  /** Squared distance from (x, y, z) to machine m less its footprint half-diagonal (negative inside). */
  private reachD2(m: number, x: number, y: number, z: number): number {
    const mk = this.tuning.machines[this.mKind[m]!]!;
    const dx = x - this.mX[m]!;
    const dy = y - this.mY[m]!;
    const dz = z - this.mZ[m]!;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - 0.5 * Math.sqrt(mk.widthM * mk.widthM + mk.depthM * mk.depthM);
    return d;
  }

  /** `machine_feed`: pours `actor`'s Dust Cells into a machine hopper within reach. Null on success. */
  feed(
    actor: number,
    x: number,
    y: number,
    z: number,
    structureId: number | undefined,
    tick: number,
    host: ProductionHost,
  ): ProductionRejectReason | null {
    const t = this.tuning;
    let m: number;
    if (structureId !== undefined) {
      m = this.machineOf(structureId);
      if (m < 0) return "unknown_structure";
    } else {
      m = this.feedTarget(x, y, z);
      if (m < 0) return "invalid_target";
    }
    if (this.reachD2(m, x, y, z) > t.feedReachM) return "invalid_target";
    const mk = t.machines[this.mKind[m]!]!;
    if (this.recipeSlot(mk.code, t.dustMat) < 0) return "invalid_target";
    const i = m * this.nMat + t.dustMat;
    const room = mk.inputCapGrams - this.mIn[i]!;
    if (room <= 0) return "full";
    const g = host.takeCellDust(actor, Math.floor(room));
    if (g <= 0) return "empty";
    this.mIn[i] = this.mIn[i]! + g;
    this.emitLocal("machine.fed", {
      tick,
      actorSlot: actor,
      structureId: this.machineStructureId(m),
      materialId: t.materialIds[t.dustMat]!,
      grams: g,
      via: "hand",
    });
    return null;
  }

  /** `machine_set`: on / off switch; grade upgrades beyond the baseline grade are `max_level`. */
  setMachine(
    structureId: number,
    enabled: boolean | undefined,
    grade: number | undefined,
  ): ProductionRejectReason | null {
    const m = this.machineOf(structureId);
    if (m < 0) return "unknown_structure";
    if (grade !== undefined && grade !== this.mGrade[m]) {
      const mk = this.tuning.machines[this.mKind[m]!]!;
      if (grade < this.mGrade[m]! || grade >= mk.gradeBatchTicks.length) return "max_level";
      if (this.gradeBuyer === null) return "max_level";
      // One level at a time through the buyer (it charges and calls setGradeLevel).
      for (let g = this.mGrade[m]! + 1; g <= grade; g++) {
        const r = this.gradeBuyer(structureId, g);
        if (r !== null) return r;
      }
    }
    if (enabled !== undefined) this.mEnabled[m] = enabled ? 1 : 0;
    return null;
  }

  // ---- Remote Assay -------------------------------------------------------------------------------------------------

  /** Starts a Remote Assay uplink for `actor`: drains the Cells now, pays after uplinkS. Null on success. */
  startRemoteAssay(actor: number, tick: number, host: ProductionHost): ProductionRejectReason | null {
    if (!(actor >= 0 && actor < MAX_PLAYERS_PER_ROOM)) return "not_allowed";
    if (this.assayCount <= 0) return "not_allowed";
    if (this.aTicks[actor]! > 0 || tick < this.aReadyAt[actor]!) return "busy";
    const g = host.takeCellDust(actor, Number.MAX_SAFE_INTEGER);
    if (g <= 0) return "empty";
    const t = this.tuning;
    this.aTicks[actor] = t.assayUplinkTicks;
    this.aHeld[actor] = g;
    this.aReadyAt[actor] = tick + t.assayCooldownTicks;
    this.uplinks++;
    this.dirty = true;
    this.emitLocal("remote_assay.started", { tick, actorSlot: actor, grams: g, lm: 0 });
    return null;
  }

  // ---- Step -----------------------------------------------------------------------------------------------------------

  step(tick: number, host: ProductionHost): void {
    if (this.mHigh === 0 && this.pHigh === 0 && this.uplinks === 0) return;
    const t = this.tuning;
    const G = this.grids;
    if (this.topoDirty) this.rebuildTopology();
    solarFactorsAt(this.cfg, tick, t.maxElevationDeg, t.sinTrackerFull, this.solar);
    const gc = G.gridCount;
    for (let g = 0; g < gc; g++) {
      G.prodKw[g] = 0;
      G.demandKw[g] = 0;
      G.storedKwh[g] = 0;
      G.capKwh[g] = 0;
    }
    // Sources and storage.
    for (let p = 0; p < this.pHigh; p++) {
      if (this.pActive[p] !== 1) continue;
      const g = G.nodeGrid[p]!;
      const pk = t.power[this.pKind[p]!]!;
      let kw = 0;
      if (pk.role === PR_SOURCE) kw = pk.peakKw * (pk.tracksSun ? this.solar.tracker : this.solar.fixed);
      this.pKw[p] = kw;
      if (g < 0) continue;
      G.prodKw[g] = G.prodKw[g]! + kw;
      G.storedKwh[g] = G.storedKwh[g]! + this.pStored[p]!;
      G.capKwh[g] = G.capKwh[g]! + this.pCap[p]!;
    }
    // Demand: machines that want to run.
    for (let m = 0; m < this.mHigh; m++) {
      if (this.mActive[m] !== 1) continue;
      const mk = t.machines[this.mKind[m]!]!;
      const want = !mk.assay && this.mEnabled[m] === 1 && (this.mBatch[m] === 1 || this.canStart(m));
      this.mWant[m] = want ? 1 : 0;
      const g = this.mGrid[m]!;
      if (want && g >= 0) G.demandKw[g] = G.demandKw[g]! + this.pk(m, mk);
    }
    // Balance every grid; spread the storage change over its storage nodes in node order.
    const dtH = this.cfg.dt / 3600;
    for (let g = 0; g < gc; g++) {
      let delta = G.balance(g, dtH, t.minPowerFrac, t.roundTripFrac);
      if (delta === 0) continue;
      for (let p = 0; p < this.pHigh && delta !== 0; p++) {
        if (this.pActive[p] !== 1 || G.nodeGrid[p] !== g || this.pCap[p]! <= 0) continue;
        if (delta > 0) {
          const room = this.pCap[p]! - this.pStored[p]!;
          const a = delta < room ? delta : room;
          this.pStored[p] = this.pStored[p]! + a;
          delta -= a;
        } else {
          const have = this.pStored[p]!;
          const a = -delta < have ? -delta : have;
          this.pStored[p] = have - a;
          delta += a;
        }
      }
    }
    // Machines.
    for (let m = 0; m < this.mHigh; m++) {
      if (this.mActive[m] !== 1) continue;
      this.stepMachine(m, tick, host);
    }
    // Outputs.
    for (let m = 0; m < this.mHigh; m++) {
      if (this.mActive[m] !== 1 || this.mOut[m]! <= 0) continue;
      this.stepOutput(m, tick, host);
    }
    // Remote Assay uplinks.
    if (this.uplinks > 0) {
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
        if (this.aTicks[s]! <= 0) continue;
        const left = this.aTicks[s]! - 1;
        this.aTicks[s] = left;
        if (left > 0) continue;
        this.uplinks--;
        const g = this.aHeld[s]!;
        this.aHeld[s] = 0;
        const lm = host.sellMaterial(
          t.materialIds[t.dustMat]!,
          t.materialLmPerKg[t.dustMat]! * t.assayValueFrac,
          g,
          s,
          tick,
          "remote_assay",
        );
        this.emitLocal("remote_assay.completed", { tick, actorSlot: s, grams: g, lm });
      }
    }
    // Grid events (throttled, only when the summary moved).
    for (let g = 0; g < gc; g++) {
      const prod = G.prodKw[g]!;
      const dem = G.demandKw[g]!;
      const sat = G.sat[g]!;
      // Brownout edges every tick (hysteresis, not throttled): a real shortfall is never hidden by the event throttle.
      const edge = brownoutEdge(G.brownout[g] === 1, dem, sat, t.brownoutEnterFrac, t.brownoutClearFrac);
      if (edge !== 0) {
        G.brownout[g] = edge > 0 ? 1 : 0;
        host.emit("power.brownout", {
          tick: tick as Tick,
          gridId: g as PowerGridId,
          active: edge > 0,
          productionKw: prod,
          demandKw: dem,
          satisfaction01: sat,
        });
      }
      if (tick - G.evTick[g]! < t.gridEventTicks) continue;
      if (
        Math.abs(prod - G.evProd[g]!) < 0.05 &&
        Math.abs(dem - G.evDemand[g]!) < 0.05 &&
        Math.abs(sat - G.evSat[g]!) < 0.01
      ) {
        continue;
      }
      G.evTick[g] = tick;
      G.evProd[g] = prod;
      G.evDemand[g] = dem;
      G.evSat[g] = sat;
      host.emit("power.grid_changed", {
        tick: tick as Tick,
        gridId: g as PowerGridId,
        productionKw: prod,
        demandKw: dem,
        satisfaction01: sat,
      });
    }
  }

  private canStart(m: number): boolean {
    const mk = this.tuning.machines[this.mKind[m]!]!;
    if (this.mOut[m]! + mk.outGrams > mk.outputCapGrams) return false;
    const base = m * this.nMat;
    for (let k = 0; k < mk.inMat.length; k++) if (this.mIn[base + mk.inMat[k]!]! < mk.inGrams[k]!) return false;
    return true;
  }

  private stepMachine(m: number, tick: number, host: ProductionHost): void {
    const t = this.tuning;
    const mk = t.machines[this.mKind[m]!]!;
    const prev = this.mState[m]!;
    let st: number;
    if (mk.assay) {
      st = this.uplinks > 0 ? MS_RUNNING : MS_IDLE;
      this.mPow[m] = 1;
    } else if (this.mEnabled[m] !== 1) {
      st = MS_OFF;
      this.mPow[m] = 0;
    } else if (this.mWant[m] !== 1) {
      this.mPow[m] = 0;
      if (this.mOut[m]! + mk.outGrams > mk.outputCapGrams) st = MS_OUTPUT_FULL;
      else {
        const base = m * this.nMat;
        let any = false;
        for (let k = 0; k < mk.inMat.length; k++) if (this.mIn[base + mk.inMat[k]!]! > 0) any = true;
        st = any ? MS_STARVED : MS_IDLE;
      }
    } else {
      const g = this.mGrid[m]!;
      const s = this.pk(m, mk) <= 0 ? 1 : g >= 0 ? this.grids.sat[g]! : 0;
      this.mPow[m] = s;
      if (s <= 0) st = MS_NO_POWER;
      else {
        if (this.mBatch[m] !== 1) {
          const base = m * this.nMat;
          for (let k = 0; k < mk.inMat.length; k++) {
            const i = base + mk.inMat[k]!;
            this.mIn[i] = this.mIn[i]! - mk.inGrams[k]!;
          }
          this.mBatch[m] = 1;
          this.mProg[m] = 0;
        }
        st = s >= 1 ? MS_RUNNING : MS_LOW_POWER;
        const prog = this.mProg[m]! + s;
        if (prog >= this.bt(m, mk)) {
          this.mBatch[m] = 0;
          this.mProg[m] = 0;
          this.mOut[m] = this.mOut[m]! + mk.outGrams;
          host.emit("machine.output", {
            tick: tick as Tick,
            structureId: this.machineStructureId(m) as StructureId,
            materialId: t.materialIds[mk.outMat]!,
            grams: mk.outGrams,
          });
        } else this.mProg[m] = prog;
      }
    }
    if (st !== prev) {
      this.mState[m] = st;
      host.emit("machine.state_changed", {
        tick: tick as Tick,
        structureId: this.machineStructureId(m) as StructureId,
        pieceId: mk.id,
        state: MACHINE_STATES[st]!,
        previous: MACHINE_STATES[prev]!,
      });
    }
  }

  private stepOutput(m: number, tick: number, host: ProductionHost): void {
    const t = this.tuning;
    const mk = t.machines[this.mKind[m]!]!;
    const matId = t.materialIds[mk.outMat]!;
    const port = this.railPort;
    let r = -1;
    if (port !== null) {
      const g = Math.min(this.mOut[m]!, t.outputUnitGrams);
      r = port.offerOutput(this.machineStructureId(m), matId, g, tick);
      if (r > 0) this.mOut[m] = this.mOut[m]! - Math.min(r, g);
    }
    if (r !== -1) return;
    // Rail stand-in: chain into a neighbour whose recipe takes the output, then sell the rest.
    const reach2 = t.chainReachM * t.chainReachM;
    for (let j = 0; j < this.mHigh && this.mOut[m]! > 0; j++) {
      if (j === m || this.mActive[j] !== 1 || this.mEnabled[j] !== 1) continue;
      const jk = t.machines[this.mKind[j]!]!;
      if (this.recipeSlot(jk.code, mk.outMat) < 0) continue;
      const dx = this.mX[j]! - this.mX[m]!;
      const dy = this.mY[j]! - this.mY[m]!;
      const dz = this.mZ[j]! - this.mZ[m]!;
      if (dx * dx + dy * dy + dz * dz > reach2) continue;
      const i = j * this.nMat + mk.outMat;
      const room = jk.inputCapGrams - this.mIn[i]!;
      if (room <= 0) continue;
      const g = Math.min(room, this.mOut[m]!);
      this.mIn[i] = this.mIn[i]! + g;
      this.mOut[m] = this.mOut[m]! - g;
      this.emitLocal("machine.fed", {
        tick,
        actorSlot: null,
        structureId: this.machineStructureId(j),
        materialId: matId,
        grams: g,
        via: "chain",
      });
    }
    if (!t.standInSell || this.mOut[m]! <= 0) return;
    const g = this.mOut[m]!;
    this.mOut[m] = 0;
    const lm = host.sellMaterial(matId, t.materialLmPerKg[mk.outMat]!, g, -1, tick, "machine_uplink");
    this.emitLocal("machine.sold", { tick, structureId: this.machineStructureId(m), materialId: matId, grams: g, lm });
  }

  private rebuildTopology(): void {
    this.topoDirty = false;
    const G = this.grids;
    G.rebuild(this.pHigh, this.pActive, this.pX, this.pY, this.pZ, this.pRadius);
    for (let m = 0; m < this.mHigh; m++) {
      if (this.mActive[m] !== 1) {
        this.mGrid[m] = -1;
        continue;
      }
      this.mGrid[m] = G.gridAt(
        this.mX[m]!,
        this.mY[m]!,
        this.mZ[m]!,
        this.pHigh,
        this.pActive,
        this.pX,
        this.pY,
        this.pZ,
        this.pRadius,
      );
    }
  }

  // ---- Read-outs ------------------------------------------------------------------------------------------------------

  /** Read-out slots: machines 0 .. maxMachines-1, then power nodes. */
  get structureCapacity(): number {
    return this.mMax + this.pMax;
  }

  /** Fills `out` for read-out slot `k`; false when the slot is empty. Allocation-free. */
  structureReadout(k: number, out: ProductionStructureReadout): boolean {
    if (k < this.mMax) return this.machineReadout(k, out);
    return this.nodeReadout(k - this.mMax, out);
  }

  private machineReadout(m: number, out: ProductionStructureReadout): boolean {
    if (m < 0 || m >= this.mHigh || this.mActive[m] !== 1) return false;
    const t = this.tuning;
    const G = this.grids;
    const mk = t.machines[this.mKind[m]!]!;
    const st = this.mState[m]!;
    const g = this.mGrid[m]!;
    out.structureId = this.machineStructureId(m);
    out.pieceId = mk.id;
    out.viewKind = mk.viewKind;
    out.role = mk.assay ? "assay" : "machine";
    out.x = this.mX[m]!;
    out.y = this.mY[m]!;
    out.z = this.mZ[m]!;
    out.fx = this.mFx[m]!;
    out.fy = this.mFy[m]!;
    out.fz = this.mFz[m]!;
    out.widthM = mk.widthM;
    out.depthM = mk.depthM;
    out.state = MACHINE_STATES[st]!;
    out.viewMode =
      st === MS_RUNNING || st === MS_LOW_POWER
        ? "active"
        : st === MS_OUTPUT_FULL
          ? "blocked"
          : st === MS_NO_POWER
            ? "unpowered"
            : "idle";
    out.enabled = this.mEnabled[m] === 1;
    out.gridId = g;
    out.power01 = this.mPow[m]!;
    out.kw = this.mWant[m] === 1 ? this.pk(m, mk) * this.mPow[m]! : 0;
    out.storedKwh = 0;
    out.capacityKwh = 0;
    out.radiusM = 0;
    out.statusNeedKw = 0;
    out.statusHaveKw = 0;
    out.statusMinutes = 0;
    out.statusMaterialId = "";
    out.outputMaterialId = mk.assay ? "" : t.materialIds[mk.outMat]!;
    if (mk.assay) {
      let best = 0;
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
        if (this.aTicks[s]! <= 0) continue;
        const p = 1 - this.aTicks[s]! / t.assayUplinkTicks;
        if (p > best) best = p;
      }
      out.progress01 = best;
      out.inputFill01 = 0;
      out.outputGrams = 0;
      out.stackCount = 0;
      out.status = this.uplinks > 0 ? "uplink" : "ok";
      return true;
    }
    out.progress01 = this.mBatch[m] === 1 ? this.mProg[m]! / this.bt(m, mk) : 0;
    const base = m * this.nMat;
    let fill = 0;
    let missing = -1;
    for (let k = 0; k < mk.inMat.length; k++) {
      const have = this.mIn[base + mk.inMat[k]!]!;
      const f = have / mk.inputCapGrams;
      if (f > fill) fill = f;
      if (missing < 0 && have < mk.inGrams[k]!) missing = mk.inMat[k]!;
    }
    out.inputFill01 = fill > 1 ? 1 : fill;
    out.outputGrams = this.mOut[m]!;
    out.stackCount = mk.viewKind === "tile_sinterer" ? Math.min(24, Math.floor(this.mOut[m]! / mk.itemGrams)) : 0;
    if (st === MS_OFF) out.status = "off";
    else if (g < 0 && this.pk(m, mk) > 0 && this.mWant[m] === 1) out.status = "no_power_source";
    else if (st === MS_NO_POWER || st === MS_LOW_POWER) {
      out.status = st === MS_NO_POWER ? "needs_power" : "low_power";
      out.statusNeedKw = g >= 0 ? G.demandKw[g]! : this.pk(m, mk);
      out.statusHaveKw = g >= 0 ? G.prodKw[g]! : 0;
    } else if (st === MS_OUTPUT_FULL) out.status = "output_full";
    else if (st === MS_IDLE) {
      out.status = "hopper_empty";
      out.statusMaterialId = mk.inMat.length > 0 ? t.materialIds[mk.inMat[0]!]! : "";
    } else if (st === MS_STARVED) {
      out.status = "needs_material";
      out.statusMaterialId = missing >= 0 ? t.materialIds[missing]! : "";
    } else {
      out.status = "ok";
      if (g >= 0 && G.storageKw[g]! < 0) {
        const min = (G.storedKwh[g]! / -G.storageKw[g]!) * 60;
        if (min < t.nightCellWarnMin) {
          out.status = "cell_empty_soon";
          out.statusMinutes = min;
        }
      }
    }
    return true;
  }

  private nodeReadout(p: number, out: ProductionStructureReadout): boolean {
    if (p < 0 || p >= this.pHigh || this.pActive[p] !== 1) return false;
    const t = this.tuning;
    const G = this.grids;
    const pk = t.power[this.pKind[p]!]!;
    const g = G.nodeGrid[p]!;
    out.structureId = this.nodeStructureId(p);
    out.pieceId = pk.id;
    out.viewKind = pk.viewKind;
    out.x = this.pX[p]!;
    out.y = this.pY[p]!;
    out.z = this.pZ[p]!;
    out.fx = this.pFx[p]!;
    out.fy = this.pFy[p]!;
    out.fz = this.pFz[p]!;
    out.widthM = pk.widthM;
    out.depthM = pk.depthM;
    out.enabled = true;
    out.gridId = g;
    out.radiusM = pk.radiusM;
    out.storedKwh = this.pStored[p]!;
    out.capacityKwh = this.pCap[p]!;
    out.progress01 = -1;
    out.inputFill01 = 0;
    out.outputGrams = 0;
    out.stackCount = 0;
    out.outputMaterialId = "";
    out.statusNeedKw = g >= 0 ? G.demandKw[g]! : 0;
    out.statusHaveKw = g >= 0 ? G.prodKw[g]! : 0;
    out.statusMinutes = 0;
    out.statusMaterialId = "";
    const flow = g >= 0 && this.pCap[p]! > 0 ? G.storageKw[g]! : 0;
    if (pk.role === PR_SOURCE) {
      out.role = "source";
      out.kw = this.pKw[p]!;
      out.power01 = pk.peakKw > 0 ? this.pKw[p]! / pk.peakKw : 0;
      out.state = this.pKw[p]! > 0 ? "running" : "idle";
      out.status = this.pKw[p]! > 0 ? (flow > 0 ? "charging" : "ok") : "night";
    } else if (pk.role === PR_RELAY) {
      out.role = "relay";
      const dem = g >= 0 ? G.demandKw[g]! : 0;
      const sat = g >= 0 ? G.sat[g]! : 0;
      out.kw = 0;
      out.power01 = dem > 0 ? sat : 0;
      out.state = dem > 0 ? (sat > 0 ? "running" : "no_power") : "idle";
      out.status = dem > 0 ? (sat > 0 ? "ok" : "needs_power") : "relay_idle";
    } else {
      out.role = "storage";
      out.kw = flow;
      out.power01 = this.pCap[p]! > 0 ? this.pStored[p]! / this.pCap[p]! : 0;
      out.state = flow !== 0 ? "running" : "idle";
      out.status =
        flow > 0
          ? "charging"
          : flow < 0
            ? "discharging"
            : this.pStored[p]! >= this.pCap[p]!
              ? "storage_full"
              : this.pStored[p]! <= 0
                ? "storage_empty"
                : "ok";
      if (flow < 0) out.statusMinutes = (G.storedKwh[g]! / -flow) * 60;
    }
    out.viewMode = out.state === "running" ? "active" : out.state === "no_power" ? "unpowered" : "idle";
    return true;
  }

  get gridCount(): number {
    return this.grids.gridCount;
  }

  /** Grid summary (shared PowerGridSummary fields plus counts); false when g is out of range. */
  gridReadout(g: number, out: PowerGridReadout): boolean {
    const G = this.grids;
    if (g < 0 || g >= G.gridCount) return false;
    out.gridId = g;
    out.productionKw = G.prodKw[g]!;
    out.demandKw = G.demandKw[g]!;
    out.storedKwh = G.storedKwh[g]!;
    out.storageCapKwh = G.capKwh[g]!;
    out.satisfaction01 = G.sat[g]!;
    out.emptyInMin = G.storageKw[g]! < 0 ? (G.storedKwh[g]! / -G.storageKw[g]!) * 60 : -1;
    let n = 0;
    for (let p = 0; p < this.pHigh; p++) if (this.pActive[p] === 1 && G.nodeGrid[p] === g) n++;
    out.nodes = n;
    n = 0;
    for (let m = 0; m < this.mHigh; m++) if (this.mActive[m] === 1 && this.mGrid[m] === g) n++;
    out.machines = n;
    return true;
  }

  summary(out: ProductionSummaryReadout): void {
    const G = this.grids;
    out.machines = this.machineCount;
    out.machineCap = this.tuning.machineCap;
    out.powerNodes = this.nodeCount;
    out.grids = G.gridCount;
    let prod = 0;
    let dem = 0;
    let st = 0;
    let cap = 0;
    for (let g = 0; g < G.gridCount; g++) {
      prod += G.prodKw[g]!;
      dem += G.demandKw[g]!;
      st += G.storedKwh[g]!;
      cap += G.capKwh[g]!;
    }
    out.productionKw = prod;
    out.demandKw = dem;
    out.storedKwh = st;
    out.storageCapKwh = cap;
    out.assays = this.assayCount;
    out.solarFixed01 = this.solar.fixed;
    out.sunElevationDeg = this.solar.elevationDeg;
  }

  remoteAssayReadout(actor: number, tick: number, out: RemoteAssayReadout): void {
    const t = this.tuning;
    const ok = actor >= 0 && actor < MAX_PLAYERS_PER_ROOM;
    const left = ok ? this.aTicks[actor]! : 0;
    out.active = left > 0;
    out.progress01 = left > 0 ? 1 - left / t.assayUplinkTicks : 0;
    out.heldGrams = ok ? this.aHeld[actor]! : 0;
    out.cooldownS = ok ? Math.max(0, (this.aReadyAt[actor]! - tick) / t.tickHz) : 0;
    out.available = this.assayCount > 0;
  }

  /** Nearest machine within `reachM` of moon-centred (x, y, z) (structure id, -1 none): panels, interaction prompts. */
  machineNear(x: number, y: number, z: number, reachM: number): number {
    let best = -1;
    let bestD = reachM;
    for (let m = 0; m < this.mHigh; m++) {
      if (this.mActive[m] !== 1) continue;
      const d = this.reachD2(m, x, y, z);
      if (d <= bestD) {
        bestD = d;
        best = m;
      }
    }
    return best >= 0 ? this.machineStructureId(best) : -1;
  }

  // ---- Hash / save --------------------------------------------------------------------------------------------------

  hash(h: Fnv1a32): void {
    h.int(0x7b000000 | (this.machineCount << 16) | (this.assayCount << 8) | (this.nodeCount & 0xff));
    for (let m = 0; m < this.mHigh; m++) {
      if (this.mActive[m] !== 1) continue;
      h.int(m | (this.mKind[m]! << 8) | (this.mState[m]! << 12) | (this.mEnabled[m]! << 16) | (this.mBatch[m]! << 17));
      h.real(this.mX[m]!);
      h.real(this.mY[m]!);
      h.real(this.mZ[m]!);
      h.real(this.mProg[m]!);
      h.real(this.mOut[m]!);
      for (let k = 0; k < this.nMat; k++) h.real(this.mIn[m * this.nMat + k]!);
    }
    for (let p = 0; p < this.pHigh; p++) {
      if (this.pActive[p] !== 1) continue;
      h.int(0x10000 | p | (this.pKind[p]! << 8));
      h.real(this.pX[p]!);
      h.real(this.pY[p]!);
      h.real(this.pZ[p]!);
      h.real(this.pStored[p]!);
    }
    if (this.uplinks > 0) {
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
        if (this.aTicks[s]! <= 0) continue;
        h.int(0x20000 | s);
        h.int(this.aTicks[s]!);
        h.real(this.aHeld[s]!);
      }
    }
  }

  /** META data keys of the current state (record streams; empty when nothing was built). */
  captureKeys(): Record<string, number> {
    const out: Record<string, number> = {};
    if (this.mHigh === 0 && this.pHigh === 0) return out;
    const t = this.tuning;
    let ms = "";
    for (let m = 0; m < this.mHigh; m++) {
      if (this.mActive[m] !== 1) {
        ms += EMPTY_SLOT;
        continue;
      }
      const mk = t.machines[this.mKind[m]!]!;
      const base = m * this.nMat;
      const in0 = mk.inMat.length > 0 ? this.mIn[base + mk.inMat[0]!]! : 0;
      const in1 = mk.inMat.length > 1 ? this.mIn[base + mk.inMat[1]!]! : 0;
      const yaw = yawStepOf(this.mUx[m]!, this.mUy[m]!, this.mUz[m]!, this.mFx[m]!, this.mFy[m]!, this.mFz[m]!);
      const prog = this.mBatch[m] === 1 ? Math.min(1295, Math.floor((this.mProg[m]! / this.bt(m, mk)) * 1296)) : 0;
      ms +=
        b36(this.mKind[m]!, 1) +
        octEncode(this.mUx[m]!, this.mUy[m]!, this.mUz[m]!, MACHINE_POS_CHARS) +
        b36(yaw, 2) +
        b36(this.mEnabled[m]! | (this.mBatch[m]! << 1), 1) +
        b36(Math.min(46655, in0 / 1000), 3) +
        b36(Math.min(46655, in1 / 1000), 3) +
        b36(Math.min(46655, this.mOut[m]! / 1000), 3) +
        b36(prog, 2);
    }
    let ps = "";
    for (let p = 0; p < this.pHigh; p++) {
      if (this.pActive[p] !== 1) {
        ps += EMPTY_SLOT;
        continue;
      }
      const yaw = yawStepOf(this.pUx[p]!, this.pUy[p]!, this.pUz[p]!, this.pFx[p]!, this.pFy[p]!, this.pFz[p]!);
      ps +=
        b36(this.pKind[p]!, 1) +
        octEncode(this.pUx[p]!, this.pUy[p]!, this.pUz[p]!, NODE_POS_CHARS) +
        b36(yaw, 2) +
        b36(Math.min(46655, this.pStored[p]! * 10), 3);
    }
    for (let g = 0; g * SAVE_CHUNK < ms.length; g++) {
      out[`${PRODUCTION_SAVE_KEY_PREFIX}m${b36(g, 2)}:${ms.slice(g * SAVE_CHUNK, (g + 1) * SAVE_CHUNK)}`] = 1;
    }
    for (let g = 0; g * SAVE_CHUNK < ps.length; g++) {
      out[`${PRODUCTION_SAVE_KEY_PREFIX}p${b36(g, 2)}:${ps.slice(g * SAVE_CHUNK, (g + 1) * SAVE_CHUNK)}`] = 1;
    }
    // Additive author streams (one char per slot, EMPTY_SLOT = none); written only when some author is known.
    this.captureAuthors(out, "a", this.mAuthor, this.mActive, this.mHigh);
    this.captureAuthors(out, "b", this.pAuthor, this.pActive, this.pHigh);
    return out;
  }

  private captureAuthors(
    out: Record<string, number>,
    tag: string,
    author: Int8Array,
    active: Uint8Array,
    high: number,
  ): void {
    let s = "";
    let any = false;
    for (let k = 0; k < high; k++) {
      const a = active[k] === 1 ? author[k]! : -1;
      if (a >= 0) any = true;
      s += a >= 0 ? b36(a, 1) : EMPTY_SLOT;
    }
    if (!any) return;
    for (let g = 0; g * SAVE_CHUNK < s.length; g++) {
      out[`${PRODUCTION_SAVE_KEY_PREFIX}${tag}${b36(g, 2)}:${s.slice(g * SAVE_CHUNK, (g + 1) * SAVE_CHUNK)}`] = 1;
    }
  }

  private restoreAuthors(chunks: readonly string[], author: Int8Array, active: Uint8Array, high: number): void {
    const s = chunks.join("");
    for (let k = 0; k < high && k < s.length; k++) {
      if (active[k] !== 1 || s[k] === EMPTY_SLOT) continue;
      const a = unb36(s[k]!);
      if (a >= 0 && a < 127) author[k] = a;
    }
  }

  reset(): void {
    this.mActive.fill(0);
    this.pActive.fill(0);
    this.mHigh = 0;
    this.pHigh = 0;
    this.mGrade.fill(0);
    this.machineCount = 0;
    this.assayCount = 0;
    this.nodeCount = 0;
    this.aTicks.fill(0);
    this.aHeld.fill(0);
    this.aReadyAt.fill(0);
    this.uplinks = 0;
    this.dirty = false;
    this.topoDirty = true;
    this.grids.gridCount = 0;
  }

  /** Restores from META keys (consumes `pd:` keys from `gear`). Returns the count of rejected records. */
  restoreKeys(gear: Record<string, number>, ground: SimGround): number {
    this.reset();
    const mChunks: string[] = [];
    const pChunks: string[] = [];
    const aChunks: string[] = [];
    const bChunks: string[] = [];
    for (const key of Object.keys(gear)) {
      if (!key.startsWith(PRODUCTION_SAVE_KEY_PREFIX)) continue;
      delete gear[key];
      const body = key.slice(PRODUCTION_SAVE_KEY_PREFIX.length);
      const colon = body.indexOf(":");
      const g = colon === 3 ? unb36(body.slice(1, 3)) : -1;
      if (g < 0) {
        this.counters.restoreRejected++;
        continue;
      }
      if (body[0] === "m") mChunks[g] = body.slice(4);
      else if (body[0] === "p") pChunks[g] = body.slice(4);
      else if (body[0] === "a") aChunks[g] = body.slice(4);
      else if (body[0] === "b") bChunks[g] = body.slice(4);
      else this.counters.restoreRejected++;
    }
    let rejected = 0;
    const t = this.tuning;
    const ms = mChunks.join("");
    let i = 0;
    let slot = 0;
    while (i < ms.length && slot < this.mMax) {
      if (ms[i] === EMPTY_SLOT) {
        i++;
        slot++;
        continue;
      }
      const rec = ms.slice(i, i + MACHINE_REC);
      i += MACHINE_REC;
      const kind = unb36(rec.slice(0, 1));
      const mk = kind >= 0 ? t.machines[kind] : undefined;
      if (rec.length !== MACHINE_REC || mk === undefined || !octDecode(rec.slice(1, 11), MACHINE_POS_CHARS, this.dec)) {
        rejected++;
        slot++;
        continue;
      }
      const q = this.pose;
      q.ux = this.dec.x;
      q.uy = this.dec.y;
      q.uz = this.dec.z;
      this.facingFromStep(unb36(rec.slice(11, 13)));
      this.initMachine(slot, kind, ground);
      const flags = unb36(rec.slice(13, 14));
      this.mEnabled[slot] = flags & 1;
      this.mBatch[slot] = (flags >> 1) & 1;
      const base = slot * this.nMat;
      if (mk.inMat.length > 0)
        this.mIn[base + mk.inMat[0]!] = Math.min(mk.inputCapGrams, unb36(rec.slice(14, 17)) * 1000);
      if (mk.inMat.length > 1)
        this.mIn[base + mk.inMat[1]!] = Math.min(mk.inputCapGrams, unb36(rec.slice(17, 20)) * 1000);
      this.mOut[slot] = Math.min(mk.outputCapGrams, unb36(rec.slice(20, 23)) * 1000);
      this.mProg[slot] = this.mBatch[slot] === 1 ? (unb36(rec.slice(23, 25)) / 1296) * this.bt(slot, mk) : 0;
      slot++;
    }
    const ps = pChunks.join("");
    i = 0;
    slot = 0;
    while (i < ps.length && slot < this.pMax) {
      if (ps[i] === EMPTY_SLOT) {
        i++;
        slot++;
        continue;
      }
      const rec = ps.slice(i, i + NODE_REC);
      i += NODE_REC;
      const kind = unb36(rec.slice(0, 1));
      const pk = kind >= 0 ? t.power[kind] : undefined;
      if (rec.length !== NODE_REC || pk === undefined || !octDecode(rec.slice(1, 9), NODE_POS_CHARS, this.dec)) {
        rejected++;
        slot++;
        continue;
      }
      const q = this.pose;
      q.ux = this.dec.x;
      q.uy = this.dec.y;
      q.uz = this.dec.z;
      this.facingFromStep(unb36(rec.slice(9, 11)));
      this.initNode(slot, kind, ground);
      this.pStored[slot] = Math.min(this.pCap[slot]!, unb36(rec.slice(11, 14)) / 10);
      slot++;
    }
    this.restoreAuthors(aChunks, this.mAuthor, this.mActive, this.mHigh);
    this.restoreAuthors(bChunks, this.pAuthor, this.pActive, this.pHigh);
    this.counters.restoreRejected += rejected;
    // Machine states are re-derived on the next tick; no state-change events for the restore itself.
    for (let m = 0; m < this.mHigh; m++)
      if (this.mActive[m] === 1) this.mState[m] = this.mEnabled[m] === 1 ? MS_IDLE : MS_OFF;
    return rejected;
  }
}

// ---- Octahedral unit-vector codec (save lattice) ------------------------------------------------------------------

function octEncode(x: number, y: number, z: number, chars: number): string {
  const n = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  let u = x / n;
  let v = y / n;
  if (z < 0) {
    const ou = u;
    u = (1 - Math.abs(v)) * (ou >= 0 ? 1 : -1);
    v = (1 - Math.abs(ou)) * (v >= 0 ? 1 : -1);
  }
  const steps = Math.pow(36, chars) - 1;
  return b36(Math.round(((u + 1) / 2) * steps), chars) + b36(Math.round(((v + 1) / 2) * steps), chars);
}

function octDecode(s: string, chars: number, out: { x: number; y: number; z: number }): boolean {
  if (s.length !== 2 * chars) return false;
  const a = unb36(s.slice(0, chars));
  const b = unb36(s.slice(chars));
  if (a < 0 || b < 0) return false;
  const steps = Math.pow(36, chars) - 1;
  let u = (a / steps) * 2 - 1;
  let v = (b / steps) * 2 - 1;
  const z = 1 - Math.abs(u) - Math.abs(v);
  if (z < 0) {
    const ou = u;
    u = (1 - Math.abs(v)) * (ou >= 0 ? 1 : -1);
    v = (1 - Math.abs(ou)) * (v >= 0 ? 1 : -1);
  }
  const l = Math.sqrt(u * u + v * v + z * z) || 1;
  out.x = u / l;
  out.y = v / l;
  out.z = z / l;
  return true;
}

/** Yaw step (0 .. YAW_STEPS-1) of tangent (fx, fy, fz) about up (ux, uy, uz), from local north toward east. */
function yawStepOf(ux: number, uy: number, uz: number, fx: number, fy: number, fz: number): number {
  let ex = uz;
  let ez = -ux;
  let el = Math.sqrt(ex * ex + ez * ez);
  if (el < 1e-9) {
    ex = 1;
    ez = 0;
    el = 1;
  }
  ex /= el;
  ez /= el;
  const nx = uy * ez;
  const ny = uz * ex - ux * ez;
  const nz = -uy * ex;
  const e = fx * ex + fz * ez;
  const n = fx * nx + fy * ny + fz * nz;
  const yaw = atan2Det(e, n);
  let step = Math.round((yaw / (2 * Math.PI)) * YAW_STEPS);
  step %= YAW_STEPS;
  if (step < 0) step += YAW_STEPS;
  return step;
}
