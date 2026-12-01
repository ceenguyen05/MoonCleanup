// @contract sim/vehicle-intents v2-draft (M2-W3, additive; no PROTOCOL_VERSION / SAVE_FORMAT_VERSION bump yet, owner bumps after the batch)
// @consumers packages/sim (vehicles/room-vehicles via MoonRoomSim.applyIntent), apps/client/src/{gameplay,net,
//   sim-host,ui,audio} (send the intents through RoomHost.sendIntent), apps/server/src/net (control routing)
//
// Vehicle intents of the Motor Pool / seat flow. `vehicle_cargo` is NOT repeated here: it is the v2
// `VehicleCargoIntent` (sim/intents-v2, also reserved control message VEHICLE_CARGO). The events live in
// events/gameplay-v2 (`vehicle.spawned|stored|seat_changed|cargo_loaded|cargo_unloaded|hopper_unloaded`).
//   - `vehicle_summon`   call your vehicle of `kindId` out of the Motor Pool you stand at;
//   - `vehicle_store`    send your vehicle home (hopper unloads into the pool's Dump Plate);
//   - `vehicle_mount`    sit in a vehicle (`seat` absent = driver seat if allowed and free, else the nearest free seat);
//   - `vehicle_dismount` leave your seat (refused while airborne).

import { z } from "zod";
import { EntityIdSchema, RequestIdSchema } from "../ids";
import type { EntityId, RequestId } from "../ids";
import { VehicleCargoPayloadSchema } from "./intents-v2";
import type { VehicleCargoIntent } from "./intents-v2";

export interface VehicleSummonIntent {
  readonly kind: "vehicle_summon";
  readonly requestId: RequestId;
  /** `vehicle.<id>`; absent = the player's preferred kind (last bought / summoned). */
  readonly kindId?: string;
}
export interface VehicleStoreIntent {
  readonly kind: "vehicle_store";
  readonly requestId: RequestId;
}
export interface VehicleMountIntent {
  readonly kind: "vehicle_mount";
  readonly requestId: RequestId;
  readonly vehicleId: EntityId;
  readonly seat?: number;
}
export interface VehicleDismountIntent {
  readonly kind: "vehicle_dismount";
  readonly requestId: RequestId;
}

/** The new vehicle intents (cargo stays `VehicleCargoIntent`). */
export type VehicleRequestIntent =
  VehicleSummonIntent | VehicleStoreIntent | VehicleMountIntent | VehicleDismountIntent;
export type VehicleRequestIntentKind = VehicleRequestIntent["kind"];
export const VEHICLE_REQUEST_INTENT_KINDS = [
  "vehicle_summon",
  "vehicle_store",
  "vehicle_mount",
  "vehicle_dismount",
] as const satisfies readonly VehicleRequestIntentKind[];

/** All five vehicle intent kinds the sim routes (the four above plus `vehicle_cargo`). */
export type VehicleSimIntent = VehicleRequestIntent | VehicleCargoIntent;
export const VEHICLE_SIM_INTENT_KINDS = [
  ...VEHICLE_REQUEST_INTENT_KINDS,
  "vehicle_cargo",
] as const satisfies readonly VehicleSimIntent["kind"][];

export const VehicleSummonPayloadSchema = z.object({
  requestId: RequestIdSchema,
  kindId: z.string().min(1).max(64).optional(),
});
export const VehicleStorePayloadSchema = z.object({ requestId: RequestIdSchema });
export const VehicleMountPayloadSchema = z.object({
  requestId: RequestIdSchema,
  vehicleId: EntityIdSchema,
  seat: z.int().min(0).max(15).optional(),
});
export const VehicleDismountPayloadSchema = z.object({ requestId: RequestIdSchema });

export const VehicleRequestIntentSchema = z.discriminatedUnion("kind", [
  VehicleSummonPayloadSchema.extend({ kind: z.literal("vehicle_summon") }),
  VehicleStorePayloadSchema.extend({ kind: z.literal("vehicle_store") }),
  VehicleMountPayloadSchema.extend({ kind: z.literal("vehicle_mount") }),
  VehicleDismountPayloadSchema.extend({ kind: z.literal("vehicle_dismount") }),
]);

/** Superset of the four new intents plus `vehicle_cargo`, for a router that takes any vehicle intent. */
export const VehicleSimIntentSchema = z.discriminatedUnion("kind", [
  ...VehicleRequestIntentSchema.options,
  VehicleCargoPayloadSchema.extend({ kind: z.literal("vehicle_cargo") }),
]);

/** Reject codes of a vehicle intent (the sim's `VehicleRejectReason`). */
export const VEHICLE_REJECT_REASONS = [
  "not_at_motor_pool",
  "not_owned",
  "limit_out",
  "busy",
  "out_of_reach",
  "seat_taken",
  "not_allowed",
  "airborne",
  "not_riding",
  "full",
  "empty",
  "unknown_vehicle",
  "invalid_target",
] as const;
export type VehicleRejectReason = (typeof VEHICLE_REJECT_REASONS)[number];
export const VehicleRejectReasonSchema = z.enum(VEHICLE_REJECT_REASONS);

/** Synchronous result of a vehicle intent. */
export type VehicleRequestResult =
  | { readonly requestId: RequestId; readonly ok: true }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: VehicleRejectReason };

/** Cargo kinds a flatbed carries (same set as `VehicleCargoIntent.cargoKind`). */
export const VEHICLE_CARGO_KINDS = ["puck", "stack", "bale"] as const;
export type VehicleCargoKind = (typeof VEHICLE_CARGO_KINDS)[number];
