// Saves of large or late-game rooms: nothing the sim accepted may be missing after a reload.
import { describe, expect, test } from "vitest";
import { loadGameData } from "@moon-cleanup/game-data";
import { createSimConfig, SIM_CHECKPOINT_META_VERSION, SIM_CHECKPOINT_META_WIDE_VERSION } from "../../src/index";
import {
  decodeCheckpointMeta,
  encodeCheckpointMeta,
  SIM_CHECKPOINT_MAX_GEAR,
  SIM_CHECKPOINT_META_MAX_BYTES,
  type CheckpointMeta,
} from "../../src/room/checkpoint";
import { makeSim, PLAYER, testWorld } from "../support/world";

const cfg = createSimConfig(loadGameData());

function metaOf(keys: number, keyBytes: number) {
  const suitGear: Record<string, number> = {};
  for (let k = 0; k < keys; k++) suitGear[`lg:${k.toString(36).padStart(3, "0")}:`.padEnd(keyBytes, "x")] = 1;
  return {
    suitGear,
    ...encodeCheckpointMeta(cfg, {
      tick: 5,
      dayPhase: 0,
      walletLm: 12,
      standardIssueOwned: 0,
      copiesBought: new Int32Array(cfg.tools.length),
      suitGear,
    }),
  };
}

function freshSim() {
  const sim = makeSim(testWorld(), {});
  sim.addActor(0, PLAYER);
  return sim;
}

describe("wide META", () => {
  test("a small save keeps version 1", () => {
    const m = metaOf(20, 40);
    expect(m.version).toBe(SIM_CHECKPOINT_META_VERSION);
    expect(m.bytes.length).toBeLessThanOrEqual(SIM_CHECKPOINT_META_MAX_BYTES);
  });

  test.each([
    ["too many entries", SIM_CHECKPOINT_MAX_GEAR + 1, 10],
    ["too many bytes", 150, 64],
    ["long keys", 2, 65],
    ["a maxed base", 3400, 64],
  ])("%s round-trips as version 2", (_name, keys, bytes) => {
    const m = metaOf(keys, bytes);
    expect(m.version).toBe(SIM_CHECKPOINT_META_WIDE_VERSION);
    const back = decodeCheckpointMeta(m.bytes, m.version) as CheckpointMeta;
    expect(back.gearKeys).toEqual(Object.keys(m.suitGear).sort());
    // The version is not guessed from the bytes.
    expect(decodeCheckpointMeta(m.bytes, SIM_CHECKPOINT_META_VERSION)).toMatchObject({ code: "malformed" });
  });
});

describe("what a reload must keep", () => {
  test("a large rail network", () => {
    const sim = freshSim();
    const host = (sim as unknown as { logisticsHost: never }).logisticsHost;
    const N = 1500;
    let placed = 0;
    const grid = sim.world.grid;
    for (let k = 0; k < N; k++) {
      const s = sim.logistics.placeRail(0, false, (k * 7) % grid.count, 0, 0, 0, -1, 0, host);
      if (s >= 0) placed++;
    }
    expect(placed).toBeGreaterThan(800);
    const ck = sim.captureCheckpoint();
    expect(sim.logistics.counters.saveRecordsDropped).toBe(0);
    expect(ck.metaVersion).toBe(SIM_CHECKPOINT_META_WIDE_VERSION);
    const back = freshSim();
    expect(back.restoreCheckpoint(ck).code).toBe("ok");
    expect(back.logistics.segCount).toBe(sim.logistics.segCount);
    expect(back.logistics.counters.restoreRejected).toBe(0);
  });

  test("Equipment Tuning nodes and fittings", () => {
    const sim = freshSim();
    const node = sim.trees.items.find((i) => i.type === 0 && i.tier === 1) ?? sim.trees.items[0]!;
    const fitting = sim.trees.items.find((i) => i.slot !== "")!;
    sim.trees.apply(node.index);
    sim.trees.apply(fitting.index);
    const want = sim.trees.writeRecord({});
    expect(Object.keys(want)).toHaveLength(2);
    const back = freshSim();
    expect(back.restoreCheckpoint(sim.captureCheckpoint()).code).toBe("ok");
    expect(back.trees.writeRecord({})).toEqual(want);
    // A save without them clears what the sim had.
    expect(back.restoreCheckpoint(freshSim().captureCheckpoint()).code).toBe("ok");
    expect(back.trees.writeRecord({})).toEqual({});
  });

  test("Brightside progress past 64 chunks", () => {
    const sim = freshSim();
    const b = sim.brightside as unknown as { workFrontTags: Map<string, string>; reviewsReached: number };
    for (let k = 0; k < 120; k++) b.workFrontTags.set(String(k), `tag-${k}-`.padEnd(24, "t"));
    b.reviewsReached = 1;
    const text = sim.brightside.encodeCheckpoint();
    const back = freshSim();
    expect(back.restoreCheckpoint(sim.captureCheckpoint()).code).toBe("ok");
    const fresh = freshSim();
    // Valid for the schema: compare with a direct decode of the same text.
    const ok = fresh.brightside.decodeCheckpoint(text, (fresh as unknown as { brightsideHost: never }).brightsideHost);
    expect(text.length).toBeGreaterThan(3840);
    if (ok) expect(back.brightside.encodeCheckpoint()).toBe(fresh.brightside.encodeCheckpoint());
    expect((back.brightside as unknown as { reviewsReached: number }).reviewsReached).toBe(ok ? 1 : 0);
    expect(ok).toBe(true);
  });

  test("the Docket counters belong to their UTC day", () => {
    const sim = freshSim();
    sim.setUtcDay(20_100);
    const b = sim.brightside as unknown as { docketToday: number; docketFullToday: number; docketIssued: number };
    b.docketIssued = 8;
    b.docketToday = 8;
    b.docketFullToday = 3;
    const ck = sim.captureCheckpoint();
    const same = freshSim();
    expect(same.restoreCheckpoint(ck).code).toBe("ok");
    same.setUtcDay(20_100);
    expect(same.brightside).toMatchObject({ docketToday: 8, docketFullToday: 3 });
    const later = freshSim();
    expect(later.restoreCheckpoint(ck).code).toBe("ok");
    later.setUtcDay(20_105);
    expect(later.brightside).toMatchObject({ docketToday: 0, docketFullToday: 0 });
  });

  test("the Fulfilment rewards when the save was taken during the ending", () => {
    const sim = freshSim();
    const ending = sim.ending as unknown as { fulfil(t: number, s: number, h: unknown): void };
    ending.fulfil(sim.tick, 0, (sim as unknown as { endingHost: unknown }).endingHost);
    const back = freshSim();
    expect(back.restoreCheckpoint(sim.captureCheckpoint()).code).toBe("ok");
    let paid = 0;
    back.onEvent((e) => {
      if (e.name === "contract.rewards_granted") paid++;
    });
    for (let k = 0; k < 20 * back.config.tickHz; k++) back.step(back.config.dt);
    expect(paid).toBe(1);
    expect(back.ending.fulfilledRewardsPaid).toBe(true);
    // Paid once: a further reload pays nothing.
    const again = freshSim();
    expect(again.restoreCheckpoint(back.captureCheckpoint()).code).toBe("ok");
    again.onEvent((e) => {
      if (e.name === "contract.rewards_granted") paid++;
    });
    for (let k = 0; k < 20 * again.config.tickHz; k++) again.step(again.config.dt);
    expect(paid).toBe(1);
  });
});
