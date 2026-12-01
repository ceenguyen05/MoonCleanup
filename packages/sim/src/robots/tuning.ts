// Robot tuning (M2-W4-T01 / M2-W5-T01): every balance number from game-data (robots.json, caps.json); the technical
// geometry the tables do not carry yet (brush width, travel speed, dock times) lives in ROBOT_TECH below until
// robots.json grows the fields (shared contract addition, see the report). Rates are the calibrated base rates of
// progression-and-economy section 9.1: lane speed = rateM2ps / lane spacing, so a robot sweeps fresh ground at its
// quoted rate while foraging; travel, molting and Re-site produce the uptime (0.64 local, 0.90 Albatross) on their own.

import type { GameData } from "@moon-cleanup/game-data";
import { STROKE_DEPTH16_MAX, STROKE_TOOL_CODE_MAX } from "@moon-cleanup/shared";
import type { SimConfig } from "../config/sim-config";

/** Robot kind codes (= shared ROBOT_KIND_CODE): 0 Sandpiper, 1 Plover, 2 Albatross. */
export const ROBOT_KIND_SANDPIPER = 0;
export const ROBOT_KIND_PLOVER = 1;
export const ROBOT_KIND_ALBATROSS = 2;
export const ROBOT_KIND_IDS_LOCAL: readonly string[] = ["robot.sandpiper", "robot.plover", "robot.albatross"];

/** Purchase item ids. A Roost is bought as its unit (`robot.sandpiper`, M1 id) or as its build piece. */
export const ROOST_ITEM_ID = "robot.sandpiper";
export const ROOST_PIECE_ITEM_ID = "piece.roost";
export const PLOVER_ITEM_ID = "robot.plover";
export const ALBATROSS_ITEM_ID = "robot.albatross";
export const NEST_ITEM_ID = "piece.nest";

/** Entity ids of robots (`ROBOT_ENTITY_ID_BASE + robot index`; vehicles 0x7ffe0000, services 0x7fff0000). */
export const ROBOT_ENTITY_ID_BASE = 0x7ffd0000;
/** Structure ids of robot homes: Roost k = base + k, Nest k = base + NEST_STRUCTURE_OFFSET + k. */
export const ROBOT_STRUCTURE_ID_BASE = 0x7ffc0000;
export const NEST_STRUCTURE_OFFSET = 0x100;
/** Technical Nest ceiling (24 Albatross / 3 per Nest = 8, plus spare Nests the shift builds). */
export const MAX_NESTS = 12;
/** Stroke tool code of robot kind k (past hand tools and vehicles: the top three codes). */
export const ROBOT_STROKE_TOOL_CODE_BASE = STROKE_TOOL_CODE_MAX - 2;
/** Robots are depth-agnostic (their passes are folded into the rate): one pass clears the texel. */
export const ROBOT_DEPTH16 = STROKE_DEPTH16_MAX;

/**
 * Technical geometry per kind (not balance: the rate is). width = brush / wing span the lane uses, metres;
 * travelMps = speed between plots and home; dockS = molting (local) or Bale drop (Albatross) time.
 */
export const ROBOT_TECH = [
  { widthM: 0.6, travelMps: 2.5, dockS: 4 },
  { widthM: 1.0, travelMps: 3.5, dockS: 4 },
  { widthM: 3.2, travelMps: 40, dockS: 2 },
] as const;
/** Albatross ballistic hop duration bounds, seconds (no gliding: hops chain at travelMps within these bounds). */
export const ALBATROSS_HOP_MIN_S = 2;
export const ALBATROSS_HOP_MAX_S = 8;
/** Lane spacing as a fraction of the robot width (WDS section 4.8). */
export const LANE_SPACING_FRAC = 0.9;
/** Longest chunk the ledger accepts in one segment, with margin (STROKE_MAX_SEGMENT_MM is 4 m). */
export const ROBOT_CHUNK_MAX_M = 3.8;
/** Lane extent probe step (plot membership is probed along the lane at this spacing), metres. */
export const LANE_PROBE_STEP_M = 1;
/** Passes over a plot that is still not Polished before robots give up on it (per deployment). */
export const MAX_PASSES_WITH_STATES = 2;
export const MAX_PASSES_WITHOUT_STATES = 1;
/** A Nest within this ground distance of a Receiving Gate gets a Bale Chute (bales sell on arrival, no limit). */
export const BALE_CHUTE_REACH_M = 15;
/** Stand-in Nest output until Glide Rails exist (rail rate 2 units/s, progression section 9.1). */
export const NEST_OUTPUT_UNITS_PER_S = 2;
/** Albatross BFS budget (WDS section 4.8) and the plots scanned per tick by the whole-Moon fallback. */
export const ALBATROSS_BFS_MAX_VISITED = 2000;
export const ALBATROSS_SCAN_PER_TICK = 8192;
/** Idle robots re-check their patch / the Moon this often, seconds. */
export const IDLE_RECHECK_S = 10;
/** Default robot ledger chunk budget per room tick (server scheduler may lower it; WDS 150 chunks/s per process). */
export const DEFAULT_ROBOT_CHUNKS_PER_TICK = 16;
/** Extra Roost rings the Brightside Flight Plan can add (mirrors reviews/brightside FLIGHT_RINGS_ADD_MAX). */
export const FLIGHT_RINGS_ADD_MAX_ROBOTS = 3;

/** One robot kind, resolved for the hot loop. */
export interface RobotKindTuning {
  readonly code: number;
  readonly id: string;
  readonly rateM2ps: number;
  readonly binGrams: number;
  /** Roost store, grams (local units); 0 for the Albatross. */
  readonly storeGrams: number;
  readonly rings: number;
  readonly widthM: number;
  readonly widthCm: number;
  readonly spacingM: number;
  /** Lane speed, metres per second (rate / spacing). */
  readonly laneMps: number;
  readonly travelMps: number;
  readonly dockTicks: number;
  /** Ticks between ledger chunks (1 s, shorter when a 1 s chunk would exceed ROBOT_CHUNK_MAX_M). */
  readonly chunkTicks: number;
  readonly toolCode: number;
}

export class RobotTuning {
  readonly kinds: readonly RobotKindTuning[];
  readonly roostBaseLm: number;
  readonly roostGrowth: number;
  readonly resiteTicks: number;
  readonly resiteMaxM: number;
  readonly ploverUpgradeLm: number;
  readonly albatrossBaseLm: number;
  readonly albatrossGrowth: number;
  readonly nestPerUnits: number;
  readonly nestPriceLm: number;
  readonly nestCapacityBales: number;
  readonly nestGroupRadiusM: number;
  readonly nestFullFrac: number;
  readonly baleGrams: number;
  readonly roostCap: number;
  readonly albatrossCap: number;
  readonly hardCap: number;
  /** Largest patch (1 + 3 r (r + 1) plots for the most rings of any local unit). */
  readonly maxPatch: number;
  /** Most rings a Roost patch can have (data rings plus the Brightside Flight Plan bonus, FLIGHT_RINGS_ADD_MAX). */
  readonly maxRings: number;
  readonly tickHz: number;
  readonly moonRadiusM: number;
  readonly idleRecheckTicks: number;
  readonly nestOutputTicks: number;
  readonly hopMinTicks: number;
  readonly hopMaxTicks: number;

  constructor(data: GameData, cfg: SimConfig, roostCapOverride?: number) {
    const r = data.robots;
    const hz = cfg.tickHz;
    this.tickHz = hz;
    this.moonRadiusM = cfg.moonRadiusM;
    const sand = r.units.find((u) => u.id === "robot.sandpiper") ?? r.units[0]!;
    const plover = r.units.find((u) => u.id === "robot.plover") ?? sand;
    const mk = (
      code: number,
      id: string,
      rate: number,
      binKg: number,
      storeKg: number,
      rings: number,
    ): RobotKindTuning => {
      const tech = ROBOT_TECH[code]!;
      const spacing = tech.widthM * LANE_SPACING_FRAC;
      const laneMps = rate / spacing;
      const chunkS = Math.min(1, ROBOT_CHUNK_MAX_M / laneMps);
      return {
        code,
        id,
        rateM2ps: rate,
        binGrams: Math.round(binKg * 1000),
        storeGrams: Math.round(storeKg * 1000),
        rings,
        widthM: tech.widthM,
        widthCm: Math.round(tech.widthM * 100),
        spacingM: spacing,
        laneMps,
        travelMps: tech.travelMps,
        dockTicks: Math.max(1, Math.round(tech.dockS * hz)),
        chunkTicks: Math.max(1, Math.floor(chunkS * hz)),
        toolCode: ROBOT_STROKE_TOOL_CODE_BASE + code,
      };
    };
    const al = r.albatross;
    this.kinds = [
      mk(ROBOT_KIND_SANDPIPER, sand.id, sand.rateM2ps, sand.binKg, sand.storeKg, sand.rings),
      mk(ROBOT_KIND_PLOVER, plover.id, plover.rateM2ps, plover.binKg, plover.storeKg, plover.rings),
      mk(ROBOT_KIND_ALBATROSS, ALBATROSS_ITEM_ID, al.rateM2ps, al.baleKg, 0, 0),
    ];
    this.roostBaseLm = r.roost.basePriceLm;
    this.roostGrowth = r.roost.priceGrowthMult;
    this.resiteTicks = Math.round(r.roost.resiteDowntimeS * hz);
    this.resiteMaxM = r.roost.resiteMaxM;
    this.ploverUpgradeLm = plover.upgradePriceLm ?? 0;
    this.albatrossBaseLm = al.basePriceLm;
    this.albatrossGrowth = al.priceGrowthMult;
    this.nestPerUnits = al.nestPerUnits;
    this.nestPriceLm = r.nest.priceLm;
    this.nestCapacityBales = r.nest.capacityBales;
    this.nestGroupRadiusM = r.nest.groupRadiusM;
    this.nestFullFrac = r.nest.fullFrac;
    this.baleGrams = Math.round(al.baleKg * 1000);
    const caps = data.caps;
    this.hardCap = caps.hardCaps.robots;
    this.roostCap = Math.max(0, Math.min(roostCapOverride ?? caps.caps.roost, caps.caps.roost, this.hardCap));
    this.albatrossCap = Math.max(0, Math.min(caps.caps.albatross, this.hardCap));
    // Patch buffers are sized for the Flight Plan ring bonus (Wide Wing); patches use the data rings until it is bought.
    const rings = Math.max(sand.rings, plover.rings) + FLIGHT_RINGS_ADD_MAX_ROBOTS;
    this.maxRings = rings;
    this.maxPatch = 1 + 3 * rings * (rings + 1);
    this.idleRecheckTicks = Math.round(IDLE_RECHECK_S * hz);
    this.nestOutputTicks = Math.max(1, Math.round(hz / NEST_OUTPUT_UNITS_PER_S));
    this.hopMinTicks = Math.round(ALBATROSS_HOP_MIN_S * hz);
    this.hopMaxTicks = Math.round(ALBATROSS_HOP_MAX_S * hz);
  }

  /** Price of the next Roost with `owned` Roosts owned (whole Lumens). */
  roostPrice(owned: number): number {
    return Math.round(this.roostBaseLm * Math.pow(this.roostGrowth, owned));
  }

  /** Price of the next Albatross with `owned` owned, without a bundled Nest. */
  albatrossPrice(owned: number): number {
    return Math.round(this.albatrossBaseLm * Math.pow(this.albatrossGrowth, owned));
  }
}
