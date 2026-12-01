// Validation + freezing of the game-data bundle (progression-and-economy.md section 21).
import {
  CustomProgressionBundleSchema,
  GameDataBundleSchema,
  customProgressionRefIssues,
  type CustomProgressionBundle,
  type GameDataBundle,
} from "@moon-cleanup/shared";
import { RAW_CUSTOM_PROGRESSION, RAW_GAME_DATA } from "./raw";

export type GameData = GameDataBundle;
/** The five Brightside Program tables (custom progression), validated and frozen. */
export type CustomProgressionData = CustomProgressionBundle;

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Parses `{ [table]: json }` with `GameDataBundleSchema`; throws one error listing every issue path. */
export function parseGameData(raw: unknown): GameData {
  const result = GameDataBundleSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new Error(`game-data failed validation:\n${lines.join("\n")}`);
  }
  return deepFreeze(result.data);
}

/**
 * Parses the custom-progression tables with `CustomProgressionBundleSchema`, then checks their references into the
 * baseline tables (`customProgressionRefIssues`: feature ids, Refit/Grade/Core Sample review ids). One error lists every issue.
 */
export function parseCustomProgression(raw: unknown, base: GameData): CustomProgressionData {
  const result = CustomProgressionBundleSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new Error(`custom-progression failed validation:\n${lines.join("\n")}`);
  }
  const refIssues = customProgressionRefIssues(result.data, base);
  if (refIssues.length > 0) {
    const lines = refIssues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`custom-progression failed reference checks:\n${lines.join("\n")}`);
  }
  return deepFreeze(result.data);
}

let cached: GameData | undefined;
let cachedCustom: CustomProgressionData | undefined;

/**
 * The validated, deeply frozen tables shipped in `packages/game-data/data`. Parsed once, on first call. The custom
 * progression tables are validated in the same call so a bad table fails loudly at boot.
 */
export function loadGameData(): GameData {
  if (cached === undefined) {
    const data = parseGameData(RAW_GAME_DATA);
    cachedCustom = parseCustomProgression(RAW_CUSTOM_PROGRESSION, data);
    cached = data;
  }
  return cached;
}

/** The validated Brightside Program tables; `custom["custom-progression"].enabled` is the master switch. */
export function loadCustomProgression(): CustomProgressionData {
  loadGameData();
  if (cachedCustom === undefined) throw new Error("custom-progression tables were not loaded");
  return cachedCustom;
}
