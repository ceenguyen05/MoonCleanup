// Online Assembly Gun glue (RemoteRoomHost): the main-thread counterpart of sim-host/building-readout.ts for a server room.
//
// - Read-outs: the server mirrors the placed structures into Schema `ShiftState.structures` (apps/server shift-structures.ts);
//   `noteState` flattens them into the same `BLD_*` arrays the Solo worker posts (bldStructs / bldSummary), so the building
//   presenter and controller read one shape.
// - Intents: the controller's aim-based intents (`build_place_at`, `build_shift_at`, `build_reclaim_at`) are resolved to
//   plot-local cm with the room's plot grid and sent as the protocol's `build_*` control messages; `build_finish` /
//   `build_revert` go as they are. The server validates (zod, then sim rules) and refuses with `build.rejected` events.
// - Preview: there is no preview wire message yet, so the ghost is OPTIMISTIC: the snapped pose is computed here from the
//   aim and the grid and always reads valid (the server refuses an invalid placement). See the report for the wire id a
//   real server-side preview needs.

import { MESSAGE_CATALOG } from "@moon-cleanup/shared";
import type { IcoPlotGrid } from "@moon-cleanup/world";
import {
  BLD_AUTHOR,
  BLD_FINISH,
  BLD_FLAGS,
  BLD_FX,
  BLD_FY,
  BLD_FZ,
  BLD_HEIGHT,
  BLD_ID,
  BLD_MAX,
  BLD_PAID,
  BLD_PIECE,
  BLD_PRE_CODE,
  BLD_PRE_FLAGS,
  BLD_PRE_FX,
  BLD_PRE_FY,
  BLD_PRE_FZ,
  BLD_PRE_LEN,
  BLD_PRE_PLOT,
  BLD_PRE_PRICE,
  BLD_PRE_ROT,
  BLD_PRE_SEQ,
  BLD_PRE_SETTLE_S,
  BLD_PRE_U,
  BLD_PRE_V,
  BLD_PRE_X,
  BLD_PRE_Y,
  BLD_PRE_Z,
  BLD_PX,
  BLD_PY,
  BLD_PZ,
  BLD_SETTLE01,
  BLD_STRUCT_STRIDE,
  BLD_SUM_CAPACITY,
  BLD_SUM_LEN,
  BLD_SUM_SETTLING,
  BLD_SUM_STRUCTURES,
  BLD_SUM_VALUE_LM,
  BLD_TINT,
  BLD_UX,
  BLD_UY,
  BLD_UZ,
  BUILD_PLACE_AT_KIND,
  BUILD_PREVIEW_KIND,
  BUILD_RECLAIM_AIM_M,
  BUILD_RECLAIM_AT_KIND,
  BUILD_SHIFT_AT_KIND,
  type BuildAimIntent,
} from "../sim-host/building-readout";

type BuildGrid = Pick<IcoPlotGrid, "plotAt" | "toPlotLocal" | "fromPlotLocal" | "frame">;

/** The three flat arrays the building presenter / controller read (same layout as the Solo `HostReadouts`). */
export interface OnlineBuildingReadouts {
  bldStructs: number[];
  bldSummary: number[];
  bldPreview: number[];
}

export interface BuildSend {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

const ROT_STEP_RAD = (Math.PI * 2) / 24;
const PLOT_LOCAL_MAX_CM = 2047;
const SETTLE_CAP = 255;

function isRec(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null;
}

function n(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export class OnlineBuilding {
  readonly readouts: OnlineBuildingReadouts = { bldStructs: [], bldSummary: [], bldPreview: [] };
  private readonly rows: Record<string, unknown>[] = [];
  private readonly dir = { x: 0, y: 1, z: 0 };
  private readonly loc = { u: 0, v: 0 };
  private readonly out = { plot: 0, u: 0, v: 0 };

  constructor(private readonly grid: BuildGrid) {}

  /** One decoded Schema state -> bldStructs / bldSummary. A new array identity only when the content changed. */
  noteState(state: unknown): void {
    if (!isRec(state)) return;
    const map = state["structures"];
    const rows = this.rows;
    rows.length = 0;
    if (isRec(map)) {
      const fe = (map as { forEach?: unknown }).forEach;
      const take = (row: unknown): void => {
        if (rows.length < BLD_MAX && isRec(row)) rows.push(row as Record<string, unknown>);
      };
      if (typeof fe === "function") (fe as (cb: (value: unknown) => void) => void).call(map, take);
      else for (const k of Object.keys(map)) take(map[k]);
    }
    rows.sort((a, b) => n(a["id"]) - n(b["id"]));
    const prev = this.readouts.bldStructs;
    const len = rows.length * BLD_STRUCT_STRIDE;
    let same = prev.length === len;
    const next = same ? prev.slice() : new Array<number>(len);
    let settling = 0;
    let value = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      const o = i * BLD_STRUCT_STRIDE;
      next[o + BLD_ID] = n(r["id"]);
      next[o + BLD_PIECE] = n(r["piece"]);
      next[o + BLD_FINISH] = n(r["finish"]);
      next[o + BLD_TINT] = n(r["tint"]);
      next[o + BLD_PX] = n(r["px"]);
      next[o + BLD_PY] = n(r["py"]);
      next[o + BLD_PZ] = n(r["pz"]);
      next[o + BLD_FX] = n(r["fx"]);
      next[o + BLD_FY] = n(r["fy"]);
      next[o + BLD_FZ] = n(r["fz"]);
      next[o + BLD_UX] = n(r["ux"]);
      next[o + BLD_UY] = n(r["uy"]);
      next[o + BLD_UZ] = n(r["uz"]);
      next[o + BLD_FLAGS] = n(r["flags"]);
      next[o + BLD_SETTLE01] = n(r["settle"]) / SETTLE_CAP;
      next[o + BLD_AUTHOR] = n(r["author"]);
      next[o + BLD_PAID] = n(r["paid"]);
      next[o + BLD_HEIGHT] = n(r["height"]);
      if ((n(r["flags"]) & 1) !== 0) settling++;
      value += n(r["paid"]);
    }
    if (same) {
      for (let i = 0; i < len; i++) {
        if (next[i] !== prev[i]) {
          same = false;
          break;
        }
      }
    }
    if (!same) this.readouts.bldStructs = next;
    const sum = this.readouts.bldSummary;
    if (rows.length === 0) {
      if (sum.length !== 0) this.readouts.bldSummary = [];
      return;
    }
    if (
      sum.length !== BLD_SUM_LEN ||
      sum[BLD_SUM_STRUCTURES] !== rows.length ||
      sum[BLD_SUM_SETTLING] !== settling ||
      sum[BLD_SUM_VALUE_LM] !== value
    ) {
      const s = new Array<number>(BLD_SUM_LEN).fill(0);
      s[BLD_SUM_STRUCTURES] = rows.length;
      s[BLD_SUM_CAPACITY] = BLD_MAX;
      s[BLD_SUM_SETTLING] = settling;
      s[BLD_SUM_VALUE_LM] = value;
      this.readouts.bldSummary = s;
    }
  }

  /** Plot and plot-local cm of a moon-centred aim point (clamped like the sim); false for a degenerate aim. */
  private aimToPlot(aim: readonly number[], quantCm: number): boolean {
    const x = aim[0] ?? 0;
    const y = aim[1] ?? 0;
    const z = aim[2] ?? 0;
    const l = Math.hypot(x, y, z);
    if (!(l > 1)) return false;
    const d = this.dir;
    d.x = x / l;
    d.y = y / l;
    d.z = z / l;
    const plot = this.grid.plotAt(d as never);
    const loc = this.grid.toPlotLocal(plot, d as never, this.loc as never);
    let u = loc.u / 10;
    let v = loc.v / 10;
    if (quantCm > 0) {
      u = Math.round(u / quantCm) * quantCm;
      v = Math.round(v / quantCm) * quantCm;
    }
    this.out.plot = plot as number;
    this.out.u = Math.max(-PLOT_LOCAL_MAX_CM, Math.min(PLOT_LOCAL_MAX_CM, Math.round(u)));
    this.out.v = Math.max(-PLOT_LOCAL_MAX_CM, Math.min(PLOT_LOCAL_MAX_CM, Math.round(v)));
    return true;
  }

  /** Optimistic ghost (see the file header): snapped pose from the aim; empty array clears it. */
  private setPreview(i: BuildAimIntent): void {
    const pre = this.readouts.bldPreview;
    if (i.pieceId === undefined || i.pieceId === "" || i.aim === undefined || !this.aimToPlot(i.aim, i.quantCm ?? 0)) {
      if (pre.length !== 0) this.readouts.bldPreview = [];
      return;
    }
    const { plot, u, v } = this.out;
    const rot = ((Math.round(i.rot ?? 0) % 24) + 24) % 24;
    const d = this.grid.fromPlotLocal(plot as never, u * 10, v * 10, { x: 0, y: 0, z: 0 } as never);
    const f = this.grid.frame(plot as never);
    const c = Math.cos(rot * ROT_STEP_RAD);
    const s = Math.sin(rot * ROT_STEP_RAD);
    let hx = c * f.north.x + s * f.east.x;
    let hy = c * f.north.y + s * f.east.y;
    let hz = c * f.north.z + s * f.east.z;
    const dd = hx * d.x + hy * d.y + hz * d.z;
    hx -= dd * d.x;
    hy -= dd * d.y;
    hz -= dd * d.z;
    const hl = Math.hypot(hx, hy, hz) || 1;
    const r = Math.hypot(i.aim[0] ?? 0, i.aim[1] ?? 0, i.aim[2] ?? 0);
    const p = new Array<number>(BLD_PRE_LEN).fill(0);
    p[BLD_PRE_SEQ] = i.seq ?? 0;
    p[BLD_PRE_FLAGS] = 1 | (i.snap !== false ? 2 : 0);
    p[BLD_PRE_CODE] = -1;
    p[BLD_PRE_PLOT] = plot;
    p[BLD_PRE_U] = u;
    p[BLD_PRE_V] = v;
    p[BLD_PRE_ROT] = rot;
    p[BLD_PRE_X] = d.x * r;
    p[BLD_PRE_Y] = d.y * r;
    p[BLD_PRE_Z] = d.z * r;
    p[BLD_PRE_FX] = hx / hl;
    p[BLD_PRE_FY] = hy / hl;
    p[BLD_PRE_FZ] = hz / hl;
    p[BLD_PRE_PRICE] = 0;
    p[BLD_PRE_SETTLE_S] = 0;
    this.readouts.bldPreview = p;
  }

  private nearestStructure(aim: readonly number[]): number {
    const f = this.readouts.bldStructs;
    let best = -1;
    let bestD = BUILD_RECLAIM_AIM_M;
    for (let o = 0; o + BLD_STRUCT_STRIDE <= f.length; o += BLD_STRUCT_STRIDE) {
      const d = Math.hypot(
        f[o + BLD_PX]! - (aim[0] ?? 0),
        f[o + BLD_PY]! - (aim[1] ?? 0),
        f[o + BLD_PZ]! - (aim[2] ?? 0),
      );
      if (d <= bestD) {
        bestD = d;
        best = f[o + BLD_ID]!;
      }
    }
    return best;
  }

  /**
   * One controller intent -> the control message to send, or null (nothing to send: a preview update, an unresolved aim
   * or a kind that is not a building intent).
   */
  toMessage(intent: Readonly<Record<string, unknown>>): BuildSend | null {
    const i = intent as unknown as BuildAimIntent;
    const requestId = i.requestId ?? "";
    switch (i.kind) {
      case BUILD_PREVIEW_KIND:
        this.setPreview(i);
        return null;
      case BUILD_PLACE_AT_KIND:
        if (i.pieceId === undefined || i.aim === undefined || !this.aimToPlot(i.aim, i.quantCm ?? 0)) return null;
        return {
          type: MESSAGE_CATALOG.BUILD_PLACE.id,
          payload: {
            requestId,
            pieceId: i.pieceId,
            plotId: this.out.plot,
            local: [this.out.u, this.out.v],
            rot: i.rot ?? 0,
            finish: i.finish ?? 0,
            tint: i.tint ?? 0,
            snap: i.snap !== false,
          },
        };
      case BUILD_SHIFT_AT_KIND:
        if (i.structureId === undefined || i.aim === undefined || !this.aimToPlot(i.aim, i.quantCm ?? 0)) return null;
        return {
          type: MESSAGE_CATALOG.BUILD_SHIFT.id,
          payload: {
            requestId,
            structureId: i.structureId,
            plotId: this.out.plot,
            local: [this.out.u, this.out.v],
            rot: i.rot ?? 0,
            snap: i.snap !== false,
          },
        };
      case BUILD_RECLAIM_AT_KIND: {
        if (i.aim === undefined) return null;
        const id = this.nearestStructure(i.aim);
        return id < 0 ? null : { type: MESSAGE_CATALOG.BUILD_RECLAIM.id, payload: { requestId, structureId: id } };
      }
      case "build_finish":
        return {
          type: MESSAGE_CATALOG.BUILD_FINISH.id,
          payload: {
            requestId,
            structureId: (intent as { structureId?: unknown }).structureId,
            finish: i.finish ?? (intent as { finish?: unknown }).finish,
          },
        };
      case "build_revert":
        return { type: MESSAGE_CATALOG.BUILD_REVERT.id, payload: { requestId, authorSlot: 0 } };
      default:
        return null;
    }
  }
}

/** Kinds `RemoteRoomHost.sendIntent` hands to `OnlineBuilding.toMessage`. */
export function isOnlineBuildKind(kind: string): boolean {
  return (
    kind === BUILD_PREVIEW_KIND ||
    kind === BUILD_PLACE_AT_KIND ||
    kind === BUILD_SHIFT_AT_KIND ||
    kind === BUILD_RECLAIM_AT_KIND ||
    kind === "build_finish" ||
    kind === "build_revert"
  );
}
