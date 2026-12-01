// @contract sim/components-v2 v2-draft (M2-W0-T01, additive; no PROTOCOL_VERSION bump yet, owner decision pending)
// @consumers packages/sim (vehicles, robots, logistics, production, power, building), packages/protocol (entity,
//   STRUCTURES_CHUNK and FRAME Events codecs once v2 is active), apps/client/src/{gameplay,visuals,animation,ui},
//   apps/server/src/net (interest), tools/bots
//
// v1.0 entity and world-object component shapes for M2 (scope-tiers.md section 2): the 5 vehicles, robots (Roost,
// Sandpiper, Plover, Albatross, Nest), placed structures, logistics (Glide Rails, pucks on rails, gates), machines
// (Bead Kiln, Tile Sinterer, Puck Former) and power nodes (Sun Sprig, Sun Fan, Heliostat, Night Cell). Types and
// constants only; the sim stores live state in its own typed arrays. Additive to sim/components v1: nothing there is
// renamed. Wire codes listed here (ENTITY_KIND_V2_CODE, MACHINE_STATE_CODE ...) become wire-active only with the
// PROTOCOL_VERSION 2 bump (docs/architecture/contracts-v2-migration.md).

import type { EntityId, PlotId, PowerGridId, RailSegmentId, StructureId } from "../ids";
import type { Grams, Kilowatts, KilowattHours, Radians } from "../units";
import type { ActorSlot } from "./room-sim";
import type { BuildingComponent, Vec3 } from "./components";

// ---- Entity kinds v2 ----------------------------------------------------------------------------------------------

/**
 * Slot-table kinds of v2 (3 bits). 0..2 are unchanged from ENTITY_KIND_CODE; 3 and 4 take the `reserved3` and
 * `reserved4` codes of ENTITY_KINDS. ENTITY_KINDS keeps its v1 names until the bump (add, migrate, remove).
 */
export const ENTITY_KIND_V2_CODE = { avatar: 0, vehicle: 1, robot: 2, cargo: 3, structure: 4 } as const;
export type EntityKindV2 = keyof typeof ENTITY_KIND_V2_CODE;

// ---- Vehicles -----------------------------------------------------------------------------------------------------

/** The 5 vehicles of vehicles.json, in tier order. */
export const VEHICLE_KIND_IDS = [
  "vehicle.trundle",
  "vehicle.skiff",
  "vehicle.carryall",
  "vehicle.bulldust",
  "vehicle.behemoth",
] as const;
export type VehicleKindId = (typeof VEHICLE_KIND_IDS)[number];

/** Vehicle kind table index (entity records carry this in 3 bits once v2 is active). */
export const VEHICLE_KIND_CODE = {
  "vehicle.trundle": 0,
  "vehicle.skiff": 1,
  "vehicle.carryall": 2,
  "vehicle.bulldust": 3,
  "vehicle.behemoth": 4,
} as const satisfies Record<VehicleKindId, number>;
export const VEHICLE_KIND_BITS = 3;

/** Seat role inside a vehicle (Carryall has 8 seats, game-feel section 6.1 contexts). */
export const VEHICLE_SEAT_ROLES = ["driver", "passenger", "operator"] as const;
export type VehicleSeatRole = (typeof VEHICLE_SEAT_ROLES)[number];

/** One occupied seat. */
export interface VehicleSeat {
  readonly seat: number;
  readonly role: VehicleSeatRole;
  readonly slot: ActorSlot;
}

/** Carryall flatbed load (vehicles.json `flatbed`). */
export interface FlatbedLoad {
  readonly pucks: number;
  readonly stacks: number;
  readonly bales: number;
}

/** Bulldust blade / Behemoth intake working state. */
export const VEHICLE_WORK_MODES = ["idle", "sweep", "blade_down", "intake", "unload"] as const;
export type VehicleWorkMode = (typeof VEHICLE_WORK_MODES)[number];

/**
 * v2 extension of VehicleComponent (sim/components): fields the larger vehicles add. A consumer reads
 * `VehicleComponent & VehicleComponentV2Ext` once its producer fills them.
 */
export interface VehicleComponentV2Ext {
  readonly kindCode: number;
  readonly seats: readonly VehicleSeat[];
  /** Cleaning depth level 0 .. depthLevels-1 (vehicles.json `depthLevels`). */
  readonly depthLevel: number;
  readonly workMode: VehicleWorkMode;
  /** Payload in grams (vehicles.json `payloadKg` cap). */
  readonly payloadGrams: Grams;
  /** Puck slots in use (vehicles.json `puckSlots`). */
  readonly pucksLoaded: number;
  /** Carryall only; `null` for vehicles without a flatbed. */
  readonly flatbed: FlatbedLoad | null;
  /** Vehicle upgrade line id to level (vehicle-upgrades.json). */
  readonly upgrades: Readonly<Record<string, number>>;
}

// ---- Robots -------------------------------------------------------------------------------------------------------

/**
 * Robot unit ids. `robot.sandpiper` and `robot.plover` are robots.json `units[]`; `robot.albatross` names the global
 * unit of the robots.json `albatross` block (it has no `id` field in data).
 */
export const ROBOT_KIND_IDS = ["robot.sandpiper", "robot.plover", "robot.albatross"] as const;
export type RobotKindId = (typeof ROBOT_KIND_IDS)[number];
export const ROBOT_KIND_CODE = {
  "robot.sandpiper": 0,
  "robot.plover": 1,
  "robot.albatross": 2,
} as const satisfies Record<RobotKindId, number>;

/** Robot home structures. */
export const ROBOT_HOME_KINDS = ["roost", "nest"] as const;
export type RobotHomeKind = (typeof ROBOT_HOME_KINDS)[number];

/** A Roost (local robot home; robots.json `roost`). Also a structure (`piece.roost`). */
export interface RoostComponent {
  readonly structureId: StructureId;
  readonly plotId: PlotId;
  /** Unit housed (Sandpiper, upgraded in place to Plover). */
  readonly unitKindId: RobotKindId;
  readonly robotId: EntityId | null;
  /** Stored dust, grams (robots.json `units[].storeKg`). */
  readonly storeGrams: Grams;
  /** Plot rings around the Roost it cleans. */
  readonly rings: number;
  /** Seconds left of a resite downtime; 0 when working. */
  readonly resiteRemainingS: number;
  /** Roost Uplink: sells stored dust automatically (cargo.sold source `roost_uplink`). */
  readonly uplink: boolean;
}

/** A Nest (Albatross Bale drop; robots.json `nest`). Also a structure (`piece.nest`). */
export interface NestComponent {
  readonly structureId: StructureId;
  readonly plotId: PlotId;
  readonly bales: number;
  readonly capacityBales: number;
  /** Albatross units served (robots.json `albatross.nestPerUnits`). */
  readonly servedRobotIds: readonly EntityId[];
}

/** v2 extension of RobotComponent (sim/components). */
export interface RobotComponentV2Ext {
  readonly kindCode: number;
  readonly homeKind: RobotHomeKind;
  /** Bin fill, grams (robots.json `units[].binKg`, Albatross `baleKg`). */
  readonly binGrams: Grams;
  /** Plot the robot is working, `null` while flying or resting. */
  readonly targetPlotId: PlotId | null;
}

/** Technical robot caps shown to the player (caps.json; REFERENCE_TARGET "visible technical caps"). */
export interface RobotCapsView {
  readonly roostsUsed: number;
  readonly roostsCap: number;
  readonly albatrossUsed: number;
  readonly albatrossCap: number;
}

// ---- Structures ---------------------------------------------------------------------------------------------------

/** Structure lifecycle (Assembly Gun: aim ghost, Settle hold, built, reclaiming). */
export const STRUCTURE_STATES = ["settling", "built", "reclaiming"] as const;
export type StructureState = (typeof STRUCTURE_STATES)[number];

/** Functional category of a build piece; decides which component (if any) accompanies the structure record. */
export const STRUCTURE_CATEGORIES = [
  "decor",
  "foundation",
  "service",
  "robot_home",
  "logistics",
  "machine",
  "power",
  "motor_pool",
  "storage",
  "lighting",
] as const;
export type StructureCategory = (typeof STRUCTURE_CATEGORIES)[number];

/** Rotation steps of a placed structure (15 degree steps, 0 .. 23). */
export const STRUCTURE_ROT_STEPS = 24;
/** Finish index bits (3 bits, 0 .. 7). */
export const STRUCTURE_FINISH_BITS = 3;

/** v2 structure record: BuildingComponent (v1 stub) plus id brand, state and category. */
export interface StructureComponent extends Omit<BuildingComponent, "structureId"> {
  readonly structureId: StructureId;
  readonly state: StructureState;
  readonly category: StructureCategory;
  /** Moon-centred position of the footprint centre (derived from plotId + localCm). */
  readonly position: Vec3;
  /** Yaw about local up, radians (rotStep * 15 degrees). */
  readonly yaw: Radians;
  /** Connected power grid; `null` when the piece neither produces nor draws power. */
  readonly gridId: PowerGridId | null;
}

// ---- Logistics ----------------------------------------------------------------------------------------------------

/** Glide Rail segment kinds (build-pieces `piece.glide_rail_*`, `piece.rail_*`). */
export const RAIL_SEGMENT_KINDS = ["straight", "short", "ramp", "lift", "fork", "join", "stop", "curve"] as const;
export type RailSegmentKind = (typeof RAIL_SEGMENT_KINDS)[number];

/** Rail item kinds (2 bits in FRAME Events `kind`). */
export const RAIL_ITEM_KINDS = ["puck", "stack", "bale"] as const;
export type RailItemKind = (typeof RAIL_ITEM_KINDS)[number];
export const RAIL_ITEM_KIND_CODE = { puck: 0, stack: 1, bale: 2 } as const satisfies Record<RailItemKind, number>;
/** Material a rail item carries when none is stated (dust pucks, stacks and bales; economy.json `material.regolith_dust`). */
export const RAIL_DEFAULT_MATERIAL_ID = "material.regolith_dust";

/** One Glide Rail segment (a structure with a rail role). */
export interface RailSegmentComponent {
  readonly segmentId: RailSegmentId;
  readonly structureId: StructureId;
  readonly kind: RailSegmentKind;
  /** Downstream segments (1 normally, 2 for a fork, 0 for a stop or a gate input). */
  readonly next: readonly RailSegmentId[];
  /** Structure the rail feeds into (Receiving Gate, Field Gate, machine), `null` otherwise. */
  readonly feedsStructureId: StructureId | null;
  /** Fork output selector, 0 or 1; ignored for other kinds. */
  readonly forkOutput: number;
  readonly lengthM: number;
}

/**
 * An item riding a rail. Not streamed per item: clients simulate rail motion from spawn events (netcode.md section
 * 4.2 Events: `railSegmentId`, `spawnTick` offset, `kind`).
 */
export interface RailItemComponent {
  readonly segmentId: RailSegmentId;
  readonly kind: RailItemKind;
  readonly spawnTick: number;
  readonly grams: Grams;
  /** Material carried (economy.json `material.*`); absent = `RAIL_DEFAULT_MATERIAL_ID`. Machine output rides as beads / tiles. */
  readonly materialId?: string;
}

/** Gate kinds that accept rail input and sell (logistics.json `gate`, `fieldGate`). */
export const GATE_KINDS = ["receiving_gate", "field_gate"] as const;
export type GateKind = (typeof GATE_KINDS)[number];

/** A Receiving Gate (outpost) or a Field Gate (built). */
export interface GateComponent {
  readonly kind: GateKind;
  /** Field Gate structure id; `null` for an outpost Receiving Gate. */
  readonly structureId: StructureId | null;
  readonly plotId: PlotId;
  readonly railInputs: number;
  /** Mass accumulated toward the next Railshot, grams (logistics.json `railshotEveryKg`). */
  readonly railshotGrams: Grams;
}

// ---- Machines -----------------------------------------------------------------------------------------------------

/** Machine piece ids (production.json `machines[]` plus the Puck Former of logistics). */
export const MACHINE_PIECE_IDS = [
  "piece.bead_kiln",
  "piece.tile_sinterer",
  "piece.puck_former",
  "piece.remote_assay",
] as const;
export type MachinePieceId = (typeof MACHINE_PIECE_IDS)[number];

/** Machine state (3 bits in FRAME Events "machine state change"). Index = wire code. */
export const MACHINE_STATES = ["idle", "running", "starved", "output_full", "no_power", "low_power", "off"] as const;
export type MachineState = (typeof MACHINE_STATES)[number];
export const MACHINE_STATE_BITS = 3;

/** A production machine. */
export interface MachineComponent {
  readonly structureId: StructureId;
  readonly pieceId: MachinePieceId;
  readonly state: MachineState;
  /** Grade index (production.json `grades[]`, 0 in the baseline). */
  readonly grade: number;
  /** Input buffer per material id, grams. */
  readonly inputGrams: Readonly<Record<string, Grams>>;
  /** Output buffer per material id, grams. */
  readonly outputGrams: Readonly<Record<string, Grams>>;
  /** Progress of the current batch, 0 .. 1. */
  readonly progress01: number;
  /** Power received / power required, 0 .. 1 (production.json `minPowerFrac` gates running). */
  readonly powerFrac01: number;
  /** Player switch. */
  readonly enabled: boolean;
}

// ---- Power --------------------------------------------------------------------------------------------------------

/** Power piece ids (power.json `pieces[]`). */
export const POWER_PIECE_IDS = [
  "piece.sun_sprig",
  "piece.sun_fan",
  "piece.heliostat",
  "piece.night_cell",
  "piece.power_pole",
] as const;
export type PowerPieceId = (typeof POWER_PIECE_IDS)[number];

/** Role of a node in a grid. */
export const POWER_NODE_ROLES = ["source", "storage", "consumer", "relay"] as const;
export type PowerNodeRole = (typeof POWER_NODE_ROLES)[number];

/** One power node (a structure that produces, stores, relays or draws power). */
export interface PowerNodeComponent {
  readonly structureId: StructureId;
  readonly pieceId: string;
  readonly role: PowerNodeRole;
  readonly gridId: PowerGridId;
  /** Current output (sources) or draw (consumers), kW. */
  readonly kw: Kilowatts;
  /** Stored energy (storage), kWh; 0 otherwise. */
  readonly storedKwh: KilowattHours;
  /** Connection radius, metres (power.json `radiusM`). */
  readonly radiusM: number;
}

/** Summary of one connected grid. */
export interface PowerGridSummary {
  readonly gridId: PowerGridId;
  readonly productionKw: Kilowatts;
  readonly demandKw: Kilowatts;
  readonly storedKwh: KilowattHours;
  readonly storageCapKwh: KilowattHours;
  /** min(1, supply / demand); machines below `minPowerFrac` stop. */
  readonly satisfaction01: number;
}
