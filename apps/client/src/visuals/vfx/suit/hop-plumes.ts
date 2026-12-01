// Hop Pack plumes (M2-W2-T03, art-direction D-19 / 3.6): short white cold-gas plumes from the pack nozzles that expand
// and vanish in <= 0.3 s, plus ballistic regolith grains kicked off the ground when the custodian is below 2 m.
//
// Reuses the sparks pool pattern: the gas lives in a `SparkPool` (one additive instanced draw, closed-form motion, only
// new slots upload, hidden while idle) and the kicked dust goes into the shared `GrainPool` (grime-tinted, lands and
// vanishes like stroke grains). Three-free apart from the optional owned `SparkLayer`; allocation-free per trigger.
//
// Frame: every coordinate is in the pool's local frame (+Y up), i.e. the frame of the node the layer is attached to
// (normally `roots.vfx`, world-aligned). `yaw` is the avatar root's `rotation.y` (local +Z = facing).
//
// NOT visually verified: authored without a GPU.

import { GrainPool, mulberry32 } from "../grains";
import { SparkLayer, type SparkEmission, type SparkPool } from "../sparks";

/** Hard cap of a plume's life (art-direction D-19). */
export const HOP_PLUME_MAX_LIFE_S = 0.3;
/** Grains are kicked only while the pack is closer than this to the ground (art-direction 3.6). */
export const HOP_KICK_HEIGHT_M = 2;

/** One nozzle's cold-gas plume: white, expands fast, straight line (no gravity, no drag), gone by 0.26 s. */
export const HOP_PLUME_GAS: SparkEmission = {
  count: 6,
  speedMin: 2.2,
  speedMax: 4.2,
  cone: 0.22,
  lifeMin: 0.16,
  lifeMax: 0.26,
  size0: 0.035,
  size1: 0.32,
  gravity: 0,
  stretchS: 0,
  color: [0.92, 0.95, 1.0],
  // Under the bloom threshold: plumes are feedback for other players, not a light.
  radiance: 0.55,
  scatter: 0.015,
};

/** A short soft puff on landing (one per nozzle row, weaker and wider). */
export const HOP_LAND_GAS: SparkEmission = {
  count: 4,
  speedMin: 0.8,
  speedMax: 1.6,
  cone: 0.9,
  lifeMin: 0.12,
  lifeMax: 0.2,
  size0: 0.04,
  size1: 0.24,
  gravity: 0,
  stretchS: 0,
  color: [0.92, 0.95, 1.0],
  radiance: 0.35,
  scatter: 0.03,
};

export interface HopKick {
  /** Grains at zero height (scaled down linearly to 0 at HOP_KICK_HEIGHT_M). */
  readonly count: number;
  /** Radial speed range (m/s). */
  readonly speedMin: number;
  readonly speedMax: number;
  /** Upward speed range (m/s). */
  readonly upMin: number;
  readonly upMax: number;
  /** Grain radius range (m). */
  readonly radiusMin: number;
  readonly radiusMax: number;
  /** Ring radius on the ground the grains start from (m). */
  readonly ring: number;
}

export const HOP_KICK: HopKick = {
  count: 18,
  speedMin: 0.6,
  speedMax: 1.8,
  upMin: 0.3,
  upMax: 1.2,
  radiusMin: 0.005,
  radiusMax: 0.011,
  ring: 0.25,
};

/**
 * Nozzle offsets in avatar space (metres; +Y up, +Z facing, so the pack is at -Z), by Hop Pack level 1..3 (2, 3, 4
 * nozzles; art-direction 4.2). Flat x, y, z triples.
 */
export const HOP_NOZZLES: readonly (readonly number[])[] = [
  [-0.11, 1.0, -0.21, 0.11, 1.0, -0.21],
  [-0.11, 1.0, -0.21, 0.11, 1.0, -0.21, 0.0, 0.86, -0.23],
  [-0.11, 1.02, -0.21, 0.11, 1.02, -0.21, -0.11, 0.84, -0.22, 0.11, 0.84, -0.22],
];

/** Plume axis in avatar space: down and a little back. */
const AXIS_Y = -1;
const AXIS_BACK = -0.3;

export interface HopPlumesOptions {
  /** Draw the gas through this existing layer (shares its pool and draw; the owner updates it). */
  readonly sparks?: SparkLayer;
  /** Gas pool capacity when the plumes own their layer. */
  readonly capacity?: number;
  /** Grain pool for the ground kick (`GrainLayer.pool`); null = no kicked grains. */
  readonly grains?: GrainPool | null;
  readonly seed?: number;
}

export class HopPlumes {
  /** The gas layer (owned unless `options.sparks` was given). Attach with `attachTo`, tick with `update`. */
  readonly layer: SparkLayer;
  readonly stats = { bursts: 0, landings: 0, kicked: 0 };
  private readonly ownsLayer: boolean;
  private readonly grains: GrainPool | null;
  private readonly rand: () => number;

  constructor(options: HopPlumesOptions = {}) {
    this.ownsLayer = options.sparks === undefined;
    // 4 nozzles x 6 puffs x ~4 overlapping bursts, plus landing puffs.
    this.layer = options.sparks ?? new SparkLayer({ capacity: options.capacity ?? 128, seed: options.seed ?? 19 });
    if (this.ownsLayer) this.layer.mesh.name = "mc:hop-plumes";
    this.grains = options.grains ?? null;
    this.rand = mulberry32(options.seed ?? 19);
  }

  get pool(): SparkPool {
    return this.layer.pool;
  }

  /**
   * Hop Pack thrust burst (takeoff or an air boost) for an avatar whose root is at (x, y, z) with heading `yaw`.
   * `level` 1..3 picks the nozzle count; `groundY` is the ground height under the avatar (pool frame).
   */
  burst(x: number, y: number, z: number, yaw: number, level: number, groundY: number): void {
    const nozzles = HOP_NOZZLES[Math.min(3, Math.max(1, Math.round(level))) - 1]!;
    const s = Math.sin(yaw);
    const c = Math.cos(yaw);
    // Axis: avatar (0, AXIS_Y, AXIS_BACK) rotated by yaw (local +Z -> (sin, cos)).
    const ax = AXIS_BACK * s;
    const az = AXIS_BACK * c;
    const pool = this.layer.pool;
    for (let i = 0; i < nozzles.length; i += 3) {
      const lx = nozzles[i]!;
      const ly = nozzles[i + 1]!;
      const lz = nozzles[i + 2]!;
      pool.emitBurst(x + lx * c + lz * s, y + ly, z - lx * s + lz * c, ax, AXIS_Y, az, groundY, HOP_PLUME_GAS);
    }
    this.kick(x, z, y - groundY, groundY);
    this.stats.bursts++;
  }

  /** Landing: a soft low puff around the feet and a smaller grain kick. */
  land(x: number, y: number, z: number, groundY: number): void {
    this.layer.pool.emitBurst(x, groundY + 0.05, z, 0, 1, 0, groundY, HOP_LAND_GAS);
    this.kick(x, z, Math.max(0, y - groundY) + HOP_KICK_HEIGHT_M * 0.5, groundY);
    this.stats.landings++;
  }

  /** Ballistic grains thrown radially off the ground under the avatar; none at or above HOP_KICK_HEIGHT_M. */
  private kick(x: number, z: number, height: number, groundY: number): void {
    const grains = this.grains;
    if (grains === null || height >= HOP_KICK_HEIGHT_M) return;
    const k = HOP_KICK;
    const n = Math.round(k.count * (1 - Math.max(0, height) / HOP_KICK_HEIGHT_M));
    const r = this.rand;
    for (let i = 0; i < n; i++) {
      const a = r() * 6.283185;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const ring = k.ring * (0.3 + 0.7 * r());
      const speed = k.speedMin + (k.speedMax - k.speedMin) * r();
      const up = k.upMin + (k.upMax - k.upMin) * r();
      const radius = k.radiusMin + (k.radiusMax - k.radiusMin) * r();
      grains.emit(x + ca * ring, groundY + 0.01, z + sa * ring, ca * speed, up, sa * speed, radius, groundY, r() < 0.1);
    }
    this.stats.kicked += n;
  }

  /** Per frame when the plumes own their layer (no-op for a shared layer: its owner ticks it). */
  update(dt: number, renderer: Parameters<SparkLayer["update"]>[1]): void {
    if (this.ownsLayer) this.layer.update(dt, renderer);
  }

  attachTo(parent: Parameters<SparkLayer["attachTo"]>[0]): void {
    if (this.ownsLayer) this.layer.attachTo(parent);
  }

  dispose(): void {
    if (this.ownsLayer) this.layer.dispose();
  }
}

/** Compile-time guard: no plume preset may outlive the D-19 cap. */
export function plumeLifeWithinCap(e: SparkEmission): boolean {
  return e.lifeMax <= HOP_PLUME_MAX_LIFE_S;
}
