// Pure view-model of the Build palette (Parts Catalog): the readout the integrator feeds, the catalogue grouping helper
// (catalogue rows -> categories -> shapes -> thickness variants), and every text derived from it. No React, no DOM, no
// three.js (the UI never imports three).

import { formatString, STRINGS } from "../strings";

const S = STRINGS.build;

export const BUILD_CATEGORY_IDS = ["decks", "gantries", "rails", "panels"] as const;
export type BuildCategoryId = (typeof BUILD_CATEGORY_IDS)[number];

export type BuildSnapMode = "grid" | "half" | "free";
export type BuildPlacementState = "none" | "valid" | "invalid";
export type BuildInvalidReason = keyof typeof STRINGS.build.reasons;
/** Hint rows of the palette: the catalogue's own, plus Reposition / Recolour / Incident Report (labels below until strings.ts has them). */
export type BuildExtraHintKey = "move" | "recolour" | "revert";
export type BuildHintKey = keyof typeof STRINGS.build.hints | BuildExtraHintKey;

/** One thickness / size variant of a shape: the catalogue piece the intent places. */
export interface BuildVariant {
  /** `build-pieces.json` id (`piece.deck_square_2m_t050`). */
  readonly pieceId: string;
  /** Deck plate thickness in metres; `null` for pieces without thickness variants. */
  readonly thicknessM: number | null;
  readonly priceLm: number;
}

export interface BuildShape {
  /** Kit shape id without the thickness suffix (`deck_square_2m`). */
  readonly shape: string;
  /** Display name from the naming bible (thickness stripped). */
  readonly name: string;
  readonly variants: readonly BuildVariant[];
  /** Finish ids this shape can be placed in (`finish.brushed`...). */
  readonly finishes: readonly string[];
  /** Pieces the player has not unlocked are listed but refuse selection. */
  readonly locked: boolean;
}

export interface BuildCategory {
  readonly id: BuildCategoryId;
  readonly shapes: readonly BuildShape[];
}

export interface BuildPlacement {
  readonly state: BuildPlacementState;
  readonly reason: BuildInvalidReason | null;
  readonly costLm: number;
}

/** What the integrator feeds in (`UiModule.setBuildReadout`), at most ~15 Hz or on change. */
export interface BuildReadout {
  /** Build mode: the Assembly Gun is in hand and the palette is shown. */
  readonly active: boolean;
  readonly categories: readonly BuildCategory[];
  readonly category: BuildCategoryId;
  /** Selected kit shape, `null` before the first pick. */
  readonly shape: string | null;
  /** Selected catalogue piece (shape + thickness variant). */
  readonly pieceId: string | null;
  readonly finishId: string | null;
  /** Whole degrees 0..359. */
  readonly yawDeg: number;
  readonly snap: BuildSnapMode;
  readonly placement: BuildPlacement;
  /** Key glyphs for the hint row (the input layer knows the bindings); missing entries fall back to the defaults. */
  readonly keys?: Partial<Record<BuildHintKey, string>>;
}

export const EMPTY_BUILD_READOUT: BuildReadout = {
  active: false,
  categories: [],
  category: "decks",
  shape: null,
  pieceId: null,
  finishId: null,
  yawDeg: 0,
  snap: "grid",
  placement: { state: "none", reason: null, costLm: 0 },
};

// ---- catalogue grouping ----

/** The slice of a `build-pieces.json` row the grouping needs. */
export interface CataloguePieceRow {
  readonly id: string;
  readonly priceLm: number;
  readonly finishes: readonly string[];
}

const THICKNESS_SUFFIX = /^(.*)_t(\d{3})$/;
const THICKNESS_NAME_TAIL = /, \d+(?:\.\d+)? m$/;

export function categoryOfShape(shape: string): BuildCategoryId | null {
  if (shape.startsWith("deck_")) return "decks";
  if (shape.startsWith("gantry_")) return "gantries";
  if (shape.startsWith("handrail_") || shape.startsWith("lamp_pylon") || shape.startsWith("brightside_"))
    return "rails";
  if (shape.startsWith("panel_")) return "panels";
  return null;
}

/** `piece.deck_square_2m_t050` -> `{ shape: "deck_square_2m", thicknessM: 0.5 }`. */
export function splitPieceId(pieceId: string): { readonly shape: string; readonly thicknessM: number | null } {
  const bare = pieceId.startsWith("piece.") ? pieceId.slice(6) : pieceId;
  const match = THICKNESS_SUFFIX.exec(bare);
  if (match?.[1] === undefined || match[2] === undefined) return { shape: bare, thicknessM: null };
  return { shape: match[1], thicknessM: Number(match[2]) / 100 };
}

/**
 * Groups catalogue rows into the four structure categories. `names` is the naming-bible display-name table
 * (`piece.deck_square_2m_t050` -> "Deck Plate, Square 2 m, 0.5 m"); the thickness tail is stripped from shapes that have
 * thickness variants. `unlocked` (optional) marks shapes the player can place; absent = all unlocked.
 */
export function deriveBuildCatalogue(
  rows: readonly CataloguePieceRow[],
  names: Readonly<Record<string, string>>,
  unlocked?: (pieceId: string) => boolean,
): readonly BuildCategory[] {
  const byCategory = new Map<BuildCategoryId, Map<string, BuildShape>>();
  for (const id of BUILD_CATEGORY_IDS) byCategory.set(id, new Map());
  for (const row of rows) {
    const { shape, thicknessM } = splitPieceId(row.id);
    const category = categoryOfShape(shape);
    if (category === null) continue;
    const bucket = byCategory.get(category) as Map<string, BuildShape>;
    const variant: BuildVariant = { pieceId: row.id, thicknessM, priceLm: row.priceLm };
    const rowLocked = unlocked !== undefined && !unlocked(row.id);
    const existing = bucket.get(shape);
    if (existing === undefined) {
      const full = names[row.id] ?? shape;
      bucket.set(shape, {
        shape,
        name: thicknessM === null ? full : full.replace(THICKNESS_NAME_TAIL, ""),
        variants: [variant],
        finishes: row.finishes,
        locked: rowLocked,
      });
    } else {
      bucket.set(shape, {
        ...existing,
        variants: [...existing.variants, variant].sort((a, b) => (a.thicknessM ?? 0) - (b.thicknessM ?? 0)),
        locked: existing.locked && rowLocked,
      });
    }
  }
  return BUILD_CATEGORY_IDS.map((id) => ({
    id,
    shapes: [...(byCategory.get(id) as Map<string, BuildShape>).values()],
  }));
}

// ---- view derivation ----

export interface BuildShapeView {
  readonly shape: BuildShape;
  readonly selected: boolean;
  readonly priceText: string;
  readonly label: string;
}

export interface BuildThicknessView {
  readonly variant: BuildVariant;
  readonly selected: boolean;
  readonly text: string;
  readonly label: string;
}

export interface BuildFinishView {
  /** Catalogue finish id the select intent carries. */
  readonly id: string;
  /** Art-direction finish id the swatch is drawn as (`finish.brushed|tread|mesh|glow|chevron`). */
  readonly artId: string;
  readonly name: string;
  readonly selected: boolean;
  readonly label: string;
}

export interface BuildStatusView {
  readonly state: BuildPlacementState;
  readonly text: string;
}

export const categoryName = (id: BuildCategoryId): string => S.categories[id];

/** The art-direction §7.3 finish set shown in the palette. */
export const ART_FINISH_IDS: ReadonlySet<string> = new Set([
  "finish.brushed",
  "finish.tread",
  "finish.mesh",
  "finish.glow",
  "finish.chevron",
]);

/** The art-direction finish a catalogue finish id is drawn as (the catalogue lists the five art ids; unknown = Brushed). */
export function artFinishOf(id: string | null): string {
  return id !== null && ART_FINISH_IDS.has(id) ? id : "finish.brushed";
}

export function finishName(id: string): string {
  const art = artFinishOf(id);
  const names = S.finishes as Readonly<Record<string, string>>;
  return names[art] ?? names[id] ?? id;
}

const trimNumber = (n: number): string => String(Number(n.toFixed(2)));
const lmText = (n: number): string => String(Math.round(n));

export function categoryOf(readout: BuildReadout): BuildCategory | null {
  return readout.categories.find((c) => c.id === readout.category) ?? null;
}

export function selectedShape(readout: BuildReadout): BuildShape | null {
  if (readout.shape === null) return null;
  return categoryOf(readout)?.shapes.find((s) => s.shape === readout.shape) ?? null;
}

export function deriveShapes(readout: BuildReadout): readonly BuildShapeView[] {
  const category = categoryOf(readout);
  if (category === null) return [];
  return category.shapes.map((shape) => {
    const current = shape.variants.find((v) => v.pieceId === readout.pieceId) ?? shape.variants[0];
    const cost = lmText(current?.priceLm ?? 0);
    return {
      shape,
      selected: shape.shape === readout.shape,
      priceText: formatString(S.price, { cost }),
      label: formatString(S.shapeLabel, { name: shape.name, cost }),
    };
  });
}

export function deriveThickness(readout: BuildReadout): readonly BuildThicknessView[] {
  const shape = selectedShape(readout);
  if (shape === null || shape.variants.length < 2 || shape.variants.some((v) => v.thicknessM === null)) return [];
  return shape.variants.map((variant) => {
    const m = trimNumber(variant.thicknessM ?? 0);
    return {
      variant,
      selected: variant.pieceId === readout.pieceId,
      text: formatString(S.thicknessOption, { m }),
      label: formatString(S.thicknessLabel, { m, cost: lmText(variant.priceLm) }),
    };
  });
}

export function deriveFinishes(readout: BuildReadout): readonly BuildFinishView[] {
  const shape = selectedShape(readout);
  if (shape === null) return [];
  const seen = new Set<string>();
  const selectedArt = artFinishOf(readout.finishId);
  const views: BuildFinishView[] = [];
  for (const id of shape.finishes) {
    const artId = artFinishOf(id);
    if (seen.has(artId)) continue;
    seen.add(artId);
    const name = finishName(id);
    views.push({ id, artId, name, selected: artId === selectedArt, label: formatString(S.finishLabel, { name }) });
  }
  return views;
}

export function deriveStatus(placement: BuildPlacement): BuildStatusView {
  switch (placement.state) {
    case "valid":
      return { state: "valid", text: formatString(S.status.valid, { cost: lmText(placement.costLm) }) };
    case "invalid":
      return {
        state: "invalid",
        text: formatString(S.status.invalid, {
          reason: placement.reason === null ? S.reasons.no_surface : S.reasons[placement.reason],
        }),
      };
    default:
      return { state: "none", text: S.status.none };
  }
}

export const snapModeText = (mode: BuildSnapMode): string => S.snapModes[mode];

export function hintKey(readout: BuildReadout, key: BuildHintKey): string {
  const given = readout.keys?.[key];
  if (given !== undefined) return given;
  const own = (S.keyDefaults as Readonly<Record<string, string>>)[key];
  return own ?? key;
}

/** Text of a hint row. */
export function hintLabel(key: BuildHintKey): string {
  const own = (S.hints as Readonly<Record<string, string>>)[key];
  return own ?? key;
}

/** Next / previous entry of a cyclic list by id (used for the keyboard cycles; wraps). */
export function cycle<T>(list: readonly T[], index: number, step: 1 | -1): T | null {
  if (list.length === 0) return null;
  const from = index < 0 ? (step === 1 ? -1 : 0) : index;
  return list[(from + step + list.length) % list.length] ?? null;
}
