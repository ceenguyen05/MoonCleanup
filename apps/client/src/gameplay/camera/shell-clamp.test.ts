import { describe, expect, it } from "vitest";
import {
  BASE_HALL,
  insideBaseHall,
  outpostLocalToUnit,
  VEHICLE_YARD,
  vehicleYardForward,
  vehicleYardPoint,
  WORLD_CONTENT,
} from "@moon-cleanup/game-data";
import { BaseShell, headingBasis, AvatarState, type SimGround } from "@moon-cleanup/sim";
import { CameraRig } from "./camera-rig";
import { SHELL_CLEARANCE_M } from "./shell-clamp";
import { VehicleCameraRig, type VehicleCameraPose } from "../vehicles/vehicle-camera";

const R = 2000;
const home = WORLD_CONTENT.outposts.find((o) => o.id === BASE_HALL.outpostId)!;
const shell = new BaseShell(home, R);
const ground: SimGround = {
  heightAtXYZ: () => 0,
  obstacles: { avatarRadiusM: 0.4, vehicleRadiusM: 1.5, gather: () => 0, candidates: new Float64Array(0), shell },
};
const clock = { dt: 1 / 60 };

function feetAt(e: number, n: number, h = 0): Float64Array {
  const u = outpostLocalToUnit(home, e, n, R);
  return Float64Array.of(u.x * (R + h), u.y * (R + h), u.z * (R + h));
}

/** Local eye position and its distance to the nearest surface of the base. */
function eyeOf(eye: Float64Array): { e: number; n: number; h: number; d: number } {
  const out = new Float64Array(3);
  shell.toLocal(eye, out);
  const io = Float64Array.of(out[0]!, out[1]!, out[2]!, 0);
  shell.distance(io);
  return { e: out[0]!, n: out[1]!, h: out[2]!, d: io[3]! };
}

function third(): CameraRig {
  const rig = new CameraRig();
  rig.setGround(ground, R);
  rig.mode = "third";
  return rig;
}

describe("third-person camera in the home base", () => {
  it("indoors: never in a wall, lintel or roof and never out of the building (away from a doorway), at any look", () => {
    const look = { yawRad: 0, pitchRad: 0 };
    let checked = 0;
    for (const [e, n] of [
      [0, 0],
      [8, 8],
      [-8, 8],
      [7.8, -7.8],
      [10.8, 4],
      [4, -10.8],
      [-10.8, -4.2],
    ] as const) {
      for (const h of [0, 1.6, 2.6]) {
        for (const reduced of [false, true]) {
          const rig = third();
          rig.settings.reducedMotion = reduced;
          const feet = feetAt(e, n, h);
          for (let y = 0; y < 120; y++) {
            look.yawRad = (y / 120) * Math.PI * 2;
            look.pitchRad = Math.sin(y * 0.4) * 1.1;
            rig.update(feet, look, clock);
            const p = eyeOf(rig.eye);
            expect(p.d).toBeGreaterThan(SHELL_CLEARANCE_M - 0.05);
            expect(p.h).toBeLessThan(BASE_HALL.roofPeakM);
            if (!insideBaseHall(p.e, p.n)) {
              // Only through an open doorway, below its lintel.
              const lat = Math.min(Math.abs(p.e), Math.abs(p.n));
              expect(lat).toBeLessThan(BASE_HALL.doorWidthM);
              expect(Math.max(Math.abs(e), Math.abs(n))).toBeGreaterThan(8);
            }
            checked++;
          }
        }
      }
    }
    expect(checked).toBe(7 * 3 * 2 * 120);
  });

  it("far from the doorways the camera is inside whenever the player is", () => {
    const look = { yawRad: 0, pitchRad: -0.2 };
    for (let k = 0; k < 4; k++) {
      const c = BASE_HALL.counters[k]!;
      const rig = third();
      for (let y = 0; y < 90; y++) {
        look.yawRad = (y / 90) * Math.PI * 2;
        rig.update(feetAt(c.eastM, c.northM), look, clock);
        const p = eyeOf(rig.eye);
        expect(insideBaseHall(p.e, p.n)).toBe(true);
      }
    }
  });

  it("outside, close to walls and the garage: never ends up inside a wall", () => {
    const look = { yawRad: 0, pitchRad: 0 };
    const spots: [number, number][] = [];
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      spots.push([Math.cos(a) * 13.9, Math.sin(a) * 13.9]);
    }
    for (const [f, r] of [
      [-4, 10],
      [-4, -10],
      [-10, 0],
      [0.8, 9],
      [-4, 0],
      [-8, 8],
      [-8, -8],
    ] as const) {
      const p = vehicleYardPoint(f, r);
      spots.push([p.eastM, p.northM]);
    }
    for (const [e, n] of spots) {
      const rig = third();
      for (let y = 0; y < 120; y++) {
        look.yawRad = (y / 120) * Math.PI * 2;
        look.pitchRad = Math.sin(y * 0.3) * 0.9;
        rig.update(feetAt(e, n), look, clock);
        expect(eyeOf(rig.eye).d).toBeGreaterThan(SHELL_CLEARANCE_M - 0.05);
      }
    }
  });

  it("walking in through a doorway the camera follows without a jump", () => {
    const rig = third();
    const look = { yawRad: 0, pitchRad: -0.15 };
    const f0 = feetAt(0, 18);
    const f1 = feetAt(0, 17.9);
    // Look along the walk (toward the hall centre).
    const a = new AvatarState();
    a.px = f0[0]!;
    a.py = f0[1]!;
    a.pz = f0[2]!;
    const b = new Float64Array(9);
    headingBasis(a, b);
    const d = [f1[0]! - f0[0]!, f1[1]! - f0[1]!, f1[2]! - f0[2]!];
    look.yawRad = Math.atan2(
      d[0]! * b[6]! + d[1]! * b[7]! + d[2]! * b[8]!,
      d[0]! * b[3]! + d[1]! * b[4]! + d[2]! * b[5]!,
    );
    let last: Float64Array | null = null;
    let worst = 0;
    for (let t = 0; t < 260; t++) {
      rig.update(feetAt(0, 18 - t * 0.0567), look, clock);
      if (last !== null && t > 2)
        worst = Math.max(worst, Math.hypot(rig.eye[0]! - last[0]!, rig.eye[1]! - last[1]!, rig.eye[2]! - last[2]!));
      last = Float64Array.from(rig.eye);
    }
    expect(worst).toBeLessThan(0.12); // 3.4 m/s at 60 fps is 0.057 m a frame
  });

  it("a back against the wall hides the avatar instead of filling the view with it, and shows it again", () => {
    const rig = third();
    const look = { yawRad: 0, pitchRad: 0 };
    const modes = new Set<string>();
    for (let y = 0; y < 240; y++) {
      look.yawRad = (y / 120) * Math.PI * 2;
      rig.update(feetAt(7.97, 7.97), look, clock);
      modes.add(rig.mode);
    }
    expect(modes).toEqual(new Set(["third", "first"]));
    expect(rig.modeRequested).toBe("third");
    rig.reset();
    rig.update(feetAt(0, 0), look, clock);
    expect(rig.mode).toBe("third");
  });

  it("leaves the first-person eye and a far-away chase camera alone", () => {
    const look = { yawRad: 1, pitchRad: -0.3 };
    const plain = new CameraRig();
    plain.mode = "third";
    const rig = third();
    plain.update(feetAt(60, -60), look, clock);
    rig.update(feetAt(60, -60), look, clock);
    expect(Math.hypot(rig.eye[0]! - plain.eye[0]!, rig.eye[1]! - plain.eye[1]!, rig.eye[2]! - plain.eye[2]!)).toBe(0);
    const fp = new CameraRig();
    fp.setGround(ground, R);
    fp.update(feetAt(8, 8), look, clock);
    const p = eyeOf(fp.eye);
    expect(p.h).toBeCloseTo(fp.settings.eyeHeightM, 1);
  });
});

describe("vehicle chase camera at the home base", () => {
  it("stays out of the walls in a bay and backed up to the HQ", () => {
    const f = vehicleYardForward();
    const u = feetAt(0, 0);
    const cases: { e: number; n: number; he: number; hn: number }[] = [];
    for (const bay of VEHICLE_YARD.bays) {
      const p = vehicleYardPoint(bay.f - 2, bay.r);
      cases.push({ e: p.eastM, n: p.northM, he: f.eastM, hn: f.northM });
    }
    cases.push({ e: 0, n: 13.9, he: 0, hn: 1 }, { e: -9.9, n: -9.9, he: -0.7071, hn: -0.7071 });
    for (const c of cases) {
      const cam = new VehicleCameraRig();
      cam.setGround(ground);
      cam.setActive(true);
      const at = feetAt(c.e, c.n);
      const ahead = feetAt(c.e + c.he, c.n + c.hn);
      const pose: VehicleCameraPose = {
        px: at[0]!,
        py: at[1]!,
        pz: at[2]!,
        fx: ahead[0]! - at[0]!,
        fy: ahead[1]! - at[1]!,
        fz: ahead[2]! - at[2]!,
        speed: 0,
        latSpeed: 0,
        boosting: false,
      };
      for (let t = 0; t < 40; t++) {
        cam.update(pose, { yawRad: 0.15, pitchRad: 0 }, clock);
        expect(eyeOf(cam.eye).d).toBeGreaterThan(SHELL_CLEARANCE_M - 0.05);
      }
    }
    expect(u.length).toBe(3);
  });
});
