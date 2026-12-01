// Regolith / dust material v0 (M0-W3-T04): TSL node material on `MeshStandardNodeMaterial`, identical on WebGPU and the
// WebGL2 backend. Look: art-direction.md sections 2.3 and 3.1-3.3; data hooks: world-and-dust-simulation.md 7.7;
// materials rules: rendering-pipeline.md section 7. REFERENCE MODE (REFERENCE_TARGET.md): clean ground is bright and
// smooth, dust is dark and warm, the edge between them is crisp with a stepped lip, passes overlap cleanly.
//
// Per fragment (fetches are counted while the graph is built, `fetchCount`; distinct textures: `textureBindings`):
//   mask   5 taps of ONE texture (centre + 4 for the height gradient)   R grime, G berm height (mask-texture.ts)
//   detail 4 taps of ONE texture (2 scales x 2 stochastic taps)         height, gradient, albedo breakup
//   = 9 fetches, 2 sampled textures; CSM cascades, probe and lamp shadow share the 16-texture stage limit (target <= 12).
//
// What it does:
//   * presence mask m = smoothstep(-w, +w, R - tau), tau = 0.04 + 0.08 h_eff: edges break up along the real relief
//     (peaks clean first, dust lingers in hollows); w from screen derivatives, floor of one output pixel;
//   * thickness t = m (0.35 + 0.65 R): albedo and roughness = mix(clean, grime, t); thin layers read as lighter dust;
//   * height field H = layerGain * D * R + bermGain * B_max * G; its gradient (central differences of the 4 extra taps)
//     is the berm / lip normal; two detail scales add pebbles and clods; one surface-gradient perturbation does all;
//   * clean ground gets glass-bead glints on world cells (<= 4x diffuse, never past 0.6 of the bloom threshold);
//   * grazing-sun detail fade: the detail slopes shrink with the local sun elevation below 20 degrees (regolith-constants),
//     so a dawn sun never turns the relief into hard black patches;
//   * optional macro variation (`macroVariation`): large-scale tone and warm / cool hue drift, value noise, no fetch.
//
// Not in v0 (listed in the report): lane stripes (needs the direction texture, M1), footprints (ring channel A),
// opposition surge / lunar-Lambert BRDF, cavity term from the height cube, per-preset density switches.
//
// TSL node typing in @types/three is strict per value type; this graph mixes float / vec2 / vec3 freely and is built once
// per material (never per frame), so it is typed loosely on purpose (same as the bench terrain stub).
/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

import {
  Fn,
  varying,
  If,
  abs,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  dFdx,
  dFdy,
  dot,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  normalWorldGeometry,
  normalize,
  positionWorld,
  select,
  sin,
  smoothstep,
  step,
  texture,
  transformDirection,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshStandardNodeMaterial,
  NoColorSpace,
  RGBAFormat,
  RepeatWrapping,
  UnsignedByteType,
  Vector2,
  type Node,
  type Texture,
} from "three/webgpu";
import { SHADOW_FLAT_RECEIVER_KEY } from "../lighting/cascade-shadow-node";
import { keyDirectionUniform } from "../lighting/key-direction";
import { SUNRISE_GLINT_GAIN, sunriseGlintUniform } from "../lighting/sunrise-glint";
import { DETAIL_GRAD_RANGE, generateDetailTile } from "./detail-texture";
import {
  ALBEDO_CLEAN,
  ALBEDO_GRIME,
  BERM_HEIGHT_MAX_M,
  CLEAN_TINT,
  CLEAN_TINT_COOL,
  CLEAN_TINT_WARM,
  DETAIL_AMPLITUDE_M,
  DETAIL_FADE_M,
  DETAIL_GAIN,
  DETAIL_TILE_M,
  DUST_DRIFT,
  DUST_LAYER_DEPTH_M,
  GRAZING_DETAIL_MIN,
  GRAZING_DETAIL_SIN,
  GRIME_TINT,
  GRIME_TINT_COOL,
  GRIME_TINT_WARM,
  LOW_SUN_DUST,
  MACRO_CELL_M,
  MACRO_TONE,
  ROUGHNESS_CLEAN,
  ROUGHNESS_GRIME,
  ROUGHNESS_POLISHED,
  SPARKLE,
  TAU_BASE,
  TAU_RELIEF,
  THIN_BASE,
  THIN_SLOPE,
  type Rgb,
} from "./regolith-constants";
import { distantEdgeHalf, graffitiShading, presenceHalfWidth } from "./graffiti-readability";
import { RegolithLightingModel } from "./regolith-lighting";
import type { MaskWorldRect } from "./stroke-mask";

/** Smooth-edge option: field level of the edge, its half-width floor, centre weight, lip spans and darkening. */
const SMOOTH_EDGE = {
  level: 0.5,
  half: 0.045,
  centre: 0.36,
  ridgeSpan: 0.45,
  ridgeDarken: 0.34,
  contactSpan: 0.16,
  contactDarken: 0.14,
  /**
   * Thickness just past the edge and the field level of the full layer: the swept edge is a step to a visible layer, not a
   * slow blend, and a half-removed lane still reads lighter than untouched dust.
   */
  thinBase: 0.6,
  fullAt: 0.8,
  /** How far the detail relief moves the edge (field units): a frayed, fluffy border instead of a ruled line. */
  fray: 0.7,
  /** Darkening at full stroke berm (mask g). */
  bermDarken: 0.18,
  /** Heaped lip just outside the edge (normal only): height (m), field level of its peak and of its outer foot. */
  lipM: 0.022,
  lipPeak: 0.62,
  lipOuter: 0.95,
} as const;

/** Key under which a receiver publishes its far-occluder visibility node for the CSM node (visuals/lighting/sun-rig.ts). */
const HORIZON_VISIBILITY_KEY = "mcHorizonVisibility";

/** Five taps in the mask contract (r grime, g berm height, b polish) around a world point, `stepM` metres apart. */
export interface MaskTaps {
  readonly centre: TslNode;
  readonly px: TslNode;
  readonly nx: TslNode;
  readonly pz: TslNode;
  readonly nz: TslNode;
  readonly stepM: number;
  /** Texture fetches the taps cost per fragment. */
  readonly fetches: number;
}

/** A source that supplies the mask taps instead of the one mask texture (the dust tile atlas, `visuals/dust`). */
export interface MaskTapSource {
  /** Textures the source samples (counted as bindings of the material). */
  readonly textures: readonly Texture[];
  /** `xz`: world position (x, z) in metres. */
  build(xz: TslNode): MaskTaps;
}

export interface RegolithMaterialOptions {
  /** Mask texture (contract in mask-texture.ts) and the world rectangle / pixel size it covers. */
  readonly mask: Texture;
  readonly maskRect: MaskWorldRect;
  readonly maskSize: readonly [number, number];
  /** Supplies the five mask taps (centre + 4 neighbours) instead of `mask`; `mask` is then only counted, not sampled. */
  readonly maskSource?: MaskTapSource;
  /**
   * Cheaper ground for Low (perf pass 2026-11-19, UHD 620): each detail scale takes ONE tap instead of two stochastic
   * taps with a noise selector (`?rego=nodetail` measured the detail block at about 6.5 ms of a 32 ms GPU frame).
   */
  readonly lite?: boolean;
  /**
   * Smooth swept edge (visual review 2026-11-19): presence and thickness read a plus-shaped low-pass of the five mask
   * taps, with the edge mid-way up it (SMOOTH_EDGE_LEVEL) instead of at its outer fringe, so blocky mask cells (the dust
   * atlas's 0.8 m ledger-zero clears) round off into a smooth edge, plus a darker dust ridge / contact shade at the edge.
   * Off (default): the calibrated M0 presence rule.
   */
  readonly smoothEdge?: boolean;
  /** Packed detail tile; default: the procedural tile (generated once per material). */
  readonly detail?: Texture;
  /** 0 = the look; 1 remaining dust, 2 berm, 3 polish, 4 relief height, 5 slope length, 6 thickness t, 7 normal. */
  readonly debugView?: number;
  /** Isolation switch: 1 geometric normal only, 2 + mask slope, 3 (default) + detail. */
  readonly normalMode?: number;
  /** Environment node (specular-only probe, M0-W2-T07 row 5: a `LightingNode` that adds only the radiance). */
  readonly envNode?: Node | null;
  /** Far-occluder (horizon map) visibility node multiplied into the cascade result by `MoonShadowNode`. */
  readonly horizonVisibility?: Node | null;
  /**
   * Large-scale tone and hue variation, 0..1 (regolith-constants `MACRO_*`). 0 / absent: none, and the graph does not
   * contain the term (calibration scenes). Fixed when the material is built.
   */
  readonly macroVariation?: number;
  /** Planet-anchored metre coordinates for a moving ground patch. */
  readonly macroCoordinates?: TslNode;
}

export interface RegolithUniforms {
  /** Macro albedo multiplier (mare / highland, +-15 %); 1 on calibration patches. */
  readonly macro: { value: number };
  /** Scale of the dust-layer step in the height field (0 = no step shading, 1 = full 2 cm). */
  readonly layerGain: { value: number };
  /** Scale of the berm height (1 = as written in the mask). */
  readonly bermGain: { value: number };
  /** Detail relief scale (0 = flat ground). */
  readonly detailGain: { value: number };
  /** Albedo breakup from the detail tile (0 = flat albedo). */
  readonly albedoVariation: { value: number };
  /** Glint grains on clean ground (0 = off). */
  readonly sparkle: { value: number };
  /** Grazing-sun detail fade (1 = on, the look; 0 = off, for A/B captures of the black bump terminators). */
  readonly grazingFade: { value: number };
}

export interface RegolithMaterial {
  readonly material: MeshStandardNodeMaterial;
  readonly uniforms: RegolithUniforms;
  /** Texture fetches one fragment performs (counted while the graph was built). */
  readonly fetchCount: number;
  /** Distinct textures the fragment stage samples (hard limit 16 per stage, target <= 12 for terrain). */
  readonly textureBindings: number;
  /** Swaps the mask texture / rectangle without rebuilding the material. */
  setMask(mask: Texture, rect: MaskWorldRect, size: readonly [number, number]): void;
  dispose(): void;
}

/** RGBA8 detail tile as a repeating, mipmapped, anisotropic data texture. */
export function createDetailTexture(seed?: number): DataTexture {
  const tile = generateDetailTile(undefined, seed);
  const texture = new DataTexture(tile.data, tile.size, tile.size, RGBAFormat, UnsignedByteType);
  texture.name = "mc:regolith-detail";
  texture.colorSpace = NoColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

// ---- TSL helpers ----------------------------------------------------------------------------------------------------

/** Dave Hoskins hash: stable for the large world coordinates a moon-sized terrain feeds it (no sin()). */
const hash12 = (p: TslNode): TslNode => {
  const p3: TslNode = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  const q: TslNode = p3.add(dot(p3, p3.yzx.add(33.33)));
  return fract(q.x.add(q.y).mul(q.z));
};

/** One octave of value noise (four hashes, smooth blend). */
const valueNoise = (p: TslNode): TslNode => {
  const i: TslNode = floor(p);
  const f: TslNode = fract(p);
  const u: TslNode = f.mul(f).mul(f.mul(-2).add(3));
  const a = hash12(i);
  const b = hash12(i.add(vec2(1, 0)));
  const c = hash12(i.add(vec2(0, 1)));
  const d = hash12(i.add(vec2(1, 1)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
};

const toVec3 = (rgb: Rgb): TslNode => vec3(rgb[0], rgb[1], rgb[2]);

export function createRegolithMaterial(options: RegolithMaterialOptions): RegolithMaterial {
  let fetchCount = 0;
  const bound = new Set<Texture>();
  const detailTexture = options.detail ?? createDetailTexture();
  const ownsDetail = options.detail === undefined;

  const maskBase: TslNode = texture(options.mask);
  const detailBase: TslNode = texture(detailTexture);
  bound.add(options.mask);
  bound.add(detailTexture);
  for (const t of options.maskSource?.textures ?? []) bound.add(t);
  const maskTap = (uv: TslNode): TslNode => {
    fetchCount += 1;
    return maskBase.sample(uv);
  };

  const rectOrigin = uniform(new Vector2(options.maskRect.originX, options.maskRect.originZ));
  const rectSize = uniform(new Vector2(options.maskRect.sizeX, options.maskRect.sizeZ));
  const texelUv = uniform(new Vector2(1 / options.maskSize[0], 1 / options.maskSize[1]));
  const texelM = uniform(
    new Vector2(options.maskRect.sizeX / options.maskSize[0], options.maskRect.sizeZ / options.maskSize[1]),
  );

  const macro = uniform(1);
  const layerGain = uniform(0.7);
  const bermGain = uniform(1.6);
  const detailGain = uniform(1);
  const albedoVariation = uniform(1);
  const sparkleOn = uniform(1);
  const grazingFade = uniform(1);

  const material = new MeshStandardNodeMaterial();
  material.name = "mc:regolith";
  material.metalness = 0;
  // Terrain takes no shadow normal offset on the key light's cascades (it would cut every ground shadow short at a low sun).
  material.userData[SHADOW_FLAT_RECEIVER_KEY] = true;
  if (options.envNode != null) material.envNode = options.envNode as never;
  if (options.horizonVisibility != null) material.userData[HORIZON_VISIBILITY_KEY] = options.horizonVisibility;
  // Cheaper lighting (regolith-lighting.ts; perf pass 2026-11-20) wherever no environment feeds the material: the same
  // rough-dielectric look without the DFG LUT fetch and multi-scatter set-up. `?rego=physical`: three's model (A/B).
  const regoLightKnob = new URLSearchParams(globalThis.location?.search ?? "").get("rego") ?? "";
  if (options.envNode == null && regoLightKnob !== "physical")
    material.setupLightingModel = () => new RegolithLightingModel();

  const build = (): void => {
    const xz: TslNode = positionWorld.xz;
    const toCamera: TslNode = length(positionWorld.sub(cameraPosition));

    // ---- Mask: centre tap and four neighbours for the height gradient ---------------------------------------------
    const uvM: TslNode = xz.sub(rectOrigin).div(rectSize);
    // A mask source (the dust tile atlas) supplies the five taps itself; otherwise they come from the one mask texture.
    const sourced = options.maskSource?.build(xz) ?? null;
    if (sourced !== null) fetchCount += sourced.fetches;
    const centre: TslNode = sourced?.centre ?? maskTap(uvM);
    const tapPx: TslNode = sourced?.px ?? maskTap(uvM.add(vec2(texelUv.x, 0)));
    const tapNx: TslNode = sourced?.nx ?? maskTap(uvM.sub(vec2(texelUv.x, 0)));
    const tapPz: TslNode = sourced?.pz ?? maskTap(uvM.add(vec2(0, texelUv.y)));
    const tapNz: TslNode = sourced?.nz ?? maskTap(uvM.sub(vec2(0, texelUv.y)));
    const tapStepM: TslNode = sourced === null ? texelM : vec2(sourced.stepM, sourced.stepM);
    const remaining: TslNode = centre.r;
    const berm: TslNode = centre.g;
    const polish: TslNode = centre.b;
    // Height field of the mask in metres: the dust layer step plus the berm.
    const maskHeight = (tap: TslNode): TslNode =>
      tap.r.mul(layerGain.mul(DUST_LAYER_DEPTH_M)).add(tap.g.mul(bermGain.mul(BERM_HEIGHT_MAX_M)));
    const dHdx: TslNode = maskHeight(tapPx).sub(maskHeight(tapNx)).div(tapStepM.x.mul(2));
    const dHdz: TslNode = maskHeight(tapPz).sub(maskHeight(tapNz)).div(tapStepM.y.mul(2));
    // Steep steps (an edge ramp is ~1.2 cm wide for a 2 cm layer) would shimmer: cap the slope length.
    const maskSlope: TslNode = vec2(dHdx, dHdz);
    const maskSlopeLen: TslNode = max(length(maskSlope), 1e-5);
    const cappedMaskSlope: TslNode = maskSlope.mul(min(float(1), float(1.6).div(maskSlopeLen)));

    // ---- Detail at two scales, 2 stochastic taps each ------------------------------------------------------------
    const detailAt = (tileM: number, seed: number, fadeEndM: number): TslNode => {
      const uv: TslNode = xz.div(tileM);
      const gx: TslNode = dFdx(uv);
      const gy: TslNode = dFdy(uv);
      if (options.lite === true) {
        // One tap at a fixed per-scale offset: the two scales' different periods hide most of the repeat. Past the
        // scale's fade end (its weight is 0 there) the tap is skipped: most ground pixels are far (perf pass 2026-11-19).
        // The gradients stay outside the branch (WGSL derivative uniformity); `grad` sampling is legal inside it.
        fetchCount += 1;
        return Fn(() => {
          const v = vec4(0.5, 0.5, 0.5, 0.5).toVar();
          If(toCamera.lessThan(fadeEndM), () => {
            v.assign(detailBase.sample(uv.add(vec2(seed * 0.37, seed * 0.61))).grad(gx, gy));
          });
          return v;
        })();
      }
      // Low-frequency selector: each region of the world uses a different pair of tile offsets (no visible repeat).
      const k = valueNoise(uv.mul(0.11).add(seed));
      const l = k.mul(8);
      const idx = floor(l);
      const f = fract(l);
      const offA = sin(vec2(3, 7).mul(idx.add(0.5)).add(seed));
      const offB = sin(vec2(3, 7).mul(idx.add(1.5)).add(seed));
      fetchCount += 2;
      const a: TslNode = detailBase.sample(uv.add(offA)).grad(gx, gy);
      const b: TslNode = detailBase.sample(uv.add(offB)).grad(gx, gy);
      const w = smoothstep(0.2, 0.8, f.sub(a.r.sub(b.r).mul(0.1)));
      return mix(a, b, w);
    };
    // `?rego=nodetail` (cost A/B only): the detail taps become a flat constant.
    const regoKnob = new URLSearchParams(globalThis.location?.search ?? "").get("rego") ?? "";
    const flatDetail: TslNode = vec4(0.5, 0.5, 0.5, 0.5);
    const fine: TslNode =
      regoKnob === "nodetail" ? flatDetail : detailAt(DETAIL_TILE_M.fine, 3.7, DETAIL_FADE_M.fine[1]);
    const coarse: TslNode =
      regoKnob === "nodetail" ? flatDetail : detailAt(DETAIL_TILE_M.coarse, 11.3, DETAIL_FADE_M.coarse[1]);

    // Grazing-angle fade (M0-W3-T03b): where the pixel footprint on the ground is very elongated (view almost parallel to the
    // ground) the anisotropic filter cannot keep up and the packed gradients smear into radial streaks; fade detail out there.
    const footX: TslNode = length(dFdx(xz));
    const footY: TslNode = length(dFdy(xz));
    const stretch: TslNode = max(footX, footY).div(max(min(footX, footY), 1e-6));
    const grazeFade: TslNode = float(1).sub(smoothstep(9, 26, stretch));
    const fadeFine: TslNode = float(1)
      .sub(smoothstep(DETAIL_FADE_M.fine[0], DETAIL_FADE_M.fine[1], toCamera))
      .mul(grazeFade);
    const fadeCoarse: TslNode = float(1)
      .sub(smoothstep(DETAIL_FADE_M.coarse[0], DETAIL_FADE_M.coarse[1], toCamera))
      .mul(grazeFade);

    // ---- Presence mask and thickness (partial removal) ------------------------------------------------------------
    const relief: TslNode = fine.r.mul(0.65).add(coarse.r.mul(0.35));
    const footprint: TslNode = max(length(dFdx(xz)), length(dFdy(xz)));
    const subPixel: TslNode = smoothstep(0.006, 0.03, footprint);
    const hEff: TslNode = mix(relief, float(0.5), subPixel);
    let presence: TslNode;
    let thicknessRaw: TslNode;
    let edgeLip: TslNode = float(1);
    let lipSlope: TslNode = vec2(0, 0);
    if (options.smoothEdge === true) {
      const se = SMOOTH_EDGE;
      const field: TslNode = remaining.mul(se.centre).add(
        tapPx.r
          .add(tapNx.r)
          .add(tapPz.r)
          .add(tapNz.r)
          .mul((1 - se.centre) / 4),
      );
      // The relief frays the edge where the field crosses it (zero on full dust and on clean ground).
      const frayed: TslNode = field.add(
        relief
          .sub(0.5)
          .mul(fadeCoarse)
          .mul(field.mul(float(1).sub(field)).mul(se.fray * 4)),
      );
      const half: TslNode = presenceHalfWidth(frayed, distantEdgeHalf(se.half, toCamera));
      presence = smoothstep(half.negate().add(se.level), half.add(se.level), frayed);
      thicknessRaw = presence.mul(
        smoothstep(se.level, se.fullAt, frayed)
          .mul(1 - se.thinBase)
          .add(se.thinBase),
      );
      // Heaped lip: H(field) rises from the edge to its peak and falls off outside; chain rule on the field gradient, so it
      // has a sunlit and a shaded face that follow the sun. ALU only.
      const gx: TslNode = tapPx.r.sub(tapNx.r).div(tapStepM.x.mul(2));
      const gz: TslNode = tapPz.r.sub(tapNz.r).div(tapStepM.y.mul(2));
      const dHdr: TslNode = select(
        field.lessThan(se.lipPeak),
        select(field.greaterThan(se.level), float(se.lipM / (se.lipPeak - se.level)), float(0)),
        select(field.lessThan(se.lipOuter), float(-se.lipM / (se.lipOuter - se.lipPeak)), float(0)),
      );
      lipSlope = vec2(gx, gz).mul(dHdr);
      const ridge: TslNode = presence.mul(float(1).sub(smoothstep(se.level, se.level + se.ridgeSpan, field)));
      const contact: TslNode = float(1)
        .sub(presence)
        .mul(smoothstep(se.level - se.contactSpan, se.level, field));
      // The edge field sits higher (0.5): what is still dust right at the edge reads as the heaped lip.
      const atEdge: TslNode = smoothstep(0.003, 0.01, maskSlopeLen);
      edgeLip = float(1)
        .sub(ridge.mul(se.ridgeDarken).add(contact.mul(se.contactDarken)).mul(atEdge))
        .sub(min(berm.mul(2), 1).mul(se.bermDarken));
    } else {
      const tau: TslNode = hEff.mul(TAU_RELIEF).add(TAU_BASE);
      const w: TslNode = presenceHalfWidth(remaining, 0.012);
      presence = smoothstep(tau.sub(w), tau.add(w), remaining);
      thicknessRaw = presence.mul(remaining.mul(THIN_SLOPE).add(THIN_BASE));
    }
    // Shift-graffiti readability (VT-M3-10): distance-faded edge sharpening and luma step across cleaned strokes.
    const graffiti = graffitiShading(thicknessRaw, toCamera);
    const thickness: TslNode = graffiti.thickness;

    // ---- Normal: one surface-gradient perturbation of the geometric normal ----------------------------------------
    const detailGainNow: TslNode = detailGain.mul(mix(float(DETAIL_GAIN.clean), float(DETAIL_GAIN.grime), thickness));
    const slopeFine: TslNode = vec2(fine.g, fine.b)
      .mul(2)
      .sub(1)
      .mul((DETAIL_GRAD_RANGE * DETAIL_AMPLITUDE_M.fine) / DETAIL_TILE_M.fine)
      .mul(fadeFine);
    const slopeCoarse: TslNode = vec2(coarse.g, coarse.b)
      .mul(2)
      .sub(1)
      .mul((DETAIL_GRAD_RANGE * DETAIL_AMPLITUDE_M.coarse) / DETAIL_TILE_M.coarse)
      .mul(fadeCoarse);
    // Grazing-sun fade: full relief from 20 degrees of local sun elevation, proportionally flatter below.
    const sunOnGround: TslNode = max(dot(normalWorldGeometry, keyDirectionUniform), 0);
    const grazingGain: TslNode = mix(
      float(1),
      clamp(sunOnGround.div(GRAZING_DETAIL_SIN), GRAZING_DETAIL_MIN, 1),
      grazingFade,
    );
    const slope: TslNode = cappedMaskSlope
      .add(lipSlope)
      .add(slopeFine.add(slopeCoarse).mul(detailGainNow.mul(grazingGain)));
    const surfaceGradient: TslNode = vec3(slope.x, 0, slope.y);
    const geometric: TslNode = normalWorldGeometry;
    const tangentGradient: TslNode = surfaceGradient.sub(geometric.mul(dot(geometric, surfaceGradient)));
    const worldNormal: TslNode = normalize(geometric.sub(tangentGradient));

    // ---- Colour ---------------------------------------------------------------------------------------------------
    // Albedo breakup and cavity fade out with distance (stretched at grazing angles they would streak).
    // The albedo terms fade earlier than the normals (M0-W3-T03b: they carried the faint radial streaks of 25 m grazing views).
    const fadeAlbedo: TslNode = float(1)
      .sub(smoothstep(6, 20, toCamera))
      .mul(grazeFade);
    const breakup: TslNode = fine.a.mul(0.5).add(coarse.a.mul(0.5)).sub(0.5).mul(fadeAlbedo);
    const cavity: TslNode = mix(float(1), mix(float(0.95), float(1.05), relief), fadeAlbedo);
    // Macro variation (optional): two octaves of value noise drive a tone multiplier (mean 1) and a warm / cool hue drift.
    const macroAmount = Math.min(1, Math.max(0, options.macroVariation ?? 0));
    let cleanTint: TslNode = toVec3(CLEAN_TINT);
    let grimeTint: TslNode = toVec3(GRIME_TINT);
    let macroTone: TslNode = float(1);
    let dustDrift: TslNode = float(1);
    if (macroAmount > 0) {
      const coords = options.macroCoordinates ?? xz;
      const broad = valueNoise(coords.div(MACRO_CELL_M.large).add(7.3));
      const local = valueNoise(coords.div(MACRO_CELL_M.medium).add(31.1));
      const large: TslNode = options.macroCoordinates ? varying(broad) : broad;
      const medium: TslNode = options.macroCoordinates ? varying(local) : local;
      macroTone = float(1)
        .add(large.sub(0.5).mul(2 * MACRO_TONE.large * macroAmount))
        .add(medium.sub(0.5).mul(2 * MACRO_TONE.medium * macroAmount));
      // Untouched dust lies in drifts: a stronger tone variation than the ground under it, so a dusty plain is not one flat
      // brown and a swept path stands out against it.
      dustDrift = float(DUST_DRIFT.mean)
        .add(large.sub(0.5).mul(2 * DUST_DRIFT.large * macroAmount))
        .add(medium.sub(0.5).mul(2 * DUST_DRIFT.medium * macroAmount));
      const hue: TslNode = smoothstep(0.3, 0.7, large.mul(0.6).add(medium.mul(0.4)));
      const drift: TslNode = mix(float(0.5), hue, macroAmount);
      cleanTint = mix(toVec3(CLEAN_TINT_WARM), toVec3(CLEAN_TINT_COOL), drift);
      grimeTint = mix(toVec3(GRIME_TINT_WARM), toVec3(GRIME_TINT_COOL), drift);
    }
    // Swept ground is smooth: with `smoothEdge` (the game's dust scene) only a trace of the grain's albedo carries through.
    const cleanGrain = options.smoothEdge === true ? 0.35 : 1;
    const cleanAlbedo: TslNode = cleanTint
      .mul(ALBEDO_CLEAN)
      .mul(macro.mul(macroTone))
      .mul(float(1).add(breakup.mul(albedoVariation.mul(0.1 * cleanGrain))))
      .mul(mix(float(1), cavity, albedoVariation.mul(cleanGrain)));
    // Low-sun dust micro-shadowing (LOW_SUN_DUST, M4 fidelity): dust darkens as the sun drops, swept ground does not.
    const lowSunDust: TslNode = mix(
      float(LOW_SUN_DUST.darken),
      float(1),
      smoothstep(LOW_SUN_DUST.fromSin, LOW_SUN_DUST.toSin, sunOnGround),
    );
    // Fluff (the game's dust ground): clumps of the coarse relief show as tone, lighter crests and darker hollows.
    const fluff: TslNode =
      options.smoothEdge === true
        ? float(1).add(
            relief
              .sub(0.5)
              .mul(DUST_DRIFT.fluff)
              .mul(float(1).sub(smoothstep(DUST_DRIFT.fluffFadeM[0], DUST_DRIFT.fluffFadeM[1], toCamera)))
              .mul(grazeFade),
          )
        : float(1);
    const grimeAlbedo: TslNode = grimeTint
      .mul(lowSunDust.mul(ALBEDO_GRIME))
      .mul(macro.mul(macroTone).mul(dustDrift))
      .mul(float(1).add(breakup.mul(albedoVariation.mul(0.2))))
      .mul(fluff)
      .mul(mix(float(1), cavity, albedoVariation));

    // Glint grains on world cells of clean ground: round, stable under TAA, fade out with distance.
    const cell: TslNode = xz.div(SPARKLE.cellM);
    const cellId: TslNode = floor(cell);
    const inCell: TslNode = fract(cell).sub(0.5);
    // Sunrise glint (VT-M3-09): more, brighter grains at a low sun (shared uniform, no extra fetch).
    const sunriseG: TslNode = sunriseGlintUniform;
    const density: TslNode = float(SPARKLE.density).mul(float(1).add(sunriseG.mul(SUNRISE_GLINT_GAIN.regolithDensity)));
    const grain: TslNode = step(float(1).sub(density), hash12(cellId)).mul(
      float(1).sub(smoothstep(0.28, 0.4, length(inCell))),
    );
    const sparkleFade: TslNode = float(1).sub(smoothstep(SPARKLE.fadeNearM, SPARKLE.fadeFarM, toCamera));
    const glint: TslNode = grain.mul(sparkleFade).mul(float(1).sub(thickness)).mul(sparkleOn);
    const glintBoost: TslNode = float(1).add(
      glint.mul(float(SPARKLE.boost).mul(float(1).add(sunriseG.mul(SUNRISE_GLINT_GAIN.regolithBoost)))),
    );

    const albedo: TslNode = mix(cleanAlbedo.mul(glintBoost), grimeAlbedo, thickness).mul(graffiti.albedo).mul(edgeLip);
    const roughness: TslNode = mix(
      mix(float(ROUGHNESS_CLEAN), float(ROUGHNESS_POLISHED), polish),
      float(ROUGHNESS_GRIME),
      thickness,
    );

    const debugValues: TslNode[] = [
      remaining,
      berm,
      polish,
      relief,
      length(slope).mul(2),
      thickness,
      worldNormal.mul(0.5).add(0.5),
    ];
    const debugValue: TslNode | undefined = options.debugView ? debugValues[options.debugView - 1] : undefined;
    material.colorNode = debugValue === undefined ? vec4(albedo, 1) : vec4(vec3(debugValue), 1);
    material.roughnessNode = roughness;
    const nm = options.normalMode ?? 3;
    // `transformNormalToView` is LOCAL -> view (model normal matrix); our normal is in WORLD space: use the view matrix.
    const finalNormal: TslNode =
      nm === 1
        ? normalWorldGeometry
        : nm === 2
          ? normalize(geometric.sub(vec3(cappedMaskSlope.x, 0, cappedMaskSlope.y)))
          : worldNormal;
    material.normalNode = normalize(transformDirection(finalNormal, cameraViewMatrix));
    void abs;
  };
  build();

  return {
    material,
    uniforms: { macro, layerGain, bermGain, detailGain, albedoVariation, sparkle: sparkleOn, grazingFade },
    fetchCount,
    textureBindings: bound.size,
    setMask(mask, rect, size) {
      bound.delete(maskBase.value);
      maskBase.value = mask;
      bound.add(mask);
      rectOrigin.value.set(rect.originX, rect.originZ);
      rectSize.value.set(rect.sizeX, rect.sizeZ);
      texelUv.value.set(1 / size[0], 1 / size[1]);
      texelM.value.set(rect.sizeX / size[0], rect.sizeZ / size[1]);
    },
    dispose() {
      material.dispose();
      if (ownsDetail) detailTexture.dispose();
    },
  };
}

// ---- Calibration chips ---------------------------------------------------------------------------------------------

/** Flat, matte, neutral (or tinted) chip of a given linear albedo: the VT-M0-06 chart and the VT-M0-08 patches. */
export function createChipMaterial(albedo: number, tint: Rgb = [1, 1, 1], name = "chip"): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial();
  material.name = `mc:chip:${name}`;
  material.metalness = 0;
  material.roughnessNode = float(1);
  material.colorNode = vec3(tint[0] * albedo, tint[1] * albedo, tint[2] * albedo);
  return material;
}
