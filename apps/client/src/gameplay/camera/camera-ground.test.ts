import { describe, expect, it } from "vitest";
import { CameraRig } from "./camera-rig";

const R = 1_737_400;

function setup(h: (x: number, y: number, z: number) => number): {
  rig: CameraRig;
  feet: Float64Array;
  look: { yawRad: number; pitchRad: number };
} {
  const rig = new CameraRig();
  rig.setGround({ heightAtXYZ: h }, R);
  rig.mode = "third";
  const feet = new Float64Array([0.3 * R, 0.2 * R, Math.sqrt(1 - 0.13) * R]);
  const l = Math.hypot(feet[0]!, feet[1]!, feet[2]!);
  for (let i = 0; i < 3; i++) feet[i] = (feet[i]! / l) * R;
  return { rig, feet, look: { yawRad: 0, pitchRad: 0 } };
}

function eyeAbove(rig: CameraRig, h: number): number {
  return Math.hypot(rig.eye[0]!, rig.eye[1]!, rig.eye[2]!) - (R + h);
}

describe("third-person camera terrain check", () => {
  it("lifts the chase camera off flat ground when looking steeply up", () => {
    const { rig, feet, look } = setup(() => 0);
    look.pitchRad = 1.2;
    const clock = { dt: 1 / 60 };
    for (let i = 0; i < 30; i++) rig.update(feet, look, clock);
    expect(eyeAbove(rig, 0)).toBeGreaterThanOrEqual(rig.settings.groundClearanceM - 1e-6);
  });

  it("does not lift when the camera is already clear, and eases the lift out when the ground falls away", () => {
    let h = 0;
    const { rig, feet, look } = setup(() => h);
    const clock = { dt: 1 / 60 };
    for (let i = 0; i < 30; i++) rig.update(feet, look, clock);
    const clear = Math.hypot(rig.eye[0]!, rig.eye[1]!, rig.eye[2]!);
    h = 3; // a rise under the camera only
    rig.update(feet, look, clock);
    expect(eyeAbove(rig, 3)).toBeGreaterThanOrEqual(rig.settings.groundClearanceM - 1e-6);
    h = 0;
    for (let i = 0; i < 120; i++) rig.update(feet, look, clock);
    expect(Math.hypot(rig.eye[0]!, rig.eye[1]!, rig.eye[2]!)).toBeCloseTo(clear, 3);
  });

  it("leaves first person alone", () => {
    const { rig, feet, look } = setup(() => 50);
    rig.mode = "first";
    const clock = { dt: 1 / 60 };
    for (let i = 0; i < 10; i++) rig.update(feet, look, clock);
    expect(eyeAbove(rig, 0)).toBeCloseTo(rig.settings.eyeHeightM, 1);
  });
});
