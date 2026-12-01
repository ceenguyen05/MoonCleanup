// Spot Check (M2-W9, GDD section 16 item 3): the nearest non-Polished plot (Grimy or Opened; Empty pads count as
// Polished) within range of a point, for DOT's ground arrow and world marker. Range: economy.json v1.3
// `spotCheck.baseRangeM` (300 m), raised by the Finisher Certification (`spotCheckRangeM` stat, meta.json) through the
// host. A read-only query (no state, no event, not hashed): the Solo worker and the server answer it from the ledger,
// and an online client can answer it from its own plot-state mirror with the same function.
//
// Search: breadth-first over plot neighbours from the plot under the point, never expanding past the range, keeping the
// plot with the largest centre dot product (ties: lower PlotId). About 1,000 plots at 300 m on the Standard grid.
import { PlotState, type PlotGrid, type PlotId } from "@moon-cleanup/shared";
import { atan2Det } from "../math/trig";

/** Spot Check answer. Mutable, reused by the caller. */
export class SpotCheckReadout {
  /** True when a non-Polished plot lies within range. */
  found = false;
  plotId = -1;
  /** State of the found plot (Grimy / Opened). */
  state: number = PlotState.Grimy;
  /** Great-circle distance from the query point to the plot centre on the reference sphere, metres. */
  distanceM = 0;
  /** Unit direction of the plot centre (the client derives the compass bearing with its own heading frame). */
  x = 0;
  y = 1;
  z = 0;
  /** Range the query used, metres. */
  rangeM = 0;
  /** Plots visited (cost probe). */
  visited = 0;
}

/** Reusable BFS buffers of a grid (allocated once, on first use). */
export class SpotCheckScratch {
  stamp = new Uint32Array(0);
  queue = new Int32Array(0);
  gen = 0;
  /** Point query direction (own map, double fields; never a frozen vec). */
  readonly dir = { x: 0, y: 1, z: 0 };
  hint = 0;

  /** Sizes the buffers for `count` plots and starts a new generation; returns it. */
  prepare(count: number): number {
    if (this.stamp.length !== count) {
      this.stamp = new Uint32Array(count);
      this.queue = new Int32Array(count);
      this.gen = 0;
    }
    this.gen = (this.gen + 1) >>> 0;
    if (this.gen === 0) {
      this.stamp.fill(0);
      this.gen = 1;
    }
    return this.gen;
  }
}

/**
 * Nearest Grimy / Opened plot within `rangeM` of the unit direction (`ux`, `uy`, `uz`). `state[p]` is the ledger's
 * PlotState code per plot. Writes `out` and returns `out.found`. Deterministic; allocation-free after the first call.
 */
export function spotCheckNearest(
  grid: PlotGrid,
  state: ArrayLike<number>,
  ux: number,
  uy: number,
  uz: number,
  rangeM: number,
  scratch: SpotCheckScratch,
  out: SpotCheckReadout,
): boolean {
  out.found = false;
  out.plotId = -1;
  out.distanceM = 0;
  out.rangeM = rangeM;
  out.visited = 0;
  const radius = grid.params.radiusM;
  if (!(rangeM > 0) || !(radius > 0)) return false;
  const d = scratch.dir;
  d.x = ux;
  d.y = uy;
  d.z = uz;
  const start = grid.plotAt(d, scratch.hint as PlotId);
  scratch.hint = start;
  // Range as an angle: plots whose centre is farther are neither answers nor expanded. A neighbour just outside can still
  // lead back inside only through plots inside, so the cut is exact up to one plot spacing (half a plot of slack below).
  // Chord test in plain arithmetic (no engine trig): dot >= 1 - (range / R)^2 / 2 means chord <= range (arc within
  // 0.1 % at 300 m on the Standard grid).
  const rr = rangeM / radius;
  const minDot = rr >= 2 ? -1 : 1 - (rr * rr) / 2;
  const gen = scratch.prepare(grid.count);
  const stamp = scratch.stamp;
  const queue = scratch.queue;
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  stamp[start] = gen;
  let best = -1;
  let bestDot = -2;
  while (head < tail) {
    const p = queue[head++]!;
    out.visited++;
    const c = grid.centerDirection(p as PlotId);
    const dot = ux * c.x + uy * c.y + uz * c.z;
    if (dot < minDot && p !== start) continue;
    const s = state[p] ?? PlotState.Polished;
    if ((s === PlotState.Grimy || s === PlotState.Opened) && dot >= minDot) {
      if (dot > bestDot || (dot === bestDot && p < best)) {
        bestDot = dot;
        best = p;
      }
    }
    const nb = grid.neighbors(p as PlotId);
    for (let j = 0; j < nb.length; j++) {
      const id = nb[j]!;
      if (stamp[id] === gen) continue;
      stamp[id] = gen;
      queue[tail++] = id;
    }
  }
  if (best < 0) return false;
  const c = grid.centerDirection(best as PlotId);
  out.found = true;
  out.plotId = best;
  out.state = state[best] ?? PlotState.Grimy;
  out.x = c.x;
  out.y = c.y;
  out.z = c.z;
  // Arc length from the chord: half-angle = atan2(chord / 2, sqrt(1 - (chord / 2)^2)) on the unit sphere.
  const halfChord = Math.sqrt(Math.max(0, 2 - 2 * bestDot)) / 2;
  out.distanceM = 2 * atan2Det(halfChord, Math.sqrt(Math.max(0, 1 - halfChord * halfChord))) * radius;
  return true;
}
