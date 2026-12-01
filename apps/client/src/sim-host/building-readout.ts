// Building (Assembly Gun) read-outs across the Solo worker boundary (M2-W8 client wiring): flat number arrays at 10 Hz
// (placed structures, summary, ghost preview), the worker-side aim -> plot-local conversion, and the translation of the
// client's aim-based build intents into the sim's plot-local `build_*` intents. The main thread never needs the plot grid:
// it sends a moon-centred aim point and the worker resolves plot / local cm.
//
// Client intents (sent through RoomHost.sendIntent, handled by worker-core before the generic path):
//   build_preview  { seq, pieceId, aim:[x,y,z], rot, snap, quantCm }   -> read back in `bldPreview` (no sim state change)
//   build_place_at { requestId, pieceId, aim, rot, snap, quantCm, finish, tint } -> sim `build_place`
//   build_reclaim_at { requestId, aim }                                 -> sim `build_reclaim` of the nearest piece
//   build_shift_at { requestId, structureId, aim, rot, snap, quantCm }  -> sim `build_shift` (Reposition) to the aimed pose
// Anything else of `BUILDING_INTENT_KINDS` (build_shift / build_finish / build_revert / build_reclaim) goes to the sim as is.

import {
  BUILDING_REJECT_REASONS,
  BuildPreviewReadout,
  BuildingSummaryReadout,
  StructureReadout,
  type BuildingIntentLocal,
  type MoonRoomSim,
} from "@moon-cleanup/sim";
import type { PlotId, RequestId, StructureId } from "@moon-cleanup/shared";

/** `bldStructs`: one placed structure. */
export const BLD_STRUCT_STRIDE = 18;
export const BLD_ID = 0;
/** Index into the Structures-tab piece list (sim `BuildPieceTuning.code`). */
export const BLD_PIECE = 1;
/** Index into build-pieces `finishes`. */
export const BLD_FINISH = 2;
export const BLD_TINT = 3;
export const BLD_PX = 4;
export const BLD_PY = 5;
export const BLD_PZ = 6;
export const BLD_FX = 7;
export const BLD_FY = 8;
export const BLD_FZ = 9;
export const BLD_UX = 10;
export const BLD_UY = 11;
export const BLD_UZ = 12;
/** bit 0: settling. */
export const BLD_FLAGS = 13;
export const BLD_SETTLE01 = 14;
export const BLD_AUTHOR = 15;
export const BLD_PAID = 16;
export const BLD_HEIGHT = 17;
export const BLD_MAX = 4096;

/** `bldSummary`. */
export const BLD_SUM_STRUCTURES = 0;
export const BLD_SUM_CAPACITY = 1;
export const BLD_SUM_SETTLING = 2;
export const BLD_SUM_VALUE_LM = 3;
export const BLD_SUM_LEN = 4;

/** `bldPreview` (empty array = no preview requested). */
export const BLD_PRE_SEQ = 0;
/** bit 0 valid, bit 1 snapped. */
export const BLD_PRE_FLAGS = 1;
/** Index into `BUILDING_REJECT_REASONS`, -1 when valid. */
export const BLD_PRE_CODE = 2;
export const BLD_PRE_PLOT = 3;
export const BLD_PRE_U = 4;
export const BLD_PRE_V = 5;
export const BLD_PRE_ROT = 6;
export const BLD_PRE_H = 7;
export const BLD_PRE_X = 8;
export const BLD_PRE_Y = 9;
export const BLD_PRE_Z = 10;
export const BLD_PRE_FX = 11;
export const BLD_PRE_FY = 12;
export const BLD_PRE_FZ = 13;
export const BLD_PRE_PRICE = 14;
export const BLD_PRE_SETTLE_S = 15;
export const BLD_PRE_LEN = 16;

export const BUILD_PREVIEW_KIND = "build_preview";
export const BUILD_PLACE_AT_KIND = "build_place_at";
export const BUILD_RECLAIM_AT_KIND = "build_reclaim_at";
export const BUILD_SHIFT_AT_KIND = "build_shift_at";
/** Reclaim aim radius (metres from the aim point to a piece's base centre). */
export const BUILD_RECLAIM_AIM_M = 3;

export interface BuildAimIntent {
  readonly kind: string;
  readonly seq?: number;
  readonly requestId?: string;
  /** `build_shift_at`: the piece to move. */
  readonly structureId?: number;
  readonly pieceId?: string;
  readonly aim?: readonly number[];
  readonly rot?: number;
  readonly snap?: boolean;
  /** Client-side quantisation of the aim in plot-local cm (0 = leave to the sim lattice). */
  readonly quantCm?: number;
  readonly finish?: number;
  readonly tint?: number;
}

/** Message fields this module fills (a subset of `SimReadoutMessage`). */
export interface BuildingReadoutFields {
  bldStructs?: number[];
  bldSummary?: number[];
  bldPreview?: number[];
}

export function isBuildAimKind(kind: string): boolean {
  return (
    kind === BUILD_PREVIEW_KIND ||
    kind === BUILD_PLACE_AT_KIND ||
    kind === BUILD_RECLAIM_AT_KIND ||
    kind === BUILD_SHIFT_AT_KIND
  );
}

const dirScratch = { x: 0, y: 1, z: 0 };
const localScratch = { u: 0, v: 0 };

/** Plot and plot-local cm of a moon-centred point; null when the point is degenerate. */
function aimToPlot(
  sim: MoonRoomSim,
  aim: readonly number[],
  quantCm: number,
  out: { plot: number; u: number; v: number },
): boolean {
  const x = aim[0] ?? 0;
  const y = aim[1] ?? 0;
  const z = aim[2] ?? 0;
  const l = Math.hypot(x, y, z);
  if (!(l > 1)) return false;
  const d = dirScratch;
  d.x = x / l;
  d.y = y / l;
  d.z = z / l;
  const grid = sim.world.grid;
  const plot = grid.plotAt(d as never);
  const loc = grid.toPlotLocal(plot, d as never, localScratch);
  let u = loc.u / 10;
  let v = loc.v / 10;
  if (quantCm > 0) {
    u = Math.round(u / quantCm) * quantCm;
    v = Math.round(v / quantCm) * quantCm;
  }
  out.plot = plot as number;
  // The sim clamps plot-local cm to +-2047 (+-20.47 m) too; clamping here keeps the ghost and the placed pose identical.
  out.u = Math.max(-2047, Math.min(2047, Math.round(u)));
  out.v = Math.max(-2047, Math.min(2047, Math.round(v)));
  return true;
}

const aimOut = { plot: 0, u: 0, v: 0 };

/**
 * Translates a client aim-based intent into the sim's `build_place` / `build_reclaim` intent; null when it cannot be
 * resolved (the caller reports `invalid_target`). `build_preview` is not translated (see `BuildingReadoutSampler`).
 */
export function resolveBuildIntent(sim: MoonRoomSim, intent: BuildAimIntent): BuildingIntentLocal | null {
  const requestId = (intent.requestId ?? "") as RequestId;
  if (intent.kind === BUILD_PLACE_AT_KIND) {
    if (intent.pieceId === undefined || intent.aim === undefined) return null;
    if (!aimToPlot(sim, intent.aim, intent.quantCm ?? 0, aimOut)) return null;
    return {
      kind: "build_place",
      requestId,
      pieceId: intent.pieceId,
      plotId: aimOut.plot as PlotId,
      local: [aimOut.u, aimOut.v],
      rot: intent.rot ?? 0,
      finish: intent.finish ?? 0,
      tint: intent.tint ?? 0,
      snap: intent.snap !== false,
    };
  }
  if (intent.kind === BUILD_SHIFT_AT_KIND) {
    if (intent.structureId === undefined || intent.aim === undefined) return null;
    if (!aimToPlot(sim, intent.aim, intent.quantCm ?? 0, aimOut)) return null;
    return {
      kind: "build_shift",
      requestId,
      structureId: intent.structureId as StructureId,
      plotId: aimOut.plot as PlotId,
      local: [aimOut.u, aimOut.v],
      rot: intent.rot ?? 0,
      snap: intent.snap !== false,
    };
  }
  if (intent.kind === BUILD_RECLAIM_AT_KIND) {
    if (intent.aim === undefined) return null;
    const sid = sim.building.structureNear(
      intent.aim[0] ?? 0,
      intent.aim[1] ?? 0,
      intent.aim[2] ?? 0,
      BUILD_RECLAIM_AIM_M,
    );
    if (sid < 0) return null;
    return { kind: "build_reclaim", requestId, structureId: sid as StructureId };
  }
  return null;
}

interface PreviewRequest {
  seq: number;
  pieceId: string;
  aimX: number;
  aimY: number;
  aimZ: number;
  rot: number;
  snap: boolean;
  quantCm: number;
}

/** Worker half: fills the building arrays of the 10 Hz read-out message (reused arrays, no allocation once warm). */
export class BuildingReadoutSampler {
  private readonly structure = new StructureReadout();
  private readonly summary = new BuildingSummaryReadout();
  private readonly preview = new BuildPreviewReadout();
  private request: PreviewRequest | null = null;

  /** `build_preview` intent (an empty `pieceId` clears the preview). */
  setPreviewRequest(intent: BuildAimIntent): void {
    if (intent.pieceId === undefined || intent.pieceId === "" || intent.aim === undefined) {
      this.request = null;
      return;
    }
    this.request = {
      seq: intent.seq ?? 0,
      pieceId: intent.pieceId,
      aimX: intent.aim[0] ?? 0,
      aimY: intent.aim[1] ?? 0,
      aimZ: intent.aim[2] ?? 0,
      rot: intent.rot ?? 0,
      snap: intent.snap !== false,
      quantCm: intent.quantCm ?? 0,
    };
  }

  clear(): void {
    this.request = null;
  }

  sample(sim: MoonRoomSim, slot: number, m: BuildingReadoutFields): void {
    const structs = m.bldStructs ?? (m.bldStructs = []);
    const sum = m.bldSummary ?? (m.bldSummary = []);
    const pre = m.bldPreview ?? (m.bldPreview = []);
    const B = sim.building;
    if (B.count === 0) {
      structs.length = 0;
      sum.length = 0;
    } else {
      const sr = this.structure;
      let n = 0;
      const slots = sim.buildingStructureSlots;
      for (let k = 0; k < slots && n < BLD_MAX; k++) {
        if (!sim.buildingStructureReadout(k, sr)) continue;
        const o = n * BLD_STRUCT_STRIDE;
        structs[o + BLD_ID] = sr.structureId;
        structs[o + BLD_PIECE] = B.tuning.piece(sr.pieceId)?.code ?? -1;
        structs[o + BLD_FINISH] = sr.finish;
        structs[o + BLD_TINT] = sr.tint;
        structs[o + BLD_PX] = sr.x;
        structs[o + BLD_PY] = sr.y;
        structs[o + BLD_PZ] = sr.z;
        structs[o + BLD_FX] = sr.fx;
        structs[o + BLD_FY] = sr.fy;
        structs[o + BLD_FZ] = sr.fz;
        structs[o + BLD_UX] = sr.ux;
        structs[o + BLD_UY] = sr.uy;
        structs[o + BLD_UZ] = sr.uz;
        structs[o + BLD_FLAGS] = sr.state === "settling" ? 1 : 0;
        structs[o + BLD_SETTLE01] = sr.settle01;
        structs[o + BLD_AUTHOR] = sr.authorSlot;
        structs[o + BLD_PAID] = sr.paidLm;
        structs[o + BLD_HEIGHT] = sr.heightM;
        n++;
      }
      structs.length = n * BLD_STRUCT_STRIDE;
      sim.buildingSummary(this.summary);
      const s = this.summary;
      sum[BLD_SUM_STRUCTURES] = s.structures;
      sum[BLD_SUM_CAPACITY] = s.capacity;
      sum[BLD_SUM_SETTLING] = s.settling;
      sum[BLD_SUM_VALUE_LM] = s.valueLm;
      sum.length = BLD_SUM_LEN;
    }
    const r = this.request;
    if (r === null) {
      pre.length = 0;
      return;
    }
    if (!aimToPlot(sim, [r.aimX, r.aimY, r.aimZ], r.quantCm, aimOut)) {
      pre.length = 0;
      return;
    }
    const p = this.preview;
    sim.buildPreview(slot, r.pieceId, aimOut.plot, aimOut.u, aimOut.v, r.rot, undefined, r.snap, p);
    pre[BLD_PRE_SEQ] = r.seq;
    pre[BLD_PRE_FLAGS] = (p.valid ? 1 : 0) | (p.snapped ? 2 : 0);
    pre[BLD_PRE_CODE] = p.valid ? -1 : (BUILDING_REJECT_REASONS as readonly string[]).indexOf(p.code);
    pre[BLD_PRE_PLOT] = p.plotId;
    pre[BLD_PRE_U] = p.uCm;
    pre[BLD_PRE_V] = p.vCm;
    pre[BLD_PRE_ROT] = p.rot;
    pre[BLD_PRE_H] = p.hCm;
    pre[BLD_PRE_X] = p.x;
    pre[BLD_PRE_Y] = p.y;
    pre[BLD_PRE_Z] = p.z;
    pre[BLD_PRE_FX] = p.fx;
    pre[BLD_PRE_FY] = p.fy;
    pre[BLD_PRE_FZ] = p.fz;
    pre[BLD_PRE_PRICE] = p.priceLm;
    pre[BLD_PRE_SETTLE_S] = p.settleS;
    pre.length = BLD_PRE_LEN;
  }
}

/** Reject-code text id of a preview code index (empty when valid / unknown). */
export function previewRejectCode(index: number): string {
  return (BUILDING_REJECT_REASONS as readonly string[])[index] ?? "";
}
