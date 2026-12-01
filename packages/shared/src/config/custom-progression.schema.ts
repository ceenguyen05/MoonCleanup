// @contract config/custom-progression.schema v1
// @consumers packages/game-data (data/custom-progression.json, performance-reviews.json, flight-plan.json, meta.json,
//   shift-docket.json; wires the 5 tables into its loader once the JSON exists), packages/sim (reviews, flight plan, meta,
//   docket), apps/server (profile meta persistence), apps/client (UI surfaces), tools/balance-sim (custom mode)
//
// Brightside Program (optional custom progression, docs/design/custom-progression-m2.md sections 1-7). Every file is
// additive over the reference baseline: the baseline `GameDataBundleSchema` / `GAME_DATA_TABLES` are NOT widened, and
// `enabled: false` in `custom-progression.json` restores the exact reference game. These five tables are validated by
// `CustomProgressionBundleSchema` (plus `customProgressionRefIssues` for references into baseline tables).
// Existing baseline tables got optional additive blocks in the same contract wave: vehicle-upgrades `refit`,
// production grades rows 1..2, robots `workFront`/`formations`/`uptimeAutoFrac`, collectibles `coreSamples`,
// plot-bonus `closingBonusMult`. Every number in the shipped data is a placeholder (P) for the end-of-build balance pass.

import { z } from "zod";
import {
  CostLevelSchema,
  CountSchema,
  EffectSchema,
  FeatureIdSchema,
  FracSchema,
  GameDataIdSchema,
  GameDataSchemaVersionSchema,
  LmAmountSchema,
  NonNegativeNumberSchema,
  PositiveCountSchema,
  PositiveNumberSchema,
  TokenSchema,
  prefixedId,
  uniqueIdArray,
} from "./common.schema";
import type { Effect } from "./common.schema";
import { TerrainIdSchema } from "./world.schema";
import { EndingSchema } from "./ending.schema";

// ---- custom-progression.json: master switch -----------------------------------------------------------------------

/** One switch per module; `enabled: false` forces all of them off. */
export const CUSTOM_PROGRESSION_MODULES = [
  "reviews",
  "flightPlan",
  "refit",
  "workFront",
  "formations",
  "grades",
  "remoteAssay",
  "convoy",
  "coreSamples",
  "endgame",
  "docket",
  "meta",
  "monument",
] as const;
export type CustomProgressionModule = (typeof CUSTOM_PROGRESSION_MODULES)[number];
export const CustomProgressionModuleSchema = z.enum(CUSTOM_PROGRESSION_MODULES);

export const CustomProgressionModulesSchema = z.strictObject({
  reviews: z.boolean(),
  flightPlan: z.boolean(),
  refit: z.boolean(),
  workFront: z.boolean(),
  formations: z.boolean(),
  grades: z.boolean(),
  remoteAssay: z.boolean(),
  convoy: z.boolean(),
  coreSamples: z.boolean(),
  endgame: z.boolean(),
  docket: z.boolean(),
  meta: z.boolean(),
  monument: z.boolean(),
});
export type CustomProgressionModules = z.infer<typeof CustomProgressionModulesSchema>;

/** Tuning of the custom layer that has no baseline table home (M2-CP-T04, additive; all P). */
export const CustomProgressionTuningSchema = z.strictObject({
  remoteAssay: z.strictObject({
    /** Fraction of the normal sale value paid (spec: 0.9). */
    valueFrac: FracSchema,
    uplinkS: NonNegativeNumberSchema,
    cooldownS: NonNegativeNumberSchema,
  }),
  /** Radius around a Core Sample's plot centre that recovers it, metres. */
  coreSampleRecoverRadiusM: PositiveNumberSchema,
  /** Carryall Convoy (additive, optional; all P). Absent = the sim's built-in defaults. */
  convoy: z
    .strictObject({
      /** Distance between recorded waypoints, metres. */
      recordSpacingM: PositiveNumberSchema,
      /** Shortest route that may be stored, metres. */
      minRouteM: PositiveNumberSchema,
      /** Waypoints kept per route (clamped to CONVOY_MAX_POINTS). */
      maxPoints: PositiveCountSchema,
      /** Routes per room (clamped to CONVOY_MAX_ROUTES). */
      maxRoutes: PositiveCountSchema,
      /** Autopilot throttle 0..1 (fraction of cruise). */
      throttle: FracSchema,
      /** A waypoint counts as reached within this distance, metres. */
      arriveRadiusM: PositiveNumberSchema,
      /** Pause at each end of the route while cargo moves, seconds. */
      dwellS: NonNegativeNumberSchema,
      /** Seconds between two cargo units moved during a dwell. */
      cargoIntervalS: PositiveNumberSchema,
      /** The run stops when the Carryall makes no progress for this long, seconds. */
      stuckS: PositiveNumberSchema,
    })
    .optional(),
});
export type CustomProgressionTuning = z.infer<typeof CustomProgressionTuningSchema>;

export const CustomProgressionSchema = z.strictObject({
  schemaVersion: GameDataSchemaVersionSchema,
  enabled: z.boolean(),
  modules: CustomProgressionModulesSchema,
  tuning: CustomProgressionTuningSchema.optional(),
});
export type CustomProgressionTable = z.infer<typeof CustomProgressionSchema>;

/** True when `module` is active under `table` (master switch and module switch). Pure helper, no logic beyond a lookup. */
export function isCustomModuleOn(table: CustomProgressionTable, module: CustomProgressionModule): boolean {
  return table.enabled && table.modules[module];
}

/** Features registered for custom progression (spec section 6); `features.json` must list them when enabled. */
export const CUSTOM_PROGRESSION_FEATURE_IDS = [
  "auto_relocate",
  "work_front",
  "flock_formations",
  "carryall_convoy",
  "straggler_priority",
  "punch_list_sweep",
  "final_walkthrough",
  "closing_bonus",
  "remote_assay",
  "core_samples",
  /** Fulfilled reward (spec section 5 table: "Ending, Showcase Moon, Tenure bonus"); additive, list it in `fulfilled.featureIds`. */
  "showcase_moon",
] as const;
export type CustomProgressionFeatureId = (typeof CUSTOM_PROGRESSION_FEATURE_IDS)[number];

// ---- performance-reviews.json -------------------------------------------------------------------------------------

export const ReviewIdSchema = prefixedId("review");
export type ReviewId = z.infer<typeof ReviewIdSchema>;

/** Brief task types (spec section 4). Progress counts shift-wide; one u32 per task in the save. */
export const BRIEF_TASK_TYPES = [
  "stampPlotsByHand",
  "stampSteepByHand",
  "deliverToMachines",
  "visitOutposts",
  "runKilnNight",
  "recoverCoreSamples",
  "workFrontPlots",
  "feedSinterersInDay",
  "beaconRun",
] as const;
export type BriefTaskType = (typeof BRIEF_TASK_TYPES)[number];
export const BriefTaskTypeSchema = z.enum(BRIEF_TASK_TYPES);

export const BriefTaskSchema = z.strictObject({
  /** `brief.<review>_<n>`, unique across the table (it names the Brief progress slot). */
  id: prefixedId("brief"),
  type: BriefTaskTypeSchema,
  /** Target count (plots, kg, outposts, ...); `runKilnNight` and `beaconRun` use 1. */
  amount: PositiveNumberSchema,
  /** `deliverToMachines` only: restrict to one material (`material.<id>`). */
  materialId: GameDataIdSchema.optional(),
  /** Count only plots / work on this terrain class (`terrain.<id>`, world.json `terrainClasses`); absent = any terrain. */
  terrainTag: TerrainIdSchema.optional(),
});
export type BriefTaskDef = z.infer<typeof BriefTaskSchema>;

/** What a free issue grants: a purchase credit that bypasses cost only (cap and prerequisites still apply). */
export const FREE_ISSUE_KINDS = ["piece", "robot", "grade", "vehicle", "tool"] as const;
export type FreeIssueKind = (typeof FREE_ISSUE_KINDS)[number];
export const FreeIssueKindSchema = z.enum(FREE_ISSUE_KINDS);

export const FreeIssueSchema = z.strictObject({
  kind: FreeIssueKindSchema,
  /** `piece.roost`, `robot.sandpiper`, `piece.field_gate`, machine piece id for a grade upgrade, ... */
  refId: GameDataIdSchema,
  count: PositiveCountSchema,
});
export type FreeIssueDef = z.infer<typeof FreeIssueSchema>;

export const PerformanceReviewSchema = z.strictObject({
  id: ReviewIdSchema,
  /** Shine fraction (same values as `plot-bonus.shineMilestonesFrac`). */
  shineFrac: FracSchema,
  /** Commendations paid at reach (profile). */
  commendations: CountSchema,
  /** The Review's Brief (usually 2 tasks). */
  brief: z.array(BriefTaskSchema).min(1).max(4),
  /** Paid when the Brief is sealed. */
  freeIssue: z.array(FreeIssueSchema),
  /** Bonus Tenure XP paid at seal. */
  sealTenureXp: NonNegativeNumberSchema.optional(),
  /** Feature ids (`features.json`) enabled at reach. */
  unlockFeatureIds: z.array(FeatureIdSchema),
  /** Flight Plan / Refit / Grade ids (`flight.keen_beak`, `node.*`, ...) listed on the Review card at reach. */
  unlockNodeIds: z.array(z.string().min(1).max(64)),
});
export type PerformanceReviewDef = z.infer<typeof PerformanceReviewSchema>;

export const PerformanceReviewsSchema = z
  .strictObject({
    schemaVersion: GameDataSchemaVersionSchema,
    reviews: uniqueIdArray(PerformanceReviewSchema).min(1).max(8),
    fulfilled: z.strictObject({
      commendations: CountSchema,
      tenureBonusXp: NonNegativeNumberSchema,
      featureIds: z.array(FeatureIdSchema),
    }),
    /** Eligibility for the member-level Commendations/Tenure payout (online or not, applied at next login). */
    rewardEligibility: z.strictObject({
      minCreditedPlots: CountSchema,
      minActiveS: NonNegativeNumberSchema,
    }),
  })
  .superRefine((table, ctx) => {
    const briefIds = new Set<string>();
    table.reviews.forEach((review, r) => {
      const prev = table.reviews[r - 1];
      if (prev !== undefined && review.shineFrac <= prev.shineFrac) {
        ctx.addIssue({
          code: "custom",
          message: "shineFrac must be strictly increasing",
          path: ["reviews", r, "shineFrac"],
        });
      }
      review.brief.forEach((task, t) => {
        if (briefIds.has(task.id)) {
          ctx.addIssue({
            code: "custom",
            message: `duplicate brief id "${task.id}"`,
            path: ["reviews", r, "brief", t, "id"],
          });
        }
        briefIds.add(task.id);
      });
    });
  });
export type PerformanceReviewsTable = z.infer<typeof PerformanceReviewsSchema>;

// ---- flight-plan.json ---------------------------------------------------------------------------------------------

export const FlightLineIdSchema = prefixedId("flight");

export const FlightLevelSchema = CostLevelSchema.extend({
  /** `review.rN` that must be reached before this level can be bought (soft gate; never gates baseline). */
  gateReviewId: ReviewIdSchema.optional(),
});
export type FlightLevelDef = z.infer<typeof FlightLevelSchema>;

export const FlightLineSchema = z.strictObject({
  id: FlightLineIdSchema,
  /** Highest robot unit tier the line applies to (`robot.<id>`); absent = all robots. */
  maxTierUnit: GameDataIdSchema.optional(),
  levels: z.array(FlightLevelSchema).min(1),
  /** Line needs at least one of this unit (Tailwind needs an Albatross). */
  requiresUnitId: GameDataIdSchema.optional(),
});
export type FlightLineDef = z.infer<typeof FlightLineSchema>;

/** One-off Flight Plan item (Auto-Relocate). */
export const FlightItemSchema = z.strictObject({
  id: FlightLineIdSchema,
  costLm: LmAmountSchema,
  rangeM: PositiveNumberSchema,
  railLmPerM: NonNegativeNumberSchema,
  gateReviewId: ReviewIdSchema.optional(),
  /** Feature enabled by owning the item (`auto_relocate`). */
  featureId: FeatureIdSchema.optional(),
});
export type FlightItemDef = z.infer<typeof FlightItemSchema>;

export const FlightPlanSchema = z.strictObject({
  schemaVersion: GameDataSchemaVersionSchema,
  lines: uniqueIdArray(FlightLineSchema).min(1),
  items: uniqueIdArray(FlightItemSchema),
});
export type FlightPlanTable = z.infer<typeof FlightPlanSchema>;

// ---- meta.json ----------------------------------------------------------------------------------------------------

/** Recommended source keys of `meta.tenure.sources` / `meta.commendations.sources` (records stay open for tuning). */
export const TENURE_SOURCE_KEYS = [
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
] as const;

const SourceRecordSchema = z.record(TokenSchema, NonNegativeNumberSchema);

export const CertificationIdSchema = prefixedId("cert");
export const BenefitIdSchema = prefixedId("benefit");
export const LockerItemIdSchema = prefixedId("locker");

export const CertificationSchema = z.strictObject({
  id: CertificationIdSchema,
  costComm: CountSchema,
  /** Role the cert belongs to (Brushwork, Railhand, Driver, Assembly, Aviary, Finisher, Dispatch); display only. */
  roleToken: TokenSchema.optional(),
  effects: z.array(EffectSchema),
});
export type CertificationDef = z.infer<typeof CertificationSchema>;

export const BenefitSchema = z.strictObject({
  id: BenefitIdSchema,
  costComm: CountSchema,
  effects: z.array(EffectSchema),
});
export type BenefitDef = z.infer<typeof BenefitSchema>;

export const LockerItemSchema = z.strictObject({
  id: LockerItemIdSchema,
  costComm: CountSchema,
  /** Free at this Tenure level (cosmetic rewards). */
  tenureFree: PositiveCountSchema.optional(),
  /** Earnable only (Tenure level / Commendation set / achievement), never bought: hides it from the Locker shop price list. */
  earnedOnly: z.boolean().optional(),
  /** M2-W11 (additive): owned by every new profile (Locker defaults; `costComm` 0). */
  defaultOwned: z.boolean().optional(),
  /** M2-W11 (additive): granted free when this achievement unlocks (`achievements.json`). */
  unlockAchievementId: prefixedId("achievement").optional(),
});
export type LockerItemDef = z.infer<typeof LockerItemSchema>;

export const MetaSchema = z.strictObject({
  schemaVersion: GameDataSchemaVersionSchema,
  tenure: z.strictObject({
    xpBase: PositiveNumberSchema,
    xpPerLevel: NonNegativeNumberSchema,
    maxLevel: PositiveCountSchema,
    sources: SourceRecordSchema,
  }),
  commendations: z.strictObject({ sources: SourceRecordSchema }),
  certifications: uniqueIdArray(CertificationSchema),
  benefits: uniqueIdArray(BenefitSchema),
  /** Tenure level at which certification slot 1, 2, 3, ... opens (spec: [1, 20, 40]). */
  slotsAtTenure: z.array(PositiveCountSchema).min(1),
  locker: uniqueIdArray(LockerItemSchema),
  monument: z.strictObject({
    tiers: PositiveCountSchema,
    incomeMinutesPerTier: PositiveNumberSchema,
    headcountFactor: NonNegativeNumberSchema,
  }),
});
export type MetaTable = z.infer<typeof MetaSchema>;

// ---- shift-docket.json --------------------------------------------------------------------------------------------

export const DOCKET_GOAL_TYPES = [
  ...BRIEF_TASK_TYPES,
  "findStrayCargo",
  "resiteRoosts",
  "visitOutpost",
  "stampPlotsNear",
] as const;
export type DocketGoalType = (typeof DOCKET_GOAL_TYPES)[number];
export const DocketGoalTypeSchema = z.enum(DOCKET_GOAL_TYPES);

export const DocketTemplateSchema = z.strictObject({
  id: prefixedId("docket"),
  type: DocketGoalTypeSchema,
  /** Shine fraction window in which the template can be drawn. */
  stageMinShine: FracSchema,
  stageMaxShine: FracSchema,
  /** Target = round(base + factor * stage scale); `factor` 0 = fixed. */
  amount: z.strictObject({ base: PositiveNumberSchema, factor: NonNegativeNumberSchema }),
  materialId: GameDataIdSchema.optional(),
  /** Escalating steps for this goal (overrides the table `tierSteps`); 1 = a single step. */
  tiers: PositiveCountSchema.max(8).optional(),
});
export type DocketTemplateDef = z.infer<typeof DocketTemplateSchema>;

export const StageBaseIncomeSchema = z.strictObject({
  fromShineFrac: FracSchema,
  lmPerH: NonNegativeNumberSchema,
});

export const ShiftDocketSchema = z
  .strictObject({
    schemaVersion: GameDataSchemaVersionSchema,
    issueEveryActiveS: PositiveNumberSchema,
    maxPerDay: PositiveCountSchema,
    /** Token naming the gate (the Probation Checklist: `probation`). */
    startAfter: TokenSchema,
    goalsPerDocket: PositiveCountSchema.optional(),
    goalRewardIncomeMinutes: NonNegativeNumberSchema,
    fullDocketBonusIncomeMinutes: NonNegativeNumberSchema,
    /**
     * M4-19 escalating goals: steps per goal (default 1 = no escalation). Step t (0-based) targets
     * round(stage target x tierTargetScale^t) and pays goalRewardIncomeMinutes x tierRewardScale^t.
     */
    tierSteps: PositiveCountSchema.max(8).optional(),
    tierTargetScale: z.number().min(1).max(16).optional(),
    tierRewardScale: NonNegativeNumberSchema.optional(),
    /** Skip the previous Docket's templates when the pool has enough others (rotation). Default true. */
    rotateTemplates: z.boolean().optional(),
    stageBaseIncome: z.array(StageBaseIncomeSchema).min(1),
    templates: uniqueIdArray(DocketTemplateSchema).min(1),
  })
  .superRefine((table, ctx) => {
    table.stageBaseIncome.forEach((row, i) => {
      const prev = table.stageBaseIncome[i - 1];
      if (prev !== undefined && row.fromShineFrac <= prev.fromShineFrac) {
        ctx.addIssue({
          code: "custom",
          message: "fromShineFrac must be strictly increasing",
          path: ["stageBaseIncome", i, "fromShineFrac"],
        });
      }
    });
    table.templates.forEach((tpl, i) => {
      if (tpl.stageMaxShine < tpl.stageMinShine) {
        ctx.addIssue({
          code: "custom",
          message: "stageMaxShine is below stageMinShine",
          path: ["templates", i, "stageMaxShine"],
        });
      }
    });
  });
export type ShiftDocketTable = z.infer<typeof ShiftDocketSchema>;

// ---- Bundle extension ---------------------------------------------------------------------------------------------

/** Table file names of the custom progression layer (`packages/game-data/data/<name>.json`). */
export const CUSTOM_PROGRESSION_TABLES = [
  "custom-progression",
  "performance-reviews",
  "flight-plan",
  "meta",
  "shift-docket",
  // M2-W11 (additive): the Contract Fulfilled ending + Showcase Moon table. The ending and Showcase run in reference
  // mode too (GDD section 15); only the Tenure/Commendations payout needs `modules.meta`.
  "ending",
] as const;
export type CustomProgressionTableName = (typeof CUSTOM_PROGRESSION_TABLES)[number];

export const CUSTOM_PROGRESSION_TABLE_SCHEMAS = {
  "custom-progression": CustomProgressionSchema,
  "performance-reviews": PerformanceReviewsSchema,
  "flight-plan": FlightPlanSchema,
  meta: MetaSchema,
  "shift-docket": ShiftDocketSchema,
  ending: EndingSchema,
} as const satisfies Record<CustomProgressionTableName, z.ZodType>;

type Path = (string | number)[];
export interface CustomProgressionRefIssue {
  readonly path: Path;
  readonly message: string;
}

/**
 * Parses the five custom tables together and checks references among them: Flight Plan `gateReviewId`s and Brief
 * references name real Reviews; Locker items named by Reviews exist. References into baseline tables are checked by
 * `customProgressionRefIssues`.
 */
export const CustomProgressionBundleSchema = z
  .strictObject(CUSTOM_PROGRESSION_TABLE_SCHEMAS)
  .superRefine((data, ctx) => {
    const reviews = new Set(data["performance-reviews"].reviews.map((r) => r.id));
    const issue = (path: Path, message: string): void => {
      ctx.addIssue({ code: "custom", message, path });
    };
    data["flight-plan"].lines.forEach((line, n) => {
      line.levels.forEach((level, l) => {
        if (level.gateReviewId !== undefined && !reviews.has(level.gateReviewId)) {
          issue(["flight-plan", "lines", n, "levels", l, "gateReviewId"], `unknown review "${level.gateReviewId}"`);
        }
      });
    });
    data["flight-plan"].items.forEach((item, n) => {
      if (item.gateReviewId !== undefined && !reviews.has(item.gateReviewId)) {
        issue(["flight-plan", "items", n, "gateReviewId"], `unknown review "${item.gateReviewId}"`);
      }
    });
    // Ending: reward Locker item exists and is earn-only; the Showcase feature is one the Fulfilled reward opens.
    const ending = data.ending;
    const lockerItem = data.meta.locker.find((l) => l.id === ending.rewards.lockerItemId);
    if (lockerItem === undefined) {
      issue(["ending", "rewards", "lockerItemId"], `unknown Locker item "${ending.rewards.lockerItemId}"`);
    } else if (lockerItem.earnedOnly !== true) {
      issue(["ending", "rewards", "lockerItemId"], `Locker item "${lockerItem.id}" must be earnedOnly`);
    }
    if (!data["performance-reviews"].fulfilled.featureIds.includes(ending.showcase.featureId)) {
      issue(
        ["ending", "showcase", "featureId"],
        `"${ending.showcase.featureId}" is not in performance-reviews fulfilled.featureIds`,
      );
    }
  });
export type CustomProgressionBundle = z.infer<typeof CustomProgressionBundleSchema>;

/** The slices of the baseline bundle that custom-progression references point into. */
export interface CustomProgressionBaseRefs {
  readonly features: { readonly features: readonly { readonly id: string }[] };
  readonly "vehicle-upgrades"?: { readonly refit?: { readonly levels: readonly { readonly gateReviewId?: string }[] } };
  readonly production?: {
    readonly machines: readonly { readonly grades: readonly { readonly gateReviewId?: string }[] }[];
  };
  readonly collectibles?: { readonly coreSamples?: { readonly spawnAfterReviewId: string } };
  readonly achievements?: { readonly achievements: readonly { readonly id: string }[] };
}

/**
 * References from custom tables into baseline tables and back: flag effects and unlock/feature ids name registered
 * features; Refit, Grade and Core Sample review ids exist. Returns issues instead of throwing so the game-data loader
 * can append them to its single error list.
 */
export function customProgressionRefIssues(
  custom: CustomProgressionBundle,
  base: CustomProgressionBaseRefs,
): CustomProgressionRefIssue[] {
  const out: CustomProgressionRefIssue[] = [];
  const features = new Set(base.features.features.map((f) => f.id));
  const reviews = new Set(custom["performance-reviews"].reviews.map((r) => r.id));
  const checkFeature = (id: string, path: Path): void => {
    if (!features.has(id)) out.push({ path, message: `unknown feature "${id}"` });
  };
  const checkReview = (id: string | undefined, path: Path): void => {
    if (id !== undefined && !reviews.has(id)) out.push({ path, message: `unknown review "${id}"` });
  };
  const checkEffects = (effects: readonly Effect[], path: Path): void => {
    effects.forEach((effect, e) => {
      if (effect.op === "flag") checkFeature(effect.featureId, [...path, e, "featureId"]);
    });
  };

  custom["performance-reviews"].reviews.forEach((review, r) => {
    review.unlockFeatureIds.forEach((id, i) =>
      checkFeature(id, ["performance-reviews", "reviews", r, "unlockFeatureIds", i]),
    );
  });
  custom["performance-reviews"].fulfilled.featureIds.forEach((id, i) =>
    checkFeature(id, ["performance-reviews", "fulfilled", "featureIds", i]),
  );
  custom["flight-plan"].lines.forEach((line, n) =>
    line.levels.forEach((level, l) => checkEffects(level.effects, ["flight-plan", "lines", n, "levels", l, "effects"])),
  );
  custom["flight-plan"].items.forEach((item, n) => {
    if (item.featureId !== undefined) checkFeature(item.featureId, ["flight-plan", "items", n, "featureId"]);
  });
  custom.meta.certifications.forEach((cert, n) => checkEffects(cert.effects, ["meta", "certifications", n, "effects"]));
  custom.meta.benefits.forEach((benefit, n) => checkEffects(benefit.effects, ["meta", "benefits", n, "effects"]));

  base["vehicle-upgrades"]?.refit?.levels.forEach((level, l) =>
    checkReview(level.gateReviewId, ["vehicle-upgrades", "refit", "levels", l, "gateReviewId"]),
  );
  base.production?.machines.forEach((machine, m) =>
    machine.grades.forEach((grade, g) =>
      checkReview(grade.gateReviewId, ["production", "machines", m, "grades", g, "gateReviewId"]),
    ),
  );
  checkReview(base.collectibles?.coreSamples?.spawnAfterReviewId, [
    "collectibles",
    "coreSamples",
    "spawnAfterReviewId",
  ]);
  checkFeature(custom.ending.showcase.featureId, ["ending", "showcase", "featureId"]);
  if (base.achievements !== undefined) {
    const known = new Set(base.achievements.achievements.map((a) => a.id));
    custom.meta.locker.forEach((item, n) => {
      if (item.unlockAchievementId !== undefined && !known.has(item.unlockAchievementId)) {
        out.push({
          path: ["meta", "locker", n, "unlockAchievementId"],
          message: `unknown achievement "${item.unlockAchievementId}"`,
        });
      }
    });
  }
  if (
    base.achievements !== undefined &&
    !base.achievements.achievements.some((a) => a.id === custom.ending.rewards.achievementId)
  ) {
    out.push({
      path: ["ending", "rewards", "achievementId"],
      message: `unknown achievement "${custom.ending.rewards.achievementId}"`,
    });
  }
  return out;
}
