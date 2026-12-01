// Worksite relief (2026-11-20): the real ground height of the flat worksite. The crater rims the client draws (landmark
// craters: the Old Basin and the Survey Point rims / craters; small rimmed craters seeded per plot) are the SAME surface
// the sim walks, drives and settles on: one profile function, one placement (`WorksitePlan`), one shape seed. The client
// relief mesh (apps/client visuals/dust/scatter-layout.ts) samples `reliefCraterVertex` at its vertices, so sim height and
// the drawn surface agree to the mesh's chord error (about 1 cm; see scatter-layout.test.ts).
//
// Profile of one crater: a raised ring (the bowl floor inside the first row and the plain outside the last row stay at
// H = 0), piecewise linear in s = d / (radius * rj(theta)) between fixed rows, row heights rim(theta) * f(row). The rim
// wobble and the radius jitter are short sine series of the bearing theta in the crater's own tangent frame (world
// anchored: the same on every patch re-centre). They are evaluated from cos / sin of theta by complex multiplication, so
// the tick path uses only + - * / sqrt (identical on every engine). Overlapping craters: the higher surface wins (max).
//
// Cost: landmark craters are a short linear list (a dot product each to reject); small craters come from a direct-mapped
// per-plot cache of the craters that can reach the plot (a cache miss regenerates identical data from the pure plan, so
// the result never depends on the cache state). Points near an outpost skip the plot lookup (no small craters there).
// Allocation-free after construction.

import { PLOT_FRAME_HALF_M, type PlotGrid, type PlotId } from "@moon-cleanup/shared";
import { PLOT_CRATER_STRIDE, ScatterRng, scatterSmooth01, type WorksitePlan } from "./worksite-plan";

/** Profile rows (fraction of the crest radius), bowl edge to outer apron. The first and last rows tuck under H = 0. */
export const CRATER_ROWS_SMALL: readonly number[] = [0.55, 0.78, 0.93, 1.0, 1.12, 1.4, 1.75];
/** Landmark craters: a wider bowl with a steep upper inner wall under a tall crest. */
export const CRATER_ROWS_LARGE: readonly number[] = [0.42, 0.6, 0.74, 0.85, 0.93, 1.0, 1.06, 1.2, 1.45, 1.8];
/** Inner-wall exponent: small craters a soft rise, landmark craters a steep upper wall. */
export const CRATER_WALL_EXP_SMALL = 1.6;
export const CRATER_WALL_EXP_LARGE = 2.3;
/** The edge rows sit this far below H = 0 (the drawn mesh meets the ground plane without a seam). */
export const CRATER_TUCK_M = 0.03;
/** Radius jitter bounds (1 +- (0.05 + 0.03)). */
export const CRATER_RJ_MAX = 1.08;
const CRATER_RJ_MIN = 0.92;

function rowFactors(rows: readonly number[], exp: number): Float64Array {
  const f = new Float64Array(rows.length);
  const s0 = rows[0]!;
  const sEnd = rows[rows.length - 1]!;
  for (let r = 1; r < rows.length - 1; r++) {
    const sr = rows[r]!;
    f[r] = sr <= 1 ? scatterSmooth01((sr - s0) / (1 - s0)) ** exp : (1 - scatterSmooth01((sr - 1) / (sEnd - 1))) ** 2;
  }
  return f;
}

const ROWS_S = Float64Array.from(CRATER_ROWS_SMALL);
const ROWS_L = Float64Array.from(CRATER_ROWS_LARGE);
const F_S = rowFactors(CRATER_ROWS_SMALL, CRATER_WALL_EXP_SMALL);
const F_L = rowFactors(CRATER_ROWS_LARGE, CRATER_WALL_EXP_LARGE);

/**
 * Stride of one relief crater record: centre (unit) 0..2, east 3..5, north 6..8, radius 9, rim crest 10, cos of the
 * reach angle 11, large flag 12, floor radius (m, no relief inside) 13, cos / sin of the five shape phases 14..23.
 */
export const RELIEF_STRIDE = 24;
const RAD = 9;
const RIM = 10;
const COS_REACH = 11;
const LARGE = 12;
const FLOOR = 13;
const PH = 14;

/**
 * Writes the relief record of a crater at unit centre (x, y, z) into `out[o]`. The shape phases come from `seed` (five
 * `range(0, 6.3)` draws: the same as the client mesh has always used). Cold path.
 */
export function writeReliefCrater(
  out: Float64Array,
  o: number,
  x: number,
  y: number,
  z: number,
  radiusM: number,
  rimM: number,
  seed: number,
  large: boolean,
  moonRadiusM: number,
  rng: ScatterRng,
): void {
  // Tangent frame: east = normalise(ref x c) with ref = +Y (-Z near the poles), north = c x east (plot-frame handedness).
  const pole = Math.abs(y) > 0.99;
  const rx = 0;
  const ry = pole ? 0 : 1;
  const rz = pole ? -1 : 0;
  let ex = ry * z - rz * y;
  let ey = rz * x - rx * z;
  let ez = rx * y - ry * x;
  const el = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
  ex /= el;
  ey /= el;
  ez /= el;
  const nx = y * ez - z * ey;
  const ny = z * ex - x * ez;
  const nz = x * ey - y * ex;
  const rows = large ? CRATER_ROWS_LARGE : CRATER_ROWS_SMALL;
  out[o] = x;
  out[o + 1] = y;
  out[o + 2] = z;
  out[o + 3] = ex;
  out[o + 4] = ey;
  out[o + 5] = ez;
  out[o + 6] = nx;
  out[o + 7] = ny;
  out[o + 8] = nz;
  out[o + RAD] = radiusM;
  out[o + RIM] = rimM;
  out[o + COS_REACH] = Math.cos(
    Math.min(Math.PI, (radiusM * rows[rows.length - 1]! * CRATER_RJ_MAX + 0.5) / moonRadiusM),
  );
  out[o + LARGE] = large ? 1 : 0;
  out[o + FLOOR] = radiusM * rows[0]! * CRATER_RJ_MIN;
  rng.reset(seed);
  for (let i = 0; i < 5; i++) {
    const a = rng.range(0, 6.3);
    out[o + PH + 2 * i] = Math.cos(a);
    out[o + PH + 2 * i + 1] = Math.sin(a);
  }
}

/** Scratch of `shapeAt`: rim crest (m) and radius jitter at a bearing. */
const shape = new Float64Array(2);

/** Rim crest (m) into shape[0] and radius jitter into shape[1] at the bearing (c1, s1) = (cos, sin) of theta. */
function shapeAt(rec: Float64Array, o: number, c1: number, s1: number): void {
  const c2 = c1 * c1 - s1 * s1;
  const s2 = 2 * c1 * s1;
  const c3 = c2 * c1 - s2 * s1;
  const s3 = s2 * c1 + c2 * s1;
  const c5 = c3 * c2 - s3 * s2;
  const s5 = s3 * c2 + c3 * s2;
  const c7 = c5 * c2 - s5 * s2;
  const s7 = s5 * c2 + c5 * s2;
  const c9 = c7 * c2 - s7 * s2;
  const s9 = s7 * c2 + c7 * s2;
  const p = o + PH;
  // sin(k theta + a) = sin(k theta) cos(a) + cos(k theta) sin(a). Small craters drop the 9th / 7th harmonics: their
  // meshes have 20-32 segments, too few to follow them (the sim would part from the drawn rim by ~9 cm).
  const hi = rec[o + LARGE]! === 1 ? 1 : 0;
  const wobble =
    0.5 * (s3 * rec[p]! + c3 * rec[p + 1]!) +
    0.3 * (s5 * rec[p + 2]! + c5 * rec[p + 3]!) +
    0.2 * hi * (s9 * rec[p + 4]! + c9 * rec[p + 5]!);
  shape[0] = rec[o + RIM]! * (1 + 0.3 * wobble);
  shape[1] = 1 + 0.05 * (s2 * rec[p + 6]! + c2 * rec[p + 7]!) + 0.03 * hi * (s7 * rec[p + 8]! + c7 * rec[p + 9]!);
}

/**
 * Relief height (m, >= 0) of the crater record at `rec[o]` at the unit direction (ux, uy, uz). 0 outside its reach and
 * on its bowl floor.
 */
export function reliefCraterHeight(
  rec: Float64Array,
  o: number,
  ux: number,
  uy: number,
  uz: number,
  moonRadiusM: number,
): number {
  const dn = ux * rec[o]! + uy * rec[o + 1]! + uz * rec[o + 2]!;
  if (!(dn > rec[o + COS_REACH]!)) return 0;
  const k = moonRadiusM / dn;
  // Gnomonic local metres: a east, b south (the render frame's x / z orientation).
  const a = k * (ux * rec[o + 3]! + uy * rec[o + 4]! + uz * rec[o + 5]!);
  const b = -k * (ux * rec[o + 6]! + uy * rec[o + 7]! + uz * rec[o + 8]!);
  const d2 = a * a + b * b;
  const floor = rec[o + FLOOR]!;
  if (d2 <= floor * floor) return 0;
  const d = Math.sqrt(d2);
  shapeAt(rec, o, a / d, b / d);
  const s = d / (rec[o + RAD]! * shape[1]!);
  const large = rec[o + LARGE]! === 1;
  const rows = large ? ROWS_L : ROWS_S;
  const f = large ? F_L : F_S;
  const last = rows.length - 1;
  if (s <= rows[0]! || s >= rows[last]!) return 0;
  let r = 0;
  while (r + 1 < last && rows[r + 1]! < s) r++;
  const rim = shape[0]!;
  const h0 = r === 0 ? -CRATER_TUCK_M : rim * f[r]!;
  const h1 = r + 1 === last ? -CRATER_TUCK_M : rim * f[r + 1]!;
  const h = h0 + ((h1 - h0) * (s - rows[r]!)) / (rows[r + 1]! - rows[r]!);
  return h > 0 ? h : 0;
}

/**
 * Mesh vertex of the crater record at `rec[o]`: bearing (cosT, sinT) in the crater frame (east, south), profile row
 * `row`. Writes the unit direction into out[0..2] and the height (m; edge rows -CRATER_TUCK_M) into out[3].
 */
export function reliefCraterVertex(
  rec: Float64Array,
  o: number,
  cosT: number,
  sinT: number,
  row: number,
  moonRadiusM: number,
  out: Float64Array,
): void {
  shapeAt(rec, o, cosT, sinT);
  const large = rec[o + LARGE]! === 1;
  const rows = large ? ROWS_L : ROWS_S;
  const f = large ? F_L : F_S;
  const rho = rows[row]! * rec[o + RAD]! * shape[1]!;
  const a = (cosT * rho) / moonRadiusM;
  const b = (sinT * rho) / moonRadiusM;
  // p = c + east a - north b (b is south).
  const px = rec[o]! + rec[o + 3]! * a - rec[o + 6]! * b;
  const py = rec[o + 1]! + rec[o + 4]! * a - rec[o + 7]! * b;
  const pz = rec[o + 2]! + rec[o + 5]! * a - rec[o + 8]! * b;
  const l = Math.sqrt(px * px + py * py + pz * pz);
  out[0] = px / l;
  out[1] = py / l;
  out[2] = pz / l;
  out[3] = row === 0 || row === rows.length - 1 ? -CRATER_TUCK_M : shape[0]! * f[row]!;
}

/** Profile row count of a record (small 7, large 10). */
export function reliefCraterRows(rec: Float64Array, o: number): number {
  return rec[o + LARGE]! === 1 ? ROWS_L.length : ROWS_S.length;
}

const SLOTS = 256;
/** Small craters that can reach one plot (plot + about two rings at 0.2 per plot: far below this). */
const PER_PLOT = 12;
const BFS_MAX = 64;

/** The worksite's crater relief: `heightAt` is the H of the flat worksite ground. Construct once per (grid, plan). */
export class WorksiteRelief {
  readonly radiusM: number;
  /** Landmark crater records (stride RELIEF_STRIDE). */
  readonly landmarks: Float64Array;
  readonly landmarkCount: number;
  private readonly outposts: Float64Array;
  /** Points closer to an outpost than this (cos) have no small crater in reach. */
  private readonly smallFreeCos: number;
  private readonly bfsCos: number;
  private readonly slotPlot = new Int32Array(SLOTS).fill(-1);
  private readonly slotCount = new Int32Array(SLOTS);
  private readonly slotData = new Float64Array(SLOTS * PER_PLOT * RELIEF_STRIDE);
  private readonly rng = new ScatterRng();
  private readonly rec = new Float64Array(PLOT_CRATER_STRIDE);
  private readonly bfs = new Int32Array(BFS_MAX);
  private readonly nb = new Int32Array(6);
  private readonly dir = { x: 0, y: 0, z: 0 };
  private readonly cdir = { x: 0, y: 0, z: 0 };
  private hint = -1;

  constructor(
    readonly grid: PlotGrid,
    readonly plan: WorksitePlan,
  ) {
    const R = plan.radiusM;
    this.radiusM = R;
    const craters = plan.staticCraters;
    this.landmarkCount = craters.length;
    this.landmarks = new Float64Array(craters.length * RELIEF_STRIDE);
    for (let i = 0; i < craters.length; i++) {
      const k = craters[i]!;
      writeReliefCrater(this.landmarks, i * RELIEF_STRIDE, k.x, k.y, k.z, k.radiusM, k.rimM, k.seed, true, R, this.rng);
    }
    this.outposts = new Float64Array(plan.outposts.length * 3);
    plan.outposts.forEach((op, i) => {
      this.outposts[i * 3] = op.x;
      this.outposts[i * 3 + 1] = op.y;
      this.outposts[i * 3 + 2] = op.z;
    });
    const cr = plan.rules.craters;
    const smallReach = cr.radiusM[1] * CRATER_ROWS_SMALL[CRATER_ROWS_SMALL.length - 1]! * CRATER_RJ_MAX;
    // plotCrater keeps a crater centre beyond outpostClearM + radius; its reach is about 1.9 radius.
    const freeM = cr.outpostClearM - cr.radiusM[1] * (smallReach / cr.radiusM[1] - 1) - 1;
    this.smallFreeCos = freeM > 0 ? Math.cos(freeM / R) : 2;
    // Plots whose crater can reach a point of plot p: centre within point reach + centre offset + crater reach.
    this.bfsCos = Math.cos((PLOT_FRAME_HALF_M + plan.halfPlotM * Math.SQRT2 + smallReach + 2) / R);
  }

  /** Relief height H (m, >= 0) at the unit direction (ux, uy, uz). Allocation-free. */
  heightAt(ux: number, uy: number, uz: number): number {
    const R = this.radiusM;
    let best = 0;
    const L = this.landmarks;
    const end = this.landmarkCount * RELIEF_STRIDE;
    for (let o = 0; o < end; o += RELIEF_STRIDE) {
      const h = reliefCraterHeight(L, o, ux, uy, uz, R);
      if (h > best) best = h;
    }
    const os = this.outposts;
    for (let i = 0; i < os.length; i += 3) {
      if (ux * os[i]! + uy * os[i + 1]! + uz * os[i + 2]! > this.smallFreeCos) return best;
    }
    const dir = this.dir;
    dir.x = ux;
    dir.y = uy;
    dir.z = uz;
    const p = this.hint >= 0 ? this.grid.plotAt(dir, this.hint as PlotId) : this.grid.plotAt(dir);
    this.hint = p;
    const slot = this.slotOf(p);
    const n = this.slotCount[slot]!;
    const data = this.slotData;
    const base = slot * PER_PLOT * RELIEF_STRIDE;
    for (let i = 0; i < n; i++) {
      const h = reliefCraterHeight(data, base + i * RELIEF_STRIDE, ux, uy, uz, R);
      if (h > best) best = h;
    }
    return best;
  }

  /**
   * Small-crater records that can reach plot `p` into `out` (stride RELIEF_STRIDE, at most `max`); returns how many.
   * Cold path (tests, tools).
   */
  smallCratersNear(p: number, out: Float64Array, max: number): number {
    const slot = this.slotOf(p);
    const n = Math.min(max, this.slotCount[slot]!);
    out.set(this.slotData.subarray(slot * PER_PLOT * RELIEF_STRIDE, (slot * PER_PLOT + n) * RELIEF_STRIDE));
    return n;
  }

  /** Cache slot holding the small craters in reach of plot `p` (built on a miss: breadth-first over nearby plots). */
  private slotOf(p: number): number {
    const slot = p & (SLOTS - 1);
    if (this.slotPlot[slot] === p) return slot;
    const grid = this.grid;
    const plan = this.plan;
    const R = this.radiusM;
    const c = grid.fromPlotLocal(p as PlotId, 0, 0, this.cdir);
    const pcx = c.x;
    const pcy = c.y;
    const pcz = c.z;
    const bfs = this.bfs;
    const nb = this.nb;
    const rec = this.rec;
    const data = this.slotData;
    const base = slot * PER_PLOT * RELIEF_STRIDE;
    const sEnd = CRATER_ROWS_SMALL[CRATER_ROWS_SMALL.length - 1]! * CRATER_RJ_MAX;
    let m = 0;
    let n = 1;
    bfs[0] = p;
    for (let head = 0; head < n; head++) {
      const q = bfs[head]!;
      if (m < PER_PLOT && plan.plotCrater(grid, q, rec, 0)) {
        const dot = rec[0]! * pcx + rec[1]! * pcy + rec[2]! * pcz;
        const reachM = PLOT_FRAME_HALF_M + rec[3]! * sEnd + 1;
        if (dot > Math.cos(reachM / R)) {
          writeReliefCrater(
            data,
            base + m * RELIEF_STRIDE,
            rec[0]!,
            rec[1]!,
            rec[2]!,
            rec[3]!,
            rec[4]!,
            rec[5]!,
            false,
            R,
            this.rng,
          );
          m++;
        }
      }
      const view = grid.neighbors(q as PlotId);
      const nn = view.length;
      for (let k = 0; k < nn; k++) nb[k] = view[k]!;
      for (let k = 0; k < nn; k++) {
        const id = nb[k]!;
        if (id < 0 || n >= BFS_MAX) continue;
        let seen = false;
        for (let j = 0; j < n; j++) {
          if (bfs[j] === id) {
            seen = true;
            break;
          }
        }
        if (seen) continue;
        const cc = grid.fromPlotLocal(id as PlotId, 0, 0, this.cdir);
        if (cc.x * pcx + cc.y * pcy + cc.z * pcz > this.bfsCos) bfs[n++] = id;
      }
    }
    this.slotPlot[slot] = p;
    this.slotCount[slot] = m;
    return slot;
  }
}
