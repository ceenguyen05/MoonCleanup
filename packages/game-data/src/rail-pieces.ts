// Glide Rail placement and snapping table (M2-W6-T01). Prices stay in `data/logistics.json` (`pieces[]`, whose
// `params` may override `lengthM`, `turnDeg` and `liftM`); this table carries the geometry and the snapping /
// throughput technical values the logistics schema does not have yet (shared contract addition: a `rail-pieces`
// schema or extra `logistics.rail` fields, see the M2-W6 report). Deep-frozen; checked by `railPiecesIssues`.
// Pure: no DOM, no Node, no three.

/** Rail piece kinds the sim simulates (shared RAIL_SEGMENT_KINDS plus `curve`). */
export const RAIL_PIECE_KINDS = ["straight", "short", "curve", "ramp", "lift", "fork", "join", "stop"] as const;
export type RailPieceKind = (typeof RAIL_PIECE_KINDS)[number];

/**
 * One rail piece. Game frame: the piece starts at its pivot, runs along its heading (+Z of the view kit) and ends at
 * its output port. Curves turn right by default (a placement flag mirrors them); fork's second output and join's
 * second input branch off by `branchDeg` on the right (mirrored the same way).
 */
export interface RailPieceDef {
  readonly id: string;
  readonly kind: RailPieceKind;
  /** Centre-line path length, metres (horizontal run for ramps and lifts). */
  readonly lengthM: number;
  /** Curve turn, degrees (right; mirrored by the placement flag). 0 for every other kind. */
  readonly turnDeg: number;
  /** Height gained from input to output, metres (ramp, lift). */
  readonly riseM: number;
  /** Fork second output / join second input branch angle, degrees. */
  readonly branchDeg: number;
}

/** Logistics technical values (snapping, sources, gates, Railshot timing, budgets). */
export interface LogisticsTechDef {
  /** A new piece's input snaps onto a free output port within this distance, metres; outputs snap onto inputs too. */
  readonly snapRadiusM: number;
  /** A piece bought through the plain `purchase` flow snaps onto the nearest free output within this reach. */
  readonly purchaseSnapM: number;
  /** A rail output within this ground distance of a Receiving / Field Gate feeds one of its rail inputs (the Gate
   * plate radius 2 m + the 2 m rail handoff reach). */
  readonly gateInputReachM: number;
  /** A rail input within this distance of a Roost / Nest / Puck Former output point takes that structure's output. */
  readonly sourceSnapM: number;
  /** Output point of a Puck Former in front of its centre, metres. */
  readonly formerOutputM: number;
  /** Reach of the Puck Former pour (hold E), metres. */
  readonly formerReachM: number;
  /** Longest Roost feeder rail laid automatically on purchase (the rail allowance's run), metres. */
  readonly feederMaxM: number;
  /** Longest feeder after Re-sites extend it, metres. */
  readonly feederResiteMaxM: number;
  /** Thrown / dropped pucks within this distance of a rail input hop on (Smooth Handoff), metres. */
  readonly handoffReachM: number;
  /** Loose units checked per tick for the Smooth Handoff snap (round robin; bounded work). */
  readonly handoffChecksPerTick: number;
  /** Throughput report window and the warning threshold (sell point above this fraction of its rail capacity). */
  readonly throughputWindowS: number;
  readonly throughputWarnFrac: number;
  /** Technical pools (perf budget): rail segments, items riding rails, Puck Formers, Field Gates. */
  readonly maxSegments: number;
  readonly maxItems: number;
  readonly maxFormers: number;
  readonly maxFieldGates: number;
  /** Railshot away sequence: charge, flight to the sky, apex and down-range distance of the sled (presentation). */
  readonly railshotChargeS: number;
  readonly railshotFlightS: number;
  readonly railshotApexM: number;
  readonly railshotRangeM: number;
  /** Shots tracked at once (older sleds are dropped from the read-out, never from the counters). */
  readonly railshotSleds: number;
  /** Unrailed Roosts / Nests keep the Uplink / rail stand-in (true) instead of holding their output. */
  readonly standInFallback: boolean;
}

export interface RailPiecesTable {
  readonly schemaVersion: 1;
  readonly pieces: readonly RailPieceDef[];
  readonly tech: LogisticsTechDef;
}

const RAW_RAIL_PIECES: RailPiecesTable = {
  schemaVersion: 1,
  pieces: [
    { id: "piece.glide_rail_straight", kind: "straight", lengthM: 4, turnDeg: 0, riseM: 0, branchDeg: 0 },
    { id: "piece.glide_rail_short", kind: "short", lengthM: 1, turnDeg: 0, riseM: 0, branchDeg: 0 },
    // Arc lengths from the 2 m / 3 m footprints: radius 2 m x 45 deg, radius 3 m x 90 deg.
    { id: "piece.glide_rail_curve_45", kind: "curve", lengthM: 1.571, turnDeg: 45, riseM: 0, branchDeg: 0 },
    { id: "piece.glide_rail_curve_90", kind: "curve", lengthM: 4.712, turnDeg: 90, riseM: 0, branchDeg: 0 },
    { id: "piece.glide_rail_ramp", kind: "ramp", lengthM: 4, turnDeg: 0, riseM: 1, branchDeg: 0 },
    { id: "piece.glide_rail_lift", kind: "lift", lengthM: 1.5, turnDeg: 0, riseM: 8, branchDeg: 0 },
    { id: "piece.rail_fork", kind: "fork", lengthM: 1.5, turnDeg: 0, riseM: 0, branchDeg: 45 },
    { id: "piece.rail_join", kind: "join", lengthM: 1.5, turnDeg: 0, riseM: 0, branchDeg: 45 },
    { id: "piece.rail_stop", kind: "stop", lengthM: 0.6, turnDeg: 0, riseM: 0, branchDeg: 0 },
  ],
  tech: {
    snapRadiusM: 1.0,
    purchaseSnapM: 6,
    gateInputReachM: 4,
    sourceSnapM: 4,
    formerOutputM: 1.8,
    formerReachM: 2.5,
    feederMaxM: 100,
    feederResiteMaxM: 700,
    handoffReachM: 2,
    handoffChecksPerTick: 8,
    throughputWindowS: 10,
    throughputWarnFrac: 0.8,
    maxSegments: 4096,
    maxItems: 8192,
    maxFormers: 32,
    maxFieldGates: 16,
    railshotChargeS: 2,
    railshotFlightS: 6,
    railshotApexM: 900,
    railshotRangeM: 2500,
    railshotSleds: 8,
    standInFallback: true,
  },
};

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

export const RAIL_PIECES: RailPiecesTable = deepFreeze(RAW_RAIL_PIECES);

/**
 * Cross-check against `logistics.json` (pass `data.logistics`): every rail piece is sold there, every positive
 * number is positive, technical pools fit the 16-bit segment id. Returns issue strings (empty when valid).
 */
export function railPiecesIssues(
  logistics: { readonly pieces: readonly { readonly id: string }[] },
  table: RailPiecesTable = RAIL_PIECES,
): string[] {
  const out: string[] = [];
  const sold = new Set(logistics.pieces.map((p) => p.id));
  const seen = new Set<string>();
  for (const p of table.pieces) {
    if (seen.has(p.id)) out.push(`duplicate rail piece "${p.id}"`);
    seen.add(p.id);
    if (!sold.has(p.id)) out.push(`rail piece "${p.id}" is not in logistics.pieces`);
    if (!(p.lengthM > 0)) out.push(`rail piece "${p.id}" lengthM must be positive`);
    if (p.kind === "curve" && !(p.turnDeg > 0 && p.turnDeg <= 180)) out.push(`curve "${p.id}" turnDeg out of range`);
    if ((p.kind === "fork" || p.kind === "join") && !(p.branchDeg > 0 && p.branchDeg < 90)) {
      out.push(`"${p.id}" branchDeg out of range`);
    }
    if (p.riseM < 0) out.push(`rail piece "${p.id}" riseM must not be negative`);
  }
  const t = table.tech;
  for (const [k, v] of Object.entries(t)) {
    if (typeof v === "number" && !(v > 0)) out.push(`tech.${k} must be positive`);
  }
  if (t.maxSegments > 0x7fff) out.push("tech.maxSegments exceeds the 15-bit structure range");
  if (t.throughputWarnFrac > 1) out.push("tech.throughputWarnFrac must be at most 1");
  return out;
}
