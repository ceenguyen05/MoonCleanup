// Pure photo-camera math (no three, no DOM): a detached free-fly / free-orbit rig expressed against the LOCAL UP of the
// pose it started from (the surface normal under the player), so "yaw" is always a turn about the ground normal and the
// horizon stays level. Unit-tested without a renderer. Allocation-free after construction.

export const PHOTO_VFOV_MIN_DEG = 15;
export const PHOTO_VFOV_MAX_DEG = 90;
export const PHOTO_VFOV_DEFAULT_DEG = 50;
export const PHOTO_EV_MIN = -2;
export const PHOTO_EV_MAX = 2;
/** Furthest the photo camera may roam from where it started, in metres (the dust patch ends past this). */
export const PHOTO_MAX_ROAM_M = 400;
/** Pitch limit, radians (just short of straight up / down so the basis never degenerates). */
export const PHOTO_PITCH_LIMIT = (89 * Math.PI) / 180;
export const PHOTO_ORBIT_DEFAULT_DISTANCE_M = 8;
export const PHOTO_ORBIT_MIN_DISTANCE_M = 0.5;
export const PHOTO_ORBIT_MAX_DISTANCE_M = 200;
export const PHOTO_BASE_SPEED_MPS = 4;
export const PHOTO_FAST_FACTOR = 5;
export const PHOTO_SLOW_FACTOR = 0.2;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clampVfovDeg(v: number): number {
  return clamp(Number.isFinite(v) ? v : PHOTO_VFOV_DEFAULT_DEG, PHOTO_VFOV_MIN_DEG, PHOTO_VFOV_MAX_DEG);
}

export function clampEv(v: number): number {
  return clamp(Number.isFinite(v) ? v : 0, PHOTO_EV_MIN, PHOTO_EV_MAX);
}

/** Mouse-look scale: the narrower the lens, the smaller a pixel of mouse travel turns the view. */
export function lookScale(vfovDeg: number): number {
  return vfovDeg / 60;
}

/** Zoom by wheel notches (positive deltaY zooms out); multiplicative so every step feels the same. */
export function zoomVfov(vfovDeg: number, wheelDeltaY: number): number {
  return clampVfovDeg(vfovDeg * Math.pow(1.0012, wheelDeltaY));
}

/** `clean-the-moon-20261119-142530.png` from a Date (local time). */
export function photoFileName(d: Date): string {
  const p = (n: number, w = 2): string => String(n).padStart(w, "0");
  return `clean-the-moon-${p(d.getFullYear(), 4)}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.png`;
}

/**
 * Pixel ratio for a native-DPR capture: the device ratio, but never past `maxEdgePx` on the longest canvas edge (GPU
 * texture limit) and never below `currentDpr`.
 */
export function captureDpr(
  nativeDpr: number,
  currentDpr: number,
  widthCssPx: number,
  heightCssPx: number,
  maxEdgePx = 8192,
): number {
  const edge = Math.max(widthCssPx, heightCssPx, 1);
  const limit = maxEdgePx / edge;
  return Math.max(currentDpr, Math.min(Number.isFinite(nativeDpr) && nativeDpr > 0 ? nativeDpr : 1, limit, 4));
}

/** Movement intent for one frame; axes are -1..0..1. */
export interface PhotoMove {
  forward: number;
  right: number;
  up: number;
  /** Shift held. */
  fast: boolean;
  /** Alt / slow-key held. */
  slow: boolean;
}

export type PhotoCameraMode = "fly" | "orbit";

/** A free camera: pivot `p`, orientation (yaw, pitch) against up `u`, and an orbit distance (0 = fly). */
export class PhotoRig {
  mode: PhotoCameraMode = "fly";
  yaw = 0;
  pitch = 0;
  orbitDistance = PHOTO_ORBIT_DEFAULT_DISTANCE_M;
  /** Metres per second at `fast = false`. */
  speed = PHOTO_BASE_SPEED_MPS;

  private readonly origin = new Float64Array(3);
  private readonly p = new Float64Array(3);
  private readonly u = new Float64Array(3);
  private readonly f0 = new Float64Array(3);
  private readonly r0 = new Float64Array(3);
  private readonly vel = new Float64Array(3);
  private readonly startYaw = 0;
  private startPitch = 0;
  private begun = false;

  get isBegun(): boolean {
    return this.begun;
  }

  /** Starts from a camera pose: eye, forward and up (any lengths; up is the local surface normal). */
  begin(eye: ArrayLike<number>, forward: ArrayLike<number>, up: ArrayLike<number>): void {
    const u = this.u;
    u[0] = up[0]!;
    u[1] = up[1]!;
    u[2] = up[2]!;
    normalize(u);
    // Horizontal forward: forward minus its component along up.
    const f0 = this.f0;
    const d = forward[0]! * u[0]! + forward[1]! * u[1]! + forward[2]! * u[2]!;
    f0[0] = forward[0]! - u[0]! * d;
    f0[1] = forward[1]! - u[1]! * d;
    f0[2] = forward[2]! - u[2]! * d;
    if (len(f0) < 1e-6) {
      // Looking straight along up: any perpendicular will do.
      const ax = Math.abs(u[0]!) < 0.9 ? 1 : 0;
      f0[0] = ax === 1 ? 1 : 0;
      f0[1] = ax === 1 ? 0 : 1;
      f0[2] = 0;
      const dd = f0[0]! * u[0]! + f0[1]! * u[1]! + f0[2]! * u[2]!;
      f0[0] = f0[0]! - u[0]! * dd;
      f0[1] = f0[1]! - u[1]! * dd;
      f0[2] = f0[2]! - u[2]! * dd;
    }
    normalize(f0);
    cross(f0, u, this.r0);
    normalize(this.r0);
    const fl = Math.hypot(forward[0]!, forward[1]!, forward[2]!) || 1;
    this.yaw = this.startYaw;
    this.startPitch = clamp(Math.asin(clamp(d / fl, -1, 1)), -PHOTO_PITCH_LIMIT, PHOTO_PITCH_LIMIT);
    this.pitch = this.startPitch;
    this.mode = "fly";
    this.orbitDistance = PHOTO_ORBIT_DEFAULT_DISTANCE_M;
    this.p[0] = eye[0]!;
    this.p[1] = eye[1]!;
    this.p[2] = eye[2]!;
    this.origin[0] = eye[0]!;
    this.origin[1] = eye[1]!;
    this.origin[2] = eye[2]!;
    this.vel.fill(0);
    this.begun = true;
  }

  /** Back to the pose `begin` was given. */
  reset(): void {
    this.yaw = this.startYaw;
    this.pitch = this.startPitch;
    this.p[0] = this.origin[0]!;
    this.p[1] = this.origin[1]!;
    this.p[2] = this.origin[2]!;
    this.vel.fill(0);
  }

  /** Switches mode keeping the camera where it is: orbit pivots on the point `orbitDistance` ahead. */
  setMode(mode: PhotoCameraMode): void {
    if (mode === this.mode || !this.begun) {
      this.mode = mode;
      return;
    }
    const fwd = this.tmpF;
    this.forward(fwd);
    const dist = this.orbitDistance;
    if (mode === "orbit") {
      this.p[0] = this.p[0]! + fwd[0]! * dist;
      this.p[1] = this.p[1]! + fwd[1]! * dist;
      this.p[2] = this.p[2]! + fwd[2]! * dist;
    } else {
      this.p[0] = this.p[0]! - fwd[0]! * dist;
      this.p[1] = this.p[1]! - fwd[1]! * dist;
      this.p[2] = this.p[2]! - fwd[2]! * dist;
    }
    this.mode = mode;
  }

  /** Aims at a world direction (any length), keeping position. */
  aimAt(dir: ArrayLike<number>): void {
    const l = Math.hypot(dir[0]!, dir[1]!, dir[2]!);
    if (l < 1e-9) return;
    const x = dir[0]! / l;
    const y = dir[1]! / l;
    const z = dir[2]! / l;
    const sinP = clamp(x * this.u[0]! + y * this.u[1]! + z * this.u[2]!, -1, 1);
    this.pitch = clamp(Math.asin(sinP), -PHOTO_PITCH_LIMIT, PHOTO_PITCH_LIMIT);
    const hf = x * this.f0[0]! + y * this.f0[1]! + z * this.f0[2]!;
    const hr = x * this.r0[0]! + y * this.r0[1]! + z * this.r0[2]!;
    this.yaw = Math.atan2(hr, hf);
  }

  /** Mouse look: radians of yaw (right positive) and pitch (up positive). */
  look(dYaw: number, dPitch: number): void {
    this.yaw += dYaw;
    if (this.yaw > Math.PI) this.yaw -= 2 * Math.PI;
    else if (this.yaw < -Math.PI) this.yaw += 2 * Math.PI;
    this.pitch = clamp(this.pitch + dPitch, -PHOTO_PITCH_LIMIT, PHOTO_PITCH_LIMIT);
  }

  /** Orbit distance by wheel-like delta (multiplicative). */
  dolly(delta: number): void {
    this.orbitDistance = clamp(
      this.orbitDistance * Math.pow(1.0015, delta),
      PHOTO_ORBIT_MIN_DISTANCE_M,
      PHOTO_ORBIT_MAX_DISTANCE_M,
    );
  }

  /** Advances the pivot by the move intent over `dt` seconds with a short velocity ease. */
  step(move: PhotoMove, dt: number): void {
    if (!this.begun) return;
    const dtc = clamp(dt, 0, 0.1);
    const speed = this.speed * (move.fast ? PHOTO_FAST_FACTOR : 1) * (move.slow ? PHOTO_SLOW_FACTOR : 1);
    const f = this.tmpF;
    const r = this.tmpR;
    this.forward(f);
    this.rightInto(r);
    // Fly moves along the view; orbit moves the pivot along the ground plane (forward flattened).
    let mf0 = f[0]!;
    let mf1 = f[1]!;
    let mf2 = f[2]!;
    if (this.mode === "orbit") {
      const d = mf0 * this.u[0]! + mf1 * this.u[1]! + mf2 * this.u[2]!;
      mf0 -= this.u[0]! * d;
      mf1 -= this.u[1]! * d;
      mf2 -= this.u[2]! * d;
      const l = Math.hypot(mf0, mf1, mf2);
      if (l > 1e-6) {
        mf0 /= l;
        mf1 /= l;
        mf2 /= l;
      }
    }
    const tx = (mf0 * move.forward + r[0]! * move.right + this.u[0]! * move.up) * speed;
    const ty = (mf1 * move.forward + r[1]! * move.right + this.u[1]! * move.up) * speed;
    const tz = (mf2 * move.forward + r[2]! * move.right + this.u[2]! * move.up) * speed;
    const k = 1 - Math.exp(-dtc * 12);
    const v = this.vel;
    v[0] = v[0]! + (tx - v[0]!) * k;
    v[1] = v[1]! + (ty - v[1]!) * k;
    v[2] = v[2]! + (tz - v[2]!) * k;
    const p = this.p;
    p[0] = p[0]! + v[0]! * dtc;
    p[1] = p[1]! + v[1]! * dtc;
    p[2] = p[2]! + v[2]! * dtc;
    // Roam limit around the start (sphere).
    const ox = p[0]! - this.origin[0]!;
    const oy = p[1]! - this.origin[1]!;
    const oz = p[2]! - this.origin[2]!;
    const od = Math.hypot(ox, oy, oz);
    if (od > PHOTO_MAX_ROAM_M) {
      const s = PHOTO_MAX_ROAM_M / od;
      p[0] = this.origin[0]! + ox * s;
      p[1] = this.origin[1]! + oy * s;
      p[2] = this.origin[2]! + oz * s;
    }
  }

  /** Unit view direction into `out`. */
  forward(out: Float64Array): void {
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    for (let i = 0; i < 3; i++) out[i] = cp * (cy * this.f0[i]! + sy * this.r0[i]!) + sp * this.u[i]!;
  }

  /** Unit right vector (horizontal) into `out`. */
  rightInto(out: Float64Array): void {
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    for (let i = 0; i < 3; i++) out[i] = cy * this.r0[i]! - sy * this.f0[i]!;
  }

  /** Eye position into `out`. */
  eye(out: Float64Array): void {
    if (this.mode === "fly") {
      out[0] = this.p[0]!;
      out[1] = this.p[1]!;
      out[2] = this.p[2]!;
      return;
    }
    const f = this.tmpF;
    this.forward(f);
    const d = this.orbitDistance;
    out[0] = this.p[0]! - f[0]! * d;
    out[1] = this.p[1]! - f[1]! * d;
    out[2] = this.p[2]! - f[2]! * d;
  }

  /** Up vector (the pose's local up) into `out`. */
  upInto(out: Float64Array): void {
    out[0] = this.u[0]!;
    out[1] = this.u[1]!;
    out[2] = this.u[2]!;
  }

  private readonly tmpF = new Float64Array(3);
  private readonly tmpR = new Float64Array(3);
}

function len(a: Float64Array): number {
  return Math.hypot(a[0]!, a[1]!, a[2]!);
}

function normalize(a: Float64Array): void {
  const l = len(a);
  if (l < 1e-12) {
    a[0] = 0;
    a[1] = 1;
    a[2] = 0;
    return;
  }
  a[0] = a[0]! / l;
  a[1] = a[1]! / l;
  a[2] = a[2]! / l;
}

function cross(a: Float64Array, b: Float64Array, out: Float64Array): void {
  const x = a[1]! * b[2]! - a[2]! * b[1]!;
  const y = a[2]! * b[0]! - a[0]! * b[2]!;
  const z = a[0]! * b[1]! - a[1]! * b[0]!;
  out[0] = x;
  out[1] = y;
  out[2] = z;
}
