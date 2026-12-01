// Footprints and wheel tracks ring (M1-W5-T05): visual-only marks on the flat dust worksite.
export {
  DustMarks,
  MARKS_MAX_VEHICLES,
  MARKS_MAX_WALKERS,
  dustMarksOptions,
  type DustMarksFeed,
  type DustMarksOptions,
  type MarkVehicleSample,
  type MarkWalkerSample,
} from "./dust-marks";
export {
  DustMarksRing,
  MARKS_FETCHES,
  MARKS_MAX_INSTANCES,
  MARK_CLEAN_DEPTH_M,
  MARK_CLEAN_LIFETIME_S,
  MARK_GRIME_DEPTH_M,
  type DustMarksRingOptions,
} from "./marks-ring";
export {
  DustTrailRing,
  TRAIL_ENABLED,
  TRAIL_FETCHES,
  TRAIL_MEMORY_BYTES,
  TRAIL_QUEUE_CAPACITY,
  TRAIL_BAKE_DELAY_S,
} from "./trail-ring";
