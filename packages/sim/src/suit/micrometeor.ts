// Micrometeor showers (M4-21): a light, avoidable hazard. A shower is announced a few seconds ahead, runs briefly, and
// during it each exposed wearer is now and then hit for a small suit power loss (SuitPower.hit: never below a floor, so
// no brownout from a hit alone). Wearers at an Outpost or seated in a vehicle are sheltered. Numbers: movement.json
// `micrometeor` (SimConfig.micrometeor); null tuning = no showers.
//
// Determinism: the schedule and every jitter come from an integer hash of (contract seed, shower index / tick, slot);
// no clock, no Math.random, no iteration-order dependence. Transient (never saved or hashed): a join or restore
// restarts the quiet period. Allocation-free: step() writes one event code, hitDue() returns a boolean.

import type { MicrometeorTuning } from "../config/sim-config";

/** Event codes of Micrometeor.step. */
export const MM_EV_NONE = 0;
export const MM_EV_INCOMING = 1;
export const MM_EV_STARTED = 2;
export const MM_EV_ENDED = 3;

/** Phases. */
export const MM_IDLE = 0;
export const MM_WARNING = 1;
export const MM_ACTIVE = 2;

/** Integer hash of three values to an unsigned 32-bit number. */
export function mixHash(a: number, b: number, c: number): number {
  let h = (a ^ Math.imul(b | 0, 0x9e3779b1) ^ Math.imul(c | 0, 0x85ebca6b)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

export class Micrometeor {
  phase = MM_IDLE;
  /** Event code of the last step (MM_EV_*). */
  event = MM_EV_NONE;
  /** Tick of the next phase change (-1 = schedule not started). */
  private at = -1;
  private index = 0;
  private readonly nextHit: Int32Array;

  constructor(
    readonly tuning: MicrometeorTuning | null,
    private readonly seed: number,
    slots: number,
  ) {
    this.nextHit = new Int32Array(slots);
  }

  /** Back to the quiet period (fresh room, restore). */
  reset(): void {
    this.phase = MM_IDLE;
    this.at = -1;
    this.index = 0;
    this.event = MM_EV_NONE;
    this.nextHit.fill(0);
  }

  /** Advances the schedule one tick; sets `event`. */
  step(tick: number): void {
    this.event = MM_EV_NONE;
    const m = this.tuning;
    if (m === null) return;
    if (this.at < 0) {
      this.at = tick + m.firstDelayTicks;
      return;
    }
    if (tick < this.at) return;
    if (this.phase === MM_IDLE) {
      this.phase = MM_WARNING;
      this.at = tick + m.warnTicks;
      this.event = MM_EV_INCOMING;
    } else if (this.phase === MM_WARNING) {
      this.phase = MM_ACTIVE;
      this.at = tick + m.durationTicks;
      this.event = MM_EV_STARTED;
      for (let s = 0; s < this.nextHit.length; s++) {
        this.nextHit[s] = tick + 1 + (mixHash(this.seed, this.index, s) % m.hitIntervalTicks);
      }
    } else {
      this.phase = MM_IDLE;
      this.event = MM_EV_ENDED;
      this.index++;
      const span = m.gapSpanTicks;
      this.at = tick + m.gapMinTicks + (span > 0 ? mixHash(this.seed, this.index, 0x5eed) % (span + 1) : 0);
    }
  }

  /** True when exposed slot `s` takes an impact this tick (re-arms its next hit with a small jitter). */
  hitDue(s: number, tick: number): boolean {
    const m = this.tuning;
    if (m === null || this.phase !== MM_ACTIVE || tick < this.nextHit[s]!) return false;
    const jitter = mixHash(this.seed, tick, s) % (Math.floor(m.hitIntervalTicks / 2) + 1);
    this.nextHit[s] = tick + m.hitIntervalTicks + jitter;
    return true;
  }
}
