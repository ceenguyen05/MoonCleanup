// Worksite static obstacles (2026-11-20): the colliders of the scatter's big rocks (boulder / tor mesh), landmark tors
// and crate stacks, derived from the SAME `WorksitePlan` the client scatter layout draws, so collision matches the
// visuals. Authored colliders are bucketed per plot at construction; procedural boulders are generated per plot on
// first use into a small set-associative typed cache (the plan is pure, so a cache miss regenerates identical colliders: the
// result never depends on the cache state). `gather` scans the body's plot and its 1-ring only. Allocation-free after
// construction.
//
// Never trap: rock colliders overlapping an outpost pad (+ `padExtraM`) or a haul-route corridor (`routeHalfWidthM`)
// are dropped; the push-out always leaves a collider the shortest way. The home base (hall walls and counters,
// garage walls; game-data `BASE_HALL`, `VEHICLE_YARD`) is authored and exempt: its doorways keep it open, and `shell`
// (base-shell.ts) is its solid part.

import { BASE_HALL, VEHICLE_YARD, WORKSITE_COLLISION, type WorksiteCollisionRules } from "@moon-cleanup/game-data";
import type { PlotGrid, PlotId } from "@moon-cleanup/shared";
import { OBSTACLE_STRIDE, type SimObstacles } from "../movement/obstacles";
import type { SimGround } from "../movement/avatar";
import { BOULDER_STRIDE, WorksitePlan, type WorksiteStatic } from "./worksite-plan";
import { WorksiteRelief } from "./worksite-relief";
import { BaseShell, baseColliders } from "./base-shell";

/** Plot cache: `CACHE_SETS` sets (power of two) of `CACHE_WAYS` plots. One set holds any clash inside a 1-ring query. */
const CACHE_SETS = 128;
const CACHE_SHIFT = 25; // 32 - log2(CACHE_SETS): a multiplicative hash (grid neighbours differ by about a row length)
const CACHE_WAYS = 8;
const CACHE_SLOTS = CACHE_SETS * CACHE_WAYS;
/** Max gathered colliders per query (plot + 1-ring; dense landmark clusters and the hall walls stay well below). */
const MAX_CANDIDATES = 96;

export class WorksiteObstacles implements SimObstacles {
  readonly avatarRadiusM: number;
  readonly vehicleRadiusM: number;
  readonly candidates = new Float64Array(MAX_CANDIDATES * OBSTACLE_STRIDE);
  /** The home base's walls, doorways and roofs (null when the content has no such outpost). */
  readonly shell: BaseShell | null;
  /** Authored colliders per plot (stride OBSTACLE_STRIDE). */
  private readonly statics = new Map<number, Float64Array>();
  private readonly slotPlot = new Int32Array(CACHE_SLOTS).fill(-1);
  private readonly slotCount = new Int32Array(CACHE_SLOTS);
  /** Next way to replace, per set. */
  private readonly setNext = new Uint8Array(CACHE_SETS);
  private readonly slotData: Float64Array;
  private readonly perPlot: number;
  private readonly boulders: Float64Array;
  private readonly dir = { x: 0, y: 0, z: 0 };
  private readonly plots = new Int32Array(8);
  private hint = -1;
  /** Query scratch: unit x, y, z, radius of the point (m), reach (m). */
  private readonly q = new Float64Array(5);
  private readonly padCos: Float64Array;
  private readonly routeCosBase: number;

  constructor(
    readonly grid: PlotGrid,
    readonly plan: WorksitePlan,
    readonly rules: WorksiteCollisionRules = WORKSITE_COLLISION,
  ) {
    this.avatarRadiusM = rules.avatarRadiusM;
    this.vehicleRadiusM = rules.vehicleRadiusM;
    this.perPlot = plan.maxBouldersPerPlot;
    this.slotData = new Float64Array(CACHE_SLOTS * this.perPlot * OBSTACLE_STRIDE);
    this.boulders = new Float64Array(this.perPlot * BOULDER_STRIDE);
    this.padCos = new Float64Array(plan.outposts.length);
    this.routeCosBase = rules.routeHalfWidthM;
    const lists = new Map<number, number[]>();
    const add = (x: number, y: number, z: number, radius: number, height: number): void => {
      this.dir.x = x;
      this.dir.y = y;
      this.dir.z = z;
      const p = grid.plotAt(this.dir);
      let list = lists.get(p);
      if (list === undefined) lists.set(p, (list = []));
      list.push(x, y, z, radius, height);
    };
    for (const s of plan.statics) {
      const c = this.staticCollider(s);
      if (c !== null) add(s.x, s.y, s.z, c[0], c[1]);
    }
    const base = plan.outpost(BASE_HALL.outpostId);
    this.shell =
      base === undefined
        ? null
        : new BaseShell(base, plan.radiusM, plan.radiusM, BASE_HALL, VEHICLE_YARD, rules.avatarRadiusM);
    if (base !== undefined) {
      for (const c of baseColliders(base, plan.radiusM)) add(c.at.x, c.at.y, c.at.z, c.radiusM, c.heightM);
    }
    for (const [p, list] of lists) this.statics.set(p, Float64Array.from(list));
  }

  /** [radius, height] of an authored instance's collider, or null (walk-over / never-trap clearance). */
  private staticCollider(s: WorksiteStatic): [number, number] | null {
    const r = this.rules;
    let radius: number;
    let height: number;
    if (s.layer === "crates") {
      radius = r.crateRadiusFrac * Math.max(s.sx, s.sz);
      height = s.lift + s.sy;
      return [radius, height];
    }
    if (s.layer === "tors") {
      radius = r.torRadiusFrac * Math.max(s.sx, s.sz);
      height = r.torHeightFrac * s.sy;
    } else if (s.layer === "boulders") {
      radius = r.rockRadiusFrac * Math.max(s.sx, s.sz);
      height = s.sy * (r.rockHeightFrac - 0.9 * s.lift);
    } else return null;
    return this.keepRock(s.x, s.y, s.z, radius) ? [Math.min(radius, r.maxRadiusM), height] : null;
  }

  /** Rock collider allowed (min size, clear of pads and route corridors). */
  private keepRock(x: number, y: number, z: number, radius: number): boolean {
    const r = this.rules;
    if (radius < r.minRadiusM) return false;
    const plan = this.plan;
    const os = plan.outposts;
    for (let i = 0; i < os.length; i++) {
      const o = os[i]!;
      const d = Math.acos(Math.min(1, x * o.x + y * o.y + z * o.z)) * plan.radiusM;
      if (d < o.padM + r.padExtraM + radius) return false;
    }
    return !plan.nearRoute(x, y, z, plan.cosOf(this.routeCosBase + radius));
  }

  /** Procedural colliders of plot `p` into its cache slot (generated on a miss). Returns the slot. */
  private slotOf(p: number): number {
    const set = Math.imul(p, 0x9e3779b1) >>> CACHE_SHIFT;
    const first = set * CACHE_WAYS;
    for (let w = 0; w < CACHE_WAYS; w++) if (this.slotPlot[first + w] === p) return first + w;
    const way = this.setNext[set]!;
    this.setNext[set] = (way + 1) % CACHE_WAYS;
    const slot = first + way;
    const b = this.boulders;
    const n = this.plan.plotBoulders(this.grid, p, b);
    const cobbleMax = this.plan.rules.cobbleMaxM;
    const r = this.rules;
    const base = slot * this.perPlot * OBSTACLE_STRIDE;
    const data = this.slotData;
    let m = 0;
    for (let i = 0; i < n; i++) {
      const o = i * BOULDER_STRIDE;
      const sx = b[o + 6]!;
      const sz = b[o + 8]!;
      const big = sx > sz ? sx : sz;
      if (big < cobbleMax) continue;
      const radius = r.rockRadiusFrac * big;
      if (!this.keepRock(b[o]!, b[o + 1]!, b[o + 2]!, radius)) continue;
      const d = base + m * OBSTACLE_STRIDE;
      data[d] = b[o]!;
      data[d + 1] = b[o + 1]!;
      data[d + 2] = b[o + 2]!;
      data[d + 3] = radius < r.maxRadiusM ? radius : r.maxRadiusM;
      data[d + 4] = b[o + 7]! * (r.rockHeightFrac - 0.9 * b[o + 12]!);
      m++;
    }
    this.slotPlot[slot] = p;
    this.slotCount[slot] = m;
    return slot;
  }

  gather(io: Float64Array): number {
    const l = Math.sqrt(io[0]! * io[0]! + io[1]! * io[1]! + io[2]! * io[2]!);
    const ux = io[0]! / l;
    const uy = io[1]! / l;
    const uz = io[2]! / l;
    const qs = this.q;
    qs[0] = ux;
    qs[1] = uy;
    qs[2] = uz;
    qs[3] = l;
    qs[4] = io[3]!;
    const dir = this.dir;
    dir.x = ux;
    dir.y = uy;
    dir.z = uz;
    const grid = this.grid;
    const p = this.hint >= 0 ? grid.plotAt(dir, this.hint as PlotId) : grid.plotAt(dir);
    this.hint = p;
    const plots = this.plots;
    plots[0] = p;
    const nb = grid.neighbors(p);
    const np = nb.length;
    for (let k = 0; k < np; k++) plots[k + 1] = nb[k]!;
    let n = 0;
    for (let k = 0; k <= np; k++) {
      const q = plots[k]!;
      if (q < 0) continue;
      const st = this.statics.get(q);
      if (st !== undefined) {
        for (let o = 0; o < st.length && n < MAX_CANDIDATES; o += OBSTACLE_STRIDE) {
          if (this.near(st, o)) n = this.copy(st, o, n);
        }
      }
      const slot = this.slotOf(q);
      const cnt = this.slotCount[slot]!;
      const base = slot * this.perPlot * OBSTACLE_STRIDE;
      const data = this.slotData;
      for (let i = 0; i < cnt && n < MAX_CANDIDATES; i++) {
        const o = base + i * OBSTACLE_STRIDE;
        if (this.near(data, o)) n = this.copy(data, o, n);
      }
    }
    return n;
  }

  /** Collider at `src[o]` within reach of the query in `q` (doubles stay in typed arrays: no boxing). */
  private near(src: Float64Array, o: number): boolean {
    const qs = this.q;
    const dx = qs[0]! - src[o]!;
    const dy = qs[1]! - src[o + 1]!;
    const dz = qs[2]! - src[o + 2]!;
    const lim = (src[o + 3]! + qs[4]!) / qs[3]!;
    return dx * dx + dy * dy + dz * dz < lim * lim;
  }

  private copy(src: Float64Array, o: number, n: number): number {
    const d = n * OBSTACLE_STRIDE;
    const cand = this.candidates;
    cand[d] = src[o]!;
    cand[d + 1] = src[o + 1]!;
    cand[d + 2] = src[o + 2]!;
    cand[d + 3] = src[o + 3]!;
    cand[d + 4] = src[o + 4]!;
    return n + 1;
  }
}

/**
 * The worksite ground: H = the crater relief (worksite-relief.ts: landmark and small rimmed craters, the same surface
 * the client draws) plus the static obstacles. The default world of solo, server and both predictors. Survey sites
 * stay where they are authored (`snapFeatures` false: the beacons stand there; the relief is dressing around them).
 */
export class WorksiteGround implements SimGround {
  readonly snapFeatures = false;
  constructor(
    readonly relief: WorksiteRelief,
    readonly obstacles: WorksiteObstacles,
  ) {}

  heightAtXYZ(x: number, y: number, z: number): number {
    return this.relief.heightAt(x, y, z);
  }
}

/** Worksite ground (crater relief + obstacles) from one shared plan. */
export function createWorksiteGround(grid: PlotGrid, radiusM: number = grid.params.radiusM): WorksiteGround {
  const plan = new WorksitePlan(radiusM, grid.count);
  return new WorksiteGround(new WorksiteRelief(grid, plan), new WorksiteObstacles(grid, plan));
}
