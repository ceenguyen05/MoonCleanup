// Static obstacles for the kinematic movers (2026-11-20): vertical-cylinder colliders on the ground (worksite boulders,
// tors, crate stacks). The ground object optionally carries them (`SimGround.obstacles`), so every host that steps an
// avatar or a vehicle over the same ground (server room, solo worker, both client predictors) collides identically.
//
// Push-out: the body circle (radius r_b) is moved out of every collider circle it overlaps along the tangent direction
// from the collider centre (the shortest way out), and the velocity's inward component is removed, so a body running
// into a rock slides along it instead of sticking. Bodies above a collider's top pass over it. Allocation-free: all
// operands travel in typed arrays (no double arguments through calls V8 may not inline; see movement/avatar.ts).

/** Stride of one gathered collider: unit x, y, z of the centre, radius (m), top height above the ground (m). */
export const OBSTACLE_STRIDE = 5;

/**
 * The enclosed home base on the ground (obstacles/base-shell.ts): walls, doorways and roofs, which vertical cylinders
 * cannot express. All operands travel in typed arrays; nothing allocates per call.
 */
export interface SimShell {
  /** Motor Pool point of the base (unit direction); null when it has none. */
  readonly motorPool: { readonly x: number; readonly y: number; readonly z: number } | null;
  /** Moon-centred point `p[0..2]` is close enough for the other calls to matter. */
  near(p: Float64Array): boolean;
  /**
   * Keeps an avatar out of the walls and under the roof. `st` (`SHELL_STATE` numbers): [0..2] position (moon-centred m),
   * [3..5] velocity, [6] body radius, [8] body height (m), [9..13] zero. Writes the result back and returns how many times
   * it acted (0: untouched).
   */
  resolveAvatar(st: Float64Array): number;
  /** Same for a vehicle: [9..11] heading (unit tangent), [12] half length, [13] half width of the wheel rectangle (m). */
  resolveVehicle(st: Float64Array): number;
  /** Same for a loose item (puck, stack): operands as `resolveAvatar`. */
  resolveItem(st: Float64Array): number;
  /**
   * A piece placed here would cross or stand in a building (walls, floor, kiosk). `io`: [0..2] unit direction of its
   * centre, [3..5] heading (tangent), [6] half width, [7] half depth, [8] height of its underside above the floor (m).
   */
  blocksBuild(io: Float64Array): boolean;
  /**
   * The moon-centred point `io[0..2]` is inside a building: moves it out (to a solid side of the HQ, or in front of the
   * garage) and writes the way out (unit tangent) into `io[3..5]`. False (untouched) outside.
   */
  deliverySpot(io: Float64Array): boolean;
  /**
   * Walking from unit direction `io[0..2]` to `io[3..5]`: writes the next corner or doorway of the shortest way round the
   * walls into `io[6..8]` (unit); false when the straight line is free.
   */
  route(io: Float64Array): boolean;
  /**
   * A ballistic hop from unit direction `io[0..2]` to `io[3..5]` (lift `4 s (1 - s) x min(io[6], io[7] x chord)`, metres)
   * passes over every roof it crosses.
   */
  hopClear(io: Float64Array): boolean;
  /** Moves a point inside a building closed to vehicles (or its walls) outside its nearest side (a rider's exit spot). */
  pushOut(p: Float64Array): void;
  /** A wall stands between the moon-centred points `a` and `b` (doorways and lintels do not count). */
  crosses(a: Float64Array, b: Float64Array): boolean;
  /** Moon-centred point -> building frame: metres east, north and above the floor. */
  toLocal(p: Float64Array, out: Float64Array): void;
  /** Distance (m, 0 inside) from the building-frame point `io[0..2]` to the nearest wall, lintel or roof into `io[3]`. */
  distance(io: Float64Array): void;
}

/** Length of the operand array of the shell's resolve calls. */
export const SHELL_STATE = 14;

export interface SimObstacles {
  /** Body radii (m) of the avatar capsule and of a vehicle chassis footprint (game-data `WORKSITE_COLLISION`). */
  readonly avatarRadiusM: number;
  readonly vehicleRadiusM: number;
  /**
   * Collects colliders whose circle comes within `io[3]` m of the moon-centred point `io[0..2]` into `candidates`
   * (stride `OBSTACLE_STRIDE`, deterministic order) and returns how many. Must not allocate per call.
   */
  gather(io: Float64Array): number;
  readonly candidates: Float64Array;
  /** The enclosed base on this ground; absent / null: none. */
  readonly shell?: SimShell | null;
}

/**
 * Pushes a body out of the gathered colliders. `st`: [0..2] position (moon-centred m), [3..5] velocity (m/s),
 * [6] body radius (m), [7] height of the body bottom above the ground (m). Writes the result back into `st` and
 * returns how many colliders pushed (0: untouched).
 */
export function resolveObstacles(st: Float64Array, cand: Float64Array, count: number): number {
  let px = st[0]!;
  let py = st[1]!;
  let pz = st[2]!;
  let vx = st[3]!;
  let vy = st[4]!;
  let vz = st[5]!;
  const body = st[6]!;
  const above = st[7]!;
  const l = Math.sqrt(px * px + py * py + pz * pz);
  let pushed = 0;
  for (let k = 0; k < count; k++) {
    const o = k * OBSTACLE_STRIDE;
    if (above >= cand[o + 4]!) continue;
    const ux = px / l;
    const uy = py / l;
    const uz = pz / l;
    // Offset from the collider centre, projected onto the tangent plane at the body (metres on the sphere ~ chord).
    let dx = ux - cand[o]!;
    let dy = uy - cand[o + 1]!;
    let dz = uz - cand[o + 2]!;
    const dn = dx * ux + dy * uy + dz * uz;
    dx -= dn * ux;
    dy -= dn * uy;
    dz -= dn * uz;
    const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const dist = dl * l;
    const minD = cand[o + 3]! + body;
    if (dist >= minD) continue;
    let nx: number;
    let ny: number;
    let nz: number;
    if (dl > 1e-9) {
      nx = dx / dl;
      ny = dy / dl;
      nz = dz / dl;
    } else {
      // Dead centre: a fixed tangent (u x +Y, or u x +X near the poles), deterministic on every host.
      const pole = uy > 0.9 || uy < -0.9;
      nx = pole ? 0 : -uz;
      ny = pole ? uz : 0;
      nz = pole ? -uy : ux;
      const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx /= nl;
      ny /= nl;
      nz /= nl;
    }
    const pen = minD - dist;
    px += nx * pen;
    py += ny * pen;
    pz += nz * pen;
    // Back onto the body's radius (the move is tangent; the ground snap that follows sets the height).
    const nl2 = Math.sqrt(px * px + py * py + pz * pz);
    const s = l / nl2;
    px *= s;
    py *= s;
    pz *= s;
    // Slide: drop the velocity component into the collider.
    const vn = vx * nx + vy * ny + vz * nz;
    if (vn < 0) {
      vx -= vn * nx;
      vy -= vn * ny;
      vz -= vn * nz;
    }
    pushed++;
  }
  if (pushed > 0) {
    st[0] = px;
    st[1] = py;
    st[2] = pz;
    st[3] = vx;
    st[4] = vy;
    st[5] = vz;
  }
  return pushed;
}
