// Title screen backdrop: while the title is open the camera leaves the avatar and circles the spot slowly, high enough
// to take in the outpost and the plots around it. Hooked in after `animation` (after gameplay wrote the camera, before
// visuals / terrain read it), the same slot photo mode uses. Closed title: one boolean read per frame.

import type { ClientModule, ClientModuleId, FrameInfo, ModuleContext } from "@moon-cleanup/shared";
import type { SimGround } from "@moon-cleanup/sim";
import type { PerspectiveCamera } from "three/webgpu";
import type { RenderMapper } from "../gameplay";
import type { RenderServices } from "../render";

export const TITLE_ORBIT = Object.freeze({
  /** Horizontal distance from the focus, metres. */
  radiusM: 46,
  /** Eye height above the ground under it, metres, and the slow rise and fall on top of it. */
  heightM: 17,
  heightSwayM: 3,
  /** Seconds per lap. */
  lapS: 110,
  /** The look point sits this far above the focus ground. */
  lookLiftM: 3,
  /** The look point moves this far to the camera's left, so the focus sits right of centre, clear of the menu column. */
  frameShiftM: 12,
});

export interface OrbitPose {
  readonly eye: Float64Array;
  readonly target: Float64Array;
  readonly up: Float64Array;
}

export function createOrbitPose(): OrbitPose {
  return { eye: new Float64Array(3), target: new Float64Array(3), up: new Float64Array(3) };
}

/**
 * The orbit pose at `angleRad` around `focus` (moon-centred metres), into `out` (moon-centred metres; `up` a unit
 * vector). `ground` gives the relief above `moonRadiusM` along a unit direction; null means flat at the focus radius.
 * Allocates nothing.
 */
export function titleOrbitPose(
  focus: ArrayLike<number>,
  angleRad: number,
  ground: SimGround | null,
  moonRadiusM: number,
  out: OrbitPose,
): OrbitPose {
  const fx = focus[0]!;
  const fy = focus[1]!;
  const fz = focus[2]!;
  const fr = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
  const ux = fx / fr;
  const uy = fy / fr;
  const uz = fz / fr;
  // Tangent basis at the focus: e1 = normalize(a x u) with a the axis least aligned with u, e2 = u x e1.
  let ax = 0;
  const ay = 0;
  let az = 1;
  if (Math.abs(uz) > 0.9) {
    ax = 1;
    az = 0;
  }
  let e1x = ay * uz - az * uy;
  let e1y = az * ux - ax * uz;
  let e1z = ax * uy - ay * ux;
  const e1l = Math.sqrt(e1x * e1x + e1y * e1y + e1z * e1z);
  e1x /= e1l;
  e1y /= e1l;
  e1z /= e1l;
  const e2x = uy * e1z - uz * e1y;
  const e2y = uz * e1x - ux * e1z;
  const e2z = ux * e1y - uy * e1x;

  const o = TITLE_ORBIT;
  const c = Math.cos(angleRad) * o.radiusM;
  const s = Math.sin(angleRad) * o.radiusM;
  let px = fx + e1x * c + e2x * s;
  let py = fy + e1y * c + e2y * s;
  let pz = fz + e1z * c + e2z * s;
  const pl = Math.sqrt(px * px + py * py + pz * pz);
  px /= pl;
  py /= pl;
  pz /= pl;
  const groundAt = (x: number, y: number, z: number, fallback: number): number =>
    ground !== null && moonRadiusM > 0 ? moonRadiusM + ground.heightAtXYZ(x, y, z) : fallback;
  const focusGround = groundAt(ux, uy, uz, fr);
  const eyeGround = groundAt(px, py, pz, fr);
  // Never below the focus ground plus most of the height either, so a dip under the eye cannot sink the shot.
  const height = o.heightM + o.heightSwayM * Math.sin(angleRad * 2);
  const eyeR = Math.max(eyeGround + height, focusGround + height * 0.8);
  const eye = out.eye;
  eye[0] = px * eyeR;
  eye[1] = py * eyeR;
  eye[2] = pz * eyeR;

  // Look point: above the focus ground, moved to the camera's left (right = forward x up).
  const lookR = focusGround + o.lookLiftM;
  let tx = ux * lookR;
  let ty = uy * lookR;
  let tz = uz * lookR;
  const dx = tx - eye[0]!;
  const dy = ty - eye[1]!;
  const dz = tz - eye[2]!;
  let rx = dy * uz - dz * uy;
  let ry = dz * ux - dx * uz;
  let rz = dx * uy - dy * ux;
  const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
  if (rl > 1e-9) {
    rx /= rl;
    ry /= rl;
    rz /= rl;
    tx -= rx * o.frameShiftM;
    ty -= ry * o.frameShiftM;
    tz -= rz * o.frameShiftM;
  }
  const t = out.target;
  t[0] = tx;
  t[1] = ty;
  t[2] = tz;
  const up = out.up;
  up[0] = ux;
  up[1] = uy;
  up[2] = uz;
  return out;
}

export interface TitleOrbitOptions {
  /** The title is open (the orbit owns the camera). */
  readonly active: () => boolean;
  /** Where to circle (moon-centred metres): the avatar's feet; null or the moon centre falls back to `fallbackFocus`. */
  readonly focus: () => ArrayLike<number> | null;
  readonly fallbackFocus: readonly [number, number, number];
  /** Moon-centred metres -> render space: the same mapper gameplay presents the camera with. */
  readonly mapper: RenderMapper;
  readonly moonRadiusM: number;
  readonly ground: SimGround | null;
  /** Reduced motion: the shot holds still. */
  readonly reducedMotion: () => boolean;
}

export class TitleOrbit {
  private camera: PerspectiveCamera | null = null;
  private wasActive = false;
  private angle = 0.6;
  private readonly focus = new Float64Array(3);
  private readonly pose = createOrbitPose();
  private readonly r = new Float64Array(9);

  constructor(private readonly o: TitleOrbitOptions) {}

  attach(ctx: ModuleContext<RenderServices>): void {
    if (ctx.services.has("sceneRoots")) this.camera = ctx.services.get("sceneRoots").camera;
  }

  step(frame: FrameInfo): void {
    const on = this.o.active();
    if (!on) {
      this.wasActive = false;
      return;
    }
    const camera = this.camera;
    if (camera === null) return;
    if (!this.wasActive) {
      this.wasActive = true;
      this.pickFocus();
    }
    if (!this.o.reducedMotion()) {
      const dt = Math.min(Math.max(frame.dt, 0), 0.1);
      this.angle = (this.angle + (dt / TITLE_ORBIT.lapS) * Math.PI * 2) % (Math.PI * 2);
    }
    const p = titleOrbitPose(this.focus, this.angle, this.o.ground, this.o.moonRadiusM, this.pose);
    const m = this.o.mapper;
    const r = this.r;
    m.point(p.eye, 0, r, 0);
    m.point(p.target, 0, r, 3);
    m.direction(p.up, 0, r, 6);
    camera.position.set(r[0]!, r[1]!, r[2]!);
    camera.up.set(r[6]!, r[7]!, r[8]!);
    camera.lookAt(r[3]!, r[4]!, r[5]!);
    camera.updateMatrixWorld();
  }

  private pickFocus(): void {
    const f = this.o.focus();
    const min = this.o.moonRadiusM * 0.5;
    const ok = f !== null && f[0]! * f[0]! + f[1]! * f[1]! + f[2]! * f[2]! > min * min;
    const src = ok ? f : this.o.fallbackFocus;
    this.focus[0] = src[0]!;
    this.focus[1] = src[1]!;
    this.focus[2] = src[2]!;
  }
}

/**
 * Wraps the `animation` entry of the module map so the orbit runs right after it (after any photo-mode wrap, when called
 * after `installPhotoMode`). Call once, before the map is ordered.
 */
export function installTitleOrbit<S extends RenderServices>(
  registered: Map<ClientModuleId, ClientModule<S>>,
  options: TitleOrbitOptions,
): TitleOrbit {
  const orbit = new TitleOrbit(options);
  const inner = registered.get("animation");
  if (inner === undefined) return orbit;
  registered.set("animation", {
    id: inner.id,
    async init(ctx) {
      await inner.init(ctx);
      orbit.attach(ctx);
    },
    update(frame) {
      inner.update(frame);
      orbit.step(frame);
    },
    resize(viewport) {
      inner.resize?.(viewport);
    },
    dispose() {
      inner.dispose();
    },
  });
  return orbit;
}
