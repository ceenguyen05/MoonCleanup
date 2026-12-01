// Railshot sleds in flight (M2-W6 wiring): one small pooled glowing mesh per live sim sled (`logShots`, phase 1), placed at
// the sim's ballistic-looking position (up and down-range from the launcher, readout at 10 Hz, eased per frame) and turned
// along its motion. The launcher's own cradle (visuals/outpost/machines.ts) already shows the charge and the first seconds on the
// rail; the sled appears once it has left the launcher area (t01 > SHOW_FROM_T01) and vanishes at the away point (phase 2).
// Between the 10 Hz samples the sled flies on: it is extrapolated from the velocity measured between the last two samples
// (clamped in age and speed) and only gently corrected toward the predicted point, so it moves at a steady speed instead of
// chasing each sample in steps; it spins about its travel axis like a fired slug. The sled
// grows with its distance from the camera so it stays a visible spark over the kilometres of flight. Presentation only; the pool
// (LOG_SHOT_MAX meshes), the geometry and the material are created once and reused; nothing allocates per frame.

import { BoxGeometry, Group, Mesh, MeshBasicNodeMaterial, Quaternion, Vector3, type Object3D } from "three/webgpu";
import type { RenderMapper } from "../gameplay";
import {
  LOG_SHOT_MAX,
  LOG_SHOT_PHASE,
  LOG_SHOT_SLOT,
  LOG_SHOT_STRIDE,
  LOG_SHOT_T01,
  LOG_SHOT_X,
  LOG_SHOT_Y,
  LOG_SHOT_Z,
} from "../sim-host/messages";

/** The sled is drawn from this share of the flight on (the cradle covers the start). */
const SHOW_FROM_T01 = 0.02;
/** Correction rate (1/s) of the extrapolated position toward the predicted point (error decay; no steady lag). */
const FOLLOW_RATE = 10;
/** Longest extrapolation past the last sample (s) and the fastest believable render-space speed (m/s). */
const MAX_EXTRAPOLATE_S = 0.3;
const MAX_SPEED_MPS = 4000;
/** Sample interval clamp (s) for the velocity estimate. */
const MIN_SAMPLE_DT_S = 0.03;
/** Roll about the travel axis (rad/s). */
const SPIN_RAD_S = 9;
/** World size of the sled at 1 m scale (length along its travel). */
const BASE_LEN_M = 2.4;
const BASE_W_M = 0.7;
/** Apparent-size growth: scale = max(1, distance / SCALE_DISTANCE_M). */
const SCALE_DISTANCE_M = 60;
const MAX_SCALE = 60;
const AXIS_Z = new Vector3(0, 0, 1);

interface SledSlot {
  mesh: Mesh;
  slot: number;
  live: boolean;
  seeded: boolean;
  px: number;
  py: number;
  pz: number;
  dx: number;
  dy: number;
  dz: number;
  /** Last sample (render space), its arrival clock, and the velocity measured between the last two samples. */
  rx: number;
  ry: number;
  rz: number;
  rt: number;
  vx: number;
  vy: number;
  vz: number;
  spin: number;
}

export class RailshotSleds {
  readonly group = new Group();
  private readonly geometry = new BoxGeometry(BASE_W_M, BASE_W_M, BASE_LEN_M);
  private readonly material = new MeshBasicNodeMaterial({ color: 0xcffcff });
  private readonly pool: SledSlot[] = [];
  private readonly src = new Float64Array(3);
  private readonly dst = new Float64Array(3);
  private readonly dir = new Vector3();
  private readonly q = new Quaternion();
  private readonly qSpin = new Quaternion();
  private clock = 0;
  private active = 0;

  constructor(private readonly mapper: RenderMapper) {
    this.group.name = "railshot_sleds";
    this.material.fog = false;
    for (let i = 0; i < LOG_SHOT_MAX; i++) {
      const mesh = new Mesh(this.geometry, this.material);
      mesh.name = "railshot_sled";
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.pool.push({
        mesh,
        slot: -1,
        live: false,
        seeded: false,
        px: 0,
        py: 0,
        pz: 0,
        dx: 0,
        dy: 1,
        dz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        rt: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        spin: i * 1.7,
      });
    }
  }

  attach(world: Object3D): void {
    world.add(this.group);
  }

  /** `shots` is the host's `logShots` flat array (undefined / empty without a sled in the air). */
  update(shots: readonly number[] | undefined, dt: number, cx: number, cy: number, cz: number): void {
    if ((shots === undefined || shots.length === 0) && this.active === 0) return;
    this.clock += dt;
    for (const s of this.pool) s.live = false;
    let drawn = 0;
    if (shots !== undefined) {
      for (let o = 0; o + LOG_SHOT_STRIDE <= shots.length; o += LOG_SHOT_STRIDE) {
        if (shots[o + LOG_SHOT_PHASE] !== 1 || shots[o + LOG_SHOT_T01]! < SHOW_FROM_T01) continue;
        const slot = shots[o + LOG_SHOT_SLOT]!;
        const s = this.claim(slot);
        if (s === undefined) continue;
        this.src[0] = shots[o + LOG_SHOT_X]!;
        this.src[1] = shots[o + LOG_SHOT_Y]!;
        this.src[2] = shots[o + LOG_SHOT_Z]!;
        this.mapper.point(this.src, 0, this.dst, 0);
        this.drive(s, this.dst[0]!, this.dst[1]!, this.dst[2]!, dt, cx, cy, cz);
        s.live = true;
        drawn++;
      }
    }
    for (const s of this.pool) {
      if (!s.live) {
        s.mesh.visible = false;
        s.slot = -1;
        s.seeded = false;
      }
    }
    this.active = drawn;
  }

  private claim(slot: number): SledSlot | undefined {
    let free: SledSlot | undefined;
    for (const s of this.pool) {
      if (s.slot === slot) return s;
      if (free === undefined && s.slot < 0) free = s;
    }
    if (free !== undefined) free.slot = slot;
    return free;
  }

  private drive(s: SledSlot, x: number, y: number, z: number, dt: number, cx: number, cy: number, cz: number): void {
    const now = this.clock;
    if (!s.seeded) {
      s.px = s.rx = x;
      s.py = s.ry = y;
      s.pz = s.rz = z;
      s.rt = now;
      s.vx = s.vy = s.vz = 0;
      s.seeded = true;
    } else {
      if (x !== s.rx || y !== s.ry || z !== s.rz) {
        // A new sample: velocity from the last two (clamped), extrapolation restarts from it.
        const sdt = Math.max(MIN_SAMPLE_DT_S, now - s.rt);
        let vx = (x - s.rx) / sdt;
        let vy = (y - s.ry) / sdt;
        let vz = (z - s.rz) / sdt;
        const vl = Math.hypot(vx, vy, vz);
        if (vl > MAX_SPEED_MPS) {
          const k = MAX_SPEED_MPS / vl;
          vx *= k;
          vy *= k;
          vz *= k;
        }
        s.vx = vx;
        s.vy = vy;
        s.vz = vz;
        s.rx = x;
        s.ry = y;
        s.rz = z;
        s.rt = now;
      }
      const age = Math.min(MAX_EXTRAPOLATE_S, now - s.rt);
      const tx = s.rx + s.vx * age;
      const ty = s.ry + s.vy * age;
      const tz = s.rz + s.vz * age;
      // Fly on with the velocity (only while still inside the extrapolation window), then decay the error.
      const coast = now - s.rt < MAX_EXTRAPOLATE_S ? dt : 0;
      let nx = s.px + s.vx * coast;
      let ny = s.py + s.vy * coast;
      let nz = s.pz + s.vz * coast;
      const k = 1 - Math.exp(-FOLLOW_RATE * dt);
      nx += (tx - nx) * k;
      ny += (ty - ny) * k;
      nz += (tz - nz) * k;
      // Heading: the measured velocity, else the drawn motion (kept while the sled is momentarily still).
      let mx = s.vx;
      let my = s.vy;
      let mz = s.vz;
      let ml = Math.hypot(mx, my, mz);
      if (ml < 1e-3) {
        mx = nx - s.px;
        my = ny - s.py;
        mz = nz - s.pz;
        ml = Math.hypot(mx, my, mz);
      }
      if (ml > 1e-4) {
        s.dx = mx / ml;
        s.dy = my / ml;
        s.dz = mz / ml;
      }
      s.px = nx;
      s.py = ny;
      s.pz = nz;
    }
    s.spin = (s.spin + SPIN_RAD_S * dt) % (Math.PI * 2);
    const mesh = s.mesh;
    mesh.position.set(s.px, s.py, s.pz);
    this.dir.set(s.dx, s.dy, s.dz);
    mesh.quaternion
      .copy(this.q.setFromUnitVectors(AXIS_Z, this.dir))
      .multiply(this.qSpin.setFromAxisAngle(AXIS_Z, s.spin));
    const dist = Math.hypot(s.px - cx, s.py - cy, s.pz - cz);
    const scale = Math.min(MAX_SCALE, Math.max(1, dist / SCALE_DISTANCE_M));
    mesh.scale.setScalar(scale);
    mesh.visible = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this.active = 0;
  }
}
