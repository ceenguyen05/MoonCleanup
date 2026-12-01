import { describe, expect, it } from "vitest";
import { BASE_HALL, baseHallColliders, baseHallWalls, insideBaseHall } from "./base-hall";

describe("CleanUp Crew HQ layout", () => {
  it("has four solid sides and four doorways of the stated width in line with the Gates", () => {
    expect(baseHallWalls()).toHaveLength(12);
    const gapAt = (e: number, n: number): number =>
      Math.min(...baseHallColliders().map((c) => Math.hypot(c.eastM - e, c.northM - n))) - BASE_HALL.wallThicknessM / 2;
    for (const [e, n] of [
      [0, 1],
      [1, 0],
      [0, -1],
      [-1, 0],
    ] as const) {
      expect(gapAt(e * BASE_HALL.apothemM, n * BASE_HALL.apothemM)).toBeGreaterThan(BASE_HALL.doorWidthM / 2 - 1e-6);
    }
  });

  it("leaves no gap an avatar (radius 0.4 m) could slip through outside the doorways", () => {
    const pts = baseHallColliders();
    const r = BASE_HALL.wallThicknessM / 2;
    for (const w of baseHallWalls()) {
      for (let t = 0; t <= 1; t += 0.02) {
        const e = w.e0 + (w.e1 - w.e0) * t;
        const n = w.n0 + (w.n1 - w.n0) * t;
        const near = Math.min(...pts.map((p) => Math.hypot(p.eastM - e, p.northM - n)));
        expect(near).toBeLessThan(r + 0.4);
      }
    }
  });

  it("keeps every counter inside, clear of the walls and of the other counters", () => {
    const wall = baseHallColliders();
    for (const c of BASE_HALL.counters) {
      expect(insideBaseHall(c.eastM, c.northM)).toBe(true);
      expect(Math.min(...wall.map((p) => Math.hypot(p.eastM - c.eastM, p.northM - c.northM)))).toBeGreaterThan(1.5);
      for (const o of BASE_HALL.counters) {
        if (o !== c) expect(Math.hypot(o.eastM - c.eastM, o.northM - c.northM)).toBeGreaterThan(c.reachM + o.reachM);
      }
      // Never overlaps the Assay Counter's pour reach (2.5 m) in the centre.
      expect(Math.hypot(c.eastM, c.northM)).toBeGreaterThan(c.reachM + 2.5);
    }
    expect(new Set(BASE_HALL.counters.map((c) => c.kind)).size).toBe(4);
  });

  it("knows inside from outside", () => {
    expect(insideBaseHall(0, 0)).toBe(true);
    expect(insideBaseHall(0, 15)).toBe(false);
    expect(insideBaseHall(9, 9)).toBe(false);
  });
});
