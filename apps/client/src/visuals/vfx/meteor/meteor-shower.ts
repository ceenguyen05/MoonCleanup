// Micrometeor shower VFX (M4-21 presentation): short bright streaks crossing the black sky toward the worksite and
// brief impact flashes with a regolith puff and ballistic ejecta near (never on) the player. Render-only and
// deterministic-free: the sim's impacts carry no position, so ground impacts are decorative.
//
// Reuses the sparks system: ONE `SparkLayer` (one additive, unlit, depth-tested instanced draw; closed-form motion in
// the vertex stage, only newly written slots upload, hidden while idle; no DynamicDrawUsage, no compute, WebGPU and
// WebGL2 alike). Streaks are velocity-stretched specks bright enough to read without bloom (bloom is off on Low).
// Frame: the layer's local frame, +Y up (attach to `roots.vfx` on the flat worksite). Allocation-free per frame.
//
// NOT visually verified: authored without a GPU.

import { mulberry32 } from "../grains";
import { SparkLayer, type SparkEmission } from "../sparks";
import { MeteorSchedule, type MeteorPreset } from "./meteor-schedule";

/** Sky streak look (life and velocity are set per streak). */
export const METEOR_STREAK: SparkEmission = {
  count: 1,
  speedMin: 0,
  speedMax: 0,
  cone: 0,
  lifeMin: 0.5,
  lifeMax: 0.5,
  size0: 0.32,
  size1: 0.18,
  gravity: 0,
  stretchS: 0.09,
  color: [1.0, 0.93, 0.8],
  radiance: 7,
  scatter: 0,
};
/** Heads-up streaks: the same, fainter and thinner. */
export const METEOR_STREAK_FAINT: SparkEmission = { ...METEOR_STREAK, size0: 0.24, size1: 0.14, radiance: 2.6 };
/** Reduced motion: shorter tails. */
export const METEOR_STREAK_CALM: SparkEmission = { ...METEOR_STREAK, stretchS: 0.045, radiance: 5 };

/** Impact flash: one hot point that swells and is gone in about a tenth of a second. */
export const METEOR_FLASH: SparkEmission = {
  count: 1,
  speedMin: 0,
  speedMax: 0,
  cone: 0,
  lifeMin: 0.09,
  lifeMax: 0.13,
  size0: 0.12,
  size1: 0.9,
  gravity: 0,
  stretchS: 0,
  color: [1.0, 0.95, 0.88],
  radiance: 4,
  scatter: 0,
};
/** Regolith puff: a low grey burst that spreads and fades fast (vacuum: no lingering cloud). */
export const METEOR_PUFF: SparkEmission = {
  count: 7,
  speedMin: 0.8,
  speedMax: 2.4,
  cone: 1.1,
  lifeMin: 0.22,
  lifeMax: 0.38,
  size0: 0.1,
  size1: 0.8,
  gravity: 0,
  stretchS: 0,
  color: [0.42, 0.39, 0.35],
  radiance: 0.5,
  scatter: 0.1,
};
/** Ejecta: dark specks thrown ballistically at lunar g, gone on landing. */
export const METEOR_EJECTA: SparkEmission = {
  count: 10,
  speedMin: 1.8,
  speedMax: 4.8,
  cone: 0.75,
  lifeMin: 0.6,
  lifeMax: 1.4,
  size0: 0.03,
  size1: 0.02,
  gravity: 1,
  stretchS: 0.02,
  color: [0.5, 0.46, 0.4],
  radiance: 0.7,
  scatter: 0.08,
};

/** Called for each ground impact: relative offset from the player (m), for a distance / pan thump. */
export type MeteorImpactSink = (dx: number, dz: number, distanceM: number) => void;

const PENDING = 16;
const TAU = 6.283185307;

export interface MeteorShowerOptions {
  readonly capacity?: number;
  readonly seed?: number;
}

export class MeteorShower {
  readonly layer: SparkLayer;
  readonly schedule = new MeteorSchedule();
  readonly stats = { streaks: 0, impacts: 0 };
  onImpact: MeteorImpactSink | null = null;
  private readonly rand: () => number;
  /** Radiant azimuth of the current shower (rad): every streak comes from roughly this side of the sky. */
  private radiant = 0;
  private clock = 0;
  // Pending impacts (fire when their lead streak arrives): player-relative x, z and due time.
  private readonly pendX = new Float32Array(PENDING);
  private readonly pendZ = new Float32Array(PENDING);
  private readonly pendT = new Float64Array(PENDING).fill(-1);
  private px = 0;
  private py = 0;
  private pz = 0;

  constructor(options: MeteorShowerOptions = {}) {
    this.layer = new SparkLayer({ capacity: options.capacity ?? 512, seed: options.seed ?? 71 });
    this.layer.mesh.name = "mc:meteor-shower";
    this.rand = mulberry32(options.seed ?? 71);
  }

  set preset(p: MeteorPreset) {
    this.schedule.preset = p;
  }
  set reducedMotion(on: boolean) {
    this.schedule.reducedMotion = on;
  }

  /** Sim `hazard.shower`. A new heads-up picks a fresh radiant. */
  onPhase(phase: "incoming" | "started" | "ended", leadS = 0): void {
    if (phase === "incoming" || (phase === "started" && this.schedule.phase === "idle"))
      this.radiant = this.rand() * TAU;
    this.schedule.onPhase(phase, leadS);
  }

  /** Own suit hit (`hazard.impact`): one impact close by (2.5 to 4 m), never on the player. */
  ownHit(): void {
    const a = this.rand() * TAU;
    const r = 2.5 + 1.5 * this.rand();
    this.impact(Math.cos(a) * r, Math.sin(a) * r);
  }

  /** Per frame: player feet (layer frame); spawns what the schedule asks for, fires due impacts, uploads. */
  update(dt: number, x: number, y: number, z: number, renderer: Parameters<SparkLayer["update"]>[1]): void {
    this.px = x;
    this.py = y;
    this.pz = z;
    this.clock += dt;
    const s = this.schedule.step(dt);
    for (let i = 0; i < s.streaks; i++) this.skyStreak();
    for (let i = 0; i < s.impacts; i++) this.queueImpact();
    for (let i = 0; i < PENDING; i++) {
      const t = this.pendT[i]!;
      if (t >= 0 && t <= this.clock) {
        this.pendT[i] = -1;
        this.impact(this.pendX[i]!, this.pendZ[i]!);
      }
    }
    this.layer.update(dt, renderer);
  }

  /** A streak high in the sky heading toward the worksite; burns out well above the ground. */
  private skyStreak(): void {
    const r = this.rand;
    const az = this.radiant + (r() - 0.5) * 1.1;
    const dist = 220 + 200 * r();
    const sx = this.px + Math.cos(az) * dist;
    const sz = this.pz + Math.sin(az) * dist;
    const sy = this.py + 120 + 140 * r();
    const ta = r() * TAU;
    const tr = 60 * r();
    const tx = this.px + Math.cos(ta) * tr;
    const tz = this.pz + Math.sin(ta) * tr;
    const ty = this.py + 30 + 50 * r();
    const faint = this.schedule.phase === "incoming";
    const look = this.schedule.reducedMotion ? METEOR_STREAK_CALM : faint ? METEOR_STREAK_FAINT : METEOR_STREAK;
    const life = (0.35 + 0.35 * r()) * this.schedule.lifeScale;
    this.streakTo(sx, sy, sz, tx, ty, tz, 140 + 80 * r(), life, look);
  }

  /** Picks a decorative impact point 6 to 35 m from the player and sends a short steep streak down to it. */
  private queueImpact(): void {
    const r = this.rand;
    let slot = -1;
    for (let i = 0; i < PENDING; i++) {
      if (this.pendT[i]! < 0) {
        slot = i;
        break;
      }
    }
    if (slot < 0) return;
    const a = r() * TAU;
    const ring = 6 + 29 * Math.sqrt(r());
    const ix = Math.cos(a) * ring;
    const iz = Math.sin(a) * ring;
    // Lead streak: from the radiant side, steep, the last ~50 m of the fall.
    const back = 22 + 10 * r();
    const sx = this.px + ix + Math.cos(this.radiant) * back;
    const sz = this.pz + iz + Math.sin(this.radiant) * back;
    const sy = this.py + 40 + 15 * r();
    const tx = this.px + ix;
    const tz = this.pz + iz;
    const speed = 170 + 50 * r();
    const len = Math.hypot(tx - sx, this.py - sy, tz - sz);
    const life = len / speed;
    const look = this.schedule.reducedMotion ? METEOR_STREAK_CALM : METEOR_STREAK;
    this.streakTo(sx, sy, sz, tx, this.py, tz, speed, life, look);
    this.pendX[slot] = ix;
    this.pendZ[slot] = iz;
    this.pendT[slot] = this.clock + life;
  }

  private streakTo(
    sx: number,
    sy: number,
    sz: number,
    tx: number,
    ty: number,
    tz: number,
    speed: number,
    life: number,
    look: SparkEmission,
  ): void {
    const dx = tx - sx;
    const dy = ty - sy;
    const dz = tz - sz;
    const l = Math.hypot(dx, dy, dz) || 1;
    const k = speed / l;
    this.layer.pool.emit(sx, sy, sz, dx * k, dy * k, dz * k, life, -1e6, look);
    this.stats.streaks++;
  }

  /** Flash, puff and ejecta at a player-relative ground point. */
  private impact(ix: number, iz: number): void {
    const x = this.px + ix;
    const z = this.pz + iz;
    const g = this.py;
    const pool = this.layer.pool;
    pool.emitBurst(x, g + 0.08, z, 0, 1, 0, g, METEOR_FLASH);
    pool.emitBurst(x, g + 0.05, z, 0, 1, 0, g, METEOR_PUFF);
    pool.emitBurst(x, g + 0.02, z, 0, 1, 0, g, METEOR_EJECTA);
    this.stats.impacts++;
    this.onImpact?.(ix, iz, Math.hypot(ix, iz));
  }

  attachTo(parent: Parameters<SparkLayer["attachTo"]>[0]): void {
    this.layer.attachTo(parent);
  }

  dispose(): void {
    this.onImpact = null;
    this.layer.dispose();
  }
}
