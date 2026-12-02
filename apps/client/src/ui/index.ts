// Public surface of the ui module (ui). Other client folders import from "../ui" only.

export { UiModule, UI_HOST_ID, type FlushableUiStore, type UiModuleOptions } from "./module";
export { HUD_TEST_SCENE_ID, parseUiUrlOptions, type GlassMode, type MotionMode, type UiUrlOptions } from "./ui-options";
export { STRINGS, GAME_TITLE } from "./strings";
export {
  QUALITY_PRESETS,
  DYNRES_PREFERENCE_CHOICES,
  NO_INTENTS,
  type DynresPreferenceChoice,
  type PlotCardActivation,
  type QualityPreset,
  type UiIntentPort,
} from "./menus/intents";
export type { UiNavAction } from "./menus/focus-nav";
export {
  connView,
  parseEntryTarget,
  type HandoffOutcome,
  type OnlineAuthPort,
  type OnlineEntryPort,
  type SoloHandoffPort,
} from "./online/online-model";
export { createMemoryControlsPort, type BindingTable, type ControlsPort } from "./menus/controls-model";
export {
  NEAR_PARCEL_REWARD_LM,
  sphereBearingDeg,
  type NearParcelSource,
  type ParcelBearingFn,
  type ParcelDir,
} from "./hud/parcels-store";
export { gateLoadStore, setGateLoad, type GateLoadStore } from "./hud/gate-load-store";
export { railCargoStore, setRailCargo, createRailCargoStore, type RailCargoStore } from "./hud/rail-cargo-store";
export { userScaleFromSetting } from "./tokens/display-metrics";
export { NO_SUIT_INTENTS, type SuitIntentPort } from "./suit/suit-intents";
export { captionStore, pushCaption, createCaptionStore, type CaptionStore } from "./captions";
export { PromotionsBoard } from "./promotions/PromotionsBoard";
export { setRadioPort, type RadioPort, type RadioSnapshot } from "./radio";
export {
  NO_TRAVEL_INTENTS,
  EMPTY_TRAVEL_READOUT,
  type TravelActive,
  type TravelDestination,
  type TravelIntentPort,
  type TravelReadout,
  type TravelSurvey,
} from "./travel";
export {
  NO_BUILD_INTENTS,
  EMPTY_BUILD_READOUT,
  deriveBuildCatalogue,
  type BuildCategory,
  type BuildCategoryId,
  type BuildIntentPort,
  type BuildInvalidReason,
  type BuildReadout,
  type BuildShape,
  type BuildSnapMode,
  type BuildVariant,
  type CataloguePieceRow,
} from "./building";
export {
  NO_MOTOR_POOL_INTENTS,
  EMPTY_MOTOR_POOL_READOUT,
  type MotorPoolIntentPort,
  type MotorPoolLineInput,
  type MotorPoolReadout,
  type MotorPoolRowInput,
} from "./motorpool";
export {
  setShineContributors,
  notifyShineMilestone,
  notifySpotCheckFound,
  notifySpotCheckNone,
  notifySpotCheckCooldown,
  setSpotCheckRange,
  updateSpotCheckDistance,
  clearSpotCheck,
  setSpotCheckArrow,
  notifyRequisitionPing,
  feedRequisitionFunding,
  type ShineContributor,
  type SpotCheckFound,
} from "./shine";
export { createTitleStore, type TitleHandle } from "./title/title-store";
export { GAME_VERSION } from "./title/title-strings";
