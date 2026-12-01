// Numbers of the regolith / dust material (art-direction.md sections 2.3, 3.2, 3.3; world-and-dust-simulation.md 7.7).
// Pure data, no three. REFERENCE MODE (docs/design/REFERENCE_TARGET.md): bright, smooth clean ground against dusty
// ground is the goal; these are the calibrated starting values, tunable only together with the S02 chart.

/** Linear albedo of dusty ground and clean ground (art-direction 3.2 / D-02: about 4x). Single source for the game. */
/** 0.085 in the spec; 0.0785 here compensates the dielectric specular lift (+4 codes on dark chips, measured M0-W3-T03b) so grime lands on its 119 target and the clean/grime ratio stays >= 1.5. */
// Visual review 2026-11-19 (VT A1): swept lanes read only slightly lighter in the game (auto exposure lifts a mostly
// dusty frame), so grime is darker and clean ground brighter than the M0 calibration (0.0785 / 0.34, ratio 4.3x -> 5.7x).
// Round 3 (2026-11-19, fully-cleaned patch review): dust darker still and clean a touch brighter, so the patch keeps a
// >= 2x luma ratio at a low sun too (0.07 / 0.40 -> 0.058 / 0.42, ratio 7.2x in albedo).
// M4 fidelity (2026-11-20, measured on the fully-cleaned disc capture): the game showed 1.6x noon / 1.46x low sun in
// display luma (AgX compresses a 7x albedo ratio to ~2.3 stops); 0.036 / 0.50 (13.9x) lands >= 2x at noon, and the
// terrain's low-sun dust shadowing (LOW_SUN_DUST) carries it at a low sun. Exposure is scripted, so darker dust does not
// lift the clean ground.
// 2026-11-23 (visible dust): the palest dust drift measured 1.83x at noon and 1.73x at 12.5 degrees; 0.030 with the drift
// mean (DUST_DRIFT) keeps every drift at 2x / 1.8x or better.
export const ALBEDO_GRIME = 0.03;
export const ALBEDO_CLEAN = 0.5;

/**
 * Low-sun dust micro-shadowing (Hapke-style roughness shadowing): rough fluffy dust darkens faster than Lambert as the
 * sun drops, smooth swept ground does not. Grime albedo x mix(darken, 1, smoothstep(fromSin, toSin, N.L)).
 */
export const LOW_SUN_DUST = { darken: 0.46, fromSin: 0.12, toSin: 0.45 } as const;

/** Calibration chart patches (VT-M0-06): linear albedo and expected display luma at the noon key, AgX on, +-8. */
export const CHART_PATCHES = [
  { albedo: 0.1, expectedLuma: 126 },
  { albedo: 0.33, expectedLuma: 181 },
  { albedo: 0.8, expectedLuma: 213 },
] as const;
export const CHART_TOLERANCE_LUMA = 8;

/** Rec.709 luma weights (linear), used to normalise colour tints so a tint never changes the calibrated albedo. */
const LUMA_R = 0.2126;
const LUMA_G = 0.7152;
const LUMA_B = 0.0722;

export type Rgb = readonly [number, number, number];

/** Scales `rgb` so its Rec.709 luma is exactly 1: a tint that moves hue and not brightness. */
export function lumaNormalised(rgb: Rgb): Rgb {
  const l = rgb[0] * LUMA_R + rgb[1] * LUMA_G + rgb[2] * LUMA_B;
  return [rgb[0] / l, rgb[1] / l, rgb[2] / l];
}

/** Mauve regolith and cool ivory swept lanes, normalised to preserve cleaning contrast. */
export const GRIME_TINT: Rgb = lumaNormalised([1.12, 0.95, 1.16]);
export const CLEAN_TINT: Rgb = lumaNormalised([0.83, 1.06, 1.2]);

/** Roughness: dust 0.97; clean 0.82 after one pass down to 0.62 fully polished (art-direction 3.2). */
export const ROUGHNESS_GRIME = 0.97;
export const ROUGHNESS_CLEAN = 0.82;
export const ROUGHNESS_POLISHED = 0.62;

/** Visual dust layer depth (D-03): 2 cm for hand tools. */
export const DUST_LAYER_DEPTH_M = 0.02;
/** Mask byte 255 of the berm channel (G) stands for this berm height (D-03: hand tools 1.5-3 cm, vehicles 4-8 cm). */
export const BERM_HEIGHT_MAX_M = 0.08;

/** Presence threshold of partial removal: tau = TAU_BASE + TAU_RELIEF * h_eff (art-direction 3.3 / WDS 7.7). */
export const TAU_BASE = 0.04;
export const TAU_RELIEF = 0.08;
/** Thickness of a thin layer: t = m * (THIN_BASE + THIN_SLOPE * R). */
export const THIN_BASE = 0.35;
export const THIN_SLOPE = 0.65;

/** Detail texture: two scales of one packed tile (pebbles and clods); tile edge in world metres. */
export const DETAIL_TILE_M = { fine: 1.2, coarse: 4.3 } as const;
/** Detail relief amplitude in metres at each scale (D-04 exaggeration; pebbles < 5 cm, clods 5-30 cm). */
export const DETAIL_AMPLITUDE_M = { fine: 0.008, coarse: 0.022 } as const;
/** Distance (m) over which each detail scale fades to flat (both are cheap, so these are the Medium values). */
export const DETAIL_FADE_M = { fine: [10, 26], coarse: [20, 70] } as const;
/** Detail normal gain per state. */
// Round 3: swept ground is SMOOTH (REFERENCE_TARGET "bright smooth clean paths"); its full relief carried the detail
// grain through as streaks at a low sun. Dust keeps the clumpy relief.
export const DETAIL_GAIN = { grime: 0.75, clean: 0.4 } as const;

/** Glint grains on clean ground: at most 4x the diffuse, never past 0.6 of the bloom threshold (art-direction 3.2). */
export const SPARKLE = { cellM: 0.01, fadeNearM: 5, fadeFarM: 11, density: 0.006, boost: 3 } as const;

/**
 * Grazing-sun detail fade (M0 look-polish r2). The detail relief has slopes of 10 to 25 degrees; under a sun lower than
 * that every bump facing away has N.L <= 0 and goes black with a hard edge (the "black patches" of the stand-in ground at
 * 4 and 1 degrees). The detail slopes are scaled by clamp(N_geometry . L / GRAZING_DETAIL_SIN, GRAZING_DETAIL_MIN, 1): full
 * relief from 20 degrees of local sun elevation up (so noon calibration is untouched), proportionally flatter below, which
 * keeps the RELATIVE shading contrast of the relief constant instead of letting it clip to black.
 */
export const GRAZING_DETAIL_SIN = 0.342;
export const GRAZING_DETAIL_MIN = 0.08;

/**
 * Optional large-scale variation (look scenes; off on calibration scenes): tone +-MACRO_TONE at two scales and a hue drift
 * between a warm and a cool variant of each state at constant luminance (the T03b stand-in look: warm sand <-> lavender-grey
 * clean ground, umber <-> slate dust).
 */
export const MACRO_CELL_M = { large: 43, medium: 9.5 } as const;
export const MACRO_TONE = { large: 0.1, medium: 0.07 } as const;
/**
 * Dust drifts (2026-11-23): extra tone variation of unswept dust at the macro scales, and the close-up fluff (albedo breakup)
 * on the game's dust ground.
 */
export const DUST_DRIFT = {
  large: 0.16,
  medium: 0.15,
  /** Mean of the drift tone: under 1, so the palest drift still keeps its contrast to swept ground. */
  mean: 0.88,
  fluff: 0.6,
  fluffFadeM: [12, 45],
} as const;
export const CLEAN_TINT_WARM: Rgb = lumaNormalised([0.364, 0.338, 0.303]);
export const CLEAN_TINT_COOL: Rgb = lumaNormalised([0.312, 0.338, 0.376]);
// Drifts range from muted rose to blue-violet at a common luminance.
export const GRIME_TINT_WARM: Rgb = lumaNormalised([0.112, 0.083, 0.096]);
export const GRIME_TINT_COOL: Rgb = lumaNormalised([0.086, 0.085, 0.124]);
