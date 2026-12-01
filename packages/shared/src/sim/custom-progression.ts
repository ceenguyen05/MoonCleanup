// @contract sim/custom-progression v1 (M2-CP-T01, additive; no PROTOCOL_VERSION / SAVE_FORMAT_VERSION bump)
// @consumers packages/sim (reviews/, flight plan, refit, grades, assay, docket, meta: route the intents, keep the state,
//   emit the events), apps/client/src/{ui,gameplay,net,sim-host,audio} (send intents through RoomHost.sendIntent, render
//   the state), apps/server/src/{net,persistence} (route intents, persist `ProfileMeta` in the profile JSON)
//
// Brightside Program (docs/design/custom-progression-m2.md sections 7-8). This file holds:
//  - the room-side progression STATE (`CustomProgressionState`): the optional-with-default save keys of
//    `SaveProgressSchema` and the payload of the `progression.state_changed` event (UI source of truth, no ShiftState
//    change);
//  - the profile-side `ProfileMeta` (Tenure, Commendations, Certifications, Benefits, Locker, pending rewards);
//  - the intents (`CustomProgressionIntent`) and their reject codes. Events live in events/gameplay-v2.
// Every key is optional-with-default so v2 saves and old profiles parse unchanged; `custom-progression.json`
// `enabled: false` leaves them untouched (parsers return the zero state).

import { z } from "zod";
import { EntityIdSchema, RequestIdSchema, StructureIdSchema } from "../ids";
import type { EntityId, RequestId, StructureId } from "../ids";
import { FormationIdSchema } from "../config/robots.schema";
import type { FormationId } from "../config/robots.schema";
import { BeaconRunPlayerRecordsSchema } from "./beacon-run";
import { PuckTossPlayerBestSchema } from "./break-room";
import { BEACON_COUNT } from "./shift-state";

const U8 = z.int().min(0).max(0xff);
const U32 = z.int().min(0).max(0xffff_ffff);
const Id = z.string().min(1).max(64);

// ---- Room-side state (save keys, additive to SaveProgress) --------------------------------------------------------

export const DocketGoalStateSchema = z.object({
  /** Template id (`docket.<name>`). */
  id: Id,
  progress: U32,
  /** True once the final tier is reached. */
  done: z.boolean(),
  /** Open tier, 0-based (M4-19 escalating steps). Absent = tier 0 (saves from before tiers). Additive, no version bump. */
  tier: U8.optional(),
  /** Target of the open tier, frozen when the tier opened. Absent = live stage target (saves from before tiers). */
  target: U32.optional(),
});
export type DocketGoalState = z.infer<typeof DocketGoalStateSchema>;

export const DocketStateSchema = z.object({
  /** Dockets issued in this shift so far (also the serial of the active docket). */
  issuedCount: U32,
  /** Dockets issued on the current UTC day (cap `shift-docket.maxPerDay`). */
  issuedTodayUtc: U8,
  /** Shift-active seconds counted toward the next issue. */
  activeSeconds: z.number().min(0),
  /** Goals of the active docket; empty while none is open. */
  goals: z.array(DocketGoalStateSchema).max(8),
});
export type DocketState = z.infer<typeof DocketStateSchema>;

export const DEFAULT_DOCKET_STATE: DocketState = { issuedCount: 0, issuedTodayUtc: 0, activeSeconds: 0, goals: [] };

/** Most waypoints one Carryall Convoy route keeps (game-data `tuning.convoy.maxPoints` is clamped to it). */
export const CONVOY_MAX_POINTS = 64;
/** Most Convoy routes a room keeps (one per Carryall). */
export const CONVOY_MAX_ROUTES = 4;

/** One recorded Carryall Convoy route (Review 2 feature `carryall_convoy`). */
export const ConvoyRouteStateSchema = z.object({
  /** Carryall entity id the route belongs to. */
  vehicleId: U32,
  /** Slot that recorded it (cargo drops count against this member's loose cap). */
  ownerSlot: z.int().min(0).max(31),
  /** Waypoint plot ids in driving order (first = load end, last = unload end). */
  points: z.array(U32).max(CONVOY_MAX_POINTS),
  /** Shuttling right now (resumes after a restore). */
  running: z.boolean().default(false),
  /**
   * Additive: exact unit directions of the load end (0..2) and unload end (3..5), where the driver started and finished
   * recording; the autopilot parks there instead of at the end plot centres. Absent (older saves): plot centres.
   */
  ends: z.array(z.number().finite()).length(6).optional(),
});
export type ConvoyRouteState = z.output<typeof ConvoyRouteStateSchema>;

/** Save keys of the custom progression layer (spec section 7). Each key optional-with-default. */
export const CustomProgressionStateSchema = z.object({
  /** Bit N = Review N+1 reached (`shineMilestonesPct` stays for the baseline celebration). */
  reviewsReached: U8.default(0),
  /** Bit N = Review N+1 Brief sealed. */
  reviewsSealed: U8.default(0),
  /** Flat progress per Brief task, in `performance-reviews.json` order (review, then task). */
  briefProgress: z.array(U32).max(64).default([]),
  /** Flight Plan line id (`flight.keen_beak`) to owned level. */
  flightPlanLevels: z.record(Id, U8).default({}),
  /** Owned one-off Flight Plan items (`flight.auto_relocate`). */
  flightItems: z.array(Id).max(16).default([]),
  /** Vehicle instance id (decimal string of the entity id) to Refit level 0..3. */
  refitLevels: z.record(Id, U8).default({}),
  /** Machine structure id (decimal string) to bought Grade. */
  grades: z.record(Id, U8).default({}),
  /** Stable Core Sample ids found (profile-level reward paid once per account, not per found event). */
  coreSamplesFound: z.array(U32).max(256).default([]),
  /** Custodian player id to tagged Flare Beacon id (decimal string index). */
  workFrontTags: z.record(Id, Id).default({}),
  formation: FormationIdSchema.default("spread"),
  docket: DocketStateSchema.default(DEFAULT_DOCKET_STATE),
  /** Brightside Monument tiers built (0..7). */
  monumentTier: U8.default(0),
  /** Free issues earned by sealing a Brief and not yet claimed: `<kind>:<refId>` ids, one per unit. */
  freeIssuesPending: z.array(Id).max(64).default([]),
  /** Bit N = Probation Checklist item N (onboarding.json `probation` order) done; all bits = Docket may start. */
  probationMask: U8.default(0),
  /** Additive: recorded Carryall Convoy routes. */
  convoyRoutes: z.array(ConvoyRouteStateSchema).max(CONVOY_MAX_ROUTES).default([]),
  /**
   * Additive: player ids whose contract-start Benefits (Signing Bonus, Pre-Approved Motor Pool, Fleet Voucher) were
   * applied in this Contract (once per member per Contract; a Renewal starts a fresh list).
   */
  benefitPackPaid: z.array(Id).max(64).default([]),
});
/** Decoded (defaults applied) state. */
export type CustomProgressionState = z.output<typeof CustomProgressionStateSchema>;
/** Input shape (all keys optional). */
export type CustomProgressionStateInput = z.input<typeof CustomProgressionStateSchema>;

/** Zero state used when the module is off or a save predates the layer. */
export const ZERO_CUSTOM_PROGRESSION_STATE: CustomProgressionState = CustomProgressionStateSchema.parse({});

/** Remote Assay cooldowns are runtime only (never saved). */
export interface RemoteAssayRuntime {
  readonly cooldownRemainingS: number;
  readonly uplinkRemainingS: number;
}

// ---- Per-member effects (Certifications + Benefits; runtime only, never saved) -------------------------------------

/**
 * Resolved Certification / Benefit effects of one member (`RoomSim.memberModifiers(slot)`; also the payload of
 * `member.modifiers_changed`). The sim applies the gameplay ones itself (tool rate, Lope, throw, vehicle speed, swap
 * time, build/Settle rate, Spot Check range, contract-start pack); the client applies the presentation ones
 * (`vehicleCameraSteady`).
 */
export interface MemberModifiers {
  /** Cleaning stroke rate multiplier (Finisher). */
  readonly toolRateMult: number;
  /** Lope speed multiplier (Lope Training). */
  readonly lopeSpeedMult: number;
  /** Puck / stack throw speed multiplier (Railhand). */
  readonly throwSpeedMult: number;
  /** Driven vehicle cruise multiplier (Driver). */
  readonly vehicleSpeedMult: number;
  /** Holster swap time multiplier (Quick Clip; lower is faster). */
  readonly toolSwapTimeMult: number;
  /** Build / Settle rate multiplier (Assembly). */
  readonly buildRateMult: number;
  /** Spot Check range, metres (Finisher sets it; base otherwise). */
  readonly spotCheckRangeM: number;
  /** Lumens paid into the shared wallet on the member's first join of a Contract (Signing Bonus). */
  readonly signingBonusLm: number;
  /** Free Motor Pool issue on the first join of a Contract (Pre-Approved Motor Pool). */
  readonly startsWithMotorPool: boolean;
  /** Free vehicle issue tier on the first join of a Contract, 0 = none (Fleet Voucher: 1 = first paid vehicle). */
  readonly startVehicleTier: number;
  /** Client: steadier vehicle camera (Comfort Seat: less shake / roll). */
  readonly vehicleCameraSteady: boolean;
  /** Remote Assay usable before its Review (Courier Pass). */
  readonly remoteAssayEarly: boolean;
  /** Driven vehicle boost meter capacity multiplier (Comfort Seat +5%: 4.0 s -> 4.2 s). Absent = 1. */
  readonly vehicleBoostMeterMult?: number;
}

export const NEUTRAL_MEMBER_MODIFIERS: MemberModifiers = Object.freeze({
  toolRateMult: 1,
  lopeSpeedMult: 1,
  throwSpeedMult: 1,
  vehicleSpeedMult: 1,
  toolSwapTimeMult: 1,
  buildRateMult: 1,
  spotCheckRangeM: 0,
  signingBonusLm: 0,
  startsWithMotorPool: false,
  startVehicleTier: 0,
  vehicleCameraSteady: false,
  remoteAssayEarly: false,
  vehicleBoostMeterMult: 1,
});

// ---- Profile-side meta (profile JSON, no schema bump) -------------------------------------------------------------

export const PENDING_REWARD_KINDS = ["tenureXp", "commendations"] as const;
export type PendingRewardKind = (typeof PENDING_REWARD_KINDS)[number];

export const PendingRewardSchema = z.object({
  /** Contract whose eligibility produced the reward. */
  contractId: z.string().min(1).max(64),
  kind: z.enum(PENDING_REWARD_KINDS),
  amount: z.int().min(0),
  /** Display reason, e.g. `review.r3`, `docket`. */
  reason: z.string().max(64).optional(),
});
export type PendingReward = z.infer<typeof PendingRewardSchema>;

export const ProfileMetaSchema = z.object({
  tenureXp: z.number().min(0).default(0),
  commendationsBalance: z.int().min(0).default(0),
  commendationsEarnedTotal: z.int().min(0).default(0),
  /** Equipped Certification ids (`cert.<name>`), limited by slots. */
  certs: z.array(Id).max(8).default([]),
  /** Owned Certifications (an equipped one must be owned). */
  certsOwned: z.array(Id).max(16).default([]),
  /** Owned Benefits Package ids (`benefit.<name>`). */
  benefits: z.array(Id).max(64).default([]),
  lockerOwned: z.array(Id).max(256).default([]),
  lockerEquipped: Id.nullable().default(null),
  /** Rewards earned while offline, applied at next login. */
  pendingRewards: z.array(PendingRewardSchema).max(64).default([]),
  /** Core Sample ids already rewarded for this account (one Commendation each, never per contract). */
  coreSamplesRewarded: z.array(U32).max(256).default([]),
  /** M2-W11 (additive): the Contract Fulfilled ending was seen once; unlocks skipping it (hold B / Esc). */
  endingSeen: z.boolean().default(false),
  /** M2-W11 (additive): contract ids whose Fulfilment payout (Tenure bonus, Commendations, Locker item) was applied: once per contract. */
  fulfilledContracts: z.array(Id).max(256).default([]),
  /**
   * M3-W1-T05 (additive): personal Beacon Run bests per course key (`BeaconRunPlayerRecords`). A malformed stored value
   * parses as absent (`.catch`) so it never blocks the rest of the profile; the host then does not seed it.
   */
  beaconRun: BeaconRunPlayerRecordsSchema.optional().catch(undefined),
  /** M3-W3 (additive): personal Puck Toss best (`PuckTossPlayerBest`); malformed parses as absent, like `beaconRun`. */
  puckToss: PuckTossPlayerBestSchema.optional().catch(undefined),
});
export type ProfileMeta = z.output<typeof ProfileMetaSchema>;
export type ProfileMetaInput = z.input<typeof ProfileMetaSchema>;
export const ZERO_PROFILE_META: ProfileMeta = ProfileMetaSchema.parse({});

// ---- Intents ------------------------------------------------------------------------------------------------------
//
//   - `flight_plan_buy`    buy the next level of a Flight Plan line, or a one-off item (`flight.auto_relocate`);
//   - `refit_buy`          buy the next Refit level of a vehicle you own;
//   - `grade_buy`          buy the next Grade of a machine (Grade II-III);
//   - `work_front_tag`     tag (index) or clear (null) your Work Front on a Flare Beacon;
//   - `formation_set`      set the flock formation (Dispatch role / certification);
//   - `remote_assay_pour`  pour your Dust Cell through the uplink (90% value after 10 s, 60 s cooldown);
//   - `free_issue_claim`   spend a pending free issue (`freeIssuesPending` id);
//   - `docket_accept`      acknowledge the issued Shift Docket (UI starts the tracker; the sim also auto-activates);
//   - `brief_track`        pin one Review's Brief in the HUD tracker (UI preference, local, never changes sim state);
//   - `monument_build`     build the next Brightside Monument tier (cosmetic sink; income-minutes x headcount);
//   - profile-side: `cert_buy`, `cert_equip`, `benefit_buy`, `locker_buy`, `locker_equip` (spend Commendations).

export interface FlightPlanBuyIntent {
  readonly kind: "flight_plan_buy";
  readonly requestId: RequestId;
  /** `flight.<id>`: a line (buys the next level) or an item. */
  readonly flightId: string;
}
export interface RefitBuyIntent {
  readonly kind: "refit_buy";
  readonly requestId: RequestId;
  readonly vehicleId: EntityId;
}
export interface GradeBuyIntent {
  readonly kind: "grade_buy";
  readonly requestId: RequestId;
  readonly structureId: StructureId;
}
export interface WorkFrontTagIntent {
  readonly kind: "work_front_tag";
  readonly requestId: RequestId;
  /** Flare Beacon index 0..11, or null to clear your tag. */
  readonly beaconIndex: number | null;
}
export interface FormationSetIntent {
  readonly kind: "formation_set";
  readonly requestId: RequestId;
  readonly formation: FormationId;
}
export interface RemoteAssayPourIntent {
  readonly kind: "remote_assay_pour";
  readonly requestId: RequestId;
}
export interface FreeIssueClaimIntent {
  readonly kind: "free_issue_claim";
  readonly requestId: RequestId;
  /** Entry of `freeIssuesPending`. */
  readonly issueId: string;
}
export interface DocketAcceptIntent {
  readonly kind: "docket_accept";
  readonly requestId: RequestId;
  /** Serial of the issued docket (`DocketState.issuedCount`). */
  readonly docketId: number;
}
export interface MonumentBuildIntent {
  readonly kind: "monument_build";
  readonly requestId: RequestId;
}
/**
 * Carryall Convoy recording (feature `carryall_convoy`): `start` while driving a Carryall samples its path; `finish`
 * stores the route (replacing that Carryall's old one); `clear` deletes it. `vehicleId` -1 = the Carryall you drive.
 */
export interface ConvoyRecordIntent {
  readonly kind: "convoy_record";
  readonly requestId: RequestId;
  readonly vehicleId: number;
  readonly action: "start" | "finish" | "clear";
}
/** Starts (`run: true`) or stops the Carryall shuttling its recorded route (nobody may be driving it). */
export interface ConvoyRunIntent {
  readonly kind: "convoy_run";
  readonly requestId: RequestId;
  /** Carryall entity id, or -1 = the nearest Carryall with a route within reach. */
  readonly vehicleId: number;
  readonly run: boolean;
}
export interface BriefTrackIntent {
  readonly kind: "brief_track";
  readonly requestId: RequestId;
  readonly reviewId: string;
}
export interface CertBuyIntent {
  readonly kind: "cert_buy";
  readonly requestId: RequestId;
  readonly certId: string;
}
export interface CertEquipIntent {
  readonly kind: "cert_equip";
  readonly requestId: RequestId;
  readonly certId: string;
  readonly equip: boolean;
}
export interface BenefitBuyIntent {
  readonly kind: "benefit_buy";
  readonly requestId: RequestId;
  readonly benefitId: string;
}
export interface LockerBuyIntent {
  readonly kind: "locker_buy";
  readonly requestId: RequestId;
  readonly itemId: string;
}
export interface LockerEquipIntent {
  readonly kind: "locker_equip";
  readonly requestId: RequestId;
  /** Null unequips. */
  readonly itemId: string | null;
}

/** Intents the RoomSim routes (room-side state). */
export type CustomProgressionSimIntent =
  | FlightPlanBuyIntent
  | RefitBuyIntent
  | GradeBuyIntent
  | WorkFrontTagIntent
  | FormationSetIntent
  | RemoteAssayPourIntent
  | FreeIssueClaimIntent
  | DocketAcceptIntent
  | MonumentBuildIntent
  | ConvoyRecordIntent
  | ConvoyRunIntent;
/** Intents handled on the profile (Tenure/Commendations side; server or Solo host, never the tick loop). */
export type CustomProgressionProfileIntent =
  CertBuyIntent | CertEquipIntent | BenefitBuyIntent | LockerBuyIntent | LockerEquipIntent;
/** UI-local intent. */
export type CustomProgressionUiIntent = BriefTrackIntent;

export type CustomProgressionIntent =
  CustomProgressionSimIntent | CustomProgressionProfileIntent | CustomProgressionUiIntent;
export type CustomProgressionIntentKind = CustomProgressionIntent["kind"];

export const CUSTOM_PROGRESSION_SIM_INTENT_KINDS = [
  "flight_plan_buy",
  "refit_buy",
  "grade_buy",
  "work_front_tag",
  "formation_set",
  "remote_assay_pour",
  "free_issue_claim",
  "docket_accept",
  "monument_build",
  "convoy_record",
  "convoy_run",
] as const satisfies readonly CustomProgressionSimIntent["kind"][];
export const CUSTOM_PROGRESSION_PROFILE_INTENT_KINDS = [
  "cert_buy",
  "cert_equip",
  "benefit_buy",
  "locker_buy",
  "locker_equip",
] as const satisfies readonly CustomProgressionProfileIntent["kind"][];
export const CUSTOM_PROGRESSION_INTENT_KINDS = [
  ...CUSTOM_PROGRESSION_SIM_INTENT_KINDS,
  ...CUSTOM_PROGRESSION_PROFILE_INTENT_KINDS,
  "brief_track",
] as const satisfies readonly CustomProgressionIntentKind[];

export const FlightPlanBuyPayloadSchema = z.object({ requestId: RequestIdSchema, flightId: Id });
export const RefitBuyPayloadSchema = z.object({ requestId: RequestIdSchema, vehicleId: EntityIdSchema });
export const GradeBuyPayloadSchema = z.object({ requestId: RequestIdSchema, structureId: StructureIdSchema });
export const WorkFrontTagPayloadSchema = z.object({
  requestId: RequestIdSchema,
  beaconIndex: z
    .int()
    .min(0)
    .max(BEACON_COUNT - 1)
    .nullable(),
});
export const FormationSetPayloadSchema = z.object({ requestId: RequestIdSchema, formation: FormationIdSchema });
export const RemoteAssayPourPayloadSchema = z.object({ requestId: RequestIdSchema });
export const FreeIssueClaimPayloadSchema = z.object({ requestId: RequestIdSchema, issueId: Id });
export const DocketAcceptPayloadSchema = z.object({ requestId: RequestIdSchema, docketId: U32 });
export const BriefTrackPayloadSchema = z.object({ requestId: RequestIdSchema, reviewId: Id });
export const CertBuyPayloadSchema = z.object({ requestId: RequestIdSchema, certId: Id });
export const CertEquipPayloadSchema = z.object({ requestId: RequestIdSchema, certId: Id, equip: z.boolean() });
export const BenefitBuyPayloadSchema = z.object({ requestId: RequestIdSchema, benefitId: Id });
export const LockerBuyPayloadSchema = z.object({ requestId: RequestIdSchema, itemId: Id });
export const LockerEquipPayloadSchema = z.object({ requestId: RequestIdSchema, itemId: Id.nullable() });
const ConvoyVehicleIdSchema = z.int().min(-1).max(0xffff_ffff);
export const ConvoyRecordPayloadSchema = z.object({
  requestId: RequestIdSchema,
  vehicleId: ConvoyVehicleIdSchema,
  action: z.enum(["start", "finish", "clear"]),
});
export const ConvoyRunPayloadSchema = z.object({
  requestId: RequestIdSchema,
  vehicleId: ConvoyVehicleIdSchema,
  run: z.boolean(),
});

export const CustomProgressionSimIntentSchema = z.discriminatedUnion("kind", [
  FlightPlanBuyPayloadSchema.extend({ kind: z.literal("flight_plan_buy") }),
  RefitBuyPayloadSchema.extend({ kind: z.literal("refit_buy") }),
  GradeBuyPayloadSchema.extend({ kind: z.literal("grade_buy") }),
  WorkFrontTagPayloadSchema.extend({ kind: z.literal("work_front_tag") }),
  FormationSetPayloadSchema.extend({ kind: z.literal("formation_set") }),
  RemoteAssayPourPayloadSchema.extend({ kind: z.literal("remote_assay_pour") }),
  FreeIssueClaimPayloadSchema.extend({ kind: z.literal("free_issue_claim") }),
  DocketAcceptPayloadSchema.extend({ kind: z.literal("docket_accept") }),
  z.object({ requestId: RequestIdSchema, kind: z.literal("monument_build") }),
  ConvoyRecordPayloadSchema.extend({ kind: z.literal("convoy_record") }),
  ConvoyRunPayloadSchema.extend({ kind: z.literal("convoy_run") }),
]);
export const CustomProgressionProfileIntentSchema = z.discriminatedUnion("kind", [
  CertBuyPayloadSchema.extend({ kind: z.literal("cert_buy") }),
  CertEquipPayloadSchema.extend({ kind: z.literal("cert_equip") }),
  BenefitBuyPayloadSchema.extend({ kind: z.literal("benefit_buy") }),
  LockerBuyPayloadSchema.extend({ kind: z.literal("locker_buy") }),
  LockerEquipPayloadSchema.extend({ kind: z.literal("locker_equip") }),
]);
export const CustomProgressionIntentSchema = z.discriminatedUnion("kind", [
  ...CustomProgressionSimIntentSchema.options,
  ...CustomProgressionProfileIntentSchema.options,
  BriefTrackPayloadSchema.extend({ kind: z.literal("brief_track") }),
]);

/** Reject codes of a custom progression intent. */
export const CUSTOM_PROGRESSION_REJECT_REASONS = [
  "module_off",
  "unknown_id",
  "review_not_reached",
  "max_level",
  "not_enough_lumens",
  "not_enough_commendations",
  "not_owned",
  "not_owner",
  "requires_unit",
  "slot_full",
  "already_owned",
  "cooldown",
  "cell_empty",
  "too_close_to_tag",
  "not_allowed",
  "invalid_target",
  /** Convoy (additive): the actor is not driving the Carryall. */
  "not_driving",
  /** Convoy (additive): the recorded path is shorter than `tuning.convoy.minRouteM`. */
  "route_too_short",
  /** Convoy (additive): no route recorded for that Carryall. */
  "no_route",
  /** Convoy (additive): the Carryall is driven by a player or already recording / running. */
  "busy",
] as const;
export type CustomProgressionRejectReason = (typeof CUSTOM_PROGRESSION_REJECT_REASONS)[number];
export const CustomProgressionRejectReasonSchema = z.enum(CUSTOM_PROGRESSION_REJECT_REASONS);

/** Synchronous result of a custom progression intent. */
export type CustomProgressionResult =
  | { readonly requestId: RequestId; readonly ok: true }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: CustomProgressionRejectReason };

/** Reasons carried by `progression.commendations_awarded`. */
export const COMMENDATION_REASONS = [
  "review",
  "brief",
  "core_sample",
  "docket",
  "fulfilled",
  "achievement",
  "other",
] as const;
export type CommendationReason = (typeof COMMENDATION_REASONS)[number];
