// The dust layer on the CDLOD moon terrain (M1-W3-T05 round 3, the terrain game): the same atlas, GPU stroke replay and
// flat-lookup tables as the dust worksite, read from the terrain's regolith through a `RegolithLayer`.
//
// Sphere -> plot: the fragment is projected gnomonically onto the tangent plane of the lookup's site plot, which is
// exactly how the lookup tables were built (`fromPlotLocal(site, x, -z)`), so the flat lookup serves the curved ground.
// With D = fragment - S (S = R n, the site centre on the sphere; D from the camera-relative `local` plus one CPU-double
// uniform, so it stays precise): u = R (D.e) / (R + D.n), v = R (D.t) / (R + D.n), lookup (x, z) = (u, -v).
//
// Cost: past the lookup square (+-112 m around the site, which follows the player) a fragment pays the projection and
// one compare; inside, the 8 lookup fetches run in a branch (explicit level-0 atlas taps). The site moves with the player
// in 1 ms build slices; render space does not move (moon-centred), so a move is invisible.

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

import {
  Fn,
  If,
  clamp,
  dot,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  select,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec4,
} from "three/tsl";
import { Vector3, type Camera, type WebGPURenderer } from "three/webgpu";
import type { PlotId } from "@moon-cleanup/shared";
import type { IcoPlotGrid } from "@moon-cleanup/world";
import { BERM_HEIGHT_MAX_M, DUST_LAYER_DEPTH_M, THIN_BASE, THIN_SLOPE } from "../materials/regolith-constants";
import { REGOLITH_PERIOD_M } from "../materials/terrain-regolith-constants";
import { distantEdgeHalf, graffitiShading, presenceHalfWidth } from "../materials/graffiti-readability";
import type { RegolithLayer, RegolithLayerContext } from "../materials/terrain-regolith";
import { DustLayer } from "./dust-layer";
import type { DustFeedPort } from "./dust-worksite";
import { FLAT_LOOKUP_CELLS, FLAT_LOOKUP_CELL_M, FLAT_LOOKUP_SMOOTH_STEP_TEXELS, DustFlatLookup } from "./flat-lookup";
import { DUST_TILE_PRESETS } from "./tile-atlas";

/** Re-centre once the avatar is this far (m along the ground) from the lookup's site. */
export const TERRAIN_DUST_RECENTRE_M = 40;
const BUILD_BUDGET_MS = 1;
/** Half the lookup square (m): fragments outside skip the lookup (untouched dust). */
const LOOKUP_HALF_M = (FLAT_LOOKUP_CELLS * FLAT_LOOKUP_CELL_M) / 2;

type TilePreset = keyof typeof DUST_TILE_PRESETS;

/** Centre weight of the five-tap edge field (the four neighbours share the rest). */
const EDGE_FIELD_CENTRE = 0.36;
/** Dust amount of the smoothed field where the swept edge sits, and the floor of the edge's half width. */
export const EDGE_LEVEL = 0.3;
const EDGE_SOFT_HALF = 0.07;
/** Swept-edge lip: span (field units) and darkening of the dust ridge outside / contact shade inside the edge. */
const EDGE_RIDGE_SPAN = 0.32;
const EDGE_RIDGE_DARKEN = 0.06;
const EDGE_CONTACT_SPAN = 0.16;
const EDGE_CONTACT_DARKEN = 0.1;
/** Darkening at full stroke berm (atlas lip channel). */
const EDGE_BERM_DARKEN = 0.12;
/**
 * Swept-edge berm (M4 fidelity): dust heaped into a raised lip just outside the swept edge, as a normal-only relief
 * H(r) = LIP_HEIGHT_M * bump(r) of the smoothed dust field r (peak at LIP_PEAK, zero at EDGE_LEVEL and LIP_OUTER). Its
 * slope H'(r) * grad(r) tilts the normal, so the lip has a sunlit face and a shaded face that follow the key light. ALU
 * only: the field gradient comes from the four neighbour taps already fetched.
 */
const LIP_HEIGHT_M = 0.07;
const LIP_PEAK = 0.48;
const LIP_OUTER = 0.85;
/**
 * Distance band (m) over which the dust field hands over from the texel-resolution five-tap field (crisp strokes up
 * close) to the cell-centre bilinear field (smooth contours of the 0.8 m ledger cells in the distance).
 */
export const FAR_FIELD_M = [6, 14] as const;
/** Height-gradient share of the far field (its bilinear gradient is constant per cell: keep the facets faint). */
const FAR_RELIEF_SCALE = 1;
/** Distance band (m) over which the edge warp fades in (none up close: the swept edge sits where the tool went). */
export const EDGE_WARP_M = [5, 16] as const;
/**
 * Edge warp: six plane waves on the precise periodic coordinate, wave numbers `k` per REGOLITH_PERIOD_M (integers, so
 * the coordinate wrap never shows), amplitude `m` metres; even entries displace x, odd ones z. Wavelengths about 6.5,
 * 2.9 and 1.3 m; the summed slope stays below 1 (no fold-over).
 */
const EDGE_WARP_WAVES = [
  { k: [457, -419], m: 0.16 },
  { k: [389, 503], m: 0.16 },
  { k: [1171, 763], m: 0.22 },
  { k: [-701, 1213], m: 0.22 },
  { k: [2011, -2297], m: 0.06 },
  { k: [2593, 1669], m: 0.06 },
] as const;
/** `?dustsmooth=` A/B knob: 0 legacy texel field, 1 distance-blended field, 2 (default) blended field + edge warp. */
function dustSmoothMode(): number {
  const raw = new URLSearchParams(globalThis.location?.search ?? "").get("dustsmooth");
  return raw === "0" ? 0 : raw === "1" ? 1 : 2;
}

export class TerrainDustGround {
  readonly layer: DustLayer;
  readonly lookup: DustFlatLookup;
  readonly tilePreset: TilePreset;
  /** Site moves committed. */
  recentres = 0;
  private readonly smoothMode = dustSmoothMode();
  private readonly radiusM: number;
  private readonly siteN = uniform(new Vector3(0, 1, 0));
  private readonly siteE = uniform(new Vector3(1, 0, 0));
  private readonly siteT = uniform(new Vector3(0, 0, 1));
  /** Camera position minus the site centre S (world axes, metres); computed in doubles each frame. */
  private readonly camToSite = uniform(new Vector3());
  /** Site centre S in doubles. */
  private readonly s = new Float64Array(3);
  private readonly cam = { x: 0, y: 1, z: 0 };
  private readonly avatarPos = { x: 0, y: 1, z: 0 };

  constructor(
    readonly feed: DustFeedPort,
    tilePreset: TilePreset,
  ) {
    this.tilePreset = tilePreset;
    this.radiusM = feed.grid.params.radiusM;
    this.layer = DustLayer.create(feed.grid, feed.ledger, DUST_TILE_PRESETS[tilePreset]);
    this.lookup = new DustFlatLookup(feed.grid, this.layer.atlas, this.layer.pass.texture, feed.sitePlot, feed.ledger);
    this.setSite(feed.sitePlot);
    feed.bind(this.layer.atlas);
  }

  /** The regolith layer (dust thickness + berm relief) for `TerrainRegolithOptions.layers`. */
  readonly regolithLayer: RegolithLayer = (ctx: RegolithLayerContext) => {
    const R = this.radiusM;
    const D: TslNode = this.camToSite.add(ctx.local);
    const facing: TslNode = float(R).add(dot(D, this.siteN));
    const denom: TslNode = max(facing, 1);
    const k: TslNode = float(R).div(denom);
    const u: TslNode = dot(D, this.siteE).mul(k);
    const v: TslNode = dot(D, this.siteT).mul(k);
    const xz: TslNode = vec2(u, v.negate());
    const inside: TslNode = facing
      .greaterThan(0)
      .and(u.abs().lessThan(LOOKUP_HALF_M))
      .and(v.abs().lessThan(LOOKUP_HALF_M));
    const source = this.lookup.sourceLevel0;
    // vec4(smoothed remaining, dH/dx, dH/dz, polish byte + berm); outside the square: untouched dust, flat.
    const smoothMode = this.smoothMode;
    const legacyMask = (): TslNode =>
      Fn(() => {
        const p = xz.toVar();
        const result = vec4(1, 0, 0, 0).toVar();
        If(inside, () => {
          const taps = source.build(p);
          const h = (tap: TslNode): TslNode => tap.r.mul(DUST_LAYER_DEPTH_M).add(tap.g.mul(BERM_HEIGHT_MAX_M * 1.6));
          const step2: TslNode = float(taps.stepM * 2);
          // Plus-shaped low-pass of the dust amount from the five taps already fetched (no extra fetch): the visible edge
          // is a contour of this field, so 0.8 m ledger-zero clear blocks round off into a smooth swept edge.
          const smoothR: TslNode = taps.centre.r.mul(EDGE_FIELD_CENTRE).add(
            taps.px.r
              .add(taps.nx.r)
              .add(taps.pz.r)
              .add(taps.nz.r)
              .mul((1 - EDGE_FIELD_CENTRE) / 4),
          );
          // Polish (8 bits) and berm share one lane: integer part = polish byte, fraction = berm.
          const packed: TslNode = floor(taps.centre.b.mul(255).add(0.5)).add(clamp(taps.centre.g, 0, 0.999));
          // Height gradient: dust layer + stroke berm, plus the swept-edge lip H(r) (chain rule on the field gradient).
          const gx: TslNode = taps.px.r.sub(taps.nx.r).div(step2);
          const gz: TslNode = taps.pz.r.sub(taps.nz.r).div(step2);
          const rise: TslNode = smoothR.sub(EDGE_LEVEL).div(LIP_PEAK - EDGE_LEVEL);
          const fall: TslNode = float(LIP_OUTER)
            .sub(smoothR)
            .div(LIP_OUTER - LIP_PEAK);
          // dH/dr: + on the clean-facing flank, - on the dust-facing flank, 0 outside [EDGE_LEVEL, LIP_OUTER].
          const dHdr: TslNode = select(
            smoothR.lessThan(LIP_PEAK),
            select(rise.greaterThan(0), float(LIP_HEIGHT_M / (LIP_PEAK - EDGE_LEVEL)), float(0)),
            select(fall.greaterThan(0), float(-LIP_HEIGHT_M / (LIP_OUTER - LIP_PEAK)), float(0)),
          );
          result.assign(
            vec4(
              smoothR,
              h(taps.px).sub(h(taps.nx)).div(step2).add(gx.mul(dHdr)),
              h(taps.pz).sub(h(taps.nz)).div(step2).add(gz.mul(dHdr)),
              packed,
            ),
          );
        });
        return result;
      })();
    const mask: TslNode = smoothMode === 0 ? legacyMask() : this.blendedMask(ctx, xz, inside, smoothMode === 2);
    const remaining: TslNode = mask.x;
    const polish: TslNode = floor(mask.w).div(255);
    const berm: TslNode = fract(mask.w);
    // Sub-cell soft edge: the presence threshold sits mid-way up the smoothed field (not at its outer fringe, where the
    // contour would trace the clear blocks); width = the per-pixel change, floored so the edge stays soft up close.
    const edgeHalf: TslNode = presenceHalfWidth(remaining, distantEdgeHalf(EDGE_SOFT_HALF, ctx.toCamera));
    const presence: TslNode = smoothstep(edgeHalf.negate().add(EDGE_LEVEL), edgeHalf.add(EDGE_LEVEL), remaining);
    // Thin layers thin out faster than linearly (R^2): partial passes read as clearly lighter dust, not a faint tint.
    const thicknessRaw: TslNode = presence.mul(remaining.mul(remaining).mul(THIN_SLOPE).add(THIN_BASE));
    // Shift-graffiti readability (VT-M3-10): distance-faded edge sharpening and luma step across cleaned strokes.
    const graffiti = graffitiShading(thicknessRaw, ctx.toCamera);
    const thickness: TslNode = graffiti.thickness;
    // Lookup gradient (along e and -t) -> world gradient -> the regolith's projection-plane slope.
    const slopeLookup: TslNode = vec2(mask.y, mask.z);
    const len: TslNode = max(length(slopeLookup), 1e-5);
    const capped: TslNode = slopeLookup.mul(min(float(1), float(1.6).div(len)));
    const g: TslNode = this.siteE.mul(capped.x).sub(this.siteT.mul(capped.y));
    const w: TslNode = ctx.world.abs();
    const onY: TslNode = w.y.greaterThanEqual(w.x).and(w.y.greaterThanEqual(w.z));
    const onX: TslNode = w.x.greaterThanEqual(w.z);
    const slope: TslNode = select(onY, vec2(g.x, g.z), select(onX, vec2(g.z, g.y), vec2(g.x, g.y)));
    // Swept-edge lip: the dust just outside the edge is heaped (darker ridge, plus the stroke berm), the clean ground
    // right inside it sits in its contact shade. ALU only, from the smoothed field.
    const ridge: TslNode = presence.mul(float(1).sub(smoothstep(EDGE_LEVEL, EDGE_LEVEL + EDGE_RIDGE_SPAN, remaining)));
    const contact: TslNode = float(1)
      .sub(presence)
      .mul(smoothstep(EDGE_LEVEL - EDGE_CONTACT_SPAN, EDGE_LEVEL, remaining));
    // Only where the field actually changes (an edge), not inside a uniform thin layer left by a partial pass.
    const atEdge: TslNode = smoothstep(0.003, 0.01, len);
    const lip: TslNode = float(1)
      .sub(ridge.mul(EDGE_RIDGE_DARKEN).add(contact.mul(EDGE_CONTACT_DARKEN)).mul(atEdge))
      .sub(min(berm.mul(2), 1).mul(EDGE_BERM_DARKEN));
    // Polished plots read slightly brighter.
    const albedo: TslNode = float(1).add(polish.mul(0.06)).mul(graffiti.albedo).mul(lip);
    return {
      thickness,
      slope,
      albedo,
      // Blended field: 3 table fetches + 5 near taps + 4 far taps in the hand-over band (fewer elsewhere).
      fetches: smoothMode === 0 ? 8 : 12,
      textures: source.textures,
    };
  };

  /**
   * The distance-blended dust field (vec4 as the legacy mask). Near (< FAR_FIELD_M[0]): the plus-shaped five-tap field
   * at atlas-texel resolution (crisp strokes, sub-cell detail). Far (> FAR_FIELD_M[1]): bilinear interpolation between
   * the CENTRES of the 0.8 m ledger cells (4 taps; each tap at a cell centre is a texel corner, so the hardware filter
   * returns the cell mean): a staircase of clear blocks has a smooth, near-diagonal contour there instead of the texel
   * blocks that a texel-resolution bilinear field keeps. In the band between, both run (branch) and blend, so the
   * hand-over has no seam. `warp`: a smooth ALU domain warp of the lookup point (sum of six plane waves on the regolith's
   * precise periodic coordinate, so it never moves with the camera or the lookup site), faded in with distance, turns
   * the remaining straight 1.6 / 3.2 m cover-patch edges into organic ones.
   */
  private blendedMask(ctx: RegolithLayerContext, xz: TslNode, inside: TslNode, warp: boolean): TslNode {
    const src = this.lookup.terrainSource;
    const cellPx = src.cellPx;
    const nearStepM = src.texelM * FLAT_LOOKUP_SMOOTH_STEP_TEXELS;
    const farT: TslNode = smoothstep(FAR_FIELD_M[0], FAR_FIELD_M[1], ctx.toCamera);
    let warpXZ: TslNode | null = null;
    if (warp) {
      const c: TslNode = ctx.coord;
      const wave = (k: readonly [number, number]): TslNode =>
        sin(fract(c.x.mul(k[0] / REGOLITH_PERIOD_M).add(c.y.mul(k[1] / REGOLITH_PERIOD_M))).mul(Math.PI * 2));
      const W = EDGE_WARP_WAVES;
      const wx: TslNode = wave(W[0].k).mul(W[0].m).add(wave(W[2].k).mul(W[2].m)).add(wave(W[4].k).mul(W[4].m));
      const wz: TslNode = wave(W[1].k).mul(W[1].m).add(wave(W[3].k).mul(W[3].m)).add(wave(W[5].k).mul(W[5].m));
      warpXZ = vec2(wx, wz).mul(smoothstep(EDGE_WARP_M[0], EDGE_WARP_M[1], ctx.toCamera));
    }
    const h = (tap: TslNode): TslNode => tap.x.mul(DUST_LAYER_DEPTH_M).add(tap.y.mul(BERM_HEIGHT_MAX_M * 1.6));
    return Fn(() => {
      const result = vec4(1, 0, 0, 0).toVar();
      If(inside, () => {
        const p: TslNode = (warpXZ === null ? xz : xz.add(warpXZ)).toVar();
        const far: TslNode = farT.toVar();
        const loc = src.locate(p);
        const m: TslNode = loc.m;
        const tile: TslNode = loc.tile;
        // Accumulated over both branches: dust field, its world gradient (x, z), height gradient (x, z), polish, berm.
        const field = float(0).toVar();
        const grad = vec2(0, 0).toVar();
        const hGrad = vec2(0, 0).toVar();
        const polish = float(0).toVar();
        const berm = float(0).toVar();
        If(far.lessThan(1), () => {
          const w: TslNode = float(1).sub(far);
          const stepX: TslNode = vec2(m.x, m.z).mul(nearStepM);
          const stepZ: TslNode = vec2(m.y, m.w).mul(nearStepM);
          const c0: TslNode = src.sample(loc, tile);
          const px: TslNode = src.sample(loc, tile.add(stepX));
          const nx: TslNode = src.sample(loc, tile.sub(stepX));
          const pz: TslNode = src.sample(loc, tile.add(stepZ));
          const nz: TslNode = src.sample(loc, tile.sub(stepZ));
          const r: TslNode = c0.x.mul(EDGE_FIELD_CENTRE).add(
            px.x
              .add(nx.x)
              .add(pz.x)
              .add(nz.x)
              .mul((1 - EDGE_FIELD_CENTRE) / 4),
          );
          const inv2: TslNode = float(1 / (2 * nearStepM));
          field.addAssign(r.mul(w));
          grad.addAssign(vec2(px.x.sub(nx.x), pz.x.sub(nz.x)).mul(inv2.mul(w)));
          hGrad.addAssign(vec2(h(px).sub(h(nx)), h(pz).sub(h(nz))).mul(inv2.mul(w)));
          polish.addAssign(c0.z.mul(w));
          berm.addAssign(c0.y.mul(w));
        });
        If(far.greaterThan(0), () => {
          const w: TslNode = far;
          // Cell coordinates with integer values at cell centres; the 4 surrounding centres and the bilinear fraction.
          const cc: TslNode = tile.div(cellPx).sub(0.5);
          const i0: TslNode = floor(cc);
          const f: TslNode = cc.sub(i0);
          const at = (dx: number, dy: number): TslNode => i0.add(vec2(dx + 0.5, dy + 0.5)).mul(cellPx);
          const v00: TslNode = src.sample(loc, at(0, 0));
          const v10: TslNode = src.sample(loc, at(1, 0));
          const v01: TslNode = src.sample(loc, at(0, 1));
          const v11: TslNode = src.sample(loc, at(1, 1));
          const lerp2 = (a: TslNode, b: TslNode, c: TslNode, d: TslNode): TslNode =>
            mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          const v: TslNode = lerp2(v00, v10, v01, v11);
          // Gradient per tile texel (a, b), then to world (x, z): tile = M (x, z) + t, so d/dx = M00 d/da + M10 d/db.
          const toWorld = (ga: TslNode, gb: TslNode): TslNode =>
            vec2(m.x.mul(ga).add(m.z.mul(gb)), m.y.mul(ga).add(m.w.mul(gb))).mul(w.div(cellPx));
          const dA = (a: TslNode, b: TslNode, c: TslNode, d: TslNode): TslNode => mix(b.sub(a), d.sub(c), f.y);
          const dB = (a: TslNode, b: TslNode, c: TslNode, d: TslNode): TslNode => mix(c.sub(a), d.sub(b), f.x);
          const h00: TslNode = h(v00);
          const h10: TslNode = h(v10);
          const h01: TslNode = h(v01);
          const h11: TslNode = h(v11);
          field.addAssign(v.x.mul(w));
          grad.addAssign(toWorld(dA(v00.x, v10.x, v01.x, v11.x), dB(v00.x, v10.x, v01.x, v11.x)));
          hGrad.addAssign(toWorld(dA(h00, h10, h01, h11), dB(h00, h10, h01, h11)).mul(FAR_RELIEF_SCALE));
          polish.addAssign(v.z.mul(w));
          berm.addAssign(v.y.mul(w));
        });
        // Swept-edge lip H(r) (chain rule on the field gradient), as the legacy mask.
        const rise: TslNode = field.sub(EDGE_LEVEL).div(LIP_PEAK - EDGE_LEVEL);
        const fall: TslNode = float(LIP_OUTER)
          .sub(field)
          .div(LIP_OUTER - LIP_PEAK);
        const dHdr: TslNode = select(
          field.lessThan(LIP_PEAK),
          select(rise.greaterThan(0), float(LIP_HEIGHT_M / (LIP_PEAK - EDGE_LEVEL)), float(0)),
          select(fall.greaterThan(0), float(-LIP_HEIGHT_M / (LIP_OUTER - LIP_PEAK)), float(0)),
        );
        const packed: TslNode = floor(polish.mul(255).add(0.5)).add(clamp(berm, 0, 0.999));
        const slope: TslNode = hGrad.add(grad.mul(dHdr));
        result.assign(vec4(field, slope.x, slope.y, packed));
      });
      return result;
    })();
  }

  /** Once per rendered frame before the main render (camera already placed by the game's rig). */
  preRender(renderer: WebGPURenderer, camera: Camera): void {
    const feed = this.feed;
    feed.pump();
    this.follow();
    this.layer.update(this.cam.x, this.cam.y, this.cam.z, renderer);
    this.lookup.sync();
    const p = camera.position;
    const s = this.s;
    this.camToSite.value.set(p.x - s[0]!, p.y - s[1]!, p.z - s[2]!);
  }

  bindRenderer(renderer: WebGPURenderer): void {
    this.layer.bind(renderer);
  }

  dispose(): void {
    this.feed.bind(null);
    this.lookup.dispose();
    this.layer.dispose();
  }

  /** Residency on the avatar; past TERRAIN_DUST_RECENTRE_M the avatar's plot is built in slices and swapped in. */
  private follow(): void {
    const follow = this.feed.follow;
    if (follow === undefined || follow === null) return;
    const lookup = this.lookup;
    const p = this.avatarPos;
    if (!follow.avatar(p)) return;
    const len = Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z);
    if (!(len > 0)) return;
    const cam = this.cam;
    cam.x = p.x / len;
    cam.y = p.y / len;
    cam.z = p.z / len;
    if (lookup.recentring) {
      if (lookup.stepRecentre(BUILD_BUDGET_MS)) {
        const site = lookup.recentreSite;
        lookup.commitRecentre();
        this.setSite(site);
        this.recentres++;
      }
      return;
    }
    const grid = this.feed.grid;
    const c = grid.centers;
    const o = lookup.sitePlot * 3;
    const d = cam.x * c[o]! + cam.y * c[o + 1]! + cam.z * c[o + 2]!;
    const distM = Math.acos(d > 1 ? 1 : d) * this.radiusM;
    if (distM > TERRAIN_DUST_RECENTRE_M) lookup.beginRecentre(grid.plotAt(cam, lookup.sitePlot as PlotId));
  }

  /** Exact grid axes: finite differences introduce a radial component and shift narrow clean paths. */
  private setSite(site: number): void {
    const grid = this.feed.grid;
    const o = site * 3;
    this.siteN.value.fromArray(grid.centers, o);
    this.siteE.value.fromArray(grid.east, o);
    this.siteT.value.fromArray(grid.north, o);
    this.s[0] = grid.centers[o]! * this.radiusM;
    this.s[1] = grid.centers[o + 1]! * this.radiusM;
    this.s[2] = grid.centers[o + 2]! * this.radiusM;
  }
}

/** CPU twin of the shader projection for verifying sphere/lookup registration, including height above the sphere. */
export function projectTerrainDustPoint(grid: IcoPlotGrid, site: number, world: readonly number[]): [number, number] {
  const o = site * 3;
  const R = grid.params.radiusM;
  const dotAxis = (axis: Float64Array): number =>
    world[0]! * axis[o]! + world[1]! * axis[o + 1]! + world[2]! * axis[o + 2]!;
  const k = R / Math.max(dotAxis(grid.centers), 1);
  return [dotAxis(grid.east) * k, -dotAxis(grid.north) * k];
}
