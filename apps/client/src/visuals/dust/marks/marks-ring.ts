// Footprint / wheel-track ring (M1-W5-T05; world-and-dust-simulation.md 7.5-7.6: "ring, not decals"). One toroidal
// RGBA8 render target in the flat worksite's tangent plane, centred on the local player, plus three tiny passes:
//   stamp  instanced capsules (boot prints, wheel-track segments, drum band) with MAX blending of R and G and the
//          print heading overwritten into A (fragments outside the capsule are discarded);
//   clear  only when the ring re-anchors (the player walked REANCHOR_M): multiplies by 0 every texel that enters the
//          window and was not in it before (toroidal strips), keeps the rest;
//   fade   once per second while marks live: subtractive with stochastic rounding (7.6 "fade arithmetic"), R by
//          255 / grime lifetime codes, G by 255 / 30 s codes.
// Channels: R grime print depth (1 = MARK_GRIME_DEPTH_M), G clean-ground compaction (1 = MARK_CLEAN_DEPTH_M), B unused,
// A heading of the last print (0..1 = 0..2 pi, for the procedural tread lugs).
//
// Shading: `wrap(inner)` decorates the regolith material's mask source (the dust atlas lookup). The marks never touch
// the centre tap's grime value, so presence, thickness and albedo stay the dust's own (a print is never mistaken for
// cleaning). They only add a height slope to the four neighbour taps (normal only) and, on clean ground, a little
// polish (compaction sheen). The depth is weighted by the dust under the fragment: grime prints vanish when the dust is
// cleaned away, clean-ground compaction shows only where the ground is clean. 5 fetches of one extra texture.
//
// A frame with no stamp, no re-anchor and no live marks issues no pass. Allocation-free per frame.

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL node graphs are built untyped, as in the material */
type TslNode = any;

import {
  AddEquation,
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InterpolationSamplingType,
  LinearFilter,
  MaxEquation,
  Mesh,
  NodeMaterial,
  NoColorSpace,
  OneFactor,
  OrthographicCamera,
  RenderTarget,
  RepeatWrapping,
  ReverseSubtractEquation,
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
  If,
  abs,
  attribute,
  clamp,
  cos,
  dot,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  positionGeometry,
  select,
  sin,
  smoothstep,
  texture,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { MaskTapSource, MaskTaps } from "../../materials";
import { DUST_LAYER_DEPTH_M } from "../../materials/regolith-constants";

/** Stamp instances one frame can hold (wrapped copies included: a stamp near the torus edge costs up to 4). */
export const MARKS_MAX_INSTANCES = 256;
/** Print depth at R = 1 (a wheel track; boot prints stamp R = 0.75, i.e. 1.5 cm). */
export const MARK_GRIME_DEPTH_M = 0.02;
/** Compaction depth on clean ground at G = 1 (faint on purpose; 0 turns clean-ground prints off). */
export const MARK_CLEAN_DEPTH_M = 0.003;
/** Clean-ground compaction fades out in this many seconds (7.6, every preset). */
export const MARK_CLEAN_LIFETIME_S = 30;
/** Polish added by full compaction on clean ground (smoother, a faint sheen). */
export const MARK_CLEAN_POLISH = 0.3;
/** Marks fade out over this band at the ring edge (m; 7.5 cross-fade). */
export const MARK_EDGE_FADE_M = 2;
/** Print wall width (m): the depth ramps in over this across the capsule edge (at least one ring texel). */
export const MARK_WALL_M = 0.02;
/** Tread lugs: pitch along the print heading (m) and their slope amplitude. */
const LUG_PITCH_M = 0.03;
const LUG_SLOPE = 0.35;
/**
 * Height per unit of mask `r` in the regolith material (its `layerGain` default 0.7 x the dust layer depth). The marks
 * inject their slope through the neighbour taps' `r`, so they divide by this. If the material's `layerGain` uniform is
 * changed, the marks' depth scales with it.
 */
const MATERIAL_HEIGHT_PER_R = 0.7 * DUST_LAYER_DEPTH_M;
/** Texture fetches the marks add to a ground fragment. */
export const MARKS_FETCHES = 5;

export interface DustMarksRingOptions {
  /** Ring edge in texels (quality `dust.ring.sizePx`). */
  readonly sizePx: number;
  /** Texel edge in metres (quality `dust.ring.texelCm` / 100). */
  readonly texelM: number;
  /** Lifetime of grime prints (s; quality `dust.footprintLifetimeS`). */
  readonly grimeLifetimeS: number;
  /**
   * Low (perf pass 2026-11-19: `marks=0` measured about 5.7 ms of a 32 ms UHD 620 GPU frame): the print slope takes
   * forward differences from 3 ring fetches (centre, +x, +z) instead of central differences from 5.
   */
  readonly lite?: boolean;
}

/** Dave Hoskins hash (no sin()). */
const hash12 = (p: TslNode): TslNode => {
  const p3: TslNode = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  const q: TslNode = p3.add(dot(p3, p3.yzx.add(33.33)));
  return fract(q.x.add(q.y).mul(q.z));
};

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

/** Floor modulo (always in [0, m)). */
function wrapPos(v: number, m: number): number {
  const r = v % m;
  return r < 0 ? r + m : r;
}

export class DustMarksRing {
  readonly target: RenderTarget;
  readonly sizePx: number;
  readonly texelM: number;
  readonly sideM: number;
  readonly grimeLifetimeS: number;
  /** Passes issued so far (stamp, clear, fade). */
  passes = 0;
  /** Stamps queued this frame (instances, wrapped copies included) and in all. */
  count = 0;
  stamps = 0;
  /** Stamps dropped: outside the window or over the per-frame capacity. */
  dropped = 0;
  /** Re-anchors (clear passes) so far. */
  reanchors = 0;

  // Per-instance arrays (texel space): rect x0 y0 x1 y1; segment a.x a.y b.x b.y; par hw waist r g; ext heading ramp.
  private readonly aRect = new Float32Array(MARKS_MAX_INSTANCES * 4);
  private readonly aSeg = new Float32Array(MARKS_MAX_INSTANCES * 4);
  private readonly aPar = new Float32Array(MARKS_MAX_INSTANCES * 4);
  private readonly aExt = new Float32Array(MARKS_MAX_INSTANCES * 4);
  private readonly stampGeometry = new InstancedBufferGeometry();
  private readonly stampAttributes: InstancedBufferAttribute[] = [];
  private readonly fullGeometry = new BufferGeometry();
  private readonly stampScene: Scene;
  private readonly clearScene: Scene;
  private readonly fadeScene: Scene;
  private readonly materials: NodeMaterial[] = [];
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // Uniforms.
  private readonly uOff = uniform(new Vector2());
  private readonly uAnchor = uniform(new Vector2());
  private readonly uAnchorRing = uniform(new Vector2());
  private readonly uOldRel = uniform(new Vector2());
  private readonly uWipe = uniform(0);
  private readonly uDecR = uniform(0);
  private readonly uDecG = uniform(0);
  private readonly uSeed = uniform(0);
  /** 1 while any mark can still be in the ring (a stamp this frame or within its lifetime), else 0: the ground skips the ring. */
  private readonly uLive = uniform(0);

  // Window state (world metres of the flat worksite; ring metres = world + off).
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
  private lastFadeS = -1;
  private liveUntilS = -1;
  private seed = 0;

  private readonly lite: boolean;

  constructor(options: DustMarksRingOptions) {
    this.lite = options.lite === true;
    const size = Math.max(64, Math.round(options.sizePx));
    this.sizePx = size;
    this.texelM = options.texelM;
    this.sideM = size * options.texelM;
    this.grimeLifetimeS = Math.max(1, options.grimeLifetimeS);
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
    this.target.texture.name = "mc:dust-marks-ring";
    this.target.texture.wrapS = RepeatWrapping;
    this.target.texture.wrapT = RepeatWrapping;

    const corner: TslNode = positionGeometry.xy;
    /** Clip position of a quad corner whose rectangle is in texels (row 0 on top, as the dust replay pass). */
    const place = (rect: TslNode) => {
      const p: TslNode = mix(rect.xy, rect.zw, corner);
      return { p, clip: vec4(p.x.div(size).mul(2).sub(1), float(1).sub(p.y.div(size).mul(2)), 0, 1) };
    };
    const flat = (node: TslNode): TslNode => varying(node).setInterpolation(InterpolationSamplingType.FLAT);

    // ---- stamp: capsules, MAX on colour, A (heading) overwritten -------------------------------------------------
    this.stampGeometry.setAttribute(
      "position",
      new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3),
    );
    this.stampGeometry.setIndex([0, 1, 2, 2, 1, 3]);
    const arrays: [string, Float32Array][] = [
      ["aRect", this.aRect],
      ["aSeg", this.aSeg],
      ["aPar", this.aPar],
      ["aExt", this.aExt],
    ];
    for (const [name, array] of arrays) {
      const a = new InstancedBufferAttribute(array, 4);
      // Static usage: runStamps sets needsUpdate (r187 re-uploads a dynamic attribute on every render call).
      this.stampGeometry.setAttribute(name, a);
      this.stampAttributes.push(a);
    }
    this.stampGeometry.instanceCount = 0;
    const stampMat = passMaterial();
    stampMat.blendEquation = MaxEquation;
    stampMat.blendSrc = OneFactor;
    stampMat.blendDst = OneFactor;
    stampMat.blendEquationAlpha = AddEquation;
    stampMat.blendSrcAlpha = OneFactor;
    stampMat.blendDstAlpha = ZeroFactor;
    {
      const placed = place(attribute("aRect", "vec4"));
      stampMat.vertexNode = placed.clip;
      const q: TslNode = varying(placed.p);
      const seg: TslNode = flat(attribute("aSeg", "vec4"));
      const par: TslNode = flat(attribute("aPar", "vec4"));
      const ext: TslNode = flat(attribute("aExt", "vec4"));
      const a: TslNode = seg.xy;
      const ab: TslNode = seg.zw.sub(a);
      const len2: TslNode = max(dot(ab, ab), 1e-6);
      const u: TslNode = clamp(dot(q.sub(a), ab).div(len2), 0, 1);
      const d: TslNode = length(q.sub(a.add(ab.mul(u))));
      // Waist (boot arch): the half width narrows towards the middle of the segment.
      const hw: TslNode = par.x.mul(float(1).sub(par.y.mul(sin(u.mul(Math.PI)))));
      const cov: TslNode = clamp(hw.sub(d).div(ext.y).add(0.5), 0, 1);
      stampMat.fragmentNode = Fn(() => {
        Discard(cov.lessThanEqual(0));
        return vec4(cov.mul(par.z), cov.mul(par.w), 0, ext.x);
      })();
    }
    const stampMesh = new Mesh(this.stampGeometry, stampMat);
    this.stampScene = passScene(stampMesh);
    this.materials.push(stampMat);

    // ---- full-target quad shared by clear and fade ---------------------------------------------------------------
    this.fullGeometry.setAttribute(
      "position",
      new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3),
    );
    this.fullGeometry.setIndex([0, 1, 2, 2, 1, 3]);
    const full = place(vec4(0, 0, size, size));

    // ---- clear: keep (1) texels that were inside the old window, zero the newly exposed ones ----------------------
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
      // Texel position relative to the new anchor, unwrapped into [-S/2, S/2).
      const v: TslNode = v0.sub(floor(v0.div(S).add(0.5)).mul(S));
      const rel: TslNode = abs(v.sub(this.uOldRel));
      const inOld: TslNode = rel.x.lessThan(S / 2).and(rel.y.lessThan(S / 2));
      const keep: TslNode = select(inOld.and(this.uWipe.lessThan(0.5)), float(1), float(0));
      clearMat.fragmentNode = vec4(keep, keep, keep, keep);
    }
    this.clearScene = passScene(new Mesh(this.fullGeometry, clearMat));
    this.materials.push(clearMat);

    // ---- fade: dst - (floor(rate) + [hash < fract(rate)]) / 255, alpha untouched ------------------------------------
    const fadeMat = passMaterial();
    fadeMat.blendEquation = ReverseSubtractEquation;
    fadeMat.blendSrc = OneFactor;
    fadeMat.blendDst = OneFactor;
    fadeMat.blendEquationAlpha = ReverseSubtractEquation;
    fadeMat.blendSrcAlpha = OneFactor;
    fadeMat.blendDstAlpha = OneFactor;
    {
      fadeMat.vertexNode = full.clip;
      const t: TslNode = floor(varying(full.p));
      const h1: TslNode = hash12(t.add(vec2(this.uSeed.mul(17.13), this.uSeed.mul(5.71))));
      const h2: TslNode = hash12(t.yx.add(vec2(this.uSeed.mul(3.37), this.uSeed.mul(11.9)).add(91.7)));
      const dr: TslNode = floor(this.uDecR).add(select(h1.lessThan(fract(this.uDecR)), float(1), float(0)));
      const dg: TslNode = floor(this.uDecG).add(select(h2.lessThan(fract(this.uDecG)), float(1), float(0)));
      fadeMat.fragmentNode = vec4(dr.div(255), dg.div(255), 0, 0);
    }
    this.fadeScene = passScene(new Mesh(this.fullGeometry, fadeMat));
    this.materials.push(fadeMat);
  }

  get texture(): Texture {
    return this.target.texture;
  }

  /** Window anchor (world metres of the flat worksite); NaN before the first `follow`. */
  get anchorWorldX(): number {
    return this.anchored ? this.anchorX : Number.NaN;
  }
  get anchorWorldZ(): number {
    return this.anchored ? this.anchorZ : Number.NaN;
  }

  /**
   * Decorates a mask source (the dust atlas lookup) with the marks: same taps, slope added to the neighbours, polish
   * added to the centre on clean ground. Built once with the material.
   */
  wrap(inner: MaskTapSource): MaskTapSource {
    const ringTex = this.target.texture;
    const S = this.sideM;
    const e = this.texelM;
    const uOff = this.uOff;
    const uAnchor = this.uAnchor;
    const uLive = this.uLive;
    return {
      textures: [...inner.textures, ringTex],
      build: (xz: TslNode): MaskTaps => {
        const t = inner.build(xz);
        const node: TslNode = texture(ringTex);
        const at = (dx: number, dz: number): TslNode => node.sample(xz.add(vec2(dx, dz)).add(uOff).div(S)).level(0);
        const lite = this.lite;
        const span = lite ? e : 2 * e;
        // Window: outside it the torus holds other places; fade over the edge band.
        const rel: TslNode = abs(xz.sub(uAnchor));
        const edge: TslNode = max(rel.x, rel.y);
        const inner0 = S / 2 - 2 * e;
        // Screen footprint for the lug fade: derivatives stay outside the branch (WGSL derivative uniformity).
        const foot: TslNode = max(fwidth(xz.x), fwidth(xz.y));
        // Dust under the fragment (the atlas centre tap): grime prints on dust, compaction on clean ground.
        const dusty: TslNode = smoothstep(0.06, 0.35, t.centre.x);
        const k = t.stepM / MATERIAL_HEIGHT_PER_R;
        // Ground-shader perf pass (2026-11-20): ONE branch holds every ring fetch and all of the print shading (taps,
        // slope, tread lugs, compaction polish), so pixels outside the window pay one compare; `level(0)` sampling is
        // legal inside it. Result: (slope x, slope z, polish added).
        const marks: TslNode = Fn(() => {
          const out = vec3(0).toVar();
          // No live marks (nothing stamped within the lifetimes): no ring fetch at all (perf pass 2026-11-20).
          If(edge.lessThan(inner0).and(uLive.greaterThan(0.5)), () => {
            const c: TslNode = at(0, 0);
            const px: TslNode = at(e, 0);
            const pz: TslNode = at(0, e);
            const nx: TslNode = lite ? c : at(-e, 0);
            const nz: TslNode = lite ? c : at(0, -e);
            const win: TslNode = float(1).sub(smoothstep(inner0 - MARK_EDGE_FADE_M, inner0, edge));
            const kR: TslNode = dusty.mul(MARK_GRIME_DEPTH_M);
            const kG: TslNode = float(1).sub(dusty).mul(MARK_CLEAN_DEPTH_M);
            const h = (s: TslNode): TslNode => s.x.mul(kR).add(s.y.mul(kG)).negate();
            const sx: TslNode = h(px).sub(h(nx)).div(span);
            const sz: TslNode = h(pz).sub(h(nz)).div(span);
            // Tread lugs across the print (procedural, so the 1-2 cm lug detail does not depend on the ring texel).
            const ang: TslNode = c.w.mul(Math.PI * 2);
            const dir: TslNode = vec2(cos(ang), sin(ang));
            const along: TslNode = dot(xz.add(uOff), dir);
            const lugFade: TslNode = float(1).sub(smoothstep(LUG_PITCH_M * 0.15, LUG_PITCH_M * 0.45, foot));
            const printMask: TslNode = smoothstep(0.35, 0.8, c.x).mul(dusty);
            const lug: TslNode = cos(along.mul((Math.PI * 2) / LUG_PITCH_M))
              .mul(LUG_SLOPE)
              .mul(printMask)
              .mul(lugFade);
            const slope: TslNode = vec2(sx, sz).add(dir.mul(lug)).mul(win.mul(k));
            const polishAdd: TslNode = c.y.mul(float(1).sub(dusty)).mul(MARK_CLEAN_POLISH).mul(win);
            out.assign(vec3(slope.x, slope.y, polishAdd));
          });
          return out;
        })();
        const dX: TslNode = marks.x;
        const dZ: TslNode = marks.y;
        const polish: TslNode = min(t.centre.z.add(marks.z), 1);
        return {
          centre: vec4(t.centre.x, t.centre.y, polish, t.centre.w),
          px: vec4(t.px.x.add(dX), t.px.y, t.px.z, t.px.w),
          nx: vec4(t.nx.x.sub(dX), t.nx.y, t.nx.z, t.nx.w),
          pz: vec4(t.pz.x.add(dZ), t.pz.y, t.pz.z, t.pz.w),
          nz: vec4(t.nz.x.sub(dZ), t.nz.y, t.nz.z, t.nz.w),
          stepM: t.stepM,
          fetches: t.fetches + (lite ? 3 : MARKS_FETCHES),
        };
      },
    };
  }

  /** The window follows the local player (world metres); re-anchors (one clear pass) past `reanchorM`. */
  follow(x: number, z: number, reanchorM: number): void {
    const tm = this.texelM;
    if (this.anchored && Math.abs(x - this.anchorX) <= reanchorM && Math.abs(z - this.anchorZ) <= reanchorM) return;
    if (this.anchored && !this.clearPending) {
      this.oldX = this.anchorX;
      this.oldZ = this.anchorZ;
      this.clearPending = true;
    }
    if (!this.anchored) this.wipePending = true;
    // Snap the anchor so the window edges fall on texel boundaries (ring metres = world + off).
    const ringX = Math.round((x + this.offX) / tm) * tm;
    const ringZ = Math.round((z + this.offZ) / tm) * tm;
    this.anchorX = ringX - this.offX;
    this.anchorZ = ringZ - this.offZ;
    this.anchored = true;
    this.uAnchor.value.set(this.anchorX, this.anchorZ);
  }

  /** The world origin moved (worksite recentre): world_new = world_old - (dx, dz). Marks stay where they are. */
  shiftWorld(dx: number, dz: number): void {
    let ox = this.offX + dx;
    let oz = this.offZ + dz;
    // Keep the offset small (whole ring periods change nothing but the lug phase, once per ~100 recentres).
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
  }

  /**
   * Queues one capsule from (x0, z0) to (x1, z1) world metres: half width `hwM`, `waist` 0..1 (narrower middle),
   * `r` grime depth 0..1, `g` clean compaction 0..1, heading (dirX, dirZ). Dropped outside the window.
   */
  addCapsule(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    hwM: number,
    waist: number,
    r: number,
    g: number,
    dirX: number,
    dirZ: number,
  ): void {
    if (!this.anchored) return;
    const tm = this.texelM;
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
    const ramp = Math.max(1, MARK_WALL_M / tm);
    const hw = hwM / tm;
    const pad = hw + ramp + 1;
    const minX = Math.min(tx0, tx1) - pad;
    const maxX = Math.max(tx0, tx1) + pad;
    const minZ = Math.min(tz0, tz1) - pad;
    const maxZ = Math.max(tz0, tz1) + pad;
    let heading = Math.atan2(dirZ, dirX) / (Math.PI * 2);
    if (heading < 0) heading += 1;
    const sx = minX < 0 ? size : maxX > size ? -size : 0;
    const sz = minZ < 0 ? size : maxZ > size ? -size : 0;
    this.stamps++;
    this.emit(0, 0, minX, minZ, maxX, maxZ, tx0, tz0, tx1, tz1, hw, waist, r, g, heading, ramp);
    if (sx !== 0) this.emit(sx, 0, minX, minZ, maxX, maxZ, tx0, tz0, tx1, tz1, hw, waist, r, g, heading, ramp);
    if (sz !== 0) this.emit(0, sz, minX, minZ, maxX, maxZ, tx0, tz0, tx1, tz1, hw, waist, r, g, heading, ramp);
    if (sx !== 0 && sz !== 0)
      this.emit(sx, sz, minX, minZ, maxX, maxZ, tx0, tz0, tx1, tz1, hw, waist, r, g, heading, ramp);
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
    waist: number,
    r: number,
    g: number,
    heading: number,
    ramp: number,
  ): void {
    const i = this.count;
    if (i >= MARKS_MAX_INSTANCES) {
      this.dropped++;
      return;
    }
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
    this.aPar[o + 1] = waist;
    this.aPar[o + 2] = r;
    this.aPar[o + 3] = g;
    this.aExt[o] = heading;
    this.aExt[o + 1] = ramp;
    this.aExt[o + 2] = 0;
    this.aExt[o + 3] = 0;
    this.count = i + 1;
  }

  /**
   * Renderer created or recreated: wipes the ring and creates the three pipelines now (one pass each, the stamp with a
   * zero-area instance), so the first footstep does not pay for pipeline creation.
   */
  prepare(renderer: WebGPURenderer): void {
    this.bound = true;
    this.wipePending = true;
    this.count = 0;
    this.emit(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1);
    this.uDecR.value = 0;
    this.uDecG.value = 0;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    this.runClear(renderer);
    this.runStamps(renderer);
    renderer.render(this.fadeScene, this.camera);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    this.count = 0;
  }

  /** Runs this frame's work (clear on re-anchor, stamps, the once-per-second fade while marks live). `nowS` seconds. */
  flush(renderer: WebGPURenderer, nowS: number): void {
    if (!this.bound) {
      this.count = 0;
      return;
    }
    if (this.lastFadeS < 0) this.lastFadeS = nowS;
    // Every mark has faded to zero once `liveUntilS` has passed (grime and clean lifetimes plus 2 s).
    this.uLive.value = this.count > 0 || nowS <= this.liveUntilS ? 1 : 0;
    const doClear = this.wipePending || this.clearPending;
    const doStamp = this.count > 0;
    let doFade = false;
    let elapsed = 0;
    if (nowS - this.lastFadeS >= 1) {
      elapsed = Math.floor(nowS - this.lastFadeS);
      this.lastFadeS += elapsed;
      doFade = nowS <= this.liveUntilS;
    }
    if (!doClear && !doStamp && !doFade) return;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    if (doClear) this.runClear(renderer);
    if (doStamp) {
      this.runStamps(renderer);
      this.liveUntilS = nowS + Math.max(this.grimeLifetimeS, MARK_CLEAN_LIFETIME_S) + 2;
    }
    if (doFade) {
      this.seed = (this.seed + 1) & 255;
      this.uSeed.value = this.seed;
      this.uDecR.value = Math.min(255, (255 / this.grimeLifetimeS) * elapsed);
      this.uDecG.value = Math.min(255, (255 / MARK_CLEAN_LIFETIME_S) * elapsed);
      renderer.render(this.fadeScene, this.camera);
      this.passes++;
    }
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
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
