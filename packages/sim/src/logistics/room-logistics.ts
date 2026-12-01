// RoomLogistics (M2-W6-T01): Glide Rail graph (straight / short / curve / ramp / lift / fork / join / stop pieces and
// auto-laid Roost feeders), items riding the rails (pucks, Puck Stacks, Bales), sources (Roost / Nest / Puck Former /
// any W7 machine output), sinks (outpost Receiving Gates, Field Gates, any W7 machine input), the Roost rail allowance
// and Re-site rail extension, and the Railshot away sequence (presentation sled ring).
//
// Movement model: integer millimetres per tick (rail.speedMps), items keep rail.spacingM apart, so one rail carries at
// most unitsPerS (2 units/s) by construction. Each segment is a FIFO from head (furthest along) to tail; segments step in
// index order and an item moves at most once per tick (stamp). The head leaves at the end of its branch into the next
// segment (overshoot carried, room permitting), into a sink (paid on arrival, no rate limit beyond the rail), or waits
// (dead end, closed Rail Stop, full next segment). A fork picks its output at entry (alternate / overflow), a join
// alternates its two inputs when both wait. Deterministic: no Math.random, no Date, fixed iteration order, trig from
// math/trig. Hash- and allocation-neutral while the shift owns no rail, Puck Former or Field Gate (pools allocate on
// the first placement; nothing folds into the hash before).

import { RAIL_DEFAULT_MATERIAL_ID } from "@moon-cleanup/shared";
import type {
  EntityId,
  PlotGrid,
  PlotId,
  RailSegmentId,
  SimEventMap,
  SimEventName,
  StructureId,
  Tick,
} from "@moon-cleanup/shared";
import type { GameData } from "@moon-cleanup/game-data";
import type { SimConfig } from "../config/sim-config";
import type { Fnv1a32 } from "../math/quantize";
import { atan2Det, cosTurn, radiansToTurn, sinTurn } from "../math/trig";
import type { SimGround } from "../movement/avatar";
import {
  FIELD_GATE_ITEM_ID,
  FIELD_GATE_STRUCTURE_OFFSET,
  FORMER_STRUCTURE_OFFSET,
  PUCK_FORMER_ITEM_ID,
  LOGISTICS_STRUCTURE_ID_BASE,
  LogisticsTuning,
  RAIL_ITEM_IDS,
  RAIL_ITEM_VIEW_KINDS,
  RAIL_KIND_IDS,
  RAIL_VIEW_PIECES,
  RI_BALE,
  RI_PUCK,
  RI_STACK,
  RK_FEEDER,
  RK_FORK,
  RK_JOIN,
  RK_STOP,
} from "./tuning";
import type { LogisticsEventMap, LogisticsEventName, LogisticsSimEvent } from "./events";
import {
  FormerReadout,
  GateReadout,
  LogisticsSummaryReadout,
  RailItemReadout,
  RailSegmentReadout,
  RailshotReadout,
} from "./readouts";

/** Sink kinds: outpost Receiving Gate, Field Gate, a structure input (W7 machines). */
export const SINK_OUTPOST_GATE = 0;
export const SINK_FIELD_GATE = 1;
export const SINK_STRUCTURE = 2;
/** A reclaimed Field Gate (index kept so later gate indices and save records stay stable; takes nothing). */
export const SINK_REMOVED = 3;
/** Source kinds. */
export const SRC_ROOST = 0;
export const SRC_NEST = 1;
export const SRC_FORMER = 2;
export const SRC_STRUCTURE = 3;

/** Save key prefix (checkpoint META data keys; the key text carries the record stream). */
export const LOGISTICS_SAVE_KEY_PREFIX = "lg:";
/** Record characters per META key (`lg:` + 2-char group, 3 from group 1296, + `:`). */
const SAVE_CHUNK = 58;
/** Most META keys the logistics stream may use: holds every segment and Reclaim record of a full network. */
export const LOGISTICS_MAX_SAVE_KEYS = 1700;
const B36 = "0123456789abcdefghijklmnopqrstuvwxyz";

/** What the room gives logistics (bound closures). */
export interface LogisticsHost {
  readonly grid: PlotGrid;
  readonly ground: SimGround;
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  /**
   * Rail cargo reached sink `sink` (kind SINK_*, id = Gate entity / Field Gate / structure id). Gates sell and return
   * true; a structure input may refuse (false: the item waits at the end of the rail).
   */
  deliver(sink: number, sinkKind: number, sinkId: number, grams: number, itemKind: number, tick: number): boolean;
  walletLm(): number;
  spendLm(lm: number): void;
  /** Roosts owned (each bundles `roost.railAllowanceLm`). */
  roostCount(): number;
}

/** Outpost Receiving Gate given at construction (unit direction, entity id). */
export interface LogisticsGatePoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly entityId: number;
}

// Segment flags.
const F_MIRROR = 1;
const F_OVERFLOW = 2;
const F_STOP_CLOSED = 4;
const F_DEAD = 8;
// Pose block offsets (6 floats: unit position, unit heading).
const P_B0 = 0;
const P_B1 = 6;
const P_O0 = 12;
const P_O1 = 18;
const POSE = 24;
// Log record types.
const LOG_SEG = 0;
const LOG_FEEDER = 1;
const LOG_FORMER = 2;
const LOG_FIELD_GATE = 3;
/** Rail piece reclaimed (M2-W8 Assembly Gun); replayed in creation order so later anchors stay valid. */
const LOG_KILL = 4;
/** Reclaimed Puck Former (`X` record) / Field Gate (`Y` record); the index stays reserved. */
const LOG_KILL_FORMER = 5;
const LOG_KILL_GATE = 6;
/** `fOff` value of a reclaimed Puck Former. */
const FORMER_REMOVED = 2;
/**
 * Storage slots per placement cap for Puck Formers / Field Gates: a reclaimed one keeps its index (save replay), so
 * storage outgrows the cap while the caps (`maxFormers` / `maxFieldGates`) count live ones only.
 */
const RESERVED_SLOT_FACTOR = 4;
const SRC_CAP = 256;
const ROBOT_STRUCTURE_ID_BASE = 0x7ffc0000;

export class RoomLogistics {
  readonly tuning: LogisticsTuning;
  private readonly grid: PlotGrid;
  private readonly R: number;
  private readonly hz: number;
  /** True once the shift placed any logistics (the hash folds logistics in from then on). */
  dirty = false;
  private allocated = false;

  // ---- Segments (lazy) ----
  segCount = 0;
  private sKind!: Uint8Array;
  private sFlags!: Uint8Array;
  private sPiece!: Int16Array;
  private sPlot!: Int32Array;
  private sU!: Int16Array;
  private sV!: Int16Array;
  private sRot!: Uint8Array;
  private sAnchor!: Int32Array;
  private sAnchorB!: Uint8Array;
  private pose!: Float64Array;
  private sTurn!: Float64Array;
  private sH0!: Float64Array;
  private sRise!: Float64Array;
  private sLen!: Int32Array;
  private sNext!: Int32Array;
  private sNextPort!: Uint8Array;
  private sSink!: Int32Array;
  private sPrev!: Int32Array;
  private sSource!: Int32Array;
  private sHead!: Int32Array;
  private sTail!: Int32Array;
  private sCount!: Uint16Array;
  private sToggle!: Uint8Array;
  /** Author slot of a player-placed rail piece (-1 none / feeder); saved as a `W` record after the segment record. */
  private sAuthor!: Int8Array;

  // ---- Items (lazy) ----
  private iSeg!: Int32Array;
  private iPos!: Int32Array;
  private iKind!: Uint8Array;
  /** Index into `matIds` of the material an item carries (0 = RAIL_DEFAULT_MATERIAL_ID, regolith dust). */
  private iMat!: Uint8Array;
  private readonly matIds: string[] = [RAIL_DEFAULT_MATERIAL_ID];
  private iBranch!: Uint8Array;
  private iGrams!: Int32Array;
  private iSpawn!: Int32Array;
  private iNext!: Int32Array;
  private iStamp!: Int32Array;
  private iWait!: Uint8Array;
  private iUsed!: Uint8Array;
  private iFree!: Int32Array;
  private freeTop = 0;
  /** Highest item slot ever used + 1 (read-out iteration bound). */
  itemSlots = 0;
  itemsInFlight = 0;

  // ---- Sinks: outpost Gates, then Field Gates / structure inputs in placement order ----
  readonly outpostGateCount: number;
  gateCount: number;
  private readonly gX: Float64Array;
  private readonly gY: Float64Array;
  private readonly gZ: Float64Array;
  private readonly gKind: Uint8Array;
  private readonly gId: Int32Array;
  private readonly gInputs: Uint8Array;
  private readonly gUsed: Uint8Array;
  private readonly gChute: Uint8Array;
  private readonly gRailshot: Int32Array;
  private readonly gDelivered: Float64Array;
  private readonly gUnits: Int32Array;
  private readonly gLoad: Float64Array;
  private readonly gOver: Uint8Array;
  private readonly gPlot: Int32Array;
  private readonly gU: Int16Array;
  private readonly gV: Int16Array;
  private readonly gRot: Uint8Array;
  /** Author slot of a Field Gate (-1 none / outpost / structure sink); saved as a `W` record after its `G` record. */
  private readonly gAuthor: Int8Array;
  /** Field Gate indices ever placed this shift (removed ones keep theirs; ids and save replay). */
  fieldGateCount = 0;
  /** Live (non-reclaimed) Field Gates: the `maxFieldGates` cap counts these. */
  fieldGatesLive = 0;
  private windowTimer = 0;

  // ---- Sources ----
  private srcCount = 0;
  private readonly srcId = new Int32Array(SRC_CAP);
  private readonly srcKind = new Uint8Array(SRC_CAP);
  private readonly srcX = new Float64Array(SRC_CAP);
  private readonly srcY = new Float64Array(SRC_CAP);
  private readonly srcZ = new Float64Array(SRC_CAP);
  private readonly srcSeg = new Int32Array(SRC_CAP).fill(-1);
  private readonly srcFeeder = new Int32Array(SRC_CAP).fill(-1);
  private readonly srcById = new Map<number, number>();

  // ---- Puck Formers ----
  /** Former indices ever placed this shift (removed ones keep theirs; ids and save replay). */
  formerCount = 0;
  /** Live (non-reclaimed) Puck Formers: the `maxFormers` cap counts these. */
  formersLive = 0;
  /** Author slot of a Puck Former (-1 none); saved as a `W` record after its `M` record. */
  private readonly fAuthor: Int8Array;
  private readonly fSrc: Int32Array;
  private readonly fBuf: Int32Array;
  private readonly fTimer: Int32Array;
  private readonly fOff: Uint8Array;
  private readonly fX: Float64Array;
  private readonly fY: Float64Array;
  private readonly fZ: Float64Array;
  private readonly fHx: Float64Array;
  private readonly fHy: Float64Array;
  private readonly fHz: Float64Array;
  private readonly fPlot: Int32Array;
  private readonly fU: Int16Array;
  private readonly fV: Int16Array;
  private readonly fRot: Uint8Array;
  /** Actors pouring into each Former this tick (read-out only). */
  private readonly fPouring: Uint8Array;

  // ---- Shift totals ----
  allowanceSpentLm = 0;
  /** Rail cargo folded on save / dropped feeders, sold at the first Gate on the next step (mass conserved). */
  pendingGrams = 0;
  deliveredGramsSession = 0;
  /** Per-kind rail cargo (puck, stack, bale): items in flight and grams delivered (derived, never hashed or saved). */
  private readonly kindInFlight = new Int32Array(3);
  private readonly kindDeliveredGrams = new Float64Array(3);
  shots = 0;
  shippedGrams = 0;
  shippedLm = 0;
  /** Counters (never thrown): rejected placements, refused pushes, items folded, dropped save records. */
  readonly counters = { placeRejected: 0, pushBlocked: 0, itemsFolded: 0, saveRecordsDropped: 0, restoreRejected: 0 };

  // ---- Creation log (save stream order) ----
  private logCount = 0;
  private logType!: Uint8Array;
  private logIdx!: Int32Array;

  // ---- Railshot sleds (presentation; never hashed) ----
  private readonly slActive: Uint8Array;
  private readonly slPhase: Uint8Array;
  private readonly slTick: Int32Array;
  private readonly slLauncher: Int32Array;
  private readonly slField: Uint8Array;
  private readonly slGrams: Float64Array;
  private readonly slLm: Float64Array;
  private readonly slX: Float64Array;
  private readonly slY: Float64Array;
  private readonly slZ: Float64Array;
  private slNext = 0;
  private slLive = 0;

  // ---- Scratch ----
  private readonly pa = new Float64Array(6);
  private readonly pb = new Float64Array(6);
  private readonly dir = { x: 0, y: 1, z: 0 };
  private readonly local = { u: 0, v: 0 };
  private readonly listeners: ((e: LogisticsSimEvent) => void)[] = [];
  private handoffCursor = 0;
  /** Placement read-back of the last `quantizePose` (plot, cm, rot step). */
  readonly qPose = { plot: 0, u: 0, v: 0, rot: 0 };
  /**
   * Footprint test of new placements (the room's base shell, `SimShell.blocksBuild` operands): true refuses the piece and
   * sets `lastBlocked`. Null: no test. Never applied while a save replays (older saves keep what they built).
   */
  placeBlocked: ((io: Float64Array) => boolean) | null = null;
  /** The last placement was refused by `placeBlocked`. */
  lastBlocked = false;
  private readonly fp = new Float64Array(9);
  /** Half width and half depth (m) of the Puck Former and the Field Gate (build-pieces footprints). */
  private readonly formerHalf: readonly [number, number];
  private readonly gateHalf: readonly [number, number];

  constructor(data: GameData, cfg: SimConfig, grid: PlotGrid, gates: readonly LogisticsGatePoint[]) {
    const t = new LogisticsTuning(data, cfg);
    this.tuning = t;
    this.grid = grid;
    const half = (id: string, fallback: number): readonly [number, number] => {
      const f = data["build-pieces"].pieces.find((x) => x.id === id)?.footprint;
      return f === undefined ? [fallback, fallback] : [f.widthM / 2, f.depthM / 2];
    };
    this.formerHalf = half(PUCK_FORMER_ITEM_ID, 1.5);
    this.gateHalf = half(FIELD_GATE_ITEM_ID, 5);
    this.R = cfg.moonRadiusM;
    this.hz = cfg.tickHz;
    const gc = gates.length + t.tech.maxFieldGates * RESERVED_SLOT_FACTOR;
    this.gAuthor = new Int8Array(gc).fill(-1);
    this.gX = new Float64Array(gc);
    this.gY = new Float64Array(gc);
    this.gZ = new Float64Array(gc);
    this.gKind = new Uint8Array(gc);
    this.gId = new Int32Array(gc);
    this.gInputs = new Uint8Array(gc);
    this.gUsed = new Uint8Array(gc);
    this.gChute = new Uint8Array(gc);
    this.gRailshot = new Int32Array(gc);
    this.gDelivered = new Float64Array(gc);
    this.gUnits = new Int32Array(gc);
    this.gLoad = new Float64Array(gc);
    this.gOver = new Uint8Array(gc);
    this.gPlot = new Int32Array(gc);
    this.gU = new Int16Array(gc);
    this.gV = new Int16Array(gc);
    this.gRot = new Uint8Array(gc);
    gates.forEach((g, k) => {
      const l = Math.sqrt(g.x * g.x + g.y * g.y + g.z * g.z) || 1;
      this.gX[k] = g.x / l;
      this.gY[k] = g.y / l;
      this.gZ[k] = g.z / l;
      this.gKind[k] = SINK_OUTPOST_GATE;
      this.gId[k] = g.entityId;
      this.gInputs[k] = t.gateRailInputs;
      this.gChute[k] = t.gateChuteFaces;
    });
    this.outpostGateCount = gates.length;
    this.gateCount = gates.length;
    // Hash packs `formerCount` into 8 bits: storage stays <= 255 slots.
    const fc = Math.min(255, t.tech.maxFormers * RESERVED_SLOT_FACTOR);
    this.fAuthor = new Int8Array(fc).fill(-1);
    this.fSrc = new Int32Array(fc);
    this.fBuf = new Int32Array(fc);
    this.fTimer = new Int32Array(fc);
    this.fOff = new Uint8Array(fc);
    this.fX = new Float64Array(fc);
    this.fY = new Float64Array(fc);
    this.fZ = new Float64Array(fc);
    this.fHx = new Float64Array(fc);
    this.fHy = new Float64Array(fc);
    this.fHz = new Float64Array(fc);
    this.fPlot = new Int32Array(fc);
    this.fU = new Int16Array(fc);
    this.fV = new Int16Array(fc);
    this.fRot = new Uint8Array(fc);
    this.fPouring = new Uint8Array(fc);
    const sc = Math.max(1, t.tech.railshotSleds);
    this.slActive = new Uint8Array(sc);
    this.slPhase = new Uint8Array(sc);
    this.slTick = new Int32Array(sc);
    this.slLauncher = new Int32Array(sc);
    this.slField = new Uint8Array(sc);
    this.slGrams = new Float64Array(sc);
    this.slLm = new Float64Array(sc);
    this.slX = new Float64Array(sc);
    this.slY = new Float64Array(sc);
    this.slZ = new Float64Array(sc);
  }

  /** Anything to step (rails, Formers, cargo waiting to be sold). */
  get active(): boolean {
    return this.segCount > 0 || this.formerCount > 0 || this.pendingGrams > 0;
  }

  onEvent(listener: (e: LogisticsSimEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const k = this.listeners.indexOf(listener);
      if (k >= 0) this.listeners.splice(k, 1);
    };
  }

  private emitLocal<K extends LogisticsEventName>(name: K, payload: LogisticsEventMap[K]): void {
    if (this.listeners.length === 0) return;
    const e = { name, payload } as LogisticsSimEvent;
    for (const l of this.listeners) l(e);
  }

  private ensure(): void {
    if (this.allocated) return;
    this.allocated = true;
    const S = this.tuning.tech.maxSegments;
    const I = this.tuning.tech.maxItems;
    this.sKind = new Uint8Array(S);
    this.sFlags = new Uint8Array(S);
    this.sPiece = new Int16Array(S);
    this.sPlot = new Int32Array(S);
    this.sU = new Int16Array(S);
    this.sV = new Int16Array(S);
    this.sRot = new Uint8Array(S);
    this.sAnchor = new Int32Array(S).fill(-1);
    this.sAnchorB = new Uint8Array(S);
    this.pose = new Float64Array(S * POSE);
    this.sTurn = new Float64Array(S * 2);
    this.sH0 = new Float64Array(S * 2);
    this.sRise = new Float64Array(S);
    this.sLen = new Int32Array(S * 2);
    this.sNext = new Int32Array(S * 2).fill(-1);
    this.sNextPort = new Uint8Array(S * 2);
    this.sSink = new Int32Array(S * 2).fill(-1);
    this.sPrev = new Int32Array(S * 2).fill(-1);
    this.sSource = new Int32Array(S).fill(-1);
    this.sHead = new Int32Array(S).fill(-1);
    this.sTail = new Int32Array(S).fill(-1);
    this.sCount = new Uint16Array(S);
    this.sToggle = new Uint8Array(S);
    this.sAuthor = new Int8Array(S).fill(-1);
    this.iSeg = new Int32Array(I);
    this.iPos = new Int32Array(I);
    this.iKind = new Uint8Array(I);
    this.iMat = new Uint8Array(I);
    this.iBranch = new Uint8Array(I);
    this.iGrams = new Int32Array(I);
    this.iSpawn = new Int32Array(I);
    this.iNext = new Int32Array(I).fill(-1);
    this.iStamp = new Int32Array(I).fill(-1);
    this.iWait = new Uint8Array(I);
    this.iUsed = new Uint8Array(I);
    this.iFree = new Int32Array(I);
    for (let k = 0; k < I; k++) this.iFree[k] = I - 1 - k;
    this.freeTop = I;
    // Twice the pool: every rail piece may also log its Reclaim (M2-W8).
    // Former / Field Gate slots each log their placement and Reclaim.
    const L = 2 * S + 2 * this.fX.length + 2 * (this.gX.length - this.outpostGateCount);
    this.logType = new Uint8Array(L);
    this.logIdx = new Int32Array(L);
  }

  private log(type: number, idx: number): void {
    if (this.logCount < this.logType.length) {
      this.logType[this.logCount] = type;
      this.logIdx[this.logCount++] = idx;
    }
  }

  // ---- Geometry -----------------------------------------------------------------------------------------------------

  /** Pose at distance s along an arc of total length `len` and total turn `turn` (+ right) from (p, h), into out[o..]. */
  private arcPose(
    px: number,
    py: number,
    pz: number,
    hx: number,
    hy: number,
    hz: number,
    turn: number,
    len: number,
    s: number,
    out: Float64Array,
    o: number,
  ): void {
    const R = this.R;
    // right = h x n
    const rx = hy * pz - hz * py;
    const ry = hz * px - hx * pz;
    const rz = hx * py - hy * px;
    let fwd = s;
    let side = 0;
    let th = 0;
    if (len > 0 && (turn > 1e-9 || turn < -1e-9)) {
      th = turn * (s / len);
      const rho = len / Math.abs(turn);
      const a = radiansToTurn(Math.abs(th));
      fwd = rho * sinTurn(a);
      side = (turn > 0 ? 1 : -1) * rho * (1 - cosTurn(a));
    }
    let qx = px + (fwd * hx + side * rx) / R;
    let qy = py + (fwd * hy + side * ry) / R;
    let qz = pz + (fwd * hz + side * rz) / R;
    const ql = Math.sqrt(qx * qx + qy * qy + qz * qz) || 1;
    qx /= ql;
    qy /= ql;
    qz /= ql;
    const ta = radiansToTurn(th);
    const c = cosTurn(ta);
    const si = sinTurn(ta);
    let ex = hx * c + rx * si;
    let ey = hy * c + ry * si;
    let ez = hz * c + rz * si;
    const d = ex * qx + ey * qy + ez * qz;
    ex -= d * qx;
    ey -= d * qy;
    ez -= d * qz;
    const el = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
    out[o] = qx;
    out[o + 1] = qy;
    out[o + 2] = qz;
    out[o + 3] = ex / el;
    out[o + 4] = ey / el;
    out[o + 5] = ez / el;
  }

  /** Pose of plot-local (cm) + rot step (15 deg from plot north toward east) into out[o..]. */
  private plotPose(plot: number, uCm: number, vCm: number, rot: number, out: Float64Array, o: number): void {
    const g = this.grid;
    const d = this.dir;
    g.fromPlotLocal(plot as PlotId, uCm * 10, vCm * 10, d);
    const f = g.frame(plot as PlotId);
    const a = (rot % 24) * (65536 / 24);
    const c = cosTurn(a);
    const s = sinTurn(a);
    let hx = c * f.north.x + s * f.east.x;
    let hy = c * f.north.y + s * f.east.y;
    let hz = c * f.north.z + s * f.east.z;
    const dd = hx * d.x + hy * d.y + hz * d.z;
    hx -= dd * d.x;
    hy -= dd * d.y;
    hz -= dd * d.z;
    const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
    out[o] = d.x;
    out[o + 1] = d.y;
    out[o + 2] = d.z;
    out[o + 3] = hx / hl;
    out[o + 4] = hy / hl;
    out[o + 5] = hz / hl;
  }

  /**
   * Quantises a placement at (x, y, z) (moon-centred or unit) facing (fx, fy, fz) `aheadM` metres forward into
   * `qPose` (plot, cm, rot step), the same inputs a `logistics_place` intent carries (so saves replay it exactly).
   */
  quantizePose(x: number, y: number, z: number, fx: number, fy: number, fz: number, aheadM: number): void {
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    const px = x / l;
    const py = y / l;
    const pz = z / l;
    let hx = fx;
    let hy = fy;
    let hz = fz;
    const dd = hx * px + hy * py + hz * pz;
    hx -= dd * px;
    hy -= dd * py;
    hz -= dd * pz;
    const hl = Math.sqrt(hx * hx + hy * hy + hz * hz);
    if (hl < 1e-9) {
      hx = 0;
      hy = 0;
      hz = 0;
    } else {
      hx /= hl;
      hy /= hl;
      hz /= hl;
    }
    const d = this.dir;
    let qx = px + (hx * aheadM) / this.R;
    let qy = py + (hy * aheadM) / this.R;
    let qz = pz + (hz * aheadM) / this.R;
    const ql = Math.sqrt(qx * qx + qy * qy + qz * qz) || 1;
    qx /= ql;
    qy /= ql;
    qz /= ql;
    d.x = qx;
    d.y = qy;
    d.z = qz;
    const plot = this.grid.plotAt(d);
    const loc = this.grid.toPlotLocal(plot, d, this.local);
    const f = this.grid.frame(plot);
    const n = hx * f.north.x + hy * f.north.y + hz * f.north.z;
    const e = hx * f.east.x + hy * f.east.y + hz * f.east.z;
    const ang = hl < 1e-9 ? 0 : atan2Det(e, n);
    let rot = Math.round(ang / (Math.PI / 12)) % 24;
    if (rot < 0) rot += 24;
    const q = this.qPose;
    q.plot = plot;
    q.u = clamp(Math.round(loc.u / 10), -2047, 2047);
    q.v = clamp(Math.round(loc.v / 10), -2047, 2047);
    q.rot = rot;
  }

  private chordM(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
    const dx = ax - bx;
    const dy = ay - by;
    const dz = az - bz;
    return Math.sqrt(dx * dx + dy * dy + dz * dz) * this.R;
  }

  private live(s: number): boolean {
    return (this.sFlags[s]! & F_DEAD) === 0;
  }

  private outs(s: number): number {
    return this.sKind[s] === RK_FORK ? 2 : 1;
  }

  // ---- Snapping searches (placement only) ---------------------------------------------------------------------------

  /** Nearest free output port within `maxM` of (x, y, z) unit: segment * 2 + branch, or -1. */
  findFreeOut(x: number, y: number, z: number, maxM: number): number {
    if (!this.allocated) return -1;
    let best = -1;
    let bestD = maxM;
    const P = this.pose;
    for (let s = 0; s < this.segCount; s++) {
      if (!this.live(s)) continue;
      for (let b = 0; b < this.outs(s); b++) {
        if (this.sNext[s * 2 + b]! >= 0 || this.sSink[s * 2 + b]! >= 0) continue;
        const o = s * POSE + (b === 0 ? P_O0 : P_O1);
        const d = this.chordM(x, y, z, P[o]!, P[o + 1]!, P[o + 2]!);
        if (d <= bestD) {
          bestD = d;
          best = s * 2 + b;
        }
      }
    }
    return best;
  }

  /** Nearest free input port within `maxM`: segment * 2 + port, or -1 (`exclude` skipped). */
  private findFreeIn(x: number, y: number, z: number, maxM: number, exclude: number): number {
    let best = -1;
    let bestD = maxM;
    const P = this.pose;
    for (let s = 0; s < this.segCount; s++) {
      if (s === exclude || !this.live(s)) continue;
      const ports = this.sKind[s] === RK_JOIN ? 2 : 1;
      for (let p = 0; p < ports; p++) {
        if (this.sPrev[s * 2 + p]! >= 0 || (p === 0 && this.sSource[s]! >= 0)) continue;
        const o = s * POSE + (p === 0 ? P_B0 : P_B1);
        const d = this.chordM(x, y, z, P[o]!, P[o + 1]!, P[o + 2]!);
        if (d <= bestD) {
          bestD = d;
          best = s * 2 + p;
        }
      }
    }
    return best;
  }

  /** Nearest sink with a free rail input within `maxM`, or -1. */
  /** True when a built Field Gate (a Services piece) is within `reachM` of unit direction (x, y, z). */
  nearFieldGate(x: number, y: number, z: number, reachM: number): boolean {
    if (!this.allocated) return false;
    for (let g = this.outpostGateCount; g < this.gateCount; g++) {
      if (this.gKind[g] === SINK_FIELD_GATE && this.chordM(x, y, z, this.gX[g]!, this.gY[g]!, this.gZ[g]!) <= reachM)
        return true;
    }
    return false;
  }

  private findSinkInput(x: number, y: number, z: number, maxM: number): number {
    let best = -1;
    let bestD = maxM;
    for (let g = 0; g < this.gateCount; g++) {
      if (this.gUsed[g]! >= this.gInputs[g]!) continue;
      const d = this.chordM(x, y, z, this.gX[g]!, this.gY[g]!, this.gZ[g]!);
      if (d <= bestD) {
        bestD = d;
        best = g;
      }
    }
    return best;
  }

  private findSource(x: number, y: number, z: number, maxM: number): number {
    let best = -1;
    let bestD = maxM;
    for (let k = 0; k < this.srcCount; k++) {
      if (this.srcSeg[k]! >= 0) continue;
      const d = this.chordM(x, y, z, this.srcX[k]!, this.srcY[k]!, this.srcZ[k]!);
      if (d <= bestD) {
        bestD = d;
        best = k;
      }
    }
    return best;
  }

  // ---- Placement ------------------------------------------------------------------------------------------------------

  /**
   * Places rail piece `code` (tuning.pieces index). Anchored (`anchor` = segment * 2 + branch of a free output) the
   * piece continues that output exactly; otherwise it stands at plot-local (cm) + rot and its input snaps onto a free
   * output within `snapRadiusM` (else onto a source output point within `sourceSnapM`). Outputs then snap onto free
   * inputs within `snapRadiusM`, else onto a Gate / structure input within `gateInputReachM`. Returns the segment index
   * or -1 (pool full / bad input). Pricing is the room's.
   */
  placeRail(
    code: number,
    mirror: boolean,
    plot: number,
    uCm: number,
    vCm: number,
    rot: number,
    anchor: number,
    tick: number,
    actor: number | null,
  ): number {
    const piece = this.tuning.pieces[code];
    this.lastBlocked = false;
    if (piece === undefined) return -1;
    this.ensure();
    const s = this.segCount;
    if (s >= this.tuning.tech.maxSegments) return -1;
    if (anchor < 0 && (plot < 0 || plot >= this.grid.count)) return -1;
    if (anchor >= 0) {
      const as = anchor >> 1;
      if (as >= this.segCount || !this.live(as) || this.sNext[anchor]! >= 0 || this.sSink[anchor]! >= 0) return -1;
    }
    this.resetSeg(s);
    const P = this.pose;
    const base = s * POSE;
    let h0 = 0;
    let anchored = anchor;
    if (anchored < 0) {
      this.plotPose(plot, uCm, vCm, rot, P, base + P_B0);
      const out = this.findFreeOut(P[base]!, P[base + 1]!, P[base + 2]!, this.tuning.tech.snapRadiusM);
      if (out >= 0) anchored = out;
    }
    if (anchored >= 0) {
      const as = anchored >> 1;
      const ab = anchored & 1;
      const src = as * POSE + (ab === 0 ? P_O0 : P_O1);
      for (let k = 0; k < 6; k++) P[base + P_B0 + k] = P[src + k]!;
      h0 = this.sH0[as * 2]! + this.sRise[as]!;
    }
    this.sKind[s] = piece.kind;
    this.sPiece[s] = code;
    this.sFlags[s] = mirror ? F_MIRROR : 0;
    this.sPlot[s] = plot;
    this.sU[s] = uCm;
    this.sV[s] = vCm;
    this.sRot[s] = rot;
    this.sAnchor[s] = anchor;
    this.sAnchorB[s] = anchor >= 0 ? anchor & 1 : 0;
    const sign = mirror ? -1 : 1;
    const L = piece.lengthM;
    const turn0 = piece.turnRad * sign;
    this.sTurn[s * 2] = turn0;
    this.sLen[s * 2] = Math.max(1, Math.round(L * 1000));
    this.sH0[s * 2] = h0;
    this.sRise[s] = piece.riseM;
    const b0 = base + P_B0;
    this.arcPose(P[b0]!, P[b0 + 1]!, P[b0 + 2]!, P[b0 + 3]!, P[b0 + 4]!, P[b0 + 5]!, turn0, L, L, P, base + P_O0);
    if (piece.kind === RK_FORK) {
      for (let k = 0; k < 6; k++) P[base + P_B1 + k] = P[b0 + k]!;
      const t1 = piece.branchRad * sign;
      this.sTurn[s * 2 + 1] = t1;
      this.sLen[s * 2 + 1] = this.sLen[s * 2]!;
      this.sH0[s * 2 + 1] = h0;
      this.arcPose(P[b0]!, P[b0 + 1]!, P[b0 + 2]!, P[b0 + 3]!, P[b0 + 4]!, P[b0 + 5]!, t1, L, L, P, base + P_O1);
    } else if (piece.kind === RK_JOIN) {
      // Second input: walk the branch backwards from the output, then face forward.
      const o0 = base + P_O0;
      const tmp = this.pa;
      this.arcPose(
        P[o0]!,
        P[o0 + 1]!,
        P[o0 + 2]!,
        -P[o0 + 3]!,
        -P[o0 + 4]!,
        -P[o0 + 5]!,
        -piece.branchRad * sign,
        L,
        L,
        tmp,
        0,
      );
      P[base + P_B1] = tmp[0]!;
      P[base + P_B1 + 1] = tmp[1]!;
      P[base + P_B1 + 2] = tmp[2]!;
      P[base + P_B1 + 3] = -tmp[3]!;
      P[base + P_B1 + 4] = -tmp[4]!;
      P[base + P_B1 + 5] = -tmp[5]!;
      this.sTurn[s * 2 + 1] = piece.branchRad * sign;
      this.sLen[s * 2 + 1] = this.sLen[s * 2]!;
      this.sH0[s * 2 + 1] = h0;
    }
    if (this.placeBlocked !== null) {
      // Chords of the arcs, widened by a curve's bulge; the underside is the lower end of a ramp.
      const halfW = 0.3 + (Math.abs(turn0) + Math.abs(piece.branchRad)) * L * 0.125;
      const under = piece.riseM < 0 ? h0 + piece.riseM : h0;
      const o1 = piece.kind === RK_FORK ? P_O1 : P_O0;
      const b1 = piece.kind === RK_JOIN ? P_B1 : P_B0;
      if (
        this.spanBlocked(P, base + P_B0, base + P_O0, halfW, under) ||
        (piece.kind === RK_FORK || piece.kind === RK_JOIN
          ? this.spanBlocked(P, base + b1, base + o1, halfW, under)
          : false)
      ) {
        this.lastBlocked = true;
        return -1;
      }
    }
    this.segCount = s + 1;
    this.dirty = true;
    // Input links.
    let snappedIn = false;
    if (anchored >= 0) {
      this.sNext[anchored] = s;
      this.sNextPort[anchored] = 0;
      this.sPrev[s * 2] = anchored >> 1;
      snappedIn = true;
    } else {
      const k = this.findSource(P[b0]!, P[b0 + 1]!, P[b0 + 2]!, this.tuning.tech.sourceSnapM);
      if (k >= 0) {
        this.srcSeg[k] = s;
        this.sSource[s] = k;
        snappedIn = true;
      }
    }
    if (piece.kind === RK_JOIN) {
      const b1 = base + P_B1;
      const out = this.findFreeOut(P[b1]!, P[b1 + 1]!, P[b1 + 2]!, this.tuning.tech.snapRadiusM);
      if (out >= 0 && out >> 1 !== s) {
        this.sNext[out] = s;
        this.sNextPort[out] = 1;
        this.sPrev[s * 2 + 1] = out >> 1;
      }
    }
    const snappedOut = this.snapOutputs(s);
    this.sAuthor[s] = actor !== null && actor >= 0 && actor < 32 ? actor : -1;
    this.log(LOG_SEG, s);
    this.emitLocal("logistics.placed", {
      tick,
      structureId: LOGISTICS_STRUCTURE_ID_BASE + s,
      pieceId: piece.id,
      segmentId: s,
      snappedIn,
      snappedOut,
      priceLm: piece.priceLm,
      allowanceLm: 0,
      actorSlot: actor,
    });
    return s;
  }

  /** The straight span between the pose points at `a` and `b` of `P` (unit directions) is refused by `placeBlocked`. */
  private spanBlocked(P: Float64Array, a: number, b: number, halfW: number, under: number): boolean {
    const io = this.fp;
    let x = P[a]! + P[b]!;
    let y = P[a + 1]! + P[b + 1]!;
    let z = P[a + 2]! + P[b + 2]!;
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    x /= l;
    y /= l;
    z /= l;
    const dx = P[b]! - P[a]!;
    const dy = P[b + 1]! - P[a + 1]!;
    const dz = P[b + 2]! - P[a + 2]!;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    io[0] = x;
    io[1] = y;
    io[2] = z;
    // A zero-length span faces along the input's heading.
    io[3] = len > 1e-12 ? dx : P[a + 3]!;
    io[4] = len > 1e-12 ? dy : P[a + 4]!;
    io[5] = len > 1e-12 ? dz : P[a + 5]!;
    io[6] = halfW;
    io[7] = (len * this.R) / 2 + 0.1;
    io[8] = under > 0 ? under : 0;
    return this.placeBlocked!(io);
  }

  /** A footprint (half width, half depth) at the pose `p[0..5]` is refused by `placeBlocked`. */
  private poseBlocked(p: Float64Array, half: readonly [number, number]): boolean {
    if (this.placeBlocked === null) return false;
    const io = this.fp;
    for (let k = 0; k < 6; k++) io[k] = p[k]!;
    io[6] = half[0];
    io[7] = half[1];
    io[8] = 0;
    return this.placeBlocked(io);
  }

  private resetSeg(s: number): void {
    this.sNext[s * 2] = -1;
    this.sNext[s * 2 + 1] = -1;
    this.sSink[s * 2] = -1;
    this.sSink[s * 2 + 1] = -1;
    this.sPrev[s * 2] = -1;
    this.sPrev[s * 2 + 1] = -1;
    this.sSource[s] = -1;
    this.sHead[s] = -1;
    this.sTail[s] = -1;
    this.sCount[s] = 0;
    this.sToggle[s] = 0;
    this.sAuthor[s] = -1;
    this.sTurn[s * 2 + 1] = 0;
    this.sLen[s * 2 + 1] = 0;
    this.sH0[s * 2 + 1] = 0;
  }

  /** Snaps each free output of `s` onto a free input or a sink input. Returns the outputs connected. */
  private snapOutputs(s: number): number {
    const P = this.pose;
    let n = 0;
    for (let b = 0; b < this.outs(s); b++) {
      const slot = s * 2 + b;
      if (this.sNext[slot]! >= 0 || this.sSink[slot]! >= 0) continue;
      const o = s * POSE + (b === 0 ? P_O0 : P_O1);
      const inp = this.findFreeIn(P[o]!, P[o + 1]!, P[o + 2]!, this.tuning.tech.snapRadiusM, s);
      if (inp >= 0) {
        this.sNext[slot] = inp >> 1;
        this.sNextPort[slot] = inp & 1;
        this.sPrev[inp] = s;
        n++;
        continue;
      }
      const g = this.findSinkInput(P[o]!, P[o + 1]!, P[o + 2]!, this.tuning.tech.gateInputReachM);
      if (g >= 0) {
        this.sSink[slot] = g;
        this.gUsed[g] = this.gUsed[g]! + 1;
        n++;
      }
    }
    return n;
  }

  /** Puck Former at plot-local (cm) + rot. Returns its index or -1. */
  placeFormer(plot: number, uCm: number, vCm: number, rot: number, tick: number, actor: number | null): number {
    const k = this.formerCount;
    this.lastBlocked = false;
    if (this.formersLive >= this.tuning.tech.maxFormers || k >= this.fX.length || plot < 0 || plot >= this.grid.count)
      return -1;
    if (this.srcCount >= SRC_CAP) return -1;
    const p = this.pa;
    this.plotPose(plot, uCm, vCm, rot, p, 0);
    if (this.poseBlocked(p, this.formerHalf)) {
      this.lastBlocked = true;
      return -1;
    }
    this.ensure();
    this.fX[k] = p[0]!;
    this.fY[k] = p[1]!;
    this.fZ[k] = p[2]!;
    this.fHx[k] = p[3]!;
    this.fHy[k] = p[4]!;
    this.fHz[k] = p[5]!;
    this.fPlot[k] = plot;
    this.fU[k] = uCm;
    this.fV[k] = vCm;
    this.fRot[k] = rot;
    this.fBuf[k] = 0;
    this.fTimer[k] = 0;
    this.fOff[k] = 0;
    this.fAuthor[k] = actor !== null && actor >= 0 ? actor : -1;
    this.formerCount = k + 1;
    this.formersLive++;
    this.dirty = true;
    const o = this.pb;
    this.arcPose(p[0]!, p[1]!, p[2]!, p[3]!, p[4]!, p[5]!, 0, 1, this.tuning.tech.formerOutputM, o, 0);
    const sid = LOGISTICS_STRUCTURE_ID_BASE + FORMER_STRUCTURE_OFFSET + k;
    this.fSrc[k] = this.registerSource(sid, SRC_FORMER, o[0]!, o[1]!, o[2]!);
    this.log(LOG_FORMER, k);
    this.emitLocal("logistics.placed", {
      tick,
      structureId: sid,
      pieceId: "piece.puck_former",
      segmentId: -1,
      snappedIn: false,
      snappedOut: this.srcSeg[this.fSrc[k]!]! >= 0 ? 1 : 0,
      priceLm: this.tuning.formerPriceLm,
      allowanceLm: 0,
      actorSlot: actor,
    });
    return k;
  }

  /** Field Gate at plot-local (cm) + rot: a sink with its rail inputs (free rail outputs nearby connect). */
  placeFieldGate(plot: number, uCm: number, vCm: number, rot: number, tick: number, actor: number | null): number {
    const f = this.fieldGateCount;
    this.lastBlocked = false;
    if (
      this.fieldGatesLive >= this.tuning.tech.maxFieldGates ||
      this.gateCount >= this.gX.length ||
      plot < 0 ||
      plot >= this.grid.count
    )
      return -1;
    const p = this.pa;
    this.plotPose(plot, uCm, vCm, rot, p, 0);
    if (this.poseBlocked(p, this.gateHalf)) {
      this.lastBlocked = true;
      return -1;
    }
    this.ensure();
    const g = this.gateCount++;
    this.fieldGateCount = f + 1;
    this.fieldGatesLive++;
    this.gAuthor[g] = actor !== null && actor >= 0 ? actor : -1;
    this.gX[g] = p[0]!;
    this.gY[g] = p[1]!;
    this.gZ[g] = p[2]!;
    this.gKind[g] = SINK_FIELD_GATE;
    this.gId[g] = LOGISTICS_STRUCTURE_ID_BASE + FIELD_GATE_STRUCTURE_OFFSET + f;
    this.gInputs[g] = this.tuning.fieldGateRailInputs;
    this.gChute[g] = this.tuning.fieldGateChuteFaces;
    this.gUsed[g] = 0;
    this.gRailshot[g] = 0;
    this.gPlot[g] = plot;
    this.gU[g] = uCm;
    this.gV[g] = vCm;
    this.gRot[g] = rot;
    this.dirty = true;
    this.connectSinkInputs(g);
    this.log(LOG_FIELD_GATE, g);
    this.emitLocal("logistics.placed", {
      tick,
      structureId: this.gId[g]!,
      pieceId: "piece.field_gate",
      segmentId: -1,
      snappedIn: this.gUsed[g]! > 0,
      snappedOut: 0,
      priceLm: this.tuning.fieldGatePriceLm,
      allowanceLm: 0,
      actorSlot: actor,
    });
    return g;
  }

  private connectSinkInputs(g: number): void {
    if (!this.allocated) return;
    while (this.gUsed[g]! < this.gInputs[g]!) {
      const out = this.findFreeOut(this.gX[g]!, this.gY[g]!, this.gZ[g]!, this.tuning.tech.gateInputReachM);
      if (out < 0) break;
      this.sSink[out] = g;
      this.gUsed[g] = this.gUsed[g]! + 1;
    }
  }

  /**
   * W7 hook: a structure input (machine hopper) at unit direction (ux, uy, uz) with `inputs` rail inputs. Rail outputs
   * within `gateInputReachM` feed it; `host.deliver(..., SINK_STRUCTURE, structureId, ...)` gets the items and may
   * refuse. Returns the sink index (or the existing one for the same structure id), -1 when full. Not saved: register
   * again on restore before `restoreKeys` (placement order).
   */
  registerSink(structureId: number, ux: number, uy: number, uz: number, inputs: number): number {
    for (let g = this.outpostGateCount; g < this.gateCount; g++) {
      if (this.gKind[g] === SINK_STRUCTURE && this.gId[g] === structureId) return g;
    }
    if (this.gateCount >= this.gX.length) return -1;
    const g = this.gateCount++;
    const l = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    this.gX[g] = ux / l;
    this.gY[g] = uy / l;
    this.gZ[g] = uz / l;
    this.gKind[g] = SINK_STRUCTURE;
    this.gId[g] = structureId;
    this.gAuthor[g] = -1;
    this.gInputs[g] = Math.max(1, Math.min(255, inputs | 0));
    this.gUsed[g] = 0;
    this.connectSinkInputs(g);
    return g;
  }

  /**
   * Registers (or moves) an output point: Roost / Nest (SRC_ROOST / SRC_NEST, structure ids of robots), Puck Former,
   * or a W7 machine (SRC_STRUCTURE). A free rail input within `sourceSnapM` takes the output now; later pieces placed
   * there take it too. Returns the source index (-1 when the table is full).
   */
  registerSource(structureId: number, kind: number, ux: number, uy: number, uz: number): number {
    let k = this.srcById.get(structureId);
    if (k === undefined) {
      if (this.srcCount >= SRC_CAP) return -1;
      k = this.srcCount++;
      this.srcById.set(structureId, k);
      this.srcId[k] = structureId;
      this.srcKind[k] = kind;
      this.srcSeg[k] = -1;
      this.srcFeeder[k] = -1;
    }
    const l = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    this.srcX[k] = ux / l;
    this.srcY[k] = uy / l;
    this.srcZ[k] = uz / l;
    if (this.srcSeg[k]! < 0 && this.allocated) {
      const inp = this.findFreeIn(this.srcX[k]!, this.srcY[k]!, this.srcZ[k]!, this.tuning.tech.sourceSnapM, -1);
      if (inp >= 0 && (inp & 1) === 0) {
        this.srcSeg[k] = inp >> 1;
        this.sSource[inp >> 1] = k;
      }
    }
    return k;
  }

  // ---- Roost / Nest homes, rail allowance, feeders --------------------------------------------------------------------

  /** Unspent Roost rail allowance (Lumens). */
  allowanceCredit(host: LogisticsHost): number {
    return Math.max(0, host.roostCount() * this.tuning.railAllowanceLm - this.allowanceSpentLm);
  }

  /** Pays `cost` (allowance first, then wallet). Returns the allowance part, or -1 when unaffordable. */
  pay(cost: number, host: LogisticsHost): number {
    const a = Math.min(this.allowanceCredit(host), cost);
    const w = cost - a;
    if (host.walletLm() < w) return -1;
    if (w > 0) host.spendLm(w);
    this.allowanceSpentLm += a;
    if (a > 0) this.dirty = true;
    return a;
  }

  /**
   * A Roost / Nest was placed (cause 0), landed after a Re-site (1) or restored (2). Placement: a free rail input at the
   * home takes its output; a new Roost with rails present but none at its feet gets a feeder to the nearest free input
   * / Gate input within feederMaxM, paid from its rail allowance (then the wallet). Re-site: an existing feeder (or a
   * direct link) is extended to the new spot at 2 LM/m of extra length; unaffordable or out of reach drops it.
   */
  homePlaced(
    structureId: number,
    kind: number,
    ux: number,
    uy: number,
    uz: number,
    cause: number,
    tick: number,
    host: LogisticsHost,
    rateLmPerM = 0,
  ): void {
    const rate = rateLmPerM > 0 ? rateLmPerM : this.tuning.railLmPerM;
    const existed = this.srcById.has(structureId);
    const k0 = existed ? this.srcById.get(structureId)! : -1;
    const hadDirect = k0 >= 0 && this.srcSeg[k0]! >= 0 && this.srcFeeder[k0]! < 0 ? this.srcSeg[k0]! : -1;
    if (cause === 1 && hadDirect >= 0) {
      // The rail stays where it was: the Roost now needs a feeder back to that input.
      this.sSource[hadDirect] = -1;
      this.srcSeg[k0] = -1;
    }
    const k = this.registerSource(structureId, kind, ux, uy, uz);
    if (k < 0 || cause === 2 || this.segCount === 0) return;
    if (cause === 1) {
      const f = this.srcFeeder[k]!;
      if (f >= 0) this.relayFeeder(k, f, tick, host, rate);
      else if (hadDirect >= 0 && this.srcSeg[k]! < 0)
        this.autoFeeder(k, hadDirect * 2, this.tuning.tech.feederResiteMaxM, true, tick, host, rate);
      return;
    }
    if (kind === SRC_ROOST && this.srcSeg[k]! < 0)
      this.autoFeeder(k, -1, this.tuning.tech.feederMaxM, false, tick, host, rate);
  }

  /**
   * Rail cost (Lumens) of moving Roost `structureId` to unit direction (ux, uy, uz) at `rateLmPerM` (<= 0: rail price):
   * the feeder extension, or a new feeder back to its direct input. 0 when it has no rail; -1 when the move would drop
   * the rail (out of feeder reach). Read-only (Auto-Relocate checks this before it re-sites).
   */
  resiteQuoteLm(structureId: number, ux: number, uy: number, uz: number, rateLmPerM: number): number {
    const k = this.srcById.get(structureId);
    if (k === undefined || this.segCount === 0) return 0;
    const rate = rateLmPerM > 0 ? rateLmPerM : this.tuning.railLmPerM;
    const f = this.srcFeeder[k]!;
    const seg = this.srcSeg[k]!;
    let inp = -1;
    let gate = -1;
    let oldM = 0;
    if (f >= 0) {
      inp = this.sNext[f * 2]! >= 0 ? this.sNext[f * 2]! * 2 + this.sNextPort[f * 2]! : -1;
      gate = this.sSink[f * 2]!;
      oldM = this.sLen[f * 2]! / 1000;
      if (inp < 0 && gate < 0) return 0;
    } else if (seg >= 0) {
      inp = seg * 2;
    } else {
      return 0;
    }
    let newM: number;
    if (gate >= 0) newM = this.chordM(ux, uy, uz, this.gX[gate]!, this.gY[gate]!, this.gZ[gate]!);
    else {
      const o = (inp >> 1) * POSE + ((inp & 1) === 0 ? P_B0 : P_B1);
      newM = this.chordM(ux, uy, uz, this.pose[o]!, this.pose[o + 1]!, this.pose[o + 2]!);
    }
    if (newM > this.tuning.tech.feederResiteMaxM) return -1;
    return Math.max(0, Math.ceil((newM - oldM) * rate));
  }

  /** True when `cost` Lumens can be paid now (Roost rail allowance first, then the wallet). */
  canPay(cost: number, host: LogisticsHost): boolean {
    return cost <= 0 || this.allowanceCredit(host) + host.walletLm() >= cost;
  }

  /** Lays a feeder from source k to input `target` (segment * 2 + port) or, when -1, the nearest free input / Gate. */
  private autoFeeder(
    k: number,
    target: number,
    maxM: number,
    resite: boolean,
    tick: number,
    host: LogisticsHost,
    rateLmPerM: number = this.tuning.railLmPerM,
  ): void {
    const x = this.srcX[k]!;
    const y = this.srcY[k]!;
    const z = this.srcZ[k]!;
    let inp = target;
    let gate = -1;
    if (inp < 0) {
      inp = this.findFreeIn(x, y, z, maxM, -1);
      const g = this.findSinkInput(x, y, z, maxM);
      if (g >= 0) {
        const gd = this.chordM(x, y, z, this.gX[g]!, this.gY[g]!, this.gZ[g]!);
        const o = inp >= 0 ? (inp >> 1) * POSE + ((inp & 1) === 0 ? P_B0 : P_B1) : -1;
        const id = o >= 0 ? this.chordM(x, y, z, this.pose[o]!, this.pose[o + 1]!, this.pose[o + 2]!) : Infinity;
        if (gd < id) {
          gate = g;
          inp = -1;
        }
      }
    }
    if (inp < 0 && gate < 0) return;
    const lenM = this.targetDistM(k, inp, gate);
    if (lenM > maxM) {
      if (resite)
        this.emitLocal("logistics.feeder_dropped", { tick, sourceId: this.srcId[k]!, reason: "out_of_reach" });
      return;
    }
    const cost = Math.ceil(lenM * rateLmPerM);
    const allowance = this.pay(cost, host);
    if (allowance < 0) {
      if (resite) this.emitLocal("logistics.feeder_dropped", { tick, sourceId: this.srcId[k]!, reason: "unpaid" });
      return;
    }
    const s = this.layFeeder(k, inp, gate, -1);
    if (s < 0) return;
    this.log(LOG_FEEDER, s);
    this.emitLocal("logistics.feeder_laid", {
      tick,
      sourceId: this.srcId[k]!,
      segmentId: s,
      lengthM: this.sLen[s * 2]! / 1000,
      costLm: cost,
      allowanceLm: allowance,
      resite,
    });
  }

  private targetDistM(k: number, inp: number, gate: number): number {
    const x = this.srcX[k]!;
    const y = this.srcY[k]!;
    const z = this.srcZ[k]!;
    if (gate >= 0) return this.chordM(x, y, z, this.gX[gate]!, this.gY[gate]!, this.gZ[gate]!);
    const o = (inp >> 1) * POSE + ((inp & 1) === 0 ? P_B0 : P_B1);
    return this.chordM(x, y, z, this.pose[o]!, this.pose[o + 1]!, this.pose[o + 2]!);
  }

  /** Writes feeder geometry from source k to its target into segment `reuse` (or a new one). Returns the segment. */
  private layFeeder(k: number, inp: number, gate: number, reuse: number): number {
    this.ensure();
    let s = reuse;
    if (s < 0) {
      s = this.segCount;
      if (s >= this.tuning.tech.maxSegments) return -1;
      this.resetSeg(s);
      this.segCount = s + 1;
    }
    this.dirty = true;
    const P = this.pose;
    const base = s * POSE;
    const x = this.srcX[k]!;
    const y = this.srcY[k]!;
    const z = this.srcZ[k]!;
    let tx: number;
    let ty: number;
    let tz: number;
    let th = 0;
    if (gate >= 0) {
      tx = this.gX[gate]!;
      ty = this.gY[gate]!;
      tz = this.gZ[gate]!;
    } else {
      const o = (inp >> 1) * POSE + ((inp & 1) === 0 ? P_B0 : P_B1);
      tx = P[o]!;
      ty = P[o + 1]!;
      tz = P[o + 2]!;
      th = this.sH0[inp]!;
    }
    let hx = tx - x;
    let hy = ty - y;
    let hz = tz - z;
    const dd = hx * x + hy * y + hz * z;
    hx -= dd * x;
    hy -= dd * y;
    hz -= dd * z;
    const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
    const lenM = Math.max(0.1, this.chordM(x, y, z, tx, ty, tz));
    P[base] = x;
    P[base + 1] = y;
    P[base + 2] = z;
    P[base + 3] = hx / hl;
    P[base + 4] = hy / hl;
    P[base + 5] = hz / hl;
    this.arcPose(x, y, z, hx / hl, hy / hl, hz / hl, 0, lenM, lenM, P, base + P_O0);
    this.sKind[s] = RK_FEEDER;
    this.sPiece[s] = -1;
    this.sFlags[s] = 0;
    this.sPlot[s] = this.srcId[k]!;
    this.sTurn[s * 2] = 0;
    this.sLen[s * 2] = Math.max(1, Math.round(lenM * 1000));
    this.sH0[s * 2] = 0;
    this.sRise[s] = th;
    // Links: source -> feeder -> target.
    this.sSource[s] = k;
    this.srcSeg[k] = s;
    this.srcFeeder[k] = s;
    if (reuse < 0 || (this.sNext[s * 2]! < 0 && this.sSink[s * 2]! < 0)) {
      if (gate >= 0) {
        this.sSink[s * 2] = gate;
        this.gUsed[gate] = this.gUsed[gate]! + 1;
      } else {
        this.sNext[s * 2] = inp >> 1;
        this.sNextPort[s * 2] = inp & 1;
        this.sPrev[inp] = s;
      }
    }
    // Items already on a reused feeder: re-space from the head, fold what no longer fits.
    if (reuse >= 0) this.respace(s);
    return s;
  }

  private relayFeeder(
    k: number,
    f: number,
    tick: number,
    host: LogisticsHost,
    rateLmPerM: number = this.tuning.railLmPerM,
  ): void {
    const oldM = this.sLen[f * 2]! / 1000;
    const inp = this.sNext[f * 2]! >= 0 ? this.sNext[f * 2]! * 2 + this.sNextPort[f * 2]! : -1;
    const gate = this.sSink[f * 2]!;
    const newM = this.targetDistM(k, inp, gate);
    if (newM > this.tuning.tech.feederResiteMaxM) {
      this.dropFeeder(k, f, "out_of_reach", tick);
      return;
    }
    const cost = Math.max(0, Math.ceil((newM - oldM) * rateLmPerM));
    const allowance = cost > 0 ? this.pay(cost, host) : 0;
    if (allowance < 0) {
      this.dropFeeder(k, f, "unpaid", tick);
      return;
    }
    this.layFeeder(k, inp, gate, f);
    this.emitLocal("logistics.feeder_laid", {
      tick,
      sourceId: this.srcId[k]!,
      segmentId: f,
      lengthM: this.sLen[f * 2]! / 1000,
      costLm: cost,
      allowanceLm: allowance,
      resite: true,
    });
  }

  private dropFeeder(k: number, f: number, reason: "unpaid" | "out_of_reach", tick: number): void {
    const n = this.sNext[f * 2]!;
    if (n >= 0) this.sPrev[n * 2 + this.sNextPort[f * 2]!] = -1;
    const g = this.sSink[f * 2]!;
    if (g >= 0) this.gUsed[g] = this.gUsed[g]! - 1;
    this.sNext[f * 2] = -1;
    this.sSink[f * 2] = -1;
    this.sSource[f] = -1;
    this.srcSeg[k] = -1;
    this.srcFeeder[k] = -1;
    this.sFlags[f] = this.sFlags[f]! | F_DEAD;
    this.foldSegment(f);
    this.emitLocal("logistics.feeder_dropped", { tick, sourceId: this.srcId[k]!, reason });
  }

  private foldSegment(s: number): void {
    let i = this.sHead[s]!;
    while (i >= 0) {
      const nx = this.iNext[i]!;
      this.pendingGrams += this.iGrams[i]!;
      this.counters.itemsFolded++;
      this.freeItem(i);
      i = nx;
    }
    this.sHead[s] = -1;
    this.sTail[s] = -1;
    this.sCount[s] = 0;
  }

  private respace(s: number): void {
    let i = this.sHead[s]!;
    let ahead = Infinity;
    let prev = -1;
    const sp = this.tuning.spacingMm;
    while (i >= 0) {
      const nx = this.iNext[i]!;
      const len = this.sLen[s * 2 + this.iBranch[i]!]!;
      let p = Math.min(this.iPos[i]!, len, ahead - sp);
      if (p < 0) {
        // Fold the rest (mass conserved through the pending ledger).
        let j = i;
        while (j >= 0) {
          const nj = this.iNext[j]!;
          this.pendingGrams += this.iGrams[j]!;
          this.counters.itemsFolded++;
          this.sCount[s] = this.sCount[s]! - 1;
          this.freeItem(j);
          j = nj;
        }
        if (prev >= 0) this.iNext[prev] = -1;
        else this.sHead[s] = -1;
        this.sTail[s] = prev;
        return;
      }
      if (p === ahead) p = ahead - sp;
      this.iPos[i] = p;
      ahead = p;
      prev = i;
      i = nx;
    }
  }

  // ---- Sources pushing onto rails -------------------------------------------------------------------------------------

  /** True when structure `structureId` outputs onto a rail. */
  railed(structureId: number): boolean {
    const k = this.srcById.get(structureId);
    return k !== undefined && this.srcSeg[k]! >= 0;
  }

  /** Index of material `id` for `railOutput(..., mat)`; unseen materials are registered (a handful per game, then reused). */
  materialIndex(id: string): number {
    let k = this.matIds.indexOf(id);
    if (k < 0) {
      if (this.matIds.length >= 255) return 0;
      k = this.matIds.push(id) - 1;
    }
    return k;
  }

  /**
   * Structure `structureId` offers `grams` as one unit of `kind` (RI_*): grams accepted onto its rail (capped at a Puck
   * Stack / Bale), 0 when the rail entry is full, -1 when it has no rail. Allocation-free.
   */
  railOutput(structureId: number, grams: number, kind: number, tick: number, host: LogisticsHost, mat = 0): number {
    const k = this.srcById.get(structureId);
    if (k === undefined) return -1;
    const s = this.srcSeg[k]!;
    if (s < 0) return -1;
    const cap = kind === RI_BALE ? this.tuning.baleGrams : this.tuning.stackMaxGrams;
    const g = Math.min(grams, cap);
    if (g <= 0) return 0;
    const k2 = kind === RI_BALE ? RI_BALE : g <= this.tuning.puckGrams ? RI_PUCK : RI_STACK;
    return this.push(s, k2, g, tick, host, mat) ? g : 0;
  }

  /** Puts a unit at the entry of segment s (room permitting). */
  private push(s: number, kind: number, grams: number, tick: number, host: LogisticsHost, mat = 0): boolean {
    if (this.freeTop === 0) {
      this.counters.pushBlocked++;
      return false;
    }
    const tail = this.sTail[s]!;
    if (tail >= 0 && this.iPos[tail]! < this.tuning.spacingMm) return false;
    const b = this.sKind[s] === RK_FORK ? this.forkBranch(s, true) : 0;
    const i = this.allocItem();
    this.iSeg[i] = s;
    this.iPos[i] = 0;
    this.iKind[i] = kind;
    this.kindInFlight[kind] = this.kindInFlight[kind]! + 1;
    this.iMat[i] = mat;
    this.iBranch[i] = b;
    this.iGrams[i] = grams;
    this.iSpawn[i] = tick;
    this.iStamp[i] = tick;
    this.iWait[i] = 0;
    this.append(s, i);
    host.emit("rail.item_spawned", {
      tick: tick as Tick,
      segmentId: s as RailSegmentId,
      kind: RAIL_ITEM_IDS[kind]!,
      grams,
      materialId: this.matIds[mat]!,
    });
    this.emitLocal("rail.item_spawned", {
      tick,
      segmentId: s,
      kind,
      grams,
      toStructureId: -1,
      materialId: this.matIds[mat]!,
    });
    return true;
  }

  private allocItem(): number {
    const i = this.iFree[--this.freeTop]!;
    this.iUsed[i] = 1;
    if (i + 1 > this.itemSlots) this.itemSlots = i + 1;
    this.itemsInFlight++;
    return i;
  }

  private freeItem(i: number): void {
    const k = this.iKind[i]!;
    this.kindInFlight[k] = this.kindInFlight[k]! - 1;
    this.iUsed[i] = 0;
    this.iNext[i] = -1;
    this.iFree[this.freeTop++] = i;
    this.itemsInFlight--;
  }

  private append(s: number, i: number): void {
    this.iNext[i] = -1;
    const t = this.sTail[s]!;
    if (t >= 0) this.iNext[t] = i;
    else this.sHead[s] = i;
    this.sTail[s] = i;
    this.sCount[s] = this.sCount[s]! + 1;
  }

  private popHead(s: number): void {
    const h = this.sHead[s]!;
    const n = this.iNext[h]!;
    this.sHead[s] = n;
    if (n < 0) this.sTail[s] = -1;
    this.sCount[s] = this.sCount[s]! - 1;
  }

  private outConnected(s: number, b: number): boolean {
    return this.sNext[s * 2 + b]! >= 0 || this.sSink[s * 2 + b]! >= 0;
  }

  private outHasRoom(s: number, b: number): boolean {
    if (this.sSink[s * 2 + b]! >= 0) return true;
    const n = this.sNext[s * 2 + b]!;
    if (n < 0) return false;
    const t = this.sTail[n]!;
    return t < 0 || this.iPos[t]! >= this.tuning.spacingMm;
  }

  private forkBranch(s: number, commit: boolean): number {
    const c0 = this.outConnected(s, 0);
    const c1 = this.outConnected(s, 1);
    if (!c1) return 0;
    if (!c0) return 1;
    if ((this.sFlags[s]! & F_OVERFLOW) !== 0) return this.outHasRoom(s, 0) ? 0 : 1;
    const b = this.sToggle[s]!;
    if (commit) this.sToggle[s] = b ^ 1;
    return b;
  }

  // ---- Puck Formers ---------------------------------------------------------------------------------------------------

  /** Puck Former within `reachM` of (x, y, z) (moon-centred or unit) that is on and has buffer room, or -1. */
  formerNear(x: number, y: number, z: number, reachM: number): number {
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    let best = -1;
    let bestD = reachM;
    for (let k = 0; k < this.formerCount; k++) {
      if (this.fOff[k] !== 0 || this.fBuf[k]! >= this.tuning.formerBufferGrams) continue;
      const d = this.chordM(x / l, y / l, z / l, this.fX[k]!, this.fY[k]!, this.fZ[k]!);
      if (d <= bestD) {
        bestD = d;
        best = k;
      }
    }
    return best;
  }

  /** Room left in Former k's buffer, grams. */
  formerRoom(k: number): number {
    return k >= 0 && k < this.formerCount ? Math.max(0, this.tuning.formerBufferGrams - this.fBuf[k]!) : 0;
  }

  /** Adds poured grams to Former k (caller caps at `formerRoom`). */
  formerAdd(k: number, grams: number): void {
    this.fBuf[k] = this.fBuf[k]! + grams;
    this.fPouring[k] = 1;
  }

  /** Former pour start / end event (the room runs the pour). */
  formerPourEvent(actor: number, k: number, grams: number, started: boolean, tick: number): void {
    this.emitLocal("logistics.former_pour", {
      tick,
      actorSlot: actor,
      structureId: this.formerStructureId(k),
      grams,
      started,
    });
  }

  formerStructureId(k: number): number {
    return LOGISTICS_STRUCTURE_ID_BASE + FORMER_STRUCTURE_OFFSET + k;
  }

  private stepFormers(tick: number, host: LogisticsHost): void {
    const t = this.tuning;
    for (let k = 0; k < this.formerCount; k++) {
      const buf = this.fBuf[k]!;
      if (buf <= 0 || this.fOff[k] !== 0) {
        this.fTimer[k] = 0;
        continue;
      }
      if (this.fTimer[k]! < t.stackReleaseTicks) this.fTimer[k] = this.fTimer[k]! + 1;
      if (buf < t.stackMaxGrams && this.fTimer[k]! < t.stackReleaseTicks) continue;
      const s = this.srcSeg[this.fSrc[k]!]!;
      if (s < 0) continue;
      const g = Math.min(buf, t.stackMaxGrams);
      const kind = g <= t.puckGrams ? RI_PUCK : RI_STACK;
      if (!this.push(s, kind, g, tick, host)) continue;
      this.fBuf[k] = buf - g;
      this.fTimer[k] = 0;
      this.emitLocal("logistics.former_stack", { tick, structureId: this.formerStructureId(k), grams: g, kind });
    }
  }

  // ---- Reclaim (M2-W8 Assembly Gun) -----------------------------------------------------------------------------------

  /**
   * Reclaims a player-placed rail piece: unlinks it from its neighbours, source and sink, folds its riding items into
   * the pending grams (mass conserved, sold at the first Gate) and marks it dead (the segment index stays reserved).
   * The price goes back to the Roost rail allowance first (it may have paid it), then to the wallet: returns the wallet
   * part, or -1 for an unknown / non-rail structure.
   */
  removeRail(structureId: number, tick: number): number {
    const s = structureId - LOGISTICS_STRUCTURE_ID_BASE;
    if (!this.allocated || s < 0 || s >= this.segCount || !this.live(s)) return -1;
    if (this.sKind[s] === RK_FEEDER || this.sPiece[s]! < 0) return -1;
    const piece = this.tuning.pieces[this.sPiece[s]!];
    if (piece === undefined) return -1;
    for (let p = 0; p < 2; p++) {
      const ps = this.sPrev[s * 2 + p]!;
      if (ps < 0) continue;
      for (let b = 0; b < 2; b++) {
        if (this.sNext[ps * 2 + b] === s && this.sNextPort[ps * 2 + b] === p) this.sNext[ps * 2 + b] = -1;
      }
      this.sPrev[s * 2 + p] = -1;
    }
    const src = this.sSource[s]!;
    if (src >= 0) {
      this.srcSeg[src] = -1;
      this.sSource[s] = -1;
    }
    for (let b = 0; b < 2; b++) {
      const n = this.sNext[s * 2 + b]!;
      if (n >= 0) this.sPrev[n * 2 + this.sNextPort[s * 2 + b]!] = -1;
      this.sNext[s * 2 + b] = -1;
      const g = this.sSink[s * 2 + b]!;
      if (g >= 0) this.gUsed[g] = this.gUsed[g]! - 1;
      this.sSink[s * 2 + b] = -1;
    }
    this.sFlags[s] = this.sFlags[s]! | F_DEAD;
    this.foldSegment(s);
    this.log(LOG_KILL, s);
    this.dirty = true;
    void tick;
    const toAllowance = Math.min(this.allowanceSpentLm, piece.priceLm);
    this.allowanceSpentLm -= toAllowance;
    return piece.priceLm - toAllowance;
  }

  /** Puck Former index of `structureId` (live), or -1. */
  private formerOf(structureId: number): number {
    const off = structureId - LOGISTICS_STRUCTURE_ID_BASE - FORMER_STRUCTURE_OFFSET;
    if (off < 0 || off >= this.formerCount || structureId - LOGISTICS_STRUCTURE_ID_BASE >= FIELD_GATE_STRUCTURE_OFFSET)
      return -1;
    return this.fOff[off] === FORMER_REMOVED ? -1 : off;
  }

  /** Gate index of Field Gate `structureId` (live), or -1. */
  private fieldGateOf(structureId: number): number {
    if (structureId - LOGISTICS_STRUCTURE_ID_BASE < FIELD_GATE_STRUCTURE_OFFSET) return -1;
    for (let g = this.outpostGateCount; g < this.gateCount; g++) {
      if (this.gKind[g] === SINK_FIELD_GATE && this.gId[g] === structureId) return g;
    }
    return -1;
  }

  /** True for a live player-placed Puck Former or Field Gate (Reclaim target). */
  isFormerOrFieldGate(structureId: number): boolean {
    return this.formerOf(structureId) >= 0 || this.fieldGateOf(structureId) >= 0;
  }

  /** Piece id of a live Puck Former / Field Gate structure, or "". */
  formerOrGatePieceId(structureId: number): string {
    return this.formerOf(structureId) >= 0
      ? "piece.puck_former"
      : this.fieldGateOf(structureId) >= 0
        ? "piece.field_gate"
        : "";
  }

  /**
   * Reclaims a Puck Former or Field Gate: unlinks its rail (Former output / Gate inputs and feeders), folds its buffered
   * grams (Former buffer, Gate mini-Railshot charge) into the pending grams (mass conserved, sold at the next Gate) and
   * marks it removed (the index stays reserved for save replay). Returns the refund (wallet-paid list price), or -1.
   */
  removeFormerOrGate(structureId: number, tick: number): number {
    void tick;
    const k = this.formerOf(structureId);
    if (k >= 0) {
      const src = this.fSrc[k]!;
      if (src >= 0) {
        const seg = this.srcSeg[src]!;
        if (seg >= 0 && this.sSource[seg] === src) this.sSource[seg] = -1;
        this.srcSeg[src] = -1;
        // Park the dead source at the moon centre so no later rail snaps onto it.
        this.srcX[src] = 0;
        this.srcY[src] = 0;
        this.srcZ[src] = 0;
      }
      this.pendingGrams += this.fBuf[k]!;
      this.fBuf[k] = 0;
      this.fTimer[k] = 0;
      this.fPouring[k] = 0;
      this.fOff[k] = FORMER_REMOVED;
      this.formersLive = Math.max(0, this.formersLive - 1);
      this.log(LOG_KILL_FORMER, k);
      this.dirty = true;
      return Math.max(0, this.tuning.formerPriceLm);
    }
    const g = this.fieldGateOf(structureId);
    if (g < 0) return -1;
    if (this.allocated) {
      for (let s = 0; s < this.segCount; s++) {
        for (let b = 0; b < 2; b++) if (this.sSink[s * 2 + b] === g) this.sSink[s * 2 + b] = -1;
      }
    }
    this.pendingGrams += this.gRailshot[g]!;
    this.gRailshot[g] = 0;
    this.gUsed[g] = 0;
    this.gInputs[g] = 0;
    this.gChute[g] = 0;
    this.gX[g] = 0;
    this.gY[g] = 0;
    this.gZ[g] = 0;
    this.gKind[g] = SINK_REMOVED;
    this.fieldGatesLive = Math.max(0, this.fieldGatesLive - 1);
    this.log(LOG_KILL_GATE, g);
    this.dirty = true;
    return Math.max(0, this.tuning.fieldGatePriceLm);
  }

  /** Author slot of a live rail piece (-1 none / unknown structure). */
  railAuthor(structureId: number): number {
    return this.isRail(structureId) ? this.sAuthor[structureId - LOGISTICS_STRUCTURE_ID_BASE]! : -1;
  }

  /** Author slot of a live rail piece, Puck Former or Field Gate (-1 none / unknown / placed before author tags). */
  structureAuthor(structureId: number): number {
    if (this.isRail(structureId)) return this.sAuthor[structureId - LOGISTICS_STRUCTURE_ID_BASE]!;
    const k = this.formerOf(structureId);
    if (k >= 0) return this.fAuthor[k]!;
    const g = this.fieldGateOf(structureId);
    return g >= 0 ? this.gAuthor[g]! : -1;
  }

  /** True for a live player-placed rail piece (Reclaim target). */
  isRail(structureId: number): boolean {
    const s = structureId - LOGISTICS_STRUCTURE_ID_BASE;
    return (
      this.allocated &&
      s >= 0 &&
      s < this.segCount &&
      this.live(s) &&
      this.sKind[s] !== RK_FEEDER &&
      this.sPiece[s]! >= 0
    );
  }

  // ---- Settings -------------------------------------------------------------------------------------------------------

  /** Fork mode / Stop open / Former on. Returns false for an unknown structure. */
  setStructure(structureId: number, forkOutput: number | undefined, enabled: boolean | undefined): boolean {
    const off = structureId - LOGISTICS_STRUCTURE_ID_BASE;
    if (off >= FORMER_STRUCTURE_OFFSET && off < FIELD_GATE_STRUCTURE_OFFSET) {
      const k = off - FORMER_STRUCTURE_OFFSET;
      if (k >= this.formerCount || this.fOff[k] === FORMER_REMOVED) return false;
      if (enabled !== undefined) this.fOff[k] = enabled ? 0 : 1;
      return true;
    }
    if (off < 0 || off >= this.segCount || !this.live(off)) return false;
    const kind = this.sKind[off]!;
    if (forkOutput !== undefined && kind === RK_FORK) {
      this.sFlags[off] = forkOutput === 1 ? this.sFlags[off]! | F_OVERFLOW : this.sFlags[off]! & ~F_OVERFLOW;
    }
    if (enabled !== undefined && kind === RK_STOP) {
      this.sFlags[off] = enabled ? this.sFlags[off]! & ~F_STOP_CLOSED : this.sFlags[off]! | F_STOP_CLOSED;
    }
    return true;
  }

  // ---- Step -----------------------------------------------------------------------------------------------------------

  step(tick: number, host: LogisticsHost): void {
    if (this.slLive > 0) this.stepSleds(tick, host);
    if (!this.active) return;
    if (this.pendingGrams > 0 && this.outpostGateCount > 0) {
      const g = this.pendingGrams;
      this.pendingGrams = 0;
      host.deliver(0, SINK_OUTPOST_GATE, this.gId[0]!, g, RI_STACK, tick);
    }
    if (this.formerCount > 0) {
      this.stepFormers(tick, host);
      this.fPouring.fill(0);
    }
    for (let s = 0; s < this.segCount; s++) if (this.sHead[s]! >= 0) this.moveSegment(s, tick, host);
    if (this.segCount > 0 && ++this.windowTimer >= this.tuning.throughputWindowTicks) this.closeWindow(tick);
  }

  private moveSegment(s: number, tick: number, host: LogisticsHost): void {
    const v = this.tuning.speedMmPerTick;
    const sp = this.tuning.spacingMm;
    let i = this.sHead[s]!;
    let first = true;
    let ahead = 0;
    while (i >= 0) {
      const nx = this.iNext[i]!;
      if (this.iStamp[i] === tick) {
        ahead = this.iPos[i]!;
        first = false;
        i = nx;
        continue;
      }
      const len = this.sLen[s * 2 + this.iBranch[i]!]!;
      let target = this.iPos[i]! + v;
      if (first) {
        if (target >= len) {
          if (this.tryExit(s, i, target - len, tick, host)) {
            i = nx;
            continue;
          }
          target = len;
          this.iWait[i] = 1;
        } else this.iWait[i] = 0;
      } else {
        const cap = Math.min(len, ahead - sp);
        if (target > cap) {
          target = Math.max(this.iPos[i]!, cap);
          this.iWait[i] = 1;
        } else this.iWait[i] = 0;
      }
      this.iPos[i] = target;
      this.iStamp[i] = tick;
      ahead = target;
      first = false;
      i = nx;
    }
  }

  /** Head item i of s at the end of its branch: into a sink or the next segment. */
  private tryExit(s: number, i: number, overshoot: number, tick: number, host: LogisticsHost): boolean {
    if (this.sKind[s] === RK_STOP && (this.sFlags[s]! & F_STOP_CLOSED) !== 0) return false;
    const b = this.iBranch[i]!;
    const sink = this.sSink[s * 2 + b]!;
    if (sink >= 0) {
      const grams = this.iGrams[i]!;
      const kind = this.iKind[i]!;
      const matId = this.matIds[this.iMat[i]!]!;
      if (!host.deliver(sink, this.gKind[sink]!, this.gId[sink]!, grams, kind, tick)) return false;
      this.popHead(s);
      this.freeItem(i);
      this.gDelivered[sink] = this.gDelivered[sink]! + grams;
      this.gUnits[sink] = this.gUnits[sink]! + 1;
      this.deliveredGramsSession += grams;
      this.kindDeliveredGrams[kind] = this.kindDeliveredGrams[kind]! + grams;
      host.emit("rail.item_delivered", {
        tick: tick as Tick,
        segmentId: s as RailSegmentId,
        kind: RAIL_ITEM_IDS[kind]!,
        toStructureId: this.gKind[sink] === SINK_OUTPOST_GATE ? null : (this.gId[sink]! as StructureId),
        grams,
        materialId: matId,
      });
      this.emitLocal("rail.item_delivered", {
        tick,
        segmentId: s,
        kind,
        grams,
        toStructureId: this.gId[sink]!,
        materialId: matId,
      });
      if (this.gKind[sink] === SINK_FIELD_GATE) this.fieldGateSold(sink, grams, tick, host);
      return true;
    }
    const t = this.sNext[s * 2 + b]!;
    if (t < 0) return false;
    const port = this.sNextPort[s * 2 + b]!;
    if (this.sKind[t] === RK_JOIN) {
      const other = this.sPrev[t * 2 + (1 - port)]!;
      if (other >= 0 && this.sToggle[t] !== port && this.headWaiting(other, t)) return false;
    }
    const tail = this.sTail[t]!;
    let pos = overshoot;
    if (tail >= 0) {
      const maxPos = this.iPos[tail]! - this.tuning.spacingMm;
      if (maxPos < 0) return false;
      if (pos > maxPos) pos = maxPos;
    }
    const nb = this.sKind[t] === RK_JOIN ? port : this.sKind[t] === RK_FORK ? this.forkBranch(t, true) : 0;
    this.popHead(s);
    this.iSeg[i] = t;
    this.iPos[i] = Math.min(pos, this.sLen[t * 2 + nb]!);
    this.iBranch[i] = nb;
    this.iStamp[i] = tick;
    this.iWait[i] = 0;
    this.append(t, i);
    if (this.sKind[t] === RK_JOIN) this.sToggle[t] = 1 - port;
    return true;
  }

  private headWaiting(u: number, t: number): boolean {
    const h = this.sHead[u]!;
    if (h < 0) return false;
    const b = this.iBranch[h]!;
    return this.sNext[u * 2 + b] === t && this.iPos[h]! >= this.sLen[u * 2 + b]!;
  }

  private closeWindow(tick: number): void {
    this.windowTimer = 0;
    const t = this.tuning;
    const capPerInput = t.unitsPerS * t.tech.throughputWindowS;
    for (let g = 0; g < this.gateCount; g++) {
      const used = this.gUsed[g]!;
      const load = used > 0 ? this.gUnits[g]! / (used * capPerInput) : 0;
      this.gLoad[g] = load;
      this.gUnits[g] = 0;
      const over = load > t.tech.throughputWarnFrac ? 1 : 0;
      if (over !== this.gOver[g]) {
        this.gOver[g] = over;
        this.emitLocal("logistics.throughput", { tick, gateId: this.gId[g]!, load01: load, over: over === 1 });
      }
    }
  }

  private fieldGateSold(g: number, grams: number, tick: number, host: LogisticsHost): void {
    const every = this.tuning.fieldGateRailshotGrams;
    let acc = this.gRailshot[g]! + grams;
    while (every > 0 && acc >= every) {
      acc -= every;
      host.emit("railshot.fired", {
        tick: tick as Tick,
        gateId: this.gId[g]! as EntityId,
        kg: every / 1000,
        originPlotId: this.gPlot[g]! as PlotId,
      });
      this.launch(this.gId[g]!, true, every / 1000, 0, this.gX[g]!, this.gY[g]!, this.gZ[g]!, tick, host);
    }
    this.gRailshot[g] = acc;
  }

  /** Field Gate sale through a Bale Chute (robots) also counts toward its mini-Railshot. */
  noteFieldGateSale(g: number, grams: number, tick: number, host: LogisticsHost): void {
    if (g >= this.outpostGateCount && g < this.gateCount && this.gKind[g] === SINK_FIELD_GATE) {
      this.gDelivered[g] = this.gDelivered[g]! + grams;
      this.fieldGateSold(g, grams, tick, host);
    }
  }

  /** Field Gate (sink index) within `reachM` of (ux, uy, uz) unit, or -1 (Bale Chutes of Nests). */
  fieldGateNear(ux: number, uy: number, uz: number, reachM: number): number {
    for (let g = this.outpostGateCount; g < this.gateCount; g++) {
      if (this.gKind[g] !== SINK_FIELD_GATE || this.gChute[g] === 0) continue;
      if (this.chordM(ux, uy, uz, this.gX[g]!, this.gY[g]!, this.gZ[g]!) <= reachM) return g;
    }
    return -1;
  }

  sinkEntityId(g: number): number {
    return this.gId[g] ?? -1;
  }

  /** Field Gate structure ids and positions for no-build checks (unit). */
  sinkDir(g: number, out: { x: number; y: number; z: number }): void {
    out.x = this.gX[g]!;
    out.y = this.gY[g]!;
    out.z = this.gZ[g]!;
  }

  // ---- Smooth Handoff -------------------------------------------------------------------------------------------------

  /**
   * Smooth Handoff: a segment whose input lies within `handoffReachM` of (x, y, z) (moon-centred) and has entry room,
   * or -1. Bounded by the caller (`handoffChecksPerTick` units per tick).
   */
  handoffSegment(x: number, y: number, z: number): number {
    if (this.segCount === 0) return -1;
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    const ux = x / l;
    const uy = y / l;
    const uz = z / l;
    const P = this.pose;
    const reach = this.tuning.tech.handoffReachM;
    for (let s = 0; s < this.segCount; s++) {
      if (!this.live(s)) continue;
      const o = s * POSE;
      if (this.chordM(ux, uy, uz, P[o]!, P[o + 1]!, P[o + 2]!) > reach) continue;
      const t = this.sTail[s]!;
      if (t < 0 || this.iPos[t]! >= this.tuning.spacingMm) return s;
    }
    return -1;
  }

  /** Pushes a handed-off loose unit onto segment s; false when it no longer fits. */
  handoff(s: number, grams: number, stack: boolean, tick: number, host: LogisticsHost): boolean {
    return this.push(s, stack ? RI_STACK : RI_PUCK, grams, tick, host);
  }

  /** Round-robin cursor over the cargo pool for the handoff check. */
  nextHandoffCursor(capacity: number): number {
    const c = this.handoffCursor;
    this.handoffCursor = capacity > 0 ? (c + 1) % capacity : 0;
    return c;
  }

  // ---- Railshot away sequence (presentation; never hashed) --------------------------------------------------------------

  /** Starts a Railshot sled: charge -> launch -> flight -> away. `valueLm` is the (already paid) sale value shipped. */
  launch(
    launcherId: number,
    fieldGate: boolean,
    kg: number,
    valueLm: number,
    ux: number,
    uy: number,
    uz: number,
    tick: number,
    host: LogisticsHost,
  ): void {
    const k = this.slNext;
    this.slNext = (k + 1) % this.slActive.length;
    if (this.slActive[k] === 0) this.slLive++;
    this.slActive[k] = 1;
    this.slPhase[k] = 0;
    this.slTick[k] = tick;
    this.slLauncher[k] = launcherId;
    this.slField[k] = fieldGate ? 1 : 0;
    this.slGrams[k] = kg * 1000;
    this.slLm[k] = valueLm;
    const l = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    this.slX[k] = ux / l;
    this.slY[k] = uy / l;
    this.slZ[k] = uz / l;
    this.emitSled("railshot.charging", k, tick, host);
  }

  /** One Railshot away-sequence event on the main bus (shared payload) and the local bus. */
  private emitSled(
    name: "railshot.charging" | "railshot.launched" | "railshot.away",
    k: number,
    tick: number,
    host: LogisticsHost,
  ): void {
    const e = this.sledEvent(k, tick);
    host.emit(name, { ...e, tick: tick as Tick });
    this.emitLocal(name, e);
  }

  private sledEvent(k: number, tick: number): LogisticsEventMap["railshot.away"] {
    return {
      tick,
      launcherId: this.slLauncher[k]!,
      fieldGate: this.slField[k] === 1,
      kg: this.slGrams[k]! / 1000,
      valueLm: this.slLm[k]!,
      shots: this.shots,
      shippedKg: this.shippedGrams / 1000,
    };
  }

  private stepSleds(tick: number, host: LogisticsHost): void {
    const t = this.tuning;
    for (let k = 0; k < this.slActive.length; k++) {
      if (this.slActive[k] === 0) continue;
      const age = tick - this.slTick[k]!;
      if (this.slPhase[k] === 0 && age >= t.railshotChargeTicks) {
        this.slPhase[k] = 1;
        this.emitSled("railshot.launched", k, tick, host);
      } else if (this.slPhase[k] === 1 && age >= t.railshotChargeTicks + t.railshotFlightTicks) {
        this.slPhase[k] = 2;
        this.slActive[k] = 0;
        this.slLive--;
        this.shots++;
        this.shippedGrams += this.slGrams[k]!;
        this.shippedLm += this.slLm[k]!;
        this.emitSled("railshot.away", k, tick, host);
      }
    }
  }

  // ---- Read-outs ------------------------------------------------------------------------------------------------------

  private worldPoint(
    ux: number,
    uy: number,
    uz: number,
    h: number,
    ground: SimGround,
    out: { x: number; y: number; z: number },
  ): void {
    const r = this.R + ground.heightAtXYZ(ux, uy, uz) + h;
    out.x = ux * r;
    out.y = uy * r;
    out.z = uz * r;
  }

  segmentReadout(s: number, ground: SimGround, out: RailSegmentReadout): boolean {
    if (s < 0 || s >= this.segCount || !this.live(s)) return false;
    const P = this.pose;
    const o = s * POSE;
    const kind = this.sKind[s]!;
    const pc = this.sPiece[s]!;
    out.index = s;
    out.segmentId = s;
    out.structureId = LOGISTICS_STRUCTURE_ID_BASE + s;
    out.pieceId = pc >= 0 ? this.tuning.pieces[pc]!.id : "piece.glide_rail_straight";
    out.kindId = RAIL_KIND_IDS[kind]!;
    out.viewPiece = RAIL_VIEW_PIECES[kind]!;
    this.worldPoint(P[o]!, P[o + 1]!, P[o + 2]!, this.sH0[s * 2]!, ground, out);
    out.fx = P[o + 3]!;
    out.fy = P[o + 4]!;
    out.fz = P[o + 5]!;
    out.ux = P[o]!;
    out.uy = P[o + 1]!;
    out.uz = P[o + 2]!;
    out.lengthM = this.sLen[s * 2]! / 1000;
    out.turnRad = this.sTurn[s * 2]!;
    out.riseM = this.sRise[s]!;
    out.heightM = this.sH0[s * 2]!;
    out.mirrored = (this.sFlags[s]! & F_MIRROR) !== 0;
    out.open01 = kind === RK_STOP && (this.sFlags[s]! & F_STOP_CLOSED) !== 0 ? 0 : 1;
    out.forkMode = (this.sFlags[s]! & F_OVERFLOW) !== 0 ? 1 : 0;
    out.next0 = this.sNext[s * 2]!;
    out.next1 = this.sNext[s * 2 + 1]!;
    const g0 = this.sSink[s * 2]!;
    const g1 = this.sSink[s * 2 + 1]!;
    out.feeds0 = g0 >= 0 ? this.gId[g0]! : -1;
    out.feeds1 = g1 >= 0 ? this.gId[g1]! : -1;
    const src = this.sSource[s]!;
    out.sourceId = src >= 0 ? this.srcId[src]! : -1;
    out.feeder = kind === RK_FEEDER;
    out.items = this.sCount[s]!;
    return true;
  }

  /** Item slot i (iterate 0 .. itemSlots - 1) into `out`; false when the slot is free. */
  itemReadout(i: number, ground: SimGround, out: RailItemReadout): boolean {
    if (!this.allocated || i < 0 || i >= this.itemSlots || this.iUsed[i] !== 1) return false;
    const s = this.iSeg[i]!;
    const b = this.iBranch[i]!;
    const kind = this.iKind[i]!;
    out.index = i;
    out.kind = kind;
    out.kindId = RAIL_ITEM_IDS[kind]!;
    out.viewKind = RAIL_ITEM_VIEW_KINDS[kind]!;
    out.grams = this.iGrams[i]!;
    out.materialId = this.matIds[this.iMat[i]!]!;
    out.segmentId = s;
    out.spawnTick = this.iSpawn[i]!;
    out.waiting = this.iWait[i] === 1;
    const len = this.sLen[s * 2 + b]!;
    const f01 = len > 0 ? this.iPos[i]! / len : 0;
    out.pos01 = f01;
    const P = this.pose;
    const o = s * POSE + (b === 0 ? P_B0 : P_B1);
    const q = this.pb;
    this.arcPose(
      P[o]!,
      P[o + 1]!,
      P[o + 2]!,
      P[o + 3]!,
      P[o + 4]!,
      P[o + 5]!,
      this.sTurn[s * 2 + b]!,
      len / 1000,
      this.iPos[i]! / 1000,
      q,
      0,
    );
    this.worldPoint(q[0]!, q[1]!, q[2]!, this.sH0[s * 2 + b]! + this.sRise[s]! * f01, ground, out);
    out.fx = q[3]!;
    out.fy = q[4]!;
    out.fz = q[5]!;
    out.ux = q[0]!;
    out.uy = q[1]!;
    out.uz = q[2]!;
    return true;
  }

  gateReadout(g: number, ground: SimGround, out: GateReadout): boolean {
    if (g < 0 || g >= this.gateCount || this.gKind[g] === SINK_REMOVED) return false;
    out.index = g;
    out.fieldGate = this.gKind[g] === SINK_FIELD_GATE;
    out.gateId = this.gId[g]!;
    out.railInputs = this.gInputs[g]!;
    out.inputsUsed = this.gUsed[g]!;
    out.chuteFaces = this.gChute[g]!;
    out.load01 = this.gLoad[g]!;
    out.overloaded = this.gOver[g] === 1;
    out.railshotGrams = this.gKind[g] === SINK_FIELD_GATE ? this.gRailshot[g]! : 0;
    out.railshotEveryGrams = this.gKind[g] === SINK_FIELD_GATE ? this.tuning.fieldGateRailshotGrams : 0;
    out.deliveredGrams = this.gDelivered[g]!;
    this.worldPoint(this.gX[g]!, this.gY[g]!, this.gZ[g]!, 0, ground, out);
    return true;
  }

  formerReadout(k: number, ground: SimGround, out: FormerReadout): boolean {
    if (k < 0 || k >= this.formerCount || this.fOff[k] === FORMER_REMOVED) return false;
    const t = this.tuning;
    const buf = this.fBuf[k]!;
    const linked = this.srcSeg[this.fSrc[k]!]! >= 0;
    out.index = k;
    out.structureId = this.formerStructureId(k);
    out.enabled = this.fOff[k] === 0;
    out.linked = linked;
    out.bufferGrams = buf;
    out.bufferCapGrams = t.formerBufferGrams;
    out.pouring = this.fPouring[k]!;
    out.progress01 = Math.min(1, Math.max(buf / t.stackMaxGrams, this.fTimer[k]! / t.stackReleaseTicks));
    out.state = !out.enabled
      ? "off"
      : buf <= 0
        ? "idle"
        : !linked || buf >= t.formerBufferGrams
          ? "output_full"
          : "running";
    this.worldPoint(this.fX[k]!, this.fY[k]!, this.fZ[k]!, 0, ground, out);
    out.fx = this.fHx[k]!;
    out.fy = this.fHy[k]!;
    out.fz = this.fHz[k]!;
    return true;
  }

  get railshotSlots(): number {
    return this.slActive.length;
  }

  railshotReadout(slot: number, tick: number, ground: SimGround, out: RailshotReadout): boolean {
    if (slot < 0 || slot >= this.slActive.length || this.slActive[slot] === 0) return false;
    const t = this.tuning;
    const age = tick - this.slTick[slot]!;
    out.slot = slot;
    out.active = true;
    out.launcherId = this.slLauncher[slot]!;
    out.fieldGate = this.slField[slot] === 1;
    out.phase = this.slPhase[slot]!;
    out.kg = this.slGrams[slot]! / 1000;
    out.valueLm = this.slLm[slot]!;
    const ux = this.slX[slot]!;
    const uy = this.slY[slot]!;
    const uz = this.slZ[slot]!;
    const og = this.R + ground.heightAtXYZ(ux, uy, uz);
    out.ox = ux * og;
    out.oy = uy * og;
    out.oz = uz * og;
    if (out.phase === 0) {
      out.t01 = Math.min(1, age / t.railshotChargeTicks);
      out.x = out.ox;
      out.y = out.oy;
      out.z = out.oz;
      return true;
    }
    const f = Math.min(1, (age - t.railshotChargeTicks) / t.railshotFlightTicks);
    out.t01 = f;
    // Ballistic-looking climb: up and down-range along a fixed tangent (east of the launcher), apex at the end.
    let ex = -uz;
    let ez = ux;
    const el = Math.sqrt(ex * ex + ez * ez) || 1;
    ex /= el;
    ez /= el;
    const up = t.tech.railshotApexM * (2 * f - f * f);
    const run = t.tech.railshotRangeM * f * f;
    out.x = out.ox + ux * up + ex * run;
    out.y = out.oy + uy * up;
    out.z = out.oz + uz * up + ez * run;
    return true;
  }

  summary(host: LogisticsHost | null, out: LogisticsSummaryReadout): void {
    let segs = 0;
    for (let s = 0; s < this.segCount; s++) if (this.live(s)) segs++;
    out.segments = segs;
    out.railItemsInFlight = this.itemsInFlight;
    const fl = out.inFlightByKind;
    fl[0] = this.kindInFlight[0]!;
    fl[1] = this.kindInFlight[1]!;
    fl[2] = this.kindInFlight[2]!;
    for (let k = 0; k < 3; k++) out.deliveredKgByKind[k] = this.kindDeliveredGrams[k]! / 1000;
    out.deliveredKgSession = this.deliveredGramsSession / 1000;
    out.shots = this.shots;
    out.shippedKg = this.shippedGrams / 1000;
    out.shippedLm = this.shippedLm;
    out.allowanceLm = host !== null ? this.allowanceCredit(host) : 0;
    out.formers = this.formersLive;
    out.fieldGates = this.fieldGatesLive;
  }

  // ---- Hash -------------------------------------------------------------------------------------------------------------

  hash(h: Fnv1a32): void {
    h.int(0x6c000000 | (this.segCount & 0xffff));
    h.int(this.formerCount | (this.fieldGateCount << 8));
    h.int(this.allowanceSpentLm);
    h.int(this.pendingGrams);
    for (let s = 0; s < this.segCount; s++) {
      h.int(this.sKind[s]! | (this.sFlags[s]! << 8) | ((this.sPiece[s]! & 0xff) << 16) | (this.sToggle[s]! << 24));
      h.int(this.sPlot[s]!);
      h.int(this.sU[s]! | (this.sV[s]! << 16));
      h.int(this.sRot[s]! | ((this.sAnchor[s]! & 0xffffff) << 8));
      h.int(this.sNext[s * 2]!);
      h.int(this.sNext[s * 2 + 1]!);
      h.int(this.sSink[s * 2]! ^ (this.sSink[s * 2 + 1]! << 16));
      h.int(this.sSource[s]!);
      h.int(this.sLen[s * 2]!);
      let i = this.sHead[s]!;
      while (i >= 0) {
        h.int(this.iPos[i]! | (this.iKind[i]! << 24) | (this.iBranch[i]! << 28));
        h.int(this.iGrams[i]!);
        if (this.iMat[i] !== 0) h.int(this.iMat[i]!);
        i = this.iNext[i]!;
      }
    }
    for (let g = 0; g < this.gateCount; g++) h.int(this.gUsed[g]! | ((this.gUnits[g]! << 8) ^ this.gRailshot[g]!));
    for (let k = 0; k < this.formerCount; k++) h.int(this.fBuf[k]! ^ (this.fTimer[k]! << 20) ^ (this.fOff[k]! << 30));
    h.int(this.windowTimer);
  }

  // ---- Save (checkpoint META data keys `lg:<group>:<chunk>`; the concatenated chunks are the record stream) ----------

  /**
   * Record stream: header `H` (allowance spent, pending grams incl. rail cargo folded now, shots, shipped kg), then in
   * creation order: `A` rail at plot-local / `P` anchored on the previous segment / `C` anchored on any segment, `F`
   * feeder (source, target), `D` dropped feeder (index keeper), `M` Puck Former (with buffer), `G` Field Gate (with
   * mini-Railshot grams). Items riding rails fold into the pending grams (sold at the first Gate after restore).
   */
  captureKeys(maxKeys: number = LOGISTICS_MAX_SAVE_KEYS): Record<string, number> {
    const out: Record<string, number> = {};
    const hasState =
      this.segCount > 0 ||
      this.formerCount > 0 ||
      this.fieldGateCount > 0 ||
      this.allowanceSpentLm > 0 ||
      this.shots > 0 ||
      this.pendingGrams > 0;
    if (!hasState) return out;
    let inFlight = 0;
    if (this.allocated) for (let i = 0; i < this.itemSlots; i++) if (this.iUsed[i] === 1) inFlight += this.iGrams[i]!;
    let str =
      "H" +
      b36(Math.min(this.allowanceSpentLm, 60466175), 5) +
      b36(Math.min(Math.round((this.pendingGrams + inFlight) / 100), 1679615), 4) +
      b36(Math.min(this.shots, 1679615), 4) +
      b36(Math.min(Math.round(this.shippedGrams / 1000), 2176782335), 6);
    for (let r = 0; r < this.logCount; r++) {
      const type = this.logType[r]!;
      const idx = this.logIdx[r]!;
      let rec = "";
      if (type === LOG_SEG) {
        const a = this.sAnchor[idx]!;
        // Flags char: mirror / overflow / stop closed, plus 8 = fork / join alternation toggle (additive bit).
        const head =
          b36(this.sPiece[idx]! & 0x1f, 1) +
          b36((this.sFlags[idx]! & (F_MIRROR | F_OVERFLOW | F_STOP_CLOSED)) | (this.sToggle[idx] === 1 ? 8 : 0), 1);
        if (a >= 0 && a >> 1 === idx - 1) rec = "P" + head + b36(a & 1, 1);
        else if (a >= 0) rec = "C" + head + b36(a & 1, 1) + b36(a >> 1, 3);
        else
          rec =
            "A" +
            head +
            b36(this.sPlot[idx]!, 4) +
            b36(this.sU[idx]! + 2047, 3) +
            b36(this.sV[idx]! + 2047, 3) +
            b36(this.sRot[idx]!, 1);
        // Additive author record (Reclaim / Reposition rights survive a restore).
        if (this.sAuthor[idx]! >= 0) rec += "W" + b36(this.sAuthor[idx]!, 1);
      } else if (type === LOG_FEEDER) {
        if ((this.sFlags[idx]! & F_DEAD) !== 0 || this.sSource[idx]! < 0) rec = "D";
        else {
          const src = this.srcId[this.sSource[idx]!]! - ROBOT_STRUCTURE_ID_BASE;
          const n = this.sNext[idx * 2]!;
          rec =
            "F" +
            b36(src, 3) +
            (n >= 0 ? "s" + b36(n * 2 + this.sNextPort[idx * 2]!, 4) : "g" + b36(Math.max(0, this.sSink[idx * 2]!), 4));
        }
      } else if (type === LOG_KILL) {
        rec = "K" + b36(idx, 3);
      } else if (type === LOG_KILL_FORMER) {
        rec = "X" + b36(idx, 2);
      } else if (type === LOG_KILL_GATE) {
        rec = "Y" + b36(idx, 3);
      } else if (type === LOG_FORMER) {
        rec =
          "M" +
          b36(this.fPlot[idx]!, 4) +
          b36(this.fU[idx]! + 2047, 3) +
          b36(this.fV[idx]! + 2047, 3) +
          b36(this.fRot[idx]!, 1) +
          b36(this.fOff[idx]! & 1, 1) +
          b36(Math.min(Math.floor(this.fBuf[idx]! / 100), 46655), 3);
        // Additive author record (Reclaim rights survive a restore).
        if (this.fAuthor[idx]! >= 0) rec += "W" + b36(this.fAuthor[idx]!, 1);
      } else {
        rec =
          "G" +
          b36(this.gPlot[idx]!, 4) +
          b36(this.gU[idx]! + 2047, 3) +
          b36(this.gV[idx]! + 2047, 3) +
          b36(this.gRot[idx]!, 1) +
          b36(Math.min(Math.floor(this.gRailshot[idx]! / 100), 46655), 3);
        if (this.gAuthor[idx]! >= 0) rec += "W" + b36(this.gAuthor[idx]!, 1);
      }
      if (Math.ceil((str.length + rec.length) / SAVE_CHUNK) > maxKeys) {
        this.counters.saveRecordsDropped += this.logCount - r;
        break;
      }
      str += rec;
    }
    for (let g = 0; g * SAVE_CHUNK < str.length; g++) {
      const chunk = str.slice(g * SAVE_CHUNK, (g + 1) * SAVE_CHUNK);
      out[`${LOGISTICS_SAVE_KEY_PREFIX}${b36(g, g < 1296 ? 2 : 3)}:${chunk}`] = chunk.length;
    }
    return out;
  }

  /**
   * Restores from validated META (consumes `lg:` keys from `gear`). Register restored Roost / Nest homes first
   * (`homePlaced(..., 2, ...)`). Replays every record through the same placement code; invalid records stop the replay
   * (counted). Returns the rejected record count.
   */
  restoreKeys(gear: Record<string, number>, tick: number): number {
    // Older saves may hold pieces in the base buildings: they replay as built (never refused).
    const check = this.placeBlocked;
    this.placeBlocked = null;
    try {
      return this.replayKeys(gear, tick);
    } finally {
      this.placeBlocked = check;
    }
  }

  private replayKeys(gear: Record<string, number>, tick: number): number {
    this.reset();
    const chunks: string[] = [];
    for (const key of Object.keys(gear)) {
      if (!key.startsWith(LOGISTICS_SAVE_KEY_PREFIX)) continue;
      delete gear[key];
      const body = key.slice(LOGISTICS_SAVE_KEY_PREFIX.length);
      const colon = body.indexOf(":");
      const g = colon === 2 || colon === 3 ? unb36(body.slice(0, colon)) : -1;
      if (g < 0) {
        this.counters.restoreRejected++;
        continue;
      }
      chunks[g] = body.slice(colon + 1);
    }
    let str = "";
    for (let g = 0; g < chunks.length; g++) {
      const c = chunks[g];
      if (c === undefined) break;
      str += c;
    }
    if (str.length === 0) return 0;
    let p = 0;
    const take = (n: number): number => {
      if (p + n > str.length) return -1;
      const v = unb36(str.slice(p, p + n));
      p += n;
      return v;
    };
    let rejected = 0;
    if (str[0] === "H") {
      p = 1;
      const a = take(5);
      const pend = take(4);
      const shots = take(4);
      const kg = take(6);
      if (a < 0 || pend < 0 || shots < 0 || kg < 0) return 1;
      this.allowanceSpentLm = a;
      this.pendingGrams = pend * 100;
      this.shots = shots;
      this.shippedGrams = kg * 1000;
    }
    const savedAllowance = this.allowanceSpentLm;
    // Placement record a following `W` (author) belongs to.
    let lastKind = LOG_SEG;
    let lastIdx = -1;
    while (p < str.length) {
      const tag = str[p++]!;
      let ok = true;
      if (tag !== "W") {
        lastKind = tag === "M" ? LOG_FORMER : tag === "G" ? LOG_FIELD_GATE : LOG_SEG;
        lastIdx = -1;
      }
      if (tag === "A" || tag === "P" || tag === "C") {
        const pc = take(1);
        const fl = take(1);
        if (pc < 0 || fl < 0 || pc >= this.tuning.pieces.length) ok = false;
        else if (tag === "A") {
          const plot = take(4);
          const u = take(3);
          const v = take(3);
          const rot = take(1);
          ok =
            plot >= 0 &&
            u >= 0 &&
            v >= 0 &&
            rot >= 0 &&
            this.placeRail(pc, (fl & F_MIRROR) !== 0, plot, u - 2047, v - 2047, rot, -1, tick, null) >= 0;
        } else {
          const b = take(1);
          const a = tag === "P" ? this.segCount - 1 : take(3);
          ok =
            b >= 0 &&
            a >= 0 &&
            this.placeRail(pc, (fl & F_MIRROR) !== 0, -1, 0, 0, 0, a * 2 + (b & 1), tick, null) >= 0;
        }
        if (ok) {
          this.sFlags[this.segCount - 1] = this.sFlags[this.segCount - 1]! | (fl & (F_OVERFLOW | F_STOP_CLOSED));
          this.sToggle[this.segCount - 1] = (fl & 8) !== 0 ? 1 : 0;
        }
      } else if (tag === "W") {
        // Author of the record just before it: rail (A / P / C), Puck Former (M) or Field Gate (G).
        const a = take(1);
        const auth = a >= 0 && a < 127 ? a : -1;
        if (lastKind === LOG_FORMER) {
          ok = auth >= 0 && lastIdx >= 0;
          if (ok) this.fAuthor[lastIdx] = auth;
        } else if (lastKind === LOG_FIELD_GATE) {
          ok = auth >= 0 && lastIdx >= 0;
          if (ok) this.gAuthor[lastIdx] = auth;
        } else {
          ok = auth >= 0 && this.segCount > 0;
          if (ok) this.sAuthor[this.segCount - 1] = auth;
        }
      } else if (tag === "K") {
        const s = take(3);
        ok = s >= 0 && this.removeRail(LOGISTICS_STRUCTURE_ID_BASE + s, tick) >= 0;
      } else if (tag === "X") {
        const k = take(2);
        ok = k >= 0 && this.removeFormerOrGate(this.formerStructureId(k), tick) >= 0;
      } else if (tag === "Y") {
        const g = take(3);
        ok = g >= 0 && g < this.gateCount && this.removeFormerOrGate(this.gId[g]!, tick) >= 0;
      } else if (tag === "F") {
        const src = take(3);
        const tt = str[p++];
        const target = take(4);
        const k = src >= 0 ? this.srcById.get(ROBOT_STRUCTURE_ID_BASE + src) : undefined;
        ok = k !== undefined && target >= 0 && (tt === "s" || tt === "g");
        if (ok) {
          const inp = tt === "s" ? target : -1;
          const gate = tt === "g" ? target : -1;
          ok = (inp < 0 || inp >> 1 < this.segCount) && (gate < 0 || gate < this.gateCount);
          if (ok) {
            // The target input may have been taken meanwhile by the replay: re-free it for the feeder.
            if (inp >= 0 && this.sPrev[inp]! < 0 && !(inp % 2 === 0 && this.sSource[inp >> 1]! >= 0)) {
              const s = this.layFeeder(k!, inp, -1, -1);
              if (s >= 0) this.log(LOG_FEEDER, s);
            } else if (gate >= 0 && this.gUsed[gate]! < this.gInputs[gate]!) {
              const s = this.layFeeder(k!, -1, gate, -1);
              if (s >= 0) this.log(LOG_FEEDER, s);
            } else ok = false;
          }
        }
      } else if (tag === "D") {
        // Placeholder of a dropped feeder: keeps the segment indices.
        this.ensure();
        const s = this.segCount++;
        this.resetSeg(s);
        this.sKind[s] = RK_FEEDER;
        this.sPiece[s] = -1;
        this.sFlags[s] = F_DEAD;
        this.log(LOG_FEEDER, s);
      } else if (tag === "M") {
        const plot = take(4);
        const u = take(3);
        const v = take(3);
        const rot = take(1);
        const off = take(1);
        const hg = take(3);
        const k =
          plot >= 0 && u >= 0 && v >= 0 && rot >= 0 && off >= 0 && hg >= 0
            ? this.placeFormer(plot, u - 2047, v - 2047, rot, tick, null)
            : -1;
        ok = k >= 0;
        lastIdx = k;
        if (ok) {
          this.fOff[k] = off & 1;
          this.fBuf[k] = Math.min(hg * 100, this.tuning.formerBufferGrams);
        }
      } else if (tag === "G") {
        const plot = take(4);
        const u = take(3);
        const v = take(3);
        const rot = take(1);
        const hg = take(3);
        const g =
          plot >= 0 && u >= 0 && v >= 0 && rot >= 0 && hg >= 0
            ? this.placeFieldGate(plot, u - 2047, v - 2047, rot, tick, null)
            : -1;
        ok = g >= 0;
        lastIdx = g;
        if (ok) this.gRailshot[g] = Math.min(hg * 100, this.tuning.fieldGateRailshotGrams);
      } else ok = false;
      if (!ok) {
        rejected++;
        break;
      }
    }
    // Replayed Reclaims (`K`) must not refund the allowance twice: the header holds the saved value.
    this.allowanceSpentLm = savedAllowance;
    this.counters.restoreRejected += rejected;
    this.dirty = this.segCount > 0 || this.formerCount > 0 || this.fieldGateCount > 0 || this.allowanceSpentLm > 0;
    return rejected;
  }

  /** Back to a shift without logistics (outpost Gates and registered sources stay; their rail links clear). */
  reset(): void {
    if (this.allocated) {
      for (let i = 0; i < this.itemSlots; i++) if (this.iUsed[i] === 1) this.freeItem(i);
      this.sHead.fill(-1);
      this.sTail.fill(-1);
      this.sCount.fill(0);
    }
    this.itemsInFlight = 0;
    this.kindInFlight.fill(0);
    this.segCount = 0;
    this.logCount = 0;
    this.formerCount = 0;
    this.formersLive = 0;
    this.fAuthor.fill(-1);
    // Field Gates and structure sinks go; W7 re-registers its sinks.
    this.gateCount = this.outpostGateCount;
    this.fieldGateCount = 0;
    this.fieldGatesLive = 0;
    this.gAuthor.fill(-1);
    this.gUsed.fill(0);
    this.gUnits.fill(0);
    this.gLoad.fill(0);
    this.gOver.fill(0);
    this.gRailshot.fill(0);
    // Formers are re-registered by their records; robot homes stay registered.
    let n = 0;
    this.srcById.clear();
    for (let k = 0; k < this.srcCount; k++) {
      if (this.srcKind[k] === SRC_FORMER) continue;
      this.srcId[n] = this.srcId[k]!;
      this.srcKind[n] = this.srcKind[k]!;
      this.srcX[n] = this.srcX[k]!;
      this.srcY[n] = this.srcY[k]!;
      this.srcZ[n] = this.srcZ[k]!;
      this.srcById.set(this.srcId[n]!, n);
      n++;
    }
    this.srcCount = n;
    this.srcSeg.fill(-1);
    this.srcFeeder.fill(-1);
    this.allowanceSpentLm = 0;
    this.pendingGrams = 0;
    this.windowTimer = 0;
    this.shots = 0;
    this.shippedGrams = 0;
    this.shippedLm = 0;
    this.slActive.fill(0);
    this.slLive = 0;
    this.dirty = false;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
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
