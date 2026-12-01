// RoomBuilding (M2-W8-T01): Assembly Gun structures (Structures tab: Deck Plates, Gantries, Handrails, Panels, Banner).
// Place / Reposition (shift) / Reclaim (refund = price paid) / recolour, snap anchors (deck neighbours, hex rings,
// stacking, deck edges for handrails / panels / catwalks, post tops, edge continuation), free placement on a plot-local
// lattice, collision (footprint OBB / hex rings + vertical interval), no-build zones, slope limit, Assembly Gun reach,
// author tags (Incident Report -> Revert) and Settle (building on dust clears the footprint through the dust ledger at
// the builder's own tool rate, paid at economy `settle.payFrac`).
//
// Geometry lives in plot-local frames: a piece is (plot, u cm, v cm, 15 degree rot step, absolute base height cm). Snapped
// pieces inherit their anchor's plot frame (local cm reach +-20.47 m), so a cluster shares one tangent frame and seams
// stay exact. Deterministic (trig from math/trig, fixed iteration order) and hash-/allocation-neutral until the first
// piece exists; `step` only walks settling pieces; the hash folds an incremental digest (O(1) for 4,000 pieces).
//
// Save: additive META keys `zb:<group>:<chunk>` (record stream, see `captureKeys`); the room gives the key budget.

import type { PlotGrid, PlotId, SaveStructureRecord, SaveStructuresSection, Tick } from "@moon-cleanup/shared";
import {
  SAVE_STRUCTURES_MAX,
  SAVE_STRUCTURES_SECTION_VERSION,
  STROKE_DEPTH16_MAX,
  STROKE_NON_PLAYER_ACTOR_SLOT_MIN,
} from "@moon-cleanup/shared";
import type { GameData } from "@moon-cleanup/game-data";
import type { SimConfig } from "../config/sim-config";
import type { Fnv1a32 } from "../math/quantize";
import { cosTurn, sinTurn, TURN_UNITS } from "../math/trig";
import type { SimGround } from "../movement/avatar";
import { MutableStroke } from "../tools/tool";
import type { BuildingEventMap, BuildingEventName, BuildingRejectReason, BuildingSimEvent } from "./events";
import { BuildingSummaryReadout, BuildPreviewReadout, StructureReadout } from "./readouts";
import {
  BUILDING_STRUCTURE_ID_BASE,
  BUILDING_TECH,
  BuildingTuning,
  type BuildPieceTuning,
  SNAP_EDGE,
  SNAP_HEX,
} from "./tuning";

/** What the room gives building (bound closures). */
export interface BuildingHost {
  readonly grid: PlotGrid;
  readonly ground: SimGround;
  /** True when unit direction (x, y, z) lies within `radiusM` of an outpost service (no-build zone). */
  noBuildAt(x: number, y: number, z: number, radiusM: number): boolean;
  /** True when plot `plot` still carries dust (Settle needed). */
  isDusty(plot: number): boolean;
  /** Builder's best hand-tool area rate, m^2/s (0 = unknown). */
  areaRateM2s(actor: number): number;
  /** Tool code stamped on Settle strokes for `actor`. */
  toolCodeOf(actor: number): number;
  /** Applies a Settle stroke through the dust ledger (plot events, stroke list); returns milligrams removed. */
  settleStroke(stroke: MutableStroke, tick: number): number;
  /** Pays Settle for `grams` (settle.payFrac x dust price) to the wallet, credited to `actor` (-1 none). Returns LM. */
  paySettle(actor: number, grams: number, tick: number): number;
}

export const BUILDING_SAVE_KEY_PREFIX = "zb:";
/** Record characters per META key (64-byte keys minus `zb:` + 2-char group + `:`). */
export const BUILDING_SAVE_CHUNK = 58;
const B36 = "0123456789abcdefghijklmnopqrstuvwxyz";
const H_OFFSET_CM = 800_000;
const EMPTY = "-";
// Save record flags.
const RF_SAME_PLOT = 1;
const RF_SAME_H = 2;
const RF_FINISH = 4;
const RF_PAID = 8;
const RF_SETTLING = 16;

const ST_BUILT = 0;
const ST_SETTLING = 1;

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

/** Resolved placement (plot-local). */
interface Pose {
  plot: number;
  u: number;
  v: number;
  rot: number;
  h: number;
  snapped: boolean;
  /** Snapped onto a piece top / edge (no slope check, never Settle). */
  supported: boolean;
}

export class RoomBuilding {
  readonly tuning: BuildingTuning;
  private readonly R: number;
  private readonly cos24 = new Float64Array(24);
  private readonly sin24 = new Float64Array(24);
  /** True once any piece existed (hash gate). */
  dirty = false;
  count = 0;
  settling = 0;
  private high = 0;
  private digest = 0;
  private allocated = false;

  // ---- Slot tables (lazy) ----
  private sActive!: Uint8Array;
  private sKind!: Uint16Array;
  private sPlot!: Int32Array;
  private sU!: Int16Array;
  private sV!: Int16Array;
  private sRot!: Uint8Array;
  private sH!: Int32Array;
  private sFinish!: Uint8Array;
  private sTint!: Uint8Array;
  /** 1 = placed mirrored (presentation flag; not part of the state hash). */
  private sMirror!: Uint8Array;
  private sAuthor!: Int8Array;
  private sAuthorTemp!: Uint8Array;
  private sPaid!: Int32Array;
  private sState!: Uint8Array;
  private sLeft!: Int32Array;
  private sTotal!: Int32Array;
  /** Derived: base centre unit direction, moon-centred base point, heading. */
  private sUx!: Float64Array;
  private sUy!: Float64Array;
  private sUz!: Float64Array;
  private sX!: Float64Array;
  private sY!: Float64Array;
  private sZ!: Float64Array;
  private sFx!: Float64Array;
  private sFy!: Float64Array;
  private sFz!: Float64Array;

  private readonly listeners: ((e: BuildingSimEvent) => void)[] = [];
  private readonly q: Pose = { plot: 0, u: 0, v: 0, rot: 0, h: 0, snapped: false, supported: false };
  private readonly best: Pose = { plot: 0, u: 0, v: 0, rot: 0, h: 0, snapped: false, supported: false };
  private bestD = 0;
  private readonly dir = { x: 0, y: 1, z: 0 };
  private readonly dir2 = { x: 0, y: 1, z: 0 };
  private readonly loc = { u: 0, v: 0 };
  private readonly head = { x: 0, y: 0, z: 0 };
  private readonly stroke = new MutableStroke();
  /** Rejected inputs / dropped save records (counted, never thrown). */
  readonly counters = { rejected: 0, saveRecordsDropped: 0, restoreRejected: 0 };
  /** Last reject reason of `place` / `shift` (read by the room). */
  lastReject: BuildingRejectReason = "invalid_target";

  constructor(data: GameData, cfg: SimConfig) {
    this.tuning = new BuildingTuning(data, cfg);
    this.R = cfg.moonRadiusM;
    for (let k = 0; k < 24; k++) {
      const a = (k * TURN_UNITS) / 24;
      this.cos24[k] = cosTurn(a);
      this.sin24[k] = sinTurn(a);
    }
  }

  private ensure(): void {
    if (this.allocated) return;
    this.allocated = true;
    const N = this.tuning.maxStructures;
    this.sActive = new Uint8Array(N);
    this.sKind = new Uint16Array(N);
    this.sPlot = new Int32Array(N);
    this.sU = new Int16Array(N);
    this.sV = new Int16Array(N);
    this.sRot = new Uint8Array(N);
    this.sH = new Int32Array(N);
    this.sFinish = new Uint8Array(N);
    this.sTint = new Uint8Array(N);
    this.sMirror = new Uint8Array(N);
    this.sAuthor = new Int8Array(N).fill(-1);
    this.sAuthorTemp = new Uint8Array(N);
    this.sPaid = new Int32Array(N);
    this.sState = new Uint8Array(N);
    this.sLeft = new Int32Array(N);
    this.sTotal = new Int32Array(N);
    this.sUx = new Float64Array(N);
    this.sUy = new Float64Array(N);
    this.sUz = new Float64Array(N);
    this.sX = new Float64Array(N);
    this.sY = new Float64Array(N);
    this.sZ = new Float64Array(N);
    this.sFx = new Float64Array(N);
    this.sFy = new Float64Array(N);
    this.sFz = new Float64Array(N);
  }

  onEvent(listener: (e: BuildingSimEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  private emitLocal<K extends BuildingEventName>(name: K, payload: BuildingEventMap[K]): void {
    if (this.listeners.length === 0) return;
    const e = { name, payload } as BuildingSimEvent;
    for (const l of this.listeners) l(e);
  }

  // ---- Ids ----------------------------------------------------------------------------------------------------------

  structureId(k: number): number {
    return BUILDING_STRUCTURE_ID_BASE + k;
  }
  /** Slot of a live building structure id, or -1. */
  slotOf(structureId: number): number {
    const k = structureId - BUILDING_STRUCTURE_ID_BASE;
    return this.allocated && k >= 0 && k < this.high && this.sActive[k] === 1 ? k : -1;
  }
  isBuildingStructure(structureId: number): boolean {
    return this.slotOf(structureId) >= 0;
  }
  authorOf(structureId: number): number {
    const k = this.slotOf(structureId);
    return k >= 0 ? this.sAuthor[k]! : -1;
  }
  authorWasTemp(structureId: number): boolean {
    const k = this.slotOf(structureId);
    return k >= 0 && this.sAuthorTemp[k] === 1;
  }
  pieceIdOf(structureId: number): string {
    const k = this.slotOf(structureId);
    return k >= 0 ? this.tuning.pieces[this.sKind[k]!]!.id : "";
  }

  // ---- Geometry -----------------------------------------------------------------------------------------------------

  /** Unit centre of plot-local (cm) into `dir`; heading of rot step into `head`. */
  private poseDir(plot: number, u: number, v: number, rot: number, grid: PlotGrid): void {
    const d = grid.fromPlotLocal(plot as PlotId, u * 10, v * 10, this.dir);
    const f = grid.frame(plot as PlotId);
    const c = this.cos24[rot % 24]!;
    const s = this.sin24[rot % 24]!;
    let hx = c * f.north.x + s * f.east.x;
    let hy = c * f.north.y + s * f.east.y;
    let hz = c * f.north.z + s * f.east.z;
    const dd = hx * d.x + hy * d.y + hz * d.z;
    hx -= dd * d.x;
    hy -= dd * d.y;
    hz -= dd * d.z;
    const l = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
    this.head.x = hx / l;
    this.head.y = hy / l;
    this.head.z = hz / l;
  }

  /** (u, v) cm of slot j expressed in plot `plot`'s frame into `loc` (same plot: exact). */
  private slotIn(j: number, plot: number, grid: PlotGrid): void {
    if (this.sPlot[j] === plot) {
      this.loc.u = this.sU[j]!;
      this.loc.v = this.sV[j]!;
      return;
    }
    this.dir2.x = this.sUx[j]!;
    this.dir2.y = this.sUy[j]!;
    this.dir2.z = this.sUz[j]!;
    grid.toPlotLocal(plot as PlotId, this.dir2, this.loc);
    this.loc.u = this.loc.u / 10;
    this.loc.v = this.loc.v / 10;
  }

  // ---- Snapping -------------------------------------------------------------------------------------------------------

  /** Considers candidate (ox right, oy forward metres in j's frame, rot offset, base h cm or NaN = ground). */
  private consider(
    j: number,
    ox: number,
    oy: number,
    rotOff: number,
    h: number,
    ru: number,
    rv: number,
    supported: boolean,
  ): void {
    const rot = this.sRot[j]!;
    const c = this.cos24[rot]!;
    const s = this.sin24[rot]!;
    // forward = (sin a, cos a) in (u east, v north); right = (cos a, -sin a)
    const cu = this.sU[j]! + (ox * c + oy * s) * 100;
    const cv = this.sV[j]! + (-ox * s + oy * c) * 100;
    if (cu < -2047 || cu > 2047 || cv < -2047 || cv > 2047) return;
    const du = cu - ru;
    const dv = cv - rv;
    const d = Math.sqrt(du * du + dv * dv);
    if (d >= this.bestD) return;
    this.bestD = d;
    const b = this.best;
    b.plot = this.sPlot[j]!;
    b.u = Math.round(cu);
    b.v = Math.round(cv);
    b.rot = (((rot + rotOff) % 24) + 24) % 24;
    b.h = h;
    b.supported = supported;
    b.snapped = true;
  }

  private candidates(j: number, n: BuildPieceTuning, ru: number, rv: number): void {
    const t = this.tuning;
    const pj = t.pieces[this.sKind[j]!]!;
    const hj = this.sH[j]!;
    const top = hj + Math.round(pj.topM * 100);
    const wj = pj.widthM;
    const dj = pj.depthM;
    if (n.snap === SNAP_EDGE) {
      if (pj.category === "deck" || (pj.category === "gantry" && !pj.thin)) {
        const out = n.thin ? 0 : n.depthM / 2;
        if (pj.snap === SNAP_HEX) {
          for (let k = 0; k < 6; k++) {
            const th = 30 + 60 * k;
            const a = (th * TURN_UNITS) / 360;
            const r = dj / 2 + out;
            this.consider(j, r * cosTurn(a), r * sinTurn(a), Math.round((90 - th) / 15), top, ru, rv, true);
          }
        } else {
          this.consider(j, 0, dj / 2 + out, 0, top, ru, rv, true);
          this.consider(j, wj / 2 + out, 0, 6, top, ru, rv, true);
          this.consider(j, 0, -dj / 2 - out, 12, top, ru, rv, true);
          this.consider(j, -wj / 2 - out, 0, 18, top, ru, rv, true);
        }
      }
      if (pj.snap === SNAP_EDGE && pj.thin === n.thin) {
        this.consider(j, (wj + n.widthM) / 2, 0, 0, hj, ru, rv, true);
        this.consider(j, -(wj + n.widthM) / 2, 0, 0, hj, ru, rv, true);
        if (!n.thin) {
          this.consider(j, 0, (dj + n.depthM) / 2, 0, hj, ru, rv, true);
          this.consider(j, 0, -(dj + n.depthM) / 2, 0, hj, ru, rv, true);
        }
      }
      if (pj.category === "post" && !n.thin) this.consider(j, 0, 0, 0, top, ru, rv, true);
      return;
    }
    if (n.category === "post") {
      // Corners of decks / catwalks, standing on the ground.
      const hx = (wj - n.widthM) / 2;
      const hy = (dj - n.depthM) / 2;
      this.consider(j, hx, hy, 0, NaN, ru, rv, false);
      this.consider(j, -hx, hy, 0, NaN, ru, rv, false);
      this.consider(j, hx, -hy, 0, NaN, ru, rv, false);
      this.consider(j, -hx, -hy, 0, NaN, ru, rv, false);
      return;
    }
    if (pj.thin) return;
    if (n.snap === SNAP_HEX && pj.snap === SNAP_HEX) {
      const r = (dj + n.depthM) / 2;
      for (let k = 0; k < 6; k++) {
        const a = ((30 + 60 * k) * TURN_UNITS) / 360;
        this.consider(j, r * cosTurn(a), r * sinTurn(a), 0, hj, ru, rv, true);
      }
    } else if (pj.category === "deck" || pj.category === "gantry") {
      this.consider(j, (wj + n.widthM) / 2, 0, 0, hj, ru, rv, true);
      this.consider(j, -(wj + n.widthM) / 2, 0, 0, hj, ru, rv, true);
      this.consider(j, 0, (dj + n.depthM) / 2, 0, hj, ru, rv, true);
      this.consider(j, 0, -(dj + n.depthM) / 2, 0, hj, ru, rv, true);
    }
    // Stacking on top (decks on decks, decks on posts).
    if (pj.category === "deck" || pj.category === "post") this.consider(j, 0, 0, 0, top, ru, rv, true);
  }

  /**
   * Resolves a requested pose into `this.q`: snap anchors (when `snap`), else the plot-local lattice; height = `hCm`
   * or the terrain at the centre. `ignore` = slot being shifted (-1).
   */
  private resolve(
    n: BuildPieceTuning,
    plot: number,
    u: number,
    v: number,
    rot: number,
    hCm: number | undefined,
    snap: boolean,
    ignore: number,
    host: BuildingHost,
  ): void {
    const grid = host.grid;
    const q = this.q;
    q.snapped = false;
    q.supported = false;
    if (snap && this.count > 0) {
      this.bestD = BUILDING_TECH.snapRadiusM * 100;
      this.best.snapped = false;
      const req = grid.fromPlotLocal(plot as PlotId, u * 10, v * 10, this.dir2);
      const rx = req.x;
      const ry = req.y;
      const rz = req.z;
      const lim = BUILDING_TECH.searchM / this.R;
      const lim2 = lim * lim;
      for (let j = 0; j < this.high; j++) {
        if (this.sActive[j] !== 1 || j === ignore) continue;
        const dx = this.sUx[j]! - rx;
        const dy = this.sUy[j]! - ry;
        const dz = this.sUz[j]! - rz;
        if (dx * dx + dy * dy + dz * dz > lim2) continue;
        // Request in j's frame.
        let ru = u;
        let rv = v;
        if (this.sPlot[j] !== plot) {
          this.dir2.x = rx;
          this.dir2.y = ry;
          this.dir2.z = rz;
          grid.toPlotLocal(this.sPlot[j]! as PlotId, this.dir2, this.loc);
          ru = this.loc.u / 10;
          rv = this.loc.v / 10;
        }
        this.candidates(j, n, ru, rv);
      }
      if (this.best.snapped) {
        const b = this.best;
        q.plot = b.plot;
        q.u = b.u;
        q.v = b.v;
        q.rot = b.rot;
        q.h = b.h;
        q.snapped = true;
        q.supported = b.supported;
        if (Number.isNaN(q.h)) q.h = this.groundCm(q.plot, q.u, q.v, grid, host.ground);
        return;
      }
    }
    const step = n.snap === SNAP_EDGE ? BUILDING_TECH.edgeStepCm : BUILDING_TECH.gridStepCm;
    q.plot = plot;
    q.u = clamp(snap ? Math.round(u / step) * step : Math.round(u), -2047, 2047);
    q.v = clamp(snap ? Math.round(v / step) * step : Math.round(v), -2047, 2047);
    q.rot = ((Math.round(rot) % 24) + 24) % 24;
    q.h =
      hCm !== undefined && Number.isFinite(hCm) ? Math.round(hCm) : this.groundCm(q.plot, q.u, q.v, grid, host.ground);
    if (hCm !== undefined) q.supported = true;
  }

  private groundCm(plot: number, u: number, v: number, grid: PlotGrid, ground: SimGround): number {
    const d = grid.fromPlotLocal(plot as PlotId, u * 10, v * 10, this.dir2);
    return Math.round(ground.heightAtXYZ(d.x, d.y, d.z) * 100);
  }

  // ---- Validation -----------------------------------------------------------------------------------------------------

  private readonly shellIo = new Float64Array(9);

  /** Validates `this.q` for piece n; null when placeable. `ax..az` = builder (moon-centred), NaN skips reach. */
  private validate(
    n: BuildPieceTuning,
    ignore: number,
    ax: number,
    ay: number,
    az: number,
    host: BuildingHost,
  ): BuildingRejectReason | null {
    const q = this.q;
    const grid = host.grid;
    if (q.plot < 0 || q.plot >= grid.count) return "invalid_target";
    this.poseDir(q.plot, q.u, q.v, q.rot, grid);
    const d = this.dir;
    const cx = d.x;
    const cy = d.y;
    const cz = d.z;
    const halfDiag = 0.5 * Math.sqrt(n.widthM * n.widthM + n.depthM * n.depthM);
    if (!Number.isNaN(ax)) {
      const l = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
      const ex = ax / l - cx;
      const ey = ay / l - cy;
      const ez = az / l - cz;
      if (Math.sqrt(ex * ex + ey * ey + ez * ez) * this.R - halfDiag > this.tuning.reachM) return "out_of_range";
    }
    if (host.noBuildAt(cx, cy, cz, this.tuning.noBuildRadiusM)) return "no_build_zone";
    // Not in the walls or on the floors of the home base.
    const shell = host.ground.obstacles?.shell;
    if (shell !== undefined && shell !== null) {
      const io = this.shellIo;
      io[0] = cx;
      io[1] = cy;
      io[2] = cz;
      io[3] = this.head.x;
      io[4] = this.head.y;
      io[5] = this.head.z;
      io[6] = n.widthM / 2;
      io[7] = n.depthM / 2;
      io[8] = q.h / 100;
      if (shell.blocksBuild(io)) return "no_build_zone";
    }
    if (!q.supported) {
      // Ground placement: terrain rise across the footprint corners.
      const c = this.cos24[q.rot]!;
      const s = this.sin24[q.rot]!;
      let lo = Infinity;
      let hi = -Infinity;
      for (let k = 0; k < 4; k++) {
        const ox = (k & 1 ? 0.5 : -0.5) * n.widthM;
        const oy = (k & 2 ? 0.5 : -0.5) * n.depthM;
        const gu = q.u + (ox * c + oy * s) * 100;
        const gv = q.v + (-ox * s + oy * c) * 100;
        const g = this.groundCm(q.plot, gu, gv, grid, host.ground);
        if (g < lo) lo = g;
        if (g > hi) hi = g;
      }
      if (hi - lo > BUILDING_TECH.maxSlopeRiseM * 100 && n.category !== "post") return "too_steep";
    }
    if (this.count >= this.tuning.maxStructures && ignore < 0) return "cap_reached";
    return this.collides(n, ignore, cx, cy, cz, grid) ? "collision" : null;
  }

  private collides(n: BuildPieceTuning, ignore: number, cx: number, cy: number, cz: number, grid: PlotGrid): boolean {
    const q = this.q;
    const pad = BUILDING_TECH.collisionPadM;
    const nHalf = 0.5 * Math.sqrt(n.widthM * n.widthM + n.depthM * n.depthM);
    const h0 = q.h;
    const h1 = q.h + Math.round(n.heightM * 100);
    for (let j = 0; j < this.high; j++) {
      if (this.sActive[j] !== 1 || j === ignore) continue;
      const pj = this.tuning.pieces[this.sKind[j]!]!;
      if (pj.thin !== n.thin) continue;
      const dx = this.sUx[j]! - cx;
      const dy = this.sUy[j]! - cy;
      const dz = this.sUz[j]! - cz;
      const jHalf = 0.5 * Math.sqrt(pj.widthM * pj.widthM + pj.depthM * pj.depthM);
      const reach = (nHalf + jHalf) / this.R;
      if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
      const j0 = this.sH[j]!;
      const j1 = j0 + Math.round(pj.heightM * 100);
      if (Math.min(h1, j1) - Math.max(h0, j0) <= pad * 100) continue;
      this.slotIn(j, q.plot, grid);
      const du = (this.loc.u - q.u) / 100;
      const dv = (this.loc.v - q.v) / 100;
      if (n.snap === SNAP_HEX && pj.snap === SNAP_HEX) {
        const r = (n.depthM + pj.depthM) / 2 - pad;
        if (du * du + dv * dv < r * r) return true;
        continue;
      }
      if (
        obbOverlap(
          du,
          dv,
          this.cos24[this.sRot[j]!]!,
          this.sin24[this.sRot[j]!]!,
          pj.widthM / 2 - pad,
          pj.depthM / 2 - pad,
          this.cos24[q.rot]!,
          this.sin24[q.rot]!,
          n.widthM / 2 - pad,
          n.depthM / 2 - pad,
        )
      ) {
        return true;
      }
    }
    return false;
  }

  // ---- Preview / place / shift / reclaim / finish ---------------------------------------------------------------------

  /** Ghost preview of a placement (snapped pose and validity). Never mutates state. */
  preview(
    pieceId: string,
    plot: number,
    u: number,
    v: number,
    rot: number,
    hCm: number | undefined,
    snap: boolean,
    ax: number,
    ay: number,
    az: number,
    actor: number,
    host: BuildingHost,
    out: BuildPreviewReadout,
  ): void {
    const n = this.tuning.piece(pieceId);
    out.valid = false;
    out.snapped = false;
    if (n === undefined) {
      out.code = "unknown_piece";
      return;
    }
    this.ensure();
    this.resolve(n, plot, u, v, rot, hCm, snap, -1, host);
    const code = this.validate(n, -1, ax, ay, az, host);
    const q = this.q;
    out.valid = code === null;
    out.code = code ?? "";
    out.snapped = q.snapped;
    out.plotId = q.plot;
    out.uCm = q.u;
    out.vCm = q.v;
    out.rot = q.rot;
    out.hCm = q.h;
    const r = this.R + q.h / 100;
    out.x = this.dir.x * r;
    out.y = this.dir.y * r;
    out.z = this.dir.z * r;
    out.fx = this.head.x;
    out.fy = this.head.y;
    out.fz = this.head.z;
    out.priceLm = n.priceLm;
    out.settleS = this.settleTicksFor(n, actor, host) / this.tuning.tickHz;
  }

  private settleTicksFor(n: BuildPieceTuning, actor: number, host: BuildingHost): number {
    const q = this.q;
    if (q.supported || n.category === "post") return 0;
    const plot = host.grid.plotAt(this.dir);
    if (!host.isDusty(plot)) return 0;
    const rate = host.areaRateM2s(actor);
    const s = rate > 0 ? Math.min(BUILDING_TECH.settleMaxS, (n.widthM * n.depthM) / rate) : BUILDING_TECH.settleMaxS;
    return Math.max(1, Math.ceil(s * this.tuning.tickHz));
  }

  /**
   * Places `pieceId` (payment is the caller's: `priceLm` is recorded as paid). Returns the structure id, or -1 with
   * `lastReject` set.
   */
  place(
    pieceId: string,
    plot: number,
    u: number,
    v: number,
    rot: number,
    hCm: number | undefined,
    snap: boolean,
    finish: number,
    tint: number,
    actor: number,
    actorTemp: boolean,
    ax: number,
    ay: number,
    az: number,
    priceLm: number,
    tick: number,
    host: BuildingHost,
    mirror = false,
  ): number {
    const n = this.tuning.piece(pieceId);
    if (n === undefined) return this.reject("unknown_piece");
    this.ensure();
    this.resolve(n, plot, u, v, rot, hCm, snap, -1, host);
    const code = this.validate(n, -1, ax, ay, az, host);
    if (code !== null) return this.reject(code);
    let k = -1;
    for (let i = 0; i < this.tuning.maxStructures; i++) {
      if (this.sActive[i] !== 1) {
        k = i;
        break;
      }
    }
    if (k < 0) return this.reject("cap_reached");
    const settle = this.settleTicksFor(n, actor, host);
    this.writeSlot(
      k,
      n.code,
      this.q,
      this.finishOf(n, finish),
      clamp(tint | 0, 0, 35),
      actor,
      actorTemp,
      priceLm,
      host,
    );
    this.sMirror[k] = mirror ? 1 : 0;
    if (settle > 0) {
      this.sState[k] = ST_SETTLING;
      this.sLeft[k] = settle;
      this.sTotal[k] = settle;
      this.settling++;
    }
    this.digest = (this.digest + this.recHash(k)) | 0;
    const sid = this.structureId(k);
    this.emitLocal("building.placed", {
      tick,
      structureId: sid,
      pieceId: n.id,
      plotId: host.grid.plotAt(this.dir),
      actorSlot: actor >= 0 ? actor : null,
      costLm: priceLm,
      settleTicks: settle,
      snapped: this.q.snapped,
    });
    return sid;
  }

  private finishOf(n: BuildPieceTuning, finish: number): number {
    const f = finish | 0;
    return f >= 0 && f < 8 && ((n.finishMask >> f) & 1) === 1 ? f : 0;
  }

  private reject(code: BuildingRejectReason): number {
    this.lastReject = code;
    this.counters.rejected++;
    return -1;
  }

  private writeSlot(
    k: number,
    kind: number,
    q: Pose,
    finish: number,
    tint: number,
    actor: number,
    temp: boolean,
    paid: number,
    host: BuildingHost,
  ): void {
    this.sActive[k] = 1;
    this.sKind[k] = kind;
    this.sFinish[k] = finish;
    this.sTint[k] = tint;
    this.sMirror[k] = 0;
    this.sAuthor[k] = actor >= 0 && actor < 8 ? actor : -1;
    this.sAuthorTemp[k] = temp ? 1 : 0;
    this.sPaid[k] = Math.max(0, Math.round(paid));
    this.sState[k] = ST_BUILT;
    this.sLeft[k] = 0;
    this.sTotal[k] = 0;
    this.setPose(k, q.plot, q.u, q.v, q.rot, q.h, host.grid);
    if (k >= this.high) this.high = k + 1;
    this.count++;
    this.dirty = true;
  }

  private setPose(k: number, plot: number, u: number, v: number, rot: number, h: number, grid: PlotGrid): void {
    this.sPlot[k] = plot;
    this.sU[k] = u;
    this.sV[k] = v;
    this.sRot[k] = rot;
    this.sH[k] = h;
    this.poseDir(plot, u, v, rot, grid);
    const d = this.dir;
    this.sUx[k] = d.x;
    this.sUy[k] = d.y;
    this.sUz[k] = d.z;
    const r = this.R + h / 100;
    this.sX[k] = d.x * r;
    this.sY[k] = d.y * r;
    this.sZ[k] = d.z * r;
    this.sFx[k] = this.head.x;
    this.sFy[k] = this.head.y;
    this.sFz[k] = this.head.z;
  }

  /** Reposition: moves a piece (new footprint settles). Returns null or the reject reason. */
  shift(
    structureId: number,
    plot: number,
    u: number,
    v: number,
    rot: number,
    hCm: number | undefined,
    snap: boolean,
    actor: number,
    ax: number,
    ay: number,
    az: number,
    tick: number,
    host: BuildingHost,
  ): BuildingRejectReason | null {
    const k = this.slotOf(structureId);
    if (k < 0) return "unknown_structure";
    const n = this.tuning.pieces[this.sKind[k]!]!;
    this.resolve(n, plot, u, v, rot, hCm, snap, k, host);
    const code = this.validate(n, k, ax, ay, az, host);
    if (code !== null) {
      this.counters.rejected++;
      return code;
    }
    this.digest = (this.digest - this.recHash(k)) | 0;
    const q = this.q;
    this.setPose(k, q.plot, q.u, q.v, q.rot, q.h, host.grid);
    if (this.sState[k] === ST_SETTLING) this.settling--;
    this.sState[k] = ST_BUILT;
    this.sLeft[k] = 0;
    const settle = this.settleTicksFor(n, actor, host);
    if (settle > 0) {
      this.sState[k] = ST_SETTLING;
      this.sLeft[k] = settle;
      this.sTotal[k] = settle;
      this.settling++;
    }
    this.digest = (this.digest + this.recHash(k)) | 0;
    this.emitLocal("building.shifted", {
      tick,
      structureId,
      actorSlot: actor >= 0 ? actor : null,
      settleTicks: settle,
    });
    return null;
  }

  /** Reclaim: removes the piece. Returns the refund (price paid), or -1 for an unknown structure. */
  remove(structureId: number, actor: number, tick: number, revert = false): number {
    const k = this.slotOf(structureId);
    if (k < 0) return -1;
    this.digest = (this.digest - this.recHash(k)) | 0;
    const refund = this.sPaid[k]!;
    if (this.sState[k] === ST_SETTLING) this.settling--;
    this.sActive[k] = 0;
    this.sState[k] = ST_BUILT;
    this.count--;
    while (this.high > 0 && this.sActive[this.high - 1] !== 1) this.high--;
    this.emitLocal("building.removed", {
      tick,
      structureId,
      pieceId: this.tuning.pieces[this.sKind[k]!]!.id,
      actorSlot: actor >= 0 ? actor : null,
      refundLm: refund,
      revert,
    });
    return refund;
  }

  /** Recolour: finish index (allowed by the piece) and tint. */
  setFinish(
    structureId: number,
    finish: number,
    tint: number | undefined,
    actor: number,
    tick: number,
  ): BuildingRejectReason | null {
    const k = this.slotOf(structureId);
    if (k < 0) return "unknown_structure";
    const n = this.tuning.pieces[this.sKind[k]!]!;
    const f = finish | 0;
    if (!(f >= 0 && f < 8 && ((n.finishMask >> f) & 1) === 1)) return "invalid_target";
    this.digest = (this.digest - this.recHash(k)) | 0;
    this.sFinish[k] = f;
    if (tint !== undefined) this.sTint[k] = clamp(tint | 0, 0, 35);
    this.digest = (this.digest + this.recHash(k)) | 0;
    this.emitLocal("building.finished", {
      tick,
      structureId,
      finishId: this.tuning.finishIds[f] ?? "",
      tint: this.sTint[k]!,
      actorSlot: actor >= 0 ? actor : null,
    });
    return null;
  }

  /** Structure ids authored by `authorSlot` (Incident Report -> Revert). Allocates (rare). */
  authoredBy(authorSlot: number): number[] {
    const out: number[] = [];
    for (let k = 0; k < this.high; k++)
      if (this.sActive[k] === 1 && this.sAuthor[k] === authorSlot) out.push(this.structureId(k));
    return out;
  }

  // ---- Step (Settle) ----------------------------------------------------------------------------------------------

  step(tick: number, host: BuildingHost): void {
    if (this.settling === 0) return;
    for (let k = 0; k < this.high; k++) {
      if (this.sActive[k] !== 1 || this.sState[k] !== ST_SETTLING) continue;
      const left = this.sLeft[k]! - 1;
      this.sLeft[k] = left;
      if (left > 0) continue;
      this.digest = (this.digest - this.recHash(k)) | 0;
      this.sState[k] = ST_BUILT;
      this.settling--;
      this.digest = (this.digest + this.recHash(k)) | 0;
      this.settleFootprint(k, tick, host);
    }
  }

  private settleFootprint(k: number, tick: number, host: BuildingHost): void {
    const n = this.tuning.pieces[this.sKind[k]!]!;
    const c = this.cos24[this.sRot[k]!]!;
    const s = this.sin24[this.sRot[k]!]!;
    const half = (n.depthM / 2) * 1000;
    const u = this.sU[k]! * 10;
    const v = this.sV[k]! * 10;
    const author = this.sAuthor[k]!;
    const st = this.stroke;
    st.anchor = this.sPlot[k]! as PlotId;
    st.startUMm = Math.round(u - s * half);
    st.startVMm = Math.round(v - c * half);
    st.endUMm = Math.round(u + s * half);
    st.endVMm = Math.round(v + c * half);
    st.widthCm = clamp(Math.round(n.widthM * 100), 1, 1023);
    st.depth16 = STROKE_DEPTH16_MAX;
    st.toolCode = host.toolCodeOf(author);
    st.tick = tick as Tick;
    st.actorSlot = author >= 0 ? author : STROKE_NON_PLAYER_ACTOR_SLOT_MIN;
    st.inputSeq = 0;
    const mg = host.settleStroke(st, tick);
    const grams = Math.floor(mg / 1000);
    const lm = grams > 0 ? host.paySettle(author, grams, tick) : 0;
    this.emitLocal("building.settled", {
      tick,
      structureId: this.structureId(k),
      actorSlot: author >= 0 ? author : null,
      grams,
      lm,
    });
  }

  // ---- Read-outs ------------------------------------------------------------------------------------------------------

  /** Read-out slot bound (iterate 0 .. slots - 1; empty slots return false). */
  get slots(): number {
    return this.high;
  }

  structureReadout(k: number, out: StructureReadout): boolean {
    if (!this.allocated || k < 0 || k >= this.high || this.sActive[k] !== 1) return false;
    const n = this.tuning.pieces[this.sKind[k]!]!;
    out.structureId = this.structureId(k);
    out.pieceId = n.id;
    out.category = n.category;
    out.finish = this.sFinish[k]!;
    out.finishId = this.tuning.finishIds[this.sFinish[k]!] ?? "";
    out.tint = this.sTint[k]!;
    out.mirror = this.sMirror[k] === 1;
    out.x = this.sX[k]!;
    out.y = this.sY[k]!;
    out.z = this.sZ[k]!;
    out.fx = this.sFx[k]!;
    out.fy = this.sFy[k]!;
    out.fz = this.sFz[k]!;
    out.ux = this.sUx[k]!;
    out.uy = this.sUy[k]!;
    out.uz = this.sUz[k]!;
    out.widthM = n.widthM;
    out.depthM = n.depthM;
    out.heightM = n.heightM;
    out.plotId = this.sPlot[k]!;
    out.uCm = this.sU[k]!;
    out.vCm = this.sV[k]!;
    out.rot = this.sRot[k]!;
    out.hCm = this.sH[k]!;
    const settling = this.sState[k] === ST_SETTLING;
    out.state = settling ? "settling" : "built";
    out.settle01 = settling && this.sTotal[k]! > 0 ? 1 - this.sLeft[k]! / this.sTotal[k]! : 1;
    out.authorSlot = this.sAuthor[k]!;
    out.paidLm = this.sPaid[k]!;
    return true;
  }

  summary(out: BuildingSummaryReadout): void {
    out.structures = this.count;
    out.capacity = this.tuning.maxStructures;
    out.settling = this.settling;
    let v = 0;
    for (let k = 0; k < this.high; k++) if (this.sActive[k] === 1) v += this.sPaid[k]!;
    out.valueLm = v;
  }

  /** Nearest structure whose footprint centre lies within `reachM` of moon-centred (x, y, z) (Reclaim aim); -1. */
  structureNear(x: number, y: number, z: number, reachM: number): number {
    let best = -1;
    let bestD = reachM;
    for (let k = 0; k < this.high; k++) {
      if (this.sActive[k] !== 1) continue;
      const dx = this.sX[k]! - x;
      const dy = this.sY[k]! - y;
      const dz = this.sZ[k]! - z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d <= bestD) {
        bestD = d;
        best = k;
      }
    }
    return best >= 0 ? this.structureId(best) : -1;
  }

  // ---- Hash / save ----------------------------------------------------------------------------------------------------

  private recHash(k: number): number {
    let x = Math.imul(k + 1, 0x9e3779b1);
    x = Math.imul(
      x ^ (this.sKind[k]! | (this.sRot[k]! << 16) | (this.sFinish[k]! << 21) | (this.sState[k]! << 24)),
      0x85ebca6b,
    );
    x = Math.imul(x ^ this.sPlot[k]!, 0xc2b2ae35);
    x = Math.imul(x ^ ((this.sU[k]! & 0xffff) | (this.sV[k]! << 16)), 0x27d4eb2f);
    x = Math.imul(x ^ this.sH[k]!, 0x165667b1);
    x = Math.imul(x ^ (this.sTint[k]! | ((this.sAuthor[k]! & 0xff) << 8) | (this.sPaid[k]! << 16)), 0x9e3779b1);
    return x ^ (x >>> 15);
  }

  hash(h: Fnv1a32): void {
    h.int(0x62000000 | (this.count & 0xffff));
    h.int(this.digest);
    if (this.settling === 0) return;
    for (let k = 0; k < this.high; k++) {
      if (this.sActive[k] === 1 && this.sState[k] === ST_SETTLING) {
        h.int(k);
        h.int(this.sLeft[k]!);
      }
    }
  }

  /**
   * META data keys (`zb:<group>:<chunk>`). Record per slot (`-` = empty): flags (b36: same plot / same height / finish /
   * paid differs / settling), kind 2, [plot 4], u 3, v 3, rot 1, [h 4], [finish 1 + tint 1], author 1, [paid 3],
   * [settle ticks 3]. Records past `maxKeys` are dropped (counted).
   */
  captureKeys(maxKeys: number): Record<string, number> {
    const out: Record<string, number> = {};
    if (this.count === 0 || maxKeys <= 0) return out;
    const t = this.tuning;
    let str = "";
    let prevPlot = -1;
    let prevH = Number.NaN;
    const maxChars = maxKeys * BUILDING_SAVE_CHUNK;
    for (let k = 0; k < this.high; k++) {
      let rec: string;
      if (this.sActive[k] !== 1) rec = EMPTY;
      else {
        const n = t.pieces[this.sKind[k]!]!;
        let fl = 0;
        if (this.sPlot[k] === prevPlot) fl |= RF_SAME_PLOT;
        if (this.sH[k] === prevH) fl |= RF_SAME_H;
        if (this.sFinish[k] !== 0 || this.sTint[k] !== 0 || this.sMirror[k] === 1) fl |= RF_FINISH;
        if (this.sPaid[k] !== n.priceLm) fl |= RF_PAID;
        if (this.sState[k] === ST_SETTLING) fl |= RF_SETTLING;
        const author = this.sAuthor[k]! < 0 ? 35 : this.sAuthor[k]! + (this.sAuthorTemp[k] === 1 ? 8 : 0);
        rec =
          b36(fl, 1) +
          b36(this.sKind[k]!, 2) +
          (fl & RF_SAME_PLOT ? "" : b36(this.sPlot[k]!, 4)) +
          b36(this.sU[k]! + 2047, 3) +
          b36(this.sV[k]! + 2047, 3) +
          b36(this.sRot[k]!, 1) +
          (fl & RF_SAME_H ? "" : b36(this.sH[k]! + H_OFFSET_CM, 4)) +
          // Finish char: finish 0..7, +8 when mirrored (additive; older saves never set bit 3).
          (fl & RF_FINISH ? b36(this.sFinish[k]! + (this.sMirror[k] === 1 ? 8 : 0), 1) + b36(this.sTint[k]!, 1) : "") +
          b36(author, 1) +
          (fl & RF_PAID ? b36(Math.min(this.sPaid[k]!, 46655), 3) : "") +
          (fl & RF_SETTLING ? b36(Math.min(this.sLeft[k]!, 46655), 3) : "");
        prevPlot = this.sPlot[k]!;
        prevH = this.sH[k]!;
      }
      if (str.length + rec.length > maxChars) {
        for (let r = k; r < this.high; r++) if (this.sActive[r] === 1) this.counters.saveRecordsDropped++;
        break;
      }
      str += rec;
    }
    for (let g = 0; g * BUILDING_SAVE_CHUNK < str.length; g++) {
      const chunk = str.slice(g * BUILDING_SAVE_CHUNK, (g + 1) * BUILDING_SAVE_CHUNK);
      out[`${BUILDING_SAVE_KEY_PREFIX}${b36(g, g < 1296 ? 2 : 3)}:${chunk}`] = chunk.length;
    }
    return out;
  }

  /**
   * STRUCTURES save section (decoded form): every placed piece, `structureId` = base + slot (holes keep their slot).
   * `ownerSlot` = author (0 .. 7) + 8 for a Temp's piece, 31 = none. The paid price and a running Settle are not part
   * of the section: restore sets paid = list price and the piece built.
   */
  captureSection(): SaveStructuresSection {
    const structures: SaveStructureRecord[] = [];
    const t = this.tuning;
    for (let k = 0; k < this.high && structures.length < SAVE_STRUCTURES_MAX; k++) {
      if (this.sActive[k] !== 1) continue;
      const author = this.sAuthor[k]!;
      structures.push({
        structureId: BUILDING_STRUCTURE_ID_BASE + k,
        pieceId: t.pieces[this.sKind[k]!]!.id,
        plotId: this.sPlot[k]!,
        localCm: [this.sU[k]!, this.sV[k]!],
        rotStep: this.sRot[k]!,
        finish: this.sFinish[k]!,
        ownerSlot: author < 0 ? 31 : author + (this.sAuthorTemp[k] === 1 ? 8 : 0),
        hCm: clamp(this.sH[k]!, -100_000, 1_000_000),
        tint: this.sTint[k]!,
        mirror: this.sMirror[k] === 1,
      });
    }
    return { schemaVersion: SAVE_STRUCTURES_SECTION_VERSION, structures };
  }

  /** Restores from a STRUCTURES section (replaces everything). Returns the rejected record count. */
  restoreSection(section: SaveStructuresSection, grid: PlotGrid): number {
    this.reset();
    if (section.structures.length === 0) return 0;
    this.ensure();
    const t = this.tuning;
    const q = this.q;
    let rejected = 0;
    for (const r of section.structures) {
      const k = r.structureId - BUILDING_STRUCTURE_ID_BASE;
      const n = t.piece(r.pieceId);
      if (n === undefined || !(k >= 0 && k < t.maxStructures) || this.sActive[k] === 1 || r.plotId >= grid.count) {
        rejected++;
        continue;
      }
      q.plot = r.plotId;
      q.u = r.localCm[0];
      q.v = r.localCm[1];
      q.rot = r.rotStep;
      q.h = r.hCm ?? 0;
      const owner = r.ownerSlot;
      this.sActive[k] = 1;
      this.sKind[k] = n.code;
      this.sFinish[k] = r.finish & 7;
      this.sTint[k] = r.tint;
      this.sMirror[k] = r.mirror ? 1 : 0;
      this.sAuthor[k] = owner === 31 ? -1 : owner & 7;
      this.sAuthorTemp[k] = owner !== 31 && owner & 8 ? 1 : 0;
      this.sPaid[k] = n.priceLm;
      this.sState[k] = ST_BUILT;
      this.sLeft[k] = 0;
      this.sTotal[k] = 0;
      this.setPose(k, q.plot, q.u, q.v, q.rot, q.h, grid);
      if (k >= this.high) this.high = k + 1;
      this.count++;
      this.digest = (this.digest + this.recHash(k)) | 0;
    }
    this.counters.restoreRejected += rejected;
    this.dirty = this.count > 0;
    return rejected;
  }

  reset(): void {
    if (this.allocated) {
      this.sActive.fill(0);
      this.sState.fill(0);
    }
    this.count = 0;
    this.settling = 0;
    this.high = 0;
    this.digest = 0;
    this.dirty = false;
  }

  /** Restores from validated META (consumes `zb:` keys from `gear`). Returns the rejected record count. */
  restoreKeys(gear: Record<string, number>, grid: PlotGrid): number {
    this.reset();
    const chunks: string[] = [];
    for (const key of Object.keys(gear)) {
      if (!key.startsWith(BUILDING_SAVE_KEY_PREFIX)) continue;
      delete gear[key];
      const body = key.slice(BUILDING_SAVE_KEY_PREFIX.length);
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
    this.ensure();
    const t = this.tuning;
    let p = 0;
    const take = (n: number): number => {
      if (p + n > str.length) return -1;
      const v = unb36(str.slice(p, p + n));
      p += n;
      return v;
    };
    let k = 0;
    let prevPlot = -1;
    let prevH = 0;
    let rejected = 0;
    const q = this.q;
    while (p < str.length && k < t.maxStructures) {
      if (str[p] === EMPTY) {
        p++;
        k++;
        continue;
      }
      const fl = take(1);
      const kind = take(2);
      const plot = fl >= 0 && fl & RF_SAME_PLOT ? prevPlot : take(4);
      const u = take(3);
      const v = take(3);
      const rot = take(1);
      const hRaw = fl >= 0 && fl & RF_SAME_H ? prevH + H_OFFSET_CM : take(4);
      const finish = fl & RF_FINISH ? take(1) : 0;
      const tint = fl & RF_FINISH ? take(1) : 0;
      const author = take(1);
      const n = kind >= 0 ? t.pieces[kind] : undefined;
      const paid = fl & RF_PAID ? take(3) : (n?.priceLm ?? 0);
      const left = fl & RF_SETTLING ? take(3) : 0;
      if (
        fl < 0 ||
        n === undefined ||
        plot < 0 ||
        plot >= grid.count ||
        u < 0 ||
        v < 0 ||
        rot < 0 ||
        rot > 23 ||
        hRaw < 0 ||
        finish < 0 ||
        tint < 0 ||
        author < 0 ||
        paid < 0 ||
        left < 0
      ) {
        rejected++;
        break;
      }
      q.plot = plot;
      q.u = u - 2047;
      q.v = v - 2047;
      q.rot = rot;
      q.h = hRaw - H_OFFSET_CM;
      const a = author === 35 ? -1 : author & 7;
      this.sActive[k] = 1;
      this.sKind[k] = n.code;
      this.sFinish[k] = finish & 7;
      this.sTint[k] = tint;
      this.sMirror[k] = (finish & 8) !== 0 ? 1 : 0;
      this.sAuthor[k] = a;
      this.sAuthorTemp[k] = author !== 35 && author & 8 ? 1 : 0;
      this.sPaid[k] = paid;
      this.sState[k] = left > 0 ? ST_SETTLING : ST_BUILT;
      this.sLeft[k] = left;
      this.sTotal[k] = left;
      if (left > 0) this.settling++;
      this.setPose(k, q.plot, q.u, q.v, q.rot, q.h, grid);
      if (k >= this.high) this.high = k + 1;
      this.count++;
      this.digest = (this.digest + this.recHash(k)) | 0;
      prevPlot = plot;
      prevH = q.h;
      k++;
    }
    this.counters.restoreRejected += rejected;
    this.dirty = this.count > 0;
    return rejected;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 2D OBB overlap (separating axis). Box A at (dx, dy) relative to box B at the origin; each box rotated by its
 * (cos, sin) of the 15 degree step; half extents along its right (w) and forward (d) axes.
 */
function obbOverlap(
  dx: number,
  dy: number,
  ca: number,
  sa: number,
  aw: number,
  ad: number,
  cb: number,
  sb: number,
  bw: number,
  bd: number,
): boolean {
  if (aw <= 0 || ad <= 0 || bw <= 0 || bd <= 0) return false;
  // Axes in (u, v): right = (c, -s), forward = (s, c).
  const ax = [ca, -sa, sa, ca, cb, -sb, sb, cb];
  for (let i = 0; i < 4; i++) {
    const nx = ax[i * 2]!;
    const ny = ax[i * 2 + 1]!;
    const dist = Math.abs(dx * nx + dy * ny);
    const ra = aw * Math.abs(ca * nx - sa * ny) + ad * Math.abs(sa * nx + ca * ny);
    const rb = bw * Math.abs(cb * nx - sb * ny) + bd * Math.abs(sb * nx + cb * ny);
    if (dist >= ra + rb) return false;
  }
  return true;
}
