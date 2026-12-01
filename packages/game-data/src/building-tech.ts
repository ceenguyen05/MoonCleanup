// Building technical limits (M2-W8): pool size, snap radius, placement lattice, slope tolerance, Settle cap, default
// Assembly Gun reach. Moved here from packages/sim/src/building/tuning.ts (`BUILDING_TECH`) so the sim, the client
// build preview and the server read one table. Values are TECHNICAL limits, not balance (balance stays in
// `data/build-pieces.json`, `economy.json` and `tools.json`).
//
// Sim-facing table next to `SOCIAL_RULES`; it is NOT part of the shared schemas, so no contract changes. Pure: no DOM,
// no Node, no three.

export interface BuildingTechTable {
  /** Pool of placed structures (M2-W8 acceptance: 4,000 within the tick budget; STRUCTURES save section max matches). */
  readonly maxStructures: number;
  /** A snap candidate wins when the request lies within this distance of it, metres. */
  readonly snapRadiusM: number;
  /** Structures considered for snapping / collision: centre chord within this of the request, metres. */
  readonly searchM: number;
  /** Free placement lattice (plot-local), centimetres. */
  readonly gridStepCm: number;
  /** Edge-snap lattice, centimetres. */
  readonly edgeStepCm: number;
  /** Ground placement: terrain rise across the footprint above this is `too_steep`, metres. */
  readonly maxSlopeRiseM: number;
  /** Footprints shrink by this before the overlap test (touching neighbours do not collide), metres. */
  readonly collisionPadM: number;
  /** A piece whose base is within this of the terrain counts as resting on the ground (Settle applies), metres. */
  readonly groundTolM: number;
  /** Settle never takes longer than this, seconds. */
  readonly settleMaxS: number;
  /** Assembly Gun reach when tools.json has no row, metres. */
  readonly defaultReachM: number;
}

const RAW_BUILDING_TECH: BuildingTechTable = {
  maxStructures: 4096,
  snapRadiusM: 1.2,
  searchM: 14,
  gridStepCm: 50,
  edgeStepCm: 10,
  maxSlopeRiseM: 1.5,
  collisionPadM: 0.03,
  groundTolM: 0.35,
  settleMaxS: 120,
  defaultReachM: 12,
};

/** Validate the table; returns human-readable issues (empty = valid). */
export function buildingTechIssues(t: BuildingTechTable): string[] {
  const out: string[] = [];
  const pos = (name: string, v: number): void => {
    if (!(Number.isFinite(v) && v > 0)) out.push(`${name}: positive number`);
  };
  pos("snapRadiusM", t.snapRadiusM);
  pos("searchM", t.searchM);
  pos("gridStepCm", t.gridStepCm);
  pos("edgeStepCm", t.edgeStepCm);
  pos("maxSlopeRiseM", t.maxSlopeRiseM);
  pos("groundTolM", t.groundTolM);
  pos("settleMaxS", t.settleMaxS);
  pos("defaultReachM", t.defaultReachM);
  if (!(Number.isFinite(t.collisionPadM) && t.collisionPadM >= 0)) out.push("collisionPadM: non-negative number");
  if (!Number.isInteger(t.maxStructures) || t.maxStructures < 1) out.push("maxStructures: integer >= 1");
  if (t.maxStructures > 4096) out.push("maxStructures: at most 4096 (STRUCTURES save section max)");
  if (!(t.searchM >= t.snapRadiusM)) out.push("searchM: must be >= snapRadiusM");
  if (!Number.isInteger(t.gridStepCm) || !Number.isInteger(t.edgeStepCm)) out.push("gridStepCm / edgeStepCm: integers");
  return out;
}

function parseBuildingTech(t: BuildingTechTable): BuildingTechTable {
  const issues = buildingTechIssues(t);
  if (issues.length > 0) throw new Error(`building tech failed validation:\n${issues.join("\n")}`);
  return Object.freeze({ ...t });
}

/** Building technical limits; validated and frozen. */
export const BUILDING_TECH: BuildingTechTable = parseBuildingTech(RAW_BUILDING_TECH);
