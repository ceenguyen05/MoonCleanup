// Logistics tuning (M2-W6-T01): every balance number from game-data (logistics.json prices and rail physics,
// robots.json rail allowance, build-pieces no-build radius) and the rail geometry / snapping table of game-data
// `RAIL_PIECES`. Resolved once per room for the hot loop (integer millimetres per tick, ticks per unit).

import type { GameData, LogisticsTechDef, RailPieceKind } from "@moon-cleanup/game-data";
import { RAIL_PIECES } from "@moon-cleanup/game-data";
import type { SimConfig } from "../config/sim-config";

/** Internal rail kind codes (index into RAIL_KIND_IDS). */
export const RK_STRAIGHT = 0;
export const RK_SHORT = 1;
export const RK_CURVE = 2;
export const RK_RAMP = 3;
export const RK_LIFT = 4;
export const RK_FORK = 5;
export const RK_JOIN = 6;
export const RK_STOP = 7;
/** Feeder: a straight rail of any length laid automatically from a Roost (rail allowance / Re-site extension). */
export const RK_FEEDER = 8;
export const RAIL_KIND_IDS: readonly string[] = [
  "straight",
  "short",
  "curve",
  "ramp",
  "lift",
  "fork",
  "join",
  "stop",
  "straight",
];
/** View template of each kind (production-rails `RailPieceKind`). */
export const RAIL_VIEW_PIECES: readonly ("straight" | "fork" | "join" | "stop")[] = [
  "straight",
  "straight",
  "straight",
  "straight",
  "straight",
  "fork",
  "join",
  "stop",
  "straight",
];

/** Rail item kinds (= shared RAIL_ITEM_KIND_CODE). */
export const RI_PUCK = 0;
export const RI_STACK = 1;
export const RI_BALE = 2;
export const RAIL_ITEM_IDS: readonly ("puck" | "stack" | "bale")[] = ["puck", "stack", "bale"];
/** View cargo template of each item kind (production-rails `ProductionCargoKind`). */
export const RAIL_ITEM_VIEW_KINDS: readonly ("dust_puck" | "bale")[] = ["dust_puck", "dust_puck", "bale"];

/** Purchase item ids. */
export const PUCK_FORMER_ITEM_ID = "piece.puck_former";
export const FIELD_GATE_ITEM_ID = "piece.field_gate";

/** Structure / entity ids: rail segment s = base + s, Puck Former k = base + 0x8000 + k, Field Gate f = base + 0xc000 + f. */
export const LOGISTICS_STRUCTURE_ID_BASE = 0x7ffb0000;
export const FORMER_STRUCTURE_OFFSET = 0x8000;
export const FIELD_GATE_STRUCTURE_OFFSET = 0xc000;

const KIND_CODE: Readonly<Record<RailPieceKind, number>> = {
  straight: RK_STRAIGHT,
  short: RK_SHORT,
  curve: RK_CURVE,
  ramp: RK_RAMP,
  lift: RK_LIFT,
  fork: RK_FORK,
  join: RK_JOIN,
  stop: RK_STOP,
};

/** One rail piece resolved for placement. */
export interface RailPieceTuning {
  /** Index into `pieces` (also the save code). */
  readonly code: number;
  readonly id: string;
  readonly kind: number;
  readonly priceLm: number;
  readonly lengthM: number;
  /** Signed turn of a right-hand curve, radians (0 unless curve). */
  readonly turnRad: number;
  readonly riseM: number;
  readonly branchRad: number;
}

export class LogisticsTuning {
  readonly pieces: readonly RailPieceTuning[];
  private readonly pieceByIdMap = new Map<string, RailPieceTuning>();
  readonly tech: LogisticsTechDef;
  readonly tickHz: number;
  readonly moonRadiusM: number;
  /** Rail speed per tick and item spacing, millimetres. */
  readonly speedMmPerTick: number;
  readonly spacingMm: number;
  readonly unitsPerS: number;
  readonly puckGrams: number;
  readonly stackMaxGrams: number;
  readonly stackReleaseTicks: number;
  readonly baleGrams: number;
  /** Feeder rail price, Lumens per metre (straight piece price / length: 2 LM/m). */
  readonly railLmPerM: number;
  /** Rail allowance bundled with every Roost (robots.json `roost.railAllowanceLm`). */
  readonly railAllowanceLm: number;
  readonly formerPriceLm: number;
  readonly formerBufferGrams: number;
  readonly fieldGatePriceLm: number;
  readonly fieldGateRailInputs: number;
  readonly fieldGateRailshotGrams: number;
  readonly fieldGateChuteFaces: number;
  readonly gateRailInputs: number;
  readonly gateChuteFaces: number;
  readonly pourS: number;
  readonly noBuildRadiusM: number;
  readonly throughputWindowTicks: number;
  readonly railshotChargeTicks: number;
  readonly railshotFlightTicks: number;

  constructor(data: GameData, cfg: SimConfig) {
    const lg = data.logistics;
    const hz = cfg.tickHz;
    this.tickHz = hz;
    this.moonRadiusM = cfg.moonRadiusM;
    this.tech = RAIL_PIECES.tech;
    const price = new Map(lg.pieces.map((p) => [p.id, p] as const));
    const pieces: RailPieceTuning[] = [];
    for (const def of RAIL_PIECES.pieces) {
      const row = price.get(def.id);
      if (!row) continue; // not sold by this build
      const params = row.params ?? {};
      const num = (k: string, fallback: number): number => {
        const v = params[k];
        return typeof v === "number" && v > 0 ? v : fallback;
      };
      const turnDeg = num("turnDeg", def.turnDeg);
      const p: RailPieceTuning = {
        code: pieces.length,
        id: def.id,
        kind: KIND_CODE[def.kind],
        priceLm: row.priceLm,
        lengthM: def.kind === "curve" ? def.lengthM : num("lengthM", def.lengthM),
        turnRad: def.kind === "curve" ? (turnDeg * Math.PI) / 180 : 0,
        riseM: def.kind === "lift" ? num("liftM", def.riseM) : def.riseM,
        branchRad: (def.branchDeg * Math.PI) / 180,
      };
      pieces.push(p);
      this.pieceByIdMap.set(p.id, p);
    }
    this.pieces = pieces;
    this.speedMmPerTick = Math.max(1, Math.round((lg.rail.speedMps * 1000) / hz));
    this.spacingMm = Math.max(1, Math.round(lg.rail.spacingM * 1000));
    this.unitsPerS = lg.rail.unitsPerS;
    this.puckGrams = Math.round(lg.puckKg * 1000);
    this.stackMaxGrams = Math.round(lg.stackMaxKg * 1000);
    this.stackReleaseTicks = Math.max(1, Math.round(lg.stackReleaseS * hz));
    this.baleGrams = Math.round(lg.baleKg * 1000);
    const straight = pieces.find((p) => p.kind === RK_STRAIGHT);
    this.railLmPerM = straight ? straight.priceLm / straight.lengthM : 2;
    this.railAllowanceLm = data.robots.roost.railAllowanceLm;
    const former = price.get(PUCK_FORMER_ITEM_ID);
    this.formerPriceLm = former?.priceLm ?? -1;
    const buf = former?.params?.["bufferKg"];
    this.formerBufferGrams = Math.round((typeof buf === "number" && buf > 0 ? buf : 100) * 1000);
    this.fieldGatePriceLm = lg.fieldGate.priceLm;
    this.fieldGateRailInputs = lg.fieldGate.railInputs;
    this.fieldGateRailshotGrams = Math.round(lg.fieldGate.railshotKg * 1000);
    this.fieldGateChuteFaces = lg.fieldGate.baleChuteFaces;
    this.gateRailInputs = lg.gate.railInputs;
    this.gateChuteFaces = lg.gate.baleChuteFaces;
    this.pourS = lg.assayCounter.pourS;
    this.noBuildRadiusM = data["build-pieces"].noBuildRadiusM;
    this.throughputWindowTicks = Math.max(1, Math.round(this.tech.throughputWindowS * hz));
    this.railshotChargeTicks = Math.max(1, Math.round(this.tech.railshotChargeS * hz));
    this.railshotFlightTicks = Math.max(1, Math.round(this.tech.railshotFlightS * hz));
  }

  piece(id: string): RailPieceTuning | undefined {
    return this.pieceByIdMap.get(id);
  }

  /** Rail pieces, the Puck Former and the Field Gate (purchase / placement item ids handled by logistics). */
  isLogisticsItem(itemId: string): boolean {
    return this.pieceByIdMap.has(itemId) || itemId === PUCK_FORMER_ITEM_ID || itemId === FIELD_GATE_ITEM_ID;
  }
}
