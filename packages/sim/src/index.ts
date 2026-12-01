// Public barrel of @moon-cleanup/sim: the deterministic RoomSim (shared/sim/room-sim v1) and its parts.
// Environment-agnostic (no DOM, Node, three.js or Colyseus): runs in the Solo Web Worker and on the server.
export * from "./config/sim-config";
export * from "./math/trig";
export * from "./math/quantize";
export * from "./dust/ledger-port";
export * from "./dust/base-plots";
export * from "./dust/room-ledger";
export * from "./clock/sun-clock";
export * from "./movement";
export * from "./obstacles";
export * from "./tools";
export * from "./cargo";
export * from "./economy";
export * from "./vehicles";
export {
  BOREAL_STAND_IN_OUTPOSTS,
  HopReadout,
  LampReadout,
  MoonRoomSim,
  OutpostReadout,
  PlotCardData,
  type MoonRoomSimOptions,
  type SimOutpost,
  type SimWorld,
  type WorldEventMap,
  type WorldEventName,
  type WorldSimEvent,
} from "./room/moon-room-sim";
export * from "./world-travel";
export * from "./exploration";
export { landingApronPlots } from "./room/landing-apron";
export {
  SIM_CHECKPOINT_META_MAX_BYTES,
  SIM_CHECKPOINT_META_VERSION,
  SIM_CHECKPOINT_META_WIDE_MAX_BYTES,
  SIM_CHECKPOINT_META_WIDE_VERSION,
  SIM_CHECKPOINT_PLAYERS_MAX_BYTES,
  SIM_CHECKPOINT_PLAYERS_VERSION,
  simCheckpointPlayerRecordBytes,
  simCheckpointPlayersBytes,
  type SimCheckpoint,
  type SimRestoreRejectCode,
  type SimRestoreResult,
} from "./room/checkpoint";
export * from "./suit";
export * from "./unlocks";
export * from "./robots";
export * from "./logistics";
export * from "./production";
export * from "./power";
export * from "./building";
export * from "./reviews";
export * from "./survey";
export * from "./session";
export * from "./permissions";
export * from "./meta";
export * from "./beacon-run";
export * from "./break-room";
