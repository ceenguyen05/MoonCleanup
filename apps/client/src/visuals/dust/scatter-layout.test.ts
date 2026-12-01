import { describe, expect, it } from "vitest";
import { Matrix4, Vector3 } from "three/webgpu";
import { WORLD_CONTENT, latLonToUnit, outpostLocalToUnit } from "@moon-cleanup/game-data";
import type { PlotId } from "@moon-cleanup/shared";
import { scenarioGrid } from "./verify/scenario";
import { SCATTER_LAYERS, ScatterBuild, ScatterLayout } from "./scatter-layout";
import { SCATTER_RULES, WORKSITE_ROUTES } from "./scatter-rules";
import { sphereDrop } from "../lookdev/cap-geometry";
import { beaconGeometry, crateGeometry, lampGeometry, markerGeometry, scatterRockGeometry } from "./scatter";

const grid = scenarioGrid();
const layout = new ScatterLayout(grid);
const R = grid.params.radiusM;
const boreal = WORLD_CONTENT.outposts.find((o) => o.home)!;

/** Plot at an east / north offset (m) from Boreal's pad centre. */
function plotNearBoreal(eastM: number, northM: number): number {
  return grid.plotAt(outpostLocalToUnit(boreal, eastM, northM, R) as never);
}

function snapshot(b: ScatterBuild): string {
  return SCATTER_LAYERS.map((id) => `${id}:${b.layers[id].count}`).join(",") + `,relief:${b.reliefIndexCount}`;
}

describe("worksite scatter layout", () => {
  it("is deterministic for a site", () => {
    const site = plotNearBoreal(120, -60);
    const a = layout.build(site, new ScatterBuild());
    const b = layout.build(site, new ScatterBuild());
    expect(snapshot(a)).toBe(snapshot(b));
    expect(Array.from(a.layers.boulders.matrices.subarray(0, 64))).toEqual(
      Array.from(b.layers.boulders.matrices.subarray(0, 64)),
    );
  });

  it("builds the same result in frame slices as in one go", () => {
    const site = plotNearBoreal(-150, 20);
    const whole = layout.build(site, new ScatterBuild());
    const sliced = new ScatterBuild();
    layout.begin(site, sliced);
    let slices = 0;
    // A zero budget still does one unit of work per call.
    while (!layout.step(0)) slices++;
    expect(slices).toBeGreaterThan(10);
    expect(layout.jobDone).toBe(true);
    expect(snapshot(sliced)).toBe(snapshot(whole));
    expect(Array.from(sliced.reliefPositions.subarray(0, 300))).toEqual(
      Array.from(whole.reliefPositions.subarray(0, 300)),
    );
  });

  it("dresses the home worksite: rocks, craters, stakes, beacons, crates", () => {
    const b = layout.build(plotNearBoreal(40, -40), new ScatterBuild());
    expect(b.layers.pebbles.count).toBeGreaterThan(80);
    expect(b.layers.boulders.count).toBeGreaterThan(20);
    expect(b.layers.markers.count).toBeGreaterThan(30);
    expect(b.layers.crates.count).toBeGreaterThan(8);
    expect(b.craters).toBeGreaterThan(4);
    // The frontier is rougher than the compound edge.
    const far = layout.build(plotNearBoreal(420, -300), new ScatterBuild());
    expect(far.layers.boulders.count).toBeGreaterThan(b.layers.boulders.count);
  });

  it("keeps the triangle budget modest", () => {
    const per = {
      pebbles: scatterRockGeometry(311, 0),
      cobbles: scatterRockGeometry(2207, 0),
      boulders: scatterRockGeometry(4391, 1),
      tors: scatterRockGeometry(9007, 2),
      markers: markerGeometry(),
      crates: crateGeometry(),
      lamps: lampGeometry(),
      beacons: beaconGeometry(),
    };
    let worst = 0;
    for (const [e, n] of [
      [40, -40],
      [150, 98],
      [140, -170],
      [-200, 30],
      [420, -300],
    ] as const) {
      const b = layout.build(plotNearBoreal(e, n), new ScatterBuild());
      let tris = b.reliefIndexCount / 3;
      for (const id of SCATTER_LAYERS) {
        const g = per[id];
        tris += (b.layers[id].count * (g.index?.count ?? g.getAttribute("position").count)) / 3;
      }
      worst = Math.max(worst, tris);
    }
    for (const g of Object.values(per)) g.dispose();
    expect(worst).toBeLessThan(95_000);
  });

  it("keeps procedural rocks off the outpost pad and the haul routes", () => {
    const site = plotNearBoreal(60, 40);
    const b = layout.build(site, new ScatterBuild());
    // Render space -> world: invert the site's gnomonic frame (as PlotFrameMapper).
    const c = { x: 0, y: 0, z: 0 };
    const pu = { x: 0, y: 0, z: 0 };
    const pv = { x: 0, y: 0, z: 0 };
    grid.fromPlotLocal(site as PlotId, 0, 0, c);
    grid.fromPlotLocal(site as PlotId, 1000, 0, pu);
    grid.fromPlotLocal(site as PlotId, 0, 1000, pv);
    const cv = new Vector3(c.x, c.y, c.z);
    const e = new Vector3(pu.x - c.x, pu.y - c.y, pu.z - c.z).normalize();
    const t = new Vector3(pv.x - c.x, pv.y - c.y, pv.z - c.z).normalize();
    const pad = latLonToUnit(boreal.latDeg, boreal.lonDeg);
    const m = new Matrix4();
    const p = new Vector3();
    const routePts = WORKSITE_ROUTES.filter((r) => r.outpost === boreal.id).flatMap((r) => {
      const out: Vector3[] = [];
      for (let i = 0; i + 1 < r.points.length; i++) {
        const [e0, n0] = r.points[i]!;
        const [e1, n1] = r.points[i + 1]!;
        for (let s = 0; s <= 1; s += 0.02) {
          const u = outpostLocalToUnit(boreal, e0 + (e1 - e0) * s, n0 + (n1 - n0) * s, R);
          out.push(new Vector3(u.x, u.y, u.z));
        }
      }
      return out;
    });
    const buf = b.layers.boulders;
    let checked = 0;
    for (let i = 0; i < buf.count; i++) {
      m.fromArray(buf.matrices, i * 16);
      p.setFromMatrixPosition(m);
      const world = cv
        .clone()
        .addScaledVector(e, p.x / R)
        .addScaledVector(t, -p.z / R)
        .normalize();
      const padM = Math.acos(Math.min(1, world.x * pad.x + world.y * pad.y + world.z * pad.z)) * R;
      // Authored boulders (landmarks) are exempt from the pad rule but none sit near the pad.
      expect(padM).toBeGreaterThan(SCATTER_RULES.boulders.outpostClearM - 1);
      const routeM = Math.min(...routePts.map((q) => Math.acos(Math.min(1, q.dot(world))) * R));
      expect(routeM).toBeGreaterThan(SCATTER_RULES.routeClearM - 2.5);
      checked++;
    }
    expect(checked).toBeGreaterThan(5);
  });

  it("anchors rocks to the world, not to the patch site", () => {
    // The same boulder appears in builds of two neighbouring sites at the same world position.
    const s1 = plotNearBoreal(150, 0);
    const s2 = plotNearBoreal(175, 10);
    const toWorld = (site: number, b: ScatterBuild): Vector3[] => {
      const c = { x: 0, y: 0, z: 0 };
      const pu = { x: 0, y: 0, z: 0 };
      const pv = { x: 0, y: 0, z: 0 };
      grid.fromPlotLocal(site as PlotId, 0, 0, c);
      grid.fromPlotLocal(site as PlotId, 1000, 0, pu);
      grid.fromPlotLocal(site as PlotId, 0, 1000, pv);
      const cv = new Vector3(c.x, c.y, c.z);
      const e = new Vector3(pu.x - c.x, pu.y - c.y, pu.z - c.z).normalize();
      const t = new Vector3(pv.x - c.x, pv.y - c.y, pv.z - c.z).normalize();
      const m = new Matrix4();
      const p = new Vector3();
      const out: Vector3[] = [];
      for (let i = 0; i < b.layers.boulders.count; i++) {
        m.fromArray(b.layers.boulders.matrices, i * 16);
        p.setFromMatrixPosition(m);
        out.push(
          cv
            .clone()
            .addScaledVector(e, p.x / R)
            .addScaledVector(t, -p.z / R)
            .normalize(),
        );
      }
      return out;
    };
    const a = toWorld(s1, layout.build(s1, new ScatterBuild()));
    const b = toWorld(s2, layout.build(s2, new ScatterBuild()));
    let matched = 0;
    for (const p of a) {
      const best = Math.min(...b.map((q) => p.distanceTo(q) * R));
      if (best < 0.25) matched++;
    }
    expect(matched).toBeGreaterThan(a.length * 0.5);
  });

  // Real sim relief (2026-11-20): the drawn crater rims are the ground the sim walks on. For a grid of points, the visible
  // surface (max of the cap and every relief triangle over the point) minus the cap must equal the sim's H.
  it("draws the relief the sim walks on (sim H == drawn surface within 5 cm)", () => {
    const cases: readonly (readonly [number, number, number])[] = [
      // Old Basin (landmark crater, 2.4 m crest) from a site on the West Trail end.
      [-200, 32, 75],
      // Frontier: small rimmed craters.
      [260, -160, 95],
      [-120, 160, 95],
    ];
    let compared = 0;
    let onRelief = 0;
    let worst = 0;
    let smallSeen = 0;
    for (const [east, north, halfM] of cases) {
      const b = layout.build(plotNearBoreal(east, north), new ScatterBuild());
      smallSeen += b.craters;
      const pos = b.reliefPositions;
      const idx = b.reliefIndices;
      // Bucket triangles by 2 m cells of their xz bounds.
      const cell = 2;
      const buckets = new Map<number, number[]>();
      const key = (i: number, j: number): number => (i + 4096) * 8192 + (j + 4096);
      for (let t = 0; t < b.reliefIndexCount; t += 3) {
        let x0 = Infinity;
        let x1 = -Infinity;
        let z0 = Infinity;
        let z1 = -Infinity;
        for (let k = 0; k < 3; k++) {
          const v = idx[t + k]!;
          x0 = Math.min(x0, pos[v * 3]!);
          x1 = Math.max(x1, pos[v * 3]!);
          z0 = Math.min(z0, pos[v * 3 + 2]!);
          z1 = Math.max(z1, pos[v * 3 + 2]!);
        }
        for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i++) {
          for (let j = Math.floor(z0 / cell); j <= Math.floor(z1 / cell); j++) {
            const kk = key(i, j);
            let list = buckets.get(kk);
            if (list === undefined) buckets.set(kk, (list = []));
            list.push(t);
          }
        }
      }
      const meshAt = (x: number, z: number): number => {
        let best = -Infinity;
        for (const t of buckets.get(key(Math.floor(x / cell), Math.floor(z / cell))) ?? []) {
          const a = idx[t]! * 3;
          const bb = idx[t + 1]! * 3;
          const c = idx[t + 2]! * 3;
          const ax = pos[a]!;
          const az = pos[a + 2]!;
          const v0x = pos[bb]! - ax;
          const v0z = pos[bb + 2]! - az;
          const v1x = pos[c]! - ax;
          const v1z = pos[c + 2]! - az;
          const px = x - ax;
          const pz = z - az;
          const den = v0x * v1z - v1x * v0z;
          if (Math.abs(den) < 1e-12) continue;
          const u = (px * v1z - v1x * pz) / den;
          const w = (v0x * pz - px * v0z) / den;
          if (u < -1e-9 || w < -1e-9 || u + w > 1 + 1e-9) continue;
          const y = pos[a + 1]! + u * (pos[bb + 1]! - pos[a + 1]!) + w * (pos[c + 1]! - pos[a + 1]!);
          best = Math.max(best, y);
        }
        return best;
      };
      for (let x = -halfM; x <= halfM; x += 0.61) {
        for (let z = -halfM; z <= halfM; z += 0.61) {
          const drop = sphereDrop(Math.hypot(x, z), R);
          const drawn = Math.max(0, meshAt(x, z) - drop);
          const sim = layout.reliefAt(x, z);
          worst = Math.max(worst, Math.abs(drawn - sim));
          compared++;
          if (sim > 0.05) onRelief++;
        }
      }
    }
    expect(compared).toBeGreaterThan(40_000);
    expect(onRelief).toBeGreaterThan(3_000);
    expect(smallSeen).toBeGreaterThan(5);
    expect(worst).toBeLessThan(0.05);
  });
});
