import { describe, expect, test } from "vitest";
import type { RoomSimEvent } from "@moon-cleanup/shared";
import { emptyTally, feedAchievementEvent, newlyReached, parseTally, serializeTally } from "./achievement-rules";

const ev = (name: string, payload: Record<string, unknown>): RoomSimEvent =>
  ({ name, payload: { tick: 1, ...payload } }) as unknown as RoomSimEvent;

const RULES = [
  { id: "achievement.first_light", stat: "strokes", threshold: 1 },
  { id: "achievement.new_equipment_smell", stat: "toolsBought", threshold: 1 },
  { id: "achievement.assay_approved", stat: "sales", threshold: 1 },
  { id: "achievement.lint_trap", stat: "dustKgCleaned", threshold: 10 },
  { id: "achievement.tip_jar", stat: "lumensEarned", threshold: 1000 },
  { id: "achievement.big_spender", stat: "lumensSpent", threshold: 10000 },
  { id: "achievement.counter_culture", stat: "manualPours", threshold: 2 },
  { id: "achievement.tire_tracks", stat: "vehicleAreaCleanedM2", threshold: 1 },
  { id: "achievement.gleam", stat: "shineFrac", threshold: 0.1 },
  { id: "achievement.first_railshot", stat: "railshots", threshold: 1 },
];

function run(events: RoomSimEvent[], me = 0) {
  const t = emptyTally();
  const got: string[] = [];
  for (const e of events) if (feedAchievementEvent(t, e, me)) got.push(...newlyReached(t, RULES));
  return { t, got };
}

describe("achievement rules", () => {
  test("nothing unlocks without events (no idle reward)", () => {
    expect(newlyReached(emptyTally(), RULES)).toEqual([]);
  });

  test("tool purchase, sale, dust and Lumens unlock from the local player's events only", () => {
    const { got } = run([
      ev("purchase.completed", { actorSlot: 1, itemId: "tool.x", level: 1, priceLm: 5, walletLm: 0 }),
      ev("purchase.completed", { actorSlot: 0, itemId: "tool.x", level: 1, priceLm: 5, walletLm: 0 }),
      ev("cargo.sold", { actorSlot: null, source: "roost_uplink", lm: 5000, kg: 1 }),
      ev("cargo.sold", { actorSlot: 0, source: "assay_counter", lm: 1200, kg: 1 }),
      ev("dust.collected", { actorSlot: 0, grams: 10_000 }),
    ]);
    expect(got).toEqual([
      "achievement.new_equipment_smell",
      "achievement.assay_approved",
      "achievement.tip_jar",
      "achievement.lint_trap",
    ]);
  });

  test("sim-owned achievements are never granted here, and each unlocks once", () => {
    const t = emptyTally();
    t.counts["strokes"] = 5;
    expect(newlyReached(t, RULES)).toEqual([]);
    t.counts["lumensSpent"] = 20_000;
    expect(newlyReached(t, RULES)).toEqual(["achievement.big_spender"]);
    expect(newlyReached(t, RULES)).toEqual([]);
  });

  test("manual pours count only assay sales; vehicle area only while mounted", () => {
    const { t, got } = run([
      ev("dust.collected", { actorSlot: 0, grams: 1 }),
      ev("vehicle.entered", { actorSlot: 0, vehicleId: 1, kindId: "vehicle.trundle" }),
      ev("dust.collected", { actorSlot: 0, grams: 1 }),
      ev("cargo.sold", { actorSlot: 0, source: "roost_uplink", lm: 1, kg: 1 }),
      ev("cargo.sold", { actorSlot: 0, source: "assay_counter", lm: 1, kg: 1 }),
    ]);
    expect(got).toContain("achievement.tire_tracks");
    expect(t.counts["manualPours"]).toBe(1);
    expect(got).not.toContain("achievement.counter_culture");
  });

  test("shine milestones and railshots", () => {
    const { got } = run([
      ev("shine.milestone", { pct: 5 }),
      ev("shine.milestone", { pct: 10 }),
      ev("railshot.fired", { gateId: 1, kg: 2000 }),
    ]);
    expect(got).toEqual(["achievement.gleam", "achievement.first_railshot"]);
  });

  test("tally round-trips and survives corrupt storage", () => {
    const { t } = run([ev("dust.collected", { actorSlot: 0, grams: 4000 })]);
    t.unlocked.push("achievement.x");
    const back = parseTally(serializeTally(t));
    expect(back.counts["dustKgCleaned"]).toBe(4);
    expect(back.unlocked).toEqual(["achievement.x"]);
    expect(parseTally("{not json").unlocked).toEqual([]);
  });
});
