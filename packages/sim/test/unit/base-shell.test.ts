// The home base in the sim (HQ and garage walls, doorways, roofs): a walk into every wall stops, every doorway passes,
// nobody hops through a roof or lands on one, a body saved inside a wall comes free, vehicles stop at the HQ and drive in
// and out of the garage bays, and the Motor Pool sits at the Vehicle Yard.
import { describe, expect, it } from "vitest";
import {
  BASE_HALL,
  baseHallWalls,
  insideBaseHall,
  loadGameData,
  outpostFrame,
  outpostLocalToUnit,
  VEHICLE_YARD,
  vehicleYardForward,
  vehicleYardPoint,
  vehicleYardWalls,
  WORKSITE_COLLISION,
  WORLD_CONTENT,
  type BaseWallSegment,
} from "@moon-cleanup/game-data";
import type { RequestId } from "@moon-cleanup/shared";
import {
  AvatarState,
  BaseShell,
  MOVE_AIRBORNE,
  MOVE_GROUNDED,
  MoveIntent,
  OBSTACLE_STRIDE,
  SHELL_STATE,
  VehicleIntent,
  VehicleState,
  baseColliders,
  createSimConfig,
  createWorksiteGround,
  headingBasis,
  resolveVehicleTuning,
  spawnAvatar,
  spawnVehicle,
  stepAvatar,
  stepVehicle,
  vehicleYardDirection,
  type MoonRoomSim,
  type WorksiteObstacles,
} from "../../src/index";
import { flatWorld, makeSim, PLAYER } from "../support/world";

const data = loadGameData();
const cfg = createSimConfig(data);
const tuning = resolveVehicleTuning(data, cfg);
const R = cfg.moonRadiusM;
const grid = flatWorld().grid;
const ground = createWorksiteGround(grid, R);
const obs = ground.obstacles as WorksiteObstacles;
const shell = obs.shell!;
const home = WORLD_CONTENT.outposts.find((o) => o.id === BASE_HALL.outpostId)!;
const frame = outpostFrame(home);
const AV = WORKSITE_COLLISION.avatarRadiusM;
const HALF = BASE_HALL.wallThicknessM / 2;
const TALL = cfg.feel.capsuleHeightM;
const DOORS = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
] as const;
const yardF = vehicleYardForward();

interface XYZ {
  readonly px: number;
  readonly py: number;
  readonly pz: number;
}

function local(p: XYZ): { e: number; n: number; h: number } {
  const out = new Float64Array(3);
  shell.toLocal(new Float64Array([p.px, p.py, p.pz]), out);
  return { e: out[0]!, n: out[1]!, h: out[2]! };
}

/** Yard frame (f, r) of a local point. */
function yardOf(p: { e: number; n: number }): { f: number; r: number } {
  const de = p.e - VEHICLE_YARD.eastM;
  const dn = p.n - VEHICLE_YARD.northM;
  return { f: de * yardF.eastM + dn * yardF.northM, r: de * yardF.northM - dn * yardF.eastM };
}

function octagon(p: { e: number; n: number }): number {
  return Math.max(Math.abs(p.e), Math.abs(p.n), (Math.abs(p.e) + Math.abs(p.n)) * Math.SQRT1_2);
}

/** Distance to a wall run's collider line (HQ runs end one half thickness short: their end circles are rounded). */
function wallDistance(w: BaseWallSegment, e: number, n: number, inset: number): number {
  const l = Math.hypot(w.e1 - w.e0, w.n1 - w.n0);
  const te = (w.e1 - w.e0) / l;
  const tn = (w.n1 - w.n0) / l;
  const t = Math.max(inset, Math.min(l - inset, (e - w.e0) * te + (n - w.n0) * tn));
  return Math.hypot(e - w.e0 - te * t, n - w.n0 - tn * t);
}

function expectClear(a: XYZ, body: number, why: string): void {
  const p = local(a);
  // 2 cm: the 1 / 1024 m state quantum and the tangent frame.
  const min = HALF + body - 0.02;
  for (const w of baseHallWalls()) {
    const d = wallDistance(w, p.e, p.n, HALF);
    if (d < min) expect.fail(`${why}: ${d.toFixed(3)} m from an HQ wall at ${p.e.toFixed(2)} ${p.n.toFixed(2)}`);
  }
  for (const w of vehicleYardWalls()) {
    const d = wallDistance(w, p.e, p.n, 0);
    if (d < min) expect.fail(`${why}: ${d.toFixed(3)} m from a garage wall at ${p.e.toFixed(2)} ${p.n.toFixed(2)}`);
  }
}

function at(e: number, n: number): AvatarState {
  const a = new AvatarState();
  const u = outpostLocalToUnit(home, e, n, R);
  spawnAvatar(a, cfg, ground, u.x, u.y, u.z);
  return a;
}

const basis = new Float64Array(9);
const mi = new MoveIntent();

/** One tick with the stick toward the local direction (de, dn); (0, 0) = no stick. */
function step(a: AvatarState, de: number, dn: number, set: Partial<MoveIntent> = {}): void {
  const l = Math.hypot(de, dn) || 1;
  const wx = (frame.east.x * de + frame.north.x * dn) / l;
  const wy = (frame.east.y * de + frame.north.y * dn) / l;
  const wz = (frame.east.z * de + frame.north.z * dn) / l;
  headingBasis(a, basis);
  const nx = basis[0]!;
  const ny = basis[1]!;
  const nz = basis[2]!;
  const fx = basis[3]!;
  const fy = basis[4]!;
  const fz = basis[5]!;
  mi.yaw = 0;
  mi.moveY = wx * fx + wy * fy + wz * fz;
  mi.moveX = wx * (fy * nz - fz * ny) + wy * (fz * nx - fx * nz) + wz * (fx * ny - fy * nx);
  mi.lope = set.lope ?? false;
  mi.jumpPressed = set.jumpPressed ?? false;
  mi.jumpHeld = set.jumpHeld ?? false;
  mi.hopPressed = set.hopPressed ?? false;
  stepAvatar(a, mi, cfg, ground);
}

describe("base colliders", () => {
  it("are all in the gather, never dropped by the pad rule, and a query has room to spare", () => {
    const list = baseColliders(home, R);
    expect(list.length).toBeGreaterThan(130);
    const io = new Float64Array(4);
    let most = 0;
    for (const c of list) {
      io[0] = c.at.x * R;
      io[1] = c.at.y * R;
      io[2] = c.at.z * R;
      io[3] = WORKSITE_COLLISION.vehicleRadiusM + 1.5;
      const n = obs.gather(io);
      most = Math.max(most, n);
      let found = false;
      for (let k = 0; k < n; k++) {
        const o = k * OBSTACLE_STRIDE;
        const C = obs.candidates;
        if (C[o] === c.at.x && C[o + 2] === c.at.z && C[o + 3] === c.radiusM) found = true;
      }
      expect(found).toBe(true);
    }
    console.log(`MEASURED most colliders in one query at the base: ${most}`);
    expect(most).toBeLessThan(obs.candidates.length / OBSTACLE_STRIDE / 2);
  });

  it("stand on flat ground with no scatter in or against them", () => {
    for (let a = 0; a < 64; a++) {
      const c = Math.cos((a / 64) * Math.PI * 2);
      const s = Math.sin((a / 64) * Math.PI * 2);
      for (let r = 0; r < 18; r += 1.5) {
        for (const [ce, cn] of [
          [0, 0],
          [VEHICLE_YARD.eastM, VEHICLE_YARD.northM],
        ] as const) {
          const u = outpostLocalToUnit(home, ce + c * r, cn + s * r, R);
          expect(ground.heightAtXYZ(u.x, u.y, u.z)).toBe(0);
        }
      }
    }
    for (const s of obs.plan.statics) {
      if (s.y < 0.99) continue;
      const p = local({ px: s.x * R, py: s.y * R, pz: s.z * R });
      expect(Math.hypot(p.e, p.n)).toBeGreaterThan(15);
      expect(Math.hypot(p.e - VEHICLE_YARD.eastM, p.n - VEHICLE_YARD.northM)).toBeGreaterThan(14);
    }
  });
});

describe("walls and doorways (avatar)", () => {
  it("a walk into every wall run stops on either side, walking and loping", () => {
    for (const lope of [false, true]) {
      for (const w of [...baseHallWalls(), ...vehicleYardWalls()]) {
        const me = (w.e0 + w.e1) / 2;
        const mn = (w.n0 + w.n1) / 2;
        const l = Math.hypot(w.e1 - w.e0, w.n1 - w.n0);
        const ne = -(w.n1 - w.n0) / l;
        const nn = (w.e1 - w.e0) / l;
        for (const side of [1, -1]) {
          // A counter block stands in front of the middle of each diagonal HQ wall: start beside it.
          const shift = l > 9 && l < 10 ? 2.6 : 0;
          const se = me + ((w.e1 - w.e0) / l) * shift;
          const sn = mn + ((w.n1 - w.n0) / l) * shift;
          const a = at(se + ne * 2 * side, sn + nn * 2 * side);
          for (let t = 0; t < 60; t++) {
            step(a, -ne * side, -nn * side, { lope });
            expectClear(a, AV, "walk");
          }
          const p = local(a);
          const d = (p.e - me) * ne * side + (p.n - mn) * nn * side;
          expect(d).toBeGreaterThan(HALF + AV - 0.02);
          expect(d).toBeLessThan(HALF + AV + 0.05);
        }
      }
    }
  });

  it("slides along a wall without snagging (flat, not scalloped)", () => {
    // Inside the back of the garage, pushing at 30 degrees off head-on.
    const s = vehicleYardPoint(-7.6, -6);
    const a = at(s.eastM, s.northM);
    const dirE = -yardF.eastM * 0.866 + yardF.northM * 0.5;
    const dirN = -yardF.northM * 0.866 - yardF.eastM * 0.5;
    const speeds: number[] = [];
    for (let t = 0; t < 70; t++) {
      const before = yardOf(local(a));
      step(a, dirE, dirN);
      if (t >= 20) speeds.push(yardOf(local(a)).r - before.r);
    }
    expect(Math.min(...speeds)).toBeGreaterThan(0.06);
    expect(Math.max(...speeds) - Math.min(...speeds)).toBeLessThan(0.02);
  });

  it("every doorway passes in and out, centred and along either jamb", () => {
    for (const [e, n] of DOORS) {
      for (const lat of [0, 1.9, -1.9]) {
        const a = at(e * 16 - n * lat, n * 16 + e * lat);
        for (let t = 0; t < 60; t++) {
          step(a, -e, -n);
          expectClear(a, AV, "door in");
        }
        expect(octagon(local(a))).toBeLessThan(BASE_HALL.apothemM - 2);
        for (let t = 0; t < 110; t++) {
          step(a, e, n);
          expectClear(a, AV, "door out");
        }
        expect(octagon(local(a))).toBeGreaterThan(BASE_HALL.apothemM + 2);
      }
    }
  });

  it("the counters block, but never their customers", () => {
    for (const c of BASE_HALL.counters) {
      const a = at(c.eastM, c.northM);
      step(a, 0, 0);
      expect(Math.hypot(local(a).e - c.eastM, local(a).n - c.northM)).toBeLessThan(0.01);
      for (let t = 0; t < 30; t++) step(a, -c.frontEast, -c.frontNorth);
      const q = local(a);
      expect(-(q.e - c.eastM) * c.frontEast - (q.n - c.northM) * c.frontNorth).toBeLessThan(0.55);
    }
  });

  it("a body that starts in a wall, a counter or a wall corner comes free at once and can walk away", () => {
    const spots: [number, number][] = [];
    for (const w of [...baseHallWalls(), ...vehicleYardWalls()]) {
      for (const t of [0, 0.5, 1]) {
        for (const off of [-0.2, 0, 0.2]) {
          spots.push([w.e0 + (w.e1 - w.e0) * t + off, w.n0 + (w.n1 - w.n0) * t - off]);
        }
      }
    }
    for (const c of BASE_HALL.counters) spots.push([c.eastM - c.frontEast * 1.2, c.northM - c.frontNorth * 1.2]);
    for (const [e, n] of spots) {
      const a = at(e, n);
      for (let t = 0; t < 3; t++) step(a, 0, 0);
      expectClear(a, AV, `start ${e.toFixed(2)} ${n.toFixed(2)}`);
      const p = local(a);
      expect(Math.hypot(p.e - e, p.n - n)).toBeLessThan(1.6);
      let best = 0;
      for (let k = 0; k < 8; k++) {
        const b = Object.assign(new AvatarState(), a);
        for (let t = 0; t < 20; t++) step(b, Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4));
        best = Math.max(best, Math.hypot(local(b).e - p.e, local(b).n - p.n));
      }
      expect(best).toBeGreaterThan(2);
    }
  });
});

describe("roofs", () => {
  it("a Hop Pack climb indoors never leaves through the roof, the walls or a lintel", () => {
    for (let k = 0; k < 24; k++) {
      const dir = (k / 24) * Math.PI * 2;
      const a = at(Math.cos(dir) * 3, Math.sin(dir) * 3);
      for (let t = 0; t < 200; t++) {
        a.hopMaxCharges = a.hopCharges = 4;
        const grounded = a.moveState === MOVE_GROUNDED;
        step(a, Math.cos(dir), Math.sin(dir), {
          lope: true,
          jumpHeld: true,
          jumpPressed: grounded,
          hopPressed: !grounded && t % 6 === 0,
        });
        const p = local(a);
        if (!insideBaseHall(p.e, p.n)) break; // under the lintel and out: an ordinary exit
        expect(p.h + TALL).toBeLessThan(BASE_HALL.roofPeakM);
        if (octagon(p) > BASE_HALL.apothemM - 1.5) expect(p.h + TALL).toBeLessThan(BASE_HALL.wallHeightM + 0.4);
      }
      // Wherever it left, it left low.
      const p = local(a);
      if (!insideBaseHall(p.e, p.n)) expect(p.h + TALL).toBeLessThanOrEqual(BASE_HALL.doorHeightM + 0.002);
    }
  });

  it("nobody lands on a roof from outside, however high and from any side", () => {
    const g = vehicleYardPoint(-4.5, 0);
    for (const [ce, cn, r] of [
      [0, 0, 20],
      [g.eastM, g.northM, 18],
    ] as const) {
      let highest = 0;
      for (let k = 0; k < 32; k++) {
        const dir = (k / 32) * Math.PI * 2;
        const a = at(ce + Math.cos(dir) * r, cn + Math.sin(dir) * r);
        for (let t = 0; t < 160; t++) {
          a.hopMaxCharges = a.hopCharges = 4;
          const grounded = a.moveState === MOVE_GROUNDED;
          step(a, -Math.cos(dir), -Math.sin(dir), {
            lope: true,
            jumpHeld: true,
            jumpPressed: grounded,
            hopPressed: !grounded && t % 6 === 0,
          });
          const p = local(a);
          highest = Math.max(highest, p.h);
          if (ce === 0) {
            if (p.h > BASE_HALL.wallHeightM) expect(octagon(p)).toBeGreaterThan(BASE_HALL.apothemM + HALF + AV - 0.06);
          } else if (p.h > VEHICLE_YARD.garageHeightM) {
            const y = yardOf(p);
            const inside = y.f > -VEHICLE_YARD.garageDepthM && y.f < 0 && Math.abs(y.r) < VEHICLE_YARD.garageHalfWidthM;
            expect(inside).toBe(false);
          }
        }
      }
      expect(highest).toBeGreaterThan(10);
    }
  });

  it("an airborne save over the roof comes down inside, under it", () => {
    const a = at(0.5, 0.5);
    const s = (R + 12) / Math.hypot(a.px, a.py, a.pz);
    a.px *= s;
    a.py *= s;
    a.pz *= s;
    a.moveState = MOVE_AIRBORNE;
    a.heightAboveGround = 12;
    step(a, 0, 0);
    expect(local(a).h + TALL).toBeLessThan(BASE_HALL.roofPeakM);
    for (let t = 0; t < 120; t++) step(a, 0, 0);
    expect(a.moveState).toBe(MOVE_GROUNDED);
    expect(insideBaseHall(local(a).e, local(a).n)).toBe(true);
  });

  it("a jump in a doorway bumps its head under the lintel and goes on through", () => {
    const a = at(0, 14);
    let top = 0;
    for (let t = 0; t < 120; t++) {
      step(a, 0, -1, { jumpPressed: a.moveState === MOVE_GROUNDED, jumpHeld: true });
      const p = local(a);
      if (Math.abs(p.n - BASE_HALL.apothemM) < HALF) top = Math.max(top, p.h + TALL);
      if (t === 60) expect(p.n).toBeLessThan(BASE_HALL.apothemM - 1);
    }
    expect(top).toBeGreaterThan(TALL);
    expect(top).toBeLessThanOrEqual(BASE_HALL.doorHeightM + 0.002);
  });
});

describe("vehicles", () => {
  const intent = new VehicleIntent();
  const kinds = tuning.kinds.filter((k) => k.handling !== null);

  function vehicle(kind: number, e: number, n: number, de: number, dn: number): VehicleState {
    const v = new VehicleState(tuning.lines.length);
    const u = outpostLocalToUnit(home, e, n, R);
    const hx = frame.east.x * de + frame.north.x * dn;
    const hy = frame.east.y * de + frame.north.y * dn;
    const hz = frame.east.z * de + frame.north.z * dn;
    spawnVehicle(v, tuning, cfg, ground, kind, 0, u.x, u.y, u.z, hx, hy, hz);
    v.driverSlot = 0;
    return v;
  }

  function drive(v: VehicleState, ticks: number, throttle: number, steer = 0, boost = false): void {
    for (let t = 0; t < ticks; t++) {
      intent.throttle = throttle;
      intent.steer = steer;
      intent.boost = boost;
      stepVehicle(v, intent, tuning, cfg, ground);
    }
  }

  it("stops at every doorway and wall of the HQ, at full boost, and can back away", () => {
    for (const kind of kinds) {
      for (let k = 0; k < 8; k++) {
        if (k === 1) continue; // the garage stands on the north-east diagonal
        const de = Math.sin((k * Math.PI) / 4);
        const dn = Math.cos((k * Math.PI) / 4);
        const v = vehicle(kind.code, de * 30, dn * 30, -de, -dn);
        drive(v, 260, 1, 0, true);
        const p = local(v);
        const front = Math.max(kind.handling!.def.probeForwardM[0]!, WORKSITE_COLLISION.vehicleRadiusM);
        const stop = BASE_HALL.apothemM + HALF + front;
        expect(octagon(p)).toBeGreaterThan(stop - 0.05);
        expect(octagon(p)).toBeLessThan(stop + 0.6);
        drive(v, 60, -1);
        expect(octagon(local(v))).toBeGreaterThan(octagon(p) + 1);
      }
    }
  });

  it("a vehicle saved anywhere in the HQ or its walls is outside after one tick", () => {
    for (let e = -13; e <= 13; e += 1.3) {
      for (let n = -13; n <= 13; n += 1.3) {
        const v = vehicle(kinds[0]!.code, 30, -20, 1, 0);
        const u = outpostLocalToUnit(home, e, n, R);
        v.px = u.x * R;
        v.py = u.y * R;
        v.pz = u.z * R;
        drive(v, 1, 0);
        const min = BASE_HALL.apothemM + HALF + WORKSITE_COLLISION.vehicleRadiusM - 0.02;
        expect(octagon(local(v))).toBeGreaterThan(min);
        const p = local(v);
        drive(v, 40, 1);
        drive(v, 40, -1);
        drive(v, 40, 1, 1);
        expect(Math.hypot(local(v).e - p.e, local(v).n - p.n)).toBeGreaterThan(0.3);
      }
    }
  });

  it("a vehicle saved in a garage wall or corner comes free and can drive out", () => {
    for (const kind of kinds) {
      for (const [f, r] of [
        [-9, 0],
        [-9, 9],
        [-9, -9],
        [-8.9, 8.9],
        [-4, 9],
        [-4, -8.8],
        [0, 9],
        [0, -9],
      ] as const) {
        const s = vehicleYardPoint(f, r);
        const v = vehicle(kind.code, VEHICLE_YARD.eastM, VEHICLE_YARD.northM, yardF.eastM, yardF.northM);
        const u = outpostLocalToUnit(home, s.eastM, s.northM, R);
        v.px = u.x * R;
        v.py = u.y * R;
        v.pz = u.z * R;
        drive(v, 4, 0);
        expectClear(v, WORKSITE_COLLISION.vehicleRadiusM, kind.id);
        const p = local(v);
        drive(v, 200, 1);
        expect(Math.hypot(local(v).e - p.e, local(v).n - p.n)).toBeGreaterThan(6);
      }
    }
  });

  it("drives into each garage bay, stops at the back wall, and backs out again", () => {
    for (const kind of kinds) {
      const front = kind.handling!.def.probeForwardM[0]!;
      for (const bay of VEHICLE_YARD.bays) {
        const s = vehicleYardPoint(8, bay.r);
        const v = vehicle(kind.code, s.eastM, s.northM, -yardF.eastM, -yardF.northM);
        drive(v, 300, 1, 0, true);
        const inside = yardOf(local(v));
        const back = -VEHICLE_YARD.garageDepthM + HALF;
        expect(inside.f - Math.max(front, WORKSITE_COLLISION.vehicleRadiusM)).toBeGreaterThan(back - 0.05);
        expect(inside.f).toBeLessThan(bay.f + 1);
        expect(Math.abs(inside.r - bay.r)).toBeLessThan(0.1);
        drive(v, 300, -1);
        expect(yardOf(local(v)).f).toBeGreaterThan(3);
      }
    }
  });

  it("turning on the spot anywhere in the garage never traps a vehicle or pushes it through a wall", () => {
    for (const kind of kinds) {
      for (const bay of VEHICLE_YARD.bays) {
        const s = vehicleYardPoint(bay.f, bay.r);
        const v = vehicle(kind.code, s.eastM, s.northM, -yardF.eastM, -yardF.northM);
        for (let t = 0; t < 500; t++) {
          drive(v, 1, 0.4, t % 100 < 60 ? 1 : -1);
          expectClear(v, WORKSITE_COLLISION.vehicleRadiusM, kind.id);
        }
        const p = local(v);
        drive(v, 60, 1);
        const q = local(v);
        drive(v, 60, -1);
        const moved = Math.max(Math.hypot(q.e - p.e, q.n - p.n), Math.hypot(local(v).e - q.e, local(v).n - q.n));
        expect(moved).toBeGreaterThan(1);
      }
    }
  });

  it("no vehicle or avatar can cross a wall in one step at its top speed", () => {
    let worst = 0;
    for (const k of kinds) {
      const v = vehicle(k.code, 40, -30, 1, 0);
      for (let l = 0; l < v.levels.length; l++) v.levels[l] = k.lineCodes.includes(l) ? 3 : 0;
      worst = Math.max(worst, k.cruiseMps * 2.5 * v.stats.boostMult * 1.5 * cfg.dt);
    }
    expect(worst).toBeLessThan(HALF + WORKSITE_COLLISION.vehicleRadiusM + 1);
    const fall = 24; // m/s: the sub-step cap holds up to here
    expect((fall * cfg.dt) / cfg.feel.maxSubsteps).toBeLessThan(HALF + AV);
  });
});

describe("Motor Pool at the Vehicle Yard", () => {
  const world = { grid, ground };
  let req = 0;
  const id = (): RequestId => `r${++req}` as RequestId;

  function room(extra: object = {}): MoonRoomSim {
    const sim = makeSim(world, { walletLm: 100_000, ...extra });
    sim.addActor(0, PLAYER);
    return sim;
  }

  function stand(sim: MoonRoomSim, e: number, n: number, de: number, dn: number): void {
    const u = outpostLocalToUnit(home, e, n, R);
    sim.devTeleport(0 as never, u.x, u.y, u.z);
    const a = sim.avatar(0 as never) as AvatarState;
    const l = Math.hypot(de, dn);
    a.fx = (frame.east.x * de + frame.north.x * dn) / l;
    a.fy = (frame.east.y * de + frame.north.y * dn) / l;
    a.fz = (frame.east.z * de + frame.north.z * dn) / l;
  }

  const summon = (sim: MoonRoomSim): { ok: boolean; code?: string } =>
    sim.applyVehicleIntent(0 as never, { kind: "vehicle_summon", requestId: id() }) as never;
  const store = (sim: MoonRoomSim): { ok: boolean; code?: string } =>
    sim.applyVehicleIntent(0 as never, { kind: "vehicle_store", requestId: id() }) as never;
  const buy = (sim: MoonRoomSim, itemId: string): boolean =>
    sim.applyIntent(0 as never, { kind: "purchase", requestId: id(), itemId })?.ok === true;

  it("is the yard centre with world content and on the worksite ground (server rooms), else the spawn point", () => {
    expect(shell.motorPool).toEqual(vehicleYardDirection(WORLD_CONTENT, R));
    for (const extra of [{ worldContent: WORLD_CONTENT }, {}]) {
      const sim = room(extra);
      expect(buy(sim, "vehicle.trundle")).toBe(true);
      expect(summon(sim)).toMatchObject({ ok: false, code: "not_at_motor_pool" });
      stand(sim, VEHICLE_YARD.eastM, VEHICLE_YARD.northM, -30, -26);
      expect(summon(sim).ok).toBe(true);
    }
    const plain = makeSim(flatWorld(), { walletLm: 100_000 });
    plain.addActor(0, PLAYER);
    expect(buy(plain, "vehicle.trundle")).toBe(true);
    expect(summon(plain).ok).toBe(true);
  });

  it("calls out clear of every wall, on the caller's side, from the kiosk and around each bay, whatever the facing", () => {
    const spots = [
      vehicleYardPoint(VEHICLE_YARD.kiosk.f, VEHICLE_YARD.kiosk.r),
      vehicleYardPoint(-4, 8.2),
      vehicleYardPoint(-4, 9.8),
      vehicleYardPoint(-10, 0),
      ...VEHICLE_YARD.bays.flatMap((b) => [2, b.f, -8.2].map((f) => vehicleYardPoint(f, b.r))),
    ];
    for (const kindId of ["vehicle.trundle", "vehicle.behemoth"]) {
      const sim = room({ vehicleIds: ["vehicle.trundle", "vehicle.behemoth"], walletLm: 50_000_000 });
      expect(buy(sim, kindId)).toBe(true);
      for (const s of spots) {
        for (let k = 0; k < 8; k++) {
          stand(sim, s.eastM, s.northM, Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4));
          const a = sim.avatar(0 as never) as AvatarState;
          const from = local(a);
          expect(summon(sim)).toMatchObject({ ok: true });
          const v = sim.vehicles.store.vehicles.find((x) => x.active)!;
          expectClear(v, WORKSITE_COLLISION.vehicleRadiusM, kindId);
          const p = local(v);
          const why = `${kindId} from ${from.e.toFixed(1)} ${from.n.toFixed(1)} facing ${k}`;
          expect(shell.crosses(new Float64Array([a.px, a.py, a.pz]), new Float64Array([v.px, v.py, v.pz])), why).toBe(
            false,
          );
          // It stays put: nothing pushes it any more.
          sim.step(cfg.dt);
          expect(Math.hypot(local(v).e - p.e, local(v).n - p.n), why).toBeLessThan(0.05);
          expect(store(sim)).toMatchObject({ ok: true });
        }
      }
    }
  });

  it("stores a vehicle parked in any bay, loaded or not; its dust and cargo come back with the next call", () => {
    const sim = room({ worldContent: WORLD_CONTENT });
    expect(buy(sim, "vehicle.trundle")).toBe(true);
    for (const b of VEHICLE_YARD.bays) {
      const p = vehicleYardPoint(b.f + 1, b.r);
      stand(sim, p.eastM, p.northM, -yardF.eastM, -yardF.northM);
      expect(summon(sim).ok).toBe(true);
      const v = sim.vehicles.store.vehicles.find((x) => x.active)!;
      v.hopperGrams = 500;
      v.cargoGrams[0] = 3000;
      v.cargoCount[0] = 3;
      v.cargoUnits = 1;
      v.cargoLoad = 3;
      const wallet = sim.wallet;
      expect(store(sim)).toMatchObject({ ok: true });
      expect(v.active).toBe(false);
      expect(sim.wallet).toBe(wallet);
      expect(sim.vehicles.hopperCarry[0]).toBe(500);
      expect(sim.vehicles.cargoCarry[0]).toBe(3000);
      // Survives a save / restore as the owner's carry.
      const back = room({ worldContent: WORLD_CONTENT });
      expect(back.restoreCheckpoint(sim.captureCheckpoint()).ok).toBe(true);
      expect(back.vehicles.hopperCarry[0]).toBe(500);
      expect(back.vehicles.cargoCarry[0]).toBe(3000);
      expect(summon(sim).ok).toBe(true);
      const again = sim.vehicles.store.vehicles.find((x) => x.active)!;
      expect(again.hopperGrams).toBe(500);
      // Cargo goes back aboard as far as this vehicle holds it; the rest waits (conserved either way).
      expect(again.cargoGrams.reduce((s, g) => s + g, 0) + sim.vehicles.cargoCarry[0]!).toBe(3000);
      expect(sim.vehicles.hopperCarry[0]).toBe(0);
      sim.vehicles.cargoCarry[0] = 0;
      again.hopperGrams = 0;
      again.cargoGrams.fill(0);
      again.cargoCount.fill(0);
      again.cargoUnits = again.cargoLoad = 0;
      expect(store(sim).ok).toBe(true);
    }
  });

  it("an old save with the player and a vehicle inside new walls loads and both come free", () => {
    const sim = room();
    expect(buy(sim, "vehicle.trundle")).toBe(true);
    stand(sim, VEHICLE_YARD.eastM, VEHICLE_YARD.northM, -30, -26);
    expect(summon(sim).ok).toBe(true);
    const put = (p: { px: number; py: number; pz: number }, e: number, n: number): void => {
      const u = outpostLocalToUnit(home, e, n, R);
      p.px = u.x * R;
      p.py = u.y * R;
      p.pz = u.z * R;
    };
    put(sim.avatar(0 as never) as AvatarState, 8.5, 8.5); // in the north-east wall
    put(
      sim.vehicles.store.vehicles.find((x) => x.active)!,
      3,
      4,
    ); // on the HQ floor
    const ck = sim.captureCheckpoint();
    const back = room();
    expect(back.restoreCheckpoint(ck).ok).toBe(true);
    for (let t = 0; t < 4; t++) back.step(cfg.dt);
    expectClear(back.avatar(0 as never) as AvatarState, AV, "restored avatar");
    const v = back.vehicles.store.vehicles.find((x) => x.active);
    if (v) expect(octagon(local(v))).toBeGreaterThan(BASE_HALL.apothemM + HALF + 1.4);
  });
});

describe("determinism", () => {
  it("two shells agree bit for bit and an untouched body stays untouched", () => {
    const other = new BaseShell(home, R);
    const a = new Float64Array(SHELL_STATE);
    const b = new Float64Array(SHELL_STATE);
    let hit = 0;
    for (let k = 0; k < 4000; k++) {
      const u = outpostLocalToUnit(home, Math.sin(k * 12.9898) * 45, Math.sin(k * 78.233) * 45, R);
      const r = R + Math.abs(Math.sin(k * 3.7)) * 9;
      a.set([u.x * r, u.y * r, u.z * r, Math.sin(k) * 5, 0.3, Math.cos(k) * 5, AV, 0, TALL, 0, 0, 0, 0, 0]);
      b.set(a);
      const before = Array.from(a);
      const n = shell.resolveAvatar(a);
      expect(other.resolveAvatar(b)).toBe(n);
      expect(Array.from(b)).toEqual(Array.from(a));
      if (n === 0) expect(Array.from(a)).toEqual(before);
      else hit++;
    }
    expect(hit).toBeGreaterThan(50);
  });
});
