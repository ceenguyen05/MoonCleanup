import { describe, expect, it, vi } from "vitest";
import { EMPTY_TRAVEL_READOUT, type TravelReadout } from "../travel/travel-model";
import {
  EMPTY_GLOBE_READOUT,
  deriveFlyTo,
  flyToRefusal,
  inspectorRows,
  projectGlobe,
  requestFlyTo,
  siteName,
  surfaceRoute,
  viewCentredOn,
  type GlobeReadout,
  type GlobeSite,
} from "./globe-model";
import { createSurveyStore } from "./survey-store";

const site = (over: Partial<GlobeSite> = {}): GlobeSite => ({
  key: "relay_pad:outpost.meridian",
  outpostId: "outpost.meridian",
  kind: "relay_pad",
  dir: [1, 0, 0],
  discovered: true,
  here: false,
  distanceM: 3100,
  bearingDeg: 90,
  ...over,
});

const travel = (over: Partial<TravelReadout> = {}): TravelReadout => ({
  ...EMPTY_TRAVEL_READOUT,
  atRelayPad: true,
  ...over,
});

const readout = (over: Partial<GlobeReadout> = {}): GlobeReadout => ({
  ...EMPTY_GLOBE_READOUT,
  version: 3,
  relayFeeLm: 25,
  relayWindupS: 4,
  sites: [
    site({ key: "relay_pad:outpost.boreal", outpostId: "outpost.boreal", here: true }),
    site(),
    site({ key: "relay_pad:outpost.tycho", outpostId: "outpost.tycho", discovered: false }),
  ],
  ...over,
});

describe("Survey Globe projection", () => {
  it("follows the short arc, including across the longitude seam and at opposite poles", () => {
    const a = 0.05;
    const seam = surfaceRoute([Math.sin(a), 0, -Math.cos(a)], [-Math.sin(a), 0, -Math.cos(a)]);
    expect(seam[Math.floor(seam.length / 2)]![2]).toBeCloseTo(-1, 8);
    const poles = surfaceRoute([0, 1, 0], [0, -1, 0]);
    expect(poles[0]).toEqual([0, 1, 0]);
    expect(poles.at(-1)).toEqual([0, -1, 0]);
    for (const p of poles) expect(Math.hypot(...p)).toBeCloseTo(1, 8);
    expect(surfaceRoute([1, 0, 0], [1, 0, 0])).toHaveLength(1);
  });
  it("puts the centred direction in the middle of the disc, facing the viewer", () => {
    const out = { x: 0, y: 0, depth: 0 };
    for (const dir of [
      [1, 0, 0],
      [0, 0, -1],
      [0.6, 0.48, 0.64],
    ] as [number, number, number][]) {
      projectGlobe(viewCentredOn(dir), dir[0], dir[1], dir[2], out);
      expect(out.x).toBeCloseTo(0, 9);
      expect(out.y).toBeCloseTo(0, 9);
      expect(out.depth).toBeCloseTo(1, 9);
    }
  });

  it("hides the far side (negative depth)", () => {
    const out = { x: 0, y: 0, depth: 0 };
    projectGlobe(viewCentredOn([1, 0, 0]), -1, 0, 0, out);
    expect(out.depth).toBeLessThan(0);
  });
});

describe("Survey Globe fly-to", () => {
  it("names Relay Pads after their outpost", () => {
    expect(siteName(site())).toBe("Outpost Meridian Relay Pad");
    expect(siteName(site({ kind: "outpost" }))).toBe("Outpost Meridian");
  });

  it("refuses with the same reasons as the Travel panel", () => {
    expect(flyToRefusal(site({ discovered: false }), travel(), 100, 25, 4)).toBe("not_visited");
    expect(flyToRefusal(site(), travel({ atRelayPad: false }), 100, 25, 4)).toBe("not_at_pad");
    expect(flyToRefusal(site(), travel(), 10, 25, 4)).toBe("insufficient_funds");
    expect(flyToRefusal(site(), travel({ inVehicle: true }), 100, 25, 4)).toBe("in_vehicle");
    expect(flyToRefusal(site(), travel({ disabled: true }), 100, 25, 4)).toBe("disabled");
    expect(
      flyToRefusal(
        site(),
        travel({ active: { mode: "relay", destinationName: null, progress: 0.2, remainingS: 3 } }),
        100,
        25,
        4,
      ),
    ).toBe("busy");
    expect(flyToRefusal(site({ here: true }), travel(), 100, 25, 4)).toBe("same_outpost");
    expect(flyToRefusal(site(), travel(), 100, 25, 4)).toBeNull();
  });

  it("sends relay_teleport for the site's outpost only when allowed", () => {
    const port = { relayTeleport: vi.fn() };
    const ok = deriveFlyTo(site(), travel(), 100, 25, 4);
    expect(ok.refusal).toBeNull();
    expect(requestFlyTo(port, site(), ok)).toBe(true);
    expect(port.relayTeleport).toHaveBeenCalledWith("outpost.meridian");

    port.relayTeleport.mockClear();
    const blocked = deriveFlyTo(site(), travel({ atRelayPad: false }), 100, 25, 4);
    expect(blocked.refusal).toBe("not_at_pad");
    expect(blocked.label).toContain("Outpost Meridian Relay Pad");
    expect(requestFlyTo(port, site(), blocked)).toBe(false);
    expect(port.relayTeleport).not.toHaveBeenCalled();
  });
});

describe("Relay inspector", () => {
  it("shows status, fare, spool-up, network and travel rows (read-only)", () => {
    const rows = inspectorRows(site(), readout(), travel());
    const by = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    expect(Object.keys(by)).toEqual(["status", "where", "fare", "spool", "network", "standing", "travel"]);
    expect(by["network"]).toBe("2 of 3 Relay Pads linked");
    expect(by["spool"]).toBe("4 s");
    expect(by["standing"]).toBe("Standing on a Relay Pad");
    const pending = inspectorRows(site({ discovered: false, outpostId: "outpost.tycho" }), readout(), travel());
    expect(pending[0]!.value).toContain("Outpost Tycho");
  });

  it("drops the network row for outposts and reports a running trip", () => {
    const rows = inspectorRows(
      site({ kind: "outpost" }),
      readout(),
      travel({ active: { mode: "relay", destinationName: "X", progress: 0.5, remainingS: 2 } }),
    );
    expect(rows.some((r) => r.key === "network")).toBe(false);
    expect(rows.find((r) => r.key === "travel")!.value).toContain("50%");
  });
});

describe("survey store Globe state", () => {
  it("only publishes new Globe versions and reports Globe visibility", () => {
    const store = createSurveyStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.globeVisible()).toBe(false);
    store.setOpen(true);
    expect(store.getState().view).toBe("globe");
    expect(store.globeVisible()).toBe(true);
    const r = readout();
    store.setGlobeReadout(r);
    expect(store.getState().globe).toBe(r);
    listener.mockClear();
    store.setGlobeReadout({ ...r });
    expect(listener).not.toHaveBeenCalled();
    store.setGlobeReadout(readout({ version: 4 }));
    expect(listener).toHaveBeenCalledTimes(1);
    store.selectSite("relay_pad:outpost.meridian");
    expect(store.getState().selectedSite).toBe("relay_pad:outpost.meridian");
    store.setView("list");
    expect(store.globeVisible()).toBe(false);
  });
});
