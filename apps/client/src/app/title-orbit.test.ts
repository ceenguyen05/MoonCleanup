import { describe, expect, it } from "vitest";
import type { FrameInfo } from "@moon-cleanup/shared";
import { createOrbitPose, TITLE_ORBIT, TitleOrbit, titleOrbitPose } from "./title-orbit";

const R = 1_737_400;
const FOCUS = [0, R, 0] as const;
const len = (v: ArrayLike<number>): number => Math.hypot(v[0]!, v[1]!, v[2]!);
const dist = (a: ArrayLike<number>, b: ArrayLike<number>): number =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

describe("titleOrbitPose", () => {
  it("circles the focus at the orbit radius, above the ground, looking at it", () => {
    const pose = createOrbitPose();
    for (const angle of [0, 1, 2.5, 4, 6]) {
      titleOrbitPose(FOCUS, angle, null, R, pose);
      const lift = len(pose.eye) - R;
      expect(lift).toBeGreaterThan(TITLE_ORBIT.heightM * 0.75);
      expect(lift).toBeLessThan(TITLE_ORBIT.heightM + TITLE_ORBIT.heightSwayM + 0.5);
      const ground = Math.hypot(pose.eye[0]!, pose.eye[2]!); // horizontal offset at the north pole
      expect(ground).toBeGreaterThan(TITLE_ORBIT.radiusM * 0.99);
      expect(ground).toBeLessThan(TITLE_ORBIT.radiusM * 1.01);
      expect(dist(pose.target, FOCUS)).toBeLessThan(TITLE_ORBIT.frameShiftM + TITLE_ORBIT.lookLiftM + 0.1);
      expect(pose.up[1]).toBeCloseTo(1, 9);
    }
  });

  it("rises with the ground under the eye, never below the focus ground", () => {
    const pose = createOrbitPose();
    const hill = { heightAtXYZ: () => 40 };
    titleOrbitPose(FOCUS, 1, hill, R, pose);
    expect(len(pose.eye) - R).toBeGreaterThan(40 + TITLE_ORBIT.heightM * 0.75);
    expect(len(pose.target) - R).toBeCloseTo(40 + TITLE_ORBIT.lookLiftM, 0);
  });

  it("works at any focus direction (no degenerate basis at the poles)", () => {
    const pose = createOrbitPose();
    for (const f of [
      [0, 0, R],
      [0, 0, -R],
      [R, 0, 0],
    ]) {
      titleOrbitPose(f, 0.3, null, R, pose);
      expect(Number.isFinite(pose.eye[0]) && Number.isFinite(pose.target[2])).toBe(true);
      expect(dist(pose.eye, f)).toBeGreaterThan(TITLE_ORBIT.radiusM);
    }
  });
});

describe("TitleOrbit", () => {
  const identity = {
    point: (src: Float64Array, so: number, out: Float64Array, o: number) => {
      out[o] = src[so]!;
      out[o + 1] = src[so + 1]!;
      out[o + 2] = src[so + 2]!;
    },
    direction: (src: Float64Array, so: number, out: Float64Array, o: number) => {
      out[o] = src[so]!;
      out[o + 1] = src[so + 1]!;
      out[o + 2] = src[so + 2]!;
    },
  };

  function rig(open: { v: boolean }, reduced = false) {
    const writes: number[][] = [];
    const camera = {
      position: { set: (x: number, y: number, z: number) => writes.push([x, y, z]) },
      up: { set: () => undefined },
      lookAt: () => undefined,
      updateMatrixWorld: () => undefined,
    };
    const orbit = new TitleOrbit({
      active: () => open.v,
      focus: () => null,
      fallbackFocus: [0, R, 0],
      mapper: identity,
      moonRadiusM: R,
      ground: null,
      reducedMotion: () => reduced,
    });
    orbit.attach({
      services: { has: () => true, get: () => ({ camera }) },
    } as unknown as Parameters<TitleOrbit["attach"]>[0]);
    return { orbit, writes };
  }
  const frame = { dt: 1 / 60 } as FrameInfo;

  it("leaves the camera alone while the title is closed and moves it while open", () => {
    const open = { v: false };
    const { orbit, writes } = rig(open);
    orbit.step(frame);
    expect(writes).toHaveLength(0);
    open.v = true;
    orbit.step(frame);
    orbit.step(frame);
    expect(writes).toHaveLength(2);
    expect(writes[0]).not.toEqual(writes[1]);
  });

  it("holds the shot still under reduced motion", () => {
    const { orbit, writes } = rig({ v: true }, true);
    orbit.step(frame);
    orbit.step(frame);
    expect(writes[0]).toEqual(writes[1]);
  });
});
