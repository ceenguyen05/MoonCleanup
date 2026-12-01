// Own suit power of an online room (M4-07 netcode follow-up): HUD meter + brownout speed for the online predictor.
//
// The server never sends suit power (not in Schema, FRAME or snapshots; PROTOCOL_VERSION untouched). Two sources:
// - Local estimate: the SAME `SuitPower.step` the server runs (packages/sim), stepped once per SENT input (never on a
//   replay, so it is never double-counted) from the same input axes/buttons, the predicted post-move pose and tool.
//   It drifts a little (outpost list, swap timers, passenger seats are not mirrored), so it only drives the meter.
// - Authority: the server's `suit.warning` events for the own slot (`sim_events`, reliable). Each one snaps the
//   estimate to the server's value at that crossing (low k: just under threshold k; brownout: 0; restored: the clear
//   level). The brownout SPEED multiplier follows these events only, so prediction never browns out on a local guess.
//
// Consistency bound: the predictor applies x brownoutSpeedMult from the event's arrival on (replays included), so a
// brownout start or end costs ONE correction of about (1 - mult) x speed x RTT (0.3 x 4 m/s x 0.12 s = ~15 cm, decayed by
// the 80 ms offset half-life) instead of a 30 % mismatch on every FRAME for the whole brownout. Self-heal: if the
// `restored` event never comes (server reset the slot on a rejoin), the flag clears once the local estimate is
// `HEAL_MARGIN_PCT` above the clear level.
//
// SOLO FIRST: online only (constructed by OnlineRoom, a lazy chunk). Allocation-free after construction.

import { INPUT_AXIS_MAX, INPUT_BUTTON_MASK } from "@moon-cleanup/shared";
import {
  SUIT_ACT_RIDING,
  SUIT_ACT_STILL,
  SUIT_ACT_WALK,
  SUIT_POWER_FULL,
  SuitPower,
  type SimConfig,
} from "@moon-cleanup/sim";

/** Stick dead zone of the server's suit activity (MoonRoomSim SUIT_STICK_DEAD). */
const STICK_DEAD = Math.round(INPUT_AXIS_MAX / 8);
/** Local estimate this far above the clear level with no `restored` event: drop the stale brownout flag. */
export const HEAL_MARGIN_PCT = 10;

/** Read-out shape (readout-writer `SuitPowerOut`, sim `SuitPowerReadout`). */
export interface SuitPowerMirrorOut {
  enabled: boolean;
  power01: number;
  pct: number;
  warnLevel: number;
  brownout: boolean;
  charging: boolean;
}

/** Outpost pad centre direction (unit vector from the Moon centre). */
export interface MirrorOutpost {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface SuitPowerMirrorStats {
  steps: number;
  /** `suit.warning` events applied (own slot). */
  anchors: number;
  /** Stale brownout flags dropped by the self-heal rule. */
  healed: number;
}

export class OwnSuitPowerMirror {
  readonly sp: SuitPower;
  readonly stats: SuitPowerMirrorStats = { steps: 0, anchors: 0, healed: 0 };
  /** [1, brownoutSpeedMult] indexed by the authoritative brownout flag (branch-free, x1 exact). */
  private readonly pick = new Float64Array(2);
  private brownAuth = 0;
  private readonly healUnits: number;

  constructor(
    cfg: SimConfig,
    private readonly outposts: readonly MirrorOutpost[],
  ) {
    this.sp = new SuitPower(cfg.suitPower, 1);
    this.pick[0] = 1;
    this.pick[1] = cfg.suitPower?.brownoutSpeedMult ?? 1;
    const p = cfg.suitPower;
    this.healUnits =
      p === null ? 0 : Math.min(SUIT_POWER_FULL, p.brownoutClearUnits + (HEAL_MARGIN_PCT * SUIT_POWER_FULL) / 100);
  }

  /** Brownout speed multiplier of the server's current state (x1 unless a `brownout` event is in force). */
  get speedMult(): number {
    return this.pick[this.brownAuth]!;
  }

  get brownout(): boolean {
    return this.brownAuth === 1;
  }

  /** Full power, no brownout (new room). */
  reset(): void {
    this.sp.reset();
    this.brownAuth = 0;
  }

  /**
   * One server tick of the own wearer, right after the predictor stepped the same input (post-move pose, like
   * MoonRoomSim.stepSuitPower after stepActor). Integer axes as sent; `toolOn` = a cleaning tool works this tick.
   */
  step(
    moveX: number,
    moveY: number,
    buttons: number,
    toolOn: boolean,
    grounded: boolean,
    riding: boolean,
    px: number,
    py: number,
    pz: number,
  ): void {
    const sp = this.sp;
    const p = sp.tuning;
    if (p === null) return;
    this.stats.steps++;
    const M = INPUT_BUTTON_MASK;
    let activity = SUIT_ACT_WALK;
    let loping = false;
    let tool = false;
    if (riding) activity = SUIT_ACT_RIDING;
    else {
      const moving = moveX > STICK_DEAD || moveX < -STICK_DEAD || moveY > STICK_DEAD || moveY < -STICK_DEAD;
      tool = toolOn;
      loping = moving && (buttons & M.lope) !== 0;
      if (!moving && !toolOn && (buttons & M.jump) === 0 && grounded) activity = SUIT_ACT_STILL;
    }
    let atOutpost = false;
    const os = this.outposts;
    const r = Math.sqrt(px * px + py * py + pz * pz);
    for (let k = 0; k < os.length; k++) {
      const o = os[k]!;
      if (px * o.x + py * o.y + pz * o.z >= p.outpostMinDot * r) {
        atOutpost = true;
        break;
      }
    }
    sp.step(0, activity, atOutpost, loping, tool);
    // Local crossings are not announced (the server's `suit.warning` is); a stale brownout flag self-heals.
    if (this.brownAuth === 1 && sp.power[0]! >= this.healUnits) {
      this.brownAuth = 0;
      sp.brownout[0] = 0;
      this.stats.healed++;
    }
  }

  /**
   * The server's `suit.warning` for the own slot: snaps the estimate to the crossing. `kind` low / brownout / restored,
   * `level` the threshold index of a low warning. Unknown kinds and levels are ignored. Rare (once per crossing).
   */
  noteWarning(kind: unknown, level: unknown): void {
    const sp = this.sp;
    const p = sp.tuning;
    if (p === null) return;
    if (kind === "brownout") {
      sp.power[0] = 0;
      sp.armed[0] = 0;
      sp.brownout[0] = 1;
      this.brownAuth = 1;
    } else if (kind === "restored") {
      if (sp.power[0]! < p.brownoutClearUnits) sp.power[0] = p.brownoutClearUnits;
      sp.brownout[0] = 0;
      this.brownAuth = 0;
    } else if (kind === "low") {
      if (typeof level !== "number" || !Number.isInteger(level) || level < 0 || level >= p.warnUnits.length) return;
      const below = p.warnUnits[level]! - 1;
      sp.power[0] = below < 0 ? 0 : below;
      // Thresholds 0..level are crossed (strictly decreasing): disarmed until power climbs back past re-arm.
      sp.armed[0] = sp.armed[0]! & ~((1 << (level + 1)) - 1);
    } else return;
    this.stats.anchors++;
  }

  /** HUD read-out (brownout = the server's state). Allocation-free. */
  readout(out: SuitPowerMirrorOut): void {
    this.sp.readout(0, out);
    out.brownout = this.brownAuth === 1;
  }
}
