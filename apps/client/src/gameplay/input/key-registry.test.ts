import { describe, expect, it } from "vitest";
import { DEFAULT_BINDINGS } from "./bindings";
import { bindingKeyRows, findKeyConflicts, FIXED_KEYS } from "./key-registry";

describe("default key conflicts (game-feel-and-controls 6.1)", () => {
  it("has no duplicate default key within one context", () => {
    expect(findKeyConflicts()).toEqual([]);
  });

  it("keeps M for the Survey Globe, mounts on E and moves Relay Pad off J", () => {
    const owners = (code: string) => FIXED_KEYS.filter((k) => k.code === code).map((k) => k.action);
    expect(owners("KeyM")).toEqual(["surveyGlobe"]);
    expect(owners("KeyJ")).toEqual(["beaconRunPanel"]);
    expect(owners("F4")).toEqual(["relayPad"]);
    expect(DEFAULT_BINDINGS["KeyE"]).toBe("interact");
  });

  it("detects a conflict between the binding table and a fixed key", () => {
    const conflicts = findKeyConflicts(DEFAULT_BINDINGS, [
      { code: "KeyE", contexts: ["always"], action: "stolen", owner: "test" },
    ]);
    expect(conflicts).toEqual([{ code: "KeyE", a: "interact@bindings", b: "stolen@test" }]);
  });

  it("allows one key in disjoint contexts and two listeners for the same action", () => {
    expect(
      findKeyConflicts({}, [
        { code: "KeyR", contexts: ["always"], action: "roster", owner: "a" },
        { code: "KeyR", contexts: ["photo"], action: "photoReset", owner: "b" },
        { code: "KeyO", contexts: ["robotCard"], action: "ground", owner: "c" },
        { code: "KeyO", contexts: ["machineCard"], action: "other", owner: "d" },
        { code: "KeyN", contexts: ["onFoot"], action: "lampCycle", owner: "e" },
        { code: "KeyN", contexts: ["onFoot"], action: "lampCycle", owner: "f" },
      ]),
    ).toEqual([]);
  });

  it("classifies seat switch as a vehicle key (T opens Travel only on foot)", () => {
    const t = bindingKeyRows(DEFAULT_BINDINGS).find((r) => r.code === "KeyT");
    expect(t?.contexts).toEqual(["vehicle"]);
    expect(FIXED_KEYS.find((k) => k.code === "KeyT")?.contexts).toEqual(["onFoot"]);
  });

  it("skips mouse, wheel and pad devices", () => {
    const codes = bindingKeyRows(DEFAULT_BINDINGS).map((r) => r.code);
    expect(codes.some((c) => /^(Mouse|Pad|Wheel)/.test(c))).toBe(false);
  });
});
