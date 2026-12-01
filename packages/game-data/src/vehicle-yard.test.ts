import { describe, expect, it } from "vitest";
import { BASE_HALL, insideBaseHall } from "./base-hall";
import {
  VEHICLE_YARD,
  vehicleYardColliders,
  vehicleYardForward,
  vehicleYardPoint,
  vehicleYardWalls,
} from "./vehicle-yard";
import { WORLD_CONTENT } from "./world-content";

describe("Vehicle Yard layout", () => {
  const home = WORLD_CONTENT.outposts.find((o) => o.home)!;
  const walls = vehicleYardColliders();
  const dist = (a: { eastM: number; northM: number }, b: { eastM: number; northM: number }): number =>
    Math.hypot(a.eastM - b.eastM, a.northM - b.northM);

  it("faces the hall, is on the pad and clear of the hall and every service", () => {
    const f = vehicleYardForward();
    expect(f.eastM * VEHICLE_YARD.eastM + f.northM * VEHICLE_YARD.northM).toBeLessThan(0);
    for (const p of walls) {
      expect(Math.hypot(p.eastM, p.northM)).toBeLessThan(home.padRadiusM);
      expect(Math.hypot(p.eastM, p.northM)).toBeGreaterThan(BASE_HALL.apothemM + 12);
      expect(insideBaseHall(p.eastM, p.northM)).toBe(false);
    }
    for (const s of home.services) {
      // The Ops Console service point has no building; the console stands inside the hall.
      if (s.kind === "ops_console") continue;
      expect(Math.min(...walls.map((p) => dist(p, s)))).toBeGreaterThan(8);
    }
  });

  it("is open at the front and closed on three sides", () => {
    expect(vehicleYardWalls()).toHaveLength(3);
    const front = vehicleYardPoint(0.5, 0);
    expect(Math.min(...walls.map((p) => dist(p, front)))).toBeGreaterThan(VEHICLE_YARD.garageHalfWidthM - 1);
  });

  it("keeps bays inside the walls and apart, and the kiosk outside, in reach of the Motor Pool point", () => {
    const centre = vehicleYardPoint(0, 0);
    expect(dist(centre, VEHICLE_YARD)).toBeLessThan(1e-9);
    VEHICLE_YARD.bays.forEach((b, i) => {
      const halfL = VEHICLE_YARD.bayLengthM / 2;
      const halfW = VEHICLE_YARD.bayWidthM / 2;
      expect(b.f - halfL).toBeGreaterThan(-VEHICLE_YARD.garageDepthM);
      expect(Math.abs(b.r) + halfW).toBeLessThan(VEHICLE_YARD.garageHalfWidthM);
      const next = VEHICLE_YARD.bays[i + 1];
      if (next !== undefined) expect(next.r - b.r).toBeGreaterThanOrEqual(VEHICLE_YARD.bayWidthM);
    });
    const kiosk = vehicleYardPoint(VEHICLE_YARD.kiosk.f, VEHICLE_YARD.kiosk.r);
    expect(dist(kiosk, centre)).toBeLessThan(20 - VEHICLE_YARD.kiosk.reachM);
    expect(Math.min(...walls.map((p) => dist(p, kiosk)))).toBeGreaterThan(1.5);
  });

  it("has a kiosk block behind the customer's spot and a mirrored pair of lamp posts, off the walls and the bays", () => {
    const { kiosk, kioskBox: k, lampPosts, lampPostRadiusM } = VEHICLE_YARD;
    // The customer stands clear of the block (avatar radius 0.4) and in front of its middle.
    expect(kiosk.f - k.f1).toBeGreaterThan(0.4);
    expect(kiosk.f - k.f1).toBeLessThan(1);
    expect((k.r0 + k.r1) / 2).toBeCloseTo(kiosk.r, 6);
    expect(k.r1).toBeLessThan(-VEHICLE_YARD.garageHalfWidthM - VEHICLE_YARD.wallThicknessM / 2);
    // The client model draws one post per side at the same f.
    expect(lampPosts).toHaveLength(2);
    expect(lampPosts[0]!.f).toBe(lampPosts[1]!.f);
    expect(lampPosts[0]!.r).toBe(-lampPosts[1]!.r);
    for (const p of lampPosts) {
      const at = vehicleYardPoint(p.f, p.r);
      expect(Math.min(...walls.map((w) => dist(w, at)))).toBeGreaterThan(
        lampPostRadiusM + VEHICLE_YARD.wallThicknessM / 2 + 1,
      );
      expect(Math.abs(p.r)).toBeGreaterThan(Math.max(...VEHICLE_YARD.bays.map((b) => b.r)) + 2);
    }
  });
});
