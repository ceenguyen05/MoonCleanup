// Trundle wheel-kick dust trail: the rear wheels fling a few small grains back and up while the cart rolls, whether or not
// the intake works. Distance-driven (one burst per WHEEL_DUST_SPACING_M rolled, alternating wheels), strength follows speed,
// silent below WHEEL_DUST_MIN_SPEED. Three-free and allocation-free (one reused emission object).

import type { GrainPool, StrokeEmission } from "../grains";

export const WHEEL_DUST_SPACING_M = 0.4;
export const WHEEL_DUST_MIN_SPEED = 0.4;
/** Speed at which the trail reaches full strength (the 3 m/s cruise). */
export const WHEEL_DUST_FULL_SPEED = 3;
/** Lateral wheel offset from the chassis centre line (m), matches the model's wheel x. */
export const WHEEL_DUST_SIDE_M = 0.5;
const MAX_BURSTS_PER_CALL = 2;

export class WheelDust {
  private carryM = 0;
  private side = 1;
  private readonly emission: StrokeEmission = {
    count: 4,
    speedMin: 0.3,
    speedMax: 0.8,
    elevMin: (8 * Math.PI) / 180,
    elevMax: (35 * Math.PI) / 180,
    spread: 0.9,
    radiusMin: 0.005,
    radiusMax: 0.012,
    scatter: 0.12,
  };
  bursts = 0;

  /**
   * Advances by `dtS`. (x, y, z): chassis ground point; (fwdX, fwdZ): horizontal heading; (rightX, rightZ): horizontal
   * right; `rearM`: distance from the chassis point back to the rear axle. Returns bursts thrown this call.
   */
  step(
    pool: GrainPool,
    dtS: number,
    speedMps: number,
    x: number,
    y: number,
    z: number,
    fwdX: number,
    fwdZ: number,
    rightX: number,
    rightZ: number,
    rearM: number,
    groundY: number,
  ): number {
    const speed = Math.abs(speedMps);
    if (speed < WHEEL_DUST_MIN_SPEED) {
      this.carryM = 0;
      return 0;
    }
    this.carryM += speed * dtS;
    const k = Math.min(1, speed / WHEEL_DUST_FULL_SPEED);
    const e = this.emission;
    e.speedMin = 0.2 + 0.2 * k;
    e.speedMax = 0.5 + 0.6 * k;
    e.count = k > 0.6 ? 5 : 3;
    const back = speedMps > 0 ? -1 : 1;
    let n = 0;
    while (this.carryM >= WHEEL_DUST_SPACING_M && n < MAX_BURSTS_PER_CALL) {
      this.carryM -= WHEEL_DUST_SPACING_M;
      const s = this.side * WHEEL_DUST_SIDE_M;
      this.side = -this.side;
      pool.emitStroke(
        x - fwdX * rearM + rightX * s,
        y + 0.04,
        z - fwdZ * rearM + rightZ * s,
        fwdX * back,
        fwdZ * back,
        groundY,
        e,
      );
      n++;
    }
    if (this.carryM > WHEEL_DUST_SPACING_M) this.carryM = WHEEL_DUST_SPACING_M;
    this.bursts += n;
    return n;
  }
}
