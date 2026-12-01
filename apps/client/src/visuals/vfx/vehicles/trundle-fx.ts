// Trundle sparks and cold gas (M1-W6-T03): the brush drum flicks the odd amber spark off buried rock while the intake
// works (distance-driven, sparse, random), and the hopper vent blows a short white cold-gas puff when the intake starts,
// every VENT_PERIOD_S while it works, and once when it stops. Three-free and allocation-free: writes a `SparkPool`.

import { mulberry32 } from "../grains/grain-pool";
import { DRUM_SPARKS, TRUNDLE_VENT_GAS, type SparkPool } from "../sparks/spark-pool";

/** Metres rolled between drum-spark chances while working. */
export const DRUM_SPARK_SPACING_M = 1.6;
/** Chance a spacing step actually sparks (keeps it irregular, rock is not everywhere). */
export const DRUM_SPARK_CHANCE = 0.55;
/** Intake intensity below which the drum never sparks. */
export const DRUM_SPARK_MIN_WORK = 0.35;
/** Hopper vent puff period while the intake works (s). */
export const VENT_PERIOD_S = 1.4;
/** Hopper vent position from the chassis ground point: back along the heading and up (m). */
export const VENT_BACK_M = 0.35;
export const VENT_UP_M = 0.8;

export class TrundleFx {
  private carryM = 0;
  private ventIn = 0;
  private working = false;
  private readonly rand = mulberry32(29);
  /** Telemetry. */
  sparkBursts = 0;
  ventPuffs = 0;

  /** The Trundle left the view: forget the state silently (no stop puff at a stale pose). */
  reset(): void {
    this.working = false;
    this.carryM = 0;
    this.ventIn = 0;
  }

  /**
   * Advances by `dtS`. (px, py, pz): chassis ground point; (fx, fy, fz): unit forward; (ux, uy, uz): unit up, all in
   * the pool frame. `drumFrontM` is the drum's front-edge distance; `groundY` the local ground height.
   */
  step(
    pool: SparkPool,
    dtS: number,
    speedMps: number,
    work01: number,
    px: number,
    py: number,
    pz: number,
    fx: number,
    fy: number,
    fz: number,
    ux: number,
    uy: number,
    uz: number,
    drumFrontM: number,
    groundY: number,
  ): void {
    const working = work01 > 0;
    if (working !== this.working) {
      this.working = working;
      this.vent(pool, px, py, pz, fx, fy, fz, ux, uy, uz, groundY);
      this.ventIn = VENT_PERIOD_S;
    } else if (working) {
      this.ventIn -= dtS;
      if (this.ventIn <= 0) {
        this.ventIn += VENT_PERIOD_S;
        if (this.ventIn < 0) this.ventIn = VENT_PERIOD_S;
        this.vent(pool, px, py, pz, fx, fy, fz, ux, uy, uz, groundY);
      }
    }
    const speed = Math.abs(speedMps);
    if (work01 < DRUM_SPARK_MIN_WORK || speed <= 0.05) {
      this.carryM = 0;
      return;
    }
    this.carryM += speed * dtS;
    if (this.carryM < DRUM_SPARK_SPACING_M) return;
    this.carryM = 0;
    if (this.rand() > DRUM_SPARK_CHANCE) return;
    // From the drum's front edge at the ground, thrown forward-up.
    pool.emitBurst(
      px + fx * drumFrontM + ux * 0.04,
      py + fy * drumFrontM + uy * 0.04,
      pz + fz * drumFrontM + uz * 0.04,
      fx + ux,
      fy + uy,
      fz + uz,
      groundY,
      DRUM_SPARKS,
    );
    this.sparkBursts++;
  }

  private vent(
    pool: SparkPool,
    px: number,
    py: number,
    pz: number,
    fx: number,
    fy: number,
    fz: number,
    ux: number,
    uy: number,
    uz: number,
    groundY: number,
  ): void {
    pool.emitBurst(
      px - fx * VENT_BACK_M + ux * VENT_UP_M,
      py - fy * VENT_BACK_M + uy * VENT_UP_M,
      pz - fz * VENT_BACK_M + uz * VENT_UP_M,
      ux - fx * 0.5,
      uy - fy * 0.5,
      uz - fz * 0.5,
      groundY,
      TRUNDLE_VENT_GAS,
    );
    this.ventPuffs++;
  }
}
