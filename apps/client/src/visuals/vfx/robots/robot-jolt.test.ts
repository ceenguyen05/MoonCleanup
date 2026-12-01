import { describe, expect, it } from "vitest";
import { stepJolt } from "./robot-views";

describe("stepJolt", () => {
  it("swings once past rest and settles within a second", () => {
    const j = { joltY: 0, joltYV: -0.5, joltP: 0, joltPV: 1.4 };
    let min = 0;
    let crossed = false;
    for (let i = 0; i < 60; i++) {
      stepJolt(j, 1 / 60);
      min = Math.min(min, j.joltY);
      if (j.joltY > 0) crossed = true;
    }
    expect(min).toBeLessThan(-0.01);
    expect(crossed).toBe(true);
    expect(Math.abs(j.joltY)).toBeLessThan(0.003);
    expect(Math.abs(j.joltP)).toBeLessThan(0.01);
  });
});
