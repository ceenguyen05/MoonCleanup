// Beacon Run time trials (M3-W1-T03; contracts sim/beacon-run, sim/meta-ending `beacon_run_start` / `beacon_run_cancel`,
// events/gameplay-meta `beacon_run.*`). A course is built from the placed Flare Beacons, driven in any vehicle and timed
// by the deterministic sim in ticks (server-timed online: the client only sends the intents). Rewards are cosmetic only:
// Beacon Run points and medals, never Lumens.
//
// Hash-neutral and observational: nothing here feeds the room state hash. Room records ride additive META data keys
// (`bt:`); per-member records are seeded / read back by the host (profile side, later worker).
// Hot path: `step` returns at once while no run is active; an active run costs one dot product per runner per tick and
// allocates only on a gate / finish event.
import type {
  BeaconRunActiveView,
  BeaconRunCancelReason,
  BeaconRunCourseMode,
  BeaconRunMedal,
  BeaconRunRecord,
  EndingTable,
  MetaEndingRejectReason,
  SimEventMap,
  SimEventName,
  Tick,
} from "@moon-cleanup/shared";
import {
  BEACON_COUNT,
  BEACON_RUN_COURSE_MODES,
  BEACON_RUN_MAX_GATES,
  BEACON_RUN_MAX_RECORDS,
  BeaconRunRecordSchema,
  BeaconRunRecordsSchema,
  MAX_PLAYERS_PER_ROOM,
  beaconRunCourseKey,
} from "@moon-cleanup/shared";
import type { BeaconDirReader } from "./course";
import { buildBeaconCourse, courseLegsM } from "./course";

/** Reach of a gate (checkpoint / finish), metres of arc from the beacon. */
export const BEACON_RUN_GATE_RADIUS_M = 15;
/** The runner must start within this arc of the start beacon, metres. */
export const BEACON_RUN_START_RADIUS_M = 30;
/** META data-key prefix of the saved room records (`bt:<courseKey>.<ticks36>.<medal>[.<splits36 joined by '-'>]`). */
export const BEACON_RUN_META_KEY_PREFIX = "bt:";
/** Room records written to META (the best ones by course key order are kept in memory up to BEACON_RUN_MAX_RECORDS). */
export const BEACON_RUN_MAX_SAVED_RECORDS = 16;
const META_KEY_MAX_BYTES = 64;

type BeaconRunDef = EndingTable["showcase"]["beaconRun"];

/** What a Beacon Run needs from the room. */
export interface BeaconRunHost {
  readonly tickHz: number;
  readonly moonRadiusM: number;
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  isPresent(slot: number): boolean;
  /** Vehicle the slot rides (>= 0) or -1. */
  ridingOf(slot: number): number;
  /** Unit direction of the slot's avatar; false when absent. */
  avatarDir(slot: number, out: { x: number; y: number; z: number }): boolean;
  /** Unit direction of a placed Flare Beacon; false when not placed. */
  beaconDirOf: BeaconDirReader;
  /** Reject code while the room may not start runs (ending timeline, Renewal countdown), else null. */
  blockedReason(): MetaEndingRejectReason | null;
  /** Banks cosmetic Beacon Run points (never Lumens). */
  creditPoints(slot: number, points: number): void;
  /** A `leg` finished: keep the M2-W11 per-leg best (ms) in MetaEndingState `beaconRunBests`. */
  legFinished?(from: number, to: number, timeMs: number): void;
  /** True when the room has one member whose personal bests are the room records (Solo). */
  soloRoom?(): boolean;
}

const MODE_CODE: Readonly<Record<BeaconRunCourseMode, number>> = { leg: 0, course: 1, circuit: 2 };
const MEDAL_LETTER: Readonly<Record<BeaconRunMedal, string>> = { gold: "g", silver: "s", bronze: "b", none: "n" };

function medalOfLetter(c: string | undefined): BeaconRunMedal | null {
  return c === "g" ? "gold" : c === "s" ? "silver" : c === "b" ? "bronze" : c === "n" ? "none" : null;
}

export class BeaconRunController {
  /** Records per course key: the room's best runs (saved) and each member's bests (host-seeded). */
  private readonly roomBests = new Map<string, BeaconRunRecord>();
  private readonly memberBests: Map<string, BeaconRunRecord>[] = [];
  /** Finished runs per member this session (DTO `runsFinished`). */
  private readonly finishedCount = new Uint32Array(MAX_PLAYERS_PER_ROOM);

  // Active run per slot (struct of arrays; gate data at slot * BEACON_RUN_MAX_GATES).
  private readonly active = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  private readonly mode = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  private readonly gateCount = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  private readonly nextGate = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  private readonly startTick = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly footTicks = new Uint32Array(MAX_PLAYERS_PER_ROOM);
  private readonly courseM = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly gates = new Int8Array(MAX_PLAYERS_PER_ROOM * BEACON_RUN_MAX_GATES);
  /** Gate directions captured at the start (moving a beacon mid-run never changes a running course). */
  private readonly gateDir = new Float64Array(MAX_PLAYERS_PER_ROOM * BEACON_RUN_MAX_GATES * 3);
  private readonly splits = new Uint32Array(MAX_PLAYERS_PER_ROOM * BEACON_RUN_MAX_GATES);
  private readonly courseKeys: string[] = [];
  private activeCount = 0;

  private readonly scratchGates = new Int8Array(BEACON_RUN_MAX_GATES);
  private readonly scratchLegs = new Float64Array(BEACON_RUN_MAX_GATES);
  private readonly p = { x: 0, y: 1, z: 0 };
  private cosGateR = -2;
  private cosGateRadius = 0;

  constructor(readonly def: BeaconRunDef) {
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      this.memberBests.push(new Map());
      this.courseKeys.push("");
    }
  }

  /** Any run active (the room skips `step` otherwise). */
  get anyActive(): boolean {
    return this.activeCount > 0;
  }

  isRunning(slot: number): boolean {
    return slot >= 0 && slot < MAX_PLAYERS_PER_ROOM && this.active[slot] === 1;
  }

  // ---- Intents ------------------------------------------------------------------------------------------------------

  /** `beacon_run_start`: reject code, or null when the run started (`beacon_run.started` emitted). */
  start(
    actor: number,
    modeIn: BeaconRunCourseMode | undefined,
    from: number,
    to: number,
    tick: number,
    host: BeaconRunHost,
  ): MetaEndingRejectReason | null {
    const mode: BeaconRunCourseMode = modeIn ?? "leg";
    if (!BEACON_RUN_COURSE_MODES.includes(mode)) return "unknown_id";
    if (!(actor >= 0 && actor < MAX_PLAYERS_PER_ROOM) || !host.isPresent(actor)) return "not_in_vehicle";
    const blocked = host.blockedReason();
    if (blocked !== null) return blocked;
    if (this.active[actor] === 1) return "run_active";
    if (host.ridingOf(actor) < 0) return "not_in_vehicle";
    const g = this.scratchGates;
    const n = buildBeaconCourse(mode, from, to, (i) => host.beaconDirOf(i, this.p), g);
    if (typeof n === "string") return n;
    const legs = this.scratchLegs;
    const total = courseLegsM(g, n, (i, o) => host.beaconDirOf(i, o), host.moonRadiusM, legs);
    if (total < 0) return "beacon_not_set";
    for (let k = 0; k + 1 < n; k++) {
      if (legs[k]! < this.def.minLegM) return "leg_too_short";
      if (legs[k]! > this.def.maxLegM) return "leg_too_long";
    }
    // Fair start: the runner stands at the start beacon.
    const p = this.p;
    if (!host.avatarDir(actor, p)) return "not_in_vehicle";
    const sx = p.x;
    const sy = p.y;
    const sz = p.z;
    host.beaconDirOf(g[0]!, p);
    const startDot = sx * p.x + sy * p.y + sz * p.z;
    if (startDot < Math.cos(BEACON_RUN_START_RADIUS_M / host.moonRadiusM)) return "not_at_start";

    const base = actor * BEACON_RUN_MAX_GATES;
    for (let k = 0; k < n; k++) {
      this.gates[base + k] = g[k]!;
      host.beaconDirOf(g[k]!, p);
      this.gateDir[3 * (base + k)] = p.x;
      this.gateDir[3 * (base + k) + 1] = p.y;
      this.gateDir[3 * (base + k) + 2] = p.z;
      this.splits[base + k] = 0;
    }
    const key = beaconRunCourseKey(mode, g, n);
    this.active[actor] = 1;
    this.activeCount++;
    this.mode[actor] = MODE_CODE[mode];
    this.gateCount[actor] = n;
    this.nextGate[actor] = 1;
    this.startTick[actor] = tick;
    this.footTicks[actor] = 0;
    this.courseM[actor] = total;
    this.courseKeys[actor] = key;
    const gatesOut: number[] = [];
    for (let k = 0; k < n; k++) gatesOut.push(g[k]!);
    host.emit("beacon_run.started", {
      tick: tick as Tick,
      actorSlot: actor,
      fromBeacon: g[0]!,
      toBeacon: g[n - 1]!,
      legM: total,
      parTimeS: total / this.def.parSpeedMps,
      mode,
      courseKey: key,
      gates: gatesOut,
      bestTicks: this.personalRecord(actor, key, host)?.bestTicks ?? 0,
      roomBestTicks: this.roomBests.get(key)?.bestTicks ?? 0,
    });
    return null;
  }

  /** `beacon_run_cancel`: reject code, or null when the run was cancelled. */
  cancel(actor: number, tick: number, host: BeaconRunHost): MetaEndingRejectReason | null {
    if (!this.isRunning(actor) || !host.isPresent(actor)) return "no_run";
    this.cancelRun(actor, tick, "requested", host);
    return null;
  }

  /** Cancels every run (ending timeline / Renewal). */
  cancelAll(tick: number, reason: BeaconRunCancelReason, host: BeaconRunHost): void {
    if (this.activeCount === 0) return;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) if (this.active[s] === 1) this.cancelRun(s, tick, reason, host);
  }

  /** A member left: drop the run and their records (the host persisted them through `memberRecords`). */
  removeSlot(slot: number, tick: number, host: BeaconRunHost): void {
    if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM)) return;
    if (this.active[slot] === 1) this.cancelRun(slot, tick, "disconnected", host);
    this.memberBests[slot]!.clear();
    this.finishedCount[slot] = 0;
  }

  private cancelRun(s: number, tick: number, reason: BeaconRunCancelReason, host: BeaconRunHost): void {
    this.active[s] = 0;
    this.activeCount--;
    host.emit("beacon_run.cancelled", { tick: tick as Tick, actorSlot: s, reason });
  }

  // ---- Step ---------------------------------------------------------------------------------------------------------

  step(tick: number, host: BeaconRunHost): void {
    if (this.activeCount === 0) return;
    if (this.cosGateRadius !== host.moonRadiusM) {
      this.cosGateRadius = host.moonRadiusM;
      this.cosGateR = Math.cos(BEACON_RUN_GATE_RADIUS_M / host.moonRadiusM);
    }
    const footLimit =
      this.def.cancelAfterOnFootS > 0 ? Math.max(1, Math.round(this.def.cancelAfterOnFootS * host.tickHz)) : 0;
    const p = this.p;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (this.active[s] !== 1) continue;
      if (!host.isPresent(s)) {
        this.cancelRun(s, tick, "disconnected", host);
        continue;
      }
      if (host.ridingOf(s) < 0) {
        this.footTicks[s]!++;
        if (footLimit > 0 && this.footTicks[s]! >= footLimit) {
          this.cancelRun(s, tick, "left_vehicle", host);
          continue;
        }
      } else this.footTicks[s] = 0;
      if (!host.avatarDir(s, p)) continue;
      const base = s * BEACON_RUN_MAX_GATES;
      const k = this.nextGate[s]!;
      const d = 3 * (base + k);
      const dot = p.x * this.gateDir[d]! + p.y * this.gateDir[d + 1]! + p.z * this.gateDir[d + 2]!;
      if (dot < this.cosGateR) continue;
      this.reachGate(s, k, tick, host);
    }
  }

  private reachGate(s: number, k: number, tick: number, host: BeaconRunHost): void {
    const base = s * BEACON_RUN_MAX_GATES;
    const elapsed = Math.max(1, tick - this.startTick[s]!);
    this.splits[base + k - 1] = Math.min(elapsed, 0xffff_ffff);
    const n = this.gateCount[s]!;
    const key = this.courseKeys[s]!;
    const prior = this.personalRecord(s, key, host);
    if (k + 1 < n) {
      this.nextGate[s] = k + 1;
      const best = prior?.splitTicks[k - 1];
      host.emit("beacon_run.checkpoint", {
        tick: tick as Tick,
        actorSlot: s,
        courseKey: key,
        gate: k,
        beacon: this.gates[base + k]!,
        gatesTotal: n,
        splitTicks: elapsed,
        splitMs: Math.round((elapsed * 1000) / host.tickHz),
        deltaTicks: best === undefined ? null : elapsed - best,
      });
      return;
    }
    this.finish(s, elapsed, prior, tick, host);
  }

  private finish(
    s: number,
    elapsed: number,
    prior: BeaconRunRecord | undefined,
    tick: number,
    host: BeaconRunHost,
  ): void {
    const def = this.def;
    const base = s * BEACON_RUN_MAX_GATES;
    const n = this.gateCount[s]!;
    const key = this.courseKeys[s]!;
    const mode = BEACON_RUN_COURSE_MODES[this.mode[s]!]!;
    const timeTicks = Math.min(elapsed, 0xffff_ffff);
    const timeMs = Math.min(0xffff_ffff, Math.round((timeTicks * 1000) / host.tickHz));
    const parMs = (this.courseM[s]! / def.parSpeedMps) * 1000;
    const m = def.medalParMult;
    const medal: BeaconRunMedal =
      timeMs <= parMs * m.gold
        ? "gold"
        : timeMs <= parMs * m.silver
          ? "silver"
          : timeMs <= parMs * m.bronze
            ? "bronze"
            : "none";
    const points = medal === "none" ? def.points.finish : def.points[medal];
    const gates: number[] = [];
    for (let k = 0; k < n; k++) gates.push(this.gates[base + k]!);
    const splitTicks: number[] = [];
    for (let k = 0; k + 1 < n; k++) splitTicks.push(this.splits[base + k]!);
    const record: BeaconRunRecord = {
      courseKey: key,
      mode,
      gates,
      bestTicks: timeTicks,
      bestMs: timeMs,
      splitTicks,
      medal,
    };
    const personalBest = prior === undefined || timeTicks < prior.bestTicks;
    if (personalBest) this.putMember(s, record);
    const room = this.roomBests.get(key);
    const roomRecord = room === undefined || timeTicks < room.bestTicks;
    if (roomRecord) this.putRoom(record);
    if (this.finishedCount[s]! < 0xffff_ffff) this.finishedCount[s]!++;
    this.active[s] = 0;
    this.activeCount--;
    if (points > 0) host.creditPoints(s, points);
    if (mode === "leg") host.legFinished?.(gates[0]!, gates[n - 1]!, timeMs);
    host.emit("beacon_run.finished", {
      tick: tick as Tick,
      actorSlot: s,
      fromBeacon: gates[0]!,
      toBeacon: gates[n - 1]!,
      timeMs,
      medal,
      trickPoints: 0,
      points,
      personalBest,
      timeTicks,
      courseKey: key,
      mode,
      splitTicks,
      roomRecord,
    });
  }

  private personalRecord(s: number, key: string, host: BeaconRunHost): BeaconRunRecord | undefined {
    return this.memberBests[s]!.get(key) ?? (host.soloRoom?.() === true ? this.roomBests.get(key) : undefined);
  }

  private putMember(s: number, r: BeaconRunRecord): void {
    const map = this.memberBests[s]!;
    if (!map.has(r.courseKey) && map.size >= BEACON_RUN_MAX_RECORDS) return;
    map.set(r.courseKey, r);
  }

  private putRoom(r: BeaconRunRecord): void {
    if (!this.roomBests.has(r.courseKey) && this.roomBests.size >= BEACON_RUN_MAX_RECORDS) return;
    this.roomBests.set(r.courseKey, r);
  }

  // ---- Readouts / records -------------------------------------------------------------------------------------------

  /** Active run of `slot` (low rate; allocates), or null. */
  activeView(slot: number, tick: number, tickHz: number): BeaconRunActiveView | null {
    if (!this.isRunning(slot)) return null;
    const base = slot * BEACON_RUN_MAX_GATES;
    const n = this.gateCount[slot]!;
    const k = this.nextGate[slot]!;
    const gates: number[] = [];
    for (let i = 0; i < n; i++) gates.push(this.gates[base + i]!);
    const splitTicks: number[] = [];
    for (let i = 0; i + 1 < k; i++) splitTicks.push(this.splits[base + i]!);
    const elapsedTicks = Math.max(0, tick - this.startTick[slot]!);
    const key = this.courseKeys[slot]!;
    return {
      mode: BEACON_RUN_COURSE_MODES[this.mode[slot]!]!,
      courseKey: key,
      gates,
      nextGate: k,
      elapsedTicks,
      elapsedS: elapsedTicks / tickHz,
      courseM: this.courseM[slot]!,
      parTimeS: this.courseM[slot]! / this.def.parSpeedMps,
      splitTicks,
      bestTicks: this.memberBests[slot]!.get(key)?.bestTicks ?? 0,
    };
  }

  /** Ending readout `runs` row of `slot` (M2-W11 shape), or null. */
  legRow(
    slot: number,
    tick: number,
    tickHz: number,
  ): { fromBeacon: number; toBeacon: number; elapsedS: number; parTimeS: number } | null {
    if (!this.isRunning(slot)) return null;
    const base = slot * BEACON_RUN_MAX_GATES;
    return {
      fromBeacon: this.gates[base]!,
      toBeacon: this.gates[base + this.gateCount[slot]! - 1]!,
      elapsedS: Math.max(0, tick - this.startTick[slot]!) / tickHz,
      parTimeS: this.courseM[slot]! / this.def.parSpeedMps,
    };
  }

  /** The room's best run per course (sorted by course key). */
  roomRecords(): BeaconRunRecord[] {
    return [...this.roomBests.values()].sort((a, b) =>
      a.courseKey < b.courseKey ? -1 : a.courseKey > b.courseKey ? 1 : 0,
    );
  }

  /** A member's records for the host to persist (DTO `BeaconRunPlayerRecords`). */
  memberRecords(slot: number): { records: BeaconRunRecord[]; runsFinished: number } {
    if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM)) return { records: [], runsFinished: 0 };
    const records = [...this.memberBests[slot]!.values()].sort((a, b) => (a.courseKey < b.courseKey ? -1 : 1));
    return { records, runsFinished: this.finishedCount[slot]! };
  }

  /** Host seeds a member's records from their profile (untrusted: parsed; false = unchanged). */
  setMemberRecords(slot: number, input: unknown): boolean {
    if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM)) return false;
    const r = BeaconRunRecordsSchema.safeParse(input);
    if (!r.success) return false;
    const map = this.memberBests[slot]!;
    map.clear();
    for (const rec of r.data) map.set(rec.courseKey, rec);
    return true;
  }

  // ---- Persistence (additive META data keys) -----------------------------------------------------------------------

  /** `bt:` data keys of the room records (at most BEACON_RUN_MAX_SAVED_RECORDS, course key order). */
  captureKeys(): Record<string, number> {
    const out: Record<string, number> = {};
    if (this.roomBests.size === 0) return out;
    let n = 0;
    for (const r of this.roomRecords()) {
      if (n >= BEACON_RUN_MAX_SAVED_RECORDS) break;
      let key = `${BEACON_RUN_META_KEY_PREFIX}${r.courseKey}.${r.bestTicks.toString(36)}.${MEDAL_LETTER[r.medal]}`;
      if (r.splitTicks.length > 0) {
        const withSplits = `${key}.${r.splitTicks.map((t) => t.toString(36)).join("-")}`;
        if (withSplits.length <= META_KEY_MAX_BYTES) key = withSplits;
      }
      if (key.length > META_KEY_MAX_BYTES) continue;
      out[key] = 1;
      n++;
    }
    return out;
  }

  /** Restores the room records from `bt:` keys and removes them from `gear`; active runs are dropped. */
  restoreKeys(gear: Record<string, number>, tickHz: number): void {
    this.roomBests.clear();
    if (this.activeCount > 0) {
      this.active.fill(0);
      this.activeCount = 0;
    }
    for (const raw of Object.keys(gear)) {
      if (!raw.startsWith(BEACON_RUN_META_KEY_PREFIX)) continue;
      delete gear[raw];
      const parts = raw.slice(BEACON_RUN_META_KEY_PREFIX.length).split(".");
      const courseKey = parts[0] ?? "";
      const ticks = parseInt(parts[1] ?? "", 36);
      const medal = medalOfLetter(parts[2]);
      if (!Number.isInteger(ticks) || ticks < 1 || medal === null) continue;
      const letter = courseKey[0];
      const mode: BeaconRunCourseMode = letter === "l" ? "leg" : letter === "c" ? "course" : "circuit";
      const gates: number[] = [];
      for (let i = 1; i < courseKey.length; i++) gates.push(parseInt(courseKey[i]!, 36));
      const splitTicks: number[] = [];
      if (parts[3] !== undefined && parts[3].length > 0)
        for (const t of parts[3].split("-")) splitTicks.push(parseInt(t, 36));
      const parsed = BeaconRunRecordSchema.safeParse({
        courseKey,
        mode,
        gates,
        bestTicks: ticks,
        bestMs: Math.round((ticks * 1000) / tickHz),
        splitTicks: splitTicks.length === gates.length - 1 ? splitTicks : [],
        medal,
      });
      if (!parsed.success) continue;
      if (gates.some((b) => !(b >= 0 && b < BEACON_COUNT))) continue;
      this.putRoom(parsed.data);
    }
  }
}
