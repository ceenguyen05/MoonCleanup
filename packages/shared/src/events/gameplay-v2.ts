// @contract events/gameplay-v2 v2-draft.1 (M2-W0-T02, additive; CP-T01 appends the custom progression events)
// @consumers packages/sim (emits the v2 sim events), apps/server/src/net (emits session events from control
//   messages), apps/client/src/net and sim-host (emit session events), apps/client/src/{ui,audio,visuals,animation}
//   (listen), this package's events/gameplay (SimEventMap extends SimEventMapV2) and events/catalog (EventMap)
//
// v1.0 event catalog additions. SimEventMapV2 is merged into SimEventMap (so they travel in `sim_events` and through
// RoomHost.onEvent like every sim event). SessionEventMap holds client-side events derived from v2 control messages
// (chat, markers, votes, roles); they are not RoomSim events and never enter a save. Adding events is not breaking.

import type { EntityId, PlayerId, PlotId, PowerGridId, RailSegmentId, StructureId } from "../ids";
import type { Grams, Kilowatts, Lumens } from "../units";
import type { ContractRole } from "../sim/shift-state";
import type { MachineState, RailItemKind } from "../sim/components-v2";
import type { BuildRejectReason, QuickChatPhraseId } from "../sim/intents-v2";
import type { StrayCargoSize } from "../config/collectibles.schema";
import type { TravelCancelReason, TravelMode } from "../sim/travel";
import type { EventActor, SimEventBase } from "./gameplay";
import type { CommendationReason, CustomProgressionState, MemberModifiers } from "../sim/custom-progression";
import type { FormationId } from "../config/robots.schema";
import type { FreeIssueKind } from "../config/custom-progression.schema";
import type { LoanerKit, SocialRejectReason } from "../sim/social";
import type { Permissions } from "../sim/shift-state";

// ---- Building -----------------------------------------------------------------------------------------------------

export interface StructurePlacedEvent extends SimEventBase {
  readonly structureId: StructureId;
  readonly pieceId: string;
  readonly plotId: PlotId;
  readonly actorSlot: EventActor;
  readonly costLm: Lumens;
}
export interface StructureShiftedEvent extends SimEventBase {
  readonly structureId: StructureId;
  readonly actorSlot: EventActor;
}
export interface StructureReclaimedEvent extends SimEventBase {
  readonly structureId: StructureId;
  readonly pieceId: string;
  readonly actorSlot: EventActor;
  readonly refundLm: Lumens;
}
export interface BuildRejectedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly pieceId: string | null;
  readonly code: BuildRejectReason;
}

// ---- Vehicles v2 --------------------------------------------------------------------------------------------------

export interface VehicleCargoChangedEvent extends SimEventBase {
  readonly vehicleId: EntityId;
  readonly kindId: string;
  readonly pucks: number;
  readonly stacks: number;
  readonly bales: number;
  readonly actorSlot: EventActor;
}
export interface VehicleHopperDumpedEvent extends SimEventBase {
  readonly vehicleId: EntityId;
  readonly kindId: string;
  readonly grams: Grams;
}

/** A vehicle was called out of a Motor Pool. (Sim-local `onVehicleEvent` payloads use plain numbers; same fields.) */
export interface VehicleSpawnedEvent extends SimEventBase {
  readonly vehicleId: EntityId;
  readonly kindId: string;
  readonly ownerSlot: number;
}
/** A vehicle was sent home; `soldGrams` of hopper dust went through the pool's Dump Plate on the way in. */
export interface VehicleStoredEvent extends SimEventBase {
  readonly vehicleId: EntityId;
  readonly kindId: string;
  readonly ownerSlot: number;
  readonly soldGrams: number;
}
/** An actor took a (new) seat; `seat` 0 = driver. */
export interface VehicleSeatChangedEvent extends SimEventBase {
  readonly vehicleId: EntityId;
  readonly actorSlot: number;
  readonly seat: number;
}
/** Shared by `vehicle.cargo_loaded` and `vehicle.cargo_unloaded`. */
export interface VehicleCargoMovedEvent extends SimEventBase {
  readonly vehicleId: EntityId;
  readonly actorSlot: number;
  readonly cargoKind: "puck" | "stack" | "bale";
  readonly grams: number;
  readonly units: number;
  /** Load after the change, 0 .. 1 of the capacity. */
  readonly load01: number;
}
/** The hopper emptied onto the owner's Dump Plate (vehicle stays out). */
export interface VehicleHopperUnloadedEvent extends SimEventBase {
  readonly vehicleId: EntityId;
  readonly ownerSlot: number;
  readonly grams: number;
}

// ---- Robots v2 ----------------------------------------------------------------------------------------------------

export interface RoostResitedEvent extends SimEventBase {
  readonly structureId: StructureId;
  readonly fromPlotId: PlotId;
  readonly toPlotId: PlotId;
}
export interface RobotUpgradedEvent extends SimEventBase {
  readonly structureId: StructureId;
  readonly robotId: EntityId;
  readonly fromKindId: string;
  readonly toKindId: string;
}
export interface BaleDroppedEvent extends SimEventBase {
  readonly robotId: EntityId;
  readonly nestId: StructureId;
  readonly bales: number;
  /** Grams of the dropped Bale (additive; sim-local payload carries it). */
  readonly grams?: number;
}
/** A Nest was set (M2-W4/W5, sim `robot.nest_placed`; plain-number ids like the vehicle events). */
export interface NestPlacedEvent extends SimEventBase {
  readonly structureId: StructureId;
  readonly plotId: PlotId;
  /** A Bale Chute connects it to an adjacent Receiving Gate. */
  readonly chute: boolean;
  readonly actorSlot: EventActor;
}
/** A robot molted: its bin emptied into its Roost store (or Nest bowl). */
export interface RobotMoltedEvent extends SimEventBase {
  readonly robotId: EntityId;
  readonly structureId: StructureId;
  readonly grams: number;
  readonly storeGrams: number;
}
/** A Roost / Nest sold its store (Roost Uplink / Nest output stand-in, or a Bale Chute into a Gate). */
export interface RobotDeliveredEvent extends SimEventBase {
  readonly structureId: StructureId;
  readonly grams: number;
  /** True for the Uplink stand-in, false for a Bale Chute into a Gate. */
  readonly uplink: boolean;
}
/** A robot started a plot (readout of the `robot.plot` intent; netcode replicates the stroke record). */
export interface RobotPlotStartedEvent extends SimEventBase {
  readonly robotId: EntityId;
  readonly plotId: PlotId;
  readonly lanes: number;
}

// ---- Logistics ----------------------------------------------------------------------------------------------------

export interface RailItemSpawnedEvent extends SimEventBase {
  readonly segmentId: RailSegmentId;
  readonly kind: RailItemKind;
  readonly grams: Grams;
  /** Material carried (additive); absent = `RAIL_DEFAULT_MATERIAL_ID`. */
  readonly materialId?: string;
}
export interface RailItemDeliveredEvent extends SimEventBase {
  readonly segmentId: RailSegmentId;
  readonly kind: RailItemKind;
  readonly toStructureId: StructureId | null;
  readonly grams: Grams;
  /** Material carried (additive); absent = `RAIL_DEFAULT_MATERIAL_ID`. */
  readonly materialId?: string;
}

/**
 * Railshot away sequence (additive; sim `railshot.charging` / `railshot.launched` / `railshot.away`, same payload for
 * all three; `railshot.fired` stays the mass-threshold trigger). charging = sled loaded (2 s), launched = lifts off,
 * away = left the sky (the shift totals include this shot). Plain-number ids like the vehicle events.
 */
export interface RailshotSledEvent extends SimEventBase {
  /** Outpost Receiving Gate entity id, or the Field Gate structure id when `fieldGate`. */
  readonly launcherId: number;
  readonly fieldGate: boolean;
  readonly kg: number;
  /** Sale value of the shipped load (informational: paid on arrival). */
  readonly valueLm: number;
  /** Shift totals after this shot (`away`: includes it). */
  readonly shots: number;
  readonly shippedKg: number;
}

// ---- Production and power ------------------------------------------------------------------------------------------

export interface MachineStateChangedEvent extends SimEventBase {
  readonly structureId: StructureId;
  readonly pieceId: string;
  readonly state: MachineState;
  readonly previous: MachineState;
}
export interface MachineOutputEvent extends SimEventBase {
  readonly structureId: StructureId;
  readonly materialId: string;
  readonly grams: Grams;
}
export interface PowerGridChangedEvent extends SimEventBase {
  readonly gridId: PowerGridId;
  readonly productionKw: Kilowatts;
  readonly demandKw: Kilowatts;
  readonly satisfaction01: number;
}
/**
 * A grid entered (`active` true) or left (`active` false) brownout: demand > 0 and satisfaction below the
 * production-tech `brownoutEnterFrac`, cleared at or above `brownoutClearFrac` (hysteresis). Emitted on the edge only.
 * A grid rebuild renumbers grids and resets the latch silently; listeners clear their brownout state on rebuild too
 * (any `power.grid_changed` with satisfaction at or above the clear fraction is a safe clear).
 */
export interface PowerBrownoutEvent extends SimEventBase {
  readonly gridId: PowerGridId;
  readonly active: boolean;
  readonly productionKw: Kilowatts;
  readonly demandKw: Kilowatts;
  readonly satisfaction01: number;
}

// ---- Travel and session-in-sim ------------------------------------------------------------------------------------

export interface TeleportCompletedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly outpostId: string;
  readonly feeLm: Lumens;
}
export interface BeaconChangedEvent extends SimEventBase {
  readonly index: number;
  readonly plotId: PlotId | null;
  readonly actorSlot: EventActor;
}
export interface OutpostVisitedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly outpostId: string;
  /** ShiftState.visitedOutposts bitmask after this visit (bit = outposts.json order). */
  readonly visitedMask: number;
}
export interface TravelStartedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly mode: TravelMode;
  /** Outpost of the departure pad (relay) or null (recall from the field). */
  readonly fromOutpostId: string | null;
  readonly toOutpostId: string;
  /** Seconds until arrival (relayWindupS / recallHoldS). */
  readonly durationS: number;
  readonly feeLm: number;
  readonly walletLm: number;
}
export interface TravelCancelledEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly mode: TravelMode;
  readonly reason: TravelCancelReason;
  /** Fee refunded into the shift wallet. */
  readonly refundLm: number;
  readonly walletLm: number;
}
export interface TravelArrivedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly mode: TravelMode;
  readonly outpostId: string;
  readonly feeLm: number;
}

// ---- Exploration --------------------------------------------------------------------------------------------------

/** Local companion of `collectible.found` (which keeps carrying the Lumens): which placement was picked up. */
export interface StrayCargoFoundEvent extends SimEventBase {
  readonly actorSlot: number;
  /** Placement index (stray-cargo.json order) and id (`cargo.<size>_<nn>`). */
  readonly index: number;
  readonly placementId: string;
  readonly size: StrayCargoSize;
  readonly lm: number;
  /** Placements found by the shift so far / in total. */
  readonly foundCount: number;
  readonly total: number;
}
/** A Survey Point scan completed, with the DOT memo to show (survey-memos.json). */
export interface SurveyScannedEvent extends SimEventBase {
  readonly actorSlot: number;
  /** `survey.<id>` (collectibles.json). */
  readonly surveyId: string;
  /** collectibles.json featureName. */
  readonly featureName: string;
  readonly memoTitle: string;
  readonly memo: string;
  readonly lm: number;
  readonly scannedCount: number;
  readonly total: number;
}
export interface ContractFulfilledEvent extends SimEventBase {
  readonly shinePolished: number;
}

// ---- Custom progression (Brightside Program, docs/design/custom-progression-m2.md section 8) --------------------------
// Emitted only while `custom-progression.json` is enabled. `review.reached` itself is the v1 event (events/gameplay,
// `ReviewReachedEvent`, now emitted and carrying optional payload fields).

/** A Review's Brief was sealed: the free issue and seal Tenure XP were granted. */
export interface ReviewSealedEvent extends SimEventBase {
  readonly reviewId: string;
}
/** A Brief task's shift-wide progress changed (also fires once at `progress >= amount`). */
export interface BriefProgressEvent extends SimEventBase {
  readonly reviewId: string;
  readonly taskId: string;
  readonly progress: number;
  readonly amount: number;
  readonly actorSlot: EventActor;
}
/** A free issue (purchase credit, cost bypass only) was granted by a sealed Brief. */
export interface FreeIssueGrantedEvent extends SimEventBase {
  readonly kind: FreeIssueKind;
  readonly refId: string;
  readonly count: number;
}
export interface FlightPlanBoughtEvent extends SimEventBase {
  /** `flight.<id>` line or item. */
  readonly lineId: string;
  /** Level now owned (1-based); items use 1. */
  readonly level: number;
  readonly costLm: Lumens;
  readonly actorSlot: EventActor;
}
export interface RefitBoughtEvent extends SimEventBase {
  readonly vehicleId: EntityId;
  readonly level: number;
  readonly costLm: Lumens;
  readonly actorSlot: EventActor;
}
export interface GradeBoughtEvent extends SimEventBase {
  readonly structureId: StructureId;
  readonly pieceId: string;
  readonly grade: number;
  readonly costLm: Lumens;
  readonly actorSlot: EventActor;
}
/** A Custodian's Work Front tag changed (`beaconIndex` null = cleared). */
export interface WorkFrontChangedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly beaconIndex: number | null;
}
export interface FormationChangedEvent extends SimEventBase {
  readonly formation: FormationId;
  readonly actorSlot: EventActor;
}
/** A robot finished a plot inside a Work Front: the Custodian is credited. */
export interface PlotEscortedEvent extends SimEventBase {
  readonly plotId: PlotId;
  readonly custodianSlot: number;
}
export interface CoreSampleFoundEvent extends SimEventBase {
  readonly actorSlot: number;
  /** Stable sample id (save `coreSamplesFound`). */
  readonly sampleId: number;
  readonly foundCount: number;
  readonly total: number;
}
export interface RemoteAssayStartedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly valueLm: Lumens;
  readonly uplinkS: number;
  /** Grams drained from the Cells (additive). */
  readonly grams?: number;
}
export interface RemoteAssayCompletedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly valueLm: Lumens;
  readonly grams?: number;
}
/** A Shift Docket was issued; goals are template ids with their targets. */
export interface DocketIssuedEvent extends SimEventBase {
  readonly docketId: number;
  readonly goals: readonly { readonly id: string; readonly type: string; readonly amount: number }[];
}
export interface DocketGoalDoneEvent extends SimEventBase {
  readonly docketId: number;
  readonly goalId: string;
  readonly index: number;
  /** Docket goal pay (income-minutes x stage base income), paid into the shift wallet. */
  readonly payLm: Lumens;
  /** Step just cleared, 1-based (M4-19 escalating goals); absent on single-step goals. */
  readonly tier?: number;
  /** Steps of this goal in total. */
  readonly tiers?: number;
  /** Target of the next step when one opened; absent when the goal is fully done. */
  readonly nextAmount?: number;
}
export interface DocketCompletedEvent extends SimEventBase {
  readonly docketId: number;
  /** Full-docket bonus paid on top of the three goals. */
  readonly bonusLm: Lumens;
}
export interface TenureLevelUpEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  readonly level: number;
}
export interface CommendationsAwardedEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  readonly amount: number;
  readonly reason: CommendationReason;
  /** `review.rN`, core sample id, docket serial, ... when the reason has one. */
  readonly refId?: string;
}
export interface CertEquippedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly certId: string;
  /** False when unequipped. */
  readonly equipped: boolean;
}
/** Commendations spent on a profile item (Certification, Benefit, Locker); M2-CP-T05 additive. */
export interface CommendationsSpentEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly kind: "cert" | "benefit" | "locker";
  readonly itemId: string;
  readonly amount: number;
  readonly balance: number;
}
export interface MonumentTierBuiltEvent extends SimEventBase {
  readonly tier: number;
  readonly actorSlot: EventActor;
}
/** Final Walkthrough (Review 6): DOT placed auto-beacons on the largest remaining clusters (Flare Beacon indexes). */
export interface FinalWalkthroughBeaconsEvent extends SimEventBase {
  readonly beaconIndexes: readonly number[];
}
/** Full custom progression state on change (UI source of truth; low rate; replaces nothing in ShiftState). */
export interface ProgressionStateChangedEvent extends SimEventBase {
  readonly state: CustomProgressionState;
}

/** A member's resolved Certification / Benefit effects changed (client applies `vehicleCameraSteady`). */
export interface MemberModifiersChangedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly modifiers: MemberModifiers;
}
/** A contract-start Benefit paid out on the member's first join (Signing Bonus Lumens, free Motor Pool / vehicle issue). */
export interface BenefitAppliedEvent extends SimEventBase {
  readonly actorSlot: number;
  /** `benefit.<name>`. */
  readonly benefitId: string;
  /** Lumens paid (Signing Bonus), else 0. */
  readonly lm: number;
  /** Free issue id queued (`piece:piece.motor_pool`, `vehicle:vehicle.skiff`), when the Benefit grants one. */
  readonly issueId?: string;
}

/** Every task of a Review's Brief reached its target (same tick as `review.sealed` when the Review is reached). */
export interface BriefCompletedEvent extends SimEventBase {
  readonly reviewId: string;
  /** 1-based Review index. */
  readonly reviewIndex: number;
}
/** Closing Bonus (Review 6 until Fulfilled) added Lumens on top of a plot's Inspector's Stamp. */
export interface ClosingBonusPaidEvent extends SimEventBase {
  readonly plotId: PlotId;
  readonly creditedSlot: EventActor;
  /** Extra Lumens over the baseline Stamp. */
  readonly bonusLm: number;
  readonly mult: number;
}

// ---- Carryall Convoy (Review 2 feature `carryall_convoy`) ---------------------------------------------------------

export const CONVOY_STOP_REASONS = ["requested", "stuck", "driver", "stored", "cleared", "left"] as const;
export type ConvoyStopReason = (typeof CONVOY_STOP_REASONS)[number];

export interface ConvoyRecordingEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly vehicleId: EntityId;
}
export interface ConvoyRecordedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly vehicleId: EntityId;
  readonly points: number;
  readonly lengthM: number;
}
export interface ConvoyClearedEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  readonly vehicleId: EntityId;
}
export interface ConvoyStartedEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  readonly vehicleId: EntityId;
}
export interface ConvoyStoppedEvent extends SimEventBase {
  readonly actorSlot: EventActor;
  readonly vehicleId: EntityId;
  readonly reason: ConvoyStopReason;
}
/** The shuttling Carryall reached an end of its route and moved cargo (`load` end picks up, `unload` end lays down). */
export interface ConvoyArrivedEvent extends SimEventBase {
  readonly vehicleId: EntityId;
  readonly end: "load" | "unload";
  /** Cargo units moved during the dwell. */
  readonly units: number;
}

// ---- Co-op and social (M2-W10, sim/social) ------------------------------------------------------------------------

/** A Temp received (or refreshed) a Loaner Kit. */
export interface LoanerGrantedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly kit: LoanerKit;
}
/** A Temp's Loaner Kit was returned (left, promoted or the shift ended). */
export interface LoanerReturnedEvent extends SimEventBase {
  readonly actorSlot: number;
  readonly reason: "left" | "promoted" | "shift_ended";
}
/** The permission gate refused an intent (every refused intent emits one; UI shows the inline reason). */
export interface PermissionDeniedEvent extends SimEventBase {
  readonly actorSlot: number;
  /** Intent kind that was refused (`build_place`, `purchase`, ...). */
  readonly intentKind: string;
  readonly code: SocialRejectReason;
}
/** The sim applied new Temp permissions. */
export interface PermissionsAppliedEvent extends SimEventBase {
  readonly permissions: Permissions;
}
/** An Incident Report reverted every build of one author. */
export interface IncidentRevertedEvent extends SimEventBase {
  /** Acting slot, or `null` for the host / the room (trusted host calls, automatic unflags). */
  readonly actorSlot: EventActor;
  readonly authorSlot: number;
  readonly reportId: number;
  readonly structuresReverted: number;
  readonly refundLm: Lumens;
}
/** A plot was flagged or unflagged for the nearest Albatross. */
export interface CleanupFlaggedEvent extends SimEventBase {
  /** Acting slot, or `null` for the host / the room (trusted host calls, automatic unflags). */
  readonly actorSlot: EventActor;
  readonly plotId: PlotId;
  readonly flagged: boolean;
}
export interface ServiceCallStartedEvent extends SimEventBase {
  /** Acting slot, or `null` for the host / the room (trusted host calls, automatic unflags). */
  readonly actorSlot: EventActor;
  readonly plotId: PlotId;
  readonly durationS: number;
  readonly callsLeftToday: number;
}
export interface ServiceCallCompletedEvent extends SimEventBase {
  readonly plotId: PlotId;
  /** Dust cleared, grams (unpaid: no Lumens, no Stamp). */
  readonly grams: Grams;
}

export interface SimEventMapV2 {
  "structure.placed": StructurePlacedEvent;
  "structure.shifted": StructureShiftedEvent;
  "structure.reclaimed": StructureReclaimedEvent;
  "build.rejected": BuildRejectedEvent;
  "vehicle.cargo_changed": VehicleCargoChangedEvent;
  "vehicle.hopper_dumped": VehicleHopperDumpedEvent;
  "vehicle.spawned": VehicleSpawnedEvent;
  "vehicle.stored": VehicleStoredEvent;
  "vehicle.seat_changed": VehicleSeatChangedEvent;
  "vehicle.cargo_loaded": VehicleCargoMovedEvent;
  "vehicle.cargo_unloaded": VehicleCargoMovedEvent;
  "vehicle.hopper_unloaded": VehicleHopperUnloadedEvent;
  "robot.roost_resited": RoostResitedEvent;
  "robot.upgraded": RobotUpgradedEvent;
  "robot.bale_dropped": BaleDroppedEvent;
  "robot.nest_placed": NestPlacedEvent;
  "robot.molted": RobotMoltedEvent;
  "robot.delivered": RobotDeliveredEvent;
  "robot.plot_started": RobotPlotStartedEvent;
  "rail.item_spawned": RailItemSpawnedEvent;
  "rail.item_delivered": RailItemDeliveredEvent;
  "machine.state_changed": MachineStateChangedEvent;
  "machine.output": MachineOutputEvent;
  "power.grid_changed": PowerGridChangedEvent;
  "power.brownout": PowerBrownoutEvent;
  "teleport.completed": TeleportCompletedEvent;
  "beacon.changed": BeaconChangedEvent;
  "outpost.visited": OutpostVisitedEvent;
  "contract.fulfilled": ContractFulfilledEvent;
  "travel.started": TravelStartedEvent;
  "travel.cancelled": TravelCancelledEvent;
  "travel.arrived": TravelArrivedEvent;
  "stray_cargo.found": StrayCargoFoundEvent;
  "survey.scanned": SurveyScannedEvent;
  "review.sealed": ReviewSealedEvent;
  "brief.progress": BriefProgressEvent;
  "progression.free_issue_granted": FreeIssueGrantedEvent;
  "flight_plan.bought": FlightPlanBoughtEvent;
  "refit.bought": RefitBoughtEvent;
  "grade.bought": GradeBoughtEvent;
  "work_front.changed": WorkFrontChangedEvent;
  "formation.changed": FormationChangedEvent;
  "plot.escorted": PlotEscortedEvent;
  "core_sample.found": CoreSampleFoundEvent;
  "remote_assay.started": RemoteAssayStartedEvent;
  "remote_assay.completed": RemoteAssayCompletedEvent;
  "docket.issued": DocketIssuedEvent;
  "docket.goal_done": DocketGoalDoneEvent;
  "docket.completed": DocketCompletedEvent;
  "tenure.level_up": TenureLevelUpEvent;
  "commendations.awarded": CommendationsAwardedEvent;
  "cert.equipped": CertEquippedEvent;
  "commendations.spent": CommendationsSpentEvent;
  "monument.tier_built": MonumentTierBuiltEvent;
  "final_walkthrough.beacons": FinalWalkthroughBeaconsEvent;
  "progression.state_changed": ProgressionStateChangedEvent;
  "railshot.charging": RailshotSledEvent;
  "railshot.launched": RailshotSledEvent;
  "railshot.away": RailshotSledEvent;
  "loaner.granted": LoanerGrantedEvent;
  "loaner.returned": LoanerReturnedEvent;
  "permission.denied": PermissionDeniedEvent;
  "permissions.applied": PermissionsAppliedEvent;
  "incident.reverted": IncidentRevertedEvent;
  "cleanup.flagged": CleanupFlaggedEvent;
  "service_call.started": ServiceCallStartedEvent;
  "service_call.completed": ServiceCallCompletedEvent;
  "brief.completed": BriefCompletedEvent;
  "closing_bonus.paid": ClosingBonusPaidEvent;
  "member.modifiers_changed": MemberModifiersChangedEvent;
  "benefit.applied": BenefitAppliedEvent;
  "convoy.recording": ConvoyRecordingEvent;
  "convoy.recorded": ConvoyRecordedEvent;
  "convoy.cleared": ConvoyClearedEvent;
  "convoy.started": ConvoyStartedEvent;
  "convoy.stopped": ConvoyStoppedEvent;
  "convoy.arrived": ConvoyArrivedEvent;
}

export const SIM_EVENT_NAMES_V2 = [
  "structure.placed",
  "structure.shifted",
  "structure.reclaimed",
  "build.rejected",
  "vehicle.cargo_changed",
  "vehicle.hopper_dumped",
  "vehicle.spawned",
  "vehicle.stored",
  "vehicle.seat_changed",
  "vehicle.cargo_loaded",
  "vehicle.cargo_unloaded",
  "vehicle.hopper_unloaded",
  "robot.roost_resited",
  "robot.upgraded",
  "robot.bale_dropped",
  "robot.nest_placed",
  "robot.molted",
  "robot.delivered",
  "robot.plot_started",
  "rail.item_spawned",
  "rail.item_delivered",
  "machine.state_changed",
  "machine.output",
  "power.grid_changed",
  "power.brownout",
  "teleport.completed",
  "beacon.changed",
  "outpost.visited",
  "contract.fulfilled",
  "travel.started",
  "travel.cancelled",
  "travel.arrived",
  "stray_cargo.found",
  "survey.scanned",
  "review.sealed",
  "brief.progress",
  "progression.free_issue_granted",
  "flight_plan.bought",
  "refit.bought",
  "grade.bought",
  "work_front.changed",
  "formation.changed",
  "plot.escorted",
  "core_sample.found",
  "remote_assay.started",
  "remote_assay.completed",
  "docket.issued",
  "docket.goal_done",
  "docket.completed",
  "tenure.level_up",
  "commendations.awarded",
  "cert.equipped",
  "commendations.spent",
  "monument.tier_built",
  "final_walkthrough.beacons",
  "progression.state_changed",
  "railshot.charging",
  "railshot.launched",
  "railshot.away",
  "loaner.granted",
  "loaner.returned",
  "permission.denied",
  "permissions.applied",
  "incident.reverted",
  "cleanup.flagged",
  "service_call.started",
  "service_call.completed",
  "brief.completed",
  "closing_bonus.paid",
  "member.modifiers_changed",
  "benefit.applied",
  "convoy.recording",
  "convoy.recorded",
  "convoy.cleared",
  "convoy.started",
  "convoy.stopped",
  "convoy.arrived",
] as const satisfies readonly (keyof SimEventMapV2)[];

// ---- Session events (client-side, from control messages) ----------------------------------------------------------

export interface ChatQuickEvent {
  readonly slot: number;
  readonly playerId: PlayerId;
  readonly phraseId: QuickChatPhraseId;
  readonly atMs: number;
}
export interface MarkerPingedEvent {
  readonly slot: number;
  readonly plotId: PlotId;
  readonly local: readonly [x: number, y: number];
  readonly atMs: number;
}
export interface VoteKickStateEvent {
  readonly targetPlayerId: PlayerId;
  readonly yes: number;
  readonly needed: number;
  readonly endsAtMs: number;
  readonly result: "passed" | "failed" | null;
}
export interface RoleChangedEvent {
  readonly playerId: PlayerId;
  readonly role: ContractRole;
  readonly previous: ContractRole | null;
}
export interface PermissionsChangedEvent {
  readonly tempCanBuild: boolean;
  readonly tempCanSpendShared: boolean;
  readonly tempCanDriveShared: boolean;
}

export interface SessionEventMap {
  "chat.quick": ChatQuickEvent;
  "marker.pinged": MarkerPingedEvent;
  "vote.kick_state": VoteKickStateEvent;
  "role.changed": RoleChangedEvent;
  "permissions.changed": PermissionsChangedEvent;
}
export type SessionEventName = keyof SessionEventMap;

export const SESSION_EVENT_NAMES = [
  "chat.quick",
  "marker.pinged",
  "vote.kick_state",
  "role.changed",
  "permissions.changed",
] as const satisfies readonly SessionEventName[];
