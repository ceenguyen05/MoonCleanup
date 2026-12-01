// M4-20 Equipment Tuning: tree rules, prices, fittings, save round trip (incl. old saves), determinism and
// predictor safety (no movement-relevant tool field or move speed changes).

import { describe, expect, test } from "vitest";
import type { RequestId } from "@moon-cleanup/shared";
import { EQUIPMENT_TREES, equipmentTreeIssues } from "@moon-cleanup/game-data";
import { EquipmentTrees, type MoonRoomSim } from "../../src/index";
import { flatWorld, makeSim, PLAYER } from "../support/world";

const DUSTER = "tool.desk_duster";
const N = (k: string): string => `upgrade_tree.desk_duster.${k}`;
const F = (k: string): string => `fitting.desk_duster.${k}`;

function room(extra = {}): MoonRoomSim {
  const sim = makeSim(flatWorld(), { walletLm: 100_000, ...extra });
  sim.addActor(0, PLAYER);
  return sim;
}
let seq = 0;
function buy(sim: MoonRoomSim, itemId: string): { ok: boolean; code?: string } {
  const r = sim.applyIntent(0, { kind: "purchase", requestId: `t${seq++}` as RequestId, itemId });
  return r === null ? { ok: false } : r.ok ? { ok: true } : { ok: false, code: r.code };
}
const duster = (sim: MoonRoomSim) => sim.mods.tools.find((t) => t.id === DUSTER)!;

describe("equipment tree data", () => {
  test("table validates", () => {
    expect(equipmentTreeIssues(EQUIPMENT_TREES)).toEqual([]);
  });
  test("prices are costMult x treeBaseLm", () => {
    const T = new EquipmentTrees([DUSTER], []);
    expect(T.items[T.indexOf(N("balanced_grip"))]!.priceLm).toBe(25);
    expect(T.items[T.indexOf(N("long_handle"))]!.priceLm).toBe(50);
    expect(T.items[T.indexOf(N("extended_head"))]!.priceLm).toBe(100);
  });
});

describe("tree rules", () => {
  test("trunk first, one branch locks the other, tier 3 needs its branch", () => {
    const T = new EquipmentTrees([DUSTER], []);
    const i = (k: string) => T.indexOf(N(k));
    expect(T.quote(i("balanced_grip"), false)).toBe(-2); // owner not owned
    expect(T.quote(i("long_handle"), true)).toBe(-2);
    T.apply(i("balanced_grip"));
    expect(T.quote(i("balanced_grip"), true)).toBe(-3);
    expect(T.quote(i("extended_head"), true)).toBe(-2);
    T.apply(i("long_handle"));
    expect(T.quote(i("quick_wrist"), true)).toBe(-2);
    expect(T.quote(i("deep_scour"), true)).toBe(-2);
    expect(T.quote(i("extended_head"), true)).toBe(100);
  });
  test("fittings: buy fits, one per slot, swap and unfit are free", () => {
    const T = new EquipmentTrees([DUSTER], []);
    const a = T.indexOf(F("fine_bristles"));
    const b = T.indexOf(F("wide_fan"));
    expect(T.apply(a)).toBe(2);
    expect(T.apply(b)).toBe(2);
    expect(T.levels[a]).toBe(1);
    expect(T.quote(a, true)).toBe(0);
    expect(T.apply(a)).toBe(2);
    expect(T.levels[b]).toBe(1);
    expect(T.apply(a)).toBe(1);
    expect(T.toolDepthAdd[0]).toBe(0);
  });
  test("restore drops inconsistent entries", () => {
    const T = new EquipmentTrees([DUSTER], []);
    T.restore({
      [N("long_handle")]: 1, // no trunk
      [F("fine_bristles")]: 2,
      [F("wide_fan")]: 2, // slot already taken
    });
    expect(T.levels[T.indexOf(N("long_handle"))]).toBe(0);
    expect(T.levels[T.indexOf(F("wide_fan"))]).toBe(1);
    T.restore({ [N("balanced_grip")]: 1, [N("long_handle")]: 1, [N("quick_wrist")]: 1 });
    expect(T.branchOf(0)).toBe("a");
    expect(T.levels[T.indexOf(N("quick_wrist"))]).toBe(0);
  });
});

describe("room sim", () => {
  test("purchases change the tool row, not the movement fields; wallet and rejects", () => {
    const sim = room();
    const before = duster(sim);
    const w0 = sim.wallet;
    expect(sim.quotePriceLm(0 as never, N("long_handle"))).toBe(-1);
    expect(buy(sim, N("long_handle"))).toEqual({ ok: false, code: "prereq_missing" });
    expect(buy(sim, N("balanced_grip")).ok).toBe(true);
    expect(buy(sim, N("long_handle")).ok).toBe(true);
    expect(buy(sim, N("balanced_grip"))).toEqual({ ok: false, code: "max_level" });
    expect(sim.wallet).toBe(w0 - 25 - 50);
    const after = duster(sim);
    expect(after.reachM).toBeCloseTo(before.reachM + 0.35, 9);
    expect(after.widthCm).toBe(Math.round(before.widthCm * 1.05));
    // Predictor safety: the avatar predictors read cfg.tools movement fields and the board move speed only.
    expect(after.laneLockBonus).toBe(before.laneLockBonus);
    expect(after.steepSweepMult).toBe(before.steepSweepMult);
    expect(after.detailing).toBe(before.detailing);
    expect(sim.mods.moveSpeedMult).toBe(1);
  });
  test("save round trip, old saves load untouched", () => {
    const a = room();
    buy(a, N("balanced_grip"));
    buy(a, N("quick_wrist"));
    buy(a, F("featherweight_grip"));
    const rec = a.snapshot().shift.sharedUpgrades;
    expect(rec[N("quick_wrist")]).toBe(1);
    expect(rec[F("featherweight_grip")]).toBe(2);
    const b = room({ sharedUpgrades: rec });
    expect(b.snapshot().shift.sharedUpgrades).toEqual(rec);
    expect(duster(b)).toEqual(duster(a));
    const old = room({ sharedUpgrades: {} });
    expect(duster(old)).toEqual(duster(room()));
    expect(Object.keys(old.snapshot().shift.sharedUpgrades).some((k) => EquipmentTrees.isTreeId(k))).toBe(false);
  });
  test("deterministic: same purchases give identical rows", () => {
    const run = () => {
      const s = room();
      for (const id of [N("balanced_grip"), N("long_handle"), N("extended_head"), F("wide_fan")]) buy(s, id);
      return { tool: duster(s), rec: s.snapshot().shift.sharedUpgrades, w: s.wallet };
    };
    expect(run()).toEqual(run());
  });
  test("vehicle tree needs the vehicle and scales payload", () => {
    const s = room();
    expect(buy(s, "upgrade_tree.trundle.tuned_chassis")).toEqual({ ok: false, code: "prereq_missing" });
    expect(buy(s, "vehicle.trundle").ok).toBe(true);
    expect(buy(s, "upgrade_tree.trundle.tuned_chassis").ok).toBe(true);
    const k = s.vehicles.tuning.kinds.findIndex((x) => x.id === "vehicle.trundle");
    expect(s.trees.vehiclePayloadMult[k]).toBeCloseTo(1.1, 12);
  });
});
