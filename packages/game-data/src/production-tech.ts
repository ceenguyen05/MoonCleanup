// Production and power technical table (M2-W7-T01 / T05). Prices, recipes, throughput and power ratings stay in
// `data/production.json` and `data/power.json` (shared schemas, strict); this table carries what those schemas do not
// have yet: batch sizes, buffers, intake/output points, the Power Pole relay and the Remote Assay pedestal (neither is a
// row of power.json / production.json), the solar tracker model constants and the pools of the hot loop. Shared
// contract addition proposed in the M2-W7 report: `production.tech` / `power.relays` / a `remote-assay` row.
// Deep-frozen; checked by `productionTechIssues`. Pure: no DOM, no Node, no three.

/** Per-machine technical values (machine ids of production.json). */
export interface ProductionMachineTechDef {
  readonly id: string;
  /** Recipe multiplier per batch (production.json recipe amounts x this = one batch). */
  readonly batchScale: number;
  /** production.json `throughputKgph` measures the recipe input ("in") or output ("out") side. */
  readonly throughputSide: "in" | "out";
  /** Input buffer per recipe material, kg (hopper). */
  readonly inputBufferKg: number;
  /** Output buffer, kg (rack / bin); a batch starts only when its whole output fits. */
  readonly outputBufferKg: number;
  /** Mass of one finished item shown on the rack (Tile Sinterer stack count), kg. */
  readonly itemKg: number;
}

/** A power relay (Power Pole): no output, no storage; links grids within its radius. */
export interface PowerRelayDef {
  readonly id: string;
  readonly priceLm: number;
  readonly radiusM: number;
}

/** Remote Assay pedestal (★ custom progression section 24.8): sell a Dust Cell from anywhere. */
export interface RemoteAssayDef {
  readonly id: string;
  readonly priceLm: number;
  /** Share of the ordinary dust value paid. */
  readonly valueFrac: number;
  /** Uplink time before the sale lands, seconds. */
  readonly uplinkS: number;
  /** Per-player cooldown from the start of an uplink, seconds. */
  readonly cooldownS: number;
  /** Pedestals the shift may own. */
  readonly maxOwned: number;
}

export interface ProductionTechDef {
  /** Pieces bought through `purchase` are placed this far ahead of the buyer beyond half the footprint depth, m. */
  readonly placeAheadM: number;
  /** Hand feed (`machine_feed`): a player within this distance of a machine's hopper pours their Cells into it, m. */
  readonly feedReachM: number;
  /** Output unit handed to a rail (one puck), kg. */
  readonly outputUnitKg: number;
  /** Rail stand-in: a machine output with no rail attached goes straight into a machine within this distance whose
   * recipe takes it (Kiln -> Sinterer), m. */
  readonly chainReachM: number;
  /** Rail stand-in: what is left with no rail attached sells on the spot through the shift uplink (like the Roost
   * Uplink) instead of filling the machine. */
  readonly standInSell: boolean;
  /** `power.grid_changed` is emitted at most this often per grid (and only when the summary moved), seconds. */
  readonly gridEventMinIntervalS: number;
  /** Grid status: a "Night Cell empty in N min" warning is raised below this many minutes. */
  readonly nightCellWarnMin: number;
  /** `power.brownout`: a grid with demand enters brownout below this satisfaction and leaves it at or above
   * `brownoutClearFrac` (hysteresis, so a grid hovering at the edge does not flicker). Both in (0, 1]. */
  readonly brownoutEnterFrac: number;
  readonly brownoutClearFrac: number;
  /** Technical pools (perf budget): production machines (incl. Remote Assay pedestals) and power nodes. */
  readonly maxMachines: number;
  readonly maxPowerNodes: number;
}

export interface ProductionTechTable {
  readonly schemaVersion: 1;
  readonly machines: readonly ProductionMachineTechDef[];
  readonly relays: readonly PowerRelayDef[];
  readonly remoteAssay: RemoteAssayDef;
  readonly tech: ProductionTechDef;
}

const RAW_PRODUCTION_TECH: ProductionTechTable = {
  schemaVersion: 1,
  machines: [
    // 20 kg of dust per batch at 1,800 kg/h in: one batch every 40 s.
    {
      id: "piece.bead_kiln",
      batchScale: 20,
      throughputSide: "in",
      inputBufferKg: 200,
      outputBufferKg: 200,
      itemKg: 1,
    },
    // 10 kg dust + 10 kg beads -> 20 kg tiles at 2,400 kg/h out: one batch every 30 s.
    {
      id: "piece.tile_sinterer",
      batchScale: 10,
      throughputSide: "out",
      inputBufferKg: 200,
      outputBufferKg: 200,
      itemKg: 2,
    },
  ],
  relays: [{ id: "piece.power_pole", priceLm: 400, radiusM: 40 }],
  remoteAssay: {
    id: "piece.remote_assay",
    priceLm: 150_000,
    valueFrac: 0.9,
    uplinkS: 10,
    cooldownS: 60,
    maxOwned: 1,
  },
  tech: {
    placeAheadM: 1.5,
    feedReachM: 6,
    outputUnitKg: 1,
    chainReachM: 16,
    standInSell: true,
    gridEventMinIntervalS: 1,
    nightCellWarnMin: 10,
    brownoutEnterFrac: 0.9,
    brownoutClearFrac: 0.98,
    maxMachines: 32,
    maxPowerNodes: 64,
  },
};

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

export const PRODUCTION_TECH: ProductionTechTable = deepFreeze(RAW_PRODUCTION_TECH);

/** Validation issues of the table (empty = valid). */
export function productionTechIssues(table: ProductionTechTable = PRODUCTION_TECH): string[] {
  const issues: string[] = [];
  const pos = (v: number, path: string): void => {
    if (!(typeof v === "number" && Number.isFinite(v) && v > 0)) issues.push(`${path}: must be > 0`);
  };
  const ids = new Set<string>();
  table.machines.forEach((m, i) => {
    if (!m.id.startsWith("piece.")) issues.push(`machines.${i}.id: must be a piece id`);
    if (ids.has(m.id)) issues.push(`machines.${i}.id: duplicate`);
    ids.add(m.id);
    pos(m.batchScale, `machines.${i}.batchScale`);
    pos(m.inputBufferKg, `machines.${i}.inputBufferKg`);
    pos(m.outputBufferKg, `machines.${i}.outputBufferKg`);
    pos(m.itemKg, `machines.${i}.itemKg`);
  });
  table.relays.forEach((r, i) => {
    if (!r.id.startsWith("piece.")) issues.push(`relays.${i}.id: must be a piece id`);
    if (ids.has(r.id)) issues.push(`relays.${i}.id: duplicate`);
    ids.add(r.id);
    pos(r.priceLm, `relays.${i}.priceLm`);
    pos(r.radiusM, `relays.${i}.radiusM`);
  });
  const ra = table.remoteAssay;
  if (ids.has(ra.id)) issues.push("remoteAssay.id: duplicate");
  pos(ra.priceLm, "remoteAssay.priceLm");
  if (!(ra.valueFrac > 0 && ra.valueFrac <= 1)) issues.push("remoteAssay.valueFrac: must be in (0, 1]");
  pos(ra.uplinkS, "remoteAssay.uplinkS");
  pos(ra.cooldownS, "remoteAssay.cooldownS");
  if (!(Number.isInteger(ra.maxOwned) && ra.maxOwned >= 0)) issues.push("remoteAssay.maxOwned: non-negative integer");
  const t = table.tech;
  pos(t.placeAheadM, "tech.placeAheadM");
  pos(t.feedReachM, "tech.feedReachM");
  pos(t.outputUnitKg, "tech.outputUnitKg");
  pos(t.chainReachM, "tech.chainReachM");
  pos(t.gridEventMinIntervalS, "tech.gridEventMinIntervalS");
  pos(t.nightCellWarnMin, "tech.nightCellWarnMin");
  if (!(t.brownoutEnterFrac > 0 && t.brownoutEnterFrac <= 1)) issues.push("tech.brownoutEnterFrac: must be in (0, 1]");
  if (!(t.brownoutClearFrac >= t.brownoutEnterFrac && t.brownoutClearFrac <= 1)) {
    issues.push("tech.brownoutClearFrac: must be in [brownoutEnterFrac, 1]");
  }
  if (!(Number.isInteger(t.maxMachines) && t.maxMachines > 0 && t.maxMachines <= 255)) {
    issues.push("tech.maxMachines: integer 1 .. 255");
  }
  if (!(Number.isInteger(t.maxPowerNodes) && t.maxPowerNodes > 0 && t.maxPowerNodes <= 255)) {
    issues.push("tech.maxPowerNodes: integer 1 .. 255");
  }
  return issues;
}
