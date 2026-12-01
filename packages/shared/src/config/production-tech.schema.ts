// @contract config/production-tech.schema v1 (additive, M2 known-gap contracts; not part of GameDataBundleSchema yet)
// @consumers packages/game-data (src/production-tech.ts `PRODUCTION_TECH` conforms; shape only), packages/sim
//   (production + power), apps/client (machine UI), tools/balance-sim
//
// Production and power technical table: what `production.json` / `power.json` do not carry (batch sizes, buffers,
// hand-feed reach, the Power Pole relay and the Remote Assay pedestal, grid event cadence, pools). Names carry `Row` /
// `Data` so they never collide with the game-data local types (`ProductionTechDef`, `ProductionTechTable`, ...).

import { z } from "zod";
import { GameDataSchemaVersionSchema, LmAmountSchema, PositiveNumberSchema } from "./common.schema";
import { PieceIdSchema } from "./build-pieces.schema";

/** Throughput side of `production.json` `throughputKgph`: measured on the recipe input or output. */
export const THROUGHPUT_SIDES = ["in", "out"] as const;

/** Per-machine technical values (machine ids of production.json). */
export const ProductionMachineTechRowSchema = z.strictObject({
  id: PieceIdSchema,
  /** Recipe multiplier per batch. */
  batchScale: PositiveNumberSchema,
  throughputSide: z.enum(THROUGHPUT_SIDES),
  /** Input buffer per recipe material, kg (hopper). */
  inputBufferKg: PositiveNumberSchema,
  /** Output buffer, kg; a batch starts only when its whole output fits. */
  outputBufferKg: PositiveNumberSchema,
  /** Mass of one finished item shown on the rack, kg. */
  itemKg: PositiveNumberSchema,
});
export type ProductionMachineTechRow = z.infer<typeof ProductionMachineTechRowSchema>;

/** A power relay (`piece.power_pole`): no output, no storage; links grids within its radius. */
export const PowerRelayRowSchema = z.strictObject({
  id: PieceIdSchema,
  priceLm: LmAmountSchema.positive(),
  radiusM: PositiveNumberSchema,
});
export type PowerRelayRow = z.infer<typeof PowerRelayRowSchema>;

/** Remote Assay pedestal (`piece.remote_assay`): sell a Dust Cell from anywhere. */
export const RemoteAssayRowSchema = z.strictObject({
  id: PieceIdSchema,
  priceLm: LmAmountSchema.positive(),
  /** Share of the ordinary dust value paid, (0, 1]. */
  valueFrac: z.number().gt(0).max(1),
  /** Uplink time before the sale lands, seconds. */
  uplinkS: PositiveNumberSchema,
  /** Per-player cooldown from the start of an uplink, seconds. */
  cooldownS: PositiveNumberSchema,
  /** Pedestals the shift may own. */
  maxOwned: z.int().nonnegative(),
});
export type RemoteAssayRow = z.infer<typeof RemoteAssayRowSchema>;

/** Shared technical values of production and power. */
export const ProductionTechRowSchema = z.strictObject({
  /** Pieces bought through `purchase` are placed this far ahead of the buyer beyond half the footprint depth, m. */
  placeAheadM: PositiveNumberSchema,
  /** `machine_feed` reach to a machine hopper, m. */
  feedReachM: PositiveNumberSchema,
  /** Output unit handed to a rail (one puck), kg. */
  outputUnitKg: PositiveNumberSchema,
  /** Rail stand-in: a machine output with no rail goes into a machine within this distance whose recipe takes it, m. */
  chainReachM: PositiveNumberSchema,
  /** Rail stand-in: what is left with no rail sells on the spot (cargo.sold source `machine_uplink`). */
  standInSell: z.boolean(),
  /** `power.grid_changed` is emitted at most this often per grid, seconds. */
  gridEventMinIntervalS: PositiveNumberSchema,
  /** "Night Cell empty in N min" warning threshold, minutes. */
  nightCellWarnMin: PositiveNumberSchema,
  /** `power.brownout` starts when a grid with demand has satisfaction below this fraction, (0, 1]. */
  brownoutEnterFrac: z.number().gt(0).max(1),
  /** `power.brownout` clears at or above this fraction (>= brownoutEnterFrac: hysteresis), (0, 1]. */
  brownoutClearFrac: z.number().gt(0).max(1),
  maxMachines: z.int().positive().max(255),
  maxPowerNodes: z.int().positive().max(255),
});
export type ProductionTechRow = z.infer<typeof ProductionTechRowSchema>;

/** The whole table (`PRODUCTION_TECH` of game-data). Ids across machines, relays and the pedestal must be unique. */
export const ProductionTechDataSchema = z
  .strictObject({
    schemaVersion: GameDataSchemaVersionSchema,
    machines: z.array(ProductionMachineTechRowSchema),
    relays: z.array(PowerRelayRowSchema),
    remoteAssay: RemoteAssayRowSchema,
    tech: ProductionTechRowSchema,
  })
  .superRefine((t, ctx) => {
    const seen = new Set<string>();
    const add = (id: string, path: (string | number)[]): void => {
      if (seen.has(id)) ctx.addIssue({ code: "custom", path, message: "duplicate piece id" });
      seen.add(id);
    };
    t.machines.forEach((m, i) => add(m.id, ["machines", i, "id"]));
    t.relays.forEach((r, i) => add(r.id, ["relays", i, "id"]));
    add(t.remoteAssay.id, ["remoteAssay", "id"]);
  });
export type ProductionTechData = z.infer<typeof ProductionTechDataSchema>;
