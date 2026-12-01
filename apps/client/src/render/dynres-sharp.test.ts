import { describe, expect, it } from "vitest";
import {
  defaultDynresPreference,
  DYNRES_FRAMERATE_TUNING,
  DYNRES_SHARP_TUNING,
  DynamicResolution,
  dynresTuningFor,
  resolveDynresPreference,
} from "./dynres";

// Sharpness-first law (owner 2026-11-20): native unless the frame RATE is poor.
const GAME = { scaleMin: 0.75, scaleMax: 1, emergencyMin: 0.6 };
const VSYNC = 1000 / 60;

/** Feeds `seconds` of frames; `frame(scale, i)` returns the interval. Interval signal unless `gpuMs` is given. */
function run(
  c: DynamicResolution,
  seconds: number,
  frame: (scale: number, i: number) => number,
  gpuMs?: (scale: number) => number,
): void {
  let i = 0;
  for (let t = 0; t < seconds * 1000; i++) {
    const interval = frame(c.scale, i);
    t += interval;
    if (gpuMs === undefined) c.sample(interval, interval, VSYNC, "interval");
    else c.sample(interval, gpuMs(c.scale), 14, "gpu", VSYNC, interval);
  }
}

describe("DynamicResolution sharp law", () => {
  it("keeps native at about 55 fps under vsync (every 6th frame misses), where a p90 law would drop", () => {
    const c = new DynamicResolution(GAME, 1, DYNRES_SHARP_TUNING);
    run(c, 30, (_s, i) => (i % 6 === 5 ? 2 * VSYNC : VSYNC));
    expect(c.scale).toBe(1);
    expect(c.steps).toBe(0);
  });

  it("drops to the floor at 40 fps (vsync 16.7 / 33.3 mix) and never below it above the emergency rate", () => {
    const c = new DynamicResolution(GAME, 1, DYNRES_SHARP_TUNING);
    run(c, 30, (_s, i) => (i % 2 === 0 ? VSYNC : 2 * VSYNC));
    expect(c.scale).toBe(0.75);
    expect(c.floorHint).toBe(true);
  });

  it("enters the emergency range only under 28 fps, and climbs back gradually once the rate recovers", () => {
    const c = new DynamicResolution(GAME, 0.75, DYNRES_SHARP_TUNING);
    run(c, 30, () => 45);
    expect(c.scale).toBe(0.6);
    run(c, 6, () => VSYNC);
    expect(c.scale).toBeGreaterThan(0.6);
    run(c, 60, () => VSYNC);
    expect(c.scale).toBe(1);
  });

  it("takes back a climb that costs the frame rate, and backs off before retrying", () => {
    const c = new DynamicResolution(GAME, 0.75, DYNRES_SHARP_TUNING);
    // 0.75 runs at 55 fps, anything above at 40 fps.
    const frame = (scale: number, i: number) =>
      scale > 0.75 ? (i % 2 === 0 ? VSYNC : 2 * VSYNC) : i % 10 === 9 ? 2 * VSYNC : VSYNC;
    run(c, 60, frame);
    expect(c.scale).toBe(0.75);
    // A few probes, ever more rarely (4 s, 8 s, 16 s, 32 s holds), not one every 4 s.
    expect(c.steps).toBeLessThanOrEqual(8);
  });

  it("a 30 fps display cap is not load: stays native", () => {
    const c = new DynamicResolution(GAME, 1, DYNRES_SHARP_TUNING);
    run(c, 30, () => 2 * VSYNC);
    expect(c.scale).toBe(1);
  });

  it("GPU headroom lets it climb even when the frame rate sits just under the climb rate", () => {
    const c = new DynamicResolution(GAME, 0.75, DYNRES_SHARP_TUNING);
    run(
      c,
      40,
      () => 20,
      () => 8,
    );
    expect(c.scale).toBe(1);
  });
});

describe("Prefer: Sharpness / Frame rate", () => {
  // ~51 fps under 60 Hz vsync: 1 frame in 6 misses a vsync (mean 19.4 ms).
  const fps51 = (_s: number, i: number) => (i % 6 === 5 ? 2 * VSYNC : VSYNC);

  it("Frame rate mode steps down at ~51 fps; Sharpness mode holds native", () => {
    const sharp = new DynamicResolution(GAME, 1, dynresTuningFor("sharpness"));
    run(sharp, 20, fps51);
    expect(sharp.scale).toBe(1);

    const fast = new DynamicResolution(GAME, 1, dynresTuningFor("framerate"));
    run(fast, 20, fps51);
    expect(fast.scale).toBe(0.75);
  });

  it("Frame rate mode keeps the 0.75 floor above 28 fps and the 0.6 emergency below it", () => {
    const c = new DynamicResolution(GAME, 1, DYNRES_FRAMERATE_TUNING);
    run(c, 30, (_s, i) => (i % 2 === 0 ? VSYNC : 2 * VSYNC)); // 40 fps
    expect(c.scale).toBe(0.75);
    run(c, 30, () => 45); // 22 fps
    expect(c.scale).toBe(0.6);
  });

  it("Frame rate mode climbs back to native with headroom (vsync-locked 60 fps)", () => {
    const c = new DynamicResolution(GAME, 0.75, DYNRES_FRAMERATE_TUNING);
    run(c, 60, () => VSYNC);
    expect(c.scale).toBe(1);
  });

  it("setTuning swaps the law on a live controller at the current scale", () => {
    const c = new DynamicResolution(GAME, 1, DYNRES_SHARP_TUNING);
    run(c, 10, fps51);
    expect(c.scale).toBe(1);
    c.setTuning(dynresTuningFor("framerate"));
    expect(c.currentTuning).toBe(DYNRES_FRAMERATE_TUNING);
    run(c, 20, fps51);
    expect(c.scale).toBe(0.75);
    c.setTuning(DYNRES_SHARP_TUNING);
    expect(c.scale).toBe(0.75);
  });

  it("defaults by preset: Frame rate on Low / Medium, Sharpness on High / Ultra", () => {
    expect(defaultDynresPreference("low")).toBe("framerate");
    expect(defaultDynresPreference("medium")).toBe("framerate");
    expect(defaultDynresPreference("high")).toBe("sharpness");
    expect(defaultDynresPreference("ultra")).toBe("sharpness");
    expect(resolveDynresPreference("sharpness", "low")).toBe("sharpness");
    expect(resolveDynresPreference("framerate", "ultra")).toBe("framerate");
  });
});
