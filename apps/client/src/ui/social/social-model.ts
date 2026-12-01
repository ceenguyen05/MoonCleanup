// Pure view-model of the co-op and social UI (M2-W10): the roster readout the app feeds, role capabilities (read from the
// shared `ROLE_CAPABILITY_TABLE`, so the UI never guesses what a role may do), the availability of every action with its
// refusal reason, the local quick chat / ping limiter (limits from game-data `SOCIAL_RULES`) and notice texts.
// No React, no DOM, no sim state.

import { SOCIAL_RULES, displayName } from "@moon-cleanup/game-data";
import { APPOINTABLE_ROLES, CONTRACT_ROLE_RANK, ROLE_CAPABILITY_TABLE } from "@moon-cleanup/shared";
import type {
  AppointableRole,
  ContractRole,
  LoanerKit,
  ModerationReasonCode,
  Permissions,
  QuickChatPhraseId,
  RoleCapability,
  RoleGrant,
  SocialRejectReason,
} from "@moon-cleanup/shared";
import { lm } from "../menus/menu-model";
import { formatString, STRINGS } from "../strings";

const S = STRINGS.social;

/** One crew member on the Shift Roster. */
export interface RosterMember {
  readonly playerId: string;
  readonly slot: number;
  readonly name: string;
  readonly role: ContractRole;
  readonly tenureLevel: number;
  readonly connected: boolean;
  readonly afk: boolean;
}

/** One open Clean-up Order (flagged plot). */
export interface FlaggedPlot {
  readonly plotId: string;
  /** Display label of the plot (the HUD's plot label, e.g. "Plot 12"). */
  readonly label: string;
  readonly flaggedBySlot: number;
  /** Service Call progress 0..1; 0 while only flagged. */
  readonly serviceProgress01: number;
}

/** One Incident Report on file (`SocialState.incidentReports`). */
export interface IncidentView {
  readonly reportId: number;
  readonly authorName: string;
  readonly structuresReverted: number;
}

/** The Temp's own Loaner Kit with the spending limit of the current window (null cap = not known). */
export interface LoanerReadout {
  readonly kit: LoanerKit;
  readonly capLm: number | null;
}

/** What the app feeds (`setSocialReadout`, change-only, <= 15 Hz). */
export interface SocialReadout {
  readonly localSlot: number | null;
  readonly localPlayerId: string | null;
  readonly localRole: ContractRole;
  /** More than one member on the shift (quick chat and pings only exist then). */
  readonly multiplayer: boolean;
  readonly members: readonly RosterMember[];
  readonly permissions: Permissions;
  readonly incidents: readonly IncidentView[];
  readonly flagged: readonly FlaggedPlot[];
  /** The plot the local player stands on, or `null` (off any plot). */
  readonly here: { readonly plotId: string; readonly label: string; readonly flagged: boolean } | null;
  /** Service Calls left on the current UTC day. */
  readonly serviceCallsLeft: number;
  /** An Albatross exists: Service Calls are disabled (the robot does the work). */
  readonly albatrossActive: boolean;
  readonly loaner: LoanerReadout | null;
}

export const DEFAULT_PERMISSIONS: Permissions = {
  tempCanBuild: true,
  tempCanSpendShared: false,
  tempCanDriveShared: false,
};

export const EMPTY_SOCIAL_READOUT: SocialReadout = {
  localSlot: null,
  localPlayerId: null,
  localRole: "holder",
  multiplayer: false,
  members: [],
  permissions: DEFAULT_PERMISSIONS,
  incidents: [],
  flagged: [],
  here: null,
  serviceCallsLeft: 0,
  albatrossActive: false,
  loaner: null,
};

/** The current vote to remove a crew member (`vote.kick_state`). */
export interface VoteView {
  readonly targetPlayerId: string;
  readonly yes: number;
  readonly needed: number;
  readonly endsAtMs: number;
  readonly result: "passed" | "failed" | null;
}

/** One quick chat line in the feed. */
export interface ChatLine {
  readonly seq: number;
  readonly slot: number;
  readonly name: string;
  readonly text: string;
  readonly atMs: number;
}

// ---- Capabilities -------------------------------------------------------------------------------------------------

/** Does `role` hold `cap`, with a Temp's `"perm"` entries decided by the Holder's permissions? */
export function grants(role: ContractRole, permissions: Permissions, cap: RoleCapability): boolean {
  const grant: RoleGrant = ROLE_CAPABILITY_TABLE[role][cap];
  if (grant !== "perm") return grant;
  if (cap === "build") return permissions.tempCanBuild;
  if (cap === "spend_shared") return permissions.tempCanSpendShared;
  if (cap === "drive_shared") return permissions.tempCanDriveShared;
  return false;
}

export function roleLabel(role: ContractRole): string {
  return S.roles[role];
}

export function memberBySlot(members: readonly RosterMember[], slot: number): RosterMember | undefined {
  return members.find((member) => member.slot === slot);
}

/** Roster order: rank first (Holder at the top), then slot. */
export function sortedMembers(members: readonly RosterMember[]): RosterMember[] {
  return [...members].sort((a, b) => CONTRACT_ROLE_RANK[b.role] - CONTRACT_ROLE_RANK[a.role] || a.slot - b.slot);
}

// ---- Refusals -----------------------------------------------------------------------------------------------------

/** A local refusal: a sim reject code, or a UI-only reason (solo shift, no plot under foot). */
export type SocialRefusal = SocialRejectReason | "solo" | "no_plot";

export function refusalText(code: SocialRefusal): string {
  if (code === "solo") return S.refusalSolo;
  if (code === "no_plot") return S.refusalNoPlot;
  return formatString(S.refusal, { why: S.reasons[code] });
}

// ---- Action availability ------------------------------------------------------------------------------------------

/** Per-member row actions. `refusal` null = the action will be sent. */
export interface MemberActions {
  readonly revert: { readonly refusal: SocialRefusal | null };
  /** Remove from the shift (`kick`); null = the viewer's role has no such right or the row is the viewer. */
  readonly kick: { readonly refusal: SocialRefusal | null } | null;
  /** Ban (`ban`, or `ban_24h` for a Supervisor: `limited`); null as above. */
  readonly ban: { readonly refusal: SocialRefusal | null; readonly limited: boolean } | null;
  /** Report a player (`report_player`); every role may, never against oneself. */
  readonly report: { readonly refusal: SocialRefusal | null } | null;
  /** Roles this row may be appointed to (empty when the viewer cannot appoint or the target is the Holder / self). */
  readonly appoint: readonly { readonly role: AppointableRole; readonly label: string }[];
}

export function deriveMemberActions(readout: SocialReadout, member: RosterMember): MemberActions {
  const { localRole, permissions, localSlot } = readout;
  let revert: SocialRefusal | null = null;
  if (!grants(localRole, permissions, "kick")) revert = "role_blocked";
  else if (member.role === "holder") revert = "cannot_target_holder";
  const appoint: { role: AppointableRole; label: string }[] = [];
  if (grants(localRole, permissions, "appoint") && member.role !== "holder" && member.slot !== localSlot) {
    for (const role of APPOINTABLE_ROLES) {
      if (member.role === role) continue;
      appoint.push({
        role,
        label: formatString(S.appointLabel, {
          action: role === "supervisor" ? S.appointSupervisor : S.appointStaff,
          name: member.name,
        }),
      });
    }
  }
  const self = member.slot === localSlot;
  // Removing needs a rank above the target (the Holder is never a target).
  const punish: SocialRefusal | null =
    member.role === "holder"
      ? "cannot_target_holder"
      : CONTRACT_ROLE_RANK[localRole] > CONTRACT_ROLE_RANK[member.role]
        ? null
        : "role_blocked";
  const banLimited = !grants(localRole, permissions, "ban");
  return {
    revert: { refusal: revert },
    kick: !self && grants(localRole, permissions, "kick") ? { refusal: punish } : null,
    ban:
      !self && (!banLimited || grants(localRole, permissions, "ban_24h"))
        ? { refusal: punish, limited: banLimited }
        : null,
    report: !self && grants(localRole, permissions, "report") ? { refusal: null } : null,
    appoint,
  };
}

/** Reason codes of kick, ban and report (the wire `ModerationReasonCode`), in the order the cycle button steps through them. */
export const MODERATION_REASONS = [
  "griefing",
  "harassment",
  "cheating",
  "other",
] as const satisfies readonly ModerationReasonCode[];

export function nextModerationReason(current: ModerationReasonCode): ModerationReasonCode {
  return MODERATION_REASONS[(MODERATION_REASONS.indexOf(current) + 1) % MODERATION_REASONS.length] ?? "other";
}

export interface OrderActions {
  readonly flag: { readonly refusal: SocialRefusal | null; readonly action: "flag" | "unflag" };
  readonly serviceCall: { readonly refusal: SocialRefusal | null; readonly label: string };
}

export function deriveOrderActions(readout: SocialReadout): OrderActions {
  const { here, localRole, permissions, serviceCallsLeft, albatrossActive } = readout;
  const action: "flag" | "unflag" = here?.flagged === true ? "unflag" : "flag";
  let flag: SocialRefusal | null = null;
  if (here === null) flag = "no_plot";
  else if (!grants(localRole, permissions, "kick")) flag = "role_blocked";
  let service: SocialRefusal | null = null;
  if (here === null) service = "no_plot";
  else if (!grants(localRole, permissions, "spend_shared")) service = "role_blocked";
  else if (albatrossActive) service = "disabled";
  else if (!here.flagged) service = "invalid_target";
  else if (serviceCallsLeft <= 0) service = "limit_reached";
  return {
    flag: { refusal: flag, action },
    serviceCall: {
      refusal: service,
      label: formatString(S.serviceCallLabel, { n: serviceCallsLeft }),
    },
  };
}

/** Which permission switches the viewer may flip (Holder only). */
export function canSetPermissions(readout: SocialReadout): boolean {
  return grants(readout.localRole, readout.permissions, "set_permissions");
}

export const PERMISSION_KEYS = [
  "tempCanBuild",
  "tempCanSpendShared",
  "tempCanDriveShared",
] as const satisfies readonly (keyof Permissions)[];

export function canVoteKick(readout: SocialReadout): boolean {
  return grants(readout.localRole, readout.permissions, "vote_kick");
}

export function loanerLines(loaner: LoanerReadout): { tools: string; vehicle: string; spent: string } {
  const { kit, capLm } = loaner;
  const tools =
    kit.toolIds.length === 0
      ? S.loanerNoTools
      : formatString(S.loanerTools, { tools: kit.toolIds.map((id) => displayName(id)).join(", ") });
  const vehicle =
    kit.vehicleKindId === null
      ? S.loanerNoVehicle
      : formatString(S.loanerVehicle, { name: displayName(kit.vehicleKindId) });
  const spent =
    capLm === null
      ? formatString(S.loanerSpentOpen, { spent: lm(kit.spentInWindowLm) })
      : formatString(S.loanerSpent, { spent: lm(kit.spentInWindowLm), cap: lm(capLm) });
  return { tools, vehicle, spent };
}

// ---- Quick chat and ping limits (game-data SOCIAL_RULES) ----------------------------------------------------------

export type ChatGate = "ok" | "burst" | "repeat";
export type PingGate = "ok" | "cooldown" | "limit";

export interface SocialLimiter {
  /** Records and allows a phrase, or says why not (nothing is recorded then). */
  chat(phraseId: QuickChatPhraseId, nowMs: number): ChatGate;
  /** Records and allows a ping for `role`, or says why not. */
  ping(role: ContractRole, nowMs: number): PingGate;
  /** Seconds until the next ping is allowed (0 = ready now). */
  pingWaitS(nowMs: number): number;
  reset(): void;
}

export interface SocialLimits {
  readonly ping: {
    readonly lifetimeS: number;
    readonly cooldownS: number;
    readonly maxActiveTemp: number;
    readonly maxActiveStaff: number;
  };
  readonly quickChat: { readonly burst: number; readonly windowS: number; readonly sameRepeatS: number };
}

export function createSocialLimiter(limits: SocialLimits = SOCIAL_RULES): SocialLimiter {
  let sent: number[] = [];
  const lastByPhrase = new Map<string, number>();
  let pings: number[] = [];
  let lastPing = Number.NEGATIVE_INFINITY;
  return {
    chat(phraseId, nowMs) {
      const windowMs = limits.quickChat.windowS * 1000;
      sent = sent.filter((at) => nowMs - at < windowMs);
      if (sent.length >= limits.quickChat.burst) return "burst";
      const last = lastByPhrase.get(phraseId);
      if (last !== undefined && nowMs - last < limits.quickChat.sameRepeatS * 1000) return "repeat";
      sent.push(nowMs);
      lastByPhrase.set(phraseId, nowMs);
      return "ok";
    },
    ping(role, nowMs) {
      const lifeMs = limits.ping.lifetimeS * 1000;
      pings = pings.filter((at) => nowMs - at < lifeMs);
      const max = role === "temp" ? limits.ping.maxActiveTemp : limits.ping.maxActiveStaff;
      if (nowMs - lastPing < limits.ping.cooldownS * 1000) return "cooldown";
      if (pings.length >= max) return "limit";
      pings.push(nowMs);
      lastPing = nowMs;
      return "ok";
    },
    pingWaitS(nowMs) {
      return Math.max(0, Math.ceil(limits.ping.cooldownS - (nowMs - lastPing) / 1000));
    },
    reset() {
      sent = [];
      pings = [];
      lastByPhrase.clear();
      lastPing = Number.NEGATIVE_INFINITY;
    },
  };
}

export function chatGateText(gate: Exclude<ChatGate, "ok">): string {
  return gate === "burst"
    ? formatString(S.chatBurst, { n: SOCIAL_RULES.quickChat.burst, s: SOCIAL_RULES.quickChat.windowS })
    : S.chatRepeat;
}

export function pingGateText(gate: Exclude<PingGate, "ok">, role: ContractRole): string {
  if (gate === "cooldown") return S.pingCooldown;
  const n = role === "temp" ? SOCIAL_RULES.ping.maxActiveTemp : SOCIAL_RULES.ping.maxActiveStaff;
  return formatString(S.pingLimit, { n });
}

export function phraseText(phraseId: QuickChatPhraseId): string {
  return S.phrases[phraseId];
}

// ---- Equality (the 15 Hz feed publishes only on a visible change) -------------------------------------------------

function sameList<T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined || y === undefined || !same(x, y)) return false;
  }
  return true;
}

export function socialReadoutsEqual(a: SocialReadout, b: SocialReadout): boolean {
  if (a === b) return true;
  const loanerA = a.loaner;
  const loanerB = b.loaner;
  const sameLoaner =
    loanerA === loanerB ||
    (loanerA !== null &&
      loanerB !== null &&
      loanerA.capLm === loanerB.capLm &&
      Math.round(loanerA.kit.spentInWindowLm) === Math.round(loanerB.kit.spentInWindowLm) &&
      loanerA.kit.vehicleKindId === loanerB.kit.vehicleKindId &&
      loanerA.kit.toolIds.join("|") === loanerB.kit.toolIds.join("|"));
  return (
    a.localSlot === b.localSlot &&
    a.localPlayerId === b.localPlayerId &&
    a.localRole === b.localRole &&
    a.multiplayer === b.multiplayer &&
    a.serviceCallsLeft === b.serviceCallsLeft &&
    a.albatrossActive === b.albatrossActive &&
    a.permissions.tempCanBuild === b.permissions.tempCanBuild &&
    a.permissions.tempCanSpendShared === b.permissions.tempCanSpendShared &&
    a.permissions.tempCanDriveShared === b.permissions.tempCanDriveShared &&
    (a.here === b.here ||
      (a.here !== null &&
        b.here !== null &&
        a.here.plotId === b.here.plotId &&
        a.here.flagged === b.here.flagged &&
        a.here.label === b.here.label)) &&
    sameLoaner &&
    sameList(
      a.members,
      b.members,
      (x, y) =>
        x.playerId === y.playerId &&
        x.slot === y.slot &&
        x.name === y.name &&
        x.role === y.role &&
        x.tenureLevel === y.tenureLevel &&
        x.connected === y.connected &&
        x.afk === y.afk,
    ) &&
    sameList(
      a.incidents,
      b.incidents,
      (x, y) =>
        x.reportId === y.reportId && x.structuresReverted === y.structuresReverted && x.authorName === y.authorName,
    ) &&
    sameList(
      a.flagged,
      b.flagged,
      (x, y) =>
        x.plotId === y.plotId &&
        x.label === y.label &&
        x.flaggedBySlot === y.flaggedBySlot &&
        Math.round(x.serviceProgress01 * 100) === Math.round(y.serviceProgress01 * 100),
    )
  );
}

// ---- Notice texts -------------------------------------------------------------------------------------------------

export function incidentNotice(structures: number, refundLm: number): string {
  return formatString(S.noticeIncident, { n: structures, lm: lm(refundLm) });
}

export function voteResultNotice(result: "passed" | "failed", name: string): string {
  return formatString(result === "passed" ? S.votePassed : S.voteFailed, { name });
}
