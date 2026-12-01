// Solo prediction against the authoritative MoonRoomSim (the worker's sim) with the worker's input-queue rules.
// Proves the predictor models walking AND sweeping exactly when the worker consumes one input per tick, and shows
// that a starved tick (the worker repeats the last input without consuming a seq) is what produces the decimetre
// corrections seen in the browser smoke; the pump's one-input prefill keeps the queue fed.
import v8 from "node:v8";
import vm from "node:vm";
import {
  INPUT_BUTTON_MASK,
  STANDARD_GRID_PARAMS,
  type ContractId,
  type RequestId,
  type SimInputCommand,
} from "@moon-cleanup/shared";
import { loadGameData } from "@moon-cleanup/game-data";
import {
  MoonRoomSim,
  PromotionsBoard,
  boardLevelsFromRecord,
  boardMoveSpeedMult,
  createRoomDustLedger,
  toolCodeOf,
  type SimWorld,
} from "@moon-cleanup/sim";
import { OwnAvatarPredictor } from "../net/predictor";
import { createPlotGrid } from "@moon-cleanup/world";
import { describe, expect, it } from "vitest";
import { FLAT_GROUND, InputPump, InputState, SoloPredictor } from "./index";

const data = loadGameData();
const grid = createPlotGrid(STANDARD_GRID_PARAMS);
const world: SimWorld = { grid, ground: FLAT_GROUND };

function newSim(walletLm?: number): MoonRoomSim {
  const sim = new MoonRoomSim({
    data,
    world,
    ledger: createRoomDustLedger(grid, data, { tickHz: 20 }),
    contractId: "00000000-0000-4000-8000-0000000000ab" as ContractId,
    shiftType: "private",
    tickHz: 20,
    snapshotHz: 10,
    ...(walletLm === undefined ? {} : { walletLm }),
  });
  sim.addActor(0, { playerId: "p" as never, displayName: "P", role: "holder" });
  sim.onEvent(() => undefined);
  return sim;
}

/** Runs `ticks` worker ticks; `starveAt` ticks get no new input (worker repeats the last one, seq not consumed). */
function run(buttons: number, ticks: number, starveAt: ReadonlySet<number> = new Set()): number[] {
  const sim = newSim();
  const clock = { nowMs: 0 };
  const p = new SoloPredictor(sim.config, FLAT_GROUND, () => clock.nowMs);
  p.setTool(sim.toolState(0).toolCode);
  p.reconcile(sim.avatar(0), 0);
  const corrections: number[] = [];
  const queue: SimInputCommand[] = [];
  let last: SimInputCommand | null = null;
  let seq = 0;
  for (let t = 0; t < ticks; t++) {
    if (!starveAt.has(t)) {
      seq++;
      const cmd: SimInputCommand = {
        seq,
        moveX: 40,
        moveY: 127,
        yaw: (t * 300) & 0xffff,
        pitch: -30,
        buttons,
        toolParam: 200,
      };
      p.predict(cmd);
      queue.push(cmd);
    }
    const next = queue.shift();
    if (next !== undefined) last = next;
    if (last !== null) sim.applyInput(0, last);
    sim.step(sim.config.dt);
    clock.nowMs += 50;
    if (last !== null) {
      p.reconcile(sim.avatar(0), last.seq);
      corrections.push(p.stats.lastCorrectionM);
    }
  }
  return corrections;
}

describe("Solo prediction vs the worker's MoonRoomSim", () => {
  it("walking and walking + sweeping predict exactly (the tool's sweep speed is modelled)", () => {
    const walk = run(0, 120);
    const sweep = run(INPUT_BUTTON_MASK.toolPrimary, 120);
    expect(Math.max(...walk)).toBeLessThan(1e-9);
    expect(Math.max(...sweep)).toBeLessThan(1e-9);
  });

  it("Holster gating: a bought tool replaces the carried one at once; prediction follows the equipped tool", () => {
    // Detailing input (primary + secondary): the Desk Duster details (detailingSpeedMult), the Squeegee does not, so
    // the predicted walk speed depends on which tool is in the single Holster slot.
    const buttons = INPUT_BUTTON_MASK.toolPrimary | INPUT_BUTTON_MASK.toolSecondary;
    const sim = newSim(500);
    const cfg = sim.config;
    const duster = toolCodeOf(cfg, "tool.desk_duster");
    const squeegee = toolCodeOf(cfg, "tool.crescent_squeegee");
    expect(cfg.toolFeel.detailingSpeedMult).not.toBe(1);
    expect(sim.toolState(0).toolCode).toBe(duster);
    const clock = { nowMs: 0 };
    const p = new SoloPredictor(cfg, FLAT_GROUND, () => clock.nowMs);
    p.setTool(sim.toolState(0).toolCode);
    p.reconcile(sim.avatar(0), 0);
    const BUY = 40;
    const corrections: number[] = [];
    for (let t = 0; t < 120; t++) {
      const cmd: SimInputCommand = { seq: t + 1, moveX: 0, moveY: 127, yaw: 0, pitch: -30, buttons, toolParam: 200 };
      p.predict(cmd);
      if (t === BUY) {
        sim.applyIntent(0, {
          kind: "purchase",
          requestId: "00000000-0000-4000-8000-0000000000f1" as RequestId,
          itemId: "tool.crescent_squeegee",
        });
        // Auto-equip: no select_tool needed, and with one slot a select_tool for slot 1 is a no-op.
        expect(sim.toolState(0).toolCode).toBe(squeegee);
        sim.applyIntent(0, { kind: "select_tool", slot: 1 });
        expect(sim.toolState(0).toolCode).toBe(squeegee);
      }
      sim.applyInput(0, cmd);
      sim.step(cfg.dt);
      clock.nowMs += 50;
      p.reconcile(sim.avatar(0), cmd.seq);
      corrections.push(p.stats.lastCorrectionM);
      // What GameplayModule does on each shift state: the predictor takes the authoritative equipped tool.
      p.setTool(sim.toolState(0).toolCode);
    }
    // Exact before the purchase and after the tool change lands; only the purchase tick (predicted with the old tool
    // before the authoritative switch arrived) is corrected.
    // The equip starts the sim's holster swap timer (no work for holsterSwapTicks), which the predictor does not model
    // (net/predictor.ts header): a few centimetre corrections inside that window, exact again once it ends.
    const settle = BUY + cfg.holsterSwapTicks + 1;
    expect(Math.max(...corrections.slice(0, BUY))).toBeLessThan(1e-9);
    expect(corrections[BUY]!).toBeGreaterThan(1e-6);
    expect(Math.max(...corrections.slice(BUY, settle))).toBeLessThan(0.1);
    expect(Math.max(...corrections.slice(settle))).toBeLessThan(1e-9);
  });

  it("a starved worker tick (no queued input) is the decimetre correction seen in the smoke", () => {
    const c = run(INPUT_BUTTON_MASK.toolPrimary, 120, new Set([40, 80]));
    expect(Math.max(...c)).toBeGreaterThan(0.03);
  });

  it("the pump prefills one input when a sink appears, so a frame of jitter never starves the worker", () => {
    const pump = new InputPump(new InputState(), 20);
    let sent = 0;
    pump.setSink({ sendInput: () => sent++ });
    pump.update({ dt: 1 / 60, nowMs: 0 });
    expect(sent).toBe(2);
    for (let f = 1; f <= 60; f++) pump.update({ dt: 1 / 60, nowMs: f * 16.7 });
    expect(sent).toBeGreaterThanOrEqual(22); // 2 + one per tick (20 per second)
    expect(sent).toBeLessThanOrEqual(23);
  });
});

describe("Solo prediction under suit brownout (stepActor brownoutPick)", () => {
  /** Worker sim with only a far Outpost (no recharge at spawn) and the own suit nearly empty. */
  function brownSim(): MoonRoomSim {
    const sim = new MoonRoomSim({
      data,
      world,
      ledger: createRoomDustLedger(grid, data, { tickHz: 20 }),
      contractId: "00000000-0000-4000-8000-0000000000ac" as ContractId,
      shiftType: "private",
      tickHz: 20,
      snapshotHz: 10,
      outposts: [{ id: "Far", x: 0, y: -1, z: 0 }],
    });
    sim.addActor(0, { playerId: "p" as never, displayName: "P", role: "holder" });
    sim.suitPower.power[0] = 3 * sim.config.suitPower!.lopeDrainPerTick;
    return sim;
  }

  /** Lopes 120 ticks; `follow` = drive the multiplier from own-slot `suit.warning` exactly as GameplayModule does. */
  function lope(follow: boolean): { corrections: number[]; brownTicks: number } {
    const sim = brownSim();
    const mult = sim.config.suitPower!.brownoutSpeedMult;
    const clock = { nowMs: 0 };
    const p = new SoloPredictor(sim.config, FLAT_GROUND, () => clock.nowMs);
    sim.onEvent((e) => {
      if (!follow || e.name !== "suit.warning" || e.payload.actorSlot !== 0 || e.payload.kind === "low") return;
      p.setSuitSpeedMult(e.payload.kind === "brownout" ? mult : 1);
    });
    p.setTool(sim.toolState(0).toolCode);
    p.reconcile(sim.avatar(0), 0);
    const corrections: number[] = [];
    let brownTicks = 0;
    for (let t = 0; t < 120; t++) {
      const cmd: SimInputCommand = {
        seq: t + 1,
        moveX: 30,
        moveY: 127,
        yaw: (t * 200) & 0xffff,
        pitch: -30,
        buttons: INPUT_BUTTON_MASK.lope,
        toolParam: 0,
      };
      p.predict(cmd);
      sim.applyInput(0, cmd);
      sim.step(sim.config.dt);
      clock.nowMs += 50;
      p.reconcile(sim.avatar(0), cmd.seq);
      corrections.push(p.stats.lastCorrectionM);
      brownTicks += sim.suitPower.brownout[0]!;
    }
    return { corrections, brownTicks };
  }

  it("following the own-slot brownout event, prediction matches the browned-out sim exactly", () => {
    expect(data.movement.suitPower?.brownoutSpeedMult ?? 1).toBeLessThan(1);
    const on = lope(true);
    expect(on.brownTicks).toBeGreaterThan(100);
    expect(Math.max(...on.corrections)).toBeLessThan(1e-9);
    // Without the multiplier the old ripple shows every browned-out tick (the bug this guards; ~2 cm per tick at this
    // 1-tick ack latency, more at the worker's real 1-2 ticks).
    const off = lope(false);
    expect(Math.min(...off.corrections.slice(10))).toBeGreaterThan(0.01);
  });

  it("predict + reconcile with the brownout multiplier allocate nothing per tick", () => {
    const sim = brownSim();
    const p = new SoloPredictor(sim.config, FLAT_GROUND, () => 0);
    p.setTool(sim.toolState(0).toolCode);
    p.reconcile(sim.avatar(0), 0);
    p.setSuitSpeedMult(sim.config.suitPower!.brownoutSpeedMult);
    const cmd = { seq: 0, moveX: 30, moveY: 127, yaw: 0, pitch: -30, buttons: INPUT_BUTTON_MASK.lope, toolParam: 0 };
    const tick = (i: number): void => {
      cmd.seq = (cmd.seq + 1) & 0xffff;
      cmd.yaw = (i * 200) & 0xffff;
      p.predict(cmd);
      if ((i & 1) === 1) {
        // A Self two inputs behind, then replay of the unacknowledged inputs at the browned-out speed.
        p.reconcile(p.state, (cmd.seq - 2) & 0xffff);
      }
    };
    for (let i = 0; i < 20_000; i++) tick(i);
    v8.setFlagsFromString("--expose-gc");
    const gc = vm.runInNewContext("gc") as () => void;
    let grew = Number.POSITIVE_INFINITY;
    for (let w = 0; w < 3; w++) {
      gc();
      const before = process.memoryUsage().heapUsed;
      for (let i = 0; i < 100_000; i++) tick(i);
      grew = Math.min(grew, process.memoryUsage().heapUsed - before);
    }
    expect(grew).toBeLessThan(1.5 * 1024 * 1024);
  });
});

describe("Solo and online prediction with board move speed and Lope Training (stepActor mods)", () => {
  const UPGRADES = { "node.cadence": 2 };

  function modSim(): MoonRoomSim {
    const sim = new MoonRoomSim({
      data,
      world,
      ledger: createRoomDustLedger(grid, data, { tickHz: 20 }),
      contractId: "00000000-0000-4000-8000-0000000000ad" as ContractId,
      shiftType: "private",
      tickHz: 20,
      snapshotHz: 10,
      sharedUpgrades: UPGRADES,
    });
    sim.addActor(0, { playerId: "p" as never, displayName: "P", role: "holder" });
    return sim;
  }

  /** Walks then Lopes (+ sweeps) 120 ticks; `follow` = feed both predictors the mods as GameplayModule / OnlineRoom do. */
  function drive(follow: boolean): { solo: number[]; online: number[] } {
    const sim = modSim();
    const board = new PromotionsBoard(data);
    const clock = { nowMs: 0 };
    const p = new SoloPredictor(sim.config, FLAT_GROUND, () => clock.nowMs);
    const o = new OwnAvatarPredictor(sim.config, FLAT_GROUND);
    sim.onEvent((e) => {
      if (!follow || e.name !== "member.modifiers_changed" || e.payload.actorSlot !== 0) return;
      p.setLopeSpeedMult(e.payload.modifiers.lopeSpeedMult);
      o.setLopeSpeedMult(e.payload.modifiers.lopeSpeedMult);
    });
    sim.setMemberProfile(0, {
      lockerOwned: [],
      lockerEquipped: null,
      commendationsBalance: 0,
      benefits: ["benefit.lope_training"],
    });
    if (follow) {
      const mult = boardMoveSpeedMult(board, boardLevelsFromRecord(board, UPGRADES, new Uint8Array(board.count)));
      expect(mult).toBe(sim.mods.moveSpeedMult);
      p.setMoveSpeedMult(mult);
      o.setMoveSpeedMult(mult);
    }
    const tool = sim.toolState(0).toolCode;
    p.setTool(tool);
    o.setTool(tool);
    p.reconcile(sim.avatar(0), 0);
    o.start(sim.avatar(0) as never, 0);
    const solo: number[] = [];
    const online: number[] = [];
    for (let t = 0; t < 120; t++) {
      const buttons = t < 40 ? 0 : t < 80 ? INPUT_BUTTON_MASK.lope : INPUT_BUTTON_MASK.toolPrimary;
      const cmd: SimInputCommand = {
        seq: t + 1,
        moveX: 30,
        moveY: 127,
        yaw: (t * 200) & 0xffff,
        pitch: -30,
        buttons,
        toolParam: 200,
      };
      p.predict(cmd);
      o.predict(cmd);
      sim.applyInput(0, cmd);
      sim.step(sim.config.dt);
      clock.nowMs += 50;
      p.reconcile(sim.avatar(0), cmd.seq);
      solo.push(p.stats.lastCorrectionM);
      online.push(o.reconcile(sim.avatar(0) as never, cmd.seq));
    }
    return { solo, online };
  }

  it("following the board levels and the own member modifiers, both predictors match the sim exactly", () => {
    expect(modSim().mods.moveSpeedMult).toBeGreaterThan(1);
    const on = drive(true);
    expect(Math.max(...on.solo)).toBeLessThan(1e-9);
    expect(Math.max(...on.online)).toBeLessThan(1e-9);
    // Without the mods the old ripple shows (the bug this guards).
    const off = drive(false);
    expect(Math.max(...off.solo.slice(5))).toBeGreaterThan(1e-3);
    expect(Math.max(...off.online.slice(5))).toBeGreaterThan(1e-3);
  });
});

describe("pump vs the worker's real input queue under 60 fps frame jitter", () => {
  /** Render frames at about 60 fps (+-4 ms, a 40 ms hitch every 2 s) vs worker ticks at 50 ms (+-3 ms timer jitter). */
  async function starvedTicks(
    prefill: boolean,
    phaseMs: number,
  ): Promise<{ substituted: number; doubleStepped: number; consumed: number }> {
    const { InputQueue } = await import("../sim-host/input-queue");
    const q = new InputQueue();
    const pump = new InputPump(new InputState(), 20);
    let drop = prefill ? 0 : 1; // without: the prefill input never reaches the queue (no slack)
    pump.setSink({
      sendInput: (c) => {
        if (drop > 0) drop--;
        else q.push({ ...c });
      },
    });
    let s = 12345;
    const r = (): number => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296;
    const out = { seq: 0, moveX: 0, moveY: 0, yaw: 0, pitch: 0, buttons: 0, toolParam: 0 };
    let renderT = 0;
    let nextTick = 50 + phaseMs; // the worker clock starts at an arbitrary offset from the render clock
    const endMs = 60_000;
    const c0 = { ...q.counters };
    while (renderT < endMs) {
      const dt = (renderT % 2000 < 17 ? 40 : 16.7) + (r() * 8 - 4);
      renderT += dt;
      while (nextTick + (r() * 6 - 3) <= renderT) {
        q.nextForTick(out);
        nextTick += 50;
      }
      pump.update({ dt: dt / 1000, nowMs: renderT });
    }
    return {
      substituted: q.counters.substituted - c0.substituted,
      doubleStepped: q.counters.doubleStepped - c0.doubleStepped,
      consumed: q.counters.consumed - c0.consumed,
    };
  }

  it("at 60 fps with jitter and hitches the worker is never starved, for any clock phase", async () => {
    let sub = 0;
    let doubled = 0;
    let consumed = 0;
    for (let phase = 0; phase < 50; phase += 5) {
      const r = await starvedTicks(true, phase);
      sub += r.substituted;
      doubled += r.doubleStepped;
      consumed += r.consumed;
    }
    // Every worker tick (1200 per phase, minus the first) consumed a fresh input: nothing substituted or doubled.
    expect(sub).toBe(0);
    expect(doubled).toBe(0);
    expect(consumed).toBeGreaterThanOrEqual(10 * 1199);
  });
});
