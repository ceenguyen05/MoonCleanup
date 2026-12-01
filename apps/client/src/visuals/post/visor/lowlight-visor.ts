// Lowlight Visor grade (M2-W2-T03; rendering-pipeline 8.3, VT-M2-16): a TSL post node in scene-linear, inserted in the
// `hdr` stage after the look grade and before bloom. Unwired: the render chain owner inserts `apply()` and drives
// `setEnabled()` from the N cycle (lamp / visor / off).
//
//   Exposure +3 EV (x8) on the dark range, shadow lift 30 %, green-amber split tone (green shadows, amber highlights),
//   a highlight soft cap so lamp pools and the sun-lit ground never wash out the DOM HUD behind them, faint 3 px scanlines
//   and a vignette. Bloom on lamps -50 %: multiply the bloom strength by `bloomScale.value` (follows the fade).
//
// HUD readability (art-direction 2.3, VT-M2-16): the HUD is DOM over the canvas. The soft cap keeps the graded scene
// luminance under ~HUD_CAP (scene-linear, before AgX), so white HUD text keeps a contrast ratio >= 1.5 against the
// brightest visor pixels, while the x8 gain plus the lift pull night grime/clean apart (target: clean - grime >= 40 luma).
//
// Toggle: `setEnabled(on)` starts a 0.25 s fade; `update(dt)` advances it. At strength 0 the node is an identity, but it
// still costs a few ALU per pixel: build the chain without it until the player owns the visor.
//
// NOT visually verified: authored without a GPU; all numbers are labelled tuning.

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

import {
  float,
  length,
  luminance,
  max,
  mix,
  screenCoordinate,
  screenUV,
  sin,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from "three/tsl";

/** Tuning (rendering-pipeline 8.3 values where given). */
export const LOWLIGHT_VISOR = {
  /** +3 EV. */
  exposureGain: 8,
  /** Shadow lift: share of the gap to the lift floor added in the darks. */
  shadowLift: 0.3,
  /** Scene-linear luminance the lift raises the darks toward. */
  liftFloor: 0.06,
  /** Soft cap knee and ceiling on graded luminance (scene-linear). */
  capKnee: 0.6,
  hudCap: 1.6,
  /** Split tone: linear tints for shadows (green) and highlights (amber), blended by luminance. */
  shadowTint: [0.62, 1.0, 0.55] as const,
  highlightTint: [1.0, 0.84, 0.5] as const,
  /** Desaturation before the tint (night-vision look, keeps the tint from fighting the scene colours). */
  saturation: 0.35,
  /** Scanline depth (0..1) and period (px). */
  scanline: 0.05,
  scanlinePeriodPx: 3,
  /** Vignette darkening at the corners (0..1). */
  vignette: 0.35,
  /** Bloom strength multiplier at full strength (lamps -50 %). */
  bloomScale: 0.5,
  /** Fade time on toggle (s). */
  fadeS: 0.25,
} as const;

export interface LowlightVisor {
  /** Wraps a scene-linear colour node (vec4 or vec3 with `.rgb`); returns the graded vec4. */
  apply(color: TslNode): TslNode;
  /** Starts the fade toward on / off. */
  setEnabled(on: boolean): void;
  readonly enabled: boolean;
  /** Advances the fade (per frame, cheap; no allocation). */
  update(dt: number): void;
  /** Live strength uniform 0..1 (assign directly for captures: skips the fade). */
  readonly strength: { value: number };
  /** Bloom strength multiplier for the chain owner: 1 when off, LOWLIGHT_VISOR.bloomScale when fully on. */
  readonly bloomScale: { value: number };
}

export function createLowlightVisor(initiallyOn = false): LowlightVisor {
  const v = LOWLIGHT_VISOR;
  const strength = uniform(initiallyOn ? 1 : 0);
  const bloomScale = uniform(initiallyOn ? v.bloomScale : 1);
  let on = initiallyOn;

  const apply = (color: TslNode): TslNode => {
    const src: TslNode = color.rgb;
    const s: TslNode = strength;
    // Exposure + shadow lift (lift fades out above the floor so mid-tones are untouched by it).
    const exposed: TslNode = src.mul(float(1).add(s.mul(v.exposureGain - 1)));
    const l0: TslNode = luminance(exposed);
    const liftAmt: TslNode = float(1)
      .sub(smoothstep(0, v.liftFloor * 4, l0))
      .mul(v.shadowLift * v.liftFloor);
    const lifted: TslNode = exposed.add(vec3(liftAmt));
    // Soft cap on luminance: above the knee, compress toward HUD_CAP (Reinhard on the excess), hue kept.
    const l1: TslNode = max(luminance(lifted), 1e-5);
    const excess: TslNode = max(l1.sub(v.capKnee), 0);
    const range = v.hudCap - v.capKnee;
    const capped: TslNode = float(v.capKnee).add(excess.div(excess.div(range).add(1)));
    const lCap: TslNode = mix(l1, capped, step01(l1, v.capKnee));
    const rgbCap: TslNode = lifted.mul(lCap.div(l1));
    // Night-vision split tone: desaturate, then tint green in the darks and amber in the highlights.
    const lum: TslNode = luminance(rgbCap);
    const mono: TslNode = mix(vec3(lum), rgbCap, float(v.saturation));
    const tone: TslNode = smoothstep(0.02, v.hudCap * 0.6, lum);
    const tint: TslNode = mix(vec3(...v.shadowTint), vec3(...v.highlightTint), tone);
    let graded: TslNode = mono.mul(tint);
    // Faint scanlines and vignette (screen space; the HUD is DOM, untouched).
    const scan: TslNode = float(1 - v.scanline * 0.5).add(
      sin(screenCoordinate.y.mul((2 * Math.PI) / v.scanlinePeriodPx)).mul(v.scanline * 0.5),
    );
    const d: TslNode = length(screenUV.sub(0.5)).mul(Math.SQRT2);
    const vig: TslNode = float(1).sub(smoothstep(0.45, 1.0, d).mul(v.vignette));
    graded = graded.mul(scan).mul(vig);
    const w: TslNode = s.clamp(0, 1);
    return vec4(graded.sub(src).mul(w).add(src), 1);
  };

  return {
    apply,
    setEnabled(next: boolean) {
      on = next;
    },
    get enabled() {
      return on;
    },
    update(dt: number) {
      const target = on ? 1 : 0;
      const cur = strength.value;
      if (cur === target) return;
      const stepAmt = dt / v.fadeS;
      const nextValue = target > cur ? Math.min(target, cur + stepAmt) : Math.max(target, cur - stepAmt);
      strength.value = nextValue;
      bloomScale.value = 1 + (v.bloomScale - 1) * nextValue;
    },
    strength,
    bloomScale,
  };
}

/** 0 below `edge`, 1 above (soft over 1 % of the edge, avoids a hard seam). */
function step01(x: TslNode, edge: number): TslNode {
  return smoothstep(edge * 0.99, edge * 1.01, x);
}
