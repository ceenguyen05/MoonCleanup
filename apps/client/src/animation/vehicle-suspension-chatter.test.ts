import { describe, expect, it } from "vitest";
import { KIT_SUSPENSION, TRUNDLE_SUSPENSION, VehicleSuspension, roughNoise } from "./vehicle-suspension";

const R = 1e5;

/** Drives straight along +X on a flat patch at `speed` for `n` frames of `dt`; returns the peak |bumpHeave|. */
function run(s: VehicleSuspension, speed: number, n: number, dt: number, x0 = 0): { x: number; peak: number } {
  let x = x0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    x += speed * dt;
    const l = Math.hypot(x, R);
    s.step((x / l) * R, (R / l) * R, 0, 1, 0, 0, speed, dt);
    peak = Math.max(peak, Math.abs(s.bumpHeave));
  }
  return { x, peak };
}

describe("roughNoise", () => {
  it("is deterministic, bounded and continuous", () => {
    let prev = roughNoise(0, 3);
    for (let i = 1; i < 2000; i++) {
      const x = i * 0.01;
      const v = roughNoise(x, 3);
      expect(v).toBe(roughNoise(x, 3));
      expect(Math.abs(v)).toBeLessThanOrEqual(1);
      expect(Math.abs(v - prev)).toBeLessThan(0.1);
      prev = v;
    }
    expect(roughNoise(12.3, 1)).not.toBe(roughNoise(12.3, 2));
  });
});

describe("VehicleSuspension rough-ground chatter", () => {
  it("is still while parked and bounces while driving", () => {
    const s = new VehicleSuspension(KIT_SUSPENSION);
    expect(run(s, 0, 120, 1 / 60).peak).toBe(0);
    const moving = run(s, 8, 240, 1 / 60);
    expect(moving.peak).toBeGreaterThan(0.002);
    expect(moving.peak).toBeLessThanOrEqual((KIT_SUSPENSION.roughHeaveM ?? 0) + 1e-9);
  });

  it("depends on distance travelled, not frame rate", () => {
    const a = new VehicleSuspension(TRUNDLE_SUSPENSION);
    const b = new VehicleSuspension(TRUNDLE_SUSPENSION);
    run(a, 2, 60, 1 / 60); // 2 m at 60 fps
    run(b, 2, 30, 1 / 30); // 2 m at 30 fps
    expect(a.odometer).toBeCloseTo(b.odometer, 6);
    expect(a.bumpHeave).toBeCloseTo(b.bumpHeave, 6);
    expect(a.bumpPitch).toBeCloseTo(b.bumpPitch, 6);
  });

  it("scales with speed and differs per seed", () => {
    const slow = new VehicleSuspension(KIT_SUSPENSION);
    const fast = new VehicleSuspension(KIT_SUSPENSION);
    const ps = run(slow, 0.5, 2400, 1 / 60).peak;
    const pf = run(fast, 7, 240, 1 / 60).peak;
    expect(pf).toBeGreaterThan(ps);
    const other = new VehicleSuspension(KIT_SUSPENSION);
    other.seed = 42;
    run(other, 7, 240, 1 / 60);
    expect(other.bumpHeave).not.toBe(fast.bumpHeave);
  });

  it("is zero under reduced motion and cleared by reset", () => {
    const s = new VehicleSuspension(KIT_SUSPENSION);
    run(s, 8, 120, 1 / 60);
    s.reset();
    expect(s.bumpHeave).toBe(0);
    s.reduced = true;
    expect(run(s, 8, 120, 1 / 60).peak).toBe(0);
    expect(s.bumpPitch).toBe(0);
    expect(s.bumpRoll).toBe(0);
  });
});

describe("VehicleSuspension gaps and reset", () => {
  it("resets instead of integrating across a long frame gap", () => {
    const s = new VehicleSuspension(KIT_SUSPENSION);
    run(s, 6, 60, 1 / 60);
    s.kick(0.3, 0.3, 0.3);
    s.step(0, R, 0, 1, 0, 0, 6, 1 / 60);
    expect(s.heave !== 0 || s.pitch !== 0).toBe(true);
    s.step(50, R, 0, 1, 0, 0, 6, 2); // tab resume: 2 s gap
    expect([s.heave, s.pitch, s.roll, s.bumpHeave]).toEqual([0, 0, 0, 0]);
  });

  it("drops a pending sim ground read on reset", () => {
    const s = new VehicleSuspension(KIT_SUSPENSION);
    run(s, 2, 10, 1 / 60);
    s.setGround(0.5, 0, false);
    s.reset();
    run(s, 2, 3, 1 / 60, 10);
    expect(s.slopeF).toBe(0); // flat patch, the stale 0.5 read was not applied
  });
});
