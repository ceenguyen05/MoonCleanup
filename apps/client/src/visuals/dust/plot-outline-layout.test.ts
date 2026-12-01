import { describe, expect, it } from "vitest";
import { PlotState, type PlotId } from "@moon-cleanup/shared";
import { scenarioGrid } from "./verify/scenario";
import { Texture } from "three/webgpu";
import {
  BASE_HALL,
  VEHICLE_YARD,
  WORLD_CONTENT,
  insideBaseHall,
  outpostFrame,
  outpostLocalToUnit,
  vehicleYardForward,
} from "@moon-cleanup/game-data";
import { DustFlatLookup, FLAT_LOOKUP_MAX_PLOTS, NO_TILE_CLEAN, NO_TILE_DUST, noTileShade } from "./flat-lookup";
import { FloorMask, baseFloorPolygons } from "./plot-footprints";
import { PlotOutlines } from "./plot-outlines";
import { DUST_TILE_PRESETS, DustTileAtlas, type DustLedgerView } from "./tile-atlas";
import { DustReplayBatch } from "./replay-batch";
import { ScatterLayout } from "./scatter-layout";
import { sphereDrop } from "../lookdev/cap-geometry";
import {
  OUTLINE_INSET_M,
  OUTLINE_LIFT_M,
  OUTLINE_LINE_STRIDE,
  OUTLINE_MAX_PLOTS,
  OUTLINE_NO_SWEEP,
  OUTLINE_RADIUS_M,
  OUTLINE_STATE_STRIDE,
  OutlineKind,
  PIP_BLOCKS,
  PIP_COUNT,
  PIP_STRIDE,
  PatchFrame,
  PlotOutlineBuild,
  PlotOutlineLayout,
  PlotOutlineStates,
  hexCorners,
  outlineKind,
  outlineProgress,
  plotCorners,
  remainingBlocks,
} from "./plot-outline-layout";

const grid = scenarioGrid();
const R = grid.params.radiusM;
const SITE = 81_666;

function build(site: number, relief: { heightAt(x: number, y: number, z: number): number } | null): PlotOutlineBuild {
  const out = new PlotOutlineBuild();
  const layout = new PlotOutlineLayout(grid, relief);
  layout.begin(site, out);
  layout.step(Number.POSITIVE_INFINITY, () => 0);
  return out;
}

describe("plot outline geometry", () => {
  it("puts the corners where three plots meet: equally far from the plot and both neighbours", () => {
    const corners = new Float64Array(18);
    const c = grid.centers;
    for (const plot of [SITE, 0, 1234, 163_840, 99_999]) {
      const n = plotCorners(grid, plot, corners);
      expect(n).toBe(grid.neighborCount(plot as PlotId));
      const nb = grid.neighbors(plot as PlotId);
      for (let k = 0; k < n; k++) {
        const dot = (id: number): number =>
          corners[k * 3]! * c[id * 3]! + corners[k * 3 + 1]! * c[id * 3 + 1]! + corners[k * 3 + 2]! * c[id * 3 + 2]!;
        expect(dot(plot)).toBeCloseTo(dot(nb[k]!), 12);
        expect(dot(plot)).toBeCloseTo(dot(nb[(k + 1) % n]!), 12);
      }
    }
  });

  it("maps both ways between the patch and the sphere, with the site at the origin", () => {
    const frame = new PatchFrame(grid, null);
    frame.setSite(SITE);
    const c = grid.centers;
    frame.project(c[SITE * 3]!, c[SITE * 3 + 1]!, c[SITE * 3 + 2]!);
    expect(Math.hypot(frame.x, frame.z)).toBeLessThan(1e-9);
    const u = { x: 0, y: 0, z: 0 };
    frame.unproject(31.5, -47.25, u);
    frame.project(u.x, u.y, u.z);
    expect(frame.x).toBeCloseTo(31.5, 8);
    expect(frame.z).toBeCloseTo(-47.25, 8);
  });

  it("lists every plot near the site once, and every line point lies inside its own plot by the inset", () => {
    const b = build(SITE, null);
    expect(b.count).toBeGreaterThan(100);
    expect(b.count).toBeLessThan(OUTLINE_MAX_PLOTS);
    expect(b.count).toBeLessThan(FLAT_LOOKUP_MAX_PLOTS);
    expect(new Set(b.plots.subarray(0, b.count)).size).toBe(b.count);
    const c = grid.centers;
    const cos = Math.cos(OUTLINE_RADIUS_M / R);
    const at = (p: number): number =>
      c[p * 3]! * c[SITE * 3]! + c[p * 3 + 1]! * c[SITE * 3 + 1]! + c[p * 3 + 2]! * c[SITE * 3 + 2]!;
    let inside = 0;
    for (let p = 0; p < grid.count; p++) if (at(p) >= cos) inside++;
    expect(b.count).toBe(inside);

    const frame = new PatchFrame(grid, null);
    frame.setSite(SITE);
    const u = { x: 0, y: 0, z: 0 };
    for (let v = 0; v < b.vertices; v += 2) {
      const plot = b.plots[b.line[v * OUTLINE_LINE_STRIDE + 2]!]!;
      const x = b.position[v * 3]!;
      const z = b.position[v * 3 + 2]!;
      frame.unproject(x, z, u);
      expect(grid.plotAt(u as never)).toBe(plot);
      expect(b.position[v * 3 + 1]!).toBeCloseTo(sphereDrop(Math.hypot(x, z), R) + OUTLINE_LIFT_M, 4);
    }
    expect(b.indexCount % 6).toBe(0);
    for (let i = 0; i < b.indexCount; i++) expect(b.indices[i]!).toBeLessThan(b.vertices);
  });

  it("insets a border by about the same distance on every edge (cells are slightly irregular)", () => {
    const frame = new PatchFrame(grid, null);
    frame.setSite(SITE);
    const s = new Float64Array(18);
    const ax = new Float64Array(6);
    const az = new Float64Array(6);
    const bx = new Float64Array(6);
    const bz = new Float64Array(6);
    const n = hexCorners(grid, frame, SITE, 0, s, ax, az);
    hexCorners(grid, frame, SITE, OUTLINE_INSET_M, s, bx, bz);
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n;
      const dx = ax[j]! - ax[k]!;
      const dz = az[j]! - az[k]!;
      const d = Math.abs((bx[k]! - ax[k]!) * dz - (bz[k]! - az[k]!) * dx) / Math.hypot(dx, dz);
      expect(d).toBeGreaterThan(OUTLINE_INSET_M * 0.8);
      expect(d).toBeLessThan(OUTLINE_INSET_M * 1.2);
    }
  });

  it("runs the perimeter share from 0 to 1 once round every plot", () => {
    const b = build(SITE, null);
    const min = new Float64Array(b.count).fill(9);
    const max = new Float64Array(b.count).fill(-9);
    for (let v = 0; v < b.vertices; v++) {
      const slot = b.line[v * OUTLINE_LINE_STRIDE + 2]!;
      const at = b.line[v * OUTLINE_LINE_STRIDE]!;
      min[slot] = Math.min(min[slot]!, at);
      max[slot] = Math.max(max[slot]!, at);
    }
    for (let k = 0; k < b.count; k++) {
      expect(min[k]!).toBe(0);
      expect(max[k]!).toBeCloseTo(1, 6);
    }
  });

  it("knows the plot on the other side of every edge", () => {
    const b = build(SITE, null);
    const frame = new PatchFrame(grid, null);
    frame.setSite(SITE);
    const u = { x: 0, y: 0, z: 0 };
    const c = grid.centers;
    let checked = 0;
    for (let v = 0; v + 2 < b.vertices; v += 2) {
      const slot = b.line[v * OUTLINE_LINE_STRIDE + 2]!;
      const other = b.line[v * OUTLINE_LINE_STRIDE + 3]!;
      if (other < 0 || b.line[(v + 2) * OUTLINE_LINE_STRIDE + 3] !== other) continue;
      // Edge midpoint, moved outwards past the border: it lies in the neighbour.
      const plot = b.plots[slot]!;
      frame.project(c[plot * 3]!, c[plot * 3 + 1]!, c[plot * 3 + 2]!);
      const cx = frame.x;
      const cz = frame.z;
      const mx = (b.position[v * 3]! + b.position[(v + 2) * 3]!) / 2;
      const mz = (b.position[v * 3 + 2]! + b.position[(v + 2) * 3 + 2]!) / 2;
      frame.unproject(cx + (mx - cx) * 1.1, cz + (mz - cz) * 1.1, u);
      expect(grid.plotAt(u as never)).toBe(b.plots[other]!);
      checked++;
    }
    expect(checked).toBeGreaterThan(300);
  });

  it("follows the crater relief: more segments and the sim's heights on edges that cross it", () => {
    const layout = new ScatterLayout(grid);
    const relief = layout.relief;
    // A plot under the first landmark crater's rim.
    const L = relief.landmarks;
    const a = (L[9]! * 1.0) / R;
    const rim = { x: L[0]! + L[3]! * a, y: L[1]! + L[4]! * a, z: L[2]! + L[5]! * a };
    const len = Math.hypot(rim.x, rim.y, rim.z);
    const site = grid.plotAtXYZ(rim.x / len, rim.y / len, rim.z / len);
    const flat = build(site, null);
    const b = build(site, relief);
    expect(b.vertices).toBeGreaterThan(flat.vertices);
    const frame = new PatchFrame(grid, relief);
    frame.setSite(site);
    let raised = 0;
    for (let v = 0; v < b.vertices; v += 2) {
      const x = b.position[v * 3]!;
      const z = b.position[v * 3 + 2]!;
      const h = frame.reliefAt(x, z);
      if (h > 0.3) raised++;
      expect(b.position[v * 3 + 1]!).toBeCloseTo(frame.groundAt(x, z) + OUTLINE_LIFT_M, 2);
    }
    expect(raised).toBeGreaterThan(5);
  });

  it("builds the same lines in frame slices as in one go", () => {
    const whole = build(SITE, null);
    const sliced = new PlotOutlineBuild();
    const layout = new PlotOutlineLayout(grid, null);
    layout.begin(SITE, sliced);
    let slices = 1;
    let t = 0;
    while (!layout.step(1, () => (t += 2))) slices++;
    expect(slices).toBe(whole.count);
    expect(sliced.vertices).toBe(whole.vertices);
    expect(sliced.position).toEqual(whole.position);
    expect(sliced.indices).toEqual(whole.indices);
  });
});

describe("plot outlines and built floors", () => {
  const outpost = WORLD_CONTENT.outposts.find((o) => o.id === BASE_HALL.outpostId)!;
  const floors = baseFloorPolygons(R);
  const home = grid.plotAt(outpostLocalToUnit(outpost, 0, 0, R) as never);
  const u = { x: 0, y: 0, z: 0 };
  const f = outpostFrame(outpost);
  const fwd = vehicleYardForward();

  /** Render (x, z) of `frame` -> metres east / north of the Assay Counter. */
  function local(frame: PatchFrame, x: number, z: number): [number, number] {
    frame.unproject(x, z, u);
    const k = R / (u.x * f.up.x + u.y * f.up.y + u.z * f.up.z);
    return [
      k * (u.x * f.east.x + u.y * f.east.y + u.z * f.east.z),
      k * (u.x * f.north.x + u.y * f.north.y + u.z * f.north.z),
    ];
  }

  function inGarage(e: number, n: number): boolean {
    const de = e - VEHICLE_YARD.eastM;
    const dn = n - VEHICLE_YARD.northM;
    const along = de * fwd.eastM + dn * fwd.northM;
    const right = de * fwd.northM - dn * fwd.eastM;
    return along < 0 && along > -VEHICLE_YARD.garageDepthM && Math.abs(right) < VEHICLE_YARD.garageHalfWidthM;
  }

  function buildHere(site: number, polygons: readonly Float64Array[]): PlotOutlineBuild {
    const out = new PlotOutlineBuild();
    const layout = new PlotOutlineLayout(grid, null, polygons);
    layout.begin(site, out);
    layout.step(Number.POSITIVE_INFINITY, () => 0);
    return out;
  }

  it("draws no border inside CleanUp Crew HQ or the Vehicle Yard, and keeps the rest", () => {
    for (const site of [home, grid.plotAt(outpostLocalToUnit(outpost, 40, 30, R) as never)]) {
      const bare = buildHere(site, []);
      const b = buildHere(site, floors);
      const frame = new PatchFrame(grid, null, floors);
      frame.setSite(site);
      expect(frame.floors!.active).toBe(floors.length);
      const count = (x: PlotOutlineBuild): number => {
        let inside = 0;
        // Walk the drawn segments (not only their ends).
        for (let i = 0; i < x.indexCount; i += 6) {
          const a = x.indices[i]!;
          const c = x.indices[i + 2]!;
          for (let t = 0; t <= 10; t++) {
            const px = x.position[a * 3]! + ((x.position[c * 3]! - x.position[a * 3]!) * t) / 10;
            const pz = x.position[a * 3 + 2]! + ((x.position[c * 3 + 2]! - x.position[a * 3 + 2]!) * t) / 10;
            const [e, n] = local(frame, px, pz);
            if (insideBaseHall(e, n) || inGarage(e, n)) inside++;
          }
        }
        return inside;
      };
      expect(count(bare)).toBeGreaterThan(50);
      expect(count(b)).toBe(0);
      expect(b.count).toBe(bare.count);
      expect(b.vertices).toBeGreaterThan(bare.vertices * 0.85);
    }
  });

  it("draws no line at all for the plot under the hall", () => {
    const b = buildHere(home, floors);
    const slots = new Set<number>();
    for (let v = 0; v < b.vertices; v++) slots.add(b.line[v * OUTLINE_LINE_STRIDE + 2]!);
    const slot = Array.from(b.plots.subarray(0, b.count)).indexOf(home);
    expect(slots.has(slot)).toBe(false);
    expect(slots.size).toBeGreaterThan(b.count - 4);
  });

  it("is deterministic and leaves patches away from the home outpost alone", () => {
    const a = buildHere(home, floors);
    const b = buildHere(home, floors);
    expect(b.position).toEqual(a.position);
    expect(b.indices).toEqual(a.indices);
    const far = grid.plotAt(outpostLocalToUnit(outpost, 900, -700, R) as never);
    expect(buildHere(far, floors).position).toEqual(buildHere(far, []).position);
  });

  it("cuts a segment at every floor it crosses and measures the distance to the nearest", () => {
    // Two squares on the frame's own plane.
    const square = (cx: number): Float64Array =>
      Float64Array.from([cx - 1, -1, 0, cx + 1, -1, 0, cx + 1, 1, 0, cx - 1, 1, 0]);
    const at = { x: 0, z: 0 };
    const mask = new FloorMask([square(5), square(2.5)]);
    mask.setFrame((x, y) => {
      at.x = x;
      at.z = y;
      return true;
    }, at);
    expect(mask.outside(0, 0, 10, 0)).toBe(3);
    expect(Array.from(mask.runs.subarray(0, 6)).map((x) => Math.round(x * 1e6) / 1e6)).toEqual([
      0, 0.15, 0.35, 0.4, 0.6, 1,
    ]);
    expect(mask.outside(4.5, 0, 5.5, 0.5)).toBe(0);
    expect(mask.outside(0, 3, 10, 3)).toBe(1);
    expect(mask.distance(5, 0)).toBeCloseTo(-1, 9);
    expect(mask.distance(8, 0)).toBeCloseTo(2, 9);
  });

  it("shows nothing for a plot without dust, and leaves its dusty neighbour's border whole", () => {
    const led: DustLedgerView = {
      state: new Uint8Array(grid.count),
      frac: new Uint8Array(grid.count).fill(255),
      slotOf: new Int32Array(grid.count).fill(-1),
      levelOf: new Uint8Array(grid.count).fill(5),
      texels: new Uint8Array(0),
      log: null,
    };
    led.state[SITE] = PlotState.Empty;
    led.levelOf[SITE] = 0;
    const atlas = new DustTileAtlas(grid, led, DUST_TILE_PRESETS.low);
    const lookup = new DustFlatLookup(grid, atlas, new Texture(), SITE, led);
    const o = new PlotOutlines({
      grid,
      ledger: led,
      relief: null,
      lookup,
      atlasTexture: new Texture(),
      layout: atlas.layout,
      preset: "low",
    });
    o.commit(SITE);
    o.update(0.016, SITE, true);
    expect(o.states.kindOf(o.states.slotOf(SITE))).toBe(OutlineKind.None);
    // No glow and no posts (both hang on the rim gain), and the neighbours' lines do not step back.
    expect(o.info()).toMatchObject({ current: SITE, focus: 0, rim: 0, yields: 0, remaining: 0 });
    const neighbour = grid.neighbors(SITE as PlotId)[0]!;
    expect(o.states.kindOf(o.states.slotOf(neighbour))).toBe(OutlineKind.Dusty);
    o.update(0.016, neighbour, true);
    expect(o.info()).toMatchObject({ current: neighbour, focus: 1, yields: 1 });
    o.dispose();
  });

  it("has no outline for a plot without dust (state or level)", () => {
    const lv = new PlotOutlineStates();
    lv.reset(Int32Array.of(0), 1, { state: Uint8Array.of(PlotState.Grimy), levelOf: Uint8Array.of(0) });
    expect(lv.kindOf(0)).toBe(OutlineKind.None);
    const s = new PlotOutlineStates();
    const v = { state: Uint8Array.of(PlotState.Empty), frac: Uint8Array.of(0) };
    s.reset(Int32Array.of(0), 1, v);
    expect(s.kindOf(0)).toBe(OutlineKind.None);
  });
});

describe("plot outline states", () => {
  it("reads kind and progress from the ledger bytes", () => {
    expect(outlineKind(PlotState.Grimy, 255)).toBe(OutlineKind.Dusty);
    expect(outlineKind(PlotState.Grimy, 254)).toBe(OutlineKind.Progress);
    expect(outlineKind(PlotState.Opened, 120)).toBe(OutlineKind.Progress);
    expect(outlineKind(PlotState.Polished, 0)).toBe(OutlineKind.Done);
    expect(outlineKind(PlotState.Empty, 0)).toBe(OutlineKind.None);
    expect(outlineProgress(PlotState.Opened, 51)).toBeCloseTo(0.8, 6);
    // Only a Polished plot closes the ring.
    expect(outlineProgress(PlotState.Opened, 0)).toBeLessThan(0.99);
    expect(outlineProgress(PlotState.Polished, 0)).toBe(1);
  });

  const view = (): { state: Uint8Array; frac: Uint8Array } => ({
    state: new Uint8Array(8).fill(PlotState.Grimy),
    frac: new Uint8Array(8).fill(255),
  });

  it("changes only what changed, and reports it", () => {
    const s = new PlotOutlineStates();
    const v = view();
    s.reset(Int32Array.of(5, 2), 2, v);
    expect(s.update(v, 1, true)).toBe(false);
    v.state[2] = PlotState.Opened;
    v.frac[2] = 100;
    expect(s.update(v, 1, true)).toBe(true);
    expect(s.kindOf(0)).toBe(OutlineKind.Dusty);
    expect(s.kindOf(1)).toBe(OutlineKind.Progress);
    expect(s.progressOf(1)).toBeCloseTo(1 - 100 / 255, 6);
    expect(s.update(v, 1, true)).toBe(false);
    expect(s.slotOf(2)).toBe(1);
    expect(s.slotOf(7)).toBe(-1);
  });

  it("plays the completion sweep for a plot that was nearly done, not for a restore and not with reduce motion", () => {
    const at = (s: PlotOutlineStates, k: number): number => s.table[k * OUTLINE_STATE_STRIDE + 2]!;
    const s = new PlotOutlineStates();
    const v = view();
    v.state[2] = PlotState.Opened;
    v.frac[2] = 5;
    s.reset(Int32Array.of(5, 2), 2, v);
    v.state[2] = PlotState.Polished;
    v.frac[2] = 0;
    v.state[5] = PlotState.Polished; // a restore: untouched -> Polished at once
    v.frac[5] = 0;
    s.update(v, 12.5, true);
    expect(at(s, 1)).toBe(12.5);
    expect(at(s, 0)).toBe(OUTLINE_NO_SWEEP);
    expect(s.sweeps).toBe(1);
    // The sweep in flight survives a patch re-centre.
    s.reset(Int32Array.of(2, 5), 2, v);
    expect(at(s, 0)).toBe(12.5);
    expect(at(s, 1)).toBe(OUTLINE_NO_SWEEP);

    const still = new PlotOutlineStates();
    const w = view();
    w.state[2] = PlotState.Opened;
    w.frac[2] = 5;
    still.reset(Int32Array.of(2), 1, w);
    w.state[2] = PlotState.Polished;
    w.frac[2] = 0;
    expect(still.update(w, 3, false)).toBe(true);
    expect(at(still, 0)).toBe(OUTLINE_NO_SWEEP);
    expect(still.kindOf(0)).toBe(OutlineKind.Done);
  });

  it("works on a view without remaining fractions (states only)", () => {
    const s = new PlotOutlineStates();
    const v = { state: new Uint8Array(4) };
    s.reset(Int32Array.of(1), 1, v);
    expect(s.kindOf(0)).toBe(OutlineKind.Dusty);
    v.state[1] = PlotState.Opened;
    s.update(v, 0, true);
    expect(s.kindOf(0)).toBe(OutlineKind.Progress);
  });
});

describe("remaining dust blocks", () => {
  it("finds the dusty blocks with their centroid and ignores texels that show clean", () => {
    const texels = new Uint8Array(32 * 32 * 2);
    const base = 1024;
    texels[base + 5 * 32 + 9] = 80; // a = 9, b = 5
    texels[base + 5 * 32 + 10] = 80;
    texels[base + 20 * 32 + 20] = 10; // under a fifth of 80
    const out = new Float64Array(PIP_COUNT * PIP_STRIDE);
    expect(remainingBlocks(texels, base, 32, 80, 800, 12_800, out)).toBe(1);
    const o = (1 * PIP_BLOCKS + 2) * PIP_STRIDE;
    expect(out[o]).toBeCloseTo(10 * 800 - 12_800, 6);
    expect(out[o + 1]).toBeCloseTo(5.5 * 800 - 12_800, 6);
    expect(out[o + 2]).toBeCloseTo(2 / 3, 6);
    // Two 0.8 m texels side by side: 0.8 m along a and 0.4 m along b from their centre.
    expect(out[o + 3]).toBeCloseTo(Math.hypot(800, 400), 6);
    let weights = 0;
    for (let i = 0; i < PIP_COUNT; i++) if (out[i * PIP_STRIDE + 2]! > 0) weights++;
    expect(weights).toBe(1);
  });
});

describe("plots without a tile", () => {
  it("shades Polished, Empty and mostly clean plots clean, everything else as dust", () => {
    const state = Uint8Array.of(
      PlotState.Grimy,
      PlotState.Opened,
      PlotState.Polished,
      PlotState.Empty,
      PlotState.Opened,
    );
    const frac = Uint8Array.of(255, 200, 0, 0, 60);
    const shades = [0, 1, 2, 3, 4].map((p) => noTileShade({ state, frac }, p));
    expect(shades).toEqual([NO_TILE_DUST, NO_TILE_DUST, NO_TILE_CLEAN, NO_TILE_CLEAN, NO_TILE_CLEAN]);
    expect(noTileShade({ state }, 4)).toBe(NO_TILE_DUST);
  });

  const emptyLedger = (): DustLedgerView & { frac: Uint8Array } => ({
    state: new Uint8Array(grid.count),
    frac: new Uint8Array(grid.count).fill(255),
    slotOf: new Int32Array(grid.count).fill(-1),
    levelOf: new Uint8Array(grid.count).fill(5),
    texels: new Uint8Array(0),
    log: null,
  });

  it("shows a Polished plot clean after a reload (no tile left), and follows later changes", () => {
    const led = emptyLedger();
    const atlas = new DustTileAtlas(grid, led, DUST_TILE_PRESETS.low);
    const lookup = new DustFlatLookup(grid, atlas, new Texture(), SITE, led);
    const shadeOf = (plot: number): number => {
      const table = lookup.plotTexture.image.data as Float32Array;
      const at = new Float64Array(3);
      lookup.locate(0, 0, at);
      expect(at[0]).toBe(plot);
      for (let k = 0; k < lookup.plotCount; k++) {
        if (lookup.plotAtIndex(k) === plot) return table[FLAT_LOOKUP_MAX_PLOTS * 4 + k * 4 + 2]!;
      }
      return Number.NaN;
    };
    lookup.sync();
    expect(shadeOf(SITE)).toBe(NO_TILE_DUST);
    led.state[SITE] = PlotState.Polished;
    lookup.sync();
    expect(shadeOf(SITE)).toBe(NO_TILE_CLEAN);
    expect(lookup.tileOf(SITE, new Float64Array(8))).toBe(false);
  });

  it("gives both sides of a clean / dusty border a tile, and clean surroundings none", () => {
    const led = emptyLedger();
    const nb = Array.from(grid.neighbors(SITE as PlotId)) as number[];
    led.state[SITE] = PlotState.Polished;
    for (const q of nb) led.state[q] = PlotState.Empty;
    const atlas = new DustTileAtlas(grid, led, { ...DUST_TILE_PRESETS.low, budgetMs: 1e9 });
    const batch = new DustReplayBatch();
    const c = grid.centers;
    // What each rebuilt tile is told to show at its centre (0 = clean ground, 255 = full dust).
    const shownAtCentre = new Map<number, number>();
    const rebuilt: number[] = [];
    const push = batch.pushResidual.bind(batch);
    batch.pushResidual = (layout, slot) => {
      const base = push(layout, slot);
      rebuilt.push(atlas.plotOfSlot[slot]!, base);
      return base;
    };
    const collect = (): void => {
      for (let k = 0; k < rebuilt.length; k += 2)
        shownAtCentre.set(rebuilt[k]!, batch.ledgerCells[rebuilt[k + 1]! + (16 * 32 + 16) * 4]!);
      rebuilt.length = 0;
    };
    for (let i = 0; i < 80; i++, collect()) atlas.frame(c[SITE * 3]!, c[SITE * 3 + 1]!, c[SITE * 3 + 2]!, batch);
    expect(atlas.slotOfPlot[SITE]).toBe(-1);
    for (const q of nb) expect(atlas.slotOfPlot[q]).toBeGreaterThanOrEqual(0);
    const ring2 = new Set<number>();
    for (const q of nb) for (const r of Array.from(grid.neighbors(q as PlotId))) ring2.add(r as number);
    ring2.delete(SITE);
    for (const q of nb) ring2.delete(q);
    for (const r of ring2) expect(atlas.slotOfPlot[r]).toBeGreaterThanOrEqual(0);
    expect(atlas.tilesResident).toBe(nb.length + ring2.size);
    // Empty ground renders as clean ground; its dusty neighbours as dust.
    for (const q of nb) expect(shownAtCentre.get(q)).toBe(0);
    for (const r of ring2) expect(shownAtCentre.get(r)).toBe(255);
  });
});
