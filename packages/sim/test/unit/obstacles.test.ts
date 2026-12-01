// Static obstacles (2026-11-20): worksite plan determinism, push-out, slide, jump-over, no-trap on pads / routes, and
// host parity (two independently built grounds with different cache histories step bit-identically).
import { describe, expect, it } from "vitest";
import { loadGameData, WORKSITE_COLLISION } from "@moon-cleanup/game-data";
import {
  AvatarState,
  BOULDER_STRIDE,
  MoveIntent,
  OBSTACLE_STRIDE,
  WorksiteObstacles,
  WorksitePlan,
  createSimConfig,
  createWorksiteGround,
  resolveObstacles,
  spawnAvatar,
  stepAvatar,
  type SimGround,
  type SimObstacles,
} from "../../src/index";
import { flatWorld } from "../support/world";

const cfg = createSimConfig(loadGameData());
const R = cfg.moonRadiusM;

/** One synthetic collider at a unit direction. */
class OneRock implements SimObstacles {
  readonly avatarRadiusM = WORKSITE_COLLISION.avatarRadiusM;
  readonly vehicleRadiusM = WORKSITE_COLLISION.vehicleRadiusM;
  readonly candidates = new Float64Array(OBSTACLE_STRIDE);
  constructor(x: number, y: number, z: number, radiusM: number, heightM: number) {
    const l = Math.hypot(x, y, z);
    this.candidates.set([x / l, y / l, z / l, radiusM, heightM]);
  }
  gather(): number {
    return 1;
  }
}

/** Avatar at (1, 0, 0) R: frame north = +Y, east = -Z. A rock `northM` north and `eastM` east of it. */
function rockGround(northM: number, eastM: number, radiusM: number, heightM = 2): SimGround {
  return { heightAtXYZ: () => 0, obstacles: new OneRock(1, northM / R, -eastM / R, radiusM, heightM) };
}

function tangentDistanceM(a: AvatarState, c: Float64Array): number {
  const l = Math.hypot(a.px, a.py, a.pz);
  return Math.hypot(a.px / l - c[0]!, a.py / l - c[1]!, a.pz / l - c[2]!) * l;
}

function walkNorth(ground: SimGround, ticks: number, lope = false): AvatarState[] {
  const a = new AvatarState();
  spawnAvatar(a, cfg, ground, 1, 0, 0);
  const mi = new MoveIntent();
  mi.moveY = 1;
  mi.lope = lope;
  const out: AvatarState[] = [];
  for (let t = 0; t < ticks; t++) {
    stepAvatar(a, mi, cfg, ground);
    out.push(Object.assign(new AvatarState(), a));
  }
  return out;
}

describe("worksite plan (shared by sim obstacles and client scatter)", () => {
  it("is deterministic: statics and per-plot boulders repeat exactly", () => {
    const grid = flatWorld().grid;
    const a = new WorksitePlan(R, grid.count);
    const b = new WorksitePlan(R, grid.count);
    expect(a.statics.length).toBeGreaterThan(50);
    expect(JSON.stringify(a.statics)).toBe(JSON.stringify(b.statics));
    const oa = new Float64Array(a.maxBouldersPerPlot * BOULDER_STRIDE);
    const ob = new Float64Array(a.maxBouldersPerPlot * BOULDER_STRIDE);
    let total = 0;
    for (let p = 0; p < grid.count; p += 997) {
      const na = a.plotBoulders(grid, p, oa);
      const nb = b.plotBoulders(grid, p, ob);
      expect(na).toBe(nb);
      expect(Array.from(oa.subarray(0, na * BOULDER_STRIDE))).toEqual(Array.from(ob.subarray(0, nb * BOULDER_STRIDE)));
      total += na;
    }
    expect(total).toBeGreaterThan(0);
  });
});

describe("obstacle push-out", () => {
  it("stops a walker at the rock surface (never inside)", () => {
    const ground = rockGround(3, 0, 1);
    const c = ground.obstacles!.candidates;
    const minD = 1 + WORKSITE_COLLISION.avatarRadiusM;
    for (const s of walkNorth(ground, 80)) expect(tangentDistanceM(s, c)).toBeGreaterThan(minD - 0.01);
  });

  it("pushes a body that starts inside out the shortest way", () => {
    const ground = rockGround(0.3, 0, 1);
    const a = new AvatarState();
    spawnAvatar(a, cfg, ground, 1, 0, 0);
    stepAvatar(a, new MoveIntent(), cfg, ground);
    const c = ground.obstacles!.candidates;
    expect(tangentDistanceM(a, c)).toBeGreaterThan(1 + WORKSITE_COLLISION.avatarRadiusM - 0.01);
    // Shortest way: away from the rock (south, -Y), not sideways.
    expect(a.py).toBeLessThan(0);
    expect(Math.abs(a.pz)).toBeLessThan(0.05);
  });

  it("slides along a rock hit off-centre (loping keeps going past it)", () => {
    const ground = rockGround(4, 0.4, 1);
    const states = walkNorth(ground, 120, true);
    const last = states[states.length - 1]!;
    // Past the rock to the north and deflected west (+Z), never stuck behind it.
    expect(last.py).toBeGreaterThan(8);
    expect(last.pz).toBeGreaterThan(0.3);
    const c = ground.obstacles!.candidates;
    for (const s of states) expect(tangentDistanceM(s, c)).toBeGreaterThan(1 + WORKSITE_COLLISION.avatarRadiusM - 0.01);
  });

  it("lets a body above the rock top pass and removes only the inward velocity", () => {
    const rock = new OneRock(1, 0, 0, 1, 0.8);
    const st = new Float64Array([R, 0.5, 0, 0, 2, 0, 0.4, 1.0]);
    expect(resolveObstacles(st, rock.candidates, 1)).toBe(0);
    st[7] = 0;
    st[3] = 0;
    st[4] = -2;
    st[5] = 1;
    expect(resolveObstacles(st, rock.candidates, 1)).toBe(1);
    expect(Math.hypot(st[1]!, st[2]!)).toBeCloseTo(1.4, 6);
    expect(st[4]).toBeCloseTo(0, 5);
    expect(st[5]).toBeCloseTo(1, 5);
  });
});

describe("worksite obstacles never trap", () => {
  const grid = flatWorld().grid;
  const ground = createWorksiteGround(grid, R);
  const obs = ground.obstacles as WorksiteObstacles;
  const plan = obs.plan;
  const io = new Float64Array(4);

  /** Colliders overlapping a body of `bodyM` at unit (x, y, z). */
  function overlaps(x: number, y: number, z: number, bodyM: number): number {
    io[0] = x * R;
    io[1] = y * R;
    io[2] = z * R;
    io[3] = bodyM;
    const n = obs.gather(io);
    let hits = 0;
    for (let k = 0; k < n; k++) {
      const o = k * OBSTACLE_STRIDE;
      const d = Math.hypot(x - obs.candidates[o]!, y - obs.candidates[o + 1]!, z - obs.candidates[o + 2]!) * R;
      if (d < obs.candidates[o + 3]! + bodyM) hits++;
    }
    return hits;
  }

  it("has colliders out on the worksite", () => {
    let near = 0;
    for (const o of plan.outposts) {
      for (let k = 0; k < 64; k++) {
        const a = (k / 64) * Math.PI * 2;
        for (let r = 80; r <= 240; r += 6) {
          const e = { x: -Math.sin(a), y: 0, z: Math.cos(a) };
          const x = o.x + (e.x * r) / R;
          const y = o.y + (e.y * r) / R + (Math.abs(o.y) > 0.9 ? 0 : 0);
          const z = o.z + (e.z * r) / R;
          const l = Math.hypot(x, y, z);
          near += overlaps(x / l, y / l, z / l, 2);
        }
      }
    }
    expect(near).toBeGreaterThan(0);
  });

  it("keeps the pad centre, the pad and its stake ring free of rock colliders", () => {
    const o = plan.outposts[0]!;
    expect(overlaps(o.x, o.y, o.z, WORKSITE_COLLISION.vehicleRadiusM)).toBe(0);
    // Tangent axes at the pad.
    const ref = Math.abs(o.y) > 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    const d = ref.x * o.x + ref.y * o.y + ref.z * o.z;
    let ex = ref.x - d * o.x;
    let ey = ref.y - d * o.y;
    let ez = ref.z - d * o.z;
    const el = Math.hypot(ex, ey, ez);
    ex /= el;
    ey /= el;
    ez /= el;
    const nx = o.y * ez - o.z * ey;
    const ny = o.z * ex - o.x * ez;
    const nz = o.x * ey - o.y * ex;
    let blocked = 0;
    let samples = 0;
    for (let r = 0; r <= o.padM + 3; r += 3) {
      for (let k = 0; k < 48; k++) {
        const a = (k / 48) * Math.PI * 2;
        const ce = (Math.cos(a) * r) / R;
        const cn = (Math.sin(a) * r) / R;
        const x = o.x + ex * ce + nx * cn;
        const y = o.y + ey * ce + ny * cn;
        const z = o.z + ez * ce + nz * cn;
        const l = Math.hypot(x, y, z);
        samples++;
        blocked += overlaps(x / l, y / l, z / l, WORKSITE_COLLISION.avatarRadiusM) > 0 ? 1 : 0;
      }
    }
    // Only the authored crate stacks and the home base (walls, counters) stand on the pad: a small, bounded share of it.
    expect(blocked / samples).toBeLessThan(0.045);
  });

  it("keeps every haul-route centre line passable for the Trundle", () => {
    const s = plan.routeSamples;
    expect(s.length).toBeGreaterThan(0);
    for (let i = 0; i < s.length; i += 3) {
      expect(overlaps(s[i]!, s[i + 1]!, s[i + 2]!, WORKSITE_COLLISION.vehicleRadiusM)).toBe(0);
    }
  });
});

describe("host parity", () => {
  it("two independently built worksite grounds step bit-identically (cache history independent)", () => {
    const grid = flatWorld().grid;
    const g1 = createWorksiteGround(grid, R);
    const g2 = createWorksiteGround(grid, R);
    // Churn g2's plot cache first.
    const io = new Float64Array([0, 0, 0, 3]);
    for (let p = 0; p < 4000; p += 7) {
      const c = grid.center(p as never);
      io[0] = c.x;
      io[1] = c.y;
      io[2] = c.z;
      g2.obstacles!.gather(io);
    }
    // Start out on the Boreal frontier (near the boulder garden) and wander.
    const plan = (g1.obstacles as WorksiteObstacles).plan;
    const o = plan.outposts[0]!;
    const run = (g: SimGround): number[] => {
      const a = new AvatarState();
      spawnAvatar(a, cfg, g, o.x + 0.06, o.y, o.z + 0.01);
      const mi = new MoveIntent();
      const trace: number[] = [];
      for (let t = 0; t < 600; t++) {
        mi.moveY = 1;
        mi.moveX = Math.sin(t * 0.05);
        mi.yaw = (t * 97) & 0xffff;
        mi.lope = (t & 64) !== 0;
        stepAvatar(a, mi, cfg, g);
        trace.push(a.px, a.py, a.pz, a.vx, a.vy, a.vz);
      }
      return trace;
    };
    expect(run(g2)).toEqual(run(g1));
  });
});
