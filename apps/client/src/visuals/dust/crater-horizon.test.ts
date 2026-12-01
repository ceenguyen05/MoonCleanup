import { expect, it } from "vitest";
import { createCraterHorizon } from "./crater-horizon";

it("keeps the rock UV continuous across every rendered triangle, including the closing sector", () => {
  const wall = createCraterHorizon();
  try {
    const uv = wall.geometry.getAttribute("uv");
    const indices = wall.geometry.getIndex()!;
    let largestSpan = 0;
    for (let i = 0; i < indices.count / 2; i += 3) {
      const a = uv.getX(indices.getX(i));
      const b = uv.getX(indices.getX(i + 1));
      const c = uv.getX(indices.getX(i + 2));
      largestSpan = Math.max(largestSpan, Math.max(a, b, c) - Math.min(a, b, c));
    }
    expect(largestSpan).toBeGreaterThan(0);
    expect(largestSpan).toBeLessThan(1);
  } finally {
    wall.geometry.dispose();
    wall.material.map?.dispose();
    wall.material.dispose();
  }
});
