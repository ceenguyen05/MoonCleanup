// @moon-cleanup/game-data public barrel: validated, frozen balance/content tables (progression-and-economy.md §21).
// The sim, server, client and balance-sim read tables only through `loadGameData()`.
//
// Effect semantics (all tables): a level's `effects` are the full effect of owning that level; they replace the lower
// level's effects of the same node/line (Broad Strokes III = toolWidthBonus +0.25, not +0.08+0.16+0.25). Across nodes,
// `add` stats sum (toolWidthBonus, moveSpeedBonus, payoutBonus: base x (1 + sum)) and `mul` stats multiply.
// Stat ids scoped to a record append its id: `cellLevel.tool.desk_duster`.
export {
  loadCustomProgression,
  loadGameData,
  parseCustomProgression,
  parseGameData,
  type CustomProgressionData,
  type GameData,
} from "./load";
export { RAW_CUSTOM_PROGRESSION, RAW_GAME_DATA } from "./raw";
export { CUSTOM_DISPLAY_NAMES, DISPLAY_NAMES, LABEL_ONLY_IDS, displayName } from "./content/labels";
export {
  ACHIEVEMENT_TEXT,
  DOT_LINE_DEFS,
  DOT_LINES,
  HANDBOOK_CHAPTERS,
  INDUCTION_COPY,
  INDUCTION_STEP_TEXT,
  PROBATION_STEP_TEXT,
  WAKING_DOT_LINES,
  copyIssues,
  dotLine,
  type AchievementTextDef,
  type DotChannel,
  type DotLineDef,
  type DotLinePriority,
  type HandbookChapterDef,
  type HandbookChapterId,
  type StepTextDef,
} from "./content/copy";
export { BOREAL_SUN_PATH, dayPhase, isDaylight, sunElevationDeg, type DayCycle, type SunPathParams } from "./sun-path";
export { VEHICLE_FEEL, parseVehicleFeel, type VehicleFeelDef } from "./vehicle-feel";
export {
  RAIL_PIECES,
  RAIL_PIECE_KINDS,
  railPiecesIssues,
  type LogisticsTechDef,
  type RailPieceDef,
  type RailPieceKind,
  type RailPiecesTable,
} from "./rail-pieces";
export {
  PRODUCTION_TECH,
  productionTechIssues,
  type PowerRelayDef,
  type ProductionMachineTechDef,
  type ProductionTechDef,
  type ProductionTechTable,
  type RemoteAssayDef,
} from "./production-tech";
export { BUILDING_TECH, buildingTechIssues, type BuildingTechTable } from "./building-tech";
export {
  EQUIPMENT_TREES,
  FITTING_FITTED,
  FITTING_PREFIX,
  TREE_NODE_PREFIX,
  equipmentTreeIssues,
  treeOwnerShort,
  type EquipmentFittingDef,
  type EquipmentTreeEffect,
  type EquipmentTreeNodeDef,
  type EquipmentTreeOwnerDef,
  type EquipmentTreeStat,
  type EquipmentTreeTemplate,
  type EquipmentTreesTable,
  type ToolTreeStat,
  type VehicleTreeStat,
} from "./equipment-trees";
export {
  BREAK_ROOM_RULES,
  breakRoomRulesIssues,
  type BreakRoomRulesTable,
  type NoticeBoardRulesDef,
  type PuckTossRulesDef,
} from "./break-room";
export {
  SOCIAL_RULES,
  socialRulesIssues,
  type BanRulesDef,
  type IncidentRulesDef,
  type LoanerRulesDef,
  type PingRulesDef,
  type QuickChatRulesDef,
  type ReportRulesDef,
  type SocialRulesTable,
  type TempBuildRulesDef,
  type VoteKickRulesDef,
} from "./social";
export {
  VEHICLE_ROLES,
  vehicleRoleIssues,
  type VehicleHead,
  type VehicleRide,
  type VehicleRoleDef,
  type VehicleRolesTable,
  type VehicleTrickRulesDef,
} from "./vehicle-roles";
export {
  STRAY_CARGO_BANDS,
  WORLD_CONTENT,
  arcDistanceM,
  latLonToUnit,
  outpostFrame,
  outpostLocalToUnit,
  worldContentIssues,
  type BreakRoomDef,
  type OutpostDef,
  type OutpostId,
  type OutpostServiceDef,
  type OutpostServiceKind,
  type StrayCargoPlacementDef,
  type StrayCargoPlacementSize,
  type SurveyFeatureKind,
  type SurveyMemoDef,
  type SurveySiteDef,
  type TravelRulesDef,
  type Vec3Like,
  type WorldContent,
} from "./world-content";
export {
  DEFAULT_OUTPOST_DRESSING,
  OUTPOST_DRESSING,
  SCATTER_RULES,
  SURVEY_LANDMARK_RULES,
  WORKSITE_COLLISION,
  WORKSITE_LANDMARKS,
  WORKSITE_ROUTES,
  type OutpostDressingDef,
  type RockFamily,
  type ScatterRules,
  type WorksiteCollisionRules,
  type WorksiteLandmarkDef,
  type WorksiteLandmarkKind,
  type WorksiteRouteDef,
} from "./worksite-scatter";
export {
  BASE_HALL,
  baseHallColliders,
  baseHallWalls,
  insideBaseHall,
  type BaseCounterDef,
  type BaseCounterKind,
  type BaseHallDef,
  type BaseWallSegment,
} from "./base-hall";
export {
  VEHICLE_YARD,
  vehicleYardColliders,
  vehicleYardForward,
  vehicleYardPoint,
  vehicleYardWalls,
  type VehicleYardDef,
  type YardPoint,
} from "./vehicle-yard";
