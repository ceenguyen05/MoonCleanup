import { Object3D } from "three/webgpu";
import { describe, expect, it } from "vitest";
import { TRUNDLE_SNAP_M, TrundleMotion } from "./trundle-motion";

const R = 1e5;

function parts() {
  return {
    root: new Object3D(),
    chassis: new Object3D(),
    lamps: new Object3D(),
    drumPivot: new Object3D(),
    wheelPivot: new Object3D(),
  };
}

describe("TrundleMotion snap", () => {
  it("snaps the springs on a pose jump (respawn / recall)", () => {
    const m = new TrundleMotion();
    const p = parts();
    const pose = { px: 0, py: R, pz: 0, fx: 1, fy: 0, fz: 0, speed: 2, work01: 0 };
    for (let i = 0; i < 30; i++) {
      pose.px += 2 / 60;
      m.update(p, pose, 1 / 60);
    }
    m.kickEnter();
    m.update(p, pose, 1 / 60);
    expect(m.heave).not.toBe(0);
    pose.px += TRUNDLE_SNAP_M * 3;
    m.update(p, pose, 1 / 60);
    expect(m.heave).toBe(0);
    expect(m.pitch).toBe(0);
  });
});
