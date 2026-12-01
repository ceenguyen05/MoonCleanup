// Public surface of ui/shine (W9 UI). Feeds for the app/integrator are the `set*`, `notify*`, `feed*` and `update*` functions;
// the rest is internal to the ui module.

export { ShineHud } from "./ShineHud";
export { ShineMilestones } from "./ShineMilestones";
export { ShineCompassMarks } from "./CompassMarks";
export { UpgradeTimeEffects } from "./UpgradeTimeEffects";
export { setShineContributors, notifyShineMilestone, shineExtraStore, createShineExtraStore } from "./shine-store";
export {
  notifySpotCheckFound,
  notifySpotCheckNone,
  notifySpotCheckCooldown,
  setSpotCheckRange,
  updateSpotCheckDistance,
  clearSpotCheck,
  setSpotCheckArrow,
  spotCheckStore,
  createSpotCheckStore,
  type SpotCheckFound,
} from "./spot-check-store";
export { notifyRequisitionPing, feedRequisitionFunding, pingStore, createPingStore } from "./ping-store";
export { type ShineContributor } from "./shine-model";
export { deriveTimeEffectRows, timeMultAtLevel, type TimeEffectRow } from "./vehicle-upgrade-effects";
