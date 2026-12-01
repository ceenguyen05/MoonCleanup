// @contract protocol/shift-state-schema v2 (PROTOCOL_VERSION 2; layout = v1.2, field order unchanged at the bump)
// @consumers apps/server/src/net (builds the Colyseus Schema class from this table; test compares field names and
//   types), apps/client/src/net (RemoteRoomHost: Schema to ShiftStateView conversion), tools/bots
//
// The Colyseus Schema layout of `ShiftState` (netcode.md section 4.4): field name, Schema type and nesting, in
// declaration order (Schema field indexes follow declaration order, so the order is part of the wire contract and
// new fields are only ever appended). The decoded plain shape is sim/shift-state (`ShiftState`). No StateView.
// Patches are sent on frame ticks only (automatic patching disabled), server-only writes.
// v1.2 (additive): appends the read-out fields `structures`, `shineCredited`, `cleanupOrders`, `incidentReports`,
// `serviceCallsLeft`, `endingPhase`, `endingElapsedS`, `showcaseOpen`, `beaconPoints` (see the table below).
// v1.1 (M1, additive): appends `nearParcelsCollected` (uint8 bitmask). Appending a Schema field is wire-compatible
// (clients decode by Schema reflection; field indexes of existing fields are unchanged), so PROTOCOL_VERSION stays 1.

import type { ShiftState } from "../sim/shift-state";

/** Colyseus Schema primitive and container types used by ShiftState. */
export type SchemaFieldType =
  | "string"
  | "boolean"
  | "uint8"
  | "uint16"
  | "uint32"
  | "float32"
  | "float64"
  | "map<uint8>"
  | "map<uint16>"
  | "array<Beacon>"
  | "map<uint32>"
  | "map<PlayerInfo>"
  | "map<VehicleInfo>"
  | "map<Structure>"
  | "map<CleanupOrder>"
  | "map<IncidentReport>"
  | "Permissions";

/**
 * Read-out fields appended after the contract fields (Schema-only: not part of the zod `ShiftState`, which stays the
 * plain sim shape). `structures` is the Assembly Gun map; the rest mirror the sim's Shine / Roster / ending read-outs.
 */
export type ShiftStateReadoutFieldName =
  | "structures"
  | "shineCredited"
  | "cleanupOrders"
  | "incidentReports"
  | "serviceCallsLeft"
  | "endingPhase"
  | "endingElapsedS"
  | "showcaseOpen"
  | "beaconPoints";

export interface SchemaFieldSpec {
  readonly name: keyof ShiftState | ShiftStateReadoutFieldName;
  readonly type: SchemaFieldType;
  /** `static` fields never change after room creation. */
  readonly mutability: "static" | "dynamic";
}

/** Top-level fields of the ShiftState Schema, in declaration order. */
export const SHIFT_STATE_SCHEMA_FIELDS = [
  { name: "contractId", type: "string", mutability: "static" },
  { name: "shiftType", type: "string", mutability: "dynamic" },
  { name: "protocolVersion", type: "uint16", mutability: "static" },
  { name: "simTickHz", type: "uint8", mutability: "static" },
  { name: "snapshotHz", type: "uint8", mutability: "static" },
  { name: "walletLumens", type: "float64", mutability: "dynamic" },
  { name: "shinePolished", type: "uint32", mutability: "dynamic" },
  { name: "plotCount", type: "uint32", mutability: "static" },
  { name: "sharedUpgrades", type: "map<uint8>", mutability: "dynamic" },
  { name: "suitGear", type: "map<uint8>", mutability: "dynamic" },
  { name: "visitedOutposts", type: "uint8", mutability: "dynamic" },
  { name: "beacons", type: "array<Beacon>", mutability: "dynamic" },
  { name: "players", type: "map<PlayerInfo>", mutability: "dynamic" },
  { name: "vehicles", type: "map<VehicleInfo>", mutability: "dynamic" },
  { name: "robotCounts", type: "map<uint16>", mutability: "dynamic" },
  { name: "permissions", type: "Permissions", mutability: "dynamic" },
  { name: "fulfilled", type: "boolean", mutability: "dynamic" },
  // v1.1 append: Near Parcel collected bitmask (bit k = parcel k), set on frame ticks.
  { name: "nearParcelsCollected", type: "uint8", mutability: "dynamic" },
  // Read-out appends (additive, after the v1.1 field; the Schema is decoded by reflection so PROTOCOL_VERSION is untouched).
  // Assembly Gun structures keyed by String(structureId).
  { name: "structures", type: "map<Structure>", mutability: "dynamic" },
  // Shine credit: plots polished per contributor, keyed "0".."5" = slot, "6" = flock (absent key = 0).
  { name: "shineCredited", type: "map<uint32>", mutability: "dynamic" },
  // Roster extras from the sim's socialRoster(): open Clean-up Orders (key String(plotId)), Incident Reports
  // (key String(reportId)) and the Service Calls left today.
  { name: "cleanupOrders", type: "map<CleanupOrder>", mutability: "dynamic" },
  { name: "incidentReports", type: "map<IncidentReport>", mutability: "dynamic" },
  { name: "serviceCallsLeft", type: "uint8", mutability: "dynamic" },
  // Ending / Showcase: EndingViewPhase id, seconds into the ending (0.1 s steps; written on a phase change, then about once a second while it plays),
  // Showcase open flag, Beacon Run points.
  { name: "endingPhase", type: "string", mutability: "dynamic" },
  { name: "endingElapsedS", type: "float32", mutability: "dynamic" },
  { name: "showcaseOpen", type: "boolean", mutability: "dynamic" },
  { name: "beaconPoints", type: "uint32", mutability: "dynamic" },
] as const satisfies readonly SchemaFieldSpec[];

/**
 * Keys of the Schema maps. `players` and `vehicles` are keyed by Colyseus `sessionId` and by `String(entityId)`; the
 * decoded ShiftState exposes them as arrays. `sharedUpgrades`, `suitGear` and `robotCounts` are keyed by game-data id.
 */
export const SHIFT_STATE_MAP_KEYS = {
  players: "sessionId",
  vehicles: "entityId",
  sharedUpgrades: "gameDataId",
  suitGear: "gameDataId",
  robotCounts: "gameDataId",
} as const;

/** Expected Schema traffic per client, bytes per second (netcode.md section 4.4). */
export const SHIFT_STATE_BUDGET_BYTES_PER_S = 200;
