// Building tuning (M2-W8-T01): build-pieces.json (Structures tab pieces: price, footprint, snap rule, finishes; the
// finish table; no-build radius; Temp tabs), economy.json `settle.payFrac` and the dust price, tools.json Assembly Gun
// reach. Piece heights are geometry of the kit (derived from the piece id; not balance). `BUILDING_TECH` (game-data) holds the
// technical limits (pool size, snap radius, slope tolerance).

import { BUILDING_TECH } from "@moon-cleanup/game-data";
import type { GameData } from "@moon-cleanup/game-data";
import type { SimConfig } from "../config/sim-config";

/** Structure ids: building slot k = base + k (production 0x7ffa0000, logistics 0x7ffb0000, robots 0x7ffc0000). */
export const BUILDING_STRUCTURE_ID_BASE = 0x7ff90000;
export const ASSEMBLY_GUN_TOOL_ID = "tool.assembly_gun";
/** Build-menu tab handled by RoomBuilding itself (others route to logistics / production). */
export const BUILDING_TAB = "structures";

// Technical limits of the building sim live in game-data (BUILDING_TECH); re-exported for the sim modules.
export { BUILDING_TECH };

/** Snap rule codes (build-pieces `snap`). */
export const SNAP_GRID = 0;
export const SNAP_HEX = 1;
export const SNAP_EDGE = 2;

/** Piece families (read-out `category`). */
export const BUILD_CATEGORIES = ["deck", "gantry", "post", "handrail", "panel", "decor"] as const;
export type BuildCategory = (typeof BUILD_CATEGORIES)[number];

export interface BuildPieceTuning {
  readonly code: number;
  readonly id: string;
  readonly priceLm: number;
  readonly widthM: number;
  readonly depthM: number;
  readonly snap: number;
  /** Bit k set: finish index k allowed (index into `finishIds`). 0 = no finish choice (finish 0). */
  readonly finishMask: number;
  /** Total height of the piece (vertical collision interval), metres. */
  readonly heightM: number;
  /** Walkable top above the base (stacking anchor), metres. */
  readonly topM: number;
  readonly category: BuildCategory;
  /** Thin edge piece (handrail / panel): collides only with other thin edge pieces. */
  readonly thin: boolean;
}

function thicknessOf(id: string): number {
  const m = /_t(\d{3})$/.exec(id);
  return m ? Number(m[1]) / 100 : 0.25;
}
function metresOf(id: string, fallback: number): number {
  const m = /_(\d+)m(?:_|$)/.exec(id);
  return m ? Number(m[1]) : fallback;
}

function geometryOf(id: string, depthM: number): { heightM: number; topM: number; category: BuildCategory } {
  if (id.includes("deck_ramp")) {
    const deg = id.includes("ramp30") ? 30 : 15;
    const rise = depthM * Math.tan((deg * Math.PI) / 180);
    const t = thicknessOf(id);
    return { heightM: rise + t, topM: rise + t, category: "deck" };
  }
  if (id.includes("deck_")) {
    const t = thicknessOf(id);
    return { heightM: t, topM: t, category: "deck" };
  }
  if (id.includes("gantry_post")) {
    const h = metresOf(id, 2);
    return { heightM: h, topM: h, category: "post" };
  }
  if (id.includes("gantry_stairs")) {
    const h = metresOf(id, 2) / 2;
    return { heightM: h, topM: h, category: "gantry" };
  }
  if (id.includes("gantry_ladder")) {
    const h = metresOf(id, 2);
    return { heightM: h, topM: h, category: "gantry" };
  }
  if (id.includes("gantry_spiral")) return { heightM: 4, topM: 4, category: "gantry" };
  if (id.includes("gantry_")) return { heightM: 0.2, topM: 0.2, category: "gantry" };
  if (id.includes("handrail")) return { heightM: 1.1, topM: 1.1, category: "handrail" };
  if (id.includes("panel_")) return { heightM: 2.5, topM: 2.5, category: "panel" };
  return { heightM: 3, topM: 0, category: "decor" };
}

export class BuildingTuning {
  readonly pieces: readonly BuildPieceTuning[];
  private readonly byId = new Map<string, BuildPieceTuning>();
  /** build-pieces `finishes` ids (finish index = position). */
  readonly finishIds: readonly string[];
  /** Tab of every build piece id (all tabs; routing). */
  readonly tabOf: ReadonlyMap<string, string>;
  readonly tempTabs: ReadonlySet<string>;
  readonly noBuildRadiusM: number;
  readonly settlePayFrac: number;
  readonly dustLmPerKg: number;
  readonly dustMaterialId: string;
  /** Tool code of the Assembly Gun (-1: not in the tool table, no gun required). */
  readonly gunToolCode: number;
  readonly reachM: number;
  readonly tickHz: number;
  readonly maxStructures: number;

  constructor(data: GameData, cfg: SimConfig) {
    const bp = data["build-pieces"];
    this.finishIds = bp.finishes.map((f) => f.id);
    const finishIndex = new Map(this.finishIds.map((id, k) => [id, k] as const));
    const tabOf = new Map<string, string>();
    const pieces: BuildPieceTuning[] = [];
    for (const p of bp.pieces) {
      tabOf.set(p.id, p.tab);
      if (p.tab !== BUILDING_TAB) continue;
      let mask = 0;
      for (const f of p.finishes) {
        const k = finishIndex.get(f);
        if (k !== undefined && k < 8) mask |= 1 << k;
      }
      const g = geometryOf(p.id, p.footprint.depthM);
      const snap = p.snap === "hex" ? SNAP_HEX : p.snap === "edge" ? SNAP_EDGE : SNAP_GRID;
      const t: BuildPieceTuning = {
        code: pieces.length,
        id: p.id,
        priceLm: p.priceLm,
        widthM: p.footprint.widthM,
        depthM: p.footprint.depthM,
        snap,
        finishMask: mask,
        heightM: g.heightM,
        topM: g.topM,
        category: g.category,
        thin: (g.category === "handrail" || g.category === "panel") && p.footprint.depthM <= 0.3,
      };
      pieces.push(t);
      this.byId.set(t.id, t);
    }
    this.pieces = pieces;
    this.tabOf = tabOf;
    this.tempTabs = new Set(bp.tempBuildTabs);
    this.noBuildRadiusM = bp.noBuildRadiusM;
    this.settlePayFrac = data.economy.settle.payFrac;
    const dust = data.economy.materials.find((m) => m.id === "material.regolith_dust") ?? data.economy.materials[0];
    this.dustMaterialId = dust?.id ?? "material.regolith_dust";
    this.dustLmPerKg = dust?.lmPerKg ?? 0;
    const gun = cfg.tools.find((t) => t.id === ASSEMBLY_GUN_TOOL_ID);
    this.gunToolCode = gun ? gun.code : -1;
    this.reachM = gun && gun.reachM > 0 ? gun.reachM : BUILDING_TECH.defaultReachM;
    this.tickHz = cfg.tickHz;
    this.maxStructures = BUILDING_TECH.maxStructures;
  }

  piece(id: string): BuildPieceTuning | undefined {
    return this.byId.get(id);
  }

  /** Structures-tab piece handled by RoomBuilding. */
  isBuildingPiece(id: string): boolean {
    return this.byId.has(id);
  }
}
