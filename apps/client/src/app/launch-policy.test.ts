import { describe, expect, it } from "vitest";
import {
  GAME_WORKSITE_SCENE_ID,
  wantsTerrainGame,
  gameModuleSearch,
  wantsGameWorksite,
  integratedGpuPreset,
  launchSearch,
  planScene,
  wantsAudio,
  wantsHostDustFeed,
  wantsSoloHost,
  wantsTimestampQueries,
  wantsTitleScreen,
} from "./launch-policy";

describe("wantsSoloHost / wantsAudio", () => {
  it("starts the Solo host for the game launch and the hello world, not for harness scenes or capture", () => {
    for (const search of ["", "?scene=smoke", "?scene=hud-test", "?perf=1"]) expect(wantsSoloHost(search)).toBe(true);
    for (const search of ["?scene=bench", "?scene=s01", "?scene=verify", "?capture=1", "?capture=1&scene=nope"]) {
      expect(wantsSoloHost(search)).toBe(false);
    }
  });
  it("lets ?solo=0|1 override the default", () => {
    expect(wantsSoloHost("?solo=0")).toBe(false);
    expect(wantsSoloHost("?scene=s01&solo=1")).toBe(true);
  });
  it("starts the host for the dust scene (fed by it) unless ?solo=0 or capture", () => {
    expect(wantsSoloHost("?scene=dust")).toBe(true);
    expect(wantsHostDustFeed("?scene=dust")).toBe(true);
    expect(wantsHostDustFeed("?scene=DUST&warm=0")).toBe(true);
    for (const search of ["?scene=dust&solo=0", "?scene=dust&capture=1", "?scene=s01", "", "?solo=1"]) {
      expect(wantsHostDustFeed(search)).toBe(false);
    }
    expect(wantsHostDustFeed("?scene=dust&capture=1&solo=1")).toBe(true);
  });
  it("registers audio unless ?audio=0 or capture mode", () => {
    expect(wantsAudio("")).toBe(true);
    expect(wantsAudio("?scene=s01")).toBe(true);
    expect(wantsAudio("?audio=0")).toBe(false);
    expect(wantsAudio("?capture=1")).toBe(false);
  });
});

describe("planScene", () => {
  it("keeps the smoke mesh for hello world, smoke, hud-test and unknown ids", () => {
    for (const search of ["", "?scene=smoke", "?scene=hud-test", "?scene=nope"]) {
      expect(planScene(search).smokeScene).toBe(true);
    }
  });
  it("hands bench, verify and the visuals scenes their own stage", () => {
    for (const id of ["bench", "verify", "s01", "s02", "s03", "s05", "s06", "typical", "dust", "S01"]) {
      expect(planScene(`?scene=${id}`).smokeScene).toBe(false);
    }
  });
  it("routes S02, S03 and the typical worksite through the visuals module (M0-W3-T08)", () => {
    for (const id of ["s01", "s02", "s03", "typical"]) expect(planScene(`?scene=${id}`).unrouted).toBe(false);
  });
});

describe("default game launch (M1-W3-T05)", () => {
  it("the page with no scene and no ?play=1 is the game worksite; dev scenes and harness lanes are not", () => {
    for (const search of ["", "?perf=1", "?lm=500&perf=1", "?preset=low"]) expect(wantsGameWorksite(search)).toBe(true);
    for (const search of ["?play=1", "?scene=dust", "?scene=moon", "?scene=smoke", "?solo=0", "?capture=1"]) {
      expect(wantsGameWorksite(search)).toBe(false);
    }
  });
  it("hands the modules the worksite scene, keeping every other param", () => {
    const out = new URLSearchParams(gameModuleSearch("?perf=1&preset=low"));
    expect(out.get("scene")).toBe(GAME_WORKSITE_SCENE_ID);
    expect(out.get("perf")).toBe("1");
    expect(out.get("preset")).toBe("low");
    expect(planScene(gameModuleSearch("")).smokeScene).toBe(false);
  });
});

describe("wantsTimestampQueries", () => {
  const base = { perfEnabled: true, search: "", hasNavigatorGpu: true };
  it("asks only for the WebGPU path", () => {
    expect(wantsTimestampQueries(base)).toBe(true);
    expect(wantsTimestampQueries({ ...base, search: "?backend=webgl2" })).toBe(false);
    expect(wantsTimestampQueries({ ...base, hasNavigatorGpu: false })).toBe(false);
    expect(wantsTimestampQueries({ ...base, perfEnabled: false })).toBe(false);
  });
});

describe("integratedGpuPreset", () => {
  it("drops an integrated GPU to Low unless the choice is explicit", () => {
    expect(integratedGpuPreset({ gpuClass: "integrated", current: "medium", explicit: false })).toBe("low");
    expect(integratedGpuPreset({ gpuClass: "integrated", current: "high", explicit: false })).toBe("low");
    expect(integratedGpuPreset({ gpuClass: "integrated", current: "low", explicit: false })).toBeNull();
    expect(integratedGpuPreset({ gpuClass: "integrated", current: "high", explicit: true })).toBeNull();
    expect(integratedGpuPreset({ gpuClass: "discrete", current: "high", explicit: false })).toBeNull();
    expect(integratedGpuPreset({ gpuClass: "unknown", current: "medium", explicit: false })).toBeNull();
  });
});

describe("launchSearch (security review N8)", () => {
  const crafted = "?scene=bench&terrainBase=https://attacker.example/&terrain=https://attacker.example/&perf=1";
  it("drops terrainBase and terrain in production builds and keeps every other param", () => {
    const out = new URLSearchParams(launchSearch(crafted, true));
    expect(out.has("terrainBase")).toBe(false);
    expect(out.has("terrain")).toBe(false);
    expect(out.get("scene")).toBe("bench");
    expect(out.get("perf")).toBe("1");
    expect(launchSearch("?terrain=x", true)).toBe("");
  });
  it("passes the search through unchanged in dev builds or when nothing is removed", () => {
    expect(launchSearch(crafted, false)).toBe(crafted);
    expect(launchSearch("?scene=s01&preset=low", true)).toBe("?scene=s01&preset=low");
    expect(launchSearch("", true)).toBe("");
  });
});

it("terrain requires an explicit game opt-in; lookdev moon owns its scene without a solo host", () => {
  for (const search of [
    "",
    "?ground=flat",
    "?ground=terrain&capture=1",
    "?ground=terrain&solo=0",
    "?ground=terrain&scene=dust",
    "?ground=terrain&play=1",
  ])
    expect(wantsTerrainGame(search)).toBe(false);
  expect(wantsTerrainGame("?ground=terrain")).toBe(true);
  expect(planScene(gameModuleSearch("?ground=terrain", true)).smokeScene).toBe(false);
  expect(wantsSoloHost("?scene=moon")).toBe(false);
});

describe("wantsTitleScreen", () => {
  it("shows on the default game launch for a person, not for automation", () => {
    expect(wantsTitleScreen("", false)).toBe(true);
    expect(wantsTitleScreen("?perf=1", false)).toBe(true);
    expect(wantsTitleScreen("", true)).toBe(false);
  });
  it("title=1 forces it, title=0 skips it", () => {
    expect(wantsTitleScreen("?title=1", true)).toBe(true);
    expect(wantsTitleScreen("?title=0", false)).toBe(false);
  });
  it("never shows outside the game launch (dev scenes, play=1, capture, solo=0)", () => {
    for (const search of ["?scene=bench", "?scene=dust", "?play=1", "?capture=1", "?solo=0"])
      expect(wantsTitleScreen(search + "&title=1", false)).toBe(false);
  });
});
