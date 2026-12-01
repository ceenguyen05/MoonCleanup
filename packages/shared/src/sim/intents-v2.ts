// @contract sim/intents-v2 v2-draft (M2-W0-T01, additive; W8 adds build_finish / build_revert, optional hCm/snap/tint/mirror on build_place/build_shift, reject codes no_gun / invalid_target, and promotes the build_* kinds into ControlIntent; no PROTOCOL_VERSION bump yet, owner decision pending)
// @consumers packages/sim (applyIntent for building, robots, machines, logistics, teleport, beacons),
//   apps/server/src/net (control routing, role checks, chat and vote handling), apps/client/src/{gameplay,ui,net,
//   sim-host}, tools/bots
//
// v1.0 control intents and payloads (netcode.md section 4.1 rows of the reserved messages) plus the role capability
// table (GDD section 7.5; roles reuse CONTRACT_ROLES of sim/shift-state). Two groups:
// - SIM intents (`ControlIntentV2`): validated requests the RoomSim applies (building, robots, machines, logistics,
//   teleport, beacons). `ControlIntent` (sim/input v1) is NOT widened: RoomHost/RoomSim switch to ControlIntentV2 in
//   the M2-W0-T04 integration (add, migrate, remove).
// - SESSION intents (`SessionIntent`): handled by the room/session layer, never by the RoomSim (quick chat, ping
//   markers, votes, roles, permissions, ban, report). A Solo host answers them locally or ignores them.

import { z } from "zod";
import { GameDataIdSchema } from "../config/common.schema";
import { PlayerIdSchema, PlotIdSchema, RequestIdSchema, StructureIdSchema, EntityIdSchema } from "../ids";
import type { EntityId, PlayerId, PlotId, RequestId, StructureId } from "../ids";
import type { Lumens } from "../units";
import type { ContractRole } from "./shift-state";
import type { ControlIntent } from "./input";

// ---- Roles --------------------------------------------------------------------------------------------------------

/** Rank of each role, higher = more authority (GDD section 7.5). */
export const CONTRACT_ROLE_RANK = { holder: 3, supervisor: 2, staff: 1, temp: 0 } as const satisfies Record<
  ContractRole,
  number
>;

/** Capabilities a role may hold. Temp capabilities marked `perm:*` depend on the Holder's `Permissions`. */
export const ROLE_CAPABILITIES = [
  "build",
  "spend_shared",
  "drive_shared",
  "kick",
  "ban",
  "ban_24h",
  "appoint",
  "set_permissions",
  "set_shift_type",
  "vote_kick",
  "beacon_set",
  "quick_chat",
  "report",
] as const;
export type RoleCapability = (typeof ROLE_CAPABILITIES)[number];

/** Capability grant per role: `true` granted, `false` denied, `"perm"` decided by `Permissions` (Temp only). */
export type RoleGrant = boolean | "perm";

export const ROLE_CAPABILITY_TABLE = {
  holder: {
    build: true,
    spend_shared: true,
    drive_shared: true,
    kick: true,
    ban: true,
    ban_24h: true,
    appoint: true,
    set_permissions: true,
    set_shift_type: true,
    vote_kick: false,
    beacon_set: true,
    quick_chat: true,
    report: true,
  },
  supervisor: {
    build: true,
    spend_shared: true,
    drive_shared: true,
    kick: true,
    ban: false,
    ban_24h: true,
    appoint: false,
    set_permissions: false,
    set_shift_type: false,
    vote_kick: false,
    beacon_set: true,
    quick_chat: true,
    report: true,
  },
  staff: {
    build: true,
    spend_shared: true,
    drive_shared: true,
    kick: false,
    ban: false,
    ban_24h: false,
    appoint: false,
    set_permissions: false,
    set_shift_type: false,
    vote_kick: true,
    beacon_set: true,
    quick_chat: true,
    report: true,
  },
  temp: {
    build: "perm",
    spend_shared: "perm",
    drive_shared: "perm",
    kick: false,
    ban: false,
    ban_24h: false,
    appoint: false,
    set_permissions: false,
    set_shift_type: false,
    vote_kick: false,
    beacon_set: false,
    quick_chat: true,
    report: true,
  },
} as const satisfies Record<ContractRole, Record<RoleCapability, RoleGrant>>;

/** Roles a Holder may appoint (netcode.md `appoint_role`). */
export const APPOINTABLE_ROLES = ["supervisor", "staff"] as const;
export const AppointableRoleSchema = z.enum(APPOINTABLE_ROLES);
export type AppointableRole = (typeof APPOINTABLE_ROLES)[number];

// ---- Quick chat ---------------------------------------------------------------------------------------------------

/** Quick-chat phrase ids (enum only, no free text; netcode.md `quick_chat`). Text lives in client strings. */
export const QUICK_CHAT_PHRASE_IDS = [
  "chat.hello",
  "chat.thanks",
  "chat.yes",
  "chat.no",
  "chat.over_here",
  "chat.follow_me",
  "chat.need_help",
  "chat.on_my_way",
  "chat.nice_work",
  "chat.cell_full",
  "chat.selling",
  "chat.building",
  "chat.need_lumens",
  "chat.wait",
  "chat.good_night",
  "chat.bye",
] as const;
export const QuickChatPhraseIdSchema = z.enum(QUICK_CHAT_PHRASE_IDS);
export type QuickChatPhraseId = (typeof QUICK_CHAT_PHRASE_IDS)[number];

// ---- Shared payload pieces ----------------------------------------------------------------------------------------

/** Plot-local position in centimetres, snapped (12 bits each on the wire, +-2047 cm). */
export const LocalCmSchema = z.tuple([z.int().min(-2047).max(2047), z.int().min(-2047).max(2047)]);
export const RotStepSchema = z.int().min(0).max(23);
export const FinishIndexSchema = z.int().min(0).max(7);

/** Outposts (outposts.json ids). */
export const OUTPOST_IDS = ["outpost.boreal", "outpost.austral", "outpost.dawnside", "outpost.duskside"] as const;
export const OutpostIdSchema = z.enum(OUTPOST_IDS);
export type OutpostId = (typeof OUTPOST_IDS)[number];

// ---- Sim intent payloads (netcode.md section 4.1) ----------------------------------------------------------------

/**
 * Absolute base height of an elevated piece above the reference sphere, centimetres (W8 additive `hCm`; absent = on the
 * ground / snapped). The range is generous; the sim clamps to its own tuning.
 */
export const BuildHeightCmSchema = z.int().min(-100_000).max(1_000_000);
/** Tint index of a finish (build-pieces tint palette, 0 .. 35). */
export const BuildTintSchema = z.int().min(0).max(35);
/** `build_place`; `finish` defaults to 0 and the W8 fields are additive (older senders omit them). */
export const BuildPlacePayloadSchema = z.object({
  requestId: RequestIdSchema,
  pieceId: GameDataIdSchema,
  plotId: PlotIdSchema,
  local: LocalCmSchema,
  rot: RotStepSchema,
  finish: FinishIndexSchema.default(0),
  /** W8 additive: absolute base height, cm (absent = ground / snapped). */
  hCm: BuildHeightCmSchema.optional(),
  /** W8 additive: snap anchors on (default true). */
  snap: z.boolean().default(true),
  /** W8 additive: tint index 0 .. 35. */
  tint: BuildTintSchema.optional(),
  /** W8 additive: mirrored piece (rails, curves). Default false. */
  mirror: z.boolean().default(false),
});
export const BuildShiftPayloadSchema = z.object({
  requestId: RequestIdSchema,
  structureId: StructureIdSchema,
  /** W8 additive: plot of the new pose; absent = the structure's current plot. */
  plotId: PlotIdSchema.optional(),
  local: LocalCmSchema,
  rot: RotStepSchema,
  /** W8 additive: absolute base height, cm. */
  hCm: BuildHeightCmSchema.optional(),
  /** W8 additive: snap anchors on (default true). */
  snap: z.boolean().default(true),
  /** W8 additive: tint index 0 .. 35 (carried finish stays unless given). */
  tint: BuildTintSchema.optional(),
  /** W8 additive: mirrored piece. Default false. */
  mirror: z.boolean().default(false),
});
export const BuildReclaimPayloadSchema = z.object({ requestId: RequestIdSchema, structureId: StructureIdSchema });
/** `build_finish`: recolour a placed building piece (finish index into build-pieces `finishes`, optional tint). */
export const BuildFinishPayloadSchema = z.object({
  requestId: RequestIdSchema,
  structureId: StructureIdSchema,
  finish: FinishIndexSchema,
  tint: BuildTintSchema.optional(),
});
/** `build_revert` (Incident Report): reclaim every building piece authored by `authorSlot`. */
export const BuildRevertPayloadSchema = z.object({
  requestId: RequestIdSchema,
  authorSlot: z.int().min(0).max(31),
});
export const RelayTeleportPayloadSchema = z.object({ requestId: RequestIdSchema, outpostId: OutpostIdSchema });
export const BeaconSetPayloadSchema = z.object({ index: z.int().min(0).max(11), plotId: PlotIdSchema.nullable() });

/** Robot commands (`robot_command`, new reserved control message of v2). */
export const ROBOT_COMMANDS = [
  "resite",
  "recall",
  "release",
  "upgrade_unit",
  "toggle_uplink",
  "ground",
  "unground",
] as const;
export type RobotCommand = (typeof ROBOT_COMMANDS)[number];
export const RobotCommandPayloadSchema = z.object({
  requestId: RequestIdSchema,
  /** Roost or Nest structure. */
  structureId: StructureIdSchema,
  /** `ground` / `unground` (additive, M2-W4/W5) are the sim's names for recall / release: switch the robot off / on. */
  command: z.enum(ROBOT_COMMANDS),
  /** `resite` target plot. */
  plotId: PlotIdSchema.optional(),
  /** `resite` to the plot under the requesting actor (additive; absent plotId and here = nearest Grimy patch). */
  here: z.boolean().optional(),
  /** `upgrade_unit` target unit id (`robot.plover`). */
  unitId: GameDataIdSchema.optional(),
});

/** Machine settings (`machine_set`, new reserved control message of v2). */
export const MachineSetPayloadSchema = z.object({
  requestId: RequestIdSchema,
  structureId: StructureIdSchema,
  enabled: z.boolean().optional(),
  /** Grade upgrade request (grade index); production.json `grades[]`. */
  grade: z.int().min(0).max(7).optional(),
});

/** Logistics settings (`logistics_set`, new reserved control message of v2): Rail Fork output, gate toggles. */
export const LogisticsSetPayloadSchema = z.object({
  requestId: RequestIdSchema,
  structureId: StructureIdSchema,
  forkOutput: z.int().min(0).max(1).optional(),
  enabled: z.boolean().optional(),
});

/**
 * Place a rail piece, Puck Former or Field Gate (`logistics_place`, additive; sim `LogisticsPlaceIntentLocal`). Without
 * `plotId` the piece goes at the requesting actor facing their heading (as a `purchase`). `rot` is the heading step
 * (0 = plot north, clockwise toward east). A rail input snaps onto the nearest free output within `snapRadiusM`.
 */
export const LogisticsPlacePayloadSchema = z.object({
  requestId: RequestIdSchema,
  pieceId: GameDataIdSchema,
  plotId: PlotIdSchema.optional(),
  local: LocalCmSchema.optional(),
  rot: RotStepSchema.optional(),
  /** Mirror a curve / fork / join to the left. */
  mirror: z.boolean().optional(),
});

/**
 * Pour the actor's Dust Cells into a machine hopper (`machine_feed`, additive; sim `MachineFeedIntentLocal`).
 * Absent `structureId` = the nearest machine whose recipe takes dust within `feedReachM`.
 */
export const MachineFeedPayloadSchema = z.object({
  requestId: RequestIdSchema,
  structureId: StructureIdSchema.optional(),
});

/** Start a Remote Assay uplink (`remote_assay`, additive; needs a pedestal; per-player cooldown). */
export const RemoteAssayPayloadSchema = z.object({ requestId: RequestIdSchema });

/** Load or unload Carryall flatbed cargo (`vehicle_cargo`, new reserved control message of v2). */
export const VehicleCargoPayloadSchema = z.object({
  requestId: RequestIdSchema,
  vehicleId: EntityIdSchema,
  action: z.enum(["load", "unload"]),
  cargoKind: z.enum(["puck", "stack", "bale"]),
});

// ---- Session intent payloads -------------------------------------------------------------------------------------

export const QuickChatPayloadSchema = z.object({ phraseId: QuickChatPhraseIdSchema });
export const PingMarkerPayloadSchema = z.object({ plotId: PlotIdSchema, local: LocalCmSchema });
export const SetPermissionsPayloadSchema = z.object({
  tempCanBuild: z.boolean(),
  tempCanSpendShared: z.boolean(),
  tempCanDriveShared: z.boolean(),
});
export const AppointRolePayloadSchema = z.object({ playerId: PlayerIdSchema, role: AppointableRoleSchema });
export const VoteKickPayloadSchema = z.object({ targetPlayerId: PlayerIdSchema, vote: z.boolean() });
const ModerationReasonSchema = z.enum(["griefing", "harassment", "cheating", "other"]);
export const BanPayloadSchema = z.object({ playerId: PlayerIdSchema, reasonCode: ModerationReasonSchema });
export const ReportPlayerPayloadSchema = z.object({ playerId: PlayerIdSchema, reasonCode: ModerationReasonSchema });

// ---- Intent unions ------------------------------------------------------------------------------------------------

/** Sim intent kinds added in v2 (same names as their control message ids). */
export const CONTROL_INTENT_KINDS_V2_ADDED = [
  "build_place",
  "build_shift",
  "build_reclaim",
  "build_finish",
  "build_revert",
  "relay_teleport",
  "beacon_set",
  "robot_command",
  "machine_set",
  "logistics_set",
  "vehicle_cargo",
  "machine_feed",
  "remote_assay",
] as const;
export type ControlIntentKindV2Added = (typeof CONTROL_INTENT_KINDS_V2_ADDED)[number];

export interface BuildPlaceIntent {
  readonly kind: "build_place";
  readonly requestId: RequestId;
  readonly pieceId: string;
  readonly plotId: PlotId;
  readonly local: readonly [x: number, y: number];
  readonly rot: number;
  /** Finish index; absent = 0. */
  readonly finish?: number;
  /** Absolute base height above the reference sphere, cm (absent = on the ground / snapped). */
  readonly hCm?: number;
  /** Snap anchors on; absent = true. */
  readonly snap?: boolean;
  /** Tint index 0 .. 35. */
  readonly tint?: number;
  /** Mirrored piece; absent = false. */
  readonly mirror?: boolean;
}
export interface BuildShiftIntent {
  readonly kind: "build_shift";
  readonly requestId: RequestId;
  readonly structureId: StructureId;
  /** Plot of the new pose; absent = the structure's current plot. */
  readonly plotId?: PlotId;
  readonly local: readonly [x: number, y: number];
  readonly rot: number;
  readonly hCm?: number;
  readonly snap?: boolean;
  readonly tint?: number;
  readonly mirror?: boolean;
}
export interface BuildReclaimIntent {
  readonly kind: "build_reclaim";
  readonly requestId: RequestId;
  readonly structureId: StructureId;
}
export interface BuildFinishIntent {
  readonly kind: "build_finish";
  readonly requestId: RequestId;
  readonly structureId: StructureId;
  readonly finish: number;
  readonly tint?: number;
}
export interface BuildRevertIntent {
  readonly kind: "build_revert";
  readonly requestId: RequestId;
  /** Roster slot whose building pieces are reclaimed. */
  readonly authorSlot: number;
}
export interface RelayTeleportIntent {
  readonly kind: "relay_teleport";
  readonly requestId: RequestId;
  readonly outpostId: OutpostId;
}
export interface BeaconSetIntent {
  readonly kind: "beacon_set";
  readonly index: number;
  readonly plotId: PlotId | null;
}
export interface RobotCommandIntent {
  readonly kind: "robot_command";
  readonly requestId: RequestId;
  readonly structureId: StructureId;
  readonly command: RobotCommand;
  readonly plotId?: PlotId;
  readonly here?: boolean;
  readonly unitId?: string;
}
export interface MachineSetIntent {
  readonly kind: "machine_set";
  readonly requestId: RequestId;
  readonly structureId: StructureId;
  readonly enabled?: boolean;
  readonly grade?: number;
}
export interface LogisticsSetIntent {
  readonly kind: "logistics_set";
  readonly requestId: RequestId;
  readonly structureId: StructureId;
  readonly forkOutput?: number;
  readonly enabled?: boolean;
}
/** `logistics_place`: promoted into the v1 `ControlIntent` union (sim/input); defined here with its schema. */
export interface LogisticsPlaceIntent {
  readonly kind: "logistics_place";
  readonly requestId: RequestId;
  readonly pieceId: string;
  /** Plot of the pivot; absent = at the requesting actor. */
  readonly plotId?: PlotId;
  /** Plot-local [u, v] of the pivot, centimetres (-2047 .. 2047). */
  readonly local?: readonly [x: number, y: number];
  /** Heading step 0 .. 23. */
  readonly rot?: number;
  readonly mirror?: boolean;
}
export interface MachineFeedIntent {
  readonly kind: "machine_feed";
  readonly requestId: RequestId;
  readonly structureId?: StructureId;
}
export interface RemoteAssayIntent {
  readonly kind: "remote_assay";
  readonly requestId: RequestId;
}
export interface VehicleCargoIntent {
  readonly kind: "vehicle_cargo";
  readonly requestId: RequestId;
  readonly vehicleId: EntityId;
  readonly action: "load" | "unload";
  readonly cargoKind: "puck" | "stack" | "bale";
}

/** Sim intents added in v2. */
export type ControlIntentV2Added =
  | BuildPlaceIntent
  | BuildShiftIntent
  | BuildReclaimIntent
  | BuildFinishIntent
  | BuildRevertIntent
  | RelayTeleportIntent
  | BeaconSetIntent
  | RobotCommandIntent
  | MachineSetIntent
  | LogisticsSetIntent
  | VehicleCargoIntent
  | MachineFeedIntent
  | RemoteAssayIntent;

/** Every sim intent of v2 (v1 `ControlIntent` plus the additions). */
export type ControlIntentV2 = ControlIntent | ControlIntentV2Added;

/** zod union of the v2 additions (the v1 kinds stay in ControlIntentSchema). */
export const ControlIntentV2AddedSchema = z.discriminatedUnion("kind", [
  BuildPlacePayloadSchema.extend({ kind: z.literal("build_place") }),
  BuildShiftPayloadSchema.extend({ kind: z.literal("build_shift") }),
  BuildReclaimPayloadSchema.extend({ kind: z.literal("build_reclaim") }),
  BuildFinishPayloadSchema.extend({ kind: z.literal("build_finish") }),
  BuildRevertPayloadSchema.extend({ kind: z.literal("build_revert") }),
  RelayTeleportPayloadSchema.extend({ kind: z.literal("relay_teleport") }),
  BeaconSetPayloadSchema.extend({ kind: z.literal("beacon_set") }),
  RobotCommandPayloadSchema.extend({ kind: z.literal("robot_command") }),
  MachineSetPayloadSchema.extend({ kind: z.literal("machine_set") }),
  LogisticsSetPayloadSchema.extend({ kind: z.literal("logistics_set") }),
  VehicleCargoPayloadSchema.extend({ kind: z.literal("vehicle_cargo") }),
  MachineFeedPayloadSchema.extend({ kind: z.literal("machine_feed") }),
  RemoteAssayPayloadSchema.extend({ kind: z.literal("remote_assay") }),
]);

/** Session intents (room/session layer; never applied by the RoomSim). */
export type SessionIntent =
  | { readonly kind: "quick_chat"; readonly phraseId: QuickChatPhraseId }
  | { readonly kind: "ping_marker"; readonly plotId: PlotId; readonly local: readonly [x: number, y: number] }
  | {
      readonly kind: "set_permissions";
      readonly tempCanBuild: boolean;
      readonly tempCanSpendShared: boolean;
      readonly tempCanDriveShared: boolean;
    }
  | { readonly kind: "appoint_role"; readonly playerId: PlayerId; readonly role: AppointableRole }
  | { readonly kind: "vote_kick"; readonly targetPlayerId: PlayerId; readonly vote: boolean }
  | { readonly kind: "ban"; readonly playerId: PlayerId; readonly reasonCode: string }
  | { readonly kind: "report_player"; readonly playerId: PlayerId; readonly reasonCode: string };
export type SessionIntentKind = SessionIntent["kind"];

// ---- Results ------------------------------------------------------------------------------------------------------

/** Reject codes of building (`build_result.code`). */
export const BUILD_REJECT_REASONS = [
  "insufficient_funds",
  "role_blocked",
  "collision",
  "no_build_zone",
  "too_steep",
  "out_of_range",
  "cap_reached",
  "unknown_piece",
  "unknown_structure",
  "not_owner",
  "rate_limited",
  /** W8 additive: the actor does not hold the Assembly Gun. */
  "no_gun",
  /** W8 additive: target structure / pose is not valid for the request (e.g. recolour of a non-building piece). */
  "invalid_target",
] as const;
export type BuildRejectReason = (typeof BUILD_REJECT_REASONS)[number];

/** Reject codes of teleport (`teleport_result.code`). */
export const TELEPORT_REJECT_REASONS = [
  "not_visited",
  "in_vehicle",
  "not_at_pad",
  "insufficient_funds",
  "unknown_outpost",
] as const;
export type TeleportRejectReason = (typeof TELEPORT_REJECT_REASONS)[number];

/** Generic reject codes of robot / machine / logistics / cargo commands. */
export const COMMAND_REJECT_REASONS = [
  "role_blocked",
  "insufficient_funds",
  "unknown_structure",
  "invalid_target",
  "busy",
  "full",
  "empty",
  "rate_limited",
  "max_level",
] as const;
export type CommandRejectReason = (typeof COMMAND_REJECT_REASONS)[number];

/** Reject codes of `logistics_place` / `logistics_set` / logistics purchases (sim `LOGISTICS_REJECT_REASONS`). */
export const LOGISTICS_REJECT_REASONS = [
  "unknown_item",
  "unknown_structure",
  "not_allowed",
  "invalid_target",
  "no_build_zone",
  "cap_reached",
  "insufficient_funds",
] as const;
export type LogisticsRejectReason = (typeof LOGISTICS_REJECT_REASONS)[number];

/**
 * Reject codes of `machine_set` / `machine_feed` / `remote_assay` / production purchases (sim
 * `PRODUCTION_REJECT_REASONS`). `empty` = nothing to feed / sell, `full` = hopper full, `max_level` = grade already at
 * the baseline top (`machine_set.grade` > 0), `busy` = Remote Assay uplink running or on cooldown.
 */
export const PRODUCTION_REJECT_REASONS = [
  "unknown_item",
  "unknown_structure",
  "not_allowed",
  "invalid_target",
  "cap_reached",
  "max_level",
  "insufficient_funds",
  "empty",
  "full",
  "busy",
] as const;
export type ProductionRejectReason = (typeof PRODUCTION_REJECT_REASONS)[number];

/** Outcome of a logistics / production intent (sim `LogisticsIntentResult` / `ProductionIntentResult`). */
export type StructureIntentOutcome =
  | {
      readonly requestId: RequestId;
      readonly ok: true;
      readonly walletAfter: Lumens;
      readonly structureId: StructureId;
    }
  | {
      readonly requestId: RequestId;
      readonly ok: false;
      readonly code: LogisticsRejectReason | ProductionRejectReason;
    };

/** Outcome of a v2 sim intent that carries a requestId. */
export type IntentResultV2Added =
  | { readonly requestId: RequestId; readonly ok: true; readonly structureId?: StructureId }
  | {
      readonly requestId: RequestId;
      readonly ok: false;
      readonly code:
        BuildRejectReason | TeleportRejectReason | CommandRejectReason | LogisticsRejectReason | ProductionRejectReason;
    };
