import type { PlotGrid } from "@moon-cleanup/shared";
import { describe, expect, it } from "vitest";
import {
  GLOBE_CHUNK_FULL,
  GLOBE_CHUNK_UNKNOWN,
  SurveyGlobeBuilder,
  globeSitesOf,
  type SurveyGlobeSiteDef,
  type SurveyGlobeSource,
} from "./survey-readout";

// A tiny fake grid: 4 chunks of 10 plots each; every plot of chunk c points along one axis, so chunk centres are exact.
const AXES: readonly [number, number, number][] = [
  [0, 1, 0],
  [1, 0, 0],
  [0, 0, 1],
  [0, -1, 0],
];
const PER = 10;
function fakeGrid(): PlotGrid {
  return {
    count: AXES.length * PER,
    params: { chunkCount: AXES.length },
    chunkOf: (id: number) => Math.floor(id / PER),
    centerDirection: (id: number) => {
      const a = AXES[Math.floor(id / PER)]!;
      return { x: a[0], y: a[1], z: a[2] };
    },
  } as unknown as PlotGrid;
}

const SITES: readonly SurveyGlobeSiteDef[] = globeSitesOf(
  ["outpost.boreal", "outpost.meridian"],
  [0, 1, 0, 1, 0, 0],
  [0, 1, 0, 1, 0, 0],
  [true, false],
);

function source(over: Partial<SurveyGlobeSource> = {}): SurveyGlobeSource & { states: Int8Array; at: number[] } {
  const states = new Int8Array(AXES.length * PER); // all Grimy
  const at = [0, 1000, 0];
  return {
    grid: fakeGrid(),
    moonRadiusM: 1000,
    plotState: (id) => states[id]!,
    pos: (out) => {
      out.x = at[0]!;
      out.y = at[1]!;
      out.z = at[2]!;
      return true;
    },
    sites: SITES,
    discovered: (id) => id === "outpost.boreal",
    outpostHereM: 30,
    relayHereM: 10,
    relayFeeLm: 25,
    relayWindupS: 4,
    states,
    at,
    ...over,
  };
}

describe("globeSitesOf", () => {
  it("lists every outpost and only the Relay Pads that exist", () => {
    expect(SITES.map((s) => `${s.kind}:${s.outpostId}`)).toEqual([
      "outpost:outpost.boreal",
      "relay_pad:outpost.boreal",
      "outpost:outpost.meridian",
    ]);
    expect(SITES[2]!.dir).toEqual([1, 0, 0]);
  });
});

describe("SurveyGlobeBuilder", () => {
  it("publishes chunk centres, cleaned share and sites on the first build", () => {
    const src = source();
    for (let i = 0; i < PER; i++) src.states[i] = 2; // chunk 0 all Polished
    for (let i = PER; i < PER + 5; i++) src.states[i] = 3; // chunk 1 half Empty
    const feed = new SurveyGlobeBuilder().build(src)!;
    expect(feed).not.toBeNull();
    expect(feed.version).toBe(1);
    expect(Array.from(feed.chunkClean)).toEqual([GLOBE_CHUNK_FULL, GLOBE_CHUNK_FULL / 2, 0, 0]);
    expect(Array.from(feed.chunkDirs.slice(3, 6))).toEqual([1, 0, 0]);
    expect(feed.cleanPct).toBe(37.5);
    expect(feed.player).toEqual([0, 1, 0]);
    expect(feed.relayFeeLm).toBe(25);
    expect(feed.relayWindupS).toBe(4);
    const [home, relay, far] = feed.sites;
    expect(home).toMatchObject({ key: "outpost:outpost.boreal", discovered: true, here: true, distanceM: 0 });
    expect(relay).toMatchObject({ key: "relay_pad:outpost.boreal", kind: "relay_pad", here: true });
    expect(far!.discovered).toBe(false);
    expect(far!.here).toBe(false);
    expect(far!.distanceM).toBeCloseTo((Math.PI / 2) * 1000, 6);
  });

  it("returns null while nothing the Globe shows changed", () => {
    const src = source();
    const b = new SurveyGlobeBuilder();
    expect(b.build(src)).not.toBeNull();
    expect(b.build(src)).toBeNull();
    expect(b.build(src)).toBeNull();
  });

  it("republishes after cleaning, a visit or a move, with a fresh chunk copy and a higher version", () => {
    const src = source();
    const b = new SurveyGlobeBuilder();
    const first = b.build(src)!;
    src.states[2 * PER] = 2;
    const cleaned = b.build(src)!;
    expect(cleaned.version).toBe(2);
    expect(cleaned.chunkClean[2]).toBe(GLOBE_CHUNK_FULL / 10);
    expect(first.chunkClean[2]).toBe(0); // published feeds never change afterwards
    expect(cleaned.chunkDirs).toBe(first.chunkDirs); // centres are shared
    src.at[0] = 1000;
    src.at[1] = 0;
    const moved = b.build(src)!;
    expect(moved.sites[2]!.here).toBe(true);
    expect(moved.sites[0]!.here).toBe(false);
  });

  it("marks chunks with no known plot state as unknown", () => {
    const src = source({ plotState: () => -1 });
    const feed = new SurveyGlobeBuilder().build(src)!;
    expect(Array.from(feed.chunkClean)).toEqual(new Array(AXES.length).fill(GLOBE_CHUNK_UNKNOWN));
    expect(feed.cleanPct).toBeNull();
  });

  it("reports no player or distances before the first pose", () => {
    const feed = new SurveyGlobeBuilder().build(source({ pos: () => false }))!;
    expect(feed.player).toBeNull();
    expect(feed.sites.every((s) => s.distanceM === null && s.bearingDeg === null && !s.here)).toBe(true);
  });

  it("rescans after reset (a new host)", () => {
    const src = source();
    const b = new SurveyGlobeBuilder();
    b.build(src);
    expect(b.build(src)).toBeNull();
    b.reset();
    const again = b.build(src)!;
    expect(again).not.toBeNull();
    expect(again.version).toBe(2);
  });
});
