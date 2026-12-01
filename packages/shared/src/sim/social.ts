// @contract sim/social v2-draft (M2-W10, additive; no PROTOCOL_VERSION / SAVE_FORMAT_VERSION bump yet, lead bumps later)
// @consumers packages/sim (permissions/, economy/petty-cash/, session/: MoonRoomSim.applySocialIntent, loaner kit,
//   incident revert, cleanup orders), apps/client/src/{gameplay,net,sim-host,ui,audio} (send the intents through
//   RoomHost.sendIntent), apps/server/src/net (role / member routing; calls `member_set` on join, leave, appoint)
//
// W10 co-op and social, SIM-LOCAL side (GDD section 7.5, progression-and-economy sections 21, security section 8).
// Session-layer messages (quick chat, ping, vote-kick, ban, report, appoint) already exist in sim/intents-v2
// (`SessionIntent`); this file holds what the RoomSim itself applies and remembers:
//   - `member_set`       host tells the sim a slot's role (null = left; a Temp's Loaner Kit is returned);
//   - `permissions_set`  host tells the sim the Holder's Temp permissions (mirrors `set_permissions`);
//   - `incident_revert`  Holder / Supervisor undo every build of one author slot in one action (Incident Report);
//   - `cleanup_order`    Holder / Supervisor flag or unflag a plot for the nearest Albatross;
//   - `service_call`     Brightside Service Call: clears a flagged plot in `serviceCall.durationS`, unpaid.
// Capabilities per role: `ROLE_CAPABILITY_TABLE` (sim/intents-v2); Temp `"perm"` entries read `Permissions`.
// Numbers: game-data `SOCIAL_RULES` (packages/game-data/src/social.ts) and `moderation.json`.

import { z } from "zod";
import { PlayerIdSchema, PlotIdSchema, RequestIdSchema } from "../ids";
import type { PlotId, RequestId } from "../ids";
import { ContractRoleSchema, PermissionsSchema } from "./shift-state";
import type { ContractRole, Permissions } from "./shift-state";
import type { RoleCapability } from "./intents-v2";

const U8 = z.int().min(0).max(0xff);
const U16 = z.int().min(0).max(0xffff);
const U32 = z.int().min(0).max(0xffff_ffff);
const Slot = z.int().min(0).max(31);

// ---- Intents ------------------------------------------------------------------------------------------------------

/** Host to sim: set the role of an actor slot. `role: null` = the member left (Loaner Kit returns, vehicles stored). */
export interface MemberSetIntent {
  readonly kind: "member_set";
  readonly requestId: RequestId;
  readonly slot: number;
  readonly role: ContractRole | null;
}
/** Host to sim: the Holder's Temp permissions changed. */
export interface PermissionsSetIntent {
  readonly kind: "permissions_set";
  readonly requestId: RequestId;
  readonly permissions: Permissions;
}
/** Incident Report to Revert: remove every structure authored by `authorSlot` (refund rule: SOCIAL_RULES.incident). */
export interface IncidentRevertIntent {
  readonly kind: "incident_revert";
  readonly requestId: RequestId;
  readonly authorSlot: number;
}
/** Flag (`flag`) or clear (`unflag`) a plot for the nearest Albatross (moderation.json `cleanupOrder`). */
export interface CleanupOrderIntent {
  readonly kind: "cleanup_order";
  readonly requestId: RequestId;
  readonly plotId: PlotId;
  readonly action: "flag" | "unflag";
}
/** Brightside Service Call on a flagged plot (before any Albatross exists); unpaid, max `serviceCall.maxPerDay`. */
export interface ServiceCallIntent {
  readonly kind: "service_call";
  readonly requestId: RequestId;
  readonly plotId: PlotId;
}

/** Every W10 sim-local intent. */
export type SocialIntent =
  MemberSetIntent | PermissionsSetIntent | IncidentRevertIntent | CleanupOrderIntent | ServiceCallIntent;
export type SocialIntentKind = SocialIntent["kind"];
export const SOCIAL_INTENT_KINDS = [
  "member_set",
  "permissions_set",
  "incident_revert",
  "cleanup_order",
  "service_call",
] as const satisfies readonly SocialIntentKind[];

export const SocialIntentSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("member_set"),
    requestId: RequestIdSchema,
    slot: Slot,
    role: ContractRoleSchema.nullable(),
  }),
  z.object({ kind: z.literal("permissions_set"), requestId: RequestIdSchema, permissions: PermissionsSchema }),
  z.object({ kind: z.literal("incident_revert"), requestId: RequestIdSchema, authorSlot: Slot }),
  z.object({
    kind: z.literal("cleanup_order"),
    requestId: RequestIdSchema,
    plotId: PlotIdSchema,
    action: z.enum(["flag", "unflag"]),
  }),
  z.object({ kind: z.literal("service_call"), requestId: RequestIdSchema, plotId: PlotIdSchema }),
]);

// ---- Reject reasons and results -----------------------------------------------------------------------------------

/**
 * Reject codes of a social intent and of the permission gate on every other intent (`permission.denied.code`):
 * `role_blocked` the role lacks the capability; `not_owner` Reclaim / Shift of another author's build by a Temp;
 * `loaner_cap` Temp spending over min(walletFrac of wallet, capLm) per window; `loaner_vehicle_limit` `maxVehiclesOut`
 * reached; `no_target` unknown slot / plot / nothing authored; `cannot_target_holder` Revert / role change of the Holder;
 * `invalid_target` plot not flagged / nothing to clear; `limit_reached` `serviceCall.maxPerDay` or `maxFlaggedPlots`;
 * `unknown_actor` slot has no member entry; `rate_limited` generic cooldown; `disabled` an Albatross exists
 * (service call) or Solo shift (member / permissions intents are host-only there).
 */
export const SOCIAL_REJECT_REASONS = [
  "role_blocked",
  "not_owner",
  "loaner_cap",
  "loaner_vehicle_limit",
  "no_target",
  "cannot_target_holder",
  "invalid_target",
  "limit_reached",
  "unknown_actor",
  "rate_limited",
  "disabled",
] as const;
export type SocialRejectReason = (typeof SOCIAL_REJECT_REASONS)[number];
export const SocialRejectReasonSchema = z.enum(SOCIAL_REJECT_REASONS);

/** Synchronous result of a social intent. `affected` = structures reverted / plots flagged / role slots changed. */
export type SocialIntentResult =
  | { readonly requestId: RequestId; readonly ok: true; readonly affected: number }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: SocialRejectReason };

// ---- Loaner Kit and member state ----------------------------------------------------------------------------------

/**
 * A Temp's Loaner Kit: free, non-upgradable. `toolIds` = the best tier of each tool line any member owns (return on
 * leave); `vehicleKindId` = the shift's best vehicle below the Behemoth once a Trundle exists, else null.
 */
export const LoanerKitSchema = z.object({
  toolIds: z.array(z.string().min(1).max(64)).max(8),
  vehicleKindId: z.string().min(1).max(64).nullable(),
  /** Lumens the Temp spent from the shared wallet in the current window (Loaner cap). */
  spentInWindowLm: z.number().min(0),
  /** Tick the current window opened on. */
  windowStartTick: U32,
});
export type LoanerKit = z.infer<typeof LoanerKitSchema>;

/** One sim-side member record: role, optional Loaner Kit (Temps only) and the plots they flagged. */
export const SocialMemberSchema = z.object({
  slot: Slot,
  role: ContractRoleSchema,
  loaner: LoanerKitSchema.nullable(),
});
export type SocialMember = z.infer<typeof SocialMemberSchema>;

/** One open cleanup order (flagged plot). */
export const CleanupOrderStateSchema = z.object({
  plotId: PlotIdSchema,
  flaggedBySlot: Slot,
  flaggedAtTick: U32,
  /** Service Call progress 0..1; 0 while only flagged. */
  serviceProgress01: z.number().min(0).max(1),
});
export type CleanupOrderState = z.infer<typeof CleanupOrderStateSchema>;

/** One Incident Report record (kept for the Roster; never replayed). */
export const IncidentReportSchema = z.object({
  reportId: U32,
  authorSlot: Slot,
  /** Display name at the time (reports outlive the slot). */
  authorName: z.string().max(20),
  byPlayerId: PlayerIdSchema.nullable(),
  tick: U32,
  structuresReverted: U16,
});
export type IncidentReport = z.infer<typeof IncidentReportSchema>;

/**
 * Social state kept by the sim and persisted as optional-with-default keys of `SaveProgressSchema` (older saves parse to
 * the zero state). `members` is NOT persisted across sessions by the sim (the server re-sends `member_set` on join);
 * only `permissions`, `serviceCallsToday` and `incidentReports` are save keys.
 */
export const SocialStateSchema = z.object({
  permissions: PermissionsSchema.default({ tempCanBuild: true, tempCanSpendShared: false, tempCanDriveShared: false }),
  /** Service Calls used on the current UTC day (cap `moderation.serviceCall.maxPerDay`). */
  serviceCallsToday: U8.default(0),
  serviceCallsDayUtc: U32.default(0),
  incidentReports: z.array(IncidentReportSchema).max(64).default([]),
  cleanupOrders: z.array(CleanupOrderStateSchema).max(32).default([]),
  /** Next Incident Report serial. */
  nextReportId: U32.default(1),
});
export type SocialState = z.output<typeof SocialStateSchema>;
export type SocialStateInput = z.input<typeof SocialStateSchema>;

/** Capability required by each social intent (Holder: all; Supervisor: `kick`-class rights for revert / orders). */
export const SOCIAL_INTENT_CAPABILITY = {
  member_set: null,
  permissions_set: null,
  incident_revert: "kick",
  cleanup_order: "kick",
  service_call: "spend_shared",
} as const satisfies Record<SocialIntentKind, RoleCapability | null>;
