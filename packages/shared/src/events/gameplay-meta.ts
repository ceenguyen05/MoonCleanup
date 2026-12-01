// @contract events/gameplay-meta v1 (M2-W11 contracts half, additive; no PROTOCOL_VERSION bump)
// @consumers packages/sim (meta/: emits), apps/client/src/{ui,visuals,audio,animation} (listen: Contract Fulfilled card,
//   ending sequence, Locker, Beacon Run HUD), apps/server/src/{net,persistence} (listen: profile payout, Locker unlock
//   persistence); merged into SimEventMap by events/gameplay (`SimEventMap extends SimEventMapMeta`)
//
// Ending, Showcase Moon, Tenure and Locker events. They travel in `sim_events` like every sim event. The v2 event
// `contract.fulfilled` (events/gameplay-v2) stays the moment of Fulfilment; the events here follow it in order:
// `contract.fulfilled` -> `ending.started` -> `ending.phase`* -> (`ending.skipped`) -> `ending.finished` ->
// `contract.rewards_granted` (+ `achievement.unlocked`, `locker.unlocked`, `tenure.xp_awarded`,
// `commendations.awarded`, `tenure.level_up`) -> `showcase.opened` after `ending_continue`.

import type { EndingPhaseId } from "../config/ending.schema";
import type {
  BeaconRunCancelReason,
  BeaconRunMedal,
  EndingStats,
  LockerUnlockVia,
  RenewalCancelReason,
  TenureAwardSource,
} from "../sim/meta-ending";
import type { BeaconRunCourseMode } from "../sim/beacon-run";
import type { NoticePhraseId, NoticeRemoveReason, PuckTossCancelReason, PuckTossMedal } from "../sim/break-room";
import type { EventActor, SimEventBase } from "./gameplay";

/** The ending timeline began; every client plays it from `startTick`. */
export interface EndingStartedEvent extends SimEventBase {
  /** Timeline length in seconds (`ending.json` `sequence.totalS`). */
  readonly durationS: number;
  /** False on the first view of the profile (skip locked); the host fills it per receiving client when it can. */
  readonly skippable: boolean;
  /** Letter stats shown by the DOT performance letter. */
  readonly stats: EndingStats;
}
/** A timeline phase began (tick-driven, so every client agrees). */
export interface EndingPhaseEvent extends SimEventBase {
  readonly phase: EndingPhaseId;
  readonly index: number;
}
/** A member skipped the rest of the timeline for themselves. */
export interface EndingSkippedEvent extends SimEventBase {
  readonly actorSlot: EventActor;
}
/** The timeline ended (or everyone skipped); the Contract Fulfilled card is up. */
export interface EndingFinishedEvent extends SimEventBase {
  readonly skippedByAll: boolean;
}
/** The Fulfilment payout was applied once (room side). Profile payout of offline members is a pending reward. */
export interface ContractRewardsGrantedEvent extends SimEventBase {
  readonly achievementId: string;
  readonly lockerItemId: string;
  readonly tenureBonusXp: number;
  readonly commendations: number;
  /** Slots paid now (>= `rewardEligibility.minCreditedPlots` or `minActiveS`). */
  readonly eligibleSlots: readonly number[];
  /** Eligible members who were offline; their rewards wait as `ProfileMeta.pendingRewards`. */
  readonly pendingOffline: number;
}
/** Free roam opened (feature `showcase_moon`). */
export interface ShowcaseOpenedEvent extends SimEventBase {
  readonly actorSlot: EventActor;
}

export interface TenureXpAwardedEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  readonly amount: number;
  readonly source: TenureAwardSource;
  /** Total XP after the award. */
  readonly totalXp: number;
}

export interface LockerUnlockedEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  /** `locker.<name>` (meta.json `locker`). */
  readonly itemId: string;
  readonly via: LockerUnlockVia;
}
export interface LockerEquippedEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  /** Null = unequipped. */
  readonly itemId: string | null;
}

export interface BeaconRunStartedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly fromBeacon: number;
  readonly toBeacon: number;
  readonly legM: number;
  /** Par time in seconds (legM / parSpeedMps). */
  readonly parTimeS: number;
  /** Additive (M3 Beacon Run, sim/beacon-run): course mode, key and gates (beacon indexes, start first). */
  readonly mode?: BeaconRunCourseMode;
  readonly courseKey?: string;
  readonly gates?: readonly number[];
  /** Additive: the runner's best on this course in ticks (0 = none) and the room record (0 = none). */
  readonly bestTicks?: number;
  readonly roomBestTicks?: number;
}
/** M3 Beacon Run (additive): a runner reached an intermediate gate of the course. */
export interface BeaconRunCheckpointEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly courseKey: string;
  /** Index into the course gates (1 .. gatesTotal - 2) and the beacon there. */
  readonly gate: number;
  readonly beacon: number;
  readonly gatesTotal: number;
  /** Elapsed ticks / ms since the start (sim-timed). */
  readonly splitTicks: number;
  readonly splitMs: number;
  /** Split minus the runner's best split at this gate, ticks (null = no best on this course). */
  readonly deltaTicks: number | null;
}
export interface BeaconRunFinishedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly fromBeacon: number;
  readonly toBeacon: number;
  readonly timeMs: number;
  readonly medal: BeaconRunMedal;
  readonly trickPoints: number;
  /** Cosmetic points paid for the run (medal + tricks). */
  readonly points: number;
  readonly personalBest: boolean;
  /** Additive (M3 Beacon Run): authoritative time in ticks, course key / mode, splits and whether it is the room record. */
  readonly timeTicks?: number;
  readonly courseKey?: string;
  readonly mode?: BeaconRunCourseMode;
  readonly splitTicks?: readonly number[];
  readonly roomRecord?: boolean;
}
export interface BeaconRunCancelledEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly reason: BeaconRunCancelReason;
}

/** Renewal countdown began (`renewal_start`); the host opens a fresh Contract on `renewal.ready`. */
export interface RenewalStartedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly countdownS: number;
  readonly contractId: string;
}
export interface RenewalCancelledEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  readonly reason: RenewalCancelReason;
}
/** Countdown done: the host archives this Contract and starts the next one carrying `ending.json` `renewalCarryOver`. */
export interface RenewalReadyEvent extends SimEventBase {
  readonly contractId: string;
  /** Members present at the hand-over. */
  readonly memberSlots: readonly number[];
}

// ---- Break Room (M3-W3-T04; sim/break-room) --------------------------------------------------------------------------

export interface PuckTossStartedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly tossesPerRound: number;
  /** Lane length of each toss, metres. */
  readonly lanesM: readonly number[];
}
/** A toss left the hand; it lands at `landTick` (the visual flies the arc from the same launch numbers). */
export interface PuckTossThrownEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly tossIndex: number;
  readonly speedMps: number;
  /** Lateral aim, degrees (right positive). */
  readonly aimDeg: number;
  readonly landTick: number;
}
export interface PuckTossLandedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly tossIndex: number;
  /** Landing point in lane space, metres: `alongM` from the toss line, `acrossM` right of the lane centre. */
  readonly alongM: number;
  readonly acrossM: number;
  /** Distance from the target centre, metres (centimetre resolution). */
  readonly missM: number;
  /** Ring index hit (0 = bull), -1 = off the target. */
  readonly ring: number;
  readonly points: number;
  readonly roundScore: number;
}
export interface PuckTossFinishedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly score: number;
  readonly bulls: number;
  readonly medal: PuckTossMedal;
  /** 1-based rank on the Contract board after this round, -1 when not on the board. */
  readonly boardRank: number;
  /** New best of the whole Contract board. */
  readonly roomRecord: boolean;
  /** New personal best of this member on the board. */
  readonly personalBest: boolean;
}
export interface PuckTossCancelledEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly reason: PuckTossCancelReason;
}
export interface NoticePostedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly messageId: number;
  readonly phraseId: NoticePhraseId | null;
  /** Sanitised free text (null for a preset phrase). */
  readonly text: string | null;
  readonly authorName: string;
}
export interface NoticeRemovedEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  readonly messageId: number;
  readonly reason: NoticeRemoveReason;
}

/**
 * `suit.warning` kinds (M4-07, additive; no PROTOCOL_VERSION bump: new sim event names flow through `sim_events`).
 * `low`: power fell through a `movement.json suitPower.warnPcts` threshold (once per crossing, re-armed with
 * hysteresis); `brownout`: power hit 0 (slower movement, never damage); `restored`: brownout cleared. Grid power keeps
 * its own `power.brownout`.
 */
export const SUIT_WARNING_KINDS = ["low", "brownout", "restored"] as const;
export type SuitWarningKind = (typeof SUIT_WARNING_KINDS)[number];
export interface SuitWarningEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  readonly kind: SuitWarningKind;
  /** `low`: index into `warnPcts` (0 = first, mildest; higher = more severe). -1 for `brownout` / `restored`. */
  readonly level: number;
  /** `low`: the crossed threshold %; `brownout`: 0; `restored`: `brownoutClearPct`. */
  readonly thresholdPct: number;
}

/**
 * Micrometeor showers (M4-21, additive; no PROTOCOL_VERSION bump). `incoming`: a shower starts in `leadS` seconds;
 * `started` / `ended`: impacts begin / stop. `hazard.impact`: one exposed wearer was hit (small suit power loss).
 */
export const HAZARD_SHOWER_PHASES = ["incoming", "started", "ended"] as const;
export type HazardShowerPhase = (typeof HAZARD_SHOWER_PHASES)[number];
export interface HazardShowerEvent extends SimEventBase {
  readonly kind: "micrometeor";
  readonly phase: HazardShowerPhase;
  /** `incoming`: seconds until impacts start; otherwise 0. */
  readonly leadS: number;
}
export interface HazardImpactEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  readonly kind: "micrometeor";
  /** Suit power left after the hit, whole %. */
  readonly powerPct: number;
}

export interface SimEventMapMeta {
  "hazard.shower": HazardShowerEvent;
  "hazard.impact": HazardImpactEvent;
  "suit.warning": SuitWarningEvent;
  "puck_toss.started": PuckTossStartedEvent;
  "puck_toss.thrown": PuckTossThrownEvent;
  "puck_toss.landed": PuckTossLandedEvent;
  "puck_toss.finished": PuckTossFinishedEvent;
  "puck_toss.cancelled": PuckTossCancelledEvent;
  "notice.posted": NoticePostedEvent;
  "notice.removed": NoticeRemovedEvent;
  "renewal.started": RenewalStartedEvent;
  "renewal.cancelled": RenewalCancelledEvent;
  "renewal.ready": RenewalReadyEvent;
  "ending.started": EndingStartedEvent;
  "ending.phase": EndingPhaseEvent;
  "ending.skipped": EndingSkippedEvent;
  "ending.finished": EndingFinishedEvent;
  "contract.rewards_granted": ContractRewardsGrantedEvent;
  "showcase.opened": ShowcaseOpenedEvent;
  "tenure.xp_awarded": TenureXpAwardedEvent;
  "locker.unlocked": LockerUnlockedEvent;
  "locker.equipped": LockerEquippedEvent;
  "beacon_run.started": BeaconRunStartedEvent;
  "beacon_run.checkpoint": BeaconRunCheckpointEvent;
  "beacon_run.finished": BeaconRunFinishedEvent;
  "beacon_run.cancelled": BeaconRunCancelledEvent;
}

export const SIM_EVENT_NAMES_META = [
  "ending.started",
  "ending.phase",
  "ending.skipped",
  "ending.finished",
  "contract.rewards_granted",
  "showcase.opened",
  "tenure.xp_awarded",
  "locker.unlocked",
  "locker.equipped",
  "beacon_run.started",
  "beacon_run.checkpoint",
  "beacon_run.finished",
  "beacon_run.cancelled",
  "renewal.started",
  "renewal.cancelled",
  "renewal.ready",
  "puck_toss.started",
  "puck_toss.thrown",
  "puck_toss.landed",
  "puck_toss.finished",
  "puck_toss.cancelled",
  "notice.posted",
  "notice.removed",
  "suit.warning",
  "hazard.shower",
  "hazard.impact",
] as const satisfies readonly (keyof SimEventMapMeta)[];
