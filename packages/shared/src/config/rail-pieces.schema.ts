// @contract config/rail-pieces.schema v1 (additive, M2 known-gap contracts; not part of GameDataBundleSchema yet)
// @consumers packages/game-data (src/rail-pieces.ts `RAIL_PIECES` conforms; shape only), packages/sim (logistics
//   tuning + RailSegmentGeometry readouts), apps/client (production-rails / production-views), tools/balance-sim
//
// Rail geometry and logistics technical values: the Glide Rail piece table (centre-line length, curve turn, rise, fork /
// join branch angle) with the snapping / throughput / Railshot-timing technical values, and the per-segment world
// geometry a placed rail exposes to the view layer. Prices stay in `logistics.json`. Names carry `Row` / `Data` so they
// never collide with the game-data local types (`RailPieceDef`, `LogisticsTechDef`, `RailPiecesTable`).

import { z } from "zod";
import { RAIL_SEGMENT_KINDS } from "../sim/components-v2";
import { GameDataSchemaVersionSchema, NonNegativeNumberSchema, PositiveNumberSchema } from "./common.schema";
import { PieceIdSchema } from "./build-pieces.schema";

/** Kinds a rail piece row may have (= RAIL_SEGMENT_KINDS, which now names `curve`). */
export const RailPieceKindSchema = z.enum(RAIL_SEGMENT_KINDS);

/**
 * One rail piece. Game frame: the piece starts at its pivot, runs along its heading and ends at its output port.
 * Curves turn right by default (a placement `mirror` flag turns them left); a fork's second output and a join's second
 * input branch off by `branchDeg` on the same side.
 */
export const RailPieceRowSchema = z.strictObject({
  id: PieceIdSchema,
  kind: RailPieceKindSchema,
  /** Centre-line path length, metres (horizontal run for ramps and lifts). */
  lengthM: PositiveNumberSchema,
  /** Curve turn, degrees (0 .. 180); 0 for every other kind. */
  turnDeg: z.number().min(0).max(180),
  /** Height gained from input to output, metres (ramp, lift). */
  riseM: NonNegativeNumberSchema,
  /** Fork second output / join second input branch angle, degrees (0 .. 90). */
  branchDeg: z.number().min(0).max(90),
});
export type RailPieceRow = z.infer<typeof RailPieceRowSchema>;

/** Logistics technical values (snapping, sources, gates, Railshot timing, pools). */
export const RailTechRowSchema = z.strictObject({
  snapRadiusM: PositiveNumberSchema,
  purchaseSnapM: PositiveNumberSchema,
  gateInputReachM: PositiveNumberSchema,
  sourceSnapM: PositiveNumberSchema,
  formerOutputM: PositiveNumberSchema,
  formerReachM: PositiveNumberSchema,
  feederMaxM: PositiveNumberSchema,
  feederResiteMaxM: PositiveNumberSchema,
  handoffReachM: PositiveNumberSchema,
  handoffChecksPerTick: z.int().positive(),
  throughputWindowS: PositiveNumberSchema,
  throughputWarnFrac: z.number().gt(0).max(1),
  /** Pools: segment ids are 16-bit on the wire. */
  maxSegments: z.int().positive().max(0xffff),
  maxItems: z.int().positive(),
  maxFormers: z.int().positive().max(255),
  maxFieldGates: z.int().positive().max(255),
  railshotChargeS: PositiveNumberSchema,
  railshotFlightS: PositiveNumberSchema,
  railshotApexM: PositiveNumberSchema,
  railshotRangeM: PositiveNumberSchema,
  railshotSleds: z.int().positive(),
  standInFallback: z.boolean(),
});
export type RailTechRow = z.infer<typeof RailTechRowSchema>;

/** The whole rail table (`RAIL_PIECES` of game-data). Piece ids must be unique. */
export const RailPiecesDataSchema = z
  .strictObject({
    schemaVersion: GameDataSchemaVersionSchema,
    pieces: z.array(RailPieceRowSchema).min(1),
    tech: RailTechRowSchema,
  })
  .superRefine((t, ctx) => {
    const seen = new Set<string>();
    t.pieces.forEach((p, i) => {
      if (seen.has(p.id)) ctx.addIssue({ code: "custom", path: ["pieces", i, "id"], message: "duplicate piece id" });
      seen.add(p.id);
    });
  });
export type RailPiecesData = z.infer<typeof RailPiecesDataSchema>;

// ---- Per-segment world geometry ---------------------------------------------------------------------------------------

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

/**
 * World geometry of one placed rail segment (what the logistics rail-segment readout exposes, as plain data): the input
 * pivot on the rail base plane, the unit heading and up there, and the path parameters the view needs to build the
 * (curved) rail. A fork has a second output branch (`branchTurnRad`); a join a second input.
 */
export const RailSegmentGeometrySchema = z.strictObject({
  segmentId: z.int().min(0).max(0xffff),
  kind: RailPieceKindSchema,
  /** Moon-centred metres of the input pivot (ground + `heightM`). */
  position: Vec3Schema,
  /** Unit heading and unit up at the pivot. */
  forward: Vec3Schema,
  up: Vec3Schema,
  lengthM: PositiveNumberSchema,
  /** Signed turn along the path, radians (+ = right); 0 for straight kinds. */
  turnRad: z.number(),
  /** Second branch signed turn (fork output 1 / join input 1), radians; 0 otherwise. */
  branchTurnRad: z.number().default(0),
  riseM: NonNegativeNumberSchema,
  /** Elevation of the input above the ground, metres. */
  heightM: z.number(),
  mirrored: z.boolean(),
  /** Rail Stop: 0 = bar up (holding) .. 1 = lowered (open); 1 for every other kind. */
  open01: z.number().min(0).max(1).default(1),
});
export type RailSegmentGeometry = z.output<typeof RailSegmentGeometrySchema>;
export type RailSegmentGeometryInput = z.input<typeof RailSegmentGeometrySchema>;
