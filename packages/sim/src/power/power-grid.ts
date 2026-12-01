// Wireless power grids (M2-W7-T01). Power nodes (Sun Sprig, Sun Fan, Heliostat, Night Cell, Power Pole) link when one
// lies inside the other's radius (distance <= max(rA, rB)); linked nodes form a grid (union-find, compacted to grid ids
// in lowest-node-index order, so every host numbers grids identically). A machine draws from the grid of the
// lowest-index node whose radius covers it. Rebuilt only when the node set changes (O(n^2), n <= maxPowerNodes).
//
// Per tick and grid: production = sum of source output (solar factor x peak); demand = sum of the kW of machines that
// want to run. Surplus charges storage (Night Cells and the built-in storage of Sun Fan / Heliostat) in node order at
// the battery round-trip efficiency; a deficit draws storage in node order. Satisfaction = supplied / demand; below
// production.json `minPowerFrac` machines stop and nothing is drawn from storage (the production charges it instead).
// Deterministic: fixed iteration order, plain IEEE arithmetic, solar factor from integer ticks and table trig.

import type { SimConfig } from "../config/sim-config";
import { sinTurn, TURN_UNITS } from "../math/trig";

/** Solar factors of the current tick. */
export class SolarFactors {
  /** Fixed panels: max(0, sin e). */
  fixed = 0;
  /** Trackers: min(1, sin e / sin eFull) while the sun is up. */
  tracker = 0;
  /** Sun elevation, degrees (negative at night). */
  elevationDeg = 0;
}

/**
 * Gameplay sun elevation from integer ticks (the game-data Boreal path: half sine over the lit part up to
 * `maxElevationDeg`, below the horizon at night), table trig only.
 */
export function solarFactorsAt(
  cfg: SimConfig,
  tick: number,
  maxElevationDeg: number,
  sinTrackerFull: number,
  out: SolarFactors,
): SolarFactors {
  const d = (cfg.startPhaseTicks + tick) % cfg.dayTicks;
  if (d >= cfg.daylightTicks || cfg.daylightTicks <= 0) {
    out.fixed = 0;
    out.tracker = 0;
    out.elevationDeg = -1;
    return out;
  }
  const e = maxElevationDeg * sinTurn(((d / cfg.daylightTicks) * TURN_UNITS) / 2);
  const s = sinTurn((e / 360) * TURN_UNITS);
  out.elevationDeg = e;
  out.fixed = s > 0 ? s : 0;
  out.tracker = s > 0 ? Math.min(1, s / sinTrackerFull) : 0;
  return out;
}

/**
 * Brownout hysteresis edge: 1 = enters brownout (demand > 0 and satisfaction below `enterFrac`), -1 = leaves it
 * (no demand, or satisfaction at or above `clearFrac`), 0 = no change. Pure, so every host latches identically.
 */
export function brownoutEdge(
  latched: boolean,
  demandKw: number,
  sat01: number,
  enterFrac: number,
  clearFrac: number,
): -1 | 0 | 1 {
  if (!latched) return demandKw > 0 && sat01 < enterFrac ? 1 : 0;
  return demandKw <= 0 || sat01 >= clearFrac ? -1 : 0;
}

export class PowerGrids {
  /** Grid id of each node (-1 inactive). */
  readonly nodeGrid: Int16Array;
  private readonly parent: Int16Array;
  private readonly rootGrid: Int16Array;
  gridCount = 0;
  readonly prodKw: Float64Array;
  readonly demandKw: Float64Array;
  /** Fraction of demand supplied (0 when below minPowerFrac: machines stop). */
  readonly sat: Float64Array;
  readonly storedKwh: Float64Array;
  readonly capKwh: Float64Array;
  /** Net storage flow, kW (+ charging, - discharging). */
  readonly storageKw: Float64Array;
  /** Event throttle per grid. */
  readonly evTick: Float64Array;
  readonly evProd: Float64Array;
  readonly evDemand: Float64Array;
  readonly evSat: Float64Array;
  /** `power.brownout` latch per grid (1 = in brownout); reset on rebuild (grid ids renumber). */
  readonly brownout: Uint8Array;

  constructor(maxNodes: number) {
    this.brownout = new Uint8Array(maxNodes);
    this.nodeGrid = new Int16Array(maxNodes).fill(-1);
    this.parent = new Int16Array(maxNodes);
    this.rootGrid = new Int16Array(maxNodes);
    this.prodKw = new Float64Array(maxNodes);
    this.demandKw = new Float64Array(maxNodes);
    this.sat = new Float64Array(maxNodes);
    this.storedKwh = new Float64Array(maxNodes);
    this.capKwh = new Float64Array(maxNodes);
    this.storageKw = new Float64Array(maxNodes);
    this.evTick = new Float64Array(maxNodes);
    this.evProd = new Float64Array(maxNodes);
    this.evDemand = new Float64Array(maxNodes);
    this.evSat = new Float64Array(maxNodes);
  }

  private find(i: number): number {
    const p = this.parent;
    while (p[i] !== i) {
      p[i] = p[p[i]!]!;
      i = p[i]!;
    }
    return i;
  }

  /** Rebuilds the grids of nodes 0 .. n-1 (`active[i]` 1 = present; world positions; radii in metres). */
  rebuild(
    n: number,
    active: Uint8Array,
    x: Float64Array,
    y: Float64Array,
    z: Float64Array,
    radius: Float64Array,
  ): void {
    const p = this.parent;
    for (let i = 0; i < n; i++) p[i] = i;
    for (let i = 0; i < n; i++) {
      if (active[i] !== 1) continue;
      for (let j = i + 1; j < n; j++) {
        if (active[j] !== 1) continue;
        const r = radius[i]! > radius[j]! ? radius[i]! : radius[j]!;
        const dx = x[i]! - x[j]!;
        const dy = y[i]! - y[j]!;
        const dz = z[i]! - z[j]!;
        if (dx * dx + dy * dy + dz * dz > r * r) continue;
        const a = this.find(i);
        const b = this.find(j);
        if (a !== b) {
          if (a < b) p[b] = a;
          else p[a] = b;
        }
      }
    }
    this.rootGrid.fill(-1);
    let g = 0;
    for (let i = 0; i < n; i++) {
      if (active[i] !== 1) {
        this.nodeGrid[i] = -1;
        continue;
      }
      const r = this.find(i);
      if (this.rootGrid[r]! < 0) this.rootGrid[r] = g++;
      this.nodeGrid[i] = this.rootGrid[r]!;
    }
    for (let i = n; i < this.nodeGrid.length; i++) this.nodeGrid[i] = -1;
    this.gridCount = g;
    for (let k = 0; k < g; k++) {
      this.evTick[k] = -1e9;
      this.evProd[k] = -1;
      this.evDemand[k] = -1;
      this.evSat[k] = -1;
    }
    this.brownout.fill(0);
  }

  /** Grid covering world point (px, py, pz): the lowest-index active node whose radius reaches it, else -1. */
  gridAt(
    px: number,
    py: number,
    pz: number,
    n: number,
    active: Uint8Array,
    x: Float64Array,
    y: Float64Array,
    z: Float64Array,
    radius: Float64Array,
  ): number {
    for (let i = 0; i < n; i++) {
      if (active[i] !== 1) continue;
      const dx = px - x[i]!;
      const dy = py - y[i]!;
      const dz = pz - z[i]!;
      const r = radius[i]!;
      if (dx * dx + dy * dy + dz * dz <= r * r) return this.nodeGrid[i]!;
    }
    return -1;
  }

  /**
   * Balances grid g for one tick of `dtH` hours: sets `sat` and `storageKw`, and returns the energy change to apply to
   * storage, kWh (+ charge after efficiency, - draw). The caller spreads it over the grid's storage nodes in order.
   */
  balance(g: number, dtH: number, minFrac: number, roundTrip: number): number {
    const prod = this.prodKw[g]!;
    const demand = this.demandKw[g]!;
    const stored = this.storedKwh[g]!;
    const cap = this.capKwh[g]!;
    if (demand <= 0 || prod >= demand) {
      this.sat[g] = 1;
      const room = cap - stored;
      const charge = Math.min(room > 0 ? room : 0, (prod - demand) * dtH * roundTrip);
      this.storageKw[g] = dtH > 0 ? charge / roundTrip / dtH : 0;
      return charge;
    }
    const need = (demand - prod) * dtH;
    const draw = need < stored ? need : stored;
    const s = (prod + (dtH > 0 ? draw / dtH : 0)) / demand;
    if (s < minFrac) {
      // Machines stop: production charges storage instead.
      this.sat[g] = 0;
      const room = cap - stored;
      const charge = Math.min(room > 0 ? room : 0, prod * dtH * roundTrip);
      this.storageKw[g] = dtH > 0 ? charge / roundTrip / dtH : 0;
      return charge;
    }
    this.sat[g] = s > 1 ? 1 : s;
    this.storageKw[g] = dtH > 0 ? -draw / dtH : 0;
    return -draw;
  }
}
