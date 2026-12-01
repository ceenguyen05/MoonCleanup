import { describe, expect, test } from "vitest";
import { ASSIST_MARGIN_RAD, SweepLookAssist, sweepAssistPitch } from "./sweep-look-assist";

function rig(init: { pitch?: number; onFoot?: boolean; reduced?: boolean } = {}) {
  const s = { pitch: init.pitch ?? -0.14, down: false, onFoot: init.onFoot ?? true };
  const assist = new SweepLookAssist({
    onFoot: () => s.onFoot,
    toolDown: () => s.down,
    getPitch: () => s.pitch,
    setPitch: (p) => {
      s.pitch = p;
    },
    reachM: () => 1.2,
    eyeHeightM: () => 1.55,
    vfovDeg: () => 60,
    reducedMotion: () => init.reduced === true,
  });
  return { s, assist };
}

describe("sweep look assist", () => {
  test("target keeps the Desk Duster contact point inside the bottom edge", () => {
    const p = sweepAssistPitch(1.2, 1.55, 60);
    const below = Math.atan2(1.55, 1.2);
    // Bottom edge of the view at the target pitch sits ASSIST_MARGIN_RAD below the contact point.
    expect(p - Math.PI / 6).toBeCloseTo(-below - ASSIST_MARGIN_RAD, 6);
    expect(p).toBeLessThan(-0.3);
    expect(sweepAssistPitch(20, 1.55, 60)).toBe(0);
  });

  test("eases the view down after a press in first person and stops at the target", () => {
    const { s, assist } = rig();
    const target = sweepAssistPitch(1.2, 1.55, 60);
    let t = 0;
    assist.pump(t);
    s.down = true;
    for (let i = 0; i < 120; i++) assist.pump((t += 16));
    expect(s.pitch).toBe(target);
    expect(assist.easing).toBe(false);
  });

  test("player look input ends the assist; a later press starts it again", () => {
    const { s, assist } = rig();
    let t = 0;
    assist.pump(t);
    s.down = true;
    assist.pump((t += 16));
    assist.pump((t += 16));
    s.pitch = 0.2; // the player looks up
    for (let i = 0; i < 60; i++) assist.pump((t += 16));
    expect(s.pitch).toBe(0.2);
    s.down = false;
    assist.pump((t += 16));
    s.down = true;
    for (let i = 0; i < 120; i++) assist.pump((t += 16));
    expect(s.pitch).toBe(sweepAssistPitch(1.2, 1.55, 60));
  });

  test("does nothing while already looking low, in a vehicle or third person", () => {
    const low = rig({ pitch: -0.9 });
    low.assist.pump(0);
    low.s.down = true;
    for (let i = 0; i < 30; i++) low.assist.pump(16 * (i + 1));
    expect(low.s.pitch).toBe(-0.9);
    const seated = rig({ onFoot: false });
    seated.assist.pump(0);
    seated.s.down = true;
    for (let i = 0; i < 30; i++) seated.assist.pump(16 * (i + 1));
    expect(seated.s.pitch).toBe(-0.14);
  });

  test("reduced motion jumps straight to the target", () => {
    const { s, assist } = rig({ reduced: true });
    assist.pump(0);
    s.down = true;
    assist.pump(16);
    expect(s.pitch).toBe(sweepAssistPitch(1.2, 1.55, 60));
  });
});
