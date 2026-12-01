// Sim heading-frame bearing (pure, import-free). Lives in sim-host so the sim-host read-out builders (survey-readout.ts)
// need no app or UI import (module-boundaries section 3, M4-18); app/initial-facing.ts re-exports it for the compass,
// objective markers and the initial facing.

interface Dir {
  x: number;
  y: number;
  z: number;
}

/**
 * Bearing (degrees, + toward east) of `d` from `p` in the SIM's heading frame (`headingBasis`): near the poles
 * (|y| > 0.8, where the spawn is) yaw 0 points along +X, not along +Y, so the HUD's `sphereBearingDeg` does not apply.
 * Both are unit vectors. Null when `d` is straight overhead.
 */
export function simHeadingBearingDeg(p: Readonly<Dir>, d: Readonly<Dir>): number | null {
  const polar = Math.abs(p.y) > 0.8;
  let rx: number;
  let ry: number;
  let rz: number;
  if (!polar) {
    rx = -p.y * p.x;
    ry = 1 - p.y * p.y;
    rz = -p.y * p.z;
  } else {
    rx = 1 - p.x * p.x;
    ry = -p.x * p.y;
    rz = -p.x * p.z;
  }
  const rl = Math.hypot(rx, ry, rz);
  if (rl < 1e-9) return null;
  rx /= rl;
  ry /= rl;
  rz /= rl;
  const ex = ry * p.z - rz * p.y;
  const ey = rz * p.x - rx * p.z;
  const ez = rx * p.y - ry * p.x;
  const dot = d.x * p.x + d.y * p.y + d.z * p.z;
  const tx = d.x - dot * p.x;
  const ty = d.y - dot * p.y;
  const tz = d.z - dot * p.z;
  if (Math.hypot(tx, ty, tz) < 1e-9) return null;
  return (Math.atan2(tx * ex + ty * ey + tz * ez, tx * rx + ty * ry + tz * rz) * 180) / Math.PI;
}
