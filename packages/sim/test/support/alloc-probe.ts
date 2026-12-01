// The measurement of the allocation guards (unit/alloc*.test.ts; see alloc.test.ts for the method). One world kind per test
// file: a second ground class in the same process makes stepAvatar's ground call polymorphic and boxes its doubles.
import { INPUT_BUTTON_MASK as M, type SimInputCommand } from "@moon-cleanup/shared";
import { createWorksiteGround } from "../../src/index";
import { flatWorld, makeSim, makeWorldLedger, PLAYER, testWorld } from "./world";

interface ProfileNode {
  readonly callFrame: { readonly functionName: string; readonly url: string };
  readonly selfSize: number;
  readonly children: readonly ProfileNode[];
}
export interface InspectorSession {
  connect(): void;
  disconnect(): void;
  post(method: string, params?: object): Promise<unknown>;
}
interface InspectorModule {
  Session: new () => InspectorSession;
}

export async function openSession(): Promise<InspectorSession | null> {
  const spec = "node:inspector/promises";
  try {
    const mod = (await import(/* @vite-ignore */ spec)) as InspectorModule;
    const s = new mod.Session();
    s.connect();
    return s;
  } catch {
    return null;
  }
}

const SIM_SRC = /packages[\\/]sim[\\/]src[\\/]/;
const SIM_AND_WORLD_SRC = /packages[\\/](sim|world)[\\/]src[\\/]/;

/** Sampled bytes per tick allocated by packages/sim frames, plus the top sites (for the failure message). */
export async function simBytesPerTick(
  session: InspectorSession,
  mode: "sweep" | "lope",
  realLedger = false,
  atBase = false,
): Promise<{ perTick: number; sites: string; poolGrowths: number; ledgers: number }> {
  const ledger = realLedger ? makeWorldLedger() : null;
  // Hosts reserve the ledger pool before play; a pool growth on the tick path would show up in `poolGrowths`.
  ledger?.reserve(2048);
  const growthsBefore = ledger?.poolGrowths ?? 0;
  const src = realLedger ? SIM_AND_WORLD_SRC : SIM_SRC;
  // At the base: inside the HQ (walls, doorways and roof resolve every sub-step), loping in tight circles and jumping.
  const world = flatWorld();
  const sim = atBase
    ? makeSim(
        { grid: world.grid, ground: createWorksiteGround(world.grid) },
        { spawnDirection: { x: 0.001, y: 1, z: 0 } },
      )
    : makeSim(testWorld(), ledger ? { ledger } : {});
  for (let s = 0; s < 6; s++) sim.addActor(s, PLAYER);
  const cmd: { -readonly [K in keyof SimInputCommand]: SimInputCommand[K] } = {
    seq: 0,
    moveX: 0,
    moveY: 100,
    yaw: 0,
    pitch: -20,
    buttons: 0,
    toolParam: 200,
  };
  let t = 1;
  const step = (): void => {
    for (let s = 0; s < 6; s++) {
      cmd.seq = t & 0xffff;
      cmd.yaw = (t * 40 + s * 9000) & 0xffff;
      cmd.moveX = mode === "lope" ? 0 : ((t >> 5) & 1) * 60 - 30;
      cmd.moveY = mode === "lope" ? 127 : 100;
      cmd.buttons = mode === "lope" ? M.lope : M.toolPrimary;
      if (atBase) {
        cmd.yaw = (t * 320 + s * 9000) & 0xffff;
        if (t % 40 === s) cmd.buttons |= M.jump;
      }
      sim.applyInput(s, cmd);
    }
    sim.step(sim.config.dt);
    for (let s = 0; s < 6; s++) if (sim.toolState(s).fullLatched) sim.drainCell(s);
    // What a host does every tick (the sim empties the Opened / Polished queues itself).
    if (ledger) ledger.clearDirtyPlots();
    t++;
  };
  // Warm (Maglev -> TurboFan). The real ledger needs longer: strokes on the base's dust-free plots are skipped, so
  // applyOp runs less often and settles later (at 4,000 ticks its last re-optimisation fell inside the window).
  const warm = realLedger ? 12_000 : 4000;
  for (let k = 0; k < warm; k++) step();
  const n = 4000;
  await session.post("HeapProfiler.startSampling", {
    samplingInterval: 32,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let k = 0; k < n; k++) step();
  const { profile } = (await session.post("HeapProfiler.stopSampling")) as { profile: { head: ProfileNode } };
  const bySite = new Map<string, number>();
  let total = 0;
  const visit = (node: ProfileNode): void => {
    if (node.selfSize > 0 && src.test(node.callFrame.url)) {
      total += node.selfSize;
      const file = node.callFrame.url.split(/[\\/]/).slice(-2).join("/");
      const key = `${node.callFrame.functionName || "(anon)"} ${file}`;
      bySite.set(key, (bySite.get(key) ?? 0) + node.selfSize);
    }
    for (const c of node.children) visit(c);
  };
  visit(profile.head);
  const sites = [...bySite.entries()]
    .sort((p, q) => q[1] - p[1])
    .slice(0, 5)
    .map(([k, v]) => `${k}: ${(v / n).toFixed(1)} B/tick`)
    .join("; ");
  return {
    perTick: total / n,
    sites,
    poolGrowths: (ledger?.poolGrowths ?? 0) - growthsBefore,
    ledgers: ledger?.ledgerCount ?? 0,
  };
}
