import { describe, expect, it } from "vitest";
import { loadGameData } from "@moon-cleanup/game-data";
import { createSimConfig } from "@moon-cleanup/sim";
import { INPUT_BUTTON_MASK } from "@moon-cleanup/shared";
import { OwnSuitPowerMirror } from "./suit-power-mirror";

const cfg = createSimConfig(loadGameData(), { tickHz: 20, snapshotHz: 10 });
const out = { enabled: false, power01: 1, pct: 100, warnLevel: -1, brownout: false, charging: false };

describe("OwnSuitPowerMirror", () => {
  it("drains while Loping, brownout speed only from the server's events, restored clears it", () => {
    const m = new OwnSuitPowerMirror(cfg, []);
    if (cfg.suitPower === null) return;
    for (let i = 0; i < 200; i++) m.step(127, 0, INPUT_BUTTON_MASK.lope, false, true, false, 0, 1737400, 0);
    m.readout(out);
    expect(out.enabled).toBe(true);
    expect(out.pct).toBeLessThan(100);
    expect(m.speedMult).toBe(1);
    m.noteWarning("brownout", -1);
    expect(m.speedMult).toBe(cfg.suitPower.brownoutSpeedMult);
    m.readout(out);
    expect(out.brownout).toBe(true);
    expect(out.pct).toBe(0);
    m.noteWarning("restored", -1);
    expect(m.speedMult).toBe(1);
    m.noteWarning("low", 99); // unknown level ignored
    m.noteWarning("bogus", 0);
    expect(m.stats.anchors).toBe(2);
  });

  it("step and readout allocate nothing per tick", () => {
    const m = new OwnSuitPowerMirror(cfg, [{ x: 1, y: 0, z: 0 }]);
    const g = globalThis as { gc?: () => void };
    for (let i = 0; i < 2000; i++) {
      m.step(127, 0, INPUT_BUTTON_MASK.lope, i % 2 === 0, true, false, 0, 1737400, 0);
      m.readout(out);
    }
    g.gc?.();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 20000; i++) {
      m.step(127, 0, INPUT_BUTTON_MASK.lope, i % 2 === 0, true, false, 0, 1737400, 0);
      m.readout(out);
    }
    const grew = process.memoryUsage().heapUsed - before;
    // Loose, same bound as the sim allocation test (64 B/tick): heapUsed without --expose-gc carries JIT noise.
    expect(grew / 20000).toBeLessThan(64);
  });
});
