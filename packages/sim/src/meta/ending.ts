// Contract Fulfilled ending, Showcase Moon and Beacon Runs (M2-W11 sim half; contracts sim/meta-ending,
// events/gameplay-meta, config/ending.schema). The timeline is tick-driven so every client agrees on the phase.
// Observational: never part of stateHash (hash-neutral). Room flags ride additive META keys (`me` bits, `es` seen mask);
// the full MetaEndingState (Beacon Run bests / points) is captured for the host's SaveProgress keys.
import type {
  EndingRuntime,
  EndingStats,
  EndingTable,
  EndingViewPhase,
  MetaEndingIntent,
  MetaEndingRejectReason,
  MetaEndingResult,
  MetaEndingState,
  MetaEndingStateInput,
  RequestId,
  SimEventMap,
  SimEventName,
  Tick,
} from "@moon-cleanup/shared";
import { BEACON_COUNT, ENDING_PHASE_IDS, MAX_PLAYERS_PER_ROOM, MetaEndingStateSchema } from "@moon-cleanup/shared";

/** META keys of this module. */
export const META_ENDING_FLAGS_KEY = "me";
export const META_ENDING_SEEN_KEY = "es";
const F_FULFILLED = 1;
const F_PLAYED = 2;
const F_PAID = 4;
const F_SHOWCASE = 8;
/** META keys of the lifetime Railshot count (16 bits as two bytes; ending stats). */
export const META_ENDING_RAILSHOTS_KEY_PREFIX = "er";

/** Member payout of the Fulfilment (game-data performance-reviews `fulfilled`). */
export interface FulfilledRewards {
  readonly commendations: number;
  readonly tenureBonusXp: number;
}

/** Radius around the target Flare Beacon that finishes a Beacon Run, metres. */
export const BEACON_RUN_FINISH_RADIUS_M = 15;

/** Presence needed before rewards left unpaid by a restore are paid, seconds. */
const UNPAID_GRACE_S = 5;

/** What the ending needs from the room. */
export interface EndingHost {
  readonly tickHz: number;
  readonly moonRadiusM: number;
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  /** Slot is a present member. */
  isPresent(slot: number): boolean;
  /** Vehicle the slot rides (>= 0) or -1. */
  ridingOf(slot: number): number;
  /** Unit direction of the slot's avatar into `out`; false when absent. */
  avatarDir(slot: number, out: { x: number; y: number; z: number }): boolean;
  stats(): EndingStats;
  /** Present members: they get the achievement and the Locker item. */
  eligibleSlots(): number[];
  /** True when a present member meets performance-reviews `rewardEligibility` (Commendations / Tenure payout). */
  rewardEligible?(slot: number): boolean;
  /** Credits a member's Commendations and Tenure XP; returns the Tenure XP total after the award. */
  creditMember?(slot: number, commendations: number, tenureXp: number): number;
  /** Renewal: the slot may start one (the Holder, or the Solo player). Absent = any present member. */
  canRenew?(slot: number): boolean;
  /** Renewal: contract id of the room (event payload). */
  contractId?(): string;
}

/** Ending readout for the HUD / sequence (plain data, low rate). */
export interface EndingReadout extends EndingRuntime {
  readonly fulfilled: boolean;
  readonly endingPlayed: boolean;
  readonly fulfilledRewardsPaid: boolean;
  readonly showcaseOpen: boolean;
  readonly totalS: number;
  readonly phaseIndex: number;
  /** Bit per slot: skipped this viewing. */
  readonly skippedMask: number;
  /** Bit per slot: the member's profile has seen the ending (skip allowed). */
  readonly seenMask: number;
  readonly beaconRunPoints: number;
  /** Active Beacon Run per slot (null when none). */
  readonly runs: readonly ({
    readonly fromBeacon: number;
    readonly toBeacon: number;
    readonly elapsedS: number;
    readonly parTimeS: number;
  } | null)[];
  /** Seconds left of a running Renewal countdown (absent / 0 = none). */
  readonly renewalRemainingS?: number;
  /** Best time per Beacon Run leg, ms (key `"<from>-<to>"`). */
  readonly beaconRunBests?: Readonly<Record<string, number>>;
}

export class EndingController {
  fulfilled = false;
  endingPlayed = false;
  fulfilledRewardsPaid = false;
  /** Tick a qualifying member was first present with the rewards unpaid after a restore, or -1. */
  private unpaidSince = -1;
  showcaseOpen = false;
  beaconRunBests: Record<string, number> = {};
  beaconRunPoints = 0;
  /** Bit per slot: profile has seen the ending (host sets it from ProfileMeta.endingSeen; set after a full viewing). */
  seenMask = 0;
  /** Railshots fired over the contract (ending stats; META `er0` / `er1`). */
  railshotsFired = 0;

  /** Flare Beacon plot id per index (-1 = not placed); saved in MetaEndingState `flareBeaconPlots`. */
  readonly beaconPlot = new Int32Array(BEACON_COUNT).fill(-1);
  /** Renewal countdown end tick (-1 = none) and the slot that asked. Runtime only (a restore drops it). */
  private renewalEnd = -1;
  private renewalBy = -1;

  private startTick = -1;
  private phaseIndex = -1;
  private cardUp = false;
  private skippedMask = 0;

  // Flare Beacons (unit directions) set by the host; Beacon Runs per slot.
  private readonly beaconSet = new Uint8Array(BEACON_COUNT);
  private readonly beaconDir = new Float64Array(3 * BEACON_COUNT);
  private readonly runFrom = new Int8Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private readonly runTo = new Int8Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private readonly runStart = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly runFootTicks = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly runLegM = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly dir = { x: 0, y: 1, z: 0 };

  constructor(
    readonly table: EndingTable,
    readonly fulfilledRewards: FulfilledRewards = { commendations: 0, tenureBonusXp: 0 },
  ) {}

  /** One Railshot fired (ending stats). */
  countRailshot(): void {
    if (this.railshotsFired < 0xffff) this.railshotsFired++;
  }

  get running(): boolean {
    return this.startTick >= 0;
  }

  setBeacon(index: number, ux: number, uy: number, uz: number, on: boolean): void {
    if (!(index >= 0 && index < BEACON_COUNT)) return;
    const l = Math.sqrt(ux * ux + uy * uy + uz * uz);
    this.beaconSet[index] = on && l > 0 ? 1 : 0;
    if (l > 0) {
      this.beaconDir[3 * index] = ux / l;
      this.beaconDir[3 * index + 1] = uy / l;
      this.beaconDir[3 * index + 2] = uz / l;
    }
  }

  /** Unit direction of Flare Beacon `index` into `out`; false when it is not placed (Brightside Work Front). */
  beaconDirOf(index: number, out: { x: number; y: number; z: number }): boolean {
    if (!(index >= 0 && index < BEACON_COUNT) || this.beaconSet[index] !== 1) return false;
    out.x = this.beaconDir[3 * index]!;
    out.y = this.beaconDir[3 * index + 1]!;
    out.z = this.beaconDir[3 * index + 2]!;
    return true;
  }

  /** The 100 % Shine milestone: Fulfilment, then the timeline (once per room). */
  fulfil(tick: number, shinePolished: number, host: EndingHost): void {
    if (this.fulfilled) return;
    this.fulfilled = true;
    host.emit("contract.fulfilled", { tick: tick as Tick, shinePolished });
    if (this.endingPlayed) {
      this.cardUp = false;
      return;
    }
    this.startTick = tick;
    this.phaseIndex = -1;
    this.skippedMask = 0;
    this.cardUp = false;
    let allSeen = true;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++)
      if (host.isPresent(s) && ((this.seenMask >> s) & 1) === 0) allSeen = false;
    host.emit("ending.started", {
      tick: tick as Tick,
      durationS: this.table.sequence.totalS,
      skippable: !this.table.sequence.skippableAfterFirstView || allSeen,
      stats: host.stats(),
    });
    this.cancelRuns(tick, "ending", host);
  }

  step(tick: number, host: EndingHost): void {
    if (this.startTick >= 0) {
      const t = (tick - this.startTick) / host.tickHz;
      const phases = this.table.sequence.phases;
      let k = 0;
      while (k + 1 < phases.length && t >= phases[k + 1]!.startS) k++;
      if (k !== this.phaseIndex && t < this.table.sequence.totalS) {
        this.phaseIndex = k;
        host.emit("ending.phase", { tick: tick as Tick, phase: phases[k]!.id, index: k });
      }
      if (t >= this.table.sequence.totalS) this.finish(tick, false, host);
    } else if (this.fulfilled && !this.fulfilledRewardsPaid) this.stepUnpaid(tick, host);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) if (this.runFrom[s]! >= 0) this.stepRun(s, tick, host);
    if (this.renewalEnd >= 0 && tick >= this.renewalEnd) {
      this.renewalEnd = -1;
      this.renewalBy = -1;
      const members: number[] = [];
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) if (host.isPresent(s)) members.push(s);
      host.emit("renewal.ready", { tick: tick as Tick, contractId: host.contractId?.() ?? "", memberSlots: members });
    }
  }

  /** Renewal countdown running (UI card). */
  get renewalPending(): boolean {
    return this.renewalEnd >= 0;
  }

  /** Seconds left of the Renewal countdown (0 when none). */
  renewalRemainingS(tick: number, tickHz: number): number {
    return this.renewalEnd >= 0 ? Math.max(0, (this.renewalEnd - tick) / tickHz) : 0;
  }

  private finish(tick: number, skippedByAll: boolean, host: EndingHost): void {
    this.startTick = -1;
    this.phaseIndex = -1;
    this.endingPlayed = true;
    this.cardUp = true;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) if (host.isPresent(s)) this.seenMask |= 1 << s;
    host.emit("ending.finished", { tick: tick as Tick, skippedByAll });
    this.payRewards(tick, host);
  }

  /**
   * A save taken during the timeline restores past it with the rewards unpaid: pay once a qualifying member has been
   * present for a few seconds (a shared room seeds the stored profiles in that time).
   */
  private stepUnpaid(tick: number, host: EndingHost): void {
    const ready = host.eligibleSlots().some((s) => host.rewardEligible === undefined || host.rewardEligible(s));
    if (!ready) {
      this.unpaidSince = -1;
      return;
    }
    if (this.unpaidSince < 0) this.unpaidSince = tick;
    if (tick - this.unpaidSince >= UNPAID_GRACE_S * host.tickHz) this.payRewards(tick, host);
  }

  private payRewards(tick: number, host: EndingHost): void {
    if (this.fulfilledRewardsPaid) return;
    this.fulfilledRewardsPaid = true;
    const r = this.table.rewards;
    const slots = host.eligibleSlots();
    const pay = this.fulfilledRewards;
    const comm = Math.max(0, Math.floor(pay.commendations));
    const xp = Math.max(0, Math.floor(pay.tenureBonusXp));
    const paid: number[] = [];
    for (const s of slots) {
      host.emit("achievement.unlocked", { tick: tick as Tick, achievementId: r.achievementId, actorSlot: s });
      host.emit("locker.unlocked", { tick: tick as Tick, actorSlot: s, itemId: r.lockerItemId, via: "fulfilled" });
      if (host.rewardEligible !== undefined && !host.rewardEligible(s)) continue;
      paid.push(s);
      const totalXp = host.creditMember?.(s, comm, xp) ?? xp;
      if (comm > 0)
        host.emit("commendations.awarded", { tick: tick as Tick, actorSlot: s, amount: comm, reason: "fulfilled" });
      if (xp > 0)
        host.emit("tenure.xp_awarded", { tick: tick as Tick, actorSlot: s, amount: xp, source: "fulfilled", totalXp });
    }
    host.emit("contract.rewards_granted", {
      tick: tick as Tick,
      achievementId: r.achievementId,
      lockerItemId: r.lockerItemId,
      tenureBonusXp: xp,
      commendations: comm,
      eligibleSlots: paid,
      pendingOffline: 0,
    });
  }

  apply(actor: number, intent: MetaEndingIntent, tick: number, host: EndingHost): MetaEndingResult {
    const requestId: RequestId = intent.requestId;
    const no = (code: MetaEndingRejectReason): MetaEndingResult => ({ requestId, ok: false, code });
    const yes: MetaEndingResult = { requestId, ok: true };
    const slotOk = actor >= 0 && actor < MAX_PLAYERS_PER_ROOM && host.isPresent(actor);
    switch (intent.kind) {
      case "ending_skip": {
        if (!this.fulfilled) return no("not_fulfilled");
        if (this.startTick < 0 || !slotOk) return no("ending_not_active");
        if (this.table.sequence.skippableAfterFirstView && ((this.seenMask >> actor) & 1) === 0)
          return no("skip_locked");
        if (((this.skippedMask >> actor) & 1) === 0) {
          this.skippedMask |= 1 << actor;
          host.emit("ending.skipped", { tick: tick as Tick, actorSlot: actor });
        }
        let all = true;
        for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++)
          if (host.isPresent(s) && ((this.skippedMask >> s) & 1) === 0) all = false;
        if (all) this.finish(tick, true, host);
        return yes;
      }
      case "ending_continue": {
        if (!this.fulfilled) return no("not_fulfilled");
        if (this.startTick >= 0) return no("ending_not_active");
        this.cardUp = false;
        if (!this.showcaseOpen) {
          this.showcaseOpen = true;
          host.emit("showcase.opened", { tick: tick as Tick, actorSlot: slotOk ? actor : null });
        }
        return yes;
      }
      case "beacon_run_start": {
        if (!this.showcaseOpen) return no("showcase_closed");
        if (!slotOk) return no("not_in_vehicle");
        if (this.runFrom[actor]! >= 0) return no("run_active");
        if (host.ridingOf(actor) < 0) return no("not_in_vehicle");
        const a = intent.fromBeacon | 0;
        const b = intent.toBeacon | 0;
        if (!(a >= 0 && a < BEACON_COUNT && b >= 0 && b < BEACON_COUNT)) return no("unknown_id");
        if (a === b) return no("same_beacon");
        if (this.beaconSet[a] === 0 || this.beaconSet[b] === 0) return no("beacon_not_set");
        const leg = this.arcM(a, b, host.moonRadiusM);
        const run = this.table.showcase.beaconRun;
        if (leg < run.minLegM) return no("leg_too_short");
        if (leg > run.maxLegM) return no("leg_too_long");
        this.runFrom[actor] = a;
        this.runTo[actor] = b;
        this.runStart[actor] = tick;
        this.runFootTicks[actor] = 0;
        this.runLegM[actor] = leg;
        host.emit("beacon_run.started", {
          tick: tick as Tick,
          actorSlot: actor,
          fromBeacon: a,
          toBeacon: b,
          legM: leg,
          parTimeS: leg / run.parSpeedMps,
        });
        return yes;
      }
      case "beacon_run_cancel": {
        if (!slotOk || this.runFrom[actor]! < 0) return no("no_run");
        this.cancelRun(actor, tick, "requested", host);
        return yes;
      }
      case "renewal_start": {
        if (!slotOk) return no("not_holder");
        if (host.canRenew !== undefined && !host.canRenew(actor)) return no("not_holder");
        const rt = this.table.renewal;
        if ((rt?.requireFulfilled ?? true) && !this.fulfilled) return no("not_fulfilled");
        if (this.startTick >= 0) return no("ending_not_active");
        if (this.renewalEnd >= 0) return no("renewal_pending");
        const countdownS = rt?.countdownS ?? 10;
        this.renewalEnd = tick + Math.max(1, Math.round(countdownS * host.tickHz));
        this.renewalBy = actor;
        this.cancelRuns(tick, "ending", host);
        host.emit("renewal.started", {
          tick: tick as Tick,
          actorSlot: actor,
          countdownS,
          contractId: host.contractId?.() ?? "",
        });
        return yes;
      }
      case "renewal_cancel": {
        if (this.renewalEnd < 0) return no("no_renewal");
        if (!slotOk) return no("not_holder");
        this.renewalEnd = -1;
        this.renewalBy = -1;
        host.emit("renewal.cancelled", { tick: tick as Tick, actorSlot: actor, reason: "requested" });
        return yes;
      }
      default:
        return no("unknown_id");
    }
  }

  /** A member left: drop their run. */
  removeSlot(slot: number, tick: number, host: EndingHost): void {
    if (this.runFrom[slot]! >= 0) this.cancelRun(slot, tick, "disconnected", host);
    this.skippedMask &= ~(1 << slot);
    if (this.renewalEnd >= 0 && this.renewalBy === slot) {
      this.renewalEnd = -1;
      this.renewalBy = -1;
      host.emit("renewal.cancelled", { tick: tick as Tick, actorSlot: slot, reason: "holder_left" });
    }
  }

  private arcM(a: number, b: number, radiusM: number): number {
    const d = this.beaconDir;
    const dot = d[3 * a]! * d[3 * b]! + d[3 * a + 1]! * d[3 * b + 1]! + d[3 * a + 2]! * d[3 * b + 2]!;
    return Math.acos(Math.max(-1, Math.min(1, dot))) * radiusM;
  }

  private stepRun(s: number, tick: number, host: EndingHost): void {
    const run = this.table.showcase.beaconRun;
    if (!host.isPresent(s)) return this.cancelRun(s, tick, "disconnected", host);
    if (host.ridingOf(s) < 0) {
      this.runFootTicks[s]!++;
      if (run.cancelAfterOnFootS > 0 && this.runFootTicks[s]! >= run.cancelAfterOnFootS * host.tickHz) {
        return this.cancelRun(s, tick, "left_vehicle", host);
      }
    } else this.runFootTicks[s] = 0;
    const p = this.dir;
    if (!host.avatarDir(s, p)) return;
    const b = this.runTo[s]!;
    const d = this.beaconDir;
    const dot = p.x * d[3 * b]! + p.y * d[3 * b + 1]! + p.z * d[3 * b + 2]!;
    const distM = Math.acos(Math.max(-1, Math.min(1, dot))) * host.moonRadiusM;
    if (distM > BEACON_RUN_FINISH_RADIUS_M) return;
    const a = this.runFrom[s]!;
    const timeMs = Math.round(((tick - this.runStart[s]!) * 1000) / host.tickHz);
    const parMs = (this.runLegM[s]! / run.parSpeedMps) * 1000;
    const m = run.medalParMult;
    const medal =
      timeMs <= parMs * m.gold
        ? "gold"
        : timeMs <= parMs * m.silver
          ? "silver"
          : timeMs <= parMs * m.bronze
            ? "bronze"
            : "none";
    const points = medal === "none" ? run.points.finish : run.points[medal];
    const key = `${a}-${b}`;
    const best = this.beaconRunBests[key];
    const personalBest = best === undefined || timeMs < best;
    if (personalBest) this.beaconRunBests[key] = Math.min(timeMs, 0xffff_ffff);
    this.beaconRunPoints = Math.min(0xffff_ffff, this.beaconRunPoints + points);
    this.runFrom[s] = -1;
    this.runTo[s] = -1;
    host.emit("beacon_run.finished", {
      tick: tick as Tick,
      actorSlot: s,
      fromBeacon: a,
      toBeacon: b,
      timeMs,
      medal,
      trickPoints: 0,
      points,
      personalBest,
    });
  }

  private cancelRuns(tick: number, reason: "ending", host: EndingHost): void {
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) if (this.runFrom[s]! >= 0) this.cancelRun(s, tick, reason, host);
  }

  private cancelRun(
    s: number,
    tick: number,
    reason: "requested" | "left_vehicle" | "ending" | "disconnected",
    host: EndingHost,
  ): void {
    this.runFrom[s] = -1;
    this.runTo[s] = -1;
    host.emit("beacon_run.cancelled", { tick: tick as Tick, actorSlot: s, reason });
  }

  runtime(tick: number, tickHz: number): EndingRuntime {
    if (this.startTick >= 0) {
      const phases = this.table.sequence.phases;
      const k = this.phaseIndex >= 0 ? this.phaseIndex : 0;
      return { phase: phases[k]!.id, elapsedS: (tick - this.startTick) / tickHz };
    }
    const phase: EndingViewPhase = this.cardUp ? "card" : "none";
    return { phase, elapsedS: this.cardUp ? this.table.sequence.totalS : 0 };
  }

  readout(tick: number, tickHz: number): EndingReadout {
    const rt = this.runtime(tick, tickHz);
    const runs: EndingReadout["runs"][number][] = [];
    const par = this.table.showcase.beaconRun.parSpeedMps;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      runs.push(
        this.runFrom[s]! >= 0
          ? {
              fromBeacon: this.runFrom[s]!,
              toBeacon: this.runTo[s]!,
              elapsedS: (tick - this.runStart[s]!) / tickHz,
              parTimeS: this.runLegM[s]! / par,
            }
          : null,
      );
    }
    return {
      ...rt,
      fulfilled: this.fulfilled,
      endingPlayed: this.endingPlayed,
      fulfilledRewardsPaid: this.fulfilledRewardsPaid,
      showcaseOpen: this.showcaseOpen,
      totalS: this.table.sequence.totalS,
      phaseIndex: this.startTick >= 0 ? Math.max(0, this.phaseIndex) : -1,
      skippedMask: this.skippedMask,
      seenMask: this.seenMask,
      beaconRunPoints: this.beaconRunPoints,
      runs,
      renewalRemainingS: this.renewalRemainingS(tick, tickHz),
      beaconRunBests: { ...this.beaconRunBests },
    };
  }

  // ---- Persistence ------------------------------------------------------------------------------------------------

  registerKeys(max: Map<string, number>): void {
    max.set(META_ENDING_FLAGS_KEY, 15);
    max.set(META_ENDING_SEEN_KEY, (1 << MAX_PLAYERS_PER_ROOM) - 1);
    max.set(`${META_ENDING_RAILSHOTS_KEY_PREFIX}0`, 0xff);
    max.set(`${META_ENDING_RAILSHOTS_KEY_PREFIX}1`, 0xff);
  }

  captureKeys(): Record<string, number> {
    const f =
      (this.fulfilled ? F_FULFILLED : 0) |
      (this.endingPlayed ? F_PLAYED : 0) |
      (this.fulfilledRewardsPaid ? F_PAID : 0) |
      (this.showcaseOpen ? F_SHOWCASE : 0);
    const out: Record<string, number> = {};
    if (f !== 0) out[META_ENDING_FLAGS_KEY] = f;
    if (this.seenMask !== 0) out[META_ENDING_SEEN_KEY] = this.seenMask & ((1 << MAX_PLAYERS_PER_ROOM) - 1);
    const rs = this.railshotsFired & 0xffff;
    if ((rs & 0xff) !== 0) out[`${META_ENDING_RAILSHOTS_KEY_PREFIX}0`] = rs & 0xff;
    if (rs >> 8 !== 0) out[`${META_ENDING_RAILSHOTS_KEY_PREFIX}1`] = rs >> 8;
    return out;
  }

  restoreKeys(gear: Record<string, number>): void {
    const f = gear[META_ENDING_FLAGS_KEY] ?? 0;
    delete gear[META_ENDING_FLAGS_KEY];
    this.fulfilled = (f & F_FULFILLED) !== 0;
    this.endingPlayed = (f & F_PLAYED) !== 0;
    this.fulfilledRewardsPaid = (f & F_PAID) !== 0;
    this.showcaseOpen = (f & F_SHOWCASE) !== 0;
    this.seenMask |= gear[META_ENDING_SEEN_KEY] ?? 0;
    delete gear[META_ENDING_SEEN_KEY];
    const r0 = gear[`${META_ENDING_RAILSHOTS_KEY_PREFIX}0`] ?? 0;
    const r1 = gear[`${META_ENDING_RAILSHOTS_KEY_PREFIX}1`] ?? 0;
    delete gear[`${META_ENDING_RAILSHOTS_KEY_PREFIX}0`];
    delete gear[`${META_ENDING_RAILSHOTS_KEY_PREFIX}1`];
    this.railshotsFired = (r0 & 0xff) | ((r1 & 0xff) << 8);
    this.startTick = -1;
    this.phaseIndex = -1;
    this.unpaidSince = -1;
    // A save taken mid-timeline resumes at the card (the timeline is a one-off moment).
    this.cardUp = this.fulfilled && !this.showcaseOpen;
    if (this.fulfilled && !this.endingPlayed) this.endingPlayed = true;
    this.runFrom.fill(-1);
    this.runTo.fill(-1);
  }

  captureState(): MetaEndingState {
    return {
      endingPlayed: this.endingPlayed,
      fulfilledRewardsPaid: this.fulfilledRewardsPaid,
      showcaseOpen: this.showcaseOpen,
      beaconRunBests: { ...this.beaconRunBests },
      beaconRunPoints: this.beaconRunPoints,
      flareBeaconPlots: this.beaconPlot.some((p) => p >= 0) ? Array.from(this.beaconPlot) : [],
    };
  }

  /** Saved Flare Beacon plots of the last `restoreState` (the room re-places them through its grid). */
  restoredBeaconPlots: readonly number[] = [];

  /** Untrusted input: parsed with the contract schema; false (unchanged) when invalid. */
  restoreState(input: MetaEndingStateInput): boolean {
    const r = MetaEndingStateSchema.safeParse(input);
    if (!r.success) return false;
    this.endingPlayed = r.data.endingPlayed || this.endingPlayed;
    this.fulfilledRewardsPaid = r.data.fulfilledRewardsPaid || this.fulfilledRewardsPaid;
    this.showcaseOpen = r.data.showcaseOpen || this.showcaseOpen;
    if (this.showcaseOpen || this.endingPlayed) this.fulfilled = true;
    this.beaconRunBests = { ...r.data.beaconRunBests };
    this.beaconRunPoints = r.data.beaconRunPoints;
    this.restoredBeaconPlots = r.data.flareBeaconPlots;
    return true;
  }
}

/** Phase ids in order (re-export for readers). */
export const ENDING_TIMELINE_PHASES = ENDING_PHASE_IDS;
