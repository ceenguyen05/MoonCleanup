// Worksite scatter rules moved to packages/game-data (worksite-scatter.ts) on 2026-11-20 so the sim's static obstacles and
// these visuals share one source. Re-exported here so the visuals keep their import path.
export {
  DEFAULT_OUTPOST_DRESSING,
  OUTPOST_DRESSING,
  SCATTER_RULES,
  SURVEY_LANDMARK_RULES,
  WORKSITE_LANDMARKS,
  WORKSITE_ROUTES,
  type OutpostDressingDef,
  type RockFamily,
  type ScatterRules,
  type WorksiteLandmarkDef,
  type WorksiteLandmarkKind,
  type WorksiteRouteDef,
} from "@moon-cleanup/game-data";
