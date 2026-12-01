// @contract protocol/online-intents v2 (PROTOCOL_VERSION 2: every route kind has an ACTIVE catalog entry and its wire schema in PAYLOAD_SCHEMAS)
// @consumers apps/server/src/net/shift (zod at the room edge, then the sim's own entry points), apps/client/src/net +
//   app/remote-room-host (RoomHost.sendIntent -> control message, `intent_refused` -> the Solo `*.refused` notice events)
//
// Online routing of the sim-local intents a Solo host applies in its worker (vehicle, robot, travel, logistics,
// production, W10 social, W11 ending / Beacon Run, Locker) plus `set_tracked` (Next Requisition tracker). Every intent
// travels as ONE control message whose id is the intent `kind` (same naming rule as the build_* messages); the payload is
// the intent minus `kind`. The server parses with the schema below, adds `kind`, and applies it through the sim entry
// point of the intent's family; only a REFUSAL travels back, as `intent_refused` (success is visible in the Schema state
// and `sim_events`, exactly like in Solo).
//
// `vehicle_mount` / `vehicle_cargo` carry `vehicleId: -1` for "the nearest active vehicle" (keyboard flow); the server
// resolves it against the sender's avatar, so the wire schemas allow -1 where the shared v2 schemas do not.

import { z } from "zod";
import { GameDataIdSchema } from "../config/common.schema";
import { PlotIdSchema, RequestIdSchema } from "../ids";
import { BeaconRunBoardRowSchema } from "../sim/beacon-run";
import {
  BenefitBuyPayloadSchema,
  CertBuyPayloadSchema,
  CertEquipPayloadSchema,
  ConvoyRecordPayloadSchema,
  ConvoyRunPayloadSchema,
  CustomProgressionStateSchema,
  DocketAcceptPayloadSchema,
  FlightPlanBuyPayloadSchema,
  FormationSetPayloadSchema,
  FreeIssueClaimPayloadSchema,
  GradeBuyPayloadSchema,
  LockerBuyPayloadSchema,
  LockerEquipPayloadSchema,
  RefitBuyPayloadSchema,
  RemoteAssayPourPayloadSchema,
  WorkFrontTagPayloadSchema,
} from "../sim/custom-progression";
import {
  BeaconSetPayloadSchema,
  LogisticsPlacePayloadSchema,
  LogisticsSetPayloadSchema,
  MachineFeedPayloadSchema,
  MachineSetPayloadSchema,
  RelayTeleportPayloadSchema,
  RemoteAssayPayloadSchema,
  RobotCommandPayloadSchema,
} from "../sim/intents-v2";
import {
  BeaconRunCancelPayloadSchema,
  BeaconRunStartPayloadSchema,
  EndingContinuePayloadSchema,
  EndingSkipPayloadSchema,
  RenewalCancelPayloadSchema,
  RenewalStartPayloadSchema,
} from "../sim/meta-ending";
import { OutpostRecallPayloadSchema } from "../sim/travel";
import {
  NoticePostPayloadSchema,
  NoticeRemovePayloadSchema,
  PuckTossCancelPayloadSchema,
  PuckTossStartPayloadSchema,
  PuckTossThrowPayloadSchema,
} from "../sim/break-room";
import {
  VehicleDismountPayloadSchema,
  VehicleStorePayloadSchema,
  VehicleSummonPayloadSchema,
} from "../sim/vehicle-intents";

/** Entity id of a vehicle on the wire, or -1 = "the nearest active vehicle" (resolved by the server). */
const WireVehicleIdSchema = z.int().min(-1).max(0xffff_ffff);

export const VehicleMountWirePayloadSchema = z.object({
  requestId: RequestIdSchema,
  vehicleId: WireVehicleIdSchema,
  seat: z.int().min(0).max(15).optional(),
});
export const VehicleCargoWirePayloadSchema = z.object({
  requestId: RequestIdSchema,
  vehicleId: WireVehicleIdSchema,
  action: z.enum(["load", "unload"]),
  cargoKind: z.enum(["puck", "stack", "bale"]),
});

/** W10 social intents a client may send (`member_set` / `permissions_set` are host-only and are NOT routable). */
export const IncidentRevertPayloadSchema = z.object({ requestId: RequestIdSchema, authorSlot: z.int().min(0).max(31) });
export const CleanupOrderPayloadSchema = z.object({
  requestId: RequestIdSchema,
  plotId: PlotIdSchema,
  action: z.enum(["flag", "unflag"]),
});
export const ServiceCallPayloadSchema = z.object({ requestId: RequestIdSchema, plotId: PlotIdSchema });

/** `set_tracked`: Next Requisition tracker of the sender (a purchase item id; null stops). Idempotent, no requestId. */
export const SetTrackedPayloadSchema = z.object({ itemId: GameDataIdSchema.nullable() });

/** Families = the sim entry point that applies the intent (and the Solo `<family>.refused` notice event name). */
export const ONLINE_INTENT_FAMILIES = [
  "vehicle",
  "robot",
  "travel",
  "logistics",
  "production",
  "social",
  "meta",
  /** Brightside custom progression room-side intents (`MoonRoomSim.applyCustomProgressionIntent`). */
  "progression",
] as const;
export type OnlineIntentFamily = (typeof ONLINE_INTENT_FAMILIES)[number];

/** Notice event a Solo worker pushes on a refusal of each family (the remote host re-creates the same event). */
export const ONLINE_INTENT_REFUSED_EVENT = {
  vehicle: "vehicle.refused",
  robot: "robot.refused",
  travel: "travel.refused",
  logistics: "logistics.refused",
  production: "production.refused",
  social: "social.refused",
  meta: "meta.refused",
  progression: "progression.refused",
} as const satisfies Record<OnlineIntentFamily, string>;

/**
 * Intent kinds whose refusal the Solo worker posts as `progression.refused` although their route family is `meta`
 * (profile-side member book: Certifications and Benefits Package). The remote host must use the same event name.
 */
const PROGRESSION_REFUSED_META_KINDS: ReadonlySet<string> = new Set(["cert_buy", "cert_equip", "benefit_buy"]);

/** Notice event name a refusal of intent `kind` becomes (Solo parity: see `worker-core` progression branch). */
export function onlineRefusedEventOf(kind: OnlineIntentKind): string {
  if (PROGRESSION_REFUSED_META_KINDS.has(kind)) return ONLINE_INTENT_REFUSED_EVENT.progression;
  return ONLINE_INTENT_REFUSED_EVENT[ONLINE_INTENT_ROUTES[kind].family];
}

interface OnlineIntentRoute {
  readonly family: OnlineIntentFamily;
  readonly schema: z.ZodType<Record<string, unknown>>;
}

/**
 * Intent kind (= control message id) -> family and payload schema. The server registers one handler per entry; the
 * client sends exactly these kinds. Locker intents are profile-side in the contract but applied by the room sim against
 * the member's Locker view, so they are family `meta` (Solo posts their refusal as `meta.refused` too).
 */
export const ONLINE_INTENT_ROUTES = {
  vehicle_summon: { family: "vehicle", schema: VehicleSummonPayloadSchema },
  vehicle_store: { family: "vehicle", schema: VehicleStorePayloadSchema },
  vehicle_mount: { family: "vehicle", schema: VehicleMountWirePayloadSchema },
  vehicle_dismount: { family: "vehicle", schema: VehicleDismountPayloadSchema },
  vehicle_cargo: { family: "vehicle", schema: VehicleCargoWirePayloadSchema },
  robot_command: { family: "robot", schema: RobotCommandPayloadSchema },
  relay_teleport: { family: "travel", schema: RelayTeleportPayloadSchema },
  outpost_recall: { family: "travel", schema: OutpostRecallPayloadSchema },
  logistics_place: { family: "logistics", schema: LogisticsPlacePayloadSchema },
  logistics_set: { family: "logistics", schema: LogisticsSetPayloadSchema },
  machine_set: { family: "production", schema: MachineSetPayloadSchema },
  machine_feed: { family: "production", schema: MachineFeedPayloadSchema },
  remote_assay: { family: "production", schema: RemoteAssayPayloadSchema },
  incident_revert: { family: "social", schema: IncidentRevertPayloadSchema },
  cleanup_order: { family: "social", schema: CleanupOrderPayloadSchema },
  service_call: { family: "social", schema: ServiceCallPayloadSchema },
  ending_skip: { family: "meta", schema: EndingSkipPayloadSchema },
  ending_continue: { family: "meta", schema: EndingContinuePayloadSchema },
  beacon_run_start: { family: "meta", schema: BeaconRunStartPayloadSchema },
  beacon_run_cancel: { family: "meta", schema: BeaconRunCancelPayloadSchema },
  locker_buy: { family: "meta", schema: LockerBuyPayloadSchema },
  locker_equip: { family: "meta", schema: LockerEquipPayloadSchema },
  // Custom progression (Brightside Program). Room-side state: family `progression`, applied by the room sim.
  flight_plan_buy: { family: "progression", schema: FlightPlanBuyPayloadSchema },
  refit_buy: { family: "progression", schema: RefitBuyPayloadSchema },
  grade_buy: { family: "progression", schema: GradeBuyPayloadSchema },
  work_front_tag: { family: "progression", schema: WorkFrontTagPayloadSchema },
  formation_set: { family: "progression", schema: FormationSetPayloadSchema },
  remote_assay_pour: { family: "progression", schema: RemoteAssayPourPayloadSchema },
  free_issue_claim: { family: "progression", schema: FreeIssueClaimPayloadSchema },
  docket_accept: { family: "progression", schema: DocketAcceptPayloadSchema },
  monument_build: { family: "progression", schema: z.object({ requestId: RequestIdSchema }) },
  convoy_record: { family: "progression", schema: ConvoyRecordPayloadSchema },
  convoy_run: { family: "progression", schema: ConvoyRunPayloadSchema },
  // Renewal (meta family: MoonRoomSim.applyMetaEndingIntent).
  renewal_start: { family: "meta", schema: RenewalStartPayloadSchema },
  renewal_cancel: { family: "meta", schema: RenewalCancelPayloadSchema },
  // Flare Beacons: the reserved `beacon_set` control message (no requestId); MoonRoomSim.applyMetaEndingIntent forwards it to applyBeaconSet.
  beacon_set: { family: "meta", schema: BeaconSetPayloadSchema },
  // Profile side (member book): family `meta` like the Locker intents; the server writes the profile back on success.
  cert_buy: { family: "meta", schema: CertBuyPayloadSchema },
  cert_equip: { family: "meta", schema: CertEquipPayloadSchema },
  benefit_buy: { family: "meta", schema: BenefitBuyPayloadSchema },
  // Break Room (M3-W3-T04, additive; meta family: MoonRoomSim.applyMetaEndingIntent forwards to applyBreakRoomIntent).
  puck_toss_start: { family: "meta", schema: PuckTossStartPayloadSchema },
  puck_toss_throw: { family: "meta", schema: PuckTossThrowPayloadSchema },
  puck_toss_cancel: { family: "meta", schema: PuckTossCancelPayloadSchema },
  notice_post: { family: "meta", schema: NoticePostPayloadSchema },
  notice_remove: { family: "meta", schema: NoticeRemovePayloadSchema },
} as const satisfies Record<string, OnlineIntentRoute>;

export type OnlineIntentKind = keyof typeof ONLINE_INTENT_ROUTES;
export const ONLINE_INTENT_KINDS = Object.keys(ONLINE_INTENT_ROUTES) as readonly OnlineIntentKind[];

/** True when `kind` is an intent the remote host sends as its own control message. */
export function isOnlineIntentKind(kind: string): kind is OnlineIntentKind {
  return Object.hasOwn(ONLINE_INTENT_ROUTES, kind);
}

/**
 * `intent_refused` (server -> client): a routed sim intent was refused by the sim. `code` is the sim's own reject code of
 * the family (vehicle `not_at_motor_pool`, social `role_blocked`, meta `not_fulfilled`, ...), at most 32 characters.
 */
export const IntentRefusedPayloadSchema = z.object({
  kind: z.string().min(1).max(32),
  requestId: z.string().max(64),
  code: z.string().min(1).max(32),
});
export type IntentRefusedPayload = z.infer<typeof IntentRefusedPayloadSchema>;

/**
 * `requisition_state` (server -> the owning client only): the server's Next Requisition tracker of that seat
 * (`RequisitionTracker`, the Solo `SessionReadoutSampler` `req` / `reqItem` twin). Sent when the tracked item changes and
 * whenever price / funded percent / last ping step change, never per frame. `priceLm` is the sim's own quote (Roost growth,
 * Repeat Requisition, ...), -1 when the item cannot be bought now. `itemId` null = nothing tracked (state cleared).
 */
export const RequisitionStatePayloadSchema = z.object({
  itemId: GameDataIdSchema.nullable(),
  priceLm: z.number().finite().min(-1).max(1e12),
  fundedPct: z.int().min(0).max(100),
  lastPingPct: z.int().min(0).max(100),
  affordable: z.boolean(),
});
export type RequisitionStatePayload = z.infer<typeof RequisitionStatePayloadSchema>;

/**
 * `renewal_contract` (server -> every seat of the room, once, after `renewal.ready`): the successor Contract the host
 * opened (the old one is archived `fulfilled`, the members were copied with their roles). The client leaves the room and
 * joins `contractId` through the normal join route. `inviteCode` is present only for the seat that is Holder of a Private
 * successor (the same rule as `GET /v1/contracts/:id`). Additive: no PROTOCOL_VERSION bump.
 */
export const RenewalContractPayloadSchema = z.object({
  contractId: z.string().min(1).max(64),
  name: z.string().min(1).max(64),
  inviteCode: z.string().min(1).max(32).optional(),
});
export type RenewalContractPayload = z.infer<typeof RenewalContractPayloadSchema>;

/** Rows of a `beacon_run_board` message: top bests per course of the Contract's members (<= 6 per course). */
export const BEACON_RUN_BOARD_MAX_ROWS = 96;
/**
 * `beacon_run_board` (server -> client, additive M3-W1-T05; no PROTOCOL_VERSION bump): the Contract's Beacon Run records
 * board, ranked per course by authoritative ticks. Sent to a seat on join and to every seat after a finished run
 * (coalesced, at most one build per 5 s per room). Names come from the profile, never from the sim.
 */
export const BeaconRunBoardPayloadSchema = z.object({
  rows: z.array(BeaconRunBoardRowSchema).max(BEACON_RUN_BOARD_MAX_ROWS),
});
export type BeaconRunBoardPayload = z.infer<typeof BeaconRunBoardPayloadSchema>;

const ProgressionIdSchema = z.string().min(1).max(64);

/**
 * `progression_state` (server -> the owning client only): the Brightside Program read-out of that seat, the same shape the
 * Solo worker samples (client `ProgressionReadout` minus the client-side `rev` / `detailed`). `vehicles` are the active
 * vehicles of the room (`mine` = owned by this seat), `machines` the room's production machines (`pieceId` = `piece.<kind>`),
 * `meta` this seat's Tenure / Commendations / Certifications / Benefits. Sent on change only (Docket and Remote Assay clocks
 * in whole seconds), at most 5 Hz, and once after join / reconnect.
 */
export const ProgressionStatePayloadSchema = z.object({
  slot: z.int().min(0).max(15),
  enabled: z.boolean(),
  state: CustomProgressionStateSchema,
  assay: z.object({
    cooldownRemainingS: z.number().min(0).max(1e6),
    uplinkRemainingS: z.number().min(0).max(1e6),
  }),
  coreSampleTotal: z.int().min(0).max(1024),
  vehicles: z
    .array(
      z.object({
        id: z.int().min(0),
        kindId: ProgressionIdSchema,
        mine: z.boolean(),
      }),
    )
    .max(64),
  machines: z
    .array(
      z.object({
        id: z.int().min(0),
        pieceId: ProgressionIdSchema,
      }),
    )
    .max(128),
  meta: z.object({
    tenureXp: z.number().min(0).max(1e9),
    commendations: z.number().min(0).max(1e9),
    earnedTotal: z.number().min(0).max(1e9),
    certsOwned: z.array(ProgressionIdSchema).max(64),
    certsEquipped: z.array(ProgressionIdSchema).max(16),
    benefits: z.array(ProgressionIdSchema).max(64),
  }),
  /**
   * Motor Pool quotes of this seat (the Solo `motorPool` read-out, `sim.motorPoolRows(slot)`): per vehicle kind the next copy
   * price after the Rebate and per upgrade line the next level price. Negative prices are the sim's reject codes. Additive
   * and optional: a server without it leaves the client Refit / Motor Pool prices at 0 / locked.
   */
  motorPool: z
    .array(
      z.object({
        kindId: ProgressionIdSchema,
        tier: z.int().min(0).max(64),
        offered: z.boolean(),
        copies: z.int().min(0).max(1024),
        priceLm: z.number().finite().min(-16).max(1e12),
        outIndex: z.int().min(-1).max(1024),
        lines: z
          .array(
            z.object({
              lineId: ProgressionIdSchema,
              itemId: ProgressionIdSchema,
              level: z.int().min(0).max(64),
              maxLevel: z.int().min(0).max(64),
              priceLm: z.number().finite().min(-16).max(1e12),
            }),
          )
          .max(8),
      }),
    )
    .max(32)
    .optional(),
  /**
   * Unit direction of each Flare Beacon by index (null = not placed): the compass Work Front flag. Additive and optional: a
   * server without it leaves the flag off (the Work Front chip still shows the tag).
   */
  beaconDirs: z
    .array(
      z
        .tuple([
          z.number().finite().min(-1.01).max(1.01),
          z.number().finite().min(-1.01).max(1.01),
          z.number().finite().min(-1.01).max(1.01),
        ])
        .nullable(),
    )
    .max(32)
    .optional(),
  /** Unit direction of each Core Sample by id (null = not placed): the compass marker. Additive and optional. */
  coreSampleDirs: z
    .array(
      z
        .tuple([
          z.number().finite().min(-1.01).max(1.01),
          z.number().finite().min(-1.01).max(1.01),
          z.number().finite().min(-1.01).max(1.01),
        ])
        .nullable(),
    )
    .max(32)
    .optional(),
});
export type ProgressionStatePayload = z.infer<typeof ProgressionStatePayloadSchema>;
