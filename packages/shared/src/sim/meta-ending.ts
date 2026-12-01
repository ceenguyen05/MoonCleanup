// @contract sim/meta-ending v1 (M2-W11 contracts half, additive; no PROTOCOL_VERSION / SAVE_FORMAT_VERSION bump)
// @consumers packages/sim (meta/: ending timeline, Showcase Moon, Beacon Run; routes the intents, keeps the state,
//   emits the events of events/gameplay-meta), apps/client/src/{ui,visuals,sim-host,net} (send intents through
//   RoomHost.sendIntent, render the state), apps/server/src/{net,persistence} (route intents, save keys, profile payout)
//
// Contract Fulfilled ending + Showcase Moon + Tenure bonus (GDD section 15; custom-progression-m2.md section 5 table row
// "Fulfilled"). This file holds:
//  - the room-side state keys (`MetaEndingStateSchema`), spread into `SaveProgressSchema` (every key optional-with-default,
//    so older saves parse to the zero state);
//  - the runtime ending view (never saved) and the stats shown by the DOT letter;
//  - the intents (`MetaEndingIntent`) and their reject codes. Events live in events/gameplay-meta; the timeline and
//    reward numbers live in `ending.json` (config/ending.schema) and `performance-reviews.json` `fulfilled`.
// Profile-side flags (`endingSeen`, `fulfilledContracts`) are on `ProfileMeta` (sim/custom-progression).
//
// Authority: the sim owns the timeline (phase changes are tick-driven so every client agrees); the first-view skip lock
// is checked by the host against `ProfileMeta.endingSeen` (the sim never sees the profile) and answered `skip_locked`.

import { z } from "zod";
import { RequestIdSchema } from "../ids";
import type { RequestId } from "../ids";
import { ENDING_PHASE_IDS } from "../config/ending.schema";
import type { EndingStatKey } from "../config/ending.schema";
import { BEACON_COUNT } from "./shift-state";
import { BeaconRunCourseModeSchema } from "./beacon-run";
import type { BeaconRunCourseMode } from "./beacon-run";

const U32 = z.int().min(0).max(0xffff_ffff);

// ---- Room-side state (save keys, additive to SaveProgress) --------------------------------------------------------

/**
 * Save keys of the ending / Showcase layer. `endingPlayed` flips when the timeline finishes (or all present members
 * skipped) so a rejoining member never replays it; `fulfilledRewardsPaid` makes the Fulfilment payout (achievement,
 * Locker item, Tenure bonus, Commendations) idempotent; `showcaseOpen` is the free-roam flag (feature `showcase_moon`).
 */
export const MetaEndingStateSchema = z.object({
  endingPlayed: z.boolean().default(false),
  fulfilledRewardsPaid: z.boolean().default(false),
  showcaseOpen: z.boolean().default(false),
  /** Best Beacon Run time in milliseconds per leg; key `"<fromBeaconIndex>-<toBeaconIndex>"` (indexes 0..11). */
  beaconRunBests: z.record(z.string().regex(/^\d{1,2}-\d{1,2}$/), U32).default({}),
  /** Cosmetic Beacon Run / trick points banked in this Showcase (never Lumens). */
  beaconRunPoints: U32.default(0),
  /**
   * Additive (beacon_set): plot id of each Flare Beacon by index 0..11, -1 = not placed. Empty = none placed (older
   * saves). The room restores the Beacon Run endpoints / Work Front tags from it.
   */
  flareBeaconPlots: z.array(z.int().min(-1).max(0xffff_ffff)).max(BEACON_COUNT).default([]),
});
export type MetaEndingState = z.output<typeof MetaEndingStateSchema>;
export type MetaEndingStateInput = z.input<typeof MetaEndingStateSchema>;
export const ZERO_META_ENDING_STATE: MetaEndingState = MetaEndingStateSchema.parse({});

// ---- Runtime views (never saved) ----------------------------------------------------------------------------------

/** `card` is the Contract Fulfilled card after the timeline; `none` before Fulfilment and in the Showcase. */
export const ENDING_VIEW_PHASES = ["none", ...ENDING_PHASE_IDS, "card"] as const;
export type EndingViewPhase = (typeof ENDING_VIEW_PHASES)[number];
export const EndingViewPhaseSchema = z.enum(ENDING_VIEW_PHASES);

/** Stats for the DOT performance letter, keyed like `ending.json` `sequence.statKeys`. */
export type EndingStats = { readonly [K in EndingStatKey]: number };
export const EndingStatsSchema = z.object({
  plotsPolished: U32,
  kgCleaned: z.number().min(0),
  activeHours: z.number().min(0),
  railshots: U32,
  membersCredited: U32,
  shinePolished: U32,
}) satisfies z.ZodType<EndingStats>;

/** Runtime ending view (sim readout, not saved): where the timeline is. */
export interface EndingRuntime {
  readonly phase: EndingViewPhase;
  readonly elapsedS: number;
}

/** Medal of a finished Beacon Run (par multiples of `ending.json` `showcase.beaconRun.medalParMult`). */
export const BEACON_RUN_MEDALS = ["gold", "silver", "bronze", "none"] as const;
export type BeaconRunMedal = (typeof BEACON_RUN_MEDALS)[number];

export const BEACON_RUN_CANCEL_REASONS = ["requested", "left_vehicle", "ending", "disconnected"] as const;
export type BeaconRunCancelReason = (typeof BEACON_RUN_CANCEL_REASONS)[number];

/** Tenure XP sources carried by `tenure.xp_awarded` (meta.json `tenure.sources` keys plus the one-off awards). */
export const TENURE_AWARD_SOURCES = [
  "creditedPlot",
  "perKgPlayerCleaned",
  "reviewEligible",
  "surveyPoint",
  "coreSample",
  "docketGoal",
  "nearParcel",
  "parcel",
  "crate",
  "pallet",
  "reviewSeal",
  "fulfilled",
  "other",
] as const;
export type TenureAwardSource = (typeof TENURE_AWARD_SOURCES)[number];

/** How a Locker item came to be owned (`locker.unlocked`). */
export const LOCKER_UNLOCK_VIA = ["default", "tenure", "achievement", "set_bonus", "fulfilled", "purchase"] as const;
export type LockerUnlockVia = (typeof LOCKER_UNLOCK_VIA)[number];

// ---- Intents ------------------------------------------------------------------------------------------------------
//
//   - `ending_skip`        skip the rest of the ending timeline for yourself (only after first view; host-checked);
//   - `ending_continue`    leave the Contract Fulfilled card and drop into the Showcase Moon free roam;
//   - `beacon_run_start`   start a Showcase time trial from one Flare Beacon to another (you must be in a vehicle);
//   - `beacon_run_cancel`  abandon your active Beacon Run.
// Locker purchase/equip are the existing profile intents `locker_buy` / `locker_equip` (sim/custom-progression).

export interface EndingSkipIntent {
  readonly kind: "ending_skip";
  readonly requestId: RequestId;
}
export interface EndingContinueIntent {
  readonly kind: "ending_continue";
  readonly requestId: RequestId;
}
export interface BeaconRunStartIntent {
  readonly kind: "beacon_run_start";
  readonly requestId: RequestId;
  /** Flare Beacon indexes 0..11 (both must be set; equal only for a `circuit`). */
  readonly fromBeacon: number;
  readonly toBeacon: number;
  /** Additive (M3 Beacon Run, sim/beacon-run): course mode; absent = `leg`. */
  readonly course?: BeaconRunCourseMode;
}
export interface BeaconRunCancelIntent {
  readonly kind: "beacon_run_cancel";
  readonly requestId: RequestId;
}

/**
 * Renewal (GDD section 15 "Renewal"; additive): the Holder (or the Solo player) asks to start a new Contract carrying the
 * profile (`ending.json` `renewalCarryOver`). The sim validates and runs a short countdown (`renewal.started`), any
 * member may cancel it (`renewal_cancel` -> `renewal.cancelled`), then emits `renewal.ready`: the HOST archives this
 * Contract and opens a fresh one (the sim never creates rooms). Signing Bonus / Pre-Approved Motor Pool / Fleet Voucher
 * apply on the first join of each member in the new Contract.
 */
export interface RenewalStartIntent {
  readonly kind: "renewal_start";
  readonly requestId: RequestId;
}
export interface RenewalCancelIntent {
  readonly kind: "renewal_cancel";
  readonly requestId: RequestId;
}

export type MetaEndingIntent =
  | EndingSkipIntent
  | EndingContinueIntent
  | BeaconRunStartIntent
  | BeaconRunCancelIntent
  | RenewalStartIntent
  | RenewalCancelIntent;
export type MetaEndingIntentKind = MetaEndingIntent["kind"];

export const META_ENDING_INTENT_KINDS = [
  "ending_skip",
  "ending_continue",
  "beacon_run_start",
  "beacon_run_cancel",
  "renewal_start",
  "renewal_cancel",
] as const satisfies readonly MetaEndingIntentKind[];

/** Why a pending Renewal stopped (`renewal.cancelled`). */
export const RENEWAL_CANCEL_REASONS = ["requested", "holder_left"] as const;
export type RenewalCancelReason = (typeof RENEWAL_CANCEL_REASONS)[number];

const BeaconIndexSchema = z
  .int()
  .min(0)
  .max(BEACON_COUNT - 1);

export const EndingSkipPayloadSchema = z.object({ requestId: RequestIdSchema });
export const EndingContinuePayloadSchema = z.object({ requestId: RequestIdSchema });
export const BeaconRunStartPayloadSchema = z.object({
  requestId: RequestIdSchema,
  fromBeacon: BeaconIndexSchema,
  toBeacon: BeaconIndexSchema,
  course: BeaconRunCourseModeSchema.optional(),
});
export const BeaconRunCancelPayloadSchema = z.object({ requestId: RequestIdSchema });
export const RenewalStartPayloadSchema = z.object({ requestId: RequestIdSchema });
export const RenewalCancelPayloadSchema = z.object({ requestId: RequestIdSchema });

export const MetaEndingIntentSchema = z.discriminatedUnion("kind", [
  EndingSkipPayloadSchema.extend({ kind: z.literal("ending_skip") }),
  EndingContinuePayloadSchema.extend({ kind: z.literal("ending_continue") }),
  BeaconRunStartPayloadSchema.extend({ kind: z.literal("beacon_run_start") }),
  BeaconRunCancelPayloadSchema.extend({ kind: z.literal("beacon_run_cancel") }),
  RenewalStartPayloadSchema.extend({ kind: z.literal("renewal_start") }),
  RenewalCancelPayloadSchema.extend({ kind: z.literal("renewal_cancel") }),
]);

/** Reject codes of a meta/ending intent. */
export const META_ENDING_REJECT_REASONS = [
  "module_off",
  "not_fulfilled",
  "ending_not_active",
  "skip_locked",
  "showcase_closed",
  "run_active",
  "no_run",
  "not_in_vehicle",
  "beacon_not_set",
  "same_beacon",
  "leg_too_short",
  "leg_too_long",
  "unknown_id",
  /** Renewal (additive): only the Holder (or the Solo player) may start one. */
  "not_holder",
  /** Renewal (additive): a Renewal countdown is already running. */
  "renewal_pending",
  /** Renewal (additive): no Renewal countdown to cancel. */
  "no_renewal",
  /** beacon_set (additive, routed with the meta family): the role may not set Flare Beacons. */
  "role_blocked",
  /** beacon_set (additive): index or plot out of range. */
  "invalid_target",
  /** M3 Beacon Run (additive): the runner must start within reach of the start beacon. */
  "not_at_start",
] as const;
export type MetaEndingRejectReason = (typeof META_ENDING_REJECT_REASONS)[number];
export const MetaEndingRejectReasonSchema = z.enum(META_ENDING_REJECT_REASONS);

/** Synchronous result of a meta/ending intent. */
export type MetaEndingResult =
  | { readonly requestId: RequestId; readonly ok: true }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: MetaEndingRejectReason };
