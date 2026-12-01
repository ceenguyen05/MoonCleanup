// Worksite relief (2026-11-20): the real sim ground of the flat worksite. Pad flat, Old Basin rim climbable, small craters
// present out front, results independent of the plot cache, avatars ride the relief.
import { describe, expect, it } from "vitest";
import { loadGameData } from "@moon-cleanup/game-data";
import {
  AvatarState,
  MOVE_GROUNDED,
  MoveIntent,
  RELIEF_STRIDE,
  WorksiteGround,
  createSimConfig,
  createWorksiteGround,
  spawnAvatar,
  stepAvatar,
} from "../../src/index";
import { flatWorld } from "../support/world";

const cfg = createSimConfig(loadGameData());
const R = cfg.moonRadiusM;
const grid = flatWorld().grid;
const ground = createWorksiteGround(grid, R) as WorksiteGround;
const relief = ground.relief;
const plan = relief.plan;
const pad = plan.outposts[0]!;

/** Unit direction `eastM` / `southM` from crater record k's centre in its own frame. */
function around(rec: Float64Array, o: number, eastM: number, southM: number): [number, number, number] {
  const a = eastM / R;
  const b = southM / R;
  const x = rec[o]! + rec[o + 3]! * a - rec[o + 6]! * b;
  const y = rec[o + 1]! + rec[o + 4]! * a - rec[o + 7]! * b;
  const z = rec[o + 2]! + rec[o + 5]! * a - rec[o + 8]! * b;
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

const basinIndex = plan.staticCraters.findIndex((c) => c.radiusM === 30);
const basin = basinIndex * RELIEF_STRIDE;

describe("worksite relief", () => {
  it("is in the sim ground and flat on the outpost pad", () => {
    expect(ground.heightAtXYZ(pad.x, pad.y, pad.z)).toBe(0);
    let worst = 0;
    for (let k = 0; k < 64; k++) {
      for (let r = 0; r <= 60; r += 4) {
        const a = (k / 64) * Math.PI * 2;
        const x = pad.x + (Math.cos(a) * r) / R;
        const y = pad.y + (Math.sin(a) * r) / R;
        const l = Math.hypot(x, y, pad.z);
        worst = Math.max(worst, ground.heightAtXYZ(x / l, y / l, pad.z / l));
      }
    }
    expect(worst).toBe(0);
  });

  it("raises the Old Basin rim (2.4 m crest, flat floor) and keeps it walkable", () => {
    expect(basinIndex).toBeGreaterThanOrEqual(0);
    const L = relief.landmarks;
    expect(relief.heightAt(...around(L, basin, 0, 0))).toBe(0);
    let crestMin = Infinity;
    let crestMax = 0;
    let steepest = 0;
    for (let k = 0; k < 72; k++) {
      const a = (k / 72) * Math.PI * 2;
      let best = 0;
      let prev = 0;
      for (let d = 0; d <= 60; d += 0.25) {
        const h = relief.heightAt(...around(L, basin, Math.cos(a) * d, Math.sin(a) * d));
        best = Math.max(best, h);
        if (d > 0) steepest = Math.max(steepest, Math.abs(h - prev) / 0.25);
        prev = h;
      }
      crestMin = Math.min(crestMin, best);
      crestMax = Math.max(crestMax, best);
    }
    expect(crestMin).toBeGreaterThan(2.4 * 0.6);
    expect(crestMax).toBeLessThan(2.4 * 1.35);
    // Steep-looking at low sun, still well under a wall (tan 0.6 ~ 31 deg).
    expect(steepest).toBeLessThan(0.6);
  });

  it("has small rimmed craters out on the frontier", () => {
    const out = new Float64Array(12 * RELIEF_STRIDE);
    let craters = 0;
    let raised = 0;
    for (let p = 0; p < grid.count && craters < 20; p += 37) {
      const c = grid.centerDirection(p as never);
      const dist = Math.acos(Math.min(1, c.x * pad.x + c.y * pad.y + c.z * pad.z)) * R;
      if (dist < 100 || dist > 400) continue;
      const n = relief.smallCratersNear(p, out, 12);
      for (let i = 0; i < n; i++) {
        craters++;
        const o = i * RELIEF_STRIDE;
        const radius = out[o + 9]!;
        if (relief.heightAt(...around(out, o, radius, 0)) > 0.05) raised++;
      }
    }
    expect(craters).toBeGreaterThan(3);
    expect(raised).toBeGreaterThan(craters / 2);
  });

  it("answers the same whatever the plot cache holds", () => {
    const fresh = createWorksiteGround(grid, R) as WorksiteGround;
    // Churn the cache of `fresh` first.
    for (let p = 0; p < 20_000; p += 13) {
      const c = grid.centerDirection(p as never);
      fresh.heightAtXYZ(c.x, c.y, c.z);
    }
    const L = relief.landmarks;
    for (let i = 0; i < 4000; i++) {
      const a = i * 0.731;
      const d = (i % 400) * 0.2;
      const [x, y, z] = around(L, basin, Math.cos(a) * d + (i % 7) * 30, Math.sin(a) * d - (i % 5) * 40);
      expect(fresh.heightAtXYZ(x, y, z)).toBe(ground.heightAtXYZ(x, y, z));
    }
  });

  it("walks the avatar up and over the rim (feet ride the relief)", () => {
    const L = relief.landmarks;
    const a = new AvatarState();
    const [sx, sy, sz] = around(L, basin, 0, 31);
    spawnAvatar(a, cfg, ground, sx, sy, sz);
    const mi = new MoveIntent();
    let grounded = 0;
    let highest = 0;
    for (let t = 0; t < 400; t++) {
      mi.moveY = 1;
      mi.yaw = (t * 41) & 0xffff;
      stepAvatar(a, mi, cfg, ground);
      const l = Math.hypot(a.px, a.py, a.pz);
      const h = ground.heightAtXYZ(a.px / l, a.py / l, a.pz / l);
      highest = Math.max(highest, h);
      if (a.moveState === MOVE_GROUNDED) {
        grounded++;
        expect(Math.abs(l - R - h)).toBeLessThan(0.02);
      }
      expect(l - R).toBeGreaterThan(h - 0.02);
    }
    expect(grounded).toBeGreaterThan(100);
    expect(highest).toBeGreaterThan(1);
  });
});
