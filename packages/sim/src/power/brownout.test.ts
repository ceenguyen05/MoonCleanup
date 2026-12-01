import { PRODUCTION_TECH, productionTechIssues } from "@moon-cleanup/game-data";
import { describe, expect, it } from "vitest";
import { brownoutEdge, PowerGrids } from "./power-grid";

const ENTER = PRODUCTION_TECH.tech.brownoutEnterFrac;
const CLEAR = PRODUCTION_TECH.tech.brownoutClearFrac;

/** Runs a satisfaction trace through the latch and returns the emitted edges as [index, active]. */
function trace(sats: readonly number[], demandKw = 10): [number, boolean][] {
  let latched = false;
  const out: [number, boolean][] = [];
  sats.forEach((s, i) => {
    const e = brownoutEdge(latched, demandKw, s, ENTER, CLEAR);
    if (e !== 0) {
      latched = e > 0;
      out.push([i, latched]);
    }
  });
  return out;
}

describe("power.brownout latch", () => {
  it("reads valid, hysteretic thresholds from game-data", () => {
    expect(productionTechIssues()).toEqual([]);
    expect(ENTER).toBeGreaterThan(0);
    expect(CLEAR).toBeGreaterThanOrEqual(ENTER);
    expect(CLEAR).toBeLessThanOrEqual(1);
  });

  it("enters below the enter fraction and clears only at the clear fraction", () => {
    const mid = (ENTER + CLEAR) / 2;
    expect(trace([1, ENTER - 0.01, mid, mid, CLEAR, 1])).toEqual([
      [1, true],
      [4, false],
    ]);
  });

  it("does not flicker while hovering between the thresholds", () => {
    const mid = (ENTER + CLEAR) / 2;
    const sats = [ENTER - 0.01];
    for (let i = 0; i < 50; i++) sats.push(i % 2 === 0 ? mid : ENTER - 0.001);
    expect(trace(sats)).toEqual([[0, true]]);
  });

  it("never browns out a grid without demand, and clears when demand stops", () => {
    expect(trace([0, 0, 0], 0)).toEqual([]);
    expect(brownoutEdge(true, 0, 0, ENTER, CLEAR)).toBe(-1);
  });

  it("is deterministic: the same trace yields the same edges", () => {
    const sats = Array.from({ length: 200 }, (_, i) => 0.5 + 0.5 * Math.abs(Math.sin(i * 0.37)));
    expect(trace(sats)).toEqual(trace(sats));
  });

  it("resets the per-grid latch on rebuild", () => {
    const g = new PowerGrids(4);
    g.brownout[0] = 1;
    const active = new Uint8Array([1, 0, 0, 0]);
    const z = new Float64Array(4);
    g.rebuild(1, active, z, z, z, new Float64Array([10, 0, 0, 0]));
    expect(g.brownout[0]).toBe(0);
  });
});
