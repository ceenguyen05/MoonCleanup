// Special building materials (M2-W8): banner cloth wave, lamp pylon lens glow, smoked glass panes and the Shine display
// screen. Same TSL conventions as `building-finishes.ts` (no textures, no UVs: the screen maps its picture from the baked
// geometry position and the screen mesh's bounding box). All driven by the shared `BuildingUniforms`.

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

import {
  attribute,
  cos,
  float,
  fract,
  max,
  mix,
  modelWorldMatrix,
  positionLocal,
  sin,
  smoothstep,
  step,
  uniform,
  vec3,
  vec4,
} from "three/tsl";
import { Box3, Color, DoubleSide, MeshStandardNodeMaterial, Vector4, type BufferGeometry } from "three/webgpu";
import type { BuildingUniforms } from "./building-finishes";

const srgb = (hex: number): Color => new Color().setHex(hex, "srgb");

/** Banner cloth: vertex-colour fabric whose per-vertex `hang` (0 at the pivot .. 1 at the far end) drives a flutter. */
export function createClothMaterial(uniforms: BuildingUniforms): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 });
  material.name = "building.cloth";
  material.side = DoubleSide;
  const hang: TslNode = attribute("hang", "float");
  const origin: TslNode = modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xyz;
  const phase = origin.x.mul(0.7).add(origin.z.mul(1.3));
  const t: TslNode = uniforms.time;
  const amp = hang
    .mul(hang)
    .mul(0.14)
    .mul(uniforms.wave as unknown as TslNode);
  const dx: TslNode = sin(t.mul(2.2).add(hang.mul(3)).add(phase))
    .mul(amp)
    .mul(0.55);
  const dz: TslNode = cos(t.mul(1.7).add(hang.mul(4.1)).add(phase)).mul(amp);
  material.positionNode = (positionLocal as TslNode).add(vec3(dx, float(0), dz));
  return material;
}

/** Lamp lens: emissive from its own vertex colour; `lit` lenses follow the shared lens uniform, unlit ones stay dim. */
export function createLensMaterial(uniforms: BuildingUniforms, lit: boolean): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.25, metalness: 0 });
  material.name = lit ? "building.lens.lit" : "building.lens.dark";
  material.side = DoubleSide;
  const col: TslNode = attribute("color", "vec3");
  if (lit) {
    const shimmer = float(1).add(sin((uniforms.time as unknown as TslNode).mul(3.1)).mul(0.04));
    material.emissiveNode = col.mul(uniforms.lens as unknown as TslNode).mul(shimmer);
  } else {
    material.colorNode = col.mul(0.35);
    material.emissiveNode = col.mul(0.015);
  }
  return material;
}

/** Smoked glass pane (porthole): translucent, no depth write, never casts a shadow (the owner does that). */
export function createGlassMaterial(): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.06,
    metalness: 0,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  material.name = "building.glass";
  material.side = DoubleSide;
  return material;
}

/** Bounding box (x0, x1, y0, y1) of a geometry's baked positions, for the screen's planar mapping. */
export function screenBounds(geometry: BufferGeometry): Vector4 {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox ?? new Box3();
  return new Vector4(box.min.x, box.max.x, box.min.y, box.max.y);
}

/**
 * Shine display screen. Picture (no text, so it never blurs): a scan-lined teal tick ruler over a progress bar filled to
 * the Shine Index, with a travelling sheen. An unpowered screen is a dead dark panel. The screen faces +Z; double-sided so
 * it is visible (mirrored) from behind.
 */
export function createScreenMaterial(
  uniforms: BuildingUniforms,
  bounds: Vector4,
  powered: boolean,
): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 0.18, metalness: 0 });
  material.name = powered ? "building.screen.on" : "building.screen.off";
  material.side = DoubleSide;
  material.colorNode = vec3(0.012, 0.02, 0.022);
  if (!powered) return material;

  const b: TslNode = uniform(bounds);
  const p: TslNode = attribute("position", "vec3");
  const u = p.x.sub(b.x).div(max(b.y.sub(b.x), 1e-3));
  const v = p.y.sub(b.z).div(max(b.w.sub(b.z), 1e-3));
  const t: TslNode = uniforms.time;
  const shine: TslNode = uniforms.shine;

  const range = (x: TslNode, lo: number, hi: number): TslNode => step(lo, x).mul(step(x, hi));
  const uu = u.sub(0.07).div(0.86);
  const barOuter = range(u, 0.05, 0.95).mul(range(v, 0.27, 0.55));
  const bar = range(u, 0.07, 0.93).mul(range(v, 0.3, 0.52));
  const outline = max(barOuter.sub(bar), 0);
  const filled = bar.mul(step(uu, shine));
  const sheen = smoothstep(
    0.82,
    1,
    sin(uu.mul(9).sub(t.mul(2.2)))
      .mul(0.5)
      .add(0.5),
  );
  const ticks = step(fract(uu.mul(10).add(0.5)).sub(0.5).abs(), 0.018)
    .mul(range(uu, 0, 1))
    .mul(range(v, 0.6, 0.68));
  const scan = sin(v.mul(210).add(t.mul(1.5)))
    .mul(0.06)
    .add(0.94);

  const teal = srgb(0x35e0d2);
  const tealV = vec3(teal.r, teal.g, teal.b);
  const picture = mix(tealV.mul(0.95), vec3(1, 1, 0.96), sheen.mul(0.45))
    .mul(filled)
    .add(tealV.mul(0.22).mul(outline.add(ticks)))
    .add(vec3(0.004, 0.02, 0.022));
  material.emissiveNode = picture.mul(scan).mul(1.6);
  return material;
}
