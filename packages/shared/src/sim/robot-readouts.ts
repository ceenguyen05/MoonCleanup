// @contract sim/robot-readouts v2-draft (M2-W4/W5, additive; no PROTOCOL_VERSION / SAVE_FORMAT_VERSION bump yet, owner bumps after the batch)
// @consumers packages/sim (robots/readouts: RobotReadout, RoostReadout, NestReadout), apps/client/src/{net,sim-host,
//   visuals,animation,ui} (online robot render and Equipment Cards), apps/server/src/net (future robot sections)
//
// Wire-side shapes of the robot read-outs and the `robot_command` reply. NOT yet carried by any message: until the
// owner bumps the protocol, online clients only get the base robot entity record (kind, state, pose; frame
// ROBOT_FULL_FIELDS). Bin fill, target plot and hop progress would ride a new bytes-channel `robot_detail` record
// (see the report of this change for the message-id request). Plain numbers only (grams, ids, 0..1 fractions).

import { z } from "zod";
import { EntityIdSchema, PlotIdSchema, RequestIdSchema, StructureIdSchema } from "../ids";
import type { EntityId, PlotId, RequestId, StructureId } from "../ids";
import { ROBOT_KIND_IDS } from "./components-v2";
import type { RobotKindId } from "./components-v2";
import { ROBOT_UI_STATES } from "./components";

/** Coarse state-light classes (sim `LIGHT_*`, index = code). */
export const ROBOT_LIGHT_CLASSES = ["idle", "working", "charging", "full", "blocked"] as const;
export type RobotLightClass = (typeof ROBOT_LIGHT_CLASSES)[number];

/** Per-robot detail beyond the base entity record. `targetPlotId` is `null` while the robot has no plot. */
export interface RobotDetailView {
  readonly robotId: EntityId;
  readonly kindId: RobotKindId;
  /** Index into `ROBOT_UI_STATES`. */
  readonly state: number;
  /** Bin (crop) fill 0 .. 1 and grams. */
  readonly bin01: number;
  readonly binGrams: number;
  /** Home Roost structure, `null` for the Albatross. */
  readonly homeId: StructureId | null;
  readonly targetPlotId: PlotId | null;
  /** Albatross hop progress 0 .. 1 while hopping (0 otherwise). */
  readonly hop01: number;
  readonly sweeping: boolean;
  readonly moving: boolean;
}

export const RobotDetailSchema = z.object({
  robotId: EntityIdSchema,
  kindId: z.enum(ROBOT_KIND_IDS),
  state: z
    .int()
    .min(0)
    .max(ROBOT_UI_STATES.length - 1),
  bin01: z.number().min(0).max(1),
  binGrams: z.number().min(0),
  homeId: StructureIdSchema.nullable(),
  targetPlotId: PlotIdSchema.nullable(),
  hop01: z.number().min(0).max(1),
  sweeping: z.boolean(),
  moving: z.boolean(),
});

/** Roost Equipment Card values worth replicating. */
export interface RoostCardView {
  readonly structureId: StructureId;
  readonly plotId: PlotId;
  readonly kindId: RobotKindId;
  readonly state: number;
  readonly storeGrams: number;
  readonly storeCapGrams: number;
  readonly binGrams: number;
  readonly binCapGrams: number;
  readonly uplink: boolean;
  readonly grounded: boolean;
  /** Seconds left of a Re-site downtime (0 = working). */
  readonly resiteRemainingS: number;
  /** Price of the Plover upgrade in Lumens, 0 = not available. */
  readonly upgradeLm: number;
}

export const RoostCardSchema = z.object({
  structureId: StructureIdSchema,
  plotId: PlotIdSchema,
  kindId: z.enum(ROBOT_KIND_IDS),
  state: z
    .int()
    .min(0)
    .max(ROBOT_UI_STATES.length - 1),
  storeGrams: z.number().min(0),
  storeCapGrams: z.number().min(0),
  binGrams: z.number().min(0),
  binCapGrams: z.number().min(0),
  uplink: z.boolean(),
  grounded: z.boolean(),
  resiteRemainingS: z.number().min(0),
  upgradeLm: z.number().min(0),
});

/** Nest Equipment Card values worth replicating. */
export interface NestCardView {
  readonly structureId: StructureId;
  readonly plotId: PlotId;
  readonly bales: number;
  readonly capacityBales: number;
  readonly groupFill01: number;
  readonly chute: boolean;
  readonly uplink: boolean;
}

export const NestCardSchema = z.object({
  structureId: StructureIdSchema,
  plotId: PlotIdSchema,
  bales: z.int().min(0),
  capacityBales: z.int().min(0),
  groupFill01: z.number().min(0).max(1),
  chute: z.boolean(),
  uplink: z.boolean(),
});

/** Reject codes of a `robot_command` (the sim's `RobotRejectReason`). */
export const ROBOT_REJECT_REASONS = [
  "unknown_structure",
  "not_allowed",
  "out_of_range",
  "busy",
  "no_target",
  "max_level",
  "insufficient_funds",
  "invalid_target",
] as const;
export type RobotRejectReason = (typeof ROBOT_REJECT_REASONS)[number];
export const RobotRejectReasonSchema = z.enum(ROBOT_REJECT_REASONS);

/** Synchronous result of a `robot_command`. */
export type RobotCommandResult =
  | { readonly requestId: RequestId; readonly ok: true; readonly walletAfter: number }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: RobotRejectReason };

export const RobotCommandResultSchema = z.discriminatedUnion("ok", [
  z.object({ requestId: RequestIdSchema, ok: z.literal(true), walletAfter: z.number() }),
  z.object({ requestId: RequestIdSchema, ok: z.literal(false), code: RobotRejectReasonSchema }),
]);
