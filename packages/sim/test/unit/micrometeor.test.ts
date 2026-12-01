// Micrometeor showers (M4-21): deterministic schedule, announce / start / end, light hits that never brown the suit out,
// shelter at an Outpost or in a vehicle, inert without data.
import { describe, expect, test } from "vitest";
import { loadGameData } from "@moon-cleanup/game-data";
import type { RoomSimEvent } from "@moon-cleanup/shared";
import {
  createSimConfig,
  MM_ACTIVE,
  MM_EV_ENDED,
  MM_EV_INCOMING,
  MM_EV_NONE,
  MM_EV_STARTED,
  Micrometeor,
  SUIT_POWER_FULL,
  SuitPower,
  type MicrometeorTuning,
  type SuitPowerTuning,
} from "../../src";
import { flatWorld, makeSim, PLAYER } from "../support/world";

const data = loadGameData();
const cfg = createSimConfig(data);
const tun = cfg.micrometeor as MicrometeorTuning;
const suit = cfg.suitPower as SuitPowerTuning;
const FAR_ONLY = [{ id: "Far", x: 0, y: -1, z: 0 }];

function schedule(seed: number, ticks: number): number[] {
  const mm = new Micrometeor(tun, seed, 2);
  const out: number[] = [];
  for (let t = 0; t < ticks; t++) {
    mm.step(t);
    if (mm.event !== MM_EV_NONE) out.push(t, mm.event);
  }
  return out;
}

describe("micrometeor tuning and schedule", () => {
  test("resolves from movement.json in ticks and suit units", () => {
    const m = data.movement.micrometeor!;
    expect(tun.durationTicks).toBe(Math.round(m.durationS * cfg.tickHz));
    expect(tun.hitDrainUnits).toBe(Math.round((m.hitDrainPct * SUIT_POWER_FULL) / 100));
    expect(tun.hitFloorUnits).toBeGreaterThan(0);
  });

  test("announce, start, end in order; same seed same schedule; another seed differs", () => {
    const a = schedule(7, 20_000);
    expect(a.slice(0, 6)).toEqual([
      tun.firstDelayTicks,
      MM_EV_INCOMING,
      tun.firstDelayTicks + tun.warnTicks,
      MM_EV_STARTED,
      tun.firstDelayTicks + tun.warnTicks + tun.durationTicks,
      MM_EV_ENDED,
    ]);
    expect(schedule(7, 20_000)).toEqual(a);
    expect(schedule(8, 20_000)).not.toEqual(a);
    // Gaps respect the configured range.
    const endAt = a[4]!;
    const nextAnnounce = a[6]!;
    expect(nextAnnounce - endAt).toBeGreaterThanOrEqual(tun.gapMinTicks);
    expect(nextAnnounce - endAt).toBeLessThanOrEqual(tun.gapMinTicks + tun.gapSpanTicks);
  });

  test("impacts come only during a shower, spaced by the hit interval", () => {
    const mm = new Micrometeor(tun, 3, 1);
    const hits: number[] = [];
    for (let t = 0; t < tun.firstDelayTicks + tun.warnTicks + tun.durationTicks + 5; t++) {
      mm.step(t);
      if (mm.hitDue(0, t)) hits.push(t);
    }
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!).toBeGreaterThan(tun.firstDelayTicks + tun.warnTicks);
    for (let i = 1; i < hits.length; i++) expect(hits[i]! - hits[i - 1]!).toBeGreaterThanOrEqual(tun.hitIntervalTicks);
    expect(hits.at(-1)!).toBeLessThanOrEqual(tun.firstDelayTicks + tun.warnTicks + tun.durationTicks);
  });

  test("null tuning is inert", () => {
    const mm = new Micrometeor(null, 1, 1);
    for (let t = 0; t < 100; t++) {
      mm.step(t);
      expect(mm.event).toBe(MM_EV_NONE);
      expect(mm.hitDue(0, t)).toBe(false);
    }
  });
});

describe("SuitPower.hit", () => {
  test("drains by the amount but never below the floor, and never browns out", () => {
    const sp = new SuitPower(suit, 1);
    expect(sp.hit(0, tun.hitDrainUnits, tun.hitFloorUnits)).toBe(true);
    expect(sp.power[0]).toBe(SUIT_POWER_FULL - tun.hitDrainUnits);
    for (let i = 0; i < 100; i++) sp.hit(0, tun.hitDrainUnits, tun.hitFloorUnits);
    expect(sp.power[0]).toBe(tun.hitFloorUnits);
    expect(sp.brownout[0]).toBe(0);
    expect(sp.hit(0, tun.hitDrainUnits, tun.hitFloorUnits)).toBe(false);
    sp.power[0] = 100; // already below the floor: no hit at all
    expect(sp.hit(0, tun.hitDrainUnits, tun.hitFloorUnits)).toBe(false);
    expect(sp.power[0]).toBe(100);
  });
});

describe("MoonRoomSim showers", () => {
  function collect(sim: ReturnType<typeof makeSim>): RoomSimEvent[] {
    const out: RoomSimEvent[] = [];
    sim.onEvent((e) => {
      if (e.name === "hazard.shower" || e.name === "hazard.impact") out.push(e);
    });
    return out;
  }
  const total = tun.firstDelayTicks + tun.warnTicks + tun.durationTicks + 2;

  test("an exposed wearer is warned, hit lightly, and the shower ends", () => {
    const sim = makeSim(flatWorld(), { outposts: FAR_ONLY });
    sim.addActor(0, PLAYER);
    const got = collect(sim);
    let min = SUIT_POWER_FULL;
    for (let i = 0; i < total; i++) {
      sim.step(cfg.dt);
      min = Math.min(min, sim.suitPower.power[0]!);
    }
    const phases = got.filter((e) => e.name === "hazard.shower").map((e) => (e.payload as { phase: string }).phase);
    expect(phases).toEqual(["incoming", "started", "ended"]);
    const impacts = got.filter((e) => e.name === "hazard.impact");
    expect(impacts.length).toBeGreaterThan(0);
    expect(min).toBeGreaterThanOrEqual(tun.hitFloorUnits);
    expect(min).toBeLessThan(SUIT_POWER_FULL);
    expect(sim.suitPower.brownout[0]).toBe(0);
  });

  test("an Outpost shelters the wearer; same room, same events (deterministic)", () => {
    const probe = makeSim(flatWorld(), { outposts: FAR_ONLY });
    probe.addActor(0, PLAYER);
    const p0 = (probe as unknown as { avatars: { px: number; py: number; pz: number }[] }).avatars[0]!;
    const home = makeSim(flatWorld(), { outposts: [{ id: "Home", x: p0.px, y: p0.py, z: p0.pz }] });
    home.addActor(0, PLAYER);
    const got = collect(home);
    for (let i = 0; i < total; i++) home.step(cfg.dt);
    expect(got.filter((e) => e.name === "hazard.impact")).toHaveLength(0);
    expect(home.suitPower.power[0]).toBe(SUIT_POWER_FULL);

    const run = (): string => {
      const s = makeSim(flatWorld(), { outposts: FAR_ONLY });
      s.addActor(0, PLAYER);
      const ev = collect(s);
      for (let i = 0; i < total; i++) s.step(cfg.dt);
      return JSON.stringify(ev.map((e) => [e.name, e.payload]));
    };
    expect(run()).toBe(run());
  });

  test("phase is active during a shower", () => {
    const sim = makeSim(flatWorld(), { outposts: FAR_ONLY });
    sim.addActor(0, PLAYER);
    for (let i = 0; i < tun.firstDelayTicks + tun.warnTicks + 2; i++) sim.step(cfg.dt);
    expect(sim.micrometeor.phase).toBe(MM_ACTIVE);
  });
});
