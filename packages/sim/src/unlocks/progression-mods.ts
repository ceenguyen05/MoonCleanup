// Promotions Board stats that change how the room sim plays, resolved once per board change (M2-W2-T01).
//
// The board (economy/board.ts) answers "what is stat X now"; this class turns the gameplay stats into the numbers the
// hot loops read, so a tick never walks the board: effective tool rows, the movement multipliers, the cargo tuning
// with Puck Magnet / Strong Arm applied, and the flags. `refresh` allocates (a few small objects); it runs only at
// construction, a purchase or a restore, never per tick. Pure data in, pure data out: deterministic on every host.
//
// Stats consumed here (progression-and-economy section 6): toolWidthBonus, toolDepthLevels, toolReachM, toolRateMult,
// toolStrokeSMult (Technique), moveSpeedBonus, jumpApexMult, hopRechargeRateMult, hopBursts (Fitness), pickupReachM,
// throwSpeedMult, flag overflow_former, flag smooth_handoff_rail_snap (Haulage and Storage), and the vehicle stats the
// vehicles worker reads (vehicleWidthMult, vehicleTripTimeMult, vehicleUnloadTimeMult). Stamp, payout, pour, Rebate
// and Cell stats stay in the room (refreshBoardEffects).

import type { CargoTuning, SimConfig, ToolTuning } from "../config/sim-config";
import type { PromotionsBoard } from "../economy/board";
import type { EquipmentTrees } from "./equipment-trees";

export const STAT_TOOL_WIDTH_BONUS = "toolWidthBonus";
export const STAT_TOOL_DEPTH_LEVELS = "toolDepthLevels";
export const STAT_TOOL_REACH_M = "toolReachM";
export const STAT_TOOL_RATE_MULT = "toolRateMult";
export const STAT_TOOL_STROKE_S_MULT = "toolStrokeSMult";
export const STAT_MOVE_SPEED_BONUS = "moveSpeedBonus";
export const STAT_JUMP_APEX_MULT = "jumpApexMult";
export const STAT_HOP_RECHARGE_RATE_MULT = "hopRechargeRateMult";
export const STAT_HOP_BURSTS = "hopBursts";
export const STAT_PICKUP_REACH_M = "pickupReachM";
export const STAT_THROW_SPEED_MULT = "throwSpeedMult";
export const STAT_VEHICLE_WIDTH_MULT = "vehicleWidthMult";
export const STAT_VEHICLE_TRIP_TIME_MULT = "vehicleTripTimeMult";
export const STAT_VEHICLE_UNLOAD_TIME_MULT = "vehicleUnloadTimeMult";
export const FLAG_OVERFLOW_FORMER = "overflow_former";
export const FLAG_SMOOTH_HANDOFF_RAIL_SNAP = "smooth_handoff_rail_snap";

/**
 * Ground speed multiplier of the board levels (Cadence, Second Wind): what `ProgressionMods.moveSpeedMult` holds and
 * MoonRoomSim.stepActor multiplies into the movement intent. Shared with the client predictors so both derive the
 * exact same double. Cold path (walks the board).
 */
export function boardMoveSpeedMult(board: PromotionsBoard, levels: ArrayLike<number>): number {
  return 1 + Math.max(0, board.stat(levels, STAT_MOVE_SPEED_BONUS, 0));
}

/**
 * Node levels (index = board node index) from a `ShiftState.sharedUpgrades` record into `out` (cleared first; unknown
 * ids are skipped). Returns `out`. No allocation.
 */
export function boardLevelsFromRecord(
  board: PromotionsBoard,
  record: Readonly<Record<string, number>>,
  out: Uint8Array,
): Uint8Array {
  out.fill(0);
  for (const id in record) {
    const n = board.indexOf(id);
    const level = record[id]!;
    if (n >= 0 && n < out.length && level > 0) out[n] = level > 255 ? 255 : level;
  }
  return out;
}

export class ProgressionMods {
  /** Ground target speed multiplier (Cadence, Second Wind): walk, Lope and sweep-walk alike. */
  moveSpeedMult = 1;
  /** Jump launch speed multiplier (Loft: sqrt of the apex multiplier). */
  jumpMult = 1;
  /** Grounded ticks that refill the Hop Pack; 0 = the config value (Second Wind recharge x1.5). */
  hopRechargeNeed = 0;
  /** Bursts added on top of an owned Hop Pack level (Second Wind +1; none without a Hop Pack). */
  hopBonusBursts = 0;
  /** A full Cell bands itself into a Puck Stack at the feet (Overflow Former). */
  overflowFormer = false;
  /** Thrown pucks landing within 2 m of a Glide Rail snap onto it (Smooth Handoff; read by logistics). */
  railSnap = false;
  /** Vehicle-side board stats, read by the vehicles worker (Master Stroke, Second Wind, Smooth Handoff). */
  vehicleWidthMult = 1;
  vehicleTripTimeMult = 1;
  vehicleUnloadTimeMult = 1;
  /** Equipment Tuning trees and fittings (M4-20); per-tool row multipliers on top of the board. Null = none. */
  trees: EquipmentTrees | null = null;
  /** Effective tool rows (board width / depth / reach / stroke time applied), index = tool code. */
  tools: readonly ToolTuning[];
  /** The config with Puck Magnet and Strong Arm applied to `cargo`; use it for pickup, throw, band and drop. */
  cargoCfg: SimConfig;

  constructor(
    private readonly cfg: SimConfig,
    private readonly board: PromotionsBoard,
  ) {
    this.tools = cfg.tools;
    this.cargoCfg = cfg;
    // Double representation from the start for the per-tick reads.
    this.moveSpeedMult = 0.5;
    this.moveSpeedMult = 1;
  }

  /** Re-derives everything from the board levels (node index -> owned level). */
  refresh(levels: ArrayLike<number>): void {
    const b = this.board;
    const cfg = this.cfg;
    this.moveSpeedMult = boardMoveSpeedMult(b, levels);
    const apex = b.stat(levels, STAT_JUMP_APEX_MULT, 1);
    this.jumpMult = apex > 0 ? Math.sqrt(apex) : 1;
    const rechargeRate = b.stat(levels, STAT_HOP_RECHARGE_RATE_MULT, 1);
    this.hopRechargeNeed = rechargeRate > 1 ? Math.max(1, Math.ceil(cfg.hopRechargeTicks / rechargeRate - 1e-9)) : 0;
    this.hopBonusBursts = Math.max(0, Math.floor(b.stat(levels, STAT_HOP_BURSTS, 0)));
    this.overflowFormer = b.flag(levels, FLAG_OVERFLOW_FORMER);
    this.railSnap = b.flag(levels, FLAG_SMOOTH_HANDOFF_RAIL_SNAP);
    this.vehicleWidthMult = b.stat(levels, STAT_VEHICLE_WIDTH_MULT, 1);
    this.vehicleTripTimeMult = b.stat(levels, STAT_VEHICLE_TRIP_TIME_MULT, 1);
    this.vehicleUnloadTimeMult = b.stat(levels, STAT_VEHICLE_UNLOAD_TIME_MULT, 1);

    const widthBonus = Math.max(0, b.stat(levels, STAT_TOOL_WIDTH_BONUS, 0));
    const depthBonus = Math.max(0, b.stat(levels, STAT_TOOL_DEPTH_LEVELS, 0));
    const reachBonus = Math.max(0, b.stat(levels, STAT_TOOL_REACH_M, 0));
    const rateMult = Math.max(1e-3, b.stat(levels, STAT_TOOL_RATE_MULT, 1));
    const strokeMult = Math.max(1e-3, b.stat(levels, STAT_TOOL_STROKE_S_MULT, 1));
    const tr = this.trees;
    const treesNeutral = tr === null || tr.toolsNeutral();
    if (
      widthBonus === 0 &&
      depthBonus === 0 &&
      reachBonus === 0 &&
      rateMult === 1 &&
      strokeMult === 1 &&
      treesNeutral
    ) {
      this.tools = cfg.tools;
    } else {
      this.tools = Object.freeze(
        cfg.tools.map((t) => {
          if (!t.cleans) return t;
          // Equipment Tuning (M4-20) multiplies on top of the board, per tool; x1 / +0 without a tree or fitting.
          const c = t.code;
          const tw = tr?.toolWidthMult[c] ?? 1;
          const td = tr?.toolDepthAdd[c] ?? 0;
          const treach = tr?.toolReachAddM[c] ?? 0;
          const ts = tr?.toolStrokeMult[c] ?? 1;
          // Stroke time shrinks with the Technique stats while the push length stays: the head moves faster, which is
          // the rate gain (a shorter stroke at the same stride would not clean more per second).
          const periodMs = Math.max(cfg.stepMs, Math.round((t.periodMs * strokeMult * ts) / rateMult));
          return Object.freeze({
            ...t,
            widthCm: Math.max(1, Math.round(t.widthCm * (1 + widthBonus) * tw)),
            depthLevels: Math.max(1, t.depthLevels + depthBonus + td),
            reachM: Math.max(0.5, t.reachM + reachBonus + treach),
            periodMs,
            contactMs: Math.round(periodMs * cfg.toolFeel.contactFrac),
          });
        }),
      );
    }

    const magnet = Math.max(0, b.stat(levels, STAT_PICKUP_REACH_M, 0));
    const strongArm = Math.max(1e-3, b.stat(levels, STAT_THROW_SPEED_MULT, 1));
    if (magnet === 0 && strongArm === 1) {
      this.cargoCfg = cfg;
    } else {
      const c: CargoTuning = Object.freeze({
        ...cfg.cargo,
        pickupRadiusM: cfg.cargo.pickupRadiusM + magnet,
        throwMinMps: cfg.cargo.throwMinMps * strongArm,
        throwMaxMps: cfg.cargo.throwMaxMps * strongArm,
      });
      this.cargoCfg = Object.freeze({ ...cfg, cargo: c });
    }
  }
}
