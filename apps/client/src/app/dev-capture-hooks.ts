// DEV-ONLY capture hooks (`window.__mcCapture`): lets QA screenshot a fully cleaned patch next to untouched dust and the
// Trundle being driven, through the real game paths only (purchase intents, the input state the keyboard and mouse
// write, the vehicle_summon / vehicle_mount intents). boot.ts dynamic-imports this file only when `import.meta.env.DEV`
// (and `?perf=1`), so the production bundle never contains it. Marker string for the bundle check: MC_DEV_CAPTURE_HOOKS_V1.
//
//   await __mcCapture.ready;
//   await __mcCapture.cleanDisc(5);                 // spiral outward from where the player stands, Ion Curtain in hand
//   await __mcCapture.grantAndSummonTrundle(true);  // needs `?lm=` Lumens; buys Motor Pool + Trundle, calls it, mounts
//   __mcCapture.drive(3);                           // hold forward for 3 s (resolves when done)

import type { RoomHost, RoomHostService, RoomSimEvent } from "@moon-cleanup/shared";
import { VEHICLE_YARD, WORLD_CONTENT, outpostFrame, outpostLocalToUnit } from "@moon-cleanup/game-data";
import type { GameplayModule } from "../gameplay";

export const CAPTURE_HOOKS_MARKER = "MC_DEV_CAPTURE_HOOKS_V1";

export interface CaptureHookDeps {
  readonly win: Window;
  readonly roomHost: RoomHostService;
  readonly gameplay: Pick<GameplayModule, "input" | "rig" | "stats" | "drive">;
  /** `PurchasePort.purchase`: the normal purchase intent path (price only feeds the pending-spend display). */
  readonly purchase: (itemId: string, priceLm?: number) => string | null;
  readonly newRequestId: () => string;
}

export interface CaptureLogEntry {
  readonly t: number;
  readonly what: string;
}

export interface CaptureHooks {
  /** Resolves once the Solo host runs and the avatar has been posed. */
  readonly ready: Promise<void>;
  /** Everything the hooks did and every refusal seen (purchases, vehicle intents). */
  log(): readonly CaptureLogEntry[];
  /** Issues the Shift Docket right now (skips Probation, the active-time clock and the day cap). True when issued. */
  forceDocket(): Promise<boolean>;
  /** Buys the Ion Curtain (or the best owned tool), selects it and spirals outward from the player over `radiusM`. */
  cleanDisc(radiusM: number): Promise<{ ok: boolean; tool: string; seconds: number; pathM: number }>;
  /** Buys the Motor Pool and the Trundle with granted Lumens, teleports to the Vehicle Yard, calls it out; optionally mounts it. */
  grantAndSummonTrundle(mount?: boolean): Promise<{ ok: boolean; steps: readonly string[] }>;
  /**
   * Robots for look captures: buys a Roost at the player's feet (a Sandpiper), upgrades it to a Plover, then buys a
   * second Roost (a Sandpiper) after walking `apartS` seconds forward. Real purchase intents only (needs `?lm=`).
   */
  placeRobots(apartS?: number): Promise<{ steps: readonly string[] }>;
  /**
   * Trundle jump for landing captures: holds forward with the Afterburner (Shift) for `seconds`, counting the times the
   * driven point left the ground (the sim launches the chassis off crests and ramps; there is no sim teleport).
   */
  boostDrive(seconds: number, steer?: number): Promise<{ hops: number; maxAirM: number }>;
  /** Holds forward (and a gentle steer) for `seconds` on the input state; resolves when released. */
  drive(seconds: number, steer?: number): Promise<void>;
  /** Turns the view: `yawDeltaRad` added to the live yaw (via lookBy, like the mouse), pitch set absolutely (radians, + up). */
  look(yawDeltaRad: number, pitchRad: number): void;
  /** DEV: teleports the avatar to [east, north] metres from the Boreal outpost centre (sim `devTeleport`). */
  teleportLocal(eastM: number, northM: number): void;
  /** DEV: [east, north] metres of the avatar from the Boreal outpost centre, and the live yaw (rad, 0 = north, + east). */
  localPos(): { eastM: number; northM: number; yawRad: number };
  /** DEV: sets the live yaw absolutely (rad, 0 = north, + east); pitch as `look`. */
  faceYaw(yawRad: number, pitchRad?: number): void;
  /** Releases every key/button the hooks hold. */
  release(): void;
  status(): { feet: readonly number[]; driving: boolean; wallet?: number };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Cleaning tools best first (the sim keeps the holster sorted by tool code; the last slot is the highest tier owned). */
const TOOL_ORDER = [
  "tool.crescent_squeegee",
  "tool.bristle_broom",
  "tool.lane_broom",
  "tool.static_rake",
  "tool.ion_curtain",
] as const;

declare global {
  interface Window {
    __mcCapture?: CaptureHooks;
  }
}

export function installCaptureHooks(d: CaptureHookDeps): () => void {
  const t0 = performance.now();
  const entries: CaptureLogEntry[] = [];
  const note = (what: string): void => {
    entries.push({ t: Math.round(performance.now() - t0), what });
    if (entries.length > 300) entries.shift();
  };
  const input = d.gameplay.input;
  const outcomes = new Map<string, string>();
  const waiters: (() => void)[] = [];
  let host: RoomHost | null = null;
  let offEvent: (() => void) | null = null;
  const onEvent = (event: RoomSimEvent): void => {
    const p = event.payload as unknown as Readonly<Record<string, unknown>>;
    const name = event.name as string;
    if (name === "purchase.completed") outcomes.set(String(p["itemId"]), "ok");
    else if (name === "purchase.rejected") outcomes.set(String(p["itemId"]), `rejected:${String(p["reason"])}`);
    else if (name === "vehicle.spawned") outcomes.set("vehicle.spawned", "ok");
    else if (name === "vehicle.refused") outcomes.set("vehicle.refused", String(p["code"]));
    else if (name === "vehicle.entered") outcomes.set("vehicle.entered", "ok");
    else if (name === "docket.issued") outcomes.set("docket.issued", "ok");
    else return;
    note(`event ${name} ${JSON.stringify(p)}`);
    for (const w of waiters.splice(0)) w();
  };
  const bind = (next: RoomHost | null): void => {
    if (next === host) return;
    offEvent?.();
    offEvent = null;
    host = next;
    if (next !== null) offEvent = next.onEvent(onEvent);
  };
  bind(d.roomHost.current);
  const offChange = d.roomHost.onChange((h) => bind(h));

  const running = (): RoomHost | null => (host !== null && host.state === "running" ? host : null);
  const ready = (async (): Promise<void> => {
    for (let i = 0; i < 1200; i++) {
      if (running() !== null && d.gameplay.stats.posedFrames > 0) return;
      await sleep(100);
    }
    throw new Error("capture hooks: the Solo host never reached running with a posed avatar");
  })();
  ready.catch(() => undefined);

  const waitOutcome = async (key: string, ms: number): Promise<string> => {
    const until = performance.now() + ms;
    while (!outcomes.has(key) && performance.now() < until)
      await Promise.race([new Promise<void>((r) => waiters.push(r)), sleep(100)]);
    return outcomes.get(key) ?? "timeout";
  };
  const buy = async (itemId: string): Promise<string> => {
    outcomes.delete(itemId);
    const id = d.purchase(itemId);
    if (id === null) return "no-host";
    const r = await waitOutcome(itemId, 4000);
    note(`buy ${itemId} -> ${r}`);
    return r;
  };
  const intent = (body: Record<string, unknown>): void => {
    const h = running();
    if (h === null) throw new Error("capture hooks: no running host");
    // Same shape and path as app/vehicle-wiring.ts (`send`): local sim intents the worker applies.
    h.sendIntent({ ...body, requestId: d.newRequestId() } as unknown as Parameters<RoomHost["sendIntent"]>[0]);
  };

  let trundleOut = false;
  const feet = d.gameplay.rig.feet;
  const hold = (on: boolean): void => {
    if (on) input.keyDown("KeyW");
    else input.keyUp("KeyW");
  };
  const tool = (on: boolean): void => {
    input.mouseButton(0, on);
  };
  const release = (): void => {
    hold(false);
    tool(false);
    input.keyUp("ShiftLeft");
  };

  const hooks: CaptureHooks = {
    ready,
    log: () => entries,
    release,
    teleportLocal(eastM, northM) {
      const o = WORLD_CONTENT.outposts.find((x) => x.id === "outpost.boreal")!;
      const u = outpostLocalToUnit(o, eastM, northM, 2000);
      intent({ kind: "dev_teleport", ux: u.x, uy: u.y, uz: u.z });
    },
    localPos() {
      const o = WORLD_CONTENT.outposts.find((x) => x.id === "outpost.boreal")!;
      const f = outpostFrame(o);
      const l = Math.hypot(feet[0]!, feet[1]!, feet[2]!);
      const dx = feet[0]! - f.up.x * l;
      const dy = feet[1]! - f.up.y * l;
      const dz = feet[2]! - f.up.z * l;
      return {
        eastM: dx * f.east.x + dy * f.east.y + dz * f.east.z,
        northM: dx * f.north.x + dy * f.north.y + dz * f.north.z,
        yawRad: input.yawRad,
      };
    },
    faceYaw(yawRad, pitchRad = input.pitchRad) {
      input.lookBy({ movementX: (yawRad - input.yawRad) / input.look.mouseRadPerPx, movementY: 0 });
      input.pitchRad = pitchRad;
    },
    look(yawDeltaRad, pitchRad) {
      input.lookBy({ movementX: yawDeltaRad / input.look.mouseRadPerPx, movementY: 0 });
      input.pitchRad = pitchRad;
    },
    status: () => ({
      feet: [feet[0]!, feet[1]!, feet[2]!],
      driving: d.gameplay.drive.isActive || d.gameplay.drive.engaged,
    }),

    async forceDocket() {
      await ready;
      outcomes.delete("docket.issued");
      // Dev-only intent handled by the local sim worker (worker-core.ts, `import.meta.env.DEV`): MoonRoomSim.devForceDocket.
      intent({ kind: "dev_force_docket" });
      const r = await waitOutcome("docket.issued", 3000);
      note(`forceDocket -> ${r}`);
      return r === "ok";
    },

    async cleanDisc(radiusM) {
      await ready;
      note(`cleanDisc(${radiusM}) start`);
      let bought = "";
      for (const id of TOOL_ORDER) {
        const r = await buy(id);
        if (r === "ok") bought = id;
      }
      // Slots beyond the holster are ignored by the sim, so ascending order ends on the highest tier it carries.
      for (let slot = 0; slot < 8; slot++) {
        intent({ kind: "select_tool", slot });
        await sleep(60);
      }
      const startedAt = performance.now();
      const pitch = -1.1; // steep: the tool lands close ahead of the feet, so the centre is covered too
      input.pitchRad = pitch;
      const pitchGuard = (): void => {
        input.pitchRad = pitch;
      };
      // Archimedean spiral by arc length s: r(s) = sqrt(pitch * s / pi); ring pitch under the tool width (Ion Curtain 1.4 m).
      const ring = 1.0;
      const totalS = (Math.PI * radiusM * radiusM) / ring;
      let s = 0;
      let speed = 2.2;
      let px = feet[0]!;
      let py = feet[1]!;
      let pz = feet[2]!;
      let last = performance.now();
      hold(true);
      tool(true);
      try {
        while (s < totalS && performance.now() - startedAt < 240_000) {
          await sleep(50);
          const now = performance.now();
          const dt = (now - last) / 1000;
          last = now;
          const dx = feet[0]! - px;
          const dy = feet[1]! - py;
          const dz = feet[2]! - pz;
          px = feet[0]!;
          py = feet[1]!;
          pz = feet[2]!;
          const moved = Math.hypot(dx, dy, dz);
          if (dt > 0 && moved < 5) {
            s += moved;
            speed = 0.8 * speed + 0.2 * Math.max(0.5, moved / dt);
          }
          const r = Math.max(0.7, Math.sqrt((ring * Math.max(s, 0)) / Math.PI));
          const dYaw = (speed * dt) / r;
          // lookBy(dx px) turns yaw by dx * mouseRadPerPx: the same call the mouse makes.
          input.lookBy({ movementX: dYaw / input.look.mouseRadPerPx, movementY: 0 });
          pitchGuard();
        }
      } finally {
        release();
      }
      const seconds = (performance.now() - startedAt) / 1000;
      note(`cleanDisc done s=${s.toFixed(1)} m in ${seconds.toFixed(1)} s`);
      return { ok: s >= totalS, tool: bought, seconds, pathM: s };
    },

    async grantAndSummonTrundle(mount = false) {
      await ready;
      const steps: string[] = [];
      if (!trundleOut) {
        const poolBuy = await buy("piece.motor_pool");
        steps.push(`motor_pool:${poolBuy}`);
        const trundleBuy = await buy("vehicle.trundle");
        steps.push(`trundle:${trundleBuy}`);
        if (trundleBuy !== "ok") return { ok: false, steps };
        // Vehicles are called out at the yard only.
        this.teleportLocal(VEHICLE_YARD.eastM, VEHICLE_YARD.northM);
        await sleep(800);
        outcomes.delete("vehicle.spawned");
        outcomes.delete("vehicle.refused");
        intent({ kind: "vehicle_summon", kindId: "vehicle.trundle" });
        const s1 = await Promise.race([waitOutcome("vehicle.spawned", 4000), waitOutcome("vehicle.refused", 4000)]);
        const refused = outcomes.get("vehicle.refused");
        steps.push(refused !== undefined ? `summon:refused:${refused}` : `summon:${s1}`);
        if (outcomes.get("vehicle.spawned") !== "ok") return { ok: false, steps };
        trundleOut = true;
      } else steps.push("already summoned");
      if (!mount) return { ok: true, steps };
      await sleep(600); // let the chassis settle on the ground
      outcomes.delete("vehicle.entered");
      outcomes.delete("vehicle.refused");
      // vehicleId -1 = "the nearest one", resolved by the worker, exactly what E does on foot.
      intent({ kind: "vehicle_mount", vehicleId: -1 });
      const m = await waitOutcome("vehicle.entered", 4000);
      steps.push(`mount:${m}${outcomes.has("vehicle.refused") ? `:${outcomes.get("vehicle.refused")}` : ""}`);
      return { ok: m === "ok", steps };
    },

    async placeRobots(apartS = 2.5) {
      await ready;
      const steps: string[] = [];
      steps.push(`sandpiper:${await buy("robot.sandpiper")}`);
      steps.push(`plover:${await buy("robot.plover")}`);
      hold(true);
      await sleep(apartS * 1000);
      hold(false);
      await sleep(300);
      steps.push(`sandpiper2:${await buy("robot.sandpiper")}`);
      note(`placeRobots ${steps.join(" ")}`);
      return { steps };
    },

    async boostDrive(seconds, steer = 0) {
      hold(true);
      input.keyDown("ShiftLeft");
      const end = performance.now() + seconds * 1000;
      let last = performance.now();
      let hops = 0;
      let maxAirM = 0;
      let base = Math.hypot(feet[0]!, feet[1]!, feet[2]!);
      let up = false;
      try {
        while (performance.now() < end) {
          await sleep(30);
          const now = performance.now();
          if (steer !== 0)
            input.lookBy({ movementX: (steer * (now - last)) / 1000 / input.look.mouseRadPerPx, movementY: 0 });
          last = now;
          const r = Math.hypot(feet[0]!, feet[1]!, feet[2]!);
          const rise = r - base;
          if (rise > maxAirM) maxAirM = rise;
          if (!up && rise > 0.15) {
            up = true;
            hops++;
          } else if (up && rise < 0.03) up = false;
          if (!up) base = r; // follows the ground while rolling
        }
      } finally {
        release();
      }
      note(`boostDrive hops=${hops} maxAir=${maxAirM.toFixed(2)}`);
      return { hops, maxAirM };
    },

    async drive(seconds, steer = 0) {
      hold(true);
      const end = performance.now() + seconds * 1000;
      let last = performance.now();
      try {
        while (performance.now() < end) {
          await sleep(50);
          const now = performance.now();
          if (steer !== 0)
            input.lookBy({ movementX: (steer * (now - last)) / 1000 / input.look.mouseRadPerPx, movementY: 0 });
          last = now;
        }
      } finally {
        release();
      }
    },
  };

  d.win.__mcCapture = hooks;
  note(`installed ${CAPTURE_HOOKS_MARKER}`);
  return () => {
    release();
    offChange();
    offEvent?.();
    delete d.win.__mcCapture;
  };
}
