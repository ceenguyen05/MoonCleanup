// @contract config/vehicle-upgrades.schema v1.1
// @consumers packages/game-data (data/vehicle-upgrades.json), packages/sim, apps/client (Motor Pool), tools/balance-sim
//
// `vehicle-upgrades.json`: 7 lines, 16 levels; each level costs a multiple of the vehicle's price
// (progression-and-economy.md section 21). Reference mode: no `refit` block (optional section 24).
// v1.1 (additive): optional `refit` block (Refit I-III, custom-progression-m2.md section 3/6); absent in reference mode.

import { z } from "zod";
import {
  EffectSchema,
  GameDataIdSchema,
  GameDataSchemaVersionSchema,
  NonNegativeNumberSchema,
  PositiveNumberSchema,
  prefixedId,
  uniqueIdArray,
} from "./common.schema";

export const VehicleUpgradeLineIdSchema = prefixedId("vehicle_upgrade");

export const VehicleUpgradeLevelSchema = z.strictObject({
  costMultOfVehiclePrice: NonNegativeNumberSchema,
  effects: z.array(EffectSchema),
});

export const VehicleUpgradeLineSchema = z.strictObject({
  id: VehicleUpgradeLineIdSchema,
  levels: z.array(VehicleUpgradeLevelSchema).min(1),
});
export type VehicleUpgradeLineDef = z.infer<typeof VehicleUpgradeLineSchema>;

/** One Refit level (custom progression): cumulative width and payload multipliers, price = mult x vehicle price. */
export const RefitLevelSchema = z.strictObject({
  /** `review.rN` that unlocks this level (soft Review reached). */
  gateReviewId: GameDataIdSchema.optional(),
  costMultOfVehiclePrice: PositiveNumberSchema,
  widthMult: PositiveNumberSchema,
  payloadMult: PositiveNumberSchema,
});
export type RefitLevelDef = z.infer<typeof RefitLevelSchema>;

export const RefitSchema = z.strictObject({ levels: z.array(RefitLevelSchema).min(1).max(3) });
export type RefitDef = z.infer<typeof RefitSchema>;

export const VehicleUpgradesSchema = z.strictObject({
  schemaVersion: GameDataSchemaVersionSchema,
  lines: uniqueIdArray(VehicleUpgradeLineSchema).min(1),
  /** Custom progression only (Brightside Program); absent in reference mode. */
  refit: RefitSchema.optional(),
});
export type VehicleUpgradesTable = z.infer<typeof VehicleUpgradesSchema>;
