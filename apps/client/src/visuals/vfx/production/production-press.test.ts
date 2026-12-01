import { describe, expect, it } from "vitest";
import { impactShake, pressCurve } from "./production-views";

describe("pressCurve", () => {
  it("cocks up, slams down with a rebound, dwells and rises", () => {
    expect(pressCurve(0, 0.14, 0.3, 0.52, 0.72)).toBe(0);
    expect(pressCurve(0.14, 0.14, 0.3, 0.52, 0.72)).toBeLessThan(0); // anticipation lift
    expect(pressCurve(0.3, 0.14, 0.3, 0.52, 0.72)).toBeCloseTo(1, 6); // impact
    expect(pressCurve(0.34, 0.14, 0.3, 0.52, 0.72)).toBeLessThan(1); // rebound
    expect(pressCurve(0.5, 0.14, 0.3, 0.52, 0.72)).toBe(1); // dwell
    expect(pressCurve(0.72, 0.14, 0.3, 0.52, 0.72)).toBeCloseTo(0, 6);
    expect(pressCurve(0.9, 0.14, 0.3, 0.52, 0.72)).toBe(0);
  });

  it("accelerates into the slam (ease-in)", () => {
    const a = pressCurve(0.18, 0.14, 0.3, 0.52, 0.72) - pressCurve(0.16, 0.14, 0.3, 0.52, 0.72);
    const b = pressCurve(0.3, 0.14, 0.3, 0.52, 0.72) - pressCurve(0.28, 0.14, 0.3, 0.52, 0.72);
    expect(b).toBeGreaterThan(a * 2);
  });
});

describe("impactShake", () => {
  it("rings only briefly after the hit", () => {
    expect(impactShake(0.2, 0.3, 3)).toBe(0);
    expect(impactShake(0.3, 0.3, 3)).toBe(1);
    expect(impactShake(0.6, 0.3, 3)).toBe(0);
  });
});
