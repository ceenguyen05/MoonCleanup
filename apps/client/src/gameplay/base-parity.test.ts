// The home base's walls, doorways and roof in both client predictors against the authoritative room: the same ground
// object carries them, so walking into, along and through them must not rubber-band.
import { createSelfState } from "@moon-cleanup/protocol";
import { BASE_HALL, loadGameData, outpostLocalToUnit, WORLD_CONTENT } from "@moon-cleanup/game-data";
import {
  INPUT_BUTTON_MASK as M,
  STANDARD_GRID_PARAMS,
  type ContractId,
  type SimInputCommand,
} from "@moon-cleanup/shared";
import { MoonRoomSim, createRoomDustLedger, createWorksiteGround, type WorksiteObstacles } from "@moon-cleanup/sim";
import { createPlotGrid } from "@moon-cleanup/world";
import { describe, expect, it } from "vitest";
import { OwnAvatarPredictor } from "../net/predictor";
import { SoloPredictor } from "./index";

const data = loadGameData();
const grid = createPlotGrid(STANDARD_GRID_PARAMS);
const ground = createWorksiteGround(grid);
const clientGround = createWorksiteGround(grid);
const shell = (ground.obstacles as WorksiteObstacles).shell!;
const home = WORLD_CONTENT.outposts.find((o) => o.id === BASE_HALL.outpostId)!;
const local = new Float64Array(3);

function room(eastM: number, northM: number): MoonRoomSim {
  const sim = new MoonRoomSim({
    data,
    world: { grid, ground },
    ledger: createRoomDustLedger(grid, data, { tickHz: 20 }),
    contractId: "00000000-0000-4000-8000-0000000000ac" as ContractId,
    shiftType: "private",
    tickHz: 20,
    snapshotHz: 10,
  });
  sim.addActor(0, { playerId: "p" as never, displayName: "P", role: "holder" });
  sim.onEvent(() => undefined);
  const u = outpostLocalToUnit(home, eastM, northM, sim.config.moonRadiusM);
  sim.devTeleport(0 as never, u.x, u.y, u.z);
  return sim;
}

/** A wander that leans on walls, slides along them, jumps and finds doorways (yaw drifts slowly, stick mostly forward). */
function command(t: number): SimInputCommand {
  return {
    seq: (t + 1) & 0xffff,
    moveX: Math.round(Math.sin(t * 0.031) * 90),
    moveY: 127,
    yaw: (Math.floor(t / 60) * 9973 + t * 25) & 0xffff,
    pitch: 0,
    buttons: (t % 47 === 0 ? M.jump : 0) | (t % 200 < 90 ? M.lope : 0),
    toolParam: 128,
  };
}

describe("home base: predictors against the authority", () => {
  it("Solo: exact along walls, doorways, counters and under the roof", () => {
    const sim = room(0, 0);
    const p = new SoloPredictor(sim.config, clientGround, () => 0);
    p.setTool(sim.toolState(0).toolCode);
    p.reconcile(sim.avatar(0), 0);
    let nearWall = 0;
    let worst = 0;
    for (let t = 0; t < 2400; t++) {
      const cmd = command(t);
      p.predict(cmd);
      sim.applyInput(0, cmd);
      sim.step(sim.config.dt);
      const a = sim.avatar(0);
      p.reconcile(a, cmd.seq);
      worst = Math.max(worst, p.stats.lastCorrectionM);
      shell.toLocal(new Float64Array([a.px, a.py, a.pz]), local);
      shell.distance(Float64Array.of(local[0]!, local[1]!, local[2]!, 0));
      const io = Float64Array.of(local[0]!, local[1]!, 1, 0);
      shell.distance(io);
      if (io[3]! < 0.45) nearWall++;
    }
    expect(nearWall).toBeGreaterThan(150);
    expect(worst).toBeLessThan(1e-9);
  });

  it("online: wire-quantised Selfs three ticks late correct by millimetres, at walls as anywhere", () => {
    const sim = room(0, 0);
    const p = new OwnAvatarPredictor(sim.config, clientGround);
    p.setTool(sim.toolState(0).toolCode);
    const q = (m: number): number => Math.round(m * 2048) / 2048;
    const qv = (m: number): number => Math.round(m * 256) / 256;
    const late: { seq: number; self: ReturnType<typeof createSelfState> }[] = [];
    const take = (seq: number): { seq: number; self: ReturnType<typeof createSelfState> } => {
      const a = sim.avatar(0);
      const self = createSelfState();
      Object.assign(self, {
        px: q(a.px),
        py: q(a.py),
        pz: q(a.pz),
        vx: qv(a.vx),
        vy: qv(a.vy),
        vz: qv(a.vz),
        moveState: a.moveState,
        hopCharges: a.hopCharges,
      });
      return { seq, self };
    };
    p.start(take(0).self, 0);
    const errs: number[] = [];
    for (let t = 0; t < 2400; t++) {
      const cmd = command(t);
      p.predict(cmd);
      sim.applyInput(0, cmd);
      sim.step(sim.config.dt);
      late.push(take(cmd.seq));
      if (late.length > 3) {
        const f = late.shift()!;
        const e = p.reconcile(f.self, f.seq);
        if (e >= 0) errs.push(e);
      }
    }
    errs.sort((x, y) => x - y);
    expect(errs.length).toBeGreaterThan(2000);
    console.info(
      `[base parity online] p95 ${(errs[Math.floor(errs.length * 0.95)]! * 1000).toFixed(1)} mm, max ${(errs.at(-1)! * 1000).toFixed(1)} mm`,
    );
    expect(errs[Math.floor(errs.length * 0.95)]!).toBeLessThan(0.01);
    expect(errs.at(-1)!).toBeLessThan(0.08);
  });
});
