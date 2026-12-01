import { describe, expect, it } from "vitest";
import { peckCurve } from "./robot-views";

describe("robot working loop (peck curve)", () => {
  it("lifts first, strikes to full, holds, and recovers to rest", () => {
    expect(peckCurve(0)).toBeCloseTo(0, 6);
    expect(peckCurve(0.19)).toBeLessThan(0); // anticipation lift
    expect(peckCurve(0.4)).toBe(1); // scrub hold
    expect(peckCurve(0.999)).toBeCloseTo(0, 3);
  });

  it("is continuous over the cycle (no pops at the phase seams)", () => {
    let prev = peckCurve(0);
    for (let i = 1; i <= 1000; i++) {
      const v = peckCurve((i % 1000) / 1000);
      expect(Math.abs(v - prev)).toBeLessThan(0.05);
      prev = v;
    }
  });
});
