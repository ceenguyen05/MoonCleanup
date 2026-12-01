// Sunrise glint (VT-M3-09, visual-target 4.4): one shared 0..1 uniform fed each frame from `SkyRig.sunriseGlint01`.
// Hardware glints (custodian / tool metal), regolith glint grains and flying dust grains read it to ramp their specular
// sparkle in at a low sun and ease it out as the day warms up. No pass, no texture fetch: a single float uniform that
// every material shares (one value per frame, the same on WebGPU and WebGL2). At 0 every consumer is unchanged.

import { uniform } from "three/tsl";

/** Per-consumer gains at full envelope (all additive over the base look; 0 turns a consumer off). */
export const SUNRISE_GLINT_GAIN = {
  /** Regolith glint-grain boost: `SPARKLE.boost * (1 + this)`. */
  regolithBoost: 0.1,
  /** Regolith glint-grain density: `SPARKLE.density * (1 + this)`. */
  regolithDensity: 1,
  /** Flying grain flash peak: `2 + this`, and a lift of the glint grains' base brightness. */
  grainFlash: 1.5,
  grainLift: 0.25,
  /** Metal slots: share of roughness removed (sharper, brighter highlight) and the specular colour lift. */
  metalRoughnessDrop: 0.35,
  metalColourLift: 0.25,
} as const;

/** The shared envelope uniform (0..1). */
export const sunriseGlintUniform = uniform(0);

/** Feeds the envelope (call once per frame after `SkyRig.update`). Clamped to 0..1; non-finite becomes 0. */
export function setSunriseGlint(value: number): void {
  sunriseGlintUniform.value = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
