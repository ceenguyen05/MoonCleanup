// M4-25: view lean and impact shake ride on the presented axes only; aim stays on the live look; reduced motion is off.
import { describe, expect, it } from "vitest";
import { CameraRig } from "./camera-rig";
import { LandingDetector } from "./landing-detector";

const R = 1_737_400;
const DT = { dt: 1 / 60 };

function rigAt(): { rig: CameraRig; feet: Float64Array; look: { yawRad: number; pitchRad: number } } {
  const rig = new CameraRig();
  const feet = new Float64Array([0, R, 0]);
  const look = { yawRad: 0, pitchRad: -0.3 };
  rig.update(feet, look, DT);
  return { rig, feet, look };
}

function angle(a: Float64Array, b: Float64Array): number {
  const d = a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  return Math.acos(Math.min(1, Math.max(-1, d)));
}

describe("camera lean (M4-25)", () => {
  it("rolls into a turn, keeps the view axis on the live look and stays small", () => {
    const { rig, feet, look } = rigAt();
    let maxRoll = 0;
    for (let i = 0; i < 30; i++) {
      look.yawRad += 0.08; // ~4.8 rad/s mouse turn
      rig.update(feet, look, DT);
      rig.applyView(rig.forward);
      maxRoll = Math.max(maxRoll, Math.abs(rig.viewRoll()));
      // No input lag: the presented view axis is exactly the live look (no shake in flight).
      expect(angle(rig.viewForward, rig.forward)).toBeLessThan(1e-7);
    }
    expect(maxRoll).toBeGreaterThan(0.004);
    expect(maxRoll).toBeLessThanOrEqual(rig.settings.leanMaxRad + 1e-9);
    // The up vector rolled away from the radial up by the lean.
    expect(angle(rig.viewUp, rig.up)).toBeGreaterThan(0.003);
    // Turn stops: the lean eases back to level.
    for (let i = 0; i < 120; i++) rig.update(feet, look, DT);
    expect(Math.abs(rig.viewRoll())).toBeLessThan(1e-4);
  });

  it("is off under reduced motion and while driving", () => {
    const { rig, feet, look } = rigAt();
    rig.settings.reducedMotion = true;
    for (let i = 0; i < 20; i++) {
      look.yawRad += 0.1;
      rig.update(feet, look, DT);
    }
    expect(rig.viewRoll()).toBe(0);
    rig.settings.reducedMotion = false;
    rig.driving = true;
    for (let i = 0; i < 20; i++) {
      look.yawRad += 0.1;
      rig.update(feet, look, DT);
    }
    expect(Math.abs(rig.viewRoll())).toBeLessThan(1e-6);
  });
});

describe("camera impact shake (M4-25)", () => {
  it("decays within about half a second and stays small", () => {
    const { rig, feet, look } = rigAt();
    rig.shake(1);
    let maxRoll = 0;
    let maxPitch = 0;
    for (let i = 0; i < 40; i++) {
      rig.update(feet, look, DT);
      rig.applyView(rig.forward);
      maxRoll = Math.max(maxRoll, Math.abs(rig.viewRoll()));
      maxPitch = Math.max(maxPitch, angle(rig.viewForward, rig.forward));
    }
    expect(maxRoll).toBeGreaterThan(0.003);
    expect(maxRoll).toBeLessThanOrEqual(rig.settings.shakeRollRad);
    // Aim error under shake stays under a quarter degree.
    expect(maxPitch).toBeLessThan(0.0045);
    expect(rig.viewRoll()).toBe(0);
    expect(rig.viewShakePitch()).toBe(0);
  });

  it("is ignored under reduced motion or a zero scale", () => {
    const { rig, feet, look } = rigAt();
    rig.settings.reducedMotion = true;
    rig.shake(1);
    rig.update(feet, look, DT);
    expect(rig.viewRoll()).toBe(0);
    rig.settings.reducedMotion = false;
    rig.settings.shakeScale = 0;
    rig.shake(1);
    rig.update(feet, look, DT);
    expect(rig.viewRoll()).toBe(0);
  });

  it("shakes on a hard on-foot landing but not a soft one", () => {
    const run = (fallMps: number): number => {
      const { rig, feet, look } = rigAt();
      rig.airborne = true;
      for (let i = 0; i < 20; i++) {
        feet[1] = feet[1]! - fallMps * DT.dt;
        rig.update(feet, look, DT);
      }
      rig.airborne = false;
      let m = 0;
      for (let i = 0; i < 20; i++) {
        rig.update(feet, look, DT);
        m = Math.max(m, Math.abs(rig.viewRoll()));
      }
      return m;
    };
    expect(run(1.2)).toBe(0);
    expect(run(4)).toBeGreaterThan(0.002);
  });
});

describe("LandingDetector", () => {
  it("reports a touchdown after free fall with the impact speed", () => {
    const d = new LandingDetector();
    const p = new Float64Array([0, R, 0]);
    let vr = 1.5;
    let landed = false;
    for (let i = 0; i < 400 && !landed; i++) {
      vr -= 1.62 * DT.dt;
      p[1] = p[1]! + vr * DT.dt;
      if (p[1]! <= R) {
        p[1] = R;
        vr = 0;
      }
      landed = d.step(p, DT);
    }
    expect(landed).toBe(true);
    expect(d.impactMps[0]).toBeGreaterThan(1.2);
    expect(d.impactMps[0]).toBeLessThan(1.7);
  });

  it("ignores driving over a crest and down a slope (no free fall)", () => {
    const d = new LandingDetector();
    const p = new Float64Array([0, R, 0]);
    let fired = false;
    for (let i = 0; i < 300; i++) {
      // Ground-following: radial speed changes at a crest, never a sustained -g.
      const vr = i < 100 ? 1 : i < 200 ? -1 : 0;
      p[1] = p[1]! + vr * DT.dt;
      fired = d.step(p, DT) || fired;
    }
    expect(fired).toBe(false);
  });
});
