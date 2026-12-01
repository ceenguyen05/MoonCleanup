// Private message envelopes between LocalRoomHost (main thread) and the sim worker (ADR-0031). Single owner: this
// directory. Nothing outside apps/client/src/sim-host imports this file (module-boundaries section 3).
//
// Hot path (every tick / input) uses bare transferable ArrayBuffers, told apart by their byte length:
//   - INPUT_BUF_BYTES   main -> worker: one INPUT message (packages/protocol encodeInput, 1 input); worker -> main: the
//                       same buffer handed back to the main-thread input pool.
//   - FRAME_BUF_BYTES   worker -> main: one FRAME (packages/protocol FrameWriter) in bytes [0, length), then a trailer
//                       at FRAME_TRAILER_OFFSET; main -> worker: the buffer released back to the pool of 3.
// Everything else is a small control object (rare: boot, intents, checkpoints, events, shift state, stats).
// No SharedArrayBuffer (no COOP/COEP requirement).

import { FRAME_MAX_BYTES, type ShiftStateView } from "@moon-cleanup/shared";
import type {
  ActorJoinInfo,
  ContractId,
  ControlIntent,
  LocalCheckpointMeta,
  LocalCheckpointReason,
  RoomHostState,
  RoomSimEvent,
  SaveStorageWarning,
  ShiftType,
} from "@moon-cleanup/shared";
import type { GroundHeightOptions, HeightCubeLayout } from "@moon-cleanup/world";
import { inputMessageBytes } from "@moon-cleanup/protocol";
import type { DustChunkWrite, StoredDustChunk } from "./checkpoint-store";
import type { SocialMetaMessage } from "./roster-readout";
import type { ProgressionReadout } from "../ui/progression/progression-model";
import type { SurveyFeed as SurveyReadout } from "./survey-readout";

/** Bumped when an envelope below changes (main and worker ship in one bundle, so this guards stale workers only). */
export const SIM_HOST_PROTOCOL_VERSION = 4;

/** One INPUT message with exactly one input (12 bytes). */
export const INPUT_BUF_BYTES = inputMessageBytes(1);

/** Frame buffers in flight (ADR-0031: fixed pool of 3, ping-pong, returned after decode). */
export const FRAME_POOL_SIZE = 3;

/** Trailer after the FRAME bytes: u16 frame length, u8 tag, u8 reserved, u32 sim tick (LE). */
export const FRAME_TRAILER_OFFSET = FRAME_MAX_BYTES;
export const FRAME_TRAILER_BYTES = 40;
export const FRAME_TRAILER_TAG = 0xf1;
/**
 * Private tool-telemetry block after the 8-byte trailer head (Solo only; never part of the FRAME protocol), offsets from
 * FRAME_TRAILER_OFFSET: +8 flags u8, +9 tool code u8, +10 phase u16 (phase01 * 65535), +12 period ms u16, +14 processed
 * input seq u16, +16 head x/y/z f64 (moon-centred metres; f32 would be 0.1 m coarse).
 */
export const TOOL_TELEMETRY_OFFSET = FRAME_TRAILER_OFFSET + 8;
export const TOOL_TELE_PRESENT = 1;
export const TOOL_TELE_SWEEPING = 2;
export const TOOL_TELE_IN_CONTACT = 4;
export const TOOL_TELE_HEAD_VALID = 8;
export const TOOL_TELE_DETAILING = 16;
export const FRAME_BUF_BYTES = FRAME_MAX_BYTES + FRAME_TRAILER_BYTES;

/** Terrain the worker builds its `SimWorld` from. `flat` is a test/debug world (H = 0). */
export type SimHostWorldConfig =
  | {
      readonly kind: "cube";
      /** Height cube bytes (transferred to the worker; the caller passes a copy if it keeps its own). */
      readonly cube: ArrayBuffer;
      readonly layout: HeightCubeLayout;
      readonly ground: GroundHeightOptions;
    }
  | { readonly kind: "flat" };

/** Clock of the worker loop. `realtime`: drift-compensated fixed step. `manual`: steps only on `step` (tests). */
export type SimHostClockMode = "realtime" | "manual";

/** Where checkpoints go. `auto`: IndexedDB when available, else memory (the host keeps a copy for crash reboots). */
export type SimHostStoreKind = "auto" | "indexeddb" | "memory";

export interface SimHostBootConfig {
  readonly protocolVersion: number;
  readonly contractId: ContractId;
  readonly shiftType: ShiftType;
  readonly player: ActorJoinInfo;
  readonly world: SimHostWorldConfig;
  readonly clock: SimHostClockMode;
  readonly store: SimHostStoreKind;
  /** IndexedDB database name (tests isolate themselves with their own). */
  readonly dbName: string;
  /** Restore the newest local checkpoint of `contractId` if one exists. */
  readonly restore: boolean;
  /** Checkpoint bytes kept by the host when IndexedDB is unavailable (crash reboot without storage). */
  readonly restoreBytes: ArrayBuffer | null;
  /** Dust chunk rows that belong to `restoreBytes` (the host's copies; used only when `restoreBytes` is). */
  readonly restoreDust: readonly StoredDustChunk[] | null;
  readonly tickHz: number | undefined;
  /** Seconds between dirty checks for `timer` checkpoints (SOLO_LOCAL_CHECKPOINT_INTERVAL_S). 0 disables. */
  readonly checkpointIntervalS: number;
  /** 64 lower-case hex chars: terrain + grid bake hash written into the save header. */
  readonly bakeHash: string;
  /** 32 lower-case hex chars: device id (save header originId). */
  readonly originId: string;
  /** Start state of a brand-new Contract (ignored when a checkpoint is restored). */
  readonly fresh: {
    readonly walletLm: number | undefined;
    readonly spawnDirection: { readonly x: number; readonly y: number; readonly z: number } | undefined;
  };
  /** Milliseconds between worker stats posts (0 disables). */
  readonly statsIntervalMs: number;
}

// ---- main -> worker -----------------------------------------------------------------------------------------------

export type ToWorkerControl =
  | { readonly t: "boot"; readonly cfg: SimHostBootConfig; readonly frames: readonly ArrayBuffer[] }
  | { readonly t: "step"; readonly n: number }
  | { readonly t: "intent"; readonly intent: ControlIntent }
  | { readonly t: "ckpt"; readonly id: number; readonly reason: LocalCheckpointReason }
  | { readonly t: "pause"; readonly id: number }
  | { readonly t: "suspend"; readonly id: number }
  | { readonly t: "resume" }
  | { readonly t: "close"; readonly id: number; readonly finalCheckpoint: boolean }
  | { readonly t: "hash"; readonly id: number }
  /** Send the whole dust state (`dust` reply) after the current tick; deferred until boot has finished. */
  | { readonly t: "dustsync" }
  /** Read-out request (see `SimReadoutMessage`): inspect flag for the Plot Card and the item ids to quote. */
  | { readonly t: "ro_req"; readonly seq: number; readonly inspecting: boolean; readonly itemIds: readonly string[] }
  /** Earth-feel Comfort accessibility setting of the own avatar (`SuitController.setComfort`); kept across worker boots by the host. */
  | { readonly t: "comfort"; readonly on: boolean }
  /** Next Requisition tracker of the own slot (purchase item id; null stops). Re-sent by the host after a worker reboot. */
  | { readonly t: "track"; readonly itemId: string | null }
  /** Spot Check: seq > 0 asks a fresh query and tracks the found plot; 0 stops (see `SPOT_*` in session-offsets.ts). */
  | { readonly t: "spot"; readonly seq: number }
  /** Spot Check range of the own slot in metres (600 with Finisher Certification; <= 0 restores the base range). */
  | { readonly t: "spot_range"; readonly rangeM: number }
  | { readonly t: "crash" };

/**
 * The whole dust ledger of the worker at the end of one tick, for the main-thread ledger view (dust-view.ts): every
 * non-pristine chunk as an uncompressed packages/world chunk payload. Frames posted before it are covered by it; frames
 * posted after it carry only newer strokes.
 */
export interface DustStateMessage {
  readonly t: "dust";
  readonly tick: number;
  readonly bakeCheck: number;
  readonly chunks: readonly ArrayBuffer[];
  /** `request`: asked for by the host; `dropped`: the frame encoder lost strokes, so the view must resync. */
  readonly reason: "request" | "dropped";
}

// ---- worker -> main -----------------------------------------------------------------------------------------------

export type RestoredFrom = "none" | "local" | "memory";

/** Worker-side measurements (E13/E14 evidence). Times in ms. */
export interface SimWorkerStats {
  readonly tick: number;
  readonly ticks: number;
  readonly tickP50Ms: number;
  readonly tickP95Ms: number;
  readonly tickMaxMs: number;
  readonly ticksDropped: number;
  readonly framesSent: number;
  readonly framesSkippedNoBuffer: number;
  readonly frameBytesP95: number;
  readonly strokesDropped: number;
  readonly inputsConsumed: number;
  readonly inputsSubstituted: number;
  readonly inputsStarved: number;
  readonly inputsDoubleStepped: number;
  readonly inputsDropped: number;
  readonly checkpoints: number;
  readonly checkpointP95Ms: number;
  /**
   * The part of a checkpoint that runs between two ticks on the worker thread: sim capture plus dust chunk encode.
   * (Compression and the IndexedDB write run after it and never hold a tick.)
   */
  readonly checkpointCaptureP95Ms: number;
  readonly checkpointCaptureMaxMs: number;
  readonly checkpointCaptureLastMs: number;
  /** Dust chunk rows written by checkpoints, their uncompressed bytes, and rows over the upload size limit. */
  readonly dustChunksWritten: number;
  readonly dustRawBytesWritten: number;
  readonly dustChunksOversize: number;
  /** Dust restore of this boot: chunks installed / rejected, plots with a ledger / Polished, repaired records. */
  readonly dustRestoreChunks: number;
  readonly dustRestoreRejected: number;
  readonly dustRestoreLedgers: number;
  readonly dustRestorePolished: number;
  readonly dustRestoreRepairs: number;
  /** Total time, number of slices and the longest slice of that restore (budget DUST_RESTORE_SLICE_BUDGET_MS). */
  readonly dustRestoreMs: number;
  readonly dustRestoreSlices: number;
  readonly dustRestoreSliceMaxMs: number;
  /** Ledgers in use, and how often the ledger pool grew during play (0 = no allocation on the tick path). */
  readonly ledgers: number;
  readonly ledgerPoolGrowths: number;
  /** Plots that became Opened / Polished since boot (the sim's counters; each Polished plot paid its Stamp). */
  readonly plotsOpened: number;
  readonly plotsPolished: number;
}

export interface CheckpointReply {
  readonly t: "ckpt";
  readonly id: number;
  readonly meta: LocalCheckpointMeta | null;
  readonly reason: LocalCheckpointReason;
  readonly error: string | null;
  /** Copy of the stored bytes when the worker has no IndexedDB (memory store). */
  readonly bytes: ArrayBuffer | null;
  /** Copies of the dust chunk rows written with it (memory store only). */
  readonly dust: DustChunkWrite | null;
}

/**
 * Read-only sim read-outs for the HUD (Hop gauge, Crown Lamp, Plot Card, Desk / Board price quotes) of the own avatar.
 * The worker owns the only MoonRoomSim, so it samples the sim's pure read helpers at most every
 * `READOUT_INTERVAL_MS` and posts this flat message only when a value changed (never on the input or frame path;
 * the worker reuses one object, the main thread copies it into a cache). `plotOpen` is false unless the host asked to
 * inspect (`ro_req.inspecting`) and a plot is in front of the avatar. `quotes[i]` answers `ro_req.itemIds[i]`
 * (`quotePriceLm`: 0 = free handback, -1 = not buyable).
 */
export interface SimReadoutMessage {
  t: "ro";
  /** `ro_req.seq` this sample answers (a sample of an older request is dropped by the host). */
  reqSeq: number;
  /** Own driven vehicle presentation, sampled with the HUD at 10 Hz. */
  vehicleMotion?: {
    tick: number;
    vehicleId: number;
    kindId: string;
    speed01: number;
    load01: number;
    workIntensity01: number;
    /** Running lamps lit. */
    lights?: boolean;
  } | null;
  /** Own vehicle out of the Motor Pool and not being driven (called, parked): chassis point and heading, 10 Hz. */
  parkedVehicle?: { x: number; y: number; z: number; fx: number; fy: number; fz: number } | null;
  /**
   * Every active vehicle (sim store order, at most FLEET_MAX), flat for cheap compare: stride FLEET_STRIDE numbers per
   * vehicle, kind ids in `fleetKinds`. See `FLEET_*` field offsets. Drives the vehicle kit presenter (all five kinds).
   */
  fleet?: number[];
  fleetKinds?: string[];
  /** Every active robot (Sandpiper / Plover / Albatross), flat, stride ROBOT_STRIDE (`ROBOT_*` offsets). */
  robots?: number[];
  /** Roosts (Equipment Card values + position), stride ROOST_STRIDE (`ROOST_*`). */
  roosts?: number[];
  /** Nests, stride NEST_STRIDE (`NEST_*`). */
  nests?: number[];
  /** Technical caps and next prices, `ROBOT_CAPS_*` offsets (length ROBOT_CAPS_LEN, empty before robots exist). */
  robotCaps?: number[];
  /**
   * Logistics (Glide Rails, rail cargo, Puck Formers, Receiving / Field Gates, Railshot sleds), flat; empty while the
   * shift has placed no rail, Former or Field Gate. Strides and offsets: `RAIL_SEG_*`, `RAIL_ITEM_*`, `LOG_GATE_*`,
   * `LOG_FORMER_*`, `LOG_SHOT_*`, `LOG_SUM_*` (positions are moon-centred metres).
   */
  railSegs?: number[];
  railItems?: number[];
  logGates?: number[];
  logFormers?: number[];
  logShots?: number[];
  logSummary?: number[];
  /**
   * Production and power (Bead Kiln, Tile Sinterer, Remote Assay, Sun Sprig / Fan / Heliostat / Night Cell, Power Pole;
   * M2-W7), flat; empty while the shift owns none. `prodStructs`: stride PROD_STRUCT_STRIDE per structure (`PROD_*`),
   * `prodSummary`: PROD_SUM_LEN totals (`PROD_SUM_*`), `prodAssay`: own Remote Assay uplink (`PROD_ASSAY_*`),
   * `prodMaterials`: material ids that `PROD_*_MAT` fields index.
   */
  prodStructs?: number[];
  prodSummary?: number[];
  prodAssay?: number[];
  prodMaterials?: string[];
  /**
   * Assembly Gun structures (decks, gantries, handrails, panels; M2-W8), flat. `bldStructs`: stride BLD_STRUCT_STRIDE per
   * piece (`BLD_*`, building-readout.ts), `bldSummary`: BLD_SUM_LEN totals, `bldPreview`: the ghost preview of the last
   * `build_preview` intent (BLD_PRE_LEN numbers, empty when none).
   */
  bldStructs?: number[];
  bldSummary?: number[];
  bldPreview?: number[];
  /** Shine meter (`SHINE_*` offsets, session-offsets.ts), SHINE_LEN numbers; sampled every read-out. */
  shine?: number[];
  /** Tracked Next Requisition item of the own slot, or null; `req` holds `REQ_*` numbers (empty when none). */
  reqItem?: string | null;
  req?: number[];
  /** Spot Check answer (`SPOT_*`); empty until the first request. */
  spot?: number[];
  /**
   * Co-op roster, ending / Showcase and Locker profile of the own slot (roster-readout.ts). The worker keeps the same
   * object until its content changed, so the sampler's change check is a reference compare.
   */
  social?: SocialMetaMessage | null;
  /** Brightside Program read-out (progression-readout.ts); the worker keeps the same object until content changed. */
  progression?: ProgressionReadout | null;
  /** Survey Punch List feed (survey-readout.ts), ~2 Hz: present only on the message carrying a changed feed; the main thread keeps the last. */
  survey?: SurveyReadout | undefined;
  /** Own seat read-out (sim `VehicleReadout`) while riding any vehicle, else null. */
  ride?: RideReadoutMessage | null;
  /** Motor Pool rows of the own slot (sim `MotorPoolKindRow[]`); the array reference changes only when content did. */
  motorPool?: MotorPoolRowMessage[];
  /** Survey scan of the own avatar in progress (0 .. 1), or -1 when not scanning. */
  surveyScan01?: number;
  /** Suit switches of the own avatar (Ballast Soles, Lowlight Visor, Crown Lamp cycle: 0 off, 1 lamp, 2 visor). */
  suit?: {
    ballastOwned: boolean;
    ballastOn: boolean;
    visorOwned: boolean;
    visorOn: boolean;
    lampMode: number;
    /** Suit power (M4-07; sim `SuitPowerReadout`), copied field by field. */
    power: SuitPowerMessage;
  } | null;
  hopBursts: number;
  hopMax: number;
  hopRecharge01: number;
  lampLevel: number;
  lampSwitchedOn: boolean;
  lampLit: boolean;
  plotOpen: boolean;
  plotId: number;
  plotState: number;
  plotRemainingPct: number;
  plotTerrainId: string | null;
  /** -1 = nobody. */
  plotCreditedSlot: number;
  plotCountsTowardShine: boolean;
  plotShinePctPerPlot: number;
  quotes: number[];
  /** Near Parcels of the Contract: count, collected bit mask (bit k = parcel k), unit directions (x, y, z triples). */
  parcelCount: number;
  parcelMask: number;
  parcelDirs: number[];
  /** Outposts: ids and unit directions (x, y, z triples), home first. */
  outpostIds: string[];
  outpostDirs: number[];
  /** 1 = visited by the shift (Relay Pad eligibility), per outpost, same order as `outpostIds`. */
  outpostVisited: number[];
  /** Landing Apron plots of the home outpost: unit directions (x, y, z triples); fixed after construction. */
  apronDirs: number[];
}

/** Most vehicles in the `fleet` read-out. */
export const FLEET_MAX = 8;
/** Numbers per vehicle in `SimReadoutMessage.fleet`. */
export const FLEET_STRIDE = 18;
export const FLEET_ID = 0;
/** Chassis ground point (moon-centred m) and heading. */
export const FLEET_PX = 1;
export const FLEET_PY = 2;
export const FLEET_PZ = 3;
export const FLEET_FX = 4;
export const FLEET_FY = 5;
export const FLEET_FZ = 6;
export const FLEET_SPEED = 7;
export const FLEET_STEER = 8;
/** Hopper fill 0 .. 1. */
export const FLEET_HOPPER = 9;
/** Cargo load 0 .. 1 (puck-equivalents). */
export const FLEET_CARGO = 10;
/** Hopper tip progress 0 .. 1. */
export const FLEET_TIP = 11;
/** Driver actor slot or -1. */
export const FLEET_DRIVER = 12;
/** Bit 0 lights, 1 intake down, 2 boosting, 3 airborne. */
export const FLEET_FLAGS = 13;
/** Owner actor slot. */
export const FLEET_OWNER = 14;
/** Seat occupancy bit mask (bit k = seat k taken). */
export const FLEET_SEATS = 15;
/** Radial height above ground while airborne (m). */
export const FLEET_HEIGHT = 16;
/** Intake work intensity 0 .. 1 (same rule as `vehicleMotion.workIntensity01`). */
export const FLEET_WORK = 17;

/** Most robots / roosts / nests in the robot read-outs (hard cap 48 robots). */
export const ROBOT_MAX = 48;
export const ROOST_MAX = 24;
export const NEST_MAX = 24;
/** `SimReadoutMessage.robots` layout (ground point is moon-centred metres; altitude only while an Albatross hops). */
export const ROBOT_STRIDE = 14;
export const ROBOT_ID = 0;
/** 0 Sandpiper, 1 Plover, 2 Albatross. */
export const ROBOT_KIND = 1;
export const ROBOT_PX = 2;
export const ROBOT_PY = 3;
export const ROBOT_PZ = 4;
export const ROBOT_FX = 5;
export const ROBOT_FY = 6;
export const ROBOT_FZ = 7;
/** Index into robots.json `states[]`. */
export const ROBOT_STATE = 8;
export const ROBOT_BIN01 = 9;
export const ROBOT_ALT = 10;
/** 1 moving, 2 sweeping, 4 hopping, 8 alert. */
export const ROBOT_FLAGS = 11;
/** Coarse light class: 0 idle, 1 working, 2 charging, 3 full, 4 blocked. */
export const ROBOT_LIGHT = 12;
export const ROBOT_HOP01 = 13;
/** `SimReadoutMessage.roosts` layout. */
export const ROOST_STRIDE = 16;
export const ROOST_ID = 0;
export const ROOST_PLOT = 1;
export const ROOST_KIND = 2;
export const ROOST_STATE = 3;
export const ROOST_STORE = 4;
export const ROOST_STORE_CAP = 5;
export const ROOST_BIN = 6;
export const ROOST_BIN_CAP = 7;
/** 1 uplink on, 2 grounded. */
export const ROOST_FLAGS = 8;
export const ROOST_RESITE_S = 9;
export const ROOST_UPGRADE_LM = 10;
export const ROOST_PX = 11;
export const ROOST_PY = 12;
export const ROOST_PZ = 13;
export const ROOST_PATCH_DONE = 14;
export const ROOST_PATCH_PLOTS = 15;
/** `SimReadoutMessage.nests` layout. */
export const NEST_STRIDE = 9;
export const NEST_ID = 0;
export const NEST_PLOT = 1;
export const NEST_BALES = 2;
export const NEST_CAP = 3;
export const NEST_GROUP_FILL = 4;
/** 1 chute, 2 uplink on. */
export const NEST_FLAGS = 5;
export const NEST_PX = 6;
export const NEST_PY = 7;
export const NEST_PZ = 8;
/** `SimReadoutMessage.robotCaps` layout (-1 price = cannot buy). */
export const ROBOT_CAPS_LEN = 12;
export const ROBOT_CAPS_ROOSTS = 0;
export const ROBOT_CAPS_ROOST_CAP = 1;
export const ROBOT_CAPS_PLOVERS = 2;
export const ROBOT_CAPS_ALBATROSS = 3;
export const ROBOT_CAPS_ALBATROSS_CAP = 4;
export const ROBOT_CAPS_NESTS = 5;
export const ROBOT_CAPS_NESTS_NEEDED = 6;
export const ROBOT_CAPS_HARD_CAP = 7;
export const ROBOT_CAPS_NEXT_ROOST_LM = 8;
export const ROBOT_CAPS_NEXT_ALBATROSS_LM = 9;
export const ROBOT_CAPS_NEST_LM = 10;
export const ROBOT_CAPS_PLOVER_LM = 11;

// ---- Logistics read-outs (M2-W6) -----------------------------------------------------------------------------------

/**
 * Caps of the logistics read-out arrays: the sim's own limits (4096 segments, 8192 item slots). The worker reuses its flat
 * arrays (grown once, truncated with `length`), so the cap only bounds the loop; the 10 Hz message clone scales with the
 * number of live pieces and items actually placed, not with the cap.
 */
export const RAIL_SEG_MAX = 4096;
export const RAIL_ITEM_MAX = 8192;
export const LOG_GATE_MAX = 32;
export const LOG_FORMER_MAX = 32;
export const LOG_SHOT_MAX = 8;

/** `SimReadoutMessage.railSegs`: one Glide Rail piece (sim `RailSegmentReadout`). */
export const RAIL_SEG_STRIDE = 20;
/** Structure id (also the stop-bar smoothing id). */
export const RAIL_SEG_ID = 0;
/** 0 straight, 1 fork, 2 join, 3 stop (production-rails template). */
export const RAIL_SEG_PIECE = 1;
export const RAIL_SEG_PX = 2;
export const RAIL_SEG_PY = 3;
export const RAIL_SEG_PZ = 4;
export const RAIL_SEG_FX = 5;
export const RAIL_SEG_FY = 6;
export const RAIL_SEG_FZ = 7;
export const RAIL_SEG_UX = 8;
export const RAIL_SEG_UY = 9;
export const RAIL_SEG_UZ = 10;
export const RAIL_SEG_LEN = 11;
export const RAIL_SEG_TURN = 12;
export const RAIL_SEG_RISE = 13;
export const RAIL_SEG_OPEN = 14;
/** bit 0 mirrored, bit 1 auto-laid Roost feeder. */
export const RAIL_SEG_FLAGS = 15;
export const RAIL_SEG_FORK = 16;
export const RAIL_SEG_ITEMS = 17;
export const RAIL_SEG_FEEDS0 = 18;
export const RAIL_SEG_FEEDS1 = 19;

/** `SimReadoutMessage.railItems`: one item riding a rail (sim `RailItemReadout`). */
export const RAIL_ITEM_STRIDE = 12;
/** Item slot (stable while the item rides). */
export const RAIL_ITEM_SLOT = 0;
/** 0 dust puck / stack, 1 bale. */
export const RAIL_ITEM_KIND = 1;
export const RAIL_ITEM_PX = 2;
export const RAIL_ITEM_PY = 3;
export const RAIL_ITEM_PZ = 4;
export const RAIL_ITEM_FX = 5;
export const RAIL_ITEM_FY = 6;
export const RAIL_ITEM_FZ = 7;
export const RAIL_ITEM_UX = 8;
export const RAIL_ITEM_UY = 9;
export const RAIL_ITEM_UZ = 10;
export const RAIL_ITEM_SPAWN = 11;

/** `SimReadoutMessage.logGates`: Receiving / Field Gate rail load (sim `GateReadout`). */
export const LOG_GATE_STRIDE = 12;
export const LOG_GATE_ID = 0;
/** bit 0 Field Gate, bit 1 overloaded. */
export const LOG_GATE_FLAGS = 1;
export const LOG_GATE_INPUTS = 2;
export const LOG_GATE_USED = 3;
export const LOG_GATE_LOAD01 = 4;
export const LOG_GATE_RS_GRAMS = 5;
export const LOG_GATE_RS_EVERY = 6;
export const LOG_GATE_DELIVERED = 7;
export const LOG_GATE_PX = 8;
export const LOG_GATE_PY = 9;
export const LOG_GATE_PZ = 10;
export const LOG_GATE_FACES = 11;

/** `SimReadoutMessage.logFormers`: Puck Former (sim `FormerReadout`). */
export const LOG_FORMER_STRIDE = 14;
export const LOG_FORMER_ID = 0;
/** 0 idle, 1 running, 2 output_full, 3 off. */
export const LOG_FORMER_STATE = 1;
export const LOG_FORMER_BUF = 2;
export const LOG_FORMER_BUF_CAP = 3;
export const LOG_FORMER_PROGRESS = 4;
/** bit 0 linked to a rail, bit 1 enabled. */
export const LOG_FORMER_FLAGS = 5;
export const LOG_FORMER_POURING = 6;
export const LOG_FORMER_PX = 7;
export const LOG_FORMER_PY = 8;
export const LOG_FORMER_PZ = 9;
export const LOG_FORMER_FX = 10;
export const LOG_FORMER_FY = 11;
export const LOG_FORMER_FZ = 12;

/** `SimReadoutMessage.logShots`: Railshot sled (sim `RailshotReadout`). */
export const LOG_SHOT_STRIDE = 12;
export const LOG_SHOT_SLOT = 0;
/** bit 0 Field Gate launcher. */
export const LOG_SHOT_FLAGS = 1;
export const LOG_SHOT_LAUNCHER = 2;
/** 0 charging, 1 flight, 2 away. */
export const LOG_SHOT_PHASE = 3;
export const LOG_SHOT_T01 = 4;
export const LOG_SHOT_KG = 5;
export const LOG_SHOT_VALUE = 6;
export const LOG_SHOT_X = 7;
export const LOG_SHOT_Y = 8;
export const LOG_SHOT_Z = 9;

/** `SimReadoutMessage.logSummary` (sim `LogisticsSummaryReadout`). */
export const LOG_SUM_LEN = 17;
/** Per rail item kind (puck, stack, bale): items in flight at 11..13, kg delivered at 14..16. */
export const LOG_SUM_KIND_ITEMS = 11;
export const LOG_SUM_KIND_KG = 14;
export const LOG_SUM_SEGMENTS = 0;
export const LOG_SUM_ITEMS = 1;
export const LOG_SUM_DELIVERED_KG = 2;
export const LOG_SUM_RAILSHOT_KG = 3;
export const LOG_SUM_RAILSHOT_NEXT_KG = 4;
export const LOG_SUM_SHOTS = 5;
export const LOG_SUM_SHIPPED_KG = 6;
export const LOG_SUM_SHIPPED_LM = 7;
export const LOG_SUM_ALLOWANCE_LM = 8;
export const LOG_SUM_FORMERS = 9;
export const LOG_SUM_FIELD_GATES = 10;

// ---- Production / power read-outs (M2-W7) --------------------------------------------------------------------------

/** Sim `viewKind` -> `PROD_KIND` code (index into this list). */
export const PROD_KIND_IDS = [
  "bead_kiln",
  "tile_sinterer",
  "remote_assay",
  "sun_sprig",
  "sun_fan",
  "heliostat",
  "night_cell",
  "power_pole",
] as const;
/** `PROD_ROLE` codes. */
export const PROD_ROLE_IDS = ["machine", "assay", "source", "storage", "relay"] as const;
/** `PROD_VIEWMODE` codes (production-views modes). */
export const PROD_VIEWMODE_IDS = ["active", "idle", "blocked", "unpowered"] as const;
export const PROD_STRUCT_MAX = 96;

/** `SimReadoutMessage.prodStructs`: one machine / power piece (sim `ProductionStructureReadout`). */
export const PROD_STRUCT_STRIDE = 32;
export const PROD_ID = 0;
export const PROD_KIND = 1;
export const PROD_ROLE = 2;
export const PROD_PX = 3;
export const PROD_PY = 4;
export const PROD_PZ = 5;
export const PROD_FX = 6;
export const PROD_FY = 7;
export const PROD_FZ = 8;
export const PROD_WIDTH = 9;
export const PROD_DEPTH = 10;
/** Index into the shared MACHINE_STATES. */
export const PROD_STATE = 11;
export const PROD_VIEWMODE = 12;
/** Batch / uplink progress 0..1 (-1 = free-run). */
export const PROD_PROGRESS = 13;
export const PROD_POWER01 = 14;
/** bit 0 enabled. */
export const PROD_FLAGS = 15;
export const PROD_GRID = 16;
export const PROD_KW = 17;
export const PROD_STORED_KWH = 18;
export const PROD_CAP_KWH = 19;
export const PROD_RADIUS = 20;
export const PROD_INPUT_FILL01 = 21;
export const PROD_OUTPUT_G = 22;
export const PROD_STACK = 23;
/** Index into sim PRODUCTION_STATUS_IDS (`PROD_STATUS_IDS` here). */
export const PROD_STATUS = 24;
export const PROD_NEED_KW = 25;
export const PROD_HAVE_KW = 26;
export const PROD_MINUTES = 27;
/** Index into `prodMaterials`, or -1. */
export const PROD_STATUS_MAT = 28;
export const PROD_OUT_MAT = 29;

/** Mirror of the sim's PRODUCTION_STATUS_IDS (the worker maps by name, never by position drift). */
export const PROD_STATUS_IDS = [
  "ok",
  "off",
  "no_power_source",
  "needs_power",
  "low_power",
  "hopper_empty",
  "needs_material",
  "output_full",
  "cell_empty_soon",
  "night",
  "charging",
  "discharging",
  "storage_full",
  "storage_empty",
  "relay_idle",
  "uplink",
] as const;

/** `SimReadoutMessage.prodSummary` (sim `ProductionSummaryReadout`). */
export const PROD_SUM_LEN = 11;
export const PROD_SUM_MACHINES = 0;
export const PROD_SUM_MACHINE_CAP = 1;
export const PROD_SUM_NODES = 2;
export const PROD_SUM_GRIDS = 3;
export const PROD_SUM_PRODUCTION_KW = 4;
export const PROD_SUM_DEMAND_KW = 5;
export const PROD_SUM_STORED_KWH = 6;
export const PROD_SUM_STORAGE_CAP_KWH = 7;
export const PROD_SUM_ASSAYS = 8;
export const PROD_SUM_SOLAR_FIXED01 = 9;
export const PROD_SUM_SUN_ELEV_DEG = 10;

/** `SimReadoutMessage.prodAssay` (sim `RemoteAssayReadout` of the own slot). */
export const PROD_ASSAY_LEN = 5;
export const PROD_ASSAY_ACTIVE = 0;
export const PROD_ASSAY_PROGRESS = 1;
export const PROD_ASSAY_HELD_G = 2;
export const PROD_ASSAY_COOLDOWN_S = 3;
export const PROD_ASSAY_AVAILABLE = 4;

/** Own seat read-out across the boundary (the sim's `VehicleReadout`). */
/** Suit power of the own avatar (sim `SuitPowerReadout` fields). */
export interface SuitPowerMessage {
  enabled: boolean;
  power01: number;
  pct: number;
  warnLevel: number;
  brownout: boolean;
  charging: boolean;
}

export interface RideReadoutMessage {
  vehicleId: number;
  kindId: string;
  seat: number;
  driver: boolean;
  seatCount: number;
  occupied: number;
  ride: number;
  head: number;
  cargoUnits: number;
  cargoCapacity: number;
  cargo01: number;
  hopper01: number;
  hopperGrams: number;
  payloadGrams: number;
  widthM: number;
  boost01: number;
  speed01: number;
  /** Board / upgrade modifiers of the vehicle (1 = standard) and the hopper tip time in seconds. */
  tripTimeMult: number;
  unloadTimeMult: number;
  tipS: number;
}

export interface MotorPoolLineRowMessage {
  lineId: string;
  itemId: string;
  level: number;
  maxLevel: number;
  priceLm: number;
}

export interface MotorPoolRowMessage {
  kindId: string;
  tier: number;
  offered: boolean;
  copies: number;
  priceLm: number;
  outIndex: number;
  lines: MotorPoolLineRowMessage[];
}

/** Worker sampling period of the read-outs (ms): 10 Hz. */
export const READOUT_INTERVAL_MS = 100;

export type FromWorkerControl =
  | { readonly t: "state"; readonly state: RoomHostState }
  | {
      readonly t: "ready";
      readonly tick: number;
      readonly simTickHz: number;
      readonly generation: number;
      readonly restoredFrom: RestoredFrom;
      readonly storeKind: "indexeddb" | "memory";
    }
  | { readonly t: "ev"; readonly list: readonly RoomSimEvent[] }
  | { readonly t: "ss"; readonly view: ShiftStateView }
  | CheckpointReply
  | { readonly t: "stats"; readonly stats: SimWorkerStats }
  | { readonly t: "warn"; readonly warning: SaveStorageWarning }
  /**
   * The stored save could not be restored (corrupt, unsupported or rejected by the sim) and the game started fresh;
   * or (reason starts with "dust chunks") the save was restored but some dust chunks were unreadable and their plots
   * are untouched again.
   */
  | { readonly t: "restore_failed"; readonly reason: string }
  /** `hash`: sim state hash; `dustHash`: `WorldDustLedger.worldHash()` (every ledger and Polished plot). */
  | { readonly t: "hash"; readonly id: number; readonly tick: number; readonly hash: number; readonly dustHash: number }
  | { readonly t: "closed"; readonly id: number }
  | DustStateMessage
  | SimReadoutMessage
  | { readonly t: "fatal"; readonly message: string };

/** Minimal endpoint both sides talk through (a Worker, a DedicatedWorkerGlobalScope or a MessagePort). */
export interface SimHostEndpoint {
  postMessage(message: unknown, transfer: Transferable[]): void;
}
