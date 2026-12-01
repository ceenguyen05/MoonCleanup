// Equipment Tuning (M4-20): per-tool and per-vehicle branching upgrade trees plus swappable fittings.
//
// Data: game-data `EQUIPMENT_TREES` (balance lives there only). State: one byte per purchasable item (tree node 0/1,
// fitting 0 none / 1 owned / 2 fitted), persisted inside `ShiftState.sharedUpgrades` under `upgrade_tree.*` and
// `fitting.*` keys, so no protocol or save-format change and old saves load as "nothing bought". Purchases ride the
// existing `purchase` intent: buying a node or a new fitting costs Lumens; "buying" an owned fitting fits it (free, the
// one it replaces in that slot goes back on the shelf) and "buying" a fitted one takes it off (free).
//
// The derived per-tool / per-vehicle multipliers feed `ProgressionMods` (tool rows) and the vehicles (width, payload,
// tip time). None touches avatar movement or vehicle kinematics, so the client predictors need no new inputs.
// `resolve` allocates nothing but runs only on construction, a purchase or a restore; ticks never read the tree.

import {
  EQUIPMENT_TREES,
  FITTING_FITTED,
  FITTING_PREFIX,
  TREE_NODE_PREFIX,
  treeOwnerShort,
  type EquipmentTreeEffect,
  type EquipmentTreesTable,
} from "@moon-cleanup/game-data";

export const TREE_ITEM_NODE = 0;
export const TREE_ITEM_FITTING = 1;

/** Quote codes (negative): unknown item, prerequisite missing (owner not owned, tier below, branch locked), bought. */
export const TREE_Q_UNKNOWN = -1;
export const TREE_Q_PREREQ = -2;
export const TREE_Q_MAX = -3;

export interface EquipmentTreeItem {
  readonly index: number;
  readonly id: string;
  readonly type: typeof TREE_ITEM_NODE | typeof TREE_ITEM_FITTING;
  readonly ownerId: string;
  readonly ownerKind: "tool" | "vehicle";
  /** Tool code or vehicle kind code (-1 when this build has no such owner). */
  readonly ownerCode: number;
  /** Owner index in the compiled table. */
  readonly owner: number;
  readonly tier: number;
  readonly branch: "a" | "b" | null;
  /** Fitting slot ("" for nodes). */
  readonly slot: string;
  readonly priceLm: number;
  readonly effects: readonly EquipmentTreeEffect[];
}

export class EquipmentTrees {
  readonly items: readonly EquipmentTreeItem[];
  /** Per item: 0 none, 1 bought / owned, 2 fitted (fittings only). */
  readonly levels: Uint8Array;
  /** Per tool code. */
  readonly toolWidthMult: Float64Array;
  readonly toolDepthAdd: Float64Array;
  readonly toolReachAddM: Float64Array;
  readonly toolStrokeMult: Float64Array;
  /** Per vehicle kind code. */
  readonly vehicleWidthMult: Float64Array;
  readonly vehiclePayloadMult: Float64Array;
  readonly vehicleUnloadTimeMult: Float64Array;
  private readonly indexById = new Map<string, number>();

  constructor(toolIds: readonly string[], vehicleIds: readonly string[], table: EquipmentTreesTable = EQUIPMENT_TREES) {
    const items: EquipmentTreeItem[] = [];
    table.owners.forEach((o, owner) => {
      const tpl = table.templates[o.template];
      if (!tpl) return;
      const ownerCode = (tpl.kind === "tool" ? toolIds : vehicleIds).indexOf(o.ownerId);
      const s = treeOwnerShort(o.ownerId);
      const base = { ownerId: o.ownerId, ownerKind: tpl.kind, ownerCode, owner } as const;
      for (const n of tpl.nodes) {
        items.push({
          ...base,
          index: items.length,
          id: `${TREE_NODE_PREFIX}${s}.${n.key}`,
          type: TREE_ITEM_NODE,
          tier: n.tier,
          branch: n.branch,
          slot: "",
          priceLm: Math.max(0, Math.round(n.costMult * o.treeBaseLm)),
          effects: n.effects,
        });
      }
      for (const f of tpl.fittings) {
        items.push({
          ...base,
          index: items.length,
          id: `${FITTING_PREFIX}${s}.${f.key}`,
          type: TREE_ITEM_FITTING,
          tier: 0,
          branch: null,
          slot: f.slot,
          priceLm: Math.max(0, Math.round(f.costMult * o.treeBaseLm)),
          effects: f.effects,
        });
      }
    });
    this.items = Object.freeze(items.map((x) => Object.freeze(x)));
    for (const it of this.items) this.indexById.set(it.id, it.index);
    this.levels = new Uint8Array(items.length);
    this.toolWidthMult = new Float64Array(toolIds.length);
    this.toolDepthAdd = new Float64Array(toolIds.length);
    this.toolReachAddM = new Float64Array(toolIds.length);
    this.toolStrokeMult = new Float64Array(toolIds.length);
    this.vehicleWidthMult = new Float64Array(vehicleIds.length);
    this.vehiclePayloadMult = new Float64Array(vehicleIds.length);
    this.vehicleUnloadTimeMult = new Float64Array(vehicleIds.length);
    this.resolve();
  }

  /** Item index of `id`, or -1 (not a tree / fitting id of this build). */
  indexOf(id: string): number {
    return this.indexById.get(id) ?? -1;
  }

  /** True for ids in the tree / fitting namespaces (known or not). */
  static isTreeId(id: string): boolean {
    return id.startsWith(TREE_NODE_PREFIX) || id.startsWith(FITTING_PREFIX);
  }

  /** Bought tier-2 branch of `owner` ("a" / "b"), or null. */
  branchOf(owner: number): "a" | "b" | null {
    for (const it of this.items) {
      if (it.owner === owner && it.type === TREE_ITEM_NODE && it.tier === 2 && this.levels[it.index]! > 0) {
        return it.branch;
      }
    }
    return null;
  }

  /** True when the tree rules allow buying node `i` now (ignores owner ownership and money). */
  private nodeOpen(i: number): boolean {
    const it = this.items[i]!;
    if (it.tier === 1) return true;
    const branch = this.branchOf(it.owner);
    if (branch !== null && branch !== it.branch) return false; // the other branch is locked in
    for (const o of this.items) {
      if (o.owner !== it.owner || o.type !== TREE_ITEM_NODE || this.levels[o.index]! === 0) continue;
      if (it.tier === 2 && o.tier === 1) return true;
      if (it.tier === 3 && o.tier === 2 && o.branch === it.branch) return true;
    }
    return false;
  }

  /**
   * Price of item `i` for the next purchase (whole Lumens; 0 for fitting / unfitting an owned fitting), or a negative
   * TREE_Q_* code. `ownerOwned` = the buyer's crew owns the tool / vehicle.
   */
  quote(i: number, ownerOwned: boolean): number {
    const it = this.items[i];
    if (!it || it.ownerCode < 0) return TREE_Q_UNKNOWN;
    if (!ownerOwned) return TREE_Q_PREREQ;
    const lv = this.levels[i]!;
    if (it.type === TREE_ITEM_FITTING) return lv > 0 ? 0 : it.priceLm;
    if (lv > 0) return TREE_Q_MAX;
    return this.nodeOpen(i) ? it.priceLm : TREE_Q_PREREQ;
  }

  /** Applies a quoted purchase of item `i`; returns the item's new level. Cold path. */
  apply(i: number): number {
    const it = this.items[i]!;
    const lv = this.levels[i]!;
    if (it.type === TREE_ITEM_NODE) {
      this.levels[i] = 1;
    } else if (lv === FITTING_FITTED) {
      this.levels[i] = 1; // take it off
    } else {
      this.unfitSlot(it.owner, it.slot);
      this.levels[i] = FITTING_FITTED; // a new or shelved fitting goes straight on
    }
    this.resolve();
    return this.levels[i]!;
  }

  private unfitSlot(owner: number, slot: string): void {
    for (const o of this.items) {
      if (o.owner === owner && o.slot === slot && this.levels[o.index] === FITTING_FITTED) this.levels[o.index] = 1;
    }
  }

  /**
   * Restores from a `sharedUpgrades` record (other ids ignored). Inconsistent entries (a node whose prerequisite is
   * missing or whose branch is locked, a second fitting in one slot) are dropped in data order. Cold path.
   */
  restore(record: Readonly<Record<string, number>>): void {
    this.levels.fill(0);
    // Tier order so prerequisites are checked against already-accepted nodes.
    for (let tier = 1; tier <= 3; tier++) {
      for (const it of this.items) {
        if (it.type !== TREE_ITEM_NODE || it.tier !== tier) continue;
        const v = record[it.id];
        if (typeof v === "number" && v >= 1 && this.nodeOpen(it.index)) this.levels[it.index] = 1;
      }
    }
    for (const it of this.items) {
      if (it.type !== TREE_ITEM_FITTING) continue;
      const v = record[it.id];
      if (typeof v !== "number" || !(v >= 1)) continue;
      if (v >= FITTING_FITTED && !this.slotTaken(it.owner, it.slot)) this.levels[it.index] = FITTING_FITTED;
      else this.levels[it.index] = 1;
    }
    this.resolve();
  }

  private slotTaken(owner: number, slot: string): boolean {
    for (const o of this.items) {
      if (o.owner === owner && o.slot === slot && this.levels[o.index] === FITTING_FITTED) return true;
    }
    return false;
  }

  /** Writes the owned entries into `out` (data order) and returns it. */
  writeRecord(out: Record<string, number>): Record<string, number> {
    for (const it of this.items) {
      const lv = this.levels[it.index]!;
      if (lv > 0) out[it.id] = lv;
    }
    return out;
  }

  /** Re-derives the per-owner multipliers (data order, so the float products are identical on every host). */
  resolve(): void {
    this.toolWidthMult.fill(1);
    this.toolDepthAdd.fill(0);
    this.toolReachAddM.fill(0);
    this.toolStrokeMult.fill(1);
    this.vehicleWidthMult.fill(1);
    this.vehiclePayloadMult.fill(1);
    this.vehicleUnloadTimeMult.fill(1);
    for (const it of this.items) {
      if (it.ownerCode < 0) continue;
      const lv = this.levels[it.index]!;
      // Nodes count once bought; fittings only while fitted.
      if (it.type === TREE_ITEM_NODE ? lv === 0 : lv !== FITTING_FITTED) continue;
      const c = it.ownerCode;
      for (const e of it.effects) {
        switch (e.stat) {
          case "toolWidthMult":
            this.toolWidthMult[c]! *= e.value;
            break;
          case "toolDepthAdd":
            this.toolDepthAdd[c]! += e.value;
            break;
          case "toolReachAddM":
            this.toolReachAddM[c]! += e.value;
            break;
          case "toolStrokeMult":
            this.toolStrokeMult[c]! *= e.value;
            break;
          case "vehicleWidthMult":
            this.vehicleWidthMult[c]! *= e.value;
            break;
          case "vehiclePayloadMult":
            this.vehiclePayloadMult[c]! *= e.value;
            break;
          case "vehicleUnloadTimeMult":
            this.vehicleUnloadTimeMult[c]! *= e.value;
            break;
        }
      }
    }
  }

  /** True when no tool row changes (ProgressionMods keeps sharing the config rows). */
  toolsNeutral(): boolean {
    for (let c = 0; c < this.toolWidthMult.length; c++) {
      if (
        this.toolWidthMult[c] !== 1 ||
        this.toolDepthAdd[c] !== 0 ||
        this.toolReachAddM[c] !== 0 ||
        this.toolStrokeMult[c] !== 1
      ) {
        return false;
      }
    }
    return true;
  }
}
