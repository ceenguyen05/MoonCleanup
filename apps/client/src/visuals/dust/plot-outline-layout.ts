// Plot outlines of the flat worksite, the pure half (no three.js objects, runs in Node tests): which plots are near the
// patch site, their hexagon borders in the patch's render space (x east, y up, z south, metres), and the per-plot outline
// state read from the dust ledger view. The GPU half is plot-outlines.ts.
//
// Geometry: the corners of a plot are the Voronoi vertices of its cell (circumcentres of the plot and two neighbours in
// a row, as packages/world plot-attributes). The patch's render frame is the gnomonic projection on the site's tangent
// plane, so the great-circle border arcs are straight lines in (x, z). A border line is drawn a little inside its own
// plot (OUTLINE_INSET_M), so two plots side by side each show their own state. Heights follow the cap and the crater
// relief the sim walks on; an edge with relief on it gets more segments than a flat one.
//
// A build runs in time slices on a patch re-centre (`begin` / `step`), never per frame; nothing here allocates after
// construction.

import { PLOT_NEIGHBOR_SLOTS, PlotState } from "@moon-cleanup/shared";
import type { IcoPlotGrid } from "@moon-cleanup/world";
import { sphereDrop } from "../lookdev/cap-geometry";
import { FloorMask } from "./plot-footprints";

const NB = PLOT_NEIGHBOR_SLOTS;

/** Plots with their centre inside this ground distance of the site get an outline (the player is at most ~48 m off it). */
export const OUTLINE_RADIUS_M = 118;
/** Plots one build can hold (a disc of OUTLINE_RADIUS_M holds about 145). */
export const OUTLINE_MAX_PLOTS = 176;
/** The border line sits this far inside its own plot (m). */
export const OUTLINE_INSET_M = 0.2;
/** Height of the line above the ground (m). */
export const OUTLINE_LIFT_M = 0.035;
/** Segments of a border edge on flat ground (about 10 m: the cap's sagitta over 5 m is 2 mm) and over crater relief. */
export const OUTLINE_SEGS_FLAT = 2;
export const OUTLINE_SEGS_RELIEF = 14;
/** Shorter leftovers of an edge beside a built floor are dropped (m). */
export const OUTLINE_MIN_RUN_M = 0.2;
/** Samples per edge that decide between the two. */
const PROBES = 5;
/** Vertex budget: every plot flat, plus 120 edges with relief. */
export const OUTLINE_MAX_VERTS =
  OUTLINE_MAX_PLOTS * NB * (OUTLINE_SEGS_FLAT + 1) * 2 + 120 * (OUTLINE_SEGS_RELIEF + 1) * 2;
export const OUTLINE_MAX_INDICES = OUTLINE_MAX_VERTS * 3;

/** Floats per vertex of `PlotOutlineBuild.line`. */
export const OUTLINE_LINE_STRIDE = 4;

/** Height source: the worksite's crater relief (`WorksiteRelief`); null = the bare cap. */
export interface ReliefHeights {
  heightAt(ux: number, uy: number, uz: number): number;
}

/** What outlines read of the dust ledger (`WorldDustLedger` and the Solo view satisfy it). */
export interface PlotStateView {
  readonly state: Uint8Array;
  /** Remaining dust 0 .. 255 per plot; absent: only the state is shown (no progress ring). */
  readonly frac?: Uint8Array;
  /** Dust level per plot; 0 = no dust there at all (no outline). */
  readonly levelOf?: Uint8Array;
}

/** Outline kinds (colour and pattern). */
export const OutlineKind = { None: 0, Dusty: 1, Progress: 2, Done: 3 } as const;

/** Outline kind of a plot from its ledger state and remaining fraction. */
export function outlineKind(state: number, frac255: number): number {
  if (state === PlotState.Empty) return OutlineKind.None;
  if (state === PlotState.Polished) return OutlineKind.Done;
  return state === PlotState.Opened || frac255 < 255 ? OutlineKind.Progress : OutlineKind.Dusty;
}

/** Cleaned share 0 .. 1 (1 only when Polished: an almost finished plot never shows a closed ring). */
export function outlineProgress(state: number, frac255: number): number {
  if (state === PlotState.Polished || state === PlotState.Empty) return 1;
  const p = 1 - frac255 / 255;
  return p > 0.985 ? 0.985 : p;
}

/**
 * Unit directions of the Voronoi corners of `plot` into `out` (x, y, z per corner, at most 6): corner k lies between
 * neighbours k and k + 1. Returns the corner count (5 on a pentagon). No allocation.
 */
export function plotCorners(grid: IcoPlotGrid, plot: number, out: Float64Array): number {
  const c = grid.centers;
  const nb = grid.neighborTable;
  const base = plot * NB;
  const n = nb[base + 5]! < 0 ? 5 : 6;
  const px = c[plot * 3]!;
  const py = c[plot * 3 + 1]!;
  const pz = c[plot * 3 + 2]!;
  for (let k = 0; k < n; k++) {
    const a = nb[base + k]! * 3;
    const b = nb[base + ((k + 1) % n)]! * 3;
    const ax = c[a]! - px;
    const ay = c[a + 1]! - py;
    const az = c[a + 2]! - pz;
    const bx = c[b]! - px;
    const by = c[b + 1]! - py;
    const bz = c[b + 2]! - pz;
    const wx = ay * bz - az * by;
    const wy = az * bx - ax * bz;
    const wz = ax * by - ay * bx;
    let len = Math.sqrt(wx * wx + wy * wy + wz * wz);
    if (wx * px + wy * py + wz * pz < 0) len = -len;
    out[k * 3] = wx / len;
    out[k * 3 + 1] = wy / len;
    out[k * 3 + 2] = wz / len;
  }
  return n;
}

/** The render frame of a patch site (gnomonic on the site's tangent plane) with ground heights. */
export class PatchFrame {
  site = -1;
  readonly radiusM: number;
  /** Result of `project`: render (x, z) in metres. */
  x = 0;
  z = 0;
  /** Centre, east and north unit vectors of the site (9 doubles). */
  private readonly f = new Float64Array(9);
  /** Built floors in this frame (no outline on them); null = none. */
  readonly floors: FloorMask | null;
  private readonly projectNear = (x: number, y: number, z: number): boolean => {
    const f = this.f;
    if (!(x * f[0]! + y * f[1]! + z * f[2]! > 0.95)) return false;
    this.project(x, y, z);
    return true;
  };

  /** `floorPolygons`: corner rings of built floors (`baseFloorPolygons`). */
  constructor(
    private readonly grid: IcoPlotGrid,
    private readonly relief: ReliefHeights | null,
    floorPolygons: readonly Float64Array[] = [],
  ) {
    this.radiusM = grid.params.radiusM;
    this.floors = floorPolygons.length > 0 ? new FloorMask(floorPolygons) : null;
  }

  setSite(site: number): void {
    this.site = site;
    const { centers, east, north } = this.grid;
    for (let i = 0; i < 3; i++) {
      this.f[i] = centers[site * 3 + i]!;
      this.f[3 + i] = east[site * 3 + i]!;
      this.f[6 + i] = north[site * 3 + i]!;
    }
    this.floors?.setFrame(this.projectNear, this);
  }

  /** Render (x, z) of a unit direction into `this.x` / `this.z`. */
  project(x: number, y: number, z: number): void {
    const f = this.f;
    const dn = x * f[0]! + y * f[1]! + z * f[2]!;
    const qx = x / dn - f[0]!;
    const qy = y / dn - f[1]!;
    const qz = z / dn - f[2]!;
    this.x = this.radiusM * (qx * f[3]! + qy * f[4]! + qz * f[5]!);
    this.z = -this.radiusM * (qx * f[6]! + qy * f[7]! + qz * f[8]!);
  }

  /** Unit direction of render (x, z). */
  unproject(x: number, z: number, out: { x: number; y: number; z: number }): void {
    const f = this.f;
    const a = x / this.radiusM;
    const b = -z / this.radiusM;
    const px = f[0]! + a * f[3]! + b * f[6]!;
    const py = f[1]! + a * f[4]! + b * f[7]!;
    const pz = f[2]! + a * f[5]! + b * f[8]!;
    const l = Math.sqrt(px * px + py * py + pz * pz);
    out.x = px / l;
    out.y = py / l;
    out.z = pz / l;
  }

  /** Crater relief (m, >= 0) at render (x, z). */
  reliefAt(x: number, z: number): number {
    if (this.relief === null) return 0;
    const f = this.f;
    const a = x / this.radiusM;
    const b = -z / this.radiusM;
    const px = f[0]! + a * f[3]! + b * f[6]!;
    const py = f[1]! + a * f[4]! + b * f[7]!;
    const pz = f[2]! + a * f[5]! + b * f[8]!;
    const l = Math.sqrt(px * px + py * py + pz * pz);
    return this.relief.heightAt(px / l, py / l, pz / l);
  }

  /** Ground height (m) at render (x, z): the cap plus the crater relief. */
  groundAt(x: number, z: number): number {
    return sphereDrop(Math.sqrt(x * x + z * z), this.radiusM) + this.reliefAt(x, z);
  }
}

/** One build: the border lines of the plots around a site. Arrays are reused between builds. */
export class PlotOutlineBuild {
  site = -1;
  /** Plot per slot. */
  readonly plots = new Int32Array(OUTLINE_MAX_PLOTS);
  count = 0;
  /** Centre line of the ribbon: x, y, z per vertex (both sides of a station share it). */
  readonly position = new Float32Array(OUTLINE_MAX_VERTS * 3);
  /** Unit tangent of the line. */
  readonly tangent = new Float32Array(OUTLINE_MAX_VERTS * 3);
  /** Perimeter share s (0 .. 1), side (-1 / +1), slot, slot of the plot on the other side of the edge (-1: not listed). */
  readonly line = new Float32Array(OUTLINE_MAX_VERTS * OUTLINE_LINE_STRIDE);
  readonly indices = new Uint16Array(OUTLINE_MAX_INDICES);
  vertices = 0;
  indexCount = 0;
}

/** Time-sliced builder of `PlotOutlineBuild`. */
export class PlotOutlineLayout {
  private readonly frame: PatchFrame;
  private out: PlotOutlineBuild | null = null;
  private next = 0;
  private readonly corners = new Float64Array(NB * 3);
  private readonly hx = new Float64Array(NB);
  private readonly hz = new Float64Array(NB);
  private readonly y = new Float64Array(OUTLINE_SEGS_RELIEF + 1);

  constructor(
    private readonly grid: IcoPlotGrid,
    relief: ReliefHeights | null,
    floorPolygons: readonly Float64Array[] = [],
  ) {
    this.frame = new PatchFrame(grid, relief, floorPolygons);
  }

  /** Site of the running build (-1: none). */
  get jobSite(): number {
    return this.out === null ? -1 : this.out.site;
  }

  /** Starts a build: lists the plots around `site` (breadth first, nearest first). */
  begin(site: number, out: PlotOutlineBuild): void {
    this.out = out;
    this.next = 0;
    this.frame.setSite(site);
    out.site = site;
    out.vertices = 0;
    out.indexCount = 0;
    const c = this.grid.centers;
    const nb = this.grid.neighborTable;
    const sx = c[site * 3]!;
    const sy = c[site * 3 + 1]!;
    const sz = c[site * 3 + 2]!;
    const cos = Math.cos(OUTLINE_RADIUS_M / this.grid.params.radiusM);
    const plots = out.plots;
    plots[0] = site;
    let n = 1;
    for (let head = 0; head < n; head++) {
      const p = plots[head]!;
      for (let k = 0; k < NB && n < OUTLINE_MAX_PLOTS; k++) {
        const q = nb[p * NB + k]!;
        if (q < 0 || sx * c[q * 3]! + sy * c[q * 3 + 1]! + sz * c[q * 3 + 2]! < cos) continue;
        let seen = false;
        for (let j = n - 1; j >= 0 && !seen; j--) seen = plots[j] === q;
        if (!seen) plots[n++] = q;
      }
    }
    out.count = n;
  }

  /** Builds plots for about `budgetMs` (at least one); true once the build is complete. */
  step(budgetMs: number, now: () => number): boolean {
    const out = this.out;
    if (out === null) return true;
    const t0 = now();
    while (this.next < out.count) {
      this.plotLines(out, this.next++);
      if (this.next < out.count && now() - t0 >= budgetMs) return false;
    }
    this.out = null;
    return true;
  }

  private plotLines(out: PlotOutlineBuild, slot: number): void {
    const grid = this.grid;
    const frame = this.frame;
    const plot = out.plots[slot]!;
    const n = hexCorners(grid, frame, plot, OUTLINE_INSET_M, this.corners, this.hx, this.hz);
    const hx = this.hx;
    const hz = this.hz;
    const nb = grid.neighborTable;
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n;
      // Corner k lies between neighbours k and k + 1, so the edge from corner k to k + 1 is shared with neighbour k + 1.
      const other = slotOfPlot(out, nb[plot * NB + j]!);
      const ax = hx[k]!;
      const az = hz[k]!;
      const dx = hx[j]! - ax;
      const dz = hz[j]! - az;
      const floors = frame.floors;
      const runs = floors === null || floors.active === 0 ? -1 : floors.outside(ax, az, hx[j]!, hz[j]!);
      if (runs < 0) {
        this.edge(out, slot, other, ax, az, hx[j]!, hz[j]!, k / n, 1 / n);
        continue;
      }
      for (let r = 0; r < runs; r++) {
        const t0 = floors!.runs[r * 2]!;
        const t1 = floors!.runs[r * 2 + 1]!;
        if ((t1 - t0) * Math.sqrt(dx * dx + dz * dz) < OUTLINE_MIN_RUN_M) continue;
        this.edge(
          out,
          slot,
          other,
          ax + dx * t0,
          az + dz * t0,
          ax + dx * t1,
          az + dz * t1,
          (k + t0) / n,
          (t1 - t0) / n,
        );
      }
    }
  }

  private edge(
    out: PlotOutlineBuild,
    slot: number,
    other: number,
    ax: number,
    az: number,
    bx: number,
    bz: number,
    s0: number,
    ds: number,
  ): void {
    const frame = this.frame;
    let segs = OUTLINE_SEGS_FLAT;
    for (let i = 0; i <= PROBES; i++) {
      const t = i / PROBES;
      if (frame.reliefAt(ax + (bx - ax) * t, az + (bz - az) * t) > 0) {
        segs = OUTLINE_SEGS_RELIEF;
        break;
      }
    }
    if (out.vertices + (segs + 1) * 2 > OUTLINE_MAX_VERTS) segs = OUTLINE_SEGS_FLAT;
    if (out.vertices + (segs + 1) * 2 > OUTLINE_MAX_VERTS) return;
    const y = this.y;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      y[i] = frame.groundAt(ax + (bx - ax) * t, az + (bz - az) * t) + OUTLINE_LIFT_M;
    }
    const base = out.vertices;
    const stepX = (bx - ax) / segs;
    const stepZ = (bz - az) / segs;
    for (let i = 0; i <= segs; i++) {
      const i0 = i === 0 ? 0 : i - 1;
      const i1 = i === segs ? segs : i + 1;
      const dy = (y[i1]! - y[i0]!) / (i1 - i0);
      const l = Math.sqrt(stepX * stepX + stepZ * stepZ + dy * dy);
      for (let side = 0; side < 2; side++) {
        const v = (base + i * 2 + side) * 3;
        out.position[v] = ax + stepX * i;
        out.position[v + 1] = y[i]!;
        out.position[v + 2] = az + stepZ * i;
        out.tangent[v] = stepX / l;
        out.tangent[v + 1] = dy / l;
        out.tangent[v + 2] = stepZ / l;
        const l4 = (base + i * 2 + side) * OUTLINE_LINE_STRIDE;
        out.line[l4] = s0 + (ds * i) / segs;
        out.line[l4 + 1] = side === 0 ? -1 : 1;
        out.line[l4 + 2] = slot;
        out.line[l4 + 3] = other;
      }
      if (i === segs) break;
      const w = base + i * 2;
      const o = out.indexCount;
      out.indices[o] = w;
      out.indices[o + 1] = w + 1;
      out.indices[o + 2] = w + 2;
      out.indices[o + 3] = w + 1;
      out.indices[o + 4] = w + 3;
      out.indices[o + 5] = w + 2;
      out.indexCount = o + 6;
    }
    out.vertices = base + (segs + 1) * 2;
  }
}

function slotOfPlot(out: PlotOutlineBuild, plot: number): number {
  for (let k = 0; k < out.count; k++) if (out.plots[k] === plot) return k;
  return -1;
}

/**
 * Render (x, z) of the corners of `plot`, moved `insetM` towards its centre (scaling about the centre by the mean
 * apothem, so the corners stay corners), into `hx` / `hz`. Returns the corner count. `corners`: scratch (18 doubles).
 */
export function hexCorners(
  grid: IcoPlotGrid,
  frame: PatchFrame,
  plot: number,
  insetM: number,
  corners: Float64Array,
  hx: Float64Array,
  hz: Float64Array,
): number {
  const n = plotCorners(grid, plot, corners);
  for (let k = 0; k < n; k++) {
    frame.project(corners[k * 3]!, corners[k * 3 + 1]!, corners[k * 3 + 2]!);
    hx[k] = frame.x;
    hz[k] = frame.z;
  }
  frame.project(grid.centers[plot * 3]!, grid.centers[plot * 3 + 1]!, grid.centers[plot * 3 + 2]!);
  const f = 1 - insetM / hexApothem(frame.x, frame.z, hx, hz, n);
  for (let k = 0; k < n; k++) {
    hx[k] = frame.x + (hx[k]! - frame.x) * f;
    hz[k] = frame.z + (hz[k]! - frame.z) * f;
  }
  return n;
}

/** Mean distance from (cx, cz) to the edges of the polygon. */
export function hexApothem(cx: number, cz: number, hx: Float64Array, hz: Float64Array, n: number): number {
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n;
    const dx = hx[j]! - hx[k]!;
    const dz = hz[j]! - hz[k]!;
    sum += Math.abs((cx - hx[k]!) * dz - (cz - hz[k]!) * dx) / Math.sqrt(dx * dx + dz * dz);
  }
  return sum / n;
}

/** Floats per plot in the state table: kind, cleaned share, completion time (clock seconds), unused. */
export const OUTLINE_STATE_STRIDE = 4;
/** "No completion animation" time. */
export const OUTLINE_NO_SWEEP = -1000;
/** A plot that was cleaned at least this far when it became Polished plays the completion sweep (a restore does not). */
export const OUTLINE_SWEEP_MIN_PROGRESS = 0.85;
const RECENT = 8;

/** Per-plot outline state: compares the ledger view with what is shown and writes only what changed. */
export class PlotOutlineStates {
  /** State table (OUTLINE_STATE_STRIDE floats per slot), uploaded as a texture. */
  readonly table = new Float32Array(OUTLINE_MAX_PLOTS * OUTLINE_STATE_STRIDE);
  readonly plots = new Int32Array(OUTLINE_MAX_PLOTS);
  count = 0;
  /** Completions seen (tests, info). */
  sweeps = 0;
  private readonly state = new Uint8Array(OUTLINE_MAX_PLOTS);
  private readonly frac = new Uint8Array(OUTLINE_MAX_PLOTS);
  // The last completions, so a sweep in flight survives a patch re-centre.
  private readonly recentPlot = new Int32Array(RECENT).fill(-1);
  private readonly recentAt = new Float64Array(RECENT);
  private recentN = 0;

  /** New plot list (patch commit): reads every plot without starting animations. */
  reset(plots: Int32Array, count: number, view: PlotStateView): void {
    this.count = count;
    for (let k = 0; k < count; k++) {
      this.plots[k] = plots[k]!;
      let at = OUTLINE_NO_SWEEP;
      for (let r = 0; r < RECENT; r++) if (this.recentPlot[r] === plots[k]) at = this.recentAt[r]!;
      this.table[k * OUTLINE_STATE_STRIDE + 2] = at;
      this.read(k, view);
    }
  }

  /**
   * Reads the ledger view; true when the table changed. `clockS`: the animation clock; `animate` false (reduce motion):
   * a completed plot changes at once. No allocation.
   */
  update(view: PlotStateView, clockS: number, animate: boolean): boolean {
    const state = view.state;
    const frac = view.frac;
    let dirty = false;
    for (let k = 0; k < this.count; k++) {
      const p = this.plots[k]!;
      const st = state[p]!;
      const fr = frac === undefined ? 255 : frac[p]!;
      if (st === this.state[k] && fr === this.frac[k]) continue;
      const before = this.table[k * OUTLINE_STATE_STRIDE + 1]!;
      const wasDone = this.state[k] === PlotState.Polished;
      let at = OUTLINE_NO_SWEEP;
      if (st === PlotState.Polished && !wasDone && (frac === undefined || before >= OUTLINE_SWEEP_MIN_PROGRESS)) {
        this.sweeps++;
        if (animate) {
          at = clockS;
          this.recentPlot[this.recentN] = p;
          this.recentAt[this.recentN] = clockS;
          this.recentN = (this.recentN + 1) % RECENT;
        }
      }
      this.table[k * OUTLINE_STATE_STRIDE + 2] = at;
      this.read(k, view);
      dirty = true;
    }
    return dirty;
  }

  /** Slot of `plot`, -1 when it is not in the list. */
  slotOf(plot: number): number {
    for (let k = 0; k < this.count; k++) if (this.plots[k] === plot) return k;
    return -1;
  }

  kindOf(slot: number): number {
    return slot < 0 ? OutlineKind.None : this.table[slot * OUTLINE_STATE_STRIDE]!;
  }

  progressOf(slot: number): number {
    return slot < 0 ? 0 : this.table[slot * OUTLINE_STATE_STRIDE + 1]!;
  }

  private read(k: number, view: PlotStateView): void {
    const p = this.plots[k]!;
    const st = view.state[p]!;
    const fr = view.frac === undefined ? 255 : view.frac[p]!;
    this.state[k] = st;
    this.frac[k] = fr;
    const kind = view.levelOf?.[p] === 0 ? OutlineKind.None : outlineKind(st, fr);
    this.table[k * OUTLINE_STATE_STRIDE] = kind;
    this.table[k * OUTLINE_STATE_STRIDE + 1] =
      view.frac === undefined && kind === OutlineKind.Progress ? 0.5 : outlineProgress(st, fr);
  }
}

// ---- remaining dust of one plot -------------------------------------------------------------------------------------

/** Blocks per edge and block size (texels) of the remaining-dust markers: 8 x 8 blocks of 3.2 m. */
export const PIP_BLOCKS = 8;
export const PIP_BLOCK_TEXELS = 4;
export const PIP_COUNT = PIP_BLOCKS * PIP_BLOCKS;
/** Numbers per block of `remainingBlocks`: u, v (mm), weight, radius (mm) of its dusty texels round the centroid. */
export const PIP_STRIDE = 4;

/**
 * Where dust is left in one plot: per 3.2 m block the centroid (plot-local mm) and weight (0 = clean) of its dusty
 * ledger texels, with the radius they cover, into `out` (PIP_STRIDE per block). Texels under a fifth of their start dust do not count (the ground
 * shows them clean). Returns how many blocks have dust. No allocation.
 */
export function remainingBlocks(
  texels: Uint8Array,
  base: number,
  edge: number,
  unitsPerTexel: number,
  texelMm: number,
  halfMm: number,
  out: Float64Array,
): number {
  let found = 0;
  for (let j = 0; j < PIP_BLOCKS; j++) {
    for (let i = 0; i < PIP_BLOCKS; i++) {
      let sum = 0;
      let su = 0;
      let sv = 0;
      let a0 = edge;
      let a1 = 0;
      let b0 = edge;
      let b1 = 0;
      for (let b = j * PIP_BLOCK_TEXELS; b < (j + 1) * PIP_BLOCK_TEXELS; b++) {
        for (let a = i * PIP_BLOCK_TEXELS; a < (i + 1) * PIP_BLOCK_TEXELS; a++) {
          const t = texels[base + b * edge + a]!;
          if (t * 5 < unitsPerTexel || t === 0) continue;
          sum += t;
          su += t * (a + 0.5);
          sv += t * (b + 0.5);
          if (a < a0) a0 = a;
          if (a + 1 > a1) a1 = a + 1;
          if (b < b0) b0 = b;
          if (b + 1 > b1) b1 = b + 1;
        }
      }
      const o = (j * PIP_BLOCKS + i) * PIP_STRIDE;
      if (sum === 0) {
        out[o + 2] = 0;
        continue;
      }
      const ca = su / sum;
      const cb = sv / sum;
      out[o] = ca * texelMm - halfMm;
      out[o + 1] = cb * texelMm - halfMm;
      const ra = Math.max(ca - a0, a1 - ca);
      const rb = Math.max(cb - b0, b1 - cb);
      out[o + 3] = Math.sqrt(ra * ra + rb * rb) * texelMm;
      out[o + 2] = Math.min(1, sum / (unitsPerTexel * 3));
      found++;
    }
  }
  return found;
}
