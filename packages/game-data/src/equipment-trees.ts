// Equipment Tuning (M4-20): short branching upgrade trees for every cleaning tool and vehicle, plus swappable fittings.
//
// Sim-facing table next to `BUILDING_TECH` / `VEHICLE_ROLES`; NOT part of the shared bundle schemas, so no contract,
// PROTOCOL_VERSION or SAVE_FORMAT_VERSION change. Owned state rides `ShiftState.sharedUpgrades` (map<uint8>):
//   `upgrade_tree.<owner>.<node>` = 1 when the node is bought (permanent),
//   `fitting.<owner>.<fitting>`   = 1 owned, 2 owned and fitted (one fitted per slot; swaps are free at the Outpost).
// `<owner>` is the tool / vehicle id without its `tool.` / `vehicle.` prefix. Old saves simply have none of these keys.
//
// Tree rules: tier 1 is the trunk; tier 2 offers two branches and buying one locks the other for that owner; tier 3
// requires the same branch's tier 2. Prices are `costMult x owner.treeBaseLm` (whole Lumens, rounded). Balance numbers
// live only here. Pure: no DOM, no Node, no three.

/** Tool effects (applied per tool row after the Promotions Board): width x, depth +, reach + m, stroke time x. */
export type ToolTreeStat = "toolWidthMult" | "toolDepthAdd" | "toolReachAddM" | "toolStrokeMult";
/** Vehicle effects: swath width x, payload x, Dump Plate tip time x. None changes driving kinematics (prediction-safe). */
export type VehicleTreeStat = "vehicleWidthMult" | "vehiclePayloadMult" | "vehicleUnloadTimeMult";
export type EquipmentTreeStat = ToolTreeStat | VehicleTreeStat;

export interface EquipmentTreeEffect {
  readonly stat: EquipmentTreeStat;
  /** `mul` for *Mult stats, `add` for *Add stats. */
  readonly op: "mul" | "add";
  readonly value: number;
}

export interface EquipmentTreeNodeDef {
  /** Short id (`<node>` of `upgrade_tree.<owner>.<node>`). */
  readonly key: string;
  readonly tier: 1 | 2 | 3;
  /** Tier 2/3 branch; null on the trunk. */
  readonly branch: "a" | "b" | null;
  readonly costMult: number;
  readonly effects: readonly EquipmentTreeEffect[];
}

export interface EquipmentFittingDef {
  /** Short id (`<fitting>` of `fitting.<owner>.<fitting>`). */
  readonly key: string;
  /** Slot the fitting occupies; one fitted per slot. */
  readonly slot: string;
  readonly costMult: number;
  readonly effects: readonly EquipmentTreeEffect[];
}

export interface EquipmentTreeTemplate {
  readonly kind: "tool" | "vehicle";
  readonly nodes: readonly EquipmentTreeNodeDef[];
  readonly fittings: readonly EquipmentFittingDef[];
}

export interface EquipmentTreeOwnerDef {
  /** `tool.<id>` or `vehicle.<id>`. */
  readonly ownerId: string;
  readonly template: string;
  /** Price scale of this owner's nodes and fittings, Lumens. */
  readonly treeBaseLm: number;
}

export interface EquipmentTreesTable {
  readonly schemaVersion: 1;
  readonly templates: Readonly<Record<string, EquipmentTreeTemplate>>;
  readonly owners: readonly EquipmentTreeOwnerDef[];
}

export const TREE_NODE_PREFIX = "upgrade_tree.";
export const FITTING_PREFIX = "fitting.";
/** `sharedUpgrades` value of a fitting that is owned and fitted. */
export const FITTING_FITTED = 2;

const RAW_EQUIPMENT_TREES: EquipmentTreesTable = {
  schemaVersion: 1,
  templates: {
    tool_standard: {
      kind: "tool",
      nodes: [
        {
          key: "balanced_grip",
          tier: 1,
          branch: null,
          costMult: 1,
          effects: [
            { stat: "toolWidthMult", op: "mul", value: 1.05 },
            { stat: "toolStrokeMult", op: "mul", value: 0.97 },
          ],
        },
        // Branch a: reach against tempo.
        {
          key: "long_handle",
          tier: 2,
          branch: "a",
          costMult: 2,
          effects: [
            { stat: "toolReachAddM", op: "add", value: 0.35 },
            { stat: "toolStrokeMult", op: "mul", value: 1.08 },
          ],
        },
        {
          key: "extended_head",
          tier: 3,
          branch: "a",
          costMult: 4,
          effects: [
            { stat: "toolWidthMult", op: "mul", value: 1.2 },
            { stat: "toolDepthAdd", op: "add", value: -1 },
          ],
        },
        // Branch b: tempo against reach.
        {
          key: "quick_wrist",
          tier: 2,
          branch: "b",
          costMult: 2,
          effects: [
            { stat: "toolStrokeMult", op: "mul", value: 0.86 },
            { stat: "toolReachAddM", op: "add", value: -0.15 },
          ],
        },
        {
          key: "deep_scour",
          tier: 3,
          branch: "b",
          costMult: 4,
          effects: [
            { stat: "toolDepthAdd", op: "add", value: 2 },
            { stat: "toolWidthMult", op: "mul", value: 0.92 },
          ],
        },
      ],
      fittings: [
        {
          key: "fine_bristles",
          slot: "head",
          costMult: 1.5,
          effects: [
            { stat: "toolDepthAdd", op: "add", value: 1 },
            { stat: "toolWidthMult", op: "mul", value: 0.93 },
          ],
        },
        {
          key: "wide_fan",
          slot: "head",
          costMult: 1.5,
          effects: [
            { stat: "toolWidthMult", op: "mul", value: 1.12 },
            { stat: "toolStrokeMult", op: "mul", value: 1.05 },
          ],
        },
        {
          key: "featherweight_grip",
          slot: "grip",
          costMult: 1.25,
          effects: [
            { stat: "toolStrokeMult", op: "mul", value: 0.94 },
            { stat: "toolReachAddM", op: "add", value: -0.1 },
          ],
        },
        {
          key: "telescoping_pole",
          slot: "grip",
          costMult: 1.25,
          effects: [
            { stat: "toolReachAddM", op: "add", value: 0.25 },
            { stat: "toolStrokeMult", op: "mul", value: 1.04 },
          ],
        },
      ],
    },
    vehicle_cleaner: {
      kind: "vehicle",
      nodes: [
        {
          key: "tuned_chassis",
          tier: 1,
          branch: null,
          costMult: 1,
          effects: [{ stat: "vehiclePayloadMult", op: "mul", value: 1.1 }],
        },
        // Branch a: swath against hopper.
        {
          key: "broad_intake",
          tier: 2,
          branch: "a",
          costMult: 2,
          effects: [
            { stat: "vehicleWidthMult", op: "mul", value: 1.15 },
            { stat: "vehiclePayloadMult", op: "mul", value: 0.9 },
          ],
        },
        {
          key: "sweeper_skirts",
          tier: 3,
          branch: "a",
          costMult: 4,
          effects: [
            { stat: "vehicleWidthMult", op: "mul", value: 1.15 },
            { stat: "vehicleUnloadTimeMult", op: "mul", value: 1.1 },
          ],
        },
        // Branch b: hopper against swath.
        {
          key: "deep_hopper",
          tier: 2,
          branch: "b",
          costMult: 2,
          effects: [
            { stat: "vehiclePayloadMult", op: "mul", value: 1.3 },
            { stat: "vehicleUnloadTimeMult", op: "mul", value: 1.25 },
          ],
        },
        {
          key: "quick_release",
          tier: 3,
          branch: "b",
          costMult: 4,
          effects: [
            { stat: "vehicleUnloadTimeMult", op: "mul", value: 0.6 },
            { stat: "vehiclePayloadMult", op: "mul", value: 1.1 },
          ],
        },
      ],
      fittings: [
        {
          key: "side_brushes",
          slot: "kit",
          costMult: 1.5,
          effects: [
            { stat: "vehicleWidthMult", op: "mul", value: 1.1 },
            { stat: "vehiclePayloadMult", op: "mul", value: 0.92 },
          ],
        },
        {
          key: "ballast_bins",
          slot: "kit",
          costMult: 1.5,
          effects: [
            { stat: "vehiclePayloadMult", op: "mul", value: 1.15 },
            { stat: "vehicleUnloadTimeMult", op: "mul", value: 1.1 },
          ],
        },
      ],
    },
    vehicle_hauler: {
      kind: "vehicle",
      nodes: [
        {
          key: "tuned_chassis",
          tier: 1,
          branch: null,
          costMult: 1,
          effects: [{ stat: "vehiclePayloadMult", op: "mul", value: 1.1 }],
        },
        {
          key: "long_bed",
          tier: 2,
          branch: "a",
          costMult: 2,
          effects: [
            { stat: "vehiclePayloadMult", op: "mul", value: 1.35 },
            { stat: "vehicleUnloadTimeMult", op: "mul", value: 1.2 },
          ],
        },
        {
          key: "stacked_rails",
          tier: 3,
          branch: "a",
          costMult: 4,
          effects: [{ stat: "vehiclePayloadMult", op: "mul", value: 1.25 }],
        },
        {
          key: "quick_tilt",
          tier: 2,
          branch: "b",
          costMult: 2,
          effects: [
            { stat: "vehicleUnloadTimeMult", op: "mul", value: 0.65 },
            { stat: "vehiclePayloadMult", op: "mul", value: 0.92 },
          ],
        },
        {
          key: "auto_latch",
          tier: 3,
          branch: "b",
          costMult: 4,
          effects: [{ stat: "vehicleUnloadTimeMult", op: "mul", value: 0.7 }],
        },
      ],
      fittings: [
        {
          key: "cargo_net",
          slot: "kit",
          costMult: 1.5,
          effects: [
            { stat: "vehiclePayloadMult", op: "mul", value: 1.15 },
            { stat: "vehicleUnloadTimeMult", op: "mul", value: 1.1 },
          ],
        },
        {
          key: "tip_ram",
          slot: "kit",
          costMult: 1.5,
          effects: [
            { stat: "vehicleUnloadTimeMult", op: "mul", value: 0.75 },
            { stat: "vehiclePayloadMult", op: "mul", value: 0.95 },
          ],
        },
      ],
    },
  },
  owners: [
    { ownerId: "tool.desk_duster", template: "tool_standard", treeBaseLm: 25 },
    { ownerId: "tool.crescent_squeegee", template: "tool_standard", treeBaseLm: 60 },
    { ownerId: "tool.bristle_broom", template: "tool_standard", treeBaseLm: 150 },
    { ownerId: "tool.lane_broom", template: "tool_standard", treeBaseLm: 400 },
    { ownerId: "tool.static_rake", template: "tool_standard", treeBaseLm: 700 },
    { ownerId: "tool.ion_curtain", template: "tool_standard", treeBaseLm: 3000 },
    { ownerId: "vehicle.trundle", template: "vehicle_cleaner", treeBaseLm: 500 },
    { ownerId: "vehicle.skiff", template: "vehicle_cleaner", treeBaseLm: 2500 },
    { ownerId: "vehicle.carryall", template: "vehicle_hauler", treeBaseLm: 4000 },
    { ownerId: "vehicle.bulldust", template: "vehicle_cleaner", treeBaseLm: 6000 },
    { ownerId: "vehicle.behemoth", template: "vehicle_cleaner", treeBaseLm: 25000 },
  ],
};

/** Short owner id: `tool.bristle_broom` -> `bristle_broom`. */
export function treeOwnerShort(ownerId: string): string {
  const dot = ownerId.indexOf(".");
  return dot >= 0 ? ownerId.slice(dot + 1) : ownerId;
}

/** Validates the table; returns human-readable issues (empty = valid). */
export function equipmentTreeIssues(t: EquipmentTreesTable): string[] {
  const out: string[] = [];
  const shorts = new Set<string>();
  const ID = /^[a-z][a-z0-9_]*$/;
  for (const [name, tpl] of Object.entries(t.templates)) {
    const keys = new Set<string>();
    const tiers = { a: [0, 0, 0, 0], b: [0, 0, 0, 0], trunk: 0 };
    for (const n of tpl.nodes) {
      if (!ID.test(n.key)) out.push(`${name}.${n.key}: bad key`);
      if (keys.has(n.key)) out.push(`${name}.${n.key}: duplicate key`);
      keys.add(n.key);
      if (!(Number.isFinite(n.costMult) && n.costMult > 0)) out.push(`${name}.${n.key}: costMult > 0`);
      if ((n.tier === 1) !== (n.branch === null)) out.push(`${name}.${n.key}: only tier 1 is branchless`);
      if (n.branch === null) tiers.trunk++;
      else tiers[n.branch][n.tier]!++;
      for (const e of n.effects) {
        if ((tpl.kind === "tool") !== e.stat.startsWith("tool")) out.push(`${name}.${n.key}: ${e.stat} wrong kind`);
        if (!Number.isFinite(e.value) || (e.op === "mul" && e.value <= 0)) out.push(`${name}.${n.key}: bad value`);
      }
    }
    if (tiers.trunk !== 1) out.push(`${name}: exactly one tier 1 node`);
    for (const b of ["a", "b"] as const) {
      for (const tier of [2, 3]) if (tiers[b][tier]! > 1) out.push(`${name}: branch ${b} tier ${tier} repeats`);
      if (tiers[b][3]! > 0 && tiers[b][2]! === 0) out.push(`${name}: branch ${b} tier 3 without tier 2`);
    }
    for (const f of tpl.fittings) {
      if (!ID.test(f.key) || !ID.test(f.slot)) out.push(`${name}.${f.key}: bad key or slot`);
      if (keys.has(f.key)) out.push(`${name}.${f.key}: duplicate key`);
      keys.add(f.key);
      if (!(Number.isFinite(f.costMult) && f.costMult > 0)) out.push(`${name}.${f.key}: costMult > 0`);
      for (const e of f.effects) {
        if ((tpl.kind === "tool") !== e.stat.startsWith("tool")) out.push(`${name}.${f.key}: ${e.stat} wrong kind`);
      }
    }
  }
  for (const o of t.owners) {
    const tpl = t.templates[o.template];
    if (!tpl) out.push(`${o.ownerId}: unknown template ${o.template}`);
    else if (!o.ownerId.startsWith(`${tpl.kind}.`)) out.push(`${o.ownerId}: template kind ${tpl.kind}`);
    const s = treeOwnerShort(o.ownerId);
    if (shorts.has(s)) out.push(`${o.ownerId}: short id ${s} repeats`);
    shorts.add(s);
    if (!(Number.isFinite(o.treeBaseLm) && o.treeBaseLm > 0)) out.push(`${o.ownerId}: treeBaseLm > 0`);
    for (const n of tpl?.nodes ?? []) {
      if (`${TREE_NODE_PREFIX}${s}.${n.key}`.length > 64) out.push(`${o.ownerId}.${n.key}: id over 64 chars`);
    }
    for (const f of tpl?.fittings ?? []) {
      if (`${FITTING_PREFIX}${s}.${f.key}`.length > 64) out.push(`${o.ownerId}.${f.key}: id over 64 chars`);
    }
  }
  return out;
}

export const EQUIPMENT_TREES: EquipmentTreesTable = RAW_EQUIPMENT_TREES;
