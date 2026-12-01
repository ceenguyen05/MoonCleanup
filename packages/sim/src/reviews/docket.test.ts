// M4-19: Shift Docket rotation and escalating goal steps (tiers). Drives BrightsideController directly with the shipped
// game-data tables plus a minimal host; docket table overrides pin the pool so the numbers are exact.
import { loadCustomProgression, loadGameData } from "@moon-cleanup/game-data";
import { CustomProgressionStateSchema } from "@moon-cleanup/shared";
import type { ShiftDocketTable, SimEventMap, SimEventName } from "@moon-cleanup/shared";
import { describe, expect, it } from "vitest";
import { BrightsideController } from "./brightside";
import type { BrightsideHost, BrightsideTables } from "./brightside";

const HZ = 20;

interface Logged {
  readonly name: string;
  readonly payload: Record<string, unknown>;
}

function makeTables(docket: Partial<ShiftDocketTable>): BrightsideTables {
  const d = loadGameData();
  const cp = loadCustomProgression();
  return {
    switches: cp["custom-progression"],
    reviews: cp["performance-reviews"],
    flightPlan: cp["flight-plan"],
    meta: cp.meta,
    docket: { ...cp["shift-docket"], ...docket },
    refitLevels: [],
    grades: new Map(),
    workFront: d.robots.workFront,
    probation: [], // no Probation gate: Dockets may issue at once
  };
}

function makeHost(log: Logged[], wallet: { lm: number }): BrightsideHost {
  const base: Partial<BrightsideHost> = {
    tickHz: HZ,
    moonRadiusM: 1000,
    plotCount: 1000,
    emit<K extends SimEventName>(name: K, payload: SimEventMap[K]) {
      log.push({ name, payload: payload as unknown as Record<string, unknown> });
    },
    isPresent: (s) => s === 0,
    wallet: () => wallet.lm,
    spend: (lm) => {
      wallet.lm -= lm;
    },
    pay: (lm) => {
      wallet.lm += lm;
    },
    shinePolished: () => 0,
    avatarDir: () => false,
    plotDir: () => undefined,
    beaconDir: () => false,
    isSteepPlot: () => false,
    steepPlotIds: () => [],
    albatrossCount: () => 0,
    isNight: () => false,
    rewardEligible: () => true,
    creditTenure: (_s, xp) => xp,
    creditCommendations: () => undefined,
    setRobotMods: () => undefined,
  };
  // Anything else the controller might touch is a harmless no-op.
  return new Proxy(base, {
    get: (target, key) => (key in target ? target[key as keyof BrightsideHost] : () => 0),
  }) as BrightsideHost;
}

const STAMP_ONLY: Partial<ShiftDocketTable> = {
  issueEveryActiveS: 2,
  goalsPerDocket: 1,
  goalRewardIncomeMinutes: 0.5,
  fullDocketBonusIncomeMinutes: 1,
  tierSteps: 3,
  tierTargetScale: 2,
  tierRewardScale: 1.5,
  stageBaseIncome: [{ fromShineFrac: 0, lmPerH: 60000 }],
  templates: [
    {
      id: "docket.stamp_near_early",
      type: "stampPlotsNear",
      stageMinShine: 0,
      stageMaxShine: 1,
      amount: { base: 4, factor: 0 },
    },
  ],
};

function rig(docket: Partial<ShiftDocketTable>) {
  const log: Logged[] = [];
  const wallet = { lm: 0 };
  const host = makeHost(log, wallet);
  const c = new BrightsideController(makeTables(docket));
  let tick = 0;
  const seconds = (n: number): void => {
    for (let i = 0; i < n; i++) {
      tick += HZ;
      c.step(tick, host);
    }
  };
  const stamp = (n: number): void => {
    for (let i = 0; i < n; i++)
      c.observe(
        "plot.polished",
        { tick, plotId: i, credit: "player", creditedSlot: 0 } as unknown as SimEventMap["plot.polished"],
        host,
      );
  };
  return { c, host, log, wallet, seconds, stamp };
}

describe("Shift Docket escalating steps (M4-19)", () => {
  it("issues step 1 at the base target and escalates x2 per step with cumulative progress", () => {
    const r = rig(STAMP_ONLY);
    r.seconds(2);
    const issued = r.log.find((e) => e.name === "docket.issued");
    expect(issued).toBeDefined();
    expect((issued!.payload["goals"] as { amount: number }[])[0]!.amount).toBe(4);
    expect(r.c.docketGoals[0]).toMatchObject({ progress: 0, tier: 0, target: 4, done: false });

    r.stamp(4);
    let done = r.log.filter((e) => e.name === "docket.goal_done");
    expect(done).toHaveLength(1);
    expect(done[0]!.payload).toMatchObject({ tier: 1, tiers: 3, nextAmount: 8, payLm: 500 });
    expect(r.c.docketGoals[0]).toMatchObject({ progress: 4, tier: 1, target: 8, done: false });

    r.stamp(4);
    done = r.log.filter((e) => e.name === "docket.goal_done");
    expect(done[1]!.payload).toMatchObject({ tier: 2, tiers: 3, nextAmount: 16, payLm: 750 });

    r.stamp(20); // overflow past the final target clamps
    done = r.log.filter((e) => e.name === "docket.goal_done");
    expect(done).toHaveLength(3);
    expect(done[2]!.payload).toMatchObject({ tier: 3, tiers: 3, payLm: 1125 });
    expect(done[2]!.payload["nextAmount"]).toBeUndefined();
    expect(r.c.docketGoals[0]).toMatchObject({ progress: 16, done: true });
    const completed = r.log.filter((e) => e.name === "docket.completed");
    expect(completed).toHaveLength(1);
    expect(completed[0]!.payload["bonusLm"]).toBe(1000);
    expect(r.wallet.lm).toBe(500 + 750 + 1125 + 1000);
  });

  it("template `tiers: 1` keeps a goal single-step (no tier fields on the event)", () => {
    const r = rig({
      ...STAMP_ONLY,
      templates: [{ ...STAMP_ONLY.templates![0]!, tiers: 1 }],
    });
    r.seconds(2);
    r.stamp(4);
    const done = r.log.filter((e) => e.name === "docket.goal_done");
    expect(done).toHaveLength(1);
    expect(done[0]!.payload["tier"]).toBeUndefined();
    expect(r.c.docketGoals[0]!.done).toBe(true);
    expect(r.log.some((e) => e.name === "docket.completed")).toBe(true);
  });

  it("no tierSteps in the table = legacy single-step goals", () => {
    // Override the shipped table's tierSteps with "absent".
    const r = rig({ ...STAMP_ONLY, tierSteps: undefined } as unknown as Partial<ShiftDocketTable>);
    r.seconds(2);
    r.stamp(4);
    expect(r.c.docketGoals[0]!.done).toBe(true);
  });
});

describe("Shift Docket rotation (M4-19)", () => {
  const POOL: Partial<ShiftDocketTable> = {
    ...STAMP_ONLY,
    goalsPerDocket: 2,
    templates: [
      { id: "docket.a", type: "stampPlotsNear", stageMinShine: 0, stageMaxShine: 1, amount: { base: 4, factor: 0 } },
      { id: "docket.b", type: "findStrayCargo", stageMinShine: 0, stageMaxShine: 1, amount: { base: 2, factor: 0 } },
      { id: "docket.c", type: "resiteRoosts", stageMinShine: 0, stageMaxShine: 1, amount: { base: 1, factor: 0 } },
      { id: "docket.d", type: "visitOutpost", stageMinShine: 0, stageMaxShine: 1, amount: { base: 1, factor: 0 } },
    ],
  };

  it("consecutive Dockets never repeat a template while the pool has enough others", () => {
    const r = rig(POOL);
    const sets: string[][] = [];
    for (let k = 0; k < 6; k++) {
      r.seconds(2);
      sets.push(r.c.docketGoals.map((g) => g.id));
    }
    for (const s of sets) expect(s).toHaveLength(2);
    for (let k = 1; k < sets.length; k++) for (const id of sets[k]!) expect(sets[k - 1]).not.toContain(id);
  });

  it("is deterministic: two rooms draw the same Docket sequence", () => {
    const a = rig(POOL);
    const b = rig(POOL);
    const draw = (r: ReturnType<typeof rig>): string[] => {
      const out: string[] = [];
      for (let k = 0; k < 5; k++) {
        r.seconds(2);
        out.push(r.c.docketGoals.map((g) => g.id).join(","));
      }
      return out;
    };
    expect(draw(a)).toEqual(draw(b));
  });

  it("small pools still fill the Docket (rotation steps aside)", () => {
    const r = rig({ ...POOL, templates: POOL.templates!.slice(0, 3) });
    for (let k = 0; k < 4; k++) {
      r.seconds(2);
      expect(r.c.docketGoals).toHaveLength(2);
    }
  });
});

describe("Shift Docket save compatibility (M4-19)", () => {
  it("tier and target round-trip through captureState / restoreState", () => {
    const r = rig(STAMP_ONLY);
    r.seconds(2);
    r.stamp(5);
    const saved = r.c.captureState();
    expect(saved.docket.goals[0]).toMatchObject({ progress: 5, tier: 1, target: 8 });
    const back = rig(STAMP_ONLY);
    expect(back.c.restoreState(JSON.parse(JSON.stringify(saved)), back.host)).toBe(true);
    expect(back.c.docketGoals[0]).toMatchObject({ progress: 5, tier: 1, target: 8, done: false });
    back.stamp(3);
    expect(back.log.filter((e) => e.name === "docket.goal_done")[0]!.payload).toMatchObject({ tier: 2 });
  });

  it("old saves without tier/target still parse and count against the live step-1 target", () => {
    const parsed = CustomProgressionStateSchema.parse({
      docket: {
        issuedCount: 1,
        issuedTodayUtc: 1,
        activeSeconds: 0,
        goals: [{ id: "docket.stamp_near_early", progress: 3, done: false }],
      },
    });
    expect(parsed.docket.goals[0]!.tier).toBeUndefined();
    const r = rig(STAMP_ONLY);
    expect(r.c.restoreState(parsed, r.host)).toBe(true);
    r.stamp(1);
    expect(r.log.filter((e) => e.name === "docket.goal_done")[0]!.payload).toMatchObject({ tier: 1, nextAmount: 8 });
  });
});

describe("devForceDocket (dev capture hook)", () => {
  it("issues a Docket immediately, ahead of the active-time clock", () => {
    const r = rig({ ...STAMP_ONLY, issueEveryActiveS: 9999 });
    r.seconds(2);
    expect(r.log.some((e) => e.name === "docket.issued")).toBe(false);
    expect(r.c.devForceDocket(40, r.host)).toBe(true);
    expect(r.log.filter((e) => e.name === "docket.issued")).toHaveLength(1);
    expect(r.c.docketGoals).toHaveLength(1);
  });
});
