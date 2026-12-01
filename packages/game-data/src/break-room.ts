// Break Room activity rules (M3-W3-T04; contract sim/break-room). Sim-facing table next to `SOCIAL_RULES`; validated and
// frozen at load. Pure: no DOM, no Node, no three. Launch speeds / pitch / release height of a toss come from
// tool-feel.json (the carried-puck throw), gravity from movement.json; only the game rules live here.

export interface PuckTossRulesDef {
  /** Tosses in one round. */
  readonly tossesPerRound: number;
  /** Lane length (toss line to target centre) of each toss, metres; length = tossesPerRound. */
  readonly lanesM: readonly number[];
  /** Ring radii from the target centre, metres, inner first (index 0 = bull). */
  readonly ringRadiiM: readonly number[];
  /** Points per ring, same length as ringRadiiM. */
  readonly ringPoints: readonly number[];
  /** Full lateral aim travel, degrees each side of the lane. */
  readonly maxAimDeg: number;
  /** Minimum time between two tosses of one member, seconds (after the previous landing). */
  readonly tossCooldownS: number;
  /** An idle round ends after this long, seconds. */
  readonly roundTimeoutS: number;
  /** Round score needed per medal (gold >= silver >= bronze). */
  readonly medalScores: { readonly gold: number; readonly silver: number; readonly bronze: number };
  /** Per-Contract board entries kept (best round per member). */
  readonly boardSize: number;
}

export interface NoticeBoardRulesDef {
  /** Notices pinned at once; the oldest is taken down when a new one would exceed it. */
  readonly maxNotices: number;
  /** Notices one author may have pinned at once. */
  readonly maxPerAuthor: number;
  /** Minimum time between two posts of one member, seconds. */
  readonly postCooldownS: number;
  /** Lowest Contract role allowed to post free text (presets are open to every member). */
  readonly freeTextMinRole: "temp" | "staff" | "supervisor" | "holder";
  /** Lowest Contract role allowed to take down someone else's notice. */
  readonly moderateMinRole: "temp" | "staff" | "supervisor" | "holder";
}

export interface BreakRoomRulesTable {
  /** Members must stand within this many metres of an outpost pad centre (the compound holds the Break Room). */
  readonly reachFromOutpostM: number;
  readonly puckToss: PuckTossRulesDef;
  readonly noticeBoard: NoticeBoardRulesDef;
}

const RAW_BREAK_ROOM_RULES: BreakRoomRulesTable = {
  reachFromOutpostM: 75,
  puckToss: {
    tossesPerRound: 5,
    // Reachable range at 4-8 m/s, 30 deg, 1.2 m release, 1.62 m/s2 is ~10-36 m.
    lanesM: [16, 20, 24, 28, 32],
    ringRadiiM: [0.6, 1.5, 3],
    ringPoints: [10, 5, 2],
    maxAimDeg: 12,
    tossCooldownS: 0.75,
    roundTimeoutS: 120,
    medalScores: { gold: 40, silver: 25, bronze: 12 },
    boardSize: 8,
  },
  noticeBoard: {
    maxNotices: 12,
    maxPerAuthor: 3,
    postCooldownS: 20,
    freeTextMinRole: "staff",
    moderateMinRole: "staff",
  },
};

/** Validate the table; returns human-readable issues (empty = valid). */
export function breakRoomRulesIssues(t: BreakRoomRulesTable): string[] {
  const out: string[] = [];
  const pos = (name: string, v: number): void => {
    if (!(Number.isFinite(v) && v > 0)) out.push(`${name}: positive number`);
  };
  const int = (name: string, v: number, min: number, max: number): void => {
    if (!(Number.isInteger(v) && v >= min && v <= max)) out.push(`${name}: integer in [${min}, ${max}]`);
  };
  pos("reachFromOutpostM", t.reachFromOutpostM);
  const p = t.puckToss;
  int("puckToss.tossesPerRound", p.tossesPerRound, 1, 20);
  if (p.lanesM.length !== p.tossesPerRound) out.push("puckToss.lanesM: one lane per toss");
  p.lanesM.forEach((v, i) => pos(`puckToss.lanesM[${i}]`, v));
  if (p.ringRadiiM.length < 1 || p.ringRadiiM.length > 8) out.push("puckToss.ringRadiiM: 1 to 8 rings");
  if (p.ringPoints.length !== p.ringRadiiM.length) out.push("puckToss.ringPoints: one per ring");
  for (let i = 0; i < p.ringRadiiM.length; i++) {
    pos(`puckToss.ringRadiiM[${i}]`, p.ringRadiiM[i]!);
    if (i > 0 && !(p.ringRadiiM[i]! > p.ringRadiiM[i - 1]!)) out.push("puckToss.ringRadiiM: strictly increasing");
    int(`puckToss.ringPoints[${i}]`, p.ringPoints[i] ?? -1, 0, 1000);
  }
  if (!(p.maxAimDeg > 0 && p.maxAimDeg <= 45)) out.push("puckToss.maxAimDeg: in (0, 45]");
  if (!(p.tossCooldownS >= 0)) out.push("puckToss.tossCooldownS: non-negative");
  pos("puckToss.roundTimeoutS", p.roundTimeoutS);
  const m = p.medalScores;
  if (!(m.gold >= m.silver && m.silver >= m.bronze && m.bronze > 0))
    out.push("puckToss.medalScores: gold >= silver >= bronze > 0");
  int("puckToss.boardSize", p.boardSize, 1, 10);
  const n = t.noticeBoard;
  int("noticeBoard.maxNotices", n.maxNotices, 1, 16);
  int("noticeBoard.maxPerAuthor", n.maxPerAuthor, 1, n.maxNotices);
  if (!(n.postCooldownS >= 0)) out.push("noticeBoard.postCooldownS: non-negative");
  return out;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function parseBreakRoom(t: BreakRoomRulesTable): BreakRoomRulesTable {
  const issues = breakRoomRulesIssues(t);
  if (issues.length > 0) throw new Error(`break room rules failed validation:\n${issues.join("\n")}`);
  return deepFreeze(t);
}

/** Break Room activity rules; validated and frozen. */
export const BREAK_ROOM_RULES: BreakRoomRulesTable = parseBreakRoom(RAW_BREAK_ROOM_RULES);
