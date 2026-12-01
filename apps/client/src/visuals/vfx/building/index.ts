export * from "./building-kits";
export * from "./building-parts";
export {
  BuildingFinishLibrary,
  DEFAULT_FINISH_ID,
  FINISH_SPECS,
  createBuildingUniforms,
  createFinishMaterial,
  finishSpecOf,
  normaliseFinishId,
  type BuildingUniforms,
  type FinishSpec,
} from "./building-finishes";
export {
  createClothMaterial,
  createGlassMaterial,
  createLensMaterial,
  createScreenMaterial,
  screenBounds,
} from "./building-fx";
export {
  BuildingViews,
  GATE_OPEN_RAD,
  WORN_HP,
  type BuildingViewsOptions,
  type CameraPoint,
  type PlacedPieceState,
} from "./building-views";
export { BlueprintGhost, SnapAnchorMarkers, createGhostMaterial, type SnapMarker } from "./blueprint-ghost";
export {
  ASSEMBLY_GUN_MUZZLE_SOCKET,
  ASSEMBLY_GUN_OFFHAND_SOCKET,
  AssemblyGunBeam,
  type BeamTarget,
} from "./assembly-gun-beam";
