// Logistics presenter (M2-W6 wiring): draws Glide Rails, rail cargo, Puck Formers and Field Gates with the pooled
// `ProductionViews` (visuals/vfx/production) from the Solo host's logistics read-outs (sim-host/readouts.ts: flat arrays at
// 10 Hz, moon-centred metres). Rail pieces are rebuilt only when the segment array changed (or the floating origin moved,
// or a Rail Stop bar is animating); rail items arrive at 10 Hz and are drawn linearly between the previous and the newest
// sample (one interval behind the sim, snap on a new item / big jump). Curves are drawn as 2..4 chords along the true arc
// (the straight template stretched to each chord), mirrored forks / joins via `RailViewState.mirror`, ramps pitched to the rise. Presentation only; no per-frame
// allocation after warm-up (rows, tracks and scratch buffers are reused).
//
// Also drives the rail / Field Gate machine loop (`machineLoopSet`, ~5 Hz) and reports the nearest own Receiving / Field
// Gate load for HUD use. Online play has no logistics read-outs yet: nothing is drawn there.

import type { ClientModule, FrameInfo, ModuleContext, RoomHost } from "@moon-cleanup/shared";
import { Matrix4, Quaternion, Vector3, type Object3D, type PerspectiveCamera } from "three/webgpu";
import type { MachineLoopState } from "../audio";
import type { RenderMapper } from "../gameplay";
import {
  LOG_FORMER_FLAGS,
  LOG_FORMER_FX,
  LOG_FORMER_FY,
  LOG_FORMER_FZ,
  LOG_FORMER_ID,
  LOG_FORMER_PROGRESS,
  LOG_FORMER_PX,
  LOG_FORMER_PY,
  LOG_FORMER_PZ,
  LOG_FORMER_STATE,
  LOG_FORMER_STRIDE,
  LOG_GATE_FLAGS,
  LOG_GATE_ID,
  LOG_GATE_LOAD01,
  LOG_GATE_PX,
  LOG_GATE_PY,
  LOG_GATE_PZ,
  LOG_GATE_RS_EVERY,
  LOG_GATE_RS_GRAMS,
  LOG_GATE_STRIDE,
  LOG_GATE_USED,
  RAIL_ITEM_FX,
  RAIL_ITEM_FY,
  RAIL_ITEM_FZ,
  RAIL_ITEM_KIND,
  RAIL_ITEM_PX,
  RAIL_ITEM_PY,
  RAIL_ITEM_PZ,
  RAIL_ITEM_SLOT,
  RAIL_ITEM_SPAWN,
  RAIL_ITEM_STRIDE,
  RAIL_ITEM_UX,
  RAIL_ITEM_UY,
  RAIL_ITEM_UZ,
  RAIL_SEG_FLAGS,
  RAIL_SEG_FX,
  RAIL_SEG_FY,
  RAIL_SEG_FZ,
  RAIL_SEG_ID,
  RAIL_SEG_ITEMS,
  RAIL_SEG_LEN,
  RAIL_SEG_OPEN,
  RAIL_SEG_PIECE,
  RAIL_SEG_PX,
  RAIL_SEG_PY,
  RAIL_SEG_PZ,
  RAIL_SEG_RISE,
  RAIL_SEG_STRIDE,
  RAIL_SEG_TURN,
  RAIL_SEG_UX,
  RAIL_SEG_UY,
  RAIL_SEG_UZ,
} from "../sim-host/messages";
import { trundleBasis } from "../visuals/vfx/vehicles";
import {
  ProductionViews,
  machineViewMode,
  type CargoViewState,
  type ProductionViewState,
  type RailViewState,
} from "../visuals/vfx/production";
import type { ExtraMachineSource } from "./production-presenter";
import { RailshotSleds } from "./railshot-sleds";
import type { ClientServices } from "./services";

/** The Solo host's logistics read-outs, as far as this glue reads them (structurally `HostReadouts`). */
export interface LogisticsReadoutsView {
  readonly railSegs?: readonly number[] | undefined;
  readonly railItems?: readonly number[] | undefined;
  readonly logGates?: readonly number[] | undefined;
  readonly logFormers?: readonly number[] | undefined;
  readonly logShots?: readonly number[] | undefined;
}

export function logisticsReadoutsOf(host: RoomHost | null): LogisticsReadoutsView | null {
  return host !== null && host.kind === "local" && "readouts" in host
    ? (host as { readonly readouts: LogisticsReadoutsView }).readouts
    : null;
}

/** What the glue needs from the AudioModule (structurally `AudioModule`'s hooks); null while audio is off. */
export interface LogisticsAudioSink {
  machineLoopSet(machines: ArrayLike<MachineLoopState>, count?: number): void;
}

const FORMER_STATES: readonly string[] = ["idle", "running", "output_full", "off"];
const PIECES: readonly RailViewState["piece"][] = ["straight", "fork", "join", "stop"];
/** Curves are drawn as `ceil(turn / ARC_STEP_RAD)` straight chords (2 .. MAX_ARC_CHORDS) along the true arc. */
const ARC_STEP_RAD = 0.2;
const MAX_ARC_CHORDS = 4;
const DEFAULT_INTERVAL_S = 0.1;
const MIN_INTERVAL_S = 0.05;
const MAX_INTERVAL_S = 0.25;
/** An item farther than this from its previous sample is a new item in a reused slot: snap. */
const SNAP_DISTANCE_M = 6;
const LOOP_PERIOD_S = 0.2;
const LOOP_MAX_ROWS = 24;
const LOOP_MAX_DISTANCE_M = 60;
/** Item track layout: previous (px,py,pz, fx,fy,fz, ux,uy,uz), current, drawn. */
const POSE_LEN = 9;
const PREV = 0;
const CUR = POSE_LEN;
const DRAWN = POSE_LEN * 2;
const TRACK_LEN = POSE_LEN * 3;

/** Loop row (the audio group reads id / pieceId / active / distanceM / pan / level01). */
interface LoopRow {
  id: number;
  pieceId: string;
  active: boolean;
  distanceM: number;
  pan: number;
  level01: number;
}

export class LogisticsPresenter {
  readonly views = new ProductionViews();
  /** Settings > Reduce motion, read every frame (press impact shudder off). */
  reducedMotion: () => boolean = () => false;
  private readonly sleds: RailshotSleds;
  /** Highest rail load (0 .. 1+) among the Receiving / Field Gates now; read by the HUD glue. */
  gateLoad01 = 0;
  private readonly railRows: RailViewState[] = [];
  private readonly cargoRows: CargoViewState[] = [];
  private readonly machineRows: ProductionViewState[] = [];
  private railCount = 0;
  private cargoCount = 0;
  private machineCount = 0;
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
  // Rails.
  private lastSegs: readonly number[] | undefined = undefined;
  private segCopy = new Float64Array(0);
  private segCopyLen = 0;
  private segDirty = true;
  private hasStops = false;
  private probe = new Float64Array(3);
  private probeSet = false;
  // Items.
  private lastItems: readonly number[] | undefined = undefined;
  private tracks: Float64Array[] = [];
  private seen: Uint8Array = new Uint8Array(0);
  private spawn: Float64Array = new Float64Array(0);
  private arrival = 0;
  private interval = DEFAULT_INTERVAL_S;
  // Audio.
  private readonly audio: LogisticsAudioSink | null;
  /** HUD feed for `gateLoad01` (the store rounds and notifies on change only). */
  private readonly onGateLoad: ((load01: number) => void) | null;
  private readonly loopRows: LoopRow[] = [];
  private loopCount = 0;
  private lastLoopCount = 0;
  private loopClock = 0;
  private camRx = 1;
  private camRy = 0;
  private camRz = 0;
  private loaded = false;
  private world: Object3D | null = null;
  // Production rows (Bead Kiln, power pieces ...) appended to the machine rows (production-presenter.ts).
  private extra: ExtraMachineSource | null = null;
  private readonly combined: ProductionViewState[] = [];
  private curCx = 0;
  private curCy = 0;
  private curCz = 0;
  private readonly addExtraLoop = (
    id: number,
    pieceId: string,
    level01: number,
    x: number,
    y: number,
    z: number,
  ): void => {
    if (this.loopCount >= LOOP_MAX_ROWS) return;
    this.src[0] = x;
    this.src[1] = y;
    this.src[2] = z;
    this.addLoop(id, pieceId, level01, this.curCx, this.curCy, this.curCz);
  };

  constructor(
    private readonly mapper: RenderMapper,
    private readonly host: () => RoomHost | null,
    private readonly report: (source: string, error: unknown) => void,
    options: {
      readonly audio?: LogisticsAudioSink | null;
      readonly onGateLoad?: ((load01: number) => void) | undefined;
    } = {},
  ) {
    this.audio = options.audio ?? null;
    this.onGateLoad = options.onGateLoad ?? null;
    this.sleds = new RailshotSleds(mapper);
  }

  /** The production machine source (shares this presenter's `views`); its rows join the machine rows each frame. */
  attachExtra(extra: ExtraMachineSource): void {
    this.extra = extra;
  }

  attach(world: Object3D): void {
    this.world = world;
    world.add(this.views.group);
    this.sleds.attach(world);
    this.views.load().then(
      () => {
        this.loaded = true;
        this.segDirty = true;
      },
      (error: unknown) => this.report("production views", error),
    );
  }

  /** `time` is the frame clock in seconds (`FrameInfo.time`). */
  update(dt: number, time: number, camera: PerspectiveCamera): void {
    const r = logisticsReadoutsOf(this.host());
    const me = camera.matrixWorld.elements;
    this.camRx = me[0]!;
    this.camRy = me[1]!;
    this.camRz = me[2]!;
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;
    this.curCx = cx;
    this.curCy = cy;
    this.curCz = cz;
    this.loopClock += dt;
    const loopDue = this.audio !== null && this.loopClock >= LOOP_PERIOD_S;
    if (loopDue) this.loopClock = 0;
    this.loopCount = 0;
    this.machineCount = 0;
    this.gateLoad01 = 0;

    const segs = r?.railSegs;
    const items = r?.railItems;
    if (segs !== undefined && segs.length > 0) {
      this.updateRails(segs);
      if (loopDue) this.collectLoops(segs, r?.logGates, cx, cy, cz);
    } else if (this.railCount > 0 || this.lastSegs !== undefined) {
      this.railCount = 0;
      this.lastSegs = undefined;
      this.segCopyLen = 0;
      this.hasStops = false;
      this.probeSet = false;
      this.views.setRails(this.railRows, 0);
    }
    if (loopDue && this.extra !== null) this.extra.collectLoops(this.addExtraLoop);
    if (items !== undefined && items.length > 0) this.updateItems(items, time);
    else if (this.cargoCount > 0 || this.lastItems !== undefined) {
      this.cargoCount = 0;
      this.lastItems = undefined;
      this.seen.fill(0);
    }
    this.views.setCargo(this.cargoRows, this.cargoCount);
    const formers = r?.logFormers;
    if (formers !== undefined) {
      for (let o = 0; o + LOG_FORMER_STRIDE <= formers.length; o += LOG_FORMER_STRIDE) this.former(formers, o);
    }
    const gates = r?.logGates;
    if (gates !== undefined) {
      for (let o = 0; o + LOG_GATE_STRIDE <= gates.length; o += LOG_GATE_STRIDE) {
        const load = gates[o + LOG_GATE_LOAD01]!;
        if (load > this.gateLoad01) this.gateLoad01 = load;
        if ((gates[o + LOG_GATE_FLAGS]! & 1) !== 0) this.fieldGate(gates, o);
      }
    }
    this.views.setViewer(cx, cy, cz);
    this.views.reducedMotion = this.reducedMotion();
    const extra = this.extra;
    if (extra === null) this.views.update(this.machineRows, dt, this.machineCount);
    else {
      extra.update(this.host(), dt, cx, cy, cz);
      const all = this.combined;
      let n = 0;
      for (let i = 0; i < this.machineCount; i++) all[n++] = this.machineRows[i]!;
      for (let i = 0; i < extra.count; i++) all[n++] = extra.rows[i]!;
      this.views.update(all, dt, n);
    }
    this.sleds.update(r?.logShots, dt, cx, cy, cz);
    this.onGateLoad?.(this.gateLoad01);
    const audio = this.audio;
    if (audio !== null && loopDue && (this.loopCount > 0 || this.lastLoopCount > 0)) {
      audio.machineLoopSet(this.loopRows, this.loopCount);
      this.lastLoopCount = this.loopCount;
    }
  }

  dispose(): void {
    this.views.group.removeFromParent();
    this.views.dispose();
    this.sleds.dispose();
    this.extra?.dispose();
    this.onGateLoad?.(0);
    if (this.audio !== null && this.lastLoopCount > 0) this.audio.machineLoopSet(this.loopRows, 0);
    this.lastLoopCount = 0;
    this.lastSegs = undefined;
    this.lastItems = undefined;
    this.world = null;
  }

  // ---- Rails ---------------------------------------------------------------------------------------------------------

  private updateRails(segs: readonly number[]): void {
    if (segs !== this.lastSegs) {
      this.lastSegs = segs;
      // Compare with the previous content: the array is a fresh copy per message, the graph rarely changes.
      let same = segs.length === this.segCopyLen;
      if (this.segCopy.length < segs.length) {
        this.segCopy = new Float64Array(Math.max(segs.length, this.segCopy.length * 2, 256));
        same = false;
      }
      if (same) for (let i = 0; i < segs.length; i++) if (segs[i] !== this.segCopy[i]) same = false;
      if (!same) {
        for (let i = 0; i < segs.length; i++) this.segCopy[i] = segs[i]!;
        this.segCopyLen = segs.length;
        this.segDirty = true;
      }
    }
    // The floating origin moved: the first piece maps to another render point.
    this.src[0] = segs[RAIL_SEG_PX]!;
    this.src[1] = segs[RAIL_SEG_PY]!;
    this.src[2] = segs[RAIL_SEG_PZ]!;
    this.mapper.point(this.src, 0, this.pos, 0);
    const p = this.probe;
    if (!this.probeSet || p[0] !== this.pos[0] || p[1] !== this.pos[1] || p[2] !== this.pos[2]) {
      p[0] = this.pos[0]!;
      p[1] = this.pos[1]!;
      p[2] = this.pos[2]!;
      this.probeSet = true;
      this.segDirty = true;
    }
    if (!this.segDirty && !this.hasStops) return;
    if (!this.segDirty && this.hasStops && !this.loaded) return;
    this.segDirty = false;
    const f = this.segCopy;
    let n = 0;
    let stops = false;
    for (let o = 0; o + RAIL_SEG_STRIDE <= this.segCopyLen; o += RAIL_SEG_STRIDE) {
      const piece = PIECES[f[o + RAIL_SEG_PIECE]!] ?? "straight";
      let fx = f[o + RAIL_SEG_FX]!;
      let fy = f[o + RAIL_SEG_FY]!;
      let fz = f[o + RAIL_SEG_FZ]!;
      const ux = f[o + RAIL_SEG_UX]!;
      const uy = f[o + RAIL_SEG_UY]!;
      const uz = f[o + RAIL_SEG_UZ]!;
      let len = f[o + RAIL_SEG_LEN]!;
      let pitchedRamp = false;
      if (piece === "straight") {
        const turn = f[o + RAIL_SEG_TURN]!;
        const rise = f[o + RAIL_SEG_RISE]!;
        if (Math.abs(turn) > 1e-4 && len > 0) {
          // Curve: an arc of `k` chords. The turn is signed (+ right) and already carries the mirror flag; the sim's
          // right vector is forward x up (`h x n` in room-logistics arcPose).
          const k = Math.min(MAX_ARC_CHORDS, Math.max(2, Math.ceil(Math.abs(turn) / ARC_STEP_RAD)));
          const rx = fy * uz - fz * uy;
          const ry = fz * ux - fx * uz;
          const rz = fx * uy - fy * ux;
          const rho = len / Math.abs(turn);
          const sign = turn > 0 ? 1 : -1;
          const px = f[o + RAIL_SEG_PX]!;
          const py = f[o + RAIL_SEG_PY]!;
          const pz = f[o + RAIL_SEG_PZ]!;
          const chord = 2 * rho * Math.sin(Math.abs(turn) / (2 * k));
          // A curve with a rise climbs linearly along the path (the sim's item height is h0 + rise * pos01, and the turn
          // is linear in path length), so chord j starts `rise * j / k` up and is pitched like a straight ramp.
          const dRise = Math.abs(rise) > 1e-4 ? rise / k : 0;
          const chordLen = dRise !== 0 ? Math.hypot(chord, dRise) : chord;
          for (let j = 0; j < k; j++) {
            const a = (Math.abs(turn) * j) / k;
            const fw = rho * Math.sin(a);
            const sd = sign * rho * (1 - Math.cos(a));
            const lift = dRise * j;
            const h = (turn * (j + 0.5)) / k;
            const c = Math.cos(h);
            const s = Math.sin(h);
            let hx = fx * c + rx * s;
            let hy = fy * c + ry * s;
            let hz = fz * c + rz * s;
            if (dRise !== 0) {
              hx = hx * chord + ux * dRise;
              hy = hy * chord + uy * dRise;
              hz = hz * chord + uz * dRise;
              const hl = Math.hypot(hx, hy, hz) || 1;
              hx /= hl;
              hy /= hl;
              hz /= hl;
            }
            const row = this.nextRail(n++);
            row.id = f[o + RAIL_SEG_ID]!;
            row.piece = "straight";
            row.mirror = false;
            row.length = chordLen;
            row.open01 = 1;
            this.place(
              row,
              px + fw * fx + sd * rx + lift * ux,
              py + fw * fy + sd * ry + lift * uy,
              pz + fw * fz + sd * rz + lift * uz,
              hx,
              hy,
              hz,
              ux,
              uy,
              uz,
              dRise !== 0,
            );
          }
          continue;
        }
        if (Math.abs(rise) > 1e-4 && len > 0) {
          // Ramp / lift: pitch along the rise.
          fx = fx * len + ux * rise;
          fy = fy * len + uy * rise;
          fz = fz * len + uz * rise;
          const l = Math.hypot(fx, fy, fz) || 1;
          fx /= l;
          fy /= l;
          fz /= l;
          len = Math.hypot(len, rise);
          pitchedRamp = true;
        }
      }
      const row = this.nextRail(n++);
      row.id = f[o + RAIL_SEG_ID]!;
      row.piece = piece;
      row.mirror = (f[o + RAIL_SEG_FLAGS]! & 1) !== 0;
      row.length = len > 0 ? len : 2;
      row.open01 = f[o + RAIL_SEG_OPEN]!;
      if (piece === "stop") stops = true;
      this.place(
        row,
        f[o + RAIL_SEG_PX]!,
        f[o + RAIL_SEG_PY]!,
        f[o + RAIL_SEG_PZ]!,
        fx,
        fy,
        fz,
        ux,
        uy,
        uz,
        pitchedRamp,
      );
    }
    this.railCount = n;
    this.hasStops = stops;
    this.views.setRails(this.railRows, n);
  }

  private nextRail(i: number): RailViewState {
    let row = this.railRows[i];
    if (row === undefined) {
      row = {
        id: 0,
        piece: "straight",
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
        orient: { x: 0, y: 0, z: 0, w: 1 },
        length: 2,
        open01: 1,
        mirror: false,
      };
      this.railRows[i] = row;
    }
    return row;
  }

  // ---- Items ---------------------------------------------------------------------------------------------------------

  private updateItems(f: readonly number[], time: number): void {
    if (f !== this.lastItems) {
      if (this.lastItems !== undefined) {
        const dtS = Math.min(MAX_INTERVAL_S, Math.max(MIN_INTERVAL_S, time - this.arrival));
        this.interval += (dtS - this.interval) * 0.3;
      }
      this.lastItems = f;
      this.arrival = time;
      this.ingestItems(f);
    }
    const a = Math.min(1, Math.max(0, (time - this.arrival) / this.interval));
    let n = 0;
    for (let o = 0; o + RAIL_ITEM_STRIDE <= f.length; o += RAIL_ITEM_STRIDE) {
      const t = this.tracks[f[o + RAIL_ITEM_SLOT]!];
      if (t === undefined) continue;
      for (let k = 0; k < POSE_LEN; k++) t[DRAWN + k] = t[PREV + k]! + (t[CUR + k]! - t[PREV + k]!) * a;
      let row = this.cargoRows[n];
      if (row === undefined) {
        row = { kind: "dust_puck", x: 0, y: 0, z: 0, yaw: 0, orient: { x: 0, y: 0, z: 0, w: 1 } };
        this.cargoRows[n] = row;
      }
      n++;
      row.kind = f[o + RAIL_ITEM_KIND] === 1 ? "bale" : "dust_puck";
      this.place(
        row,
        t[DRAWN]!,
        t[DRAWN + 1]!,
        t[DRAWN + 2]!,
        t[DRAWN + 3]!,
        t[DRAWN + 4]!,
        t[DRAWN + 5]!,
        t[DRAWN + 6]!,
        t[DRAWN + 7]!,
        t[DRAWN + 8]!,
      );
    }
    this.cargoCount = n;
  }

  /** A new items sample: each item's previous pose is the pose drawn last frame, the sample becomes the target. */
  private ingestItems(f: readonly number[]): void {
    let maxSlot = 0;
    for (let o = 0; o + RAIL_ITEM_STRIDE <= f.length; o += RAIL_ITEM_STRIDE) {
      const s = f[o + RAIL_ITEM_SLOT]!;
      if (s > maxSlot) maxSlot = s;
    }
    if (this.seen.length <= maxSlot) {
      const size = Math.max(maxSlot + 1, this.seen.length * 2, 64);
      const seen = new Uint8Array(size);
      seen.set(this.seen);
      this.seen = seen;
      const spawn = new Float64Array(size);
      spawn.set(this.spawn);
      this.spawn = spawn;
    }
    // Slots absent from this sample are free again: forget them.
    const present = this.seenNow;
    present.clear();
    for (let o = 0; o + RAIL_ITEM_STRIDE <= f.length; o += RAIL_ITEM_STRIDE) present.add(f[o + RAIL_ITEM_SLOT]!);
    for (let s = 0; s < this.seen.length; s++) if (this.seen[s] === 1 && !present.has(s)) this.seen[s] = 0;
    for (let o = 0; o + RAIL_ITEM_STRIDE <= f.length; o += RAIL_ITEM_STRIDE) {
      const slot = f[o + RAIL_ITEM_SLOT]!;
      let t = this.tracks[slot];
      if (t === undefined) {
        t = new Float64Array(TRACK_LEN);
        this.tracks[slot] = t;
      }
      const v = this.sample;
      v[0] = f[o + RAIL_ITEM_PX]!;
      v[1] = f[o + RAIL_ITEM_PY]!;
      v[2] = f[o + RAIL_ITEM_PZ]!;
      v[3] = f[o + RAIL_ITEM_FX]!;
      v[4] = f[o + RAIL_ITEM_FY]!;
      v[5] = f[o + RAIL_ITEM_FZ]!;
      v[6] = f[o + RAIL_ITEM_UX]!;
      v[7] = f[o + RAIL_ITEM_UY]!;
      v[8] = f[o + RAIL_ITEM_UZ]!;
      const spawnTick = f[o + RAIL_ITEM_SPAWN]!;
      const jump = Math.hypot(v[0]! - t[CUR]!, v[1]! - t[CUR + 1]!, v[2]! - t[CUR + 2]!);
      if (this.seen[slot] !== 1 || this.spawn[slot] !== spawnTick || jump > SNAP_DISTANCE_M) {
        for (let k = 0; k < POSE_LEN; k++) t[PREV + k] = t[CUR + k] = t[DRAWN + k] = v[k]!;
        this.seen[slot] = 1;
        this.spawn[slot] = spawnTick;
        continue;
      }
      for (let k = 0; k < POSE_LEN; k++) {
        t[PREV + k] = t[DRAWN + k]!;
        t[CUR + k] = v[k]!;
      }
    }
  }
  private readonly seenNow = new Set<number>();
  private readonly sample = new Float64Array(POSE_LEN);

  // ---- Machines ------------------------------------------------------------------------------------------------------

  private nextMachine(): ProductionViewState {
    let row = this.machineRows[this.machineCount];
    if (row === undefined) {
      row = {
        id: 0,
        kind: "puck_former",
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
        orient: { x: 0, y: 0, z: 0, w: 1 },
        state: "idle",
        progress01: 0,
        power01: 1,
      };
      this.machineRows[this.machineCount] = row;
    }
    this.machineCount++;
    return row;
  }

  private former(f: readonly number[], o: number): void {
    if (!this.views.isReady("puck_former")) return;
    const row = this.nextMachine();
    row.id = "former:" + f[o + LOG_FORMER_ID]!;
    row.kind = "puck_former";
    const enabled = (f[o + LOG_FORMER_FLAGS]! & 2) !== 0;
    row.state = machineViewMode(enabled ? (FORMER_STATES[f[o + LOG_FORMER_STATE]!] ?? "idle") : "off");
    row.progress01 = f[o + LOG_FORMER_PROGRESS]!;
    row.power01 = 1;
    this.place(
      row,
      f[o + LOG_FORMER_PX]!,
      f[o + LOG_FORMER_PY]!,
      f[o + LOG_FORMER_PZ]!,
      f[o + LOG_FORMER_FX]!,
      f[o + LOG_FORMER_FY]!,
      f[o + LOG_FORMER_FZ]!,
      0,
      0,
      0,
    );
  }

  private fieldGate(f: readonly number[], o: number): void {
    if (!this.views.isReady("field_gate")) return;
    const row = this.nextMachine();
    row.id = "gate:" + f[o + LOG_GATE_ID]!;
    row.kind = "field_gate";
    row.state = f[o + LOG_GATE_USED]! > 0 && f[o + LOG_GATE_LOAD01]! > 0.01 ? "active" : "idle";
    const every = f[o + LOG_GATE_RS_EVERY]!;
    row.progress01 = every > 0 ? Math.min(1, f[o + LOG_GATE_RS_GRAMS]! / every) : 0;
    row.power01 = 1;
    // Field Gates face north-ish: heading hint is any tangent (the sim gives none).
    this.place(row, f[o + LOG_GATE_PX]!, f[o + LOG_GATE_PY]!, f[o + LOG_GATE_PZ]!, 0, 0, 0, 0, 0, 0);
  }

  // ---- Audio ---------------------------------------------------------------------------------------------------------

  /** Rail pieces carrying items and Field Gates near the listener, as machine loop sources (rail hum / gate pulse). */
  private collectLoops(
    segs: readonly number[],
    gates: readonly number[] | undefined,
    cx: number,
    cy: number,
    cz: number,
  ): void {
    for (let o = 0; o + RAIL_SEG_STRIDE <= segs.length && this.loopCount < LOOP_MAX_ROWS; o += RAIL_SEG_STRIDE) {
      if (segs[o + RAIL_SEG_ITEMS]! <= 0) continue;
      this.src[0] = segs[o + RAIL_SEG_PX]!;
      this.src[1] = segs[o + RAIL_SEG_PY]!;
      this.src[2] = segs[o + RAIL_SEG_PZ]!;
      this.addLoop(segs[o + RAIL_SEG_ID]!, "piece.glide_rail_straight", 1, cx, cy, cz);
    }
    if (gates === undefined) return;
    for (let o = 0; o + LOG_GATE_STRIDE <= gates.length && this.loopCount < LOOP_MAX_ROWS; o += LOG_GATE_STRIDE) {
      if ((gates[o + LOG_GATE_FLAGS]! & 1) === 0 || gates[o + LOG_GATE_USED]! <= 0) continue;
      this.src[0] = gates[o + LOG_GATE_PX]!;
      this.src[1] = gates[o + LOG_GATE_PY]!;
      this.src[2] = gates[o + LOG_GATE_PZ]!;
      this.addLoop(
        0x200000 + gates[o + LOG_GATE_ID]!,
        "piece.field_gate",
        Math.min(1, gates[o + LOG_GATE_LOAD01]!),
        cx,
        cy,
        cz,
      );
    }
  }

  private addLoop(id: number, pieceId: string, level: number, cx: number, cy: number, cz: number): void {
    this.mapper.point(this.src, 0, this.pos, 0);
    const dx = this.pos[0]! - cx;
    const dy = this.pos[1]! - cy;
    const dz = this.pos[2]! - cz;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > LOOP_MAX_DISTANCE_M) return;
    let row = this.loopRows[this.loopCount];
    if (row === undefined) {
      row = { id: 0, pieceId: "", active: true, distanceM: 0, pan: 0, level01: 1 };
      this.loopRows[this.loopCount] = row;
    }
    this.loopCount++;
    row.id = id;
    row.pieceId = pieceId;
    row.active = true;
    row.distanceM = dist;
    row.pan = dist > 1e-6 ? Math.max(-1, Math.min(1, (dx * this.camRx + dy * this.camRy + dz * this.camRz) / dist)) : 0;
    row.level01 = level;
  }

  // ---- Placement -----------------------------------------------------------------------------------------------------

  /**
   * Maps a moon-centred point, heading and up into render space and writes position + quaternion into `row`. A zero
   * heading uses an arbitrary tangent (the basis is built from the up vector alone; zero up falls back to the radial).
   */
  private place(
    row: { x: number; y: number; z: number; orient?: { x: number; y: number; z: number; w: number } | undefined },
    x: number,
    y: number,
    z: number,
    fx: number,
    fy: number,
    fz: number,
    ux: number,
    uy: number,
    uz: number,
    pitched = false,
  ): void {
    this.src[0] = x;
    this.src[1] = y;
    this.src[2] = z;
    this.mapper.point(this.src, 0, this.pos, 0);
    const rl = Math.hypot(x, y, z) || 1;
    if (ux === 0 && uy === 0 && uz === 0) {
      ux = x / rl;
      uy = y / rl;
      uz = z / rl;
    }
    if (fx === 0 && fy === 0 && fz === 0) {
      // Any tangent: the world Y (X near the poles) with its up component removed.
      const ax = Math.abs(uy) > 0.9 ? 1 : 0;
      const ay = ax === 1 ? 0 : 1;
      const d = ax * ux + ay * uy;
      fx = ax - ux * d;
      fy = ay - uy * d;
      fz = -uz * d;
    }
    if (pitched) {
      // `trundleBasis` keeps the heading only in the plane perpendicular to up, so a climbing piece needs an up vector
      // that is perpendicular to its (pitched) heading: remove the heading component from up.
      const fl = Math.hypot(fx, fy, fz) || 1;
      const d = (ux * fx + uy * fy + uz * fz) / (fl * fl);
      ux -= fx * d;
      uy -= fy * d;
      uz -= fz * d;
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
}

/** Gameplay-slot wrapper: runs the presenter after gameplay (before visuals / render), like the robot presenter. */
export function withLogistics(
  inner: ClientModule<ClientServices>,
  presenter: LogisticsPresenter,
): ClientModule<ClientServices> {
  let camera: PerspectiveCamera | null = null;
  return {
    id: inner.id,
    init: async (ctx: ModuleContext<ClientServices>) => {
      await inner.init(ctx);
      const roots = ctx.services.get("sceneRoots");
      camera = roots.camera;
      presenter.attach(roots.world);
    },
    update: (frame: FrameInfo) => {
      inner.update(frame);
      if (camera !== null) presenter.update(frame.dt, frame.time, camera);
    },
    ...(inner.resize !== undefined ? { resize: inner.resize.bind(inner) } : {}),
    dispose: () => {
      presenter.dispose();
      inner.dispose();
    },
  };
}
