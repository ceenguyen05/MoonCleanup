import { describe, expect, it } from "vitest";
import { criticalStep } from "./vehicle-kit-presenter";

describe("criticalStep (kit steering smoothing)", () => {
  it("converges to the target without overshoot and is frame-rate independent", () => {
    const out = new Float64Array(1);
    let x = 0;
    let v = 0;
    let peak = 0;
    for (let i = 0; i < 60; i++) {
      x = criticalStep(x, v, 1, 16, 1 / 60, out);
      v = out[0]!;
      peak = Math.max(peak, x);
    }
    expect(x).toBeGreaterThan(0.99);
    expect(peak).toBeLessThanOrEqual(1 + 1e-9);
    // Same second at 30 fps lands at the same place (exact closed form).
    let y = 0;
    let w = 0;
    for (let i = 0; i < 30; i++) {
      y = criticalStep(y, w, 1, 16, 1 / 30, out);
      w = out[0]!;
    }
    expect(y).toBeCloseTo(x, 6);
  });

  it("smooths a 10 Hz stepped steer read-out into a continuous ramp", () => {
    const out = new Float64Array(1);
    let x = 0;
    let v = 0;
    let maxJump = 0;
    for (let i = 0; i < 120; i++) {
      const target = Math.floor(i / 6) % 4 < 2 ? 1 : -1; // read-out flips every 0.2 s at 60 fps
      const nx = criticalStep(x, v, target, 16, 1 / 60, out);
      v = out[0]!;
      maxJump = Math.max(maxJump, Math.abs(nx - x));
      x = nx;
    }
    expect(maxJump).toBeLessThan(0.2);
  });
});
