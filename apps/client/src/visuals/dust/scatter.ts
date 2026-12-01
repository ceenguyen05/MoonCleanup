// Worksite scatter (map/visual pass 2026-11-20): rocks, crater rims, route stakes, beacons and crate stacks on the flat
// dust worksite. Placement is `scatter-layout.ts` (pure, world-anchored); this file owns the GPU side:
//   - 4 rock meshes (pebbles, cobbles, boulders, tors) on one rock material, drawn instanced from their own
//     InstancedBufferGeometry: each carries ROCK_VARIANTS distinct shapes (shard, rounded, slab, block) with the same
//     topology, and the vertex stage picks one per instance (`meta`), applies the instance transform and grows / sinks
//     procedural rocks by camera distance (`ScatterRules.fade`) so a patch re-centre never pops rocks in;
//   - 4 InstancedMeshes (stakes, lamp poles, survey beacons, crates) on one hardware material (look pass 2026-11-20c:
//     lamp poles and beacons got their own real-size geometry; the beacon light pulses in the shader, no CPU work);
//   - 1 relief Mesh for the crater rims on the worksite's own regolith material, in the ground's render space, so the
//     dust layer, sweeping and footprints read on the rims exactly as on the ground around them.
// Nothing runs per frame: a build happens on a patch re-centre (`stage` when the re-centre begins, `commit` in the frame
// the render frame moves), and only copies typed arrays into the existing GPU buffers. 9 draws (+ shadow casters).
// Look pass 2026-11-20b: shape variants, cobble layer, camera-distance fade, warm rock tones.

import {
  BufferAttribute,
  CylinderGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InstancedMesh,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  SphereGeometry,
  TorusGeometry,
  Sphere,
  Vector3,
  Vector4,
  type Camera,
  type Material,
} from "three/webgpu";
import {
  attribute,
  Fn,
  normalLocal,
  float,
  floor,
  mix,
  modelWorldMatrix,
  normalWorld,
  positionGeometry,
  select,
  smoothstep,
  time,
  uniform,
  vec3,
  vec4,
} from "three/tsl";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { IcoPlotGrid } from "@moon-cleanup/world";
import { mulberry32 } from "../sky/star-catalog";
import {
  MARKER_HEIGHT_M,
  ROCK_VARIANTS,
  SCATTER_LAYERS,
  SCATTER_ROCK_BASE_Y,
  ScatterBuild,
  ScatterLayout,
  type ScatterLayerId,
} from "./scatter-layout";
import { KEY_CASCADE_LAYER_BASE } from "../lighting/sun-rig";
import { SCATTER_RULES, type ScatterRules } from "./scatter-rules";

/** A rock silhouette recipe: anisotropic stretch, radial noise, planar fracture cuts and a top taper. */
export interface RockShape {
  readonly stretch: readonly [number, number, number];
  readonly jag: number;
  readonly freq: number;
  readonly cuts: number;
  /** Cut plane offsets (fraction of the radius): lower = deeper, flatter faces. */
  readonly cutDepth: readonly [number, number];
  /** Cuts are near-vertical (slab / block sides) instead of any direction above the base. */
  readonly sideCuts: boolean;
  readonly taper: number;
}

/** The 4 variants of every rock mesh: angular shard, rounded boulder, flat slab, fractured block. */
export const ROCK_SHAPES: readonly RockShape[] = [
  { stretch: [1.3, 0.85, 0.8], jag: 0.21, freq: 1, cuts: 3, cutDepth: [0.45, 0.7], sideCuts: false, taper: 0.15 },
  { stretch: [1.0, 0.8, 1.0], jag: 0.2, freq: 0.8, cuts: 1, cutDepth: [0.7, 0.85], sideCuts: false, taper: 0 },
  { stretch: [1.3, 0.5, 1.0], jag: 0.18, freq: 1.3, cuts: 4, cutDepth: [0.55, 0.8], sideCuts: true, taper: 0 },
  { stretch: [1.0, 1.0, 0.95], jag: 0.15, freq: 1, cuts: 5, cutDepth: [0.5, 0.72], sideCuts: false, taper: 0.1 },
];

/** Slope-scaled and constant depth offset of the crater-rim shadow caster (polygon offset factor / units). */
export const RIM_CASTER_SLOPE_BIAS = 2.5;
export const RIM_CASTER_CONST_BIAS = 2;

const ROCK_ATTRS = ["rockP1", "rockP2", "rockP3"] as const;
const INSTANCE_ATTRS = ["iRow0", "iRow1", "iRow2", "iColor"] as const;
type RockLayerId = "pebbles" | "cobbles" | "boulders" | "tors";
type PropLayerId = "markers" | "crates" | "lamps" | "beacons";
const ROCK_LAYERS: readonly RockLayerId[] = ["pebbles", "cobbles", "boulders", "tors"];
/** Rock meshes in the scene: cobbles are written into the pebble draw (`commit`). */
const DRAWN_ROCK_LAYERS: readonly RockLayerId[] = ["pebbles", "boulders", "tors"];
const PROP_LAYERS: readonly PropLayerId[] = ["markers", "crates", "lamps", "beacons"];

/**
 * One rock shape as non-indexed positions of an icosphere (`detail` 0 = 20 faces, 1 = 80, 2 = 180): every shape of a
 * detail has the same vertex order, so variants can share one draw. Flat base at `SCATTER_ROCK_BASE_Y`, footprint
 * normalised to a unit radius.
 */
export function rockShapePositions(seed: number, detail: number, shape: RockShape, taperBoost = 0): Float32Array {
  const rand = mulberry32(seed);
  const g = new IcosahedronGeometry(1, detail);
  const src = g.getAttribute("position");
  const out = new Float32Array(src.count * 3);
  const ph = [rand() * 6.3, rand() * 6.3, rand() * 6.3, rand() * 6.3];
  const cuts: number[] = [];
  for (let c = 0; c < shape.cuts; c++) {
    const a = rand() * Math.PI * 2;
    const ny = shape.sideCuts ? rand() * 0.5 - 0.1 : rand() * 1.1 - 0.15;
    const h = Math.sqrt(Math.max(0, 1 - ny * ny));
    cuts.push(
      Math.cos(a) * h,
      ny,
      Math.sin(a) * h,
      shape.cutDepth[0] + (shape.cutDepth[1] - shape.cutDepth[0]) * rand(),
    );
  }
  const [sx, sy, sz] = shape.stretch;
  const f = shape.freq;
  const taper = shape.taper + taperBoost;
  let maxR = 0;
  for (let i = 0; i < src.count; i++) {
    const x = src.getX(i);
    const y = src.getY(i);
    const z = src.getZ(i);
    const n =
      1 -
      shape.jag * 0.5 +
      shape.jag *
        (0.5 * Math.sin(x * 2.3 * f + ph[0]!) * Math.cos(y * 2.1 * f + ph[1]!) +
          0.3 * Math.sin(z * 4.1 * f + ph[2]!) +
          0.2 * Math.sin((x + z) * 6.7 * f + ph[3]!));
    const top = Math.max(0, y);
    const narrow = 1 - taper * top * top;
    let px = x * n * narrow * sx;
    let py = y * n * sy;
    let pz = z * n * narrow * sz;
    for (let c = 0; c < cuts.length; c += 4) {
      const s = px * cuts[c]! + py * cuts[c + 1]! + pz * cuts[c + 2]! - cuts[c + 3]!;
      if (s > 0) {
        px -= s * cuts[c]!;
        py -= s * cuts[c + 1]!;
        pz -= s * cuts[c + 2]!;
      }
    }
    py = Math.max(py, SCATTER_ROCK_BASE_Y);
    out[i * 3] = px;
    out[i * 3 + 1] = py;
    out[i * 3 + 2] = pz;
    maxR = Math.max(maxR, Math.hypot(px, pz));
  }
  g.dispose();
  const k = maxR > 0 ? 1 / maxR : 1;
  for (let i = 0; i < src.count; i++) {
    out[i * 3] = out[i * 3]! * k;
    out[i * 3 + 2] = out[i * 3 + 2]! * k;
  }
  return out;
}

/** Legacy single faceted rock (variant 0 of a class), kept for tools and tests. */
export function scatterRockGeometry(seed: number, detail: number): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(rockShapePositions(seed, detail, ROCK_SHAPES[0]!), 3));
  g.computeVertexNormals();
  return g;
}

/** Average the area-weighted normals at welded corners once, keeping a little of
 * each fracture plane. The four rock variants have different cut faces. */
function rockNormals(positions: Float32Array): Float32Array {
  const result = new Float32Array(positions.length);
  const sums = new Map<string, Vector3>();
  const shared: Vector3[] = [];
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    face = new Vector3();
  for (let i = 0; i < positions.length; i += 9) {
    a.fromArray(positions, i);
    b.fromArray(positions, i + 3);
    c.fromArray(positions, i + 6);
    face.crossVectors(b.sub(a), c.sub(a));
    for (let j = i; j < i + 9; j += 3) {
      const key = [positions[j], positions[j + 1], positions[j + 2]].join(",");
      let sum = sums.get(key);
      if (!sum) sums.set(key, (sum = new Vector3()));
      sum.add(face);
      shared.push(sum);
      face.toArray(result, j);
    }
  }
  for (const sum of sums.values()) sum.normalize();
  for (let i = 0; i < shared.length; i++)
    face
      .fromArray(result, i * 3)
      .normalize()
      .lerp(shared[i]!, 0.82)
      .normalize()
      .toArray(result, i * 3);
  return result;
}

/** Floats per instance in the interleaved instance buffer: 3 affine rows + colour / meta. */
const INSTANCE_STRIDE = 16;

/**
 * Rock mesh geometry: the variant shapes interleaved in one vertex buffer (`position` + `rockP1..3`), plus one
 * interleaved per-instance buffer (`iRow0..2`, `iColor`). Three vertex buffers in all (WebGPU allows 8).
 */
function rockGeometry(seed: number, detail: number, max: number, taperBoost = 0): InstancedBufferGeometry {
  const g = new InstancedBufferGeometry();
  const shapes: Float32Array[] = [];
  for (let v = 0; v < ROCK_VARIANTS; v++)
    shapes.push(rockShapePositions(seed + v * 7919, detail, ROCK_SHAPES[v % ROCK_SHAPES.length]!, taperBoost));
  const n = shapes[0]!.length / 3;
  const packed = new Float32Array(n * 3 * ROCK_VARIANTS);
  for (let i = 0; i < n; i++)
    for (let v = 0; v < ROCK_VARIANTS; v++)
      packed.set(shapes[v]!.subarray(i * 3, i * 3 + 3), (i * ROCK_VARIANTS + v) * 3);
  const shapeBuffer = new InterleavedBuffer(packed, 3 * ROCK_VARIANTS);
  for (let v = 0; v < ROCK_VARIANTS; v++)
    g.setAttribute(v === 0 ? "position" : ROCK_ATTRS[v - 1]!, new InterleavedBufferAttribute(shapeBuffer, 3, v * 3));
  const normals = shapes.map(rockNormals);
  const packedNormals = new Float32Array(packed.length);
  for (let i = 0; i < n; i++)
    for (let v = 0; v < ROCK_VARIANTS; v++)
      packedNormals.set(normals[v]!.subarray(i * 3, i * 3 + 3), (i * ROCK_VARIANTS + v) * 3);
  const normalBuffer = new InterleavedBuffer(packedNormals, 3 * ROCK_VARIANTS);
  for (let v = 0; v < ROCK_VARIANTS; v++)
    g.setAttribute(v === 0 ? "normal" : "rockN" + v, new InterleavedBufferAttribute(normalBuffer, 3, v * 3));
  const inst = new InstancedInterleavedBuffer(new Float32Array(max * INSTANCE_STRIDE), INSTANCE_STRIDE, 1);
  // No DynamicDrawUsage in this file (perf pass 2026-11-20): three r187 re-uploads a dynamic attribute on EVERY render
  // call (main + shadow passes; ~1 MB per frame for the relief alone). `commit` sets needsUpdate when the data changes.
  INSTANCE_ATTRS.forEach((name, k) => g.setAttribute(name, new InterleavedBufferAttribute(inst, 4, k * 4)));
  g.instanceCount = 0;
  g.boundingSphere = new Sphere(new Vector3(), 1e4);
  return g;
}

type Rgb = readonly [number, number, number];
/** Emissive tints: amber reflectors (stakes), warm-white lamp heads, cyan survey-beacon lights. */
const GLOW_AMBER: Rgb = [1.0, 0.55, 0.14];
const GLOW_LAMP: Rgb = [1.0, 0.84, 0.6];
const GLOW_SURVEY: Rgb = [0.22, 0.78, 1.0];

/** Bakes a flat colour, emissive strength / tint and pulse weight (0 steady, 1 the beacon's slow pulse) per vertex. */
function painted(geometry: BufferGeometry, rgb: Rgb, glow: number, tint: Rgb = GLOW_AMBER, pulse = 0): BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  if (g !== geometry) geometry.dispose();
  g.deleteAttribute("uv");
  const n = g.getAttribute("position").count;
  const color = new Float32Array(n * 3);
  const glowArr = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    color[i * 3] = rgb[0];
    color[i * 3 + 1] = rgb[1];
    color[i * 3 + 2] = rgb[2];
    glowArr[i * 4] = tint[0] * glow;
    glowArr[i * 4 + 1] = tint[1] * glow;
    glowArr[i * 4 + 2] = tint[2] * glow;
    glowArr[i * 4 + 3] = pulse;
  }
  g.setAttribute("color", new Float32BufferAttribute(color, 3));
  g.setAttribute("glow", new Float32BufferAttribute(glowArr, 4));
  return g;
}

function mergedParts(parts: BufferGeometry[], what: string): BufferGeometry {
  const merged = mergeGeometries(parts);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error(`scatter: ${what} geometry merge failed`);
  return merged;
}

const POLE: Rgb = [0.78, 0.83, 0.8];
const GRAPHITE: Rgb = [0.055, 0.1, 0.15];
const TEAL: Rgb = [0.045, 0.43, 0.44];
const CORAL: Rgb = [0.95, 0.26, 0.13];

/** Turned components share the vertical axis and bake into the existing hardware instance batch. */
function turned(top: number, bottom: number, low: number, high: number, sides: number): BufferGeometry {
  return new CylinderGeometry(top, bottom, high - low, sides).translate(0, (high + low) / 2, 0);
}

/** Slim trail bollard with a flared reflector and a coral cap. */
export function markerGeometry(): BufferGeometry {
  const h = MARKER_HEIGHT_M;
  return mergedParts(
    [
      painted(turned(0.045, 0.072, 0, h - 0.23, 8), POLE, 0),
      painted(turned(0.105, 0.05, h - 0.23, h - 0.09, 8), [1, 0.65, 0.21], 1),
      painted(turned(0.055, 0.11, h - 0.09, h, 8), CORAL, 0),
    ],
    "marker",
  );
}

/** Wide, hooded lantern. Its luminous skirt can be seen from both approaches to a haul route. */
export function lampGeometry(): BufferGeometry {
  return mergedParts(
    [
      painted(turned(0.17, 0.32, 0, 0.23, 10), GRAPHITE, 0),
      painted(turned(0.078, 0.14, 0.22, 4.85, 10), POLE, 0),
      painted(turned(0.15, 0.15, 1.05, 1.2, 10), TEAL, 0),
      painted(turned(0.27, 0.12, 4.58, 4.87, 16), GRAPHITE, 0),
      painted(turned(0.66, 0.27, 4.86, 5.03, 20), [1, 0.92, 0.74], 2.6, GLOW_LAMP),
      painted(turned(0.28, 0.69, 5.02, 5.24, 20), TEAL, 0),
      painted(turned(0.09, 0.28, 5.24, 5.3, 12), POLE, 0),
    ],
    "lamp",
  );
}

/** Orbital survey mast with an offset receiving dish and a cyan transmitter inside an open halo. */
export function beaconGeometry(): BufferGeometry {
  return mergedParts(
    [
      painted(turned(0.38, 0.65, 0, 0.4, 12), GRAPHITE, 0),
      painted(turned(0.13, 0.29, 0.38, 7.35, 12), POLE, 0),
      painted(turned(0.3, 0.32, 0.58, 1.75, 12), TEAL, 0),
      painted(turned(0.205, 0.225, 4.5, 5.18, 12), CORAL, 0),
      painted(new CylinderGeometry(0.24, 0.13, 1.08, 10).rotateZ(-1.12).translate(0.4, 5.55, 0), GRAPHITE, 0),
      painted(new CylinderGeometry(0.86, 0.25, 0.3, 16).rotateZ(-1.05).translate(0.87, 5.81, 0), TEAL, 0),
      painted(new CylinderGeometry(0.8, 0.82, 0.04, 16).rotateZ(-1.05).translate(1.014, 5.89, 0), POLE, 0),
      painted(turned(0.17, 0.32, 7.25, 7.62, 12), CORAL, 0),
      painted(new TorusGeometry(0.89, 0.105, 6, 24).translate(0, 8.44, 0), TEAL, 0),
      painted(turned(0.06, 0.09, 7.5, 8.45, 8), GRAPHITE, 0),
      painted(new SphereGeometry(0.28, 12, 8).translate(0, 8.44, 0), [0.52, 0.92, 1], 3.6, GLOW_SURVEY, 1),
    ],
    "beacon",
  );
}

/** Unit cargo crate, base on y = 0 (instance colours give orange / ivory / graphite / yellow). */
export function crateGeometry(): BufferGeometry {
  return painted(new RoundedBoxGeometry(1, 1, 1, 1, 0.07).translate(0, 0.5, 0), [1, 1, 1], 0);
}

/**
 * Rock material: per-instance variant shape, transform and colour from the rock geometry's instanced attributes;
 * procedural rocks grow out of the ground with camera distance (`fade`: pebble lo/hi, rock lo/hi, metres).
 */
function rockMaterial(cameraPos: { value: Vector3 }, fade: { value: Vector4 }): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = "mc:scatter-rock";
  m.roughness = 0.93;
  m.metalness = 0;
  const camU = uniform(cameraPos.value);
  const fadeU = uniform(fade.value);
  cameraPos.value = camU.value;
  fade.value = fadeU.value;
  const r0 = attribute("iRow0", "vec4");
  const r1 = attribute("iRow1", "vec4");
  const r2 = attribute("iRow2", "vec4");
  const ic = attribute("iColor", "vec4");
  const cls = floor(ic.w.mul(1 / ROCK_VARIANTS));
  const variant = ic.w.sub(cls.mul(ROCK_VARIANTS));
  const shape = select(
    variant.lessThan(0.5),
    positionGeometry,
    select(
      variant.lessThan(1.5),
      attribute("rockP1", "vec3"),
      select(variant.lessThan(2.5), attribute("rockP2", "vec3"), attribute("rockP3", "vec3")),
    ),
  );
  const origin = modelWorldMatrix.mul(vec4(r0.w, r1.w, r2.w, 1)).xyz;
  const dist = origin.distance(camU);
  const lo = select(cls.lessThan(1.5), fadeU.x, fadeU.z);
  const hi = select(cls.lessThan(1.5), fadeU.y, fadeU.w);
  const grow = select(cls.lessThan(0.5), float(1), float(1).sub(smoothstep(lo, hi, dist)));
  // Shrink and sink into the ground (the base drops with the scale), so a fading rock never floats.
  const local = shape.mul(grow).sub(vec3(0, float(1).sub(grow).mul(0.25), 0));
  const p4 = vec4(local, 1);
  m.positionNode = Fn(() => {
    const n = select(
      variant.lessThan(0.5),
      attribute("normal", "vec3"),
      select(
        variant.lessThan(1.5),
        attribute("rockN1", "vec3"),
        select(variant.lessThan(2.5), attribute("rockN2", "vec3"), attribute("rockN3", "vec3")),
      ),
    );
    // Cofactors preserve the shading under the random, nonuniform instance scales.
    normalLocal.assign(
      vec3(r1.xyz.cross(r2.xyz).dot(n), r2.xyz.cross(r0.xyz).dot(n), r0.xyz.cross(r1.xyz).dot(n)).normalize(),
    );
    return vec3(r0.dot(p4), r1.dot(p4), r2.dot(p4));
  })();
  // Regolith settles on up-facing facets: dusty umber tops, bare warm-grey sides (instance colour = the bare tone).
  const dusty = smoothstep(0.45, 0.92, normalWorld.y);
  m.colorNode = ic.xyz.mul(mix(vec3(1, 1, 1), vec3(0.62, 0.65, 0.82), dusty.mul(0.65)));
  return m;
}

function hardwareMaterial(): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = "mc:scatter-hardware";
  m.vertexColors = true;
  m.roughness = 0.55;
  m.metalness = 0;
  // Reflector collars, lamp heads and beacon lights: above the bloom knee so they read at distance and at night. `glow`
  // = tint x strength (rgb) + pulse weight (w): the survey lights breathe on a ~3 s cycle (shader time, no CPU work).
  const glow = attribute("glow", "vec4");
  const wave = time.mul(2.1).sin().mul(0.5).add(0.5);
  const pulse = mix(float(1), wave.mul(wave).mul(1.35).add(0.1), glow.w);
  m.emissiveNode = glow.xyz.mul(pulse).mul(2.4);
  return m;
}

function instanced(geometry: BufferGeometry, material: Material, max: number, name: string, shadows: boolean) {
  const mesh = new InstancedMesh(geometry, material, max);
  mesh.name = name;
  mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(max * 3).fill(1), 3);
  mesh.count = 0;
  mesh.castShadow = shadows;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

export interface WorksiteScatterInfo {
  readonly site: number;
  readonly pebbles: number;
  readonly cobbles: number;
  readonly boulders: number;
  readonly tors: number;
  readonly markers: number;
  readonly crates: number;
  readonly lamps: number;
  readonly beacons: number;
  readonly craters: number;
  readonly triangles: number;
  readonly buildMs: number;
  readonly sliceMs: number;
}

export class WorksiteScatter {
  readonly group = new Group();
  readonly layout: ScatterLayout;
  /** Site whose build is on the GPU (-1 before the first commit). */
  site = -1;
  private stagedSite = -1;
  private lastBuildMs = 0;
  private readonly staging: ScatterBuild;
  private readonly rocks: Record<RockLayerId, Mesh<InstancedBufferGeometry, MeshStandardNodeMaterial>>;
  private readonly props: Record<PropLayerId, InstancedMesh>;
  private readonly trisPer: Record<ScatterLayerId, number>;
  /** Main camera position for the rock fade (written in the rocks' onBeforeRender by the main view only). */
  private readonly cameraPos = { value: new Vector3() };
  private readonly fade = { value: new Vector4() };
  private readonly rock: MeshStandardNodeMaterial;
  private readonly hardware = hardwareMaterial();
  private readonly geometries: BufferGeometry[] = [];
  private readonly relief: Mesh;
  private readonly reliefGeometry = new BufferGeometry();
  private readonly boulderShadow: Mesh<InstancedBufferGeometry, MeshStandardNodeMaterial>;
  private readonly crateShadow: InstancedMesh;
  private readonly shadowProxies: Mesh[] = [];
  private readonly reliefCaster: MeshBasicNodeMaterial;

  constructor(grid: IcoPlotGrid, regolith: Material, rules: ScatterRules = SCATTER_RULES) {
    this.layout = new ScatterLayout(grid, rules);
    this.staging = new ScatterBuild(rules);
    const f = rules.fade;
    this.fade.value.set(f.pebblesM[0], f.pebblesM[1], f.rocksM[0], f.rocksM[1]);
    this.rock = rockMaterial(this.cameraPos, this.fade);
    const L = this.staging.layers;
    const rockGeo: Record<RockLayerId, InstancedBufferGeometry> = {
      // Pebbles and cobbles share one draw (both 20-face shapes, per-instance fade class): the pebble geometry holds both.
      pebbles: rockGeometry(311, 0, L.pebbles.max + L.cobbles.max),
      // Budget pass 2026-11-20 (scatter measured +143k tris / +21 draws over scene + 2 cascades on UHD 620): cobbles on
      // the 20-face shape, boulders on the 80-face one; tors (landmarks, few) keep 180 faces.
      cobbles: rockGeometry(2207, 0, 1),
      boulders: rockGeometry(4391, 1, L.boulders.max),
      tors: rockGeometry(9007, 2, L.tors.max, 0.2),
    };
    const propGeo: Record<PropLayerId, BufferGeometry> = {
      markers: markerGeometry(),
      crates: crateGeometry(),
      lamps: lampGeometry(),
      beacons: beaconGeometry(),
    };
    this.geometries.push(...Object.values(rockGeo), ...Object.values(propGeo));
    const tris = (g: BufferGeometry): number => (g.index ? g.index.count : g.getAttribute("position").count) / 3;
    this.trisPer = {
      pebbles: tris(rockGeo.pebbles),
      cobbles: tris(rockGeo.pebbles),
      boulders: tris(rockGeo.boulders),
      tors: tris(rockGeo.tors),
      markers: tris(propGeo.markers),
      crates: tris(propGeo.crates),
      lamps: tris(propGeo.lamps),
      beacons: tris(propGeo.beacons),
    };
    const cam = this.cameraPos.value;
    // Shadow views (orthographic sun cascades, lamp spots with short far planes) must not move the fade centre.
    const track = (_r: unknown, _s: unknown, camera: Camera): void => {
      const c = camera as Camera & { isPerspectiveCamera?: boolean; far?: number };
      if (c.isPerspectiveCamera === true && (c.far ?? 0) > 2000) cam.setFromMatrixPosition(camera.matrixWorld);
    };
    const rockMesh = (id: RockLayerId): Mesh<InstancedBufferGeometry, MeshStandardNodeMaterial> => {
      const mesh = new Mesh(rockGeo[id], this.rock);
      mesh.name = `mc:scatter-${id}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.onBeforeRender = track as never;
      return mesh;
    };
    this.rocks = {
      pebbles: rockMesh("pebbles"),
      cobbles: rockMesh("cobbles"),
      boulders: rockMesh("boulders"),
      tors: rockMesh("tors"),
    };
    // Shadow casters (budget pass 2026-11-20): pebbles, cobbles and stakes cast nothing (sub-texel at the cascades' size);
    // boulders cast into cascade 0 only (a shadow-only proxy on that cascade's layer), so rocks beyond ~25 m do not
    // re-draw into the far cascade. Tors, crates and crater rims keep both cascades (few, tall, the hero low-sun read).
    this.rocks.pebbles.castShadow = false;
    this.rocks.cobbles.castShadow = false;
    this.rocks.boulders.castShadow = false;
    const boulderShadow = new Mesh(rockGeo.boulders, this.rock);
    boulderShadow.name = "mc:scatter-boulders-shadow";
    boulderShadow.layers.set(KEY_CASCADE_LAYER_BASE);
    boulderShadow.castShadow = true;
    boulderShadow.receiveShadow = false;
    boulderShadow.frustumCulled = false;
    this.boulderShadow = boulderShadow;
    // Tors stand 130 m+ out (landmarks): they cast into the far cascade only.
    this.rocks.tors.castShadow = false;
    const torShadow = new Mesh(rockGeo.tors, this.rock);
    torShadow.name = "mc:scatter-tors-shadow";
    torShadow.layers.set(KEY_CASCADE_LAYER_BASE + 1);
    torShadow.castShadow = true;
    torShadow.receiveShadow = false;
    torShadow.frustumCulled = false;
    this.shadowProxies.push(torShadow);
    this.props = {
      markers: instanced(propGeo.markers, this.hardware, L.markers.max, "mc:scatter-markers", false),
      crates: instanced(propGeo.crates, this.hardware, L.crates.max, "mc:scatter-crates", false),
      lamps: instanced(propGeo.lamps, this.hardware, L.lamps.max, "mc:scatter-lamps", false),
      beacons: instanced(propGeo.beacons, this.hardware, L.beacons.max, "mc:scatter-beacons", false),
    };
    // Crates stand by the pad: near cascade only (a proxy sharing the crate instance buffers).
    const crateShadow = new InstancedMesh(propGeo.crates, this.hardware, L.crates.max);
    crateShadow.name = "mc:scatter-crates-shadow";
    crateShadow.instanceMatrix = this.props.crates.instanceMatrix;
    crateShadow.count = 0;
    crateShadow.layers.set(KEY_CASCADE_LAYER_BASE);
    crateShadow.castShadow = true;
    crateShadow.receiveShadow = false;
    crateShadow.frustumCulled = false;
    this.crateShadow = crateShadow;
    this.shadowProxies.push(crateShadow);

    const maxV = this.staging.reliefPositions.length / 3;
    const position = new BufferAttribute(new Float32Array(maxV * 3), 3);
    const normal = new BufferAttribute(new Float32Array(maxV * 3), 3);
    const index = new BufferAttribute(new Uint16Array(this.staging.reliefIndices.length), 1);
    this.reliefGeometry.setAttribute("position", position);
    this.reliefGeometry.setAttribute("normal", normal);
    this.reliefGeometry.setIndex(index);
    this.reliefGeometry.setDrawRange(0, 0);
    this.reliefGeometry.boundingSphere = new Sphere(new Vector3(), 400);
    this.relief = new Mesh(this.reliefGeometry, regolith);
    this.relief.name = "mc:scatter-relief";
    // Low sun: the rims throw shadows into their bowls and onto the apron (the hero lunar read).
    // Crater rims cast into the near cascade only (budget pass 2026-11-20): a proxy sharing the relief geometry.
    this.relief.castShadow = false;
    this.relief.receiveShadow = true;
    this.relief.frustumCulled = false;
    // Crater-rim acne fix (M4 visuals part 3): the rim is an open single-sided sheet, so its lee faces near the crest are
    // in the map at almost the depth of the lit faces next to them and the receiver's half-texel depth bias turned that
    // into acne bands. The proxy now draws with its own depth-only material carrying a slope-scaled depth offset (pushed
    // away from the light, steepest where the light grazes the rim). Only the rim caster moves, so props keep their
    // contact shadows (no peter-panning), and the rim's foot is tucked under the ground anyway. Cheaper than drawing the
    // regolith material into the cascade; same cost on every preset.
    const reliefCaster = new MeshBasicNodeMaterial();
    reliefCaster.name = "mc:scatter-relief-caster";
    reliefCaster.polygonOffset = true;
    reliefCaster.polygonOffsetFactor = RIM_CASTER_SLOPE_BIAS;
    reliefCaster.polygonOffsetUnits = RIM_CASTER_CONST_BIAS;
    this.reliefCaster = reliefCaster;
    const reliefShadow = new Mesh(this.reliefGeometry, reliefCaster);
    reliefShadow.name = "mc:scatter-relief-shadow";
    reliefShadow.layers.set(KEY_CASCADE_LAYER_BASE);
    reliefShadow.castShadow = true;
    reliefShadow.receiveShadow = false;
    reliefShadow.frustumCulled = false;
    this.shadowProxies.push(reliefShadow);

    this.group.name = "mc:worksite-scatter";
    this.group.add(
      this.relief,
      this.boulderShadow,
      ...this.shadowProxies,
      ...DRAWN_ROCK_LAYERS.map((id) => this.rocks[id]),
      ...PROP_LAYERS.map((id) => this.props[id]),
    );
    // DEV server only (look captures read `info()` and the committed site); a production build drops this branch.
    if (import.meta.env.DEV) (globalThis as { __mcScatter?: WorksiteScatter }).__mcScatter = this;
  }

  /**
   * Advances the staging build of `site` for about `budgetMs` (starts it when another site was staged); true once the
   * build of `site` is complete and can be committed. Call once per frame during a re-centre.
   */
  stage(site: number, budgetMs = Number.POSITIVE_INFINITY): boolean {
    if (this.stagedSite === site) return true;
    const layout = this.layout;
    if (layout.jobSite !== site) {
      layout.begin(site, this.staging);
      this.buildMs = 0;
    }
    const t0 = performance.now();
    const done = layout.step(budgetMs);
    const dt = performance.now() - t0;
    this.buildMs += dt;
    this.sliceMs = Math.max(this.sliceMs, dt);
    if (done) {
      this.lastBuildMs = this.buildMs;
      this.stagedSite = site;
    }
    return done;
  }

  private buildMs = 0;
  /** Longest single slice so far (ms), for `info()`. */
  private sliceMs = 0;

  /** Shows `site`'s build (finishing it synchronously when needed): copies into the GPU buffers, no allocation. */
  commit(site: number): void {
    if (site === this.site) return;
    this.stage(site);
    const b = this.staging;
    for (const id of ROCK_LAYERS) {
      // Cobbles go after the pebbles in the pebble draw.
      const merged = id === "cobbles";
      const g = this.rocks[merged ? "pebbles" : id].geometry;
      const buf = b.layers[id];
      const base = merged ? b.layers.pebbles.count : 0;
      const inst = (g.getAttribute("iRow0") as InterleavedBufferAttribute).data;
      const a = inst.array as Float32Array;
      const m = buf.matrices;
      // Column-major 4x4 -> the three affine rows (x, y, z; translation in w), then colour + meta.
      for (let i = 0; i < buf.count; i++) {
        const s = i * 16;
        const o = (base + i) * INSTANCE_STRIDE;
        a[o] = m[s]!;
        a[o + 1] = m[s + 4]!;
        a[o + 2] = m[s + 8]!;
        a[o + 3] = m[s + 12]!;
        a[o + 4] = m[s + 1]!;
        a[o + 5] = m[s + 5]!;
        a[o + 6] = m[s + 9]!;
        a[o + 7] = m[s + 13]!;
        a[o + 8] = m[s + 2]!;
        a[o + 9] = m[s + 6]!;
        a[o + 10] = m[s + 10]!;
        a[o + 11] = m[s + 14]!;
        a[o + 12] = buf.colors[i * 3]!;
        a[o + 13] = buf.colors[i * 3 + 1]!;
        a[o + 14] = buf.colors[i * 3 + 2]!;
        a[o + 15] = buf.meta[i]!;
      }
      inst.needsUpdate = true;
      g.instanceCount = base + buf.count;
    }
    for (const id of PROP_LAYERS) {
      const mesh = this.props[id];
      const buf = b.layers[id];
      (mesh.instanceMatrix.array as Float32Array).set(buf.matrices.subarray(0, buf.count * 16));
      mesh.instanceMatrix.needsUpdate = true;
      const colors = mesh.instanceColor;
      if (colors) {
        (colors.array as Float32Array).set(buf.colors.subarray(0, buf.count * 3));
        colors.needsUpdate = true;
      }
      mesh.count = buf.count;
    }
    this.crateShadow.count = this.props.crates.count;
    const g = this.reliefGeometry;
    const position = g.getAttribute("position") as BufferAttribute;
    const normal = g.getAttribute("normal") as BufferAttribute;
    const index = g.getIndex()!;
    (position.array as Float32Array).set(b.reliefPositions.subarray(0, b.reliefVertices * 3));
    (normal.array as Float32Array).set(b.reliefNormals.subarray(0, b.reliefVertices * 3));
    (index.array as Uint16Array).set(b.reliefIndices.subarray(0, b.reliefIndexCount));
    position.needsUpdate = true;
    normal.needsUpdate = true;
    index.needsUpdate = true;
    g.setDrawRange(0, b.reliefIndexCount);
    this.site = site;
  }

  info(): WorksiteScatterInfo {
    const L = this.staging.layers;
    let triangles = this.staging.reliefIndexCount / 3;
    for (const id of SCATTER_LAYERS) triangles += L[id].count * this.trisPer[id];
    return {
      site: this.site,
      pebbles: L.pebbles.count,
      cobbles: L.cobbles.count,
      boulders: L.boulders.count,
      tors: L.tors.count,
      markers: L.markers.count,
      crates: L.crates.count,
      lamps: L.lamps.count,
      beacons: L.beacons.count,
      craters: this.staging.craters,
      triangles: Math.round(triangles),
      buildMs: Math.round(this.lastBuildMs * 100) / 100,
      sliceMs: Math.round(this.sliceMs * 100) / 100,
    };
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const id of PROP_LAYERS) this.props[id].dispose();
    for (const g of this.geometries) g.dispose();
    this.reliefGeometry.dispose();
    this.rock.dispose();
    this.hardware.dispose();
    this.reliefCaster.dispose();
  }
}
