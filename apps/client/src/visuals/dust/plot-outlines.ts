// Plot outlines of the flat worksite (owner request 2026-11-23): where every plot is, which one the player stands on, and
// what is left to clean in it. Three draws in the ground's render space, no shadow casting, no per-frame allocation:
//   lines  the hexagon border of every plot near the player. Camera-facing ribbons with a pixel floor, so a border stays
//          crisp at a grazing view; colour AND pattern carry the state: dusty = amber dashes; in progress = a solid cyan
//          ring filled up to the cleaned share, amber dashes for the rest; finished = a pale double line. The current plot
//          is about twice as wide and fully opaque. A dark casing keeps every colour readable on dust and on clean ground.
//   focus  a draped hexagon on the current plot: an inner rim glow and, once the plot is FINISH_FROM clean,
//          a pulsing amber highlight of the dust that is left (one atlas tap; only the rim strips are drawn before that).
//   pips   one thin amber post over each 3.2 m block that still has dust, while the plot finishes: a small patch seen at a
//          grazing angle is easy to miss on the ground itself. The same draw holds the corner posts of the current plot.
// State is the dust ledger view of the feed (no wire messages): a byte compare per plot per frame, and one small texture
// upload when something changed. A plot that completes plays a 0.9 s sweep round its border (reduce motion: none).
// Nothing is drawn on built floors (CleanUp Crew HQ, the Vehicle Yard: plot-footprints.ts), nor for a plot without dust.
// Geometry is rebuilt on patch re-centres only, in time slices (`stage`), and swapped in with the ground (`commit`).

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are built untyped, as in the materials */
type TslNode = any;

import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DoubleSide,
  FloatType,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  NearestFilter,
  NoColorSpace,
  RGBAFormat,
  Vector2,
  Vector3,
  Vector4,
  type Texture,
} from "three/webgpu";
import {
  abs,
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  clamp,
  cross,
  exp,
  float,
  fract,
  fwidth,
  int,
  ivec2,
  length,
  max,
  min,
  mix,
  normalize,
  positionGeometry,
  positionWorld,
  screenSize,
  smoothstep,
  step,
  texture,
  textureLoad,
  uniform,
  varying,
  vec2,
  vec3,
} from "three/tsl";
import { LEDGER_TEXEL_SIZE_MM, PLOT_NEIGHBOR_SLOTS, type PlotId } from "@moon-cleanup/shared";
import type { IcoPlotGrid } from "@moon-cleanup/world";
import type { DustFlatLookup } from "./flat-lookup";
import { baseFloorPolygons } from "./plot-footprints";
import { CELLS, FRAME_HALF_MM, atlasHeight, atlasWidth, type AtlasLayout } from "./replay-batch";
import type { DustLedgerView } from "./tile-atlas";
import {
  OUTLINE_LIFT_M,
  OUTLINE_LINE_STRIDE,
  OUTLINE_MAX_PLOTS,
  OUTLINE_NO_SWEEP,
  OUTLINE_STATE_STRIDE,
  OutlineKind,
  PIP_COUNT,
  PIP_STRIDE,
  PatchFrame,
  PlotOutlineBuild,
  PlotOutlineLayout,
  PlotOutlineStates,
  hexApothem,
  hexCorners,
  remainingBlocks,
  type ReliefHeights,
} from "./plot-outline-layout";

/** Cleaned share from which the remaining dust of the current plot is pointed out. */
export const FINISH_FROM = 0.8;
/** Seconds of the completion sweep round the border. */
export const SWEEP_S = 0.9;
/** Distance (m) over which the borders fade out, per preset class. */
export const OUTLINE_FADE_M = { low: [25, 48], medium: [30, 55], high: [34, 60] } as const;
/** Line width (m) and pixel floor: other plots, current plot. */
const WIDTH_M = [0.055, 0.085] as const;
const WIDTH_PX = [1.1, 1.9] as const;
/** Dashes round one hexagon of the dusty pattern (five per edge). */
const DASHES = 30;
/** Seconds between two reads of the current plot's texels while it finishes. */
const PIP_REFRESH_S = 0.25;
/** Rows of the focus hexagon as a share of the border distance to the centre; the first FOCUS_RIM_ROWS strips are the rim. */
const FOCUS_ROWS = [1, 0.95, 0.87, 0.72, 0.5, 0.25, 0.02] as const;
const FOCUS_RIM_ROWS = 2;
const FOCUS_SEGS = 8;
/** Posts: the remaining-dust blocks, then the six corners of the current plot (instance weight -1). */
const POST_COUNT = PIP_COUNT + PLOT_NEIGHBOR_SLOTS;
/** The focus surface fades out over this distance (m) towards a built floor. */
const FOCUS_FLOOR_FADE_M = 1.2;
/** Corner post height (m). */
const CORNER_POST_M = 0.46;
const FOCUS_COLS = PLOT_NEIGHBOR_SLOTS * FOCUS_SEGS + 1;
const FOCUS_RIM_INDICES = FOCUS_RIM_ROWS * (FOCUS_COLS - 1) * 6;
/** Fill cells this far (m) past the dusty texels are kept: half the ledger cell the atlas smooths over, and the contour. */
const FOCUS_CELL_REACH_M = 0.8;

/** Linear colours (the interface's amber and cyan, a pale mint for finished). */
const AMBER = [0.92, 0.33, 0.012] as const;
const CYAN = [0.01, 0.5, 0.6] as const;
const DONE = [0.02, 0.36, 0.2] as const;
const DONE_CORE = [0.72, 0.8, 0.74] as const;
/** The finished glow and corner posts are light, not ink. */
const DONE_GLOW = [0.25, 0.8, 0.5] as const;
const CASING = [0.012, 0.01, 0.008] as const;

export type OutlinePreset = "low" | "medium" | "high";

export interface PlotOutlinesOptions {
  readonly grid: IcoPlotGrid;
  readonly ledger: DustLedgerView;
  readonly relief: ReliefHeights | null;
  readonly lookup: DustFlatLookup;
  readonly atlasTexture: Texture;
  readonly layout: AtlasLayout;
  readonly preset: OutlinePreset;
}

const rgb = (c: readonly [number, number, number]): TslNode => vec3(c[0], c[1], c[2]);

export class PlotOutlines {
  readonly group = new Group();
  readonly states = new PlotOutlineStates();
  /** Plot the player stands on (-1 unknown). */
  currentPlot = -1;
  /** Blocks of the current plot that still have dust (while it finishes). */
  remainingCount = 0;

  private readonly grid: IcoPlotGrid;
  private readonly ledger: DustLedgerView;
  private readonly lookup: DustFlatLookup;
  private readonly preset: OutlinePreset;
  private readonly layout: PlotOutlineLayout;
  private readonly frame: PatchFrame;
  private readonly build = new PlotOutlineBuild();
  private stagedSite = -1;
  private site = -1;
  private longestSliceMs = 0;

  private readonly lineGeometry = new BufferGeometry();
  private readonly focusGeometry = new BufferGeometry();
  private readonly pipGeometry = new InstancedBufferGeometry();
  private readonly materials: MeshBasicNodeMaterial[] = [];
  private readonly focus: Mesh;
  private readonly pips: Mesh;
  private readonly stateTexture: DataTexture;

  private readonly clock = uniform(0);
  private readonly curSlot = uniform(-1);
  private readonly prevSlot = uniform(-1);
  private readonly curWeight = uniform(1);
  private readonly yieldGain = uniform(1);
  private readonly pulse = uniform(0.75);
  private readonly finish = uniform(0);
  private readonly rimGain = uniform(0);
  private readonly rimColor = uniform(new Vector3(...AMBER));
  private readonly tileM = uniform(new Vector4());
  private readonly tileT = uniform(new Vector2());
  private readonly tileOrigin = uniform(new Vector2(-1, -1));
  private readonly fade = uniform(new Vector2());

  private clockS = 0;
  private prevPlot = -1;
  private pipAge = PIP_REFRESH_S;
  private readonly pipScan = new Float64Array(PIP_COUNT * PIP_STRIDE);
  /** Every triangle of the focus surface; the drawn index list keeps the rim and the cells near dust. */
  private readonly focusAll = focusIndices();
  private focusFill = 0;
  private readonly tile = new Float64Array(8);
  private readonly corners = new Float64Array(PLOT_NEIGHBOR_SLOTS * 3);
  private readonly hx = new Float64Array(PLOT_NEIGHBOR_SLOTS);
  private readonly hz = new Float64Array(PLOT_NEIGHBOR_SLOTS);
  private readonly dir = { x: 0, y: 0, z: 1 };

  constructor(options: PlotOutlinesOptions) {
    this.grid = options.grid;
    this.ledger = options.ledger;
    this.lookup = options.lookup;
    this.preset = options.preset;
    const floors = baseFloorPolygons(options.grid.params.radiusM);
    this.layout = new PlotOutlineLayout(options.grid, options.relief, floors);
    this.frame = new PatchFrame(options.grid, options.relief, floors);
    const fade = OUTLINE_FADE_M[options.preset];
    this.fade.value.set(fade[0], fade[1]);

    const b = this.build;
    const maxV = b.position.length;
    this.lineGeometry.setAttribute("position", new BufferAttribute(new Float32Array(maxV), 3));
    this.lineGeometry.setAttribute("aTangent", new BufferAttribute(new Float32Array(maxV), 3));
    this.lineGeometry.setAttribute("aLine", new BufferAttribute(new Float32Array(b.line.length), OUTLINE_LINE_STRIDE));
    this.lineGeometry.setIndex(new BufferAttribute(new Uint16Array(b.indices.length), 1));
    this.lineGeometry.setDrawRange(0, 0);
    this.stateTexture = new DataTexture(this.states.table, OUTLINE_MAX_PLOTS, 1, RGBAFormat, FloatType);
    this.stateTexture.name = "mc:plot-states";
    this.stateTexture.colorSpace = NoColorSpace;
    this.stateTexture.minFilter = NearestFilter;
    this.stateTexture.magFilter = NearestFilter;
    this.stateTexture.generateMipmaps = false;
    this.stateTexture.flipY = false;
    this.stateTexture.needsUpdate = true;
    const lines = this.mesh("mc:plot-lines", this.lineGeometry, this.lineMaterial(), 3);

    const focusVerts = FOCUS_ROWS.length * FOCUS_COLS;
    this.focusGeometry.setAttribute("position", new BufferAttribute(new Float32Array(focusVerts * 3), 3));
    this.focusGeometry.setAttribute("aEdge", new BufferAttribute(new Float32Array(focusVerts), 1));
    this.focusGeometry.setAttribute("aOpen", new BufferAttribute(new Float32Array(focusVerts), 1));
    this.focusGeometry.setIndex(new BufferAttribute(this.focusAll.slice(), 1));
    this.focus = this.mesh(
      "mc:plot-focus",
      this.focusGeometry,
      this.focusMaterial(options.atlasTexture, options.layout),
      2,
    );
    this.focus.visible = false;

    this.pipGeometry.setAttribute(
      "position",
      new BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3),
    );
    this.pipGeometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.pipGeometry.setAttribute("aPip", new InstancedBufferAttribute(new Float32Array(POST_COUNT * 4), 4));
    this.pipGeometry.instanceCount = POST_COUNT;
    this.pips = this.mesh("mc:plot-pips", this.pipGeometry, this.pipMaterial(), 4);

    this.group.name = "mc:plot-outlines";
    this.group.add(this.focus, lines, this.pips);
  }

  /**
   * Advances the build of `site` for about `budgetMs`; true once it can be committed. Call once per frame during a
   * re-centre.
   */
  stage(site: number, budgetMs: number): boolean {
    if (this.stagedSite === site) return true;
    if (this.layout.jobSite !== site) this.layout.begin(site, this.build);
    const t0 = performance.now();
    const done = this.layout.step(budgetMs, now);
    this.longestSliceMs = Math.max(this.longestSliceMs, performance.now() - t0);
    if (done) this.stagedSite = site;
    return done;
  }

  /** Shows the build of `site` (finishing it when needed) in the frame the ground moves there. */
  commit(site: number): void {
    if (site === this.site) return;
    this.stage(site, Number.POSITIVE_INFINITY);
    this.site = site;
    this.frame.setSite(site);
    const b = this.build;
    const g = this.lineGeometry;
    copyInto(g.getAttribute("position") as BufferAttribute, b.position, b.vertices * 3);
    copyInto(g.getAttribute("aTangent") as BufferAttribute, b.tangent, b.vertices * 3);
    copyInto(g.getAttribute("aLine") as BufferAttribute, b.line, b.vertices * OUTLINE_LINE_STRIDE);
    copyInto(g.getIndex()!, b.indices, b.indexCount);
    g.setDrawRange(0, b.indexCount);
    this.states.reset(b.plots, b.count, this.ledger);
    this.stateTexture.needsUpdate = true;
    this.curSlot.value = this.states.slotOf(this.currentPlot);
    this.prevSlot.value = this.states.slotOf(this.prevPlot);
    if (this.currentPlot >= 0) this.buildFocus(this.currentPlot);
    this.pipAge = PIP_REFRESH_S;
  }

  /**
   * Once per rendered frame, after the feed's strokes and the lookup's `sync`. `plot`: the plot the player stands on.
   * No allocation.
   */
  update(dtS: number, plot: number, reduceMotion: boolean): void {
    const dt = dtS > 0 && dtS < 0.25 ? dtS : 0.016;
    this.clockS += dt;
    this.clock.value = this.clockS;
    const states = this.states;
    if (states.update(this.ledger, this.clockS, !reduceMotion)) this.stateTexture.needsUpdate = true;

    if (plot !== this.currentPlot) {
      this.prevPlot = this.currentPlot;
      this.prevSlot.value = this.curSlot.value;
      this.currentPlot = plot;
      this.curSlot.value = states.slotOf(plot);
      this.curWeight.value = reduceMotion || this.prevPlot < 0 ? 1 : 0;
      this.finish.value = 0;
      if (plot >= 0) this.buildFocus(plot);
      this.pipAge = PIP_REFRESH_S;
    }
    this.curWeight.value = reduceMotion ? 1 : Math.min(1, this.curWeight.value + dt * 5);
    this.pulse.value = reduceMotion ? 0.75 : 0.5 + 0.5 * Math.sin(this.clockS * 5.2);

    const slot = this.curSlot.value;
    const kind = states.kindOf(slot);
    this.yieldGain.value = kind === OutlineKind.None ? 0 : 1;
    const finishing = kind === OutlineKind.Progress && states.progressOf(slot) >= FINISH_FROM;
    const target = finishing ? 1 : 0;
    this.finish.value = reduceMotion ? target : this.finish.value + (target - this.finish.value) * Math.min(1, dt * 6);
    if (this.finish.value < 0.01 && target === 0) this.finish.value = 0;

    // Rim glow: steady (a little weaker on Low), a flash when the plot completes.
    const at = slot < 0 ? OUTLINE_NO_SWEEP : states.table[slot * OUTLINE_STATE_STRIDE + 2]!;
    const since = this.clockS - at;
    const flash = since >= 0 && since < 1.4 ? 1 - since / 1.4 : 0;
    const steady = kind === OutlineKind.None ? 0 : this.preset === "low" ? 0.22 : 0.34;
    this.rimGain.value = steady + flash * 0.6;
    const c = kind === OutlineKind.Done ? DONE_GLOW : kind === OutlineKind.Progress ? CYAN : AMBER;
    this.rimColor.value.set(c[0], c[1], c[2]);
    const fill = this.finish.value > 0 && slot >= 0 && this.lookup.tileOf(plot, this.tile);
    this.focus.visible = slot >= 0 && (fill || this.rimGain.value > 0);
    if (this.focus.visible) {
      this.focusGeometry.setDrawRange(0, FOCUS_RIM_INDICES + (fill ? this.focusFill : 0));
      const t = this.tile;
      if (fill) {
        this.tileM.value.set(t[0]!, t[1]!, t[2]!, t[3]!);
        this.tileT.value.set(t[4]!, t[5]!);
        this.tileOrigin.value.set(t[6]!, t[7]!);
      } else this.tileOrigin.value.set(-1, -1);
    }
    this.pipAge += dt;
    if (this.pipAge >= PIP_REFRESH_S && (finishing || this.remainingCount > 0)) {
      this.pipAge = 0;
      this.refreshPips(finishing ? plot : -1);
    }
  }

  info(): Readonly<Record<string, number>> {
    return {
      plots: this.states.count,
      verts: this.build.vertices,
      tris: this.build.indexCount / 3,
      sweeps: this.states.sweeps,
      current: this.currentPlot,
      remaining: this.remainingCount,
      focus: this.focus.visible ? 1 : 0,
      rim: this.rimGain.value,
      yields: this.yieldGain.value,
      longestSliceMs: this.longestSliceMs,
    };
  }

  dispose(): void {
    this.group.removeFromParent();
    this.lineGeometry.dispose();
    this.focusGeometry.dispose();
    this.pipGeometry.dispose();
    this.stateTexture.dispose();
    for (const m of this.materials) m.dispose();
  }

  // ---- geometry of the current plot -----------------------------------------------------------------------------

  private buildFocus(plot: number): void {
    const n = hexCorners(this.grid, this.frame, plot, 0, this.corners, this.hx, this.hz);
    const c = this.grid.centers;
    this.frame.project(c[plot * 3]!, c[plot * 3 + 1]!, c[plot * 3 + 2]!);
    const cx = this.frame.x;
    const cz = this.frame.z;
    const apothem = hexApothem(cx, cz, this.hx, this.hz, n);
    const position = this.focusGeometry.getAttribute("position") as BufferAttribute;
    const edge = this.focusGeometry.getAttribute("aEdge") as BufferAttribute;
    const p = position.array as Float32Array;
    const e = edge.array as Float32Array;
    const open = this.focusGeometry.getAttribute("aOpen") as BufferAttribute;
    const w = open.array as Float32Array;
    const floors = this.frame.floors;
    for (let col = 0; col < FOCUS_COLS; col++) {
      // A pentagon closes after five corners; the remaining columns collapse onto the start.
      const at = Math.min(col / FOCUS_SEGS, n);
      const k = Math.floor(at) % n;
      const f = at - Math.floor(at);
      const j = (k + 1) % n;
      const bx = this.hx[k]! + (this.hx[j]! - this.hx[k]!) * f;
      const bz = this.hz[k]! + (this.hz[j]! - this.hz[k]!) * f;
      for (let row = 0; row < FOCUS_ROWS.length; row++) {
        const r = FOCUS_ROWS[row]!;
        const x = cx + (bx - cx) * r;
        const z = cz + (bz - cz) * r;
        const v = row * FOCUS_COLS + col;
        p[v * 3] = x;
        p[v * 3 + 1] = this.frame.groundAt(x, z) + OUTLINE_LIFT_M * 0.6;
        p[v * 3 + 2] = z;
        e[v] = (1 - r) * apothem;
        // 0 on a built floor, 1 from FOCUS_FLOOR_FADE_M outside it.
        const d = floors === null ? FOCUS_FLOOR_FADE_M : floors.distance(x, z) / FOCUS_FLOOR_FADE_M;
        w[v] = d <= 0 ? 0 : d >= 1 ? 1 : d;
      }
    }
    position.needsUpdate = true;
    edge.needsUpdate = true;
    open.needsUpdate = true;
    hexCorners(this.grid, this.frame, plot, 0.3, this.corners, this.hx, this.hz);
    const posts = this.pipGeometry.getAttribute("aPip") as InstancedBufferAttribute;
    const a = posts.array as Float32Array;
    for (let k = 0; k < PLOT_NEIGHBOR_SLOTS; k++) {
      const o = (PIP_COUNT + k) * 4;
      const shown = k < n && (floors === null || floors.distance(this.hx[k]!, this.hz[k]!) > 0.2);
      a[o + 3] = shown ? -1 : 0;
      if (!shown) continue;
      a[o] = this.hx[k]!;
      a[o + 1] = this.frame.groundAt(this.hx[k]!, this.hz[k]!);
      a[o + 2] = this.hz[k]!;
    }
    posts.needsUpdate = true;
  }

  /** Re-reads where the current plot still has dust (-1: none, every post is hidden). */
  private refreshPips(plot: number): void {
    const attr = this.pipGeometry.getAttribute("aPip") as InstancedBufferAttribute;
    const a = attr.array as Float32Array;
    const led = this.ledger;
    const slot = plot < 0 ? -1 : led.slotOf[plot]!;
    const scan = this.pipScan;
    this.remainingCount =
      slot < 0
        ? 0
        : remainingBlocks(
            led.texels,
            slot * CELLS * CELLS,
            CELLS,
            16 * led.levelOf[plot]!,
            LEDGER_TEXEL_SIZE_MM,
            FRAME_HALF_MM,
            scan,
          );
    for (let i = 0; i < PIP_COUNT; i++) {
      const w = this.remainingCount === 0 ? 0 : scan[i * PIP_STRIDE + 2]!;
      a[i * 4 + 3] = w;
      if (w <= 0) continue;
      this.grid.fromPlotLocal(plot as PlotId, scan[i * PIP_STRIDE]!, scan[i * PIP_STRIDE + 1]!, this.dir);
      this.frame.project(this.dir.x, this.dir.y, this.dir.z);
      a[i * 4] = this.frame.x;
      a[i * 4 + 1] = this.frame.groundAt(this.frame.x, this.frame.z);
      a[i * 4 + 2] = this.frame.z;
    }
    attr.needsUpdate = true;
    this.refreshFocusCells(a);
  }

  /** Keeps only the fill cells near dust in the drawn index list (a whole plot of blended pixels costs too much on Low). */
  private refreshFocusCells(blocks: Float32Array): void {
    const index = this.focusGeometry.getIndex()!;
    const out = index.array as Uint16Array;
    const all = this.focusAll;
    const p = this.focusGeometry.getAttribute("position").array as Float32Array;
    let n = FOCUS_RIM_INDICES;
    if (this.remainingCount > 0) {
      for (let o = FOCUS_RIM_INDICES; o < all.length; o += 6) {
        // Cell corners: all[o], + 1 (next row), + 2 (next column), + 5 (the opposite corner).
        const a = all[o]! * 3;
        const c = all[o + 5]! * 3;
        const b = all[o + 1]! * 3;
        const d = all[o + 2]! * 3;
        const x = (p[a]! + p[b]! + p[c]! + p[d]!) / 4;
        const z = (p[a + 2]! + p[b + 2]! + p[c + 2]! + p[d + 2]!) / 4;
        const r1 = Math.hypot(p[a]! - x, p[a + 2]! - z);
        const r2 = Math.hypot(p[d]! - x, p[d + 2]! - z);
        const r3 = Math.hypot(p[b]! - x, p[b + 2]! - z);
        const reach = Math.max(r1, r2, r3) + FOCUS_CELL_REACH_M;
        let near = false;
        for (let i = 0; i < PIP_COUNT && !near; i++) {
          if (blocks[i * 4 + 3]! <= 0) continue;
          const dx = blocks[i * 4]! - x;
          const dz = blocks[i * 4 + 2]! - z;
          const l = reach + this.pipScan[i * PIP_STRIDE + 3]! / 1000;
          near = dx * dx + dz * dz < l * l;
        }
        if (!near) continue;
        for (let i = 0; i < 6; i++) out[n++] = all[o + i]!;
      }
    }
    this.focusFill = n - FOCUS_RIM_INDICES;
    index.needsUpdate = true;
  }

  // ---- materials ------------------------------------------------------------------------------------------------

  private mesh(name: string, geometry: BufferGeometry, material: MeshBasicNodeMaterial, order: number): Mesh {
    material.name = name;
    material.transparent = true;
    material.depthWrite = false;
    material.side = DoubleSide;
    material.fog = false;
    material.polygonOffset = true;
    material.polygonOffsetFactor = -2;
    material.polygonOffsetUnits = -2;
    this.materials.push(material);
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = order;
    return mesh;
  }

  private lineMaterial(): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial();
    const line: TslNode = attribute("aLine", "vec4");
    const tangent: TslNode = attribute("aTangent", "vec3");
    const p: TslNode = positionGeometry;
    const stateAt: TslNode = textureLoad(this.stateTexture, ivec2(int(line.z.add(0.5)), int(0)));
    const isCur: TslNode = float(1).sub(step(0.5, abs(line.z.sub(this.curSlot))));
    const isPrev: TslNode = float(1).sub(step(0.5, abs(line.z.sub(this.prevSlot))));
    const cur: TslNode = clamp(
      isCur.mul(this.curWeight).add(isPrev.mul(float(1).sub(this.curWeight)).mul(float(1).sub(isCur))),
      0,
      1,
    );
    const toCam: TslNode = cameraPosition.sub(p);
    const dist: TslNode = max(length(toCam), 0.05);
    const across: TslNode = cross(tangent, toCam.div(dist));
    const unit: TslNode = across.div(max(length(across), 0.02));
    const proj: TslNode = cameraProjectionMatrix;
    const pxM: TslNode = dist.mul(2).div(proj.element(1).y.mul(screenSize.y));
    const shown: TslNode = step(0.5, stateAt.x);
    const half: TslNode = max(
      mix(float(WIDTH_M[0]), float(WIDTH_M[1]), cur),
      pxM.mul(mix(float(WIDTH_PX[0]), float(WIDTH_PX[1]), cur)),
    )
      .mul(0.5)
      .mul(shown);
    m.positionNode = p.add(unit.mul(line.y.mul(half))).add(vec3(0, 1, 0).mul(abs(unit.y).mul(half)));

    const s: TslNode = varying(line.x, "v_mcPlotS");
    const side: TslNode = varying(line.y, "v_mcPlotSide");
    // A neighbour's line along the current plot steps back, so the current border is one clean line. A current plot without
    // dust has no border of its own: then the neighbour's line stays.
    const beside: TslNode = float(1).sub(step(0.5, abs(line.w.sub(this.curSlot))));
    const yieldV: TslNode = varying(
      float(1).sub(beside.mul(this.curWeight).mul(this.yieldGain).mul(0.85)),
      "v_mcPlotYield",
    );
    const state: TslNode = varying(stateAt.xyz, "v_mcPlotState");
    const near: TslNode = varying(cur, "v_mcPlotCur");
    const fadeV: TslNode = varying(float(1).sub(smoothstep(this.fade.x, this.fade.y, dist)), "v_mcPlotFade");

    const kind: TslNode = state.x;
    const aw: TslNode = max(fwidth(side), 1e-3);
    const a: TslNode = abs(side);
    const edge: TslNode = float(1).sub(smoothstep(float(1).sub(min(aw, 1)), float(1.02), a));
    // Past about one pixel of casing the line is all core.
    const thin: TslNode = smoothstep(0.45, 1, aw);
    const core: TslNode = mix(
      float(1).sub(smoothstep(float(0.6).sub(aw.mul(0.5)), float(0.6).add(aw.mul(0.5)), a)),
      float(1),
      thin,
    );
    const rails: TslNode = mix(
      smoothstep(float(0.42).sub(aw.mul(0.5)), float(0.42).add(aw.mul(0.5)), a),
      float(1),
      thin,
    );

    const fs: TslNode = max(fwidth(s), 1e-6);
    const cell: TslNode = s.mul(DASHES);
    const fc: TslNode = fs.mul(DASHES);
    const dashSharp: TslNode = float(1).sub(
      smoothstep(float(0.3).sub(fc.mul(0.5)), float(0.3).add(fc.mul(0.5)), abs(fract(cell).sub(0.5))),
    );
    const dash: TslNode = mix(dashSharp, float(0.6), smoothstep(0.35, 0.9, fc));
    const swept: TslNode = float(1).sub(smoothstep(state.y.sub(fs), state.y.add(fs), s));
    const isDone: TslNode = step(2.5, kind);
    const isProgress: TslNode = step(1.5, kind).mul(float(1).sub(isDone));

    // Completion sweep: the finished look runs round the border behind a bright head, over the closed cyan ring.
    const t: TslNode = this.clock.sub(state.z).div(SWEEP_S);
    const running: TslNode = isDone.mul(step(0, t)).mul(float(1).sub(step(1.15, t)));
    const ahead: TslNode = running.mul(smoothstep(t.sub(0.012), t.add(0.012), s));
    const off: TslNode = s.sub(t).mul(26);
    const head: TslNode = running.mul(exp(off.mul(off).negate()));
    const done: TslNode = isDone.mul(float(1).sub(ahead));
    const solid: TslNode = max(isProgress.mul(swept), ahead);

    const inkDashed: TslNode = mix(rgb(AMBER), rgb(CYAN), solid);
    const ink: TslNode = mix(inkDashed, rgb(DONE), done);
    const inkMask: TslNode = mix(core, rails, done);
    // Between the rails of a finished border the ground stays pale, so it reads on dust and on clean ground alike.
    const under: TslNode = mix(rgb(CASING), rgb(DONE_CORE), done);
    const colour: TslNode = mix(under, ink, inkMask).add(vec3(1, 1, 1).mul(head.mul(0.9)));
    // The current plot keeps a faint unbroken line between its dashes: the border never has gaps where the player works.
    const pattern: TslNode = mix(max(max(dash, solid), near.mul(0.42)), float(1), done);
    const strength: TslNode = mix(float(0.45), float(0.92), max(near, head)).mul(
      mix(float(1), mix(float(0.75), float(1), near), done),
    );
    m.colorNode = colour;
    m.opacityNode = clamp(edge.mul(pattern).mul(strength).mul(fadeV).mul(yieldV), 0, 1);
    return m;
  }

  private focusMaterial(atlas: Texture, layout: AtlasLayout): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial();
    const edgeM: TslNode = varying(attribute("aEdge", "float"), "v_mcPlotEdge");
    const rim: TslNode = float(1).sub(smoothstep(0, 1.1, edgeM));
    const rimA: TslNode = rim.mul(rim).mul(this.rimGain);
    const xz: TslNode = positionWorld.xz;
    const tm: TslNode = this.tileM;
    const tile: TslNode = vec2(tm.x.mul(xz.x).add(tm.y.mul(xz.y)), tm.z.mul(xz.x).add(tm.w.mul(xz.y))).add(this.tileT);
    const p: TslNode = clamp(tile, 0.5, layout.slotPx - 0.5);
    const uv: TslNode = vec2(
      this.tileOrigin.x.add(p.x).div(atlasWidth(layout)),
      this.tileOrigin.y.add(p.y).div(atlasHeight(layout)),
    );
    const atlasNode: TslNode = texture(atlas);
    const left: TslNode = atlasNode
      .sample(uv)
      .level(0)
      .r.mul(step(float(0), this.tileOrigin.x));
    const dust: TslNode = smoothstep(0.4, 0.62, left);
    // A brighter contour where dust meets clean ground, so a patch reads as a shape and not only as a tint.
    const contour: TslNode = smoothstep(0.38, 0.5, left).mul(float(1).sub(smoothstep(0.55, 0.9, left)));
    const glow: TslNode = dust.mul(this.pulse.mul(0.26).add(0.2)).add(contour.mul(0.4)).mul(this.finish);
    const open: TslNode = varying(attribute("aOpen", "float"), "v_mcPlotOpen");
    const alpha: TslNode = clamp(rimA.add(glow), 0, 0.85).mul(open);
    m.colorNode = this.rimColor
      .mul(rimA)
      .add(rgb(AMBER).mul(glow))
      .div(max(rimA.add(glow), 1e-3));
    m.opacityNode = alpha;
    return m;
  }

  private pipMaterial(): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial();
    const pip: TslNode = attribute("aPip", "vec4");
    const corner: TslNode = positionGeometry;
    const base: TslNode = pip.xyz;
    const toCam: TslNode = cameraPosition.sub(base);
    const dist: TslNode = max(length(toCam), 0.3);
    const right: TslNode = normalize(cross(vec3(0, 1, 0), toCam.add(vec3(1e-4, 0, 0))));
    const proj: TslNode = cameraProjectionMatrix;
    const pxM: TslNode = dist.mul(2).div(proj.element(1).y.mul(screenSize.y));
    // Weight 0 (no dust in the block) collapses the quad; posts right at the camera shrink away.
    const isCorner: TslNode = step(0.5, pip.w.negate());
    const shown: TslNode = max(step(1e-4, pip.w).mul(step(0.01, this.finish)), isCorner.mul(step(0.01, this.rimGain)));
    const on: TslNode = shown.mul(smoothstep(0.8, 2, dist));
    const halfW: TslNode = max(float(0.045), pxM.mul(1.4)).mul(on);
    const tall: TslNode = mix(mix(float(0.6), float(1.2), max(pip.w, 0)), float(CORNER_POST_M), isCorner).mul(on);
    m.positionNode = base.add(right.mul(corner.x.mul(halfW))).add(vec3(0, 1, 0).mul(corner.y.mul(tall)));
    const u: TslNode = varying(corner.x, "v_mcPipU");
    const v: TslNode = varying(corner.y, "v_mcPipV");
    const body: TslNode = float(1).sub(smoothstep(0.35, 1, abs(u)));
    const up: TslNode = float(1).sub(v);
    const corner01: TslNode = varying(isCorner, "v_mcPipCorner");
    m.colorNode = mix(rgb(AMBER), this.rimColor, corner01);
    const pipAlpha: TslNode = up.mul(this.pulse.mul(0.4).add(0.6)).mul(this.finish);
    m.opacityNode = clamp(body.mul(mix(pipAlpha, up.mul(0.85).add(0.15), corner01)), 0, 1);
    return m;
  }
}

function now(): number {
  return performance.now();
}

function copyInto(attr: BufferAttribute, src: Float32Array | Uint16Array, count: number): void {
  (attr.array as Float32Array).set(src.subarray(0, count) as Float32Array);
  attr.needsUpdate = true;
}

function focusIndices(): Uint16Array {
  const out = new Uint16Array((FOCUS_ROWS.length - 1) * (FOCUS_COLS - 1) * 6);
  let k = 0;
  for (let row = 0; row + 1 < FOCUS_ROWS.length; row++) {
    for (let col = 0; col + 1 < FOCUS_COLS; col++) {
      const a = row * FOCUS_COLS + col;
      out[k++] = a;
      out[k++] = a + FOCUS_COLS;
      out[k++] = a + 1;
      out[k++] = a + 1;
      out[k++] = a + FOCUS_COLS;
      out[k++] = a + FOCUS_COLS + 1;
    }
  }
  return out;
}
