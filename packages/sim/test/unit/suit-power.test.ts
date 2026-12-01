// Suit power (M4-07): drain with Lope and tool use, recharge at an Outpost / in a vehicle / standing still, suit.warning
// once per downward crossing with hysteresis, gentle brownout at 0 (slower movement, never death), transient state.
import { describe, expect, test } from "vitest";
import { loadGameData } from "@moon-cleanup/game-data";
import { INPUT_AXIS_MAX, INPUT_BUTTON_MASK as M, type RoomSimEvent, type SimInputCommand } from "@moon-cleanup/shared";
import {
  createSimConfig,
  SUIT_ACT_RIDING,
  SUIT_ACT_STILL,
  SUIT_ACT_WALK,
  SUIT_EV_BROWNOUT,
  SUIT_EV_LOW_BASE,
  SUIT_EV_RESTORED,
  SUIT_POWER_FULL,
  SuitPower,
  SuitPowerReadout,
  SuitReadout,
  type MoonRoomSim,
  type SuitPowerTuning,
} from "../../src";
import { flatWorld, makeSim, PLAYER } from "../support/world";

const data = loadGameData();
const cfg = createSimConfig(data);
const tun = cfg.suitPower as SuitPowerTuning;

function events(sp: SuitPower): number[] {
  return Array.from(sp.events.subarray(0, sp.eventCount));
}

describe("suit power tuning", () => {
  test("is resolved from movement.json suitPower in integer units", () => {
    expect(tun).not.toBeNull();
    const p = data.movement.suitPower!;
    expect(tun.lopeDrainPerTick).toBe(Math.round((p.lopeDrainPctPerS * SUIT_POWER_FULL) / 100 / cfg.tickHz));
    expect(tun.warnUnits).toEqual(p.warnPcts.map((w) => Math.round((w * SUIT_POWER_FULL) / 100)));
    for (let k = 1; k < tun.warnUnits.length; k++) expect(tun.warnUnits[k]!).toBeLessThan(tun.warnUnits[k - 1]!);
    for (let k = 0; k < tun.warnUnits.length; k++) expect(tun.rearmUnits[k]!).toBeGreaterThan(tun.warnUnits[k]!);
    expect(tun.brownoutClearUnits).toBeGreaterThan(0);
    expect(tun.lopeDrainPerTick).toBeGreaterThan(0);
    expect(tun.toolDrainPerTick).toBeGreaterThan(0);
  });
});

describe("SuitPower rules", () => {
  test("Lope and tool drain add up; walking neither drains nor charges", () => {
    const sp = new SuitPower(tun, 2);
    for (let i = 0; i < 20; i++) sp.step(0, SUIT_ACT_WALK, false, true, false);
    expect(sp.power[0]).toBe(SUIT_POWER_FULL - 20 * tun.lopeDrainPerTick);
    sp.step(0, SUIT_ACT_WALK, false, true, true);
    expect(sp.power[0]).toBe(SUIT_POWER_FULL - 20 * tun.lopeDrainPerTick - tun.lopeDrainPerTick - tun.toolDrainPerTick);
    const before = sp.power[0]!;
    for (let i = 0; i < 100; i++) sp.step(0, SUIT_ACT_WALK, false, false, false);
    expect(sp.power[0]).toBe(before);
    expect(sp.power[1]).toBe(SUIT_POWER_FULL);
  });

  test("standing still recharges only after the still delay; never above full", () => {
    const sp = new SuitPower(tun, 1);
    sp.power[0] = 100_000;
    for (let i = 0; i < tun.stillDelayTicks; i++) sp.step(0, SUIT_ACT_STILL, false, false, false);
    expect(sp.power[0]).toBe(100_000);
    sp.step(0, SUIT_ACT_STILL, false, false, false);
    expect(sp.power[0]).toBe(100_000 + tun.stillRechargePerTick);
    expect(sp.charging[0]).toBe(1);
    // Moving resets the still timer.
    sp.step(0, SUIT_ACT_WALK, false, false, false);
    sp.step(0, SUIT_ACT_STILL, false, false, false);
    expect(sp.power[0]).toBe(100_000 + tun.stillRechargePerTick);
    sp.power[0] = SUIT_POWER_FULL - 1;
    for (let i = 0; i < tun.stillDelayTicks + 3; i++) sp.step(0, SUIT_ACT_STILL, false, false, false);
    expect(sp.power[0]).toBe(SUIT_POWER_FULL);
  });

  test("Outpost and vehicle recharge win over drain", () => {
    const sp = new SuitPower(tun, 1);
    sp.power[0] = 0;
    sp.step(0, SUIT_ACT_WALK, true, true, true);
    expect(sp.power[0]).toBe(tun.outpostRechargePerTick);
    sp.step(0, SUIT_ACT_RIDING, false, false, false);
    expect(sp.power[0]).toBe(tun.outpostRechargePerTick + tun.vehicleRechargePerTick);
  });

  test("warns once per downward crossing and re-arms only past threshold + hysteresis", () => {
    const sp = new SuitPower(tun, 1);
    const w0 = tun.warnUnits[0]!;
    sp.power[0] = w0 + tun.lopeDrainPerTick; // one tick above: the next Lope tick lands exactly on it (not below)
    sp.step(0, SUIT_ACT_WALK, false, true, false);
    expect(events(sp)).toEqual([]);
    sp.step(0, SUIT_ACT_WALK, false, true, false);
    expect(events(sp)).toEqual([SUIT_EV_LOW_BASE + 0]);
    for (let i = 0; i < 5; i++) {
      sp.step(0, SUIT_ACT_WALK, false, true, false);
      expect(events(sp)).toEqual([]);
    }
    // Back above the threshold but below the re-arm level: dropping again stays quiet (no flapping).
    sp.power[0] = tun.rearmUnits[0]! - 1;
    sp.step(0, SUIT_ACT_WALK, false, false, false);
    sp.power[0] = w0 - 1;
    sp.step(0, SUIT_ACT_WALK, false, false, false);
    expect(events(sp)).toEqual([]);
    // Past the re-arm level: the next crossing warns again.
    sp.power[0] = tun.rearmUnits[0]!;
    sp.step(0, SUIT_ACT_WALK, false, false, false);
    sp.power[0] = w0 - 1;
    sp.step(0, SUIT_ACT_WALK, false, false, false);
    expect(events(sp)).toEqual([SUIT_EV_LOW_BASE + 0]);
    expect(sp.warnLevelOf(0)).toBe(0);
  });

  test("a big drop crossing several thresholds warns each, mildest first, then browns out and restores", () => {
    const sp = new SuitPower(tun, 1);
    sp.power[0] = 1;
    sp.step(0, SUIT_ACT_WALK, false, true, false);
    const low = tun.warnUnits.map((_, k) => SUIT_EV_LOW_BASE + k);
    expect(events(sp)).toEqual([...low, SUIT_EV_BROWNOUT]);
    expect(sp.power[0]).toBe(0);
    expect(sp.brownout[0]).toBe(1);
    expect(sp.warnLevelOf(0)).toBe(tun.warnUnits.length - 1);
    // Still at 0: no repeat.
    sp.step(0, SUIT_ACT_WALK, false, true, false);
    expect(events(sp)).toEqual([]);
    // Recharge: brownout holds until the clear level.
    sp.power[0] = tun.brownoutClearUnits - tun.vehicleRechargePerTick - 1;
    sp.step(0, SUIT_ACT_RIDING, false, false, false);
    expect(sp.brownout[0]).toBe(1);
    sp.step(0, SUIT_ACT_RIDING, false, false, false);
    expect(events(sp)).toContain(SUIT_EV_RESTORED);
    expect(sp.brownout[0]).toBe(0);
  });

  test("readout, reset and null tuning", () => {
    const sp = new SuitPower(tun, 2);
    sp.power[1] = SUIT_POWER_FULL / 2;
    const r = new SuitPowerReadout();
    sp.readout(1, r);
    expect(r).toMatchObject({ enabled: true, pct: 50, power01: 0.5, warnLevel: -1, brownout: false });
    sp.reset();
    expect(sp.power[1]).toBe(SUIT_POWER_FULL);
    const off = new SuitPower(null, 1);
    off.step(0, SUIT_ACT_WALK, false, true, true);
    expect(off.power[0]).toBe(SUIT_POWER_FULL);
    expect(off.eventCount).toBe(0);
    off.readout(0, r);
    expect(r.enabled).toBe(false);
  });
});

// ---- room integration ---------------------------------------------------------------------------------------------

const FAR_ONLY = [{ id: "Far", x: 0, y: -1, z: 0 }];

function input(seq: number, moveY: number, buttons: number): SimInputCommand {
  return { seq, moveX: 0, moveY, yaw: 0, pitch: 0, buttons, toolParam: 0 } as SimInputCommand;
}

function run(sim: MoonRoomSim, ticks: number, moveY: number, buttons: number): void {
  for (let i = 0; i < ticks; i++) {
    sim.applyInput(0, input(i, moveY, buttons));
    sim.step(cfg.dt);
  }
}

function warnings(sim: MoonRoomSim): { kind: string; level: number; thresholdPct: number }[] {
  const out: { kind: string; level: number; thresholdPct: number }[] = [];
  sim.onEvent((e: RoomSimEvent) => {
    if (e.name === "suit.warning") out.push(e.payload as never);
  });
  return out;
}

describe("MoonRoomSim suit power", () => {
  test("Loping away from any Outpost drains; at the home Outpost it does not", () => {
    const away = makeSim(flatWorld(), { outposts: FAR_ONLY });
    away.addActor(0, PLAYER);
    run(away, 40, INPUT_AXIS_MAX, M.lope);
    expect(away.suitPower.power[0]).toBe(SUIT_POWER_FULL - 40 * tun.lopeDrainPerTick);
    // An Outpost pad right at the spawn point: inside its radius the suit charges instead.
    const probe = makeSim(flatWorld(), { outposts: FAR_ONLY });
    probe.addActor(0, PLAYER);
    const p0 = (probe as unknown as { avatars: { px: number; py: number; pz: number }[] }).avatars[0]!;
    const home = makeSim(flatWorld(), { outposts: [{ id: "Home", x: p0.px, y: p0.py, z: p0.pz }] });
    home.addActor(0, PLAYER);
    run(home, 40, INPUT_AXIS_MAX, M.lope);
    expect(home.suitPower.power[0]).toBe(SUIT_POWER_FULL);
  });

  test("emits suit.warning low -> brownout -> restored, and the suit read-out follows", () => {
    const sim = makeSim(flatWorld(), { outposts: FAR_ONLY });
    sim.addActor(0, PLAYER);
    const got = warnings(sim);
    sim.suitPower.power[0] = tun.warnUnits[0]! + 1;
    run(sim, 2, INPUT_AXIS_MAX, M.lope);
    expect(got).toEqual([
      expect.objectContaining({ actorSlot: 0, kind: "low", level: 0, thresholdPct: tun.warnPcts[0] }),
    ]);
    sim.suitPower.power[0] = 1;
    run(sim, 1, INPUT_AXIS_MAX, M.lope);
    expect(got.map((g) => g.kind)).toEqual(["low", ...tun.warnUnits.slice(1).map(() => "low"), "brownout"]);
    const r = new SuitReadout();
    expect(sim.suitReadout(0, r)).toBe(true);
    expect(r.power).toMatchObject({ enabled: true, pct: 0, brownout: true });
    // Stand still until the suit recovers: restored fires once.
    run(sim, tun.stillDelayTicks + Math.ceil(tun.brownoutClearUnits / tun.stillRechargePerTick) + 2, 0, 0);
    expect(got.at(-1)!.kind).toBe("restored");
    expect(got.at(-1)!.thresholdPct).toBe(tun.brownoutClearPct);
    expect(got.filter((g) => g.kind === "restored")).toHaveLength(1);
  });

  test("brownout slows movement; power is not in the state hash", () => {
    const a = makeSim(flatWorld(), { outposts: FAR_ONLY });
    const b = makeSim(flatWorld(), { outposts: FAR_ONLY });
    a.addActor(0, PLAYER);
    b.addActor(0, PLAYER);
    b.suitPower.power[0] = SUIT_POWER_FULL / 2;
    expect(b.stateHash()).toBe(a.stateHash());
    b.suitPower.power[0] = 0;
    b.suitPower.brownout[0] = 1;
    run(a, 60, INPUT_AXIS_MAX, 0);
    run(b, 60, INPUT_AXIS_MAX, 0);
    type V = { avatars: { vx: number; vy: number; vz: number }[] };
    const va = (a as unknown as V).avatars[0]!;
    const vb = (b as unknown as V).avatars[0]!;
    const da = Math.hypot(va.vx, va.vy, va.vz);
    const db = Math.hypot(vb.vx, vb.vy, vb.vz);
    expect(db).toBeGreaterThan(0);
    expect(db).toBeLessThan(da);
    expect(db / da).toBeCloseTo(tun.brownoutSpeedMult, 1);
  });

  test("same inputs give the same power and events (deterministic)", () => {
    const mk = () => {
      const sim = makeSim(flatWorld(), { outposts: FAR_ONLY });
      sim.addActor(0, PLAYER);
      sim.suitPower.power[0] = tun.warnUnits[0]! + 500;
      return { sim, got: warnings(sim) };
    };
    const x = mk();
    const y = mk();
    for (const s of [x, y]) {
      run(s.sim, 30, INPUT_AXIS_MAX, M.lope | M.toolPrimary);
      run(s.sim, 50, 0, 0);
    }
    expect(Array.from(x.sim.suitPower.power)).toEqual(Array.from(y.sim.suitPower.power));
    expect(x.got).toEqual(y.got);
    expect(x.got.length).toBeGreaterThan(0);
  });
});
