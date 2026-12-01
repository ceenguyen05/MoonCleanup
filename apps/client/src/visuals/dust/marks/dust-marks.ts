// Footprints and wheel tracks on the flat dust worksite (M1-W5-T05; world-and-dust-simulation.md 7.6). Visual only:
// derived locally from the presented motion of every visible walker and vehicle, never synced, never persisted, no sim
// or ledger change. The tracker turns poses into capsules (boot prints every stride, wheel-track segments, a faint
// drum band while the drum rolls without sweeping); `DustMarksRing` draws and fades them and shades them through the
// regolith mask source. Allocation-free per frame; with nothing moving and no live marks it does no GPU work.
//
// Positions are the flat worksite's render space (= dust world: x east, y up, z = -v metres of the site plot), the
// same space `MomentsPort` uses, so the composition root can reuse its avatar / peer adapters.

import type { QualitySettings } from "@moon-cleanup/shared";
import type { IcoPlotGrid } from "@moon-cleanup/world";
import type { PlotId } from "@moon-cleanup/shared";
import type { WebGPURenderer } from "three/webgpu";
import type { MaskTapSource } from "../../materials";
import { DustMarksRing } from "./marks-ring";
import { DustTrailRing, TRAIL_ENABLED } from "./trail-ring";

/** Walker slots polled per frame (room cap is 6). */
export const MARKS_MAX_WALKERS = 8;
/** Vehicles polled per frame. */
export const MARKS_MAX_VEHICLES = 4;

/** One walker's presented feet and heading. `grounded` is reset to true before every read (feeds may ignore it). */
export interface MarkWalkerSample {
  x: number;
  y: number;
  z: number;
  /** Horizontal heading (render space); (0, 0): taken from the motion. */
  dirX: number;
  dirZ: number;
  grounded: boolean;
}

/** One vehicle's presented chassis ground point, heading and drum work. */
export interface MarkVehicleSample {
  x: number;
  z: number;
  fwdX: number;
  fwdZ: number;
  /** Intake / drum work 0..1 (0: the drum rolls without sweeping and leaves a faint band). */
  work01: number;
}

/** What the marks read from the composition root each frame. No method may allocate. */
export interface DustMarksFeed {
  /**
   * Walker `slot` (0 .. MARKS_MAX_WALKERS-1; any stable mapping of players to slots) into `out`; false: no such walker
   * or not on foot (seated in a vehicle).
   */
  walker(slot: number, out: MarkWalkerSample): boolean;
  /** Vehicle `index` (0 .. MARKS_MAX_VEHICLES-1) into `out`; false: none. Absent: no wheel tracks. */
  vehicle?(index: number, out: MarkVehicleSample): boolean;
  /** Centre of the ring (the local player, on foot or driving) into `out`; absent or false: walker 0. */
  focus?(out: MarkWalkerSample): boolean;
}

// ---- Shapes (m) -----------------------------------------------------------------------------------------------------
/** Boot print: heel-to-toe centre distance, half width, arch waist, lateral offset of each foot from the centre line. */
const BOOT_LEN_M = 0.17;
const BOOT_HW_M = 0.065;
const BOOT_WAIST = 0.18;
const BOOT_SIDE_M = 0.11;
/** Boot print depth as a fraction of MARK_GRIME_DEPTH_M (1.5 cm of 2 cm) and its clean-ground compaction. */
const BOOT_R = 0.75;
const BOOT_G = 1;
/** Stride = STRIDE_BASE_M + STRIDE_PER_MPS x speed (as the footstep audio). */
const STRIDE_BASE_M = 0.7;
const STRIDE_PER_MPS = 0.12;
/** Moves longer than this in one frame are teleports / seat changes: no print, tracking restarts. */
const JUMP_M = 3;
/** Trundle wheels (trundle-model.ts): lateral offset, offset behind the chassis point, track half width. */
const WHEEL_SIDE_M = 0.5;
const WHEEL_BACK_M = 0.45;
const WHEEL_HW_M = 0.055;
/** Drum centre ahead of the chassis point and its half width; band strength while rolling without sweeping. */
const DRUM_FWD_M = 0.58;
const DRUM_HW_M = 0.55;
const DRUM_R = 0.18;
const DRUM_G = 0.4;
/** Wheel / drum segments are laid once the contact moved this far (m). */
const SEGMENT_MIN_M = 0.06;
/** Persistent-trail (trail-ring.ts) trample weights: density added per boot print, and per metre of wheel travel. */
const TRAIL_BOOT_WEIGHT = 0.07;
const TRAIL_WHEEL_PER_M = 0.25;
/** The ring re-anchors (one clear pass) when the focus is this fraction of the side from the anchor. */
const REANCHOR_FRACTION = 1 / 12;

export interface DustMarksOptions {
  readonly sizePx: number;
  readonly texelM: number;
  readonly grimeLifetimeS: number;
  /** Low: 3 ring fetches (forward differences) instead of 5. */
  readonly lite?: boolean;
}

/** Ring options from the quality settings (rendering-pipeline 14 / world-and-dust 7.5); Medium when absent. */
export function dustMarksOptions(quality?: QualitySettings): DustMarksOptions {
  const ring = quality?.dust.ring ?? { sizePx: 1024, texelCm: 3.5 };
  // `footprintLifetimeS` (60 / 120 / 300 / 600 s) is the grime-print lifetime of world-and-dust 7.6; clean-ground
  // compaction fades in 30 s on every preset (the schema comment in shared quality.ts has the two swapped).
  return {
    sizePx: ring.sizePx,
    texelM: ring.texelCm / 100,
    grimeLifetimeS: quality?.dust.footprintLifetimeS ?? 120,
    lite: quality?.preset === "low",
  };
}

export class DustMarks {
  readonly ring: DustMarksRing;
  /** Low-res persistent trail (null when `TRAIL_ENABLED` is off): old prints bake into it and outlive the fine ring. */
  readonly trail: DustTrailRing | null;
  /** Prints and segments laid so far (per kind). */
  prints = 0;
  segments = 0;

  private readonly sample: MarkWalkerSample = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, grounded: true };
  private readonly vsample: MarkVehicleSample = { x: 0, z: 0, fwdX: 0, fwdZ: 1, work01: 0 };
  // Walker state.
  private readonly wHas = new Uint8Array(MARKS_MAX_WALKERS);
  private readonly wAir = new Uint8Array(MARKS_MAX_WALKERS);
  private readonly wFoot = new Uint8Array(MARKS_MAX_WALKERS);
  private readonly wX = new Float64Array(MARKS_MAX_WALKERS);
  private readonly wZ = new Float64Array(MARKS_MAX_WALKERS);
  private readonly wDist = new Float64Array(MARKS_MAX_WALKERS);
  private readonly wDirX = new Float64Array(MARKS_MAX_WALKERS);
  private readonly wDirZ = new Float64Array(MARKS_MAX_WALKERS);
  // Vehicle state: last left wheel, right wheel and drum contact (x, z).
  private readonly vHas = new Uint8Array(MARKS_MAX_VEHICLES);
  private readonly vLast = new Float64Array(MARKS_MAX_VEHICLES * 6);
  private lastS = -1;
  private readonly reanchorM: number;
  private readonly dir = { x: 0, y: 0, z: 1 };
  private readonly loc = { u: 0, v: 0 };

  constructor(
    private readonly feed: DustMarksFeed,
    options: DustMarksOptions,
  ) {
    this.ring = new DustMarksRing(options);
    // Low drops the persistent trail (4 more ground fetches per pixel; perf pass 2026-11-19): prints still show in the
    // fine ring for their lifetime.
    this.trail = TRAIL_ENABLED && options.lite !== true ? new DustTrailRing() : null;
    this.reanchorM = this.ring.sideM * REANCHOR_FRACTION;
  }

  /** Mask source for the regolith material: the dust taps plus the marks. */
  wrap(inner: MaskTapSource): MaskTapSource {
    const withMarks = this.ring.wrap(inner);
    return this.trail !== null ? this.trail.wrap(withMarks) : withMarks;
  }

  /** Renderer created or recreated (wipes the ring, creates the pipelines). */
  bind(renderer: WebGPURenderer): void {
    this.ring.prepare(renderer);
    this.trail?.prepare(renderer);
  }

  /** Once per rendered frame, after the worksite's follow / recentre (render space is final for this frame). */
  update(renderer: WebGPURenderer, nowS: number = performance.now() / 1000): void {
    const dt = this.lastS < 0 ? 0 : Math.min(0.25, Math.max(0, nowS - this.lastS));
    this.lastS = nowS;
    const feed = this.feed;
    const ring = this.ring;
    const s = this.sample;

    // Ring centre first, so this frame's stamps land inside the window.
    s.grounded = true;
    if ((feed.focus?.(s) ?? false) || feed.walker(0, s)) {
      ring.follow(s.x, s.z, this.reanchorM);
      this.trail?.follow(s.x, s.z);
    }

    for (let slot = 0; slot < MARKS_MAX_WALKERS; slot++) {
      s.dirX = 0;
      s.dirZ = 0;
      s.grounded = true;
      if (!feed.walker(slot, s)) {
        this.wHas[slot] = 0;
        continue;
      }
      this.walk(slot, s, dt);
    }

    const vehicle = feed.vehicle;
    if (vehicle !== undefined) {
      const v = this.vsample;
      for (let i = 0; i < MARKS_MAX_VEHICLES; i++) {
        v.work01 = 0;
        if (!vehicle.call(feed, i, v)) {
          this.vHas[i] = 0;
          continue;
        }
        this.roll(i, v);
      }
    }

    ring.flush(renderer, nowS);
    this.trail?.flush(renderer, nowS);
  }

  /**
   * One boot print now (for animation foot-plant events, if the composition root prefers them to the stride rule):
   * centre of the foot and heading in render space.
   */
  stampFoot(x: number, z: number, dirX: number, dirZ: number): void {
    const hl = BOOT_LEN_M / 2;
    this.ring.addCapsule(
      x - dirX * hl,
      z - dirZ * hl,
      x + dirX * hl,
      z + dirZ * hl,
      BOOT_HW_M,
      BOOT_WAIST,
      BOOT_R,
      BOOT_G,
      dirX,
      dirZ,
    );
    if (this.trail !== null) {
      const now = Math.max(0, this.lastS);
      this.trail.record(x - dirX * hl, z - dirZ * hl, x + dirX * hl, z + dirZ * hl, TRAIL_BOOT_WEIGHT, now);
    }
    this.prints++;
  }

  /**
   * The flat worksite re-centred from plot `oldSite` to `newSite` (world origin moved): shifts the ring and the
   * tracked positions so marks and tracking stay continuous. Allocation-free.
   */
  siteMoved(grid: IcoPlotGrid, oldSite: number, newSite: number): void {
    if (oldSite === newSite) return;
    grid.fromPlotLocal(newSite as PlotId, 0, 0, this.dir);
    grid.toPlotLocal(oldSite as PlotId, this.dir, this.loc);
    // World (x, z) = plot-local (u, -v) / 1000; the new origin sits at (dx, dz) of the old frame.
    const dx = this.loc.u / 1000;
    const dz = -this.loc.v / 1000;
    this.ring.shiftWorld(dx, dz);
    this.trail?.shiftWorld(dx, dz);
    for (let i = 0; i < MARKS_MAX_WALKERS; i++) {
      this.wX[i] = this.wX[i]! - dx;
      this.wZ[i] = this.wZ[i]! - dz;
    }
    const last = this.vLast;
    for (let i = 0; i < MARKS_MAX_VEHICLES; i++) {
      for (let k = 0; k < 3; k++) {
        last[i * 6 + k * 2] = last[i * 6 + k * 2]! - dx;
        last[i * 6 + k * 2 + 1] = last[i * 6 + k * 2 + 1]! - dz;
      }
    }
  }

  /** Numbers for `__mcLook.info()`. */
  info(): Readonly<Record<string, number>> {
    const r = this.ring;
    const t = this.trail;
    return {
      prints: this.prints,
      segments: this.segments,
      stamps: r.stamps,
      dropped: r.dropped,
      passes: r.passes,
      reanchors: r.reanchors,
      ringSideM: r.sideM,
      trailRecorded: t?.recorded ?? 0,
      trailBaked: t?.baked ?? 0,
      trailDropped: t?.dropped ?? 0,
      trailQueued: t?.queued ?? 0,
      trailPasses: t?.passes ?? 0,
      trailBytes: t?.memoryBytes ?? 0,
    };
  }

  dispose(): void {
    this.ring.dispose();
    this.trail?.dispose();
  }

  private walk(slot: number, s: MarkWalkerSample, dt: number): void {
    if (this.wHas[slot] === 0) {
      this.wHas[slot] = 1;
      this.wAir[slot] = s.grounded ? 0 : 1;
      this.wX[slot] = s.x;
      this.wZ[slot] = s.z;
      this.wDist[slot] = 0;
      this.wDirX[slot] = 0;
      this.wDirZ[slot] = 1;
      return;
    }
    const mx = s.x - this.wX[slot]!;
    const mz = s.z - this.wZ[slot]!;
    const moved = Math.sqrt(mx * mx + mz * mz);
    this.wX[slot] = s.x;
    this.wZ[slot] = s.z;
    if (moved > JUMP_M) {
      this.wDist[slot] = 0;
      return;
    }
    // Heading: the feed's, else the motion's, else the last one.
    let hx = s.dirX;
    let hz = s.dirZ;
    let hl = Math.sqrt(hx * hx + hz * hz);
    if (hl < 1e-6 && moved > 1e-4) {
      hx = mx;
      hz = mz;
      hl = moved;
    }
    if (hl > 1e-6) {
      this.wDirX[slot] = hx / hl;
      this.wDirZ[slot] = hz / hl;
    }
    const dx = this.wDirX[slot]!;
    const dz = this.wDirZ[slot]!;
    if (!s.grounded) {
      this.wAir[slot] = 1;
      this.wDist[slot] = 0;
      return;
    }
    if (this.wAir[slot] === 1) {
      // Landing from a hop: both boots at once.
      this.wAir[slot] = 0;
      this.wDist[slot] = 0;
      this.foot(s.x, s.z, dx, dz, 1);
      this.foot(s.x, s.z, dx, dz, -1);
      return;
    }
    if (moved < 1e-4) return;
    const speed = dt > 0 ? moved / dt : 0;
    const stride = STRIDE_BASE_M + STRIDE_PER_MPS * Math.min(speed, 8);
    let dist = this.wDist[slot]!;
    // The first boot lands soon after starting off.
    if (dist === 0) dist = stride * 0.5;
    dist += moved;
    if (dist >= stride) {
      dist = dist >= stride * 2 ? 0 : dist - stride;
      const foot = this.wFoot[slot]!;
      this.wFoot[slot] = foot ^ 1;
      this.foot(s.x, s.z, dx, dz, foot === 0 ? -1 : 1);
    }
    this.wDist[slot] = dist;
  }

  /** Print of the left (-1) or right (+1) boot beside the centre point. */
  private foot(x: number, z: number, dx: number, dz: number, side: number): void {
    // Right = up x forward = (dz, -dx) in the x / z plane (y up).
    const cx = x + dz * BOOT_SIDE_M * side;
    const cz = z - dx * BOOT_SIDE_M * side;
    this.stampFoot(cx, cz, dx, dz);
  }

  private roll(i: number, v: MarkVehicleSample): void {
    let fx = v.fwdX;
    let fz = v.fwdZ;
    const fl = Math.sqrt(fx * fx + fz * fz);
    if (fl < 1e-6) return;
    fx /= fl;
    fz /= fl;
    const rx = fz;
    const rz = -fx;
    const lx = v.x - rx * WHEEL_SIDE_M - fx * WHEEL_BACK_M;
    const lz = v.z - rz * WHEEL_SIDE_M - fz * WHEEL_BACK_M;
    const qx = v.x + rx * WHEEL_SIDE_M - fx * WHEEL_BACK_M;
    const qz = v.z + rz * WHEEL_SIDE_M - fz * WHEEL_BACK_M;
    const ux = v.x + fx * DRUM_FWD_M;
    const uz = v.z + fz * DRUM_FWD_M;
    const last = this.vLast;
    const o = i * 6;
    if (this.vHas[i] === 0) {
      this.vHas[i] = 1;
      this.setLast(o, lx, lz, qx, qz, ux, uz);
      return;
    }
    const mx = v.x - (last[o]! + last[o + 2]!) / 2 - fx * WHEEL_BACK_M;
    const mz = v.z - (last[o + 1]! + last[o + 3]!) / 2 - fz * WHEEL_BACK_M;
    const moved = Math.sqrt(mx * mx + mz * mz);
    if (moved > JUMP_M) {
      this.setLast(o, lx, lz, qx, qz, ux, uz);
      return;
    }
    if (moved < SEGMENT_MIN_M) return;
    const ring = this.ring;
    ring.addCapsule(last[o]!, last[o + 1]!, lx, lz, WHEEL_HW_M, 0, 1, 1, fx, fz);
    ring.addCapsule(last[o + 2]!, last[o + 3]!, qx, qz, WHEEL_HW_M, 0, 1, 1, fx, fz);
    if (this.trail !== null) {
      const w = TRAIL_WHEEL_PER_M * moved;
      const now = Math.max(0, this.lastS);
      this.trail.record(last[o]!, last[o + 1]!, lx, lz, w, now);
      this.trail.record(last[o + 2]!, last[o + 3]!, qx, qz, w, now);
    }
    this.segments += 2;
    if (v.work01 <= 0) {
      ring.addCapsule(last[o + 4]!, last[o + 5]!, ux, uz, DRUM_HW_M, 0, DRUM_R, DRUM_G, fx, fz);
      this.segments++;
    }
    this.setLast(o, lx, lz, qx, qz, ux, uz);
  }

  private setLast(o: number, lx: number, lz: number, qx: number, qz: number, ux: number, uz: number): void {
    const last = this.vLast;
    last[o] = lx;
    last[o + 1] = lz;
    last[o + 2] = qx;
    last[o + 3] = qz;
    last[o + 4] = ux;
    last[o + 5] = uz;
  }
}
