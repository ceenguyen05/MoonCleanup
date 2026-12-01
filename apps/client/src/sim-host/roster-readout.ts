// Co-op roster, Contract Fulfilled ending / Showcase and Locker read-outs across the Solo worker boundary (M2-W10 / W11
// client wiring): one plain-data `SocialMetaMessage` sampled at the 10 Hz read-out cadence (`SimReadoutMessage.social`).
// The worker reads the sim's `socialRoster()`, `endingRuntime()` / `endingReadout()` and `memberProfile(slot)`, builds the
// message and keeps the SAME object until its content changed (a JSON key compare), so `ReadoutSampler`'s change check is a
// reference compare and a quiet room posts nothing. The roster itself is only re-read when `socialRevision` moved or a
// Service Call is in progress (its progress is not part of the revision). Nothing here runs on the input path.

import type { LoanerKit, ContractRole, EndingViewPhase } from "@moon-cleanup/shared";
import type { MoonRoomSim } from "@moon-cleanup/sim";
import { loadCustomProgression } from "@moon-cleanup/game-data";

/** Certification id that raises the Spot Check range (meta.json `cert.finisher`). */
export const FINISHER_CERT_ID = "cert.finisher";

/**
 * Tenure level of a Tenure XP total (`meta.json` tenure table; docs: XP to next = xpBase + xpPerLevel x level, level 1 at
 * 0 XP, capped at maxLevel).
 */
export function tenureLevelOfXp(xp: number): number {
  const t = loadCustomProgression().meta.tenure;
  let level = 1;
  let left = Math.max(0, Math.floor(xp));
  while (level < t.maxLevel) {
    const need = t.xpBase + t.xpPerLevel * level;
    if (left < need) break;
    left -= need;
    level++;
  }
  return level;
}

/** Certification ownership from a member profile: certs live in `certsOwned` (ProfileMeta) or, defensively, `lockerOwned`. */
function ownsCert(profile: unknown, id: string): boolean {
  const p = profile as { certsOwned?: readonly string[]; lockerOwned?: readonly string[] };
  return (p.certsOwned?.includes(id) ?? false) || (p.lockerOwned?.includes(id) ?? false);
}

export interface SocialMemberMessage {
  slot: number;
  playerId: string | null;
  name: string;
  role: ContractRole;
  loaner: LoanerKit | null;
  /** Tenure level from the member's Tenure XP (1 at 0 XP). */
  tenureLevel: number;
  /** Online rosters only (Schema `PlayerInfo`); Solo omits them (feed default: connected, not away). */
  connected?: boolean;
  afk?: boolean;
}

export interface SocialMetaMessage {
  /** Counts content changes (the main thread compares this, never the content). */
  rev: number;
  /**
   * Built from the online Schema (app/online-session-readouts.ts): the feed applies the roster only and leaves the Showcase,
   * Locker and ending stores to their event feeds (the Schema carries none of them).
   */
  online?: boolean;
  /**
   * Online only: `endingPhase`, `endingElapsedS`, `showcaseOpen` and `beaconPoints` come from the server Schema, so the feed
   * also applies the Showcase flags and the ending resync (never the Locker or the Beacon Run bests).
   */
  schemaEnding?: boolean;
  /** Slot the readout was sampled for (the local player). */
  slot: number;
  /** One member, every right (Solo shift). */
  solo: boolean;
  permissions: { tempCanBuild: boolean; tempCanSpendShared: boolean; tempCanDriveShared: boolean };
  members: SocialMemberMessage[];
  /** Open Clean-up Orders; `serviceProgress01` rounded to 0.01. */
  orders: { plotId: number; flaggedBySlot: number; serviceProgress01: number }[];
  incidents: { reportId: number; authorName: string; structuresReverted: number }[];
  serviceCallsLeft: number;
  albatross: boolean;
  /** Plot under the local avatar, -1 when none. */
  hereId: number;
  hereFlagged: boolean;
  endingPhase: EndingViewPhase;
  /** Seconds into the ending at the time of the last CHANGE (late join / reconnect resync only). */
  endingElapsedS: number;
  /** The local member has seen the ending once (skip allowed). */
  endingSkippable: boolean;
  showcaseOpen: boolean;
  beaconPoints: number;
  /** Best time per leg in ms, key `"<from>-<to>"`. */
  bests: Record<string, number>;
  locker: { owned: string[]; equipped: string | null; commendations: number };
  /** The local slot owns the Finisher Certification (Spot Check 600 m instead of 300 m). */
  finisherCertified: boolean;
  /** Local slot Tenure XP total and level. */
  tenureXp: number;
  tenureLevel: number;
  /**
   * Whole seconds left of a running Contract Renewal countdown (0 = none), from `endingReadout().renewalRemainingS`.
   * Solo only (the online Schema has none: the `renewal.*` events drive the UI there); absent = leave the store alone.
   */
  renewalRemainingS?: number;
}

/** Message field this module fills (a subset of `SimReadoutMessage`). */
export interface RosterReadoutFields {
  social?: SocialMetaMessage | null;
}

const round2 = (x: number): number => Math.round(x * 100) / 100;

/** Worker half. */
export class RosterReadoutSampler {
  private cached: SocialMetaMessage | null = null;
  private lastKey = "";
  private rev = 0;
  private lastRevision = -1;
  private lastHadOrders = false;
  private roster: ReturnType<MoonRoomSim["socialRoster"]> | null = null;
  private lastPoints = -1;
  private lastShowcase = false;
  private lastRunsMask = -1;
  private bests: Record<string, number> = {};
  private readonly dir = { x: 0, y: 1, z: 0 };

  /** Forget everything (sim reboot): the next sample posts a fresh object. */
  reset(): void {
    this.cached = null;
    this.lastKey = "";
    this.lastRevision = -1;
    this.lastHadOrders = false;
    this.roster = null;
    this.lastPoints = -1;
    this.lastShowcase = false;
    this.lastRunsMask = -1;
    this.bests = {};
  }

  sample(sim: MoonRoomSim, slot: number, m: RosterReadoutFields): void {
    if (this.roster === null || sim.socialRevision !== this.lastRevision || this.lastHadOrders) {
      this.roster = sim.socialRoster();
      this.lastRevision = this.roster.revision;
      this.lastHadOrders = this.roster.cleanupOrders.length > 0;
    }
    const r = this.roster;
    const rt = sim.endingRuntime();
    const e = sim.endingReadout();
    let runsMask = 0;
    for (let i = 0; i < e.runs.length; i++) if (e.runs[i] !== null) runsMask |= 1 << i;
    if (
      e.beaconRunPoints !== this.lastPoints ||
      e.showcaseOpen !== this.lastShowcase ||
      runsMask !== this.lastRunsMask
    ) {
      this.lastPoints = e.beaconRunPoints;
      this.lastShowcase = e.showcaseOpen;
      this.lastRunsMask = runsMask;
      this.bests = { ...sim.captureMetaEndingState().beaconRunBests };
    }
    let hereId = -1;
    const a = sim.avatar(slot);
    const al = Math.hypot(a.px, a.py, a.pz);
    if (al > 1) {
      const d = this.dir;
      d.x = a.px / al;
      d.y = a.py / al;
      d.z = a.pz / al;
      hereId = sim.world.grid.plotAt(d);
    }
    const profile = sim.memberProfile(slot);
    const tenureXp = Math.max(0, Math.floor(profile.tenureXp ?? 0));
    const tenureLevel = tenureLevelOfXp(tenureXp);
    const next: SocialMetaMessage = {
      rev: 0,
      slot,
      solo: r.solo,
      permissions: {
        tempCanBuild: r.permissions.tempCanBuild,
        tempCanSpendShared: r.permissions.tempCanSpendShared,
        tempCanDriveShared: r.permissions.tempCanDriveShared,
      },
      members: r.members.map((member) => ({
        slot: member.slot,
        playerId: member.playerId,
        name: member.displayName,
        role: member.role,
        loaner: member.loaner === null ? null : { ...member.loaner, toolIds: [...member.loaner.toolIds] },
        tenureLevel: member.slot === slot ? tenureLevel : tenureLevelOfXp(sim.memberProfile(member.slot).tenureXp ?? 0),
      })),
      orders: r.cleanupOrders.map((o) => ({
        plotId: o.plotId,
        flaggedBySlot: o.flaggedBySlot,
        serviceProgress01: round2(o.serviceProgress01),
      })),
      incidents: r.incidentReports.map((i) => ({
        reportId: i.reportId,
        authorName: i.authorName,
        structuresReverted: i.structuresReverted,
      })),
      serviceCallsLeft: r.serviceCallsLeft,
      albatross: sim.robots.albatrossCount > 0,
      hereId,
      hereFlagged: hereId >= 0 && r.cleanupOrders.some((o) => o.plotId === hereId),
      endingPhase: rt.phase,
      endingElapsedS: 0,
      endingSkippable: ((e.seenMask >> slot) & 1) === 1,
      showcaseOpen: e.showcaseOpen,
      beaconPoints: e.beaconRunPoints,
      bests: this.bests,
      locker: {
        owned: [...profile.lockerOwned],
        equipped: profile.lockerEquipped,
        commendations: profile.commendationsBalance,
      },
      finisherCertified: ownsCert(profile, FINISHER_CERT_ID),
      tenureXp,
      tenureLevel,
      renewalRemainingS: Math.ceil(e.renewalRemainingS ?? 0),
    };
    const key = JSON.stringify(next);
    if (key !== this.lastKey || this.cached === null) {
      this.lastKey = key;
      next.endingElapsedS = rt.elapsedS;
      next.rev = ++this.rev;
      this.cached = next;
    }
    m.social = this.cached;
  }
}
