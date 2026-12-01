// Persistent trampled-trail layer (M3-W2-T04; visual-target VT-M3-08: "old prints bake into trampled detail instead of
// vanishing at the ring edge"). The fine marks ring (marks-ring.ts) holds crisp prints for 30-120 s inside a ~36 m window;
// this is its low-resolution, long-lived companion:
//
//   - every print / wheel segment is also RECORDED (a few floats) in a fixed circular queue;
//   - once a record is older than TRAIL_BAKE_DELAY_S it is BAKED: stamped as a soft capsule with ADDITIVE blending into a
//     toroidal RGBA8 render target (R = trampled density, saturating at 1) in a batched pass every TRAIL_BAKE_INTERVAL_S;
//   - the target covers TRAIL_SIZE_PX x TRAIL_TEXEL_M = 256 m around the player. When the player walks TRAIL_REANCHOR_M
//     the texels that enter the window are cleared (the same toroidal trick as the marks ring), which evicts the farthest
//     trail first: eviction by distance from the player, no per-region bookkeeping. Records that fall outside the window at
//     bake time are dropped;
//   - hard memory cap: one 512 x 512 RGBA8 target (1 MiB) + a 4096-record queue (~130 KB), both fixed at construction.
//
// Shading (`wrap`) decorates a mask source like the marks do: on dust it depresses the surface a little (broad, gentle
// normal slope, "worn path" under a low sun); on clean ground it adds polish (compaction sheen). It never touches the
// grime value. 4 extra fetches of a 1 MiB texture, behind `TRAIL_ENABLED`. A frame with nothing to bake and no re-anchor
// issues no GPU pass. Allocation-free per frame.

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are built untyped, as in the material */
type TslNode = any;

import {
  AddEquation,
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InterpolationSamplingType,
  LinearFilter,
  Mesh,
  NodeMaterial,
  NoColorSpace,
  OneFactor,
  OrthographicCamera,
  RenderTarget,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  SrcAlphaFactor,
  SrcColorFactor,
  UnsignedByteType,
  Vector2,
  ZeroFactor,
  type Texture,
  type WebGPURenderer,
} from "three/webgpu";
import {
  Discard,
  Fn,
  abs,
  attribute,
  clamp,
  dot,
  float,
  floor,
  length,
  max,
  min,
  mix,
  positionGeometry,
  select,
  smoothstep,
  texture,
  uniform,
  varying,
  vec2,
  vec4,
} from "three/tsl";
import type { MaskTapSource, MaskTaps } from "../../materials";
import { DUST_LAYER_DEPTH_M } from "../../materials/regolith-constants";

/** Master switch (false: no queue, no target, no extra fetches). */
export const TRAIL_ENABLED = true;
/** Target edge in texels and texel edge in metres: 512 x 0.5 m = 256 m window. */
export const TRAIL_SIZE_PX = 512;
export const TRAIL_TEXEL_M = 0.5;
/** Hard memory cap of the trail target (RGBA8). */
export const TRAIL_MEMORY_BYTES = TRAIL_SIZE_PX * TRAIL_SIZE_PX * 4;
/** Records older than this are baked (s). The fine ring still shows the print for 30-120 s: no visible double-up. */
export const TRAIL_BAKE_DELAY_S = 12;
/** Minimum time between bake passes (s); batches the pass cost. */
export const TRAIL_BAKE_INTERVAL_S = 0.5;
/** Record queue capacity (a full queue drops the oldest record). */
export const TRAIL_QUEUE_CAPACITY = 4096;
/** Stamp instances one bake pass can hold (wrapped copies included). */
export const TRAIL_MAX_INSTANCES = 256;
/** Baked capsule half width floor (m): at least ~1 texel so a single print is not lost between texels. */
export const TRAIL_MIN_HW_M = 0.45;
/** The window re-anchors (one clear pass) when the focus is this fraction of the side from the anchor. */
export const TRAIL_REANCHOR_FRACTION = 1 / 12;
/** Density at which the shading saturates (R is 0..1; a few passes over the same line reach it). */
export const TRAIL_SATURATION = 0.55;
/** Surface depression at full trampling on dust (m) and the polish added on clean ground. */
export const TRAIL_DEPTH_M = 0.03;
export const TRAIL_POLISH = 0.28;
/** Fade of the trail shading over the window edge (m). */
export const TRAIL_EDGE_FADE_M = 28;
/** Texture fetches the trail adds to a ground fragment. */
export const TRAIL_FETCHES = 4;
/** Height per unit of mask `r` in the regolith material (`layerGain` default 0.7 x the dust layer depth). */
const MATERIAL_HEIGHT_PER_R = 0.7 * DUST_LAYER_DEPTH_M;

const FLOATS = 5; // x0 z0 x1 z1 weight
const MAX_PER_PASS = TRAIL_MAX_INSTANCES;

function passMaterial(): NodeMaterial {
  const m = new NodeMaterial();
  m.blending = CustomBlending;
  m.depthTest = false;
  m.depthWrite = false;
  m.side = DoubleSide;
  m.toneMapped = false;
  m.fog = false;
  m.lights = false;
  return m;
}

function passScene(mesh: Mesh): Scene {
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  const scene = new Scene();
  scene.matrixAutoUpdate = false;
  scene.matrixWorldAutoUpdate = false;
  scene.add(mesh);
  return scene;
}

function wrapPos(v: number, m: number): number {
  const r = v % m;
  return r < 0 ? r + m : r;
}

export class DustTrailRing {
  readonly target: RenderTarget;
  readonly sizePx = TRAIL_SIZE_PX;
  readonly texelM = TRAIL_TEXEL_M;
  readonly sideM = TRAIL_SIZE_PX * TRAIL_TEXEL_M;
  /** Records taken, baked and dropped (queue overflow or outside the window), clear passes and bake passes. */
  recorded = 0;
  baked = 0;
  dropped = 0;
  reanchors = 0;
  passes = 0;

  // Circular record queue (world metres of the flat worksite; times in seconds).
  private readonly qData = new Float32Array(TRAIL_QUEUE_CAPACITY * FLOATS);
  private readonly qTime = new Float64Array(TRAIL_QUEUE_CAPACITY);
  private qHead = 0;
  private qCount = 0;

  // Per-instance arrays (texel space): rect, segment, params (hw, weight).
  private readonly aRect = new Float32Array(MAX_PER_PASS * 4);
  private readonly aSeg = new Float32Array(MAX_PER_PASS * 4);
  private readonly aPar = new Float32Array(MAX_PER_PASS * 4);
  private count = 0;
  private readonly stampGeometry = new InstancedBufferGeometry();
  private readonly stampAttributes: InstancedBufferAttribute[] = [];
  private readonly fullGeometry = new BufferGeometry();
  private readonly stampScene: Scene;
  private readonly clearScene: Scene;
  private readonly materials: NodeMaterial[] = [];
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  private readonly uOff = uniform(new Vector2());
  private readonly uAnchor = uniform(new Vector2());
  private readonly uAnchorRing = uniform(new Vector2());
  private readonly uOldRel = uniform(new Vector2());
  private readonly uWipe = uniform(0);

  private offX = 0;
  private offZ = 0;
  private anchorX = 0;
  private anchorZ = 0;
  private anchored = false;
  private clearPending = false;
  private oldX = 0;
  private oldZ = 0;
  private wipePending = true;
  private bound = false;
  private lastBakeS = -1;
  private readonly reanchorM = this.sideM * TRAIL_REANCHOR_FRACTION;

  constructor() {
    const size = this.sizePx;
    const S = this.sideM;
    const texelM = this.texelM;

    this.target = new RenderTarget(size, size, {
      depthBuffer: false,
      format: RGBAFormat,
      type: UnsignedByteType,
      colorSpace: NoColorSpace,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      generateMipmaps: false,
    });
    this.target.texture.name = "mc:dust-trail-ring";
    this.target.texture.wrapS = RepeatWrapping;
    this.target.texture.wrapT = RepeatWrapping;

    const corner: TslNode = positionGeometry.xy;
    const place = (rect: TslNode) => {
      const p: TslNode = mix(rect.xy, rect.zw, corner);
      return { p, clip: vec4(p.x.div(size).mul(2).sub(1), float(1).sub(p.y.div(size).mul(2)), 0, 1) };
    };
    const flat = (node: TslNode): TslNode => varying(node).setInterpolation(InterpolationSamplingType.FLAT);

    // ---- bake: soft capsules, additive ---------------------------------------------------------------------------
    this.stampGeometry.setAttribute(
      "position",
      new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3),
    );
    this.stampGeometry.setIndex([0, 1, 2, 2, 1, 3]);
    const arrays: [string, Float32Array][] = [
      ["aRect", this.aRect],
      ["aSeg", this.aSeg],
      ["aPar", this.aPar],
    ];
    for (const [name, array] of arrays) {
      const a = new InstancedBufferAttribute(array, 4);
      a.setUsage(DynamicDrawUsage);
      this.stampGeometry.setAttribute(name, a);
      this.stampAttributes.push(a);
    }
    this.stampGeometry.instanceCount = 0;
    const stampMat = passMaterial();
    stampMat.blendEquation = AddEquation;
    stampMat.blendSrc = OneFactor;
    stampMat.blendDst = OneFactor;
    stampMat.blendEquationAlpha = AddEquation;
    stampMat.blendSrcAlpha = ZeroFactor;
    stampMat.blendDstAlpha = OneFactor;
    {
      const placed = place(attribute("aRect", "vec4"));
      stampMat.vertexNode = placed.clip;
      const q: TslNode = varying(placed.p);
      const seg: TslNode = flat(attribute("aSeg", "vec4"));
      const par: TslNode = flat(attribute("aPar", "vec4"));
      const a: TslNode = seg.xy;
      const ab: TslNode = seg.zw.sub(a);
      const len2: TslNode = max(dot(ab, ab), 1e-6);
      const u: TslNode = clamp(dot(q.sub(a), ab).div(len2), 0, 1);
      const d: TslNode = length(q.sub(a.add(ab.mul(u))));
      const f: TslNode = float(1).sub(smoothstep(0, par.x, d));
      stampMat.fragmentNode = Fn(() => {
        Discard(f.lessThanEqual(0));
        return vec4(f.mul(par.y), 0, 0, 0);
      })();
    }
    this.stampScene = passScene(new Mesh(this.stampGeometry, stampMat));
    this.materials.push(stampMat);

    // ---- clear: keep texels that were inside the old window, zero the newly exposed ones --------------------------
    this.fullGeometry.setAttribute(
      "position",
      new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3),
    );
    this.fullGeometry.setIndex([0, 1, 2, 2, 1, 3]);
    const full = place(vec4(0, 0, size, size));
    const clearMat = passMaterial();
    clearMat.blendEquation = AddEquation;
    clearMat.blendSrc = ZeroFactor;
    clearMat.blendDst = SrcColorFactor;
    clearMat.blendEquationAlpha = AddEquation;
    clearMat.blendSrcAlpha = ZeroFactor;
    clearMat.blendDstAlpha = SrcAlphaFactor;
    {
      clearMat.vertexNode = full.clip;
      const p: TslNode = varying(full.p);
      const rc: TslNode = p.mul(texelM);
      const v0: TslNode = rc.sub(this.uAnchorRing);
      const v: TslNode = v0.sub(floor(v0.div(S).add(0.5)).mul(S));
      const rel: TslNode = abs(v.sub(this.uOldRel));
      const inOld: TslNode = rel.x.lessThan(S / 2).and(rel.y.lessThan(S / 2));
      const keep: TslNode = select(inOld.and(this.uWipe.lessThan(0.5)), float(1), float(0));
      clearMat.fragmentNode = vec4(keep, keep, keep, keep);
    }
    this.clearScene = passScene(new Mesh(this.fullGeometry, clearMat));
    this.materials.push(clearMat);
  }

  get texture(): Texture {
    return this.target.texture;
  }

  /** Bytes of GPU memory the trail holds (fixed). */
  get memoryBytes(): number {
    return TRAIL_MEMORY_BYTES;
  }

  /** Records waiting to be baked. */
  get queued(): number {
    return this.qCount;
  }

  /** Decorates a mask source: depression on dust, polish on clean ground. Built once with the material. */
  wrap(inner: MaskTapSource): MaskTapSource {
    const ringTex = this.target.texture;
    const S = this.sideM;
    const e = this.texelM;
    const uOff = this.uOff;
    const uAnchor = this.uAnchor;
    return {
      textures: [...inner.textures, ringTex],
      build: (xz: TslNode): MaskTaps => {
        const t = inner.build(xz);
        const node: TslNode = texture(ringTex);
        const at = (dx: number, dz: number): TslNode =>
          smoothstep(0, TRAIL_SATURATION, node.sample(xz.add(vec2(dx, dz)).add(uOff).div(S)).level(0).x);
        const px: TslNode = at(e, 0);
        const nx: TslNode = at(-e, 0);
        const pz: TslNode = at(0, e);
        const nz: TslNode = at(0, -e);
        const mean: TslNode = px.add(nx).add(pz).add(nz).mul(0.25);
        const rel: TslNode = abs(xz.sub(uAnchor));
        const edge: TslNode = max(rel.x, rel.y);
        const outer = S / 2 - 2 * e;
        const win: TslNode = float(1).sub(smoothstep(outer - TRAIL_EDGE_FADE_M, outer, edge));
        const dusty: TslNode = smoothstep(0.06, 0.35, t.centre.x);
        const kDepth: TslNode = dusty.mul(TRAIL_DEPTH_M).mul(win);
        // Height = -density x depth; slope over +-1 texel.
        const sx: TslNode = nx
          .sub(px)
          .mul(kDepth)
          .div(2 * e);
        const sz: TslNode = nz
          .sub(pz)
          .mul(kDepth)
          .div(2 * e);
        const k = t.stepM / MATERIAL_HEIGHT_PER_R;
        const dX: TslNode = sx.mul(k);
        const dZ: TslNode = sz.mul(k);
        const polish: TslNode = min(t.centre.z.add(mean.mul(float(1).sub(dusty)).mul(TRAIL_POLISH).mul(win)), 1);
        return {
          centre: vec4(t.centre.x, t.centre.y, polish, t.centre.w),
          px: vec4(t.px.x.add(dX), t.px.y, t.px.z, t.px.w),
          nx: vec4(t.nx.x.sub(dX), t.nx.y, t.nx.z, t.nx.w),
          pz: vec4(t.pz.x.add(dZ), t.pz.y, t.pz.z, t.pz.w),
          nz: vec4(t.nz.x.sub(dZ), t.nz.y, t.nz.z, t.nz.w),
          stepM: t.stepM,
          fetches: t.fetches + TRAIL_FETCHES,
        };
      },
    };
  }

  /** The window follows the local player (world metres); re-anchors (one clear pass) past the re-anchor distance. */
  follow(x: number, z: number): void {
    const tm = this.texelM;
    const lim = this.reanchorM;
    if (this.anchored && Math.abs(x - this.anchorX) <= lim && Math.abs(z - this.anchorZ) <= lim) return;
    if (this.anchored && !this.clearPending) {
      this.oldX = this.anchorX;
      this.oldZ = this.anchorZ;
      this.clearPending = true;
    }
    if (!this.anchored) this.wipePending = true;
    const ringX = Math.round((x + this.offX) / tm) * tm;
    const ringZ = Math.round((z + this.offZ) / tm) * tm;
    this.anchorX = ringX - this.offX;
    this.anchorZ = ringZ - this.offZ;
    this.anchored = true;
    this.uAnchor.value.set(this.anchorX, this.anchorZ);
  }

  /** The world origin moved (worksite recentre): world_new = world_old - (dx, dz). Queued records move with it. */
  shiftWorld(dx: number, dz: number): void {
    let ox = this.offX + dx;
    let oz = this.offZ + dz;
    if (Math.abs(ox) > 4096) ox -= Math.round(ox / this.sideM) * this.sideM;
    if (Math.abs(oz) > 4096) oz -= Math.round(oz / this.sideM) * this.sideM;
    this.offX = ox;
    this.offZ = oz;
    this.anchorX -= dx;
    this.anchorZ -= dz;
    this.oldX -= dx;
    this.oldZ -= dz;
    this.uOff.value.set(wrapPos(ox, this.sideM), wrapPos(oz, this.sideM));
    this.uAnchor.value.set(this.anchorX, this.anchorZ);
    const q = this.qData;
    for (let n = 0; n < this.qCount; n++) {
      const o = ((this.qHead + n) % TRAIL_QUEUE_CAPACITY) * FLOATS;
      q[o] = q[o]! - dx;
      q[o + 1] = q[o + 1]! - dz;
      q[o + 2] = q[o + 2]! - dx;
      q[o + 3] = q[o + 3]! - dz;
    }
  }

  /** Records a print / wheel segment (world metres) with trample `weight` (density added at the capsule axis, 0..1). */
  record(x0: number, z0: number, x1: number, z1: number, weight: number, nowS: number): void {
    if (!this.anchored || weight <= 0) return;
    let slot: number;
    if (this.qCount >= TRAIL_QUEUE_CAPACITY) {
      // Full: overwrite the oldest record (bounded memory beats completeness).
      slot = this.qHead;
      this.qHead = (this.qHead + 1) % TRAIL_QUEUE_CAPACITY;
      this.dropped++;
    } else {
      slot = (this.qHead + this.qCount) % TRAIL_QUEUE_CAPACITY;
      this.qCount++;
    }
    const o = slot * FLOATS;
    const q = this.qData;
    q[o] = x0;
    q[o + 1] = z0;
    q[o + 2] = x1;
    q[o + 3] = z1;
    q[o + 4] = weight;
    this.qTime[slot] = nowS;
    this.recorded++;
  }

  /** Renderer created or recreated: wipes the target and creates both pipelines now (zero-area instance). */
  prepare(renderer: WebGPURenderer): void {
    this.bound = true;
    this.wipePending = true;
    this.count = 0;
    this.emit(0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0);
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    this.runClear(renderer);
    this.runStamps(renderer);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    // The renderer was recreated: the baked trail is gone with the target, so the queue restarts too.
    this.qHead = 0;
    this.qCount = 0;
  }

  /** Clear on re-anchor, bake of old records. Issues no pass when there is nothing to do. */
  flush(renderer: WebGPURenderer, nowS: number): void {
    if (!this.bound) return;
    const doClear = this.wipePending || this.clearPending;
    let doBake = false;
    if (this.qCount > 0 && nowS - this.lastBakeS >= TRAIL_BAKE_INTERVAL_S) {
      doBake = nowS - this.qTime[this.qHead]! >= TRAIL_BAKE_DELAY_S;
    }
    if (!doClear && !doBake) return;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    if (doClear) this.runClear(renderer);
    if (doBake) {
      this.lastBakeS = nowS;
      this.drain(nowS);
      if (this.count > 0) this.runStamps(renderer);
    }
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  /** Pops records older than the delay into stamp instances (at most one pass worth). */
  private drain(nowS: number): void {
    this.count = 0;
    const q = this.qData;
    while (this.qCount > 0 && this.count + 4 <= MAX_PER_PASS) {
      const slot = this.qHead;
      if (nowS - this.qTime[slot]! < TRAIL_BAKE_DELAY_S) break;
      this.qHead = (this.qHead + 1) % TRAIL_QUEUE_CAPACITY;
      this.qCount--;
      const o = slot * FLOATS;
      this.bake(q[o]!, q[o + 1]!, q[o + 2]!, q[o + 3]!, q[o + 4]!);
    }
  }

  private bake(x0: number, z0: number, x1: number, z1: number, weight: number): void {
    const tm = this.texelM;
    const hwM = TRAIL_MIN_HW_M;
    const lim = this.sideM / 2 - hwM - 3 * tm;
    const ax = this.anchorX;
    const az = this.anchorZ;
    if (Math.abs(x0 - ax) > lim || Math.abs(z0 - az) > lim || Math.abs(x1 - ax) > lim || Math.abs(z1 - az) > lim) {
      this.dropped++;
      return;
    }
    const size = this.sizePx;
    const tx0 = wrapPos(x0 + this.offX, this.sideM) / tm;
    const tz0 = wrapPos(z0 + this.offZ, this.sideM) / tm;
    const tx1 = tx0 + (x1 - x0) / tm;
    const tz1 = tz0 + (z1 - z0) / tm;
    const hw = hwM / tm;
    const pad = hw + 1;
    const minX = Math.min(tx0, tx1) - pad;
    const maxX = Math.max(tx0, tx1) + pad;
    const minZ = Math.min(tz0, tz1) - pad;
    const maxZ = Math.max(tz0, tz1) + pad;
    const sx = minX < 0 ? size : maxX > size ? -size : 0;
    const sz = minZ < 0 ? size : maxZ > size ? -size : 0;
    this.baked++;
    this.emit(0, 0, minX, minZ, maxX, maxZ, tx0, tz0, tx1, tz1, hw, weight);
    if (sx !== 0) this.emit(sx, 0, minX, minZ, maxX, maxZ, tx0, tz0, tx1, tz1, hw, weight);
    if (sz !== 0) this.emit(0, sz, minX, minZ, maxX, maxZ, tx0, tz0, tx1, tz1, hw, weight);
    if (sx !== 0 && sz !== 0) this.emit(sx, sz, minX, minZ, maxX, maxZ, tx0, tz0, tx1, tz1, hw, weight);
  }

  private emit(
    sx: number,
    sz: number,
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    tx0: number,
    tz0: number,
    tx1: number,
    tz1: number,
    hw: number,
    weight: number,
  ): void {
    const i = this.count;
    if (i >= MAX_PER_PASS) return;
    const o = i * 4;
    this.aRect[o] = minX + sx;
    this.aRect[o + 1] = minZ + sz;
    this.aRect[o + 2] = maxX + sx;
    this.aRect[o + 3] = maxZ + sz;
    this.aSeg[o] = tx0 + sx;
    this.aSeg[o + 1] = tz0 + sz;
    this.aSeg[o + 2] = tx1 + sx;
    this.aSeg[o + 3] = tz1 + sz;
    this.aPar[o] = hw;
    this.aPar[o + 1] = weight;
    this.aPar[o + 2] = 0;
    this.aPar[o + 3] = 0;
    this.count = i + 1;
  }

  private runClear(renderer: WebGPURenderer): void {
    const S = this.sideM;
    this.uWipe.value = this.wipePending ? 1 : 0;
    this.uAnchorRing.value.set(wrapPos(this.anchorX + this.offX, S), wrapPos(this.anchorZ + this.offZ, S));
    this.uOldRel.value.set(this.oldX - this.anchorX, this.oldZ - this.anchorZ);
    renderer.render(this.clearScene, this.camera);
    if (!this.wipePending) this.reanchors++;
    this.wipePending = false;
    this.clearPending = false;
    this.passes++;
  }

  private runStamps(renderer: WebGPURenderer): void {
    this.stampGeometry.instanceCount = this.count;
    for (const a of this.stampAttributes) a.needsUpdate = true;
    renderer.render(this.stampScene, this.camera);
    this.count = 0;
    this.passes++;
  }

  dispose(): void {
    this.target.dispose();
    this.stampGeometry.dispose();
    this.fullGeometry.dispose();
    for (const m of this.materials) m.dispose();
  }
}
