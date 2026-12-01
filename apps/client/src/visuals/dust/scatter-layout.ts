// Worksite scatter layout (map/visual pass 2026-11-20): pure placement of the flat worksite's rocks, crater rims, stakes,
// beacons and crates in the render space of one patch site. No GPU objects (three math only), so it runs in Node tests.
//
// Everything is world-anchored: procedural features are seeded per plot of the world grid (a plot's rocks never depend on
// where the patch is), authored items are unit directions built once from `scatter-rules.ts` and the world content. A
// build maps the features near the site into render space with the same gnomonic frame as the gameplay camera mapper
// (`PlotFrameMapper`: x = R q.e, z = -R q.t, the site's axes by 1 m finite differences of `fromPlotLocal`) and seats
// them on the visible cap (`sphereDrop`). Builds run on patch re-centres only (cold path, about every 40 m of travel).

import { Matrix4, Quaternion, Vector3 } from "three/webgpu";
import type { Vec3Like } from "@moon-cleanup/game-data";
import type { PlotId } from "@moon-cleanup/shared";
import {
  BOULDER_STRIDE,
  FADE_NONE,
  FADE_PEBBLE,
  FADE_ROCK,
  PLOT_CRATER_DRAWS,
  PLOT_CRATER_STRIDE,
  RELIEF_STRIDE,
  ROCK_VARIANTS,
  ScatterRng,
  WorksitePlan,
  WorksiteRelief,
  reliefCraterRows,
  reliefCraterVertex,
  scatterSmooth01 as smooth01,
  writeReliefCrater,
  type WorksiteSeat,
  type WorksiteStatic,
} from "@moon-cleanup/sim";
import type { IcoPlotGrid } from "@moon-cleanup/world";
import { sphereDrop } from "../lookdev/cap-geometry";
import { SCATTER_RULES, type ScatterRules } from "./scatter-rules";

export const SCATTER_LAYERS = [
  "pebbles",
  "cobbles",
  "boulders",
  "tors",
  "markers",
  "crates",
  "lamps",
  "beacons",
] as const;
export type ScatterLayerId = (typeof SCATTER_LAYERS)[number];

/** Unit rock geometry: flat base at this height (see `rockRestY` in lookdev/props). */
export const SCATTER_ROCK_BASE_Y = -0.21;
/** Rock shape variants per rock mesh (scatter.ts selects one per instance in the vertex stage). */
/** Rock shape variants per rock mesh and the per-instance fade classes: shared with the sim plan (worksite-plan.ts). */
export { FADE_NONE, FADE_PEBBLE, FADE_ROCK, ROCK_VARIANTS };
/** Marker geometry height (m) at scale 1. */
export const MARKER_HEIGHT_M = 1.2;
/**
 * Look pass 2026-11-20c: the plan's lamp poles (markers at y-scale 3.6) and survey beacons (y-scale 6) were scaled
 * stakes and read as stakes. The layout routes them to their own layers (own real-size geometry, scale 1).
 */
export const LAMP_MIN_SCALE_Y = 2.5;
export const BEACON_MIN_SCALE_Y = 4.8;
const MAX_LAMPS = 48;
const MAX_BEACONS = 32;

// Crater rims (2026-11-20, real sim relief): the profile, the placement and the shape seed are the sim's
// (packages/sim obstacles/worksite-relief.ts); the mesh samples `reliefCraterVertex`, so the drawn rim is the ground
// the sim walks on (every crater, landmark and small, is in the sim). Segments per crater: landmark craters about one
// per 1.5 m of crest (chord error ~1 cm), small craters by radius.
const LARGE_SEG_M = 1.5;
const LARGE_SEGS: readonly [number, number] = [72, 160];
const SMALL_SEGS: readonly [number, number] = [20, 32];

/** Instance buffers of one layer (matrices column-major, colours linear RGB, rock `meta`: variant + 4 x fade class). */
export class ScatterLayerBuffer {
  readonly matrices: Float32Array;
  readonly colors: Float32Array;
  readonly meta: Float32Array;
  count = 0;
  constructor(readonly max: number) {
    this.matrices = new Float32Array(max * 16);
    this.colors = new Float32Array(max * 3);
    this.meta = new Float32Array(max);
  }
}

/** One build's output: instances per layer plus the relief (crater rim) mesh arrays. Reused between builds. */
export class ScatterBuild {
  site = -1;
  readonly layers: Readonly<Record<ScatterLayerId, ScatterLayerBuffer>>;
  readonly reliefPositions: Float32Array;
  readonly reliefNormals: Float32Array;
  readonly reliefIndices: Uint16Array;
  reliefVertices = 0;
  reliefIndexCount = 0;
  craters = 0;
  constructor(rules: ScatterRules = SCATTER_RULES) {
    this.layers = {
      pebbles: new ScatterLayerBuffer(rules.pebbles.max),
      cobbles: new ScatterLayerBuffer(rules.cobbles.max),
      boulders: new ScatterLayerBuffer(rules.boulders.max),
      tors: new ScatterLayerBuffer(rules.tors.max),
      markers: new ScatterLayerBuffer(rules.markers.max),
      crates: new ScatterLayerBuffer(rules.crates.max),
      lamps: new ScatterLayerBuffer(MAX_LAMPS),
      beacons: new ScatterLayerBuffer(MAX_BEACONS),
    };
    const v = Math.min(rules.relief.maxVertices, 65_535);
    this.reliefPositions = new Float32Array(v * 3);
    this.reliefNormals = new Float32Array(v * 3);
    this.reliefIndices = new Uint16Array(rules.relief.maxIndices);
  }
}

type Seat = WorksiteSeat;

/** Holds the boulder records of one plot (`WorksitePlan.plotBoulders`). */
const BOULDER_SCRATCH_MAX = 16;

interface KeepOut {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly cos: number;
}

function normalize3(x: number, y: number, z: number): Vec3Like {
  const l = Math.hypot(x, y, z) || 1;
  return { x: x / l, y: y / l, z: z / l };
}

/**
 * Pure placement. Construct once per (grid, rules); `build(site, out)` fills a reusable `ScatterBuild`.
 */
export class ScatterLayout {
  readonly radiusM: number;
  /** The shared deterministic plan (authored items, keep-outs, procedural boulders): the sim collides with the same rocks. */
  readonly plan: WorksitePlan;
  private readonly statics: readonly WorksiteStatic[];
  private readonly keepOuts: readonly KeepOut[];
  /** Pad services, the Motor Pool and crate stacks: pebbles on the pad keep clear of these. */
  private readonly padKeepOuts: readonly KeepOut[];
  private readonly halfPlotM: number;
  /** Largest outpost pad radius + 4 m: pebbles inside it check the pad keep-outs. */
  private readonly padEdgeM: number;
  private readonly rng = new ScatterRng();
  private readonly rng2 = new ScatterRng();
  private readonly rng3 = new ScatterRng();
  private readonly boulders = new Float64Array(BOULDER_SCRATCH_MAX * BOULDER_STRIDE);
  // Site frame (refreshed per build).
  private readonly c = new Float64Array(3);
  private readonly e = new Float64Array(3);
  private readonly t = new Float64Array(3);
  private rx = 0;
  private rz = 0;
  private readonly dir = { x: 0, y: 0, z: 0 };
  private readonly nearRoutes: number[] = [];
  /** The sim's crater relief (same plan): rims are drawn from it and every instance is seated on it. */
  readonly relief: WorksiteRelief;
  /** Queued crater records of a build (stride RELIEF_STRIDE): landmark craters first (`largeCount`), then small ones. */
  private readonly pending: Float64Array;
  private readonly pendingMax: number;
  private pendingCount = 0;
  private readonly crater = new Float64Array(PLOT_CRATER_STRIDE);
  private readonly vtx = new Float64Array(4);
  private readonly udir = { x: 0, y: 0, z: 1 };
  private readonly queue: Int32Array;
  private readonly visited = new Set<number>();
  // three scratch
  private readonly m4 = new Matrix4();
  private readonly qN = new Quaternion();
  private readonly qY = new Quaternion();
  private readonly qT = new Quaternion();
  private readonly v = new Vector3();
  private readonly n = new Vector3();
  private readonly s = new Vector3();
  private readonly axis = new Vector3();
  private static readonly UP = new Vector3(0, 1, 0);

  constructor(
    readonly grid: IcoPlotGrid,
    readonly rules: ScatterRules = SCATTER_RULES,
  ) {
    this.radiusM = grid.params.radiusM;
    this.plan = new WorksitePlan(this.radiusM, grid.count, rules);
    this.halfPlotM = this.plan.halfPlotM;
    this.statics = this.plan.statics;
    this.keepOuts = this.plan.keepOuts;
    this.padKeepOuts = this.plan.padKeepOuts;
    this.padEdgeM = this.plan.padEdgeM;
    this.queue = new Int32Array(4096);
    this.relief = new WorksiteRelief(grid, this.plan);
    this.pendingMax = this.relief.landmarkCount + rules.craters.max + 16;
    this.pending = new Float64Array(this.pendingMax * RELIEF_STRIDE);
  }

  /** Authored instance count (all over the Moon); for tests / info. */
  get staticCount(): number {
    return this.statics.length;
  }

  private cosOf(distanceM: number): number {
    return this.plan.cosOf(distanceM);
  }

  /** Ground distance (m) from the unit direction (x, y, z) to the nearest outpost centre. */
  private outpostDistanceM(x: number, y: number, z: number): number {
    return this.plan.outpostDistanceM(x, y, z);
  }

  private rockColor(rng: ScatterRng): [number, number, number] {
    return this.plan.rockColor(rng);
  }

  // ---- build ----------------------------------------------------------------------------------------------------

  private setSite(site: number): void {
    const g = this.grid;
    const c = { x: 0, y: 0, z: 0 };
    const pu = { x: 0, y: 0, z: 0 };
    const pv = { x: 0, y: 0, z: 0 };
    g.fromPlotLocal(site as PlotId, 0, 0, c);
    g.fromPlotLocal(site as PlotId, 1000, 0, pu);
    g.fromPlotLocal(site as PlotId, 0, 1000, pv);
    this.c[0] = c.x;
    this.c[1] = c.y;
    this.c[2] = c.z;
    const eu = normalize3(pu.x - c.x, pu.y - c.y, pu.z - c.z);
    const tv = normalize3(pv.x - c.x, pv.y - c.y, pv.z - c.z);
    this.e[0] = eu.x;
    this.e[1] = eu.y;
    this.e[2] = eu.z;
    this.t[0] = tv.x;
    this.t[1] = tv.y;
    this.t[2] = tv.z;
  }

  /** Render-space (x, z) of a unit direction into `rx` / `rz`; false when not in the site's hemisphere. */
  private toRender(x: number, y: number, z: number): boolean {
    const c = this.c;
    const dn = x * c[0]! + y * c[1]! + z * c[2]!;
    if (!(dn > 0.05)) return false;
    const qx = x / dn - c[0]!;
    const qy = y / dn - c[1]!;
    const qz = z / dn - c[2]!;
    const R = this.radiusM;
    const e = this.e;
    const t = this.t;
    this.rx = R * (qx * e[0]! + qy * e[1]! + qz * e[2]!);
    this.rz = -R * (qx * t[0]! + qy * t[1]! + qz * t[2]!);
    return true;
  }

  /** Unit direction of render (x, z) into `out` (inverse of `toRender`: the site's gnomonic frame). */
  renderToUnit(x: number, z: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
    const c = this.c;
    const e = this.e;
    const t = this.t;
    const R = this.radiusM;
    const px = c[0]! + (e[0]! * x - t[0]! * z) / R;
    const py = c[1]! + (e[1]! * x - t[1]! * z) / R;
    const pz = c[2]! + (e[2]! * x - t[2]! * z) / R;
    const l = Math.sqrt(px * px + py * py + pz * pz);
    out.x = px / l;
    out.y = py / l;
    out.z = pz / l;
    return out;
  }

  /** Relief height (m) of the sim ground at render (x, z) of the current site. */
  reliefAt(x: number, z: number): number {
    const u = this.renderToUnit(x, z, this.udir);
    return this.relief.heightAt(u.x, u.y, u.z);
  }

  /** Inside a pad keep-out (services, Motor Pool, crate stacks). */
  private onPadService(x: number, y: number, z: number): boolean {
    for (const k of this.padKeepOuts) if (x * k.x + y * k.y + z * k.z > k.cos) return true;
    return false;
  }

  private blocked(x: number, y: number, z: number, routeCos: number): boolean {
    const s = this.nearRoutes;
    for (let i = 0; i < s.length; i += 3) if (x * s[i]! + y * s[i + 1]! + z * s[i + 2]! > routeCos) return true;
    for (const k of this.keepOuts) if (x * k.x + y * k.y + z * k.z > k.cos) return true;
    return false;
  }

  /**
   * Writes one instance at render (x, z) seated on the cap and the crater relief. `seat`: rocks rest on their flat base (buried a little,
   * more when tilted); tors are buried deeper; props stand on y = 0 of their geometry (2 cm under the surface).
   * `lift`: props rise by it (stacked crates, m); rocks and tors sink by `lift` x their height (burial). `meta`: rock
   * variant + 4 x fade class.
   */
  private write(
    buf: ScatterLayerBuffer,
    x: number,
    z: number,
    yaw: number,
    tilt: number,
    tiltAz: number,
    sx: number,
    sy: number,
    sz: number,
    r: number,
    g: number,
    b: number,
    seat: Seat,
    lift: number,
    meta = 0,
    raise = 0,
  ): boolean {
    if (buf.count >= buf.max) return false;
    const R = this.radiusM;
    const ground = sphereDrop(Math.hypot(x, z), R) + this.reliefAt(x, z) + raise;
    const n = this.n.set(x, ground + R, z).normalize();
    this.qN.setFromUnitVectors(ScatterLayout.UP, n);
    this.qY.setFromAxisAngle(ScatterLayout.UP, yaw);
    this.axis.set(Math.cos(tiltAz), 0, Math.sin(tiltAz));
    this.qT.setFromAxisAngle(this.axis, tilt);
    this.qN.multiply(this.qT).multiply(this.qY);
    let rest: number;
    if (seat === "prop") rest = -0.02 + lift;
    else {
      const sink = Math.sin(tilt) * Math.max(sx, sz) * 0.85;
      rest = sy * (-SCATTER_ROCK_BASE_Y - (seat === "tor" ? 0.09 : 0.03) - lift * 0.9) - sink;
    }
    this.v.set(x, ground, z).addScaledVector(n, rest);
    this.s.set(sx, sy, sz);
    this.m4.compose(this.v, this.qN, this.s);
    const i = buf.count++;
    this.m4.toArray(buf.matrices, i * 16);
    buf.colors[i * 3] = r;
    buf.colors[i * 3 + 1] = g;
    buf.colors[i * 3 + 2] = b;
    buf.meta[i] = meta;
    return true;
  }

  /** Queues a copy of the crater record `src[so]` (stride RELIEF_STRIDE); false when the queue is full. */
  private queueCrater(src: Float64Array, so: number): boolean {
    if (this.pendingCount >= this.pendingMax) return false;
    this.pending.set(src.subarray(so, so + RELIEF_STRIDE), this.pendingCount++ * RELIEF_STRIDE);
    return true;
  }

  /** Fills `out` for `site` in one go (cold path: first build, tests). Returns `out`. */
  build(site: number, out: ScatterBuild): ScatterBuild {
    this.begin(site, out);
    this.step(Number.POSITIVE_INFINITY);
    return out;
  }

  // ---- resumable job (re-centres: `begin`, then `step(budgetMs)` once per frame until it returns true) -------------
  private job: ScatterBuild | null = null;
  /** The first `largeCount` pending craters are the landmark ones (queued in `begin`). */
  private largeCount = 0;
  private phase = 0;
  private cursor = 0;
  private head = 0;
  private tail = 0;

  /** The job in flight targets this site (-1: none). */
  get jobSite(): number {
    return this.job !== null ? this.job.site : -1;
  }

  /** The job has finished (`out` is complete). */
  get jobDone(): boolean {
    return this.job !== null && this.phase === 4;
  }

  /** Starts building `site` into `out` (cheap: frame + near route samples). */
  begin(site: number, out: ScatterBuild): void {
    const rules = this.rules;
    this.setSite(site);
    out.site = site;
    for (const id of SCATTER_LAYERS) out.layers[id].count = 0;
    out.reliefVertices = 0;
    out.reliefIndexCount = 0;
    out.craters = 0;
    this.pendingCount = 0;
    const c = this.c;
    // Route samples near the site only (the per-candidate corridor test then scans a short list).
    const near = this.nearRoutes;
    near.length = 0;
    const nearCos = this.cosOf(rules.buildRadiusM + 30);
    const rs = this.plan.routeSamples;
    for (let i = 0; i < rs.length; i += 3) {
      if (rs[i]! * c[0]! + rs[i + 1]! * c[1]! + rs[i + 2]! * c[2]! > nearCos) near.push(rs[i]!, rs[i + 1]!, rs[i + 2]!);
    }
    // Landmark craters first (cheap, few; every instance is seated on the relief through `reliefAt`).
    const craters = this.plan.staticCraters;
    for (let i = 0; i < craters.length; i++) {
      const k = craters[i]!;
      if (k.x * c[0]! + k.y * c[1]! + k.z * c[2]! < k.cosRange) continue;
      if (!this.toRender(k.x, k.y, k.z)) continue;
      this.queueCrater(this.relief.landmarks, i * RELIEF_STRIDE);
    }
    this.largeCount = this.pendingCount;
    this.visited.clear();
    this.head = 0;
    this.tail = 0;
    this.queue[this.tail++] = site;
    this.visited.add(site);
    this.cursor = 0;
    this.phase = 1;
    this.job = out;
  }

  /**
   * Runs the job for about `budgetMs` (checked every few units of work); true once `out` is complete. Phases: 1 authored
   * items, 2 plots breadth-first, 3 crater rims.
   */
  step(budgetMs: number, now: () => number = () => performance.now()): boolean {
    const out = this.job;
    if (out === null) return false;
    const t0 = budgetMs === Number.POSITIVE_INFINITY ? 0 : now();
    const over = (): boolean => budgetMs !== Number.POSITIVE_INFINITY && now() - t0 >= budgetMs;
    const c = this.c;
    const L = out.layers;
    while (this.phase !== 4) {
      if (this.phase === 1) {
        const statics = this.statics;
        const end = Math.min(statics.length, this.cursor + 256);
        for (let i = this.cursor; i < end; i++) {
          const s = statics[i]!;
          if (s.x * c[0]! + s.y * c[1]! + s.z * c[2]! < s.cosRange) continue;
          if (!this.toRender(s.x, s.y, s.z)) continue;
          // Lamp poles and survey beacons: own layers and real-size geometry (scale 1).
          const mast = s.layer === "markers" && s.sy > LAMP_MIN_SCALE_Y;
          const k = mast ? 1 : 0;
          this.write(
            mast ? (s.sy > BEACON_MIN_SCALE_Y ? L.beacons : L.lamps) : L[s.layer],
            this.rx,
            this.rz,
            s.yaw,
            s.tilt,
            s.tiltAz,
            mast ? 1 : s.sx,
            mast ? 1 : s.sy,
            mast ? 1 : s.sz,
            s.r,
            s.g,
            s.b,
            s.seat,
            s.lift,
            s.meta,
            -0.04 * k,
          );
        }
        this.cursor = end;
        if (end >= statics.length) this.phase = 2;
      } else if (this.phase === 2) {
        for (let n = 0; n < 4 && this.head < this.tail; n++) this.stepPlot(out);
        if (this.head >= this.tail) {
          this.phase = 3;
          this.cursor = 0;
        }
      } else {
        if (this.cursor < this.pendingCount) this.reliefCrater(this.cursor++, out);
        if (this.cursor >= this.pendingCount) this.phase = 4;
      }
      if (this.phase !== 4 && over()) return false;
    }
    return true;
  }

  /** Breadth-first: pops one plot (nearest first, so a full layer drops the far ones), queues its neighbours. */
  private stepPlot(out: ScatterBuild): void {
    const rules = this.rules;
    const grid = this.grid;
    const c = this.c;
    const buildCos = this.cosOf(rules.buildRadiusM + this.halfPlotM);
    const queue = this.queue;
    const visited = this.visited;
    const nb = grid.neighborTable;
    const centers = grid.centers;
    const p = queue[this.head++]!;
    for (let k = 0; k < 6; k++) {
      const q = nb[p * 6 + k]!;
      if (q < 0 || visited.has(q)) continue;
      visited.add(q);
      const dot = centers[q * 3]! * c[0]! + centers[q * 3 + 1]! * c[1]! + centers[q * 3 + 2]! * c[2]!;
      if (dot < buildCos || this.tail >= queue.length) continue;
      queue[this.tail++] = q;
    }
    this.plotFeatures(
      p,
      out,
      this.rng,
      this.dir,
      this.halfPlotM,
      this.cosOf(rules.routeClearM),
      rules.pebbles.radiusM,
      rules.buildRadiusM,
      rules.frontier,
    );
  }

  private plotFeatures(
    p: number,
    out: ScatterBuild,
    rng: ScatterRng,
    dir: { x: number; y: number; z: number },
    half: number,
    routeCos: number,
    pebbleR: number,
    buildR: number,
    fr: ScatterRules["frontier"],
  ): void {
    const rules = this.rules;
    const grid = this.grid;
    const L = out.layers;
    const cx = grid.centers[p * 3]!;
    const cy = grid.centers[p * 3 + 1]!;
    const cz = grid.centers[p * 3 + 2]!;
    const outpostM = this.outpostDistanceM(cx, cy, cz);
    const ramp = smooth01((outpostM - fr.fromM) / (fr.toM - fr.fromM));
    const density = fr.floor + (1 - fr.floor) * ramp;

    // Craters: the sim plan's crater of this plot (the same relief the sim walks on). The stream's first
    // PLOT_CRATER_DRAWS draws are the crater's; skipping them keeps every later feature of this plot stable.
    rng.reset(this.plan.plotFeatureSeed(p));
    for (let i = 0; i < PLOT_CRATER_DRAWS; i++) rng.next();
    {
      const cd = this.crater;
      if (
        this.plan.plotCrater(grid, p, cd) &&
        this.toRender(cd[0]!, cd[1]!, cd[2]!) &&
        Math.hypot(this.rx, this.rz) < buildR
      ) {
        const radius = cd[3]!;
        const seed = cd[5]!;
        const ejecta = cd[6]! === 1;
        const ejectaPhase = cd[7]!;
        const x = this.rx;
        const z = this.rz;
        if (this.pendingCount < this.pendingMax) {
          const o = this.pendingCount++ * RELIEF_STRIDE;
          writeReliefCrater(
            this.pending,
            o,
            cd[0]!,
            cd[1]!,
            cd[2]!,
            radius,
            cd[4]!,
            seed,
            false,
            this.radiusM,
            this.rng3,
          );
        }
        {
          if (ejecta && radius > 2.5) {
            // A couple of blocks thrown onto the apron.
            this.rng2.reset(seed);
            const n = 1 + Math.floor(this.rng2.next() * 3);
            for (let i = 0; i < n; i++) {
              const a = ejectaPhase + this.rng2.range(-0.9, 0.9) + i * 2.1;
              const r = radius * this.rng2.range(1.05, 1.6);
              const size = Math.min(0.9, radius * this.rng2.range(0.06, 0.14));
              const col = this.rockColor(this.rng2);
              this.write(
                size * 1.2 < rules.cobbleMaxM ? L.cobbles : L.boulders,
                x + Math.cos(a) * r,
                z + Math.sin(a) * r,
                this.rng2.range(0, 6.3),
                this.rng2.range(0, 0.25),
                this.rng2.range(0, 6.3),
                size * 1.2,
                size * 0.75,
                size,
                col[0],
                col[1],
                col[2],
                "rock",
                0.15,
                FADE_ROCK * ROCK_VARIANTS + WorksitePlan.variant(this.rng2),
              );
            }
          }
        }
      }
    }

    // Boulders: the shared plan's cluster for this plot (world-anchored, same rocks the sim collides with).
    {
      const b = this.boulders;
      const nb = this.plan.plotBoulders(grid, p, b);
      for (let i = 0; i < nb; i++) {
        const o = i * BOULDER_STRIDE;
        if (!this.toRender(b[o]!, b[o + 1]!, b[o + 2]!) || Math.hypot(this.rx, this.rz) > buildR) continue;
        const sx = b[o + 6]!;
        const sz = b[o + 8]!;
        this.write(
          Math.max(sx, sz) < rules.cobbleMaxM ? L.cobbles : L.boulders,
          this.rx,
          this.rz,
          b[o + 3]!,
          b[o + 4]!,
          b[o + 5]!,
          sx,
          b[o + 7]!,
          sz,
          b[o + 9]!,
          b[o + 10]!,
          b[o + 11]!,
          "rock",
          b[o + 12]!,
          b[o + 13]!,
        );
      }
    }

    // Cobbles: the knee-high sprinkle between the boulders, from just outside the pad ring, a little bigger out front.
    const co = rules.cobbles;
    {
      const roll = rng.next();
      const n = rng.int(co.perPlot[0], co.perPlot[1]);
      const grow = 1 + 0.3 * ramp;
      for (let i = 0; i < co.perPlot[1]; i++) {
        const u = rng.range(-half, half);
        const v = rng.range(-half, half);
        const sizeT = rng.next() ** 1.6;
        const yaw = rng.range(0, Math.PI * 2);
        const tilt = rng.range(0, 0.45);
        const tiltAz = rng.range(0, Math.PI * 2);
        const sxm = rng.range(0.8, 1.4);
        const sym = rng.range(0.45, 0.95);
        const szm = rng.range(0.75, 1.2);
        const bury = rng.range(0, 0.35);
        const meta = FADE_ROCK * ROCK_VARIANTS + WorksitePlan.variant(rng);
        const col = this.rockColor(rng);
        if (roll >= co.chancePerPlot * (0.6 + 0.4 * density) || i >= n) continue;
        grid.fromPlotLocal(p as PlotId, u * 1000, v * 1000, dir);
        if (this.outpostDistanceM(dir.x, dir.y, dir.z) < co.outpostClearM) continue;
        if (this.blocked(dir.x, dir.y, dir.z, routeCos)) continue;
        if (!this.toRender(dir.x, dir.y, dir.z) || Math.hypot(this.rx, this.rz) > buildR) continue;
        const size = (co.sizeM[0] + (co.sizeM[1] - co.sizeM[0]) * sizeT) * grow;
        this.write(
          L.cobbles,
          this.rx,
          this.rz,
          yaw,
          tilt,
          tiltAz,
          size * sxm,
          size * sym,
          size * szm,
          col[0],
          col[1],
          col[2],
          "rock",
          bury,
          meta,
        );
      }
    }

    // Pebbles last (their radius is the smallest: skipping them never shifts another feature's draws).
    const pe = rules.pebbles;
    const plotRender = this.toRender(cx, cy, cz) ? Math.hypot(this.rx, this.rz) : Infinity;
    if (plotRender > pebbleR + half) return;
    const pebbleDensity = 0.7 + 0.3 * density;
    const pebbleRouteCos = this.cosOf(Math.max(1, rules.routeClearM - 2));
    const singles = rng.int(pe.singlesPerPlot[0], pe.singlesPerPlot[1]);
    const clusters = rng.int(pe.clustersPerPlot[0], pe.clustersPerPlot[1]);
    const total = singles + clusters;
    for (let k = 0; k < total; k++) {
      const single = k < singles;
      const u0 = rng.range(-half, half);
      const v0 = rng.range(-half, half);
      const n = single ? 1 : Math.round(rng.int(pe.perCluster[0], pe.perCluster[1]) * pebbleDensity);
      for (let i = 0; i < n; i++) {
        const a = rng.range(0, Math.PI * 2);
        const r = single ? 0 : pe.clusterSpreadM * Math.sqrt(rng.next());
        const size = pe.sizeM[0] + (pe.sizeM[1] - pe.sizeM[0]) * rng.next() ** 2.6;
        const yaw = rng.range(0, Math.PI * 2);
        const tilt = rng.range(0, 0.45);
        const tiltAz = rng.range(0, Math.PI * 2);
        const sxm = rng.range(0.9, 1.5);
        const sym = rng.range(0.5, 0.95);
        const meta = FADE_PEBBLE * ROCK_VARIANTS + WorksitePlan.variant(rng);
        const col = this.rockColor(rng);
        grid.fromPlotLocal(p as PlotId, (u0 + Math.cos(a) * r) * 1000, (v0 + Math.sin(a) * r) * 1000, dir);
        const om = this.outpostDistanceM(dir.x, dir.y, dir.z);
        if (om < pe.outpostClearM) continue;
        if (om < this.padEdgeM && this.onPadService(dir.x, dir.y, dir.z)) continue;
        if (this.blocked(dir.x, dir.y, dir.z, pebbleRouteCos)) continue;
        if (!this.toRender(dir.x, dir.y, dir.z) || Math.hypot(this.rx, this.rz) > pebbleR) continue;
        this.write(
          L.pebbles,
          this.rx,
          this.rz,
          yaw,
          tilt,
          tiltAz,
          size * sxm,
          size * sym,
          size,
          col[0] * 0.95,
          col[1] * 0.95,
          col[2] * 0.95,
          "rock",
          0.1,
          meta,
        );
      }
    }
  }

  /** One crater's rim into the relief mesh (regolith material: the dust layer and sweeping show on it). */
  private reliefCrater(k: number, out: ScatterBuild): void {
    const R = this.radiusM;
    const pos = out.reliefPositions;
    const nor = out.reliefNormals;
    const idx = out.reliefIndices;
    const maxV = pos.length / 3;
    let nv = out.reliefVertices;
    let ni = out.reliefIndexCount;
    const large = k < this.largeCount;
    if (!large && out.craters >= this.rules.craters.max) return;
    const rec = this.pending;
    const o = k * RELIEF_STRIDE;
    const radiusM = rec[o + 9]!;
    const rows = reliefCraterRows(rec, o);
    const segs = large
      ? Math.max(LARGE_SEGS[0], Math.min(LARGE_SEGS[1], Math.round((2 * Math.PI * radiusM) / LARGE_SEG_M)))
      : Math.max(SMALL_SEGS[0], Math.min(SMALL_SEGS[1], Math.round(radiusM * 3.6)));
    const verts = rows * segs;
    const tris = (rows - 1) * segs * 6;
    if (nv + verts > maxV || ni + tris > idx.length) return;
    const vtx = this.vtx;
    const base = nv;
    for (let r = 0; r < rows; r++) {
      for (let i = 0; i < segs; i++) {
        const th = (i / segs) * Math.PI * 2;
        reliefCraterVertex(rec, o, Math.cos(th), Math.sin(th), r, R, vtx);
        this.toRender(vtx[0]!, vtx[1]!, vtx[2]!);
        const x = this.rx;
        const z = this.rz;
        const p3 = (nv + r * segs + i) * 3;
        pos[p3] = x;
        pos[p3 + 1] = sphereDrop(Math.hypot(x, z), R) + vtx[3]!;
        pos[p3 + 2] = z;
        nor[p3] = 0;
        nor[p3 + 1] = 0;
        nor[p3 + 2] = 0;
      }
    }
    for (let r = 0; r + 1 < rows; r++) {
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        const a = base + r * segs + i;
        const b = base + r * segs + j;
        const cc = base + (r + 1) * segs + i;
        const d = base + (r + 1) * segs + j;
        idx[ni++] = a;
        idx[ni++] = b;
        idx[ni++] = cc;
        idx[ni++] = b;
        idx[ni++] = d;
        idx[ni++] = cc;
        accumulate(pos, nor, a, b, cc);
        accumulate(pos, nor, b, d, cc);
      }
    }
    for (let v = base; v < base + verts; v++) {
      const p3 = v * 3;
      const l = Math.hypot(nor[p3]!, nor[p3 + 1]!, nor[p3 + 2]!) || 1;
      nor[p3] = nor[p3]! / l;
      nor[p3 + 1] = nor[p3 + 1]! / l;
      nor[p3 + 2] = nor[p3 + 2]! / l;
    }
    nv += verts;
    if (!large) out.craters++;
    out.reliefVertices = nv;
    out.reliefIndexCount = ni;
  }
}

/** Adds the (area-weighted) face normal of triangle a, b, c (counter-clockwise from above) to its three vertices. */
function accumulate(pos: Float32Array, nor: Float32Array, a: number, b: number, c: number): void {
  const ax = pos[a * 3]!;
  const ay = pos[a * 3 + 1]!;
  const az = pos[a * 3 + 2]!;
  const ux = pos[b * 3]! - ax;
  const uy = pos[b * 3 + 1]! - ay;
  const uz = pos[b * 3 + 2]! - az;
  const vx = pos[c * 3]! - ax;
  const vy = pos[c * 3 + 1]! - ay;
  const vz = pos[c * 3 + 2]! - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  addTo(nor, a, nx, ny, nz);
  addTo(nor, b, nx, ny, nz);
  addTo(nor, c, nx, ny, nz);
}

function addTo(nor: Float32Array, v: number, x: number, y: number, z: number): void {
  nor[v * 3] = nor[v * 3]! + x;
  nor[v * 3 + 1] = nor[v * 3 + 1]! + y;
  nor[v * 3 + 2] = nor[v * 3 + 2]! + z;
}
