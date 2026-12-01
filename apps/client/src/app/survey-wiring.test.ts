import type { PlotGrid, RoomHost, RoomHostService } from "@moon-cleanup/shared";
import { describe, expect, it, vi } from "vitest";
import type { SurveyGlobeSource } from "../sim-host/survey-readout";
import { installSurveyWiring } from "./survey-wiring";

function globeSource(): SurveyGlobeSource {
  return {
    grid: {
      count: 2,
      params: { chunkCount: 1 },
      chunkOf: () => 0,
      centerDirection: () => ({ x: 0, y: 1, z: 0 }),
    } as unknown as PlotGrid,
    moonRadiusM: 1000,
    plotState: () => 2,
    pos: () => false,
    sites: [],
    discovered: () => false,
    outpostHereM: 30,
    relayHereM: 10,
    relayFeeLm: 0,
    relayWindupS: 4,
  };
}

function harness(globeVisible: { v: boolean }) {
  let tick: (() => void) | null = null;
  const roomHost = {
    current: null as RoomHost | null,
    onChange: () => () => undefined,
  } as unknown as RoomHostService;
  const src = globeSource(); // one cached source, like boot.ts
  const source = vi.fn(() => src);
  const setGlobeReadout = vi.fn();
  const off = installSurveyWiring({
    roomHost,
    setSurveyReadout: () => undefined,
    isOpen: () => globeVisible.v,
    globeSource: source,
    setGlobeReadout,
    globeVisible: () => globeVisible.v,
    setInterval: (fn) => {
      tick = fn;
      return 1;
    },
    clearInterval: () => undefined,
  });
  return { tick: () => tick?.(), source, setGlobeReadout, off };
}

describe("installSurveyWiring Survey Globe feed", () => {
  it("never builds the Globe while it is not on screen", () => {
    const vis = { v: false };
    const h = harness(vis);
    h.tick();
    h.tick();
    expect(h.source).not.toHaveBeenCalled();
    expect(h.setGlobeReadout).not.toHaveBeenCalled();
    h.off();
  });

  it("feeds the Globe while visible and only on change", () => {
    const vis = { v: true };
    const h = harness(vis);
    h.tick();
    expect(h.setGlobeReadout).toHaveBeenCalledTimes(1);
    const feed = h.setGlobeReadout.mock.calls[0]![0] as { cleanPct: number; chunkClean: Uint8Array };
    expect(feed.cleanPct).toBe(100);
    h.tick();
    expect(h.setGlobeReadout).toHaveBeenCalledTimes(1);
    vis.v = false;
    h.tick();
    expect(h.source).toHaveBeenCalledTimes(2);
    h.off();
  });
});
