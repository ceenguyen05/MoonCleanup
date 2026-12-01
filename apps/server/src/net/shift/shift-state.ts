// Colyseus Schema of `ShiftState` (contract protocol/shift-state-schema v2 = v1.2 layout under PROTOCOL_VERSION 2,
// netcode.md section 4.4). Field ORDER is
// the wire contract (Schema field indexes follow declaration order): it mirrors SHIFT_STATE_SCHEMA_FIELDS and a test
// compares names and types. Encode once for all clients: no StateView, patches only on frame ticks.
//
// Nested record layouts (PlayerInfo, VehicleInfo, Beacon, Permissions) are not in the v1 contract table; they follow
// the zod shapes of shared sim/shift-state in declaration order (proposal recorded in the M1-W4-T02 report).

import { ArraySchema, MapSchema, schema, t } from "@colyseus/schema";

export const BeaconState = schema({ plotId: t.uint32(), active: t.boolean() }, "Beacon");
export type BeaconState = InstanceType<typeof BeaconState>;

export const PlayerInfoState = schema(
  {
    playerId: t.string(),
    displayName: t.string(),
    slot: t.uint8(),
    role: t.string(),
    tenureLevel: t.uint16(),
    equippedCosmetics: t.array("string"),
    connected: t.boolean(),
    afk: t.boolean(),
    hidden: t.boolean(),
    toolsOwned: t.uint8(),
    equippedTool: t.uint8(),
    vehicleIds: t.array("string"),
  },
  "PlayerInfo",
);
export type PlayerInfoState = InstanceType<typeof PlayerInfoState>;

export const VehicleInfoState = schema(
  {
    entityId: t.uint32(),
    type: t.string(),
    ownerPlayerId: t.string(),
    upgrades: t.map("uint8"),
    occupied: t.boolean(),
  },
  "VehicleInfo",
);
export type VehicleInfoState = InstanceType<typeof VehicleInfoState>;

export const PermissionsState = schema(
  { tempCanBuild: t.boolean(), tempCanSpendShared: t.boolean(), tempCanDriveShared: t.boolean() },
  "Permissions",
);
export type PermissionsState = InstanceType<typeof PermissionsState>;

/**
 * One placed Assembly Gun structure (a read-out row, not a contract field: appended to ShiftState AFTER the v1.1 fields so
 * the contract field indexes are unchanged). Positions are float64 (moon-centred metres), directions float32, the settle
 * progress is a u8 (0..255) so a settling piece patches at most 255 times. Keyed by `String(id)`.
 */
export const StructureState = schema(
  {
    id: t.uint32(),
    piece: t.int16(),
    finish: t.uint8(),
    tint: t.uint8(),
    px: t.float64(),
    py: t.float64(),
    pz: t.float64(),
    fx: t.float32(),
    fy: t.float32(),
    fz: t.float32(),
    ux: t.float32(),
    uy: t.float32(),
    uz: t.float32(),
    flags: t.uint8(),
    settle: t.uint8(),
    author: t.int8(),
    paid: t.uint32(),
    height: t.float32(),
  },
  "Structure",
);
export type StructureState = InstanceType<typeof StructureState>;

/** One open Clean-up Order (read-out row, keyed by `String(plotId)`); `serviceProgress` is the 0..1 progress as 0..100. */
export const CleanupOrderState = schema(
  { plotId: t.uint32(), flaggedBySlot: t.uint8(), serviceProgress: t.uint8() },
  "CleanupOrder",
);
export type CleanupOrderState = InstanceType<typeof CleanupOrderState>;

/** One Incident Report (read-out row, keyed by `String(reportId)`). */
export const IncidentReportState = schema(
  { reportId: t.uint32(), authorName: t.string(), structuresReverted: t.uint32() },
  "IncidentReport",
);
export type IncidentReportState = InstanceType<typeof IncidentReportState>;

export const ShiftStateSchemaClass = schema(
  {
    contractId: t.string(),
    shiftType: t.string(),
    protocolVersion: t.uint16(),
    simTickHz: t.uint8(),
    snapshotHz: t.uint8(),
    walletLumens: t.float64(),
    shinePolished: t.uint32(),
    plotCount: t.uint32(),
    sharedUpgrades: t.map("uint8"),
    suitGear: t.map("uint8"),
    visitedOutposts: t.uint8(),
    beacons: t.array(BeaconState),
    players: t.map(PlayerInfoState),
    vehicles: t.map(VehicleInfoState),
    robotCounts: t.map("uint16"),
    permissions: t.ref(PermissionsState),
    fulfilled: t.boolean(),
    nearParcelsCollected: t.uint8(),
    /** Assembly Gun structures (additive read-out, after the contract fields; see StructureState). */
    structures: t.map(StructureState),
    /** Shine credit per contributor (key "0".."5" = slot, "6" = flock); absent = 0. Fed from `sim.shineReadout`. */
    shineCredited: t.map("uint32"),
    /** Roster extras from `sim.socialRoster()`. */
    cleanupOrders: t.map(CleanupOrderState),
    incidentReports: t.map(IncidentReportState),
    serviceCallsLeft: t.uint8(),
    /** Ending / Showcase from `sim.endingRuntime()` / `endingReadout()` (elapsed in seconds, 0.1 s steps). */
    endingPhase: t.string(),
    endingElapsedS: t.float32(),
    showcaseOpen: t.boolean(),
    beaconPoints: t.uint32(),
  },
  "ShiftState",
);
export type ShiftStateSchemaClass = InstanceType<typeof ShiftStateSchemaClass>;

/** Schema type names per top-level field, in declaration order (the contract test compares this table). */
export const SHIFT_STATE_CLASS_FIELDS = [
  ["contractId", "string"],
  ["shiftType", "string"],
  ["protocolVersion", "uint16"],
  ["simTickHz", "uint8"],
  ["snapshotHz", "uint8"],
  ["walletLumens", "float64"],
  ["shinePolished", "uint32"],
  ["plotCount", "uint32"],
  ["sharedUpgrades", "map<uint8>"],
  ["suitGear", "map<uint8>"],
  ["visitedOutposts", "uint8"],
  ["beacons", "array<Beacon>"],
  ["players", "map<PlayerInfo>"],
  ["vehicles", "map<VehicleInfo>"],
  ["robotCounts", "map<uint16>"],
  ["permissions", "Permissions"],
  ["fulfilled", "boolean"],
  ["nearParcelsCollected", "uint8"],
  ["structures", "map<Structure>"],
  ["shineCredited", "map<uint32>"],
  ["cleanupOrders", "map<CleanupOrder>"],
  ["incidentReports", "map<IncidentReport>"],
  ["serviceCallsLeft", "uint8"],
  ["endingPhase", "string"],
  ["endingElapsedS", "float32"],
  ["showcaseOpen", "boolean"],
  ["beaconPoints", "uint32"],
] as const;

/** The sim surface `nearParcelsMask` reads (MoonRoomSim satisfies it). */
export interface NearParcelSource {
  readonly nearParcelCount: number;
  nearParcel(k: number, out: { x: number; y: number; z: number }): boolean;
}

const parcelScratch = { x: 0, y: 0, z: 0 };

/** `ShiftState.nearParcelsCollected`: bit k set when Near Parcel k is collected (at most 8 parcels). No allocation. */
export function nearParcelsMask(sim: NearParcelSource): number {
  const n = Math.min(sim.nearParcelCount, 8);
  let mask = 0;
  for (let k = 0; k < n; k++) if (sim.nearParcel(k, parcelScratch)) mask |= 1 << k;
  return mask;
}

export { ArraySchema, MapSchema };
