// Production / power tuning (M2-W7-T01): every balance number from game-data (production.json recipes, throughput and
// power ratings, power.json pieces and solar model, economy.json material values, caps.json machine cap,
// build-pieces.json footprints) and the technical table `PRODUCTION_TECH`. Resolved once per room for the hot loop.

import type { GameData } from "@moon-cleanup/game-data";
import { BOREAL_SUN_PATH, PRODUCTION_TECH } from "@moon-cleanup/game-data";
import type { SimConfig } from "../config/sim-config";
import { sinTurn, TURN_UNITS } from "../math/trig";

/** Structure ids: machine slot m = base + m, power node slot p = base + POWER_NODE_OFFSET + p. */
export const PRODUCTION_STRUCTURE_ID_BASE = 0x7ffa0000;
export const POWER_NODE_STRUCTURE_OFFSET = 0x8000;

/** Power node roles (shared POWER_NODE_ROLES order). */
export const PR_SOURCE = 0;
export const PR_STORAGE = 1;
export const PR_RELAY = 3;
export const POWER_ROLE_IDS: readonly ("source" | "storage" | "consumer" | "relay")[] = [
  "source",
  "storage",
  "consumer",
  "relay",
];

/** Most recipe inputs per machine handled by the hot loop. */
export const MAX_RECIPE_INPUTS = 3;

export interface MachineKindTuning {
  readonly code: number;
  readonly id: string;
  /** View kind (production-views): the id without `piece.`. */
  readonly viewKind: string;
  readonly priceLm: number;
  /** Recipe per batch: material codes and grams. */
  readonly inMat: readonly number[];
  readonly inGrams: readonly number[];
  readonly outMat: number;
  readonly outGrams: number;
  readonly batchTicks: number;
  readonly powerKw: number;
  /** Per-grade batch ticks / power (production.json `grades[]`; index 0 = batchTicks / powerKw). Brightside Grades. */
  readonly gradeBatchTicks: readonly number[];
  readonly gradePowerKw: readonly number[];
  readonly inputCapGrams: number;
  readonly outputCapGrams: number;
  readonly itemGrams: number;
  readonly widthM: number;
  readonly depthM: number;
  /** True for the Remote Assay pedestal (no recipe, no power). */
  readonly assay: boolean;
}

export interface PowerKindTuning {
  readonly code: number;
  readonly id: string;
  readonly viewKind: string;
  readonly priceLm: number;
  readonly role: number;
  readonly peakKw: number;
  readonly radiusM: number;
  readonly storageKwh: number;
  readonly tracksSun: boolean;
  readonly widthM: number;
  readonly depthM: number;
}

export class ProductionTuning {
  readonly tickHz: number;
  readonly moonRadiusM: number;
  readonly materialIds: readonly string[];
  readonly materialLmPerKg: readonly number[];
  readonly dustMat: number;
  readonly machines: readonly MachineKindTuning[];
  readonly power: readonly PowerKindTuning[];
  readonly assayKind: number;
  readonly machineCap: number;
  readonly maxMachines: number;
  readonly maxPowerNodes: number;
  readonly minPowerFrac: number;
  readonly roundTripFrac: number;
  /** sin of the tracker full-output elevation. */
  readonly sinTrackerFull: number;
  readonly maxElevationDeg: number;
  readonly placeAheadM: number;
  readonly feedReachM: number;
  readonly outputUnitGrams: number;
  readonly chainReachM: number;
  readonly standInSell: boolean;
  readonly gridEventTicks: number;
  readonly nightCellWarnMin: number;
  /** `power.brownout` hysteresis (production-tech `brownoutEnterFrac` / `brownoutClearFrac`). */
  readonly brownoutEnterFrac: number;
  readonly brownoutClearFrac: number;
  readonly assayValueFrac: number;
  readonly assayUplinkTicks: number;
  readonly assayCooldownTicks: number;
  readonly assayMaxOwned: number;
  private readonly machineById = new Map<string, MachineKindTuning>();
  private readonly powerById = new Map<string, PowerKindTuning>();

  constructor(data: GameData, cfg: SimConfig) {
    const hz = cfg.tickHz;
    const T = PRODUCTION_TECH;
    this.tickHz = hz;
    this.moonRadiusM = cfg.moonRadiusM;
    this.materialIds = data.economy.materials.map((m) => m.id);
    this.materialLmPerKg = data.economy.materials.map((m) => m.lmPerKg);
    const dust = this.materialIds.indexOf("material.regolith_dust");
    this.dustMat = dust >= 0 ? dust : 0;
    const matCode = (id: string): number => {
      const k = this.materialIds.indexOf(id);
      return k >= 0 ? k : this.dustMat;
    };
    const foot = new Map(data["build-pieces"].pieces.map((p) => [p.id, p.footprint] as const));
    const machines: MachineKindTuning[] = [];
    for (const def of data.production.machines) {
      const tech = T.machines.find((t) => t.id === def.id);
      const scale = tech?.batchScale ?? 10;
      const grade = def.grades[0]!;
      const ins = def.recipe.in.slice(0, MAX_RECIPE_INPUTS);
      const out = def.recipe.out[0]!;
      const inKg = ins.reduce((s, a) => s + a.kg, 0) * scale;
      const outKg = out.kg * scale;
      const sideKg = (tech?.throughputSide ?? "in") === "in" ? inKg : outKg;
      const f = foot.get(def.id);
      const m: MachineKindTuning = {
        code: machines.length,
        id: def.id,
        viewKind: def.id.replace(/^piece\./, ""),
        priceLm: def.priceLm,
        inMat: ins.map((a) => matCode(a.materialId)),
        inGrams: ins.map((a) => Math.round(a.kg * scale * 1000)),
        outMat: matCode(out.materialId),
        outGrams: Math.round(outKg * 1000),
        batchTicks: Math.max(1, Math.round((sideKg / grade.throughputKgph) * 3600 * hz)),
        powerKw: grade.powerKw,
        gradeBatchTicks: def.grades.map((g) => Math.max(1, Math.round((sideKg / g.throughputKgph) * 3600 * hz))),
        gradePowerKw: def.grades.map((g) => g.powerKw),
        inputCapGrams: Math.round((tech?.inputBufferKg ?? 200) * 1000),
        outputCapGrams: Math.round((tech?.outputBufferKg ?? 200) * 1000),
        itemGrams: Math.max(1, Math.round((tech?.itemKg ?? 1) * 1000)),
        widthM: f?.widthM ?? 6,
        depthM: f?.depthM ?? 6,
        assay: false,
      };
      machines.push(m);
      this.machineById.set(m.id, m);
    }
    const ra = T.remoteAssay;
    const assay: MachineKindTuning = {
      code: machines.length,
      id: ra.id,
      viewKind: ra.id.replace(/^piece\./, ""),
      priceLm: ra.priceLm,
      inMat: [],
      inGrams: [],
      outMat: this.dustMat,
      outGrams: 0,
      batchTicks: 1,
      powerKw: 0,
      gradeBatchTicks: [1],
      gradePowerKw: [0],
      inputCapGrams: 0,
      outputCapGrams: 0,
      itemGrams: 1,
      widthM: foot.get(ra.id)?.widthM ?? 2,
      depthM: foot.get(ra.id)?.depthM ?? 2,
      assay: true,
    };
    machines.push(assay);
    this.machineById.set(assay.id, assay);
    this.assayKind = assay.code;
    this.machines = machines;

    const power: PowerKindTuning[] = [];
    const addPower = (
      id: string,
      priceLm: number,
      peakKw: number,
      radiusM: number,
      storageKwh: number,
      tracksSun: boolean,
    ): void => {
      const f = foot.get(id);
      const p: PowerKindTuning = {
        code: power.length,
        id,
        viewKind: peakKw > 0 || storageKwh > 0 ? id.replace(/^piece\./, "") : "power_pole",
        priceLm,
        role: peakKw > 0 ? PR_SOURCE : storageKwh > 0 ? PR_STORAGE : PR_RELAY,
        peakKw,
        radiusM,
        storageKwh,
        tracksSun,
        widthM: f?.widthM ?? 2,
        depthM: f?.depthM ?? 2,
      };
      power.push(p);
      this.powerById.set(id, p);
    };
    for (const p of data.power.pieces) addPower(p.id, p.priceLm, p.peakKw, p.radiusM, p.storageKwh, p.tracksSun);
    for (const r of T.relays) addPower(r.id, r.priceLm, 0, r.radiusM, 0, false);
    this.power = power;

    this.machineCap = Math.max(0, Math.min(data.caps.caps.machines, data.caps.hardCaps.machines));
    this.maxMachines = T.tech.maxMachines;
    this.maxPowerNodes = T.tech.maxPowerNodes;
    this.minPowerFrac = data.production.minPowerFrac;
    this.roundTripFrac = data.power.batteryRoundTripFrac;
    this.sinTrackerFull = Math.max(1e-3, sinTurn((data.power.trackerFullAtElevationDeg / 360) * TURN_UNITS));
    this.maxElevationDeg = BOREAL_SUN_PATH.maxElevationDeg;
    this.placeAheadM = T.tech.placeAheadM;
    this.feedReachM = T.tech.feedReachM;
    this.outputUnitGrams = Math.max(1, Math.round(T.tech.outputUnitKg * 1000));
    this.chainReachM = T.tech.chainReachM;
    this.standInSell = T.tech.standInSell;
    this.gridEventTicks = Math.max(1, Math.round(T.tech.gridEventMinIntervalS * hz));
    this.nightCellWarnMin = T.tech.nightCellWarnMin;
    this.brownoutEnterFrac = T.tech.brownoutEnterFrac;
    this.brownoutClearFrac = Math.max(T.tech.brownoutEnterFrac, T.tech.brownoutClearFrac);
    this.assayValueFrac = ra.valueFrac;
    this.assayUplinkTicks = Math.max(1, Math.round(ra.uplinkS * hz));
    this.assayCooldownTicks = Math.max(1, Math.round(ra.cooldownS * hz));
    this.assayMaxOwned = ra.maxOwned;
  }

  machine(id: string): MachineKindTuning | undefined {
    return this.machineById.get(id);
  }

  powerKind(id: string): PowerKindTuning | undefined {
    return this.powerById.get(id);
  }

  /** Machines, power pieces and the Remote Assay pedestal (purchase item ids handled by production). */
  isProductionItem(itemId: string): boolean {
    return this.machineById.has(itemId) || this.powerById.has(itemId);
  }
}
