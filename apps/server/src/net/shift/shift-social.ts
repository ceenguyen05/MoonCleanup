// Social layer of the ShiftRoom (M2-W10 online): quick chat, ping markers, permissions, appoint, kick / ban (Supervisor 24 h),
// staff vote-kick and reports. A plain class behind a small host port, so shift-room.ts stays a thin Colyseus adapter and
// this file imports neither Colyseus nor three.js.
//
// - Authority: the sim gates `permissions_set` / `member_set` itself (RoomSim.applySocialIntent with the actor's seat; roles
//   from ROLE_CAPABILITY_TABLE). This layer owns what the sim does not know: relays, cooldowns, vote-kick, bans, reports.
// - Numbers: game-data SOCIAL_RULES (ping, quickChat, report, voteKick, ban) and moderation.json `tempVoteKick.minVotes`.
// - Cold path: every handler runs on a rare control message; nothing here runs on the tick path except `step` (1 Hz, a
//   null check while no vote is open).
// - Bans live in a `ShiftBanBook` (process memory, shared by every room of one registered class; keyed by Contract). They
//   survive a room restart inside one server process but not a process restart (the api layer owns lasting bans).

import { randomUUID } from "node:crypto";
import { SOCIAL_RULES } from "@moon-cleanup/game-data";
import {
  AppointRolePayloadSchema,
  BanPayloadSchema,
  CONTRACT_ROLE_RANK,
  CloseCode,
  KickPayloadSchema,
  MESSAGE_CATALOG,
  PingMarkerPayloadSchema,
  QuickChatPayloadSchema,
  ReportPlayerPayloadSchema,
  ROLE_CAPABILITY_TABLE,
  SetPermissionsPayloadSchema,
  VoteKickPayloadSchema,
  type ContractRole,
  type KickNoticePayload,
  type ModerationReasonCode,
  type Permissions,
  type RequestId,
  type SocialIntent,
  type SocialIntentResult,
} from "@moon-cleanup/shared";

/** What a handler tells the room: `invalid` = bad payload (error INVALID + violation), `forbidden` = error FORBIDDEN. */
export type SocialVerdict = "ok" | "invalid" | "forbidden" | "dropped";

/** One seated player as the social layer sees it (plain data, rebuilt on demand). */
export interface SocialPeer {
  readonly seat: number;
  readonly playerId: string;
  readonly role: ContractRole;
  readonly joinedMs: number;
  /** False while the seat is held after a dropped socket. */
  readonly connected: boolean;
}

/** The room's side of the port. */
export interface ShiftSocialHost {
  peerOfPlayer(playerId: string): SocialPeer | undefined;
  peers(): readonly SocialPeer[];
  /** Mirrors a role change into the room's per-client record and Schema. */
  setRole(playerId: string, role: ContractRole): void;
  /** Mirrors the Temp permissions into the Schema. */
  setPermissions(p: Permissions): void;
  /** `RoomSim.applySocialIntent(actorSeat, intent)`. */
  applySocial(actorSeat: number, intent: SocialIntent): SocialIntentResult;
  broadcast(type: string, payload: unknown): void;
  /** Sends the optional notice, then closes the player's socket with `code` (or frees a held seat). */
  evict(playerId: string, code: number, notice: KickNoticePayload | null): void;
  readonly plotCount: number;
  warn?(obj: object, msg: string): void;
}

export interface ShiftSocialOptions {
  /** `moderation.json` tempVoteKick.minVotes (yes votes never needed below this). */
  readonly voteKickMinVotes: number;
}

const HOUR_MS = 3_600_000;
const BAN_LIST_MAX = 64;
const REPORTS_KEPT = 64;
const TRACK_MAX = 64;

interface BanRecord {
  /** Epoch ms the block ends; `Infinity` = for the rest of the process (Holder ban). */
  readonly untilMs: number;
  readonly ban: boolean;
}

/** Bans and kick blocks of every Contract of one server process (bounded). */
export class ShiftBanBook {
  private readonly byContract = new Map<string, Map<string, BanRecord>>();

  /** Active block of `playerId` in `contractId`, or null. Expired records are dropped. */
  check(
    contractId: string,
    playerId: string,
    nowMs: number,
  ): { readonly code: number; readonly untilMs: number } | null {
    const m = this.byContract.get(contractId);
    const r = m?.get(playerId);
    if (m === undefined || r === undefined) return null;
    if (r.untilMs <= nowMs) {
      m.delete(playerId);
      return null;
    }
    return { code: r.ban ? CloseCode.BANNED : CloseCode.KICKED, untilMs: r.untilMs };
  }

  add(contractId: string, playerId: string, untilMs: number, ban: boolean, nowMs: number): void {
    let m = this.byContract.get(contractId);
    if (m === undefined) {
      m = new Map();
      this.byContract.set(contractId, m);
    }
    const prev = m.get(playerId);
    if (prev !== undefined && prev.untilMs > untilMs) return; // never shorten a block
    if (prev === undefined && m.size >= BAN_LIST_MAX) {
      for (const [k, v] of m) if (v.untilMs <= nowMs) m.delete(k);
      if (m.size >= BAN_LIST_MAX) {
        const oldest = m.keys().next();
        if (oldest.done !== true) m.delete(oldest.value);
      }
    }
    m.set(playerId, { untilMs, ban });
  }
}

interface PeerTrack {
  chatTimes: number[];
  lastPhrase: string;
  lastPhraseMs: number;
  pingTimes: number[];
  reportTimes: number[];
}

interface OpenVote {
  readonly target: string;
  readonly yes: Set<string>;
  readonly no: Set<string>;
  readonly endsAtMs: number;
  readonly needed: number;
}

export interface PlayerReport {
  readonly byPlayerId: string;
  readonly playerId: string;
  readonly reasonCode: ModerationReasonCode;
  readonly atMs: number;
}

const newRequestId = (): RequestId => randomUUID() as RequestId;

export class ShiftSocial {
  /** Reports of this room's life (bounded, newest last); the api layer may drain them later. */
  readonly reports: PlayerReport[] = [];
  private readonly track = new Map<string, PeerTrack>();
  private vote: OpenVote | null = null;
  private readonly retargetUntil = new Map<string, number>();
  /** Dropped by a cooldown or rate rule (tests, ops). */
  dropped = 0;

  constructor(
    private readonly host: ShiftSocialHost,
    private readonly contractId: string,
    private readonly bans: ShiftBanBook,
    private readonly options: ShiftSocialOptions,
  ) {}

  /** `onAuth` gate: the active block of this player in this Contract, or null. */
  blockOf(playerId: string, nowMs: number): { readonly code: number; readonly untilMs: number } | null {
    return this.bans.check(this.contractId, playerId, nowMs);
  }

  /** A seat was released: its rate state goes, an open vote on it is cancelled. */
  peerLeft(playerId: string, nowMs: number): void {
    this.track.delete(playerId);
    const v = this.vote;
    if (v !== null && v.target === playerId) this.closeVote(v, "failed", nowMs, false);
  }

  private trackOf(playerId: string): PeerTrack {
    let t = this.track.get(playerId);
    if (t === undefined) {
      if (this.track.size >= TRACK_MAX) this.track.clear(); // seats are <= 6; this only guards a leak
      t = { chatTimes: [], lastPhrase: "", lastPhraseMs: 0, pingTimes: [], reportTimes: [] };
      this.track.set(playerId, t);
    }
    return t;
  }

  private drop(): SocialVerdict {
    this.dropped++;
    return "dropped";
  }

  // ---- relays ---------------------------------------------------------------------------------------------------------

  quickChat(peer: SocialPeer, payload: unknown, nowMs: number): SocialVerdict {
    const p = QuickChatPayloadSchema.safeParse(payload);
    if (!p.success) return "invalid";
    const rules = SOCIAL_RULES.quickChat;
    const t = this.trackOf(peer.playerId);
    const windowMs = rules.windowS * 1000;
    while (t.chatTimes.length > 0 && nowMs - t.chatTimes[0]! >= windowMs) t.chatTimes.shift();
    if (t.chatTimes.length >= rules.burst) return this.drop();
    if (t.lastPhrase === p.data.phraseId && nowMs - t.lastPhraseMs < rules.sameRepeatS * 1000) return this.drop();
    t.chatTimes.push(nowMs);
    t.lastPhrase = p.data.phraseId;
    t.lastPhraseMs = nowMs;
    this.host.broadcast(MESSAGE_CATALOG.QUICK_CHAT_LINE.id, { slot: peer.seat, phraseId: p.data.phraseId });
    return "ok";
  }

  pingMarker(peer: SocialPeer, payload: unknown, nowMs: number): SocialVerdict {
    const p = PingMarkerPayloadSchema.safeParse(payload);
    if (!p.success || !(p.data.plotId >= 0 && p.data.plotId < this.host.plotCount)) return "invalid";
    const rules = SOCIAL_RULES.ping;
    const t = this.trackOf(peer.playerId);
    const lifeMs = rules.lifetimeS * 1000;
    while (t.pingTimes.length > 0 && nowMs - t.pingTimes[0]! >= lifeMs) t.pingTimes.shift();
    const last = t.pingTimes.length > 0 ? t.pingTimes[t.pingTimes.length - 1]! : -Infinity;
    if (nowMs - last < rules.cooldownS * 1000) return this.drop();
    const cap = peer.role === "temp" ? rules.maxActiveTemp : rules.maxActiveStaff;
    if (t.pingTimes.length >= cap) return this.drop();
    t.pingTimes.push(nowMs);
    this.host.broadcast(MESSAGE_CATALOG.MARKER_PINGED.id, {
      slot: peer.seat,
      plotId: p.data.plotId,
      local: p.data.local,
    });
    return "ok";
  }

  // ---- roles and permissions ------------------------------------------------------------------------------------------

  setPermissions(peer: SocialPeer, payload: unknown): SocialVerdict {
    const p = SetPermissionsPayloadSchema.safeParse(payload);
    if (!p.success) return "invalid";
    if (ROLE_CAPABILITY_TABLE[peer.role].set_permissions !== true) return "forbidden";
    const perms: Permissions = {
      tempCanBuild: p.data.tempCanBuild,
      tempCanSpendShared: p.data.tempCanSpendShared,
      tempCanDriveShared: p.data.tempCanDriveShared,
    };
    const r = this.host.applySocial(peer.seat, {
      kind: "permissions_set",
      requestId: newRequestId(),
      permissions: perms,
    });
    if (!r.ok) return r.code === "role_blocked" || r.code === "disabled" ? "forbidden" : this.drop();
    this.host.setPermissions(perms);
    this.host.broadcast(MESSAGE_CATALOG.PERMISSIONS_CHANGED.id, perms);
    return "ok";
  }

  appointRole(peer: SocialPeer, payload: unknown): SocialVerdict {
    const p = AppointRolePayloadSchema.safeParse(payload);
    if (!p.success) return "invalid";
    if (ROLE_CAPABILITY_TABLE[peer.role].appoint !== true) return "forbidden";
    const target = this.host.peerOfPlayer(p.data.playerId);
    if (target === undefined || target.playerId === peer.playerId || target.role === "holder") return "forbidden";
    const r = this.host.applySocial(peer.seat, {
      kind: "member_set",
      requestId: newRequestId(),
      slot: target.seat,
      role: p.data.role,
    });
    if (!r.ok)
      return r.code === "role_blocked" || r.code === "cannot_target_holder" || r.code === "disabled"
        ? "forbidden"
        : this.drop();
    if (target.role !== p.data.role) {
      this.host.setRole(target.playerId, p.data.role);
      this.host.broadcast(MESSAGE_CATALOG.ROLE_CHANGED.id, { playerId: target.playerId, role: p.data.role });
    }
    return "ok";
  }

  // ---- kick / ban -----------------------------------------------------------------------------------------------------

  /** Handles `kick` (ban false or true) and `ban`. Holder: kick, permanent ban; Supervisor: kick, 24 h ban of lower ranks. */
  moderate(peer: SocialPeer, payload: unknown, asBan: boolean, nowMs: number): SocialVerdict {
    const p = asBan ? BanPayloadSchema.safeParse(payload) : KickPayloadSchema.safeParse(payload);
    if (!p.success) return "invalid";
    const ban = asBan || ("ban" in p.data && p.data.ban === true);
    const caps = ROLE_CAPABILITY_TABLE[peer.role];
    const target = this.host.peerOfPlayer(p.data.playerId);
    if (
      target === undefined ||
      target.playerId === peer.playerId ||
      target.role === "holder" ||
      CONTRACT_ROLE_RANK[target.role] >= CONTRACT_ROLE_RANK[peer.role] ||
      !(ban ? caps.ban === true || caps.ban_24h === true : caps.kick === true)
    ) {
      return "forbidden";
    }
    const reason = p.data.reasonCode;
    if (ban) {
      const permanent = caps.ban === true;
      const untilMs = permanent ? Number.POSITIVE_INFINITY : nowMs + SOCIAL_RULES.ban.supervisorBanHours * HOUR_MS;
      this.bans.add(this.contractId, target.playerId, untilMs, true, nowMs);
      this.host.evict(target.playerId, CloseCode.BANNED, {
        by: peer.role,
        reasonCode: reason,
        ...(permanent ? {} : { until: new Date(untilMs).toISOString() }),
      });
    } else {
      this.bans.add(this.contractId, target.playerId, nowMs + SOCIAL_RULES.ban.kickBlockS * 1000, false, nowMs);
      this.host.evict(target.playerId, CloseCode.KICKED, { by: peer.role, reasonCode: reason });
    }
    return "ok";
  }

  // ---- vote-kick ------------------------------------------------------------------------------------------------------

  voteKick(peer: SocialPeer, payload: unknown, nowMs: number): SocialVerdict {
    const p = VoteKickPayloadSchema.safeParse(payload);
    if (!p.success) return "invalid";
    if (ROLE_CAPABILITY_TABLE[peer.role].vote_kick !== true) return "forbidden";
    const rules = SOCIAL_RULES.voteKick;
    if (nowMs - peer.joinedMs < rules.voterMinPresentS * 1000) return "forbidden";
    const all = this.host.peers();
    // Only when no Holder or Supervisor is online (security section 8).
    if (all.some((m) => m.connected && (m.role === "holder" || m.role === "supervisor"))) return "forbidden";
    const target = this.host.peerOfPlayer(p.data.targetPlayerId);
    if (target === undefined || target.role !== "temp" || target.playerId === peer.playerId) return "forbidden";
    let v = this.vote;
    if (v !== null && nowMs >= v.endsAtMs) {
      this.closeVote(v, "failed", nowMs, true);
      v = null;
    }
    if (v === null) {
      if (!p.data.vote) return this.drop();
      if (nowMs < (this.retargetUntil.get(target.playerId) ?? 0)) return this.drop();
      let staff = 0;
      for (const m of all) if (m.connected && m.role === "staff") staff++;
      const needed = Math.max(
        1,
        Math.min(16, Math.max(this.options.voteKickMinVotes, Math.floor(staff * rules.majorityFrac) + 1)),
      );
      v = { target: target.playerId, yes: new Set(), no: new Set(), endsAtMs: nowMs + rules.durationS * 1000, needed };
      this.vote = v;
    } else if (v.target !== target.playerId) {
      return "forbidden"; // one vote at a time
    }
    if (p.data.vote) {
      v.no.delete(peer.playerId);
      v.yes.add(peer.playerId);
    } else {
      v.yes.delete(peer.playerId);
      v.no.add(peer.playerId);
    }
    if (v.yes.size >= v.needed) {
      this.closeVote(v, "passed", nowMs, true);
      this.bans.add(this.contractId, target.playerId, nowMs + SOCIAL_RULES.ban.kickBlockS * 1000, false, nowMs);
      this.host.evict(target.playerId, CloseCode.KICKED, { by: "staff", reasonCode: "other" });
    } else {
      this.broadcastVote(v, undefined);
    }
    return "ok";
  }

  /** 1 Hz: an expired vote fails. No cost while none is open. */
  step(nowMs: number): void {
    const v = this.vote;
    if (v !== null && nowMs >= v.endsAtMs) this.closeVote(v, "failed", nowMs, true);
  }

  private closeVote(v: OpenVote, result: "passed" | "failed", nowMs: number, announce: boolean): void {
    if (this.vote !== v) return;
    this.vote = null;
    if (this.retargetUntil.size >= TRACK_MAX) this.retargetUntil.clear();
    this.retargetUntil.set(v.target, nowMs + SOCIAL_RULES.voteKick.retargetCooldownS * 1000);
    if (announce) this.broadcastVote(v, result);
  }

  private broadcastVote(v: OpenVote, result: "passed" | "failed" | undefined): void {
    this.host.broadcast(MESSAGE_CATALOG.VOTE_KICK_STATE.id, {
      targetPlayerId: v.target,
      yes: Math.min(16, v.yes.size),
      needed: v.needed,
      endsAt: new Date(v.endsAtMs).toISOString(),
      ...(result === undefined ? {} : { result }),
    });
  }

  // ---- reports --------------------------------------------------------------------------------------------------------

  /** Returns the verdict and, when `ok` or refused by a rule, the `report_ack` the room should send to the reporter. */
  report(peer: SocialPeer, payload: unknown, nowMs: number): { verdict: SocialVerdict; ack: boolean | null } {
    const p = ReportPlayerPayloadSchema.safeParse(payload);
    if (!p.success) return { verdict: "invalid", ack: null };
    if (ROLE_CAPABILITY_TABLE[peer.role].report !== true) return { verdict: "forbidden", ack: null };
    const rules = SOCIAL_RULES.report;
    const t = this.trackOf(peer.playerId);
    while (t.reportTimes.length > 0 && nowMs - t.reportTimes[0]! >= HOUR_MS) t.reportTimes.shift();
    const last = t.reportTimes.length > 0 ? t.reportTimes[t.reportTimes.length - 1]! : -Infinity;
    const target = this.host.peerOfPlayer(p.data.playerId);
    if (
      target === undefined ||
      target.playerId === peer.playerId ||
      nowMs - last < rules.cooldownS * 1000 ||
      t.reportTimes.length >= rules.maxPerHour
    ) {
      this.dropped++;
      return { verdict: "dropped", ack: false };
    }
    t.reportTimes.push(nowMs);
    this.reports.push({
      byPlayerId: peer.playerId,
      playerId: target.playerId,
      reasonCode: p.data.reasonCode,
      atMs: nowMs,
    });
    if (this.reports.length > REPORTS_KEPT) this.reports.shift();
    this.host.warn?.(
      { code: "player_report", reasonCode: p.data.reasonCode, contractId: this.contractId },
      "player reported",
    );
    return { verdict: "ok", ack: true };
  }
}
