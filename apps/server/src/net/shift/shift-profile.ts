// Member profile (`ProfileMeta`) glue of a ShiftRoom: seeds the sim's per-member Locker / Commendations / ending view from
// the stored profile on join (`sim.setMemberProfile`) and writes it back (`patchProfileMeta`, a jsonb key merge) when it
// changes: after a successful Locker / ending intent, when the Contract's Fulfilment rewards are granted, and when a member
// leaves. Cold path only (a handful of writes per session); the tick never touches it. A profile that failed to load or
// parse is never written back (so a bad stored value is not overwritten by defaults).

import { ProfileMetaSchema } from "@moon-cleanup/shared";
import type { PuckTossMedal, PuckTossPlayerBest } from "@moon-cleanup/shared";
import type { MoonRoomSim } from "@moon-cleanup/sim";

/** Reads the stored `ProfileMeta` JSON of a player (null = never written). */
export type ProfileMetaLoader = (playerId: string) => Promise<Readonly<Record<string, unknown>> | null>;
/** Merges top-level `ProfileMeta` keys into the stored profile. */
export type ProfileMetaPersister = (playerId: string, patch: Readonly<Record<string, unknown>>) => Promise<void>;

export interface ShiftProfileLogger {
  warn(obj: object, msg: string): void;
}

interface Member {
  readonly playerId: string;
  /** True once the stored profile was read and parsed (write-back allowed). */
  ok: boolean;
  fulfilled: string[];
  /** Tenure XP moved since the last write-back. */
  dirty: boolean;
  /** Stored `beaconRun.runsFinished` at load (the sim counts this session's runs only). */
  runsBase: number;
  /** Personal Puck Toss best (stored, merged with this session's rounds); null = none yet. */
  puckBest: { score: number; bulls: number; medal: PuckTossMedal } | null;
  /** Stored `puckToss.rounds` at load, and rounds finished this session. */
  puckRoundsBase: number;
  puckRoundsSession: number;
}

/** Cap of `ProfileMetaSchema.fulfilledContracts`. */
const FULFILLED_MAX = 256;
/** Coarse write-back interval of dirty members (Tenure XP awards are frequent; a level-up writes at once). */
export const PROFILE_FLUSH_MS = 60_000;

export class ShiftProfileSync {
  private readonly members = new Map<number, Member>();
  private lastFlushMs = 0;
  /** Called when a stored Puck Toss best was merged in after the load arrived (the room re-sends that seat's board). */
  onPuckBestLoaded: ((seat: number) => void) | undefined = undefined;

  constructor(
    private readonly sim: MoonRoomSim,
    private readonly contractId: string,
    private readonly load: ProfileMetaLoader | undefined,
    private readonly persist: ProfileMetaPersister | undefined,
    private readonly logger?: ShiftProfileLogger,
  ) {}

  /** Seat joined: reads the stored profile and seeds the sim once it arrives (no-op without a loader). */
  seed(seat: number, playerId: string): void {
    const load = this.load;
    if (load === undefined) return;
    const member: Member = {
      playerId,
      ok: false,
      fulfilled: [],
      dirty: false,
      runsBase: 0,
      puckBest: null,
      puckRoundsBase: 0,
      puckRoundsSession: 0,
    };
    this.members.set(seat, member);
    void load(playerId)
      .then((raw) => {
        if (this.members.get(seat) !== member) return; // seat left or reused meanwhile
        const parsed = ProfileMetaSchema.safeParse(raw ?? {});
        if (!parsed.success) {
          this.logger?.warn({ seat }, "stored ProfileMeta did not parse; Locker view left at defaults, no write-back");
          return;
        }
        const m = parsed.data;
        this.sim.setMemberProfile(seat, {
          lockerOwned: m.lockerOwned,
          lockerEquipped: m.lockerEquipped,
          commendationsBalance: m.commendationsBalance,
          endingSeen: m.endingSeen,
          tenureXp: m.tenureXp,
          certsOwned: m.certsOwned,
          certs: m.certs,
          benefits: m.benefits,
          commendationsEarnedTotal: m.commendationsEarnedTotal,
          coreSamplesRewarded: m.coreSamplesRewarded,
        });
        // Beacon Run bests (M3-W1-T05): seeded only when stored; a run finished before the load arrived keeps its slot data.
        if (m.beaconRun !== undefined && this.sim.memberBeaconRunRecords(seat).records.length === 0) {
          this.sim.setMemberBeaconRunRecords(seat, m.beaconRun.records);
          member.runsBase = m.beaconRun.runsFinished;
        }
        // Puck Toss best (M3-W3): a round finished before the load arrived keeps its place when it is better.
        if (m.puckToss !== undefined) {
          const cur = member.puckBest;
          if (
            cur === null ||
            m.puckToss.score > cur.score ||
            (m.puckToss.score === cur.score && m.puckToss.bulls > cur.bulls)
          ) {
            member.puckBest = { score: m.puckToss.score, bulls: m.puckToss.bulls, medal: m.puckToss.medal };
          }
          member.puckRoundsBase = m.puckToss.rounds;
        }
        member.fulfilled = [...m.fulfilledContracts];
        member.ok = true;
        if (m.puckToss !== undefined) this.onPuckBestLoaded?.(seat);
      })
      .catch((err: unknown) => {
        this.logger?.warn({ seat, err: String(err) }, "ProfileMeta load failed; Locker view left at defaults");
      });
  }

  /** Writes `seat`'s Locker / Commendations / ending view back (optionally marking this Contract fulfilled). */
  save(seat: number, contractFulfilled = false): void {
    const persist = this.persist;
    const member = this.members.get(seat);
    if (persist === undefined || member === undefined || !member.ok) return;
    member.dirty = false;
    const p = this.sim.memberProfile(seat);
    const patch: Record<string, unknown> = {
      lockerOwned: p.lockerOwned,
      lockerEquipped: p.lockerEquipped,
      commendationsBalance: p.commendationsBalance,
    };
    if (p.endingSeen !== undefined) patch["endingSeen"] = p.endingSeen;
    if (p.tenureXp !== undefined) patch["tenureXp"] = p.tenureXp;
    if (p.commendationsEarnedTotal !== undefined) patch["commendationsEarnedTotal"] = p.commendationsEarnedTotal;
    if (p.certsOwned !== undefined) patch["certsOwned"] = p.certsOwned;
    if (p.certs !== undefined) patch["certs"] = p.certs;
    if (p.benefits !== undefined) patch["benefits"] = p.benefits;
    if (p.coreSamplesRewarded !== undefined) patch["coreSamplesRewarded"] = p.coreSamplesRewarded;
    // Beacon Run bests: only once a record exists (an untouched profile gets no key); one small JSON value (<= 64 records).
    const runs = this.sim.memberBeaconRunRecords(seat);
    if (runs.records.length > 0) {
      // The sim counts this session's finished runs only; the stored total is the base it started from.
      const total = Math.min(0xffff_ffff, member.runsBase + runs.runsFinished);
      patch["beaconRun"] = { records: runs.records, runsFinished: total };
    }
    // Puck Toss best: only once a round was finished (an untouched profile gets no key).
    const puck = this.puckTossBest(seat);
    if (puck !== null) patch["puckToss"] = puck;
    if (contractFulfilled && !member.fulfilled.includes(this.contractId)) {
      member.fulfilled.push(this.contractId);
      if (member.fulfilled.length > FULFILLED_MAX) member.fulfilled.splice(0, member.fulfilled.length - FULFILLED_MAX);
      patch["fulfilledContracts"] = [...member.fulfilled];
    }
    void persist(member.playerId, patch).catch((err: unknown) => {
      this.logger?.warn({ seat, err: String(err) }, "ProfileMeta write-back failed");
    });
  }

  /**
   * A Puck Toss round finished for `seat` (`puck_toss.finished`): counts the round and keeps the personal best. Returns
   * true when the best changed (the caller writes the profile at once; a plain round rides the coarse `flushDue`).
   */
  notePuckToss(seat: number, score: number, bulls: number, medal: PuckTossMedal): boolean {
    const m = this.members.get(seat);
    if (m === undefined) return false;
    m.puckRoundsSession++;
    const cur = m.puckBest;
    const better = score > 0 && (cur === null || score > cur.score || (score === cur.score && bulls > cur.bulls));
    if (better) m.puckBest = { score, bulls, medal };
    if (m.ok) m.dirty = true;
    return better;
  }

  /** Personal Puck Toss best of `seat` as the profile stores it (null = no finished round yet). */
  puckTossBest(seat: number): PuckTossPlayerBest | null {
    const m = this.members.get(seat);
    if (m === undefined || m.puckBest === null) return null;
    const rounds = Math.min(0xffff_ffff, m.puckRoundsBase + m.puckRoundsSession);
    return { score: m.puckBest.score, bulls: m.puckBest.bulls, medal: m.puckBest.medal, rounds };
  }

  /** Tenure XP (or another frequent profile field) of `seat` changed: written by the next `flushDue`, or at once by `save`. */
  noteDirty(seat: number): void {
    const m = this.members.get(seat);
    if (m !== undefined && m.ok) m.dirty = true;
  }

  /**
   * Coarse timer (the room calls it about once a second): writes every dirty member back at most once per
   * `PROFILE_FLUSH_MS`. A quiet room (nothing dirty) costs one Map walk of at most 6 entries.
   */
  flushDue(nowMs: number): void {
    if (nowMs - this.lastFlushMs < PROFILE_FLUSH_MS) return;
    this.lastFlushMs = nowMs;
    for (const [seat, m] of this.members) if (m.dirty) this.save(seat);
  }

  /** Every present member (Fulfilment rewards were granted to them). */
  saveAll(contractFulfilled: boolean): void {
    for (const seat of this.members.keys()) this.save(seat, contractFulfilled);
  }

  /** Seat leaves the room: final write-back, then forget it. */
  release(seat: number): void {
    this.save(seat);
    this.members.delete(seat);
  }
}
