// The look-dev post chain on the render module's pipeline hooks (rendering-pipeline.md section 8, canonical presets section 14):
//
//   High / Ultra:  depth + normal + velocity prepass -> GTAO (indirect light only, `builtinAOContext`) -> main pass -> TRAA ->
//                  + star layer (own output-resolution pass, masked by the prepass depth) -> [look grade] -> bloom ->
//                  renderOutput (AgX)
//   Low / Medium:  main pass -> [look grade] -> bloom -> renderOutput (AgX) -> SMAA
//
// The grade's contrast term (a per-channel `pow`) is only in the graph when the grade asks for a contrast other than 1; the
// shipped grades do not, so the full-resolution output pass does not pay for three `pow` per pixel (`hasContrast`).
//
// Star layer (M0 look-polish r2, VT-M0-13): on a TRAA chain the stars are NOT in the scene pass. A temporal resolve
// reprojects and variance-clips its history, which cost the 2 px star Gaussians 28 % of their peak whenever the camera panned.
// The chain renders `layers.stars` (the star field's own scene, jitter cancelled in its vertex stage) after the resolve and
// adds it where the prepass depth is the far plane (sky). SMAA / FXAA chains keep the stars in the scene pass: no extra pass.
// `?stars=scene|layer` forces either path for A/B captures.
//
// Every stage can be switched per URL knob (`../look-knobs.ts`: aa, traa, gtao, bloom, grade) so its cost can be measured
// alone; without knobs the chain is exactly the preset's.
//
// Low has no bloom (`post.bloom.resolution` "off", owner 2026-11-20); elsewhere bloom is at its canonical values (threshold 4.0, knee 0.5, strength 0.06, radius 0.35): only the sun disk,
// the Earth limb, lamps and emissives exceed it. Tone mapping is the renderer's (`renderer.toneMapping`, AgX by default,
// ACES selectable): the render module's pipeline calls `renderOutput` once. The look grade is a neutral-by-default
// saturation / contrast pair (REFERENCE_TARGET: tunable toward the bright, readable reference mood).

import {
  Fn,
  If,
  builtinAOContext,
  float,
  max as tslMax,
  min as tslMin,
  uv,
  vec2,
  luminance,
  mix,
  mrt,
  normalView,
  packNormalToRGB,
  pass,
  rtt,
  sample,
  screenUV,
  step,
  uniform,
  unpackRGBToNormal,
  vec3,
  vec4,
} from "three/tsl";
import { MeshBasicNodeMaterial, UnsignedByteType, type PassNode, type Scene } from "three/webgpu";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { fxaa } from "three/addons/tsl/display/FXAANode.js";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import { smaa } from "three/addons/tsl/display/SMAANode.js";
import { traa } from "three/addons/tsl/display/TRAANode.js";
import type { QualitySettings } from "@moon-cleanup/shared";
import type { PipelineStages } from "../../render";
import { DEFAULT_LOOK_KNOBS, effectiveAa, effectiveGtao, type LookKnobs } from "../look-knobs";
import type { CameraOnlyVelocity } from "./camera-velocity";
import { createLowlightVisor, type LowlightVisor } from "./visor";

// The Lowlight Visor is a player toggle shared by whichever chain is live (a preset change rebuilds the chain). The app
// drives it through `setLowlightVisor` / `tickLowlightVisor`; default off.
let visorWanted = false;
const liveVisors = new Set<{
  visor: LowlightVisor;
  glow: { strength: { value: number } } | null;
  baseStrength: number;
}>();

/** Turns the Lowlight Visor grade on / off (0.25 s fade) on every live look chain and on chains built later. */
export function setLowlightVisor(on: boolean): void {
  visorWanted = on;
  for (const v of liveVisors) v.visor.setEnabled(on);
}

export function lowlightVisorWanted(): boolean {
  return visorWanted;
}

/** Advances the visor fade and the bloom scale of every live chain. Returns true while a fade is still running. */
export function tickLowlightVisor(dt: number): boolean {
  let fading = false;
  for (const v of liveVisors) {
    v.visor.update(dt);
    if (v.glow !== null) v.glow.strength.value = v.baseStrength * v.visor.bloomScale.value;
    const target = visorWanted ? 1 : 0;
    if (v.visor.strength.value !== target) fading = true;
  }
  return fading;
}

/** Canonical bloom values (rendering-pipeline.md section 8.1 step 5). */
export const BLOOM = { threshold: 4.0, knee: 0.5, strength: 0.06, radius: 0.35 } as const;
/**
 * Short bloom chain (Low, 1/8 resolution): a larger, blockier halo per unit of energy, so it takes a higher threshold and
 * half the strength (visual review 2026-11-19: the headlamp and backpack glow read overblown on Low).
 */
export const BLOOM_SHORT = { threshold: 6.0, strength: 0.03 } as const;
/**
 * High / Ultra sun-glare extra (M4 visuals part 3): a slightly wider, stronger halo on the half-resolution chain (uniform
 * values only, no extra passes). Low / Medium keep `BLOOM`. Set both to the `BLOOM` values to turn it off.
 */
export const BLOOM_HIGH = { strength: 0.075, radius: 0.45 } as const;

/** Grade applied in scene-linear before the tone map; the defaults are neutral. */
export interface LookGrade {
  /** 1 = unchanged. */
  saturation: number;
  /** Multiplier around mid grey (0.18) in linear light; 1 = unchanged. */
  contrast: number;
}

export const NEUTRAL_GRADE: LookGrade = { saturation: 1, contrast: 1 };

/** Reference-mood grade (M0-W3-T03b): a touch more chroma, luminance-preserving, so calibration luma is unchanged. */
export const LOOK_GRADE: LookGrade = { saturation: 1.12, contrast: 1 };

export interface LookStageHandles {
  readonly stages: PipelineStages;
  /** Names of the post nodes the chain contains, for the stats export. */
  readonly passes: readonly string[];
  /** Live grade uniforms (assign `.value`). `contrast` only acts when `hasContrast` is true. */
  readonly grade: { readonly saturation: { value: number }; readonly contrast: { value: number } };
  /** Whether the chain was built with the contrast term (`initialGrade.contrast !== 1`); if not, rebuild to change it. */
  readonly hasContrast: boolean;
  /**
   * `true` when the chain draws `layers.stars` itself after the temporal resolve: the caller must then keep the star mesh out
   * of the scene pass (`SkyRig.setStarsLayer(true)`), and put it back for a chain that reports `false`.
   */
  readonly starsLayer: boolean;
}

/** Scenes the chain renders itself, outside the scene pass. */
export interface LookLayers {
  /** The star field's layer scene (`StarField.layerScene`); `null` / absent: the stars stay in the scene pass. */
  readonly stars?: Scene | null;
}

/** Whether a chain for `settings` / `knobs` draws the stars as a post-resolve layer (needs the layer scene). */
export function starsAsLayer(
  settings: QualitySettings,
  knobs: LookKnobs,
  layers: LookLayers | null | undefined,
): boolean {
  if (layers?.stars === undefined || layers.stars === null) return false;
  if (effectiveAa(settings, knobs) !== "traa") return false;
  return knobs.starLayer ?? true;
}

interface Disposable {
  dispose(): void;
}

/**
 * RCAS sharpness in stops (0 = strongest, 2 = off) for the preset's `post.sharpen` (0..1) at a render scale. Owner
 * 2026-11-20 (soft image): at native a light sharpen restores what the spatial AA blurs; below native the upscaled frame
 * gets a stronger, FSR1-style sharpen that ramps with the upscale factor (0.75 on Low: 0.2 stops, near FSR1's default).
 * RCAS's own limiter keeps it from ringing. Pure: the stage writes the result into a uniform on every scale change.
 */
export function rcasStopsForScale(sharpen: number, scale: number): number {
  const base = 1.5 - 3 * sharpen;
  if (scale >= 0.999) return Math.min(2, Math.max(0, base + 0.4));
  return Math.min(2, Math.max(0.2, base - (1 - scale) * 1.6));
}

/**
 * RCAS (AMD FSR1 contrast-adaptive sharpen; three's SharpenNode maths without the denoise term) with the centre tap taken
 * from `centre` (the FXAA result) and the cross neighbours from the unfiltered `frame` texture. `amount` = 2^-stops
 * (a uniform, so the strength follows the render scale without a rebuild). Inline TSL: it adds taps to the pass that
 * consumes it and owns no render target.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- TSL nodes are typed per class
function fxaaRcas(frame: any, centre: any, amount: any): any {
  return Fn(() => {
    // Texel of the texture the taps read (the RGBA8 tone-map target runs at render scale on the FXAA chain).
    const texel = vec2(1, 1).div(vec2(frame.size(0)));
    const at = (x: number, y: number) => frame.sample(uv().add(texel.mul(vec2(x, y)))).rgb;
    const e = centre.rgb;
    const b = at(0, -1);
    const d = at(-1, 0);
    const f = at(1, 0);
    const h = at(0, 1);
    const mn4 = tslMin(tslMin(b, d), tslMin(f, h));
    const mx4 = tslMax(tslMax(b, d), tslMax(f, h));
    const hitMin = tslMin(mn4, e).div(tslMax(mx4.mul(4), vec3(0.0001)));
    const hitMax = vec3(1)
      .sub(tslMax(mx4, e))
      .div(tslMin(mn4.mul(4).sub(4), vec3(-0.0001)));
    const lobeRGB = tslMax(hitMin.negate(), hitMax);
    const limit = float(0.25 - 1 / 16);
    const lobe = tslMax(limit.negate(), tslMin(tslMax(lobeRGB.r, tslMax(lobeRGB.g, lobeRGB.b)), float(0))).mul(amount);
    const result = b.add(d).add(f).add(h).mul(lobe).add(e).div(lobe.mul(4).add(1));
    // Keep high-contrast silhouettes inside the sampled range after FXAA.
    return vec4(result.max(tslMin(mn4, e)).min(tslMax(mx4, e)), 1);
  })();
}

interface SmaaInternals {
  setSize(width: number, height: number): void;
  readonly _renderTargetEdges?: { texture: { type: number } };
  readonly _renderTargetWeights?: { texture: { type: number } };
  readonly _renderTargetBlend?: { texture: { type: number } };
}

/**
 * Makes an SMAA node run at the size of its input texture (three's SMAANode sizes its three targets from the drawing buffer
 * on every frame) and store its targets as RGBA8. Patches the instance only; a three upgrade that renames the private
 * targets keeps their half-float default.
 */
function renderScaleSmaa(node: unknown, input: unknown): void {
  const smaaNode = node as SmaaInternals;
  const source = input as { value?: { image?: { width?: number; height?: number } } };
  for (const target of [smaaNode._renderTargetEdges, smaaNode._renderTargetWeights, smaaNode._renderTargetBlend]) {
    if (target !== undefined) target.texture.type = UnsignedByteType;
  }
  const outputSize = smaaNode.setSize.bind(smaaNode);
  smaaNode.setSize = (width: number, height: number) => {
    const image = source.value?.image;
    const w = image?.width ?? 0;
    const h = image?.height ?? 0;
    if (w > 0 && h > 0) outputSize(w, h);
    else outputSize(width, height);
  };
}

export function createLookStages(
  settings: QualitySettings,
  velocity: CameraOnlyVelocity,
  initialGrade: LookGrade = NEUTRAL_GRADE,
  knobs: LookKnobs = DEFAULT_LOOK_KNOBS,
  layers: LookLayers | null = null,
): LookStageHandles {
  const owned: Disposable[] = [];
  const bloomMode = knobs.bloom ?? settings.post.bloom.resolution;
  const shortBloom = bloomMode !== "half" && knobs.bloom === null && settings.post.bloom.mips <= 3;
  const highGlare = !shortBloom && (settings.preset === "high" || settings.preset === "ultra");
  const visorEntry: { visor: LowlightVisor; glow: { strength: { value: number } } | null; baseStrength: number } = {
    visor: createLowlightVisor(visorWanted),
    glow: null,
    baseStrength: shortBloom ? BLOOM_SHORT.strength : highGlare ? BLOOM_HIGH.strength : BLOOM.strength,
  };
  liveVisors.add(visorEntry);
  const passes: string[] = [];
  let prepass: PassNode | null = null;
  // The FXAA chain's RGBA8 tone-map target: sized at the render scale (perf pass 2026-11-20, UHD 620 Low at 0.75: the
  // output-resolution RTT pass measured 4.5 ms GPU per frame). FXAA and RCAS read its texel size from the texture.
  let aaTarget: { setResolutionScale(scale: number): unknown } | null = null;
  // The split FXAA chain's second RGBA8 target (FXAA result at render scale; `aafinal=split`).
  let aaTarget2: { setResolutionScale(scale: number): unknown } | null = null;
  // GTAO node and its resolution relative to the render scale (`setRenderScale` keeps their product).
  let gtaoNode: { resolutionScale: number } | null = null;
  let aoBaseScale = 1;
  let currentScale = 1;
  const aa = effectiveAa(settings, knobs);
  const useTraa = aa === "traa";
  const useGtao = effectiveGtao(settings, knobs);
  const starsLayer = starsAsLayer(settings, knobs, layers);
  const hasContrast = initialGrade.contrast !== 1;
  const saturation = uniform(initialGrade.saturation);
  const contrast = uniform(initialGrade.contrast);
  // RCAS on Low / Medium (the contract's `fsr1` / sharpen rows): strength follows the render scale (`rcasStopsForScale`).
  const sharpenWanted = (settings.preset === "low" || settings.preset === "medium") && settings.post.sharpen > 0;
  const sharpAmount = uniform(2 ** -rcasStopsForScale(settings.post.sharpen, 1));

  const stages: PipelineStages = {
    hdr(color, ctx) {
      // The post addons type their inputs per value type; the chain is built once per preset, so it is typed loosely.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let beauty: any = color;
      passes.push("scene");
      if (useTraa || useGtao) {
        // Depth + normal (+ velocity for TRAA) prepass with a cheap override material (no lights, no textures): section 3.2 row 6.
        const prepassMaterial = new MeshBasicNodeMaterial();
        prepassMaterial.name = "mc:look-prepass";
        owned.push(prepassMaterial);
        const pre = pass(ctx.scene, ctx.camera);
        pre.name = "mc:look-prepass";
        pre.overrideMaterial = prepassMaterial;
        pre.transparent = false;
        pre.setMRT(
          useTraa
            ? mrt({ output: packNormalToRGB(normalView), velocity: velocity.node })
            : mrt({ output: packNormalToRGB(normalView) }),
        );
        prepass = pre;
        owned.push(pre);
        passes.push("prepass");

        const depth = pre.getTextureNode("depth");

        if (useGtao) {
          const prepassNormal = sample((uv) => unpackRGBToNormal(pre.getTextureNode().sample(uv)));
          const gtao = ao(depth, prepassNormal, ctx.camera);
          gtao.samples.value = knobs.aoSamples ?? settings.post.ao.samples;
          gtao.radius.value = settings.post.ao.radiusM;
          // GTAO sizes itself from the drawing buffer, not from the depth it reads: its scale follows the render scale
          // (`setRenderScale`), so a 0.85 frame does not pay for a 1.0 AO pass (perf pass 2026-11-24, UHD 620 High: the
          // full-resolution AO pass ran at 1920 x 1080 behind a 1728 x 972 prepass).
          aoBaseScale = (knobs.aoResolution ?? settings.post.ao.resolution) === "full" ? 1 : 0.5;
          gtao.resolutionScale = aoBaseScale * currentScale;
          gtaoNode = gtao;
          // The temporal noise rotation needs a temporal resolve to average it out.
          gtao.useTemporalFiltering = useTraa;
          owned.push(gtao);
          passes.push("gtao");
          // The AO term feeds the material's indirect light only (a hard-sunlit surface must not darken): section 8.1 step 2.
          ctx.scenePass.contextNode = builtinAOContext(gtao.getTextureNode().sample(screenUV).r);
        }

        if (useTraa) {
          const resolve = traa(ctx.scenePass, depth, pre.getTextureNode("velocity"), ctx.camera);
          resolve.useSubpixelCorrection = false;
          owned.push(resolve);
          passes.push("traa");
          beauty = resolve;

          const starScene = layers?.stars;
          if (starsLayer && starScene !== undefined && starScene !== null) {
            // Output resolution on every render scale: the layer keeps the stars crisp under dynamic resolution.
            const starPass = pass(starScene, ctx.camera);
            starPass.name = "mc:star-layer";
            owned.push(starPass);
            passes.push("stars");
            // Sky = nothing in the opaque prepass (far plane, linear depth 1); terrain and props hide the stars.
            const sky = step(0.5, pre.getLinearDepthNode());
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const starColour: any = starPass;
            beauty = vec4(resolve.rgb.add(starColour.rgb.mul(sky)), 1);
          }
        }
      }

      // Look grade in scene-linear: contrast around mid grey, then saturation about the luminance. `grade=off` drops the stage.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let base: any = beauty;
      if (knobs.grade !== "off") {
        const pivot = float(0.18);
        const contrasted = hasContrast ? beauty.rgb.div(pivot).pow(contrast).mul(pivot) : beauty.rgb;
        const graded = mix(vec3(luminance(contrasted)), contrasted, saturation);
        base = vec4(graded, 1);
        passes.push("grade");
      }

      // Lowlight Visor (default off, identity at strength 0): after the grade, before bloom.
      // Branch on the strength uniform so the default-off visor costs one compare per pixel, not its grade maths.
      const plain = base;
      const visorOut = visorEntry.visor.apply(plain);
      const visorStrength = visorEntry.visor.strength as unknown as { greaterThan(v: number): unknown };
      base = Fn(() => {
        const out = vec4(plain).toVar();
        If(visorStrength.greaterThan(0) as never, () => {
          out.assign(visorOut);
        });
        return out;
      })();
      passes.push("visor");

      if (bloomMode === "off") return base;
      const glow = bloom(
        base,
        visorEntry.baseStrength,
        highGlare ? BLOOM_HIGH.radius : BLOOM.radius,
        shortBloom ? BLOOM_SHORT.threshold : BLOOM.threshold,
      );
      glow.smoothWidth.value = BLOOM.knee;
      visorEntry.glow = glow;
      glow.strength.value = visorEntry.baseStrength * visorEntry.visor.bloomScale.value;
      // three's BloomNode always blurs 5 mips and ignores the preset's `mips`; a short chain (Low: 3 mips) instead starts
      // one level smaller (1/8 of output), which cuts the 11 bloom passes to a quarter of their pixels (perf pass
      // 2026-11-19: bloom measured 3-6 ms GPU of 24 ms on UHD 620). Only the sun disk and lamps pass the threshold.
      glow.setResolutionScale(bloomMode === "half" ? 0.5 : shortBloom ? 0.125 : 0.25);
      owned.push(glow);
      passes.push("bloom");
      return base.add(glow);
    },
    display(color) {
      if (aa !== "smaa" && aa !== "fxaa") return color;
      // The spatial AA reads the tone-mapped frame several times per pixel. It is display-referred (0..1, sRGB encoded), so
      // its intermediate is RGBA8, not three's default RGBA16F for converted nodes: half the bandwidth, same image.
      const ldr = knobs.aaInput === "half-float" ? color : rtt(color, null, null, { type: UnsignedByteType });
      if (ldr !== color) owned.push(ldr as unknown as Disposable);
      if (aa === "fxaa") {
        if (ldr !== color) aaTarget = ldr as unknown as { setResolutionScale(scale: number): unknown };
        if (sharpenWanted && ldr !== color && knobs.aaFinal === "rcas") {
          // A/B only (`aafinal=rcas`): no FXAA, RCAS on the render-scale frame in the output pass.
          passes.push("sharpen");
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an RTTNode here (texture sampling)
          return fxaaRcas(ldr, (ldr as any).sample(uv()), sharpAmount);
        }
        const fast = fxaa(ldr);
        owned.push(fast);
        passes.push("fxaa");
        // A contrast-adaptive sharpen (RCAS, one output-resolution pass) after FXAA restores edge definition (visual
        // review 2026-11-19: world much softer than the HUD); its strength follows the render scale.
        if (!sharpenWanted) return fast;
        if (ldr !== color && knobs.aaFinal === "split") {
          // Split chain (perf pass 2026-11-20, UHD 620 Low at 0.75: FXAA + RCAS in the output pass measured 3.6 ms): FXAA
          // runs once per render-scale pixel into a second RGBA8 target (FXAA already worked in render-scale texels, so the
          // image is the same), and the output pass is RCAS only (5 taps, FSR1 order: AA, upscale, sharpen).
          const smooth = rtt(fast, null, null, { type: UnsignedByteType });
          owned.push(smooth as unknown as Disposable);
          aaTarget2 = smooth as unknown as { setResolutionScale(scale: number): unknown };
          passes.push("sharpen");
          return fxaaRcas(smooth, smooth.sample(uv()), sharpAmount);
        }
        // One pass: FXAA at the centre tap, RCAS on the 4 cross neighbours of the same RGBA8 frame, all inside the final
        // output pass (no RGBA16F sharpen target, no FXAA intermediate). Perf pass 2026-11-20: the addon sharpen cost
        // about 3.5 ms GPU on UHD 620 at Low.
        const crisp = fxaaRcas(ldr, fast, sharpAmount);
        passes.push("sharpen");
        return crisp;
      }
      const spatial = smaa(ldr);
      if (ldr !== color && knobs.smaaScale === "render") {
        // SMAA at the render scale (perf pass 2026-11-24, UHD 620 Medium at 1920 x 1080: the tone-map target, edges, weights
        // and blend at output size measured about 10 ms GPU). The tone-map target follows the render scale like the FXAA
        // chain's, SMAA sizes its targets from that texture instead of the drawing buffer, and its targets are RGBA8 (the
        // reference SMAA formats: edges, weights and the display-referred blend all fit 8 bits). The output pass upscales
        // the blend result bilinearly inside RCAS (FSR1 order: AA, upscale, sharpen).
        aaTarget = ldr as unknown as { setResolutionScale(scale: number): unknown };
        renderScaleSmaa(spatial, ldr);
      }
      owned.push(spatial);
      passes.push("smaa");
      if (!sharpenWanted) return spatial;
      // RCAS on the SMAA result, inside the final output pass (5 taps of SMAA's blend target, no new render target).
      const blended = spatial.getTextureNode();
      passes.push("sharpen");
      return fxaaRcas(blended, blended, sharpAmount);
    },
    setRenderScale(scale) {
      currentScale = scale;
      if (gtaoNode !== null) gtaoNode.resolutionScale = aoBaseScale * scale;
      prepass?.setResolutionScale(scale);
      aaTarget?.setResolutionScale(scale);
      aaTarget2?.setResolutionScale(scale);
      sharpAmount.value = 2 ** -rcasStopsForScale(settings.post.sharpen, scale);
    },
    dispose() {
      for (const item of owned.splice(0)) {
        try {
          item.dispose();
        } catch {
          // A node whose targets were never created (the device was lost before the first frame) has nothing to free.
        }
      }
      prepass = null;
      gtaoNode = null;
      aaTarget = null;
      aaTarget2 = null;
      liveVisors.delete(visorEntry);
      passes.length = 0;
    },
  };
  return { stages, passes, grade: { saturation, contrast }, hasContrast, starsLayer };
}
