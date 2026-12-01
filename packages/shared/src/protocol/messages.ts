// @contract protocol/messages v2 (PROTOCOL_VERSION 2, owner-approved M2 bump 2026-11-19)
// @consumers packages/protocol (codecs), apps/client/src/net, apps/server/src/net, apps/server/src/ops (bytes-out
//   counters per message type), tools/bots
//
// THE single message catalog: every message name, its channel, direction and wire id. Specification:
// docs/architecture/netcode.md section 4.1 (client -> server), 4.2 (server -> client, bytes) and 4.3 (server ->
// client, control). Written before any codec; codecs in packages/protocol are generated against this file and never
// invent an id.
//
// Rules:
// - An id, once listed here, is never reused for another message. Removing or renumbering one is a breaking change:
//   bump PROTOCOL_VERSION and add a migration note (module-boundaries.md section 2, contract change process).
// - Bytes ids are one u8 space shared by both directions. Allocation convention of this catalog (see
//   BYTES_ID_RANGES): 0x00 is never assigned (an all-zero buffer must not decode as a message), 0x01-0x1f client ->
//   server, 0x20-0x3f server -> client, 0x70-0x7f M0 spike payloads. Everything else is unassigned.
// - Control ids are the Colyseus message type strings passed to `room.send(type, payload)`.
// - Schema state (netcode.md section 4.4, `ShiftState`) is not a message and has no entry here.
// - v1 (M1-W0-T02, PROTOCOL_VERSION 1) gives every MVP entry an `active` payload contract (./payloads, ./frame, the
//   dust payloads of ../world). `reserved` entries are post-MVP (building, teleport, beacons, chat, extra roles,
//   structures, roster markers): id, direction and channel are frozen, the payload lands with their feature.
// - v1 adds two entries that are not in the netcode.md tables [R]: SELECT_TOOL (c2s `select_tool`) and SIM_EVENTS
//   (s2c `sim_events`). Migration note v0 to v1: PROTOCOL_VERSION 0 to 1 (strict equality, so v0 clients are refused
//   with 4100); ids of v0 entries are unchanged; HELLO, PING and PONG payloads are unchanged.
// - Rates and sizes are quoted per entry from the netcode tables as documentation; the numbers that code needs in
//   M0 are constants in ./payloads.
// - v2 (M2 version bump, PROTOCOL_VERSION 1 to 2): every client -> server control entry is `active` (building,
//   teleport, beacons, the v2-draft robot / machine / logistics / cargo commands and every ONLINE_INTENT_ROUTES kind),
//   plus BUILD_RESULT / TELEPORT_RESULT / COMMAND_RESULT; PAYLOAD_SCHEMAS_V2 is folded into PAYLOAD_SCHEMAS (route kinds
//   use their ./online-intents wire schema, so `vehicle_mount` / `vehicle_cargo` accept `vehicleId: -1`). New ids:
//   convoy_record, convoy_run, renewal_start, renewal_cancel. Only the bytes STRUCTURES_CHUNK and ROSTER_MARKERS stay
//   `reserved`. Migration note v1 to v2: no id was renamed or removed and no bytes layout changed; strict equality
//   refuses v1 clients with 4100, so client and server deploy together.
//
// v3 (2026-11-20, owner-approved): no bytes or Schema change. The worksite ground gained real crater relief (packages/sim
// worksite-relief.ts), so a v2 client would predict a flat ground the v3 server no longer simulates; strict equality
// refuses it with 4100. Client and server deploy together.
// v4 (2026-11-23): no bytes or Schema change. The home base (hall and garage walls, roofs, the Motor Pool point) joined the
// shared movement (packages/sim base-shell.ts); a v3 client would predict walking through walls. Same strict refusal.

import { Channel, Direction } from "./channels";

/**
 * Wire protocol version. Bumped on any wire-incompatible change (bytes layout, Schema fields, control payload);
 * see netcode.md section 13. The client sends it in the join options and the server's `onAuth` rejects a mismatch
 * with close code 4100; `/healthz` exposes the server's value.
 */
export const PROTOCOL_VERSION = 4;

/** Lifecycle of a catalog entry in this protocol version. */
export const MessageStatus = {
  /** The payload contract exists in this version (./payloads, ./frame, ../world). */
  Active: "active",
  /** Id, direction and channel are frozen; the payload contract lands in a later contracts wave. */
  Reserved: "reserved",
  /** M0 netcode spike only (`LoadTestRoom`, enabled by `NET_SPIKE=1`); never sent by a production room. */
  Spike: "spike",
} as const;
export type MessageStatus = (typeof MessageStatus)[keyof typeof MessageStatus];

/**
 * Documented send rate of a message (netcode.md sections 4 and 11). `tick` = SIM_TICK_HZ, `snapshot` = SNAPSHOT_HZ,
 * `limited` = on demand with a per-connection token bucket (./limits RATE_LIMITS), `interval` = fixed cadence in
 * seconds, `reply` = answers one request, `event` = on a server event, `once` = once per session.
 */
export type MessageRate =
  | { readonly kind: "tick" }
  | { readonly kind: "snapshot" }
  | { readonly kind: "interval"; readonly seconds: number }
  | { readonly kind: "limited"; readonly perSecond: number; readonly burst: number }
  | { readonly kind: "reply" }
  | { readonly kind: "event" }
  | { readonly kind: "once" };

/** A message on the bytes channel. `id` is the first byte of the message. */
export interface BytesMessageDef {
  readonly channel: typeof Channel.Bytes;
  readonly direction: Direction;
  /** u8 message type id, 0x01-0xff. */
  readonly id: number;
  readonly status: MessageStatus;
  readonly rate: MessageRate;
}

/** A message on the control channel. `id` is the Colyseus message type string. */
export interface ControlMessageDef {
  readonly channel: typeof Channel.Control;
  readonly direction: Direction;
  /** Colyseus message type, lower_snake_case. */
  readonly id: string;
  readonly status: MessageStatus;
  readonly rate: MessageRate;
}

export type MessageDef = BytesMessageDef | ControlMessageDef;

/** Inclusive id blocks of the bytes channel (allocation convention of this catalog). */
export const BYTES_ID_RANGES = {
  clientToServer: { min: 0x01, max: 0x1f },
  serverToClient: { min: 0x20, max: 0x3f },
  /** Reserved for the M0 netcode spike (either direction). */
  spike: { min: 0x70, max: 0x7f },
} as const;

const BYTES = Channel.Bytes;
const CONTROL = Channel.Control;
const C2S = Direction.ClientToServer;
const S2C = Direction.ServerToClient;
const ACTIVE = MessageStatus.Active;
const RESERVED = MessageStatus.Reserved;
const SPIKE = MessageStatus.Spike;

const TICK = { kind: "tick" } as const;
const SNAPSHOT = { kind: "snapshot" } as const;
const REPLY = { kind: "reply" } as const;
const EVENT = { kind: "event" } as const;
const ONCE = { kind: "once" } as const;
const limited = (perSecond: number, burst: number) => ({ kind: "limited", perSecond, burst }) as const;

export const MESSAGE_CATALOG = {
  // ---- Client -> server, bytes (netcode.md section 4.1) -------------------------------------------------------

  /** Per-tick player input, 1-2 inputs per message. Rate: SIM_TICK_HZ while visible. 1 + 1 + 10n B (n <= 2). */
  INPUT: { channel: BYTES, direction: C2S, id: 0x01, status: ACTIVE, rate: TICK },
  /** Clock probe and keep-alive. Rate: every 2 s, also while the tab is hidden. 5 B. */
  PING: { channel: BYTES, direction: C2S, id: 0x02, status: ACTIVE, rate: { kind: "interval", seconds: 2 } },
  /** Request ledgers or stroke logs for <= 8 plots or one chunk (WDS section 5.1). Rate: <= 1 per 2 s. <= 34 B. */
  DUST_REQUEST: { channel: BYTES, direction: C2S, id: 0x03, status: ACTIVE, rate: limited(0.5, 1) },

  // ---- Client -> server, control (netcode.md section 4.1) -----------------------------------------------------

  /** Sent once after the blocking join snapshot is applied. */
  READY: { channel: CONTROL, direction: C2S, id: "ready", status: ACTIVE, rate: ONCE },
  /** Tab hidden / shown. Rate: <= 1/s. */
  VISIBILITY: { channel: CONTROL, direction: C2S, id: "visibility", status: ACTIVE, rate: limited(1, 1) },
  /** Dust residency radius of the client's preset. Rate: on join and on preset change, <= 1 per 5 s. */
  DUST_INTEREST: { channel: CONTROL, direction: C2S, id: "dust_interest", status: ACTIVE, rate: limited(0.2, 1) },
  /** Buy an item; idempotent by requestId. On demand. */
  PURCHASE: { channel: CONTROL, direction: C2S, id: "purchase", status: ACTIVE, rate: limited(5, 5) },
  /**
   * Direct holster selection (slot 0-5). Added by M1-W0-T02 [R], not in the netcode tables: the `holsterNext` and
   * `holsterPrev` bits alone cannot jump several slots in one tick. Counted in the control bucket.
   */
  SELECT_TOOL: { channel: CONTROL, direction: C2S, id: "select_tool", status: ACTIVE, rate: limited(10, 20) },
  /** Place a build piece. On demand. Post-MVP (no Assembly Gun in the MVP). */
  BUILD_PLACE: { channel: CONTROL, direction: C2S, id: "build_place", status: ACTIVE, rate: limited(10, 10) },
  /** Move or rotate a placed structure. On demand. */
  BUILD_SHIFT: { channel: CONTROL, direction: C2S, id: "build_shift", status: ACTIVE, rate: limited(10, 10) },
  /** Reclaim a placed structure. On demand. */
  BUILD_RECLAIM: { channel: CONTROL, direction: C2S, id: "build_reclaim", status: ACTIVE, rate: limited(10, 10) },
  /** Recolour a placed building piece (W8 additive). On demand. */
  BUILD_FINISH: { channel: CONTROL, direction: C2S, id: "build_finish", status: ACTIVE, rate: limited(10, 10) },
  /** Incident Report: reclaim every building piece of one author (W8 additive). On demand. */
  BUILD_REVERT: { channel: CONTROL, direction: C2S, id: "build_revert", status: ACTIVE, rate: limited(1, 2) },
  /** Teleport between visited outposts. On demand. Post-MVP (Survey Globe and Relay Pads are cut). */
  RELAY_TELEPORT: { channel: CONTROL, direction: C2S, id: "relay_teleport", status: ACTIVE, rate: limited(10, 20) },
  /** Set or clear one of the 12 beacons. Rate: <= 1/s. Post-MVP. */
  BEACON_SET: { channel: CONTROL, direction: C2S, id: "beacon_set", status: ACTIVE, rate: limited(1, 1) },
  /** Quick-chat phrase (enum, no free text). Rate: <= 1/s, burst 3. Post-MVP. */
  QUICK_CHAT: { channel: CONTROL, direction: C2S, id: "quick_chat", status: ACTIVE, rate: limited(1, 3) },
  /** Ping marker on a plot. Rate: <= 1/s. Post-MVP. */
  PING_MARKER: { channel: CONTROL, direction: C2S, id: "ping_marker", status: ACTIVE, rate: limited(1, 3) },
  /** Holder only: permissions of the `temp` role. Post-MVP (no Temps). */
  SET_PERMISSIONS: {
    channel: CONTROL,
    direction: C2S,
    id: "set_permissions",
    status: ACTIVE,
    rate: limited(10, 20),
  },
  /** Holder only: appoint a member as supervisor or staff. Post-MVP (MVP roles: Holder and Staff by invite). */
  APPOINT_ROLE: { channel: CONTROL, direction: C2S, id: "appoint_role", status: ACTIVE, rate: limited(10, 20) },
  /** Holder only: change the live room's shift type (solo / private in the MVP). */
  SET_SHIFT_TYPE: { channel: CONTROL, direction: C2S, id: "set_shift_type", status: ACTIVE, rate: limited(10, 20) },
  /** Holder: kick a player. (Supervisor kick arrives with the Supervisor role.) */
  KICK: { channel: CONTROL, direction: C2S, id: "kick", status: ACTIVE, rate: limited(10, 20) },
  /** Holder, or supervisor for a 24 h ban: ban a player. Post-MVP. */
  BAN: { channel: CONTROL, direction: C2S, id: "ban", status: ACTIVE, rate: limited(10, 20) },
  /** Staff vote to kick a `temp` player when no holder or supervisor is online. Post-MVP. */
  VOTE_KICK: { channel: CONTROL, direction: C2S, id: "vote_kick", status: ACTIVE, rate: limited(10, 20) },
  /** Report a player. Rate: <= 1 per 60 s. Post-MVP. */
  REPORT_PLAYER: { channel: CONTROL, direction: C2S, id: "report_player", status: ACTIVE, rate: limited(1 / 60, 1) },
  // v2 additions (M2-W0-T01; active since PROTOCOL_VERSION 2, payloads in ./payloads-v2 and sim/intents-v2).
  /** Roost / Nest command: resite, recall, release, upgrade unit, toggle Uplink. */
  ROBOT_COMMAND: { channel: CONTROL, direction: C2S, id: "robot_command", status: ACTIVE, rate: limited(5, 10) },
  /** Machine switch or grade upgrade. */
  MACHINE_SET: { channel: CONTROL, direction: C2S, id: "machine_set", status: ACTIVE, rate: limited(5, 10) },
  /** Rail Fork output, gate toggle. */
  LOGISTICS_SET: { channel: CONTROL, direction: C2S, id: "logistics_set", status: ACTIVE, rate: limited(5, 10) },
  /** Carryall flatbed load / unload. */
  VEHICLE_CARGO: { channel: CONTROL, direction: C2S, id: "vehicle_cargo", status: ACTIVE, rate: limited(5, 10) },
  // Online routing of the remaining sim-local intents (./online-intents; active since v2: the server validates with the
  // route's zod schema, the client sends them through RoomHost.sendIntent). Counted in the control bucket.
  /** Call a vehicle out of the Motor Pool the sender stands at. */
  VEHICLE_SUMMON: { channel: CONTROL, direction: C2S, id: "vehicle_summon", status: ACTIVE, rate: limited(5, 10) },
  /** Send the sender's vehicle home. */
  VEHICLE_STORE: { channel: CONTROL, direction: C2S, id: "vehicle_store", status: ACTIVE, rate: limited(5, 10) },
  /** Sit in a vehicle (`vehicleId` -1 = the nearest one). */
  VEHICLE_MOUNT: { channel: CONTROL, direction: C2S, id: "vehicle_mount", status: ACTIVE, rate: limited(5, 10) },
  /** Leave the current seat. */
  VEHICLE_DISMOUNT: { channel: CONTROL, direction: C2S, id: "vehicle_dismount", status: ACTIVE, rate: limited(5, 10) },
  /** Start or cancel the Outpost Recall hold. */
  OUTPOST_RECALL: { channel: CONTROL, direction: C2S, id: "outpost_recall", status: ACTIVE, rate: limited(5, 10) },
  /** Place a rail piece, Puck Former or Field Gate. */
  LOGISTICS_PLACE: { channel: CONTROL, direction: C2S, id: "logistics_place", status: ACTIVE, rate: limited(10, 10) },
  /** Pour the sender's Dust Cells into a machine hopper. */
  MACHINE_FEED: { channel: CONTROL, direction: C2S, id: "machine_feed", status: ACTIVE, rate: limited(5, 10) },
  /** Start a Remote Assay uplink. */
  REMOTE_ASSAY: { channel: CONTROL, direction: C2S, id: "remote_assay", status: ACTIVE, rate: limited(1, 2) },
  /** Track (or stop tracking) a Next Requisition item. Idempotent. */
  SET_TRACKED: { channel: CONTROL, direction: C2S, id: "set_tracked", status: ACTIVE, rate: limited(5, 10) },
  /** Incident Report to Revert (W10 social): remove every structure of one author slot. */
  INCIDENT_REVERT: { channel: CONTROL, direction: C2S, id: "incident_revert", status: ACTIVE, rate: limited(1, 2) },
  /** Flag or unflag a plot for the nearest Albatross (W10 social). */
  CLEANUP_ORDER: { channel: CONTROL, direction: C2S, id: "cleanup_order", status: ACTIVE, rate: limited(2, 4) },
  /** Brightside Service Call on a flagged plot (W10 social). */
  SERVICE_CALL: { channel: CONTROL, direction: C2S, id: "service_call", status: ACTIVE, rate: limited(1, 2) },
  /** Locker purchase (Commendations). */
  LOCKER_BUY: { channel: CONTROL, direction: C2S, id: "locker_buy", status: ACTIVE, rate: limited(5, 10) },
  /** Locker equip / unequip (`itemId` null). */
  LOCKER_EQUIP: { channel: CONTROL, direction: C2S, id: "locker_equip", status: ACTIVE, rate: limited(5, 10) },
  // Custom progression (Brightside Program) intents (active since v2); refusals return as intent_refused.
  /** Buy the next Flight Plan level / one-off item. */
  FLIGHT_PLAN_BUY: { channel: CONTROL, direction: C2S, id: "flight_plan_buy", status: ACTIVE, rate: limited(5, 10) },
  /** Buy the next Refit level of a vehicle. */
  REFIT_BUY: { channel: CONTROL, direction: C2S, id: "refit_buy", status: ACTIVE, rate: limited(5, 10) },
  /** Buy the next Grade of a machine. */
  GRADE_BUY: { channel: CONTROL, direction: C2S, id: "grade_buy", status: ACTIVE, rate: limited(5, 10) },
  /** Tag (index) or clear (null) the sender's Work Front on a Flare Beacon. */
  WORK_FRONT_TAG: { channel: CONTROL, direction: C2S, id: "work_front_tag", status: ACTIVE, rate: limited(2, 4) },
  /** Set the flock formation. */
  FORMATION_SET: { channel: CONTROL, direction: C2S, id: "formation_set", status: ACTIVE, rate: limited(2, 4) },
  /** Pour the sender's Dust Cell through the Remote Assay uplink. */
  REMOTE_ASSAY_POUR: { channel: CONTROL, direction: C2S, id: "remote_assay_pour", status: ACTIVE, rate: limited(1, 2) },
  /** Spend a pending free issue. */
  FREE_ISSUE_CLAIM: { channel: CONTROL, direction: C2S, id: "free_issue_claim", status: ACTIVE, rate: limited(5, 10) },
  /** Acknowledge the issued Shift Docket. */
  DOCKET_ACCEPT: { channel: CONTROL, direction: C2S, id: "docket_accept", status: ACTIVE, rate: limited(2, 4) },
  /** Build the next Brightside Monument tier. */
  MONUMENT_BUILD: { channel: CONTROL, direction: C2S, id: "monument_build", status: ACTIVE, rate: limited(2, 4) },
  /** Buy a Certification (Commendations; profile written back). */
  CERT_BUY: { channel: CONTROL, direction: C2S, id: "cert_buy", status: ACTIVE, rate: limited(5, 10) },
  /** Equip / unequip a Certification (profile written back). */
  CERT_EQUIP: { channel: CONTROL, direction: C2S, id: "cert_equip", status: ACTIVE, rate: limited(5, 10) },
  /** Buy a Benefits Package (Commendations; profile written back). */
  BENEFIT_BUY: { channel: CONTROL, direction: C2S, id: "benefit_buy", status: ACTIVE, rate: limited(5, 10) },
  /** Skip the rest of the Contract Fulfilled ending for the sender. */
  ENDING_SKIP: { channel: CONTROL, direction: C2S, id: "ending_skip", status: ACTIVE, rate: limited(1, 2) },
  /** Leave the ending card and roam the Showcase Moon. */
  ENDING_CONTINUE: { channel: CONTROL, direction: C2S, id: "ending_continue", status: ACTIVE, rate: limited(1, 2) },
  /** Start a Beacon Run between two Flare Beacons. */
  BEACON_RUN_START: { channel: CONTROL, direction: C2S, id: "beacon_run_start", status: ACTIVE, rate: limited(1, 2) },
  /** Abandon the active Beacon Run. */
  BEACON_RUN_CANCEL: { channel: CONTROL, direction: C2S, id: "beacon_run_cancel", status: ACTIVE, rate: limited(1, 2) },
  // Break Room (M3-W3-T04, additive; meta family). The sim adds its own cooldowns on top.
  /** Start a Puck Toss round at the Break Room. */
  PUCK_TOSS_START: { channel: CONTROL, direction: C2S, id: "puck_toss_start", status: ACTIVE, rate: limited(1, 2) },
  /** Toss the house puck (integer charge / aim). */
  PUCK_TOSS_THROW: { channel: CONTROL, direction: C2S, id: "puck_toss_throw", status: ACTIVE, rate: limited(2, 2) },
  /** Abandon the Puck Toss round. */
  PUCK_TOSS_CANCEL: { channel: CONTROL, direction: C2S, id: "puck_toss_cancel", status: ACTIVE, rate: limited(1, 2) },
  /** Pin a Notice Board message (preset phrase or sanitised free text). */
  NOTICE_POST: { channel: CONTROL, direction: C2S, id: "notice_post", status: ACTIVE, rate: limited(1, 10) },
  /** Take a Notice Board message down (author or Staff+). */
  NOTICE_REMOVE: { channel: CONTROL, direction: C2S, id: "notice_remove", status: ACTIVE, rate: limited(2, 4) },
  // v2 additions (ONLINE_INTENT_ROUTES kinds that had no catalog entry).
  /** Record a Convoy route (progression family). */
  CONVOY_RECORD: { channel: CONTROL, direction: C2S, id: "convoy_record", status: ACTIVE, rate: limited(2, 4) },
  /** Start / stop a recorded Convoy run (progression family). */
  CONVOY_RUN: { channel: CONTROL, direction: C2S, id: "convoy_run", status: ACTIVE, rate: limited(2, 4) },
  /** Start the Contract Renewal hold (meta family; success ends in `renewal_contract`). */
  RENEWAL_START: { channel: CONTROL, direction: C2S, id: "renewal_start", status: ACTIVE, rate: limited(1, 2) },
  /** Cancel the Contract Renewal hold (meta family). */
  RENEWAL_CANCEL: { channel: CONTROL, direction: C2S, id: "renewal_cancel", status: ACTIVE, rate: limited(1, 2) },

  // ---- Server -> client, bytes (netcode.md section 4.2) -------------------------------------------------------

  /** Per-client frame: header, Self, entity and dust sections, events. Rate: SNAPSHOT_HZ. 120-600 B, cap 1,000 B. */
  FRAME: { channel: BYTES, direction: S2C, id: 0x20, status: ACTIVE, rate: SNAPSHOT },
  /** Sliced dust join snapshot (WDS section 5.4). On join, hidden-tab return and resync. */
  DUST_SNAPSHOT: { channel: BYTES, direction: S2C, id: 0x21, status: ACTIVE, rate: EVENT },
  /** One plot's ledger, deflated (WDS section 5.1). On dust-radius entry and on DUST_REQUEST. */
  DUST_LEDGER: { channel: BYTES, direction: S2C, id: 0x22, status: ACTIVE, rate: EVENT },
  /** One plot's stroke log as chains (WDS section 5.1). Within 60 m on entry and on DUST_REQUEST. */
  DUST_LOG: { channel: BYTES, direction: S2C, id: 0x23, status: ACTIVE, rate: EVENT },
  /** Chunk hashes, or per-plot hashes of one chunk (WDS sections 5.1 and 5.5). Rate: 0.2 Hz. */
  DUST_CHECK: { channel: BYTES, direction: S2C, id: 0x24, status: ACTIVE, rate: { kind: "interval", seconds: 5 } },
  /** Deflated structure records of one chunk. On chunk entering structure range. 0.1-4 KB. Post-MVP. */
  STRUCTURES_CHUNK: { channel: BYTES, direction: S2C, id: 0x25, status: RESERVED, rate: EVENT },
  /** Players and robots outside entity interest (Survey Globe markers). Rate: 1 Hz. 10-200 B. Post-MVP. */
  ROSTER_MARKERS: {
    channel: BYTES,
    direction: S2C,
    id: 0x26,
    status: RESERVED,
    rate: { kind: "interval", seconds: 1 },
  },
  /** Reply to PING. 9 B. */
  PONG: { channel: BYTES, direction: S2C, id: 0x27, status: ACTIVE, rate: REPLY },

  // ---- Server -> client, control (netcode.md section 4.3) -----------------------------------------------------

  /**
   * First message the server sends after a successful join: the session parameters. It is NOT the version check
   * (that is the join options + `onAuth`, netcode.md section 13). Added by M0-W0-T01; not in the netcode tables.
   */
  HELLO: { channel: CONTROL, direction: S2C, id: "hello", status: ACTIVE, rate: ONCE },
  /** Reply to `purchase`. */
  PURCHASE_RESULT: { channel: CONTROL, direction: S2C, id: "purchase_result", status: ACTIVE, rate: REPLY },
  /** Reply to `build_place`, `build_shift`, `build_reclaim`, `build_finish` and `build_revert`. Post-MVP. */
  BUILD_RESULT: { channel: CONTROL, direction: S2C, id: "build_result", status: ACTIVE, rate: REPLY },
  /** Reply to `relay_teleport`. Post-MVP. */
  TELEPORT_RESULT: { channel: CONTROL, direction: S2C, id: "teleport_result", status: ACTIVE, rate: REPLY },
  /** Rejected control message or rate limit (`RATE_LIMITED`, `FORBIDDEN`, `INVALID`). */
  ERROR: { channel: CONTROL, direction: S2C, id: "error", status: ACTIVE, rate: EVENT },
  /** SIGTERM drain announcement. */
  SHUTDOWN_NOTICE: { channel: CONTROL, direction: S2C, id: "shutdown_notice", status: ACTIVE, rate: EVENT },
  /** Sent just before close 4102 / 4103. */
  KICK_NOTICE: { channel: CONTROL, direction: S2C, id: "kick_notice", status: ACTIVE, rate: EVENT },
  /** Vote kick opened, updated or resolved. Post-MVP. */
  VOTE_KICK_STATE: { channel: CONTROL, direction: S2C, id: "vote_kick_state", status: ACTIVE, rate: EVENT },
  /** Holder appointed or demoted a member (also mirrored in Schema). Post-MVP. */
  ROLE_CHANGED: { channel: CONTROL, direction: S2C, id: "role_changed", status: ACTIVE, rate: EVENT },
  /** Holder changed the live room's shift type. */
  SHIFT_TYPE_CHANGED: { channel: CONTROL, direction: S2C, id: "shift_type_changed", status: ACTIVE, rate: EVENT },
  // v2 additions (M2-W0-T01; active since PROTOCOL_VERSION 2).
  /** Relayed quick-chat phrase of a player. */
  QUICK_CHAT_LINE: { channel: CONTROL, direction: S2C, id: "quick_chat_line", status: ACTIVE, rate: EVENT },
  /** Relayed ping marker of a player. */
  MARKER_PINGED: { channel: CONTROL, direction: S2C, id: "marker_pinged", status: ACTIVE, rate: EVENT },
  /** Holder changed the Temp permissions (also mirrored in Schema). */
  PERMISSIONS_CHANGED: { channel: CONTROL, direction: S2C, id: "permissions_changed", status: ACTIVE, rate: EVENT },
  /** Reply to robot_command, machine_set, logistics_set and vehicle_cargo. */
  COMMAND_RESULT: { channel: CONTROL, direction: S2C, id: "command_result", status: ACTIVE, rate: REPLY },
  /** Reply to `report_player`. Post-MVP. */
  REPORT_ACK: { channel: CONTROL, direction: S2C, id: "report_ack", status: ACTIVE, rate: REPLY },
  /** Admission control started refusing new joins (netcode.md section 15). */
  CAPACITY_NOTICE: { channel: CONTROL, direction: S2C, id: "capacity_notice", status: ACTIVE, rate: EVENT },
  /**
   * Batched RoomSim events for a remote client (everything in `SimEventMap` except `dust.collected`, which a client
   * derives from Self `cellGrams` and the stroke echoes). Added by M1-W0-T02 [R], not in the netcode tables. Sent on
   * frame ticks, only when non-empty, so it adds no traffic while nothing happens. A Solo host delivers the same
   * events through `RoomHost.onEvent` without this message.
   */
  SIM_EVENTS: { channel: CONTROL, direction: S2C, id: "sim_events", status: ACTIVE, rate: SNAPSHOT },
  /**
   * A routed sim-local intent (vehicle, robot, travel, logistics, production, social, ending / Beacon Run, Locker) was
   * refused by the sim: {kind, requestId, code}. Only refusals are sent (additive, ./online-intents; the Solo host
   * shows the same refusals as `<family>.refused` notice events).
   */
  INTENT_REFUSED: { channel: CONTROL, direction: S2C, id: "intent_refused", status: ACTIVE, rate: EVENT },
  /**
   * Next Requisition tracker of the receiving seat only: {itemId, priceLm, fundedPct, lastPingPct, affordable}, sent when
   * any of them changes (additive, ./online-intents). Pings themselves travel as a `sim_events` batch to that seat only.
   */
  REQUISITION_STATE: { channel: CONTROL, direction: S2C, id: "requisition_state", status: ACTIVE, rate: EVENT },
  /**
   * Brightside Program read-out of the receiving seat only (the Solo `ProgressionReadout` twin: custom progression state,
   * Remote Assay runtime, Core Sample total, own/room vehicles and machines, Tenure / Commendations / Certs / Benefits).
   * Sent on change only, at most 5 Hz, and once after join / reconnect (additive, ./online-intents).
   */
  PROGRESSION_STATE: { channel: CONTROL, direction: S2C, id: "progression_state", status: ACTIVE, rate: EVENT },
  /**
   * Renewal hand-over (additive, ./online-intents; no PROTOCOL_VERSION bump): after `renewal.ready` the server archived this
   * Contract and opened its successor; every seat gets {contractId, name, inviteCode?} once and re-joins the new Contract.
   * Marked ACTIVE (not RESERVED) like its siblings above: the client only subscribes to ACTIVE server messages.
   */
  RENEWAL_CONTRACT: { channel: CONTROL, direction: S2C, id: "renewal_contract", status: ACTIVE, rate: EVENT },
  /**
   * Beacon Run records board of the Contract (additive M3-W1-T05, ./online-intents `BeaconRunBoardPayloadSchema`): ranked
   * rows per course. Sent on join and (coalesced, <= 1 per 5 s) after a finished run. ACTIVE like its siblings above.
   */
  BEACON_RUN_BOARD: { channel: CONTROL, direction: S2C, id: "beacon_run_board", status: ACTIVE, rate: EVENT },
  /**
   * Break Room Puck Toss board of the Contract + the recipient's stored personal best (additive M3-W3, sim/break-room
   * `PuckTossBoardPayloadSchema`). Sent on join and (coalesced, <= 1 per 2 s) after a finished round. ACTIVE like its siblings.
   */
  PUCK_TOSS_BOARD: { channel: CONTROL, direction: S2C, id: "puck_toss_board", status: ACTIVE, rate: EVENT },
  /**
   * Break Room Notice Board (additive M3-W3, sim/break-room `NoticeBoardPayloadSchema`): the pinned notices, oldest first.
   * Sent on join and (coalesced, <= 1 per 2 s) after a post, removal or eviction. ACTIVE like its siblings.
   */
  NOTICE_BOARD: { channel: CONTROL, direction: S2C, id: "notice_board", status: ACTIVE, rate: EVENT },

  // ---- M0 netcode spike, bytes (LoadTestRoom, M0-W2-T03; netcode.md sections 4.1 and 15) ----------------------
  // Only the ids are reserved here. The synthetic layouts are defined and documented by M0-W2-T03; they mimic the
  // sizes of INPUT, FRAME and the dust sections without claiming those production ids.

  /** Synthetic per-tick input. */
  SPIKE_INPUT: { channel: BYTES, direction: C2S, id: 0x70, status: SPIKE, rate: TICK },
  /** Synthetic per-client frame, sent every snapshot. */
  SPIKE_FRAME: { channel: BYTES, direction: S2C, id: 0x71, status: SPIKE, rate: SNAPSHOT },
  /** Synthetic dust delta, sent every 4th tick. */
  SPIKE_DUST: { channel: BYTES, direction: S2C, id: 0x72, status: SPIKE, rate: SNAPSHOT },
} as const satisfies Record<string, MessageDef>;

/** Every catalog key, for example `"PING"` or `"PURCHASE_RESULT"`. */
export type MessageName = keyof typeof MESSAGE_CATALOG;

type NamesOnChannel<C extends Channel> = {
  [K in MessageName]: (typeof MESSAGE_CATALOG)[K]["channel"] extends C ? K : never;
}[MessageName];

/** Catalog keys of the bytes channel. */
export type BytesMessageName = NamesOnChannel<typeof Channel.Bytes>;

/** Catalog keys of the control channel. */
export type ControlMessageName = NamesOnChannel<typeof Channel.Control>;
