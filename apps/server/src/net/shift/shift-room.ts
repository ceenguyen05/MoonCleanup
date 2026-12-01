// ShiftRoom: the authoritative multiplayer room (`shift`, one per Contract, 1-6 players; netcode.md sections 3, 9, 11,
// 12). A thin Colyseus adapter over ShiftCore. Solo Shifts never reach this file (ADR-0031: LocalRoom in the browser).
//
// - Join: seats are reserved only by the REST join route (public matchmake disabled). The reserved options carry the
//   server-verified playerId/role/displayName; `onAuth` redeems the single-use join ticket the REST route granted
//   server-side for this sessionId, bound to that playerId and this roomId. Nothing secret travels in the WebSocket
//   URL (no `_authToken`); the JWT itself is verified at the REST route (security.md section 3). Protocol mismatch closes 4100; a second seat of the same playerId closes the older one with 4106.
// - Channels: INPUT/PING bytes in; FRAME/PONG bytes out (encode per client from one reused writer); Schema ShiftState
//   encode-once, no StateView, patched only on frame ticks; control messages zod-validated at the edge.
// - Limits: per-type token buckets, violations > 50 / 10 s and inbound > 8 KB/s for 5 s close 4104; unknown types are
//   dropped and counted; handshake/silence watch (4107) plus the AFK rule (10 min flag, 30 min close 4107).
// - Seat hold: a non-consented drop keeps the avatar frozen for SEAT_HOLD_S (`allowReconnection`); reconnect gets a
//   keyframe.
// - Own drift-compensated fixed-step loop (max 3 catch-up steps) until the process-wide driver (apps/server/src/sim,
//   W4-T03) exists. Each tick runs inside `batchMessages` so FRAME + patch leave as one socket write per client.

import { Room, ServerError, type Client } from "@colyseus/core";
import {
  AFK_AFTER_S,
  BEACON_COUNT,
  CloseCode,
  ContractRoleSchema,
  ControlIntentSchema,
  DustInterestPayloadSchema,
  IDLE_CLOSE_AFTER_S,
  INBOUND_BYTES_LIMIT,
  JoinOptionsSchema,
  MAX_PLAYERS_PER_ROOM,
  MESSAGE_CATALOG,
  ONLINE_INTENT_KINDS,
  ONLINE_INTENT_ROUTES,
  PING_MAX_PER_SECOND,
  PROTOCOL_VERSION,
  PurchasePayloadSchema,
  RATE_LIMITS,
  SEAT_HOLD_S,
  SelectToolPayloadSchema,
  SetShiftTypePayloadSchema,
  SetTrackedPayloadSchema,
  ShiftTypeSchema,
  VIOLATION_LIMIT,
  VisibilityPayloadSchema,
  type ContractId,
  type ContractRole,
  type HelloPayload,
  type IntentRefusedPayload,
  type IntentResult,
  type KickNoticePayload,
  type Permissions,
  type PlayerId,
  type VehicleInfo,
  type ProtocolMismatchInfo,
  type PurchaseResultPayload,
  type RenewalContractPayload,
  type WireSimEvent,
} from "@moon-cleanup/shared";
import { FRAME_TYPE_ID, sanitizeNoticeText } from "@moon-cleanup/shared";
import type { PuckTossMedal } from "@moon-cleanup/shared";
import { PONG_BODY_BYTES, readPingBody, writePongBody } from "@moon-cleanup/protocol";
import type { GameData } from "@moon-cleanup/game-data";
import { SIM_CHECKPOINT_META_VERSION, type SimWorld } from "@moon-cleanup/sim";
import type { WorldDustLedger } from "@moon-cleanup/world";
import { z } from "zod";
import { IdleWatch, type IdleLimits } from "../idle-watch";
import type { SpikeRoomStats, SpikeStatsSink } from "../spike";
import { socketBufferedBytes } from "../socket-buffer";
import type { JoinTickets } from "./join-ticket";
import { InputVerdict, ShiftCore, type ShiftSink } from "./shift-core";
import { createShiftLedger } from "./shift-ledger";
import { intentWritesProfile } from "./shift-intents";
import { ShiftBanBook, ShiftSocial, type SocialPeer, type SocialVerdict } from "./shift-social";
import { ShiftDustPersistence, type ShiftDustPersistenceLogger, type ShiftDustStore } from "./shift-persistence";
import {
  ArraySchema,
  BeaconState,
  PermissionsState,
  PlayerInfoState,
  VehicleInfoState,
  ShiftStateSchemaClass,
  nearParcelsMask,
} from "./shift-state";
import { ShiftProfileSync, type ProfileMetaLoader, type ProfileMetaPersister } from "./shift-profile";
import { ShiftBeaconBoard, type BeaconBoardLoader } from "./shift-beacon-board";
import { ShiftBreakRoomBoards } from "./shift-break-room-boards";
import { isNoticeTextBlocked } from "./shift-notice-filter";
import { ShiftReadoutSync } from "./shift-readouts";
import { ShiftProgressionSync } from "./shift-progression";
import { ShiftRequisitionSync, eventActorSlot, requisitionPingSeat } from "./shift-requisition";
import { ShiftStructureSync } from "./shift-structures";
import { TokenBucket } from "./token-bucket";

export const SHIFT_ROOM_NAME = "shift";
/** Max catch-up steps per wake (netcode.md section 3). */
export const SHIFT_MAX_CATCHUP_STEPS = 3;
/** `intent_refused` code (kind `set_shift_type`): Return to solo could not store the final checkpoint. */
export const RETURN_TO_SOLO_SAVE_FAILED = "save_failed";
const TIMING_RING = 4096;
const DAY_MS = 86_400_000;

/** Options the REST join route reserves with (server-trusted: public matchmake is disabled). */
export const ShiftReservedOptionsSchema = JoinOptionsSchema.extend({
  contractId: z.string().min(1).max(64),
  shiftType: ShiftTypeSchema,
  playerId: z.string().min(1).max(64),
  displayName: z.string().min(1).max(20),
  role: ContractRoleSchema,
});
export type ShiftReservedOptions = z.infer<typeof ShiftReservedOptionsSchema>;

/** Dependencies bound into the registered class by `createShiftRoomClass`. */
export interface ShiftRoomDeps {
  readonly data: GameData;
  readonly world: SimWorld;
  readonly simTickHz: number;
  readonly snapshotHz: number;
  readonly serverBuild: string;
  readonly tickets: JoinTickets;
  readonly stats?: SpikeStatsSink;
  readonly idle?: Partial<IdleLimits>;
  /** Seat hold seconds (default SEAT_HOLD_S); tests shorten it. */
  readonly seatHoldS?: number;
  /** Dust persistence (restore on create, save every 30 s when dirty and on dispose). Absent: dust is not kept. */
  readonly dustStore?: ShiftDustStore;
  /** `bakeCheck` byte of the stored chunks (first byte of the world bakeHash; 0 until the server world is baked). */
  readonly bakeCheck?: number;
  readonly logger?: ShiftDustPersistenceLogger;
  /** Bans / kick blocks across rooms of this process (default: one book per registered room class). */
  readonly bans?: ShiftBanBook;
  /**
   * Storage half of `appoint_role`: writes a staff / supervisor change to the member row (`setMemberRole`) so it survives
   * the room. Only called for members (Temps have no row). Fire-and-forget: a failure is logged, the in-room role stands.
   */
  readonly persistRole?: ShiftRolePersister;
  /** Reads a member's stored `ProfileMeta` (seeds the sim's Locker / Commendations / ending view on join). Absent: defaults. */
  readonly loadProfileMeta?: ProfileMetaLoader;
  /** Writes a member's `ProfileMeta` keys back (Locker buy / equip, ending, Fulfilment, leave). Absent: not kept. */
  readonly persistProfileMeta?: ProfileMetaPersister;
  /** Reads the Contract members (names + stored ProfileMeta) for the `beacon_run_board` message. Absent: no board is sent. */
  readonly loadBeaconRunBoard?: BeaconBoardLoader;
  /**
   * Renewal, successor half: on `renewal.ready` (after the archive) opens the next Contract and moves the members.
   * Absent (tests, memory without repo): no hand-over message is sent.
   */
  readonly renewContract?: ShiftContractRenewer;
}

/** The successor Contract of a Renewal, as the room needs it to tell its seats. */
export interface ShiftRenewalOutcome {
  readonly contractId: string;
  readonly name: string;
  /** Invite code of a Private successor (sent to its Holder only); null for Solo. */
  readonly inviteCode: string | null;
  /** Player id of the successor's Holder (the old Holder: the host stays host). */
  readonly holderPlayerId: string;
}

/** Archives `oldContractId` as fulfilled and creates its successor with the same members. `null`: nothing was created. */
export type ShiftContractRenewer = (oldContractId: string) => Promise<ShiftRenewalOutcome | null>;

/** Persists an appointed role of a Contract member (staff <-> supervisor). */
export type ShiftRolePersister = (contractId: string, playerId: string, role: "staff" | "supervisor") => Promise<void>;

interface PerClient {
  readonly seat: number;
  readonly playerId: string;
  /** Mutable: `appoint_role` changes it (mirrored in the Schema and the sim). */
  role: ContractRole;
  readonly joinedMs: number;
  readonly ping: TokenBucket;
  readonly control: TokenBucket;
  readonly purchase: TokenBucket;
  readonly visibility: TokenBucket;
  readonly dustRequest: TokenBucket;
  violationWindowStart: number;
  violations: number;
  inboundWindowStart: number;
  inboundBytes: number;
  inboundOverSeconds: number;
}

export class ShiftRoom extends Room<{ state: ShiftStateSchemaClass }> {
  protected deps!: ShiftRoomDeps;
  core!: ShiftCore;
  /** Dropped messages (unknown, malformed, rate-limited); tests and ops. */
  dropped = 0;
  idleWatch = new IdleWatch();
  private readonly structureSync = new ShiftStructureSync();
  private readonly readoutSync = new ShiftReadoutSync();
  private readonly requisitionSync = new ShiftRequisitionSync();
  private readonly progressionSync = new ShiftProgressionSync();
  private stats: SpikeRoomStats | undefined;
  private hello!: HelloPayload;
  private archivedHelloPending = false;
  private renewalHandedOver = false;
  private readonly perClient = new Map<string, PerClient>();
  private readonly clientsBySeat: (Client | undefined)[] = [];
  private readonly sessionBySeat: (string | undefined)[] = [];
  private readonly pongBody = new Uint8Array(PONG_BODY_BYTES);
  private readonly pong = { clientTimeMs: 0, serverTick: 0 };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dtMs = 50;
  private nextDueMs = 0;
  private disposed = false;
  /** Return to solo in progress: loop stopped, final checkpoint being written (endForSolo). */
  private endingForSolo = false;
  /** The Contract lease was lost: the room is closing with 4108 and must not be resumed. */
  private leaseLost = false;
  /** Bans and kick blocks (process memory; the api layer owns lasting bans). Replaced by the bound class. */
  protected bans: ShiftBanBook = new ShiftBanBook();
  /** Social layer (chat, pings, permissions, roles, kick / ban, vote-kick, reports). */
  social!: ShiftSocial;
  /** Member `ProfileMeta` seed / write-back (./shift-profile). */
  private profile!: ShiftProfileSync;
  /** Beacon Run records board (./shift-beacon-board): `beacon_run_board` on join and after a finished run. */
  private beaconBoard!: ShiftBeaconBoard;
  /** Break Room boards (./shift-break-room-boards): `puck_toss_board` / `notice_board` on join and on change. */
  private breakBoards!: ShiftBreakRoomBoards;
  private lateReported = 0;
  /** Tick durations (ms) ring for p95 reporting. */
  readonly tickMs = new Float64Array(TIMING_RING);
  tickCount = 0;
  overruns = 0;
  /** Dust persistence of this room (when the deps carry a store). */
  persistence: ShiftDustPersistence | undefined;
  private readonly sink: ShiftSink = {
    frame: (seat, body) => this.clientsBySeat[seat]?.sendBytes(FRAME_TYPE_ID, body),
    events: (events) => this.sendEvents(events),
    bytes: (seat, typeId, body) => this.clientsBySeat[seat]?.sendBytes(typeId, body),
    buffered: (seat) => socketBufferedBytes(this.clientsBySeat[seat]),
  };
  private readonly runStep = (): void => this.stepOnce();
  private readonly onTimer = (): void => this.wake();

  override async onCreate(rawOptions: unknown): Promise<void> {
    const options = ShiftReservedOptionsSchema.pick({ contractId: true, shiftType: true }).parse(rawOptions);
    const deps = this.deps;
    // The ledger is restored BEFORE the sim exists: the sim then starts from the stored Shine (no milestone or Stamp
    // replays) and the restore never races a tick.
    const ledger: WorldDustLedger = createShiftLedger(deps.data, deps.world, deps.simTickHz);
    if (deps.dustStore !== undefined) {
      this.persistence = new ShiftDustPersistence(
        deps.dustStore,
        ledger,
        options.contractId,
        deps.bakeCheck ?? 0,
        Date.now(),
        deps.logger,
      );
      try {
        await this.persistence.restore();
      } catch (error) {
        // A durable store refused (database down, save does not decode, lease lost): the room never starts, nothing is
        // written, the lease goes back. The join answers 503 RETRY_LATER.
        await this.persistence.abort();
        this.persistence = undefined;
        this.disposed = true;
        throw error;
      }
      // netcode.md 9.3: a Contract lease found gone stops the checkpoints and closes the room with 4108.
      this.persistence.watchLease(() => {
        this.leaseLost = true;
        void this.disconnect(CloseCode.CONTRACT_UNAVAILABLE);
      });
    }
    // One spare Colyseus seat: a player re-joining from a second tab must reach THIS room (one room per Contract) so
    // onJoin can close the older connection with 4106. The core still seats at most MAX_PLAYERS_PER_ROOM; a 7th
    // distinct player is closed with 4105 ROOM_FULL.
    this.maxClients = MAX_PLAYERS_PER_ROOM + 1;
    this.maxMessagesPerSecond = deps.simTickHz * 4;
    this.autoBatchMessages = true;
    this.patchRate = null;
    this.idleWatch = new IdleWatch(deps.idle);
    const restored = this.persistence?.restoredState;
    this.core = new ShiftCore(
      {
        data: deps.data,
        world: deps.world,
        contractId: options.contractId as ContractId,
        shiftType: options.shiftType,
        simTickHz: deps.simTickHz,
        snapshotHz: deps.snapshotHz,
        ledger,
        // The wallet and collected Near Parcels stored in the room header (interim room-v3), always together: a wallet
        // without the mask would re-pay the parcels on every restart (review B1). Absent = the sim's default start.
        ...(restored == null
          ? {}
          : { walletLm: restored.walletLm, nearParcelsCollected: restored.nearParcelsMask ?? 0 }),
      },
      Date.now(),
    ); // one wall clock (Date.now) for every seat bucket: receiveInput below also passes Date.now()
    // Review N1: what was bought (Standard Issue tools, suit gear, board levels, Roosts) comes back from the sim META
    // section. A section this build refuses (balance edit, other tool table) leaves the sim as built above (wallet and
    // parcels from the header), logged: nothing bought is re-paid, at worst it is lost.
    if (restored?.simMeta !== undefined) {
      const r = this.core.restoreSharedMeta(restored.simMeta);
      if (!r.ok) {
        deps.logger?.warn({ code: r.code, detail: r.detail }, "shift room sim META refused; gear not restored");
        // Review N6: a META version bump refuses EVERY stored section, so all purchased gear of this Contract is gone
        // (the header wallet stays). No migration exists; a bump needs a reader for the old layout first.
        if (r.code === "unsupported_version") {
          deps.logger?.warn(
            { storedMetaVersion: restored.simMeta.version, buildMetaVersion: SIM_CHECKPOINT_META_VERSION },
            "shift room sim META version changed: purchased gear of this Contract was lost (no META migration, review N6)",
          );
        }
      }
    }
    // Social (Incident Reports, Cleanup Orders) and meta-ending (Showcase, Beacon Run bests) state: the room header's
    // extras section. Absent in a header written before it (the sim keeps its zero state, nothing to log).
    if (restored?.simExtras !== undefined) {
      const r = this.core.restoreSharedExtras(restored.simExtras);
      if (!r.ok) {
        deps.logger?.warn({ code: r.code }, "shift room extras section refused; social / ending state not restored");
      } else if (!r.social || !r.ending) {
        deps.logger?.warn(
          { social: r.social, ending: r.ending },
          "shift room extras section half refused; that half starts from its zero state",
        );
      }
    }
    // Daily Service Call cap: today's UTC day, set after the META / extras restore (a stored older day resets the count)
    // and BEFORE the persistence baseline below, so the day rollover itself never makes a pristine room write a header.
    this.core.sim.setUtcDay(Math.floor(Date.now() / DAY_MS));
    this.persistence?.setStateProvider(
      () => ({ walletLm: this.core.sim.wallet, nearParcelsMask: nearParcelsMask(this.core.sim) }),
      () => this.core.captureSharedMeta(),
      () => this.core.captureSharedExtras(),
    );
    this.stats = deps.stats?.addRoom(this.roomId);
    this.hello = {
      serverProtocol: PROTOCOL_VERSION,
      serverBuild: deps.serverBuild,
      simTickHz: deps.simTickHz,
      snapshotHz: deps.snapshotHz,
    };
    this.archivedHelloPending = this.persistence?.archivedOnRestore === true;
    this.state = this.buildState(options.contractId, options.shiftType);
    this.social = this.createSocial(options.contractId);
    this.profile = new ShiftProfileSync(
      this.core.sim,
      options.contractId,
      deps.loadProfileMeta,
      deps.persistProfileMeta,
      deps.logger,
    );
    this.beaconBoard = new ShiftBeaconBoard(
      options.contractId,
      deps.loadBeaconRunBoard,
      (playerId) => {
        for (const entry of this.perClient.values()) {
          if (entry.playerId === playerId) return this.core.sim.memberBeaconRunRecords(entry.seat).records;
        }
        return undefined;
      },
      (seats, rows) => {
        const payload = { rows };
        if (seats === null) {
          for (const entry of this.perClient.values()) {
            this.clientsBySeat[entry.seat]?.send(MESSAGE_CATALOG.BEACON_RUN_BOARD.id, payload);
          }
        } else {
          for (const seat of seats) this.clientsBySeat[seat]?.send(MESSAGE_CATALOG.BEACON_RUN_BOARD.id, payload);
        }
      },
      () => {
        for (const entry of this.perClient.values()) return entry.playerId;
        return undefined;
      },
      deps.logger,
    );
    this.breakBoards = new ShiftBreakRoomBoards(
      () => this.core.sim.puckTossBoard(),
      () => this.core.sim.noticeBoard(),
      (seats, rows) => {
        const send = (seat: number): void => {
          this.clientsBySeat[seat]?.send(MESSAGE_CATALOG.PUCK_TOSS_BOARD.id, {
            rows,
            own: this.profile.puckTossBest(seat),
          });
        };
        if (seats === null) for (const entry of this.perClient.values()) send(entry.seat);
        else for (const seat of seats) send(seat);
      },
      (seats, notices) => {
        const payload = {
          notices: notices.map((n) => ({ ...n, authorName: n.authorName.slice(0, 32) })),
        };
        if (seats === null) {
          for (const entry of this.perClient.values())
            this.clientsBySeat[entry.seat]?.send(MESSAGE_CATALOG.NOTICE_BOARD.id, payload);
        } else {
          for (const seat of seats) this.clientsBySeat[seat]?.send(MESSAGE_CATALOG.NOTICE_BOARD.id, payload);
        }
      },
    );
    this.profile.onPuckBestLoaded = (seat) => this.breakBoards.puckSeatChanged(seat);
    // The Schema mirror starts from the sim's Temp permissions (a restored META `sp` key, or the sim default).
    const simPerms = this.core.sim.socialRoster().permissions;
    this.state.permissions.tempCanBuild = simPerms.tempCanBuild;
    this.state.permissions.tempCanSpendShared = simPerms.tempCanSpendShared;
    this.state.permissions.tempCanDriveShared = simPerms.tempCanDriveShared;

    this.onMessageBytes(MESSAGE_CATALOG.INPUT.id, (c: Client, b: Uint8Array) => this.handleInput(c, b));
    this.onMessageBytes(MESSAGE_CATALOG.PING.id, (c: Client, b: Uint8Array) => this.handlePing(c, b));
    this.onMessageBytes(MESSAGE_CATALOG.DUST_REQUEST.id, (c: Client, b: Uint8Array) => this.handleDustRequest(c, b));
    this.onMessage(MESSAGE_CATALOG.READY.id, (c: Client) => this.control(c, () => true));
    this.onMessage(MESSAGE_CATALOG.VISIBILITY.id, (c: Client, m: unknown) => this.handleVisibility(c, m));
    this.onMessage(MESSAGE_CATALOG.DUST_INTEREST.id, (c: Client, m: unknown) =>
      this.control(c, (e) => {
        const p = DustInterestPayloadSchema.safeParse(m);
        if (!p.success) return false;
        this.core.setDustRadius(e.seat, p.data.residencyRadiusM);
        return true;
      }),
    );
    this.onMessage(MESSAGE_CATALOG.SELECT_TOOL.id, (c: Client, m: unknown) =>
      this.control(c, (e) => {
        const p = SelectToolPayloadSchema.safeParse(m);
        if (!p.success) return false;
        this.core.queueIntent(e.seat, { kind: "select_tool", slot: p.data.slot });
        return true;
      }),
    );
    this.onMessage(MESSAGE_CATALOG.PURCHASE.id, (c: Client, m: unknown) => this.handlePurchase(c, m));
    // Assembly Gun intents (control bucket, zod at the edge, sim rules decide; refusals return as `build.rejected` events).
    for (const entry of [
      MESSAGE_CATALOG.BUILD_PLACE,
      MESSAGE_CATALOG.BUILD_SHIFT,
      MESSAGE_CATALOG.BUILD_RECLAIM,
      MESSAGE_CATALOG.BUILD_FINISH,
      MESSAGE_CATALOG.BUILD_REVERT,
    ]) {
      const kind = entry.id;
      this.onMessage(kind, (c: Client, m: unknown) =>
        this.control(c, (e) => {
          if (typeof m !== "object" || m === null) return false;
          const base: Record<string, unknown> = { ...(m as Record<string, unknown>), kind };
          // Incident Report from a client always targets the sender's own pieces (a client never names another seat).
          if (kind === "build_revert") base["authorSlot"] = e.seat;
          const intent = ControlIntentSchema.safeParse(base);
          if (!intent.success) return false;
          this.core.queueIntent(e.seat, intent.data);
          return true;
        }),
      );
    }
    this.registerSimIntentHandlers();
    this.onMessage(MESSAGE_CATALOG.SET_SHIFT_TYPE.id, (c: Client, m: unknown) =>
      this.control(c, (e) => {
        const p = SetShiftTypePayloadSchema.safeParse(m);
        if (!p.success) return false;
        if (e.role !== "holder") {
          c.send(MESSAGE_CATALOG.ERROR.id, { code: "FORBIDDEN", ref: MESSAGE_CATALOG.SET_SHIFT_TYPE.id });
          return true;
        }
        if (p.data.shiftType === "solo") {
          // Return to solo (netcode.md 19.3): members are told, then final checkpoint, lease release and close.
          void this.endForSolo();
          return true;
        }
        if (this.state.shiftType !== p.data.shiftType) {
          this.state.shiftType = p.data.shiftType;
          this.broadcast(MESSAGE_CATALOG.SHIFT_TYPE_CHANGED.id, { shiftType: p.data.shiftType });
        }
        return true;
      }),
    );
    this.registerSocialHandlers();
    // Unknown control or bytes types: drop and count (netcode.md section 2).
    this.onMessage("*", (c: Client) => this.violation(c));

    this.dtMs = 1000 / deps.simTickHz;
    this.nextDueMs = performance.now() + this.dtMs;
    this.timer = setTimeout(this.onTimer, this.dtMs);
  }

  // The AuthContext (its `token` is the `_authToken` URL query) is deliberately not read and never logged: the ticket
  // is redeemed from the server-side grant of this reserved sessionId (./join-ticket, security.md section 3).
  override onAuth(client: Client, options: unknown): unknown {
    const parsed = ShiftReservedOptionsSchema.safeParse(options);
    if (!parsed.success) throw new ServerError(CloseCode.AUTH_INVALID, "invalid reservation");
    const ok = this.deps.tickets.redeemSession({
      playerId: parsed.data.playerId,
      roomId: this.roomId,
      sessionId: client.sessionId,
    });
    if (!ok) throw new ServerError(CloseCode.AUTH_INVALID, "invalid join ticket");
    const block = this.social.blockOf(parsed.data.playerId, Date.now());
    if (block !== null) {
      throw new ServerError(
        block.code,
        block.code === CloseCode.BANNED ? "banned from this shift" : "kicked from this shift",
      );
    }
    return { playerId: parsed.data.playerId };
  }

  override onJoin(client: Client, options: unknown): void {
    const parsed = ShiftReservedOptionsSchema.safeParse(options);
    if (!parsed.success || parsed.data.protocolVersion !== PROTOCOL_VERSION) {
      const info: ProtocolMismatchInfo = { serverProtocol: PROTOCOL_VERSION, serverBuild: this.deps.serverBuild };
      client.leave(CloseCode.PROTOCOL_MISMATCH, JSON.stringify(info));
      return;
    }
    const o = parsed.data;
    // Duplicate session: the newer connection wins, the older one closes with 4106 (netcode.md section 9.2).
    const older = this.findByPlayer(o.playerId);
    if (older !== undefined) {
      const entry = this.perClient.get(older.sessionId);
      older.leave(CloseCode.DUPLICATE_SESSION);
      if (entry !== undefined) this.releaseSeat(older.sessionId, entry);
    } else {
      this.releaseHeldSeatOf(o.playerId);
    }
    const seat = this.core.addSeat(
      { playerId: o.playerId as PlayerId, displayName: o.displayName, role: o.role },
      Date.now(),
    );
    if (seat < 0) {
      client.leave(CloseCode.ROOM_FULL);
      return;
    }
    const now = Date.now();
    this.perClient.set(client.sessionId, {
      seat,
      playerId: o.playerId,
      role: o.role,
      joinedMs: now,
      ping: new TokenBucket(PING_MAX_PER_SECOND, PING_MAX_PER_SECOND, now),
      control: TokenBucket.of(RATE_LIMITS.control, now),
      purchase: TokenBucket.of(RATE_LIMITS.purchase, now),
      visibility: TokenBucket.of(RATE_LIMITS.visibility, now),
      dustRequest: TokenBucket.of(RATE_LIMITS.dustRequest, now),
      violationWindowStart: now,
      violations: 0,
      inboundWindowStart: now,
      inboundBytes: 0,
      inboundOverSeconds: 0,
    });
    this.clientsBySeat[seat] = client;
    this.sessionBySeat[seat] = client.sessionId;
    this.requisitionSync.reset(seat);
    this.progressionSync.reset(seat);
    this.profile.seed(seat, o.playerId);
    this.beaconBoard.requestSeat(seat);
    this.breakBoards.requestSeat(seat);
    const info = new PlayerInfoState();
    info.playerId = o.playerId;
    info.displayName = o.displayName;
    info.slot = seat;
    info.role = o.role;
    info.tenureLevel = 0;
    info.connected = true;
    info.afk = false;
    info.hidden = false;
    this.state.players.set(client.sessionId, info);
    this.syncPlayer(seat, info);
    this.idleWatch.add(client, now);
    this.stats?.setClients(this.core.activeSeats);
    if (this.archivedHelloPending) {
      // One-shot (only the first joiner is told): the saved world was archived and this room started fresh.
      this.archivedHelloPending = false;
      client.send(MESSAGE_CATALOG.HELLO.id, { ...this.hello, saveArchived: true });
    } else {
      client.send(MESSAGE_CATALOG.HELLO.id, this.hello);
    }
  }

  override onUnhandledMessage(client: Client): void {
    this.violation(client);
  }

  override onDrop(client: Client): void {
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) return;
    this.core.holdSeat(entry.seat);
    this.clientsBySeat[entry.seat] = undefined;
    this.idleWatch.remove(client.sessionId);
    const info = this.state.players.get(client.sessionId);
    if (info !== undefined) info.connected = false;
    this.allowReconnection(client, this.deps.seatHoldS ?? SEAT_HOLD_S).catch(() => undefined);
  }

  override onReconnect(client: Client): void {
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) {
      // The seat was released while held (kick/ban by the Holder): refuse the late reconnect.
      client.leave(CloseCode.KICKED);
      return;
    }
    this.core.resumeSeat(entry.seat, Date.now());
    this.clientsBySeat[entry.seat] = client;
    this.requisitionSync.reset(entry.seat);
    this.progressionSync.reset(entry.seat);
    this.idleWatch.add(client, Date.now());
    const info = this.state.players.get(client.sessionId);
    if (info !== undefined) info.connected = true;
    client.send(MESSAGE_CATALOG.HELLO.id, this.hello);
  }

  override onLeave(client: Client): void {
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) return;
    this.releaseSeat(client.sessionId, entry);
  }

  override async onDispose(): Promise<void> {
    this.disposed = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.deps.stats?.removeRoom(this.roomId);
    // Room empty or shutdown: write the dirty dust chunks (WDS section 6).
    // The lease is released after the final checkpoint (data-model 3.5 "Dispose").
    if (this.persistence !== undefined && this.core !== undefined) {
      await this.persistence.close(Date.now(), this.core.sim.tick);
    } else if (this.persistence !== undefined) {
      await this.persistence.abort();
    }
  }

  /**
   * Return to solo (M1-W8-T07): the room stops its loop (no tick after the final checkpoint), writes the final checkpoint,
   * then announces `shift_type_changed {solo}`, releases the Contract lease (the Holder's solo uploads are accepted again)
   * and closes every client with 4108. The Holder's client then downloads that save and resumes its worker. Cold path.
   *
   * A final checkpoint that could not be stored (storage full, database unreachable) ends nothing: no announcement, the
   * lease and every client stay, the loop and its checkpoints go on, and the Holder is told (`intent_refused`). The room
   * is locked only after the save, so a join in between reaches this room, never a second one of the same Contract.
   */
  private async endForSolo(): Promise<void> {
    if (this.endingForSolo || this.disposed || this.leaseLost) return;
    this.endingForSolo = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const persistence = this.persistence;
    if (persistence !== undefined) {
      const stored = await persistence.saveFinal(Date.now(), this.core.sim.tick);
      // Emptied, shut down or lease lost while writing: the dispose path writes what is left and releases.
      if (this.disposed || this.leaseLost) return;
      if (!stored) {
        this.resumeAfterFailedReturn();
        return;
      }
      this.persistence = undefined; // onDispose must not write again after the lease is gone
    }
    void this.lock();
    this.state.shiftType = "solo";
    this.broadcast(MESSAGE_CATALOG.SHIFT_TYPE_CHANGED.id, { shiftType: "solo" });
    await persistence?.abort(); // everything is stored: release only
    void this.disconnect(CloseCode.CONTRACT_UNAVAILABLE);
  }

  /** Return to solo could not store the final checkpoint: the shift goes on and the Holder may try again. */
  private resumeAfterFailedReturn(): void {
    this.deps.logger?.warn({}, "return to solo: final checkpoint failed; the room stays open");
    this.endingForSolo = false;
    this.nextDueMs = performance.now() + this.dtMs;
    this.timer = setTimeout(this.onTimer, this.dtMs);
    const refused: IntentRefusedPayload = {
      kind: MESSAGE_CATALOG.SET_SHIFT_TYPE.id,
      requestId: "",
      code: RETURN_TO_SOLO_SAVE_FAILED,
    };
    for (const entry of this.perClient.values()) {
      if (entry.role === "holder") this.clientsBySeat[entry.seat]?.send(MESSAGE_CATALOG.INTENT_REFUSED.id, refused);
    }
  }

  /** Runs one step now (tests). */
  stepNow(): void {
    this.batchMessages(this.runStep);
  }

  /** p50/p95/max tick duration over the recorded ring (tests, report). */
  tickStats(): { readonly n: number; readonly p50: number; readonly p95: number; readonly max: number } {
    return percentiles(this.tickMs, Math.min(this.tickCount, TIMING_RING));
  }

  seatOf(sessionId: string): number {
    return this.perClient.get(sessionId)?.seat ?? -1;
  }

  // ---- loop ---------------------------------------------------------------------------------------------------------

  private wake(): void {
    if (this.disposed || this.endingForSolo) return;
    const now = performance.now();
    let steps = 0;
    while (now >= this.nextDueMs && steps < SHIFT_MAX_CATCHUP_STEPS) {
      this.batchMessages(this.runStep);
      this.nextDueMs += this.dtMs;
      steps++;
    }
    if (now >= this.nextDueMs) {
      this.overruns++;
      this.nextDueMs = now + this.dtMs;
    }
    this.timer = setTimeout(this.onTimer, Math.max(0, this.nextDueMs - performance.now()));
  }

  private stepOnce(): void {
    const start = performance.now();
    const core = this.core;
    core.step(this.sink);
    const late = core.counters.inputsLate;
    if (late !== this.lateReported) {
      this.stats?.recordLateInputs?.(late - this.lateReported);
      this.lateReported = late;
    }
    if (core.lastWasFrameTick) {
      const wallet = core.sim.wallet;
      if (this.state.walletLumens !== wallet) this.state.walletLumens = wallet;
      const shine = core.sim.shinePolished;
      if (this.state.shinePolished !== shine) this.state.shinePolished = shine;
      const parcels = nearParcelsMask(core.sim);
      if (this.state.nearParcelsCollected !== parcels) this.state.nearParcelsCollected = parcels;
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
        const sid = this.sessionBySeat[s];
        if (sid === undefined) continue;
        const info = this.state.players.get(sid);
        if (info !== undefined) this.syncPlayer(s, info);
      }
      this.syncVehicles(core);
      this.structureSync.sync(core.sim, this.state);
      this.readoutSync.sync(core.sim, this.state);
      const nowMs = Date.now();
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
        const c = this.clientsBySeat[s];
        if (c === undefined) continue;
        const req = this.requisitionSync.sync(core.sim, s);
        if (req !== null) c.send(MESSAGE_CATALOG.REQUISITION_STATE.id, req);
        const prog = this.progressionSync.sync(core.sim, s, nowMs);
        if (prog !== null) c.send(MESSAGE_CATALOG.PROGRESSION_STATE.id, prog);
      }
      this.broadcastPatch();
    }
    const tick = core.sim.tick;
    if (tick % this.deps.simTickHz === 0) {
      this.profile.flushDue(Date.now());
      this.beaconBoard.flushDue(Date.now());
      this.breakBoards.flushDue(Date.now());
      this.sweepIdle(tick);
      this.persistence?.maybeSave(Date.now(), tick);
    }
    const ms = performance.now() - start;
    this.tickMs[this.tickCount % TIMING_RING] = ms;
    this.tickCount++;
    this.stats?.recordTick(ms);
  }

  /** Once a second: handshake/silence watch and the AFK rule. */
  private sweepIdle(tick: number): void {
    this.idleWatch.sweep(Date.now());
    const hz = this.deps.simTickHz;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const sid = this.sessionBySeat[s];
      if (sid === undefined || this.core.isHeld(s)) continue;
      const idle = this.core.idleTicks(s);
      const info = this.state.players.get(sid);
      const afk = idle >= AFK_AFTER_S * hz;
      if (info !== undefined && info.afk !== afk) info.afk = afk;
      if (idle >= IDLE_CLOSE_AFTER_S * hz) this.clientsBySeat[s]?.leave(CloseCode.IDLE_TIMEOUT);
    }
    this.core.sim.setUtcDay(Math.floor(Date.now() / DAY_MS));
    this.social.step(Date.now());
    void tick;
  }

  // ---- handlers -----------------------------------------------------------------------------------------------------

  private handleInput(client: Client, body: Uint8Array): void {
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) return;
    if (!this.inbound(client, body.byteLength + 3)) return;
    const verdict = this.core.receiveInput(entry.seat, body, Date.now());
    if (verdict === InputVerdict.Ok) {
      this.idleWatch.touch(client.sessionId, Date.now());
    } else if (verdict === InputVerdict.Malformed || verdict === InputVerdict.RateLimited) {
      this.violation(client);
    }
  }

  /** DUST_REQUEST (<= 1 per 2 s): answered after the next frame tick. Over the rate or malformed is a violation. */
  private handleDustRequest(client: Client, body: Uint8Array): void {
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) return;
    if (!this.inbound(client, body.byteLength + 3)) return;
    if (!entry.dustRequest.take(Date.now()) || !this.core.receiveDustRequest(entry.seat, body)) {
      this.violation(client);
      return;
    }
    this.idleWatch.touch(client.sessionId, Date.now());
  }

  private handlePing(client: Client, body: Uint8Array): void {
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) return;
    if (!this.inbound(client, body.byteLength + 3)) return;
    const now = Date.now();
    if (!entry.ping.take(now)) {
      this.violation(client);
      return;
    }
    const clientTimeMs = readPingBody(body);
    if (clientTimeMs < 0) {
      this.violation(client);
      return;
    }
    this.idleWatch.touch(client.sessionId, now);
    this.pong.clientTimeMs = clientTimeMs;
    this.pong.serverTick = this.core.sim.tick;
    writePongBody(this.pong, this.pongBody);
    client.sendBytes(MESSAGE_CATALOG.PONG.id, this.pongBody);
  }

  private handleVisibility(client: Client, message: unknown): void {
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) return;
    if (!entry.visibility.take(Date.now())) {
      this.dropped++;
      return;
    }
    this.control(client, (e) => {
      const p = VisibilityPayloadSchema.safeParse(message);
      if (!p.success) return false;
      this.core.setHidden(e.seat, p.data.hidden);
      const info = this.state.players.get(client.sessionId);
      if (info !== undefined) info.hidden = p.data.hidden;
      return true;
    });
  }

  private handlePurchase(client: Client, message: unknown): void {
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) return;
    const parsed = PurchasePayloadSchema.safeParse(message);
    if (!entry.purchase.take(Date.now())) {
      if (parsed.success) {
        // PurchaseResultPayload: `code` is a PURCHASE_REJECT_REASONS value (lower case), not the wire `error` code.
        const refused: PurchaseResultPayload = { requestId: parsed.data.requestId, ok: false, code: "rate_limited" };
        client.send(MESSAGE_CATALOG.PURCHASE_RESULT.id, refused);
      }
      this.dropped++;
      return;
    }
    this.control(client, (e) => {
      if (!parsed.success) return false;
      const intent = ControlIntentSchema.safeParse({ kind: "purchase", ...parsed.data });
      if (!intent.success) return false;
      this.core.queueIntent(e.seat, intent.data, (r: IntentResult) => {
        if (r !== null) this.clientsBySeat[e.seat]?.send(MESSAGE_CATALOG.PURCHASE_RESULT.id, r);
      });
      return true;
    });
  }

  /** Shared control-message gate: control bucket, zod handler (false = invalid -> `error` + violation), idle touch. */
  private control(client: Client, handle: (entry: PerClient) => boolean): void {
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) return;
    const now = Date.now();
    if (!entry.control.take(now)) {
      this.dropped++;
      client.send(MESSAGE_CATALOG.ERROR.id, { code: "RATE_LIMITED" });
      return;
    }
    let ok = false;
    try {
      ok = handle(entry);
    } catch {
      ok = false;
    }
    if (!ok) {
      client.send(MESSAGE_CATALOG.ERROR.id, { code: "INVALID" });
      this.violation(client);
      return;
    }
    this.idleWatch.touch(client.sessionId, now);
  }

  /** Inbound bytes limit (> 8 KB/s sustained 5 s closes 4104). Returns false when the client was closed. */
  private inbound(client: Client, bytes: number): boolean {
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) return false;
    const now = Date.now();
    if (now - entry.inboundWindowStart >= 1000) {
      const over = entry.inboundBytes > INBOUND_BYTES_LIMIT.bytesPerSecond;
      entry.inboundOverSeconds = over ? entry.inboundOverSeconds + 1 : 0;
      entry.inboundWindowStart = now;
      entry.inboundBytes = 0;
      if (entry.inboundOverSeconds >= INBOUND_BYTES_LIMIT.sustainedS) {
        client.leave(CloseCode.RATE_LIMITED);
        return false;
      }
    }
    entry.inboundBytes += bytes;
    return true;
  }

  private violation(client: Client): void {
    this.dropped++;
    const entry = this.perClient.get(client.sessionId);
    if (entry === undefined) return;
    const now = Date.now();
    if (now - entry.violationWindowStart >= VIOLATION_LIMIT.windowS * 1000) {
      entry.violationWindowStart = now;
      entry.violations = 0;
    }
    if (++entry.violations > VIOLATION_LIMIT.count) client.leave(CloseCode.RATE_LIMITED);
  }

  private sendEvents(events: readonly WireSimEvent[]): void {
    // Rare (purchases, day/night, Cell near-full): one msgpack broadcast, encoded once by Colyseus. A member's Next
    // Requisition ping is private to that seat (the Solo HUD shows only the own pings): it goes to its owner alone.
    let pings = 0;
    for (const e of events) if (requisitionPingSeat(e) >= 0) pings++;
    if (pings === 0) this.broadcast(MESSAGE_CATALOG.SIM_EVENTS.id, { events: events.slice() });
    else {
      const shared = events.filter((e) => requisitionPingSeat(e) < 0);
      if (shared.length > 0) this.broadcast(MESSAGE_CATALOG.SIM_EVENTS.id, { events: shared });
      for (const e of events) {
        const seat = requisitionPingSeat(e);
        if (seat >= 0) this.clientsBySeat[seat]?.send(MESSAGE_CATALOG.SIM_EVENTS.id, { events: [e] });
      }
    }
    // Fulfilment payout (Locker item, Commendations, Tenure) landed in the members' sim view: persist it once per Contract.
    for (const e of events) {
      if (e.name === "contract.rewards_granted") this.profile.saveAll(true);
      // Renewal hand-over, archive half: flush every member's profile (Fulfilment already recorded the Contract in
      // `fulfilledContracts` on `contract.rewards_granted`) and write the Contract's final checkpoint now; then the
      // successor half (`handOverRenewal`): new Contract row, members copied, `renewal_contract` to every seat.
      else if (e.name === "renewal.ready") {
        this.profile.saveAll(false);
        const archived = this.persistence?.save(Date.now(), this.core.sim.tick);
        void Promise.resolve(archived)
          .catch(() => undefined)
          .then(() => this.handOverRenewal());
      }
      // Commendations earned by Reviews / Briefs / Core Samples / Docket and a Tenure level-up: persist the author's
      // profile now (rare events). Plain Tenure XP (frequent) only marks the member dirty: written by the coarse
      // `flushDue` timer, on the next profile write, or when the member leaves.
      else if (e.name === "commendations.awarded" || e.name === "tenure.level_up") {
        const slot = eventActorSlot(e);
        if (slot >= 0) this.profile.save(slot);
      } else if (e.name === "tenure.xp_awarded") {
        const slot = eventActorSlot(e);
        if (slot >= 0) this.profile.noteDirty(slot);
      } else if (e.name === "beacon_run.finished") {
        // Beacon Run (rare): a personal best is written at once, any other finish marks the member dirty (the run count
        // rides the coarse `flushDue` timer). The board goes to every seat, coalesced by the board itself.
        const slot = eventActorSlot(e);
        if (slot >= 0) {
          if ((e.payload as { readonly personalBest?: boolean }).personalBest === true) this.profile.save(slot);
          else this.profile.noteDirty(slot);
        }
        this.beaconBoard.requestAll();
      } else if (e.name === "puck_toss.finished") {
        // Break Room Puck Toss (rare): the personal best is written at once, any other round rides the coarse timer.
        const slot = eventActorSlot(e);
        if (slot >= 0) {
          const f = e.payload as { readonly score: number; readonly bulls: number; readonly medal: PuckTossMedal };
          if (this.profile.notePuckToss(slot, f.score, f.bulls, f.medal)) this.profile.save(slot);
        }
        this.breakBoards.puckChanged();
      } else if (e.name === "notice.posted" || e.name === "notice.removed") {
        this.breakBoards.noticesChanged();
      }
    }
  }

  /**
   * Renewal, successor half (after the archive checkpoint): opens the next Contract (`deps.renewContract`: old row
   * `fulfilled`, members copied) and tells every seated client with `renewal_contract`. Once per room; a failure is logged
   * and leaves the room as it was (the clients simply stay).
   */
  private handOverRenewal(): void {
    const renew = this.deps.renewContract;
    if (renew === undefined || this.renewalHandedOver || this.disposed) return;
    this.renewalHandedOver = true;
    const oldContractId = this.state.contractId;
    void renew(oldContractId)
      .then((outcome) => {
        if (outcome === null || this.disposed) return;
        for (const entry of this.perClient.values()) {
          const client = this.clientsBySeat[entry.seat];
          if (client === undefined) continue;
          const payload: RenewalContractPayload =
            outcome.inviteCode !== null && entry.playerId === outcome.holderPlayerId
              ? { contractId: outcome.contractId, name: outcome.name, inviteCode: outcome.inviteCode }
              : { contractId: outcome.contractId, name: outcome.name };
          client.send(MESSAGE_CATALOG.RENEWAL_CONTRACT.id, payload);
        }
      })
      .catch(() => {
        // The successor was not created: the archive stands, nothing else to undo. Allow a later `renewal.ready` to retry.
        this.renewalHandedOver = false;
      });
  }

  // ---- state helpers ------------------------------------------------------------------------------------------------

  private buildState(contractId: string, shiftType: string): ShiftStateSchemaClass {
    const state = new ShiftStateSchemaClass();
    state.contractId = contractId;
    state.shiftType = shiftType;
    state.protocolVersion = PROTOCOL_VERSION;
    state.simTickHz = this.deps.simTickHz;
    state.snapshotHz = this.deps.snapshotHz;
    state.walletLumens = this.core.sim.wallet;
    state.shinePolished = 0;
    state.plotCount = this.core.sim.world.grid.count;
    state.visitedOutposts = 0;
    const beacons = new ArraySchema<BeaconState>();
    for (let i = 0; i < BEACON_COUNT; i++) {
      const b = new BeaconState();
      b.plotId = 0;
      b.active = false;
      beacons.push(b);
    }
    state.beacons = beacons;
    const perms = new PermissionsState();
    perms.tempCanBuild = false;
    perms.tempCanSpendShared = false;
    perms.tempCanDriveShared = false;
    state.permissions = perms;
    state.fulfilled = false;
    state.nearParcelsCollected = nearParcelsMask(this.core.sim);
    return state;
  }

  /** ShiftState.vehicles (type, owner, upgrades, occupied) from the sim's vehicles out; no cost while none exist. */
  private syncVehicles(core: ShiftCore): void {
    const map = this.state.vehicles;
    if (core.sim.vehicles.store.activeCount() === 0) {
      if (map.size > 0) map.clear();
      return;
    }
    const recs: VehicleInfo[] = [];
    core.sim.vehicles.shiftRecords((slot) => this.playerIdOfSeat(slot) as PlayerId, recs);
    const live = new Set<string>();
    for (const r of recs) {
      const key = String(r.entityId);
      live.add(key);
      let info = map.get(key);
      if (info === undefined) {
        info = new VehicleInfoState();
        info.entityId = r.entityId;
        info.type = r.type;
        info.ownerPlayerId = r.ownerPlayerId;
        map.set(key, info);
      }
      if (info.ownerPlayerId !== r.ownerPlayerId) info.ownerPlayerId = r.ownerPlayerId;
      if (info.occupied !== r.occupied) info.occupied = r.occupied;
      for (const id in r.upgrades) if (info.upgrades.get(id) !== r.upgrades[id]) info.upgrades.set(id, r.upgrades[id]!);
    }
    for (const key of Array.from(map.keys())) if (!live.has(key)) map.delete(key);
  }

  private playerIdOfSeat(seat: number): string {
    const sid = this.sessionBySeat[seat];
    return (sid === undefined ? undefined : this.perClient.get(sid)?.playerId) ?? "";
  }

  private syncPlayer(seat: number, info: PlayerInfoState): void {
    const t = this.core.sim.toolState(seat);
    const owned = t.owned & 0xff;
    if (info.toolsOwned !== owned) info.toolsOwned = owned;
    if (info.equippedTool !== t.toolCode) info.equippedTool = t.toolCode;
  }

  private entryOfPlayer(playerId: string): [string, PerClient] | undefined {
    for (const pair of this.perClient) if (pair[1].playerId === playerId) return pair;
    return undefined;
  }

  // ---- social (shift-social.ts; cold path) -------------------------------------------------------------------------

  private peerOfEntry(e: PerClient): SocialPeer {
    return {
      seat: e.seat,
      playerId: e.playerId,
      role: e.role,
      joinedMs: e.joinedMs,
      connected: !this.core.isHeld(e.seat),
    };
  }

  private createSocial(contractId: string): ShiftSocial {
    const logger = this.deps.logger;
    return new ShiftSocial(
      {
        peerOfPlayer: (playerId) => {
          const pair = this.entryOfPlayer(playerId);
          return pair === undefined ? undefined : this.peerOfEntry(pair[1]);
        },
        peers: () => Array.from(this.perClient.values(), (e) => this.peerOfEntry(e)),
        setRole: (playerId, role) => {
          const pair = this.entryOfPlayer(playerId);
          if (pair === undefined) return;
          const previousRole = pair[1].role;
          pair[1].role = role;
          const info = this.state.players.get(pair[0]);
          if (info !== undefined) info.role = role;
          // Persist staff <-> supervisor only; a Temp has no member row and a Holder is never re-roled.
          const persist = this.deps.persistRole;
          if (
            persist !== undefined &&
            (previousRole === "staff" || previousRole === "supervisor") &&
            (role === "staff" || role === "supervisor") &&
            previousRole !== role
          ) {
            persist(contractId, playerId, role).catch((err: unknown) => {
              logger?.warn(
                { code: (err as { code?: unknown } | null)?.code ?? "unknown" },
                "appointed role not persisted",
              );
            });
          }
        },
        setPermissions: (p: Permissions) => {
          const perms = this.state.permissions;
          perms.tempCanBuild = p.tempCanBuild;
          perms.tempCanSpendShared = p.tempCanSpendShared;
          perms.tempCanDriveShared = p.tempCanDriveShared;
        },
        applySocial: (actorSeat, intent) => this.core.sim.applySocialIntent(actorSeat, intent),
        broadcast: (type, payload) => this.broadcast(type, payload),
        evict: (playerId, code, notice: KickNoticePayload | null) => {
          const pair = this.entryOfPlayer(playerId);
          if (pair === undefined) return;
          const [sid, entry] = pair;
          const target = this.clientsBySeat[entry.seat];
          if (target !== undefined && target.sessionId === sid) {
            if (notice !== null) target.send(MESSAGE_CATALOG.KICK_NOTICE.id, notice);
            target.leave(code);
          } else {
            // Held (dropped) seat: free it now; a reconnect inside the grace is refused in onReconnect.
            this.releaseSeat(sid, entry);
          }
        },
        plotCount: this.core.sim.world.grid.count,
        ...(logger === undefined ? {} : { warn: (obj: object, msg: string) => logger.warn(obj, msg) }),
      },
      contractId,
      this.bans,
      { voteKickMinVotes: this.deps.data.moderation.tempVoteKick.minVotes },
    );
  }

  /** Runs one social handler behind the shared control gate and maps its verdict to the wire (`error`, drop count). */
  private runSocial(c: Client, ref: string, run: (peer: SocialPeer, nowMs: number) => SocialVerdict): void {
    this.control(c, (e) => {
      const verdict = run(this.peerOfEntry(e), Date.now());
      if (verdict === "invalid") return false;
      if (verdict === "forbidden") c.send(MESSAGE_CATALOG.ERROR.id, { code: "FORBIDDEN", ref });
      else if (verdict === "dropped") this.dropped++;
      return true;
    });
  }

  /**
   * Sim-local intents routed online (shared `ONLINE_INTENT_ROUTES`): vehicle, robot, travel, logistics, production, W10
   * social, W11 ending / Beacon Run and Locker, plus `set_tracked`. Same shape as the build_* handlers: control bucket, zod
   * at the edge, then the sim decides; only a refusal goes back (`intent_refused`, the sim's own code).
   */
  private registerSimIntentHandlers(): void {
    for (const kind of ONLINE_INTENT_KINDS) {
      const schema = ONLINE_INTENT_ROUTES[kind].schema;
      this.onMessage(kind, (c: Client, m: unknown) =>
        this.control(c, (e) => {
          const p = schema.safeParse(m);
          if (!p.success) return false;
          const seat = e.seat;
          // Free-text notices pass the server's text filter before the sim sees them (the sim sanitises, this blocks).
          if (kind === "notice_post") {
            const post = p.data as { readonly requestId: string; readonly text?: string };
            if (post.text !== undefined && isNoticeTextBlocked(sanitizeNoticeText(post.text))) {
              this.clientsBySeat[seat]?.send(MESSAGE_CATALOG.INTENT_REFUSED.id, {
                kind,
                requestId: post.requestId,
                code: "filtered",
              });
              return true;
            }
          }
          this.core.queueSimIntent(seat, { ...p.data, kind }, (o) => {
            // Locker / ending / Certification / Benefit changes write through to the profile (the sim only holds a per-room
            // view; ShiftProfileSync.save carries certsOwned, certs, benefits, balance and the rest). Beacon / Beacon Run /
            // Renewal intents only touch room state: no profile write.
            if (o.code === null && intentWritesProfile(kind)) this.profile.save(seat);
            if (o.code === null) return;
            this.clientsBySeat[seat]?.send(MESSAGE_CATALOG.INTENT_REFUSED.id, {
              kind: o.kind,
              requestId: o.requestId,
              code: o.code,
            });
          });
          return true;
        }),
      );
    }
    this.onMessage(MESSAGE_CATALOG.SET_TRACKED.id, (c: Client, m: unknown) =>
      this.control(c, (e) => {
        const p = SetTrackedPayloadSchema.safeParse(m);
        if (!p.success) return false;
        this.core.setTrackedRequisition(e.seat, p.data.itemId);
        return true;
      }),
    );
  }

  private registerSocialHandlers(): void {
    const C = MESSAGE_CATALOG;
    const social = (): ShiftSocial => this.social;
    this.onMessage(C.QUICK_CHAT.id, (c: Client, m: unknown) =>
      this.runSocial(c, C.QUICK_CHAT.id, (p, now) => social().quickChat(p, m, now)),
    );
    this.onMessage(C.PING_MARKER.id, (c: Client, m: unknown) =>
      this.runSocial(c, C.PING_MARKER.id, (p, now) => social().pingMarker(p, m, now)),
    );
    this.onMessage(C.SET_PERMISSIONS.id, (c: Client, m: unknown) =>
      this.runSocial(c, C.SET_PERMISSIONS.id, (p) => social().setPermissions(p, m)),
    );
    this.onMessage(C.APPOINT_ROLE.id, (c: Client, m: unknown) =>
      this.runSocial(c, C.APPOINT_ROLE.id, (p) => social().appointRole(p, m)),
    );
    this.onMessage(C.KICK.id, (c: Client, m: unknown) =>
      this.runSocial(c, C.KICK.id, (p, now) => social().moderate(p, m, false, now)),
    );
    this.onMessage(C.BAN.id, (c: Client, m: unknown) =>
      this.runSocial(c, C.BAN.id, (p, now) => social().moderate(p, m, true, now)),
    );
    this.onMessage(C.VOTE_KICK.id, (c: Client, m: unknown) =>
      this.runSocial(c, C.VOTE_KICK.id, (p, now) => social().voteKick(p, m, now)),
    );
    this.onMessage(C.REPORT_PLAYER.id, (c: Client, m: unknown) =>
      this.runSocial(c, C.REPORT_PLAYER.id, (p, now) => {
        const r = social().report(p, m, now);
        if (r.ack !== null) c.send(C.REPORT_ACK.id, { ok: r.ack });
        return r.verdict;
      }),
    );
  }

  private findByPlayer(playerId: string): Client | undefined {
    for (const [sid, entry] of this.perClient) {
      if (entry.playerId !== playerId) continue;
      const c = this.clientsBySeat[entry.seat];
      if (c !== undefined && c.sessionId === sid) return c;
    }
    return undefined;
  }

  /** A held (dropped) seat of `playerId` is released when the same player joins fresh. */
  private releaseHeldSeatOf(playerId: string): void {
    for (const [sid, entry] of this.perClient) {
      if (entry.playerId === playerId && this.core.isHeld(entry.seat)) this.releaseSeat(sid, entry);
    }
  }

  private releaseSeat(sessionId: string, entry: PerClient): void {
    if (this.perClient.get(sessionId) !== entry) return;
    this.perClient.delete(sessionId);
    this.social.peerLeft(entry.playerId, Date.now());
    this.profile.release(entry.seat);
    this.core.removeSeat(entry.seat);
    if (this.sessionBySeat[entry.seat] === sessionId) {
      this.clientsBySeat[entry.seat] = undefined;
      this.sessionBySeat[entry.seat] = undefined;
    }
    this.idleWatch.remove(sessionId);
    this.state.players.delete(sessionId);
    this.stats?.setClients(this.core.activeSeats);
  }
}

/** Binds dependencies into a room class for `define` (the matchmaker constructs rooms itself). */
export function createShiftRoomClass(deps: ShiftRoomDeps): typeof ShiftRoom {
  const bans = deps.bans ?? new ShiftBanBook();
  return class BoundShiftRoom extends ShiftRoom {
    protected override deps = deps;
    protected override bans = bans;
  };
}

export function percentiles(
  ring: Float64Array,
  n: number,
): { readonly n: number; readonly p50: number; readonly p95: number; readonly max: number } {
  if (n === 0) return { n: 0, p50: 0, p95: 0, max: 0 };
  const sorted = ring.slice(0, n).sort();
  const pick = (p: number): number => sorted[Math.min(n - 1, Math.ceil(p * n) - 1)] ?? 0;
  return { n, p50: pick(0.5), p95: pick(0.95), max: sorted[n - 1] ?? 0 };
}
