// Sparks and cold gas, GPU half (M1-W6-T03): ONE instanced draw of camera-facing quads for every particle of a
// `SparkPool`. Unlit, additive, depth-tested, no depth write, no compute (WebGPU and WebGL2 alike): the position is the
// closed form of `spark-pool.ts` evaluated per vertex from the launch attributes, so only new slots upload.
//
// Look: sparks are velocity-stretched hot specks with a whitened core (emissive: they may bloom); gas is a soft round
// puff that grows from size0 to size1 and fades out (radiance kept under the bloom threshold). Never below
// MIN_SPARK_PX on screen. The mesh is hidden while nothing is alive (zero cost while idle).
//
// NOT visually verified: authored without a GPU; brightness lives in the emission presets.

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

import {
  attribute,
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldMatrix,
  float,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  positionGeometry,
  pow,
  select,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  AdditiveBlending,
  BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  type Object3D,
  type WebGPURenderer,
} from "three/webgpu";
import { GRAIN_G } from "../grains/grain-pool";
import { SPARK_STRIDE, SparkPool } from "./spark-pool";

/** Minimum on-screen particle diameter (output px). */
export const MIN_SPARK_PX = 1.5;

export interface SparkLayerOptions {
  readonly capacity?: number;
  readonly seed?: number;
  /** Use this pool instead of a new one (e.g. one owned by a three-free rig). */
  readonly pool?: SparkPool;
}

/** Live layers, for the pipeline warm-up switch (`setSparkWarmup`). */
const liveLayers = new Set<SparkLayer>();
let sparkWarming = false;

/**
 * Pipeline warm-up source (the visuals module registers it with render `addWarmupSource`): while active every spark
 * layer draws one instance even when idle, so its pipeline is built during warm-up instead of on the first burst
 * (perf pass 2026-11-19: `mc:hop-plumes` built 2 pipelines on the first hop, both backends).
 */
export function setSparkWarmup(active: boolean): void {
  sparkWarming = active;
  for (const layer of liveLayers) layer.applyWarmup();
}

export class SparkLayer {
  readonly pool: SparkPool;
  readonly mesh: Mesh;
  readonly material: MeshBasicNodeMaterial;
  readonly stats = { uploads: 0, uploadedSparks: 0 };

  private readonly geometry: InstancedBufferGeometry;
  private readonly attrs: InstancedBufferAttribute[];
  private readonly timeU = uniform(0);
  private readonly heightPxU = uniform(720);
  private readonly range = { start: 0, count: 0 };

  constructor(options: SparkLayerOptions = {}) {
    this.pool = options.pool ?? new SparkPool(options.capacity ?? 512, options.seed ?? 3);
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute(
      "position",
      new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3),
    );
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const p0 = new InstancedBufferAttribute(this.pool.p0, SPARK_STRIDE);
    const v0 = new InstancedBufferAttribute(this.pool.v0, SPARK_STRIDE);
    const col = new InstancedBufferAttribute(this.pool.col, SPARK_STRIDE);
    const shape = new InstancedBufferAttribute(this.pool.shape, SPARK_STRIDE);
    this.attrs = [p0, v0, col, shape];
    // No DynamicDrawUsage (perf pass 2026-11-20): three r187 re-uploads a dynamic attribute on every render call. Every
    // pool write marks its slot dirty and `sync` flags the range (needsUpdate + addUpdateRange).
    geometry.setAttribute("aSparkP0", p0);
    geometry.setAttribute("aSparkV0", v0);
    geometry.setAttribute("aSparkCol", col);
    geometry.setAttribute("aSparkShape", shape);
    geometry.instanceCount = 0;
    this.geometry = geometry;
    this.material = this.buildMaterial();
    const mesh = new Mesh(geometry, this.material);
    mesh.name = "mc:sparks";
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 12;
    mesh.visible = false;
    this.mesh = mesh;
    liveLayers.add(this);
    this.applyWarmup();
  }

  private buildMaterial(): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial();
    m.name = "mc:sparks";
    m.transparent = true;
    m.depthWrite = false;
    m.blending = AdditiveBlending;
    const p0: TslNode = attribute("aSparkP0", "vec4");
    const v0: TslNode = attribute("aSparkV0", "vec4");
    const col: TslNode = attribute("aSparkCol", "vec4");
    const shape: TslNode = attribute("aSparkShape", "vec4");
    const corner: TslNode = positionGeometry.xy;
    const t: TslNode = this.timeU;
    const camWorld: TslNode = cameraWorldMatrix;
    const camView: TslNode = cameraViewMatrix;
    const camProj: TslNode = cameraProjectionMatrix;
    const model: TslNode = modelWorldMatrix;
    const modelInv: TslNode = modelWorldMatrixInverse;

    const age: TslNode = t.sub(p0.w);
    const life: TslNode = max(v0.w, 1e-3);
    const alive = age.greaterThanEqual(0).and(age.lessThan(life));
    const a: TslNode = min(max(age, 0), life);
    const u: TslNode = a.div(life);
    const g: TslNode = float(GRAIN_G).mul(shape.z);
    const center = p0.xyz.add(v0.xyz.mul(a)).add(vec3(0, g.mul(a).mul(a).mul(-0.5), 0));
    const vel = vec3(v0.x, v0.y.sub(g.mul(a)), v0.z);
    const oneMinusU: TslNode = float(1).sub(u);
    const grow = float(1).sub(oneMinusU.mul(oneMinusU));
    const size = mix(shape.x, shape.y, grow);

    const right = camWorld.element(0).xyz;
    const up = camWorld.element(1).xyz;
    const velW = model.mul(vec4(vel, 0)).xyz;
    const sv = vec2(velW.dot(right), velW.dot(up));
    const svLen = length(sv);
    const dir = select(svLen.greaterThan(1e-4), sv.div(max(svLen, 1e-4)), vec2(1, 0));
    const perp = vec2(dir.y.negate(), dir.x);

    const centerView = camView.mul(model).mul(vec4(center, 1));
    const depth = max(centerView.z.negate(), 0.05);
    const pxPerM = camProj.element(1).y.mul(this.heightPxU).mul(0.5).div(depth);
    const radius = max(size, float(MIN_SPARK_PX * 0.5).div(pxPerM));
    const halfLen = radius.add(svLen.mul(shape.w).mul(0.5));
    const offs = dir.mul(corner.x).mul(halfLen).add(perp.mul(corner.y).mul(radius));
    const offsetW = right.mul(offs.x).add(up.mul(offs.y));
    const offsetL = modelInv.mul(vec4(offsetW, 0)).xyz;
    m.positionNode = select(alive, center.add(offsetL), vec3(0, -1e4, 0));

    // Fragment: soft round falloff; sparks (stretched) get a white-hot core; everything fades over its life.
    const q: TslNode = varying(corner, "v_mcSparkCorner");
    const fade: TslNode = varying(pow(oneMinusU, 1.5), "v_mcSparkFade");
    const isSpark: TslNode = varying(select(shape.w.greaterThan(0), float(1), float(0)), "v_mcSparkHot");
    const tint: TslNode = varying(col, "v_mcSparkCol");
    const r2: TslNode = q.dot(q);
    const fall0: TslNode = float(1).sub(r2).clamp(0, 1);
    const falloff: TslNode = fall0.mul(fall0);
    const hot = falloff.mul(falloff).mul(isSpark).mul(0.6);
    const rgb = mix(tint.xyz, vec3(1, 1, 1), hot)
      .mul(tint.w)
      .mul(fade)
      .mul(falloff);
    m.colorNode = vec4(rgb, 1);
    return m;
  }

  private warmBumped = false;

  /** Shows one instance while a warm-up runs (see `setSparkWarmup`); restores the idle state after it. */
  applyWarmup(): void {
    if (sparkWarming) {
      this.mesh.visible = true;
      if (this.geometry.instanceCount === 0) {
        this.geometry.instanceCount = 1;
        this.warmBumped = true;
      }
    } else if (this.warmBumped) {
      this.warmBumped = false;
      if (!this.pool.busy) {
        this.geometry.instanceCount = 0;
        this.mesh.visible = false;
      }
    }
  }

  attachTo(parent: Object3D): void {
    parent.add(this.mesh);
  }

  /** Advances the pool clock by `dt`, then uploads and shows / hides (see `sync`). */
  update(dt: number, renderer: WebGPURenderer | null): void {
    this.pool.advance(dt);
    this.sync(renderer);
  }

  /** Uploads the slots written since the last call and shows the mesh only while particles live. No clock advance. */
  sync(renderer: WebGPURenderer | null): void {
    const pool = this.pool;
    const busy = pool.busy;
    this.mesh.visible = busy || sparkWarming;
    if (!busy) return;
    this.timeU.value = pool.time;
    if (renderer !== null) this.heightPxU.value = renderer.domElement.height || 720;
    const range = this.range;
    if (pool.takeDirty(range)) {
      const s = range.start * SPARK_STRIDE;
      const c = range.count * SPARK_STRIDE;
      for (const attr of this.attrs) {
        attr.clearUpdateRanges();
        attr.addUpdateRange(s, c);
        attr.needsUpdate = true;
      }
      this.stats.uploads++;
      this.stats.uploadedSparks += range.count;
    }
    this.geometry.instanceCount = pool.used;
  }

  dispose(): void {
    liveLayers.delete(this);
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
