// The home base's plots start Empty: nothing to sweep under CleanUp Crew HQ or the Vehicle Yard garage.
import { describe, expect, test } from "vitest";
import { PlotState } from "@moon-cleanup/shared";
import { BASE_HALL, loadGameData, outpostLocalToUnit, vehicleYardPoint, WORLD_CONTENT } from "@moon-cleanup/game-data";
import { homeBasePlots, landingApronCover } from "../../src/index";
import { makeWorldLedger, testWorld } from "../support/world";

describe("home base plots (createRoomDustLedger)", () => {
  const data = loadGameData();
  const grid = testWorld().grid;
  const w = data.world;
  const pad = WORLD_CONTENT.outposts.find((o) => o.id === BASE_HALL.outpostId)!;
  const plotAt = (e: number, n: number): number => grid.plotAt(outpostLocalToUnit(pad, e, n, w.moonRadiusM));
  const ledger = makeWorldLedger();

  test("every plot under the HQ floor and the garage floor is Empty", () => {
    for (let e = -12; e <= 12; e++) {
      for (let n = -12; n <= 12; n++) {
        if ((Math.abs(e) + Math.abs(n)) * Math.SQRT1_2 > BASE_HALL.apothemM) continue;
        expect(ledger.isEmptyPlot(plotAt(e, n) as never)).toBe(true);
      }
    }
    for (let f = -9; f <= 1; f++) {
      for (let r = -9; r <= 9; r++) {
        const q = vehicleYardPoint(f, r);
        expect(ledger.isEmptyPlot(plotAt(q.eastM, q.northM) as never)).toBe(true);
      }
    }
  });

  test("only a few plots, never a Landing Apron plot, and the starting Shine counts them", () => {
    const plots = homeBasePlots(
      grid,
      { x: 0, y: 1, z: 0 },
      w.compoundRings,
      w.landingApron.plotsPerOutpost,
      w.moonRadiusM,
    );
    expect(plots.length).toBeLessThanOrEqual(10);
    const apron = landingApronCover(grid as never, data)[0]!.plots;
    for (const p of apron) {
      expect(plots).not.toContain(p);
      expect(ledger.state[p]).toBe(PlotState.Grimy);
    }
    expect(ledger.emptyTotal).toBe(plots.length);
    let empty = 0;
    for (let p = 0; p < ledger.plotCount; p++) if (ledger.state[p] === PlotState.Empty) empty++;
    expect(empty).toBe(plots.length);
  });

  test("a save from before keeps loading: stored dust or a stamp on a base plot is dropped", () => {
    const p = plotAt(0, 0);
    const l = makeWorldLedger();
    expect(l.installPolished(p)).toBe(false);
    expect(l.installLedger(p, new Uint8Array(1024).fill(16), 0, 1)).toBe(-1);
    expect(l.state[p]).toBe(PlotState.Empty);
  });
});
