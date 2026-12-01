// Sub-barrel of the M2 sim folder `building` (M2-W8-T01: Assembly Gun, structures, snapping, Settle, Revert).
export * from "./tuning";
export * from "./events";
export * from "./readouts";
export { RoomBuilding, BUILDING_SAVE_KEY_PREFIX, BUILDING_SAVE_CHUNK, type BuildingHost } from "./room-building";
export {
  decodeCheckpointStructures,
  encodeCheckpointStructures,
  SIM_CHECKPOINT_STRUCTURES_VERSION,
} from "./checkpoint";
