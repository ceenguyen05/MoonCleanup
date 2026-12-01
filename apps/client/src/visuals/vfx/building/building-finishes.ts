// Build-piece finish materials (M2-W8). The building kits carry no UVs and a single vertex-colour material whose COLOR_0 is
// the linear palette albedo times baked vertex AO (see `assets/models/building/building_lib.py`). A finish therefore:
//   1. classifies every fragment back into one of the five palette channels from its colour alone (soft weights, so chamfer
//      blends do not stair-step): body (ivory skin / walking surface), frame (graphite), hardware (steel), glow (teal edge
//      strips) and hazard (yellow);
//   2. recovers the baked AO (`max(rgb) / palette max`) and re-applies it to whatever the finish paints;
//   3. paints the body channel with the finish (tint + pattern from planar / triplanar mapping of the geometry position,
//      streaks, speckle, mottle, diamond tread) and tunes frame / hardware / glow from the finish table.
// The pattern coordinates come from `attribute("position")` (the baked, pre-instance geometry position), so patterns are
// stable per piece and ignore the instance transform. WebGPU and WebGL2 alike: no textures, no compute.

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

import {
  abs,
  attribute,
  dot,
  float,
  floor,
  fract,
  fwidth,
  max,
  min,
  mix,
  pow,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from "three/tsl";
import { Color, DoubleSide, MeshStandardNodeMaterial } from "three/webgpu";

/** Shared uniforms of every building material (one set per `BuildingViews`; materials hold the nodes, not copies). */
export interface BuildingUniforms {
  /** Seconds (cloth wave, screen scan, ghost scanlines). */
  readonly time: { value: number };
  /** Multiplier of every emissive teal strip (raise at night). 1 = day. */
  readonly glow: { value: number };
  /** Shine Index fraction 0..1 drawn on the Shine display panels. */
  readonly shine: { value: number };
  /** Banner cloth wave amplitude scale (0 under reduced motion). */
  readonly wave: { value: number };
  /** Lit lamp lens emission. */
  readonly lens: { value: number };
}

export function createBuildingUniforms(): BuildingUniforms {
  return {
    time: uniform(0),
    glow: uniform(1),
    shine: uniform(0),
    wave: uniform(1),
    lens: uniform(2.2),
  } as unknown as BuildingUniforms;
}

/** Extra body-channel pattern: `mesh` punches an open grating, `chevron` paints hazard bands. */
export type FinishPattern = "none" | "mesh" | "chevron";

/** One surface finish (art-direction §7.3: `finish.brushed|tread|mesh|glow|chevron`). Colours are sRGB hex. */
export interface FinishSpec {
  readonly id: string;
  readonly pattern: FinishPattern;
  /** Body (walking surface / panel skin) colour. */
  readonly surface: number;
  /** Second colour of the mottle (Patina) and the speckle highlight. */
  readonly accent: number;
  readonly roughness: number;
  readonly metalness: number;
  /** Brushed streak strength 0..1 (also fakes anisotropy by modulating roughness). */
  readonly streak: number;
  /** Speckle / aggregate strength 0..1. */
  readonly speckle: number;
  /** Large-scale mottle strength 0..1 (accent colour patches). */
  readonly mottle: number;
  /** Diamond tread strength on up-facing body surfaces 0..1. */
  readonly tread: number;
  /** Frame (graphite) is pulled toward this colour by `frameMix`. */
  readonly frameTint: number;
  readonly frameMix: number;
  readonly hardwareRoughness: number;
  /** Hardware (steel) becomes this metallic. */
  readonly hardwareMetalness: number;
  /** Hardware brightness multiplier (Chrome blooms brighter). */
  readonly hardwareGain: number;
  /** Teal edge-strip emissive strength (cd-ish, scaled by the shared `glow` uniform). */
  readonly glowStrength: number;
}

const srgb = (hex: number): Color => new Color().setHex(hex, "srgb");

const def = (s: Omit<FinishSpec, "pattern"> & { readonly pattern?: FinishPattern }): FinishSpec => ({
  pattern: "none",
  ...s,
});

/** The art-direction §7.3 finish set: Brushed, Tread, Mesh, Glow, Chevron. */
export const FINISH_SPECS: readonly FinishSpec[] = [
  // Brushed aluminium, anisotropic streaks.
  def({
    id: "finish.brushed",
    surface: 0xc4c8cc,
    accent: 0xe6e9ec,
    roughness: 0.4,
    metalness: 0.8,
    streak: 0.75,
    speckle: 0.05,
    mottle: 0,
    tread: 0,
    frameTint: 0x2b2f34,
    frameMix: 0,
    hardwareRoughness: 0.28,
    hardwareMetalness: 1,
    hardwareGain: 1,
    glowStrength: 1.4,
  }),
  // Diamond tread plate, graphite steel.
  def({
    id: "finish.tread",
    surface: 0x4d535a,
    accent: 0x6a7076,
    roughness: 0.46,
    metalness: 0.85,
    streak: 0.12,
    speckle: 0.12,
    mottle: 0,
    tread: 1,
    frameTint: 0x1c1f23,
    frameMix: 0.6,
    hardwareRoughness: 0.3,
    hardwareMetalness: 1,
    hardwareGain: 1,
    glowStrength: 1.4,
  }),
  // Open grating: the body channel is punched (alpha-tested, two-sided, alpha-to-coverage); frame and hardware stay solid.
  def({
    id: "finish.mesh",
    pattern: "mesh",
    surface: 0x7c838a,
    accent: 0x9aa1a8,
    roughness: 0.5,
    metalness: 0.9,
    streak: 0.15,
    speckle: 0.05,
    mottle: 0,
    tread: 0,
    frameTint: 0x2b2f34,
    frameMix: 0.2,
    hardwareRoughness: 0.3,
    hardwareMetalness: 1,
    hardwareGain: 1,
    glowStrength: 1.4,
  }),
  // Ivory panel with emissive teal edge strips (strips driven hard, plus a faint teal bleed on the ivory).
  def({
    id: "finish.glow",
    surface: 0xeee8d8,
    accent: 0xfbf6ea,
    roughness: 0.3,
    metalness: 0,
    streak: 0,
    speckle: 0,
    mottle: 0,
    tread: 0,
    frameTint: 0x2b2f34,
    frameMix: 0,
    hardwareRoughness: 0.3,
    hardwareMetalness: 1,
    hardwareGain: 1,
    glowStrength: 3.4,
  }),
  // Ivory with yellow / graphite chevron hazard bands.
  def({
    id: "finish.chevron",
    pattern: "chevron",
    surface: 0xe4dccb,
    accent: 0xf6efe0,
    roughness: 0.42,
    metalness: 0.1,
    streak: 0,
    speckle: 0.05,
    mottle: 0,
    tread: 0,
    frameTint: 0x2b2f34,
    frameMix: 0,
    hardwareRoughness: 0.3,
    hardwareMetalness: 1,
    hardwareGain: 1,
    glowStrength: 1.4,
  }),
];

export const DEFAULT_FINISH_ID = "finish.brushed";

const SPEC_BY_ID: ReadonlyMap<string, FinishSpec> = new Map(FINISH_SPECS.map((s) => [s.id, s]));

/** Accepts `finish.brushed` or bare `brushed` ; unknown ids fall back to the default finish. */
export function normaliseFinishId(id: string | null | undefined): string {
  if (id === null || id === undefined || id === "") return DEFAULT_FINISH_ID;
  const full = id.startsWith("finish.") ? id : `finish.${id}`;
  return SPEC_BY_ID.has(full) ? full : DEFAULT_FINISH_ID;
}

export function finishSpecOf(id: string | null | undefined): FinishSpec {
  return SPEC_BY_ID.get(normaliseFinishId(id)) ?? (FINISH_SPECS[0] as FinishSpec);
}

// ---- palette classification (linear values baked by `vehicle_lib.HEX`; max channel of each, AO = 1) ----
const PALETTE_MAX = { body: 0.775, frame: 0.0343, hardware: 0.624, glow: 0.262, hazard: 0.888 } as const;
const HAZARD_YELLOW = srgb(0xf2b705);
const GLOW_TEAL = srgb(0x35e0d2);
const GLOW_BODY_TEAL = srgb(0x1c8c84);

const hash21 = (p: TslNode): TslNode => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));

interface PaletteWeights {
  readonly body: TslNode;
  readonly frame: TslNode;
  readonly hardware: TslNode;
  readonly glow: TslNode;
  readonly hazard: TslNode;
  /** Baked vertex AO recovered from the colour (about 0.55..1). */
  readonly ao: TslNode;
}

/** Soft channel weights (sum 1) of one fragment's palette colour. */
function classify(color: TslNode): PaletteWeights {
  const mx = max(color.r, max(color.g, color.b));
  const safe = max(mx, 1e-4);
  const rr = color.r.div(safe);
  const bb = color.b.div(safe);
  const glow = float(1).sub(smoothstep(0.2, 0.5, rr));
  const hazard = smoothstep(0.62, 0.9, rr)
    .mul(float(1).sub(smoothstep(0.1, 0.38, bb)))
    .mul(float(1).sub(glow));
  const frame = float(1)
    .sub(smoothstep(0.045, 0.095, mx))
    .mul(float(1).sub(glow))
    .mul(float(1).sub(hazard));
  const hardware = smoothstep(0.86, 0.97, bb)
    .mul(float(1).sub(frame))
    .mul(float(1).sub(glow))
    .mul(float(1).sub(hazard));
  const body = max(float(0), float(1).sub(glow).sub(hazard).sub(frame).sub(hardware));
  const paletteMax = body
    .mul(PALETTE_MAX.body)
    .add(frame.mul(PALETTE_MAX.frame))
    .add(hardware.mul(PALETTE_MAX.hardware))
    .add(glow.mul(PALETTE_MAX.glow))
    .add(hazard.mul(PALETTE_MAX.hazard));
  const ao = min(float(1.1), max(float(0.4), mx.div(max(paletteMax, 1e-4))));
  return { body, frame, hardware, glow, hazard, ao };
}

/** Builds one finish material (`worn` = scuffed / grimy variant used under 50 % integrity). */
export function createFinishMaterial(
  spec: FinishSpec,
  uniforms: BuildingUniforms,
  worn: boolean,
): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial();
  material.name = `${spec.id}${worn ? ".worn" : ""}`;
  material.side = DoubleSide;

  const vcol: TslNode = attribute("color", "vec3");
  const pos: TslNode = attribute("position", "vec3");
  const nrm: TslNode = attribute("normal", "vec3");
  const w = classify(vcol);

  // Triplanar blend weights from the geometry normal (sharpened), pattern coordinates from the geometry position.
  const an: TslNode = abs(nrm);
  const sharp: TslNode = vec3(pow(an.x, float(4)), pow(an.y, float(4)), pow(an.z, float(4)));
  const tri: TslNode = sharp.div(max(sharp.x.add(sharp.y).add(sharp.z), 1e-4));

  // Brushed streaks run along the long axis of each plane: lines indexed across, slow variation along.
  // Once a pixel covers multiple grooves or pits, use their mean reflectance.
  const footprint = vec3(fwidth(pos.x), fwidth(pos.y), fwidth(pos.z));
  const grainWidth = max(footprint.x, max(footprint.y, footprint.z));
  const resolvedGrain = (frequency: number) => float(1).sub(smoothstep(0.35, 1, grainWidth.mul(frequency)));
  const lineTop = floor(pos.z.mul(190));
  const lineX = floor(pos.y.mul(190));
  const lineZ = floor(pos.y.mul(190));
  const streakTop = hash21(vec2(lineTop, 0.37))
    .mul(0.8)
    .add(hash21(vec2(lineTop, floor(pos.x.mul(7)))).mul(0.2));
  const streakX = hash21(vec2(lineX, 1.91))
    .mul(0.8)
    .add(hash21(vec2(lineX, floor(pos.z.mul(7)))).mul(0.2));
  const streakZ = hash21(vec2(lineZ, 2.63))
    .mul(0.8)
    .add(hash21(vec2(lineZ, floor(pos.x.mul(7)))).mul(0.2));
  const streak = mix(0.5, tri.y.mul(streakTop).add(tri.x.mul(streakX)).add(tri.z.mul(streakZ)), resolvedGrain(190));

  // Speckle: 3D cells (aggregate / casting pits); mottle: slow warped sines (patina patches).
  const cell: TslNode = floor(pos.mul(52));
  const speck = mix(
    0.5,
    hash21(vec2(cell.x.add(cell.y.mul(57)), cell.z.mul(131).add(cell.x.mul(0.37)))),
    resolvedGrain(52),
  );
  const m1 = sin(pos.x.mul(3.1).add(sin(pos.z.mul(2.3)).mul(2))).mul(
    sin(pos.z.mul(2.7).add(sin(pos.y.mul(3.3)).mul(1.7))),
  );
  const mottle = smoothstep(0.1, 0.75, m1.mul(0.5).add(0.5).add(speck.sub(0.5).mul(0.25)));

  // Diamond tread on up-facing surfaces: checker of a 45 degree rotated lattice.
  const du = pos.x.add(pos.z).mul(15);
  const dv = pos.x.sub(pos.z).mul(15);
  const diamond = smoothstep(-0.25, 0.25, sin(du).mul(sin(dv)));
  const upFacing = smoothstep(0.7, 0.92, nrm.y);

  const surface = srgb(spec.surface);
  const accent = srgb(spec.accent);
  let bodyColor: TslNode = vec3(surface.r, surface.g, surface.b);
  if (spec.mottle > 0) {
    bodyColor = mix(bodyColor, vec3(accent.r, accent.g, accent.b), mottle.mul(spec.mottle));
  }
  if (spec.speckle > 0) {
    const lift = speck.sub(0.5).mul(0.55 * spec.speckle);
    bodyColor = bodyColor.mul(float(1).add(lift));
  }
  if (spec.streak > 0) {
    bodyColor = bodyColor.mul(float(1).add(streak.sub(0.5).mul(0.34 * spec.streak)));
  }
  if (spec.tread > 0) {
    bodyColor = bodyColor.mul(
      float(1).add(
        diamond
          .sub(0.5)
          .mul(0.3 * spec.tread)
          .mul(upFacing),
      ),
    );
  }
  if (spec.pattern === "chevron") {
    // V-shaped bands: `a` runs along the band direction, `b` across it (triangle wave folds the V). Per-plane coordinates,
    // blended by the triplanar weights. Yellow and graphite bands separated by ivory (the base body colour).
    const fold = (b: TslNode): TslNode => abs(fract(b.mul(0.5)).sub(0.5)).mul(2);
    const bandTop = fract(pos.z.mul(2.2).add(fold(pos.x).mul(1.1)));
    const bandX = fract(pos.y.mul(2.2).add(fold(pos.z).mul(1.1)));
    const bandZ = fract(pos.y.mul(2.2).add(fold(pos.x).mul(1.1)));
    const band = tri.y.mul(bandTop).add(tri.x.mul(bandX)).add(tri.z.mul(bandZ));
    const yellowMask = smoothstep(0.02, 0.06, band).mul(float(1).sub(smoothstep(0.3, 0.34, band)));
    const graphiteMask = smoothstep(0.5, 0.54, band).mul(float(1).sub(smoothstep(0.8, 0.84, band)));
    const yellow = srgb(0xf2b705);
    const graphite = srgb(0x2b2f34);
    bodyColor = mix(bodyColor, vec3(yellow.r, yellow.g, yellow.b), yellowMask);
    bodyColor = mix(bodyColor, vec3(graphite.r, graphite.g, graphite.b), graphiteMask);
  }
  if (worn) {
    const grime = smoothstep(0.25, 0.85, speck.mul(0.5).add(mottle.mul(0.5)));
    const umber = vec3(0.045, 0.03, 0.022);
    const wear = float(0.2).add(grime.mul(0.35));
    bodyColor = mix(bodyColor.mul(0.82), umber, wear);
  }

  const frameTint = srgb(spec.frameTint);
  const frameColor = mix(vec3(0.0242, 0.0284, 0.0343), vec3(frameTint.r, frameTint.g, frameTint.b), spec.frameMix);
  const hardwareColor = vec3(0.57, 0.6, 0.62).mul(spec.hardwareGain);
  const hazardColor = vec3(HAZARD_YELLOW.r, HAZARD_YELLOW.g, HAZARD_YELLOW.b);
  const glowDiffuse = vec3(GLOW_BODY_TEAL.r, GLOW_BODY_TEAL.g, GLOW_BODY_TEAL.b);

  const albedo = bodyColor
    .mul(w.body)
    .add(frameColor.mul(w.frame))
    .add(hardwareColor.mul(w.hardware))
    .add(hazardColor.mul(w.hazard))
    .add(glowDiffuse.mul(w.glow));
  // The recovered baked AO darkens only the diffuse paint; emission below is unaffected.
  material.colorNode = albedo.mul(w.ao);

  const bodyRough = float(spec.roughness)
    .add(streak.sub(0.5).mul(0.35 * spec.streak))
    .add(speck.sub(0.5).mul(0.15 * spec.speckle))
    .add(upFacing.mul(0.12 * spec.tread).mul(diamond))
    .add(worn ? 0.22 : 0);
  material.roughnessNode = bodyRough
    .mul(w.body)
    .add(float(0.52).mul(w.frame))
    .add(float(spec.hardwareRoughness).mul(w.hardware))
    .add(float(0.45).mul(w.hazard))
    .add(float(0.35).mul(w.glow));
  material.metalnessNode = float(worn ? spec.metalness * 0.7 : spec.metalness)
    .mul(w.body)
    .add(float(0.55).mul(w.frame))
    .add(float(spec.hardwareMetalness).mul(w.hardware))
    .add(float(0.1).mul(w.hazard));

  if (spec.pattern === "mesh") {
    // Open grating on the body channel: square holes between 0.03 m bars on a 0.16 m pitch, in each dominant plane.
    // Alpha-tested and two-sided; alpha-to-coverage keeps the hole edges AA-safe where MSAA exists (ignored otherwise).
    const hole = (a: TslNode, b: TslNode): TslNode => {
      const ca = abs(fract(a.mul(6.25)).sub(0.5));
      const cb = abs(fract(b.mul(6.25)).sub(0.5));
      return float(1)
        .sub(smoothstep(0.28, 0.32, ca))
        .mul(float(1).sub(smoothstep(0.28, 0.32, cb)));
    };
    const holes = tri.y
      .mul(hole(pos.x, pos.z))
      .add(tri.x.mul(hole(pos.z, pos.y)))
      .add(tri.z.mul(hole(pos.x, pos.y)));
    material.opacityNode = float(1).sub(w.body.mul(holes));
    material.alphaTest = 0.5;
    material.alphaToCoverage = true;
  }

  material.emissiveNode = vec3(GLOW_TEAL.r, GLOW_TEAL.g, GLOW_TEAL.b)
    .mul(w.glow)
    .mul(float(spec.glowStrength))
    .mul(uniforms.glow as unknown as TslNode)
    .mul(worn ? 0.55 : 1);
  return material;
}

/** Finish materials by id, built lazily and shared by every piece using the finish (6 finishes x worn = at most 12). */
export class BuildingFinishLibrary {
  private readonly materials = new Map<string, MeshStandardNodeMaterial>();

  constructor(readonly uniforms: BuildingUniforms) {}

  get(finishId: string | null | undefined, worn = false): MeshStandardNodeMaterial {
    const spec = finishSpecOf(finishId);
    const key = `${spec.id}|${worn ? 1 : 0}`;
    let material = this.materials.get(key);
    if (material === undefined) {
      material = createFinishMaterial(spec, this.uniforms, worn);
      this.materials.set(key, material);
    }
    return material;
  }

  dispose(): void {
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
  }
}
