// `?scene=dust` (M1-W3-T02): the dust layer running inside the visuals module on the real regolith material. A flat
// ground patch around one site plot. Two stroke sources:
//   - a host feed (`DustFeedPort`, M1-W3-T02b): the Solo LocalRoom's main-thread ledger view (sim-host dust-view.ts),
//     fed from the worker's FRAMEs, so the strokes are the game's own; the composition root passes it when solo is on;
//   - otherwise the seeded scenario (verify/scenario.ts: three cleaners in lanes plus scattered strokes of every tool
//     shape, on a real plot grid and a real `WorldDustLedger`), e.g. with `&solo=0`.
// Everything after the feed is the production path: ledger -> stroke logs -> `DustTileAtlas` -> `DustReplayPass` (GPU)
// -> atlas sampled by the regolith shader through `DustFlatLookup`.
//
//   &tiles=low|medium|high   atlas preset (default: from the quality preset)
//   &warm=<frames>           scenario frames run ahead at start (8 per rendered frame), for captures
//   &freeze=1                stop the scenario after the warm-up
//   &view=play|top|wide      camera;  &dbg=1..7  regolith debug view (1 = remaining dust)
//   &src=0                   A/B: the ground without the atlas lookup (it then reads the raw atlas as one mask)

import { Group, Mesh, Vector2, type BufferGeometry, type WebGPURenderer } from "three/webgpu";
import { positionLocal, uniform } from "three/tsl";
import type { SceneRoots } from "../../render";
import { buildCapGeometry } from "../lookdev/cap-geometry";
import { numberParam, type LookScene, type Pose, type SceneContext } from "../lookdev/scene-base";
import { createRegolithMaterial, type RegolithMaterial } from "../materials";
import type { PlotId } from "@moon-cleanup/shared";
import type { IcoPlotGrid } from "@moon-cleanup/world";
import { DustLayer } from "./dust-layer";
import { createCraterHorizon } from "./crater-horizon";
import { DustFlatLookup } from "./flat-lookup";
import { DUST_TILE_PRESETS, type DustLedgerView, type DustTileAtlas } from "./tile-atlas";
import { DustMarks, dustMarksOptions, type DustMarksFeed } from "./marks";
import { PlotOutlines } from "./plot-outlines";
import { DustScenario, SCENARIO_SITE } from "./verify/scenario";
import { WorksiteScatter } from "./scatter";

export const DUST_SCENE_ID = "dust";
/** Site plot of the flat ground patch (the scenario's site; a host feed spawns its player here). */
export const DUST_SCENE_SITE = SCENARIO_SITE;

/**
 * A stroke source owned outside visuals (the Solo host's main-thread ledger view, adapted by the composition root).
 * `bind` hands it the atlas: it then calls `onStroke` / `onLedgerZero` / `onPolished` after its ledger applied them and
 * `rebuildAll` after its ledger was replaced. `pump` runs once per rendered frame before `atlas.frame()`.
 */
export interface DustFeedPort {
  readonly grid: IcoPlotGrid;
  readonly ledger: DustLedgerView;
  readonly sitePlot: number;
  bind(target: DustTileAtlas | null): void;
  pump(): void;
  /** Numbers for `__mcLook.info().dustFeed` (strokes, restores, ...). */
  info(): Readonly<Record<string, number | boolean>>;
  /** The patch follows the player (game worksite); absent: the patch stays on `sitePlot` (dev scene). */
  readonly follow?: DustSiteFollow | null;
  /**
   * Footprints and wheel tracks (M1-W5-T05): walkers / vehicles in the flat worksite's render space. Read when the
   * scene is built; absent: no marks (`&marks=0` turns them off too).
   */
  readonly marks?: DustMarksFeed | null;
}

/**
 * How the dust ground follows the player (M1-W3-T05): the avatar position, and on the flat worksite the render frame's
 * site, which the gameplay camera mapper (`PlotFrameMapper`) owns. The worksite builds the tables of a new site in slices,
 * asks the frame to move (`requestSite`); the frame applies the move at its next mapping (first in the next frame, the
 * gameplay present), and the worksite swaps its tables in that same frame, so the camera, the avatar and the ground move
 * together. On the terrain (moon-centred render space) there is no frame: the tables swap as soon as they are built.
 */
export interface DustSiteFollow {
  /** Avatar position (moon-centred, any scale) into `out`; false before the first pose. Must not allocate. */
  avatar(out: { x: number; y: number; z: number }): boolean;
  /** The flat worksite's render frame (required there; ignored on the terrain). */
  readonly frame?: DustSiteFrame | null;
  /** Reduce motion is on (read once per frame); absent: the system's `prefers-reduced-motion`. */
  reducedMotion?(): boolean;
}

/**
 * A feed without its own `follow` / `marks` (the online mirror feed) with those of the page's own feed, so the patch, the
 * outlines' current plot and the footprints follow the player online too. Build it once per swap.
 */
export function withFollow(feed: DustFeedPort, own: DustFeedPort | null): DustFeedPort {
  if (own === null || feed.follow != null) return feed;
  return {
    grid: feed.grid,
    ledger: feed.ledger,
    sitePlot: feed.sitePlot,
    bind: (target) => feed.bind(target),
    pump: () => feed.pump(),
    info: () => feed.info(),
    follow: own.follow ?? null,
    marks: feed.marks ?? own.marks ?? null,
  };
}

/** The render frame of the flat worksite (`PlotFrameMapper` satisfies it). */
export interface DustSiteFrame {
  readonly site: number;
  readonly siteVersion: number;
  readonly sitePending: boolean;
  requestSite(plot: number): void;
  applyPendingSite(): boolean;
}

/** The patch re-centres once the avatar is this far (m along the ground) from its site; the lookup covers +-112 m. */
export const FOLLOW_RECENTRE_M = 40;
/** Main-thread budget per frame of a re-centre build (ms). */
const FOLLOW_BUILD_BUDGET_MS = 1;
/** Main-thread budget per frame of the scatter build of a re-centre (ms); runs after the lookup tables are ready. */
const SCATTER_SLICE_BUDGET_MS = 1;
/** Main-thread budget per frame of the plot-outline build of a re-centre (ms); runs after the scatter. */
const OUTLINE_SLICE_BUDGET_MS = 1;

const GROUND_RADIUS_M = 150;
// World z = -v since the W3-T05 mirror fix: the poses are the earlier ones with z negated (same ground in view).
const VIEWS: Readonly<Record<string, Pose>> = {
  play: { position: [-4, 5, 16], target: [-2, 0, -2] },
  top: { position: [0, 75, -14.01], target: [0, 0, -14] },
  wide: { position: [34, 26, 44], target: [-8, 0, -10] },
};
/** Scenario frames run per rendered frame during the warm-up. */
const WARM_STEPS_PER_FRAME = 8;

type TilePreset = keyof typeof DUST_TILE_PRESETS;

export class DustWorksite implements LookScene {
  readonly id = DUST_SCENE_ID;
  readonly views = Object.keys(VIEWS);
  readonly probes = {};
  /** The seeded stand-in source; null when a host feed drives the scene. */
  readonly scenario: DustScenario | null;
  readonly feed: DustFeedPort | null;
  readonly layer: DustLayer;
  readonly lookup: DustFlatLookup;
  /** Footprints / wheel tracks (null without a marks feed or with `&marks=0`). */
  readonly marks: DustMarks | null;
  /** Rocks, crater rims, route stakes, beacons and crates (null with `&scatter=0`). */
  readonly scatter: WorksiteScatter | null;
  /** Plot borders, the current plot's focus and the remaining-dust markers (null with `&outlines=0`). */
  readonly outlines: PlotOutlines | null;
  readonly tilePreset: TilePreset;
  /** Texture fetches per fragment and distinct textures of the ground material. */
  readonly groundFetches: number;
  readonly groundTextures: number;

  private readonly roots: SceneRoots;
  private readonly group = new Group();
  private readonly craterWall = createCraterHorizon();
  private readonly soilOrigin = uniform(new Vector2());
  private readonly soilEast = uniform(new Vector2());
  private readonly soilSouth = uniform(new Vector2());
  private readonly regolith: RegolithMaterial;
  private readonly geometry: BufferGeometry;
  private warmLeft: number;
  private readonly freeze: boolean;
  /** Camera unit direction for the atlas residency (the site's centre). */
  private readonly cam = { x: 0, y: 0, z: 1 };

  constructor(ctx: SceneContext, feed: DustFeedPort | null = null) {
    const { roots, params, state } = ctx;
    this.roots = roots;
    state.sunElevationDeg = numberParam(params, "sun", 38);
    state.sunAzimuthDeg = numberParam(params, "az", 165);
    state.sunRateDegPerS = numberParam(params, "rate", 0);

    const asked = (params.get("tiles") ?? "").toLowerCase();
    const quality = ctx.quality?.preset ?? "medium";
    this.tilePreset =
      asked === "low" || asked === "medium" || asked === "high"
        ? asked
        : quality === "low"
          ? "low"
          : quality === "medium"
            ? "medium"
            : "high";
    this.freeze = params.get("freeze") === "1";
    this.feed = feed;
    if (feed !== null) {
      // The game's own strokes: the atlas reads the host's ledger view and is fed by it.
      this.warmLeft = 0;
      this.scenario = null;
      this.layer = DustLayer.create(feed.grid, feed.ledger, DUST_TILE_PRESETS[this.tilePreset]);
      // A feed that takes over mid-game (online room) starts on the frame's site: the player may be far from home.
      const site = feed.follow?.frame?.site ?? feed.sitePlot;
      feed.grid.fromPlotLocal(site as PlotId, 0, 0, this.cam);
      this.lookup = new DustFlatLookup(feed.grid, this.layer.atlas, this.layer.pass.texture, site, feed.ledger);
      feed.bind(this.layer.atlas);
    } else {
      this.warmLeft = Math.max(0, Math.round(numberParam(params, "warm", 0)));
      this.scenario = new DustScenario({ preset: this.tilePreset, frames: 1_000_000_000 });
      this.layer = new DustLayer(this.scenario.atlas, this.scenario.batch);
      this.lookup = new DustFlatLookup(
        this.scenario.grid,
        this.scenario.atlas,
        this.layer.pass.texture,
        SCENARIO_SITE,
        this.scenario.ledger,
      );
    }

    // Footprints / tracks ring (M1-W5-T05): decorates the atlas lookup's taps (normal + clean-ground polish only).
    const marksFeed = feed?.marks ?? null;
    this.marks =
      marksFeed !== null && params.get("marks") !== "0"
        ? new DustMarks(marksFeed, dustMarksOptions(ctx.quality))
        : null;
    const maskSource = this.marks !== null ? this.marks.wrap(this.lookup.sourceSmooth) : this.lookup.sourceSmooth;

    this.alignSoil(feed?.grid ?? this.scenario!.grid, this.lookup.sitePlot);
    this.regolith = createRegolithMaterial({
      macroVariation: 1,
      macroCoordinates: this.soilOrigin
        .add(this.soilEast.mul(positionLocal.x))
        .add(this.soilSouth.mul(positionLocal.z)),
      mask: this.layer.pass.texture,
      maskRect: { originX: 0, originZ: 0, sizeX: 1, sizeZ: 1 },
      maskSize: [1, 1],
      ...(params.get("src") === "0" ? {} : { maskSource }),
      debugView: Math.max(0, Math.min(7, Math.round(numberParam(params, "dbg", 0)))),
      lite: ctx.quality?.preset === "low",
      smoothEdge: true,
    });
    this.groundFetches = this.regolith.fetchCount;
    this.groundTextures = this.regolith.textureBindings;

    this.geometry = buildCapGeometry({ radiusM: GROUND_RADIUS_M, rings: 48, segments: 96 });
    const ground = new Mesh(this.geometry, this.regolith.material);
    ground.name = "mc:dust-ground";
    // A smooth convex cap cannot cast a shadow on its own sunlit side.
    ground.castShadow = false;
    ground.receiveShadow = true;
    ground.frustumCulled = false;
    this.group.name = "mc:look-dust";
    this.group.add(ground, this.craterWall);
    // World-anchored worksite dressing in the ground's render space (same material on the crater rims).
    this.scatter =
      params.get("scatter") === "0"
        ? null
        : new WorksiteScatter(feed?.grid ?? this.scenario!.grid, this.regolith.material);
    if (this.scatter !== null) {
      this.scatter.commit(this.lookup.sitePlot);
      this.group.add(this.scatter.group);
    }
    this.outlines =
      params.get("outlines") === "0"
        ? null
        : new PlotOutlines({
            grid: feed?.grid ?? this.scenario!.grid,
            ledger: feed?.ledger ?? this.scenario!.ledger,
            relief: this.scatter?.layout.relief ?? null,
            lookup: this.lookup,
            atlasTexture: this.layer.pass.texture,
            layout: this.layer.atlas.layout,
            preset: quality === "low" ? "low" : quality === "medium" ? "medium" : "high",
          });
    if (this.outlines !== null) {
      this.outlines.commit(this.lookup.sitePlot);
      this.group.add(this.outlines.group);
    }
    this.systemReducedMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    roots.world.add(this.group);
    this.setView(params.get("view") ?? "play");
  }

  /** `true` once the warm-up has run (captures wait for it). */
  get ready(): boolean {
    return this.warmLeft === 0;
  }

  /** Renderer created or recreated: create the replay pipelines, rebuild the tiles after a device loss. */
  bindRenderer(renderer: WebGPURenderer): void {
    this.layer.bind(renderer);
    this.marks?.bind(renderer);
  }

  /** Before the main render: the scenario's strokes of this frame, the GPU replay, the slot table. */
  preRender(renderer: WebGPURenderer): void {
    const feed = this.feed;
    if (feed !== null) {
      // Restore slices of the ledger view, then this frame's atlas work (the strokes arrived with the host's frames).
      feed.pump();
      const follow = feed.follow;
      const frame = follow?.frame;
      if (follow !== undefined && follow !== null && frame !== undefined && frame !== null)
        this.follow(feed.grid, follow, frame);
      this.layer.update(this.cam.x, this.cam.y, this.cam.z, renderer);
      this.lookup.sync();
      this.marks?.update(renderer);
      this.updateOutlines(feed.grid, follow ?? null);
      return;
    }
    const scenario = this.scenario;
    if (scenario === null) return;
    const steps = this.warmLeft > 0 ? Math.min(this.warmLeft, WARM_STEPS_PER_FRAME) : this.freeze ? 0 : 1;
    if (this.warmLeft > 0) this.warmLeft -= steps;
    for (let i = 0; i < steps; i++) {
      // `step()` applies strokes to the ledger, feeds the atlas and runs `atlas.frame()`; the batch is then drawn.
      scenario.step();
      this.layer.pass.flush(renderer);
    }
    this.lookup.sync();
    this.updateOutlines(scenario.grid, null);
  }

  private readonly systemReducedMotion: MediaQueryList | null;
  /** Frame time of the last `update` (s), and the last plot the player stood on (a search hint). */
  private frameDtS = 0;
  private plotHint = -1;
  private readonly groundDir = new Float64Array(3);

  /** The outlines' per-frame work: the plot under the player (without a pose: under the camera) and the state scan. */
  private updateOutlines(grid: IcoPlotGrid, follow: DustSiteFollow | null): void {
    const outlines = this.outlines;
    if (outlines === null) return;
    const d = this.avatarPos;
    if (follow === null || !follow.avatar(d)) {
      const p = this.roots.camera.position;
      const g = this.groundDir;
      this.lookup.directionAt(p.x, p.z, g);
      d.x = g[0]!;
      d.y = g[1]!;
      d.z = g[2]!;
    }
    const len = Math.sqrt(d.x * d.x + d.y * d.y + d.z * d.z);
    if (!(len > 0)) return;
    d.x /= len;
    d.y /= len;
    d.z /= len;
    const plot = this.plotHint < 0 ? grid.plotAt(d) : grid.plotAt(d, this.plotHint as PlotId);
    this.plotHint = plot;
    const reduce = follow?.reducedMotion?.() ?? this.systemReducedMotion?.matches ?? false;
    outlines.update(this.frameDtS, plot, reduce);
  }

  /** Patch moves (re-centres committed) and the frame version they follow (`follow`). */
  recentres = 0;
  private followVersion = -1;
  private readonly avatarPos = { x: 0, y: 0, z: 1 };

  private alignSoil(grid: IcoPlotGrid, site: number): void {
    const direction = { x: 0, y: 0, z: 0 };
    const project = (u: number, v: number, out: Vector2): void => {
      grid.fromPlotLocal(site as PlotId, u, v, direction);
      out.set(direction.x + 0.35 * direction.y, direction.z - 0.2 * direction.y).multiplyScalar(grid.params.radiusM);
    };
    project(0, 0, this.soilOrigin.value);
    project(1000, 0, this.soilEast.value);
    project(0, -1000, this.soilSouth.value);
    this.soilEast.value.sub(this.soilOrigin.value);
    this.soilSouth.value.sub(this.soilOrigin.value);
  }

  /**
   * Follows the player (cold except on a move): the atlas residency centres on the avatar every frame; past
   * FOLLOW_RECENTRE_M from the site the tables of the avatar's plot are built in 1 ms slices, then the move is staged on
   * the frame and committed here in the frame the frame applied it. No allocation.
   */
  private follow(grid: IcoPlotGrid, follow: DustSiteFollow, f: DustSiteFrame): void {
    const lookup = this.lookup;
    if (this.followVersion < 0) this.followVersion = f.siteVersion;
    // The camera mapper did not run this frame (no pose): apply a staged move here so it never waits.
    if (f.sitePending) f.applyPendingSite();
    if (f.siteVersion !== this.followVersion) {
      this.followVersion = f.siteVersion;
      if (lookup.recentreReady && lookup.recentreSite === f.site) {
        const oldSite = lookup.sitePlot;
        lookup.commitRecentre();
        this.alignSoil(grid, lookup.sitePlot);
        this.scatter?.commit(lookup.sitePlot);
        this.outlines?.commit(lookup.sitePlot);
        this.recentres++;
        this.marks?.siteMoved(grid, oldSite, lookup.sitePlot);
      }
    }
    const p = this.avatarPos;
    if (!follow.avatar(p)) return;
    const len = Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z);
    if (!(len > 0)) return;
    const cam = this.cam;
    cam.x = p.x / len;
    cam.y = p.y / len;
    cam.z = p.z / len;
    if (lookup.recentring) {
      // One slice of work per frame: the lookup tables first, then the scatter and the plot outlines of the same site; the
      // frame moves only once all are ready, so a re-centre never costs more than about one budget in any frame.
      if (!lookup.recentreReady) {
        lookup.stepRecentre(FOLLOW_BUILD_BUDGET_MS);
        return;
      }
      const target = lookup.recentreSite;
      const scatter = this.scatter;
      if (scatter !== null && !scatter.stage(target, SCATTER_SLICE_BUDGET_MS)) return;
      if (this.outlines !== null && !this.outlines.stage(target, OUTLINE_SLICE_BUDGET_MS)) return;
      if (!f.sitePending) f.requestSite(target);
      return;
    }
    const c = grid.centers;
    const o = lookup.sitePlot * 3;
    const dot = cam.x * c[o]! + cam.y * c[o + 1]! + cam.z * c[o + 2]!;
    const distM = Math.acos(dot > 1 ? 1 : dot) * grid.params.radiusM;
    if (distM > FOLLOW_RECENTRE_M) lookup.beginRecentre(grid.plotAt(cam, lookup.sitePlot as PlotId));
  }

  setView(name: string): void {
    const pose = VIEWS[name] ?? VIEWS["play"];
    if (pose === undefined) return;
    const camera = this.roots.camera;
    camera.position.set(...pose.position);
    camera.lookAt(...pose.target);
    camera.updateMatrixWorld();
  }

  update(dtS = 0): void {
    this.frameDtS = dtS;
    // This is distant scenery. Keep its bearing continuous as the local plot frame re-centres.
    this.craterWall.position.copy(this.roots.camera.position);
  }

  dispose(): void {
    this.feed?.bind(null);
    this.group.removeFromParent();
    this.regolith.dispose();
    this.geometry.dispose();
    this.craterWall.geometry.dispose();
    this.craterWall.material.map?.dispose();
    this.craterWall.material.dispose();
    this.lookup.dispose();
    this.layer.dispose();
    this.marks?.dispose();
    this.scatter?.dispose();
    this.outlines?.dispose();
  }
}
