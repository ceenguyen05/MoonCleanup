// M4-19: Shift Docket view shows escalating steps and reads the frozen step target from state.
import { ZERO_CUSTOM_PROGRESSION_STATE, type CustomProgressionState } from "@moon-cleanup/shared";
import { describe, expect, it } from "vitest";
import { formatString, STRINGS } from "../strings";
import { docketView } from "./progression-model";

function withGoals(goals: CustomProgressionState["docket"]["goals"]): CustomProgressionState {
  return {
    ...ZERO_CUSTOM_PROGRESSION_STATE,
    docket: { issuedCount: 2, issuedTodayUtc: 2, activeSeconds: 0, goals },
  };
}

describe("docketView steps (M4-19)", () => {
  it("uses the state target and 1-based step of a tiered goal", () => {
    const v = docketView(withGoals([{ id: "docket.stamp_near_early", progress: 5, done: false, tier: 1, target: 8 }]), {
      "docket.stamp_near_early": 4,
    });
    const g = v.goals[0]!;
    expect(g.amount).toBe(8);
    expect(g.step).toBe(2);
    expect(g.steps).toBe(3);
    expect(g.label).toBe(STRINGS.progression.docket.goalNames["docket.stamp_near_early"]);
    expect(v.complete).toBe(false);
  });

  it("single-step templates report one step; done goals sit on their last step", () => {
    const v = docketView(
      withGoals([
        { id: "docket.visit_outpost", progress: 1, done: true, tier: 0, target: 1 },
        { id: "docket.find_stray_cargo", progress: 12, done: true, tier: 2, target: 12 },
      ]),
      {},
    );
    expect(v.goals[0]).toMatchObject({ steps: 1, step: 1 });
    expect(v.goals[1]).toMatchObject({ steps: 3, step: 3 });
    expect(v.complete).toBe(true);
  });

  it("falls back to the issued amount for saves without a target", () => {
    const v = docketView(withGoals([{ id: "docket.stamp_near_early", progress: 2, done: false }]), {
      "docket.stamp_near_early": 4,
    });
    expect(v.goals[0]).toMatchObject({ amount: 4, step: 1 });
  });

  it("step string formats cheerfully", () => {
    expect(formatString(STRINGS.progression.docket.step, { n: 2, total: 3 })).toBe("Step 2 of 3");
  });
});
