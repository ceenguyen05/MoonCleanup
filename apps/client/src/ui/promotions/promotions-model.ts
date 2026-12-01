// Pure view-model of the full Promotions Board (hub + 5 departments, 23 nodes, 18 Dust Cell levels). No React, no DOM.
//
// Local adapter (until the v2 slice merge, M2-W0-T04): the board always lists all 23 nodes. A node the store already
// reports (`state.board.nodes`, a `UiBoardNode`) is shown with the store's level, cost and prerequisite flag; a node the
// store does not carry yet is shown as "not posted" (level 0, locked). Prerequisite text prefers the catalog below,
// which knows the level each prerequisite needs ("Needs Broad Strokes 1"); the store only carries ids. Costs, levels and
// who may buy stay the sim's business: this file only decides what the screen shows.

import type { UiBoardNode } from "@moon-cleanup/shared";
import { STRINGS, formatString } from "../strings";
import { departmentName, lm, nodeName } from "../menus/menu-model";

const P = STRINGS.promotions;

export type PromotionTier = "root" | "secondary" | "capstone";

/** One prerequisite: node id and the level it must have reached. */
export interface PromotionReq {
  readonly nodeId: string;
  readonly level: number;
}

interface CatalogEntry {
  readonly nodeId: string;
  readonly departmentId: string;
  readonly tier: PromotionTier;
  readonly max: number;
  readonly reqs: readonly PromotionReq[];
  /** "Any Dust Cell line at this level" (Overflow Former). */
  readonly anyCellLevel?: number;
}

export const DUST_CELL_NODE_IDS = [
  "node.dust_cell_desk_duster",
  "node.dust_cell_crescent_squeegee",
  "node.dust_cell_bristle_broom",
  "node.dust_cell_lane_broom",
  "node.dust_cell_static_rake",
  "node.dust_cell_ion_curtain",
] as const;

/** Base Cell capacity in kg per tool line (progression-and-economy section 5); levels I..III multiply it. */
const CELL_BASE_KG: Readonly<Record<string, number>> = {
  "node.dust_cell_desk_duster": 4,
  "node.dust_cell_crescent_squeegee": 8,
  "node.dust_cell_bristle_broom": 15,
  "node.dust_cell_lane_broom": 30,
  "node.dust_cell_static_rake": 55,
  "node.dust_cell_ion_curtain": 110,
};
export const CELL_LEVEL_FACTOR = [1, 1.75, 2.75, 4] as const;

const STORAGE = "department.storage";
const TECHNIQUE = "department.technique";
const FITNESS = "department.fitness";
const HAULAGE = "department.haulage";
const ACCOUNTS = "department.accounts";

const cell = (nodeId: string): CatalogEntry => ({
  nodeId,
  departmentId: STORAGE,
  tier: "root",
  max: 3,
  reqs: [],
});
const root = (nodeId: string, departmentId: string): CatalogEntry => ({
  nodeId,
  departmentId,
  tier: "root",
  max: 3,
  reqs: [],
});
const secondary = (nodeId: string, departmentId: string, rootId: string): CatalogEntry => ({
  nodeId,
  departmentId,
  tier: "secondary",
  max: 2,
  reqs: [{ nodeId: rootId, level: 1 }],
});
const capstone = (
  nodeId: string,
  departmentId: string,
  rootId: string,
  secondaries: readonly [string, string],
): CatalogEntry => ({
  nodeId,
  departmentId,
  tier: "capstone",
  max: 1,
  reqs: [
    { nodeId: rootId, level: 3 },
    { nodeId: secondaries[0], level: 2 },
    { nodeId: secondaries[1], level: 2 },
  ],
});

/** The 23 nodes of the board in display order (the Employee Badge hub is not a node: it is always owned). */
export const PROMOTION_CATALOG: readonly CatalogEntry[] = [
  ...DUST_CELL_NODE_IDS.map(cell),
  { nodeId: "node.densifier", departmentId: STORAGE, tier: "secondary", max: 2, reqs: [] },
  {
    nodeId: "node.overflow_former",
    departmentId: STORAGE,
    tier: "capstone",
    max: 1,
    reqs: [{ nodeId: "node.densifier", level: 2 }],
    anyCellLevel: 3,
  },
  root("node.broad_strokes", TECHNIQUE),
  secondary("node.scour", TECHNIQUE, "node.broad_strokes"),
  secondary("node.telescoping_pole", TECHNIQUE, "node.broad_strokes"),
  capstone("node.master_stroke", TECHNIQUE, "node.broad_strokes", ["node.scour", "node.telescoping_pole"]),
  root("node.cadence", FITNESS),
  {
    nodeId: "node.loft",
    departmentId: FITNESS,
    tier: "secondary",
    max: 2,
    reqs: [{ nodeId: "node.cadence", level: 1 }],
  },
  {
    nodeId: "node.second_wind",
    departmentId: FITNESS,
    tier: "capstone",
    max: 1,
    reqs: [
      { nodeId: "node.cadence", level: 3 },
      { nodeId: "node.loft", level: 2 },
    ],
  },
  root("node.quick_pour", HAULAGE),
  secondary("node.puck_magnet", HAULAGE, "node.quick_pour"),
  secondary("node.strong_arm", HAULAGE, "node.quick_pour"),
  capstone("node.smooth_handoff", HAULAGE, "node.quick_pour", ["node.puck_magnet", "node.strong_arm"]),
  root("node.rate_review", ACCOUNTS),
  secondary("node.rebate", ACCOUNTS, "node.rate_review"),
  secondary("node.stamp_premium", ACCOUNTS, "node.rate_review"),
  capstone("node.golden_handshake", ACCOUNTS, "node.rate_review", ["node.rebate", "node.stamp_premium"]),
];

export type PromotionState = "owned" | "affordable" | "short" | "locked";

export interface PromotionNodeView {
  readonly nodeId: string;
  readonly name: string;
  readonly effect: string | null;
  readonly departmentId: string;
  readonly tier: PromotionTier;
  readonly level: number;
  readonly max: number;
  readonly nextCostLm: number | null;
  readonly state: PromotionState;
  /** The store carries this node (false: shown as "not posted"). */
  readonly posted: boolean;
  /** Plain-language reason it is locked or short; `null` when buyable or maxed. */
  readonly reason: string | null;
  /** The full prerequisite line ("Needs Broad Strokes 1"), shown whether or not it is met; `null` when there is none. */
  readonly needs: string | null;
  /** Dust Cell lines: capacity now and after the next level; `null` for other nodes. */
  readonly capacity: { readonly nowKg: number; readonly nextKg: number | null; readonly text: string } | null;
}

export interface PromotionDepartmentView {
  readonly departmentId: string;
  readonly name: string;
  readonly nodes: readonly PromotionNodeView[];
  readonly levelsOwned: number;
  readonly levelsMax: number;
}

export interface PromotionsView {
  readonly departments: readonly PromotionDepartmentView[];
  readonly cells: readonly PromotionNodeView[];
  readonly nodeCount: number;
  readonly levelsOwned: number;
  readonly levelsMax: number;
  readonly cellLevelsOwned: number;
  readonly cellLevelsMax: number;
}

const KG = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

export function cellCapacityKg(nodeId: string, level: number): number | null {
  const base = CELL_BASE_KG[nodeId];
  if (base === undefined) return null;
  const factor = CELL_LEVEL_FACTOR[Math.min(Math.max(Math.floor(level), 0), 3)] ?? 1;
  return base * factor;
}

function capacityOf(nodeId: string, level: number, max: number): PromotionNodeView["capacity"] {
  const nowKg = cellCapacityKg(nodeId, level);
  if (nowKg === null) return null;
  const nextKg = level >= max ? null : cellCapacityKg(nodeId, level + 1);
  const now = KG.format(nowKg);
  const text =
    nextKg === null
      ? formatString(P.capacityMax, { kg: now })
      : formatString(P.capacity, { from: now, to: KG.format(nextKg) });
  return { nowKg, nextKg, text };
}

function reqName(req: PromotionReq): string {
  return `${nodeName(req.nodeId) ?? P.locked} ${req.level}`;
}

/** Prerequisites still unmet, judged from the catalog and the levels the store reports. */
function unmetFromCatalog(entry: CatalogEntry, levelOf: (id: string) => number): string[] {
  const unmet = entry.reqs.filter((req) => levelOf(req.nodeId) < req.level).map(reqName);
  if (entry.anyCellLevel !== undefined) {
    const best = DUST_CELL_NODE_IDS.reduce((top, id) => Math.max(top, levelOf(id)), 0);
    if (best < entry.anyCellLevel) unmet.push(formatString(P.needsAny, { level: entry.anyCellLevel }));
  }
  return unmet;
}

function needsLine(entry: CatalogEntry): string | null {
  const names = entry.reqs.map(reqName);
  if (entry.anyCellLevel !== undefined) names.push(formatString(P.needsAny, { level: entry.anyCellLevel }));
  return names.length === 0 ? null : formatString(P.needsLine, { names: names.join(", ") });
}

function buildNode(
  entry: CatalogEntry,
  stored: UiBoardNode | undefined,
  levelOf: (id: string) => number,
  available: number,
): PromotionNodeView {
  const level = stored?.level ?? 0;
  const max = stored?.max ?? entry.max;
  const nextCostLm = stored === undefined || level >= max ? null : stored.nextCostLm;
  const unmet = unmetFromCatalog(entry, levelOf);
  const prereqMet = stored === undefined ? false : stored.prereqMet && unmet.length === 0;
  let state: PromotionState;
  let reason: string | null = null;
  if (level >= max && stored !== undefined) state = "owned";
  else if (!prereqMet) {
    state = "locked";
    if (stored === undefined) reason = P.notPosted;
    else if (unmet.length > 0) reason = formatString(P.needsLine, { names: unmet.join(", ") });
    else {
      const names = stored.requires.map((id) => nodeName(id) ?? STRINGS.menus.console.needsOther);
      reason = formatString(P.needsLine, { names: names.join(", ") });
    }
  } else if (nextCostLm !== null && available < nextCostLm) {
    state = "short";
    reason = formatString(P.needMore, { amount: lm(nextCostLm - available) });
  } else state = "affordable";
  return {
    nodeId: entry.nodeId,
    name: nodeName(entry.nodeId) ?? "",
    effect: (P.effects as Readonly<Record<string, string | undefined>>)[entry.nodeId] ?? null,
    departmentId: entry.departmentId,
    tier: entry.tier,
    level,
    max,
    nextCostLm,
    state,
    posted: stored !== undefined,
    reason,
    needs: needsLine(entry),
    capacity: capacityOf(entry.nodeId, level, max),
  };
}

/** Builds the whole board view from the store's nodes and the Lumens the player can spend right now. */
export function buildPromotionsView(nodes: readonly UiBoardNode[], availableLm: number): PromotionsView {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const levelOf = (id: string): number => byId.get(id)?.level ?? 0;
  const views = PROMOTION_CATALOG.map((entry) => buildNode(entry, byId.get(entry.nodeId), levelOf, availableLm));
  const cells = views.filter((view) => (DUST_CELL_NODE_IDS as readonly string[]).includes(view.nodeId));
  const departments = STRINGS.promotions.departmentOrder.map((departmentId) => {
    const members = views.filter((view) => view.departmentId === departmentId);
    return {
      departmentId,
      name: departmentName(departmentId) ?? "",
      nodes: members,
      levelsOwned: members.reduce((sum, view) => sum + view.level, 0),
      levelsMax: members.reduce((sum, view) => sum + view.max, 0),
    };
  });
  return {
    departments,
    cells,
    nodeCount: views.length,
    levelsOwned: views.reduce((sum, view) => sum + view.level, 0),
    levelsMax: views.reduce((sum, view) => sum + view.max, 0),
    cellLevelsOwned: cells.reduce((sum, view) => sum + view.level, 0),
    cellLevelsMax: cells.reduce((sum, view) => sum + view.max, 0),
  };
}

/** Non-cell nodes of a department grouped by tier, for the root / secondary / capstone columns. */
export function tiersOf(
  nodes: readonly PromotionNodeView[],
): ReadonlyArray<{ readonly tier: PromotionTier; readonly nodes: readonly PromotionNodeView[] }> {
  const tiers: PromotionTier[] = ["root", "secondary", "capstone"];
  return tiers
    .map((tier) => ({ tier, nodes: nodes.filter((node) => node.tier === tier) }))
    .filter((group) => group.nodes.length > 0);
}

/** Accessible one-line status of a node (state is text, never colour alone). */
export function nodeStatusText(node: PromotionNodeView): string {
  if (node.state === "owned") return P.state.owned;
  if (node.state === "locked") return P.state.locked;
  if (node.state === "short") return P.state.short;
  return node.level > 0 ? P.state.started : P.state.affordable;
}
