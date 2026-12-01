// Shift-graffiti readability (VT-M3-10; M3-W2-T04): freehand cleaned shapes must read from 30 m elevation. Pure shading
// helper shared by the flat worksite regolith and the CDLOD terrain dust layer; no extra texture fetch, a handful of ALU.
//
// With distance (NEAR_M -> FAR_M) it
//   - sharpens the dust edge: the thickness curve is pushed towards bistable (clean / grime) so thin ramps do not smear;
//   - lifts clean ground and darkens grime a little (an albedo multiplier, so the luma step across a stroke edge grows);
//   - widens the presence threshold by the screen-space derivative of the dust amount (`presenceHalfWidth`), so an edge
//     that falls inside one pixel is filtered, not stepped (no shimmer under TAA / camera drift).
// The dust atlas is magnified at these distances (a 64-128 px tile covers a plot, a pixel at 30 m is ~3 cm), so it needs no
// mips or anisotropy; the packed detail tile already has both. Everything fades out within NEAR_M, so close-up looks keep
// the calibrated albedo (VT-M0-06/08). Clean ground lift stays small (bloom discipline VT-M1-29).

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are built untyped, as in the materials */
type TslNode = any;

import { float, fwidth, max, mix, smoothstep } from "three/tsl";

export const GRAFFITI_READABILITY = {
  /** Master switch; false compiles the whole term out of the graphs. */
  enabled: true,
  /** Distance range (m) over which the readability aids fade in. */
  nearM: 7,
  farM: 28,
  /** Share of the bistable sharpening of the thickness at full distance (0 = none, 1 = full smoothstep). */
  sharpen: 0.65,
  /** Smoothstep window used for the sharpening. */
  sharpenLo: 0.14,
  sharpenHi: 0.86,
  /** Clean ground lift and grime darkening (fractions of albedo) at full distance. */
  cleanLift: 0.07,
  grimeDarken: 0.1,
  /** Presence-threshold half-width as a multiple of the dust amount's per-pixel change. */
  aaScale: 1.25,
  /**
   * Far away the swept edge is at least this wide (half width in dust amount): the relief that frays it up close has faded
   * by then, and a hard contour of a 40 cm atlas would show its texels. Fades in over `edgeSoftM` (m).
   */
  edgeFarHalf: 0.12,
  edgeSoftM: [9, 30],
} as const;

export interface GraffitiShading {
  /** Sharpened thickness (use for albedo mix, roughness, detail gain). */
  readonly thickness: TslNode;
  /** Albedo multiplier (1 near the camera). */
  readonly albedo: TslNode;
}

/** Floor of the edge half width at `toCamera` metres: `nearHalf` close by, `edgeFarHalf` in the distance. ALU only. */
export function distantEdgeHalf(nearHalf: number, toCamera: TslNode): TslNode {
  const g = GRAFFITI_READABILITY;
  if (!g.enabled || nearHalf >= g.edgeFarHalf) return float(nearHalf);
  return mix(float(nearHalf), float(g.edgeFarHalf), smoothstep(g.edgeSoftM[0], g.edgeSoftM[1], toCamera));
}

/** Half width of the presence smoothstep: the floor, widened by the screen-space change of `remaining`. */
export function presenceHalfWidth(remaining: TslNode, floorWidth: number | TslNode): TslNode {
  if (!GRAFFITI_READABILITY.enabled) return float(floorWidth);
  return max(fwidth(remaining).mul(GRAFFITI_READABILITY.aaScale), floorWidth);
}

/** Distance-faded readability of dust `thickness` (0 clean .. 1 grime) at `toCamera` metres. */
export function graffitiShading(thickness: TslNode, toCamera: TslNode): GraffitiShading {
  const g = GRAFFITI_READABILITY;
  if (!g.enabled) return { thickness, albedo: float(1) };
  const far: TslNode = smoothstep(g.nearM, g.farM, toCamera);
  const sharpened: TslNode = smoothstep(g.sharpenLo, g.sharpenHi, thickness);
  const t: TslNode = mix(thickness, sharpened, far.mul(g.sharpen));
  const albedo: TslNode = float(1).add(far.mul(t.oneMinus().mul(g.cleanLift).sub(t.mul(g.grimeDarken))));
  return { thickness: t, albedo };
}
