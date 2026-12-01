// M4-11: per-kind rail cargo counters in the sim summary, the 17-entry `logSummary` array through structured clone into
// the host cache (`HostReadouts.railCargo`), and the HUD store that rounds and notifies only on change.
import { describe, expect, test } from "vitest";
import type { ContractId } from "@moon-cleanup/shared";
import { STANDARD_GRID_PARAMS } from "@moon-cleanup/shared";
import { loadGameData } from "@moon-cleanup/game-data";
import { createRoomDustLedger, LogisticsSummaryReadout, MoonRoomSim, type SimWorld } from "@moon-cleanup/sim";
import { createPlotGrid } from "@moon-cleanup/world";
import { HostReadouts, ReadoutSampler } from "./readouts";
import { LOG_SUM_KIND_ITEMS, LOG_SUM_KIND_KG, LOG_SUM_LEN } from "./messages";
import { createRailCargoStore } from "../ui/hud/rail-cargo-store";

const data = loadGameData();
const grid = createPlotGrid(STANDARD_GRID_PARAMS);
const world: SimWorld = { grid, ground: { heightAtXYZ: () => 0 } };

function newSim(): MoonRoomSim {
  const sim = new MoonRoomSim({
    data,
    world,
    ledger: createRoomDustLedger(grid, data, { tickHz: 20 }),
    contractId: "00000000-0000-4000-8000-0000000000ae" as ContractId,
    shiftType: "private",
    tickHz: 20,
    snapshotHz: 10,
    walletLm: 100_000,
  });
  sim.addActor(0, { playerId: "p" as never, displayName: "P", role: "holder" });
  sim.onEvent(() => undefined);
  return sim;
}

interface CounterHooks {
  kindInFlight: Int32Array;
  kindDeliveredGrams: Float64Array;
  dirty: boolean;
}

describe("rail cargo per item type", () => {
  test("summary reports the per-kind counters (items in flight, delivered kg)", () => {
    const sim = newSim();
    const hooks = sim.logistics as unknown as CounterHooks;
    const out = new LogisticsSummaryReadout();
    sim.logisticsSummary(out);
    expect(out.inFlightByKind).toEqual([0, 0, 0]);
    expect(out.deliveredKgByKind).toEqual([0, 0, 0]);
    hooks.kindInFlight[0] = 3;
    hooks.kindInFlight[2] = 1;
    hooks.kindDeliveredGrams[1] = 2500;
    sim.logisticsSummary(out);
    expect(out.inFlightByKind).toEqual([3, 0, 1]);
    expect(out.deliveredKgByKind).toEqual([0, 2.5, 0]);
  });

  test("the 17-entry summary array survives structured clone into the host cache", () => {
    const sim = newSim();
    const hooks = sim.logistics as unknown as CounterHooks;
    hooks.dirty = true;
    hooks.kindInFlight[0] = 4;
    hooks.kindInFlight[1] = 2;
    hooks.kindInFlight[2] = 1;
    hooks.kindDeliveredGrams[0] = 12_000;
    hooks.kindDeliveredGrams[2] = 500;
    const sampler = new ReadoutSampler();
    const host = new HostReadouts();
    sampler.request(host.nextRequest([]), false, []);
    const before = host.railCargo([0, 0, 0], [0, 0, 0]);
    expect(before).toBe(false);
    const m = sampler.sample(sim, 0, 0);
    expect(m).not.toBeNull();
    expect(m!.logSummary!.length).toBe(LOG_SUM_LEN);
    expect(LOG_SUM_LEN).toBe(LOG_SUM_KIND_KG + 3);
    expect(m!.logSummary!.slice(LOG_SUM_KIND_ITEMS, LOG_SUM_KIND_ITEMS + 3)).toEqual([4, 2, 1]);
    expect(host.accept(structuredClone(m!))).toBe(true);
    const flight = [0, 0, 0];
    const kg = [0, 0, 0];
    expect(host.railCargo(flight, kg)).toBe(true);
    expect(flight).toEqual([4, 2, 1]);
    expect(kg).toEqual([12, 0, 0.5]);
  });

  test("the HUD store rounds, hides while idle and notifies only on change", () => {
    const store = createRailCargoStore();
    let n = 0;
    store.subscribe(() => n++);
    expect(store.getState().active).toBe(false);
    store.set([0, 0, 0], [0, 0, 0]);
    expect(n).toBe(0);
    store.set([2, 0, 1], [12.4, 0, 0.6]);
    expect(n).toBe(1);
    expect(store.getState()).toEqual({ inFlight: [2, 0, 1], deliveredKg: [12, 0, 1], active: true });
    store.set([2, 0, 1], [12.2, 0, 0.9]);
    expect(n).toBe(1);
  });
});
