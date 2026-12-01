// Sparks and cold gas, CPU half (M1-W6-T03): one ring buffer for two looks that share a draw. Three-free and
// allocation-free after construction (shared by both backends, unit-testable with no GPU).
//
// Physics (art-direction 3.6 / D-19, vacuum): no drag, no clouds, no lingering puffs.
//   - Sparks: hot emissive specks, ballistic at g = 1.62 m/s^2 (gravity scale 1), velocity-stretched, gone at the end of
//     their life or on touching the emitter's ground plane, whichever comes first.
//   - Cold gas: white plumes that expand fast and vanish in <= 0.3 s (gravity scale 0, they never fall or drift).
// Like the grains, a particle is fully described by its launch, so the GPU evaluates the closed form per vertex and
// only newly written slots are uploaded.

import { GRAIN_G, mulberry32 } from "../grains/grain-pool";

/** Floats per particle in each instanced attribute (vec4). */
export const SPARK_STRIDE = 4;

export interface SparkEmission {
  /** Particles in one burst. */
  readonly count: number;
  /** Launch speed range (m/s). */
  readonly speedMin: number;
  readonly speedMax: number;
  /** Half-angle (rad) of the launch cone around the burst axis (PI = all around). */
  readonly cone: number;
  /** Life range (s). */
  readonly lifeMin: number;
  readonly lifeMax: number;
  /** World radius (m) at birth and at death (gas grows, sparks shrink). */
  readonly size0: number;
  readonly size1: number;
  /** Gravity scale: 1 = lunar ballistic (sparks), 0 = straight line (gas). */
  readonly gravity: number;
  /** Motion-stretch exposure (s): the quad stretches by |v| * this along its screen velocity (0 = round). */
  readonly stretchS: number;
  /** Linear RGB tint. */
  readonly color: readonly [number, number, number];
  /** Scene-linear brightness multiplier (sparks are emissive and may bloom; gas stays below the threshold). */
  readonly radiance: number;
  /** Launch-point scatter radius (m). */
  readonly scatter: number;
}

/** sRGB 0..1 to linear (authoring helper for the hex colours of art-direction). */
const lin = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Trundle brush drum: bristle tips flick grit off buried rock, a few amber specks thrown forward-up. */
export const DRUM_SPARKS: SparkEmission = {
  count: 5,
  speedMin: 1.5,
  speedMax: 3.5,
  cone: 0.6,
  lifeMin: 0.2,
  lifeMax: 0.45,
  size0: 0.012,
  size1: 0.007,
  gravity: 1,
  stretchS: 0.035,
  color: [1.0, 0.55, 0.18],
  radiance: 5,
  scatter: 0.25,
};

/** Trundle hopper vent: a short cold-gas puff (filter blow-off), white, expands and is gone in 0.3 s. */
export const TRUNDLE_VENT_GAS: SparkEmission = {
  count: 5,
  speedMin: 0.8,
  speedMax: 1.8,
  cone: 0.45,
  lifeMin: 0.18,
  lifeMax: 0.28,
  size0: 0.06,
  size1: 0.5,
  gravity: 0,
  stretchS: 0,
  color: [0.9, 0.93, 1.0],
  radiance: 0.45,
  scatter: 0.04,
};

/** Railshot coils discharging: a shower of teal sparks off the rail head (VM-10 "coils charging teal"). */
export const RAILSHOT_COIL_SPARKS: SparkEmission = {
  count: 90,
  speedMin: 2.5,
  speedMax: 7,
  cone: 0.9,
  lifeMin: 0.35,
  lifeMax: 0.9,
  size0: 0.02,
  size1: 0.01,
  gravity: 1,
  stretchS: 0.03,
  color: [0.3, 0.95, 1.0],
  radiance: 6,
  scatter: 0.6,
};

/** Railshot cradle vent: a big cold-gas burst at the rail foot as the sled leaves (expands, vanishes <= 0.3 s). */
export const RAILSHOT_VENT_GAS: SparkEmission = {
  count: 14,
  speedMin: 1.5,
  speedMax: 4,
  cone: 1.3,
  lifeMin: 0.22,
  lifeMax: 0.3,
  size0: 0.25,
  size1: 1.6,
  gravity: 0,
  stretchS: 0,
  color: [0.9, 0.93, 1.0],
  radiance: 0.5,
  scatter: 0.8,
};

/** The sled itself: one bright streak that climbs away and becomes a moving star (VM-10). */
export const RAILSHOT_SLED: SparkEmission = {
  count: 1,
  speedMin: 70,
  speedMax: 70,
  cone: 0.01,
  lifeMin: 4,
  lifeMax: 4,
  size0: 0.12,
  size1: 0.06,
  gravity: 1,
  stretchS: 0.04,
  color: [1.0, 0.95, 0.85],
  radiance: 12,
  scatter: 0,
};

/** Static Rake crackle: faint blue `#7FD8FF` sparks around the rake head (art-direction 3.6). */
export const STATIC_RAKE_CRACKLE: SparkEmission = {
  count: 4,
  speedMin: 0.4,
  speedMax: 1.2,
  cone: Math.PI,
  lifeMin: 0.08,
  lifeMax: 0.18,
  size0: 0.01,
  size1: 0.006,
  gravity: 0,
  stretchS: 0.05,
  color: [lin(0x7f / 255), lin(0xd8 / 255), lin(0xff / 255)],
  radiance: 3,
  scatter: 0.3,
};

export class SparkPool {
  /** x, y, z (pool-local launch point), t0 (pool clock). */
  readonly p0: Float32Array;
  /** vx, vy, vz (m/s), life (s). */
  readonly v0: Float32Array;
  /** Linear r, g, b, radiance. */
  readonly col: Float32Array;
  /** size0, size1 (m), gravity scale, stretch (s). */
  readonly shape: Float32Array;
  /** Pool clock (s); rebased to 0 once everything is long dead (float32 precision). */
  time = 0;
  /** Highest slot ever written + 1 (instance count to draw). */
  used = 0;
  emitted = 0;
  private next = 0;
  private lastDeath = 0;
  private dirtyStart = Number.POSITIVE_INFINITY;
  private dirtyEnd = 0;
  private readonly rand: () => number;

  constructor(
    readonly capacity: number,
    seed = 3,
  ) {
    this.p0 = new Float32Array(capacity * SPARK_STRIDE);
    this.v0 = new Float32Array(capacity * SPARK_STRIDE);
    this.col = new Float32Array(capacity * SPARK_STRIDE);
    this.shape = new Float32Array(capacity * SPARK_STRIDE);
    for (let i = 0; i < capacity; i++) this.p0[i * SPARK_STRIDE + 3] = -1e6;
    this.rand = mulberry32(seed);
  }

  /** True while any particle may still be alive (cheap: one compare). */
  get busy(): boolean {
    return this.time < this.lastDeath;
  }

  advance(dt: number): void {
    this.time += dt;
    if (this.time > this.lastDeath + 1 && this.time > 600) {
      const shift = this.time;
      for (let i = 0; i < this.used; i++) this.p0[i * SPARK_STRIDE + 3]! -= shift;
      this.lastDeath -= shift;
      this.time = 0;
      this.markDirty(0, this.used);
    }
  }

  /**
   * A burst at (x, y, z) around the axis (ax, ay, az) (normalised here; zero = straight up), in the pool's local frame
   * (+Y up). Gravity-bound particles die on reaching `groundY`. Returns the first slot written.
   */
  emitBurst(
    x: number,
    y: number,
    z: number,
    ax: number,
    ay: number,
    az: number,
    groundY: number,
    e: SparkEmission,
  ): number {
    const r = this.rand;
    let al = Math.hypot(ax, ay, az);
    if (al < 1e-6) {
      ax = 0;
      ay = 1;
      az = 0;
      al = 1;
    }
    ax /= al;
    ay /= al;
    az /= al;
    // Orthonormal basis (t, b) around the axis.
    let tx: number, ty: number, tz: number;
    if (Math.abs(ay) < 0.9) {
      // t = axis x up
      tx = -az;
      ty = 0;
      tz = ax;
    } else {
      // t = axis x right
      tx = 0;
      ty = az;
      tz = -ay;
    }
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl;
    ty /= tl;
    tz /= tl;
    const bx = ay * tz - az * ty;
    const by = az * tx - ax * tz;
    const bz = ax * ty - ay * tx;
    const cosCone = Math.cos(Math.min(Math.PI, Math.max(0, e.cone)));
    const first = this.next;
    for (let n = 0; n < e.count; n++) {
      const ct = 1 - r() * (1 - cosCone);
      const st = Math.sqrt(Math.max(0, 1 - ct * ct));
      const ph = r() * 6.283185;
      const cp = Math.cos(ph) * st;
      const sp = Math.sin(ph) * st;
      const dx = ax * ct + tx * cp + bx * sp;
      const dy = ay * ct + ty * cp + by * sp;
      const dz = az * ct + tz * cp + bz * sp;
      const speed = e.speedMin + (e.speedMax - e.speedMin) * r();
      const sa = r() * 6.283185;
      const sr = e.scatter * Math.sqrt(r());
      const life = e.lifeMin + (e.lifeMax - e.lifeMin) * r();
      this.emit(x + Math.sin(sa) * sr, y, z + Math.cos(sa) * sr, dx * speed, dy * speed, dz * speed, life, groundY, e);
    }
    return first;
  }

  /** One particle with the look of `e`; life is cut at the ground for gravity-bound particles. */
  emit(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    groundY: number,
    e: SparkEmission,
  ): number {
    const i = this.next;
    this.next = (i + 1) % this.capacity;
    if (i + 1 > this.used) this.used = i + 1;
    const k = i * SPARK_STRIDE;
    let l = life;
    if (e.gravity > 0) {
      const g = GRAIN_G * e.gravity;
      const drop = Math.max(0, y - groundY);
      const land = (vy + Math.sqrt(vy * vy + 2 * g * drop)) / g;
      if (land < l) l = land;
    }
    if (l < 0.02) l = 0.02;
    this.p0[k] = x;
    this.p0[k + 1] = y;
    this.p0[k + 2] = z;
    this.p0[k + 3] = this.time;
    this.v0[k] = vx;
    this.v0[k + 1] = vy;
    this.v0[k + 2] = vz;
    this.v0[k + 3] = l;
    const flicker = 0.75 + 0.5 * this.rand();
    this.col[k] = e.color[0];
    this.col[k + 1] = e.color[1];
    this.col[k + 2] = e.color[2];
    this.col[k + 3] = e.radiance * flicker;
    this.shape[k] = e.size0;
    this.shape[k + 1] = e.size1;
    this.shape[k + 2] = e.gravity;
    this.shape[k + 3] = e.stretchS;
    const death = this.time + l;
    if (death > this.lastDeath) this.lastDeath = death;
    this.markDirty(i, i + 1);
    this.emitted++;
    return i;
  }

  /** Particles alive at the pool clock (tests and telemetry; O(used)). */
  live(): number {
    let n = 0;
    const t = this.time;
    for (let i = 0; i < this.used; i++) {
      const age = t - this.p0[i * SPARK_STRIDE + 3]!;
      if (age >= 0 && age < this.v0[i * SPARK_STRIDE + 3]!) n++;
    }
    return n;
  }

  private markDirty(start: number, end: number): void {
    if (start < this.dirtyStart) this.dirtyStart = start;
    if (end > this.dirtyEnd) this.dirtyEnd = end;
  }

  /** Clears the dirty range; returns false when nothing changed. */
  takeDirty(range: { start: number; count: number }): boolean {
    if (this.dirtyEnd <= this.dirtyStart) return false;
    range.start = this.dirtyStart;
    range.count = this.dirtyEnd - this.dirtyStart;
    this.dirtyStart = Number.POSITIVE_INFINITY;
    this.dirtyEnd = 0;
    return true;
  }
}
