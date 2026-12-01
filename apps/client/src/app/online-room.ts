// Online (remote) room wiring of the composition root (M1-W4-T04 hooks). LAZY CHUNK: only `online-launch.ts` imports
// this file, with a dynamic `import()`, when a remote room is opened. Solo play never loads it, so the solo path pays
// no bundle, construction, per-frame or allocation cost for netcode (project rule: solo first).
//
// What it wires (net report M1-W4-T04-T06, "Hooks needed outside my paths"):
//   RoomSession.onDustSnapshot -> RemoteDust.installSnapshot          (expectDustSnapshot: true)
//   RoomSession.onFrame        -> RemoteDust.applyFrame + OwnAvatarPredictor.start (keyframe) / reconcile (every FRAME)
//   RoomSession.onBytes        -> RemoteDust.applyBytes                (DUST_LEDGER / DUST_CHECK)
//   sendInput(cmd)             -> INPUT (current + previous for redundancy) + OwnAvatarPredictor.predict
//   RoomSession.onEquippedTool -> setEquippedTool(code) -> OwnAvatarPredictor.setTool (own Schema PlayerInfo.equippedTool)
//   a 500 ms poll              -> RemoteDust.nextRequest() via RoomSession.sendDustRequest, at most one per
//                                 DUST_REQUEST_SPACING_MS
//   sendControl(type, payload) -> the live connection's control send (`purchase`, `select_tool`), joined (held during a resync)
//   RoomSession.onControl      -> `sim_events` batches -> read-outs + `simEventsTap` (RemoteRoomHost.onEvent)
// The dust view is fed from the mirror's ledger (`MirrorDustFeed`, clearDirty false: the feed drains the dirty list).

import {
  DUST_REQUEST_MAX_PLOTS,
  MESSAGE_CATALOG,
  PlotState,
  STANDARD_GRID_PARAMS,
  type BeaconRunBoardPayload,
  type EventBus,
  type NoticeBoardPayload,
  type ProgressionStatePayload,
  type PuckTossBoardPayload,
  type RenewalContractPayload,
  type RequisitionStatePayload,
  type SimInputCommand,
  type UiStore,
  type WireSimEvent,
} from "@moon-cleanup/shared";
import {
  ENTITY_KIND_AVATAR,
  RESULT_STRIDE,
  R_PX,
  R_PY,
  R_PZ,
  SAMPLE_NONE,
  createStrokeRecordOut,
  encodeInput,
  expandStrokeChain,
  INPUT_MAX_BYTES,
  type DecodedSnapshot,
  type FrameView,
  type StrokeRecordOut,
} from "@moon-cleanup/protocol";
import {
  PromotionsBoard,
  boardLevelsFromRecord,
  boardMoveSpeedMult,
  createRoomDustLedger,
  createSimConfig,
  createWorksiteGround,
  type SimConfig,
  type SimGround,
} from "@moon-cleanup/sim";
import { loadGameData } from "@moon-cleanup/game-data";
import { sharedPlotGrid, type IcoPlotGrid, type WorldDustLedger } from "@moon-cleanup/world";
import {
  OwnAvatarPredictor,
  OwnSuitPowerMirror,
  RemoteDust,
  RemoteVehicles,
  createRemoteVehicleMotion,
  type HandoffRoomPort,
  type RemoteVehicleMotion,
  type ReturnToSoloWait,
  colyseusConsume,
  createRoomSession,
  type AccessTokenSource,
  type ConsumeReservationFn,
  type PurchaseResultPayload,
  type PredictInput,
  type RoomConnection,
  type RoomSession,
  type RoomSessionOptions,
  validateControlPayload,
} from "../net";
import type { DustFeedPort } from "../visuals";
import { OnlineReadouts, type WireEventLike } from "./online-readouts";

export { RemoteRoomHostImpl, createRemoteRoomHost, type RemoteRoomHostStats } from "./remote-room-host";
export { RemoteAvatarFeed, createRemoteAvatarFeed } from "./remote-avatars";
export { OnlineReadouts, nearParcelCountOf } from "./online-readouts";

const FRAME_MESSAGE_ID = MESSAGE_CATALOG.FRAME.id;
const SIM_EVENTS_ID = MESSAGE_CATALOG.SIM_EVENTS.id;
const SHIFT_TYPE_CHANGED_ID = MESSAGE_CATALOG.SHIFT_TYPE_CHANGED.id;
const INTENT_REFUSED_ID = MESSAGE_CATALOG.INTENT_REFUSED.id;
const REQUISITION_STATE_ID = MESSAGE_CATALOG.REQUISITION_STATE.id;
const PROGRESSION_STATE_ID = MESSAGE_CATALOG.PROGRESSION_STATE.id;
const RENEWAL_CONTRACT_ID = MESSAGE_CATALOG.RENEWAL_CONTRACT.id;
const BEACON_RUN_BOARD_ID = MESSAGE_CATALOG.BEACON_RUN_BOARD.id;
const PUCK_TOSS_BOARD_ID = MESSAGE_CATALOG.PUCK_TOSS_BOARD.id;
const NOTICE_BOARD_ID = MESSAGE_CATALOG.NOTICE_BOARD.id;

/** Remote vehicle audio motion (the `vehicle.motion` payload minus placement, which the audio bridge adds). */
export interface RemoteVehicleAudioMotion {
  vehicleId: number;
  kindId: string;
  /** Driver slot, or null for an unoccupied vehicle. */
  actorSlot: number | null;
  /** Ground speed over the kind's cruise speed, 0 .. 1. */
  speed01: number;
  load01: number;
  workIntensity01: number;
}
/** Avatar positions gathered for a Near Parcel event: own + up to 16 slot-table entities. */
const PARCEL_POS_MAX = 17;

/**
 * Wraps a room connection so every FRAME body is also handed to `tap` (after the session's own handler ran). Used by
 * the RemoteRoomHost to hand the raw protocol FRAME to RoomHost frame listeners. When `stateTap` is given, every Schema
 * state the session's own `onStateChange` callback receives is also handed to it (after the session ran; no extra
 * Colyseus listener). Everything else is delegated as is.
 *
 * Stale-room guard: the taps never fire for a connection that was left (`leave()` called, or its `onLeave` fired), nor
 * while `live()` (optional) returns false. A late callback from a closed or replaced room (the SDK can still dispatch
 * a queued state patch or FRAME after leave/replace) therefore never reaches the host or the read-outs. The session's
 * own callbacks are still delegated untouched (the session guards them itself).
 */
export function tapFrames(
  conn: RoomConnection,
  tap: (body: Uint8Array) => void,
  stateTap?: (state: unknown) => void,
  live?: () => boolean,
): RoomConnection {
  const onStateChange = conn.onStateChange;
  let left = false;
  const open = (): boolean => !left && (live === undefined || live());
  return {
    ...(conn.sessionId !== undefined ? { sessionId: conn.sessionId } : {}),
    onMessage: (type, callback) =>
      type !== FRAME_MESSAGE_ID
        ? conn.onMessage(type, callback)
        : conn.onMessage(type, (payload: never) => {
            callback(payload);
            const body: unknown = payload;
            if (body instanceof Uint8Array && open()) tap(body);
          }),
    onDrop: (callback) => conn.onDrop(callback),
    onReconnect: (callback) => conn.onReconnect(callback),
    onLeave: (callback) =>
      conn.onLeave((code) => {
        left = true;
        callback(code);
      }),
    send: (type, payload) => conn.send(type, payload),
    sendBytes: (type, bytes) => conn.sendBytes(type, bytes),
    leave: (consented) => {
      left = true;
      return conn.leave(consented);
    },
    ...(onStateChange !== undefined
      ? {
          onStateChange: (callback) =>
            onStateChange.call(
              conn,
              stateTap === undefined
                ? callback
                : (state: never) => {
                    callback(state);
                    if (open()) stateTap(state);
                  },
            ),
        }
      : {}),
  };
}

/**
 * Client spacing of DUST_REQUESTs. The server's bucket is 0.5/s with burst 1 (RATE_LIMITS.dustRequest), measured on
 * arrival: 2 s plus 500 ms of jitter margin so a slow first and a fast second message never land closer than 2 s.
 */
export const DUST_REQUEST_SPACING_MS = 2500;
/** How often the controller checks whether a DUST_REQUEST is due. */
export const DUST_REQUEST_POLL_MS = 500;
/** Controls (purchase / select_tool) held while the session resyncs; beyond this they are dropped (counted). */
export const HELD_CONTROLS_MAX = 8;
/** Ledger slots allocated up front (same headroom as the server room, `SHIFT_LEDGER_HEADROOM_SLOTS`). */
const MIRROR_LEDGER_SLOTS = 1024;
/** Default rates until `hello` says otherwise (the mirror ledger's dust levels depend on the tick rate). */
const DEFAULT_TICK_HZ = 20;
const DEFAULT_SNAPSHOT_HZ = 10;

/** Who consumes the mirror's dust (the visuals `DustTileAtlas` satisfies it; same shape as sim-host `DustViewTarget`). */
export interface MirrorDustTarget {
  onStroke(anchor: number, sU: number, sV: number, eU: number, eV: number, widthCm: number, depth16: number): void;
  onLedgerZero(plot: number, texelIndex: number): void;
  onPolished(plot: number): void;
  rebuildAll(): void;
}

/**
 * The visuals DustFeedPort over the online mirror ledger. Event time (frame and bytes handlers) only queues work; the
 * target is fed from `pump()` (once per rendered frame by the dust scene) except live strokes, which go straight
 * through like the Solo view does. Allocation-free per frame.
 */
export class MirrorDustFeed implements DustFeedPort {
  readonly grid: IcoPlotGrid;
  readonly ledger: WorldDustLedger;
  readonly sitePlot: number;
  readonly stats = { strokesForwarded: 0, rebuilds: 0, polishedForwarded: 0, zeroEventsForwarded: 0 };
  private target: MirrorDustTarget | null = null;
  private needRebuild = false;
  private readonly rec: StrokeRecordOut = createStrokeRecordOut();
  private readonly forward = (r: StrokeRecordOut): void => {
    this.stats.strokesForwarded++;
    this.target?.onStroke(r.anchor, r.startUMm, r.startVMm, r.endUMm, r.endVMm, r.widthCm, r.depth16);
  };

  constructor(grid: IcoPlotGrid, ledger: WorldDustLedger, sitePlot: number) {
    this.grid = grid;
    this.ledger = ledger;
    this.sitePlot = sitePlot;
  }

  bind(target: MirrorDustTarget | null): void {
    this.target = target;
    target?.rebuildAll();
  }

  /** After a snapshot or an installed ledger: every resident tile is rebuilt on the next pump. */
  invalidate(): void {
    this.needRebuild = true;
    this.ledger.clearZeroEvents();
    this.ledger.clearDirtyPlots();
  }

  /** A FRAME the mirror just applied: its strokes go to the target (they are already in the ledger). */
  onFrameApplied(view: FrameView, framesEvery: number): void {
    if (this.target === null || this.needRebuild) return;
    const s = view.strokes;
    for (let i = 0; i < s.chainCount; i++) expandStrokeChain(s, i, framesEvery, this.rec, this.forward);
  }

  pump(): void {
    const l = this.ledger;
    const target = this.target;
    if (this.needRebuild) {
      this.needRebuild = false;
      this.stats.rebuilds++;
      target?.rebuildAll();
      l.clearZeroEvents();
      l.clearDirtyPlots();
      return;
    }
    const nz = l.zeroEventCount;
    if (target !== null) for (let k = 0; k < nz; k++) target.onLedgerZero(l.zeroEventPlotAt(k), l.zeroEventTexelAt(k));
    this.stats.zeroEventsForwarded += target === null ? 0 : nz;
    l.clearZeroEvents();
    // The mirror empties the Polished queue itself (RemoteDust.drain), so Polished plots are found on the dirty list.
    const nd = l.dirtyPlotCount;
    for (let k = 0; k < nd; k++) {
      const p = l.dirtyPlotAt(k);
      if (l.state[p] === PlotState.Polished && target !== null) {
        target.onPolished(p);
        this.stats.polishedForwarded++;
      }
    }
    l.clearDirtyPlots();
  }

  info(): Readonly<Record<string, number | boolean>> {
    return { online: true, ...this.stats };
  }
}

export interface OnlineRoomOptions {
  readonly httpUrl: string;
  readonly wsUrl: string;
  readonly clientBuild: string;
  readonly contractId: string;
  readonly auth: AccessTokenSource;
  readonly events?: EventBus;
  /** Site plot the dust scene centres on (only read by the dust scene). */
  readonly sitePlot?: number;
  /** Ground for prediction; default flat (the server room is flat until terrain hands the sim its height cube). */
  readonly ground?: SimGround;
  /** Probe /healthz before joining (default true; false for a local dev server). */
  readonly wakeProbe?: boolean;
  /** Test seams. */
  readonly consume?: ConsumeReservationFn;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly setInterval?: (fn: () => void, ms: number) => unknown;
  readonly clearInterval?: (handle: unknown) => void;
  readonly sessionConfig?: RoomSessionOptions["sessionConfig"];
  /** Called for problems the room cannot recover from itself (the app routes them to the error boundary). */
  readonly onProblem?: (source: string, error: unknown) => void;
  /** UI store for room notices (the server archived an older-moon save on join: `notice.save_archived`). */
  readonly store?: Pick<UiStore, "dispatch">;
}

export interface OnlineRoomStats {
  framesApplied: number;
  keyframes: number;
  snapshotsInstalled: number;
  snapshotsRefused: number;
  bytesApplied: number;
  bytesIgnored: number;
  inputsSent: number;
  inputsDropped: number;
  dustRequestsSent: number;
  /** Control messages (`purchase`, `select_tool`) handed to the live connection / dropped (not in the room). */
  controlsSent: number;
  controlsDropped: number;
  /** Controls queued while the session was resyncing (each later counts as sent or dropped). */
  controlsHeld: number;
  lastCorrectionM: number;
}

/** One online room: session, dust mirror, own-avatar predictor and the mirror's dust feed. */
export class OnlineRoom {
  readonly session: RoomSession;
  readonly dust: RemoteDust;
  readonly predictor: OwnAvatarPredictor;
  readonly feed: MirrorDustFeed;
  readonly config: SimConfig;
  /** HUD read-outs (Near Parcels, outposts, Plot Card, Hop) for the RemoteRoomHost (`readouts`). */
  readonly readouts: OnlineReadouts;
  /**
   * Own suit power (M4-07): local estimate stepped per sent input, snapped by the server's `suit.warning` events; its
   * brownout multiplier feeds the predictor (net/suit-power-mirror.ts). Online only.
   */
  readonly suitPower: OwnSuitPowerMirror;
  /** Latest Lope multiplier per actor slot from `member.modifiers_changed` (applied once the own slot is known). */
  private readonly lopeBySlot = new Map<number, number>();
  /**
   * Remote vehicles (Trundles) sampled once per frame after the interpolation update: `count`, `pose` (x y z, qx qy qz
   * qw per vehicle), `steer`, `speedMps`, `flags`, `driverSlot` for a remote-vehicle renderer.
   */
  readonly vehicles: RemoteVehicles;
  private readonly vehicleMotionScratch: RemoteVehicleMotion = createRemoteVehicleMotion();
  /** Cruise speed (m/s) per vehicle kind id; the Trundle's is the fallback. */
  private readonly cruiseByKind = new Map<string, number>();
  private readonly defaultKind: string;
  private lastState: unknown = null;
  /** The server changed the shift type (`shift_type_changed`); "solo" = Return to solo is under way. */
  shiftTypeTap: ((shiftType: string) => void) | null = null;
  private shiftTypeSolo = false;
  /** The server refused the last Return to solo: its final checkpoint was not stored. */
  private returnSaveFailed = false;
  /**
   * The server renewed this Contract (`renewal_contract`): the successor's id / name (and the invite code for its Holder).
   * The online hooks tap it to leave this room and join the successor; `renewalContract` latches the last payload so a
   * late tap (or the UI) can still read it.
   */
  renewalTap: ((payload: RenewalContractPayload) => void) | null = null;
  renewalContract: RenewalContractPayload | null = null;
  /**
   * Beacon Run records board of the Contract (`beacon_run_board`, M3-W1-T05): ranked rows per course, sent on join and
   * after a finished run. `beaconBoard` latches the last payload for a late reader (the records UI); the tap fires on each.
   */
  beaconBoardTap: ((payload: BeaconRunBoardPayload) => void) | null = null;
  beaconBoard: BeaconRunBoardPayload | null = null;
  private beaconBoardName = "";
  /**
   * Break Room boards (`puck_toss_board` / `notice_board`, M3-W3): the Contract's Puck Toss board with the member's stored
   * personal best, and the pinned notices. Sent on join and after a change. `puckTossBoard` / `noticeBoard` latch the last
   * payload for a late reader (the Break Room UI); the taps fire on each (the sim-host read-out feeds the UI from them).
   */
  puckTossBoardTap: ((payload: PuckTossBoardPayload) => void) | null = null;
  puckTossBoard: PuckTossBoardPayload | null = null;
  noticeBoardTap: ((payload: NoticeBoardPayload) => void) | null = null;
  noticeBoard: NoticeBoardPayload | null = null;

  private ownBoardName(): string {
    return this.session.roster().find((r) => r.self)?.displayName ?? "";
  }

  /** Feed the latched board to the progression read-out (the Beacon Run picker's own best, room record and board list). */
  private applyBeaconBoard(): void {
    const board = this.beaconBoard;
    if (board === null) return;
    this.beaconBoardName = this.ownBoardName();
    this.readouts.session.applyServerBeaconBoard(board.rows, this.beaconBoardName);
  }
  private readonly parcelPos = new Float64Array(3 * PARCEL_POS_MAX);
  readonly stats: OnlineRoomStats = {
    framesApplied: 0,
    keyframes: 0,
    snapshotsInstalled: 0,
    snapshotsRefused: 0,
    bytesApplied: 0,
    bytesIgnored: 0,
    inputsSent: 0,
    inputsDropped: 0,
    dustRequestsSent: 0,
    controlsSent: 0,
    controlsDropped: 0,
    controlsHeld: 0,
    lastCorrectionM: 0,
  };
  private readonly framesEvery: number;
  private readonly now: () => number;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly timer: unknown;
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  private readonly requestBuf = new Uint8Array(4 + DUST_REQUEST_MAX_PLOTS * 4);
  private readonly inputBuf = new Uint8Array(INPUT_MAX_BYTES);
  /** Exact-length INPUT bodies (type byte stripped) for one and two inputs: built once. */
  private readonly inputBody1: Uint8Array;
  private readonly inputBody2: Uint8Array;
  private readonly prev: { -readonly [K in keyof SimInputCommand]: SimInputCommand[K] } = {
    seq: 0,
    moveX: 0,
    moveY: 0,
    yaw: 0,
    pitch: 0,
    buttons: 0,
    toolParam: 0,
  };
  private hasPrev = false;
  /** Raw FRAME bodies (RemoteRoomHost frames); null when no host is attached. */
  frameTap: ((body: Uint8Array) => void) | null = null;
  /** Phase or mirror readiness changed (RemoteRoomHost state). */
  statusListener: (() => void) | null = null;
  /** Decoded Schema states of the current live connection (RemoteRoomHost ShiftStateView adapter); null = none. */
  shiftStateTap: ((state: unknown) => void) | null = null;
  /** Validated `sim_events` batches of the live connection (RemoteRoomHost.onEvent); null = none. */
  simEventsTap: ((events: readonly WireSimEvent[]) => void) | null = null;
  /** Validated `intent_refused` payloads (a routed sim-local intent the server's sim refused); null = none. */
  intentRefusedTap: ((payload: unknown) => void) | null = null;
  /** Connections consumed so far; the stale-room guard lets only the newest one feed the taps. */
  private connGen = 0;
  /** Promotions Board of the game data and a reused node-level buffer (applySharedUpgrades). */
  private readonly board: PromotionsBoard;
  private readonly boardLevels: Uint8Array;
  /** The newest consumed (tapped) connection: control messages go through it. */
  private conn: RoomConnection | null = null;
  private readonly predictIn: PredictInput = { seq: 0, moveX: 0, moveY: 0, yaw: 0, buttons: 0 };
  private disposed = false;
  private readonly heldControls: { type: string; payload: unknown }[] = [];

  constructor(options: OnlineRoomOptions) {
    const data = loadGameData();
    const grid = sharedPlotGrid(STANDARD_GRID_PARAMS);
    this.now = options.now ?? (() => performance.now());
    this.config = createSimConfig(data, { tickHz: DEFAULT_TICK_HZ, snapshotHz: DEFAULT_SNAPSHOT_HZ });
    this.framesEvery = DEFAULT_TICK_HZ / DEFAULT_SNAPSHOT_HZ;
    const ledger = createRoomDustLedger(grid, data, {
      tickHz: DEFAULT_TICK_HZ,
      initialLedgerSlots: MIRROR_LEDGER_SLOTS,
      zeroEvents: true,
    });
    // clearDirty false: MirrorDustFeed.pump drains the dirty list (it finds Polished plots there).
    this.dust = new RemoteDust(ledger, { framesEvery: this.framesEvery, clearDirty: false });
    this.feed = new MirrorDustFeed(grid, ledger, options.sitePlot ?? 0);
    this.predictor = new OwnAvatarPredictor(this.config, options.ground ?? createWorksiteGround(grid));
    this.board = new PromotionsBoard(data);
    this.boardLevels = new Uint8Array(this.board.count);
    this.readouts = new OnlineReadouts({
      contractId: options.contractId,
      data,
      config: this.config,
      grid,
      ledger,
      pose: () => (this.predictor.ready ? this.predictor.state : null),
      toolCode: () => this.session.equippedTool,
      toolParam: () => this.prev.toolParam,
      suitPower: () => this.suitPower,
    });
    this.suitPower = new OwnSuitPowerMirror(this.config, this.readouts.outpostDirs);
    for (const v of data.vehicles.vehicles) this.cruiseByKind.set(v.id, v.cruiseMps);
    this.defaultKind = data.vehicles.vehicles[0]?.id ?? "vehicle.trundle";
    this.inputBody1 = this.inputBuf.subarray(1, 12);
    this.inputBody2 = this.inputBuf.subarray(1, 22);

    const baseConsume = options.consume ?? colyseusConsume;
    const consume: ConsumeReservationFn = async (wsUrl, reservation, policy) => {
      const conn = await baseConsume(wsUrl, reservation, policy);
      // Each consumed connection replaces the previous one: only the newest, in a live room, may feed the taps.
      const gen = ++this.connGen;
      return (this.conn = tapFrames(
        conn,
        (body) => this.frameTap?.(body),
        // Schema patches (frame ticks, 10 Hz; first full state on join): the Near Parcel collected mask, then the
        // RemoteRoomHost's ShiftStateView adapter.
        (state) => {
          this.lastState = state;
          this.readouts.noteState(state);
          this.shiftStateTap?.(state);
        },
        () => gen === this.connGen && !this.disposed,
      ));
    };
    const onProblem = options.onProblem ?? (() => undefined);
    this.session = createRoomSession({
      httpUrl: options.httpUrl,
      wsUrl: options.wsUrl,
      clientBuild: options.clientBuild,
      contractId: options.contractId,
      auth: options.auth,
      plotCount: grid.count,
      expectDustSnapshot: true,
      ...(options.events !== undefined ? { events: options.events } : {}),
      ...(options.wakeProbe !== undefined ? { wakeProbe: options.wakeProbe } : {}),
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...(options.sessionConfig !== undefined ? { sessionConfig: options.sessionConfig } : {}),
      consume,
      handlers: {
        onDustSnapshot: (s) => this.onSnapshot(s),
        onFrame: (view, keyframe) => this.onFrame(view, keyframe),
        onBytes: (message) => this.onBytes(message),
        onEquippedTool: (tool) => this.setEquippedTool(tool),
        // Once per HELLO with `saveArchived` (re-baked moon: the old save was archived, the shift starts fresh).
        onSaveArchived: () =>
          options.store?.dispatch({
            type: "notices.push",
            notice: {
              priority: "progress",
              textId: "notice.save_archived",
              params: {},
              mergeKey: "save_archived",
              actionId: null,
            },
          }),
        // Server refusals of a purchase (e.g. rate_limited): the code is a PurchaseRejectReason-style key that the HUD
        // maps to plain text through `notice.purchase_rejected {reason}`.
        onPurchaseResult: (result: PurchaseResultPayload) => {
          if (result.ok) return;
          options.store?.dispatch({
            type: "notices.push",
            notice: {
              priority: "action",
              textId: "notice.purchase_rejected",
              params: { reason: result.code },
              mergeKey: "hud.purchase_rejected",
              actionId: null,
            },
          });
        },
        onControl: (type, payload) => {
          if (type === SIM_EVENTS_ID) this.onSimEvents(payload);
          else if (type === SHIFT_TYPE_CHANGED_ID) this.onShiftTypeChanged(payload);
          else if (type === INTENT_REFUSED_ID && !this.disposed) {
            if ((payload as { kind?: unknown } | null)?.kind === "set_shift_type") this.returnSaveFailed = true;
            this.intentRefusedTap?.(payload);
          } else if (type === RENEWAL_CONTRACT_ID && !this.disposed) {
            // Already zod-validated by the session (RenewalContractPayloadSchema).
            const next = payload as RenewalContractPayload;
            this.renewalContract = next;
            this.renewalTap?.(next);
          } else if (type === BEACON_RUN_BOARD_ID && !this.disposed) {
            // Already zod-validated by the session (BeaconRunBoardPayloadSchema).
            const board = payload as BeaconRunBoardPayload;
            this.beaconBoard = board;
            this.applyBeaconBoard();
            this.beaconBoardTap?.(board);
          } else if (type === PUCK_TOSS_BOARD_ID && !this.disposed) {
            // Already zod-validated by the session (PuckTossBoardPayloadSchema).
            const board = payload as PuckTossBoardPayload;
            this.puckTossBoard = board;
            this.puckTossBoardTap?.(board);
          } else if (type === NOTICE_BOARD_ID && !this.disposed) {
            // Already zod-validated by the session (NoticeBoardPayloadSchema).
            const board = payload as NoticeBoardPayload;
            this.noticeBoard = board;
            this.noticeBoardTap?.(board);
          } else if (type === REQUISITION_STATE_ID && !this.disposed) {
            // Already zod-validated by the session (RequisitionStatePayloadSchema).
            this.readouts.session.applyServerRequisition(payload as RequisitionStatePayload);
          } else if (type === PROGRESSION_STATE_ID && !this.disposed) {
            // Already zod-validated by the session (ProgressionStatePayloadSchema).
            // The roster (own name) may have been unknown when the board arrived: redo the own-row match once it is.
            if (this.beaconBoard !== null && this.ownBoardName() !== this.beaconBoardName) this.applyBeaconBoard();
            this.readouts.session.applyServerProgression(payload as ProgressionStatePayload);
          }
        },
        onPhase: (phase) => {
          if (phase === "joined") this.flushHeldControls();
          else if (phase === "failed" || phase === "closed") this.dropHeldControls();
          if (phase === "joined" && this.session.core.hello.received) this.checkRates(onProblem);
          this.statusListener?.();
        },
      },
    });
    this.vehicles = new RemoteVehicles(this.session.interpolation, this.session.core.table);
    const setTimer = options.setInterval ?? ((fn: () => void, ms: number): unknown => setInterval(fn, ms));
    this.clearTimer =
      options.clearInterval ?? ((h: unknown): void => clearInterval(h as ReturnType<typeof setInterval>));
    this.timer = setTimer(() => this.pollDustRequest(), DUST_REQUEST_POLL_MS);
  }

  start(): void {
    this.session.start();
  }

  /** Authoritative equipped tool (Schema `equippedTool`): prediction speed and face-aim follow it. */
  setEquippedTool(toolCode: number): void {
    this.predictor.setTool(toolCode);
  }

  /**
   * Shared Promotions Board levels (Schema `sharedUpgrades`, via RemoteRoomHost): the predictor's board ground speed
   * (stepActor `mods.moveSpeedMult`, Cadence / Second Wind). Once per Schema patch; no allocation.
   */
  applySharedUpgrades(levels: Readonly<Record<string, number>>): void {
    const board = this.board;
    this.predictor.setMoveSpeedMult(boardMoveSpeedMult(board, boardLevelsFromRecord(board, levels, this.boardLevels)));
  }

  /**
   * Sends the local player's input (with the previous one for loss redundancy) and predicts it at once. Never
   * allocates; inputs while not in the room are dropped (counted) and not predicted.
   */
  sendInput(cmd: SimInputCommand): void {
    const n = this.hasPrev ? encodeInput(this.inputBuf, this.prev, cmd) : encodeInput(this.inputBuf, cmd);
    const sent = this.session.sendInput(n > 12 ? this.inputBody2 : this.inputBody1);
    const p = this.prev;
    p.seq = cmd.seq;
    p.moveX = cmd.moveX;
    p.moveY = cmd.moveY;
    p.yaw = cmd.yaw;
    p.pitch = cmd.pitch;
    p.buttons = cmd.buttons;
    p.toolParam = cmd.toolParam;
    this.hasPrev = true;
    if (!sent) {
      this.stats.inputsDropped++;
      return;
    }
    this.stats.inputsSent++;
    // Predict exactly what went on the wire (axes clamped to +-127 like encodeInput).
    const q = this.predictIn;
    q.seq = cmd.seq & 0xffff;
    q.moveX = cmd.moveX < -127 ? -127 : cmd.moveX > 127 ? 127 : cmd.moveX;
    q.moveY = cmd.moveY < -127 ? -127 : cmd.moveY > 127 ? 127 : cmd.moveY;
    q.yaw = cmd.yaw & 0xffff;
    q.buttons = cmd.buttons & 0xffff;
    this.predictor.predict(q);
    // Suit power: once per sent input (never on replays), after the move like MoonRoomSim.stepSuitPower.
    const pr = this.predictor;
    if (pr.ready) {
      const a = pr.state;
      this.suitPower.step(
        q.moveX,
        q.moveY,
        q.buttons,
        pr.toolOn,
        a.moveState === 0,
        this.ownRiding(),
        a.px,
        a.py,
        a.pz,
      );
      pr.setSuitSpeedMult(this.suitPower.speedMult); // the self-heal may have cleared a stale brownout
    }
  }

  /** Own avatar drives a (remote-mirrored) vehicle: suit recharge in a seat. Passenger seats are not mirrored. */
  private ownRiding(): boolean {
    const slot = this.readouts.session.selfSlot;
    if (slot < 0) return false;
    const v = this.vehicles;
    for (let i = 0; i < v.count; i++) if (v.driverSlot[i] === slot) return true;
    return false;
  }

  /**
   * Sends one control message (`purchase`, `select_tool`; the server validates it with its zod schema) on the live
   * connection. While the session is `resyncing` (stall, tab shown, seat-hold reconnect: the socket may be dead) the
   * message is held in a small bounded queue and flushed in order once the session is `joined` again, so a purchase is
   * never silently lost; the queue is dropped when the session fails or closes. False (counted) when the room is
   * disposed or not in the room, or the queue is full; never throws for that. Rare, cold path.
   */
  sendControl(type: string, payload: unknown): boolean {
    const phase = this.session.phase;
    if (this.disposed || this.conn === null) {
      this.stats.controlsDropped++;
      return false;
    }
    // Same zod schema the server parses with (net/control-send): a malformed payload never leaves the client.
    const checked = validateControlPayload(type, payload);
    if (!checked.ok) {
      this.stats.controlsDropped++;
      return false;
    }
    payload = checked.payload;
    if (phase === "joined") {
      this.conn.send(type, payload);
      this.stats.controlsSent++;
      return true;
    }
    if (phase === "resyncing" && this.heldControls.length < HELD_CONTROLS_MAX) {
      this.heldControls.push({ type, payload });
      this.stats.controlsHeld++;
      return true;
    }
    this.stats.controlsDropped++;
    return false;
  }

  /** Sends the controls held during a resync, in order (phase back to `joined`). */
  private flushHeldControls(): void {
    const held = this.heldControls;
    if (held.length === 0) return;
    const conn = this.conn;
    if (conn === null || this.disposed) {
      this.stats.controlsDropped += held.length;
      held.length = 0;
      return;
    }
    for (const m of held) {
      conn.send(m.type, m.payload);
      this.stats.controlsSent++;
    }
    held.length = 0;
  }

  private dropHeldControls(): void {
    this.stats.controlsDropped += this.heldControls.length;
    this.heldControls.length = 0;
  }

  /** Once per rendered frame while in the room: remote-entity interpolation and the correction offset decay. */
  frame(dtMs: number): void {
    this.session.updateInterpolation();
    this.vehicles.refresh();
    this.predictor.decay(dtMs);
  }

  /**
   * Audio motion of remote vehicle `i` (< `vehicles.count`, as of the last `frame`) into `out`; speed is normalized by
   * the kind's cruise speed (kind from the Schema `vehicles` map, Trundle fallback). Allocation-free; the audio bridge
   * adds the listener-relative placement from `vehicles.pose`.
   */
  remoteVehicleMotion(i: number, out: RemoteVehicleAudioMotion): void {
    const m = this.vehicleMotionScratch;
    this.vehicles.motionOf(i, m);
    const kind = this.vehicleKindOf(m.vehicleId);
    const cruise = this.cruiseByKind.get(kind) ?? this.cruiseByKind.get(this.defaultKind) ?? 3;
    out.vehicleId = m.vehicleId;
    out.kindId = kind;
    out.actorSlot = m.driven ? this.vehicles.driverSlot[i]! : null;
    out.speed01 = Math.min(1, Math.abs(m.speedMps) / cruise);
    out.load01 = m.load01;
    out.workIntensity01 = m.intakeDown && Math.abs(m.speedMps) > 0.05 ? 1 : 0;
  }

  private vehicleKindOf(entityId: number): string {
    const map = (this.lastState as { vehicles?: { get?: (k: string) => unknown } } | null)?.vehicles;
    const info =
      typeof map?.get === "function" ? (map.get(String(entityId)) as { type?: unknown } | undefined) : undefined;
    return typeof info?.type === "string" && this.cruiseByKind.has(info.type) ? info.type : this.defaultKind;
  }

  // ---- Return to solo (M1-W8-T07) -----------------------------------------------------------------------------------

  /** Holder: asks the server to end the room for Return to solo (`set_shift_type {solo}`). False when not joined. */
  requestReturnToSolo(): boolean {
    if (this.disposed || this.conn === null || this.session.phase !== "joined") return false;
    this.returnSaveFailed = false;
    this.conn.send(MESSAGE_CATALOG.SET_SHIFT_TYPE.id, { shiftType: "solo" });
    this.stats.controlsSent++;
    return true;
  }

  /** True once the server announced the shift is going back to solo. */
  get returningToSolo(): boolean {
    return this.shiftTypeSolo;
  }

  /**
   * Resolves when the session ended (`saved` only with the server's announcement before its 4108 close), when the server
   * refused because the final checkpoint failed, or after `timeoutMs`.
   */
  waitReturned(timeoutMs: number): Promise<ReturnToSoloWait> {
    return new Promise((resolve) => {
      const started = this.now();
      const check = (): ReturnToSoloWait | null => {
        const p = this.session.phase;
        if (this.disposed || p === "failed" || p === "closed") return this.shiftTypeSolo ? "saved" : "lost";
        if (this.returnSaveFailed) return "save_failed";
        return this.now() - started >= timeoutMs ? "timeout" : null;
      };
      const now = check();
      if (now !== null) {
        resolve(now);
        return;
      }
      const poll = setInterval(() => {
        const end = check();
        if (end === null) return;
        clearInterval(poll);
        resolve(end);
      }, 100);
    });
  }

  /** The handoff port of this room (net/solo-handoff). */
  handoffPort(): HandoffRoomPort {
    return this;
  }

  private onShiftTypeChanged(payload: unknown): void {
    const type = (payload as { shiftType?: unknown } | null)?.shiftType;
    if (typeof type !== "string") return;
    if (type === "solo") this.shiftTypeSolo = true;
    if (!this.disposed) this.shiftTypeTap?.(type);
  }

  setHidden(hidden: boolean): void {
    this.session.setHidden(hidden);
  }

  leave(): void {
    this.session.leave();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimer(this.timer);
    this.feed.bind(null);
    this.session.dispose();
  }

  // ---- handlers ----------------------------------------------------------------------------------------------------

  private onSnapshot(s: DecodedSnapshot): void {
    if (this.dust.installSnapshot(s)) {
      this.stats.snapshotsInstalled++;
      this.feed.invalidate();
      this.statusListener?.();
    } else {
      this.stats.snapshotsRefused++;
    }
  }

  private onFrame(view: FrameView, keyframe: boolean): void {
    this.stats.framesApplied++;
    this.dust.applyFrame(view);
    this.feed.onFrameApplied(view, this.framesEvery);
    if (keyframe || !this.predictor.ready) {
      if (keyframe) this.stats.keyframes++;
      this.predictor.start(view.self, view.ackInputSeq);
      return;
    }
    const err = this.predictor.reconcile(view.self, view.ackInputSeq);
    if (err >= 0) this.stats.lastCorrectionM = err;
  }

  /** Applies the remembered own Lope multiplier (call when the own slot becomes known; no-op until both are known). */
  applyOwnModifiers(): void {
    const own = this.readouts.session.selfSlot;
    if (own < 0) return;
    const known = this.lopeBySlot.get(own);
    if (known !== undefined) this.predictor.setLopeSpeedMult(known);
  }

  /**
   * `sim_events` (rare; validated envelope): Near Parcel finds mark the parcel nearest to a known avatar (own predicted
   * pose, then every interpolated avatar entity). Runs only on the message, never per frame.
   */
  onSimEvents(payload: unknown): void {
    const events = (payload as { events?: readonly WireEventLike[] } | null)?.events;
    if (!Array.isArray(events)) return;
    // The session validated the envelope (SimEventsPayloadSchema: wire name, integer tick); the payload fields are the
    // server's SimEventMap types (protocol payloads.ts), so the batch is the contract's WireSimEvent list.
    if (!this.disposed) this.simEventsTap?.(events as readonly WireSimEvent[]);
    // Own `suit.warning`: snap the suit power estimate; the brownout multiplier goes to the predictor (replays too).
    const own = this.readouts.session.selfSlot;
    // Remember every slot's Lope multiplier: the event can arrive before the own slot is known.
    for (const e of events as readonly WireEventLike[]) {
      if (e.name !== "member.modifiers_changed") continue;
      const slot = e.payload["actorSlot"];
      const lope = (e.payload["modifiers"] as { lopeSpeedMult?: unknown } | undefined)?.lopeSpeedMult;
      if (typeof slot === "number") {
        this.lopeBySlot.set(slot, typeof lope === "number" && lope > 0 && Number.isFinite(lope) ? lope : 1);
      }
    }
    this.applyOwnModifiers();
    for (const e of events as readonly WireEventLike[]) {
      if (own < 0 || e.payload["actorSlot"] !== own) continue;
      if (e.name === "suit.warning") {
        this.suitPower.noteWarning(e.payload["kind"], e.payload["level"]);
        this.predictor.setSuitSpeedMult(this.suitPower.speedMult);
      } else if (e.name === "member.modifiers_changed") {
        // Own Lope Training (member Benefit): stepActor `mLope`, Lope only.
        const lope = (e.payload["modifiers"] as { lopeSpeedMult?: unknown } | undefined)?.lopeSpeedMult;
        this.predictor.setLopeSpeedMult(typeof lope === "number" && lope > 0 && Number.isFinite(lope) ? lope : 1);
      }
    }
    // Shine crew split: `plot.polished` credits since join (online-session-readouts.ts).
    this.readouts.session.noteEvents(events as readonly WireEventLike[]);
    // The Schema mask decides once seen: no avatar gathering (noteEvents would skip every find anyway).
    if (this.readouts.authoritativeMask) {
      this.readouts.noteEvents(events as readonly WireEventLike[], this.parcelPos, 0);
      return;
    }
    let found = false;
    for (const e of events as readonly WireEventLike[]) if (e.name === "collectible.found") found = true;
    if (!found) return;
    const pos = this.parcelPos;
    let n = 0;
    const p = this.predictor;
    if (p.ready) {
      pos[0] = p.state.px;
      pos[1] = p.state.py;
      pos[2] = p.state.pz;
      n = 1;
    }
    const kinds = this.session.core.table.kind;
    const interp = this.session.interpolation;
    for (let s = 0; s < kinds.length && n < PARCEL_POS_MAX; s++) {
      if (kinds[s] !== ENTITY_KIND_AVATAR || interp.sample(s) === SAMPLE_NONE) continue;
      const o = s * RESULT_STRIDE;
      pos[3 * n] = interp.result[o + R_PX]!;
      pos[3 * n + 1] = interp.result[o + R_PY]!;
      pos[3 * n + 2] = interp.result[o + R_PZ]!;
      n++;
    }
    this.readouts.noteEvents(events as readonly WireEventLike[], pos, n);
  }

  private onBytes(message: Uint8Array): void {
    const ledgersBefore = this.dust.stats.ledgers;
    if (this.dust.applyBytes(message)) this.stats.bytesApplied++;
    else this.stats.bytesIgnored++;
    if (this.dust.stats.ledgers !== ledgersBefore) this.feed.invalidate();
  }

  private pollDustRequest(): void {
    if (this.disposed || this.dust.wantedCount === 0) return;
    if (this.session.phase !== "joined") return;
    const t = this.now();
    if (t - this.lastRequestAt < DUST_REQUEST_SPACING_MS) return;
    const n = this.dust.nextRequest(this.requestBuf);
    if (n <= 1) return;
    // Bytes messages travel without their type byte (the SDK adds the id); the SDK copies the body on send.
    if (!this.session.sendDustRequest(this.requestBuf.subarray(1, n))) return;
    this.lastRequestAt = t;
    this.stats.dustRequestsSent++;
  }

  private checkRates(onProblem: (source: string, error: unknown) => void): void {
    const h = this.session.core.hello;
    if (h.simTickHz !== DEFAULT_TICK_HZ || h.snapshotHz !== DEFAULT_SNAPSHOT_HZ) {
      onProblem(
        "online room",
        new Error(
          `server runs ${h.simTickHz} Hz / ${h.snapshotHz} Hz; the client mirror is built for ` +
            `${DEFAULT_TICK_HZ} Hz / ${DEFAULT_SNAPSHOT_HZ} Hz`,
        ),
      );
    }
  }
}

export function createOnlineRoom(options: OnlineRoomOptions): OnlineRoom {
  return new OnlineRoom(options);
}
