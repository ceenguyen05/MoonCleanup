// Remote vehicles (Trundle) of an online room: pose, steering, flags and audio motion read from the session's
// interpolation buffer (vehicle records of the slot table, kind ENTITY_KIND_VEHICLE). Pure reader: allocates only at
// construction, runs only when the caller samples it (the online room's frame, never in solo).
//
// Wiring (integrator): call `refresh()` once per rendered frame after `OnlineRoom.frame()` ran the interpolation update,
// then read `count` / the typed arrays for rendering, and `motionOf(i, out)` for the audio bridge's remote vehicle motion.

import { VEHICLE_SPEED_STEP_MPS } from "@moon-cleanup/shared";
import {
  ENTITY_KIND_VEHICLE,
  RESULT_STRIDE,
  R_PX,
  R_PY,
  R_PZ,
  R_QW,
  R_QX,
  R_QY,
  R_QZ,
  SAMPLE_NONE,
  vehicleFlags,
  vehicleSpeedCode,
  vehicleSteerCode,
  type InterpolationBuffer,
  type SlotTable,
} from "@moon-cleanup/protocol";

/** Most remote vehicles tracked (one per seat). */
export const REMOTE_VEHICLES_MAX = 16;
/** Wire sentinel of `driverSlot` for "nobody" (server writes 255). */
export const NO_DRIVER = 255;

export interface RemoteVehicleMotion {
  vehicleId: number;
  speedMps: number;
  /** Hopper fill 0..1 (4-bit level / 15). */
  load01: number;
  intakeDown: boolean;
  boosting: boolean;
  lights: boolean;
  driven: boolean;
}

export class RemoteVehicles {
  count = 0;
  readonly entityId = new Uint32Array(REMOTE_VEHICLES_MAX);
  readonly slot = new Int16Array(REMOTE_VEHICLES_MAX);
  /** x y z, then quaternion x y z w (body frame as the sim snapshot: forward is -z). */
  readonly pose = new Float64Array(REMOTE_VEHICLES_MAX * 7);
  readonly speedMps = new Float32Array(REMOTE_VEHICLES_MAX);
  /** -1..1 */
  readonly steer = new Float32Array(REMOTE_VEHICLES_MAX);
  readonly flags = new Uint8Array(REMOTE_VEHICLES_MAX);
  /** Actor slot of the driver, or -1. */
  readonly driverSlot = new Int16Array(REMOTE_VEHICLES_MAX).fill(-1);

  constructor(
    private readonly interp: InterpolationBuffer,
    private readonly table: SlotTable,
  ) {}

  /** Samples every vehicle slot. Returns the number of vehicles with a valid sample. */
  refresh(): number {
    const kinds = this.table.kind;
    const ids = this.table.entityId;
    const r = this.interp.result;
    const d = this.interp.discrete;
    let n = 0;
    for (let s = 0; s < kinds.length && n < REMOTE_VEHICLES_MAX; s++) {
      if (kinds[s] !== ENTITY_KIND_VEHICLE) continue;
      if (this.interp.sample(s) === SAMPLE_NONE) continue;
      const o = s * RESULT_STRIDE;
      const p = n * 7;
      this.pose[p] = r[o + R_PX]!;
      this.pose[p + 1] = r[o + R_PY]!;
      this.pose[p + 2] = r[o + R_PZ]!;
      this.pose[p + 3] = r[o + R_QX]!;
      this.pose[p + 4] = r[o + R_QY]!;
      this.pose[p + 5] = r[o + R_QZ]!;
      this.pose[p + 6] = r[o + R_QW]!;
      const w0 = d[s * 2]!;
      const drv = d[s * 2 + 1]! & 255;
      this.entityId[n] = ids[s]!;
      this.slot[n] = s;
      this.flags[n] = vehicleFlags(w0);
      this.speedMps[n] = vehicleSpeedCode(w0) * VEHICLE_SPEED_STEP_MPS;
      this.steer[n] = vehicleSteerCode(w0) / 31;
      this.driverSlot[n] = drv === NO_DRIVER ? -1 : drv;
      n++;
    }
    this.count = n;
    return n;
  }

  /** Audio motion of vehicle `i` (< count) into `out` (flags: lights bit 0, boost 1, intake 2, hopper bits 3..6). */
  motionOf(i: number, out: RemoteVehicleMotion): void {
    const f = this.flags[i]!;
    out.vehicleId = this.entityId[i]!;
    out.speedMps = this.speedMps[i]!;
    out.load01 = ((f >>> 3) & 15) / 15;
    out.lights = (f & 1) !== 0;
    out.boosting = (f & 2) !== 0;
    out.intakeDown = (f & 4) !== 0;
    out.driven = this.driverSlot[i]! >= 0;
  }
}

export function createRemoteVehicleMotion(): RemoteVehicleMotion {
  return { vehicleId: 0, speedMps: 0, load01: 0, intakeDown: false, boosting: false, lights: false, driven: false };
}
