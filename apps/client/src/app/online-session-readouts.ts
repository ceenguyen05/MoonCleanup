// Session read-outs of an online (remote) room: Shine meter, Next Requisition tracker, Spot Check and the co-op roster feed
// (the online twin of sim-host/session-readout.ts and sim-host/roster-readout.ts). LAZY CHUNK: only online-readouts.ts
// imports this file, so Solo never bundles, constructs or pumps it.
//
// Built from what the shared Schema (`ShiftState`) and the validated `sim_events` already carry:
// - Shine: numerator `shinePolished` (Polished + Empty), total = plot grid count, milestones from the same table the sim
//   builds (`SimConfig.shineMilestonesFrac`, whole plots, integer ppm maths). The per-contributor split counts
//   Schema `shineCredited` map (whole shift, fed from the sim's `shineReadout().creditedPlots`); a server without that
//   field falls back to `plot.polished` events (`creditedSlot` / `credit: "flock"`) seen since join, where plots polished
//   earlier stay "unattributed" (the HUD still shows the shared percentage).
// - Next Requisition: the server's sim tracks the own seat (`set_tracked`) and sends `requisition_state` (its own quote)
//   on change plus the `requisition.progress` pings (to this seat only). Until a state for the tracked item arrives the
//   Desk price from the shine feed (`setTracked`, `setPrice`) stands in; funding = Schema `walletLumens` / price, ping
//   step from `requisitionPingFracs`.
// - Spot Check: the same pure BFS the sim runs (`spotCheckNearest`) over the dust mirror's plot-state ledger from the own
//   predicted pose; tracked at read-out cadence until the plot is no longer Grimy / Opened.
// - Roster (`social`): Schema `players` (slot, name, role, tenure, connected, afk) and `permissions`, plus the plot under
//   the own avatar and the Albatross flag from `robotCounts`, plus Clean-up Orders, Incident Reports, Service Calls,
//   Showcase flags and ending phase from the appended Schema fields (`schemaEnding` marks that they are real). Still not in
//   the Schema (Locker profile, certifications, Tenure XP, Beacon Run bests, "has seen the ending") stay neutral and the
//   message is marked `online`, so the feed does not overwrite the Locker / bests / skippable the event feed drives.
//
// Allocation: the arrays are fixed and written in place; per Schema patch the only work is a field compare, and the
// roster message is rebuilt (rare) only when a compared field changed.

import {
  ENDING_VIEW_PHASES,
  PlotState,
  STROKE_PLAYER_ACTOR_SLOT_MAX,
  type ContractRole,
  type ProgressionStatePayload,
  type RequisitionStatePayload,
  type EndingViewPhase,
  type PlotGrid,
  type PlotId,
} from "@moon-cleanup/shared";
import type { ProgressionReadout } from "../ui/progression/progression-model";
import { readoutFromBoard, type BeaconRunReadout } from "../ui/beacon-run/beacon-run-readout";
import type { BreakRoomReadout } from "../ui/break-room/break-room-readout";
import type { MotorPoolRowInput } from "../ui/motorpool/motorpool-model";
import { SpotCheckReadout, SpotCheckScratch, spotCheckNearest, type SimConfig } from "@moon-cleanup/sim";
import {
  REQ_AFFORDABLE,
  REQ_FUNDED01,
  REQ_FUNDED_PCT,
  REQ_LAST_PING_PCT,
  REQ_LEN,
  REQ_PRICE,
  SHINE_CONTRIBUTORS,
  SHINE_CREDITED0,
  SHINE_LEN,
  SHINE_MILESTONE_PCT,
  SHINE_NEXT_PCT,
  SHINE_NEXT_PLOTS,
  SHINE_PCT,
  SHINE_PCT_PER_PLOT,
  SHINE_PLOTS,
  SHINE_PROGRESS01,
  SHINE_TO_NEXT,
  SHINE_TOTAL,
  SHINE_UNATTRIBUTED,
  SPOT_DIST,
  SPOT_LEN,
  SPOT_PLOT,
  SPOT_RANGE,
  SPOT_SEQ,
  SPOT_STATE,
  SPOT_STATUS,
  SPOT_STATUS_DONE,
  SPOT_STATUS_NONE,
  SPOT_STATUS_TRACKING,
  SPOT_X,
  SPOT_Y,
  SPOT_Z,
} from "../sim-host/session-offsets";
import type { SocialMemberMessage, SocialMetaMessage } from "../sim-host/roster-readout";

/** Player rows tracked (Schema `players` cap). */
const ROWS = 16;
/** Real players per room that can hold Shine credit (the flock takes the contributor after them). */
const CREDIT_SLOTS = SHINE_CONTRIBUTORS - 1;
/** Spot Check is re-evaluated at most this often (the shine feed reads it every 100 ms). */
const SPOT_MIN_MS = 80;

/** What the read-outs need of the open room. */
export interface OnlineSessionDeps {
  readonly config: SimConfig;
  readonly grid: PlotGrid;
  /** Plot-state ledger of the dust mirror (`WorldDustLedger.state`, PlotState code per plot). */
  readonly plotState: () => ArrayLike<number>;
  /** Own predicted avatar position (any scale from the Moon centre), or null before the first authoritative Self. */
  readonly pose: () => { readonly px: number; readonly py: number; readonly pz: number } | null;
  readonly now: () => number;
}

interface Row {
  present: boolean;
  gen: number;
  playerId: string;
  name: string;
  role: ContractRole;
  tenure: number;
  connected: boolean;
  afk: boolean;
}

type Rec = Readonly<Record<string, unknown>>;

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null;
}

function intIn(v: unknown, max: number, fallback: number): number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : fallback;
}

/** Visits a Schema container (reflected MapSchema / ArraySchema, plain Map, array or record), at most `cap` values. */
function eachValue(v: unknown, cap: number, visit: (value: unknown, key: string) => void): void {
  if (!isRec(v)) return;
  let n = 0;
  const fe = (v as { forEach?: unknown }).forEach;
  if (typeof fe === "function") {
    (fe as (cb: (value: unknown, key: unknown) => void) => void).call(v, (value, key) => {
      if (n++ < cap) visit(value, String(key));
    });
    return;
  }
  for (const key of Object.keys(v)) if (n++ < cap) visit(v[key], key);
}

function sameNums(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const ROLES: readonly ContractRole[] = ["holder", "supervisor", "staff", "temp"];

export class OnlineSessionReadouts {
  // ---- Shine -----------------------------------------------------------------------------------------------------
  private readonly shineArr: number[] = new Array<number>(SHINE_LEN).fill(0);
  private shineReady = false;
  private shinePlots = 0;
  private readonly thresholds: number[] = [];
  private readonly pcts: number[] = [];
  /** Event-counted credit (fallback for a server without `shineCredited`; since join only). */
  private readonly credited = new Uint32Array(SHINE_CONTRIBUTORS);
  /** Authoritative credit from the Schema `shineCredited` map (whole shift); used once the field has been seen. */
  private readonly schemaCredited = new Uint32Array(SHINE_CONTRIBUTORS);
  private readonly creditScratch = new Uint32Array(SHINE_CONTRIBUTORS);
  private creditFromSchema = false;
  // ---- Requisition -----------------------------------------------------------------------------------------------
  private tracked: string | null = null;
  private price = -1;
  /** Server tracker state of the own seat (`requisition_state`), null until one arrives for the tracked item. */
  private serverReq: RequisitionStatePayload | null = null;
  private wallet = 0;
  private readonly reqArr: number[] = [];
  // ---- Brightside Program (`progression_state`) ------------------------------------------------------------------
  private progressionReadout: ProgressionReadout | null = null;
  private progressionRev = 0;
  /** Beacon Run records from the last `beacon_run_board` (own rows by profile name + room best + board rows). */
  private beaconRunReadout: BeaconRunReadout | undefined = undefined;
  /** Break Room boards from the last `puck_toss_board` / `notice_board` (Puck Toss board + pinned notices). */
  private breakRoomBoard: BreakRoomReadout["board"] = undefined;
  private breakRoomNotices: BreakRoomReadout["notices"] = undefined;
  private breakRoomReadout: BreakRoomReadout | undefined = undefined;
  /** Motor Pool quotes of the own seat (`progression_state.motorPool`); identity changes only when the content does. */
  private motorPoolRows: readonly MotorPoolRowInput[] | null = null;
  private motorPoolKey = "";
  private readonly progressionListeners = new Set<() => void>();
  // ---- Spot Check ------------------------------------------------------------------------------------------------
  private readonly spotArr: number[] = [];
  private readonly spotOut = new SpotCheckReadout();
  private readonly spotScratch = new SpotCheckScratch();
  private spotSeq = 0;
  private spotWantQuery = false;
  private spotPlot = -1;
  private spotStatus = 0;
  private spotState = 0;
  private spotDist = 0;
  private spotX = 0;
  private spotY = 1;
  private spotZ = 0;
  private spotRangeM: number;
  private lastSpotMs = Number.NEGATIVE_INFINITY;
  // ---- Roster ----------------------------------------------------------------------------------------------------
  private readonly rows: Row[] = [];
  private gen = 0;
  private ownSlot = -1;
  private permBuild = false;
  private permSpend = false;
  private permDrive = false;
  private albatross = false;
  private hereId = -1;
  private hintPlot = 0;
  // Roster extras and ending, from the Schema (cleanupOrders, incidentReports, serviceCallsLeft, ending*, showcaseOpen).
  private extrasSeen = false;
  /** Open Clean-up Orders, flat [plotId, flaggedBySlot, progress 0..100] triples (scratch swapped on change). */
  private orders: number[] = [];
  private ordersScratch: number[] = [];
  /** Incident Reports: flat [reportId, structuresReverted] pairs and the author names. */
  private incNums: number[] = [];
  private incNumsScratch: number[] = [];
  private incNames: string[] = [];
  private incNamesScratch: string[] = [];
  private serviceCallsLeft = 0;
  private endingPhase: EndingViewPhase = "none";
  private endingElapsedS = 0;
  private showcaseOpen = false;
  private beaconPoints = 0;
  private dirty = true;
  private rev = 0;
  private message: SocialMetaMessage | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly dir = { x: 0, y: 1, z: 0 };
  /** Stats: Schema states folded, `plot.polished` credits counted, roster messages rebuilt. */
  readonly stats = { states: 0, credits: 0, rosterRebuilds: 0 };

  constructor(private readonly deps: OnlineSessionDeps) {
    this.spotRangeM = deps.config.spotCheckBaseRangeM;
    for (let i = 0; i < ROWS; i++) {
      this.rows.push({
        present: false,
        gen: 0,
        playerId: "",
        name: "",
        role: "staff",
        tenure: 0,
        connected: false,
        afk: false,
      });
    }
    this.buildMilestones(deps.grid.count);
  }

  /** The sim's milestone table (`buildShineMilestones`): whole plots per fraction (ppm maths), 100 % at the full count. */
  private buildMilestones(total: number): void {
    for (const frac of this.deps.config.shineMilestonesFrac) {
      const pct = Math.round(frac * 100);
      if (pct >= 100) continue;
      const ppm = Math.round(frac * 1_000_000);
      this.thresholds.push(Math.max(1, Math.floor((ppm * total + 999_999) / 1_000_000)));
      this.pcts.push(pct);
    }
    this.thresholds.push(total);
    this.pcts.push(100);
  }

  // ---- inputs ----------------------------------------------------------------------------------------------------

  /** Own roster slot as last set (-1 unknown). */
  get selfSlot(): number {
    return this.ownSlot;
  }

  /** Own roster slot (-1 unknown): from the RemoteRoomHost's roster lookup. */
  setOwnSlot(slot: number): void {
    if (slot === this.ownSlot) return;
    this.ownSlot = slot;
    this.dirty = true;
    this.publish();
  }

  /** One decoded Schema state (first full state included). */
  noteState(state: unknown): void {
    if (!isRec(state)) return;
    this.stats.states++;
    const polished = intIn(state["shinePolished"], 0xffff_ffff, this.shinePlots);
    const creditChanged = this.foldCredit(state["shineCredited"]);
    if (!this.shineReady || polished !== this.shinePlots || creditChanged) {
      this.shinePlots = polished;
      this.fillShine();
    }
    const w = state["walletLumens"];
    const wallet = typeof w === "number" && Number.isFinite(w) ? Math.max(0, w) : this.wallet;
    if (wallet !== this.wallet) {
      this.wallet = wallet;
      this.fillReq();
    }
    this.foldPlayers(state["players"]);
    const perm = state["permissions"];
    if (isRec(perm)) {
      const b = perm["tempCanBuild"] === true;
      const s = perm["tempCanSpendShared"] === true;
      const d = perm["tempCanDriveShared"] === true;
      if (b !== this.permBuild || s !== this.permSpend || d !== this.permDrive) {
        this.permBuild = b;
        this.permSpend = s;
        this.permDrive = d;
        this.dirty = true;
      }
    }
    let albatross = false;
    eachValue(state["robotCounts"], 16, (value, key) => {
      if (key.includes("albatross") && typeof value === "number" && value > 0) albatross = true;
    });
    if (albatross !== this.albatross) {
      this.albatross = albatross;
      this.dirty = true;
    }
    this.foldExtras(state);
    this.foldHere();
    this.publish();
  }

  /** `shineCredited` map ("0".."5" slot, "6" flock; absent key = 0). True when the credit table changed. */
  private foldCredit(map: unknown): boolean {
    if (!isRec(map)) return false;
    const next = this.creditScratch;
    next.fill(0);
    eachValue(map, SHINE_CONTRIBUTORS, (value, key) => {
      const c = Number(key);
      if (Number.isInteger(c) && c >= 0 && c < SHINE_CONTRIBUTORS && typeof value === "number" && value >= 0) {
        next[c] = value >>> 0;
      }
    });
    let changed = !this.creditFromSchema;
    for (let c = 0; c < SHINE_CONTRIBUTORS; c++) {
      if (next[c] !== this.schemaCredited[c]) {
        this.schemaCredited[c] = next[c]!;
        changed = true;
      }
    }
    this.creditFromSchema = true;
    return changed;
  }

  /** Clean-up Orders, Incident Reports, Service Calls and the ending / Showcase flags (all change rarely). */
  private foldExtras(state: Rec): void {
    const phaseRaw = state["endingPhase"];
    // Servers without the read-out fields never send `endingPhase`: keep the neutral values and the `online` roster only.
    if (typeof phaseRaw !== "string") return;
    if (!this.extrasSeen) {
      this.extrasSeen = true;
      this.dirty = true;
    }
    const phase = (ENDING_VIEW_PHASES as readonly string[]).includes(phaseRaw) ? (phaseRaw as EndingViewPhase) : "none";
    if (phase !== this.endingPhase) {
      this.endingPhase = phase;
      this.dirty = true;
    }
    const el = state["endingElapsedS"];
    // Elapsed is only a resync anchor: it rides along with the next rebuild and never forces one by itself.
    if (typeof el === "number" && Number.isFinite(el) && el >= 0) this.endingElapsedS = el;
    const open = state["showcaseOpen"] === true;
    if (open !== this.showcaseOpen) {
      this.showcaseOpen = open;
      this.dirty = true;
    }
    const points = intIn(state["beaconPoints"], 0xffff_ffff, this.beaconPoints);
    if (points !== this.beaconPoints) {
      this.beaconPoints = points;
      this.dirty = true;
    }
    const calls = intIn(state["serviceCallsLeft"], 255, this.serviceCallsLeft);
    if (calls !== this.serviceCallsLeft) {
      this.serviceCallsLeft = calls;
      this.dirty = true;
    }

    const ord = this.ordersScratch;
    ord.length = 0;
    eachValue(state["cleanupOrders"], 32, (row) => {
      if (!isRec(row)) return;
      ord.push(
        intIn(row["plotId"], 0xffff_ffff, 0),
        intIn(row["flaggedBySlot"], 255, 0),
        intIn(row["serviceProgress"], 100, 0),
      );
    });
    if (!sameNums(ord, this.orders)) {
      this.ordersScratch = this.orders;
      this.orders = ord;
      this.dirty = true;
    }

    const nums = this.incNumsScratch;
    const names = this.incNamesScratch;
    nums.length = 0;
    names.length = 0;
    eachValue(state["incidentReports"], 64, (row) => {
      if (!isRec(row)) return;
      nums.push(intIn(row["reportId"], 0xffff_ffff, 0), intIn(row["structuresReverted"], 0xffff_ffff, 0));
      names.push(typeof row["authorName"] === "string" ? row["authorName"] : "");
    });
    if (!sameNums(nums, this.incNums) || !sameStrings(names, this.incNames)) {
      this.incNumsScratch = this.incNums;
      this.incNums = nums;
      this.incNamesScratch = this.incNames;
      this.incNames = names;
      this.dirty = true;
    }
  }

  /** One validated `sim_events` batch: `plot.polished` credits feed the Shine split (since join only). */
  noteEvents(events: readonly { readonly name: string; readonly payload: Rec }[]): void {
    if (this.creditFromSchema) return; // the Schema `shineCredited` map is authoritative (whole shift, not since join)
    let any = false;
    for (const e of events) {
      if (e.name !== "plot.polished") continue;
      const p = e.payload;
      const slot = p["creditedSlot"];
      if (typeof slot === "number" && Number.isInteger(slot) && slot >= 0 && slot < CREDIT_SLOTS)
        this.credited[slot]!++;
      else if (p["credit"] === "flock") this.credited[CREDIT_SLOTS]!++;
      else continue;
      this.stats.credits++;
      any = true;
    }
    if (any) this.fillShine();
  }

  // ---- Shine -----------------------------------------------------------------------------------------------------

  private fillShine(): void {
    const sh = this.shineArr;
    const total = this.deps.grid.count;
    const plots = this.shinePlots;
    const th = this.thresholds;
    let k = 0;
    while (k < th.length && plots >= th[k]!) k++;
    sh[SHINE_PLOTS] = plots;
    sh[SHINE_TOTAL] = total;
    sh[SHINE_PCT] = total > 0 ? (plots / total) * 100 : 0;
    sh[SHINE_PCT_PER_PLOT] = total > 0 ? 100 / total : 0;
    sh[SHINE_MILESTONE_PCT] = k > 0 ? this.pcts[k - 1]! : 0;
    if (k < th.length) {
      const prev = k > 0 ? th[k - 1]! : 0;
      const next = th[k]!;
      sh[SHINE_NEXT_PCT] = this.pcts[k]!;
      sh[SHINE_NEXT_PLOTS] = next;
      sh[SHINE_TO_NEXT] = next - plots;
      sh[SHINE_PROGRESS01] = next > prev ? Math.min(1, Math.max(0, (plots - prev) / (next - prev))) : 1;
    } else {
      sh[SHINE_NEXT_PCT] = 0;
      sh[SHINE_NEXT_PLOTS] = 0;
      sh[SHINE_TO_NEXT] = 0;
      sh[SHINE_PROGRESS01] = 1;
    }
    let sum = 0;
    const credit = this.creditFromSchema ? this.schemaCredited : this.credited;
    for (let c = 0; c < SHINE_CONTRIBUTORS; c++) {
      const n = credit[c]!;
      sh[SHINE_CREDITED0 + c] = n;
      sum += n;
    }
    sh[SHINE_UNATTRIBUTED] = plots > sum ? plots - sum : 0;
    this.shineReady = true;
  }

  /** Flat `SHINE_*` array; undefined before the first Schema state. */
  get shine(): readonly number[] | undefined {
    return this.shineReady ? this.shineArr : undefined;
  }

  // ---- Requisition -----------------------------------------------------------------------------------------------

  /** Tracks `itemId` (null stops). Mirrored to the server by the host (`set_tracked`); its state arrives as `applyServerRequisition`. */
  setTracked(itemId: string | null): void {
    if (itemId === "") itemId = null;
    if (itemId === this.tracked) return;
    this.tracked = itemId;
    this.price = -1;
    if (this.serverReq !== null && this.serverReq.itemId !== itemId) this.serverReq = null;
    this.fillReq();
  }

  /** Current Desk price of the tracked item (<= 0 / unknown: -1). Cheap and idempotent: called every shine-feed pump. */
  setPrice(priceLm: number): void {
    const p = priceLm > 0 && Number.isFinite(priceLm) ? priceLm : -1;
    if (p === this.price) return;
    this.price = p;
    this.fillReq();
  }

  /** Brightside Program read-out of the own seat (the Solo `ProgressionReadout` shape), null until the server sent one. */
  get progression(): ProgressionReadout | null {
    return this.progressionReadout;
  }

  /** Motor Pool rows (the Solo `HostReadouts.motorPool` twin), undefined until the server sent them. */
  get motorPool(): readonly MotorPoolRowInput[] | undefined {
    return this.motorPoolRows ?? undefined;
  }

  subscribeProgression(listener: () => void): () => void {
    this.progressionListeners.add(listener);
    return () => this.progressionListeners.delete(listener);
  }

  /** `progression_state` from the server (already zod-validated by the session): a new read-out object per message. */
  applyServerProgression(p: ProgressionStatePayload): void {
    if (p.motorPool !== undefined) {
      const key = JSON.stringify(p.motorPool);
      if (key !== this.motorPoolKey) {
        this.motorPoolKey = key;
        this.motorPoolRows = p.motorPool;
      }
    }
    this.progressionReadout = {
      rev: ++this.progressionRev,
      slot: p.slot,
      enabled: p.enabled,
      detailed: true,
      state: p.state,
      assay: p.assay,
      coreSampleTotal: p.coreSampleTotal,
      vehicles: p.vehicles,
      machines: p.machines,
      meta: p.meta,
      beaconDirs: p.beaconDirs,
      coreSampleDirs: p.coreSampleDirs,
      beaconRun: this.beaconRunReadout,
      breakRoom: this.breakRoomReadout,
    };
    for (const l of [...this.progressionListeners]) l();
  }

  /**
   * `puck_toss_board` / `notice_board` from the server (already zod-validated): the Break Room section of the progression
   * read-out. Either part may be omitted (keeps the last value of the other). Re-emits the read-out; when none arrived yet the
   * section is kept for the first `progression_state`.
   */
  applyServerBreakRoom(part: Pick<BreakRoomReadout, "board" | "notices">): void {
    if (part.board !== undefined) this.breakRoomBoard = part.board;
    if (part.notices !== undefined) this.breakRoomNotices = part.notices;
    const board = this.breakRoomBoard;
    const notices = this.breakRoomNotices;
    this.breakRoomReadout =
      (board === undefined || board.length === 0) && (notices === undefined || notices.length === 0)
        ? undefined
        : { board, notices };
    const cur = this.progressionReadout;
    if (cur === null) return;
    this.progressionReadout = { ...cur, rev: ++this.progressionRev, breakRoom: this.breakRoomReadout };
    for (const l of [...this.progressionListeners]) l();
  }

  /**
   * `beacon_run_board` from the server (already zod-validated): the picker's own best / room record / board rows. `ownName` is
   * the local profile name (roster `self`). Re-emits the progression read-out (it carries the section); when none arrived yet the
   * section is kept for the first `progression_state`.
   */
  applyServerBeaconBoard(rows: Parameters<typeof readoutFromBoard>[0], ownName: string): void {
    this.beaconRunReadout = readoutFromBoard(rows, ownName);
    const cur = this.progressionReadout;
    if (cur === null) return;
    this.progressionReadout = { ...cur, rev: ++this.progressionRev, beaconRun: this.beaconRunReadout };
    for (const l of [...this.progressionListeners]) l();
  }

  /**
   * `requisition_state` from the server (its tracker of this seat; the sim's own quote incl. Roost growth / Repeat
   * Requisition). Its price replaces the Desk price while it matches the tracked item; funding still follows the Schema
   * wallet so the bar moves with every patch. `itemId: null` (server tracker cleared) drops the server view.
   */
  applyServerRequisition(p: RequisitionStatePayload): void {
    this.serverReq = p.itemId === null ? null : p;
    this.fillReq();
  }

  private fillReq(): void {
    const rq = this.reqArr;
    const srv = this.serverReq;
    const fromServer = srv !== null && srv.itemId === this.tracked && srv.priceLm > 0;
    const price = fromServer ? srv.priceLm : this.price;
    if (this.tracked === null || !(price > 0)) {
      rq.length = 0;
      return;
    }
    const funded = Math.min(1, this.wallet / price);
    const fracs = this.deps.config.requisitionPingFracs;
    let step = 0;
    while (step < fracs.length && this.wallet / price >= fracs[step]!) step++;
    rq[REQ_PRICE] = price;
    rq[REQ_FUNDED01] = funded;
    rq[REQ_FUNDED_PCT] = Math.floor(funded * 100);
    rq[REQ_LAST_PING_PCT] = step > 0 ? Math.round(fracs[step - 1]! * 100) : 0;
    rq[REQ_AFFORDABLE] = this.wallet >= price ? 1 : 0;
    rq.length = REQ_LEN;
  }

  get reqItem(): string | null {
    return this.tracked;
  }

  get req(): readonly number[] {
    return this.reqArr;
  }

  // ---- Spot Check ------------------------------------------------------------------------------------------------

  /** Spot Check range (0 / negative: the base range of the economy table). */
  setSpotRange(rangeM: number): void {
    this.spotRangeM = rangeM > 0 && Number.isFinite(rangeM) ? rangeM : this.deps.config.spotCheckBaseRangeM;
  }

  /** Fresh query at the next read; returns its seq. */
  requestSpot(): number {
    this.spotSeq++;
    this.spotWantQuery = true;
    this.spotPlot = -1;
    this.spotStatus = 0;
    this.lastSpotMs = Number.NEGATIVE_INFINITY;
    return this.spotSeq;
  }

  clearSpot(): void {
    this.spotSeq = 0;
    this.spotWantQuery = false;
    this.spotPlot = -1;
    this.spotArr.length = 0;
  }

  /** Flat `SPOT_*` array, re-evaluated lazily on read (at most every 80 ms); empty while no ping is active. */
  get spot(): readonly number[] {
    this.sampleSpot();
    return this.spotArr;
  }

  private sampleSpot(): void {
    const sp = this.spotArr;
    if (this.spotSeq === 0) {
      sp.length = 0;
      return;
    }
    const now = this.deps.now();
    if (now - this.lastSpotMs < SPOT_MIN_MS && sp.length === SPOT_LEN) return;
    this.lastSpotMs = now;
    const a = this.deps.pose();
    const al = a === null ? 0 : Math.hypot(a.px, a.py, a.pz);
    const grid = this.deps.grid;
    if (this.spotWantQuery) {
      if (a === null || !(al > 0)) {
        // No pose yet: keep the ping pending (the feed sees no answer and waits).
        sp.length = 0;
        return;
      }
      this.spotWantQuery = false;
      const o = this.spotOut;
      if (
        spotCheckNearest(
          grid,
          this.deps.plotState(),
          a.px / al,
          a.py / al,
          a.pz / al,
          this.spotRangeM,
          this.spotScratch,
          o,
        )
      ) {
        this.spotPlot = o.plotId;
        this.spotStatus = SPOT_STATUS_TRACKING;
        this.spotState = o.state;
        this.spotDist = Math.round(o.distanceM);
        this.spotX = o.x;
        this.spotY = o.y;
        this.spotZ = o.z;
      } else {
        this.spotPlot = -1;
        this.spotStatus = SPOT_STATUS_NONE;
        this.spotDist = 0;
      }
    } else if (this.spotPlot >= 0) {
      const st = this.deps.plotState()[this.spotPlot] ?? PlotState.Polished;
      if (st !== PlotState.Grimy && st !== PlotState.Opened) {
        this.spotPlot = -1;
        this.spotStatus = SPOT_STATUS_DONE;
      } else {
        this.spotState = st;
        const d = grid.centerDirection(this.spotPlot as PlotId);
        this.spotX = d.x;
        this.spotY = d.y;
        this.spotZ = d.z;
        if (a !== null && al > 0) {
          const dot = (a.px * d.x + a.py * d.y + a.pz * d.z) / al;
          this.spotDist = Math.round(Math.acos(Math.max(-1, Math.min(1, dot))) * grid.params.radiusM);
        }
      }
    }
    sp[SPOT_SEQ] = this.spotSeq;
    sp[SPOT_STATUS] = this.spotStatus;
    sp[SPOT_PLOT] = this.spotPlot;
    sp[SPOT_STATE] = this.spotState;
    sp[SPOT_DIST] = this.spotDist;
    sp[SPOT_X] = this.spotX;
    sp[SPOT_Y] = this.spotY;
    sp[SPOT_Z] = this.spotZ;
    sp[SPOT_RANGE] = this.spotRangeM;
    sp.length = SPOT_LEN;
  }

  // ---- Roster ----------------------------------------------------------------------------------------------------

  /** Display name of a slot ("" when unknown): the Shine crew list names its rows from here online. */
  slotName(slot: number): string {
    const r = this.rows[slot];
    return r !== undefined && r.present ? r.name : "";
  }

  private foldPlayers(players: unknown): void {
    const gen = ++this.gen;
    const rows = this.rows;
    eachValue(players, ROWS, (p) => {
      if (!isRec(p)) return;
      const slot = intIn(p["slot"], Math.min(ROWS - 1, STROKE_PLAYER_ACTOR_SLOT_MAX), -1);
      if (slot < 0) return;
      const row = rows[slot]!;
      const playerId = typeof p["playerId"] === "string" ? p["playerId"] : "";
      const name = typeof p["displayName"] === "string" ? p["displayName"] : "";
      const roleRaw = typeof p["role"] === "string" ? (p["role"] as ContractRole) : "staff";
      const role = ROLES.includes(roleRaw) ? roleRaw : "staff";
      const tenure = intIn(p["tenureLevel"], 0xffff, 0);
      const connected = p["connected"] === true;
      const afk = p["afk"] === true;
      if (
        !row.present ||
        row.playerId !== playerId ||
        row.name !== name ||
        row.role !== role ||
        row.tenure !== tenure ||
        row.connected !== connected ||
        row.afk !== afk
      ) {
        row.present = true;
        row.playerId = playerId;
        row.name = name;
        row.role = role;
        row.tenure = tenure;
        row.connected = connected;
        row.afk = afk;
        this.dirty = true;
      }
      row.gen = gen;
    });
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      if (row.present && row.gen !== gen) {
        row.present = false;
        this.dirty = true;
      }
    }
  }

  /** Plot under the own avatar (the Plot Card's "here" row). */
  private foldHere(): void {
    const a = this.deps.pose();
    let here = -1;
    if (a !== null) {
      const l = Math.hypot(a.px, a.py, a.pz);
      if (l > 1) {
        const d = this.dir;
        d.x = a.px / l;
        d.y = a.py / l;
        d.z = a.pz / l;
        here = this.deps.grid.plotAt(d, this.hintPlot as PlotId);
        this.hintPlot = here;
      }
    }
    if (here !== this.hereId) {
      this.hereId = here;
      this.dirty = true;
    }
  }

  private publish(): void {
    if (!this.dirty) return;
    if (this.ownSlot < 0) return; // keep dirty: published once the own slot is known
    const members: SocialMemberMessage[] = [];
    for (let slot = 0; slot < this.rows.length; slot++) {
      const r = this.rows[slot]!;
      if (!r.present) continue;
      members.push({
        slot,
        playerId: r.playerId === "" ? null : r.playerId,
        name: r.name,
        role: r.role,
        loaner: null,
        tenureLevel: r.tenure,
        connected: r.connected,
        afk: r.afk,
      });
    }
    if (members.length === 0) return;
    this.dirty = false;
    this.stats.rosterRebuilds++;
    const orders: SocialMetaMessage["orders"] = [];
    let hereFlagged = false;
    for (let i = 0; i + 2 < this.orders.length; i += 3) {
      const plotId = this.orders[i]!;
      if (plotId === this.hereId) hereFlagged = true;
      orders.push({ plotId, flaggedBySlot: this.orders[i + 1]!, serviceProgress01: this.orders[i + 2]! / 100 });
    }
    const incidents: SocialMetaMessage["incidents"] = [];
    for (let i = 0; i < this.incNames.length; i++) {
      incidents.push({
        reportId: this.incNums[2 * i]!,
        authorName: this.incNames[i]!,
        structuresReverted: this.incNums[2 * i + 1]!,
      });
    }
    this.message = {
      rev: ++this.rev,
      online: true,
      slot: this.ownSlot,
      solo: false,
      permissions: {
        tempCanBuild: this.permBuild,
        tempCanSpendShared: this.permSpend,
        tempCanDriveShared: this.permDrive,
      },
      members,
      // Schema read-outs (`cleanupOrders`, `incidentReports`, `serviceCallsLeft`, ending / Showcase): neutral values until
      // a server that sends them is connected (`schemaEnding` false then, so the feed leaves the stores to the events).
      orders,
      incidents,
      serviceCallsLeft: this.serviceCallsLeft,
      albatross: this.albatross,
      hereId: this.hereId,
      hereFlagged: this.hereId >= 0 && hereFlagged,
      endingPhase: this.endingPhase,
      endingElapsedS: this.endingElapsedS,
      // No per-member "has seen the ending" flag in the Schema (profile data): the feed keeps the skippable bit from events.
      endingSkippable: false,
      showcaseOpen: this.showcaseOpen,
      beaconPoints: this.beaconPoints,
      schemaEnding: this.extrasSeen,
      bests: {},
      locker: { owned: [], equipped: null, commendations: 0 },
      // Profile data (certifications, Tenure XP) is not in the Schema: Finisher range stays the base 300 m online.
      finisherCertified: false,
      tenureXp: 0,
      tenureLevel: this.rows[this.ownSlot]?.tenure ?? 0,
    };
    for (const l of [...this.listeners]) l();
  }

  get social(): SocialMetaMessage | null {
    return this.message;
  }

  subscribeSocialMeta(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
