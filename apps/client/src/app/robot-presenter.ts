// Robot presenter (M2-W4/W5 wiring): draws Roosts, Sandpipers / Plovers, Albatross and Nests with the pooled `RobotViews`
// (visuals/vfx/robots) from the Solo host's robot read-outs (sim-host/readouts.ts: flat arrays at 10 Hz; moon-centred ground
// points). The read-outs arrive at ~10 Hz as a fresh array per sample, so every robot keeps a previous and a current sample
// and is drawn between them (`t = (frame.time - arrival) / measured sample interval`, one interval behind the sim) on a
// cubic Hermite segment: it leaves the pose drawn at that moment with the velocity drawn at that moment and arrives at the
// new sample along the sample-to-sample chord, so neither the position nor the velocity jumps at a sample (no zig-zag
// corners on curved paths, no walk-cycle speed steps); the drawn speed is then smoothed per frame. (The read-outs are not tied to the sim
// tick, so `frame.alpha` does not apply.) Roosts and Nests are static and placed directly. Presentation only.
// Also keeps the nearest Roost / Nest to the camera for the Equipment Card (app/robot-card.ts), feeds the audio hooks
// (robotLoopSet at ~5 Hz, robotCue hop / land on the Albatross hop edges) and puts the Bale Chute at the Receiving Gate it
// serves. No per-frame allocation after warm-up: the state rows, tracks and scratch arrays are reused.
//
// Online play has no robot read-outs yet (no wire message for them): nothing is drawn there.

import type { AudioPlacement, ClientModule, FrameInfo, ModuleContext, RoomHost } from "@moon-cleanup/shared";
import { Matrix4, Quaternion, Vector3, type Object3D, type PerspectiveCamera } from "three/webgpu";
import type { RobotLoopState } from "../audio";
import type { RenderMapper } from "../gameplay";
import {
  NEST_BALES,
  NEST_CAP,
  NEST_FLAGS,
  NEST_ID,
  NEST_PX,
  NEST_PY,
  NEST_PZ,
  NEST_STRIDE,
  ROBOT_ALT,
  ROBOT_BIN01,
  ROBOT_FLAGS,
  ROBOT_FX,
  ROBOT_FY,
  ROBOT_FZ,
  ROBOT_ID,
  ROBOT_KIND,
  ROBOT_LIGHT,
  ROBOT_PX,
  ROBOT_PY,
  ROBOT_PZ,
  ROBOT_STATE,
  ROBOT_STRIDE,
  ROOST_FLAGS,
  ROOST_ID,
  ROOST_PX,
  ROOST_PY,
  ROOST_PZ,
  ROOST_STATE,
  ROOST_STORE,
  ROOST_STORE_CAP,
  ROOST_STRIDE,
} from "../sim-host/messages";
import { trundleBasis } from "../visuals/vfx/vehicles";
import { RobotViews, type RobotViewMode, type RobotViewState } from "../visuals/vfx/robots";
import type { ClientServices } from "./services";

import { robotReadoutsOf, type RobotReadoutsView } from "./readouts-of";
export { robotReadoutsOf, type RobotReadoutsView };

const MODES: readonly RobotViewMode[] = ["idle", "working", "charging", "full", "blocked"];
/** Light class of a robots.json UI state (sim LIGHT_OF_STATE). */
const LIGHT_OF_STATE: readonly number[] = [1, 1, 1, 2, 0, 3, 3, 4, 0];
const BIRD_KINDS = ["sandpiper", "plover", "albatross"] as const;
const KIND_IDS = ["robot.sandpiper", "robot.plover", "robot.albatross"] as const;
const SNAP_DISTANCE_M = 40;
/** Read-out interval before the first two samples were seen, and the clamp of the measured one (s). */
const DEFAULT_INTERVAL_S = 0.1;
const MIN_INTERVAL_S = 0.05;
const MAX_INTERVAL_S = 0.25;
/** robotLoopSet cadence (s), and the farthest robot a hop / land one-shot is played for (m). */
const LOOP_PERIOD_S = 0.2;
const CUE_MAX_DISTANCE_M = 120;
/** Sim BALE_CHUTE_REACH_M (15 m, Nest to Receiving Gate) plus a little slack for the unit-direction rounding. */
const CHUTE_REACH_M = 16;
/** The Receiving Gate model sits this far beyond the dump plate (visuals/outpost/view.ts); the chute matches that depth. */
const CHUTE_OUTWARD_M = 2.6;
/** Sideways gap from the gate model's centre line to the chute. */
const CHUTE_SIDE_M = 2.4;

// Pose layout of a track: 7 numbers (px, py, pz, forward xyz, altitude) for the previous sample, the current sample and
// the pose drawn last frame.
const POSE_LEN = 7;
const PREV = 0;
const CUR = POSE_LEN;
const DRAWN = POSE_LEN * 2;
/** The previous raw sample (for the arrival tangent). */
const RAW = POSE_LEN * 3;
/** Pose components on the Hermite curve (position and altitude); the heading stays linear (renormalised by the basis). */
const CURVED: readonly number[] = [0, 1, 2, 6];
/** Arrival tangent as a fraction of the last sample-to-sample chord (1 = full Catmull-Rom-like, lower = less overshoot at stops). */
const ARRIVE_TANGENT = 0.8;
/** Drawn-speed smoothing rate (1/s). */
const SPEED_RATE_PER_S = 8;

interface Track {
  readonly pose: Float64Array;
  /** Drawn velocity per second of the curved components (x, y, z, altitude), from the curve's derivative. */
  readonly vel: Float64Array;
  /** Leave tangent of the current segment (per interval), set at ingest. */
  readonly m0: Float64Array;
  speed: number;
  /** Per-frame smoothed drawn ground speed (m/s) fed to the walk cycle. */
  speedDrawn: number;
  seen: boolean;
  hopping: boolean;
  /** Pending one-shot to play once the drawn position is known: 0 none, 1 hop, 2 land. */
  cue: 0 | 1 | 2;
  stamp: number;
}

/** What the glue needs from the AudioModule (structurally `AudioModule`'s hooks); null while audio is off. */
export interface RobotAudioSink {
  robotLoopSet(states: ArrayLike<RobotLoopState>, count?: number): void;
  robotCue(kind: "hop" | "land" | "deposit" | "plot_start", placement?: AudioPlacement): void;
}

/** A sell point as a unit direction from the Moon centre (structurally the sim's `SellPoint`). */
export interface RobotGateDirection {
  readonly kind?: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface RobotPresenterOptions {
  readonly audio?: RobotAudioSink | null;
  /** The sim's sell points (any kind; the Receiving Gates are picked here). Empty until the sim chunk has loaded. */
  readonly gates?: () => readonly RobotGateDirection[];
}

interface LoopRow {
  id: number;
  kindId: string;
  state: number;
  distanceM: number;
  pan: number;
}

/** What the Equipment Card needs: the structure closest to the camera. */
export interface NearStructure {
  /** "roost" or "nest"; null = nothing within reach. */
  kind: "roost" | "nest" | null;
  /** Index into the roosts / nests read-out arrays (multiply by the stride). */
  index: number;
  structureId: number;
  distM: number;
}

export class RobotPresenter {
  readonly views = new RobotViews();
  /** Read every frame so the reduce-motion setting applies live (set by world-presenters). */
  reducedMotion: () => boolean = () => false;
  readonly near: NearStructure = { kind: null, index: -1, structureId: 0, distM: Number.POSITIVE_INFINITY };
  private readonly rows: RobotViewState[] = [];
  private readonly tracks = new Map<number, Track>();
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
  private readonly sample = new Float64Array(POSE_LEN);
  private readonly chute = new Float64Array(3);
  private readonly chuteHeading = new Float64Array(3);
  private chuteHeadingSet = false;
  private readonly placement = { distanceM: 0, pan: 0 };
  private readonly loopRows: LoopRow[] = [];
  private loopCount = 0;
  private lastLoopCount = 0;
  private loopClock = 0;
  private loopDue = false;
  private camRx = 1;
  private camRy = 0;
  private camRz = 0;
  /** Identity of the robots array last ingested (the host hands over a fresh array per sample). */
  private lastRobots: readonly number[] | undefined = undefined;
  private arrival = 0;
  private interval = DEFAULT_INTERVAL_S;
  private sampleStamp = 0;
  private count = 0;
  private world: Object3D | null = null;
  private readonly audio: RobotAudioSink | null;
  private readonly gates: (() => readonly RobotGateDirection[]) | null;
  private readonly sweepStale = (t: Track, id: number): void => {
    if (t.stamp !== this.sampleStamp) this.tracks.delete(id);
  };

  constructor(
    private readonly mapper: RenderMapper,
    private readonly host: () => RoomHost | null,
    private readonly report: (source: string, error: unknown) => void,
    options: RobotPresenterOptions = {},
  ) {
    this.audio = options.audio ?? null;
    this.gates = options.gates ?? null;
  }

  attach(world: Object3D): void {
    this.world = world;
    world.add(this.views.group);
    this.views.load().catch((error: unknown) => this.report("robot views", error));
  }

  /** `time` is the frame clock in seconds (`FrameInfo.time`). */
  update(dt: number, time: number, camera: PerspectiveCamera): void {
    const r = robotReadoutsOf(this.host());
    this.count = 0;
    this.loopCount = 0;
    this.loopClock += dt;
    this.loopDue = this.audio !== null && this.loopClock >= LOOP_PERIOD_S;
    if (this.loopDue) this.loopClock = 0;
    const me = camera.matrixWorld.elements;
    this.camRx = me[0]!;
    this.camRy = me[1]!;
    this.camRz = me[2]!;
    const near = this.near;
    near.kind = null;
    near.index = -1;
    near.distM = Number.POSITIVE_INFINITY;
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;
    if (r !== null) {
      const roosts = r.roosts;
      if (roosts !== undefined) {
        for (let o = 0, i = 0; o + ROOST_STRIDE <= roosts.length; o += ROOST_STRIDE, i++) {
          const row = this.nextRow();
          const state = roosts[o + ROOST_STATE]!;
          const cap = roosts[o + ROOST_STORE_CAP]!;
          this.fillStatic(
            row,
            roosts[o + ROOST_ID]!,
            "roost",
            roosts[o + ROOST_PX]!,
            roosts[o + ROOST_PY]!,
            roosts[o + ROOST_PZ]!,
          );
          row.state = MODES[LIGHT_OF_STATE[state] ?? 0] ?? "idle";
          row.fill01 = cap > 0 ? Math.min(1, roosts[o + ROOST_STORE]! / cap) : 0;
          row.lampsOn = (roosts[o + ROOST_FLAGS]! & 2) === 0;
          this.considerNear("roost", i, row, cx, cy, cz);
        }
      }
      const nests = r.nests;
      if (nests !== undefined) {
        for (let o = 0, i = 0; o + NEST_STRIDE <= nests.length; o += NEST_STRIDE, i++) {
          const row = this.nextRow();
          const cap = nests[o + NEST_CAP]!;
          this.fillStatic(
            row,
            nests[o + NEST_ID]!,
            "nest",
            nests[o + NEST_PX]!,
            nests[o + NEST_PY]!,
            nests[o + NEST_PZ]!,
          );
          row.fill01 = cap > 0 ? Math.min(1, nests[o + NEST_BALES]! / cap) : 0;
          row.state = row.fill01 >= 0.8 ? "full" : "idle";
          row.lampsOn = true;
          this.considerNear("nest", i, row, cx, cy, cz);
          if ((nests[o + NEST_FLAGS]! & 1) !== 0) {
            // Bale Chute: at the Receiving Gate it serves (nearest gate sell point within reach); on the Nest's pad when
            // the sim chunk has not loaded yet or no gate is in reach.
            const chute = this.nextRow();
            let gx = nests[o + NEST_PX]!;
            let gy = nests[o + NEST_PY]!;
            let gz = nests[o + NEST_PZ]!;
            this.chuteHeadingSet = false;
            if (this.gateFor(gx, gy, gz, this.chute)) {
              gx = this.chute[0]!;
              gy = this.chute[1]!;
              gz = this.chute[2]!;
            }
            this.fillStatic(chute, nests[o + NEST_ID]! + 0x40000, "bale_chute", gx, gy, gz);
            if (this.chuteHeadingSet) {
              this.orient(chute, gx, gy, gz, this.chuteHeading[0]!, this.chuteHeading[1]!, this.chuteHeading[2]!, 0);
            }
            chute.state = "working";
            chute.fill01 = 0;
            chute.lampsOn = true;
          }
        }
      }
      const robots = r.robots;
      if (robots !== undefined) {
        if (robots !== this.lastRobots) this.ingest(robots, time);
        const a = Math.min(1, Math.max(0, (time - this.arrival) / this.interval));
        for (let o = 0; o + ROBOT_STRIDE <= robots.length; o += ROBOT_STRIDE) this.robot(robots, o, a, dt, cx, cy, cz);
      } else if (this.tracks.size > 0) {
        this.tracks.clear();
        this.lastRobots = undefined;
      }
    }
    this.views.reducedMotion = this.reducedMotion();
    this.views.setViewer(cx, cy, cz);
    this.views.update(this.rows, dt, this.count);
    if (this.audio !== null && this.loopDue && (this.loopCount > 0 || this.lastLoopCount > 0)) {
      this.audio.robotLoopSet(this.loopRows, this.loopCount);
      this.lastLoopCount = this.loopCount;
    }
  }

  dispose(): void {
    this.views.group.removeFromParent();
    this.views.dispose();
    this.tracks.clear();
    this.lastRobots = undefined;
    if (this.audio !== null && this.lastLoopCount > 0) this.audio.robotLoopSet(this.loopRows, 0);
    this.lastLoopCount = 0;
    this.world = null;
  }

  private nextRow(): RobotViewState {
    let row = this.rows[this.count];
    if (row === undefined) {
      row = {
        id: 0,
        kind: "roost",
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
        orient: { x: 0, y: 0, z: 0, w: 1 },
        speed: 0,
        state: "idle",
        fill01: 0,
        baleVisible: false,
        lampsOn: true,
        flying: false,
        altitude: 0,
      };
      this.rows[this.count] = row;
    }
    this.count++;
    row.speed = 0;
    row.baleVisible = false;
    row.flying = false;
    row.altitude = 0;
    return row;
  }

  /** Places a static machine at a moon-centred ground point, upright, with a fixed heading. */
  private fillStatic(
    row: RobotViewState,
    id: number,
    kind: RobotViewState["kind"],
    x: number,
    y: number,
    z: number,
  ): void {
    row.id = id;
    row.kind = kind;
    const l = Math.hypot(x, y, z) || 1;
    // A heading hint that is never parallel to up on the sphere.
    const hx = Math.abs(y / l) > 0.9 ? 1 : 0;
    const hy = hx === 1 ? 0 : 1;
    this.orient(row, x, y, z, hx, hy, 0, 0);
  }

  private considerNear(
    kind: "roost" | "nest",
    index: number,
    row: RobotViewState,
    cx: number,
    cy: number,
    cz: number,
  ): void {
    const d = Math.hypot(row.x - cx, row.y - cy, row.z - cz);
    if (d < this.near.distM) {
      this.near.kind = kind;
      this.near.index = index;
      this.near.structureId = typeof row.id === "number" ? row.id : 0;
      this.near.distM = d;
    }
  }

  /**
   * A new robots sample arrived (10 Hz): every robot's previous pose becomes the pose drawn last frame and the sample
   * becomes the target, speeds come from the step length, Albatross hop edges queue their one-shots, tracks of robots
   * that are gone are dropped.
   */
  private ingest(f: readonly number[], time: number): void {
    if (this.lastRobots !== undefined) {
      const dtS = Math.min(MAX_INTERVAL_S, Math.max(MIN_INTERVAL_S, time - this.arrival));
      this.interval += (dtS - this.interval) * 0.3;
    }
    this.lastRobots = f;
    this.arrival = time;
    this.sampleStamp++;
    const v = this.sample;
    for (let o = 0; o + ROBOT_STRIDE <= f.length; o += ROBOT_STRIDE) {
      const id = f[o + ROBOT_ID]!;
      let t = this.tracks.get(id);
      if (t === undefined) {
        t = {
          pose: new Float64Array(POSE_LEN * 4),
          vel: new Float64Array(4),
          m0: new Float64Array(4),
          speed: 0,
          speedDrawn: 0,
          seen: false,
          hopping: false,
          cue: 0,
          stamp: 0,
        };
        this.tracks.set(id, t);
      }
      t.stamp = this.sampleStamp;
      v[0] = f[o + ROBOT_PX]!;
      v[1] = f[o + ROBOT_PY]!;
      v[2] = f[o + ROBOT_PZ]!;
      v[3] = f[o + ROBOT_FX]!;
      v[4] = f[o + ROBOT_FY]!;
      v[5] = f[o + ROBOT_FZ]!;
      v[6] = f[o + ROBOT_ALT]!;
      const p = t.pose;
      const hop = f[o + ROBOT_KIND]! === 2 && (f[o + ROBOT_FLAGS]! & 4) !== 0;
      const step = t.seen ? Math.hypot(v[0]! - p[CUR]!, v[1]! - p[CUR + 1]!, v[2]! - p[CUR + 2]!) : 0;
      if (!t.seen || step > SNAP_DISTANCE_M) {
        for (let k = 0; k < POSE_LEN; k++) {
          p[PREV + k] = p[CUR + k] = p[DRAWN + k] = p[RAW + k] = v[k]!;
        }
        t.vel.fill(0);
        t.m0.fill(0);
        t.speed = 0;
        t.speedDrawn = 0;
        t.hopping = hop;
        t.seen = true;
        continue;
      }
      for (let k = 0; k < POSE_LEN; k++) {
        p[RAW + k] = p[CUR + k]!;
        p[PREV + k] = p[DRAWN + k]!;
        p[CUR + k] = v[k]!;
      }
      // Leave with the drawn velocity (per interval); a robot that just stopped gets no carry-over past the target.
      for (let c = 0; c < 4; c++) t.m0[c] = t.vel[c]! * this.interval;
      t.speed += (Math.min(step / this.interval, 30) - t.speed) * 0.6;
      if (hop !== t.hopping) {
        t.cue = hop ? 1 : 2;
        t.hopping = hop;
      }
    }
    if (this.tracks.size > 0) this.tracks.forEach(this.sweepStale);
  }

  /** Draws robot `o` at `a` (0 .. 1) between its previous and current sample. */
  private robot(f: readonly number[], o: number, a: number, dt: number, cx: number, cy: number, cz: number): void {
    const id = f[o + ROBOT_ID]!;
    const t = this.tracks.get(id);
    if (t === undefined) return;
    const p = t.pose;
    for (let k = 3; k < 6; k++) p[DRAWN + k] = p[PREV + k]! + (p[CUR + k]! - p[PREV + k]!) * a;
    // Cubic Hermite on position and altitude (see the header); velocity from the derivative for the next leave tangent.
    const a2 = a * a;
    const a3 = a2 * a;
    const h00 = 2 * a3 - 3 * a2 + 1;
    const h10 = a3 - 2 * a2 + a;
    const h01 = 1 - h00;
    const h11 = a3 - a2;
    const d00 = 6 * a2 - 6 * a;
    const d10 = 3 * a2 - 4 * a + 1;
    const d11 = 3 * a2 - 2 * a;
    const invI = 1 / this.interval;
    const moving = a < 1;
    for (let c = 0; c < 4; c++) {
      const k = CURVED[c]!;
      const p0 = p[PREV + k]!;
      const p1 = p[CUR + k]!;
      const m0 = t.m0[c]!;
      const m1 = (p1 - p[RAW + k]!) * ARRIVE_TANGENT;
      p[DRAWN + k] = h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1;
      // Held at the target (late sample): the drawn velocity is zero, so the next segment does not lurch.
      t.vel[c] = moving ? (d00 * (p0 - p1) + d10 * m0 + d11 * m1) * invI : 0;
    }
    if (dt > 0) {
      const vs = Math.min(30, Math.hypot(t.vel[0]!, t.vel[1]!, t.vel[2]!));
      t.speedDrawn += (vs - t.speedDrawn) * (1 - Math.exp(-SPEED_RATE_PER_S * dt));
    }
    const row = this.nextRow();
    const kindCode = f[o + ROBOT_KIND]!;
    const flags = f[o + ROBOT_FLAGS]!;
    row.id = id;
    row.kind = BIRD_KINDS[kindCode] ?? "sandpiper";
    this.orient(row, p[DRAWN]!, p[DRAWN + 1]!, p[DRAWN + 2]!, p[DRAWN + 3]!, p[DRAWN + 4]!, p[DRAWN + 5]!, 0);
    row.speed = (flags & 1) !== 0 ? t.speedDrawn : 0;
    row.state = MODES[f[o + ROBOT_LIGHT]!] ?? "idle";
    row.fill01 = f[o + ROBOT_BIN01]!;
    row.lampsOn = true;
    if (kindCode === 2) {
      row.baleVisible = row.fill01 > 0;
      row.flying = (flags & 4) !== 0;
      row.altitude = p[DRAWN + 6]!;
    }
    const audio = this.audio;
    if (audio === null) {
      t.cue = 0;
      return;
    }
    if (t.cue === 0 && !this.loopDue) return;
    const dx = row.x - cx;
    const dy = row.y - cy;
    const dz = row.z - cz;
    const dist = Math.hypot(dx, dy, dz);
    const pan =
      dist > 1e-6 ? Math.max(-1, Math.min(1, (dx * this.camRx + dy * this.camRy + dz * this.camRz) / dist)) : 0;
    if (t.cue !== 0) {
      if (dist <= CUE_MAX_DISTANCE_M) {
        this.placement.distanceM = dist;
        this.placement.pan = pan;
        audio.robotCue(t.cue === 1 ? "hop" : "land", this.placement);
      }
      t.cue = 0;
    }
    if (this.loopDue) {
      let lr = this.loopRows[this.loopCount];
      if (lr === undefined) {
        lr = { id: 0, kindId: "", state: 0, distanceM: 0, pan: 0 };
        this.loopRows[this.loopCount] = lr;
      }
      this.loopCount++;
      lr.id = id;
      lr.kindId = KIND_IDS[kindCode] ?? "robot.sandpiper";
      lr.state = f[o + ROBOT_STATE]!;
      lr.distanceM = dist;
      lr.pan = pan;
    }
  }

  /** The Receiving Gate (sell point) a Nest at (x, y, z) feeds, as a moon-centred point at the Nest's radius; false = none. */
  private gateFor(x: number, y: number, z: number, out: Float64Array): boolean {
    const gates = this.gates?.();
    if (gates === undefined || gates.length === 0) return false;
    const l = Math.hypot(x, y, z) || 1;
    const ux = x / l;
    const uy = y / l;
    const uz = z / l;
    let best = -1;
    let bestD = CHUTE_REACH_M;
    for (let k = 0; k < gates.length; k++) {
      const g = gates[k]!;
      if (g.kind !== undefined && g.kind !== "receiving_gate") continue;
      const gl = Math.hypot(g.x, g.y, g.z) || 1;
      const d = Math.hypot(ux - g.x / gl, uy - g.y / gl, uz - g.z / gl) * l;
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    if (best < 0) return false;
    const g = gates[best]!;
    const gl = Math.hypot(g.x, g.y, g.z) || 1;
    const gx = g.x / gl;
    const gy = g.y / gl;
    const gz = g.z / gl;
    out[0] = gx * l;
    out[1] = gy * l;
    out[2] = gz * l;
    // Stand beside the gate model (drawn CHUTE_OUTWARD_M beyond the dump plate, away from the Assay Counter): shift the
    // chute outward by the same depth and sideways by CHUTE_SIDE_M, facing the counter.
    let counter: RobotGateDirection | undefined;
    let bestDot = -2;
    for (let k = 0; k < gates.length; k++) {
      const c = gates[k]!;
      if (c.kind !== "assay_counter") continue;
      const cl = Math.hypot(c.x, c.y, c.z) || 1;
      const dot = (c.x * gx + c.y * gy + c.z * gz) / cl;
      if (dot > bestDot) {
        bestDot = dot;
        counter = c;
      }
    }
    if (counter === undefined) return true;
    const cl = Math.hypot(counter.x, counter.y, counter.z) || 1;
    const cx = counter.x / cl;
    const cy = counter.y / cl;
    const cz = counter.z / cl;
    const d = cx * gx + cy * gy + cz * gz;
    let ix = cx - gx * d;
    let iy = cy - gy * d;
    let iz = cz - gz * d;
    const il = Math.hypot(ix, iy, iz);
    if (!(il > 1e-12)) return true;
    ix /= il;
    iy /= il;
    iz /= il;
    // side = gate normal x inward (tangent, perpendicular to the gate-to-counter axis)
    const sx = gy * iz - gz * iy;
    const sy = gz * ix - gx * iz;
    const sz = gx * iy - gy * ix;
    const px = gx * l - ix * CHUTE_OUTWARD_M + sx * CHUTE_SIDE_M;
    const py = gy * l - iy * CHUTE_OUTWARD_M + sy * CHUTE_SIDE_M;
    const pz = gz * l - iz * CHUTE_OUTWARD_M + sz * CHUTE_SIDE_M;
    const pl = Math.hypot(px, py, pz) || 1;
    out[0] = (px / pl) * l;
    out[1] = (py / pl) * l;
    out[2] = (pz / pl) * l;
    this.chuteHeading[0] = ix;
    this.chuteHeading[1] = iy;
    this.chuteHeading[2] = iz;
    this.chuteHeadingSet = true;
    return true;
  }

  /** Writes the mapped ground point and the surface-frame orientation of a moon-centred pose into `row`. */
  private orient(
    row: RobotViewState,
    x: number,
    y: number,
    z: number,
    fx: number,
    fy: number,
    fz: number,
    lift: number,
  ): void {
    this.src[0] = x;
    this.src[1] = y;
    this.src[2] = z;
    this.mapper.point(this.src, 0, this.pos, 0);
    this.src[0] = fx;
    this.src[1] = fy;
    this.src[2] = fz;
    this.mapper.direction(this.src, 0, this.dir, 0);
    const rl = Math.hypot(x, y, z) || 1;
    this.src[0] = x / rl;
    this.src[1] = y / rl;
    this.src[2] = z / rl;
    this.mapper.direction(this.src, 0, this.up, 0);
    const b = this.basis;
    trundleBasis(this.dir[0]!, this.dir[1]!, this.dir[2]!, this.up[0]!, this.up[1]!, this.up[2]!, b);
    this.right.set(b[0]!, b[1]!, b[2]!);
    this.upV.set(b[3]!, b[4]!, b[5]!);
    this.fwdV.set(b[6]!, b[7]!, b[8]!);
    this.m.makeBasis(this.right, this.upV, this.fwdV);
    this.q.setFromRotationMatrix(this.m);
    row.x = this.pos[0]! + this.upV.x * lift;
    row.y = this.pos[1]! + this.upV.y * lift;
    row.z = this.pos[2]! + this.upV.z * lift;
    const oq = row.orient;
    if (oq !== undefined) {
      oq.x = this.q.x;
      oq.y = this.q.y;
      oq.z = this.q.z;
      oq.w = this.q.w;
    }
  }
}

/** Gameplay-slot wrapper: runs the presenter after gameplay (before visuals / render), like the vehicle kits. */
export function withRobots(
  inner: ClientModule<ClientServices>,
  presenter: RobotPresenter,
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
