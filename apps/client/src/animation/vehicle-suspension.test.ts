import { describe, expect, it } from "vitest";
import { KIT_SUSPENSION, TRUNDLE_SUSPENSION, VehicleSuspension } from "./vehicle-suspension";

// Big radius: the local patch is flat (up ~ +Y); right = up x forward, so heading +X has right = -Z.
const R = 1e5;
const DT = 1 / 60;

interface Drive {
  x: number;
  z: number;
  /** Extra height above the ground surface (air). */
  air: number;
}

function stepAt(
  s: VehicleSuspension,
  st: Drive,
  h: (x: number, z: number) => number,
  fx: number,
  fz: number,
  speed: number,
): void {
  const r = R + h(st.x, st.z) + st.air;
  const l = Math.hypot(st.x, R, st.z);
  s.step((st.x / l) * r, (R / l) * r, (st.z / l) * r, fx, 0, fz, speed, DT);
}

function drive(
  s: VehicleSuspension,
  st: Drive,
  h: (x: number, z: number) => number,
  fx: number,
  fz: number,
  speed: number,
  seconds: number,
): void {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    st.x += fx * speed * DT;
    st.z += fz * speed * DT;
    stepAt(s, st, h, fx, fz, speed);
  }
}

describe("VehicleSuspension", () => {
  it("stays level and quiet on flat ground at constant speed", () => {
    const s = new VehicleSuspension();
    const st = { x: 0, z: 0, air: 0 };
    drive(s, st, () => 0, 1, 0, 3, 4);
    expect(Math.abs(s.slopePitch)).toBeLessThan(1e-3);
    expect(Math.abs(s.slopeRoll)).toBeLessThan(1e-3);
    expect(Math.abs(s.heave)).toBeLessThan(1e-3);
    expect(Math.abs(s.pitch)).toBeLessThan(2e-3);
    expect(s.airborne).toBe(false);
  });

  it("pitches nose up on an incline ahead and nose down going downhill", () => {
    const up = new VehicleSuspension();
    drive(up, { x: 0, z: 0, air: 0 }, (x) => 0.15 * x, 1, 0, 3, 3);
    expect(up.slopeF).toBeCloseTo(0.15, 2);
    expect(up.slopePitch).toBeCloseTo(-Math.atan(0.15), 2);
    const down = new VehicleSuspension();
    drive(down, { x: 0, z: 0, air: 0 }, (x) => -0.2 * x, 1, 0, 3, 3);
    expect(down.slopePitch).toBeGreaterThan(0.15);
  });

  it("keeps the lateral slope learnt on an earlier heading (roll on a hillside)", () => {
    const s = new VehicleSuspension();
    const st = { x: 0, z: 0, air: 0 };
    const hill = (_x: number, z: number): number => -0.12 * z; // rises toward -Z = right of a +X heading
    drive(s, st, hill, 0, -1, 2, 2); // drive straight up the hill (along -Z)
    drive(s, st, hill, 1, 0, 2, 0.5); // turn along the contour
    expect(s.slopeR).toBeGreaterThan(0.06);
    expect(s.slopeRoll).toBeGreaterThan(0.05);
    expect(Math.abs(s.slopeF)).toBeLessThan(0.02);
  });

  it("caps the slope tilt on a cliff-steep or noisy ground", () => {
    const s = new VehicleSuspension(KIT_SUSPENSION);
    drive(s, { x: 0, z: 0, air: 0 }, (x) => 5 * x, 1, 0, 2, 2);
    expect(Math.abs(s.slopePitch)).toBeLessThanOrEqual(KIT_SUSPENSION.slopeMax + 1e-9);
  });

  it("detects low-g air time and compresses then floats back after landing", () => {
    const s = new VehicleSuspension();
    const st = { x: 0, z: 0, air: 0 };
    drive(s, st, () => 0, 1, 0, 4, 1);
    // Ballistic hop: 1.6 m/s up under lunar gravity (about 2 s of air).
    let vr = 1.6;
    let sawAir = false;
    for (let i = 0; i < 400 && (st.air > 0 || i === 0); i++) {
      vr -= 1.62 * DT;
      st.air = Math.max(0, st.air + vr * DT);
      st.x += 4 * DT;
      stepAt(s, st, () => 0, 1, 0, 4);
      if (s.airborne) sawAir = true;
    }
    expect(sawAir).toBe(true);
    expect(s.droop01).toBeGreaterThanOrEqual(0);
    let minHeave = 0;
    let crossedBack = false;
    for (let i = 0; i < 120; i++) {
      st.x += 4 * DT;
      stepAt(s, st, () => 0, 1, 0, 4);
      if (s.heave < minHeave) minHeave = s.heave;
      if (minHeave < -0.02 && s.heave > 0) crossedBack = true;
    }
    expect(s.airborne).toBe(false);
    expect(minHeave).toBeLessThan(-0.02); // landing compression
    expect(crossedBack).toBe(true); // under-damped rebound (floaty)
    expect(minHeave).toBeGreaterThanOrEqual(-TRUNDLE_SUSPENSION.heaveMax * 1.5 - 1e-9); // bump stop
  });

  it("squats on acceleration and dives on braking", () => {
    const s = new VehicleSuspension();
    const st = { x: 0, z: 0, air: 0 };
    let minPitch = 0;
    for (let i = 0; i < 30; i++) {
      const v = i * 0.1;
      st.x += v * DT;
      stepAt(s, st, () => 0, 1, 0, v);
      if (s.pitch < minPitch) minPitch = s.pitch;
    }
    expect(minPitch).toBeLessThan(-0.01); // nose up
    let maxPitch = 0;
    for (let i = 0; i < 30; i++) {
      const v = Math.max(0, 3 - i * 0.12);
      st.x += v * DT;
      stepAt(s, st, () => 0, 1, 0, v);
      if (s.pitch > maxPitch) maxPitch = s.pitch;
    }
    expect(maxPitch).toBeGreaterThan(0.01); // nose down
  });

  it("reduced motion: no body spring or kicks, slope tilt kept", () => {
    const s = new VehicleSuspension();
    s.reduced = true;
    s.kick(1, 1, 1);
    drive(s, { x: 0, z: 0, air: 0 }, (x) => 0.1 * x, 1, 0, 3, 2);
    expect(s.heave).toBe(0);
    expect(s.pitch).toBe(0);
    expect(s.roll).toBe(0);
    expect(s.slopePitch).toBeLessThan(-0.08);
  });

  it("uses the sim ground read when given (slopes and air state, landing kick on touchdown)", () => {
    const s = new VehicleSuspension();
    const st = { x: 0, z: 0, air: 0 };
    for (let i = 0; i < 120; i++) {
      st.x += 3 * DT;
      s.setGround(0.2, -0.1, false);
      stepAt(s, st, () => 0, 1, 0, 3);
    }
    expect(s.slopePitch).toBeCloseTo(-Math.atan(0.2), 2);
    expect(s.slopeRoll).toBeCloseTo(Math.atan(-0.1), 2);
    // Sim says airborne while the chassis falls, then grounded: a compression follows.
    let vr = 0;
    st.air = 1;
    for (let i = 0; i < 120; i++) {
      vr -= 1.62 * DT;
      st.air = Math.max(0, st.air + vr * DT);
      s.setGround(0, 0, st.air > 0);
      stepAt(s, st, () => 0, 1, 0, 3);
      if (st.air === 0) break;
    }
    expect(s.airborne).toBe(false);
    let minHeave = 0;
    for (let i = 0; i < 60; i++) {
      s.setGround(0, 0, false);
      stepAt(s, st, () => 0, 1, 0, 3);
      if (s.heave < minHeave) minHeave = s.heave;
    }
    expect(minHeave).toBeLessThan(-0.01);
  });

  it("reset snaps everything level; zero or NaN dt is ignored", () => {
    const s = new VehicleSuspension();
    drive(s, { x: 0, z: 0, air: 0 }, (x) => 0.1 * x, 1, 0, 3, 2);
    s.step(1, R, 0, 1, 0, 0, 0, 0);
    s.step(1, R, 0, 1, 0, 0, 0, Number.NaN);
    s.reset();
    expect(s.slopePitch).toBe(0);
    expect(s.heave).toBe(0);
    expect(s.airborne).toBe(false);
  });
});
