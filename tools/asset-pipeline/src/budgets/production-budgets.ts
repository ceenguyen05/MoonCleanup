// M2-W6/W7 logistics, production and power model budgets (art-direction section 9 machine row: 6-15k -> 1/2 -> 1/4 triangles;
// props and instanced cargo are far smaller). One vertex-colour material, no textures; spin/hinge/scale parts and
// instanced templates are separate pieces the client bakes relative to a named pivot. Merged into CLASS_BUDGETS by
// budgets.ts (one appended line).
import type { ClassBudget } from "./budgets.js";

function kitBudget(
  label: string,
  totals: readonly [number, number, number],
  pieces: readonly string[],
  lod0Min: number,
  maxAssetBytes = 512 * 1024,
): ClassBudget {
  return {
    label,
    lodMaxTriangles: totals,
    lod0MinTriangles: lod0Min,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes,
    pieces: Object.fromEntries(pieces.map((name) => [name, totals])),
  };
}

const MACHINE: readonly [number, number, number] = [15000, 7500, 3750];
const SOLAR: readonly [number, number, number] = [12000, 6000, 3000];

export const PRODUCTION_BUDGETS: Readonly<Record<string, ClassBudget>> = {
  productionPuckFormer: kitBudget("Puck Former", MACHINE, ["body", "press", "pusher", "window", "lamps"], 600),
  productionGlideRail: kitBudget(
    "Glide Rail kit (straight, fork, stop)",
    [10000, 5000, 2500],
    ["straight", "straight_emit", "fork", "fork_emit", "stop", "stop_emit", "stop_bar"],
    300,
  ),
  productionCargoKit: kitBudget(
    "Cargo kit (puck, bale, tile, sack)",
    [4000, 2000, 1000],
    ["dust_puck", "bale", "sinter_tile", "bead_sack", "bead_glints"],
    150,
  ),
  productionFieldGate: kitBudget("Field Gate", MACHINE, ["body", "ring_emit", "lamps"], 600),
  productionRemoteAssay: kitBudget("Remote Assay", [8000, 4000, 2000], ["body", "probe", "screen", "lamps"], 300),
  productionBeadKiln: kitBudget("Bead Kiln", MACHINE, ["base", "drum", "door", "window", "hopper", "lamps"], 800),
  productionTileSinterer: kitBudget("Tile Sinterer", MACHINE, ["base", "head", "glow", "lamps"], 600),
  productionSunSprig: kitBudget("Sun Sprig", [6000, 3000, 1500], ["base", "yoke", "panel", "lamps"], 200),
  productionSunFan: kitBudget("Sun Fan", SOLAR, ["base", "yoke", "hub", "blade", "lamps"], 300),
  productionHeliostat: kitBudget("Heliostat", SOLAR, ["base", "yoke", "frame", "mirror", "lamps"], 300),
  productionNightCell: kitBudget("Night Cell", [8000, 4000, 2000], ["body", "charge_bar", "lamps"], 300),
  productionPowerPole: kitBudget("Power Pole", [6000, 3000, 1500], ["body", "emit", "lamps"], 200),
};
