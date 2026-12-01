// Asset budgets per class. Triangle, texture and material numbers are art-direction section 9; the hard
// per-file cap mirrors `.github/workflows/asset-validation.yml` (10 MiB, ADR-0017).
// The per-asset byte caps are PROVISIONAL (proposed in the M0-W0-T06 report): the docs define download
// budgets per session (performance-budgets section 5), not per asset class yet.

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface ClassBudget {
  readonly label: string;
  /** Max triangles per LOD index. Its length is the required LOD chain length. */
  readonly lodMaxTriangles: readonly number[];
  /** Advisory lower bound for LOD0 (a warning: far below it the asset is probably under-detailed). */
  readonly lod0MinTriangles: number;
  /** Largest allowed texture edge in pixels. */
  readonly maxTextureSize: number;
  readonly maxTextures: number;
  readonly maxMaterials: number;
  /** Provisional cap for the whole compressed file. */
  readonly maxAssetBytes: number;
  /**
   * Kits only: required pieces (node-name prefix `<piece>_LOD<n>`) and each piece's own per-LOD triangle caps.
   * `lodMaxTriangles` then caps the kit total.
   */
  readonly pieces?: Readonly<Record<string, readonly number[]>>;
}

/** One cap entry per piece name (building kits: many pieces, one cap tuple). */
function kitPieces(names: readonly string[], caps: readonly number[]): Readonly<Record<string, readonly number[]>> {
  return Object.fromEntries(names.map((name) => [name, caps]));
}

export const CLASS_BUDGETS: Readonly<Record<string, ClassBudget>> = {
  // Rocks: 1-3k -> 300 -> 60 triangles, 1024 px per size class, instanced (one material).
  rock: {
    label: "Rock (rock kit)",
    lodMaxTriangles: [3000, 300, 60],
    lod0MinTriangles: 1000,
    maxTextureSize: 1024,
    maxTextures: 3,
    maxMaterials: 1,
    maxAssetBytes: 3 * 1024 * 1024,
  },
  // Outpost module: 20-40k triangles per module, 2 shared 2048 px trim sheets + a 2048 px decal atlas.
  // LOD1/LOD2 caps are half and a quarter of LOD0 (the vehicle rule of section 9 applied to modules).
  outpostModule: {
    label: "Outpost module (hard surface)",
    lodMaxTriangles: [40000, 20000, 10000],
    lod0MinTriangles: 20000,
    maxTextureSize: 2048,
    maxTextures: 9,
    maxMaterials: 3,
    maxAssetBytes: 4 * 1024 * 1024,
  },
  // Outpost Boreal hero hardware kit (M1-W5-T03): Assay Counter, Receiving Gate, Dump Plate, Flood Mast in one GLB
  // sharing one trim-sheet material and texture set. Counter / Gate use the section 9 machine row (6-15k -> 1/2 -> 1/4);
  // the plate and the mast are props (<= 6k). The total stays well inside the 250k-per-outpost budget even with
  // four Gates, four Plates and four masts instanced (15k + 4 x 27k = 123k at LOD0).
  outpostHeroKit: {
    label: "Outpost hero hardware kit",
    lodMaxTriangles: [42000, 21000, 10500],
    lod0MinTriangles: 8000,
    maxTextureSize: 2048,
    maxTextures: 4,
    maxMaterials: 1,
    maxAssetBytes: 2 * 1024 * 1024,
    pieces: {
      assay_counter: [15000, 7500, 3750],
      receiving_gate: [15000, 7500, 3750],
      dump_plate: [6000, 3000, 1500],
      flood_mast: [6000, 3000, 1500],
    },
  },
  // Outpost Boreal Railshot launcher (VM-10): one 60 m articulated hierarchy that shares the hero kit trim material at
  // runtime (the GLB carries no textures). Each driver node holds `<part>_LOD0..2` mesh children; the caps are the
  // hard-surface Outpost module row (40k -> 1/2 -> 1/4).
  outpostRailshot: {
    label: "Outpost Railshot launcher",
    lodMaxTriangles: [40000, 20000, 10000],
    lod0MinTriangles: 8000,
    maxTextureSize: 2048,
    maxTextures: 1,
    maxMaterials: 4,
    maxAssetBytes: 2 * 1024 * 1024,
  },
  // Blockout custodian (M1-W3-T07, art-direction 13.4): <= 6k triangles at LOD0 (task card), then down to the
  // section 9 far LOD (600). No textures: material slots ride in COLOR_0 (one material, one draw per LOD).
  custodianBlockout: {
    label: "Custodian blockout (placeholder)",
    lodMaxTriangles: [6000, 3500, 2000, 600],
    lod0MinTriangles: 3000,
    maxTextureSize: 512,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
  },
  // Production custodian (M1-W4-T07, section 9): 18k -> 8k -> 3k -> 600 triangles, <= 3 materials (one used), the
  // 512 px numeral glyph atlas (KTX2 UASTC) as its only texture; slot colours ride in COLOR_0. Skin <= 64 bones
  // (checked by the client asset test, the GLB stats here do not count joints).
  custodian: {
    label: "Custodian suit (production)",
    lodMaxTriangles: [18000, 8000, 3000, 600],
    lod0MinTriangles: 8000,
    maxTextureSize: 2048,
    maxTextures: 3,
    maxMaterials: 3,
    maxAssetBytes: 1536 * 1024,
  },
  // Hand tool (section 9): 1.5-4k -> 800 -> 200 triangles, shared 2048 px tool atlas, one material.
  handTool: {
    label: "Hand tool",
    lodMaxTriangles: [4000, 800, 200],
    lod0MinTriangles: 1500,
    maxTextureSize: 2048,
    maxTextures: 3,
    maxMaterials: 1,
    maxAssetBytes: 1024 * 1024,
  },
  // Trundle (M1-W7-T02, section 9 vehicle row 8k -> 1/2 -> 1/4): four meshes (chassis, lamps, drum, wheels) sharing one
  // vertex-colour material (linear albedo x AO in COLOR_0), no textures; the on-vehicle draw count is 4.
  vehicle: {
    label: "Vehicle (Trundle)",
    lodMaxTriangles: [8000, 4000, 2000],
    lod0MinTriangles: 2000,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
    pieces: {
      chassis: [5000, 2500, 1250],
      lamps: [600, 300, 150],
      drum: [2500, 1250, 625],
      wheels: [1500, 750, 375],
    },
  },
  // M2-W3-T02 vehicles (art-direction section 9: Carryall 25k, Bulldust 35k, Behemoth 60k -> 1/2 -> 1/4). One vertex-colour
  // material, no textures; wheels, rollers and treads are single template pieces the client instances per pivot.
  vehicleCarryall: {
    label: "Vehicle (Carryall)",
    lodMaxTriangles: [25000, 12500, 6250],
    lod0MinTriangles: 5000,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 1024 * 1024,
    pieces: {
      chassis: [25000, 12500, 6250],
      bed: [25000, 12500, 6250],
      beacon: [25000, 12500, 6250],
      lamps: [25000, 12500, 6250],
      wheel: [25000, 12500, 6250],
    },
  },
  vehicleBulldust: {
    label: "Vehicle (Bulldust)",
    lodMaxTriangles: [35000, 17500, 8750],
    lod0MinTriangles: 6000,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 1024 * 1024,
    pieces: {
      front_body: [35000, 17500, 8750],
      skirt: [35000, 17500, 8750],
      roller: [35000, 17500, 8750],
      rear_body: [35000, 17500, 8750],
      lamps: [35000, 17500, 8750],
      wheel: [35000, 17500, 8750],
    },
  },
  // Building kits (M2-W8): many original pieces per GLB (`<piece>_LOD0..2`, all at the origin), vertex-colour palette, no
  // textures; the runtime finish materials (Brushed, Tread, Mesh, Glow, Chevron) replace the single material.
  buildDecks: {
    label: "Building kit (Deck Plates)",
    lodMaxTriangles: [4000, 3500, 1000],
    lod0MinTriangles: 500,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
    pieces: kitPieces(
      [
        "deck_hex_s",
        "deck_hex_m",
        "deck_hex_l",
        "deck_square_1m",
        "deck_square_2m",
        "deck_square_4m",
        "deck_triangle",
        "deck_quarter_round",
        "deck_ramp15_1m",
        "deck_ramp15_2m",
        "deck_ramp15_4m",
        "deck_ramp30_1m",
        "deck_ramp30_2m",
        "deck_ramp30_4m",
      ],
      [500, 500, 150],
    ),
  },
  buildGantries: {
    label: "Building kit (Gantries)",
    lodMaxTriangles: [20000, 17000, 5000],
    lod0MinTriangles: 4000,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 1024 * 1024,
    pieces: kitPieces(
      [
        ...["straight", "corner", "t", "cross"].flatMap((kind) => [
          `gantry_catwalk_${kind}_2m`,
          `gantry_catwalk_${kind}_4m`,
        ]),
        "gantry_stairs_2m",
        "gantry_stairs_4m",
        "gantry_ladder_2m",
        "gantry_ladder_4m",
        "gantry_post_2m",
        "gantry_post_4m",
        "gantry_post_6m",
        "gantry_post_8m",
        "gantry_landing_2m",
        "gantry_landing_4m",
        "gantry_bridge_8m",
        "gantry_spiral_stairs",
      ],
      [2400, 1900, 700],
    ),
  },
  buildRails: {
    label: "Building kit (Rails, Lamp Pylon, banner)",
    lodMaxTriangles: [6000, 4500, 1200],
    lod0MinTriangles: 1500,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
    pieces: kitPieces(
      [
        "handrail_2m",
        "handrail_4m",
        "handrail_corner_post",
        "handrail_swing_gate",
        "handrail_swing_gate_leaf",
        "handrail_end_post",
        "handrail_grab_bar",
        "lamp_pylon",
        "lamp_pylon_lens",
        "brightside_banner",
        "brightside_banner_cloth",
      ],
      [900, 700, 250],
    ),
  },
  buildPanels: {
    label: "Building kit (Panels)",
    lodMaxTriangles: [7000, 6500, 2800],
    lod0MinTriangles: 1500,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
    pieces: kitPieces(
      [
        ...["2m", "4m"].flatMap((w) => [
          `panel_solid_${w}`,
          `panel_porthole_${w}`,
          `panel_porthole_${w}_glass`,
          `panel_archway_${w}`,
          `panel_louvre_${w}`,
        ]),
        "panel_shine_display_4m",
        "panel_shine_display_screen_4m",
      ],
      [1200, 1100, 500],
    ),
  },
  vehicleSkiff: {
    label: "Vehicle (Skiff)",
    lodMaxTriangles: [15000, 7500, 3750],
    lod0MinTriangles: 2000,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 1024 * 1024,
    pieces: {
      chassis: [15000, 7500, 3750],
      lamps: [15000, 7500, 3750],
      wheel: [15000, 7500, 3750],
    },
  },
  vehicleBehemoth: {
    label: "Vehicle (Behemoth)",
    lodMaxTriangles: [60000, 30000, 12000],
    lod0MinTriangles: 8000,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 1024 * 1024,
    pieces: {
      chassis: [60000, 30000, 12000],
      tracks: [60000, 30000, 12000],
      cab: [60000, 30000, 12000],
      cab_glass: [60000, 30000, 12000],
      hopper: [60000, 30000, 12000],
      hopper_glass: [60000, 30000, 12000],
      dust_fill: [60000, 30000, 12000],
      head: [60000, 30000, 12000],
      lamps: [60000, 30000, 12000],
      roller: [60000, 30000, 12000],
      roadwheel: [60000, 30000, 12000],
      sprocket: [60000, 30000, 12000],
      tread: [60000, 30000, 12000],
    },
  },
  // M2-W4/W5 robots (art-direction section 9: Sandpiper 4k, Plover 7k, Albatross 10k -> 1/2 -> 1/4; Roost/Nest/Bale Chute
  // are small buildings). One vertex-colour material, no textures; legs, beaks, wings and pads are single template pieces the
  // client instances per pivot.
  robotSandpiper: {
    label: "Robot (Sandpiper)",
    lodMaxTriangles: [4000, 2000, 1000],
    lod0MinTriangles: 500,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
    pieces: {
      body: [4000, 2000, 1000],
      head: [4000, 2000, 1000],
      beak: [4000, 2000, 1000],
      crown_lamp: [4000, 2000, 1000],
      crop_fill: [4000, 2000, 1000],
      thigh: [4000, 2000, 1000],
      shin: [4000, 2000, 1000],
    },
  },
  robotPlover: {
    label: "Robot (Plover)",
    lodMaxTriangles: [7000, 3500, 1750],
    lod0MinTriangles: 800,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
    pieces: {
      body: [7000, 3500, 1750],
      head: [7000, 3500, 1750],
      beak: [7000, 3500, 1750],
      crown_lamp: [7000, 3500, 1750],
      crop_fill: [7000, 3500, 1750],
      thigh: [7000, 3500, 1750],
      shin: [7000, 3500, 1750],
    },
  },
  robotAlbatross: {
    label: "Robot (Albatross)",
    lodMaxTriangles: [10000, 5000, 2500],
    lod0MinTriangles: 1500,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
    pieces: {
      body: [10000, 5000, 2500],
      bale: [10000, 5000, 2500],
      crown_lamp: [10000, 5000, 2500],
      wing_inner: [10000, 5000, 2500],
      wing_outer: [10000, 5000, 2500],
      landing_leg: [10000, 5000, 2500],
      claw: [10000, 5000, 2500],
    },
  },
  robotRoost: {
    label: "Robot dock (Roost)",
    lodMaxTriangles: [12000, 6000, 3000],
    lod0MinTriangles: 1500,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
    pieces: {
      base: [12000, 6000, 3000],
      pad: [12000, 6000, 3000],
      crown_lamp: [12000, 6000, 3000],
      lamps: [12000, 6000, 3000],
    },
  },
  robotNest: {
    label: "Robot dock (Nest)",
    lodMaxTriangles: [12000, 6000, 3000],
    lod0MinTriangles: 1500,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
    pieces: {
      base: [12000, 6000, 3000],
      bowl: [12000, 6000, 3000],
      fill: [12000, 6000, 3000],
      lamps: [12000, 6000, 3000],
      crown_lamp: [12000, 6000, 3000],
    },
  },
  robotBaleChute: {
    label: "Bale Chute",
    lodMaxTriangles: [8000, 4000, 2000],
    lod0MinTriangles: 1000,
    maxTextureSize: 2048,
    maxTextures: 0,
    maxMaterials: 1,
    maxAssetBytes: 512 * 1024,
    pieces: {
      chute: [8000, 4000, 2000],
      flap: [8000, 4000, 2000],
      roller: [8000, 4000, 2000],
      crown_lamp: [8000, 4000, 2000],
      lamps: [8000, 4000, 2000],
    },
  },
};

// M2-W6/W7 logistics, production and power classes (production-budgets.ts).
import { PRODUCTION_BUDGETS } from "./production-budgets.js";

Object.assign(CLASS_BUDGETS, PRODUCTION_BUDGETS);
