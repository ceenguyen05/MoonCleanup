import { describe, expect, it } from "vitest";
import { DISPLAY_NAMES, loadGameData } from "@moon-cleanup/game-data";
import type { RoomSimEvent } from "@moon-cleanup/shared";
import { CodexTracker } from "../../app/codex-tracker";
import { CODEX_ENTRIES, MILESTONES } from "./codex-defs";
import {
  CODEX_STORAGE_KEY,
  EMPTY_PROGRESS,
  applyEvent,
  codexRows,
  milestoneCounts,
  milestoneRows,
  parseProgress,
  see,
  serializeProgress,
  statValue,
  type CodexProgress,
} from "./codex-model";
import { CODEX_STRINGS } from "./codex-strings";
import { createCodexStore } from "./codex-store";

const ev = (name: string, payload: Record<string, unknown>): RoomSimEvent =>
  ({ name, payload: { tick: 1, ...payload } }) as unknown as RoomSimEvent;

function run(events: readonly RoomSimEvent[], me = 0, from: CodexProgress = EMPTY_PROGRESS) {
  let progress = from;
  const unlocked: string[] = [];
  const discovered: string[] = [];
  for (const event of events) {
    const step = applyEvent(progress, event, me, 1000);
    progress = step.progress;
    unlocked.push(...step.unlocked);
    discovered.push(...step.discovered);
  }
  return { progress, unlocked, discovered };
}

describe("catalog", () => {
  it("has about twenty milestones, each with copy and a unique id", () => {
    expect(MILESTONES.length).toBeGreaterThanOrEqual(20);
    expect(new Set(MILESTONES.map((m) => m.id)).size).toBe(MILESTONES.length);
    for (const m of MILESTONES) expect(CODEX_STRINGS.milestones[m.id]).toBeDefined();
  });

  it("codex covers every game-data tool, vehicle, robot and outpost, with blurbs", () => {
    const data = loadGameData();
    const ids = new Set(CODEX_ENTRIES.map((e) => e.id));
    for (const t of data.tools.tools) expect(ids.has(t.id)).toBe(true);
    for (const v of data.vehicles.vehicles) expect(ids.has(v.id)).toBe(true);
    for (const r of data.robots.units) expect(ids.has(r.id)).toBe(true);
    for (const id of Object.keys(DISPLAY_NAMES).filter((k) => k.startsWith("outpost."))) expect(ids.has(id)).toBe(true);
    for (const e of CODEX_ENTRIES) expect(CODEX_STRINGS.blurbs[e.id]).toBeDefined();
  });
});

describe("unlock rules", () => {
  it("counts only the local slot", () => {
    const mine = run([ev("cell.full", { actorSlot: 0 })]);
    expect(mine.unlocked).toEqual(["milestone.full_cell"]);
    expect(run([ev("cell.full", { actorSlot: 1 })]).unlocked).toEqual([]);
    expect(run([ev("cell.full", { actorSlot: 1 })], 1).unlocked).toEqual(["milestone.full_cell"]);
  });

  it("unlocks once and counts toward larger thresholds", () => {
    const events = Array.from({ length: 25 }, () => ev("cell.full", { actorSlot: 0 }));
    const r = run(events);
    expect(r.unlocked).toEqual(["milestone.full_cell", "milestone.cell_rotation"]);
    expect(statValue(r.progress, "cellsFilled")).toBe(25);
  });

  it("files tools, vehicles and robots and derives the seen-count milestones", () => {
    const r = run([
      ev("purchase.completed", { actorSlot: 0, itemId: "tool.lane_broom", level: 1 }),
      ev("purchase.completed", { actorSlot: 0, itemId: "tool.bristle_broom", level: 2 }),
      ev("vehicle.entered", { actorSlot: 0, kindId: "vehicle.trundle" }),
      ev("robot.deployed", { kindId: "robot.sandpiper", actorSlot: null }),
      ev("robot.deployed", { kindId: "robot.plover", actorSlot: 1 }),
    ]);
    expect(r.unlocked).toEqual(
      expect.arrayContaining(["milestone.upgrade_approved", "milestone.licensed_to_roll", "milestone.flock_starter"]),
    );
    expect(r.discovered).toEqual(
      expect.arrayContaining(["tool.lane_broom", "tool.bristle_broom", "vehicle.trundle", "robot.sandpiper"]),
    );
    expect(r.discovered).not.toContain("robot.plover");
    const withThird = see(r.progress, "tool.desk_duster", 1);
    expect(withThird.unlocked).toEqual(["milestone.well_equipped"]);
  });

  it("travel, Beacon Runs, Docket steps and suit power", () => {
    const r = run([
      ev("travel.arrived", { actorSlot: 0, mode: "relay", outpostId: "outpost.austral", feeLm: 0 }),
      ev("travel.arrived", { actorSlot: 0, mode: "recall", outpostId: "outpost.boreal", feeLm: 0 }),
      ev("beacon_run.finished", { actorSlot: 0, medal: "none" }),
      ev("beacon_run.finished", { actorSlot: 0, medal: "gold" }),
      ev("docket.goal_done", { docketId: 1, goalId: "g", index: 0, payLm: 5 }),
      ev("docket.completed", { docketId: 1, bonusLm: 5 }),
      ev("suit.warning", { actorSlot: 0, kind: "low", level: 0, thresholdPct: 30 }),
      ev("suit.warning", { actorSlot: 0, kind: "restored", level: -1, thresholdPct: 20 }),
    ]);
    expect(r.unlocked).toEqual(
      expect.arrayContaining([
        "milestone.first_hop",
        "milestone.homeward_bound",
        "milestone.first_lap",
        "milestone.podium_finish",
        "milestone.docket_started",
        "milestone.docket_closed",
        "milestone.back_online",
      ]),
    );
    expect(r.unlocked).not.toContain("milestone.four_corners");
  });

  it("ignores events the rules do not use (same object back)", () => {
    const step = applyEvent(EMPTY_PROGRESS, ev("dust.collected", { actorSlot: 0, grams: 10 }), 0, 1);
    expect(step.progress).toBe(EMPTY_PROGRESS);
  });
});

describe("persistence and rows", () => {
  it("round-trips and tolerates junk", () => {
    const r = run([
      ev("cell.full", { actorSlot: 0 }),
      ev("vehicle.entered", { actorSlot: 0, kindId: "vehicle.skiff" }),
    ]);
    expect(parseProgress(serializeProgress(r.progress))).toEqual(r.progress);
    expect(parseProgress("not json")).toBe(EMPTY_PROGRESS);
    expect(parseProgress(null)).toBe(EMPTY_PROGRESS);
    const junk = parseProgress(
      JSON.stringify({
        stats: { cellsFilled: -3, bogus: 4, sales: 2 },
        unlocked: { "milestone.nope": 1 },
        seen: { evil: 1 },
      }),
    );
    expect(junk.stats).toEqual({ sales: 2 });
    expect(junk.unlocked).toEqual({});
    expect(junk.seen).toEqual({});
  });

  it("builds rows with progress and counts", () => {
    const r = run(Array.from({ length: 5 }, () => ev("cargo.sold", { actorSlot: 0 })));
    const row = milestoneRows(r.progress).find((x) => x.def.id === "milestone.assay_regular");
    expect(row).toMatchObject({ unlocked: false, value: 5, pct: 49 });
    expect(milestoneCounts(r.progress).total).toBe(MILESTONES.length);
    expect(codexRows(r.progress, "tool").every((x) => !x.found)).toBe(true);
  });
});

describe("CodexTracker", () => {
  it("unlocks from room events, toasts, persists and reloads quietly", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    let emit: (e: RoomSimEvent) => void = () => undefined;
    const host = {
      kind: "local",
      onEvent: (fn: (e: RoomSimEvent) => void) => {
        emit = fn;
        return () => undefined;
      },
    };
    const codex = createCodexStore();
    const ui = { getState: () => ({ shift: { mySlot: 0 }, holster: { slots: [] } }) } as never;
    const tracker = new CodexTracker({ store: ui, codex, storage });
    tracker.bind(host as never);
    emit(ev("cell.full", { actorSlot: 0 }));
    expect(codex.getState().notice?.text).toContain("Topped Up");
    expect(codex.getState().notice?.reward).toBe(true);
    expect(mem.get(CODEX_STORAGE_KEY)).toContain("milestone.full_cell");
    const again = createCodexStore();
    new CodexTracker({ store: ui, codex: again, storage });
    expect(again.getState().progress.unlocked["milestone.full_cell"]).toBeDefined();
    expect(again.getState().notice).toBeNull();
  });
});
