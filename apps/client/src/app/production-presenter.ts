// Production presenter (M2-W7 wiring): Bead Kiln, Tile Sinterer, Remote Assay, Sun Sprig / Fan / Heliostat / Night Cell and
// Power Poles drawn with the pooled `ProductionViews` (visuals/vfx/production) from the Solo host's production read-outs
// (sim-host/readouts.ts: flat arrays at 10 Hz, moon-centred metres). It shares the logistics presenter's `ProductionViews`
// instance (one set of parsed kits): the logistics presenter calls `update` before its own `views.update` and appends
// `rows` to its machine rows (`views.update` takes the full machine set of a frame). Also drives the power-radius rings
// (only near the camera) and the hopper mounds, contributes machine loops (`collectLoops`, ~5 Hz through the logistics
// presenter's `machineLoopSet`) and keeps the nearest machine / power piece for the status card (app/machine-card.ts).
// Rows are rebuilt only when the read-out array changed or the floating origin moved; nothing allocates after warm-up
// and nothing runs while the shift owns no production piece. Online play has no production read-outs: nothing is drawn.

import type { RoomHost } from "@moon-cleanup/shared";
import { Matrix4, Quaternion, Vector3 } from "three/webgpu";
import type { RenderMapper } from "../gameplay";
import {
  PROD_DEPTH,
  PROD_FLAGS,
  PROD_FX,
  PROD_FY,
  PROD_FZ,
  PROD_GRID,
  PROD_HAVE_KW,
  PROD_ID,
  PROD_INPUT_FILL01,
  PROD_KIND,
  PROD_KIND_IDS,
  PROD_KW,
  PROD_PROGRESS,
  PROD_POWER01,
  PROD_PX,
  PROD_PY,
  PROD_PZ,
  PROD_RADIUS,
  PROD_ROLE,
  PROD_ROLE_IDS,
  PROD_STACK,
  PROD_STATE,
  PROD_STRUCT_STRIDE,
  PROD_SUM_SUN_ELEV_DEG,
  PROD_VIEWMODE,
  PROD_VIEWMODE_IDS,
} from "../sim-host/messages";
import { trundleBasis } from "../visuals/vfx/vehicles";
import {
  type DustFillState,
  type PowerRingState,
  type ProductionViews,
  type ProductionViewKind,
  type ProductionViewState,
} from "../visuals/vfx/production";

import { productionReadoutsOf, type ProductionReadoutsView } from "./readouts-of";
export { productionReadoutsOf, type ProductionReadoutsView };

/** Adds one machine loop source (moon-centred position); the logistics presenter maps, pans and caps it. */
export type LoopAdder = (id: number, pieceId: string, level01: number, x: number, y: number, z: number) => void;

/** What the logistics presenter needs of a machine row source (this presenter, structurally). */
export interface ExtraMachineSource {
  readonly rows: ArrayLike<ProductionViewState>;
  readonly count: number;
  update(host: RoomHost | null, dt: number, cx: number, cy: number, cz: number): void;
  collectLoops(add: LoopAdder): void;
  dispose(): void;
}

/** The structure nearest the camera (for the status card). `structureId` 0 = none. */
export interface NearMachine {
  structureId: number;
  distM: number;
}

const SUN_KINDS: ReadonlySet<string> = new Set(["sun_sprig", "sun_fan", "heliostat"]);
const RING_SHOW_EXTRA_M = 30;
const FILL_SHOW_M = 80;
const FILL_RADIUS_M = 0.9;
const FILL_HEIGHT_M = 0.9;
const DEG = Math.PI / 180;

interface NodeInfo {
  row: ProductionViewState;
  /** Offset of the structure in the read-out array. */
  offset: number;
}

export class ProductionPresenter implements ExtraMachineSource {
  readonly rows: ProductionViewState[] = [];
  count = 0;
  readonly near: NearMachine = { structureId: 0, distM: Number.POSITIVE_INFINITY };
  private readonly ringRows: PowerRingState[] = [];
  private readonly fillRows: DustFillState[] = [];
  private hadOverlays = false;
  private last: readonly number[] | undefined = undefined;
  private lastElev = Number.NaN;
  private lastReady = false;
  private readonly infos: NodeInfo[] = [];
  /** Per row: radius / fill inputs for the overlays (parallel to `rows`). */
  private readonly radius: number[] = [];
  private readonly fillAt: number[] = [];
  private readonly nodeRow: boolean[] = [];
  private readonly probe = new Float64Array(3);
  private probeSet = false;
  private readonly src = new Float64Array(3);
  private readonly pos = new Float64Array(3);
  private readonly dir = new Float64Array(3);
  private readonly up = new Float64Array(3);
  private readonly basis = new Float64Array(9);
  private readonly right = new Vector3();
  private readonly upV = new Vector3();
  private readonly fwdV = new Vector3();
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly quat = { x: 0, y: 0, z: 0, w: 1 };
  private readoutsNow: ProductionReadoutsView | null = null;
  private camX = 0;
  private camY = 0;
  private camZ = 0;
  private dt = 0;

  constructor(
    private readonly mapper: RenderMapper,
    private readonly views: ProductionViews,
  ) {}

  /** Structure offset (index * stride) in the current read-out array, or -1. */
  offsetOf(structureId: number): number {
    const f = this.readoutsNow?.prodStructs;
    if (f === undefined) return -1;
    for (let o = 0; o + PROD_STRUCT_STRIDE <= f.length; o += PROD_STRUCT_STRIDE)
      if (f[o + PROD_ID] === structureId) return o;
    return -1;
  }

  /** View kind of a structure within `maxM` of the camera (render space), else null. For positional one-shot cues. */
  nearbyKind(structureId: number, maxM: number): string | null {
    for (let i = 0; i < this.count; i++) {
      const r = this.rows[i]!;
      if (r.id !== structureId) continue;
      return Math.hypot(r.x - this.camX, r.y - this.camY, r.z - this.camZ) <= maxM ? r.kind : null;
    }
    return null;
  }

  /** View kind of any structure, regardless of distance, or null. */
  kindOf(structureId: number): string | null {
    for (let i = 0; i < this.count; i++) if (this.rows[i]!.id === structureId) return this.rows[i]!.kind;
    return null;
  }

  update(host: RoomHost | null, dt: number, cx: number, cy: number, cz: number): void {
    const r = productionReadoutsOf(host);
    this.readoutsNow = r;
    this.camX = cx;
    this.camY = cy;
    this.camZ = cz;
    this.dt = dt;
    const f = r?.prodStructs;
    if (f === undefined || f.length === 0) {
      if (this.count > 0 || this.hadOverlays || this.last !== undefined) {
        this.count = 0;
        this.last = undefined;
        this.probeSet = false;
        this.infos.length = 0;
        this.near.structureId = 0;
        this.near.distM = Number.POSITIVE_INFINITY;
        if (this.hadOverlays) {
          this.views.powerRings.update(this.ringRows, dt, 0);
          this.views.dustFill.update(this.fillRows, dt, 0);
          this.hadOverlays = false;
        }
      }
      return;
    }
    const elev = (r?.prodSummary?.[PROD_SUM_SUN_ELEV_DEG] ?? -1) * DEG;
    const ready = this.views.isReady("bead_kiln") || this.views.isReady("power_pole") || this.views.isReady("sun_fan");
    this.src[0] = f[PROD_PX]!;
    this.src[1] = f[PROD_PY]!;
    this.src[2] = f[PROD_PZ]!;
    this.mapper.point(this.src, 0, this.pos, 0);
    const p = this.probe;
    let moved = !this.probeSet || p[0] !== this.pos[0] || p[1] !== this.pos[1] || p[2] !== this.pos[2];
    if (moved) {
      p[0] = this.pos[0]!;
      p[1] = this.pos[1]!;
      p[2] = this.pos[2]!;
      this.probeSet = true;
    }
    moved = moved || f !== this.last || elev !== this.lastElev || ready !== this.lastReady;
    if (moved) {
      this.last = f;
      this.lastElev = elev;
      this.lastReady = ready;
      this.rebuild(f, elev);
    }
    this.overlays(dt);
  }

  private rebuild(f: readonly number[], elev: number): void {
    let n = 0;
    this.infos.length = 0;
    for (let o = 0; o + PROD_STRUCT_STRIDE <= f.length; o += PROD_STRUCT_STRIDE) {
      const kind = PROD_KIND_IDS[f[o + PROD_KIND]!];
      if (kind === undefined || !this.views.isReady(kind as ProductionViewKind)) continue;
      let row = this.rows[n];
      if (row === undefined) {
        row = {
          id: 0,
          kind: "bead_kiln",
          x: 0,
          y: 0,
          z: 0,
          yaw: 0,
          orient: { x: 0, y: 0, z: 0, w: 1 },
          state: "idle",
          progress01: 0,
          power01: 0,
        };
        this.rows[n] = row;
      }
      row.id = f[o + PROD_ID]!;
      row.kind = kind;
      row.state = PROD_VIEWMODE_IDS[f[o + PROD_VIEWMODE]!] ?? "idle";
      row.progress01 = f[o + PROD_PROGRESS]!;
      row.power01 = f[o + PROD_POWER01]!;
      row.stackCount = kind === "tile_sinterer" ? f[o + PROD_STACK]! : undefined;
      if (SUN_KINDS.has(kind)) {
        row.aimAzimuth = 0;
        row.aimElevation = elev;
      } else {
        row.aimAzimuth = undefined;
        row.aimElevation = undefined;
      }
      this.place(
        row,
        f[o + PROD_PX]!,
        f[o + PROD_PY]!,
        f[o + PROD_PZ]!,
        f[o + PROD_FX]!,
        f[o + PROD_FY]!,
        f[o + PROD_FZ]!,
      );
      this.radius[n] = f[o + PROD_RADIUS]!;
      this.fillAt[n] = f[o + PROD_INPUT_FILL01]!;
      this.nodeRow[n] = PROD_ROLE_IDS[f[o + PROD_ROLE]!] !== "machine" && PROD_ROLE_IDS[f[o + PROD_ROLE]!] !== "assay";
      let info = this.infos[n];
      if (info === undefined) {
        info = { row, offset: o };
        this.infos[n] = info;
      }
      info.row = row;
      info.offset = o;
      n++;
    }
    this.count = n;
  }

  /** Per frame: power rings of nodes near the camera, hopper mounds, nearest structure. */
  private overlays(dt: number): void {
    const f = this.last;
    let rc = 0;
    let fc = 0;
    let best = Number.POSITIVE_INFINITY;
    let bestId = 0;
    if (f !== undefined) {
      for (let i = 0; i < this.count; i++) {
        const row = this.rows[i]!;
        const d = Math.hypot(row.x - this.camX, row.y - this.camY, row.z - this.camZ);
        if (d < best) {
          best = d;
          bestId = row.id as number;
        }
        const o = this.infos[i]!.offset;
        if (this.nodeRow[i] === true) {
          const radius = this.radius[i]!;
          if (radius > 0 && d <= radius + RING_SHOW_EXTRA_M) {
            let ring = this.ringRows[rc];
            if (ring === undefined) {
              ring = {
                id: 0,
                x: 0,
                y: 0,
                z: 0,
                orient: { x: 0, y: 0, z: 0, w: 1 },
                radius: 0,
                powered: false,
                level01: 1,
              };
              this.ringRows[rc] = ring;
            }
            rc++;
            ring.id = row.id;
            ring.x = row.x;
            ring.y = row.y;
            ring.z = row.z;
            const ro = ring.orient;
            const so = row.orient;
            if (ro !== undefined && so !== undefined) {
              ro.x = so.x;
              ro.y = so.y;
              ro.z = so.z;
              ro.w = so.w;
            }
            ring.radius = radius;
            ring.powered = f[o + PROD_GRID]! >= 0 && (f[o + PROD_HAVE_KW]! > 0 || f[o + PROD_KW]! > 0);
            ring.level01 = row.power01 > 0.05 ? row.power01 : 0.3;
          }
        } else if (this.fillAt[i]! > 0.002 && d <= FILL_SHOW_M) {
          let fill = this.fillRows[fc];
          if (fill === undefined) {
            fill = {
              id: 0,
              x: 0,
              y: 0,
              z: 0,
              orient: { x: 0, y: 0, z: 0, w: 1 },
              radius: FILL_RADIUS_M,
              height: FILL_HEIGHT_M,
              fill01: 0,
            };
            this.fillRows[fc] = fill;
          }
          fc++;
          // Hopper mound behind the machine (the hopper is on the back, the output on the front).
          const back = f[o + PROD_DEPTH]! / 2 + 0.6;
          this.src[0] = f[o + PROD_PX]! - f[o + PROD_FX]! * back;
          this.src[1] = f[o + PROD_PY]! - f[o + PROD_FY]! * back;
          this.src[2] = f[o + PROD_PZ]! - f[o + PROD_FZ]! * back;
          this.mapper.point(this.src, 0, this.pos, 0);
          fill.id = row.id;
          fill.x = this.pos[0]!;
          fill.y = this.pos[1]!;
          fill.z = this.pos[2]!;
          const fo = fill.orient;
          const so = row.orient;
          if (fo !== undefined && so !== undefined) {
            fo.x = so.x;
            fo.y = so.y;
            fo.z = so.z;
            fo.w = so.w;
          }
          fill.fill01 = this.fillAt[i]!;
        }
      }
    }
    this.near.structureId = bestId;
    this.near.distM = best;
    if (rc > 0 || fc > 0 || this.hadOverlays) {
      this.views.powerRings.update(this.ringRows, dt, rc);
      this.views.dustFill.update(this.fillRows, dt, fc);
    }
    this.hadOverlays = rc > 0 || fc > 0;
  }

  /** Active machines near the listener as loop sources (kiln, Sun Fan, Night Cell, Power Pole hum). */
  collectLoops(add: LoopAdder): void {
    const f = this.last;
    if (f === undefined) return;
    for (let o = 0; o + PROD_STRUCT_STRIDE <= f.length; o += PROD_STRUCT_STRIDE) {
      const kind = PROD_KIND_IDS[f[o + PROD_KIND]!];
      if (
        kind === undefined ||
        kind === "tile_sinterer" ||
        kind === "remote_assay" ||
        kind === "sun_sprig" ||
        kind === "heliostat"
      )
        continue;
      if (kind === "bead_kiln") {
        if (PROD_VIEWMODE_IDS[f[o + PROD_VIEWMODE]!] !== "active") continue;
      } else if (kind === "sun_fan") {
        if (f[o + PROD_KW]! <= 0) continue;
      } else if (f[o + PROD_STATE]! === 0) continue; // night_cell / power_pole: only while running
      const level = f[o + PROD_POWER01]!;
      add(
        0x400000 + f[o + PROD_ID]!,
        "piece." + kind,
        level > 1 ? 1 : level < 0.2 ? 0.2 : level,
        f[o + PROD_PX]!,
        f[o + PROD_PY]!,
        f[o + PROD_PZ]!,
      );
    }
  }

  dispose(): void {
    this.count = 0;
    this.last = undefined;
    this.readoutsNow = null;
    this.views.powerRings.update(this.ringRows, this.dt, 0);
    this.views.dustFill.update(this.fillRows, this.dt, 0);
  }

  /** Maps a moon-centred point and tangent heading into render space (position + quaternion); up is the radial. */
  private place(row: ProductionViewState, x: number, y: number, z: number, fx: number, fy: number, fz: number): void {
    this.src[0] = x;
    this.src[1] = y;
    this.src[2] = z;
    this.mapper.point(this.src, 0, this.pos, 0);
    const rl = Math.hypot(x, y, z) || 1;
    const ux = x / rl;
    const uy = y / rl;
    const uz = z / rl;
    if (fx === 0 && fy === 0 && fz === 0) {
      const ax = Math.abs(uy) > 0.9 ? 1 : 0;
      const ay = ax === 1 ? 0 : 1;
      const d = ax * ux + ay * uy;
      fx = ax - ux * d;
      fy = ay - uy * d;
      fz = -uz * d;
    }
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
    this.m.makeBasis(this.right, this.upV, this.fwdV);
    this.q.setFromRotationMatrix(this.m);
    row.x = this.pos[0]!;
    row.y = this.pos[1]!;
    row.z = this.pos[2]!;
    const oq = row.orient ?? this.quat;
    oq.x = this.q.x;
    oq.y = this.q.y;
    oq.z = this.q.z;
    oq.w = this.q.w;
  }

  /** Whether a structure is switched on (card button label). */
  enabledOf(structureId: number): boolean {
    const f = this.readoutsNow?.prodStructs;
    const o = this.offsetOf(structureId);
    return f !== undefined && o >= 0 && (f[o + PROD_FLAGS]! & 1) !== 0;
  }
}
