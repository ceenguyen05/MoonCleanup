// The home base against everything that is not a walking player or a driven vehicle (2026-11-24): the Vehicle Yard kiosk
// and lamp posts are solid for avatars only, robots walk round the walls, nothing new is built into the buildings (older
// saves keep theirs), loose pucks bounce off the walls, and the Railshot pod flies high over the roofs.
import { describe, expect, it } from "vitest";
import {
  BASE_HALL,
  baseHallWalls,
  loadGameData,
  outpostFrame,
  outpostLocalToUnit,
  RAIL_PIECES,
  VEHICLE_YARD,
  vehicleYardForward,
  vehicleYardPoint,
  vehicleYardWalls,
  WORKSITE_COLLISION,
  WORLD_CONTENT,
} from "@moon-cleanup/game-data";
import type { RequestId } from "@moon-cleanup/shared";
import {
  AvatarState,
  BuildPreviewReadout,
  CARGO_FLYING,
  CARGO_RESTING,
  CargoStore,
  MoveIntent,
  VehicleIntent,
  VehicleState,
  createSimConfig,
  createWorksiteGround,
  headingBasis,
  placeLooseUnit,
  resolveVehicleTuning,
  spawnAvatar,
  spawnVehicle,
  stepAvatar,
  stepCargo,
  stepVehicle,
  type WorksiteObstacles,
} from "../../src/index";
import { flatWorld, makeSim, PLAYER } from "../support/world";

const data = loadGameData();
const cfg = createSimConfig(data);
const tuning = resolveVehicleTuning(data, cfg);
const R = cfg.moonRadiusM;
const grid = flatWorld().grid;
const ground = createWorksiteGround(grid, R);
const shell = (ground.obstacles as WorksiteObstacles).shell!;
const home = WORLD_CONTENT.outposts.find((o) => o.id === BASE_HALL.outpostId)!;
const frame = outpostFrame(home);
const AV = WORKSITE_COLLISION.avatarRadiusM;
const yf = vehicleYardForward();
const Y = VEHICLE_YARD;

function local(p: { px: number; py: number; pz: number }): { e: number; n: number; h: number } {
  const out = new Float64Array(3);
  shell.toLocal(new Float64Array([p.px, p.py, p.pz]), out);
  return { e: out[0]!, n: out[1]!, h: out[2]! };
}
function yardOf(p: { e: number; n: number }): { f: number; r: number } {
  const de = p.e - Y.eastM;
  const dn = p.n - Y.northM;
  return { f: de * yf.eastM + dn * yf.northM, r: de * yf.northM - dn * yf.eastM };
}
/** Unit direction of yard point (f, r). */
function yardUnit(f: number, r: number): { x: number; y: number; z: number } {
  const p = vehicleYardPoint(f, r);
  return outpostLocalToUnit(home, p.eastM, p.northM, R);
}
/** Local direction (east, north) of yard direction (df, dr). */
function yardDir(df: number, dr: number): [number, number] {
  return [yf.eastM * df + yf.northM * dr, yf.northM * df - yf.eastM * dr];
}

const basis = new Float64Array(9);
const mi = new MoveIntent();
function at(f: number, r: number): AvatarState {
  const a = new AvatarState();
  const u = yardUnit(f, r);
  spawnAvatar(a, cfg, ground, u.x, u.y, u.z);
  return a;
}
function step(a: AvatarState, de: number, dn: number, lope = false): void {
  const l = Math.hypot(de, dn) || 1;
  const wx = (frame.east.x * de + frame.north.x * dn) / l;
  const wy = (frame.east.y * de + frame.north.y * dn) / l;
  const wz = (frame.east.z * de + frame.north.z * dn) / l;
  headingBasis(a, basis);
  const [nx, ny, nz, fx, fy, fz] = basis;
  mi.yaw = 0;
  mi.moveY = wx * fx! + wy * fy! + wz * fz!;
  mi.moveX = wx * (fy! * nz! - fz! * ny!) + wy * (fz! * nx! - fx! * nz!) + wz * (fx! * ny! - fy! * nx!);
  mi.lope = lope;
  stepAvatar(a, mi, cfg, ground);
}

/** Distance of yard point (f, r) outside the kiosk block (negative inside). */
function kioskGap(f: number, r: number): number {
  const k = Y.kioskBox;
  const df = Math.max(k.f0 - f, 0, f - k.f1);
  const dr = Math.max(k.r0 - r, 0, r - k.r1);
  if (df === 0 && dr === 0) return -Math.min(f - k.f0, k.f1 - f, r - k.r0, k.r1 - r);
  return Math.hypot(df, dr);
}

describe("Vehicle Yard kiosk and lamp posts (avatars)", () => {
  it("a walk or lope into the kiosk from any side stops at it, and its customer spot stays reachable", () => {
    const k = Y.kioskBox;
    const cf = (k.f0 + k.f1) / 2;
    const cr = (k.r0 + k.r1) / 2;
    for (const lope of [false, true]) {
      for (let s = 0; s < 16; s++) {
        const ang = (s / 16) * Math.PI * 2;
        const a = at(cf + Math.cos(ang) * 5, cr + Math.sin(ang) * 5);
        const [de, dn] = yardDir(-Math.cos(ang), -Math.sin(ang));
        for (let t = 0; t < 60; t++) {
          step(a, de, dn, lope);
          const y = yardOf(local(a));
          expect(kioskGap(y.f, y.r)).toBeGreaterThan(AV - 0.03);
        }
      }
    }
    // The customer spot: an avatar stands there untouched, and walks to it from the yard.
    const c = at(Y.kiosk.f, Y.kiosk.r);
    step(c, 0, 0);
    const y = yardOf(local(c));
    expect(Math.hypot(y.f - Y.kiosk.f, y.r - Y.kiosk.r)).toBeLessThan(0.01);
    const w = at(Y.kiosk.f + 6, Y.kiosk.r);
    const [de, dn] = yardDir(-1, 0);
    let best = Infinity;
    for (let t = 0; t < 60; t++) {
      step(w, de, dn);
      const p = yardOf(local(w));
      best = Math.min(best, Math.hypot(p.f - Y.kiosk.f, p.r - Y.kiosk.r));
    }
    expect(best).toBeLessThan(Y.kiosk.reachM);
  });

  it("the lamp posts stop a walk into them and slide it past", () => {
    for (const post of Y.lampPosts) {
      for (const side of [1, -1]) {
        const a = at(post.f + 4 * side, post.r + 0.05);
        const [de, dn] = yardDir(-side, 0);
        let passed = false;
        for (let t = 0; t < 80; t++) {
          step(a, de, dn);
          const y = yardOf(local(a));
          expect(Math.hypot(y.f - post.f, y.r - post.r)).toBeGreaterThan(Y.lampPostRadiusM + AV - 0.03);
          if ((y.f - post.f) * side < -1) passed = true;
        }
        expect(passed).toBe(true);
      }
    }
  });

  it("an avatar that starts inside the kiosk or a post comes free", () => {
    const k = Y.kioskBox;
    for (const [f, r] of [
      [(k.f0 + k.f1) / 2, (k.r0 + k.r1) / 2],
      [k.f1 - 0.05, k.r1 - 0.05],
      [Y.lampPosts[0]!.f, Y.lampPosts[0]!.r],
    ] as const) {
      const a = at(f, r);
      for (let t = 0; t < 30; t++) step(a, 0, 0);
      const y = yardOf(local(a));
      expect(kioskGap(y.f, y.r)).toBeGreaterThan(AV - 0.03);
    }
  });

  it("vehicles ignore both: one driven into the kiosk / garage gap always backs out", () => {
    const intent = new VehicleIntent();
    for (const kind of tuning.kinds.filter((x) => x.handling !== null)) {
      for (const [df, dr] of [
        [-1, 0],
        [-1, 0.4],
        [0, 1],
        [-0.7, 0.7],
      ] as const) {
        const v = new VehicleState(tuning.lines.length);
        const u = yardUnit(1.6 - df * 9, -9.5 - dr * 9);
        const [he, hn] = yardDir(df, dr);
        spawnVehicle(
          v,
          tuning,
          cfg,
          ground,
          kind.code,
          0,
          u.x,
          u.y,
          u.z,
          frame.east.x * he + frame.north.x * hn,
          frame.east.y * he + frame.north.y * hn,
          frame.east.z * he + frame.north.z * hn,
        );
        v.driverSlot = 0;
        const drive = (ticks: number, throttle: number): void => {
          for (let t = 0; t < ticks; t++) {
            intent.throttle = throttle;
            intent.steer = 0;
            stepVehicle(v, intent, tuning, cfg, ground);
          }
        };
        drive(160, 1);
        const p = local(v);
        drive(120, -1);
        expect(Math.hypot(local(v).e - p.e, local(v).n - p.n)).toBeGreaterThan(3);
      }
    }
  });
});

describe("robots route round the buildings", () => {
  const io = new Float64Array(9);
  const a = new Float64Array(3);
  const b = new Float64Array(3);
  /** Steps of 1 m to the target (-1: never arrives); `free` first steps may leave a wall the walk starts in. */
  function walk(e0: number, n0: number, e1: number, n1: number, free = 0): number {
    const s = outpostLocalToUnit(home, e0, n0, R);
    const t = outpostLocalToUnit(home, e1, n1, R);
    let x = s.x;
    let y = s.y;
    let z = s.z;
    const stepRad = 1 / R;
    for (let k = 0; k < 400; k++) {
      io[0] = x;
      io[1] = y;
      io[2] = z;
      io[3] = t.x;
      io[4] = t.y;
      io[5] = t.z;
      const routed = shell.route(io);
      const wx = routed ? io[6]! : t.x;
      const wy = routed ? io[7]! : t.y;
      const wz = routed ? io[8]! : t.z;
      const dx = wx - x;
      const dy = wy - y;
      const dz = wz - z;
      const c = Math.hypot(dx, dy, dz);
      a.set([x, y, z]);
      if (c <= stepRad) {
        b.set([wx, wy, wz]);
        x = wx;
        y = wy;
        z = wz;
      } else {
        const l = Math.hypot(x + (dx * stepRad) / c, y + (dy * stepRad) / c, z + (dz * stepRad) / c);
        x = (x + (dx * stepRad) / c) / l;
        y = (y + (dy * stepRad) / c) / l;
        z = (z + (dz * stepRad) / c) / l;
        b.set([x, y, z]);
      }
      if (k >= free) expect(shell.crosses(a, b)).toBe(false);
      if (!routed && c <= stepRad) return k;
    }
    return -1;
  }

  it("every walk between points around, inside and behind the HQ and the garage arrives without crossing a wall", () => {
    const spots: [number, number][] = [
      [0, 0],
      [5, -5],
      [-20, 0],
      [0, 22],
      [22, -3],
      [18, 18],
      [-16, -16],
      [Y.eastM, Y.northM],
    ];
    for (const [f, r] of [
      [-4.6, -5.7],
      [-4.6, 5.7],
      [-12, 0],
      [-12, 12],
      [3, 12],
      [Y.kiosk.f, Y.kiosk.r],
      [-5, -14],
    ] as const) {
      const p = vehicleYardPoint(f, r);
      spots.push([p.eastM, p.northM]);
    }
    let worst = 0;
    for (const [e0, n0] of spots)
      for (const [e1, n1] of spots) {
        if (e0 === e1 && n0 === n1) continue;
        const k = walk(e0, n0, e1, n1);
        expect(k, `${e0},${n0} -> ${e1},${n1}`).toBeGreaterThanOrEqual(0);
        // Detour: steps beyond twice the straight line (waypoints end steps early, walls need a way round).
        worst = Math.max(worst, k - 2 * Math.hypot(e1 - e0, n1 - n0));
      }
    // Never more than one way round a building on top (no back and forth).
    console.log(`MEASURED worst robot detour beyond 2x the straight line: ${worst.toFixed(1)} steps`);
    expect(worst).toBeLessThan(60);
  });

  it("a robot standing in a wall (an older save) walks out of it", () => {
    const w = baseHallWalls()[1]!;
    expect(walk((w.e0 + w.e1) / 2, (w.n0 + w.n1) / 2, 40, -40, 1)).toBeGreaterThan(0);
    const g = vehicleYardWalls()[0]!;
    expect(walk((g.e0 + g.e1) / 2, (g.n0 + g.n1) / 2, 60, 60, 1)).toBeGreaterThan(0);
  });

  it("an Albatross hop over a roof must clear it; far hops and hops beside the base are free", () => {
    const hop = (e0: number, n0: number, e1: number, n1: number): boolean => {
      const s = outpostLocalToUnit(home, e0, n0, R);
      const t = outpostLocalToUnit(home, e1, n1, R);
      io.set([s.x, s.y, s.z, t.x, t.y, t.z, 60, 0.25]);
      return shell.hopClear(io);
    };
    expect(hop(-40, 0, 40, 0)).toBe(true); // 80 m: 20 m apex over the 7.2 m roof
    expect(hop(-14, 0, 14, 0)).toBe(false); // 28 m: 7 m apex, below the roof peak
    expect(hop(0, 0, 0, 40)).toBe(false); // from inside the hall
    expect(hop(-40, -40, -40, 40)).toBe(true); // beside it
    expect(hop(-3000, 0, 3000, 0)).toBe(true);
  });
});

describe("building and rails stay out of the base", () => {
  let req = 0;
  const id = (): RequestId => `r${++req}` as RequestId;
  const world = { grid, ground };
  function room() {
    const sim = makeSim(world, { walletLm: 10_000_000, worldContent: WORLD_CONTENT });
    sim.addActor(0, PLAYER);
    return sim;
  }
  function pose(e: number, n: number): { plot: number; u: number; v: number } {
    const d = outpostLocalToUnit(home, e, n, R);
    const plot = grid.plotAt(d);
    const loc = grid.toPlotLocal(plot, d, { u: 0, v: 0 });
    return { plot, u: Math.round(loc.u / 10), v: Math.round(loc.v / 10) };
  }
  function stand(sim: ReturnType<typeof room>, e: number, n: number): void {
    const u = outpostLocalToUnit(home, e, n, R);
    sim.devTeleport(0 as never, u.x, u.y, u.z);
  }

  it("the footprint test: garage floor, walls and kiosk refuse; the open pad and pieces above the roofs do not", () => {
    const io = new Float64Array(9);
    const test = (e: number, n: number, half: number, under = 0): boolean => {
      const d = outpostLocalToUnit(home, e, n, R);
      io.set([d.x, d.y, d.z, frame.north.x, frame.north.y, frame.north.z, half, half, under]);
      return shell.blocksBuild(io);
    };
    const g = vehicleYardPoint(-4.5, 0);
    const k = vehicleYardPoint(1.5, -11.5);
    const out = vehicleYardPoint(6, 0);
    expect(test(g.eastM, g.northM, 1)).toBe(true);
    expect(test(k.eastM, k.northM, 0.5)).toBe(true);
    expect(test(0, BASE_HALL.apothemM, 0.3)).toBe(true);
    expect(test(0, 0, 1)).toBe(true);
    expect(test(out.eastM, out.northM, 1)).toBe(false);
    expect(test(-30, -30, 2)).toBe(false);
    expect(test(0, 0, 1, 20)).toBe(false);
  });

  it("refuses a rail, a Puck Former and a structure in the garage as no_build_zone; outside it they place", () => {
    const sim = room();
    const g = vehicleYardPoint(-4.5, 0);
    stand(sim, g.eastM, g.northM);
    const place = (pieceId: string, e: number, n: number) => {
      const p = pose(e, n);
      return sim.applyLogisticsIntent(
        0 as never,
        {
          kind: "logistics_place",
          requestId: id(),
          pieceId,
          plotId: p.plot,
          local: [p.u, p.v],
          rot: 0,
        } as never,
      );
    };
    expect(place("piece.glide_rail_straight", g.eastM, g.northM)).toMatchObject({ ok: false, code: "no_build_zone" });
    expect(place("piece.puck_former", g.eastM, g.northM)).toMatchObject({ ok: false, code: "no_build_zone" });
    const wallEnd = vehicleYardPoint(-9, 0); // across the back wall
    expect(place("piece.glide_rail_straight", wallEnd.eastM, wallEnd.northM)).toMatchObject({ ok: false });
    const o = vehicleYardPoint(-18, 20);
    expect(place("piece.glide_rail_straight", o.eastM, o.northM)).toMatchObject({ ok: true });
    // The Assembly Gun preview says the same as the placement.
    const piece = data["build-pieces"].pieces.find((x) => x.tab === "structures")!;
    const pre = new BuildPreviewReadout();
    const p = pose(g.eastM, g.northM);
    sim.buildPreview(0 as never, piece.id, p.plot, p.u, p.v, 0, undefined, false, pre);
    expect(pre).toMatchObject({ valid: false, code: "no_build_zone" });
    const q = vehicleYardPoint(8, 8);
    stand(sim, q.eastM, q.northM);
    const pq = pose(q.eastM, q.northM);
    sim.buildPreview(0 as never, piece.id, pq.plot, pq.u, pq.v, 0, undefined, false, pre);
    expect(pre.code).not.toBe("no_build_zone");
  });

  it("an older save with a rail in the garage still loads it", () => {
    const sim = room();
    const g = vehicleYardPoint(-4.5, 0);
    stand(sim, g.eastM, g.northM);
    const check = sim.logistics.placeBlocked;
    sim.logistics.placeBlocked = null; // as built before the rule
    const p = pose(g.eastM, g.northM);
    const r = sim.applyLogisticsIntent(
      0 as never,
      {
        kind: "logistics_place",
        requestId: id(),
        pieceId: "piece.glide_rail_straight",
        plotId: p.plot,
        local: [p.u, p.v],
        rot: 0,
      } as never,
    );
    expect(r.ok).toBe(true);
    sim.logistics.placeBlocked = check;
    const back = room();
    expect(back.restoreCheckpoint(sim.captureCheckpoint()).ok).toBe(true);
    expect(back.logistics.segCount).toBe(1);
  });
});

describe("loose pucks and the base walls", () => {
  const c = () => new CargoStore(cfg);

  it("a puck thrown at any wall at top speed never ends up through it or in it", () => {
    const walls = [...baseHallWalls(), ...vehicleYardWalls()];
    for (const w of walls) {
      const l = Math.hypot(w.e1 - w.e0, w.n1 - w.n0);
      const ne = -(w.n1 - w.n0) / l;
      const nn = (w.e1 - w.e0) / l;
      for (const side of [1, -1]) {
        const me = (w.e0 + w.e1) / 2 + ((w.e1 - w.e0) / l) * (l > 9 && l < 10 ? 2.6 : 0);
        const mn = (w.n0 + w.n1) / 2 + ((w.n1 - w.n0) / l) * (l > 9 && l < 10 ? 2.6 : 0);
        const store = c();
        const u = outpostLocalToUnit(home, me + ne * 2.5 * side, mn + nn * 2.5 * side, R);
        const i0 = placeLooseUnit(cfg, store, 0, 1000, 1, u.x * R, u.y * R, u.z * R, 0, ground);
        expect(i0).toBeGreaterThan(0);
        const i = store.entityId.indexOf(i0);
        const speed = 20;
        const dx = frame.east.x * -ne * side + frame.north.x * -nn * side;
        const dy = frame.east.y * -ne * side + frame.north.y * -nn * side;
        const dz = frame.east.z * -ne * side + frame.north.z * -nn * side;
        store.px[i] = u.x * (R + 1);
        store.py[i] = u.y * (R + 1);
        store.pz[i] = u.z * (R + 1);
        store.vx[i] = dx * speed + u.x * 2;
        store.vy[i] = dy * speed + u.y * 2;
        store.vz[i] = dz * speed + u.z * 2;
        store.state[i] = CARGO_FLYING;
        for (let t = 0; t < 120; t++) stepCargo(cfg, store, [], ground, t);
        const p = local({ px: store.px[i]!, py: store.py[i]!, pz: store.pz[i]! });
        const d = (p.e - me) * ne * side + (p.n - mn) * nn * side;
        expect(d, `wall ${w.e0.toFixed(1)},${w.n0.toFixed(1)} side ${side}`).toBeGreaterThan(0.3 + 0.2);
      }
    }
  });

  it("a puck saved inside a wall is moved out on restore", () => {
    const sim = makeSim({ grid, ground }, { walletLm: 0, worldContent: WORLD_CONTENT });
    sim.addActor(0, PLAYER);
    const w = vehicleYardWalls()[0]!;
    const u = outpostLocalToUnit(home, (w.e0 + w.e1) / 2, (w.n0 + w.n1) / 2, R);
    expect(placeLooseUnit(cfg, sim.cargo, 0, 800, 1, u.x * R, u.y * R, u.z * R, 0)).toBeGreaterThan(0);
    const back = makeSim({ grid, ground }, { walletLm: 0, worldContent: WORLD_CONTENT });
    back.addActor(0, PLAYER);
    expect(back.restoreCheckpoint(sim.captureCheckpoint()).ok).toBe(true);
    const i = back.cargo.state.indexOf(CARGO_RESTING);
    expect(back.cargo.grams[i]).toBe(800);
    const p = local({ px: back.cargo.px[i]!, py: back.cargo.py[i]!, pz: back.cargo.pz[i]! });
    const l = Math.hypot(w.e1 - w.e0, w.n1 - w.n0);
    const t = Math.max(0, Math.min(l, ((p.e - w.e0) * (w.e1 - w.e0) + (p.n - w.n0) * (w.n1 - w.n0)) / l));
    const dist = Math.hypot(p.e - w.e0 - ((w.e1 - w.e0) * t) / l, p.n - w.n0 - ((w.n1 - w.n0) * t) / l);
    expect(dist).toBeGreaterThan(0.5);
  });
});

describe("Railshot pod", () => {
  it("is far above every roof wherever it passes over the base", () => {
    const tech = RAIL_PIECES.tech;
    const flightRun = (h: number): number => {
      // Height `up` = apex (2 f - f^2) at down-range distance `run` = range f^2.
      const f = Math.sqrt(h / tech.railshotRangeM);
      return tech.railshotApexM * (2 * f - f * f);
    };
    // Anything of the base lies within 60 m of any launcher on the pad.
    expect(flightRun(1)).toBeGreaterThan(BASE_HALL.roofPeakM + 5);
    expect(tech.railshotApexM).toBeGreaterThan(100);
  });
});
