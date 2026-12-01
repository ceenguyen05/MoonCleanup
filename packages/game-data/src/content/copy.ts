// Player-facing copy owned by game-design (M1-W8-T03): DOT chime/radio lines, Induction/Probation step text, the DOT
// Handbook and achievement wording. Plain JSON (no zod schema yet; see the T03 hand-back for the proposed schema), frozen
// at import. Ids match game-data ids (`onboarding.*`, `achievement.*`) and `UiDotLine.textId` (`dot.*`).
// Templates use `{name}` placeholders, filled by the client's `formatString`.
import achievementText from "./achievement-text.json" with { type: "json" };
import dotLines from "./dot-lines.json" with { type: "json" };
import handbook from "./handbook.json" with { type: "json" };
import onboardingText from "./onboarding-text.json" with { type: "json" };

/** `chime`: short bark after DOT's two-note bloop (aim <= 12 words). `radio`: longer line through the radio chain. */
export type DotChannel = "chime" | "radio";
export type DotLinePriority = "action" | "progress" | "ambient";

export interface DotLineDef {
  readonly text: string;
  readonly channel: DotChannel;
  /** Matches `DotMessageEvent.priority`. */
  readonly priority: DotLinePriority;
  /** Suggested trigger: `<event name>[:<qualifier>]` (documentation for the writer that emits the line). */
  readonly event: string;
  /** Say once per session (a tip) rather than every time. */
  readonly once: boolean;
}

export interface StepTextDef {
  readonly title: string;
  readonly hint: string;
}

export interface AchievementTextDef {
  readonly description: string;
  readonly flavor: string;
}

export type HandbookChapterId =
  | "getting_started"
  | "cleaning"
  | "selling"
  | "upgrades"
  | "vehicles"
  | "robots"
  | "coop"
  | "controls"
  | "accessibility";

export interface HandbookChapterDef {
  readonly title: string;
  readonly paragraphs: readonly string[];
  readonly keys: Readonly<Record<"kbm" | "xbox" | "playstation", string>>;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Every DOT line by `textId`, with channel/priority/trigger metadata. */
export const DOT_LINE_DEFS: Readonly<Record<string, DotLineDef>> = deepFreeze(
  dotLines.lines as Record<string, DotLineDef>,
);

/** `textId` -> template only: drop-in for the client's `STRINGS.dotLines`. */
export const DOT_LINES: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(Object.entries(DOT_LINE_DEFS).map(([id, def]) => [id, def.text])),
);

/** Rotating tips on the waking/loading screen (SCR-03). */
export const WAKING_DOT_LINES: readonly string[] = deepFreeze([...dotLines.waking]);

/** Induction (and Probation) step text keyed by `onboarding.*` id: drop-in for `STRINGS.induction.steps`. */
export const INDUCTION_STEP_TEXT: Readonly<Record<string, StepTextDef>> = deepFreeze(
  onboardingText.steps as Record<string, StepTextDef>,
);
export const PROBATION_STEP_TEXT: Readonly<Record<string, StepTextDef>> = deepFreeze(
  onboardingText.probation as Record<string, StepTextDef>,
);
export const INDUCTION_COPY = deepFreeze({
  completeTitle: onboardingText.completeTitle,
  completeBody: onboardingText.completeBody,
  suggestOnly: onboardingText.suggestOnly,
});

/** Handbook chapters: drop-in for `STRINGS.handbook.chapters`. */
export const HANDBOOK_CHAPTERS: Readonly<Record<HandbookChapterId, HandbookChapterDef>> = deepFreeze(
  handbook.chapters as Record<HandbookChapterId, HandbookChapterDef>,
);

/** Achievement description (what to do) and flavor (DOT's remark) by `achievement.*` id. Names stay in achievements.json. */
export const ACHIEVEMENT_TEXT: Readonly<Record<string, AchievementTextDef>> = deepFreeze(
  achievementText as Record<string, AchievementTextDef>,
);

/** Template for a DOT line, or `null` for an unknown id. */
export function dotLine(textId: string): string | null {
  return DOT_LINE_DEFS[textId]?.text ?? null;
}

/**
 * Copy-coverage issues against the loaded tables (empty when complete): every Induction/Probation step and every
 * achievement has text, and no copy row points at a missing id. Cheap; intended for a game-data test later.
 */
export function copyIssues(data: {
  readonly onboarding: { readonly induction: readonly { id: string }[]; readonly probation: readonly { id: string }[] };
  readonly achievements: { readonly achievements: readonly { id: string }[] };
}): string[] {
  const issues: string[] = [];
  const induction = new Set(data.onboarding.induction.map((s) => s.id));
  const probation = new Set(data.onboarding.probation.map((s) => s.id));
  const achievements = new Set(data.achievements.achievements.map((a) => a.id));
  for (const id of induction) if (!INDUCTION_STEP_TEXT[id]) issues.push(`induction step ${id} has no text`);
  for (const id of probation) if (!PROBATION_STEP_TEXT[id]) issues.push(`probation step ${id} has no text`);
  for (const id of achievements) if (!ACHIEVEMENT_TEXT[id]) issues.push(`${id} has no description`);
  for (const id of Object.keys(INDUCTION_STEP_TEXT)) if (!induction.has(id)) issues.push(`text for unknown step ${id}`);
  for (const id of Object.keys(PROBATION_STEP_TEXT)) if (!probation.has(id)) issues.push(`text for unknown step ${id}`);
  for (const id of Object.keys(ACHIEVEMENT_TEXT)) if (!achievements.has(id)) issues.push(`text for unknown ${id}`);
  return issues;
}
