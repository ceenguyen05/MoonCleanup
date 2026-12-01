// Composition glue for the juicy moments' optional ports (M1-W6-T03): other players' feet (from the open online room's
// interpolation buffer) and the Railshot launcher's foot (the Boreal gate layout). Everything maps through the worksite's
// render frame; no method allocates (scratch arrays are reused).

import { ENTITY_KIND_AVATAR, RESULT_STRIDE, R_PX, R_PY, R_PZ, R_YAW, SAMPLE_NONE } from "@moon-cleanup/protocol";
import type { PlotId } from "@moon-cleanup/shared";
import { railshotAnchorFromPoints } from "../visuals/outpost/railshot-geometry";

/** Render-space feet and horizontal heading (structural match of the moments rig's `AvatarSample`). */
export interface MomentSample {
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
}

/** The open online room as the peer feed sees it (structural subset of `OnlineRoom`). */
export interface PeerRoomSource {
  readonly session: {
    readonly core: { readonly table: { readonly kind: ArrayLike<number> } };
    readonly interpolation: { sample(slot: number): number; readonly result: ArrayLike<number> };
  };
}

/** The worksite render frame (structural subset of `PlotFrameMapper`). */
export interface MomentsMapper {
  point(src: Float64Array, so: number, out: Float64Array, o: number): void;
  direction(src: Float64Array, so: number, out: Float64Array, o: number): void;
}

/** One sell point as a unit direction from the Moon centre (structural subset of the sim's `SellPoint`). */
export interface GateDirection {
  readonly kind?: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Another player's feet and heading in render space. Entity slot == player slot (both frame encoders assign slot `s` to
 * player `s`). The wire yaw is atan2(east, north) in the sim's heading basis, whose frame near the worksite (poles,
 * |up.y| above 0.8) uses the +X reference axis.
 */
export function createPeerPort(
  room: () => PeerRoomSource | null,
  mapper: MomentsMapper,
): (slot: number, out: MomentSample) => boolean {
  const src = new Float64Array(3);
  const dst = new Float64Array(3);
  return (slot, out) => {
    const r = room();
    if (r === null || slot < 0) return false;
    if (r.session.core.table.kind[slot] !== ENTITY_KIND_AVATAR) return false;
    const interp = r.session.interpolation;
    if (interp.sample(slot) === SAMPLE_NONE) return false;
    const o = slot * RESULT_STRIDE;
    const px = interp.result[o + R_PX]!;
    const py = interp.result[o + R_PY]!;
    const pz = interp.result[o + R_PZ]!;
    const yaw = interp.result[o + R_YAW]!;
    const len = Math.hypot(px, py, pz);
    if (!(len > 0)) return false;
    src[0] = px;
    src[1] = py;
    src[2] = pz;
    mapper.point(src, 0, dst, 0);
    out.x = dst[0]!;
    out.y = dst[1]!;
    out.z = dst[2]!;
    // Heading basis, frame B: north = normalised (+X projected on the tangent plane), east = north x up... (sim: N x n).
    const nx = px / len;
    const ny = py / len;
    const nz = pz / len;
    let rx = 1 - nx * nx;
    let ry = -nx * ny;
    let rz = -nx * nz;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl;
    ry /= rl;
    rz /= rl;
    const ex = ry * nz - rz * ny;
    const ey = rz * nx - rx * nz;
    const ez = rx * ny - ry * nx;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    src[0] = rx * c + ex * s;
    src[1] = ry * c + ey * s;
    src[2] = rz * c + ez * s;
    mapper.direction(src, 0, dst, 0);
    const dl = Math.hypot(dst[0]!, dst[2]!);
    out.dirX = dl > 1e-6 ? dst[0]! / dl : 0;
    out.dirZ = dl > 1e-6 ? dst[2]! / dl : 1;
    return true;
  };
}

/**
 * Railshot launcher: `gateId - serviceBase` indexes the sell points (the sim fires `base + k`); the outpost has one
 * launcher, so every valid gate maps to it. The foot and launch heading are the outpost view's Railshot anchor
 * (`OutpostView.railshotPosition` / `railshotFront`, from the same pure `railshotAnchorFromPoints`), mapped into the
 * render frame, so the launch VFX starts where the model's cradle sits. The anchor is recomputed only when the sell
 * point list changes; no per-event allocation.
 */
export function createRailshotPort(
  gates: () => readonly GateDirection[],
  serviceBase: () => number,
  radiusM: number,
  mapper: MomentsMapper,
): (gateId: number, originPlot: PlotId, out: MomentSample) => boolean {
  const footM = new Float64Array(3);
  const frontM = new Float64Array(3);
  const dst = new Float64Array(3);
  let anchored: readonly GateDirection[] | null = null;
  let valid = false;
  return (gateId, _originPlot, out) => {
    const points = gates();
    const k = gateId - serviceBase();
    if (points[k] === undefined) return false;
    if (anchored !== points) {
      anchored = points;
      valid = railshotAnchorFromPoints(points, radiusM, footM, frontM);
    }
    if (!valid) return false;
    mapper.point(footM, 0, dst, 0);
    out.x = dst[0]!;
    out.y = dst[1]!;
    out.z = dst[2]!;
    mapper.direction(frontM, 0, dst, 0);
    const l = Math.hypot(dst[0]!, dst[2]!);
    out.dirX = l > 1e-6 ? dst[0]! / l : 0;
    out.dirZ = l > 1e-6 ? dst[2]! / l : -1;
    return true;
  };
}

// ---- Footprints / wheel tracks feed (M1-W5-T05) ----------------------------------------------------------------------

/** Structural match of the dust marks' `MarkWalkerSample`. */
export interface MarkWalker extends MomentSample {
  grounded: boolean;
}

/** Structural match of the dust marks' `MarkVehicleSample`. */
export interface MarkVehicle {
  x: number;
  z: number;
  fwdX: number;
  fwdZ: number;
  work01: number;
}

export interface MarksFeedSources {
  /** Own feet, heading and grounded flag; false before the first pose or while seated. */
  readonly own: (out: MarkWalker) => boolean;
  /** Another player's feet and heading by player slot (`createPeerPort`). */
  readonly peer: (slot: number, out: MomentSample) => boolean;
  readonly ownSlot: () => number;
  /** The own Trundle's ground point, heading and work; false when none / hidden. */
  readonly vehicle: (out: MarkVehicle) => boolean;
  /** True while the local player is driving (the ring then follows the vehicle). */
  readonly seated: () => boolean;
}

/** Walker 0 is the local player (on foot); walkers 1..7 are the other players in a stable order; vehicle 0 is the own Trundle. */
export function createMarksFeed(s: MarksFeedSources): {
  walker(slot: number, out: MarkWalker): boolean;
  vehicle(index: number, out: MarkVehicle): boolean;
  focus(out: MarkWalker): boolean;
} {
  return {
    walker(slot, out) {
      if (slot === 0) return s.own(out);
      const own = s.ownSlot();
      const player = slot - 1 < own ? slot - 1 : slot;
      return s.peer(player, out);
    },
    vehicle(index, out) {
      return index === 0 && s.vehicle(out);
    },
    focus(out) {
      if (!s.seated()) return false;
      // Seated: the ring follows the Trundle.
      const v = vehicleScratch;
      if (!s.vehicle(v)) return false;
      out.x = v.x;
      out.y = 0;
      out.z = v.z;
      out.dirX = v.fwdX;
      out.dirZ = v.fwdZ;
      out.grounded = true;
      return true;
    },
  };
}

const vehicleScratch: MarkVehicle = { x: 0, z: 0, fwdX: 0, fwdZ: 1, work01: 0 };
