// Co-op and social rules (M2-W10): pings, quick chat limits, vote-kick, ban lengths, Loaner Kit selection, Incident
// Revert refund, Temp build limits. Sources: GDD section 7.5, progression-and-economy sections 12 and 21 (no-build
// zones, Loaner Kit), security section 8. Timers, caps and the Loaner spending window stay in `data/moderation.json`;
// relay / recall fees stay in `data/economy.json` (`relayFeeLm`, `recallFeeLm`).
//
// Sim-facing table next to `VEHICLE_ROLES`; it is NOT part of the shared schemas, so no contract changes. Where the
// docs give no numbers the values are DEFAULTS chosen here (marked DEFAULT) for the sim and UI to adopt and tune.
// Pure: no DOM, no Node, no three.

export interface PingRulesDef {
  /** DEFAULT: seconds a marker stays visible. */
  readonly lifetimeS: number;
  /** DEFAULT: minimum seconds between one player's pings. */
  readonly cooldownS: number;
  /** Active markers per player: Temps get one personal ping (security section 8), others use Flare Beacons. */
  readonly maxActiveTemp: number;
  readonly maxActiveStaff: number;
}
export interface QuickChatRulesDef {
  /** DEFAULT: at most `burst` phrases per `windowS` per player (server rate limit), then dropped. */
  readonly burst: number;
  readonly windowS: number;
  /** DEFAULT: the same phrase repeated within this many seconds is dropped. */
  readonly sameRepeatS: number;
  /** DEFAULT: bubble lifetime over the avatar, seconds. */
  readonly bubbleS: number;
}
export interface ReportRulesDef {
  /** DEFAULT: cooldown between reports by one player, seconds, and cap per real hour. */
  readonly cooldownS: number;
  readonly maxPerHour: number;
}
export interface VoteKickRulesDef {
  /** Vote duration (security section 8: 60 s). */
  readonly durationS: number;
  /** Majority of online Staff: yes votes needed = floor(online staff * majorityFrac) + 1, never below moderation minVotes. */
  readonly majorityFrac: number;
  /** DEFAULT: minimum seconds a voter must have been in the shift (stands in for the account-age floor). */
  readonly voterMinPresentS: number;
  /** DEFAULT: seconds before the same target can be put to a vote again. */
  readonly retargetCooldownS: number;
}
export interface BanRulesDef {
  /** Supervisor ban length, hours (GDD: 24 h). Holder bans are permanent. */
  readonly supervisorBanHours: number;
  /** Kick block before rejoin, seconds (data-model: in-memory 15 min). */
  readonly kickBlockS: number;
}
export interface LoanerRulesDef {
  /** Best tier any member owns of each tool line is lent, up to this tier. */
  readonly maxToolTier: number;
  /** Vehicles never lent (GDD: below the Behemoth). */
  readonly excludedVehicleKinds: readonly string[];
  /** Loaner items cannot be upgraded or sold, and return on leave. */
  readonly upgradable: boolean;
  /** DEFAULT: minimum seconds between Loaner vehicle summons per Temp. */
  readonly vehicleSummonCooldownS: number;
}
export interface IncidentRulesDef {
  /** DEFAULT: share of each reverted piece's paid price refunded to the shared wallet (1 = made whole). */
  readonly refundFrac: number;
  /** DEFAULT: only builds placed within this many seconds are revertible in one action (0 = no limit). */
  readonly windowS: number;
  /** DEFAULT: reports kept in the save. */
  readonly maxKept: number;
}
export interface TempBuildRulesDef {
  /** Build categories a Temp may place (progression-and-economy section 12: Logistics and Structures only). */
  readonly categories: readonly string[];
  /** Temps may not place within this radius of a Services piece they did not place, metres. */
  readonly nearServicesRadiusM: number;
  /** Nothing may be placed within this radius of outpost services, metres (no-build zone, all roles). */
  readonly noBuildServicesRadiusM: number;
}

export interface SocialRulesTable {
  readonly ping: PingRulesDef;
  readonly quickChat: QuickChatRulesDef;
  readonly report: ReportRulesDef;
  readonly voteKick: VoteKickRulesDef;
  readonly ban: BanRulesDef;
  readonly loaner: LoanerRulesDef;
  readonly incident: IncidentRulesDef;
  readonly tempBuild: TempBuildRulesDef;
}

const RAW_SOCIAL_RULES: SocialRulesTable = {
  ping: { lifetimeS: 8, cooldownS: 3, maxActiveTemp: 1, maxActiveStaff: 3 },
  quickChat: { burst: 4, windowS: 10, sameRepeatS: 3, bubbleS: 5 },
  report: { cooldownS: 30, maxPerHour: 10 },
  voteKick: { durationS: 60, majorityFrac: 0.5, voterMinPresentS: 300, retargetCooldownS: 600 },
  ban: { supervisorBanHours: 24, kickBlockS: 900 },
  loaner: { maxToolTier: 6, excludedVehicleKinds: ["vehicle.behemoth"], upgradable: false, vehicleSummonCooldownS: 5 },
  incident: { refundFrac: 1, windowS: 0, maxKept: 64 },
  tempBuild: { categories: ["logistics", "structures"], nearServicesRadiusM: 10, noBuildServicesRadiusM: 15 },
};

/** Validate the table; returns human-readable issues (empty = valid). */
export function socialRulesIssues(t: SocialRulesTable): string[] {
  const out: string[] = [];
  const pos = (name: string, v: number): void => {
    if (!(Number.isFinite(v) && v > 0)) out.push(`${name}: positive number`);
  };
  pos("ping.lifetimeS", t.ping.lifetimeS);
  pos("ping.cooldownS", t.ping.cooldownS);
  pos("quickChat.burst", t.quickChat.burst);
  pos("quickChat.windowS", t.quickChat.windowS);
  pos("quickChat.sameRepeatS", t.quickChat.sameRepeatS);
  pos("quickChat.bubbleS", t.quickChat.bubbleS);
  pos("report.cooldownS", t.report.cooldownS);
  pos("report.maxPerHour", t.report.maxPerHour);
  pos("voteKick.durationS", t.voteKick.durationS);
  pos("ban.supervisorBanHours", t.ban.supervisorBanHours);
  pos("ban.kickBlockS", t.ban.kickBlockS);
  if (!Number.isInteger(t.ping.maxActiveTemp) || t.ping.maxActiveTemp < 1) out.push("ping.maxActiveTemp: integer >= 1");
  if (!Number.isInteger(t.ping.maxActiveStaff) || t.ping.maxActiveStaff < t.ping.maxActiveTemp) {
    out.push("ping.maxActiveStaff: integer >= maxActiveTemp");
  }
  if (!(t.voteKick.majorityFrac > 0 && t.voteKick.majorityFrac < 1)) out.push("voteKick.majorityFrac: in (0, 1)");
  if (!(t.incident.refundFrac >= 0 && t.incident.refundFrac <= 1)) out.push("incident.refundFrac: in [0, 1]");
  if (!(t.incident.windowS >= 0)) out.push("incident.windowS: non-negative");
  if (!Number.isInteger(t.loaner.maxToolTier) || t.loaner.maxToolTier < 1) out.push("loaner.maxToolTier: integer >= 1");
  if (!(t.tempBuild.noBuildServicesRadiusM >= t.tempBuild.nearServicesRadiusM)) {
    out.push("tempBuild: noBuildServicesRadiusM must be >= nearServicesRadiusM");
  }
  if (t.tempBuild.categories.length === 0) out.push("tempBuild.categories: at least one");
  return out;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function parseSocial(t: SocialRulesTable): SocialRulesTable {
  const issues = socialRulesIssues(t);
  if (issues.length > 0) throw new Error(`social rules failed validation:\n${issues.join("\n")}`);
  return deepFreeze(t);
}

/** Co-op and social rules; validated and frozen. */
export const SOCIAL_RULES: SocialRulesTable = parseSocial(RAW_SOCIAL_RULES);
