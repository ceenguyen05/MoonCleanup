// MoonRoomSim: the deterministic RoomSim implementation (shared/sim/room-sim v1). One instance per room; the same
// code runs in the Solo LocalRoom Web Worker (apps/client/src/sim-host) and on the server (ShiftRoom driver in
// apps/server/src/sim). Environment-agnostic: no DOM, Node, three.js or Colyseus.
//
// Per tick the host calls applyInput (per actor, by netcode section 5.1 sequencing), applyIntent (queued control
// requests), then step(dt). step runs actors in ascending slot order: movement, tool head, stroke, Dust Cell
// acceptance, ledger op (WDS section 4.5a order), plot events and the Inspector's Stamp (the ledger's Opened /
// Polished queues are read and emptied after every stroke), events; then the sun clock. Hot path allocates nothing except event
// payloads (at most a few per second per actor); strokes go to a pooled list read through strokeCount / strokeAt.

import type {
  ActorJoinInfo,
  ActorSlot,
  ActorSnapshot,
  BeaconRunActiveView,
  BeaconRunRecord,
  CargoComponent,
  ContractId,
  ControlIntent,
  CustomProgressionResult,
  DayPhase,
  EndingRuntime,
  EndingStats,
  EndingTable,
  LockerItemDef,
  LoanerKit,
  MetaEndingIntent,
  MetaEndingResult,
  MetaEndingState,
  MetaEndingStateInput,
  SocialIntent,
  SocialIntentResult,
  SocialState,
  SocialStateInput,
  EntityId,
  IntentResult,
  PlayerInfo,
  PlotGrid,
  PlotId,
  PurchaseRejectReason,
  RequestId,
  RobotComponent,
  RoomSim,
  RoomSimEvent,
  RoomSimSnapshot,
  SaleSource,
  ShiftState,
  ShiftType,
  ShineMilestonePct,
  SimEventMap,
  SimEventName,
  SimInputCommand,
  StrokeRecord,
  StructureId,
  Tick,
  Unsubscribe,
  VehicleComponent,
  VehicleInfo,
} from "@moon-cleanup/shared";
import {
  AVATAR_FLAG_BIT,
  BEACON_COUNT,
  DAY_PHASES,
  HOLSTER_SLOT_COUNT,
  INPUT_AXIS_MAX,
  INPUT_BUTTON_MASK,
  MAX_PLAYERS_PER_ROOM,
  META_ENDING_INTENT_KINDS,
  MOVE_STATES,
  MVP_SCOPE,
  PlotState,
  PROTOCOL_VERSION,
  SHINE_MILESTONE_PCTS,
  STROKE_NON_PLAYER_ACTOR_SLOT_MIN,
} from "@moon-cleanup/shared";
import { BREAK_ROOM_RULES, FITTING_FITTED, loadCustomProgression, SOCIAL_RULES } from "@moon-cleanup/game-data";
import {
  isBreakRoomIntentKind,
  type BreakRoomIntent,
  type BreakRoomResult,
  type NoticeRow,
  type PuckTossBoardRow,
  type PuckTossRoundView,
} from "@moon-cleanup/shared";
import { BreakRoomController, type BreakRoomHost } from "../break-room";
import {
  EndingController,
  LOCKER_INTENT_KINDS,
  LockerBook,
  type EndingHost,
  type EndingReadout,
  type LockerHost,
  type LockerIntent,
  type MemberLockerProfile,
} from "../meta";
import { BeaconRunController, type BeaconRunHost } from "../beacon-run";
import { BrightsideController, type BrightsideHost, type Vec3 as BrightsideVec3 } from "../reviews";
import {
  CUSTOM_PROGRESSION_SIM_INTENT_KINDS,
  type CustomProgressionRejectReason,
  type CustomProgressionSimIntent,
  type CustomProgressionState,
  type CustomProgressionStateInput,
  type MemberModifiers,
} from "@moon-cleanup/shared";
import {
  RoomSocial,
  roleAllows,
  SOCIAL_HOST_ACTOR,
  SOCIAL_KINDS,
  type SocialHost,
  type SocialRosterReadout,
} from "../permissions";
import type { GameData, WorldContent } from "@moon-cleanup/game-data";
import type { SimConfig, ToolTuning } from "../config/sim-config";
import {
  SteepPlotSet,
  TRAVEL_INTENT_KINDS,
  TravelReadout,
  TravelSystem,
  worldCompassOutposts,
  worldSellPoints,
  type TravelEventMap,
  type TravelHost,
  type TravelIntent,
  type TravelIntentResult,
  type TravelRejectReason,
} from "../world-travel";
import {
  STRAY_CARGO_SIZE_IDS,
  StrayCargoField,
  StrayCargoReadout,
  SurveyField,
  SurveyReadout,
  type ExplorationEventMap,
  type PlotClassTest,
  type StrayCargoHost,
  type SurveyHost,
} from "../exploration";
import { createSimConfig, SUIT_POWER_FULL } from "../config/sim-config";
import {
  ApproxDustLedger,
  plotEventsOf,
  StrokeApplyResult,
  type DustLedgerPlotEvents,
  type DustLedgerPort,
} from "../dust/ledger-port";
import { stampIsCharged, stampPayoutLm, type StampInput } from "../economy/stamp";
import {
  FLAG_GOLDEN_HANDSHAKE_CREDIT,
  PromotionsBoard,
  STAT_PURCHASE_DISCOUNT_FRAC,
  STAT_STAMP_PREMIUM_LEVEL,
} from "../economy/board";
import { discountedPriceLm, PurchaseGuard } from "../economy/purchase";
import { NEAR_PARCEL_SAVE_KEY, NEAR_PARCEL_SIZE, placeNearParcels, seedOfString } from "../economy/parcels";
import {
  ACH_STAT_PLOTS_POLISHED,
  ACH_STAT_SHIFT_PLAYERS,
  ACH_STAT_STROKES,
  AchievementTracker,
} from "../economy/achievements";
import { dayPhaseAt, isDaylightAt, secondsToTerminator, sunElevationAt } from "../clock/sun-clock";
import { Fnv1a32 } from "../math/quantize";
import { atan2Det, radiansToTurn, turnToRadians } from "../math/trig";
import { landingApronPlots } from "./landing-apron";
import {
  AvatarState,
  headingBasis,
  MoveIntent,
  MOVE_GROUNDED,
  MOVE_HOPPING,
  spawnAvatar,
  stepAvatar,
  type SimGround,
} from "../movement/avatar";
import { actorCellCap, MutableStroke, relatchCell, stepToolHead, ToolState, type ToolTickInput } from "../tools/tool";
import {
  bandCell,
  CARGO_CARRIED,
  CARGO_FREE,
  CargoActorResult,
  CargoStore,
  drop,
  dropAllCarried,
  formPuck,
  isLooseUnit,
  pickUp,
  pourBack,
  stepCargo,
  clearLooseOfShell,
  takeLooseUnit,
  throwCarried,
} from "../cargo/pucks";
import {
  ASSAY_POUR_REACH_M,
  borealStandInSellPoints,
  createSellRules,
  DUMP_PLATE_RADIUS_M,
  DUST_MATERIAL_ID,
  pourGramsPerTick,
  saleMicroLm,
  SERVICE_ENTITY_ID_BASE,
  STAT_PAYOUT_BONUS,
  STAT_POUR_TIME_MULT,
  type SellPoint,
  type SellRules,
} from "../economy/selling";
import { EquipmentTrees, ProgressionMods, saleScopeV1 } from "../unlocks";
import {
  MM_EV_ENDED,
  MM_EV_INCOMING,
  MM_ACTIVE,
  MM_EV_STARTED,
  Micrometeor,
  SUIT_ACT_RIDING,
  SUIT_ACT_STILL,
  SUIT_ACT_WALK,
  SUIT_EV_BROWNOUT,
  SUIT_EV_LOW_BASE,
  SUIT_EV_RESTORED,
  SuitController,
  SuitPower,
  SuitPowerReadout,
  SuitReadout,
} from "../suit";
import {
  decodeCheckpointStructures,
  encodeCheckpointStructures,
  SIM_CHECKPOINT_STRUCTURES_VERSION,
} from "../building/checkpoint";
import { decodeCheckpointPucks, encodeCheckpointPucks, SIM_CHECKPOINT_PUCKS_VERSION } from "../cargo/checkpoint";
import { groundSlopeTan } from "../movement/steep";
import { defaultMotorPoolPoint } from "../obstacles/base-shell";
import { ConvoyController, type ConvoyHost } from "../vehicles/convoy";
import {
  MOTOR_POOL_ITEM_ID,
  RoomVehicles,
  MAX_VEHICLES_OUT,
  type MotorPoolKindRow,
  VEHICLE_ENTITY_ID_BASE,
  VehicleReadout,
  type VehicleHost,
  type VehicleItem,
} from "../vehicles/room-vehicles";
import type { VehicleState } from "../vehicles/vehicle";
import { VEHICLE_MAX_LANES } from "../vehicles/handling";
import {
  VEHICLE_INTENT_KINDS,
  type VehicleIntentLocal,
  type VehicleIntentResult,
  type VehicleRejectReason,
  type VehicleSimEvent,
} from "../vehicles/intents";
import {
  ALBATROSS_ITEM_ID,
  NEST_ITEM_ID,
  PLOVER_ITEM_ID,
  ROBOT_INTENT_KINDS,
  ROOST_PIECE_ITEM_ID,
  RobotReadout,
  RoomRobots,
  type NestReadout,
  type RobotCapsReadout,
  type RobotCommandIntentLocal,
  type RobotHost,
  type RobotIntentResult,
  type RobotPlotIntent,
  type RobotRejectReason,
  type RobotSimEvent,
  type RoostReadout,
} from "../robots";
import {
  FIELD_GATE_ITEM_ID,
  FormerReadout,
  GateReadout,
  LOGISTICS_INTENT_KINDS,
  LOGISTICS_STRUCTURE_ID_BASE,
  LogisticsSummaryReadout,
  PUCK_FORMER_ITEM_ID,
  RailItemReadout,
  RailSegmentReadout,
  RailshotReadout,
  RoomLogistics,
  SINK_FIELD_GATE,
  SINK_OUTPOST_GATE,
  SRC_NEST,
  SRC_ROOST,
  type LogisticsHost,
  type LogisticsIntentLocal,
  type LogisticsIntentResult,
  type LogisticsRejectReason,
  type LogisticsSimEvent,
} from "../logistics";
import { NEST_STRUCTURE_OFFSET, ROBOT_DEPTH16, ROBOT_STRUCTURE_ID_BASE } from "../robots/tuning";
import { SRC_STRUCTURE } from "../logistics/room-logistics";
import { RI_PUCK } from "../logistics/tuning";
import {
  PRODUCTION_INTENT_KINDS,
  RoomProduction,
  type ProductionHost,
  type ProductionIntentLocal,
  type ProductionIntentResult,
  type ProductionRejectReason,
  type ProductionSimEvent,
} from "../production";
import {
  BUILDING_INTENT_KINDS,
  BuildingSummaryReadout,
  BuildPreviewReadout,
  RoomBuilding,
  StructureReadout,
  type BuildingHost,
  type BuildingIntentLocal,
  type BuildingIntentResult,
  type BuildingRejectReason,
  type BuildingSimEvent,
} from "../building";
import { cosTurn, sinTurn, TURN_UNITS } from "../math/trig";
import { RequisitionReadout, RequisitionTracker, ShineMeter, ShineReadout } from "../session";
import { SpotCheckReadout, SpotCheckScratch, spotCheckNearest } from "../survey";
import {
  CheckpointFail,
  checkpointLimits,
  CheckpointTally,
  CheckpointWriter,
  copyAvatarState,
  copyToolState,
  decodeCheckpointMeta,
  decodeCheckpointPlayers,
  encodeCheckpointMeta,
  isMetaVersion,
  metaMaxBytes,
  SIM_CHECKPOINT_PLAYERS_MAX_BYTES,
  SIM_CHECKPOINT_PLAYERS_VERSION,
  simCheckpointPlayersBytes,
  checkpointMetaFreeKeys,
  CHECKPOINT_CUSTOM_KEY_PREFIX,
  CHECKPOINT_BEACON_KEY_PREFIX,
  SIM_CHECKPOINT_MAX_GEAR_KEY_BYTES,
  SIM_CHECKPOINT_WIDE_MAX_GEAR_KEY_BYTES,
  validateCheckpointMeta,
  validateCheckpointPlayer,
  writeCheckpointPlayer,
  type CheckpointLimits,
  type SimCheckpoint,
  type SimRestoreResult,
} from "./checkpoint";

/** The world the sim runs on: plot grid and analytic ground (packages/world). */
export interface SimWorld {
  readonly grid: PlotGrid;
  readonly ground: SimGround;
}

export interface MoonRoomSimOptions {
  readonly data: GameData;
  readonly world: SimWorld;
  /**
   * Dust ledger. Hosts pass the real one (`createRoomDustLedger`); default: the ApproxDustLedger stand-in, which has
   * no plot states (no `plot.opened` / `plot.polished`, no Stamp).
   */
  readonly ledger?: DustLedgerPort;
  readonly contractId: ContractId;
  readonly shiftType: ShiftType;
  readonly tickHz?: number;
  readonly snapshotHz?: number;
  /** Unit direction where actors spawn (default: Outpost Boreal, +Y, offset so spawns sit off the pad centre). */
  readonly spawnDirection?: { readonly x: number; readonly y: number; readonly z: number };
  /** Restored wallet (default economy.startWalletLm). */
  readonly walletLm?: number;
  /**
   * Restored Near Parcel mask (bit k = parcel k already collected; default 0). Bits past the parcel count are dropped.
   * A host that restores `walletLm` must restore this too, or a restart re-pays the parcels.
   */
  readonly nearParcelsCollected?: number;
  /** Restored suit-gear / Dust Cell levels (`gear.hop_pack` -> level, `cellLevel.<toolId>` -> level). */
  readonly suitGear?: Readonly<Record<string, number>>;
  /**
   * Restored Promotions Board levels (node id -> owned level, ShiftState.sharedUpgrades). Unknown ids are ignored,
   * levels are clamped to the node's top level.
   */
  readonly sharedUpgrades?: Readonly<Record<string, number>>;
  /**
   * Promotions Board nodes this build sells in play (default: all 23 nodes, `saleScopeV1`). Nodes outside
   * the list keep working when restored but a `purchase` of them is `unknown_item`.
   */
  readonly purchasableNodeIds?: readonly string[];
  /**
   * Highest suit-gear level this build sells per line (default: every level, `saleScopeV1`); lines not listed are
   * not sold. Clamped to the line's level count.
   */
  readonly gearLevelCaps?: Readonly<Record<string, number>>;
  /**
   * Outpost services that buy dust (Assay Counters, Receiving Gates), as unit directions. Default: the stand-in
   * Outpost Boreal layout (`borealStandInSellPoints`) until the outpost layout exists.
   */
  readonly sellPoints?: readonly SellPoint[];
  /**
   * Outposts of the Contract for the compass read-out, index 0 = home (directions need not be unit length). Default:
   * `BOREAL_STAND_IN_OUTPOSTS` until the outpost layout exists. Read-only; never simulated or hashed.
   */
  readonly outposts?: readonly SimOutpost[];
  /** Achievements this build triggers (default `MVP_SCOPE.achievementIds`; stats the sim does not own are ignored). */
  readonly achievementIds?: readonly string[];
  /** Tick to start at (restored checkpoint), default 0. */
  readonly startTick?: number;
  /** Vehicles sold (default `MVP_SCOPE.vehicleIds`: the Trundle). */
  readonly vehicleIds?: readonly string[];
  /**
   * Vehicle upgrade lines sold. Default: every line of `vehicle-upgrades.json` (owner decision 2026-11-17: all 7 lines
   * are in scope, superseding the mvp-scope cut); `[]` sells none.
   */
  readonly vehicleUpgradeLineIds?: readonly string[];
  /** Motor Pools the shift starts with (default 1: the MVP slice has the Motor Pool pre-built). */
  readonly motorPoolsBuilt?: number;
  /** Motor Pool positions as unit directions (default: the Vehicle Yard, else the spawn direction). */
  readonly motorPoolPoints?: readonly { readonly x: number; readonly y: number; readonly z: number }[];
  /**
   * Whole-Moon content (game-data `WORLD_CONTENT`; M2-W1-T02). When set: Relay Pad / Outpost Recall travel between
   * the 4 outposts (fees from economy.json), outpost visits, the 150-piece Stray Cargo field (it replaces the MVP Near
   * Parcels), the 24 Survey Points, and — unless given explicitly — sell points and compass outposts of all 4
   * outposts. Default: none (the M1 slice behaves and hashes exactly as before).
   */
  readonly worldContent?: WorldContent;
  /**
   * Steep plot ids from the terrain bake's plot classification. When set, the Steep rules read the plot under the
   * feet instead of probing the local slope, Steep Stamps by hand are counted and the Plot Card shows `steep`.
   */
  readonly steepPlotIds?: ArrayLike<number>;
  /** Roost technical cap (default caps.json `caps.roost`, 24; never above it). The MVP slice passed 3. */
  readonly roostCap?: number;
  /** Robot ledger chunks per tick (server scheduler budget; default DEFAULT_ROBOT_CHUNKS_PER_TICK). */
  readonly robotChunksPerTick?: number;
  /** M2-W11: ending / Showcase table (default: game-data custom progression `ending`). */
  readonly ending?: EndingTable;
  /** M2-W11: Locker items (default: game-data custom progression `meta.locker`). */
  readonly lockerItems?: readonly LockerItemDef[];
  /**
   * Fulfilment member payout and its eligibility (default: game-data custom progression `performance-reviews`
   * `fulfilled` + `rewardEligibility`).
   */
  readonly fulfilledRewards?: {
    readonly commendations: number;
    readonly tenureBonusXp: number;
    readonly minCreditedPlots: number;
    readonly minActiveS: number;
  };
}

/** Events of world travel and exploration (local until promoted into SimEventMap; see world-travel/events.ts). */
export type WorldEventMap = TravelEventMap & ExplorationEventMap;
export type WorldEventName = keyof WorldEventMap;
export type WorldSimEvent = {
  [K in WorldEventName]: { readonly name: K; readonly payload: WorldEventMap[K] };
}[WorldEventName];

/** META keys of the world save (u8 values): visited outposts, Survey Point bytes, Stray Cargo bytes. */
const WORLD_VISITED_SAVE_KEY = "xo";
const WORLD_SURVEY_SAVE_KEY_PREFIX = "xs";
const WORLD_CARGO_SAVE_KEY_PREFIX = "xc";
/** Per-slot Steep Stamp count (u8, saturating) and suit/Steep bits (1 Steep announced, 2 Ballast on, 4 Visor on). */
const WORLD_STEEP_STAMPS_SAVE_KEY_PREFIX = "xt";
const WORLD_SUIT_BITS_SAVE_KEY_PREFIX = "xz";
/** Stick magnitude (input axis units, per axis) below which a wearer counts as not moving for suit power. */
const SUIT_STICK_DEAD = Math.round(INPUT_AXIS_MAX / 8);

/** Plot Card (C) data of one plot (GDD section 10; ui-screens `plotCard`). Mutable, reused by the caller. */
export class PlotCardData {
  plotId = 0 as PlotId;
  /** PlotState code (Grimy / Opened / Polished / Empty). */
  state: PlotState = PlotState.Grimy;
  /** Remaining dust, 0 .. 100 (integer percent of the plot's starting dust, from the 0..255 L0 fraction). */
  remainingPct = 100;
  /** Dust level of the plot (0 = Empty); `terrainId` is the terrain class with that level, or null. */
  dustLevel = 0;
  terrainId: string | null = null;
  /** Slot that removed the most dust so far; null when the shift (robots) leads or nobody swept. */
  creditedSlot: number | null = null;
  /** Escorted by the flock (v1.0 Flock Formations): always false in MVP. */
  escorted = false;
  /** True when the plot counts toward the Shine Index now (Polished or Empty). */
  countsTowardShine = false;
  /** Shine Index percent one plot is worth (100 / plot count); the plot adds it when it counts toward Shine. */
  shinePctPerPlot = 0;
  /** Steep plot ("Steep · no vehicles" chip); false when the room has no Steep classification. */
  steep = false;
}

/** Hop Pack read-out of one avatar (HUD suit `hop`). Mutable, reused by the caller. */
export class HopReadout {
  /** Bursts left now. */
  bursts = 0;
  /** Bursts of the owned Hop Pack level (0 = no Hop Pack: the HUD hides the gauge). */
  max = 0;
  /** Progress of the grounded refill to full, 0 .. 1 (0 when full or without a Hop Pack). */
  recharge01 = 0;
}

/** Crown Lamp read-out of one avatar (HUD suit `lampLevel` / `lampMode`). Mutable, reused by the caller. */
export class LampReadout {
  /** Owned Crown Lamp level (shift suit gear `gear.crown_lamp`): 0 = none, 1 = Clip Light. */
  level = 0;
  /** The avatar's lamp toggle (Lamp button); it lights only with a lamp owned. */
  switchedOn = false;
  /** True when the lamp is on and owned: the level the night stroke penalty relief uses this tick. */
  lit = false;
}

/** One outpost of the Contract (compass `outposts`). Mutable, reused by the caller. */
export class OutpostReadout {
  /** Outpost id as the compass shows it (`Boreal` in the MVP). */
  id = "";
  /** Unit direction of the outpost pad centre from the Moon centre. */
  x = 0;
  y = 1;
  z = 0;
  /** The shift's home outpost (spawn and services); always visited. */
  home = false;
  /** Visited by the shift (Relay Pad eligibility; ShiftState.visitedOutposts bit). */
  visited = false;
}

/** An outpost the sim knows: compass id and pad-centre unit direction. */
export interface SimOutpost {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Stand-in outpost list until the outpost layout lands (world / visuals): Outpost Boreal on the pole pad (+Y), the
 * same site as `borealStandInSellPoints`. Index 0 is the home outpost.
 */
export const BOREAL_STAND_IN_OUTPOSTS: readonly SimOutpost[] = Object.freeze([
  Object.freeze({ id: "Boreal", x: 0, y: 1, z: 0 }),
]);

/** Per-plot read-out of a ledger that has one (packages/world WorldDustLedger). */
interface DustLedgerPlotQuery {
  readonly state: Uint8Array;
  readonly frac: Uint8Array;
  readonly levelOf: Uint8Array;
}

function plotQueryOf(ledger: DustLedgerPort): DustLedgerPlotQuery | null {
  const l = ledger as Partial<DustLedgerPlotQuery>;
  return l.state instanceof Uint8Array && l.frac instanceof Uint8Array && l.levelOf instanceof Uint8Array
    ? (l as DustLedgerPlotQuery)
    : null;
}

/** Smooth Handoff rail snap: extra reach of the Gate intake for landed pucks, metres. */
const RAIL_SNAP_REACH_M = 2;

/** Tools carried without a Holster Rig (progression section 7: "Without it you carry 1 tool in hand"). */
const HOLSTER_BASE_SLOTS = 1;
/** Suit-gear line and stat that set the holster size. */
const HOLSTER_RIG_ID = "gear.holster_rig";
const STAT_HOLSTER_SLOTS = "holsterSlots";
/** META key prefix of a slot's holster (bitmask of carried tool codes): `hol.0` .. `hol.5`. */
const HOLSTER_SAVE_KEY_PREFIX = "hol.";

/** META key prefix of a slot's announced-achievement mask (`ach.0` .. `ach.5`). */
const ACHIEVEMENT_SAVE_KEY_PREFIX = "ach.";

/** Purchase item id of a Roost (robots.json unit bought with it). */
const ROOST_ITEM_ID = "robot.sandpiper";

/** Board stat of the shift-wide Densifier bonus on every Dust Cell. */
const STAT_CELL_CAPACITY_BONUS = "cellCapacityBonus";

/** Spawn spacing between slots, metres along the frame east axis. */
const SPAWN_SPACING_M = 2;
const MAX_STROKES_PER_TICK = MAX_PLAYERS_PER_ROOM * 2 + MAX_VEHICLES_OUT * VEHICLE_MAX_LANES;
/** `onboardingSent` bit: the slot's `plot.steep_entered` went out. */
const STEEP_SENT_BIT = 4;

class ActorInput {
  seq = 0;
  moveX = 0;
  moveY = 0;
  yaw = 0;
  pitch = 0;
  buttons = 0;
  toolParam = 0;
  prevButtons = 0;
}

class ActorInfo {
  playerId = "" as PlayerInfo["playerId"];
  displayName = "";
  role: ActorJoinInfo["role"] = "staff";
  lampOn = false;
}

export class MoonRoomSim implements RoomSim {
  readonly config: SimConfig;
  readonly world: SimWorld;
  readonly ledger: DustLedgerPort;
  /** The ledger's Opened / Polished queues, or null for a ledger without plot states. */
  private readonly plotEvents: DustLedgerPlotEvents | null;
  /** Reused input of the Stamp payout. */
  private readonly stampInput = { playerCredited: false, chargeFinish: false, premiumLevel: 0, premiumOnFlock: false };
  private tickNo: number;
  private readonly contractId: ContractId;
  private readonly shiftType: ShiftType;
  private walletLm: number;
  /** Auto-Relocate rail extension rate (flight-plan.json item `railLmPerM`; 0 = rail piece price). */
  private autoRelocateRailLmPerM = 0;
  private suitGear: Record<string, number>;
  /** Promotions Board table of this build and the shift's owned level per node (index = node index). */
  private readonly board: PromotionsBoard;
  /** Board stats resolved for the hot loops (effective tool rows, move/jump/hop multipliers, cargo tuning, flags). */
  readonly mods: ProgressionMods;
  /** Equipment Tuning trees and fittings (M4-20); persisted inside `sharedUpgrades`. */
  readonly trees: EquipmentTrees;
  /** Per-wearer suit switches: Ballast Soles, Lowlight Visor, Earth-feel Comfort. */
  readonly suit: SuitController;
  /** Per-wearer suit power (M4-07): transient, never saved or hashed; brownout slows movement (hashed). */
  readonly suitPower: SuitPower;
  /** Micrometeor showers (M4-21); inert without `micrometeor` + `suitPower` data. */
  readonly micrometeor: Micrometeor;
  /** Branch-free brownout speed pick: [1, brownoutSpeedMult] indexed by the slot's brownout byte (x1 is exact). */
  private readonly brownoutPick = new Float64Array(2);
  private readonly brownoutWarnPcts: readonly number[];
  private readonly boardLevels: Uint8Array;
  /** Stamp inputs derived from the board (recomputed whenever the levels change). */
  private stampPremiumLevel = 0;
  private stampPremiumOnFlock = false;
  /** Rebate: discount on tools and Dust Cell lines (board `purchaseDiscountFrac`). */
  private purchaseDiscountFrac = 0;
  /** 1 for the board nodes this build sells (index = node index). */
  private readonly nodeOnSale: Uint8Array;
  /** Prerequisites met per node before the purchase being applied (unlock.granted diff), reused. */
  private readonly nodePrereqScratch: Uint8Array;
  /** Suit-gear lines in data order: ids, list price per level and the highest level sold (0 = not sold). */
  private readonly gearIds: readonly string[];
  private readonly gearCostsLm: readonly (readonly number[])[];
  private readonly gearSellCap: Uint8Array;
  private readonly gearIndexById = new Map<string, number>();
  /** Race window and replay ring; items are board nodes (0 .. nodes - 1) then gear lines. */
  private readonly purchaseGuard: PurchaseGuard;
  /** Selling: rules from game-data, sell points (unit directions, kind 0 = Assay Counter, 1 = Gate). */
  private readonly sellRules: SellRules;
  private readonly sellX: Float64Array;
  private readonly sellY: Float64Array;
  private readonly sellZ: Float64Array;
  private readonly sellKind: Uint8Array;
  /** Plot under each sell point (Railshot origin). */
  private readonly sellPlot: Int32Array;
  /** Index of the first Receiving Gate, or -1 (Railshot launcher and the despawn ledger). */
  private readonly firstGate: number;
  /** Board-derived selling multipliers: 1 + payoutBonus, and Quick Pour / Smooth Handoff pour time. */
  private payoutMult = 1;
  private pourTimeMult = 1;
  /** Per actor: Assay Counter being poured into (-1 none), its pour slot, grams and Lumens of the current pour. */
  private readonly pourAt = new Int8Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private readonly pourSlot = new Int8Array(MAX_PLAYERS_PER_ROOM);
  private readonly pourGrams = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly pourLm = new Float64Array(MAX_PLAYERS_PER_ROOM);
  /** Micro-Lumen remainder per seller (last index: robots / the shift), so split sales stay whole. */
  private readonly saleRemMicro = new Float64Array(MAX_PLAYERS_PER_ROOM + 1);
  /** Grams sold at the outpost since the last Railshot. */
  private railshotGrams = 0;
  /** Roosts, Sandpiper / Plover, Albatross, Nests (packages/sim/src/robots; M2-W4/W5). */
  readonly robots: RoomRobots;
  private readonly robotHost: RobotHost;
  private readonly robotReadoutScratch = new RobotReadout();
  /** Glide Rails, rail cargo, Puck Formers, Field Gates, rail allowance, Railshot sleds (logistics/; M2-W6). */
  readonly logistics: RoomLogistics;
  private readonly logisticsHost: LogisticsHost;
  /** Bead Kiln, Tile Sinterer, Remote Assay, power pieces and grids (production/, power/; M2-W7). */
  readonly production: RoomProduction;
  private readonly productionHost: ProductionHost;
  /** Assembly Gun structures: decks, gantries, handrails, panels (building/; M2-W8). */
  readonly building: RoomBuilding;
  private readonly buildingHost: BuildingHost;
  /** True while an Assembly Gun intent places a logistics / production piece (no duplicate structure.placed). */
  private gunPlacing = false;
  private readonly settleResult = new StrokeApplyResult();
  /** Per actor: Puck Former being poured into (-1 none) and grams of the current pour. */
  private readonly formerPourAt = new Int8Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private readonly formerPourGrams = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly fieldDirScratch = { x: 0, y: 1, z: 0 };
  /** Near Parcels: unit directions (x, y, z triples), Lumens each, collected bitmask (saved in META). */
  private readonly parcelDirs: Float64Array;
  private readonly parcelCount: number;
  private readonly parcelLm: number;
  private parcelsCollected = 0;
  /** Achievement triggers (events only; the profile layer stores unlocks). */
  private readonly achievements: AchievementTracker;
  /** Per actor: cleaning tools carried in the holster (bitmask by tool code, always includes the equipped tool). */
  private readonly holsterMask = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  /** Holster size per Holster Rig level (index 0 = no Rig). */
  private readonly holsterSlotsByLevel: readonly number[];
  /** Loaner Kit cap of Temps: rules and, per actor, Lumens spent in the current window and the window's first tick. */
  private readonly loanerKit: {
    readonly walletFrac: number;
    readonly capLm: number;
    readonly windowTicks: number;
    readonly maxVehiclesOut: number;
  };
  /** Tick of each Temp's last Loaner vehicle summon (SOCIAL_RULES.loaner.vehicleSummonCooldownS); -1 = never. */
  private readonly loanerSummonTick = new Int32Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private readonly loanerSpent = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly loanerWindowStart = new Int32Array(MAX_PLAYERS_PER_ROOM);
  /** Ticks each slot has been present this session (Fulfilment reward eligibility; observational, not saved). */
  private readonly activeTicks = new Uint32Array(MAX_PLAYERS_PER_ROOM);
  /** Fulfilment eligibility thresholds (performance-reviews `rewardEligibility`). */
  private readonly rewardMinPlots: number;
  private readonly rewardMinTicks: number;
  /** Mean plot area, m^2 (ending stats: kg cleaned). */
  private readonly plotAreaM2: number;
  /** Holder-controlled permissions of the `temp` role (hosts set them; not part of the save). */
  private readonly tempPerms = { tempCanBuild: false, tempCanSpendShared: false, tempCanDriveShared: false };
  /** M2-W10 social layer (roster, Loaner Kits, Incident Reports, cleanup orders, Service Calls; hash-neutral). */
  readonly social: RoomSocial;
  private readonly socialHost: SocialHost;
  /** Tool bits a Temp's Loaner Kit added to their owned mask (returned on leave / promotion). */
  private readonly loanerToolMask = new Uint32Array(MAX_PLAYERS_PER_ROOM);
  /** M2-W11 ending timeline, Showcase Moon, Beacon Runs (hash-neutral). */
  readonly ending: EndingController;
  /** M3 Beacon Run time trials (courses from the Flare Beacons, tick-timed; hash-neutral, cosmetic rewards only). */
  readonly beaconRun: BeaconRunController;
  private readonly beaconRunHost: BeaconRunHost;
  /** M3-W3-T04 Break Room: Puck Toss + Notice Board (hash-neutral; `br:` META keys). */
  readonly breakRoom: BreakRoomController;
  private readonly breakRoomHost: BreakRoomHost;
  private readonly endingHost: EndingHost;
  private readonly locker: LockerBook;
  private readonly lockerHost: LockerHost;
  /** M2-CP-T03..T05 Brightside Program (custom progression; hash-neutral, `cp:` META data keys). */
  readonly brightside: BrightsideController;
  private readonly brightsideHost: BrightsideHost;
  /** Carryall Convoy (Review 2 feature; routes live in Brightside save keys). */
  readonly convoy: ConvoyController;
  private readonly convoyHost: ConvoyHost;
  private readonly steepIds: readonly number[];
  private certDefs: readonly {
    readonly id: string;
    readonly effects: readonly { op: string; stat?: string; value?: number }[];
  }[] = [];
  /** True while a Service Call clears its plot: plot events pay no Stamp. */
  private unpaidDrain = false;
  private plotCircumMm = 0;
  private lastRevertRefundLm = 0;
  private readonly serviceStroke = new MutableStroke();
  private readonly serviceResult = new StrokeApplyResult();
  /** Shine milestones: Shine numerator needed (ascending) and the pct each announces; next one not yet reached. */
  private readonly shineThresholds: number[] = [];
  private readonly shinePcts: ShineMilestonePct[] = [];
  private shineNext = 0;
  /** Shine meter contributor split (session/shine-meter; observational, saved in META `sh*`, never hashed). */
  readonly shineMeter = new ShineMeter();
  /** Next Requisition tracker (session/requisition-tracker; observational, never hashed or saved). */
  private readonly requisitions: RequisitionTracker;
  private readonly requisitionQuote = (slot: number, itemId: string): number =>
    this.quotePriceLm(slot as ActorSlot, itemId);
  private readonly requisitionPing = (slot: number, itemId: string, frac: number): void => {
    const pct = Math.round(frac * 100);
    // The shared contract types the step as 25 | 50 | 75 (the default table); other data values are not announced.
    if (pct !== 25 && pct !== 50 && pct !== 75) return;
    this.emit("requisition.progress", { tick: this.tickNo as Tick, itemId, pct, actorSlot: slot });
  };
  /** Spot Check: BFS scratch and the per-slot range (host sets the Finisher Certification range). */
  private readonly spotScratch = new SpotCheckScratch();
  private readonly spotRangeM = new Float64Array(MAX_PLAYERS_PER_ROOM);
  /** Per-member Certification / Benefit multipliers read by the tick (refreshMemberEffects; 1 = none). */
  private readonly mToolRate = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(1);
  /** 1 while `mToolRate[s]` is exactly 1 (integer flag: the per-tick path never loads the double). */
  private readonly mToolRateNeutral = new Uint8Array(MAX_PLAYERS_PER_ROOM).fill(1);
  private readonly mLope = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(1);
  private readonly mThrow = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(1);
  private readonly mVehSpeed = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(1);
  /** Per member: driven vehicle boost meter cap multiplier (Comfort Seat). */
  private readonly mBoostCap = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(1);
  private readonly mSwap = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(1);
  private readonly mBuild = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(1);
  private readonly lastModifiers: (MemberModifiers | null)[] = new Array<MemberModifiers | null>(
    MAX_PLAYERS_PER_ROOM,
  ).fill(null);
  /** The host seeded the member's profile (setMemberProfile) since the join: the Benefit pack may apply. */
  private readonly profileSeeded: boolean[] = new Array<boolean>(MAX_PLAYERS_PER_ROOM).fill(false);
  private readonly memberToolsSrc: (readonly ToolTuning[] | null)[] = new Array<readonly ToolTuning[] | null>(
    MAX_PLAYERS_PER_ROOM,
  ).fill(null);
  private readonly memberToolsRate = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly memberTools: (readonly ToolTuning[] | null)[] = new Array<readonly ToolTuning[] | null>(
    MAX_PLAYERS_PER_ROOM,
  ).fill(null);
  private readonly memberCargoSrc: (SimConfig | null)[] = new Array<SimConfig | null>(MAX_PLAYERS_PER_ROOM).fill(null);
  private readonly memberCargoMult = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly memberCargo: (SimConfig | null)[] = new Array<SimConfig | null>(MAX_PLAYERS_PER_ROOM).fill(null);
  private readonly avatars: AvatarState[] = [];
  private readonly tools: ToolState[] = [];
  private readonly inputs: ActorInput[] = [];
  private readonly infos: ActorInfo[] = [];
  private readonly listeners: ((e: RoomSimEvent) => void)[] = [];
  /** Dust Pucks and Puck Stacks (replaced on restore: the PUCKS save section is not written yet). */
  cargo: CargoStore;
  private readonly cargoResult = new CargoActorResult();
  private readonly slopeOut = new Float64Array(1);
  /** stepActor Steep pick: [0] = 1, [1] = the tool's Steep multiplier. */
  private readonly steepPick = new Float64Array(2);
  /** Shift Dust Cell level per tool code from the board (`cellLevel.<toolId>` stats) and the Densifier bonus. */
  private readonly boardCellLevel: Uint8Array;
  private cellCapBonus = 0;
  private readonly intent = new MoveIntent();
  private readonly toolInput = { seq: 0, toolParam: 0, night: false, lampLevel: 0 };
  private readonly strokePool: MutableStroke[] = [];
  private strokes = 0;
  private readonly scratchStroke = new MutableStroke();
  private readonly applyResult = new StrokeApplyResult();
  private readonly spawnDir: { x: number; y: number; z: number };
  private dayPhase: DayPhase;
  /** Shift-wide ownership of Standard Issue tools (bitmask by tool code). */
  private standardIssueOwned = 0;
  /** Copies of each tool bought in this shift (Repeat Requisition pricing). */
  private readonly copiesBought: Int32Array;
  /** Outposts of the Contract (compass read-out; index 0 = home). Not simulated state. */
  private readonly outposts: readonly SimOutpost[];
  /**
   * Landing Apron of the home outpost (`world.landingApron.plotsPerOutpost` plots of ring 2 around the home pad plot,
   * ascending ids) Derived from the grid and game-data at construction; never hashed.
   */
  private apronPlots: readonly number[] = [];
  /** Induction step (index into onboarding.json `induction`) completed by a first hand stroke / a Polish; -1 = none. */
  private readonly stepFirstStroke: number;
  private readonly stepPolish: number;
  private readonly stepIds: readonly string[];
  /**
   * Per slot: bit 0 first-stroke step, bit 1 polish step, bit 2 `plot.steep_entered` already announced (observational;
   * never hashed).
   */
  private readonly onboardingSent = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  /** The actor being stepped stands on Steep ground this tick (set in stepActor, read by acceptStroke). Scratch. */
  private steepNow = false;
  /** Scratch for the vehicle Steep-ground probe. */
  private readonly steepProbeDir = { x: 0, y: 1, z: 0 };
  private steepProbeHint = 0;
  /** Sell-point index of the Gate the last `gateNear` hit (vehicle unloads: the sale event's gate id). */
  private lastGateK = -1;
  /** Suit bits parsed from the last restore, applied after `suit.reset()`. */
  private readonly restoredSuitBits = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  /** Plot pick scratch (unit direction) and grid search hint: a cache, never part of the state. */
  private readonly pickDir = { x: 0, y: 1, z: 0 };
  private pickHint = 0;
  private readonly hasher = new Fnv1a32();
  /** Relay Pad / Outpost Recall and outpost visits (world-travel); null without `worldContent`. */
  readonly travel: TravelSystem | null;
  private readonly travelHost: TravelHost | null;
  /** Whole-Moon Stray Cargo and Survey Points (exploration); null without `worldContent`. */
  readonly strayCargo: StrayCargoField | null;
  private readonly strayHost: StrayCargoHost | null;
  readonly survey: SurveyField | null;
  private readonly surveyHost: SurveyHost | null;
  /** Steep plot classification (world-travel/steep); null: the local slope probe stands in. */
  readonly steepPlots: SteepPlotSet | null;
  private readonly worldListeners: ((e: WorldSimEvent) => void)[] = [];
  /** Motor Pool, Trundle, upgrade lines, vehicle cleaning (packages/sim/src/vehicles). */
  readonly vehicles: RoomVehicles;
  private readonly vehicleHost: VehicleHost;
  private readonly handleTmp = new Float64Array(3);
  /** Riders follow their seat (the Trundle driver: the handle): no walking, no tool. */
  private readonly syncDriver = (slot: number, v: VehicleState, seat: number): void => {
    const a = this.avatars[slot]!;
    const h = this.handleTmp;
    this.vehicles.seatPoint(v, seat, this.world.ground, h);
    a.px = h[0]!;
    a.py = h[1]!;
    a.pz = h[2]!;
    a.vx = a.vy = a.vz = 0;
    a.fx = v.fx;
    a.fy = v.fy;
    a.fz = v.fz;
    a.moveState = MOVE_GROUNDED;
    a.heightAboveGround = 0;
  };
  /** Codes of the cleaning tools by ascending tier (Holster order), fixed at construction. */
  private readonly cleaningOrder: readonly number[];
  /** Bitmask of the free cleaning tools (Standard Issue from the start). */
  private readonly freeToolMask: number;
  /** Suit-gear key of each tool's Dust Cell level (`cellLevel.<toolId>`), by tool code. */
  private readonly cellLevelKeys: readonly string[];
  /** Top level of every suit-gear key this build knows (checkpoint validation). */
  private readonly gearMaxLevel = new Map<string, number>();
  private readonly checkpointLimits: CheckpointLimits;
  /** Rejected / dropped counters (counted, never thrown). */
  readonly counters = {
    strokesCellFull: 0,
    strokesEmptyPlot: 0,
    inputsForInactiveSlot: 0,
    intentsRejected: 0,
    dtMismatch: 0,
    restoresRejected: 0,
    plotsOpened: 0,
    plotsPolished: 0,
  };

  constructor(options: MoonRoomSimOptions) {
    this.config = createSimConfig(options.data, { tickHz: options.tickHz, snapshotHz: options.snapshotHz });
    this.world = options.world;
    const cfg = this.config;
    const grid = options.world.grid;
    const plotArea = (4 * Math.PI * grid.params.radiusM * grid.params.radiusM) / grid.count;
    this.plotAreaM2 = plotArea;
    this.ledger =
      options.ledger ??
      new ApproxDustLedger({
        plotAreaM2: plotArea,
        detailingDiameterMm: cfg.detailingDiameterMm,
        defaultDustLevel: cfg.terrainDustLevel["terrain.highland"] ?? 5,
        kgPerM2PerLevel: cfg.dustKgPerM2PerLevel,
      });
    this.plotEvents = plotEventsOf(this.ledger);
    // From here on the sim is the reader of the queues; whatever was queued before (a host that restored or prepared
    // the ledger) is not news for this sim and must not be paid.
    this.plotEvents?.clearPolishedQueue();
    this.plotEvents?.clearOpenedQueue();
    this.tickNo = options.startTick ?? 0;
    this.contractId = options.contractId;
    this.shiftType = options.shiftType;
    this.walletLm = options.walletLm ?? cfg.startWalletLm;
    this.suitGear = { ...(options.suitGear ?? {}) };
    this.cargo = new CargoStore(cfg);
    this.boardCellLevel = new Uint8Array(cfg.tools.length);
    this.cellLevelKeys = cfg.tools.map((x) => `cellLevel.${x.id}`);
    this.board = new PromotionsBoard(options.data);
    this.mods = new ProgressionMods(cfg, this.board);
    this.suit = new SuitController(cfg, MAX_PLAYERS_PER_ROOM);
    this.suitPower = new SuitPower(cfg.suitPower, MAX_PLAYERS_PER_ROOM);
    this.micrometeor = new Micrometeor(cfg.micrometeor, seedOfString(options.contractId), MAX_PLAYERS_PER_ROOM);
    this.brownoutPick[0] = 1;
    this.brownoutPick[1] = cfg.suitPower?.brownoutSpeedMult ?? 1;
    this.brownoutWarnPcts = cfg.suitPower?.warnPcts ?? [];
    this.boardLevels = new Uint8Array(this.board.count);
    for (const [id, level] of Object.entries(options.sharedUpgrades ?? {})) {
      const n = this.board.indexOf(id);
      if (n < 0 || !Number.isFinite(level) || level <= 0) continue;
      this.boardLevels[n] = Math.min(Math.floor(level), this.board.maxLevels[n]!);
    }
    // Equipment Tuning rides the same record (`upgrade_tree.*` / `fitting.*`); old saves have none of those keys.
    this.trees = new EquipmentTrees(
      cfg.tools.map((x) => x.id),
      options.data.vehicles.vehicles.map((v) => v.id),
    );
    this.trees.restore(options.sharedUpgrades ?? {});
    this.mods.trees = this.trees;
    this.refreshBoardEffects();
    this.nodeOnSale = new Uint8Array(this.board.count);
    this.nodePrereqScratch = new Uint8Array(this.board.count);
    const saleScope = saleScopeV1(options.data);
    for (const id of options.purchasableNodeIds ?? saleScope.boardNodeIds) {
      const n = this.board.indexOf(id);
      if (n >= 0) this.nodeOnSale[n] = 1;
    }
    const gearLines = options.data["suit-gear"].lines;
    const gearCaps: Readonly<Record<string, number>> = options.gearLevelCaps ?? saleScope.gearLevelCaps;
    this.gearIds = gearLines.map((l) => l.id);
    this.gearCostsLm = gearLines.map((l) => l.levels.map((v) => v.costLm));
    this.gearSellCap = new Uint8Array(gearLines.length);
    gearLines.forEach((l, k) => {
      this.gearIndexById.set(l.id, k);
      const cap = Math.floor(gearCaps[l.id] ?? 0);
      this.gearSellCap[k] = cap <= 0 ? 0 : Math.min(cap, l.levels.length);
    });
    this.purchaseGuard = new PurchaseGuard(this.board.count + gearLines.length, cfg.tickHz);
    this.sellRules = createSellRules(options.data);
    this.robots = new RoomRobots(options.data, cfg, grid, options.roostCap);
    if (options.robotChunksPerTick !== undefined) this.robots.chunkBudget = Math.max(1, options.robotChunksPerTick | 0);
    // Loaner Kit (security section 2 "Temp defaults"; game-data moderation.loanerKit, config contract v1.1).
    const lk = options.data.moderation.loanerKit;
    this.loanerKit = {
      walletFrac: lk.walletFrac,
      capLm: lk.capLm,
      windowTicks: Math.round(lk.windowS * cfg.tickHz),
      maxVehiclesOut: lk.maxVehiclesOut,
    };
    const rig = options.data["suit-gear"].lines.find((l) => l.id === HOLSTER_RIG_ID);
    this.holsterSlotsByLevel = [
      HOLSTER_BASE_SLOTS,
      ...(rig?.levels ?? []).map((l) => {
        const e = l.effects.find((x) => "stat" in x && x.stat === STAT_HOLSTER_SLOTS);
        return Math.min(HOLSTER_SLOT_COUNT, e && "value" in e ? e.value : HOLSTER_BASE_SLOTS);
      }),
    ];
    const near = options.data.collectibles.strayCargo.find((c) => c.size === NEAR_PARCEL_SIZE);
    // With whole-Moon content the Stray Cargo field (its own Near Parcels included) replaces the MVP Near Parcels.
    this.parcelCount = near && !options.worldContent ? Math.min(MVP_SCOPE.nearParcelCount, near.count, 8) : 0;
    this.parcelLm = near?.lm ?? 0;
    this.parcelDirs = new Float64Array(3 * this.parcelCount);
    placeNearParcels(seedOfString(options.contractId), this.parcelCount, cfg.moonRadiusM, this.parcelDirs);
    this.parcelsCollected = (options.nearParcelsCollected ?? 0) & ((1 << this.parcelCount) - 1);
    this.achievements = new AchievementTracker(
      options.data,
      options.achievementIds ?? MVP_SCOPE.achievementIds,
      (actor, achievementId) =>
        this.emit("achievement.unlocked", { tick: this.tickNo as Tick, achievementId, actorSlot: actor }),
    );
    const wc = options.worldContent;
    const points =
      options.sellPoints ?? (wc ? worldSellPoints(wc, cfg.moonRadiusM) : borealStandInSellPoints(cfg.moonRadiusM));
    this.sellX = new Float64Array(points.length);
    this.sellY = new Float64Array(points.length);
    this.sellZ = new Float64Array(points.length);
    this.sellKind = new Uint8Array(points.length);
    this.sellPlot = new Int32Array(points.length);
    let firstGate = -1;
    points.forEach((pt, k) => {
      const l = Math.sqrt(pt.x * pt.x + pt.y * pt.y + pt.z * pt.z) || 1;
      this.sellX[k] = pt.x / l;
      this.sellY[k] = pt.y / l;
      this.sellZ[k] = pt.z / l;
      this.sellKind[k] = pt.kind === "assay_counter" ? 0 : 1;
      this.sellPlot[k] = grid.plotAt({ x: pt.x / l, y: pt.y / l, z: pt.z / l });
      if (pt.kind === "receiving_gate" && firstGate < 0) firstGate = k;
    });
    this.firstGate = firstGate;
    const railGates: { x: number; y: number; z: number; entityId: number }[] = [];
    for (let k = 0; k < this.sellKind.length; k++) {
      if (this.sellKind[k] === 1) {
        railGates.push({
          x: this.sellX[k]!,
          y: this.sellY[k]!,
          z: this.sellZ[k]!,
          entityId: SERVICE_ENTITY_ID_BASE + k,
        });
      }
    }
    this.logistics = new RoomLogistics(options.data, cfg, grid, railGates);
    // Nothing new is built into the walls or onto the floors of the home base (older saves keep theirs).
    {
      const shell = options.world.ground.obstacles?.shell ?? null;
      if (shell !== null) this.logistics.placeBlocked = (io) => shell.blocksBuild(io);
    }
    this.logisticsHost = {
      grid,
      ground: options.world.ground,
      emit: (name, payload) => this.emit(name, payload),
      deliver: (sink, sinkKind, sinkId, grams, itemKind, tick) =>
        this.deliverRailCargo(sink, sinkKind, sinkId, grams, itemKind, tick),
      walletLm: () => this.walletLm,
      spendLm: (lm) => {
        this.walletLm -= lm;
      },
      roostCount: () => this.robots.roostCount,
    };
    this.production = new RoomProduction(options.data, cfg);
    this.productionHost = {
      ground: options.world.ground,
      emit: (name, payload) => this.emit(name, payload),
      sellMaterial: (materialId, lmPerKg, grams, seller, tick, source) =>
        this.sellProductionMaterial(materialId, lmPerKg, grams, seller, tick, source),
      takeCellDust: (actor, maxGrams) => this.takeCellDust(actor, maxGrams),
    };
    this.production.railPort = {
      registerMachine: (sid, ix, iy, iz, ox, oy, oz) => {
        this.logistics.registerSink(sid, ix, iy, iz, 1);
        this.logistics.registerSource(sid, SRC_STRUCTURE, ox, oy, oz);
      },
      offerOutput: (sid, materialId, grams, tick) =>
        this.logistics.railOutput(
          sid,
          grams,
          RI_PUCK,
          tick,
          this.logisticsHost,
          this.logistics.materialIndex(materialId),
        ),
    };
    this.railCargoAcceptor = (sid, grams) => this.production.acceptInput(sid, null, grams);
    this.building = new RoomBuilding(options.data, cfg);
    this.buildingHost = {
      grid,
      ground: options.world.ground,
      noBuildAt: (x, y, z, radiusM) => {
        for (let k = 0; k < this.sellKind.length; k++) if (this.nearSellPoint(x, y, z, k, radiusM)) return true;
        return false;
      },
      isDusty: (plot) => !this.ledger.isEmptyPlot(plot as PlotId),
      // Assembly (member Certification): faster Settle.
      areaRateM2s: (actor) =>
        this.bestAreaRate(actor) * (actor >= 0 && actor < MAX_PLAYERS_PER_ROOM ? this.mBuild[actor]! : 1),
      toolCodeOf: (actor) => this.bestCleaningCode(actor),
      settleStroke: (stroke, tick) => {
        const res = this.settleResult;
        res.clear();
        this.ledger.applyStroke(stroke, res);
        if (this.strokes < this.strokePool.length) copyStroke(stroke, this.strokePool[this.strokes++]!);
        this.drainPlotEvents(false, tick);
        return res.milligrams;
      },
      paySettle: (actor, grams) => this.paySettle(actor, grams),
    };
    // Every structure placed by any path (purchase, Assembly Gun) announces structure.placed (restores pass actor null).
    this.production.onEvent((e) => {
      if (e.name !== "production.placed" || e.payload.actorSlot === null || this.gunPlacing) return;
      this.emitStructurePlaced(
        e.payload.structureId,
        e.payload.pieceId,
        this.plotOfActor(e.payload.actorSlot),
        e.payload.actorSlot,
        e.payload.priceLm,
      );
    });
    this.logistics.onEvent((e) => {
      if (e.name !== "logistics.placed" || e.payload.actorSlot === null || this.gunPlacing) return;
      this.emitStructurePlaced(
        e.payload.structureId,
        e.payload.pieceId,
        this.plotOfActor(e.payload.actorSlot),
        e.payload.actorSlot,
        e.payload.priceLm,
      );
    });
    this.outposts = Object.freeze(
      (options.outposts ?? (wc ? worldCompassOutposts(wc) : BOREAL_STAND_IN_OUTPOSTS)).map((o) => {
        const l = Math.sqrt(o.x * o.x + o.y * o.y + o.z * o.z) || 1;
        return Object.freeze({ id: o.id, x: o.x / l, y: o.y / l, z: o.z / l });
      }),
    );
    this.computeApron(grid, options.data.world.landingApron.plotsPerOutpost);
    const induction = options.data.onboarding.induction;
    this.stepIds = induction.map((x) => x.id);
    this.stepFirstStroke = induction.findIndex((x) => x.trigger === "firstStroke");
    this.stepPolish = induction.findIndex((x) => x.trigger === "plotPolished");
    this.buildShineMilestones(grid.count);
    this.shineNext = this.shineMilestoneIndexFor(this.shinePolished);
    const sd = options.spawnDirection ?? { x: 0.02, y: 1, z: 0.02 };
    const sl = Math.sqrt(sd.x * sd.x + sd.y * sd.y + sd.z * sd.z);
    this.spawnDir = { x: sd.x / sl, y: sd.y / sl, z: sd.z / sl };
    this.vehicles = new RoomVehicles(options.data, cfg, {
      offeredKindIds: options.vehicleIds ?? saleScope.vehicleIds,
      ...(options.vehicleUpgradeLineIds !== undefined ? { offeredLineIds: options.vehicleUpgradeLineIds } : {}),
      motorPoolsBuilt: options.motorPoolsBuilt ?? 1,
      motorPoolPoints: options.motorPoolPoints ?? [
        defaultMotorPoolPoint(wc, this.world.ground, cfg.moonRadiusM) ?? this.spawnDir,
      ],
    });
    this.vehicles.setBoardMods(
      this.mods.vehicleWidthMult,
      this.mods.vehicleTripTimeMult,
      this.mods.vehicleUnloadTimeMult,
    );
    this.applyTreeVehicleMods();
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const room = this;
    this.vehicleHost = {
      get cargo(): CargoStore {
        return room.cargo;
      },
      creditLm: (lm) => {
        this.walletLm += lm;
        return this.walletLm;
      },
      config: cfg,
      ground: options.world.ground,
      grid,
      ledger: this.ledger,
      emit: (name, payload) => this.emit(name, payload),
      gateNear: (x, y, z, reachM) => {
        for (let k = 0; k < this.sellKind.length; k++) {
          if (this.sellKind[k] === 1 && this.nearSellPoint(x, y, z, k, reachM)) {
            this.lastGateK = k;
            return true;
          }
        }
        return false;
      },
      sellAtGate: (owner, grams, tick) =>
        this.sellAtGate(owner, grams, tick, this.lastGateK >= 0 ? this.lastGateK : this.firstGate),
      steepAt: (x, y, z) => {
        const sp = this.steepPlots;
        if (sp === null || sp.count === 0) return false;
        const l = Math.sqrt(x * x + y * y + z * z);
        if (!(l > 0)) return false;
        const d = this.steepProbeDir;
        d.x = x / l;
        d.y = y / l;
        d.z = z / l;
        this.steepProbeHint = grid.plotAt(d, this.steepProbeHint as PlotId);
        return sp.has(this.steepProbeHint);
      },
      strokeApplied: (stroke, tick) => {
        if (this.strokes < this.strokePool.length) copyStroke(stroke, this.strokePool[this.strokes++]!);
        this.drainPlotEvents(false, tick);
      },
    };
    const robotPq = plotQueryOf(this.ledger);
    this.robotHost = {
      flaggedCount: () => this.social.cleanupOrders.length,
      flaggedAt: (k) => this.social.cleanupOrders[k]?.plotId ?? -1,
      grid,
      ground: options.world.ground,
      ledger: this.ledger,
      plotState: robotPq !== null ? (p) => robotPq.state[p] ?? -1 : () => -1,
      emit: (name, payload) => this.emit(name, payload),
      sellRobotDust: (grams, tick, gateK) => this.sellRobotDust(grams, tick, gateK),
      gateIndexNear: (x, y, z, reachM) => {
        for (let k = 0; k < this.sellKind.length; k++) {
          if (this.sellKind[k] === 1 && this.nearSellPoint(x, y, z, k, reachM)) return k;
        }
        // Field Gates (Bale Chute faces): sell index past the outpost sell points.
        const l = Math.sqrt(x * x + y * y + z * z) || 1;
        const g = this.logistics.fieldGateNear(x / l, y / l, z / l, reachM);
        return g >= 0 ? this.sellKind.length + g : -1;
      },
      strokeApplied: (stroke, tick) => {
        if (this.strokes < this.strokePool.length) copyStroke(stroke, this.strokePool[this.strokes++]!);
        this.drainPlotEvents(false, tick);
      },
      railOutput: (sid, grams, kind, tick) => this.logistics.railOutput(sid, grams, kind, tick, this.logisticsHost),
      railed: (sid) => this.logistics.railed(sid),
      homeMoved: (sid, ux, uy, uz, tick, auto) =>
        this.logistics.homePlaced(
          sid,
          SRC_ROOST,
          ux,
          uy,
          uz,
          1,
          tick,
          this.logisticsHost,
          auto ? this.autoRelocateRailLmPerM : 0,
        ),
      autoResiteOk: (sid, plot) => {
        const d = grid.centerDirection(plot as PlotId);
        const cost = this.logistics.resiteQuoteLm(sid, d.x, d.y, d.z, this.autoRelocateRailLmPerM);
        return cost >= 0 && this.logistics.canPay(cost, this.logisticsHost);
      },
      standInFallback: this.logistics.tuning.tech.standInFallback,
    };
    this.steepPlots = options.steepPlotIds ? new SteepPlotSet(grid.count, options.steepPlotIds) : null;
    if (wc) {
      this.travel = new TravelSystem(options.data, wc, cfg.moonRadiusM, cfg.tickHz);
      this.travelHost = {
        avatars: this.avatars,
        isDriving: (slot) => this.vehicles.riding[slot]! >= 0,
        walletLm: () => this.walletLm,
        addWalletLm: (delta) => {
          this.walletLm += delta;
        },
        teleport: (slot, ux, uy, uz) => this.teleportActor(slot, ux, uy, uz),
        emit: (name, payload) => this.emitWorld(name, payload as WorldEventMap[typeof name]),
      };
      const steep = this.steepPlots;
      const pq = plotQueryOf(this.ledger);
      const craterLevel = cfg.terrainDustLevel["terrain.crater_floor"];
      const classTest = (hint: "crater_floor" | "steep"): PlotClassTest => {
        if (hint === "steep") return steep ? (p) => steep.has(p) : null;
        if (pq === null || craterLevel === undefined) return null;
        return (p) => pq.levelOf[p] === craterLevel;
      };
      this.strayCargo = new StrayCargoField(options.data, wc, cfg.moonRadiusM, grid, classTest);
      this.strayHost = {
        avatars: this.avatars,
        creditLm: (lm) => {
          this.walletLm += lm;
          return this.walletLm;
        },
        found: (slot, index, lm, walletLm) => this.onStrayCargoFound(slot, index, lm, walletLm),
      };
      this.survey = new SurveyField(options.data, wc, cfg.moonRadiusM, options.world.ground, cfg.tickHz);
      this.surveyHost = {
        avatars: this.avatars,
        isScanning: (slot) =>
          (this.inputs[slot]!.buttons & INPUT_BUTTON_MASK.interact) !== 0 && this.vehicles.riding[slot]! < 0,
        creditLm: (lm) => {
          this.walletLm += lm;
          return this.walletLm;
        },
        scanned: (slot, site, lm, walletLm) => this.onSurveyScanned(slot, site, lm, walletLm),
      };
    } else {
      this.travel = null;
      this.travelHost = null;
      this.strayCargo = null;
      this.strayHost = null;
      this.survey = null;
      this.surveyHost = null;
    }
    this.copiesBought = new Int32Array(cfg.tools.length);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      this.avatars.push(new AvatarState());
      this.tools.push(new ToolState(cfg.tools.length));
      this.inputs.push(new ActorInput());
      this.infos.push(new ActorInfo());
    }
    for (let k = 0; k < MAX_STROKES_PER_TICK + this.robots.chunkBudget; k++) this.strokePool.push(new MutableStroke());
    // Free tools (price 0, the Desk Duster) are Standard Issue from the start.
    let free = 0;
    for (const t of cfg.tools) if (t.cleans && t.priceLm === 0) free |= 1 << t.code;
    this.freeToolMask = free;
    this.standardIssueOwned = free;
    this.cleaningOrder = cfg.tools
      .filter((x) => x.cleans)
      .sort((p, q) => p.tier - q.tier)
      .map((x) => x.code);
    for (const line of options.data["suit-gear"].lines) this.gearMaxLevel.set(line.id, line.levels.length);
    for (const key of this.cellLevelKeys) this.gearMaxLevel.set(key, cfg.cellLevelMult.length);
    // Board node levels share the META key list with the suit gear (node ids never collide with gear keys).
    for (let n = 0; n < this.board.count; n++) this.gearMaxLevel.set(this.board.nodeIds[n]!, this.board.maxLevels[n]!);
    // Equipment Tuning nodes and fittings ride in the same list (node 1; fitting 1 = owned, 2 = fitted).
    for (const it of this.trees.items) this.gearMaxLevel.set(it.id, FITTING_FITTED);
    // The Roost count rides in the same META key list (`robot.sandpiper` -> Roosts owned).
    this.gearMaxLevel.set(ROOST_ITEM_ID, this.robots.tuning.roostCap);
    this.gearMaxLevel.set(NEAR_PARCEL_SAVE_KEY, (1 << this.parcelCount) - 1);
    this.vehicles.registerKeys(this.gearMaxLevel);
    if (this.travel) this.gearMaxLevel.set(WORLD_VISITED_SAVE_KEY, (1 << this.travel.outposts.count) - 1);
    if (this.survey) {
      for (let i = 0; i < (this.survey.count + 7) >>> 3; i++)
        this.gearMaxLevel.set(`${WORLD_SURVEY_SAVE_KEY_PREFIX}${i}`, 0xff);
    }
    if (this.strayCargo) {
      for (let i = 0; i < this.strayCargo.byteCount; i++)
        this.gearMaxLevel.set(`${WORLD_CARGO_SAVE_KEY_PREFIX}${i}`, 0xff);
    }
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      this.gearMaxLevel.set(`${WORLD_STEEP_STAMPS_SAVE_KEY_PREFIX}${s}`, 255);
      this.gearMaxLevel.set(`${WORLD_SUIT_BITS_SAVE_KEY_PREFIX}${s}`, 7);
      this.gearMaxLevel.set(`${ACHIEVEMENT_SAVE_KEY_PREFIX}${s}`, (1 << this.achievements.ids.length) - 1);
      this.gearMaxLevel.set(`${HOLSTER_SAVE_KEY_PREFIX}${s}`, 0xff);
    }
    this.shineMeter.registerKeys(this.gearMaxLevel);
    // M2-W10 social and M2-W11 ending / Locker (hash-neutral; additive META keys).
    this.plotCircumMm = Math.round(Math.sqrt((2 * plotArea) / (3 * Math.sqrt(3))) * 1.05 * 1000);
    const mod = options.data.moderation;
    this.social = new RoomSocial({
      refundFrac: SOCIAL_RULES.incident.refundFrac,
      maxKept: SOCIAL_RULES.incident.maxKept,
      maxFlaggedPlots: typeof mod.cleanupOrder.maxFlaggedPlots === "number" ? mod.cleanupOrder.maxFlaggedPlots : 10,
      serviceCallS: mod.serviceCall.durationS,
      serviceCallsPerDay: mod.serviceCall.maxPerDay,
    });
    this.socialHost = {
      shiftType: this.shiftType,
      tickHz: cfg.tickHz,
      emit: (name, payload) => this.emit(name, payload),
      isPresent: (s) => s >= 0 && s < MAX_PLAYERS_PER_ROOM && this.avatars[s]!.active,
      roleOf: (s) => this.infos[s]!.role,
      setRole: (s, role) => {
        this.infos[s]!.role = role;
      },
      displayName: (s) => this.infos[s]?.displayName ?? "",
      playerId: (s) => (this.avatars[s]?.active ? this.infos[s]!.playerId : null),
      permissions: () => this.tempPerms,
      setPermissions: (p) => this.setTempPermissions(p),
      plotCount: grid.count,
      plotDone: (plot) => {
        const st = this.robotHost.plotState(plot);
        return st === PlotState.Polished || st === PlotState.Empty || this.ledger.isEmptyPlot(plot as PlotId);
      },
      albatrossCount: () => this.robots.albatrossCount,
      revertAuthor: (actor, authorSlot, frac) => this.revertAuthor(actor, authorSlot, frac),
      serviceClear: (plot, tick) => this.serviceClear(plot, tick),
      grantLoaner: (s) => this.grantLoaner(s),
      returnLoaner: (s) => this.returnLoaner(s),
    };
    this.social.registerKeys(this.gearMaxLevel);
    const custom =
      options.ending === undefined || options.lockerItems === undefined || options.fulfilledRewards === undefined
        ? loadCustomProgression()
        : null;
    const reviews = custom?.["performance-reviews"];
    const fr = options.fulfilledRewards ?? {
      commendations: reviews!.fulfilled.commendations,
      tenureBonusXp: reviews!.fulfilled.tenureBonusXp,
      minCreditedPlots: reviews!.rewardEligibility.minCreditedPlots,
      minActiveS: reviews!.rewardEligibility.minActiveS,
    };
    this.rewardMinPlots = fr.minCreditedPlots;
    this.rewardMinTicks = Math.round(fr.minActiveS * cfg.tickHz);
    this.ending = new EndingController(options.ending ?? custom!.ending, {
      commendations: fr.commendations,
      tenureBonusXp: fr.tenureBonusXp,
    });
    this.beaconRun = new BeaconRunController(this.ending.table.showcase.beaconRun);
    const cp = custom ?? loadCustomProgression();
    {
      const d = options.data;
      const grades = new Map<
        string,
        { upgradeCostLm: number; gateReviewId?: string | undefined; throughputKgph: number; powerKw: number }[]
      >();
      for (const m of d.production.machines)
        grades.set(
          m.id,
          m.grades.map((g) => ({ ...g })),
        );
      this.brightside = new BrightsideController({
        switches: cp["custom-progression"],
        reviews: cp["performance-reviews"],
        flightPlan: cp["flight-plan"],
        meta: cp.meta,
        docket: cp["shift-docket"],
        refitLevels: d["vehicle-upgrades"].refit?.levels ?? [],
        grades,
        coreSamples: d.collectibles.coreSamples,
        workFront: d.robots.workFront,
        uptimeAutoFrac: d.robots.uptimeAutoFrac,
        closingBonusMult: d["plot-bonus"].closingBonusMult,
        probation: d.onboarding.probation,
      });
      this.certDefs = cp.meta.certifications;
      const relocItem = cp["flight-plan"].items.find((i) => i.featureId === "auto_relocate");
      this.autoRelocateRailLmPerM = relocItem?.railLmPerM ?? 0;
    }
    this.steepIds = options.steepPlotIds ? Array.from(options.steepPlotIds).sort((x, y) => x - y) : [];
    const bs = this.brightside;
    bs.registerKeys(this.gearMaxLevel);
    this.locker = new LockerBook(
      options.lockerItems ?? cp.meta.locker,
      bs.module("meta")
        ? {
            certifications: cp.meta.certifications,
            benefits: cp.meta.benefits,
            slotsAtTenure: cp.meta.slotsAtTenure,
            levelOf: (xp) => bs.levelOf(xp),
          }
        : null,
    );
    this.endingHost = {
      tickHz: cfg.tickHz,
      moonRadiusM: cfg.moonRadiusM,
      emit: (name, payload) => {
        if (name === "locker.unlocked") {
          const p = payload as SimEventMap["locker.unlocked"];
          if (p.actorSlot !== null) this.locker.grant(p.actorSlot, p.itemId);
        }
        this.emit(name, payload);
        // The ending timeline and a Renewal countdown end every Beacon Run (M3 runs live outside the EndingController).
        if (name === "ending.started" || name === "renewal.started") {
          this.beaconRun.cancelAll(payload.tick, "ending", this.beaconRunHost);
          this.breakRoom.cancelAll(payload.tick, this.breakRoomHost);
        }
      },
      isPresent: (s) => this.avatars[s]?.active === true,
      ridingOf: (s) => this.vehicles.riding[s] ?? -1,
      avatarDir: (s, out) => {
        const a = this.avatars[s];
        if (!a?.active) return false;
        const l = Math.sqrt(a.px * a.px + a.py * a.py + a.pz * a.pz) || 1;
        out.x = a.px / l;
        out.y = a.py / l;
        out.z = a.pz / l;
        return true;
      },
      stats: () => this.endingStats(),
      eligibleSlots: () => {
        const out: number[] = [];
        for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) if (this.avatars[s]!.active) out.push(s);
        return out;
      },
      rewardEligible: (s) => {
        // Solo always qualifies (the Fulfilment needs the whole Moon Polished); shared shifts use rewardEligibility.
        if (this.shiftType === "solo") return true;
        return (this.shineMeter.credited[s] ?? 0) >= this.rewardMinPlots || this.activeTicks[s]! >= this.rewardMinTicks;
      },
      creditMember: (s, comm, xp) => {
        this.locker.creditCommendations(s, comm);
        return this.locker.creditTenureXp(s, xp);
      },
      // Renewal: the Holder starts it (Solo: the only member is the Holder).
      canRenew: (s) => this.shiftType === "solo" || this.infos[s]?.role === "holder",
      contractId: () => this.contractId,
    };
    this.beaconRunHost = {
      tickHz: cfg.tickHz,
      moonRadiusM: cfg.moonRadiusM,
      emit: (name, payload) => this.emit(name, payload),
      isPresent: (s) => this.avatars[s]?.active === true,
      ridingOf: (s) => this.vehicles.riding[s] ?? -1,
      avatarDir: (s, out) => this.endingHost.avatarDir(s, out),
      beaconDirOf: (i, out) => this.ending.beaconDirOf(i, out),
      blockedReason: () =>
        this.ending.running ? "ending_not_active" : this.ending.renewalPending ? "renewal_pending" : null,
      creditPoints: (_s, points) => {
        this.ending.beaconRunPoints = Math.min(0xffff_ffff, this.ending.beaconRunPoints + points);
      },
      legFinished: (from, to, timeMs) => {
        const key = `${from}-${to}`;
        const best = this.ending.beaconRunBests[key];
        if (best === undefined || timeMs < best) this.ending.beaconRunBests[key] = Math.min(timeMs, 0xffff_ffff);
      },
      soloRoom: () => this.shiftType === "solo",
    };
    {
      const cc = cfg.cargo;
      this.breakRoom = new BreakRoomController(
        BREAK_ROOM_RULES,
        {
          throwMinMps: cc.throwMinMps,
          throwMaxMps: cc.throwMaxMps,
          throwCos: cc.throwCos,
          throwSin: cc.throwSin,
          throwHeightM: cc.throwHeightM,
          gravityMps2: cfg.gravityMps2,
        },
        cfg.tickHz,
      );
    }
    this.breakRoomHost = {
      tickHz: cfg.tickHz,
      emit: (name, payload) => this.emit(name, payload),
      isPresent: (s) => this.avatars[s]?.active === true,
      ridingOf: (s) => this.vehicles.riding[s] ?? -1,
      nearOutpost: (s, reachM) => {
        const a = this.avatars[s];
        if (!a?.active) return false;
        const l = Math.sqrt(a.px * a.px + a.py * a.py + a.pz * a.pz) || 1;
        // Arc distance <= reachM  <=>  cos(angle) >= cos(reachM / R).
        // cos by its Taylor series (exact to ~1e-12 at these small angles; no engine-dependent Math.cos).
        const th2 = (reachM / this.config.moonRadiusM) ** 2;
        const minDot = 1 - th2 / 2 + (th2 * th2) / 24;
        for (const o of this.outposts) {
          if ((a.px * o.x + a.py * o.y + a.pz * o.z) / l >= minDot) return true;
        }
        return false;
      },
      roleOf: (s) => (this.shiftType === "solo" ? "holder" : this.infos[s]!.role),
      displayName: (s) => this.infos[s]?.displayName ?? "",
      playerId: (s) => this.infos[s]?.playerId ?? `slot${s}`,
      blocked: () => this.ending.running || this.ending.renewalPending,
    };
    this.lockerHost = {
      emit: (name, payload) => this.emit(name, payload),
      isPresent: (s) => this.avatars[s]?.active === true,

      onEffectsChanged: () => this.brightsideHost !== undefined && this.refreshMemberEffects(),
    };
    this.ending.registerKeys(this.gearMaxLevel);
    this.brightsideHost = this.makeBrightsideHost();
    this.convoy = new ConvoyController(cp["custom-progression"].tuning?.convoy);
    {
      this.convoyHost = {
        tickHz: cfg.tickHz,
        moonRadiusM: cfg.moonRadiusM,
        grid: this.world.grid,
        vehicles: this.vehicles,
        emit: (name, payload) => this.emit(name, payload),
        featureOpen: () => this.brightside.module("convoy") && this.brightside.hasFeature("carryall_convoy"),
        routes: () => this.brightside.convoyRoutes,
        markDirty: () => this.brightside.markDirty(),
        canDrive: (s) => {
          const a = this.avatars[s];
          if (!a?.active) return false;
          const role = this.infos[s]!.role;
          return role !== "temp" || this.tempPerms.tempCanDriveShared;
        },
        avatarPos: (s, out) => {
          const a = this.avatars[s];
          if (!a?.active) return false;
          out[0] = a.px;
          out[1] = a.py;
          out[2] = a.pz;
          return true;
        },
        vehicleHost: () => this.vehicleHost,
      };
    }
    // machine_set with a higher grade buys it through the Brightside Grade rules (reference mode: max_level).
    if (this.brightside.module("grades")) {
      this.production.gradeBuyer = (sid) => {
        const r = this.brightside.buyGrade(null, sid, this.tickNo, this.brightsideHost);
        return r === null
          ? null
          : r === "not_enough_lumens"
            ? "insufficient_funds"
            : r === "invalid_target"
              ? "invalid_target"
              : "max_level";
      };
    }
    this.requisitions = new RequisitionTracker(cfg.requisitionPingFracs);
    this.spotRangeM.fill(cfg.spotCheckBaseRangeM);
    this.checkpointLimits = checkpointLimits(cfg, grid.count);
    this.dayPhase = dayPhaseAt(cfg, this.tickNo);
  }

  // ---- RoomSim ------------------------------------------------------------------------------------------------------

  get tick(): Tick {
    return this.tickNo as Tick;
  }

  step(dt: number): void {
    // The step is always cfg.dt: hosts pass 1 / SIM_TICK_HZ; a fixed step keeps every host identical. A host passing
    // another value is counted (a driver bug), never honoured.
    const cfg = this.config;
    if (Math.abs(dt - cfg.dt) > 1e-9) this.counters.dtMismatch++;
    const tick = this.tickNo;
    this.strokes = 0;
    const night = !isDaylightAt(cfg, tick);
    this.stepMicrometeor(tick);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const a = this.avatars[s]!;
      if (!a.active) continue;
      if (this.activeTicks[s]! < 0xffff_ffff) this.activeTicks[s]!++;
      this.stepActor(s, a, night, tick);
      this.stepSuitPower(s, a, tick);
      if (this.micrometeor.phase === MM_ACTIVE) this.stepMicrometeorHit(s, a, tick);
    }
    // Carryall Convoy autopilot fills its intents before the vehicles step (no work without routes / recordings).
    if (this.brightside.convoyRoutes.length > 0 || this.convoy.isRecordingAny) this.convoy.step(tick, this.convoyHost);
    this.vehicles.step(tick, night, this.vehicleHost, this.syncDriver);
    // Robots in the robot slot of the tick order (WDS 4.5a); nothing runs (or allocates) without robots.
    this.robots.step(tick, this.robotHost);
    // Machines and power grids push their output like the other rail sources (nothing runs before the first piece).
    this.production.step(tick, this.productionHost);
    // Settle of structures placed on dust (nothing runs while no piece settles).
    this.building.step(tick, this.buildingHost);
    // Glide Rails after the sources pushed (nothing runs or allocates before the first logistics placement).
    this.logistics.step(tick, this.logisticsHost);
    stepCargo(cfg, this.cargo, this.avatars, this.world.ground, tick);
    this.stepGateIntake(tick);
    this.stepParcels(tick);
    this.stepWorld(tick);
    // Service Calls, ending timeline and Beacon Runs (nothing runs without orders / Fulfilment / runs).
    this.social.step(tick, this.socialHost);
    this.ending.step(tick, this.endingHost);
    if (this.beaconRun.anyActive) this.beaconRun.step(tick, this.beaconRunHost);
    if (this.breakRoom.anyActive) this.breakRoom.step(tick, this.breakRoomHost);
    // Brightside: Remote Assay uplinks, Work Fronts, Core Samples, Docket clock (all no-ops when disabled).
    this.brightside.step(tick, this.brightsideHost);
    // Next Requisition pings (observational; evaluates only on a wallet / tracking change or once a second).
    this.requisitions.evaluate(tick, this.walletLm, this.requisitionQuote, this.requisitionPing);
    const phase = dayPhaseAt(cfg, tick);
    if (phase !== this.dayPhase) {
      this.dayPhase = phase;
      this.emit("daynight.changed", {
        tick: tick as Tick,
        phase,
        sunElevationDeg: sunElevationAt(cfg, tick),
        secondsToTerminator: secondsToTerminator(cfg, tick),
      });
    }
    this.tickNo = tick + 1;
  }

  applyInput(actor: ActorSlot, input: SimInputCommand): void {
    const a = this.avatars[actor];
    if (!a?.active) {
      this.counters.inputsForInactiveSlot++;
      return;
    }
    const i = this.inputs[actor]!;
    i.seq = input.seq & 0xffff;
    i.moveX = clampInt(input.moveX, -INPUT_AXIS_MAX, INPUT_AXIS_MAX);
    i.moveY = clampInt(input.moveY, -INPUT_AXIS_MAX, INPUT_AXIS_MAX);
    i.yaw = clampInt(input.yaw, 0, 0xffff);
    i.pitch = clampInt(input.pitch, -127, 127);
    i.buttons = clampInt(input.buttons, 0, 0xffff);
    i.toolParam = clampInt(input.toolParam, 0, 255);
  }

  applyIntent(actor: ActorSlot, intent: ControlIntent): IntentResult {
    // Thin adapter: hosts may pass the local travel intents (world-travel/events.ts) through the v1 pipeline until
    // they are promoted into the shared ControlIntent union; the outcome maps onto the purchase reply codes.
    const kind = (intent as { readonly kind: string }).kind;
    if ((TRAVEL_INTENT_KINDS as readonly string[]).includes(kind)) {
      return travelOutcome(this.applyTravelIntent(actor, intent as unknown as TravelIntent));
    }
    if ((VEHICLE_INTENT_KINDS as readonly string[]).includes(kind)) {
      return vehicleOutcome(this.applyVehicleIntent(actor, intent as unknown as VehicleIntentLocal), this.walletLm);
    }
    if (ROBOT_INTENT_KINDS.includes(kind)) {
      return robotOutcome(this.applyRobotIntent(actor, intent as unknown as RobotCommandIntentLocal));
    }
    if (LOGISTICS_INTENT_KINDS.includes(kind)) {
      return logisticsOutcome(this.applyLogisticsIntent(actor, intent as unknown as LogisticsIntentLocal));
    }
    if (BUILDING_INTENT_KINDS.includes(kind)) {
      return buildingOutcome(this.applyBuildingIntent(actor, intent as unknown as BuildingIntentLocal));
    }
    if (PRODUCTION_INTENT_KINDS.includes(kind)) {
      return productionOutcome(this.applyProductionIntent(actor, intent as unknown as ProductionIntentLocal));
    }
    if (kind === "beacon_set") {
      const b = intent as unknown as { index: number; plotId: PlotId | null };
      this.applyBeaconSet(actor, b.index, b.plotId);
      return null;
    }
    // W10 / W11 intents answer through their own entry points; the v1 pipeline has no reply shape for them.
    if (SOCIAL_KINDS.includes(kind)) {
      this.applySocialIntent(actor, intent as unknown as SocialIntent);
      return null;
    }
    if ((META_ENDING_INTENT_KINDS as readonly string[]).includes(kind)) {
      this.applyMetaEndingIntent(actor, intent as unknown as MetaEndingIntent);
      return null;
    }
    if (isBreakRoomIntentKind(kind)) {
      this.applyBreakRoomIntent(actor, intent as unknown as BreakRoomIntent);
      return null;
    }
    if (LOCKER_INTENT_KINDS.includes(kind)) {
      this.applyLockerIntent(actor, intent as unknown as LockerIntent);
      return null;
    }
    if ((CUSTOM_PROGRESSION_SIM_INTENT_KINDS as readonly string[]).includes(kind)) {
      this.applyCustomProgressionIntent(actor, intent as unknown as CustomProgressionSimIntent);
      return null;
    }
    const a = this.avatars[actor];
    if (!a?.active) {
      this.counters.intentsRejected++;
      return intent.kind === "purchase" ? { requestId: intent.requestId, ok: false, code: "role_blocked" } : null;
    }
    if (intent.kind === "select_tool") {
      this.selectHolster(actor, intent.slot);
      return null;
    }
    // Other kinds of the widened shared union are routed above by kind string.
    if (intent.kind !== "purchase") return null;
    return this.purchase(actor, intent.requestId, intent.itemId);
  }

  addActor(actor: ActorSlot, info: ActorJoinInfo): void {
    if (!(actor >= 0 && actor < MAX_PLAYERS_PER_ROOM && (actor | 0) === actor)) {
      throw new RangeError(`actor slot ${actor} out of range`);
    }
    const cfg = this.config;
    const a = this.avatars[actor]!;
    a.hopMaxCharges = this.hopMaxChargesOf(this.suitGear);
    // Spawn spread along a fixed tangent axis so slots never overlap visually.
    const d = this.spawnDir;
    const ex = -d.z;
    const ez = d.x;
    const el = Math.sqrt(ex * ex + ez * ez) || 1;
    const off = ((actor - (MAX_PLAYERS_PER_ROOM - 1) / 2) * SPAWN_SPACING_M) / cfg.moonRadiusM;
    spawnAvatar(a, cfg, this.world.ground, d.x + (ex / el) * off, d.y, d.z + (ez / el) * off);
    const t = new ToolState(cfg.tools.length);
    t.owned = this.standardIssueOwned;
    for (let k = 0; k < cfg.tools.length; k++) t.cellLevel[k] = this.suitGear[this.cellLevelKeys[k]!] ?? 0;
    this.applyCellLevels(t);
    t.toolCode = this.lowestOwnedCleaningTool(t.owned);
    this.tools[actor] = t;
    this.normalizeHolster(actor, 0);
    const inp = this.inputs[actor]!;
    inp.seq = inp.moveX = inp.moveY = inp.yaw = inp.pitch = inp.buttons = inp.toolParam = inp.prevButtons = 0;
    const inf = this.infos[actor]!;
    inf.playerId = info.playerId;
    inf.displayName = info.displayName;
    inf.role = info.role;
    inf.lampOn = false;
    this.suit.resetSlot(actor);
    this.suitPower.resetSlot(actor);
    a.ballastBlend = 0;
    this.achievements.resetActor(actor);
    this.loanerSpent[actor] = 0;
    this.loanerToolMask[actor] = 0;
    this.activeTicks[actor] = 0;
    this.loanerSummonTick[actor] = -1;
    this.locker.resetSlot(actor);
    this.profileSeeded[actor] = false;
    this.brightside.seedTenure(actor, 0);
    this.refreshShiftPlayers();
    this.social.joined(actor, info.role, this.socialHost, this.tickNo);
  }

  /** Announced-achievement masks of the present members, as META keys (`ach.<slot>`), only non-zero ones. */
  private announcedRecord(): Record<string, number> {
    const out: Record<string, number> = {};
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const m = this.achievements.announcedMask(s);
      if (m !== 0 && this.avatars[s]!.active) out[`${ACHIEVEMENT_SAVE_KEY_PREFIX}${s}`] = m;
    }
    return out;
  }

  /** Feeds the `shiftPlayers` achievement stat of every present member. */
  private refreshShiftPlayers(): void {
    let n = 0;
    for (const a of this.avatars) if (a.active) n++;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (this.avatars[s]!.active) this.achievements.set(s, ACH_STAT_SHIFT_PLAYERS, n);
    }
  }

  removeActor(actor: ActorSlot): void {
    const a = this.avatars[actor];
    if (!a) return;
    if (a.active) {
      this.vehicles.removeActor(actor, this.tickNo, this.vehicleHost);
      dropAllCarried(this.config, this.cargo, a, this.world.ground, actor, this.tickNo);
    }
    if (a.active && this.travel && this.travelHost)
      this.travel.cancel(actor, "left_shift", this.tickNo, this.travelHost);
    this.survey?.resetSlot(actor);
    this.requisitions.resetSlot(actor);
    if (a.active) {
      this.social.left(actor, this.socialHost, this.tickNo);
      this.ending.removeSlot(actor, this.tickNo, this.endingHost);
      this.beaconRun.removeSlot(actor, this.tickNo, this.beaconRunHost);
      this.breakRoom.removeSlot(actor, this.tickNo, this.breakRoomHost);
      this.brightside.removeSlot(actor, this.tickNo, this.brightsideHost);
      this.convoy.removeSlot(actor);
    }
    a.active = false;
    this.refreshMemberEffects();
    if (this.pourAt[actor]! >= 0) this.endPour(actor, this.tickNo);
    this.endFormerPour(actor, this.tickNo);
    this.cargo.formHeld[actor] = -1;
    this.cargo.qHeld[actor] = -1;
  }

  /** Holder toggles of the `temp` role (hosts apply them between ticks, in order with intents). */
  setTempPermissions(p: { tempCanBuild: boolean; tempCanSpendShared: boolean; tempCanDriveShared: boolean }): void {
    this.tempPerms.tempCanBuild = p.tempCanBuild;
    this.tempPerms.tempCanSpendShared = p.tempCanSpendShared;
    this.tempPerms.tempCanDriveShared = p.tempCanDriveShared;
  }

  /** Near Parcels of this Contract: count, unit direction of parcel `k` into `out`, and whether it was collected. */
  get nearParcelCount(): number {
    return this.parcelCount;
  }

  nearParcel(k: number, out: { x: number; y: number; z: number }): boolean {
    out.x = this.parcelDirs[3 * k]!;
    out.y = this.parcelDirs[3 * k + 1]!;
    out.z = this.parcelDirs[3 * k + 2]!;
    return ((this.parcelsCollected >>> k) & 1) === 1;
  }

  snapshot(): RoomSimSnapshot {
    const actors: ActorSnapshot[] = [];
    const entityIds: EntityId[] = [];
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const a = this.avatars[s]!;
      if (!a.active) continue;
      const t = this.tools[s]!;
      const tool = this.config.tools[t.toolCode]!;
      const entityId = (s + 1) as EntityId;
      entityIds.push(entityId);
      actors.push({
        avatar: {
          entityId,
          slot: s,
          playerId: this.infos[s]!.playerId,
          position: { x: a.px, y: a.py, z: a.pz },
          velocity: { x: a.vx, y: a.vy, z: a.vz },
          yaw: this.bodyYawRadians(a),
          pitch: (this.inputs[s]!.pitch / 127) * (Math.PI / 2),
          moveState: MOVE_STATES[a.moveState] ?? "grounded",
          actionState: t.detailing
            ? "trait_detailing"
            : t.sweeping
              ? "sweep"
              : a.moveState !== MOVE_GROUNDED
                ? "airborne"
                : "none",
          hopCharges: a.hopCharges,
          flags:
            (t.inContact ? 1 << AVATAR_FLAG_BIT.cleaning : 0) |
            (this.infos[s]!.lampOn ? 1 << AVATAR_FLAG_BIT.lamp : 0) |
            (this.suit.visorOn[s] === 1 ? 1 << AVATAR_FLAG_BIT.visor : 0) |
            (a.hopIntervalTicks > 0 && a.moveState === MOVE_HOPPING ? 1 << AVATAR_FLAG_BIT.hopThrust : 0),
          vehicleId:
            this.vehicles.riding[s]! >= 0 ? ((VEHICLE_ENTITY_ID_BASE + this.vehicles.riding[s]!) as EntityId) : null,
          seat: this.vehicles.seatOf[s]! > 0 ? this.vehicles.seatOf[s]! : 0,
          plotId: a.plotHint as PlotId,
        },
        tool: {
          slot: s,
          holsterSlot: t.holsterSlot,
          toolId: tool.id,
          toolCode: tool.code,
          cellGrams: t.cellGrams[t.toolCode] ?? 0,
          cellCapGrams: actorCellCap(this.config, t, t.toolCode),
          sweeping: t.sweeping,
          laneLocked: t.laneLocked,
          laneAngle: t.laneAngle,
          aim01: t.aim01,
        },
        carrying: this.carryingIds(s),
      });
    }
    const vehicles: VehicleComponent[] = [];
    this.vehicles.components(vehicles, entityIds);
    return {
      tick: this.tickNo as Tick,
      shift: this.shiftState(),
      actors,
      vehicles,
      robots: this.robotComponents(entityIds),
      cargo: this.cargoComponents(),
      buildings: [],
      entityIds,
    };
  }

  onEvent(listener: (event: RoomSimEvent) => void): Unsubscribe {
    this.listeners.push(listener);
    return () => {
      const k = this.listeners.indexOf(listener);
      if (k >= 0) this.listeners.splice(k, 1);
    };
  }

  // ---- Extras (hot-path readers for hosts, prediction and tests) ------------------------------------------------------

  /** Strokes accepted during the last step (pooled; copy what you keep). */
  get strokeCount(): number {
    return this.strokes;
  }

  strokeAt(index: number): StrokeRecord {
    if (index < 0 || index >= this.strokes) throw new RangeError(`stroke ${index} of ${this.strokes}`);
    return this.strokePool[index]!;
  }

  /** Live avatar state of a slot (read-only by convention). */
  avatar(slot: ActorSlot): Readonly<AvatarState> {
    return this.avatars[slot]!;
  }

  /** Live tool / Dust Cell state of a slot (read-only by convention). */
  toolState(slot: ActorSlot): Readonly<ToolState> {
    return this.tools[slot]!;
  }

  /** Polished + Empty plots (the Shine Index numerator); 0 on a ledger without plot states. */
  get shinePolished(): number {
    return this.plotEvents === null ? 0 : this.plotEvents.shinePlots;
  }

  // ---- M2-W9: Shine meter, Next Requisition tracker, Spot Check (read-outs; observational, never hashed) ------------

  /** Shine meter read-out: numerator, pct, milestone position and the per-contributor split. Allocation-free. */
  shineReadout(out: ShineReadout): void {
    this.shineMeter.readout(this.shinePolished, this.world.grid.count, this.shineThresholds, this.shinePcts, out);
  }

  /**
   * Tracks `itemId` (a purchase item id; null stops) on `slot`'s Next Requisition tracker. Host call between ticks, like
   * an intent; the first evaluation takes a silent baseline, later crossings emit `requisition.progress`.
   */
  setTrackedRequisition(slot: ActorSlot, itemId: string | null): void {
    this.requisitions.setTracked(slot, itemId);
  }

  /** Item `slot` tracks, or null. */
  trackedRequisition(slot: ActorSlot): string | null {
    return this.requisitions.tracked(slot);
  }

  /** Next Requisition read-out of `slot` against the shared wallet (price = last evaluated quote). Allocation-free. */
  requisitionReadout(slot: ActorSlot, out: RequisitionReadout): void {
    this.requisitions.readout(slot, this.walletLm, out);
  }

  /**
   * Spot Check range of `slot` in metres (host applies the Finisher Certification `spotCheckRangeM` from the profile;
   * values that are not positive restore the economy.json base range).
   */
  setSpotCheckRange(slot: ActorSlot, rangeM: number): void {
    if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM)) return;
    this.spotRangeM[slot] = rangeM > 0 && Number.isFinite(rangeM) ? rangeM : this.config.spotCheckBaseRangeM;
  }

  spotCheckRangeM(slot: ActorSlot): number {
    return this.spotRangeM[slot] ?? this.config.spotCheckBaseRangeM;
  }

  /**
   * Spot Check from `slot`'s position: the nearest Grimy / Opened plot within the slot's range. False (out.found false)
   * for an inactive slot, a ledger without plot states, or nothing unpolished in range. Read-only; no cooldown (no
   * cooldown value exists in game-data).
   */
  spotCheck(slot: ActorSlot, out: SpotCheckReadout): boolean {
    out.found = false;
    out.plotId = -1;
    out.rangeM = this.spotCheckRangeM(slot);
    const a = this.avatars[slot];
    if (!a?.active) return false;
    const q = plotQueryOf(this.ledger);
    if (q === null) return false;
    const l = Math.sqrt(a.px * a.px + a.py * a.py + a.pz * a.pz);
    if (!(l > 0)) return false;
    return spotCheckNearest(this.world.grid, q.state, a.px / l, a.py / l, a.pz / l, out.rangeM, this.spotScratch, out);
  }

  get wallet(): number {
    return this.walletLm;
  }

  /** FNV-1a 32 over the quantised authoritative state (golden replays, drift checks). Allocation-free. */
  stateHash(): number {
    const h = this.hasher;
    h.reset();
    h.int(this.tickNo);
    h.real(this.walletLm);
    // Owned board levels only (none: nothing hashed), so a shift without board levels hashes as before.
    const bl = this.boardLevels;
    for (let n = 0; n < bl.length; n++) if (bl[n]! > 0) h.int((n << 8) | bl[n]!);
    // Selling state only while it exists (nothing hashed before the first sale, as before selling existed).
    if (this.railshotGrams > 0) h.real(this.railshotGrams);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (this.pourAt[s]! < 0) continue;
      h.int(0x20000 | (s << 8) | (this.pourAt[s]! << 3) | this.pourSlot[s]!);
      h.real(this.pourGrams[s]!);
    }
    if (this.robots.roostCount > 0) h.int(0x30000 | this.robots.roostCount);
    // Robot state only once the shift owns a robot or Nest (nothing hashed before, as before robots existed).
    if (this.robots.dirty) this.robots.hash(h);
    // Logistics only once the shift placed a rail, Puck Former or Field Gate (nothing hashed before).
    // Production / power only once the shift placed a piece (nothing hashed before).
    if (this.production.dirty) this.production.hash(h);
    // Structures only once the shift placed one (nothing hashed before).
    if (this.building.dirty) this.building.hash(h);
    if (this.logistics.dirty) {
      this.logistics.hash(h);
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
        if (this.formerPourAt[s]! >= 0) h.int(0x6d0000 | (s << 8) | this.formerPourAt[s]!);
      }
    }
    if (this.parcelsCollected !== 0) h.int(0x40000 | this.parcelsCollected);
    // Owned suit-gear levels in data order (none: nothing hashed, as before gear could be bought).
    for (let g = 0; g < this.gearIds.length; g++) {
      const level = this.suitGear[this.gearIds[g]!] ?? 0;
      if (level > 0) h.int(0x10000 | (g << 8) | level);
    }
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const a = this.avatars[s]!;
      h.int(a.active ? 1 : 0);
      if (!a.active) continue;
      h.real(a.px);
      h.real(a.py);
      h.real(a.pz);
      h.real(a.vx);
      h.real(a.vy);
      h.real(a.vz);
      h.real(a.fx);
      h.real(a.fy);
      h.real(a.fz);
      h.int(a.moveState | (a.yawFrame << 4) | (a.jumped ? 32 : 0) | (a.jumpCutUsed ? 64 : 0));
      h.int(a.coyoteTicks | (a.jumpBufferTicks << 8) | (a.snapOffTicks << 16));
      h.int(a.hopCharges | (a.hopIntervalTicks << 8) | (a.recoverTicks << 16));
      h.int(a.hopRechargeTicks);
      h.int(a.moveLockTicks | (a.jumpLockTicks << 8));
      const t = this.tools[s]!;
      h.int(t.toolCode | (t.holsterSlot << 8) | (t.swapTicks << 16));
      if (this.holsterMask[s] !== 1 << t.toolCode) h.int(0x50000 | this.holsterMask[s]!);
      const suitBits = this.suitSaveBits(s);
      if (suitBits !== 0) h.int(0x60000 | (s << 8) | suitBits);
      const steepStamps = this.steepPlots?.handStamps[s] ?? 0;
      if (steepStamps !== 0) h.int(0x70000 | (s << 12) | Math.min(steepStamps, 255));
      h.int(t.owned);
      h.int(t.mgAccum);
      h.int(t.detailCooldownMs);
      h.int(
        (t.inContact ? 1 : 0) |
          (t.speedLifted ? 2 : 0) |
          (t.anchorValid ? 4 : 0) |
          (t.nearFullLatched ? 8 : 0) |
          (t.fullLatched ? 16 : 0),
      );
      for (let k = 0; k < t.cellGrams.length; k++) h.int(t.cellGrams[k]!);
      h.real(t.headX);
      h.real(t.headY);
      h.real(t.headZ);
    }
    // Cargo only when any exists, so a shift without pucks hashes as before.
    const c = this.cargo;
    for (let i = 0; i < c.capacity; i++) {
      if (c.state[i] === CARGO_FREE) continue;
      h.int(i | (c.state[i]! << 16) | ((c.carriedBy[i]! + 1) << 20) | ((c.owner[i]! + 1) << 24));
      h.int(c.entityId[i]!);
      h.int(c.grams[i]!);
      h.int(c.count[i]!);
      h.real(c.px[i]!);
      h.real(c.py[i]!);
      h.real(c.pz[i]!);
      h.real(c.vx[i]!);
      h.real(c.vy[i]!);
      h.real(c.vz[i]!);
    }
    // Vehicles only once the shift has bought one or moved off the default Motor Pools, so a shift without them hashes
    // as before; vehicles out always count.
    if (this.vehicles.dirty || this.vehicles.store.activeCount() > 0) this.vehicles.hash(h);
    // World travel / exploration only fold in state once any exists (nothing without `worldContent`).
    this.travel?.hash(h);
    this.strayCargo?.hash(h);
    this.survey?.hash(h);
    return h.value;
  }

  // ---- Checkpoints (host calls between ticks; never on the tick path) ------------------------------------------------

  /**
   * Captures the sim-owned save sections (META and PLAYERS bodies, see ./checkpoint) of the current state: tick,
   * wallet, Standard Issue and Repeat Requisition counts, suit gear, and for every joined actor the full avatar, tool,
   * Holster, Dust Cell and input state. Call between ticks. The dust ledger is not included (DustLedgerPort owner).
   */
  captureCheckpoint(): SimCheckpoint {
    const cfg = this.config;
    const gearKeys: Record<string, number> = {
      ...this.suitGear,
      ...this.trees.writeRecord(this.board.toRecord(this.boardLevels)),
      ...(this.robots.roostCount > 0 ? { [ROOST_ITEM_ID]: this.robots.roostCount } : {}),
      ...this.robots.captureKeys(),
      ...this.logistics.captureKeys(),
      ...this.production.captureKeys(),
      ...(this.parcelsCollected !== 0 ? { [NEAR_PARCEL_SAVE_KEY]: this.parcelsCollected } : {}),
      ...this.announcedRecord(),
      ...this.holsterRecord(),
      ...this.vehicles.captureKeys(),
      ...this.worldRecord(),
      ...this.shineMeter.captureKeys(),
      ...this.social.captureKeys(this.tempPerms),
      ...this.ending.captureKeys(),
      ...this.beaconKeys(),
      ...this.beaconRun.captureKeys(),
      ...this.breakRoom.captureKeys(),
      ...this.brightsideKeys(),
      ...this.brightside.captureDayKeys(),
    };
    // Structures take the META room the other sections leave.
    if (this.building.count > 0)
      Object.assign(
        gearKeys,
        this.building.captureKeys(checkpointMetaFreeKeys(cfg, gearKeys, SIM_CHECKPOINT_WIDE_MAX_GEAR_KEY_BYTES)),
      );
    const meta = encodeCheckpointMeta(cfg, {
      tick: this.tickNo,
      dayPhase: DAY_PHASES.indexOf(this.dayPhase),
      // Fees held by travel in progress go back into the saved wallet (restore drops the windup / hold).
      walletLm: this.walletLm + (this.travel?.heldFeesLm() ?? 0),
      standardIssueOwned: this.standardIssueOwned,
      copiesBought: this.copiesBought,
      suitGear: gearKeys,
    });
    let count = 0;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) if (this.avatars[s]!.active) count++;
    const w = new CheckpointWriter(simCheckpointPlayersBytes(count, cfg.tools.length));
    w.u8(count);
    w.u8(cfg.tools.length);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const a = this.avatars[s]!;
      if (!a.active) continue;
      writeCheckpointPlayer(w, s, a, this.tools[s]!, this.inputs[s]!, this.infos[s]!.lampOn);
    }
    return {
      metaVersion: meta.version,
      meta: meta.bytes,
      playersVersion: SIM_CHECKPOINT_PLAYERS_VERSION,
      players: w.finish(),
      pucksVersion: SIM_CHECKPOINT_PUCKS_VERSION,
      pucks: encodeCheckpointPucks(this.cargo),
      ...(this.building.count > 0
        ? {
            structuresVersion: SIM_CHECKPOINT_STRUCTURES_VERSION,
            structures: encodeCheckpointStructures(this.building.captureSection()),
          }
        : {}),
    };
  }

  /**
   * Restores a checkpoint captured by `captureCheckpoint` (same tick rate and tool table). Join the actors first
   * (`addActor`), then call this between ticks: each record replaces the state of the joined actor in its slot;
   * records of slots nobody joined are skipped and counted; joined actors without a record keep their state.
   *
   * The input is untrusted: it is fully decoded and validated before anything changes, so a rejected checkpoint
   * (returned with `ok: false` and counted in `counters.restoresRejected`, never thrown) leaves the sim untouched.
   * A restored sim continues exactly like the one that was saved, given the same inputs and the same dust ledger.
   */
  restoreCheckpoint(checkpoint: SimCheckpoint): SimRestoreResult {
    const cfg = this.config;
    const tally = new CheckpointTally();
    const raw = checkpoint as Partial<SimCheckpoint> | null | undefined;
    const meta = raw?.meta;
    const players = raw?.players;
    if (!(meta instanceof Uint8Array) || !(players instanceof Uint8Array)) {
      return this.rejectRestore(new CheckpointFail("malformed", "checkpoint"));
    }
    const metaVersion = raw?.metaVersion;
    if (!isMetaVersion(metaVersion)) {
      return this.rejectRestore(new CheckpointFail("unsupported_version", "metaVersion"));
    }
    if (raw?.playersVersion !== SIM_CHECKPOINT_PLAYERS_VERSION) {
      return this.rejectRestore(new CheckpointFail("unsupported_version", "playersVersion"));
    }
    if (meta.length > metaMaxBytes(metaVersion)) return this.rejectRestore(new CheckpointFail("oversize", "meta"));
    if (players.length > SIM_CHECKPOINT_PLAYERS_MAX_BYTES) {
      return this.rejectRestore(new CheckpointFail("oversize", "players"));
    }

    // Decode and validate everything first.
    const m = decodeCheckpointMeta(meta, metaVersion);
    if (m instanceof CheckpointFail) return this.rejectRestore(m);
    const gear: Record<string, number> = {};
    const metaFail = validateCheckpointMeta(m, cfg, this.gearMaxLevel, gear, tally);
    if (metaFail) return this.rejectRestore(metaFail);
    const records = decodeCheckpointPlayers(players, cfg.tools.length);
    if (records instanceof CheckpointFail) return this.rejectRestore(records);
    const standardIssueOwned = m.standardIssueOwned | this.freeToolMask;
    const cellLevel = new Uint8Array(cfg.tools.length);
    for (let k = 0; k < cellLevel.length; k++) cellLevel[k] = gear[this.cellLevelKeys[k]!] ?? 0;
    const hopMaxCharges = this.hopMaxChargesOf(gear);
    const ctx = { cfg, limits: this.checkpointLimits, standardIssueOwned, hopMaxCharges, cellLevel };
    for (const p of records) {
      const fail = validateCheckpointPlayer(p, ctx, tally);
      if (fail) return this.rejectRestore(fail);
    }

    // Pucks (optional section: older checkpoints have none).
    let cargo: CargoStore;
    if (raw.pucks === undefined) cargo = new CargoStore(cfg);
    else {
      if (raw.pucksVersion !== SIM_CHECKPOINT_PUCKS_VERSION) {
        return this.rejectRestore(new CheckpointFail("unsupported_version", "pucksVersion"));
      }
      if (!(raw.pucks instanceof Uint8Array)) return this.rejectRestore(new CheckpointFail("malformed", "pucks"));
      const active = this.avatars.map((x) => x.active);
      const decoded = decodeCheckpointPucks(cfg, raw.pucks, active);
      if (decoded instanceof CheckpointFail) return this.rejectRestore(decoded);
      cargo = decoded;
    }

    // Structures (optional section; the META copy is the fallback).
    let structures: ReturnType<typeof decodeCheckpointStructures> = null;
    if (raw.structures !== undefined) {
      if (raw.structuresVersion !== SIM_CHECKPOINT_STRUCTURES_VERSION) {
        return this.rejectRestore(new CheckpointFail("unsupported_version", "structuresVersion"));
      }
      structures = decodeCheckpointStructures(raw.structures);
      if (structures === null) return this.rejectRestore(new CheckpointFail("malformed", "structures"));
    }

    // Commit.
    this.tickNo = m.tick;
    this.walletLm = m.walletLm;
    this.standardIssueOwned = standardIssueOwned;
    this.copiesBought.set(m.copiesBought);
    this.boardLevels.fill(0);
    const savedRoosts = gear[ROOST_ITEM_ID] ?? 0;
    delete gear[ROOST_ITEM_ID];
    const sd = this.spawnDir;
    this.robots.restoreKeys(gear, savedRoosts, this.world.grid.plotAt(sd), this.robotHost);
    // Logistics: robot homes first (feeder records name them), then the record stream replays the placements.
    {
      const d = this.fieldDirScratch;
      const R = this.robots;
      for (let k = 0; k < R.roostCount; k++) {
        if (R.homeDir(ROBOT_STRUCTURE_ID_BASE + k, d)) {
          this.logistics.homePlaced(
            ROBOT_STRUCTURE_ID_BASE + k,
            SRC_ROOST,
            d.x,
            d.y,
            d.z,
            2,
            m.tick,
            this.logisticsHost,
          );
        }
      }
      for (let k = 0; k < R.nestCount; k++) {
        const sid = ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + k;
        if (R.homeDir(sid, d)) this.logistics.homePlaced(sid, SRC_NEST, d.x, d.y, d.z, 2, m.tick, this.logisticsHost);
      }
      this.logistics.restoreKeys(gear, m.tick);
      this.formerPourAt.fill(-1);
      this.formerPourGrams.fill(0);
      if (this.logistics.fieldGateCount > 0) R.refreshChutes(this.robotHost);
    }
    // Production after logistics: machines re-register their hopper sinks / output sources on the restored rails.
    this.production.restoreKeys(gear, this.world.ground);
    this.building.restoreKeys(gear, this.world.grid);
    if (structures !== null) this.building.restoreSection(structures, this.world.grid);
    this.parcelsCollected = gear[NEAR_PARCEL_SAVE_KEY] ?? 0;
    delete gear[NEAR_PARCEL_SAVE_KEY];
    this.vehicles.restoreKeys(gear);
    this.restoreWorldRecord(gear);
    this.shineMeter.restoreKeys(gear);
    const savedPerms = this.social.restoreKeys(gear);
    if (savedPerms !== null) this.setTempPermissions(savedPerms);
    this.ending.restoreKeys(gear);
    this.restoreBeaconKeys(gear);
    this.beaconRun.restoreKeys(gear, cfg.tickHz);
    this.breakRoom.restoreKeys(gear);
    this.restoreBrightsideKeys(gear);
    this.brightside.restoreDayKeys(gear);
    this.convoy.resetRuntime();
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const key = `${ACHIEVEMENT_SAVE_KEY_PREFIX}${s}`;
      this.achievements.setAnnouncedMask(s, gear[key] ?? 0);
      delete gear[key];
      const hk = `${HOLSTER_SAVE_KEY_PREFIX}${s}`;
      this.holsterMask[s] = gear[hk] ?? 0;
      delete gear[hk];
    }
    this.trees.restore(gear);
    for (const it of this.trees.items) delete gear[it.id];
    for (const key of Object.keys(gear)) {
      const n = this.board.indexOf(key);
      if (n < 0) continue;
      this.boardLevels[n] = gear[key]!;
      delete gear[key];
    }
    this.refreshBoardEffects();
    this.shineNext = this.shineMilestoneIndexFor(this.shinePolished);
    this.suitGear = gear;
    this.suit.reset();
    // Suit power is transient: a restored shift starts every wearer full (forgiving; nothing to save).
    this.suitPower.reset();
    this.micrometeor.reset();
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const bits = this.restoredSuitBits[s]!;
      if ((bits & 2) !== 0 && cfg.ballast !== null) this.suit.ballastOn[s] = 1;
      if ((bits & 4) !== 0) this.suit.visorOn[s] = 1;
    }
    this.purchaseGuard.reset();
    // Pours restart from the restored buttons (E still held); the Railshot counter and remainders are not saved.
    this.pourAt.fill(-1);
    this.pourGrams.fill(0);
    this.pourLm.fill(0);
    this.saleRemMicro.fill(0);
    this.railshotGrams = 0;
    this.dayPhase = DAY_PHASES[m.dayPhase]!;
    this.strokes = 0;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      // Derived from the restored gear and Standard Issue set, for every slot (restored or not).
      const a = this.avatars[s]!;
      const hopMaxNow = this.hopMaxChargesOf(gear);
      a.hopMaxCharges = hopMaxNow;
      if (a.hopCharges > hopMaxNow) a.hopCharges = hopMaxNow;
      const t = this.tools[s]!;
      t.cellLevel.set(cellLevel);
      t.owned |= standardIssueOwned;
    }
    this.cargo = cargo;
    // Loose units an older save left inside the base walls come out of them.
    clearLooseOfShell(cfg, cargo, this.world.ground);
    let restored = 0;
    let skipped = 0;
    for (const p of records) {
      const a = this.avatars[p.slot]!;
      if (!a.active) {
        skipped++;
        continue;
      }
      copyAvatarState(p.avatar, a);
      copyToolState(p.tool, this.tools[p.slot]!);
      const inp = this.inputs[p.slot]!;
      inp.seq = p.seq;
      inp.moveX = p.moveX;
      inp.moveY = p.moveY;
      inp.yaw = p.yaw;
      inp.pitch = p.pitch;
      inp.buttons = p.buttons;
      inp.toolParam = p.toolParam;
      inp.prevButtons = p.prevButtons;
      this.infos[p.slot]!.lampOn = p.lampOn;
      restored++;
    }
    // Saved holsters are untrusted: keep only owned cleaning tools, the equipped one included, within the size.
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) this.normalizeHolster(s, this.holsterMask[s]!);
    for (const t of this.tools) this.applyCellLevels(t);
    return {
      ok: true,
      code: "ok",
      detail: "",
      tick: this.tickNo,
      restoredActors: restored,
      skippedRecords: skipped,
      clampedValues: tally.clamped,
      ignoredGearKeys: tally.ignoredGear,
    };
  }

  private rejectRestore(fail: CheckpointFail): SimRestoreResult {
    this.counters.restoresRejected++;
    return {
      ok: false,
      code: fail.code,
      detail: fail.detail,
      tick: this.tickNo,
      restoredActors: 0,
      skippedRecords: 0,
      clampedValues: 0,
      ignoredGearKeys: 0,
    };
  }

  private hopMaxChargesOf(gear: Readonly<Record<string, number>>): number {
    const base = this.config.hopBurstsByLevel[gear["gear.hop_pack"] ?? 0] ?? 0;
    return base > 0 ? base + this.mods.hopBonusBursts : 0;
  }

  // ---- Internals ----------------------------------------------------------------------------------------------------

  private stepActor(s: number, a: AvatarState, night: boolean, tick: number): void {
    const cfg = this.config;
    const inp = this.inputs[s]!;
    const t = this.tools[s]!;
    const b = inp.buttons;
    const pressed = b & ~inp.prevButtons;
    const released = inp.prevButtons & ~b;
    const M = INPUT_BUTTON_MASK;

    // Riding a vehicle: the avatar rides its seat / the handle (no walking, no tool); the vehicle step reads the intent.
    const riding = this.vehicles.riding[s]!;
    if (riding >= 0) {
      if (this.vehicles.driving[s]! >= 0) this.stepDriver(s, riding, pressed, tick);
      else this.stepPassenger(s, pressed, tick);
      inp.prevButtons = b;
      return;
    }

    // Holster cycling and swap timer.
    if (t.swapTicks > 0) t.swapTicks--;
    if (pressed & M.holsterNext) this.cycleHolster(s, 1);
    if (pressed & M.holsterPrev) this.cycleHolster(s, -1);
    if (pressed & M.lampCycle) {
      // Lamp cycle: off -> Crown Lamp -> Lowlight Visor -> off (a gear not owned is skipped).
      const info = this.infos[s]!;
      const mode = this.suit.cycleLamp(
        s,
        info.lampOn,
        (this.suitGear["gear.crown_lamp"] ?? 0) > 0,
        (this.suitGear["gear.lowlight_visor"] ?? 0) > 0,
      );
      info.lampOn = mode === 1;
    }
    if (pressed & M.ballast)
      this.suit.toggleBallast(s, (this.suitGear["gear.ballast_soles"] ?? 0) > 0, this.suit.comfort[s] === 1);
    // Board and suit modifiers the movement step reads (defaults leave the plain lunar behaviour unchanged).
    const mods = this.mods;
    a.jumpMult = mods.jumpMult;
    a.hopRechargeNeed = mods.hopRechargeNeed;
    a.ballastOn = this.suit.ballastOn[s] === 1;

    const tools = this.mToolRateNeutral[s] === 1 ? this.mods.tools : this.toolsOf(s);
    const tool = tools[t.toolCode]!;
    const canWork = tool.cleans && t.swapTicks === 0 && a.moveLockTicks === 0;
    t.detailing = canWork && tool.detailing && (b & M.toolSecondary) !== 0;
    t.sweeping = canWork && !t.detailing && (b & M.toolPrimary) !== 0;
    t.laneLocked = t.sweeping && (b & M.laneLock) !== 0;
    if (t.laneLocked) t.laneAngle = turnToRadians(inp.yaw);

    // Movement intent. Doubles go straight into the intent's double fields: a double local reassigned across a branch
    // (or picked by a ternary) is a phi, which Maglev boxes into a fresh HeapNumber per actor-tick (Pass 6 alloc guard:
    // ~105 B/tick while stepActor ran in Maglev).
    const mi = this.intent;
    const mx = inp.moveX / INPUT_AXIS_MAX;
    const my = inp.moveY / INPUT_AXIS_MAX;
    const ml = Math.sqrt(mx * mx + my * my);
    mi.moveX = mx;
    mi.moveY = my;
    if (ml > 1) {
      mi.moveX = mx / ml;
      mi.moveY = my / ml;
    }
    mi.yaw = inp.yaw;
    mi.jumpPressed = (pressed & M.jump) !== 0;
    mi.jumpHeld = (b & M.jump) !== 0;
    mi.jumpReleased = (released & M.jump) !== 0;
    mi.hopPressed = (pressed & M.hopPack) !== 0;
    mi.lope = (b & M.lope) !== 0;
    mi.descend = (b & M.descend) !== 0;
    mi.sweeping = t.sweeping || t.detailing;
    mi.faceAim = t.sweeping || t.detailing;
    if (t.detailing) mi.speedMult = cfg.toolFeel.detailingSpeedMult;
    else if (t.laneLocked) mi.speedMult = tool.laneLockBonus;
    else mi.speedMult = 1;
    mi.speedMult *= mods.moveSpeedMult;
    // Suit brownout (M4-07): branch-free x1 / x brownoutSpeedMult (bit-identical while not browned out).
    mi.speedMult *= this.brownoutPick[this.suitPower.brownout[s]!]!;
    // Lope Training (member Benefit): Lope only.
    if (mi.lope) mi.speedMult *= this.mLope[s]!;
    // Steep rule (game-feel section 2.3): sweeping on ground steeper than world.steepSlopeDeg runs at the tool's
    // Steep multiplier (x0.6; 1.0 with Sure Footing or Charge: no probe then). The plot class is not in the sim, so
    // the local slope at the feet (same probe as stepAvatar, before the move) stands in for "Steep plot".
    // The probe also runs (read-only) until the slot's one `plot.steep_entered` announcement went out.
    this.steepNow = false;
    if (t.sweeping && (tool.steepSweepMult !== 1 || (this.onboardingSent[s]! & STEEP_SENT_BIT) === 0)) {
      // With the bake's Steep classification the plot underfoot decides (M2 Steep plot rule); else the slope probe.
      const sp = this.steepPlots;
      let steep: boolean;
      if (sp !== null) steep = sp.underfoot(s, a, this.world.grid);
      else {
        groundSlopeTan(a, cfg, this.world.ground, this.slopeOut);
        steep = this.slopeOut[0]! > cfg.tanSteepSlope;
      }
      // Branch-free pick (x1 or x the Steep multiplier, bit-identical): the first steep tick of a run otherwise hit a
      // cold multiply, deoptimised stepActor and boxed doubles in the lower tiers until re-optimisation (alloc guard).
      const pick = this.steepPick;
      pick[0] = 1;
      pick[1] = tool.steepSweepMult;
      mi.speedMult *= pick[steep ? 1 : 0]!;
      this.steepNow = steep;
    }
    stepAvatar(a, mi, cfg, this.world.ground);

    // Tool head and stroke.
    const ti = this.toolInput as { seq: number; toolParam: number; night: boolean; lampLevel: number };
    ti.seq = inp.seq;
    ti.toolParam = inp.toolParam;
    ti.night = night;
    ti.lampLevel = this.suit.nightReliefLevel(s, this.infos[s]!.lampOn, this.suitGear["gear.crown_lamp"] ?? 0);
    const out = this.scratchStroke;
    if (stepToolHead(a, t, ti as ToolTickInput, cfg, this.world.ground, this.world.grid, tick, s, out, tools)) {
      this.acceptStroke(s, t, out, tick);
    }
    this.stepActorCargo(s, a, t, b, pressed, released, inp.yaw, tick);
    this.stepPour(s, a, t, b, tick);
    if (this.logistics.formerCount > 0) this.stepFormerPour(s, a, t, b, tick);
    if ((pressed & (M.interact | M.seatSwitch)) !== 0) this.onFootVehicleKeys(s, a, t, pressed, tick);
    inp.prevButtons = b;
  }

  /**
   * One tick of slot `s`'s suit power, after stepActor (kept out of stepActor so its optimised code is untouched);
   * emits `suit.warning` for each crossing (rare). Integer input axes only; still = no stick, no tool, no jump, grounded.
   */
  private stepSuitPower(s: number, a: AvatarState, tick: number): void {
    const sp = this.suitPower;
    const p = sp.tuning;
    if (p === null) return;
    const inp = this.inputs[s]!;
    const b = inp.buttons;
    const t = this.tools[s]!;
    const M = INPUT_BUTTON_MASK;
    let activity = SUIT_ACT_WALK;
    let loping = false;
    let toolOn = false;
    if (this.vehicles.riding[s]! >= 0) activity = SUIT_ACT_RIDING;
    else {
      const moving =
        inp.moveX > SUIT_STICK_DEAD ||
        inp.moveX < -SUIT_STICK_DEAD ||
        inp.moveY > SUIT_STICK_DEAD ||
        inp.moveY < -SUIT_STICK_DEAD;
      toolOn = t.sweeping || t.detailing;
      loping = moving && (b & M.lope) !== 0;
      if (!moving && !toolOn && (b & M.jump) === 0 && a.moveState === MOVE_GROUNDED) activity = SUIT_ACT_STILL;
    }
    sp.step(s, activity, this.atOutpost(a), loping, toolOn);
    this.emitSuitEvents(s, tick);
  }

  /** Room-wide micrometeor schedule: announces / starts / ends a shower (rare events). */
  private stepMicrometeor(tick: number): void {
    const mm = this.micrometeor;
    if (mm.tuning === null) return;
    mm.step(tick);
    if (mm.event === MM_EV_INCOMING) {
      this.emit("hazard.shower", {
        tick: tick as Tick,
        kind: "micrometeor",
        phase: "incoming",
        leadS: mm.tuning.warnS,
      });
    } else if (mm.event === MM_EV_STARTED) {
      this.emit("hazard.shower", { tick: tick as Tick, kind: "micrometeor", phase: "started", leadS: 0 });
    } else if (mm.event === MM_EV_ENDED) {
      this.emit("hazard.shower", { tick: tick as Tick, kind: "micrometeor", phase: "ended", leadS: 0 });
    }
  }

  /** One exposed wearer's impact check during a shower (sheltered at an Outpost or in a vehicle seat). */
  private stepMicrometeorHit(s: number, a: AvatarState, tick: number): void {
    const mm = this.micrometeor;
    const m = mm.tuning;
    if (m === null || !mm.hitDue(s, tick)) return;
    if (this.vehicles.riding[s]! >= 0 || this.atOutpost(a)) return;
    if (!this.suitPower.hit(s, m.hitDrainUnits, m.hitFloorUnits)) return;
    this.emit("hazard.impact", {
      tick: tick as Tick,
      actorSlot: s as ActorSlot,
      kind: "micrometeor",
      powerPct: Math.floor((this.suitPower.power[s]! * 100) / SUIT_POWER_FULL),
    });
    this.emitSuitEvents(s, tick);
  }

  /** Turns the last SuitPower step / hit crossings into `suit.warning` events. */
  private emitSuitEvents(s: number, tick: number): void {
    const sp = this.suitPower;
    const p = sp.tuning;
    if (p === null) return;
    for (let i = 0; i < sp.eventCount; i++) {
      const code = sp.events[i]!;
      if (code >= SUIT_EV_LOW_BASE) {
        const level = code - SUIT_EV_LOW_BASE;
        this.emit("suit.warning", {
          tick: tick as Tick,
          actorSlot: s as ActorSlot,
          kind: "low",
          level,
          thresholdPct: this.brownoutWarnPcts[level]!,
        });
      } else if (code === SUIT_EV_BROWNOUT) {
        this.emit("suit.warning", {
          tick: tick as Tick,
          actorSlot: s as ActorSlot,
          kind: "brownout",
          level: -1,
          thresholdPct: 0,
        });
      } else if (code === SUIT_EV_RESTORED) {
        this.emit("suit.warning", {
          tick: tick as Tick,
          actorSlot: s as ActorSlot,
          kind: "restored",
          level: -1,
          thresholdPct: p.brownoutClearPct,
        });
      }
    }
  }

  /** Avatar within the suit-power Outpost radius (cos of the arc angle, no double argument passing) of any pad. */
  private atOutpost(a: AvatarState): boolean {
    const p = this.suitPower.tuning;
    if (p === null) return false;
    const os = this.outposts;
    for (let k = 0; k < os.length; k++) {
      const o = os[k]!;
      if (a.px * o.x + a.py * o.y + a.pz * o.z >= p.outpostMinDot * Math.sqrt(a.px * a.px + a.py * a.py + a.pz * a.pz))
        return true;
    }
    return false;
  }

  /** On foot: `interact` sits down at a Trundle handle within reach, `seatSwitch` calls / returns it at the Motor Pool. */
  private onFootVehicleKeys(s: number, a: AvatarState, t: ToolState, pressed: number, tick: number): void {
    const M = INPUT_BUTTON_MASK;
    if ((pressed & M.interact) !== 0 && this.pourAt[s]! < 0) {
      const role = this.infos[s]!.role;
      const shared = role !== "temp" || this.tempPerms.tempCanDriveShared;
      if (this.vehicles.tryEnter(s, a.px, a.py, a.pz, shared, tick, this.vehicleHost)) {
        t.sweeping = t.detailing = t.wasActive = t.inContact = t.anchorValid = false;
        t.laneLocked = false;
        return;
      }
    }
    if ((pressed & M.seatSwitch) !== 0) {
      this.vehicles.callOrReturn(s, a.px, a.py, a.pz, a.fx, a.fy, a.fz, tick, this.vehicleHost);
    }
  }

  /** Leaves the seat (refused while airborne) and steps out at the seat's exit spot. Null on success. */
  private dismountActor(s: number, tick: number): VehicleRejectReason | null {
    const h = this.handleTmp;
    const hasExit = this.vehicles.exitPoint(s, this.world.ground, h);
    const r = this.vehicles.dismount(s, tick, this.vehicleHost);
    if (r === null && hasExit) {
      const a = this.avatars[s]!;
      a.px = h[0]!;
      a.py = h[1]!;
      a.pz = h[2]!;
      a.vx = a.vy = a.vz = 0;
      a.moveState = MOVE_GROUNDED;
      a.heightAboveGround = 0;
    }
    return r;
  }

  /** One tick of a passenger: `interact` steps out, `seatSwitch` moves to the next free seat. */
  private stepPassenger(s: number, pressed: number, tick: number): void {
    if ((pressed & INPUT_BUTTON_MASK.interact) !== 0) this.dismountActor(s, tick);
    else if ((pressed & INPUT_BUTTON_MASK.seatSwitch) !== 0) this.vehicles.nextSeat(s, tick);
  }

  /** One tick of a seated driver: the exit button lets go, otherwise the input becomes the vehicle's intent. */
  private stepDriver(s: number, vehicleIndex: number, pressed: number, tick: number): void {
    const inp = this.inputs[s]!;
    if ((pressed & INPUT_BUTTON_MASK.interact) !== 0) {
      if (this.dismountActor(s, tick) === null) return;
    }
    if ((pressed & INPUT_BUTTON_MASK.seatSwitch) !== 0) this.vehicles.driverCargo(s, tick, this.vehicleHost);
    this.vehicles.driverIntent(
      vehicleIndex,
      inp.moveX,
      inp.moveY,
      inp.buttons,
      inp.prevButtons,
      this.mVehSpeed[s]!,
      this.mBoostCap[s]!,
    );
    // The driver's own Crown Lamp still relieves the night penalty of the vehicle's strokes (progression night factor).
    this.vehicles.driverRelief[s] = this.suit.driverRelief(
      s,
      this.infos[s]!.lampOn,
      this.suitGear["gear.crown_lamp"] ?? 0,
    );
  }

  private acceptStroke(s: number, t: ToolState, st: MutableStroke, tick: number): void {
    const cfg = this.config;
    const tool = this.mods.tools[t.toolCode]!;
    const cap = actorCellCap(cfg, t, t.toolCode);
    const cell = t.cellGrams[t.toolCode]!;
    if (cell >= cap) {
      t.rejectedFull++;
      this.counters.strokesCellFull++;
      return;
    }
    if (this.strokes >= this.strokePool.length) return; // cannot happen: <= 1 stroke per actor per tick
    const rec = this.strokePool[this.strokes++]!;
    copyStroke(st, rec);
    const res = this.applyResult;
    res.clear();
    // A stroke centred on an Empty plot (the home base's floor) still sweeps the dusty plots it reaches: the ledger skips
    // Empty plots one by one. Only a stroke that removed nothing from an Empty anchor is dropped (no event, no record).
    this.ledger.applyStroke(rec, res);
    if (res.plotCount === 0 && this.ledger.isEmptyPlot(st.anchor)) {
      this.strokes--;
      this.counters.strokesEmptyPlot++;
      return;
    }
    t.mgAccum += res.milligrams;
    const grams = Math.floor(t.mgAccum / 1000);
    t.mgAccum -= grams * 1000;
    if (grams <= 0) {
      this.drainPlotEvents(tool.charge, tick);
      return;
    }
    const added = Math.min(grams, cap - cell);
    const after = cell + added;
    t.cellGrams[t.toolCode] = after;
    this.achievements.add(s, ACH_STAT_STROKES, 1);
    // Event payloads are fresh objects (hosts may queue them), so they are the only allocation of a stroke; skip them
    // when nobody listens. plotIds is sized exactly (push from [] would grow a 17-slot backing store).
    const listening = this.listeners.length > 0;
    if (listening) {
      const n = res.plotCount;
      const plotIds = new Array<PlotId>(n);
      for (let k = 0; k < n; k++) plotIds[k] = res.plotIds[k]! as PlotId;
      this.emit("dust.collected", {
        tick: tick as Tick,
        actorSlot: s,
        grams: added,
        plotIds,
        cellGrams: after,
        cellCapGrams: cap,
      });
    }
    if (this.mods.overflowFormer && after >= cap) this.overflowBand(s, t, tick);
    // Steep onboarding (once per slot). Every test runs on each stroke and the bit is or-ed in unconditionally, so the
    // first steep stroke of a run executes no cold code (that deoptimised acceptStroke; alloc guard).
    const steepFirst = res.plotCount > 0 && (this.onboardingSent[s]! & STEEP_SENT_BIT) === 0 && this.steepNow;
    this.onboardingSent[s] = this.onboardingSent[s]! | (steepFirst ? STEEP_SENT_BIT : 0);
    if (steepFirst && listening)
      this.emit("plot.steep_entered", { tick: tick as Tick, actorSlot: s, plotId: res.plotIds[0]! as PlotId });
    if (this.stepFirstStroke >= 0 && (this.onboardingSent[s]! & 1) === 0) {
      for (let k = 0, n = res.plotCount; k < n; k++) {
        if (this.isApronPlot(res.plotIds[k]!)) {
          this.completeStep(s, this.stepFirstStroke, 1, tick);
          break;
        }
      }
    }
    if (!t.nearFullLatched && after >= cap * this.config.toolFeel.cellNearFullFrac) {
      t.nearFullLatched = true;
      this.emit("cell.near_full", {
        tick: tick as Tick,
        actorSlot: s,
        toolId: tool.id,
        cellGrams: after,
        cellCapGrams: cap,
      });
    }
    if (!t.fullLatched && after >= cap) {
      t.fullLatched = true;
      this.emit("cell.full", {
        tick: tick as Tick,
        actorSlot: s,
        toolId: tool.id,
        cellCapGrams: cap,
        pourPointBearingDeg: null,
      });
    }
    this.drainPlotEvents(tool.charge, tick);
  }

  /**
   * Reads and empties the ledger's Opened / Polished queues after one applied stroke: `plot.opened`, then for every
   * Polished plot the Inspector's Stamp (Lumens into the shift wallet) and `plot.polished`. Called once per stroke,
   * so `chargeFinish` is the trait of the tool whose stroke removed the last dust. The payout never depends on a
   * listener; only the event objects do.
   */
  private drainPlotEvents(chargeFinish: boolean, tick: number): void {
    const q = this.plotEvents;
    if (q === null) return;
    const opened = q.openedQueueCount;
    if (opened > 0) {
      this.counters.plotsOpened += opened;
      if (this.listeners.length > 0) {
        for (let k = 0; k < opened; k++) {
          const plot = q.openedPlotAt(k);
          this.emit("plot.opened", {
            tick: tick as Tick,
            plotId: plot as PlotId,
            creditedSlot: this.leadingSlot(q, plot),
          });
        }
      }
      q.clearOpenedQueue();
    }
    const polished = q.polishedQueueCount;
    if (polished === 0) return;
    const input = this.stampInput as { -readonly [K in keyof StampInput]: StampInput[K] };
    // Stamp Premium and Golden Handshake come from the shift's Promotions Board levels.
    input.premiumLevel = this.stampPremiumLevel;
    input.premiumOnFlock = this.stampPremiumOnFlock;
    input.chargeFinish = chargeFinish;
    // The ledger has already counted every plot of this stroke; report the counts as they stood after each one.
    // polishedCount counts Polished plots only; Shine (milestones) also counts Empty plots (WDS section 4.2).
    const polishedBefore = q.polishedTotal - polished;
    const shineBefore = q.shinePlots - polished;
    const totalPlots = this.world.grid.count;
    for (let k = 0; k < polished; k++) {
      const plot = q.polishedPlotAt(k);
      const credit = q.polishedCreditAt(k);
      const byPlayer = credit >= 0 && credit < MAX_PLAYERS_PER_ROOM;
      input.playerCredited = byPlayer;
      const baseStampLm = this.unpaidDrain ? 0 : stampPayoutLm(this.config, input);
      // Closing Bonus (Brightside, R6 until Fulfilled); exactly the baseline value while the multiplier is 1.
      const closing = this.brightside.stampMult();
      const stampLm = closing === 1 ? baseStampLm : Math.round(baseStampLm * closing);
      this.walletLm += stampLm;
      if (stampLm > baseStampLm && this.listeners.length > 0) {
        this.emit("closing_bonus.paid", {
          tick: tick as Tick,
          plotId: plot as PlotId,
          creditedSlot: byPlayer ? credit : null,
          bonusLm: stampLm - baseStampLm,
          mult: closing,
        });
      }
      this.counters.plotsPolished++;
      this.shineMeter.credit(byPlayer ? credit : -1);
      if (byPlayer) {
        this.achievements.add(credit, ACH_STAT_PLOTS_POLISHED, 1);
        this.steepPlots?.noteStamp(credit, plot);
      }
      this.emit("plot.polished", {
        tick: tick as Tick,
        plotId: plot as PlotId,
        credit: byPlayer ? "player" : "flock",
        creditedSlot: byPlayer ? credit : null,
        stampLm,
        charged: stampIsCharged(input),
        polishedCount: polishedBefore + k + 1,
      });
      if (byPlayer && this.stepPolish >= 0 && this.isApronPlot(plot))
        this.completeStep(credit, this.stepPolish, 2, tick);
      const shine = shineBefore + k + 1;
      while (this.shineNext < this.shineThresholds.length && shine >= this.shineThresholds[this.shineNext]!) {
        this.emit("shine.milestone", {
          tick: tick as Tick,
          pct: this.shinePcts[this.shineNext]!,
          polishedCount: polishedBefore + k + 1,
          totalPlots,
        });
        this.brightside.milestone(this.shinePcts[this.shineNext]!, tick, this.brightsideHost);
        if (this.shinePcts[this.shineNext] === 100) this.ending.fulfil(tick, shine, this.endingHost);
        this.shineNext++;
      }
    }
    q.clearPolishedQueue();
  }

  /** Re-derives the Stamp inputs from the board levels (construction, restore). */
  private refreshBoardEffects(): void {
    const lv = this.boardLevels;
    this.stampPremiumLevel = Math.max(0, Math.floor(this.board.stat(lv, STAT_STAMP_PREMIUM_LEVEL, 0)));
    this.stampPremiumOnFlock = this.board.flag(lv, FLAG_GOLDEN_HANDSHAKE_CREDIT);
    const max = this.config.cellLevelMult.length;
    for (let k = 0; k < this.boardCellLevel.length; k++) {
      const v = Math.floor(this.board.stat(lv, this.cellLevelKeys[k]!, 0));
      this.boardCellLevel[k] = v < 0 ? 0 : v > max ? max : v;
    }
    this.cellCapBonus = Math.max(0, this.board.stat(lv, STAT_CELL_CAPACITY_BONUS, 0));
    this.purchaseDiscountFrac = Math.max(0, this.board.stat(lv, STAT_PURCHASE_DISCOUNT_FRAC, 0));
    this.payoutMult = 1 + Math.max(0, this.board.stat(lv, STAT_PAYOUT_BONUS, 0));
    const pourMult = this.board.stat(lv, STAT_POUR_TIME_MULT, 1);
    this.pourTimeMult = pourMult > 0 ? pourMult : 1;
    for (const t of this.tools) this.applyCellLevels(t);
    // Board stats the hot loops read (Technique, Fitness, Haulage), and Second Wind's extra burst.
    this.mods.refresh(lv);
    // Board vehicle stats (Master Stroke width, Second Wind / Smooth Handoff trip time, unload time). The vehicles do
    // not exist yet during the first refresh in the constructor (applied right after they are built).

    if (this.vehicles) {
      this.vehicles.setBoardMods(
        this.mods.vehicleWidthMult,
        this.mods.vehicleTripTimeMult,
        this.mods.vehicleUnloadTimeMult,
      );
      this.applyTreeVehicleMods();
    }
    const hopMax = this.hopMaxChargesOf(this.suitGear);
    for (const a of this.avatars) {
      a.hopMaxCharges = hopMax;
      if (a.hopCharges > hopMax) a.hopCharges = hopMax;
    }
  }

  /**
   * Shine milestones of this grid: one per plot-bonus.json fraction (the pcts of the shine.milestone contract), plus
   * 100 % (Contract Fulfilled, progression section 13) at the full plot count. A fraction becomes the smallest whole
   * number of plots that reaches it, in integer arithmetic (parts per million) so every host agrees.
   */
  private buildShineMilestones(totalPlots: number): void {
    const pcts = SHINE_MILESTONE_PCTS as readonly number[];
    for (const frac of this.config.shineMilestonesFrac) {
      const pct = Math.round(frac * 100);
      if (pct >= 100 || !pcts.includes(pct)) continue;
      const ppm = Math.round(frac * 1_000_000);
      this.shineThresholds.push(Math.max(1, Math.floor((ppm * totalPlots + 999_999) / 1_000_000)));
      this.shinePcts.push(pct as ShineMilestonePct);
    }
    this.shineThresholds.push(totalPlots);
    this.shinePcts.push(100);
  }

  /** Index of the first milestone a Shine numerator of `shine` has not reached (reached ones are not announced). */
  private shineMilestoneIndexFor(shine: number): number {
    let k = 0;
    while (k < this.shineThresholds.length && shine >= this.shineThresholds[k]!) k++;
    return k;
  }

  /** Player slot that removed the most dust from `plot` so far (ties: the lower slot), or null when the shift leads. */
  private leadingSlot(q: DustLedgerPlotEvents, plot: number): number | null {
    let best = -1;
    let bestUnits = 0;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const units = q.contributionOf(plot, s);
      if (units > bestUnits) {
        bestUnits = units;
        best = s;
      }
    }
    return best >= 0 && bestUnits >= q.contributionOf(plot, STROKE_NON_PLAYER_ACTOR_SLOT_MIN) ? best : null;
  }

  /** Empties an actor's Cell (pour / puck systems call this; also used by tests). Returns the grams removed. */
  drainCell(actor: ActorSlot, toolCode?: number): number {
    const t = this.tools[actor]!;
    const code = toolCode ?? t.toolCode;
    const g = t.cellGrams[code] ?? 0;
    t.cellGrams[code] = 0;
    if (code === t.toolCode) relatchCell(this.config, t);
    return g;
  }

  // ---- Cargo (Dust Pucks, Puck Stacks) --------------------------------------------------------------------------------

  /**
   * F: tap forms a puck, holding formHoldTicks bands the Cell (once per press). Q: tap picks up / drops, a longer hold
   * throws on release (charge = held ticks). E while carrying pours the carried unit back into the Cell.
   */
  private stepActorCargo(
    s: number,
    a: AvatarState,
    t: ToolState,
    b: number,
    pressed: number,
    released: number,
    yaw: number,
    tick: number,
  ): void {
    const cfg = this.mods.cargoCfg; // Puck Magnet / Strong Arm applied
    const c = this.cargo;
    const M = INPUT_BUTTON_MASK;
    const hold = cfg.cargo.formHoldTicks;
    const r = this.cargoResult;
    r.clear();
    const ground = this.world.ground;
    if (pressed & M.puckForm) {
      c.formHeld[s] = 0;
      c.formBanded[s] = 0;
    } else if (b & M.puckForm && c.formHeld[s]! >= 0) {
      c.formHeld[s]!++;
      if (c.formHeld[s]! >= hold && c.formBanded[s] === 0) {
        c.formBanded[s] = 1;
        bandCell(cfg, c, a, t, ground, s, tick, r);
      }
    }
    if (released & M.puckForm) {
      if (c.formHeld[s]! >= 0 && c.formBanded[s] === 0) r.formedId = formPuck(cfg, c, a, t, ground, s, tick);
      c.formHeld[s] = -1;
    }
    if (pressed & M.pickupDrop) c.qHeld[s] = 0;
    else if (b & M.pickupDrop && c.qHeld[s]! >= 0) c.qHeld[s]!++;
    if (released & M.pickupDrop && c.qHeld[s]! >= 0) {
      const held = c.qHeld[s]!;
      c.qHeld[s] = -1;
      if (c.carriedCount(s) === 0) r.pickedUpId = pickUp(cfg, c, a, ground, s);
      else if (held < hold) drop(cfg, c, a, ground, s, tick);
      else r.thrownId = throwCarried(this.cargoCfgOf(s), c, a, ground, s, yaw, held, tick);
    }
    if (pressed & M.interact) pourBack(cfg, c, t, s);
    if (this.listeners.length === 0) return;
    const T = tick as Tick;
    if (r.formedId !== 0) this.emit("cargo.puck_formed", { tick: T, actorSlot: s, puckId: r.formedId as EntityId });
    if (r.bandedStacks > 0) {
      this.emit("cargo.stack_banded", {
        tick: T,
        actorSlot: s,
        stackId: r.bandedFirstId as EntityId,
        pucks: r.bandedPucks,
      });
    }
    if (r.pickedUpId !== 0) this.emit("cargo.picked_up", { tick: T, actorSlot: s, cargoId: r.pickedUpId as EntityId });
    if (r.thrownId !== 0) this.emit("cargo.thrown", { tick: T, actorSlot: s, cargoId: r.thrownId as EntityId });
  }

  /**
   * Overflow Former (Storage capstone): a Cell that just filled bands itself into Puck Stacks at the feet and the
   * sweep goes on. Same banding, mass and caps as the manual F-hold (`bandCell`); a full loose-puck cap leaves the
   * Cell full (nothing is lost).
   */
  private overflowBand(s: number, t: ToolState, tick: number): void {
    const r = this.cargoResult;
    r.clear();
    bandCell(this.mods.cargoCfg, this.cargo, this.avatars[s]!, t, this.world.ground, s, tick, r);
    if (r.bandedStacks > 0 && this.listeners.length > 0) {
      this.emit("cargo.stack_banded", {
        tick: tick as Tick,
        actorSlot: s,
        stackId: r.bandedFirstId as EntityId,
        pucks: r.bandedPucks,
      });
    }
  }

  private carryingIds(slot: number): EntityId[] {
    const c = this.cargo;
    const out: EntityId[] = [];
    for (let i = 0; i < c.capacity; i++) {
      if (c.state[i] === CARGO_CARRIED && c.carriedBy[i] === slot) out.push(c.entityId[i]! as EntityId);
    }
    return out;
  }

  private cargoComponents(): CargoComponent[] {
    const c = this.cargo;
    const out: CargoComponent[] = [];
    for (let i = 0; i < c.capacity; i++) {
      const st = c.state[i]!;
      if (st === CARGO_FREE) continue;
      out.push({
        entityId: c.entityId[i]! as EntityId,
        kind: c.count[i]! > 1 ? "stack" : "puck",
        count: c.count[i]!,
        grams: c.grams[i]! as CargoComponent["grams"],
        position: { x: c.px[i]!, y: c.py[i]!, z: c.pz[i]! },
        carriedBy: st === CARGO_CARRIED ? (c.carriedBy[i]! as ActorSlot) : null,
        onVehicle: null,
      });
    }
    return out;
  }

  // ---- Plot Card -------------------------------------------------------------------------------------------------------

  /**
   * Plot Card (C) data of `plotId` into `out`: state, % remaining, dust level / terrain, credited slot, Escorted.
   * False (out untouched) for an id outside the grid or a ledger without per-plot state (the stand-in ledger).
   */
  plotCard(plotId: PlotId, out: PlotCardData): boolean {
    const q = plotQueryOf(this.ledger);
    if (q === null || !(plotId >= 0 && plotId < q.state.length)) return false;
    out.plotId = plotId;
    out.state = q.state[plotId]! as PlotState;
    out.remainingPct = Math.round((q.frac[plotId]! * 100) / 255);
    const level = q.levelOf[plotId]!;
    out.dustLevel = level;
    out.terrainId = null;
    for (const id in this.config.terrainDustLevel) {
      if (this.config.terrainDustLevel[id] === level) {
        out.terrainId = id;
        break;
      }
    }
    const ev = this.plotEvents;
    out.creditedSlot = ev === null ? null : this.leadingSlot(ev, plotId);
    out.escorted = false;
    out.countsTowardShine = out.state === PlotState.Polished || out.state === PlotState.Empty;
    const plots = this.world.grid.count;
    out.shinePctPerPlot = plots > 0 ? 100 / plots : 0;
    out.steep = this.steepPlots?.has(plotId) ?? false;
    return true;
  }

  /** Survey Punch List: PlotState code of `plotId` (0 Grimy .. 3 Empty), or -1 outside the grid / without per-plot state. Pure read. */
  plotStateOf(plotId: PlotId): number {
    const q = plotQueryOf(this.ledger);
    return q === null || !(plotId >= 0 && plotId < q.state.length) ? -1 : q.state[plotId]!;
  }

  /** Survey Punch List: dust remaining on `plotId`, 0..100 (rounded); 100 outside the grid / without per-plot state. Pure read. */
  plotRemainingPctOf(plotId: PlotId): number {
    const q = plotQueryOf(this.ledger);
    return q === null || !(plotId >= 0 && plotId < q.frac.length) ? 100 : Math.round((q.frac[plotId]! * 100) / 255);
  }

  // ---- HUD read-outs (pure reads: no state change, nothing hashed, no allocation) --------------------------------------

  /**
   * Plot under a world-space point (metres from the Moon centre), e.g. the client's camera / reticle ray hit. Returns
   * -1 for the origin. Pure read: the grid search hint is a cache that never changes the result.
   */
  plotIdAt(x: number, y: number, z: number): PlotId | -1 {
    const l = Math.sqrt(x * x + y * y + z * z);
    if (!(l > 0)) return -1;
    const d = this.pickDir;
    d.x = x / l;
    d.y = y / l;
    d.z = z / l;
    const id = this.world.grid.plotAt(d, this.pickHint as PlotId);
    this.pickHint = id;
    return id;
  }

  /**
   * Plot Card of the plot an avatar is looking at: the ground point `aimM` metres ahead along the avatar's facing
   * (default: its tool reticle distance from the last input's aim, clamped to the equipped tool's [aimMin, reach];
   * tools without reach use 0, the plot underfoot). False for an inactive slot or when `plotCard` is false.
   */
  pickPlot(slot: ActorSlot, out: PlotCardData, aimM?: number): boolean {
    const a = this.avatars[slot];
    if (a === undefined || !a.active) return false;
    let dist = aimM;
    if (dist === undefined) {
      const tool = this.config.tools[this.tools[slot]!.toolCode]!;
      dist = (tool.reachM * this.inputs[slot]!.toolParam) / 255;
      if (dist < tool.aimMinM) dist = tool.aimMinM;
      if (dist > tool.reachM) dist = tool.reachM;
    }
    if (!(dist >= 0)) dist = 0;
    const l = Math.sqrt(a.px * a.px + a.py * a.py + a.pz * a.pz);
    if (!(l > 0)) return false;
    const k = (l - a.heightAboveGround) / l;
    const id = this.plotIdAt(a.px * k + a.fx * dist, a.py * k + a.fy * dist, a.pz * k + a.fz * dist);
    return id >= 0 && this.plotCard(id as PlotId, out);
  }

  /** Copies of tool `toolCode` bought this shift (Repeat Requisition); 0 for an unknown code. */
  copiesBoughtOf(toolCode: number): number {
    return this.copiesBought[toolCode] ?? 0;
  }

  /**
   * Lumens the next purchase of `itemId` by `actor` would charge now, with Rebate, Repeat Requisition and Roost growth
   * applied exactly as the purchase rules do; 0 for an owned tool the Desk hands back. -1 when the item cannot be
   * bought (unknown, not on sale, top level, cap reached, prerequisites missing, already carried). Wallet, role,
   * Loaner Kit and the race window are not checked (they decide accept / reject, not the price).
   */
  quotePriceLm(actor: ActorSlot, itemId: string): number {
    const n = this.board.indexOf(itemId);
    if (n < 0) {
      const vi = this.vehicles.classify(itemId);
      if (vi !== null) {
        const q = this.vehicles.quote(vi, this.purchaseDiscountFrac);
        return q < 0 ? -1 : q;
      }
      const ti = this.trees.indexOf(itemId);
      if (ti >= 0) {
        const q = this.trees.quote(ti, this.treeOwnerOwned(actor, ti));
        return q < 0 ? -1 : q;
      }
    }
    if (n >= 0) {
      const board = this.board;
      const level = this.boardLevels[n]!;
      if (this.nodeOnSale[n] !== 1 || level >= board.maxLevels[n]! || !board.prereqsMet(this.boardLevels, n)) return -1;
      const list = board.levelCostsLm[n]![level]!;
      return board.isCellNode[n] ? discountedPriceLm(list, this.purchaseDiscountFrac) : list;
    }
    const g = this.gearIndexById.get(itemId);
    if (g !== undefined) {
      const cap = this.gearSellCap[g]!;
      const level = this.suitGear[itemId] ?? 0;
      return cap === 0 || level >= cap ? -1 : this.gearCostsLm[g]![level]!;
    }
    if (isRobotItem(itemId)) {
      const a = this.avatars[actor];
      return this.quoteRobotItem(itemId, a?.px ?? this.spawnDir.x, a?.py ?? this.spawnDir.y, a?.pz ?? this.spawnDir.z);
    }
    if (this.production.tuning.isProductionItem(itemId)) return this.production.quote(itemId);
    if (this.logistics.tuning.isLogisticsItem(itemId)) {
      // Rail pieces spend the Roost rail allowance first; the Puck Former and Field Gate are paid from the wallet.
      const lt = this.logistics.tuning;
      const piece = lt.piece(itemId);
      if (piece === undefined) {
        const list = itemId === PUCK_FORMER_ITEM_ID ? lt.formerPriceLm : lt.fieldGatePriceLm;
        return list < 0 ? -1 : list;
      }
      return piece.priceLm - Math.min(piece.priceLm, this.logistics.allowanceCredit(this.logisticsHost));
    }
    const cfg = this.config;
    const tool = cfg.tools.find((x) => x.id === itemId);
    const t = this.tools[actor];
    if (!tool || t === undefined) return -1;
    if ((t.owned >> tool.code) & 1) {
      return !tool.cleans || (this.holsterMask[actor]! >> tool.code) & 1 ? -1 : 0;
    }
    const repeat = tool.tier >= cfg.repeatRequisitionMinTier && this.copiesBought[tool.code]! > 0;
    const list = repeat ? Math.round(tool.priceLm * cfg.repeatRequisitionFrac) : tool.priceLm;
    return discountedPriceLm(list, this.purchaseDiscountFrac);
  }

  /** HUD read-out of the vehicle `slot` is driving; false (out untouched) on foot. Allocation-free. */
  vehicleReadout(slot: ActorSlot, out: VehicleReadout): boolean {
    return this.vehicles.readout(slot, out);
  }

  /** Hop Pack bursts, max and refill progress of `slot` into `out`. False (out untouched) for an inactive slot. */
  hopReadout(slot: ActorSlot, out: HopReadout): boolean {
    const a = this.avatars[slot];
    if (a === undefined || !a.active) return false;
    out.bursts = a.hopCharges;
    out.max = a.hopMaxCharges;
    const full = this.config.hopRechargeTicks;
    out.recharge01 = a.hopCharges < a.hopMaxCharges && full > 0 ? Math.min(1, a.hopRechargeTicks / full) : 0;
    return true;
  }

  /** Crown Lamp level and toggle of `slot` into `out`. False (out untouched) for an inactive slot. */
  lampReadout(slot: ActorSlot, out: LampReadout): boolean {
    const a = this.avatars[slot];
    if (a === undefined || !a.active) return false;
    out.level = this.suitGear["gear.crown_lamp"] ?? 0;
    out.switchedOn = this.infos[slot]!.lampOn;
    out.lit = out.switchedOn && out.level > 0;
    return true;
  }

  /** Ballast Soles, Lowlight Visor and lamp mode of `slot` into `out`. False (out untouched) for an inactive slot. */
  suitReadout(slot: ActorSlot, out: SuitReadout): boolean {
    const a = this.avatars[slot];
    if (a === undefined || !a.active) return false;
    const owned = (this.suitGear["gear.ballast_soles"] ?? 0) > 0 || this.suit.comfort[slot] === 1;
    out.ballastOwned = owned && this.config.ballast !== null;
    out.ballastOn = this.suit.ballastOn[slot] === 1;
    const bt = this.config.ballast;
    out.ballastBlend01 = bt !== null ? a.ballastBlend / bt.blendTicks : 0;
    out.visorOwned = (this.suitGear["gear.lowlight_visor"] ?? 0) > 0;
    out.visorOn = this.suit.visorOn[slot] === 1;
    out.lampMode = out.visorOn ? 2 : this.infos[slot]!.lampOn ? 1 : 0;
    this.suitPower.readout(slot, out.power);
    return true;
  }

  /** Suit power of `slot` into `out` (M4-07). False (out untouched) for an inactive slot. */
  suitPowerReadout(slot: ActorSlot, out: SuitPowerReadout): boolean {
    const a = this.avatars[slot];
    if (a === undefined || !a.active) return false;
    this.suitPower.readout(slot, out);
    return true;
  }

  /** Outposts of this Contract (compass). */
  get outpostCount(): number {
    return this.outposts.length;
  }

  /**
   * Outpost `k` into `out`: id, pad direction, home flag, visited. The home outpost (index 0, where the shift spawns
   * and sells) is always visited; others read ShiftState.visitedOutposts (no other outpost exists in the MVP, and
   * Relay Pads are post-MVP, so no visit is recorded yet). False (out untouched) for `k` out of range.
   */
  outpost(k: number, out: OutpostReadout): boolean {
    const o = this.outposts[k];
    if (o === undefined) return false;
    out.id = o.id;
    out.x = o.x;
    out.y = o.y;
    out.z = o.z;
    out.home = k === 0;
    out.visited = k === 0;
    const tr = this.travel;
    if (tr !== null && k !== 0) {
      const n = tr.outposts.nearestIn((1 << tr.outposts.count) - 1, o.x, o.y, o.z);
      out.visited = n >= 0 && tr.isVisited(n);
    }
    return true;
  }

  /** Ring 2 around the home pad plot, lowest ids first, `count` of them (fewer on a tiny grid). Constructor only. */
  private computeApron(grid: PlotGrid, count: number): void {
    const home = this.outposts[0];
    if (home === undefined || count <= 0) return;
    this.apronPlots = landingApronPlots(grid, home, count);
  }

  /** Landing Apron plots of the home outpost (compass objective: first stroke, first Polish). */
  get apronPlotCount(): number {
    return this.apronPlots.length;
  }

  /** Unit direction of Landing Apron plot `k` (0 .. apronPlotCount-1) into `out`; false when out of range. */
  apronPlot(k: number, out: { x: number; y: number; z: number }): boolean {
    const p = this.apronPlots[k];
    if (p === undefined) return false;
    const d = this.world.grid.centerDirection(p as PlotId);
    out.x = d.x;
    out.y = d.y;
    out.z = d.z;
    return true;
  }

  /** True when `plotId` is one of the Landing Apron plots (at most `plotsPerOutpost` entries: a linear scan). */
  isApronPlot(plotId: number): boolean {
    for (let k = 0; k < this.apronPlots.length; k++) if (this.apronPlots[k] === plotId) return true;
    return false;
  }

  /** Announces Induction step `index` once per slot (bit), as `onboarding.step_completed`. */
  private completeStep(slot: number, index: number, bit: number, tick: number): void {
    if (index < 0 || slot < 0 || slot >= MAX_PLAYERS_PER_ROOM) return;
    const sent = this.onboardingSent[slot]!;
    if ((sent & bit) !== 0) return;
    this.onboardingSent[slot] = sent | bit;
    this.emit("onboarding.step_completed", {
      tick: tick as Tick,
      stepId: this.stepIds[index]!,
      actorSlot: slot,
      index,
      total: this.stepIds.length,
    });
  }

  // ---- Dust Cell levels ----------------------------------------------------------------------------------------------

  /** Cell level per tool = max(suit-gear key, board `cellLevel.<toolId>` stat); Densifier bonus from the board. */
  private applyCellLevels(t: ToolState): void {
    const max = this.config.cellLevelMult.length;
    for (let k = 0; k < t.cellLevel.length; k++) {
      const gear = t.cellLevel[k]!;
      const board = this.boardCellLevel[k]!;
      const lv = gear > board ? gear : board;
      t.cellLevel[k] = lv > max ? max : lv;
    }
    t.cellCapacityBonus = this.cellCapBonus;
    relatchCell(this.config, t);
  }

  private ownedCleaningCodes(owned: number, out: number[]): number {
    // Holster slot i = the i-th owned cleaning tool by tier (GDD section 9 slots 1..6). Allocation-free.
    let n = 0;
    const order = this.cleaningOrder;
    for (let k = 0; k < order.length; k++) {
      const code = order[k]!;
      if ((owned >> code) & 1 && n < HOLSTER_SLOT_COUNT) out[n++] = code;
    }
    return n;
  }

  private readonly holsterScratch: number[] = [];

  private selectHolster(actor: ActorSlot, slot: number): void {
    const t = this.tools[actor]!;
    const n = this.ownedCleaningCodes(this.holsterMask[actor]!, this.holsterScratch);
    if (!(slot >= 0 && slot < n)) return;
    const code = this.holsterScratch[slot]!;
    if (code === t.toolCode) return;
    t.toolCode = code;
    t.holsterSlot = slot;
    t.swapTicks = this.swapTicksOf(actor);
    relatchCell(this.config, t);
  }

  private cycleHolster(actor: ActorSlot, dir: number): void {
    const t = this.tools[actor]!;
    const n = this.ownedCleaningCodes(this.holsterMask[actor]!, this.holsterScratch);
    if (n <= 1) return;
    this.selectHolster(actor, (t.holsterSlot + dir + n) % n);
  }

  /**
   * Loaner Kit: true when a Temp may spend `price` now (lower of walletFrac x wallet and capLm per window); records
   * the spend when allowed. The window restarts `windowTicks` after its first spend. Not saved (a reload resets it).
   */
  private loanerKitAllows(actor: number, price: number): boolean {
    const k = this.loanerKit;
    if (this.tickNo - this.loanerWindowStart[actor]! >= k.windowTicks || this.loanerSpent[actor] === 0) {
      this.loanerWindowStart[actor] = this.tickNo;
      this.loanerSpent[actor] = 0;
    }
    const frac = Math.floor(this.walletLm * k.walletFrac);
    const limit = frac < k.capLm ? frac : k.capLm;
    if (this.loanerSpent[actor]! + price > limit) return false;
    this.loanerSpent[actor] = this.loanerSpent[actor]! + price;
    return true;
  }

  /** Holster size of the shift (Holster Rig level). */
  private holsterSlots(): number {
    const lv = this.suitGear[HOLSTER_RIG_ID] ?? 0;
    const k = lv < this.holsterSlotsByLevel.length ? lv : this.holsterSlotsByLevel.length - 1;
    return this.holsterSlotsByLevel[k]!;
  }

  /**
   * Makes actor `s`'s holster valid from `mask`: owned cleaning tools only, the equipped tool always in it, at most
   * `holsterSlots()` tools (the lowest tiers that are not equipped leave first), free slots filled with the highest
   * owned tiers. Re-derives `holsterSlot` (index of the equipped tool). Allocation-free.
   */
  private normalizeHolster(s: number, mask: number): void {
    const t = this.tools[s]!;
    const order = this.cleaningOrder;
    let cleaning = 0;
    for (let k = 0; k < order.length; k++) cleaning |= 1 << order[k]!;
    let m = (mask & t.owned & cleaning) | (1 << t.toolCode);
    const slots = this.holsterSlots();
    let n = 0;
    for (let k = 0; k < order.length; k++) if ((m >> order[k]!) & 1) n++;
    for (let k = 0; k < order.length && n > slots; k++) {
      const code = order[k]!;
      if ((m >> code) & 1 && code !== t.toolCode) {
        m &= ~(1 << code);
        n--;
      }
    }
    for (let k = order.length - 1; k >= 0 && n < slots; k--) {
      const code = order[k]!;
      if ((t.owned >> code) & 1 && !((m >> code) & 1)) {
        m |= 1 << code;
        n++;
      }
    }
    this.holsterMask[s] = m;
    const count = this.ownedCleaningCodes(m, this.holsterScratch);
    for (let i = 0; i < count; i++) if (this.holsterScratch[i] === t.toolCode) t.holsterSlot = i;
  }

  /**
   * Puts tool `code` into actor `s`'s holster and equips it: it takes a free slot, else it replaces the equipped
   * tool (owner decision 2026-11-15: without a Holster Rig a new tool replaces the one in hand and is equipped).
   */
  private holsterTool(s: number, code: number): void {
    const t = this.tools[s]!;
    let m = this.holsterMask[s]!;
    let n = 0;
    for (let k = 0; k < this.cleaningOrder.length; k++) if ((m >> this.cleaningOrder[k]!) & 1) n++;
    if (n >= this.holsterSlots()) m &= ~(1 << t.toolCode);
    m |= 1 << code;
    if (t.toolCode !== code) {
      t.toolCode = code;
      t.swapTicks = this.swapTicksOf(s);
    }
    this.normalizeHolster(s, m);
    relatchCell(this.config, t);
  }

  /** Holster masks of the present members as META keys (`hol.<slot>`), only where more than the equipped tool. */
  private holsterRecord(): Record<string, number> {
    const out: Record<string, number> = {};
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (!this.avatars[s]!.active) continue;
      const m = this.holsterMask[s]!;
      if (m !== 1 << this.tools[s]!.toolCode) out[`${HOLSTER_SAVE_KEY_PREFIX}${s}`] = m;
    }
    return out;
  }

  private lowestOwnedCleaningTool(owned: number): number {
    const n = this.ownedCleaningCodes(owned, this.holsterScratch);
    return n > 0 ? this.holsterScratch[0]! : 0;
  }

  /**
   * `purchase` intent (M1-W6-T02): a tool, a Promotions Board node (its next level) or a suit-gear line (its next
   * level), charged to the shared wallet. Applied one at a time in arrival order, so the wallet is never spent twice
   * and never goes negative; replays and races are resolved by `PurchaseGuard` (economy/purchase.ts). Every price
   * comes from game-data; nothing the client sends besides the item id is trusted.
   */
  private purchase(actor: ActorSlot, requestId: RequestId, itemId: string): IntentResult {
    const replay = this.purchaseGuard.replayWalletAfter(actor, requestId, itemId);
    if (replay >= 0) return { requestId, ok: true, walletAfter: replay };
    const n = this.board.indexOf(itemId);
    const vehicleItem = n >= 0 ? null : this.vehicles.classify(itemId);
    const treeItem = n >= 0 || vehicleItem !== null ? -1 : this.trees.indexOf(itemId);
    // Temps buy only their own tools (Loaner Kit); shared items (board, suit gear, Roosts, Motor Pool, vehicles) need the
    // Holder's `tempCanSpendShared` (security section 2 "Temp defaults").
    const shared =
      n >= 0 ||
      treeItem >= 0 ||
      vehicleItem !== null ||
      this.gearIndexById.has(itemId) ||
      isRobotItem(itemId) ||
      this.production.tuning.isProductionItem(itemId);
    if (shared && this.infos[actor]!.role === "temp" && !this.tempPerms.tempCanSpendShared) {
      return this.rejectPurchase(actor, requestId, itemId, "role_blocked");
    }
    if (vehicleItem !== null) return this.purchaseVehicleItem(actor, requestId, itemId, vehicleItem);
    if (n >= 0) return this.purchaseNode(actor, requestId, itemId, n);
    if (treeItem >= 0) return this.purchaseTreeItem(actor, requestId, itemId, treeItem);
    const g = this.gearIndexById.get(itemId);
    if (g !== undefined) return this.purchaseGear(actor, requestId, itemId, g);
    if (isRobotItem(itemId)) return this.purchaseRobotItem(actor, requestId, itemId);
    if (this.production.tuning.isProductionItem(itemId)) return this.purchaseProductionItem(actor, requestId, itemId);
    if (this.logistics.tuning.isLogisticsItem(itemId)) {
      const r = this.placeLogistics(actor, requestId, itemId, -1, 0, 0, 0, false, true);
      if (r.ok) return { requestId, ok: true, walletAfter: r.walletAfter as never };
      // The purchase codes have no "no build zone": the build refusal carries the reason the player reads.
      if (r.code === "no_build_zone")
        this.emit("build.rejected", { tick: this.tickNo as Tick, actorSlot: actor, pieceId: itemId, code: r.code });
      return this.rejectPurchase(actor, requestId, itemId, logisticsRejectToPurchase(r.code));
    }
    return this.purchaseTool(actor, requestId, itemId);
  }

  private rejectPurchase(
    actor: ActorSlot,
    requestId: RequestId,
    itemId: string,
    code: PurchaseRejectReason,
  ): IntentResult {
    this.counters.intentsRejected++;
    this.emit("purchase.rejected", { tick: this.tickNo as Tick, actorSlot: actor, itemId, reason: code });
    if (code === "role_blocked" && this.avatars[actor]?.active === true)
      this.denyPermission(actor, "purchase", "role_blocked");
    return { requestId, ok: false, code };
  }

  private completePurchase(
    actor: ActorSlot,
    requestId: RequestId,
    itemId: string,
    level: number,
    priceLm: number,
  ): IntentResult {
    this.purchaseGuard.remember(actor, requestId, itemId, this.walletLm);
    this.emit("purchase.completed", {
      tick: this.tickNo as Tick,
      actorSlot: actor,
      itemId,
      level,
      priceLm,
      walletLm: this.walletLm,
    });
    return { requestId, ok: true, walletAfter: this.walletLm };
  }

  private purchaseTool(actor: ActorSlot, requestId: RequestId, itemId: string): IntentResult {
    const cfg = this.config;
    const tool = cfg.tools.find((x) => x.id === itemId);
    if (!tool) return this.rejectPurchase(actor, requestId, itemId, "unknown_item");
    const t = this.tools[actor]!;
    if ((t.owned >> tool.code) & 1) {
      // Owned but not carried (replaced earlier): the Requisitions Desk hands it back for free, equipped.
      if (!tool.cleans || (this.holsterMask[actor]! >> tool.code) & 1) {
        return this.rejectPurchase(actor, requestId, itemId, "already_owned");
      }
      this.holsterTool(actor, tool.code);
      return this.completePurchase(actor, requestId, itemId, 1, 0);
    }
    const repeat = tool.tier >= cfg.repeatRequisitionMinTier && this.copiesBought[tool.code]! > 0;
    const list = repeat ? Math.round(tool.priceLm * cfg.repeatRequisitionFrac) : tool.priceLm;
    const price = discountedPriceLm(list, this.purchaseDiscountFrac);
    if (this.walletLm < price) return this.rejectPurchase(actor, requestId, itemId, "insufficient_funds");
    if (this.infos[actor]!.role === "temp" && !this.loanerKitAllows(actor, price)) {
      this.denyPermission(actor, "purchase", "loaner_cap");
      return this.rejectPurchase(actor, requestId, itemId, "cap_reached");
    }
    this.walletLm -= price;
    this.copiesBought[tool.code]!++;
    if (tool.cleans && tool.tier <= cfg.standardIssueMaxTier) {
      // Standard Issue: every member, present or future, gets it once anyone owns one (others carry it only if
      // their holster has a free slot).
      this.standardIssueOwned |= 1 << tool.code;
      for (const other of this.tools) other.owned |= 1 << tool.code;
      for (let o = 0; o < MAX_PLAYERS_PER_ROOM; o++) {
        if (o !== actor && this.avatars[o]!.active) this.normalizeHolster(o, this.holsterMask[o]!);
      }
    } else {
      t.owned |= 1 << tool.code;
    }
    if (tool.cleans) this.holsterTool(actor, tool.code);
    return this.completePurchase(actor, requestId, itemId, 1, price);
  }

  /** Motor Pool, a vehicle, or a vehicle upgrade line: prerequisites and prices in `RoomVehicles.quote`. */
  private purchaseVehicleItem(actor: ActorSlot, requestId: RequestId, itemId: string, item: VehicleItem): IntentResult {
    const price = this.vehicles.quote(item, this.purchaseDiscountFrac);
    if (price < 0) {
      const code: PurchaseRejectReason =
        price === -2 ? "prereq_missing" : price === -3 ? "max_level" : price === -4 ? "cap_reached" : "unknown_item";
      return this.rejectPurchase(actor, requestId, itemId, code);
    }
    if (this.walletLm < price) return this.rejectPurchase(actor, requestId, itemId, "insufficient_funds");
    this.walletLm -= price;
    const level = this.vehicles.apply(item);
    if (item.type === 1) this.vehicles.notePreferred(actor, item.kind);
    if (item.type === 0 && level === 1) {
      // The first Motor Pool opens the vehicles on sale (an ordinary prerequisite).
      for (const k of this.vehicles.tuning.kinds) {
        if (!this.vehicles.isOffered(k.code)) continue;
        this.emit("unlock.granted", {
          tick: this.tickNo as Tick,
          kind: "vehicle",
          unlockId: k.id,
          viaItemId: MOTOR_POOL_ITEM_ID,
        });
      }
    }
    return this.completePurchase(actor, requestId, itemId, level, price);
  }

  /**
   * Equipment Tuning (M4-20): a tree node (the crew owns the tool / vehicle, tier rules, branch not locked; list price,
   * no Rebate) or a fitting (bought once, then fitted / taken off for free). Shared shift state like the board.
   */
  private purchaseTreeItem(actor: ActorSlot, requestId: RequestId, itemId: string, i: number): IntentResult {
    const T = this.trees;
    const price = T.quote(i, this.treeOwnerOwned(actor, i));
    if (price < 0) {
      const code: PurchaseRejectReason = price === -2 ? "prereq_missing" : price === -3 ? "max_level" : "unknown_item";
      return this.rejectPurchase(actor, requestId, itemId, code);
    }
    if (this.walletLm < price) return this.rejectPurchase(actor, requestId, itemId, "insufficient_funds");
    this.walletLm -= price;
    const level = T.apply(i);
    // Same cold path as a board purchase: tool rows (ProgressionMods) and the vehicles' multipliers.
    this.refreshBoardEffects(); // member tool caches key on the `mods.tools` reference, so they rebuild by themselves
    return this.completePurchase(actor, requestId, itemId, level, price);
  }

  /** True when `actor` owns the tool (or the crew owns the vehicle) that tree item `i` belongs to. */
  private treeOwnerOwned(actor: ActorSlot, i: number): boolean {
    const it = this.trees.items[i];
    if (!it || it.ownerCode < 0) return false;
    if (it.ownerKind === "vehicle") return this.vehicles.ownsKind(it.ownerCode);
    const t = this.tools[actor];
    return t !== undefined && ((t.owned >> it.ownerCode) & 1) === 1;
  }

  /** Copies the Equipment Tuning vehicle multipliers into the Motor Pool and every vehicle (cold path). */
  private applyTreeVehicleMods(): void {
    const T = this.trees;
    this.vehicles.setTreeMods(T.vehicleWidthMult, T.vehiclePayloadMult, T.vehicleUnloadTimeMult);
  }

  /** Next level of board node `n`: on sale, below its top level, prerequisites met, no race, affordable. */
  private purchaseNode(actor: ActorSlot, requestId: RequestId, itemId: string, n: number): IntentResult {
    const board = this.board;
    const levels = this.boardLevels;
    if (this.nodeOnSale[n] !== 1) return this.rejectPurchase(actor, requestId, itemId, "unknown_item");
    const level = levels[n]!;
    if (level >= board.maxLevels[n]!) return this.rejectPurchase(actor, requestId, itemId, "max_level");
    if (!board.prereqsMet(levels, n)) return this.rejectPurchase(actor, requestId, itemId, "prereq_missing");
    if (this.purchaseGuard.raced(n, actor, this.tickNo)) {
      return this.rejectPurchase(actor, requestId, itemId, "pending_other");
    }
    const list = board.levelCostsLm[n]![level]!;
    // Rebate covers tools, Dust Cells and vehicles; other nodes pay list.
    const price = board.isCellNode[n] ? discountedPriceLm(list, this.purchaseDiscountFrac) : list;
    if (this.walletLm < price) return this.rejectPurchase(actor, requestId, itemId, "insufficient_funds");
    const before = this.nodePrereqScratch;
    for (let k = 0; k < board.count; k++) before[k] = board.prereqsMet(levels, k) ? 1 : 0;
    this.walletLm -= price;
    const formerBefore = this.mods.overflowFormer;
    const railSnapBefore = this.mods.railSnap;
    levels[n] = level + 1;
    this.refreshBoardEffects();
    this.purchaseGuard.noteBought(n, actor, this.tickNo);
    const result = this.completePurchase(actor, requestId, itemId, level + 1, price);
    // Capstone flags that just switched on become `feature` unlocks (ids of features.json).
    if (!formerBefore && this.mods.overflowFormer) {
      this.emit("unlock.granted", {
        tick: this.tickNo as Tick,
        kind: "feature",
        unlockId: "overflow_former",
        viaItemId: itemId,
      });
    }
    if (!railSnapBefore && this.mods.railSnap) {
      this.emit("unlock.granted", {
        tick: this.tickNo as Tick,
        kind: "feature",
        unlockId: "smooth_handoff_rail_snap",
        viaItemId: itemId,
      });
    }
    // Nodes this level opened (their prerequisites just became met), in data order. Ordinary prerequisites only.
    for (let k = 0; k < board.count; k++) {
      if (before[k] === 0 && this.nodeOnSale[k] === 1 && board.prereqsMet(levels, k)) {
        this.emit("unlock.granted", {
          tick: this.tickNo as Tick,
          kind: "node",
          unlockId: board.nodeIds[k]!,
          viaItemId: itemId,
        });
      }
    }
    return result;
  }

  /** Price of a robot item for a buyer at (x, y, z) (moon-centred), or -1 when it cannot be bought now. */
  private quoteRobotItem(itemId: string, x: number, y: number, z: number): number {
    const R = this.robots;
    if (itemId === ROOST_ITEM_ID || itemId === ROOST_PIECE_ITEM_ID) return R.quoteRoost();
    if (itemId === PLOVER_ITEM_ID) return R.quotePlover(x, y, z);
    if (itemId === ALBATROSS_ITEM_ID) return R.quoteAlbatross();
    if (itemId === NEST_ITEM_ID) return R.quoteNest();
    return -1;
  }

  /**
   * Robot purchases (money only, no quest gate; caps.json technical caps): a Roost with its Sandpiper at the buyer's
   * feet (6,000 x 1.15^owned), a Plover upgrade of the nearest Sandpiper Roost, an Albatross (200,000 x 1.18^owned,
   * plus a bundled Nest at the buyer's feet when the Nests are full), or a Nest.
   */
  private purchaseRobotItem(
    actor: ActorSlot,
    requestId: RequestId,
    itemId: string,
    at: { readonly x: number; readonly y: number; readonly z: number } | null = null,
  ): IntentResult {
    const a0 = this.avatars[actor]!;
    // Assembly Gun placement (`build_place`) puts the Roost / Nest at the aimed spot instead of the buyer's feet.
    const a = at !== null ? { px: at.x, py: at.y, pz: at.z } : { px: a0.px, py: a0.py, pz: a0.pz };
    this.lastRobotStructureId = -1;
    const price = this.quoteRobotItem(itemId, a.px, a.py, a.pz);
    if (price < 0) {
      return this.rejectPurchase(
        actor,
        requestId,
        itemId,
        itemId === PLOVER_ITEM_ID ? "prereq_missing" : "cap_reached",
      );
    }
    if (this.walletLm < price) return this.rejectPurchase(actor, requestId, itemId, "insufficient_funds");
    const R = this.robots;
    const host = this.robotHost;
    const tick = this.tickNo;
    let level: number;
    if (itemId === PLOVER_ITEM_ID) {
      if (R.upgradeRoost(-1, a.px, a.py, a.pz, tick, host) < 0) {
        return this.rejectPurchase(actor, requestId, itemId, "prereq_missing");
      }
      const counts: Record<string, number> = {};
      R.counts(counts);
      level = counts[PLOVER_ITEM_ID] ?? 1;
    } else if (itemId === ALBATROSS_ITEM_ID) {
      if (R.needsNest()) {
        const nk = R.addNest(a.px, a.py, a.pz, tick, actor, host);
        if (nk < 0) return this.rejectPurchase(actor, requestId, itemId, "cap_reached");
        this.railHome(ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + nk, SRC_NEST, tick);
      }
      R.addAlbatross(tick, actor, host);
      level = R.albatrossCount;
    } else if (itemId === NEST_ITEM_ID) {
      const nk = R.addNest(a.px, a.py, a.pz, tick, actor, host);
      if (nk < 0) return this.rejectPurchase(actor, requestId, itemId, "cap_reached");
      this.railHome(ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + nk, SRC_NEST, tick);
      this.lastRobotStructureId = ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + nk;
      level = R.nestCount;
    } else {
      const k = R.addRoost(a.px, a.py, a.pz, tick, actor, host);
      if (k < 0) return this.rejectPurchase(actor, requestId, itemId, "cap_reached");
      this.lastRobotStructureId = ROBOT_STRUCTURE_ID_BASE + k;
      level = R.roostCount;
      this.walletLm -= price;
      // The feeder (rail allowance) is laid after the Roost is paid for.
      this.railHome(ROBOT_STRUCTURE_ID_BASE + k, SRC_ROOST, tick);
      return this.completePurchase(actor, requestId, itemId, level, price);
    }
    this.walletLm -= price;
    return this.completePurchase(actor, requestId, itemId, level, price);
  }

  /** Structure id of the Roost / Nest the last robot purchase placed (-1 none); read by gun placement. */
  private lastRobotStructureId = -1;

  /** Applies a robot command (Re-site, Ground / release, Plover upgrade, Uplink toggle); see ./robots/events. */
  applyRobotIntent(actor: ActorSlot, intent: RobotCommandIntentLocal): RobotIntentResult {
    const requestId = intent.requestId;
    const a = this.avatars[actor];
    const reject = (code: RobotRejectReason): RobotIntentResult => {
      this.counters.intentsRejected++;
      return { requestId, ok: false, code };
    };
    if (!a?.active) return reject("role_blocked");
    // Robots are shared equipment: Temps command them only with the Holder's shared-spend permission.
    if (this.infos[actor]!.role === "temp" && !this.tempPerms.tempCanSpendShared) return reject("role_blocked");
    const R = this.robots;
    const host = this.robotHost;
    const tick = this.tickNo;
    let code: RobotRejectReason | null = null;
    switch (intent.command) {
      case "resite": {
        let plot = typeof intent.plotId === "number" && Number.isInteger(intent.plotId) ? intent.plotId : -1;
        if (intent.here === true) plot = this.world.grid.plotAt(this.unitOf(a.px, a.py, a.pz));
        code = R.resite(intent.structureId, plot, tick, host);
        break;
      }
      case "recall":
      case "ground":
        code = R.setGrounded(intent.structureId, true);
        break;
      case "release":
      case "unground":
        code = R.setGrounded(intent.structureId, false);
        break;
      case "toggle_uplink":
        code = R.toggleUplink(intent.structureId);
        break;
      case "upgrade_unit": {
        const k = R.roostOfStructure(intent.structureId);
        if (k < 0) {
          code = "unknown_structure";
          break;
        }
        const price = R.tuning.ploverUpgradeLm;
        if (price <= 0) code = "max_level";
        else if (this.walletLm < price) code = "insufficient_funds";
        else if (R.upgradeRoost(k, 0, 0, 0, tick, host) < 0) code = "max_level";
        else {
          this.walletLm -= price;
          const counts: Record<string, number> = {};
          R.counts(counts);
          this.completePurchase(actor, requestId, PLOVER_ITEM_ID, counts[PLOVER_ITEM_ID] ?? 1, price);
        }
        break;
      }
      default:
        code = "invalid_target";
    }
    if (code !== null) return reject(code);
    return { requestId, ok: true, walletAfter: this.walletLm };
  }

  // ---- Logistics (M2-W6: Glide Rails, Puck Former, Field Gate; see ./logistics/events) --------------------------------

  /** Registers a Roost / Nest home with logistics (direct rail link, or the Roost's feeder from its rail allowance). */
  private railHome(structureId: number, kind: number, tick: number): void {
    const d = this.fieldDirScratch;
    if (!this.robots.homeDir(structureId, d)) return;
    this.logistics.homePlaced(structureId, kind, d.x, d.y, d.z, 0, tick, this.logisticsHost);
  }

  /** `logistics_place` / `logistics_set` (sim-local intents until promoted into ControlIntent). */
  applyLogisticsIntent(actor: ActorSlot, intent: LogisticsIntentLocal): LogisticsIntentResult {
    const requestId = intent.requestId;
    let r: LogisticsIntentResult;
    if (intent.kind === "logistics_place") {
      const hasPose = typeof intent.plotId === "number" && Number.isInteger(intent.plotId);
      const loc = intent.local;
      r = this.placeLogistics(
        actor,
        requestId,
        intent.pieceId,
        hasPose ? intent.plotId! : -1,
        loc ? clampInt(loc[0], -2047, 2047) : 0,
        loc ? clampInt(loc[1], -2047, 2047) : 0,
        clampInt(intent.rot ?? 0, 0, 23),
        intent.mirror === true,
        false,
      );
      if (r.ok) {
        this.completePurchase(
          actor,
          requestId,
          intent.pieceId,
          this.logisticsLevel(intent.pieceId),
          this.lastLogisticsPrice,
        );
      }
    } else {
      const a = this.avatars[actor];
      const role = this.infos[actor]?.role;
      if (!a?.active || (role === "temp" && !this.tempPerms.tempCanBuild))
        r = { requestId, ok: false, code: "not_allowed" };
      else if (!this.logistics.setStructure(intent.structureId, intent.forkOutput, intent.enabled)) {
        r = { requestId, ok: false, code: "unknown_structure" };
      } else r = { requestId, ok: true, walletAfter: this.walletLm, structureId: intent.structureId };
    }
    if (!r.ok) this.counters.intentsRejected++;
    return r;
  }

  private lastLogisticsPrice = 0;

  private logisticsLevel(itemId: string): number {
    const L = this.logistics;
    if (itemId === PUCK_FORMER_ITEM_ID) return L.formersLive;
    if (itemId === FIELD_GATE_ITEM_ID) return L.fieldGatesLive;
    return Math.min(255, L.segCount);
  }

  /**
   * Places a logistics piece for `actor`: at plot-local (cm) + rot when `plot >= 0`, else at the actor's feet facing
   * their heading (rail pieces snap onto the nearest free rail output within `purchaseSnapM`). Prices from game-data;
   * rail pieces spend the Roost rail allowance first. `viaPurchase`: the caller completes the purchase reply.
   */
  private placeLogistics(
    actor: ActorSlot,
    requestId: RequestId,
    itemId: string,
    plot: number,
    uCm: number,
    vCm: number,
    rot: number,
    mirror: boolean,
    viaPurchase: boolean,
  ): LogisticsIntentResult {
    const L = this.logistics;
    const t = L.tuning;
    const host = this.logisticsHost;
    const a = this.avatars[actor];
    const reject = (code: LogisticsRejectReason): LogisticsIntentResult => ({ requestId, ok: false, code });
    if (!a?.active) return reject("not_allowed");
    // Temps may place logistics pieces only with the Holder's build permission (security section 2).
    if (this.infos[actor]!.role === "temp" && !this.tempPerms.tempCanBuild) return reject("not_allowed");
    const piece = t.piece(itemId);
    const isFormer = itemId === PUCK_FORMER_ITEM_ID;
    const isGate = itemId === FIELD_GATE_ITEM_ID;
    if (!piece && !isFormer && !isGate) return reject("unknown_item");
    const price = piece ? piece.priceLm : isFormer ? t.formerPriceLm : t.fieldGatePriceLm;
    if (price < 0) return reject("unknown_item");
    const credit = piece ? L.allowanceCredit(host) : 0;
    if (this.walletLm + credit < price) return reject("insufficient_funds");
    let anchor = -1;
    if (plot < 0) {
      if (piece) {
        const u = this.unitOf(a.px, a.py, a.pz);
        anchor = L.findFreeOut(u.x, u.y, u.z, t.tech.purchaseSnapM);
      }
      L.quantizePose(a.px, a.py, a.pz, a.fx, a.fy, a.fz, piece ? 1 : 3);
      plot = L.qPose.plot;
      uCm = L.qPose.u;
      vCm = L.qPose.v;
      rot = L.qPose.rot;
    } else if (plot >= this.world.grid.count) return reject("invalid_target");
    if (!piece) {
      // No-build zone around outpost services (build-pieces noBuildRadiusM); rails may reach the Gates.
      const d = this.fieldDirScratch;
      this.world.grid.fromPlotLocal(plot as PlotId, uCm * 10, vCm * 10, d);
      for (let k = 0; k < this.sellKind.length; k++) {
        if (this.nearSellPoint(d.x, d.y, d.z, k, t.noBuildRadiusM)) return reject("no_build_zone");
      }
    }
    if (this.infos[actor]!.role === "temp") {
      const d = this.world.grid.fromPlotLocal(plot as PlotId, uCm * 10, vCm * 10, this.fieldDirScratch);
      if (this.nearServicesPiece(d.x, d.y, d.z)) return reject("no_build_zone");
    }
    const tick = this.tickNo;
    let index: number;
    let structureId: number;
    if (piece) {
      index = L.placeRail(piece.code, mirror, plot, uCm, vCm, rot, anchor, tick, actor);
      structureId = index >= 0 ? LOGISTICS_STRUCTURE_ID_BASE + index : -1;
    } else if (isFormer) {
      index = L.placeFormer(plot, uCm, vCm, rot, tick, actor);
      structureId = index >= 0 ? L.formerStructureId(index) : -1;
    } else {
      index = L.placeFieldGate(plot, uCm, vCm, rot, tick, actor);
      structureId = index >= 0 ? L.sinkEntityId(index) : -1;
      if (index >= 0) this.robots.refreshChutes(this.robotHost);
    }
    if (index < 0) {
      L.counters.placeRejected++;
      return reject(L.lastBlocked ? "no_build_zone" : "cap_reached");
    }
    const allowance = piece ? L.pay(price, host) : 0;
    if (allowance < 0) return reject("insufficient_funds"); // unreachable: checked above
    if (!piece) this.walletLm -= price;
    this.lastLogisticsPrice = price;
    if (viaPurchase) this.completePurchase(actor, requestId, itemId, this.logisticsLevel(itemId), price);
    return { requestId, ok: true, walletAfter: this.walletLm, structureId };
  }

  /** Hold E at a Puck Former (not carrying, Cell with dust): the Cells drain into its buffer at the pour rate. */
  private stepFormerPour(s: number, a: AvatarState, t: ToolState, b: number, tick: number): void {
    const L = this.logistics;
    const holding = (b & INPUT_BUTTON_MASK.interact) !== 0;
    let k = this.formerPourAt[s]!;
    if (
      k >= 0 &&
      (!holding || L.formerRoom(k) <= 0 || L.formerNear(a.px, a.py, a.pz, L.tuning.tech.formerReachM) !== k)
    ) {
      this.endFormerPour(s, tick);
      return;
    }
    if (k < 0) {
      if (!holding || this.pourAt[s]! >= 0 || this.pourableCell(t) < 0 || this.cargo.carriedCount(s) > 0) return;
      k = L.formerNear(a.px, a.py, a.pz, L.tuning.tech.formerReachM);
      if (k < 0) return;
      this.formerPourAt[s] = k;
      this.formerPourGrams[s] = 0;
      L.formerPourEvent(s, k, 0, true, tick);
    }
    const code = this.pourableCell(t);
    if (code < 0) {
      this.endFormerPour(s, tick);
      return;
    }
    const cfg = this.config;
    const cap = actorCellCap(cfg, t, code);
    const rate = pourGramsPerTick(cap, L.tuning.pourS * this.pourTimeMult, cfg.tickHz);
    const have = t.cellGrams[code]!;
    const g = Math.min(have, rate, L.formerRoom(k));
    if (g <= 0) return;
    t.cellGrams[code] = have - g;
    if (code === t.toolCode) relatchCell(cfg, t);
    L.formerAdd(k, g);
    this.formerPourGrams[s] = this.formerPourGrams[s]! + g;
  }

  private endFormerPour(s: number, tick: number): void {
    const k = this.formerPourAt[s]!;
    if (k < 0) return;
    this.formerPourAt[s] = -1;
    this.logistics.formerPourEvent(s, k, this.formerPourGrams[s]!, false, tick);
    this.formerPourGrams[s] = 0;
  }

  // ---- Logistics read-outs (allocation-free) ----

  /** Rail pieces placed (iterate `railSegmentReadout(s)` over 0 .. count - 1; dropped feeders return false). */
  get railSegmentCount(): number {
    return this.logistics.segCount;
  }

  railSegmentReadout(s: number, out: RailSegmentReadout): boolean {
    return this.logistics.segmentReadout(s, this.world.ground, out);
  }

  /** Rail item slots (iterate `railItemReadout(i)` over 0 .. slots - 1; free slots return false). */
  get railItemSlots(): number {
    return this.logistics.itemSlots;
  }

  railItemReadout(i: number, out: RailItemReadout): boolean {
    return this.logistics.itemReadout(i, this.world.ground, out);
  }

  /** Sinks: outpost Receiving Gates, then Field Gates / structure inputs. */
  get logisticsGateCount(): number {
    return this.logistics.gateCount;
  }

  logisticsGateReadout(g: number, out: GateReadout): boolean {
    return this.logistics.gateReadout(g, this.world.ground, out);
  }

  get puckFormerCount(): number {
    return this.logistics.formerCount;
  }

  puckFormerReadout(k: number, out: FormerReadout): boolean {
    return this.logistics.formerReadout(k, this.world.ground, out);
  }

  get railshotSlots(): number {
    return this.logistics.railshotSlots;
  }

  railshotReadout(slot: number, out: RailshotReadout): boolean {
    return this.logistics.railshotReadout(slot, this.tickNo, this.world.ground, out);
  }

  logisticsSummary(out: LogisticsSummaryReadout): void {
    this.logistics.summary(this.logisticsHost, out);
    out.railshotKg = this.railshotGrams / 1000;
    out.railshotNextAtKg = this.sellRules.railshotEveryGrams / 1000;
  }

  /** Logistics events (placed, feeders, rail items, Former pours / stacks, Railshot charging / launched / away, ...). */
  onLogisticsEvent(listener: (event: LogisticsSimEvent) => void): Unsubscribe {
    return this.logistics.onEvent(listener);
  }

  private readonly unitScratch = { x: 0, y: 1, z: 0 };
  private unitOf(x: number, y: number, z: number): { x: number; y: number; z: number } {
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    const u = this.unitScratch;
    u.x = x / l;
    u.y = y / l;
    u.z = z / l;
    return u;
  }

  /** Dust sold by robots for the shift: Bale Chute into Gate `gateK`, or the Roost Uplink / rail stand-in (-1). */
  private sellRobotDust(grams: number, tick: number, gateK: number): void {
    if (gateK >= this.sellKind.length) {
      // Bale Chute into a Field Gate.
      const g = gateK - this.sellKind.length;
      this.sellAtFieldGate(g, grams, tick);
      this.logistics.noteFieldGateSale(g, grams, tick, this.logisticsHost);
      return;
    }
    const lm = this.creditSale(-1, grams, tick);
    this.emit("cargo.sold", {
      tick: tick as Tick,
      source: gateK >= 0 ? "receiving_gate" : "roost_uplink",
      actorSlot: null,
      materialId: DUST_MATERIAL_ID,
      kg: grams / 1000,
      lm,
      walletLm: this.walletLm,
      ...(gateK >= 0 ? { gateId: (SERVICE_ENTITY_ID_BASE + gateK) as EntityId } : {}),
    });
  }

  /** ShiftState.robotCounts: Roosts owned (`robot.sandpiper`, M1 meaning), Plovers, Albatross. */
  private robotCountsRecord(): Record<string, number> {
    const out: Record<string, number> = {};
    this.robots.counts(out);
    return out;
  }

  /** Robot components of the snapshot (allocates; snapshots are not on the tick path). */
  private robotComponents(entityIds: EntityId[]): RobotComponent[] {
    const R = this.robots;
    if (!R.active) return [];
    const out: RobotComponent[] = [];
    const ro = this.robotReadoutScratch;
    for (let i = 0; i < R.robotCapacity; i++) {
      if (!R.readout(i, this.tickNo, this.world.ground, ro)) continue;
      entityIds.push(ro.entityId as EntityId);
      // Heading about local up, from the forward vector in the local east / north basis.
      const ux = ro.x;
      const uy = ro.y;
      const uz = ro.z;
      const l = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
      const nx = ux / l;
      const ny = uy / l;
      const nz = uz / l;
      let ex = -nz;
      let ez = nx;
      const el = Math.sqrt(ex * ex + ez * ez) || 1;
      ex /= el;
      ez /= el;
      // north = n x e
      const tx = ny * ez;
      const ty = nz * ex - nx * ez;
      const tz = -ny * ex;
      const heading = atan2Det(ro.fx * tx + ro.fy * ty + ro.fz * tz, ro.fx * ex + ro.fz * ez);
      out.push({
        entityId: ro.entityId as EntityId,
        kindId: ro.kindId,
        roostId: ro.homeId >= 0 ? (ro.homeId as EntityId) : null,
        position: { x: ro.x, y: ro.y, z: ro.z },
        heading,
        state: ro.stateId as RobotComponent["state"],
        cargo: Math.min(7, Math.round(ro.bin01 * 7)),
      });
    }
    return out;
  }

  // ---- Robot read-outs (allocation-free unless noted) ----

  /** Robot table capacity (Roost units then Albatross); iterate `robotReadout(i)` over it. */
  get robotCapacity(): number {
    return this.robots.robotCapacity;
  }

  robotReadout(index: number, out: RobotReadout): boolean {
    return this.robots.readout(index, this.tickNo, this.world.ground, out);
  }

  get roostCount(): number {
    return this.robots.roostCount;
  }

  roostReadout(k: number, out: RoostReadout): boolean {
    return this.robots.roostReadout(k, this.robotHost, out);
  }

  get nestCount(): number {
    return this.robots.nestCount;
  }

  nestReadout(k: number, out: NestReadout): boolean {
    return this.robots.nestReadout(k, out);
  }

  robotCaps(out: RobotCapsReadout): void {
    this.robots.caps(out);
  }

  /** WDS `robot.plot` intents of the last step (pooled; netcode M2-W5-T02). */
  get robotPlotIntentCount(): number {
    return this.robots.plotIntentCount;
  }

  robotPlotIntentAt(k: number): RobotPlotIntent {
    return this.robots.plotIntentAt(k);
  }

  /** Robot events (deployed, state_changed, roost_resited, upgraded, nest_placed, bale_dropped, molted, ...). */
  onRobotEvent(listener: (event: RobotSimEvent) => void): Unsubscribe {
    return this.robots.onEvent(listener);
  }

  /** Server scheduler hook: robot ledger chunks allowed per tick (deterministic; over budget robots slow down). */
  setRobotChunkBudget(chunksPerTick: number): void {
    this.robots.chunkBudget = Math.max(1, Math.min(chunksPerTick | 0, this.strokePool.length - MAX_STROKES_PER_TICK));
  }

  /** Next level of suit-gear line `g` (shared by the shift): sold up to its cap, no race, affordable. */
  private purchaseGear(actor: ActorSlot, requestId: RequestId, itemId: string, g: number): IntentResult {
    const cap = this.gearSellCap[g]!;
    if (cap === 0) return this.rejectPurchase(actor, requestId, itemId, "unknown_item");
    const level = this.suitGear[itemId] ?? 0;
    if (level >= cap) return this.rejectPurchase(actor, requestId, itemId, "max_level");
    const item = this.board.count + g;
    if (this.purchaseGuard.raced(item, actor, this.tickNo)) {
      return this.rejectPurchase(actor, requestId, itemId, "pending_other");
    }
    const price = this.gearCostsLm[g]![level]!;
    if (this.walletLm < price) return this.rejectPurchase(actor, requestId, itemId, "insufficient_funds");
    this.walletLm -= price;
    this.suitGear[itemId] = level + 1;
    // Derived per-avatar gear stats (Hop Pack bursts); the Crown Lamp level is read every tick.
    const hopMax = this.hopMaxChargesOf(this.suitGear);
    for (const a of this.avatars) {
      a.hopMaxCharges = hopMax;
      if (a.hopCharges > hopMax) a.hopCharges = hopMax;
    }
    if (itemId === HOLSTER_RIG_ID) {
      for (let o = 0; o < MAX_PLAYERS_PER_ROOM; o++) {
        if (this.avatars[o]!.active) this.normalizeHolster(o, this.holsterMask[o]!);
      }
    }
    this.purchaseGuard.noteBought(item, actor, this.tickNo);
    return this.completePurchase(actor, requestId, itemId, level + 1, price);
  }

  // ---- Selling (Assay Counter pour, Receiving Gate intake, Railshot) ---------------------------------------------------

  /** True when unit direction-ish point (x, y, z) lies within `reachM` (ground distance) of sell point `k`. */
  /**
   * Temps may not place within `SOCIAL_RULES.tempBuild.nearServicesRadiusM` of a Services piece they did not place
   * (GDD 7.5). Temps cannot place Services pieces at all, so every Roost, Nest and Field Gate counts.
   */
  private nearServicesPiece(x: number, y: number, z: number): boolean {
    const l = Math.sqrt(x * x + y * y + z * z);
    if (l === 0) return false;
    const ux = x / l;
    const uy = y / l;
    const uz = z / l;
    const reachM = SOCIAL_RULES.tempBuild.nearServicesRadiusM;
    const rr = (reachM / this.config.moonRadiusM) ** 2;
    const d = this.servicesScratch;
    const R = this.robots;
    for (let k = 0; k < R.roostCount + R.nestCount; k++) {
      const sid =
        k < R.roostCount
          ? ROBOT_STRUCTURE_ID_BASE + k
          : ROBOT_STRUCTURE_ID_BASE + NEST_STRUCTURE_OFFSET + (k - R.roostCount);
      if (!R.homeDir(sid, d)) continue;
      const dx = d.x - ux;
      const dy = d.y - uy;
      const dz = d.z - uz;
      if (dx * dx + dy * dy + dz * dz <= rr) return true;
    }
    return this.logistics.nearFieldGate(ux, uy, uz, reachM);
  }

  private readonly servicesScratch = { x: 0, y: 0, z: 0 };

  private nearSellPoint(x: number, y: number, z: number, k: number, reachM: number): boolean {
    const l = Math.sqrt(x * x + y * y + z * z);
    if (l === 0) return false;
    const dx = x / l - this.sellX[k]!;
    const dy = y / l - this.sellY[k]!;
    const dz = z / l - this.sellZ[k]!;
    const r = reachM / this.config.moonRadiusM;
    return dx * dx + dy * dy + dz * dz <= r * r;
  }

  /**
   * Hold E within reach of an Assay Counter with a free pour slot, carrying nothing (E while carrying pours the unit
   * back into the Cell): the Cells drain, equipped Cell first, and every drained gram is sold as it drains. Releasing
   * E, walking out of reach or running out of dust ends the pour with `cargo.sold`.
   */
  private stepPour(s: number, a: AvatarState, t: ToolState, b: number, tick: number): void {
    const holding = (b & INPUT_BUTTON_MASK.interact) !== 0;
    const at = this.pourAt[s]!;
    if (at >= 0) {
      if (
        !holding ||
        !this.nearSellPoint(a.px, a.py, a.pz, at, ASSAY_POUR_REACH_M) ||
        !this.drainPourTick(s, t, tick)
      ) {
        this.endPour(s, tick);
      }
      return;
    }
    if (!holding || this.pourableCell(t) < 0) return;
    for (let k = 0; k < this.sellKind.length; k++) {
      if (this.sellKind[k] !== 0 || !this.nearSellPoint(a.px, a.py, a.pz, k, ASSAY_POUR_REACH_M)) continue;
      if (this.cargo.carriedCount(s) > 0) return;
      // Lowest free pour slot of this counter.
      let used = 0;
      for (let o = 0; o < MAX_PLAYERS_PER_ROOM; o++) if (this.pourAt[o] === k) used |= 1 << this.pourSlot[o]!;
      let slot = 0;
      while (slot < this.sellRules.pourSlots && (used >> slot) & 1) slot++;
      if (slot >= this.sellRules.pourSlots) continue;
      this.pourAt[s] = k;
      this.pourSlot[s] = slot;
      this.pourGrams[s] = 0;
      this.pourLm[s] = 0;
      this.emit("cargo.pour_started", { tick: tick as Tick, actorSlot: s, pourSlot: slot + 1 });
      if (!this.drainPourTick(s, t, tick)) this.endPour(s, tick);
      return;
    }
  }

  /** Cell to pour from: the equipped one while it holds dust, else the lowest tool code with dust; -1 when empty. */
  private pourableCell(t: ToolState): number {
    if ((t.cellGrams[t.toolCode] ?? 0) > 0) return t.toolCode;
    for (let k = 0; k < t.cellGrams.length; k++) if (t.cellGrams[k]! > 0) return k;
    return -1;
  }

  /** One pour tick: drains (a full Cell takes pourS x pourTimeMult) and sells. False when every Cell is empty. */
  private drainPourTick(s: number, t: ToolState, tick: number): boolean {
    const code = this.pourableCell(t);
    if (code < 0) return false;
    const cfg = this.config;
    const cap = actorCellCap(cfg, t, code);
    const rate = pourGramsPerTick(cap, this.sellRules.pourS * this.pourTimeMult, cfg.tickHz);
    const have = t.cellGrams[code]!;
    const g = have < rate ? have : rate;
    t.cellGrams[code] = have - g;
    if (code === t.toolCode) relatchCell(cfg, t);
    this.pourGrams[s] = this.pourGrams[s]! + g;
    this.pourLm[s] = this.pourLm[s]! + this.creditSale(s, g, tick);
    return true;
  }

  private endPour(s: number, tick: number): void {
    const grams = this.pourGrams[s]!;
    this.pourAt[s] = -1;
    if (grams > 0) {
      this.emit("cargo.sold", {
        tick: tick as Tick,
        source: "assay_counter",
        actorSlot: s,
        materialId: DUST_MATERIAL_ID,
        kg: grams / 1000,
        lm: this.pourLm[s]!,
        walletLm: this.walletLm,
      });
    }
    this.pourGrams[s] = 0;
    this.pourLm[s] = 0;
  }

  /** Walking over an uncollected Near Parcel (within the cargo pickup radius) pays it once. */
  private stepParcels(tick: number): void {
    const all = (1 << this.parcelCount) - 1;
    if (this.parcelsCollected === all) return;
    const r = this.mods.cargoCfg.cargo.pickupRadiusM / this.config.moonRadiusM; // Puck Magnet applies
    const r2 = r * r;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const a = this.avatars[s]!;
      if (!a.active) continue;
      const l = Math.sqrt(a.px * a.px + a.py * a.py + a.pz * a.pz);
      if (l === 0) continue;
      for (let k = 0; k < this.parcelCount; k++) {
        if ((this.parcelsCollected >>> k) & 1) continue;
        const dx = a.px / l - this.parcelDirs[3 * k]!;
        const dy = a.py / l - this.parcelDirs[3 * k + 1]!;
        const dz = a.pz / l - this.parcelDirs[3 * k + 2]!;
        if (dx * dx + dy * dy + dz * dz > r2) continue;
        this.parcelsCollected |= 1 << k;
        this.walletLm += this.parcelLm;
        this.emit("collectible.found", {
          tick: tick as Tick,
          actorSlot: s,
          kind: "stray_cargo",
          id: NEAR_PARCEL_SIZE,
          lm: this.parcelLm,
          walletLm: this.walletLm,
        });
      }
    }
  }

  /** Despawn credit and loose units on a Dump Plate are sold at the Receiving Gate on arrival. */
  private stepGateIntake(tick: number): void {
    const gate0 = this.firstGate;
    if (gate0 < 0) return;
    const c = this.cargo;
    if (c.pendingGateGrams > 0) {
      const g = c.pendingGateGrams;
      c.pendingGateGrams = 0;
      this.sellAtGate(-1, g, tick, gate0);
    }
    if (c.loose === 0) return;
    // Smooth Handoff onto Glide Rails: loose units near a rail input hop on (bounded checks per tick).
    if (this.mods.railSnap && this.logistics.segCount > 0) {
      const L = this.logistics;
      for (let n = 0; n < L.tuning.tech.handoffChecksPerTick; n++) {
        const i = L.nextHandoffCursor(c.capacity);
        if (!isLooseUnit(c, i)) continue;
        const seg = L.handoffSegment(c.px[i]!, c.py[i]!, c.pz[i]!);
        if (seg < 0) continue;
        const stack = c.count[i]! > 1;
        const g = takeLooseUnit(c, i);
        if (g > 0 && !L.handoff(seg, g, stack, tick, this.logisticsHost)) c.pendingGateGrams += g;
      }
    }
    // Smooth Handoff: a puck landing within 2 m of the plate snaps in (the rail handoff reach).
    const reachM = this.mods.railSnap ? DUMP_PLATE_RADIUS_M + RAIL_SNAP_REACH_M : DUMP_PLATE_RADIUS_M;
    for (let i = 0; i < c.capacity; i++) {
      if (!isLooseUnit(c, i)) continue;
      for (let k = gate0; k < this.sellKind.length; k++) {
        if (this.sellKind[k] !== 1 || !this.nearSellPoint(c.px[i]!, c.py[i]!, c.pz[i]!, k, reachM)) continue;
        const owner = c.owner[i]!;
        const g = takeLooseUnit(c, i);
        if (g > 0) this.sellAtGate(owner, g, tick, k);
        break;
      }
    }
  }

  private sellAtGate(seller: number, grams: number, tick: number, gateK: number): void {
    const lm = this.creditSale(seller, grams, tick);
    this.emit("cargo.sold", {
      tick: tick as Tick,
      source: "receiving_gate",
      actorSlot: seller >= 0 ? seller : null,
      materialId: DUST_MATERIAL_ID,
      kg: grams / 1000,
      lm,
      walletLm: this.walletLm,
      ...(gateK >= 0 ? { gateId: (SERVICE_ENTITY_ID_BASE + gateK) as EntityId } : {}),
    });
  }

  /**
   * Credits a dust sale to the shared wallet: lmPerKg x payout multiplier, whole Lumens with a micro-Lumen remainder
   * per seller (-1: robots / the shift). Counts toward the Railshot. Returns the Lumens credited now.
   */
  private creditSale(seller: number, grams: number, tick: number): number {
    const lm = this.creditLm(seller, grams);
    this.railshotGrams += grams;
    const every = this.sellRules.railshotEveryGrams;
    while (every > 0 && this.railshotGrams >= every) {
      this.railshotGrams -= every;
      this.ending.countRailshot();
      const k = this.firstGate >= 0 ? this.firstGate : 0;
      this.emit("railshot.fired", {
        tick: tick as Tick,
        gateId: (SERVICE_ENTITY_ID_BASE + k) as EntityId,
        kg: every / 1000,
        originPlotId: (this.sellPlot[k] ?? 0) as PlotId,
      });
      // Away sequence (presentation sled; payment already happened on arrival).
      this.logistics.launch(
        SERVICE_ENTITY_ID_BASE + k,
        false,
        every / 1000,
        saleMicroLm(every, this.sellRules.dustLmPerKg, this.payoutMult) / 1_000_000,
        this.sellX[k] ?? 0,
        this.sellY[k] ?? 1,
        this.sellZ[k] ?? 0,
        tick,
        this.logisticsHost,
      );
    }
    return lm;
  }

  /** Whole Lumens of a dust sale credited to the wallet (micro-Lumen remainder per seller; -1 = the shift). */
  private creditLm(seller: number, grams: number): number {
    const idx = seller >= 0 && seller < MAX_PLAYERS_PER_ROOM ? seller : MAX_PLAYERS_PER_ROOM;
    const micro = saleMicroLm(grams, this.sellRules.dustLmPerKg, this.payoutMult) + this.saleRemMicro[idx]!;
    const lm = Math.floor(micro / 1_000_000);
    this.saleRemMicro[idx] = micro - lm * 1_000_000;
    this.walletLm += lm;
    return lm;
  }

  /** Dust sold into Field Gate `g` (logistics sink index): paid on arrival; counts toward its own mini-Railshot. */
  private sellAtFieldGate(g: number, grams: number, tick: number): void {
    const lm = this.creditLm(-1, grams);
    this.emit("cargo.sold", {
      tick: tick as Tick,
      source: "receiving_gate",
      actorSlot: null,
      materialId: DUST_MATERIAL_ID,
      kg: grams / 1000,
      lm,
      walletLm: this.walletLm,
      gateId: this.logistics.sinkEntityId(g) as EntityId,
    });
  }

  /** Rail cargo reached a sink: outpost Gate (sold, counts toward the Railshot), Field Gate, or a W7 structure input. */
  private deliverRailCargo(
    sink: number,
    sinkKind: number,
    sinkId: number,
    grams: number,
    itemKind: number,
    tick: number,
  ): boolean {
    if (sinkKind === SINK_OUTPOST_GATE) {
      this.sellAtGate(-1, grams, tick, sinkId - SERVICE_ENTITY_ID_BASE);
      return true;
    }
    if (sinkKind === SINK_FIELD_GATE) {
      this.sellAtFieldGate(sink, grams, tick);
      return true;
    }
    // SINK_STRUCTURE (W7 machine inputs): accepted through `railCargoAcceptor` when a production module sets one.
    return this.railCargoAcceptor !== null ? this.railCargoAcceptor(sinkId, grams, itemKind, tick) : false;
  }

  /**
   * W7 hook: accepts rail cargo arriving at a structure input registered with `logistics.registerSink` (return false
   * to refuse; the item waits at the end of the rail). Null: structure inputs refuse everything.
   */
  railCargoAcceptor: ((structureId: number, grams: number, itemKind: number, tick: number) => boolean) | null = null;

  // ---- Production and power (M2-W7; see ./production/events) -------------------------------------------------------

  /** Production / power purchase: placed ahead of the buyer facing their heading (caps.json machine cap, pools). */
  private purchaseProductionItem(actor: ActorSlot, requestId: RequestId, itemId: string): IntentResult {
    const P = this.production;
    const price = P.quote(itemId);
    if (price < 0) return this.rejectPurchase(actor, requestId, itemId, "cap_reached");
    if (this.walletLm < price) return this.rejectPurchase(actor, requestId, itemId, "insufficient_funds");
    const a = this.avatars[actor]!;
    if (this.productionBlocked(itemId, a.px, a.py, a.pz, a.fx, a.fy, a.fz, true)) {
      this.emit("build.rejected", {
        tick: this.tickNo as Tick,
        actorSlot: actor,
        pieceId: itemId,
        code: "no_build_zone",
      });
      return this.rejectPurchase(actor, requestId, itemId, "cap_reached");
    }
    const sid = P.placeAhead(
      itemId,
      a.px,
      a.py,
      a.pz,
      a.fx,
      a.fy,
      a.fz,
      this.tickNo,
      actor,
      price,
      this.productionHost,
    );
    if (sid < 0) return this.rejectPurchase(actor, requestId, itemId, "cap_reached");
    this.walletLm -= price;
    return this.completePurchase(actor, requestId, itemId, Math.min(255, P.owned(itemId)), price);
  }

  private readonly prodIo = new Float64Array(9);

  /**
   * A production / power piece at (x, y, z) facing (fx, fy, fz) (`ahead`: placed ahead of a buyer there, as
   * `placeAhead`) would stand in a base building.
   */
  private productionBlocked(
    itemId: string,
    x: number,
    y: number,
    z: number,
    fx: number,
    fy: number,
    fz: number,
    ahead: boolean,
  ): boolean {
    const shell = this.world.ground.obstacles?.shell;
    if (shell === undefined || shell === null) return false;
    const T = this.production.tuning;
    const mk = T.machine(itemId);
    const pk = mk === undefined ? T.powerKind(itemId) : undefined;
    if (mk === undefined && pk === undefined) return false;
    const w = mk !== undefined ? mk.widthM : pk!.widthM;
    const d = mk !== undefined ? mk.depthM : pk!.depthM;
    const io = this.prodIo;
    const k = ahead ? T.placeAheadM + d / 2 : 0;
    const px = x + fx * k;
    const py = y + fy * k;
    const pz = z + fz * k;
    const l = Math.sqrt(px * px + py * py + pz * pz) || 1;
    io[0] = px / l;
    io[1] = py / l;
    io[2] = pz / l;
    io[3] = fx;
    io[4] = fy;
    io[5] = fz;
    io[6] = w / 2;
    io[7] = d / 2;
    io[8] = 0;
    return shell.blocksBuild(io);
  }

  /** `machine_set` / `machine_feed` / `remote_assay` (sim-local intents until promoted into ControlIntent). */
  applyProductionIntent(actor: ActorSlot, intent: ProductionIntentLocal): ProductionIntentResult {
    const requestId = intent.requestId;
    const a = this.avatars[actor];
    const reject = (code: ProductionRejectReason): ProductionIntentResult => {
      this.counters.intentsRejected++;
      return { requestId, ok: false, code };
    };
    if (!a?.active) return reject("not_allowed");
    const P = this.production;
    const tick = this.tickNo;
    let code: ProductionRejectReason | null;
    let sid = 0;
    if (intent.kind === "machine_set") {
      // Machines are shared equipment: Temps switch them only with the Holder's shared-spend permission.
      if (this.infos[actor]!.role === "temp" && !this.tempPerms.tempCanSpendShared) return reject("not_allowed");
      code = P.setMachine(intent.structureId, intent.enabled, intent.grade);
      sid = intent.structureId;
    } else if (intent.kind === "machine_feed") {
      code = P.feed(actor, a.px, a.py, a.pz, intent.structureId, tick, this.productionHost);
      sid = intent.structureId ?? 0;
    } else code = P.startRemoteAssay(actor, tick, this.productionHost);
    if (code !== null) return reject(code);
    return { requestId, ok: true, walletAfter: this.walletLm, structureId: sid };
  }

  /** M2-W7 local events (placed, removed, fed, sold, Remote Assay uplinks; ./production/events). */
  onProductionEvent(listener: (event: ProductionSimEvent) => void): Unsubscribe {
    return this.production.onEvent(listener);
  }

  // ---- Building (M2-W8: Assembly Gun; see ../building/events) --------------------------------------------------------

  /**
   * `build_place` / `build_shift` / `build_reclaim` / `build_finish` / `build_revert` (sim-local intents until promoted
   * into ControlIntent). Prices from game-data; Reclaim refunds the price paid; permissions per GDD section 6.
   */
  applyBuildingIntent(actor: ActorSlot, intent: BuildingIntentLocal): BuildingIntentResult {
    const requestId = intent.requestId;
    const tick = this.tickNo;
    const B = this.building;
    const a = this.avatars[actor];
    const reject = (code: BuildingRejectReason, pieceId: string | null = null): BuildingIntentResult => {
      this.counters.intentsRejected++;
      this.emit("build.rejected", { tick: tick as Tick, actorSlot: actor, pieceId, code });
      if (code === "role_blocked" || code === "not_owner") this.denyPermission(actor, intent.kind, code);
      return { requestId, ok: false, code };
    };
    const ok = (structureId: number, refundLm: number): BuildingIntentResult => ({
      requestId,
      ok: true,
      walletAfter: this.walletLm,
      structureId,
      refundLm,
    });
    if (!a?.active) return reject("role_blocked");
    const role = this.infos[actor]!.role;
    const gun = B.tuning.gunToolCode;
    const hasGun = gun < 0 || ((this.tools[actor]!.owned >> gun) & 1) === 1;
    if (intent.kind === "build_place") {
      const pieceId = intent.pieceId;
      const tab = B.tuning.tabOf.get(pieceId);
      if (tab === undefined) return reject("unknown_piece", pieceId);
      if (!hasGun) return reject("no_gun", pieceId);
      if (role === "temp" && (!this.tempPerms.tempCanBuild || !B.tuning.tempTabs.has(tab)))
        return reject("role_blocked", pieceId);
      const plot = Number.isInteger(intent.plotId) ? intent.plotId : -1;
      if (plot < 0 || plot >= this.world.grid.count) return reject("invalid_target", pieceId);
      const u = clampInt(intent.local?.[0] ?? 0, -2047, 2047);
      const v = clampInt(intent.local?.[1] ?? 0, -2047, 2047);
      const rot = clampInt(intent.rot ?? 0, 0, 23);
      if (B.tuning.isBuildingPiece(pieceId)) {
        const price = B.tuning.piece(pieceId)!.priceLm;
        if (this.walletLm < price) return reject("insufficient_funds", pieceId);
        if (role === "temp") {
          const td = this.world.grid.fromPlotLocal(plot as PlotId, u * 10, v * 10, this.fieldDirScratch);
          if (this.nearServicesPiece(td.x, td.y, td.z)) return reject("no_build_zone", pieceId);
        }
        const hCm =
          typeof intent.hCm === "number" && Number.isFinite(intent.hCm)
            ? clampInt(intent.hCm, -800_000, 800_000)
            : undefined;
        const sid = B.place(
          pieceId,
          plot,
          u,
          v,
          rot,
          hCm,
          intent.snap !== false,
          clampInt(intent.finish ?? 0, 0, 7),
          clampInt(intent.tint ?? 0, 0, 35),
          actor,
          role === "temp",
          a.px,
          a.py,
          a.pz,
          price,
          tick,
          this.buildingHost,
          intent.mirror === true,
        );
        if (sid < 0) return reject(B.lastReject, pieceId);
        this.walletLm -= price;
        this.completePurchase(actor, requestId, pieceId, Math.min(255, B.count), price);
        this.emitStructurePlaced(sid, pieceId, plot, actor, price);
        return ok(sid, 0);
      }
      if (this.logistics.tuning.isLogisticsItem(pieceId)) {
        this.gunPlacing = true;
        const r = this.placeLogistics(actor, requestId, pieceId, plot, u, v, rot, intent.mirror === true, false);
        this.gunPlacing = false;
        if (!r.ok) {
          const c = r.code;
          return reject(
            c === "insufficient_funds" || c === "cap_reached" || c === "no_build_zone"
              ? c
              : c === "not_allowed"
                ? "role_blocked"
                : "invalid_target",
            pieceId,
          );
        }
        this.completePurchase(actor, requestId, pieceId, this.logisticsLevel(pieceId), this.lastLogisticsPrice);
        this.emitStructurePlaced(r.structureId, pieceId, plot, actor, this.lastLogisticsPrice);
        return ok(r.structureId, 0);
      }
      if (this.production.tuning.isProductionItem(pieceId)) {
        if (role === "temp" && !this.tempPerms.tempCanSpendShared) return reject("role_blocked", pieceId);
        const P = this.production;
        const price = P.quote(pieceId);
        if (price < 0) return reject("cap_reached", pieceId);
        if (this.walletLm < price) return reject("insufficient_funds", pieceId);
        const d = this.world.grid.fromPlotLocal(plot as PlotId, u * 10, v * 10, this.fieldDirScratch);
        for (let k = 0; k < this.sellKind.length; k++) {
          if (this.nearSellPoint(d.x, d.y, d.z, k, B.tuning.noBuildRadiusM)) return reject("no_build_zone", pieceId);
        }
        const f = this.world.grid.frame(plot as PlotId);
        const ang = (rot * TURN_UNITS) / 24;
        const c = cosTurn(ang);
        const s = sinTurn(ang);
        const dx = d.x;
        const dy = d.y;
        const dz = d.z;
        if (
          this.productionBlocked(
            pieceId,
            dx,
            dy,
            dz,
            c * f.north.x + s * f.east.x,
            c * f.north.y + s * f.east.y,
            c * f.north.z + s * f.east.z,
            false,
          )
        )
          return reject("no_build_zone", pieceId);
        this.gunPlacing = true;
        const sid = P.placeAt(
          pieceId,
          dx,
          dy,
          dz,
          c * f.north.x + s * f.east.x,
          c * f.north.y + s * f.east.y,
          c * f.north.z + s * f.east.z,
          tick,
          actor,
          price,
          this.productionHost,
        );
        this.gunPlacing = false;
        if (sid < 0) return reject("cap_reached", pieceId);
        this.walletLm -= price;
        this.completePurchase(actor, requestId, pieceId, Math.min(255, P.owned(pieceId)), price);
        this.emitStructurePlaced(sid, pieceId, plot, actor, price);
        return ok(sid, 0);
      }
      // Services through the gun: Roost / Nest land at the aimed spot (same price, caps and rail feeder as the Desk);
      // the Motor Pool has no world footprint, so it is the Desk purchase. Dump Plate / Dust Vault / Lamp Pylon are not
      // placeable entities yet.
      if (pieceId === ROOST_PIECE_ITEM_ID || pieceId === NEST_ITEM_ID || pieceId === MOTOR_POOL_ITEM_ID) {
        if (role === "temp" && !this.tempPerms.tempCanSpendShared) return reject("role_blocked", pieceId);
        let at: { x: number; y: number; z: number } | null = null;
        if (pieceId !== MOTOR_POOL_ITEM_ID) {
          const d = this.world.grid.fromPlotLocal(plot as PlotId, u * 10, v * 10, this.fieldDirScratch);
          const R = this.config.moonRadiusM;
          const ax = a.px / R - d.x;
          const ay = a.py / R - d.y;
          const az = a.pz / R - d.z;
          if (Math.sqrt(ax * ax + ay * ay + az * az) * R > B.tuning.reachM) return reject("invalid_target", pieceId);
          for (let k = 0; k < this.sellKind.length; k++) {
            if (this.nearSellPoint(d.x, d.y, d.z, k, B.tuning.noBuildRadiusM)) return reject("no_build_zone", pieceId);
          }
          at = { x: d.x * R, y: d.y * R, z: d.z * R };
        }
        const before = this.walletLm;
        const r =
          pieceId === MOTOR_POOL_ITEM_ID
            ? this.purchase(actor, requestId as RequestId, pieceId)
            : this.purchaseRobotItem(actor, requestId as RequestId, pieceId, at);
        if (r === null || !r.ok) {
          const c = r !== null && "code" in r ? (r.code as string) : "";
          return reject(
            c === "insufficient_funds" || c === "cap_reached" || c === "role_blocked" ? c : "invalid_target",
            pieceId,
          );
        }
        const sid = pieceId === MOTOR_POOL_ITEM_ID ? -1 : this.lastRobotStructureId;
        if (sid >= 0) this.emitStructurePlaced(sid, pieceId, plot, actor, Math.max(0, before - this.walletLm));
        return ok(sid, 0);
      }
      return reject("unknown_piece", pieceId);
    }
    if (intent.kind === "build_revert") {
      // Incident Report: Holder / Supervisor revert every building piece of one author.
      if (role !== "holder" && role !== "supervisor") return reject("role_blocked");
      // Same path as the social `incident_revert` (Incident Report recorded, refund per SOCIAL_RULES.incident).
      this.lastRevertRefundLm = 0;
      const r = this.social.apply(
        actor,
        { kind: "incident_revert", requestId, authorSlot: clampInt(intent.authorSlot, 0, MAX_PLAYERS_PER_ROOM - 1) },
        tick,
        this.socialHost,
      );
      return ok(-1, r.ok ? this.lastRevertRefundLm : 0);
    }
    const sid = intent.structureId;
    if (!hasGun) return reject("no_gun");
    const perm = this.buildPermission(actor, sid);
    if (perm !== null) return reject(perm);
    if (intent.kind === "build_shift") {
      if (!B.isBuildingStructure(sid)) return reject("unknown_structure");
      const cur = this.buildReadoutScratch;
      const plot =
        typeof intent.plotId === "number" && Number.isInteger(intent.plotId)
          ? intent.plotId
          : B.structureReadout(B.slotOf(sid), cur)
            ? cur.plotId
            : -1;
      if (plot < 0 || plot >= this.world.grid.count) return reject("invalid_target");
      const hCm =
        typeof intent.hCm === "number" && Number.isFinite(intent.hCm)
          ? clampInt(intent.hCm, -800_000, 800_000)
          : undefined;
      const code = B.shift(
        sid,
        plot,
        clampInt(intent.local?.[0] ?? 0, -2047, 2047),
        clampInt(intent.local?.[1] ?? 0, -2047, 2047),
        clampInt(intent.rot ?? 0, 0, 23),
        hCm,
        intent.snap !== false,
        actor,
        a.px,
        a.py,
        a.pz,
        tick,
        this.buildingHost,
      );
      if (code !== null) return reject(code);
      this.emit("structure.shifted", { tick: tick as Tick, structureId: sid as StructureId, actorSlot: actor });
      return ok(sid, 0);
    }
    if (intent.kind === "build_finish") {
      const code = B.setFinish(sid, intent.finish, intent.tint, actor, tick);
      if (code !== null) return reject(code);
      return ok(sid, 0);
    }
    // build_reclaim: building piece, rail piece, or machine / power piece; refund = price paid.
    let refund: number;
    let pieceId = "";
    if (B.isBuildingStructure(sid)) {
      pieceId = B.pieceIdOf(sid);
      refund = B.remove(sid, actor, tick);
    } else if (this.logistics.isRail(sid)) {
      refund = this.logistics.removeRail(sid, tick);
    } else if (this.logistics.isFormerOrFieldGate(sid)) {
      pieceId = this.logistics.formerOrGatePieceId(sid);
      refund = this.logistics.removeFormerOrGate(sid, tick);
    } else if (this.production.isProductionStructure(sid)) {
      refund = this.production.remove(sid, tick);
    } else return reject("unknown_structure");
    if (refund < 0) return reject("unknown_structure");
    this.walletLm += refund;
    this.emitStructureReclaimed(sid, pieceId, actor, refund);
    return ok(sid, refund);
  }

  private readonly buildReadoutScratch = new StructureReadout();

  /** Reposition / Reclaim / recolour rights (GDD section 6): Holder / Supervisor any; Staff own and Temps'; Temp own. */
  private buildPermission(actor: ActorSlot, structureId: number): BuildingRejectReason | null {
    const role = this.infos[actor]!.role;
    if (role === "holder" || role === "supervisor") return null;
    const B = this.building;
    if (B.isBuildingStructure(structureId)) {
      const author = B.authorOf(structureId);
      if (author === actor) return null;
      if (role === "staff" && (author < 0 || B.authorWasTemp(structureId))) return null;
      return "not_owner";
    }
    // Rails, Puck Formers, Field Gates, machines and power nodes carry their author slot: anyone may Reclaim their own.
    // Staff may Reclaim any of them, Temps only their own (untagged pieces from older saves: Staff and up).
    const author = this.production.isProductionStructure(structureId)
      ? this.production.authorOf(structureId)
      : this.logistics.structureAuthor(structureId);
    if (author >= 0 && author === actor) return null;
    return role === "staff" ? null : "not_owner";
  }

  /** Best owned cleaning tool area rate of `actor` (width x push per stroke cycle), m^2/s. */
  private bestAreaRate(actor: number): number {
    const t = this.tools[actor];
    if (t === undefined) return 0;
    let best = 0;
    for (const tool of this.config.tools) {
      if (!tool.cleans || ((t.owned >> tool.code) & 1) === 0 || tool.periodMs <= 0) continue;
      const r = ((tool.widthCm / 100) * tool.pushM * 1000) / tool.periodMs;
      if (r > best) best = r;
    }
    return best;
  }

  private bestCleaningCode(actor: number): number {
    const t = this.tools[actor];
    if (t === undefined) return 0;
    let best = -1;
    let bestTier = -1;
    for (const tool of this.config.tools) {
      if (!tool.cleans || ((t.owned >> tool.code) & 1) === 0) continue;
      if (tool.tier > bestTier) {
        bestTier = tool.tier;
        best = tool.code;
      }
    }
    return best >= 0 ? best : 0;
  }

  /** Settle pay: grams x dust price x settle.payFrac (x payout multiplier) to the shared wallet. */
  private paySettle(actor: number, grams: number): number {
    const T = this.building.tuning;
    const idx = actor >= 0 && actor < MAX_PLAYERS_PER_ROOM ? actor : MAX_PLAYERS_PER_ROOM;
    const micro = saleMicroLm(grams, T.dustLmPerKg * T.settlePayFrac, this.payoutMult) + this.saleRemMicro[idx]!;
    const lm = Math.floor(micro / 1_000_000);
    this.saleRemMicro[idx] = micro - lm * 1_000_000;
    this.walletLm += lm;
    return lm;
  }

  private plotOfActor(actor: number): number {
    const a = this.avatars[actor];
    return a?.active ? this.world.grid.plotAt(this.unitOf(a.px, a.py, a.pz)) : 0;
  }

  private emitStructurePlaced(
    structureId: number,
    pieceId: string,
    plotId: number,
    actor: number | null,
    costLm: number,
  ): void {
    this.emit("structure.placed", {
      tick: this.tickNo as Tick,
      structureId: structureId as StructureId,
      pieceId,
      plotId: plotId as PlotId,
      actorSlot: actor,
      costLm: costLm as never,
    });
  }

  private emitStructureReclaimed(structureId: number, pieceId: string, actor: number | null, refundLm: number): void {
    this.emit("structure.reclaimed", {
      tick: this.tickNo as Tick,
      structureId: structureId as StructureId,
      pieceId,
      actorSlot: actor,
      refundLm: refundLm as never,
    });
  }

  /** Ghost preview for the build HUD (snapped pose, validity, price, Settle seconds). Never changes state. */
  buildPreview(
    actor: ActorSlot,
    pieceId: string,
    plotId: number,
    uCm: number,
    vCm: number,
    rot: number,
    hCm: number | undefined,
    snap: boolean,
    out: BuildPreviewReadout,
  ): void {
    const a = this.avatars[actor];
    const on = a?.active === true;
    this.building.preview(
      pieceId,
      plotId,
      uCm,
      vCm,
      rot,
      hCm,
      snap,
      on ? a.px : Number.NaN,
      on ? a.py : 0,
      on ? a.pz : 0,
      actor,
      this.buildingHost,
      out,
    );
  }

  /** Structure read-out slots (iterate `buildingStructureReadout(k)` over 0 .. slots - 1). */
  get buildingStructureSlots(): number {
    return this.building.slots;
  }

  buildingStructureReadout(k: number, out: StructureReadout): boolean {
    return this.building.structureReadout(k, out);
  }

  buildingSummary(out: BuildingSummaryReadout): void {
    this.building.summary(out);
  }

  /** M2-W8 local events (placed, removed, shifted, finished, settled; ../building/events). */
  onBuildingEvent(listener: (event: BuildingSimEvent) => void): Unsubscribe {
    return this.building.onEvent(listener);
  }

  /** Sells a production material (machine stand-in uplink, Remote Assay) to the shared wallet; no Railshot credit. */
  private sellProductionMaterial(
    materialId: string,
    lmPerKg: number,
    grams: number,
    seller: number,
    tick: number,
    source: SaleSource,
  ): number {
    const idx = seller >= 0 && seller < MAX_PLAYERS_PER_ROOM ? seller : MAX_PLAYERS_PER_ROOM;
    const micro = saleMicroLm(grams, lmPerKg, this.payoutMult) + this.saleRemMicro[idx]!;
    const lm = Math.floor(micro / 1_000_000);
    this.saleRemMicro[idx] = micro - lm * 1_000_000;
    this.walletLm += lm;
    this.emit("cargo.sold", {
      tick: tick as Tick,
      source,
      actorSlot: seller >= 0 && seller < MAX_PLAYERS_PER_ROOM ? seller : null,
      materialId,
      kg: grams / 1000,
      lm,
      walletLm: this.walletLm,
    });
    return lm;
  }

  /** Drains up to `maxGrams` from `actor`'s Dust Cells (equipped first, then by tool code). Returns grams taken. */
  private takeCellDust(actor: number, maxGrams: number): number {
    const t = this.tools[actor];
    if (t === undefined || !this.avatars[actor]?.active) return 0;
    let left = maxGrams;
    let taken = 0;
    while (left > 0) {
      const code = this.pourableCell(t);
      if (code < 0) break;
      const have = t.cellGrams[code]!;
      const g = have < left ? have : left;
      t.cellGrams[code] = have - g;
      if (code === t.toolCode) relatchCell(this.config, t);
      taken += g;
      left -= g;
    }
    return taken;
  }

  // ---- World travel and exploration (M2-W1-T02; world-travel/, exploration/) ----------------------------------------

  /**
   * Relay Pad teleport or Outpost Recall start / cancel (local intents until promoted into ControlIntent). The fee is
   * charged when the windup / hold starts and refunded on cancel. All roles may travel (fees are small conveniences).
   */
  applyTravelIntent(actor: ActorSlot, intent: TravelIntent): TravelIntentResult {
    const tr = this.travel;
    const host = this.travelHost;
    let code: TravelRejectReason | null;
    if (tr === null || host === null || !this.avatars[actor]?.active) code = "disabled";
    else if (intent.kind === "relay_teleport") code = tr.requestRelay(actor, intent.outpostId, this.tickNo, host);
    else if (intent.action === "cancel") code = tr.cancel(actor, "player", this.tickNo, host) ? null : "disabled";
    else code = tr.requestRecall(actor, this.tickNo, host);
    if (code !== null) {
      this.counters.intentsRejected++;
      return { requestId: intent.requestId, ok: false, code };
    }
    return { requestId: intent.requestId, ok: true, walletAfter: this.walletLm };
  }

  /** Listener for the local world events (`travel.*`, `outpost.visited`, `stray_cargo.found`, `survey.scanned`). */
  /** M2-W3 vehicle events (spawned, stored, seat_changed, cargo_loaded / unloaded, hopper_unloaded; ./vehicles/intents). */
  onVehicleEvent(listener: (event: VehicleSimEvent) => void): Unsubscribe {
    return this.vehicles.onEvent(listener);
  }

  /** Motor Pool rows (SCR-12) for `slot`: every vehicle with price, copies and per-vehicle upgrade items. Allocates. */
  motorPoolRows(slot: ActorSlot): MotorPoolKindRow[] {
    return this.vehicles.motorPoolRows(slot, this.purchaseDiscountFrac);
  }

  /** Applies a vehicle intent (summon, store, mount, dismount, cargo); see ./vehicles/intents. */
  applyVehicleIntent(actor: ActorSlot, intent: VehicleIntentLocal): VehicleIntentResult {
    const requestId = intent.requestId;
    const a = this.avatars[actor];
    if (!a?.active) {
      this.counters.intentsRejected++;
      return { requestId, ok: false, code: "not_allowed" };
    }
    const host = this.vehicleHost;
    const tick = this.tickNo;
    const V = this.vehicles;
    let r: VehicleRejectReason | null;
    switch (intent.kind) {
      case "vehicle_summon": {
        const k = intent.kindId === undefined ? -1 : V.tuning.kinds.findIndex((x) => x.id === intent.kindId);
        if (intent.kindId !== undefined && k < 0) r = "not_owned";
        else if (V.riding[actor]! >= 0) r = "busy";
        else {
          const loanerDeny = this.loanerSummonDenied(actor, intent.kindId);
          if (loanerDeny !== null) {
            this.denyPermission(actor, intent.kind, loanerDeny);
            r = "not_allowed";
          } else {
            // A Temp's unnamed summon calls the lent kind (never the default pick, which may be excluded).
            const lentId =
              this.infos[actor]!.role === "temp" && this.shiftType !== "solo"
                ? this.social.loaners[actor]?.vehicleKindId
                : undefined;
            const kk = k < 0 && lentId != null ? V.tuning.kinds.findIndex((x) => x.id === lentId) : k;
            r = V.summon(actor, kk, a.px, a.py, a.pz, a.fx, a.fy, a.fz, tick, host);
            if (r === null && this.infos[actor]!.role === "temp" && this.shiftType !== "solo")
              this.loanerSummonTick[actor] = tick;
          }
        }
        break;
      }
      case "vehicle_store":
        r = V.storeVehicle(actor, tick, host);
        break;
      case "vehicle_mount": {
        const i = intent.vehicleId - VEHICLE_ENTITY_ID_BASE;
        if (!(i >= 0 && i < V.store.vehicles.length)) r = "unknown_vehicle";
        else {
          const role = this.infos[actor]!.role;
          const shared = role !== "temp" || this.tempPerms.tempCanDriveShared;
          r = V.mount(actor, a.px, a.py, a.pz, shared, i, intent.seat ?? -1, tick, host);
          if (r === null) {
            const t = this.tools[actor]!;
            t.sweeping = t.detailing = t.wasActive = t.inContact = t.anchorValid = false;
            t.laneLocked = false;
          }
        }
        break;
      }
      case "vehicle_dismount":
        r = this.dismountActor(actor, tick);
        break;
      case "vehicle_cargo": {
        const i = intent.vehicleId - VEHICLE_ENTITY_ID_BASE;
        r = V.cargoIntent(actor, a.px, a.py, a.pz, i, intent.action, intent.cargoKind, tick, host);
        break;
      }
      default:
        r = "invalid_target";
    }
    if (r !== null) {
      this.counters.intentsRejected++;
      return { requestId, ok: false, code: r };
    }
    return { requestId, ok: true };
  }

  onWorldEvent(listener: (event: WorldSimEvent) => void): Unsubscribe {
    this.worldListeners.push(listener);
    return () => {
      const k = this.worldListeners.indexOf(listener);
      if (k >= 0) this.worldListeners.splice(k, 1);
    };
  }

  /** Travel read-out of a slot (HUD windup / hold ring); false without world content or for an inactive slot. */
  travelReadout(slot: ActorSlot, out: TravelReadout): boolean {
    if (this.travel === null || !this.avatars[slot]?.active) return false;
    this.travel.readout(slot, out);
    return true;
  }

  /** Stray Cargo placements (0 without world content) and placement `k` into `out`. */
  get strayCargoCount(): number {
    return this.strayCargo?.count ?? 0;
  }

  strayCargoAt(k: number, out: StrayCargoReadout): boolean {
    return this.strayCargo?.readout(k, out) ?? false;
  }

  /** Survey Points (0 without world content), site `k`, and a slot's scan in progress. */
  get surveyPointCount(): number {
    return this.survey?.count ?? 0;
  }

  surveyPointAt(k: number, out: SurveyReadout): boolean {
    return this.survey?.readout(k, out) ?? false;
  }

  surveyScanReadout(slot: ActorSlot, out: SurveyReadout): boolean {
    return this.survey?.slotReadout(slot, out) ?? false;
  }

  /** Steep plots stamped by a slot's own work this shift (Review `stampSteepByHand`); 0 without a Steep set. */
  steepHandStamps(slot: ActorSlot): number {
    return this.steepPlots?.handStamps[slot] ?? 0;
  }

  private stepWorld(tick: number): void {
    if (this.travel !== null && this.travelHost !== null) this.travel.step(tick, this.travelHost);
    if (this.strayCargo !== null && this.strayHost !== null) this.strayCargo.step(this.strayHost);
    if (this.survey !== null && this.surveyHost !== null) this.survey.step(this.surveyHost);
  }

  /** Arrival of a Relay / Recall: a fresh spawn at the target (carried cargo follows), tool contact dropped. */
  private teleportActor(slot: number, ux: number, uy: number, uz: number): void {
    const a = this.avatars[slot]!;
    if (this.pourAt[slot]! >= 0) this.endPour(slot, this.tickNo);
    this.endFormerPour(slot, this.tickNo);
    const fx = a.fx;
    const fy = a.fy;
    const fz = a.fz;
    spawnAvatar(a, this.config, this.world.ground, ux, uy, uz);
    // Keep the facing as a tangent at the new site (project out the radial part).
    const d = fx * ux + fy * uy + fz * uz;
    const tx = fx - d * ux;
    const ty = fy - d * uy;
    const tz = fz - d * uz;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (tl > 1e-6) {
      a.fx = tx / tl;
      a.fy = ty / tl;
      a.fz = tz / tl;
    }
    const t = this.tools[slot]!;
    t.sweeping = t.detailing = t.wasActive = t.inContact = t.anchorValid = false;
    t.headValid = t.lastContactValid = t.laneLocked = false;
  }

  private onStrayCargoFound(slot: number, index: number, lm: number, walletLm: number): void {
    const f = this.strayCargo!;
    const tick = this.tickNo as Tick;
    const size = f.sizeCode[index]!;
    const sizeId = STRAY_CARGO_SIZE_IDS[size] ?? "near_parcel";
    this.emit("collectible.found", { tick, actorSlot: slot, kind: "stray_cargo", id: sizeId, lm, walletLm });
    if (this.worldListeners.length === 0) return;
    this.emitWorld("stray_cargo.found", {
      tick,
      actorSlot: slot,
      index,
      placementId: f.ids[index]!,
      size: sizeId,
      lm,
      foundCount: f.foundCount,
      total: f.count,
    });
  }

  private onSurveyScanned(slot: number, site: number, lm: number, walletLm: number): void {
    const sv = this.survey!;
    const tick = this.tickNo as Tick;
    const id = sv.ids[site]!;
    this.emit("collectible.found", { tick, actorSlot: slot, kind: "survey_point", id, lm, walletLm });
    if (this.worldListeners.length === 0) return;
    this.emitWorld("survey.scanned", {
      tick,
      actorSlot: slot,
      surveyId: id,
      featureName: sv.featureNames[site]!,
      memoTitle: sv.memoTitles[site]!,
      memo: sv.memos[site]!,
      lm,
      scannedCount: sv.scannedCount,
      total: sv.count,
    });
  }

  /** World save as META keys (u8 values, non-zero only): `xo` visited, `xs<i>` survey bytes, `xc<i>` cargo bytes. */
  private worldRecord(): Record<string, number> {
    const out: Record<string, number> = {};
    const tr = this.travel;
    if (tr !== null && tr.visitedMask !== 1 << tr.outposts.home) out[WORLD_VISITED_SAVE_KEY] = tr.visitedMask;
    const sv = this.survey;
    if (sv !== null) {
      for (let i = 0; i < (sv.count + 7) >>> 3; i++) {
        const b = (sv.mask >>> (8 * i)) & 0xff;
        if (b !== 0) out[`${WORLD_SURVEY_SAVE_KEY_PREFIX}${i}`] = b;
      }
    }
    const sc = this.strayCargo;
    if (sc !== null) {
      for (let i = 0; i < sc.byteCount; i++) {
        const b = sc.foundByte(i);
        if (b !== 0) out[`${WORLD_CARGO_SAVE_KEY_PREFIX}${i}`] = b;
      }
    }
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const stamps = Math.min(255, this.steepPlots?.handStamps[s] ?? 0);
      if (stamps !== 0) out[`${WORLD_STEEP_STAMPS_SAVE_KEY_PREFIX}${s}`] = stamps;
      const bits = this.suitSaveBits(s);
      if (bits !== 0) out[`${WORLD_SUIT_BITS_SAVE_KEY_PREFIX}${s}`] = bits;
    }
    return out;
  }

  /** Steep announced / Ballast on / Visor on of a slot as save bits (0 when none). */
  private suitSaveBits(s: number): number {
    return (
      ((this.onboardingSent[s]! & STEEP_SENT_BIT) !== 0 ? 1 : 0) |
      (this.suit.ballastOn[s] === 1 ? 2 : 0) |
      (this.suit.visorOn[s] === 1 ? 4 : 0)
    );
  }

  /** Reads and removes the world keys from a validated gear record; travel in progress is dropped (fees saved). */
  private restoreWorldRecord(gear: Record<string, number>): void {
    const tr = this.travel;
    if (tr !== null) {
      tr.setVisitedMask(gear[WORLD_VISITED_SAVE_KEY] ?? 0);
      tr.clearInProgress();
    }
    delete gear[WORLD_VISITED_SAVE_KEY];
    const sv = this.survey;
    if (sv !== null) {
      let mask = 0;
      for (let i = 0; i < (sv.count + 7) >>> 3; i++) {
        const key = `${WORLD_SURVEY_SAVE_KEY_PREFIX}${i}`;
        mask |= ((gear[key] ?? 0) & 0xff) << (8 * i);
        delete gear[key];
      }
      sv.setMask(mask);
    }
    const sc = this.strayCargo;
    if (sc !== null) {
      sc.setFoundBytes((i) => gear[`${WORLD_CARGO_SAVE_KEY_PREFIX}${i}`] ?? 0);
      for (let i = 0; i < sc.byteCount; i++) delete gear[`${WORLD_CARGO_SAVE_KEY_PREFIX}${i}`];
    }
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const stampKey = `${WORLD_STEEP_STAMPS_SAVE_KEY_PREFIX}${s}`;
      if (this.steepPlots !== null) this.steepPlots.handStamps[s] = gear[stampKey] ?? 0;
      delete gear[stampKey];
      const bitsKey = `${WORLD_SUIT_BITS_SAVE_KEY_PREFIX}${s}`;
      this.restoredSuitBits[s] = gear[bitsKey] ?? 0;
      delete gear[bitsKey];
      this.onboardingSent[s] =
        (this.onboardingSent[s]! & ~STEEP_SENT_BIT) | ((this.restoredSuitBits[s]! & 1) !== 0 ? STEEP_SENT_BIT : 0);
    }
  }

  private emitWorld<K extends WorldEventName>(name: K, payload: WorldEventMap[K]): void {
    if (this.worldListeners.length === 0) return;
    const e = { name, payload } as WorldSimEvent;
    for (const l of this.worldListeners) l(e);
  }

  // ---- M2-W10 co-op and social ---------------------------------------------------------------------------------------

  /**
   * Social intents (sim/social): `member_set`, `permissions_set`, `incident_revert`, `cleanup_order`, `service_call`.
   * Pass `SOCIAL_HOST_ACTOR` (-1) for the host's own trusted calls (member join / leave / appoint, permission sync);
   * a player actor is gated by ROLE_CAPABILITY_TABLE and every refusal emits `permission.denied`.
   */
  applySocialIntent(actor: ActorSlot | typeof SOCIAL_HOST_ACTOR, intent: SocialIntent): SocialIntentResult {
    const r = this.social.apply(actor, intent, this.tickNo, this.socialHost);
    if (!r.ok) this.counters.intentsRejected++;
    return r;
  }

  /** Roster readout: roles, Loaner Kits, permissions, cleanup orders, Incident Reports, Service Calls (plain data). */
  socialRoster(): SocialRosterReadout {
    return this.social.roster(this.tickNo, this.socialHost);
  }

  /** Revision of the roster (cheap change check before `socialRoster()`). */
  get socialRevision(): number {
    return this.social.revision;
  }

  /** True when `actor` holds `cap` now (Solo: always). */
  actorCan(actor: ActorSlot, cap: Parameters<typeof roleAllows>[1]): boolean {
    if (this.avatars[actor]?.active !== true) return false;
    return roleAllows(this.infos[actor]!.role, cap, this.tempPerms, this.shiftType);
  }

  /** Host clock for the Service Call daily cap: UTC day number (days since 1970-01-01). */
  setUtcDay(day: number): void {
    this.brightside.setUtcDay(day);
    this.social.setUtcDay(day);
  }

  /** Social save keys for SaveProgress (`SocialStateSchema`). */
  captureSocialState(): SocialState {
    return this.social.captureState(this.tempPerms, this.tickNo, this.config.tickHz);
  }

  /** Restores SaveProgress social keys (untrusted; false when invalid). Call between ticks. */
  restoreSocialState(input: SocialStateInput): boolean {
    const p = this.social.restoreState(input, this.world.grid.count);
    if (p === null) return false;
    this.setTempPermissions(p);
    return true;
  }

  /**
   * Loaner Kit vehicles (GDD 7.5, SOCIAL_RULES.loaner, moderation.loanerKit): a Temp may summon only the lent kind
   * (never an excluded kind such as the Behemoth), at most `maxVehiclesOut` Temp vehicles out at once, and not within
   * `vehicleSummonCooldownS` of their last summon. Null when allowed (non-Temps and Solo always).
   */
  private loanerSummonDenied(
    actor: number,
    kindId: string | undefined,
  ): "role_blocked" | "loaner_vehicle_limit" | null {
    if (this.shiftType === "solo" || this.infos[actor]!.role !== "temp") return null;
    const kit = this.social.loaners[actor] ?? null;
    const lent = kit?.vehicleKindId ?? null;
    if (lent === null) return "role_blocked";
    if (kindId !== undefined && (kindId !== lent || SOCIAL_RULES.loaner.excludedVehicleKinds.includes(kindId)))
      return "role_blocked";
    const last = this.loanerSummonTick[actor]!;
    if (last >= 0 && this.tickNo - last < Math.round(SOCIAL_RULES.loaner.vehicleSummonCooldownS * this.config.tickHz)) {
      return "loaner_vehicle_limit";
    }
    let out = 0;
    const vs = this.vehicles.store.vehicles;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i]!;
      if (!v.active || v.ownerSlot < 0 || v.ownerSlot === actor || v.ownerSlot >= MAX_PLAYERS_PER_ROOM) continue;
      if (this.avatars[v.ownerSlot]!.active && this.infos[v.ownerSlot]!.role === "temp") out++;
    }
    return out >= this.loanerKit.maxVehiclesOut ? "loaner_vehicle_limit" : null;
  }

  private denyPermission(
    actor: number,
    intentKind: string,
    code: "role_blocked" | "not_owner" | "loaner_cap" | "loaner_vehicle_limit",
  ): void {
    this.emit("permission.denied", { tick: this.tickNo as Tick, actorSlot: actor, intentKind, code });
  }

  /** Incident Revert: every building piece of `authorSlot`, `frac` of the paid price back to the shared wallet. */
  private revertAuthor(actor: number, authorSlot: number, frac: number): { count: number; refundLm: number } {
    const B = this.building;
    const tick = this.tickNo;
    const by = actor >= 0 ? actor : authorSlot;
    let refund = 0;
    let count = 0;
    for (const sid of B.authoredBy(authorSlot)) {
      const pieceId = B.pieceIdOf(sid);
      const r = B.remove(sid, by, tick, true);
      if (r < 0) continue;
      const back = Math.floor(r * frac);
      refund += back;
      count++;
      this.emitStructureReclaimed(sid, pieceId, actor >= 0 ? actor : null, back);
    }
    this.walletLm += refund;
    this.lastRevertRefundLm = refund;
    return { count, refundLm: refund };
  }

  /** Brightside Service Call finish: sweeps the whole plot with non-player strokes; plot events pay nothing. */
  private serviceClear(plot: number, tick: number): number {
    if (this.ledger.isEmptyPlot(plot as PlotId)) return 0;
    const st = this.serviceStroke;
    const res = this.serviceResult;
    const widthCm = 200;
    const spacing = 1800;
    const circ = this.plotCircumMm;
    const lanes = Math.min(64, Math.floor((2 * circ) / spacing) + 1);
    const segMm = 3800;
    let mg = 0;
    this.unpaidDrain = true;
    for (let l = 0; l < lanes; l++) {
      const v = -circ + l * spacing;
      for (let u0 = -circ; u0 < circ; u0 += segMm) {
        const u1 = Math.min(circ, u0 + segMm);
        st.anchor = plot as PlotId;
        st.startUMm = u0;
        st.startVMm = v;
        st.endUMm = u1;
        st.endVMm = v;
        st.widthCm = widthCm;
        st.depth16 = ROBOT_DEPTH16;
        st.toolCode = 0;
        st.tick = tick as Tick;
        st.actorSlot = STROKE_NON_PLAYER_ACTOR_SLOT_MIN;
        st.inputSeq = 0;
        res.clear();
        this.ledger.applyStroke(st, res);
        mg += res.milligrams;
        if (this.strokes < this.strokePool.length) copyStroke(st, this.strokePool[this.strokes++]!);
        this.drainPlotEvents(false, tick);
      }
    }
    this.unpaidDrain = false;
    return Math.floor(mg / 1000);
  }

  /** Loaner Kit: best cleaning tool any member owns (up to SOCIAL_RULES.loaner.maxToolTier) and their other tools. */
  private grantLoaner(slot: number): LoanerKit {
    const cfg = this.config;
    let union = 0;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++)
      if (s !== slot && this.avatars[s]!.active) union |= this.tools[s]!.owned;
    let best = -1;
    let bestTier = -1;
    let mask = 0;
    for (const tool of cfg.tools) {
      if (((union >> tool.code) & 1) === 0) continue;
      if (!tool.cleans) mask |= 1 << tool.code;
      else if (tool.tier <= SOCIAL_RULES.loaner.maxToolTier && tool.tier > bestTier) {
        bestTier = tool.tier;
        best = tool.code;
      }
    }
    if (best >= 0) mask |= 1 << best;
    const t = this.tools[slot];
    if (t !== undefined) {
      this.loanerToolMask[slot] = mask & ~t.owned;
      t.owned |= mask;
      this.normalizeHolster(slot, this.holsterMask[slot]!);
    }
    const toolIds: string[] = [];
    for (const tool of cfg.tools) if ((mask >> tool.code) & 1 && toolIds.length < 8) toolIds.push(tool.id);
    let vehicleKindId: string | null = null;
    for (const k of this.vehicles.ownedKindIds())
      if (!SOCIAL_RULES.loaner.excludedVehicleKinds.includes(k)) vehicleKindId = k;
    return {
      toolIds,
      vehicleKindId,
      spentInWindowLm: this.loanerSpent[slot] ?? 0,
      windowStartTick: (this.loanerWindowStart[slot] ?? 0) >>> 0,
    };
  }

  private returnLoaner(slot: number): void {
    const t = this.tools[slot];
    const lent = this.loanerToolMask[slot]! & ~this.standardIssueOwned;
    this.loanerToolMask[slot] = 0;
    if (t === undefined || lent === 0) return;
    t.owned &= ~lent;
    if (((t.owned >> t.toolCode) & 1) === 0) {
      t.toolCode = this.lowestOwnedCleaningTool(t.owned);
      relatchCell(this.config, t);
    }
    this.normalizeHolster(slot, this.holsterMask[slot]!);
  }

  // ---- M2-CP-T03..T05 Brightside Program (custom progression) ---------------------------------------------------------

  /**
   * Room-side custom progression intents (`flight_plan_buy`, `refit_buy`, `grade_buy`, `work_front_tag`,
   * `formation_set`, `remote_assay_pour`, `free_issue_claim`, `docket_accept`). `module_off` while disabled.
   */
  applyCustomProgressionIntent(actor: ActorSlot, intent: CustomProgressionSimIntent): CustomProgressionResult {
    const r =
      intent.kind === "convoy_record" || intent.kind === "convoy_run"
        ? this.convoy.apply(actor, intent, this.tickNo, this.convoyHost)
        : this.brightside.apply(actor, intent, this.tickNo, this.brightsideHost);
    if (!r.ok) this.counters.intentsRejected++;
    return r;
  }

  /** DEV ONLY: issue the next Shift Docket immediately (see `BrightsideController.devForceDocket`). Local worker only. */
  devForceDocket(): boolean {
    return this.brightside.devForceDocket(this.tickNo, this.brightsideHost);
  }

  /** DEV ONLY: put the avatar of `slot` at the unit direction (look-capture teleport; local worker only). */
  devTeleport(slot: number, ux: number, uy: number, uz: number): void {
    this.teleportActor(slot, ux, uy, uz);
  }

  /** SaveProgress custom progression keys (`CustomProgressionStateSchema`; zero state while disabled / untouched). */
  customProgressionState(): CustomProgressionState {
    return this.brightside.captureState();
  }

  /** Restores SaveProgress custom progression keys (untrusted; false when invalid). Call between ticks. */
  restoreCustomProgressionState(input: CustomProgressionStateInput | undefined): boolean {
    this.convoy.resetRuntime();
    return this.brightside.restoreState(input, this.brightsideHost);
  }

  /**
   * Re-applies the members' Certification / Benefit effects: room-wide robot rate (Aviary: any present member with it
   * equipped) and Work Front radius (Dispatch); per member the Spot Check range (Finisher), tool rate (Finisher), Lope
   * (Lope Training), throw (Railhand), driven vehicle cruise (Driver), swap time (Quick Clip), Settle rate (Assembly)
   * and the contract-start pack (Signing Bonus, Pre-Approved Motor Pool, Fleet Voucher). Emits
   * `member.modifiers_changed` when a member's resolved set changed (the client applies `vehicleCameraSteady`).
   * Cold path (profile / equip / join / leave); the per-tick reads use the cached per-slot arrays.
   */
  private refreshMemberEffects(): void {
    const present = (s: number): boolean => this.avatars[s]?.active === true;
    let robot = 1;
    let radius = 1;
    for (const c of this.certDefs) {
      if (!this.locker.anyEquipped(c.id, present)) continue;
      for (const e of c.effects) {
        if (e.op !== "mul" || e.value === undefined) continue;
        if (e.stat === "robot.albatross.rateMult") robot *= e.value;
        else if (e.stat === "workFront.radiusMult") radius *= e.value;
      }
    }
    this.brightside.setMemberEffects({ robotRateMult: robot, workFrontRadiusMult: radius }, this.brightsideHost);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (!present(s)) {
        this.mToolRate[s] = this.mLope[s] = this.mThrow[s] = this.mVehSpeed[s] = this.mSwap[s] = this.mBuild[s] = 1;
        this.mToolRateNeutral[s] = 1;
        this.mBoostCap[s] = 1;
        this.lastModifiers[s] = null;
        continue;
      }
      const m = this.memberModifiers(s as ActorSlot);
      this.setSpotCheckRange(s as ActorSlot, m.spotCheckRangeM);
      this.mToolRate[s] = m.toolRateMult;
      this.mToolRateNeutral[s] = m.toolRateMult === 1 ? 1 : 0;
      this.mLope[s] = m.lopeSpeedMult;
      this.mThrow[s] = m.throwSpeedMult;
      this.mVehSpeed[s] = m.vehicleSpeedMult;
      this.mBoostCap[s] = m.vehicleBoostMeterMult ?? 1;
      this.mSwap[s] = m.toolSwapTimeMult;
      this.mBuild[s] = m.buildRateMult;
      const last = this.lastModifiers[s];
      if (last === null || last === undefined || !sameModifiers(last, m)) {
        this.lastModifiers[s] = m;
        this.emit("member.modifiers_changed", { tick: this.tickNo as Tick, actorSlot: s, modifiers: m });
      }
      this.applyBenefitPack(s as ActorSlot, m);
    }
  }

  /**
   * Resolved Certification / Benefit effects of member `slot` (meta.json effect stats; neutral when the meta module
   * is off or the member owns nothing). Plain data, allocates: UI / cold path only.
   */
  /**
   * Plot-centre unit direction of Core Sample `index` into `out` (Brightside Core Samples, R3); false when the samples
   * are not placed yet or `index` is out of range. No allocation.
   */
  coreSampleDirOf(index: number, out: { x: number; y: number; z: number }): boolean {
    const plots = this.brightside.coreSamplePlots;
    if (!Number.isInteger(index) || index < 0 || index >= plots.length) return false;
    const plot = plots[index]!;
    if (plot < 0 || plot >= this.world.grid.count) return false;
    const c = this.world.grid.centerDirection(plot as PlotId);
    out.x = c.x;
    out.y = c.y;
    out.z = c.z;
    return true;
  }

  memberModifiers(slot: ActorSlot): MemberModifiers {
    const L = this.locker;
    const pos = (v: number): number => (v > 0 && Number.isFinite(v) ? v : 1);
    const base = this.config.spotCheckBaseRangeM;
    return {
      toolRateMult: pos(L.memberStat(slot, "toolRateMult", 1)),
      lopeSpeedMult: pos(L.memberStat(slot, "lopeSpeedMult", 1)),
      throwSpeedMult: pos(L.memberStat(slot, "throwSpeedMult", 1)),
      vehicleSpeedMult: pos(L.memberStat(slot, "vehicleSpeedMult", 1)),
      toolSwapTimeMult: pos(L.memberStat(slot, "toolSwapTimeMult", 1)),
      buildRateMult: pos(L.memberStat(slot, "build.rateMult", 1)),
      spotCheckRangeM: Math.max(base, L.memberStat(slot, "spotCheckRangeM", base)),
      signingBonusLm: Math.max(0, Math.floor(L.memberStat(slot, "signingBonusLm", 0))),
      startsWithMotorPool: L.memberStat(slot, "startsWithMotorPool", 0) > 0,
      startVehicleTier: Math.max(0, Math.floor(L.memberStat(slot, "startVehicleTier", 0))),
      vehicleCameraSteady: L.memberStat(slot, "vehicleCameraSteady", 0) > 0,
      remoteAssayEarly: L.memberStat(slot, "remoteAssay.gateReview", 0) > 0,
      vehicleBoostMeterMult: pos(L.memberStat(slot, "vehicleBoostMeterMult", 1)),
    };
  }

  /**
   * Contract-start Benefits, once per member (player id) per Contract, on the first refresh after the member's profile
   * is known: Signing Bonus Lumens into the shared wallet, free issues for the Motor Pool / the Fleet Voucher vehicle
   * (claimed through `free_issue_claim`). Needs the custom progression layer (the paid list lives in its save keys).
   */
  private applyBenefitPack(slot: ActorSlot, m: MemberModifiers): void {
    const bs = this.brightside;
    if (!bs.on || !bs.module("meta") || !this.profileSeeded[slot]) return;
    const pid = this.infos[slot]!.playerId as string;
    if (pid.length === 0 || bs.benefitPackPaid.includes(pid)) return;
    if (bs.benefitPackPaid.length >= 64) bs.benefitPackPaid.shift();
    bs.benefitPackPaid.push(pid);
    bs.markDirty();
    const tick = this.tickNo as Tick;
    if (m.signingBonusLm > 0) {
      this.walletLm += m.signingBonusLm;
      this.emit("benefit.applied", { tick, actorSlot: slot, benefitId: "benefit.signing_bonus", lm: m.signingBonusLm });
    }
    const queue = (benefitId: string, issueId: string): void => {
      if (bs.freeIssuesPending.length >= 64) return;
      bs.freeIssuesPending.push(issueId);
      this.emit("benefit.applied", { tick, actorSlot: slot, benefitId, lm: 0, issueId });
    };
    if (m.startsWithMotorPool) queue("benefit.pre_approved_motor_pool", `piece:${MOTOR_POOL_ITEM_ID}`);
    if (m.startVehicleTier > 0) {
      const kind = this.vehicles.tuning.kinds.find((k) => k.tier === m.startVehicleTier);
      if (kind !== undefined) queue("benefit.fleet_voucher", `vehicle:${kind.id}`);
    }
  }

  /** Effective tool rows of member `s` (board rows with the member's tool rate applied); cached, rebuilt on change. */
  private toolsOf(s: number): readonly ToolTuning[] {
    const base = this.mods.tools;
    const rate = this.mToolRate[s]!;
    if (rate === 1) return base;
    if (this.memberToolsSrc[s] === base && this.memberToolsRate[s] === rate) return this.memberTools[s]!;
    const cfg = this.config;
    const rows = Object.freeze(
      base.map((t) => {
        if (!t.cleans) return t;
        const periodMs = Math.max(cfg.stepMs, Math.round(t.periodMs / rate));
        return Object.freeze({ ...t, periodMs, contactMs: Math.round(periodMs * cfg.toolFeel.contactFrac) });
      }),
    );
    this.memberToolsSrc[s] = base;
    this.memberToolsRate[s] = rate;
    this.memberTools[s] = rows;
    return rows;
  }

  /** Cargo config of member `s` for throws (board Strong Arm x the member's throw multiplier); cached. */
  private cargoCfgOf(s: number): SimConfig {
    const base = this.mods.cargoCfg;
    const mult = this.mThrow[s]!;
    if (mult === 1) return base;
    if (this.memberCargoSrc[s] === base && this.memberCargoMult[s] === mult) return this.memberCargo[s]!;
    const c = Object.freeze({
      ...base.cargo,
      throwMinMps: base.cargo.throwMinMps * mult,
      throwMaxMps: base.cargo.throwMaxMps * mult,
    });
    const out: SimConfig = Object.freeze({ ...base, cargo: c });
    this.memberCargoSrc[s] = base;
    this.memberCargoMult[s] = mult;
    this.memberCargo[s] = out;
    return out;
  }

  /** Holster swap ticks of member `s` (Quick Clip shortens it). */
  private swapTicksOf(s: number): number {
    const n = this.config.holsterSwapTicks;
    const m = this.mSwap[s]!;
    return m === 1 ? n : Math.max(0, Math.round(n * m));
  }

  /** Price of the next Brightside Monument tier (UI). */
  monumentPriceLm(): number {
    return this.brightside.monumentPriceLm(this.brightsideHost);
  }

  /** Remote Assay cooldown / uplink of a member (UI ring; runtime only). */
  remoteAssayRuntime(slot: ActorSlot): { cooldownRemainingS: number; uplinkRemainingS: number } {
    return this.brightside.assayRuntime(slot, this.tickNo, this.config.tickHz);
  }

  /** Core Sample plots (sample id = index); empty until Review 3. */
  get coreSamplePlots(): readonly number[] {
    return this.brightside.coreSamplePlots;
  }

  /** Brightside state as `cp:` META data keys (key = prefix + index char + JSON chunk; value = index). */
  private brightsideKeys(): Record<string, number> {
    const text = this.brightside.encodeCheckpoint();
    const out: Record<string, number> = {};
    if (text.length === 0) return out;
    const chunk = SIM_CHECKPOINT_MAX_GEAR_KEY_BYTES - CHECKPOINT_CUSTOM_KEY_PREFIX.length - 1;
    let i = 0;
    for (let k = 0; i < text.length && k < 64; k++, i += chunk) {
      out[`${CHECKPOINT_CUSTOM_KEY_PREFIX}${String.fromCharCode(0x30 + k)}${text.slice(i, i + chunk)}`] = k;
    }
    // Past the 64 one-character chunks: `~` + two base-36 digits (chunk number after the 64) + text.
    for (let k = 0; i < text.length; k++, i += chunk - 2) {
      const tag = k.toString(36).padStart(2, "0");
      out[`${CHECKPOINT_CUSTOM_KEY_PREFIX}~${tag}${text.slice(i, i + chunk - 2)}`] = 0;
    }
    return out;
  }

  private restoreBrightsideKeys(gear: Record<string, number>): void {
    const parts: string[] = [];
    for (const key of Object.keys(gear)) {
      if (!key.startsWith(CHECKPOINT_CUSTOM_KEY_PREFIX)) continue;
      const at = CHECKPOINT_CUSTOM_KEY_PREFIX.length;
      const k = key.charCodeAt(at) - 0x30;
      if (key[at] === "~") {
        const tag = key.slice(at + 1, at + 3);
        if (/^[0-9a-z]{2}$/.test(tag)) parts[64 + Number.parseInt(tag, 36)] = key.slice(at + 3);
      } else if (k >= 0 && k < 64) parts[k] = key.slice(at + 1);
      delete gear[key];
    }
    let text = "";
    for (let k = 0; k < parts.length; k++) {
      if (parts[k] === undefined) {
        text = "";
        break;
      }
      text += parts[k];
    }
    if (!this.brightside.decodeCheckpoint(text, this.brightsideHost))
      this.brightside.decodeCheckpoint("", this.brightsideHost);
  }

  private makeBrightsideHost(): BrightsideHost {
    const cfg = this.config;
    const grid = this.world.grid;
    const scratch: BrightsideVec3 = { x: 0, y: 1, z: 0 };
    return {
      tickHz: cfg.tickHz,
      moonRadiusM: cfg.moonRadiusM,
      plotCount: grid.count,
      emit: (name, payload) => this.emit(name, payload),
      isPresent: (s) => s >= 0 && s < MAX_PLAYERS_PER_ROOM && this.avatars[s]!.active,
      wallet: () => this.walletLm,
      spend: (lm) => {
        this.walletLm -= lm;
      },
      pay: (lm) => {
        this.walletLm += lm;
      },
      shinePolished: () => this.shinePolished,
      avatarDir: (s, out) => {
        const a = this.avatars[s];
        if (!a?.active) return false;
        const l = Math.sqrt(a.px * a.px + a.py * a.py + a.pz * a.pz) || 1;
        out.x = a.px / l;
        out.y = a.py / l;
        out.z = a.pz / l;
        return true;
      },
      plotDir: (plot, out) => {
        const c = grid.centerDirection(plot as PlotId);
        out.x = c.x;
        out.y = c.y;
        out.z = c.z;
      },
      beaconDir: (index, out) => this.ending.beaconDirOf(index, out),
      isSteepPlot: (plot) => this.steepPlots?.has(plot) ?? false,
      steepPlotIds: () => this.steepIds,
      albatrossCount: () => this.robots.albatrossCount,
      isNight: () => !isDaylightAt(cfg, this.tickNo),
      // Probation Checklist: the room has no checklist state; the first credited plot stands in (CP-T05 gap).
      rewardEligible: (s) =>
        this.shiftType === "solo" ||
        (this.shineMeter.credited[s] ?? 0) >= this.rewardMinPlots ||
        this.activeTicks[s]! >= this.rewardMinTicks,
      vehicleOwner: (vehicleId) => {
        const v = this.vehicles.store.vehicles[vehicleId - VEHICLE_ENTITY_ID_BASE];
        return v?.active ? v.ownerSlot : -1;
      },
      vehiclePriceLm: (vehicleId) => {
        const v = this.vehicles.store.vehicles[vehicleId - VEHICLE_ENTITY_ID_BASE];
        return v ? (this.vehicles.tuning.kinds[v.kindCode]?.priceLm ?? 0) : 0;
      },
      machinePiece: (structureId) => this.production.machinePieceId(structureId),
      drainCells: (slot) => {
        let g = 0;
        for (let k = 0; k < cfg.tools.length; k++) g += this.drainCell(slot as ActorSlot, k);
        return g;
      },
      quoteDustLm: (_slot, grams) =>
        Math.floor(saleMicroLm(grams, this.sellRules.dustLmPerKg, this.payoutMult) / 1_000_000),
      sellDust: (slot, grams, frac, tick) => {
        // Value at `frac`: the sold mass is frac x grams (the rest is the uplink fee); the drained Cells are empty.
        const lm = this.creditSale(slot, Math.floor(grams * frac), tick);
        this.emit("cargo.sold", {
          tick: tick as Tick,
          source: "remote_assay",
          actorSlot: slot,
          materialId: DUST_MATERIAL_ID,
          kg: grams / 1000,
          lm,
          walletLm: this.walletLm,
        });
        return lm;
      },
      claimFreeIssue: (slot, kind, refId) => this.claimFreeIssue(slot as ActorSlot, kind, refId),
      creditTenure: (slot, xp) => this.locker.creditTenureXp(slot, xp),
      creditCommendations: (slot, amount) => {
        this.locker.creditCommendations(slot, amount);
      },
      rewardCoreSample: (slot, id) => this.locker.rewardCoreSample(slot, id),
      grantLocker: (slot, itemId) => {
        this.locker.grant(slot, itemId);
        this.emit("locker.unlocked", { tick: this.tickNo as Tick, actorSlot: slot, itemId, via: "fulfilled" });
      },
      setRobotMods: (m) =>
        this.robots.setFlightMods(m.localRateMult, m.albatrossRateMult, m.binMult, m.ringsAdd, m.hopSpeedMult),
      // Refit / Grade multipliers are kept in Brightside state (`refitOf`, `gradeOf`); vehicle and machine stat
      // application is the CP-T04 follow-up (no hook in vehicles/production yet).
      applyRefit: (vehicleId, widthMult, payloadMult) => {
        void scratch;
        this.vehicles.setRefit(vehicleId - VEHICLE_ENTITY_ID_BASE, widthMult, payloadMult);
      },
      applyGrade: (structureId, grade) => this.production.setGradeLevel(structureId, grade),
      setFlockBehaviour: (formation, straggler, punchList, autoM) =>
        this.robots.setFlockBehaviour(formation, straggler, punchList, autoM),
      memberStat: (slot, stat, base) => this.locker.memberStat(slot, stat, base),
      memberFlag: (slot, featureId) => this.locker.memberFlag(slot, featureId),
    };
  }

  /**
   * Spends a free issue: a purchase that bypasses cost only (cap and prerequisites still apply). Grades go to the
   * lowest-id machine of the piece that can take one; pieces / robots run the normal purchase with the quote
   * pre-credited (taken back when the purchase fails).
   */
  private claimFreeIssue(slot: ActorSlot, kind: string, refId: string): CustomProgressionRejectReason | null {
    if (kind === "grade") {
      for (const sid of this.production.machineStructuresOf(refId)) {
        if (this.brightside.freeGrade(slot, sid, refId, this.tickNo, this.brightsideHost) === null) return null;
      }
      return "invalid_target";
    }
    const quote = this.quotePriceLm(slot, refId);
    if (!(quote >= 0)) return "not_allowed";
    this.walletLm += quote;
    const before = this.walletLm;
    const r = this.purchase(slot, `free:${refId}` as RequestId, refId);
    if (r !== null && !r.ok) {
      this.walletLm -= quote;
      return "not_allowed";
    }
    // Pending purchases (placement) keep the credit until placed; a refused placement leaves it in the wallet (gap).
    void before;
    return null;
  }

  // ---- M2-W11 ending, Showcase Moon, Locker ---------------------------------------------------------------------------

  /**
   * Ending / Showcase intents (sim/meta-ending): `ending_skip` (answers `skip_locked` until the member has seen the
   * ending: host sets it with `setEndingSeen` from ProfileMeta.endingSeen), `ending_continue`, `beacon_run_start`,
   * `beacon_run_cancel`.
   */
  applyMetaEndingIntent(actor: ActorSlot, intent: MetaEndingIntent): MetaEndingResult {
    // M3-W3-T04 Break Room intents ride the meta family online (ONLINE_INTENT_ROUTES) and in the Solo worker.
    if (isBreakRoomIntentKind((intent as { readonly kind: string }).kind)) {
      return this.applyBreakRoomIntent(actor, intent as unknown as BreakRoomIntent) as unknown as MetaEndingResult;
    }
    // `beacon_set` rides the meta family online (ONLINE_INTENT_ROUTES); it has no requestId.
    if ((intent as { readonly kind: string }).kind === "beacon_set") {
      const b = intent as unknown as { index: number; plotId: PlotId | null };
      const code = this.applyBeaconSet(actor, b.index, b.plotId);
      const requestId = "" as RequestId;
      return code === null ? { requestId, ok: true } : { requestId, ok: false, code };
    }
    // M3 Beacon Run: runs live in BeaconRunController (any time outside the ending / Renewal, not only in the Showcase).
    if (intent.kind === "beacon_run_start" || intent.kind === "beacon_run_cancel") {
      const requestId: RequestId = intent.requestId;
      const code =
        intent.kind === "beacon_run_start"
          ? this.beaconRun.start(
              actor,
              intent.course,
              intent.fromBeacon,
              intent.toBeacon,
              this.tickNo,
              this.beaconRunHost,
            )
          : this.beaconRun.cancel(actor, this.tickNo, this.beaconRunHost);
      if (code !== null) this.counters.intentsRejected++;
      return code === null ? { requestId, ok: true } : { requestId, ok: false, code };
    }
    const r = this.ending.apply(actor, intent, this.tickNo, this.endingHost);
    if (!r.ok) this.counters.intentsRejected++;
    return r;
  }

  /**
   * Break Room intents (sim/break-room): `puck_toss_start` / `puck_toss_throw` / `puck_toss_cancel`, `notice_post` /
   * `notice_remove`. Cosmetic and hash-neutral; refusals are counted like every other rejected intent.
   */
  applyBreakRoomIntent(actor: ActorSlot, intent: BreakRoomIntent): BreakRoomResult {
    const r = this.breakRoom.apply(actor, intent, this.tickNo, this.breakRoomHost);
    if (!r.ok) this.counters.intentsRejected++;
    return r;
  }

  /** Active Puck Toss round of `slot` (HUD read-out, low rate), or null. */
  puckTossView(slot: ActorSlot): PuckTossRoundView | null {
    return this.breakRoom.roundView(slot);
  }

  /** The Contract's Puck Toss board (best round per member, ranked). */
  puckTossBoard(): PuckTossBoardRow[] {
    return this.breakRoom.boardRows();
  }

  /** Pinned Notice Board messages, oldest first. */
  noticeBoard(): NoticeRow[] {
    return this.breakRoom.noticeRows(this.breakRoomHost);
  }

  /** Active Beacon Run of `slot` (HUD readout, low rate), or null. */
  beaconRunView(slot: ActorSlot): BeaconRunActiveView | null {
    return this.beaconRun.activeView(slot, this.tickNo, this.config.tickHz);
  }

  /** The room's Beacon Run records (best run per course; saved in META `bt:` keys). */
  beaconRunRecords(): BeaconRunRecord[] {
    return this.beaconRun.roomRecords();
  }

  /** A member's Beacon Run records for the host to persist (`BeaconRunPlayerRecords`). */
  memberBeaconRunRecords(slot: ActorSlot): { records: BeaconRunRecord[]; runsFinished: number } {
    return this.beaconRun.memberRecords(slot);
  }

  /** Host seeds a member's Beacon Run records from their profile (untrusted; false = rejected, unchanged). */
  setMemberBeaconRunRecords(slot: ActorSlot, records: unknown): boolean {
    return this.beaconRun.setMemberRecords(slot, records);
  }

  /**
   * `beacon_set` (netcode section 4.1): place (plotId) or clear (null) Flare Beacon `index`. Role capability
   * `beacon_set` (Temps may not; Solo always may). Emits `beacon.changed`. Null on success, else the reject code.
   */
  applyBeaconSet(actor: ActorSlot, index: number, plotId: PlotId | null): "role_blocked" | "invalid_target" | null {
    const a = this.avatars[actor];
    if (!a?.active) {
      this.counters.intentsRejected++;
      return "role_blocked";
    }
    if (!roleAllows(this.infos[actor]!.role, "beacon_set", this.tempPerms, this.shiftType)) {
      this.counters.intentsRejected++;
      return "role_blocked";
    }
    const i = index | 0;
    if (!(i >= 0 && i < BEACON_COUNT) || i !== index) {
      this.counters.intentsRejected++;
      return "invalid_target";
    }
    if (plotId !== null && !(Number.isInteger(plotId) && plotId >= 0 && plotId < this.world.grid.count)) {
      this.counters.intentsRejected++;
      return "invalid_target";
    }
    const before = this.ending.beaconPlot[i]!;
    const next = plotId === null ? -1 : plotId;
    if (before === next) return null;
    this.setFlareBeacon(i, plotId);
    this.emit("beacon.changed", { tick: this.tickNo as Tick, index: i, plotId, actorSlot: actor });
    return null;
  }

  /** Locker intents (`locker_buy`, `locker_equip`) against the member's Locker view (`setMemberProfile`). */
  applyLockerIntent(actor: ActorSlot, intent: LockerIntent): CustomProgressionResult {
    return this.locker.apply(actor, intent, this.tickNo, this.lockerHost);
  }

  /** Host seeds a member's Locker / Commendations / endingSeen from ProfileMeta (after addActor). */
  setMemberProfile(slot: ActorSlot, profile: MemberLockerProfile): void {
    this.locker.setProfile(slot, profile);
    if (slot >= 0 && slot < MAX_PLAYERS_PER_ROOM) this.profileSeeded[slot] = true;
    this.brightside.seedTenure(slot, this.locker.tenureOf(slot));
    this.refreshMemberEffects();
    if (profile.endingSeen !== undefined) this.setEndingSeen(slot, profile.endingSeen);
  }

  /** The member's Locker view to persist into ProfileMeta (`lockerOwned`, `lockerEquipped`, `commendationsBalance`). */
  memberProfile(slot: ActorSlot): MemberLockerProfile {
    return { ...this.locker.profile(slot), endingSeen: ((this.ending.seenMask >> slot) & 1) === 1 };
  }

  /** ProfileMeta.endingSeen of a member: unlocks `ending_skip` for them. */
  setEndingSeen(slot: ActorSlot, seen: boolean): void {
    if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM)) return;
    if (seen) this.ending.seenMask |= 1 << slot;
    else this.ending.seenMask &= ~(1 << slot);
  }

  /** Flare Beacon `index` on plot `plotId` (null clears): the Beacon Run endpoints. */
  setFlareBeacon(index: number, plotId: PlotId | null): void {
    if (!(index >= 0 && index < BEACON_COUNT)) return;
    if (plotId === null || !(plotId >= 0 && plotId < this.world.grid.count)) {
      this.ending.setBeacon(index, 0, 1, 0, false);
      this.ending.beaconPlot[index] = -1;
      return;
    }
    const d = this.world.grid.fromPlotLocal(plotId, 0, 0, this.fieldDirScratch);
    this.ending.setBeacon(index, d.x, d.y, d.z, true);
    this.ending.beaconPlot[index] = plotId;
  }

  /** Flare Beacon plot ids by index (-1 = not placed). */
  flareBeaconPlots(): readonly number[] {
    return Array.from(this.ending.beaconPlot);
  }

  /** Flare Beacons as one `fb:` META data key (base-36 plot ids joined by `.`); none when no beacon is placed. */
  private beaconKeys(): Record<string, number> {
    const p = this.ending.beaconPlot;
    let any = false;
    const parts: string[] = [];
    for (let i = 0; i < BEACON_COUNT; i++) {
      if (p[i]! >= 0) any = true;
      parts.push(p[i]! >= 0 ? p[i]!.toString(36) : "");
    }
    return any ? { [`${CHECKPOINT_BEACON_KEY_PREFIX}${parts.join(".")}`]: 1 } : {};
  }

  private restoreBeaconKeys(gear: Record<string, number>): void {
    for (let i = 0; i < BEACON_COUNT; i++) this.setFlareBeacon(i, null);
    for (const key of Object.keys(gear)) {
      if (!key.startsWith(CHECKPOINT_BEACON_KEY_PREFIX)) continue;
      delete gear[key];
      const parts = key.slice(CHECKPOINT_BEACON_KEY_PREFIX.length).split(".");
      for (let i = 0; i < BEACON_COUNT && i < parts.length; i++) {
        if (parts[i]!.length === 0) continue;
        const id = parseInt(parts[i]!, 36);
        if (Number.isInteger(id)) this.setFlareBeacon(i, id as PlotId);
      }
    }
  }

  /** EndingRuntime readout: timeline phase and elapsed seconds (`none` before Fulfilment and in the Showcase). */
  endingRuntime(): EndingRuntime {
    return this.ending.runtime(this.tickNo, this.config.tickHz);
  }

  /** Full ending readout (flags, skip / seen masks, Beacon Runs; plain data). */
  endingReadout(): EndingReadout {
    const r = this.ending.readout(this.tickNo, this.config.tickHz);
    // Beacon Runs live in BeaconRunController since M3; the readout keeps the M2-W11 `runs` shape.
    const runs: EndingReadout["runs"][number][] = [];
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) runs.push(this.beaconRun.legRow(s, this.tickNo, this.config.tickHz));
    return { ...r, runs };
  }

  /** Room ending / Showcase save keys for SaveProgress (`MetaEndingStateSchema`). */
  captureMetaEndingState(): MetaEndingState {
    return this.ending.captureState();
  }

  restoreMetaEndingState(input: MetaEndingStateInput): boolean {
    if (!this.ending.restoreState(input)) return false;
    const plots = this.ending.restoredBeaconPlots;
    if (plots.length > 0) {
      for (let i = 0; i < BEACON_COUNT; i++) {
        const p = plots[i] ?? -1;
        this.setFlareBeacon(i, p >= 0 ? (p as PlotId) : null);
      }
    }
    return true;
  }

  /** Contract id of this room (hosts add it to ProfileMeta.fulfilledContracts on `contract.rewards_granted`). */
  get contractIdOfRoom(): ContractId {
    return this.contractId;
  }

  /**
   * Dust cleared over the contract, kg, read back from the ledger (save-robust): per plot, the cleared share of its
   * dust budget (level x area x kgPerM2PerLevel). Runs once per ending, not per tick.
   */
  private kgCleanedTotal(): number {
    const q = plotQueryOf(this.ledger);
    const n = this.world.grid.count;
    let kg = 0;
    if (q !== null) {
      const perLevel = this.plotAreaM2 * this.config.dustKgPerM2PerLevel;
      for (let p = 0; p < n; p++) {
        const lv = q.levelOf[p]!;
        if (lv === 0) continue;
        kg += (lv * perLevel * (255 - q.frac[p]!)) / 255;
      }
      return Math.floor(kg);
    }
    const l = this.ledger as Partial<{ remainingMg(p: PlotId): number; initialMg(p: PlotId): number }>;
    if (typeof l.remainingMg !== "function" || typeof l.initialMg !== "function") return 0;
    let mg = 0;
    for (let p = 0; p < n; p++) {
      if (this.ledger.isEmptyPlot(p as PlotId)) continue;
      mg += l.initialMg(p as PlotId) - l.remainingMg(p as PlotId);
    }
    return Math.floor(mg / 1e6);
  }

  private endingStats(): EndingStats {
    const sm = this.shineMeter.credited;
    let credited = 0;
    let plots = 0;
    for (let c = 0; c < sm.length; c++) {
      plots += sm[c]!;
      if (c < MAX_PLAYERS_PER_ROOM && sm[c]! > 0) credited++;
    }
    return {
      plotsPolished: plots,
      kgCleaned: this.kgCleanedTotal(),
      activeHours: this.tickNo / this.config.tickHz / 3600,
      railshots: this.ending.railshotsFired,
      membersCredited: credited,
      shinePolished: this.shinePolished,
    };
  }

  private shiftState(): ShiftState {
    const players: PlayerInfo[] = [];
    const ownedVehicles = this.vehicles.ownedKindIds();
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (!this.avatars[s]!.active) continue;
      const inf = this.infos[s]!;
      const t = this.tools[s]!;
      players.push({
        playerId: inf.playerId,
        displayName: inf.displayName,
        slot: s,
        role: inf.role,
        tenureLevel: 0,
        equippedCosmetics: [],
        connected: true,
        afk: false,
        hidden: false,
        toolsOwned: t.owned & 0xff,
        equippedTool: t.toolCode,
        vehicleIds: ownedVehicles,
      });
    }
    const vehicleRecords: VehicleInfo[] = [];
    this.vehicles.shiftRecords((slot) => this.infos[slot]!.playerId, vehicleRecords);
    return {
      contractId: this.contractId,
      shiftType: this.shiftType,
      protocolVersion: PROTOCOL_VERSION,
      simTickHz: this.config.tickHz,
      snapshotHz: this.config.snapshotHz,
      walletLumens: this.walletLm,
      shinePolished: this.shinePolished,
      plotCount: this.world.grid.count,
      sharedUpgrades: this.trees.writeRecord(this.board.toRecord(this.boardLevels)),
      suitGear: { ...this.suitGear },
      visitedOutposts: this.travel?.visitedMask ?? 0,
      beacons: Array.from({ length: BEACON_COUNT }, (_, i) => {
        const p = this.ending.beaconPlot[i]!;
        return { plotId: (p >= 0 ? p : 0) as PlotId, active: p >= 0 };
      }),
      players,
      vehicles: vehicleRecords,
      robotCounts: this.robotCountsRecord(),
      permissions: { ...this.tempPerms },
      fulfilled: false,
    };
  }

  private bodyYawRadians(a: AvatarState): number {
    const basis = this.yawBasis;
    headingBasis(a, basis);
    const north = a.fx * basis[3]! + a.fy * basis[4]! + a.fz * basis[5]!;
    const east = a.fx * basis[6]! + a.fy * basis[7]! + a.fz * basis[8]!;
    return turnToRadians(radiansToTurn(atan2Det(east, north)));
  }

  private readonly yawBasis = new Float64Array(9);

  private emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void {
    // Brightside counters observe every event (Briefs, Docket, Tenure), listeners or not. Constructed late in the
    // constructor: earlier emits (none in practice) skip it.

    if (this.brightside !== undefined) this.brightside.observe(name, payload, this.brightsideHost);
    if (this.listeners.length === 0) return;
    const e = { name, payload } as RoomSimEvent;
    for (const l of this.listeners) l(e);
  }
}

function sameModifiers(a: MemberModifiers, b: MemberModifiers): boolean {
  for (const k of Object.keys(a) as (keyof MemberModifiers)[]) if (a[k] !== b[k]) return false;
  return true;
}

function clampInt(v: number, lo: number, hi: number): number {
  const x = Math.round(Number.isFinite(v) ? v : 0);
  return x < lo ? lo : x > hi ? hi : x;
}

function copyStroke(src: MutableStroke, dst: MutableStroke): void {
  dst.anchor = src.anchor;
  dst.startUMm = src.startUMm;
  dst.startVMm = src.startVMm;
  dst.endUMm = src.endUMm;
  dst.endVMm = src.endVMm;
  dst.widthCm = src.widthCm;
  dst.depth16 = src.depth16;
  dst.toolCode = src.toolCode;
  dst.tick = src.tick;
  dst.actorSlot = src.actorSlot;
  dst.inputSeq = src.inputSeq;
}

/** Travel result as the v1 purchase reply (thin adapter for hosts that route travel through `applyIntent`). */
function travelOutcome(r: TravelIntentResult): IntentResult {
  if (r.ok) return { requestId: r.requestId, ok: true, walletAfter: r.walletAfter };
  const code: PurchaseRejectReason =
    r.code === "insufficient_funds"
      ? "insufficient_funds"
      : r.code === "busy"
        ? "pending_other"
        : r.code === "unknown_outpost" || r.code === "disabled"
          ? "unknown_item"
          : "prereq_missing";
  return { requestId: r.requestId, ok: false, code };
}

/** Vehicle intent result as the v1 purchase reply (thin adapter for hosts that route vehicles through `applyIntent`). */
function vehicleOutcome(r: VehicleIntentResult, walletLm: number): IntentResult {
  if (r.ok) return { requestId: r.requestId, ok: true, walletAfter: walletLm as never };
  const code: PurchaseRejectReason =
    r.code === "not_owned"
      ? "prereq_missing"
      : r.code === "limit_out" || r.code === "full"
        ? "cap_reached"
        : r.code === "busy" || r.code === "seat_taken" || r.code === "airborne"
          ? "pending_other"
          : r.code === "not_allowed"
            ? "role_blocked"
            : r.code === "unknown_vehicle" || r.code === "invalid_target"
              ? "unknown_item"
              : "prereq_missing";
  return { requestId: r.requestId, ok: false, code };
}

/** Purchase item ids the robots sell. */
function isRobotItem(itemId: string): boolean {
  return (
    itemId === ROOST_ITEM_ID ||
    itemId === ROOST_PIECE_ITEM_ID ||
    itemId === PLOVER_ITEM_ID ||
    itemId === ALBATROSS_ITEM_ID ||
    itemId === NEST_ITEM_ID
  );
}

/** Robot command result as the v1 purchase reply (thin adapter for hosts that route robots through `applyIntent`). */
function robotOutcome(r: RobotIntentResult): IntentResult {
  if (r.ok) return { requestId: r.requestId, ok: true, walletAfter: r.walletAfter as never };
  const code: PurchaseRejectReason =
    r.code === "insufficient_funds"
      ? "insufficient_funds"
      : r.code === "busy"
        ? "pending_other"
        : r.code === "role_blocked"
          ? "role_blocked"
          : r.code === "max_level"
            ? "max_level"
            : r.code === "unknown_structure" || r.code === "invalid_target"
              ? "unknown_item"
              : "prereq_missing";
  return { requestId: r.requestId, ok: false, code };
}

/** Logistics result as the v1 purchase reply. */
function logisticsOutcome(r: LogisticsIntentResult): IntentResult {
  if (r.ok) return { requestId: r.requestId, ok: true, walletAfter: r.walletAfter as never };
  return { requestId: r.requestId, ok: false, code: logisticsRejectToPurchase(r.code) };
}

function logisticsRejectToPurchase(c: LogisticsRejectReason): PurchaseRejectReason {
  return c === "insufficient_funds"
    ? "insufficient_funds"
    : c === "not_allowed"
      ? "role_blocked"
      : c === "cap_reached"
        ? "cap_reached"
        : c === "unknown_item" || c === "unknown_structure"
          ? "unknown_item"
          : "prereq_missing";
}

function productionOutcome(r: ProductionIntentResult): IntentResult {
  if (r.ok) return { requestId: r.requestId, ok: true, walletAfter: r.walletAfter as never };
  const c = r.code;
  const code: PurchaseRejectReason =
    c === "insufficient_funds"
      ? "insufficient_funds"
      : c === "not_allowed"
        ? "role_blocked"
        : c === "cap_reached"
          ? "cap_reached"
          : c === "max_level"
            ? "max_level"
            : c === "busy"
              ? "pending_other"
              : c === "unknown_item" || c === "unknown_structure" || c === "invalid_target"
                ? "unknown_item"
                : "prereq_missing";
  return { requestId: r.requestId, ok: false, code };
}

/** Building result as the v1 purchase reply (thin adapter for hosts that route the Assembly Gun through applyIntent). */
function buildingOutcome(r: BuildingIntentResult): IntentResult {
  if (r.ok) return { requestId: r.requestId, ok: true, walletAfter: r.walletAfter as never };
  const c = r.code;
  const code: PurchaseRejectReason =
    c === "insufficient_funds"
      ? "insufficient_funds"
      : c === "role_blocked" || c === "not_owner"
        ? "role_blocked"
        : c === "cap_reached"
          ? "cap_reached"
          : c === "rate_limited"
            ? "pending_other"
            : c === "unknown_piece" || c === "unknown_structure"
              ? "unknown_item"
              : "prereq_missing";
  return { requestId: r.requestId, ok: false, code };
}
