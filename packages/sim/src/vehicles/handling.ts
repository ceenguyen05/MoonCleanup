// Vehicle handling feel (game-feel-and-controls.md section 5.2 table, section 5.2 notes, E section 8).
//
// Economy numbers (price, cruise, boost, cleaning width, payload, upgrade lines) come from `vehicles.json` and
// `vehicle-upgrades.json` through `resolveVehicleTuning`. HANDLING FEEL (spring f / zeta, acceleration times, grip, turn
// caps, probe layout, handle / drum / reach offsets) is the data-driven `VEHICLE_FEEL` table in packages/game-data
// (`src/vehicle-feel.ts`, validated by shared `config/vehicle-feel.schema` v1 at load and deep-frozen), keyed by game-data
// vehicle id. The sim holds no handling numbers of its own; `resolveVehicleTuning` reads the table once at config time.
// All five vehicles are defined (M2-W3); the roles table (`VEHICLE_ROLES`) adds seats, heads and trick rules.

import { VEHICLE_FEEL, VEHICLE_ROLES, type VehicleFeelDef, type VehicleRolesTable } from "@moon-cleanup/game-data";

/** Handling of one vehicle, in metres, seconds and degrees (resolved to sim units by `resolveVehicleTuning`). */
export type VehicleHandlingDef = VehicleFeelDef;

/** Handling feel by `vehicle.<id>`: the game-data `VEHICLE_FEEL` table (same object, frozen). */
export const VEHICLE_HANDLING: Readonly<Record<string, VehicleHandlingDef>> = VEHICLE_FEEL;

/** Ride, seats, head, downforce, lateral cap and trick rules by `vehicle.<id>`: the game-data `VEHICLE_ROLES` table. */
export const VEHICLE_ROLE_TABLE: VehicleRolesTable = VEHICLE_ROLES;

/** Most seats any vehicle has (the Carryall: driver + 7). Sizes the per-vehicle seat arrays. */
export const VEHICLE_MAX_SEATS = 8;
/** Most parallel stroke lanes of a cleaning head (the Behemoth's rollers). */
export const VEHICLE_MAX_LANES = 8;
/** Most cargo units aboard one vehicle (the Carryall flatbed: 40 pucks). */
export const VEHICLE_MAX_CARGO_UNITS = 40;

/** Fixed sub-steps per tick for spring stability (game-feel section 2.1: vehicles use 4). */
export const VEHICLE_SUBSTEPS = 4;
