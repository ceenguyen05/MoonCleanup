import { describe, expect, it } from "vitest";
import {
  METEOR_ACTIVE_TIMEOUT_S,
  METEOR_RATES,
  MeteorSchedule,
  expectedStreaks,
  type MeteorPreset,
} from "./meteor-schedule";

function run(s: MeteorSchedule, seconds: number, dt = 1 / 60): { streaks: number; impacts: number } {
  let streaks = 0;
  let impacts = 0;
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    const o = s.step(dt);
    streaks += o.streaks;
    impacts += o.impacts;
  }
  return { streaks, impacts };
}

describe("MeteorSchedule", () => {
  it("spawns nothing while idle", () => {
    const s = new MeteorSchedule();
    expect(run(s, 5)).toEqual({ streaks: 0, impacts: 0 });
  });

  it("scales streak count with the preset (Low a handful, more on High/Ultra)", () => {
    const counts = (["low", "medium", "high", "ultra"] as MeteorPreset[]).map((p) => {
      const s = new MeteorSchedule();
      s.preset = p;
      s.onPhase("started");
      return run(s, 10).streaks;
    });
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[0]).toBeLessThanOrEqual(35);
    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeGreaterThan(counts[i - 1]!);
    expect(Math.abs(counts[1]! - expectedStreaks("medium", 10))).toBeLessThanOrEqual(1);
  });

  it("is fainter during the heads-up and has no impacts then", () => {
    const s = new MeteorSchedule();
    s.preset = "high";
    s.onPhase("incoming", 10);
    const r = run(s, 10);
    expect(r.impacts).toBe(0);
    expect(r.streaks).toBeGreaterThan(0);
    expect(r.streaks).toBeLessThan(METEOR_RATES.high.streaksPerS * 10 * 0.25);
  });

  it("reduced motion spawns fewer, shorter streaks", () => {
    const a = new MeteorSchedule();
    const b = new MeteorSchedule();
    b.reducedMotion = true;
    a.onPhase("started");
    b.onPhase("started");
    expect(run(b, 10).streaks).toBeLessThan(run(a, 10).streaks);
    expect(b.lifeScale).toBeLessThan(a.lifeScale);
  });

  it("stops on ended, times out a missed end and caps a long hitch", () => {
    const s = new MeteorSchedule();
    s.preset = "ultra";
    s.onPhase("started");
    expect(s.step(5).streaks).toBeLessThanOrEqual(4);
    s.onPhase("ended");
    expect(run(s, 2).streaks).toBe(0);
    s.onPhase("started");
    run(s, METEOR_ACTIVE_TIMEOUT_S + 1, 0.5);
    expect(s.phase).toBe("idle");
  });
});
