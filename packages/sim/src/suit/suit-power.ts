// Suit power (M4-07): a light, forgiving hazard. Power per wearer drains slowly while Loping and while a cleaning tool
// works, recharges at an Outpost, in a vehicle seat or after standing still a moment, and at 0 the suit browns out
// (slower movement only; no damage, no death) until it climbs back to `brownoutClearPct`. Numbers: movement.json
// `suitPower` (SimConfig.suitPower); null tuning = power always full, nothing warns.
//
// Determinism: integer micro-units in typed arrays (1 000 000 = 100 %), stepped once per actor-tick from the actor's
// inputs and position only, so server, predicting client and tests agree. Transient (never saved or hashed): a join or
// a restore starts every wearer full. Brownout changes movement, which is hashed, so a divergence still shows.
// Allocation-free: step() writes at most a few event codes into a reused Int8Array; the room turns them into
// `suit.warning` events (rare: once per crossing).

import { SUIT_POWER_FULL, type SuitPowerTuning } from "../config/sim-config";

/** Event codes written by SuitPower.step (>= SUIT_EV_LOW_BASE: low warning at level code - SUIT_EV_LOW_BASE). */
export const SUIT_EV_BROWNOUT = 1;
export const SUIT_EV_RESTORED = 2;
export const SUIT_EV_LOW_BASE = 3;

/** Activity of one wearer this tick (what drives drain / recharge). */
export const SUIT_ACT_WALK = 0;
export const SUIT_ACT_STILL = 1;
export const SUIT_ACT_RIDING = 2;

/** Max events one step can produce: every threshold plus brownout. */
const MAX_EVENTS_PER_STEP = 6;

/** Suit power read-out of one avatar (HUD suit row `power`). Mutable, reused by the caller. */
export class SuitPowerReadout {
  /** False without `suitPower` data (hide the meter). */
  enabled = false;
  /** 0 .. 1. */
  power01 = 1;
  /** Whole percent 0 .. 100 (floor, so 0 only when empty). */
  pct = 100;
  /** -1 = fine, else the deepest `warnPcts` index the power is below. */
  warnLevel = -1;
  brownout = false;
  /** Power rose this tick. */
  charging = false;
}

export class SuitPower {
  /** Per slot power, micro-units 0 .. SUIT_POWER_FULL. */
  readonly power: Int32Array;
  /** Per slot: bit k set = threshold k armed (warns on the next downward crossing). */
  readonly armed: Uint8Array;
  /** Per slot: 1 while browned out. */
  readonly brownout: Uint8Array;
  /** Per slot: ticks stood still (saturating). */
  readonly stillTicks: Uint16Array;
  /** Per slot: 1 when power rose on the last step. */
  readonly charging: Uint8Array;
  /** Event codes of the last step (SUIT_EV_*), `eventCount` valid entries. */
  readonly events = new Int8Array(MAX_EVENTS_PER_STEP);
  eventCount = 0;
  private readonly allArmed: number;

  constructor(
    readonly tuning: SuitPowerTuning | null,
    slots: number,
  ) {
    this.power = new Int32Array(slots);
    this.armed = new Uint8Array(slots);
    this.brownout = new Uint8Array(slots);
    this.stillTicks = new Uint16Array(slots);
    this.charging = new Uint8Array(slots);
    this.allArmed = tuning === null ? 0 : (1 << tuning.warnUnits.length) - 1;
    this.reset();
  }

  /** Every wearer full, every warning armed (fresh room, restore). */
  reset(): void {
    this.power.fill(SUIT_POWER_FULL);
    this.armed.fill(this.allArmed);
    this.brownout.fill(0);
    this.stillTicks.fill(0);
    this.charging.fill(0);
  }

  /** A slot full again (join / re-bind). */
  resetSlot(s: number): void {
    this.power[s] = SUIT_POWER_FULL;
    this.armed[s] = this.allArmed;
    this.brownout[s] = 0;
    this.stillTicks[s] = 0;
    this.charging[s] = 0;
  }

  /**
   * One tick of slot `s`. `activity` = SUIT_ACT_*; `atOutpost` = within the Outpost recharge radius; `loping` = Lope
   * held with a move input; `toolOn` = a cleaning tool works. Writes the tick's events to `events` / `eventCount`.
   */
  step(s: number, activity: number, atOutpost: boolean, loping: boolean, toolOn: boolean): void {
    this.eventCount = 0;
    const p = this.tuning;
    if (p === null) return;
    const before = this.power[s]!;
    let delta = 0;
    if (activity === SUIT_ACT_STILL) {
      if (this.stillTicks[s]! < 0xffff) this.stillTicks[s]!++;
    } else this.stillTicks[s] = 0;
    if (atOutpost) delta = p.outpostRechargePerTick;
    else if (activity === SUIT_ACT_RIDING) delta = p.vehicleRechargePerTick;
    else {
      const drain = (loping ? p.lopeDrainPerTick : 0) + (toolOn ? p.toolDrainPerTick : 0);
      if (drain > 0) delta = -drain;
      else if (activity === SUIT_ACT_STILL && this.stillTicks[s]! > p.stillDelayTicks) delta = p.stillRechargePerTick;
    }
    let now = before + delta;
    if (now < 0) now = 0;
    else if (now > SUIT_POWER_FULL) now = SUIT_POWER_FULL;
    this.power[s] = now;
    this.charging[s] = now > before ? 1 : 0;
    this.settle(s, p, now);
  }

  /**
   * A hazard hit on slot `s`: drains `units`, but never below `floorUnits` (a hit alone cannot brown the suit out).
   * Returns true when power actually dropped; the crossings it caused are in `events` / `eventCount` (reset here).
   */
  hit(s: number, units: number, floorUnits: number): boolean {
    this.eventCount = 0;
    const p = this.tuning;
    if (p === null) return false;
    const before = this.power[s]!;
    const now = Math.max(before - units, Math.min(before, floorUnits));
    if (now >= before) return false;
    this.power[s] = now;
    this.charging[s] = 0;
    this.settle(s, p, now);
    return true;
  }

  private settle(s: number, p: SuitPowerTuning, now: number): void {
    // Warnings: one per downward crossing, re-armed once power climbs back past threshold + hysteresis.
    const warn = p.warnUnits;
    let armed = this.armed[s]!;
    for (let k = 0; k < warn.length; k++) {
      const bit = 1 << k;
      if ((armed & bit) !== 0) {
        if (now < warn[k]!) {
          armed &= ~bit;
          this.events[this.eventCount++] = SUIT_EV_LOW_BASE + k;
        }
      } else if (now >= p.rearmUnits[k]!) armed |= bit;
    }
    this.armed[s] = armed;

    // Brownout at 0, cleared at brownoutClearPct (hysteresis by construction).
    if (this.brownout[s] === 0) {
      if (now === 0) {
        this.brownout[s] = 1;
        this.events[this.eventCount++] = SUIT_EV_BROWNOUT;
      }
    } else if (now >= p.brownoutClearUnits) {
      this.brownout[s] = 0;
      this.events[this.eventCount++] = SUIT_EV_RESTORED;
    }
  }

  /** Deepest warning level slot `s` is below (-1 = none). */
  warnLevelOf(s: number): number {
    const p = this.tuning;
    if (p === null) return -1;
    const now = this.power[s]!;
    let level = -1;
    for (let k = 0; k < p.warnUnits.length; k++) if (now < p.warnUnits[k]!) level = k;
    return level;
  }

  /** Read-out of slot `s` into `out`. */
  readout(s: number, out: SuitPowerReadout): void {
    out.enabled = this.tuning !== null;
    const now = this.power[s]!;
    out.power01 = now / SUIT_POWER_FULL;
    out.pct = Math.floor((now * 100) / SUIT_POWER_FULL);
    out.warnLevel = this.warnLevelOf(s);
    out.brownout = this.brownout[s] === 1;
    out.charging = this.charging[s] === 1;
  }
}
