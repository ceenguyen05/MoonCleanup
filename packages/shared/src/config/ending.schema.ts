// @contract config/ending.schema v1 (M2-W11 contracts half, additive; no PROTOCOL_VERSION / SAVE_FORMAT_VERSION bump)
// @consumers packages/game-data (data/ending.json, a sixth table of the custom progression bundle), packages/sim
//   (meta/: ending timeline, rewards, Showcase Moon, Beacon Run), apps/client (ui Contract Fulfilled card, visuals ending
//   sequence), apps/server (profile payout), tools/balance-sim (meta rows)
//
// `ending.json`: the Contract Fulfilled ending sequence (GDD section 15: about 60 s, skippable after first view), its
// reward references, the Showcase Moon free-roam rules (incl. Beacon Run time trials) and the Renewal carry-over list.
// The Tenure bonus and Commendations of Fulfilment stay in `performance-reviews.json` `fulfilled` (single source of
// truth); this table only REFERENCES the Locker item and achievement it adds. Every number is a placeholder (P) for the
// end-of-build balance pass; docs give no numbers for the phase split, salute count or Beacon Run medals.

import { z } from "zod";
import {
  CountSchema,
  FeatureIdSchema,
  GameDataSchemaVersionSchema,
  NonNegativeNumberSchema,
  PositiveCountSchema,
  PositiveNumberSchema,
  prefixedId,
} from "./common.schema";

/** Timeline phases of the ending, in playback order. `card` (Contract Fulfilled card) follows and has no duration. */
export const ENDING_PHASE_IDS = ["pullback", "salute", "letter", "credits"] as const;
export type EndingPhaseId = (typeof ENDING_PHASE_IDS)[number];
export const EndingPhaseIdSchema = z.enum(ENDING_PHASE_IDS);

/** Stats the DOT performance letter may list (the sim fills `EndingStats` of sim/meta-ending with these keys). */
export const ENDING_STAT_KEYS = [
  "plotsPolished",
  "kgCleaned",
  "activeHours",
  "railshots",
  "membersCredited",
  "shinePolished",
] as const;
export type EndingStatKey = (typeof ENDING_STAT_KEYS)[number];
export const EndingStatKeySchema = z.enum(ENDING_STAT_KEYS);

/** What a Renewal (new Contract carrying the profile) keeps; the last three need the custom progression layer. */
export const RENEWAL_CARRY_KEYS = ["achievements", "locker", "tenure", "certifications", "benefits"] as const;
export type RenewalCarryKey = (typeof RENEWAL_CARRY_KEYS)[number];
export const RenewalCarryKeySchema = z.enum(RENEWAL_CARRY_KEYS);

export const EndingPhaseDefSchema = z.strictObject({
  id: EndingPhaseIdSchema,
  startS: NonNegativeNumberSchema,
  durationS: PositiveNumberSchema,
});
export type EndingPhaseDef = z.infer<typeof EndingPhaseDefSchema>;

export const BeaconRunSchema = z.strictObject({
  /** Shortest and longest leg (straight line between the two Flare Beacons) a run may use. */
  minLegM: PositiveNumberSchema,
  maxLegM: PositiveNumberSchema,
  /** Par speed: parTimeS = legM / parSpeedMps; medals are multiples of par (lower is better). */
  parSpeedMps: PositiveNumberSchema,
  medalParMult: z.strictObject({
    gold: PositiveNumberSchema,
    silver: PositiveNumberSchema,
    bronze: PositiveNumberSchema,
  }),
  /** Cosmetic points (never Lumens) per finish tier. */
  points: z.strictObject({ gold: CountSchema, silver: CountSchema, bronze: CountSchema, finish: CountSchema }),
  /** Vehicle tricks: cosmetic points per second of air time, capped per run. */
  trickPointsPerAirS: NonNegativeNumberSchema,
  maxTrickPointsPerRun: CountSchema,
  /** The run is cancelled when the runner is out of a vehicle for this long (0 = never). */
  cancelAfterOnFootS: NonNegativeNumberSchema,
});
export type BeaconRunDef = z.infer<typeof BeaconRunSchema>;

export const EndingSchema = z
  .strictObject({
    schemaVersion: GameDataSchemaVersionSchema,
    sequence: z.strictObject({
      totalS: PositiveNumberSchema,
      /** Skip is allowed only once the profile has seen the ending (`ProfileMeta.endingSeen`). */
      skippableAfterFirstView: z.boolean(),
      /** Hold B / Esc this long to skip. */
      skipHoldS: PositiveNumberSchema,
      /** Back-to-back phases; must cover `totalS` exactly. */
      phases: z.array(EndingPhaseDefSchema).min(1).max(8),
      /** Railshot salute: this many sleds fire, one every `saluteIntervalS`, during the `salute` phase. */
      saluteRailshots: PositiveCountSchema,
      saluteIntervalS: PositiveNumberSchema,
      /** DOT letter typing speed (ui-screens-and-flows 3.18: 120 ms per line). */
      letterMsPerLine: PositiveNumberSchema,
      statKeys: z.array(EndingStatKeySchema).min(1).max(ENDING_STAT_KEYS.length),
    }),
    rewards: z.strictObject({
      /** Earn-only Locker item (`meta.json` `locker`) granted to every eligible member. */
      lockerItemId: prefixedId("locker"),
      /** Achievement (`achievements.json`) granted to every eligible member (GDD section 15). */
      achievementId: prefixedId("achievement"),
    }),
    showcase: z.strictObject({
      /** Feature id (`features.json`) that opens the Showcase Moon; must be in `performance-reviews.fulfilled.featureIds`. */
      featureId: FeatureIdSchema,
      /** All building stays on, the shift wallet stops mattering for the Showcase (free roam). */
      freeBuild: z.boolean(),
      photoMode: z.boolean(),
      beaconRun: BeaconRunSchema,
    }),
    /** Profile fields carried into a new Contract (Renewal). */
    renewalCarryOver: z.array(RenewalCarryKeySchema).max(RENEWAL_CARRY_KEYS.length),
    /** Renewal flow (additive, optional): countdown before `renewal.ready`; whether the Contract must be Fulfilled first. */
    renewal: z
      .strictObject({
        countdownS: NonNegativeNumberSchema,
        requireFulfilled: z.boolean(),
      })
      .optional(),
  })
  .superRefine((table, ctx) => {
    const { phases, totalS } = table.sequence;
    let cursor = 0;
    phases.forEach((phase, i) => {
      if (Math.abs(phase.startS - cursor) > 1e-6) {
        ctx.addIssue({
          code: "custom",
          message: `phase "${phase.id}" must start at ${cursor} s (phases are back to back)`,
          path: ["sequence", "phases", i, "startS"],
        });
      }
      cursor = phase.startS + phase.durationS;
    });
    if (Math.abs(cursor - totalS) > 1e-6) {
      ctx.addIssue({
        code: "custom",
        message: `phases end at ${cursor} s, totalS is ${totalS}`,
        path: ["sequence", "totalS"],
      });
    }
    const run = table.showcase.beaconRun;
    if (run.maxLegM < run.minLegM) {
      ctx.addIssue({ code: "custom", message: "maxLegM is below minLegM", path: ["showcase", "beaconRun", "maxLegM"] });
    }
    const m = run.medalParMult;
    if (!(m.gold <= m.silver && m.silver <= m.bronze)) {
      ctx.addIssue({
        code: "custom",
        message: "medalParMult must satisfy gold <= silver <= bronze",
        path: ["showcase", "beaconRun", "medalParMult"],
      });
    }
  });
export type EndingTable = z.infer<typeof EndingSchema>;
