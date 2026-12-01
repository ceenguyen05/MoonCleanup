// @contract protocol/payloads-v2 v2 (M2-W0-T01; entries active since PROTOCOL_VERSION 2, folded into PAYLOAD_SCHEMAS)
// @consumers packages/protocol (control codecs), apps/server/src/net (zod at the room edge, role checks),
//   apps/client/src/net, tools/bots
//
// Payload schemas of the reserved control messages (netcode.md sections 4.1 and 4.3) and the v2-draft additions in
// ./messages. Client -> server payloads are the sim/intents-v2 schemas; this file adds the server -> client payloads
// and the name -> schema map PAYLOAD_SCHEMAS_V2.

import { z } from "zod";
import { PlayerIdSchema, PlotIdSchema, RequestIdSchema, StructureIdSchema } from "../ids";
import { ContractRoleSchema } from "../sim/shift-state";
import {
  AppointRolePayloadSchema,
  BanPayloadSchema,
  BeaconSetPayloadSchema,
  BUILD_REJECT_REASONS,
  BuildFinishPayloadSchema,
  BuildPlacePayloadSchema,
  BuildReclaimPayloadSchema,
  BuildRevertPayloadSchema,
  BuildShiftPayloadSchema,
  COMMAND_REJECT_REASONS,
  LocalCmSchema,
  LogisticsSetPayloadSchema,
  MachineSetPayloadSchema,
  PingMarkerPayloadSchema,
  QuickChatPayloadSchema,
  QuickChatPhraseIdSchema,
  RelayTeleportPayloadSchema,
  ReportPlayerPayloadSchema,
  RobotCommandPayloadSchema,
  SetPermissionsPayloadSchema,
  TELEPORT_REJECT_REASONS,
  VehicleCargoPayloadSchema,
  VoteKickPayloadSchema,
} from "../sim/intents-v2";
import type { MessageName } from "./messages";

const SlotSchema = z.int().min(0).max(15);

/** `build_result`: reply to build_place / build_shift / build_reclaim / build_finish / build_revert. */
export const BuildResultPayloadSchema = z.discriminatedUnion("ok", [
  z.object({ requestId: RequestIdSchema, ok: z.literal(true), structureId: StructureIdSchema.optional() }),
  z.object({ requestId: RequestIdSchema, ok: z.literal(false), code: z.enum(BUILD_REJECT_REASONS) }),
]);
export type BuildResultPayload = z.infer<typeof BuildResultPayloadSchema>;

/** `teleport_result`. */
export const TeleportResultPayloadSchema = z.discriminatedUnion("ok", [
  z.object({ requestId: RequestIdSchema, ok: z.literal(true) }),
  z.object({ requestId: RequestIdSchema, ok: z.literal(false), code: z.enum(TELEPORT_REJECT_REASONS) }),
]);
export type TeleportResultPayload = z.infer<typeof TeleportResultPayloadSchema>;

/** `command_result`: reply to robot_command / machine_set / logistics_set / vehicle_cargo. */
export const CommandResultPayloadSchema = z.discriminatedUnion("ok", [
  z.object({ requestId: RequestIdSchema, ok: z.literal(true) }),
  z.object({ requestId: RequestIdSchema, ok: z.literal(false), code: z.enum(COMMAND_REJECT_REASONS) }),
]);
export type CommandResultPayload = z.infer<typeof CommandResultPayloadSchema>;

/** `vote_kick_state`. `endsAt` is an ISO instant. */
export const VoteKickStatePayloadSchema = z.object({
  targetPlayerId: PlayerIdSchema,
  yes: z.int().min(0).max(16),
  needed: z.int().min(1).max(16),
  endsAt: z.iso.datetime(),
  result: z.enum(["passed", "failed"]).optional(),
});
export type VoteKickStatePayload = z.infer<typeof VoteKickStatePayloadSchema>;

/** `role_changed`. */
export const RoleChangedPayloadSchema = z.object({ playerId: PlayerIdSchema, role: ContractRoleSchema });
export type RoleChangedPayload = z.infer<typeof RoleChangedPayloadSchema>;

/** `report_ack`. */
export const ReportAckPayloadSchema = z.object({ ok: z.boolean() });
export type ReportAckPayload = z.infer<typeof ReportAckPayloadSchema>;

/** `quick_chat_line`: a relayed phrase. */
export const QuickChatLinePayloadSchema = z.object({ slot: SlotSchema, phraseId: QuickChatPhraseIdSchema });
export type QuickChatLinePayload = z.infer<typeof QuickChatLinePayloadSchema>;

/** `marker_pinged`: a relayed ping marker. */
export const MarkerPingedPayloadSchema = z.object({ slot: SlotSchema, plotId: PlotIdSchema, local: LocalCmSchema });
export type MarkerPingedPayload = z.infer<typeof MarkerPingedPayloadSchema>;

/** `permissions_changed`. */
export const PermissionsChangedPayloadSchema = SetPermissionsPayloadSchema;
export type PermissionsChangedPayload = z.infer<typeof PermissionsChangedPayloadSchema>;

/** Name -> zod schema of every reserved / v2-draft control payload. Merged into PAYLOAD_SCHEMAS at the v2 bump. */
export const PAYLOAD_SCHEMAS_V2 = {
  BUILD_PLACE: BuildPlacePayloadSchema,
  BUILD_SHIFT: BuildShiftPayloadSchema,
  BUILD_RECLAIM: BuildReclaimPayloadSchema,
  BUILD_FINISH: BuildFinishPayloadSchema,
  BUILD_REVERT: BuildRevertPayloadSchema,
  RELAY_TELEPORT: RelayTeleportPayloadSchema,
  BEACON_SET: BeaconSetPayloadSchema,
  QUICK_CHAT: QuickChatPayloadSchema,
  PING_MARKER: PingMarkerPayloadSchema,
  SET_PERMISSIONS: SetPermissionsPayloadSchema,
  APPOINT_ROLE: AppointRolePayloadSchema,
  BAN: BanPayloadSchema,
  VOTE_KICK: VoteKickPayloadSchema,
  REPORT_PLAYER: ReportPlayerPayloadSchema,
  ROBOT_COMMAND: RobotCommandPayloadSchema,
  MACHINE_SET: MachineSetPayloadSchema,
  LOGISTICS_SET: LogisticsSetPayloadSchema,
  VEHICLE_CARGO: VehicleCargoPayloadSchema,
  BUILD_RESULT: BuildResultPayloadSchema,
  TELEPORT_RESULT: TeleportResultPayloadSchema,
  COMMAND_RESULT: CommandResultPayloadSchema,
  VOTE_KICK_STATE: VoteKickStatePayloadSchema,
  ROLE_CHANGED: RoleChangedPayloadSchema,
  REPORT_ACK: ReportAckPayloadSchema,
  QUICK_CHAT_LINE: QuickChatLinePayloadSchema,
  MARKER_PINGED: MarkerPingedPayloadSchema,
  PERMISSIONS_CHANGED: PermissionsChangedPayloadSchema,
} as const satisfies Partial<Record<MessageName, z.ZodType>>;
