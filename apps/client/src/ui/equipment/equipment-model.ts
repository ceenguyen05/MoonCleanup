// Equipment Tuning panel model (M4-20): pure derivation of per-owner tree rows from the game-data table plus the
// `sharedUpgrades` subset the integrator feeds. No DOM. Mirrors the sim rules (packages/sim/src/unlocks/equipment-trees.ts):
// tier 1 trunk, tier 2 branches exclusive, tier 3 needs its branch's tier 2; fittings 1 owned / 2 fitted, one per slot.

import {
  EQUIPMENT_TREES,
  FITTING_FITTED,
  FITTING_PREFIX,
  TREE_NODE_PREFIX,
  treeOwnerShort,
  type EquipmentTreeEffect,
} from "@moon-cleanup/game-data";
import { STRINGS } from "../strings";

const S = STRINGS.equipment;

export type EquipmentRefusal = "owner_locked" | "prereq" | "branch_locked" | "funds" | "bought";

/** `sharedUpgrades` subset (upgrade_tree.* / fitting.*) plus which owners the Custodian has unlocked. */
export interface EquipmentReadout {
  readonly owned: Readonly<Record<string, number>>;
  /** `tool.<id>` / `vehicle.<id>` -> owned. Missing = not owned. */
  readonly ownerOwned: Readonly<Record<string, boolean>>;
  /** The sim's `quotePriceLm` by item id (>= 0 = what the next purchase charges); absent / negative = list price. */
  readonly quotes?: Readonly<Record<string, number>>;
}

export const EMPTY_EQUIPMENT_READOUT: EquipmentReadout = { owned: {}, ownerOwned: {} };

export interface NodeView {
  readonly itemId: string;
  readonly key: string;
  readonly name: string;
  readonly tier: 1 | 2 | 3;
  readonly branch: "a" | "b" | null;
  readonly priceLm: number;
  readonly owned: boolean;
  /** Dimmed: the other tier-2 branch was bought. */
  readonly lockedOut: boolean;
  readonly refusal: EquipmentRefusal | null;
  readonly effectText: string;
  readonly reason: string | null;
}

export interface FittingView {
  readonly itemId: string;
  readonly key: string;
  readonly name: string;
  readonly slot: string;
  readonly slotName: string;
  readonly priceLm: number;
  /** 0 not owned, 1 owned, 2 fitted. */
  readonly state: 0 | 1 | 2;
  readonly refusal: EquipmentRefusal | null;
  readonly effectText: string;
}

export interface OwnerView {
  readonly ownerId: string;
  readonly name: string;
  readonly kind: "tool" | "vehicle";
  readonly unlocked: boolean;
  readonly nodes: readonly NodeView[];
  readonly fittings: readonly FittingView[];
}

const words = (key: string): string => key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export function ownerName(ownerId: string): string {
  const names: Readonly<Record<string, string>> = { ...STRINGS.tools, ...STRINGS.motorPool.vehicles };
  return names[ownerId] ?? words(treeOwnerShort(ownerId));
}

export function itemName(key: string): string {
  const names: Readonly<Record<string, string>> = S.items;
  return names[key] ?? words(key);
}

/** "+5% width, -3% stroke time" style summary. */
export function effectsText(effects: readonly EquipmentTreeEffect[]): string {
  const labels: Readonly<Record<string, string>> = S.stats;
  return effects
    .map((e) => {
      const label = labels[e.stat] ?? e.stat;
      if (e.op === "mul") {
        const pct = Math.round((e.value - 1) * 100);
        return `${pct >= 0 ? "+" : "−"}${Math.abs(pct)}% ${label}`;
      }
      const v = Math.round(e.value * 100) / 100;
      return `${v >= 0 ? "+" : "−"}${Math.abs(v)} ${label}`;
    })
    .join(", ");
}

export function refusalText(code: EquipmentRefusal): string {
  return S.refusals[code];
}

/** Derives every owner's tree. `availableLm` is the wallet minus pending spend. */
const priceOf = (readout: EquipmentReadout, itemId: string, listLm: number): number => {
  const q = readout.quotes?.[itemId];
  return q !== undefined && q > 0 ? q : listLm;
};

export function deriveOwners(readout: EquipmentReadout, availableLm: number): OwnerView[] {
  const out: OwnerView[] = [];
  for (const owner of EQUIPMENT_TREES.owners) {
    const tpl = EQUIPMENT_TREES.templates[owner.template];
    if (tpl === undefined) continue;
    const short = treeOwnerShort(owner.ownerId);
    const unlocked = readout.ownerOwned[owner.ownerId] === true;
    const has = (key: string): boolean => (readout.owned[`${TREE_NODE_PREFIX}${short}.${key}`] ?? 0) > 0;
    const trunk = tpl.nodes.find((n) => n.tier === 1);
    const boughtBranch = tpl.nodes.find((n) => n.tier === 2 && has(n.key))?.branch ?? null;
    const nodes: NodeView[] = tpl.nodes
      .slice()
      .sort((a, b) => a.tier - b.tier || (a.branch ?? "").localeCompare(b.branch ?? ""))
      .map((n) => {
        const itemId = `${TREE_NODE_PREFIX}${short}.${n.key}`;
        const priceLm = priceOf(readout, itemId, Math.round(n.costMult * owner.treeBaseLm));
        const owned = has(n.key);
        const lockedOut = n.tier >= 2 && boughtBranch !== null && n.branch !== boughtBranch;
        let refusal: EquipmentRefusal | null = null;
        if (owned) refusal = "bought";
        else if (!unlocked) refusal = "owner_locked";
        else if (lockedOut) refusal = "branch_locked";
        else if (n.tier === 2 && trunk !== undefined && !has(trunk.key)) refusal = "prereq";
        else if (n.tier === 3 && !tpl.nodes.some((p) => p.tier === 2 && p.branch === n.branch && has(p.key)))
          refusal = "prereq";
        else if (priceLm > availableLm) refusal = "funds";
        return {
          itemId,
          key: n.key,
          name: itemName(n.key),
          tier: n.tier,
          branch: n.branch,
          priceLm,
          owned,
          lockedOut,
          refusal,
          effectText: effectsText(n.effects),
          reason: owned || refusal === null ? null : refusalText(refusal),
        };
      });
    const fittings: FittingView[] = tpl.fittings.map((f) => {
      const have = readout.owned[`${FITTING_PREFIX}${short}.${f.key}`] ?? 0;
      const state: 0 | 1 | 2 = have >= FITTING_FITTED ? 2 : have > 0 ? 1 : 0;
      const fitId = `${FITTING_PREFIX}${short}.${f.key}`;
      const priceLm = priceOf(readout, fitId, Math.round(f.costMult * owner.treeBaseLm));
      let refusal: EquipmentRefusal | null = null;
      if (!unlocked) refusal = "owner_locked";
      else if (state === 0 && priceLm > availableLm) refusal = "funds";
      return {
        itemId: fitId,
        key: f.key,
        name: itemName(f.key),
        slot: f.slot,
        slotName: itemName(f.slot),
        priceLm,
        state,
        refusal,
        effectText: effectsText(f.effects),
      };
    });
    out.push({ ownerId: owner.ownerId, name: ownerName(owner.ownerId), kind: tpl.kind, unlocked, nodes, fittings });
  }
  return out;
}
