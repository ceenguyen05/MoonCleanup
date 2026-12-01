// @contract save/sections-v2 v2-draft.1 (M2-W0-T02, additive; W8 adds hCm/tint/mirror to SaveStructureRecord and the STRUCTURES section schema; CP-T01 adds optional-with-default custom progression keys to PROGRESS; folded into SAVE_FORMAT_VERSION 2 at the 2026-11-19 bump)
// @consumers packages/sim (writes/reads STRUCTURES, RAILS, MACHINES, ROBOTS, POWER and PROGRESS section bodies),
//   apps/server/src/persistence, apps/client/src/sim-host, tools/bots (fixtures)
//
// Plain-data record shapes of the v1.0 save sections (data-model.md section 6). Section ids 4-7 already exist in
// SAVE_SECTION_ID; POWER and PROGRESS are new ids (never reused). The binary layout of each body is owned by
// packages/sim (section versions); these zod records are the decoded form used by fixtures and migration code.
// v1 -> v2 migration spec: docs/architecture/contracts-v2-migration.md.

import { z } from "zod";
import { SAVE_SECTION_ID } from "./format";
import { CustomProgressionStateSchema } from "../sim/custom-progression";
import { MetaEndingStateSchema } from "../sim/meta-ending";
import { SocialStateSchema } from "../sim/social";

/** Header version of these sections; equals SAVE_FORMAT_VERSION since the v2 bump (kept for existing importers). */
export const SAVE_FORMAT_VERSION_NEXT = 2;

/** v2 section ids: the v1 ids plus POWER and PROGRESS. */
export const SAVE_SECTION_ID_V2 = { ...SAVE_SECTION_ID, POWER: 9, PROGRESS: 10 } as const;
export type SaveSectionNameV2 = keyof typeof SAVE_SECTION_ID_V2;

const U16 = z.int().min(0).max(0xffff);
const U32 = z.int().min(0).max(0xffff_ffff);
const Id = z.string().min(1).max(64);
const GramsSchema = z.int().min(0);
const LocalCm = z.tuple([z.int().min(-2047).max(2047), z.int().min(-2047).max(2047)]);

export const SaveStructureRecordSchema = z.object({
  structureId: U32,
  pieceId: Id,
  plotId: z.int().min(0).max(0x3ffff),
  localCm: LocalCm,
  rotStep: z.int().min(0).max(23),
  finish: z.int().min(0).max(7),
  ownerSlot: z.int().min(0).max(31),
  /** W8 additive: absolute base height above the reference sphere, cm; null = on the ground / snapped (older saves). */
  hCm: z.int().min(-100_000).max(1_000_000).nullable().default(null),
  /** W8 additive: tint index 0 .. 35 of the finish (older saves: 0). */
  tint: z.int().min(0).max(35).default(0),
  /** W8 additive: mirrored piece (older saves: false). */
  mirror: z.boolean().default(false),
});
export type SaveStructureRecord = z.output<typeof SaveStructureRecordSchema>;
export type SaveStructureRecordInput = z.input<typeof SaveStructureRecordSchema>;

// ---- STRUCTURES section (W8 building), decoded form -----------------------------------------------------------------

/**
 * STRUCTURES section: save key = `SAVE_SECTION_ID.STRUCTURES` (id 5), section version `SAVE_STRUCTURES_SECTION_VERSION`.
 * Holds every placed building piece (Structures tab of the Assembly Gun), up to `SAVE_STRUCTURES_MAX` (the sim pool is
 * 4096; M2-W8 acceptance is about 4000 pieces). It replaces the META-only storage of structures: a writer puts the
 * records here and nothing in META. The section is optional: a save without it (older saves, or any save where the
 * sim only has its META copy) decodes to an empty list and the reader then falls back to the META copy once, then
 * writes STRUCTURES on the next save. Rail, machine and power pieces keep their own sections (RAILS, MACHINES, POWER).
 * Size budget: about 40 bytes per piece packed (about 160 KB for 4096), well inside the save budget.
 */
export const SAVE_STRUCTURES_SECTION_VERSION = 1;
export const SAVE_STRUCTURES_MAX = 4096;
export const SaveStructuresSectionSchema = z.object({
  schemaVersion: z.literal(SAVE_STRUCTURES_SECTION_VERSION).default(SAVE_STRUCTURES_SECTION_VERSION),
  structures: z.array(SaveStructureRecordSchema).max(SAVE_STRUCTURES_MAX).default([]),
});
export type SaveStructuresSection = z.output<typeof SaveStructuresSectionSchema>;
export type SaveStructuresSectionInput = z.input<typeof SaveStructuresSectionSchema>;

export const SaveRailItemSchema = z.object({
  kind: z.enum(["puck", "stack", "bale"]),
  offsetM: z.number().min(0),
  grams: GramsSchema,
  /** Material carried (economy.json `material.*`); defaults to `material.regolith_dust` (additive, M2 known-gap). */
  materialId: Id.default("material.regolith_dust"),
  /** Output branch of a fork the item rides (0 = main, 1 = second branch); additive. */
  branch: z.int().min(0).max(1).default(0),
});
export const SaveRailRecordSchema = z.object({
  segmentId: U16,
  structureId: U32,
  next: z.array(U16).max(2),
  forkOutput: z.int().min(0).max(1),
  items: z.array(SaveRailItemSchema).max(256),
});
export type SaveRailRecord = z.infer<typeof SaveRailRecordSchema>;

// ---- RAILS section, decoded form (additive; the v1 record above stays valid) -----------------------------------------

/** Decoded-form version of the RAILS section body below (not a SAVE_FORMAT_VERSION bump). */
export const SAVE_RAILS_SECTION_VERSION = 1;

/**
 * How a segment was placed: `free` = plot-local pose (`logistics_place` / purchase), `chained` = continues output
 * `anchor` = `segmentId * 2 + branch` of an earlier segment exactly (an auto-laid feeder is `chained` or `free`).
 */
export const SaveRailPlacementSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("free"),
    plotId: z.int().min(0).max(0x3ffff),
    localCm: LocalCm,
    rotStep: z.int().min(0).max(23),
  }),
  z.object({ mode: z.literal("chained"), anchor: U32 }),
]);
export type SaveRailPlacement = z.infer<typeof SaveRailPlacementSchema>;

/** One rail graph node: topology, placement and the fork / join / stop settings. */
export const SaveRailSegmentV2Schema = SaveRailRecordSchema.extend({
  /** Piece id (`piece.glide_rail_*`, `piece.rail_*`); `piece.glide_rail_straight` for an auto-laid feeder. */
  pieceId: Id,
  placement: SaveRailPlacementSchema,
  /** Curve / fork branch / join input mirrored to the left. */
  mirror: z.boolean().default(false),
  /** Downstream segment per output (-1 none); port = which input of the next segment (0, or 1 for a join's second). */
  nextPorts: z.array(z.int().min(0).max(1)).max(2).default([]),
  /** Gate / structure each output feeds (structure id), null when none. */
  feedsStructureIds: z.array(U32.nullable()).max(2).default([]),
  /** Roost / Nest / Puck Former / machine structure whose output enters this segment, null otherwise. */
  sourceStructureId: U32.nullable().default(null),
  /** Fork alternation toggle / Join input alternation (which output / input is next), 0 or 1. */
  toggle: z.int().min(0).max(1).default(0),
  /** Rail Stop: true = open (bar lowered), false = holding. Ignored for other kinds. */
  stopOpen: z.boolean().default(true),
  /** Auto-laid Roost feeder (not a purchased piece), and dead (its Roost was reclaimed). */
  feeder: z.boolean().default(false),
  dead: z.boolean().default(false),
});
export type SaveRailSegmentV2 = z.output<typeof SaveRailSegmentV2Schema>;
export type SaveRailSegmentV2Input = z.input<typeof SaveRailSegmentV2Schema>;

/** A Puck Former (placed through `logistics_place`). */
export const SaveRailFormerSchema = z.object({
  structureId: U32,
  plotId: z.int().min(0).max(0x3ffff),
  localCm: LocalCm,
  rotStep: z.int().min(0).max(23),
  enabled: z.boolean(),
  bufferGrams: GramsSchema,
});
/** A built Field Gate with its mini-Railshot accumulator. */
export const SaveRailFieldGateSchema = z.object({
  structureId: U32,
  plotId: z.int().min(0).max(0x3ffff),
  localCm: LocalCm,
  rotStep: z.int().min(0).max(23),
  railshotGrams: GramsSchema,
});

/** RAILS section body (decoded): rail graph, cargo riding it, Formers, Field Gates and the Railshot totals. */
export const SaveRailsSectionSchema = z.object({
  schemaVersion: z.literal(SAVE_RAILS_SECTION_VERSION),
  /** Roost rail allowance already spent, Lumens. */
  allowanceSpentLm: z.number().min(0),
  /** Mass waiting at sell points but not yet on a rail, grams (`pendingGrams`). */
  pendingGrams: GramsSchema,
  shots: U32,
  shippedKg: z.number().min(0),
  /** Segments in index order (index = segmentId); items ride inside their segment. */
  segments: z.array(SaveRailSegmentV2Schema).max(4096),
  formers: z.array(SaveRailFormerSchema).max(32),
  fieldGates: z.array(SaveRailFieldGateSchema).max(16),
});
export type SaveRailsSection = z.output<typeof SaveRailsSectionSchema>;
export type SaveRailsSectionInput = z.input<typeof SaveRailsSectionSchema>;

export const SaveMachineRecordSchema = z.object({
  structureId: U32,
  grade: z.int().min(0).max(7),
  enabled: z.boolean(),
  progress01: z.number().min(0).max(1),
  inputGrams: z.record(Id, GramsSchema),
  outputGrams: z.record(Id, GramsSchema),
});
export type SaveMachineRecord = z.infer<typeof SaveMachineRecordSchema>;

export const SaveRobotRecordV2Schema = z.object({
  kindId: Id,
  homeKind: z.enum(["roost", "nest"]),
  homeStructureId: U32,
  state: Id,
  binGrams: GramsSchema,
  storeGrams: GramsSchema,
  uplink: z.boolean(),
  resiteRemainingS: z.number().min(0),
});
export type SaveRobotRecordV2 = z.infer<typeof SaveRobotRecordV2Schema>;

export const SavePowerRecordSchema = z.object({ structureId: U32, storedKwh: z.number().min(0) });
export type SavePowerRecord = z.infer<typeof SavePowerRecordSchema>;

/**
 * PROGRESS section: v1.0 meta (outposts, survey, achievements, locker, milestones, fulfilment) plus the custom
 * progression keys (sim/custom-progression `CustomProgressionStateSchema`, every key optional-with-default so older
 * saves parse to the zero state; `custom-progression.json` `enabled:false` leaves them untouched).
 */
export const SaveProgressSchema = z.object({
  ...CustomProgressionStateSchema.shape,
  /** W10 social keys (permissions, service calls, incident reports, cleanup orders), optional-with-default. */
  ...SocialStateSchema.shape,
  /** W11 ending / Showcase keys (endingPlayed, fulfilledRewardsPaid, showcaseOpen, beaconRunBests, beaconRunPoints), optional-with-default. */
  ...MetaEndingStateSchema.shape,
  visitedOutposts: z.int().min(0).max(0xff),
  surveyPointsFound: z.array(U32).max(4096),
  achievements: z.array(Id).max(512),
  lockerItems: z.array(Id).max(512),
  shineMilestonesPct: z.array(z.int().min(0).max(100)).max(16),
  contractFulfilledTick: U32.nullable(),
});
/** Decoded form (custom keys defaulted). */
export type SaveProgress = z.output<typeof SaveProgressSchema>;
/** Fixture/writer input: custom progression keys may be omitted. */
export type SaveProgressInput = z.input<typeof SaveProgressSchema>;
