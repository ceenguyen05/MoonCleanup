// Railshot launcher geometry shared by the model driver (machines.ts), the outpost view (placement) and the launch VFX
// (vfx/moments, app/moments-port). Three-free and allocation-free so the boot path can import it without pulling the
// outpost chunk. Must match assets/models/outpost/boreal_railshot.py.

/** Rail incline (rad). */
export const RAILSHOT_RAIL_ANGLE = (20 * Math.PI) / 180;
/** Rail origin (where the cradle sits and the shot starts, s = 0) above the launcher foot (m). */
export const RAILSHOT_RAIL_ORIGIN_M = 1.0;
/** Rail length (m). */
export const RAILSHOT_RAIL_LEN_M = 60;
/** Launcher foot this far outward of the first Receiving Gate (m); the gate sits 2.6 m inward of its sell point. */
export const RAILSHOT_OFFSET_M = 8;
const GATE_INWARD_M = 2.6;

/** A sell point as a unit direction from the Moon centre (`kind` as the sim's `SellPoint`, when present). */
export interface RailshotSellPoint {
  readonly kind?: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Launcher anchor from the sell points: foot (moon-centred, on the surface) `RAILSHOT_OFFSET_M` outward of the first
 * Receiving Gate (the same placement as `outpostLayout`), launch heading (the model's +X) pointing outward, away from
 * the Assay Counter. Without `kind`, index 0 is the counter and the rest are gates. False without a counter or gate.
 */
export function railshotAnchorFromPoints(
  points: readonly RailshotSellPoint[],
  radius: number,
  outPosition: Float64Array,
  outFront: Float64Array,
): boolean {
  let counter: RailshotSellPoint | undefined;
  let gate: RailshotSellPoint | undefined;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const kind = p.kind ?? (i === 0 ? "assay_counter" : "receiving_gate");
    if (kind === "assay_counter" && counter === undefined) counter = p;
    else if (kind === "receiving_gate" && gate === undefined) gate = p;
  }
  if (counter === undefined || gate === undefined) return false;
  let l = Math.hypot(counter.x, counter.y, counter.z) || 1;
  const cx = counter.x / l;
  const cy = counter.y / l;
  const cz = counter.z / l;
  l = Math.hypot(gate.x, gate.y, gate.z) || 1;
  const nx = gate.x / l;
  const ny = gate.y / l;
  const nz = gate.z / l;
  // Inward tangent at the gate (toward the counter): the gate's front.
  const dot = cx * nx + cy * ny + cz * nz;
  let ix = cx - nx * dot;
  let iy = cy - ny * dot;
  let iz = cz - nz * dot;
  l = Math.hypot(ix, iy, iz) || 1;
  ix /= l;
  iy /= l;
  iz /= l;
  // Gate position: GATE_INWARD_M inward of the sell point, back on the surface.
  let gx = nx * radius - ix * GATE_INWARD_M;
  let gy = ny * radius - iy * GATE_INWARD_M;
  let gz = nz * radius - iz * GATE_INWARD_M;
  l = Math.hypot(gx, gy, gz) || 1;
  gx *= radius / l;
  gy *= radius / l;
  gz *= radius / l;
  // Foot: RAILSHOT_OFFSET_M outward (against the gate's front), back on the surface.
  const x = gx - ix * RAILSHOT_OFFSET_M;
  const y = gy - iy * RAILSHOT_OFFSET_M;
  const z = gz - iz * RAILSHOT_OFFSET_M;
  l = Math.hypot(x, y, z) || 1;
  outPosition[0] = (x * radius) / l;
  outPosition[1] = (y * radius) / l;
  outPosition[2] = (z * radius) / l;
  outFront[0] = -ix;
  outFront[1] = -iy;
  outFront[2] = -iz;
  return true;
}
