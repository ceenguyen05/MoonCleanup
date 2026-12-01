// Online sim-local intents (vehicle, robot, travel, logistics, production, W10 social, W11 ending / Beacon Run, Locker).
//
// The wire contract is `ONLINE_INTENT_ROUTES` (shared protocol/online-intents): one control message per intent kind. The
// room parses the payload at the edge (zod), `ShiftCore.queueSimIntent` queues it, and at the tick's intent step this file
// applies it through the sim entry point of the intent's family, exactly like the Solo worker does (worker-core.ts), so a
// refusal keeps the sim's real reject code (the generic `applyIntent` adapter would squash it into a purchase code).
// Cold path: a handful of messages per second at most, rate-limited by the room's control bucket.

import { ONLINE_INTENT_ROUTES, type OnlineIntentKind } from "@moon-cleanup/shared";
import { VEHICLE_ENTITY_ID_BASE, type MoonRoomSim } from "@moon-cleanup/sim";

/** A parsed intent of an `ONLINE_INTENT_ROUTES` kind (the payload plus its `kind`). */
export interface OnlineSimIntent {
  readonly kind: OnlineIntentKind;
  readonly [field: string]: unknown;
}

/** Outcome of one applied intent: `code` is the sim's own reject code, `null` when it was accepted. */
export interface OnlineIntentOutcome {
  readonly kind: string;
  readonly requestId: string;
  readonly code: string | null;
}

/**
 * `vehicle_mount` / `vehicle_cargo` with `vehicleId: -1` mean "the nearest active vehicle" (keyboard flow); the sim only
 * knows entity ids, so the nearest one to the sender's avatar is picked here (same rule as the Solo worker).
 */
function withNearestVehicle(sim: MoonRoomSim, seat: number, intent: OnlineSimIntent): OnlineSimIntent {
  if ((intent.kind !== "vehicle_mount" && intent.kind !== "vehicle_cargo") || (intent["vehicleId"] as number) >= 0) {
    return intent;
  }
  const a = sim.avatar(seat);
  const vs = sim.vehicles.store.vehicles;
  let best = -1;
  let bestD = Number.POSITIVE_INFINITY;
  for (let i = 0; i < vs.length; i++) {
    const v = vs[i]!;
    if (!v.active) continue;
    const d = (v.px - a.px) ** 2 + (v.py - a.py) ** 2 + (v.pz - a.pz) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best < 0 ? intent : { ...intent, vehicleId: VEHICLE_ENTITY_ID_BASE + best };
}

/** `meta`-family kinds answered by the member book (`applyLockerIntent`) and written back to the profile on success. */
const PROFILE_INTENT_KINDS: ReadonlySet<string> = new Set([
  "locker_buy",
  "locker_equip",
  "cert_buy",
  "cert_equip",
  "benefit_buy",
]);

/**
 * True when an accepted `kind` can change the member's stored profile (Locker / Certifications / Benefits and the ending
 * flow). Beacon, Beacon Run and Renewal intents only touch room state, so they never cost a profile write.
 */
export function intentWritesProfile(kind: string): boolean {
  if (PROFILE_INTENT_KINDS.has(kind)) return true;
  return kind === "ending_skip" || kind === "ending_continue";
}

type R = { readonly ok: boolean; readonly requestId?: string; readonly code?: string };

/** Applies `intent` for `seat` through the family's sim entry point. Never throws for a refused intent. */
export function applyOnlineIntent(sim: MoonRoomSim, seat: number, intent: OnlineSimIntent): OnlineIntentOutcome {
  const kind = intent.kind;
  const requestId = typeof intent["requestId"] === "string" ? intent["requestId"] : "";
  const family = ONLINE_INTENT_ROUTES[kind].family;
  let r: R;
  switch (family) {
    case "vehicle":
      r = sim.applyVehicleIntent(seat, withNearestVehicle(sim, seat, intent) as never) as R;
      break;
    case "robot":
      r = sim.applyRobotIntent(seat, intent as never) as R;
      break;
    case "travel":
      r = sim.applyTravelIntent(seat, intent as never) as R;
      break;
    case "logistics":
      r = sim.applyLogisticsIntent(seat, intent as never) as R;
      break;
    case "production":
      r = sim.applyProductionIntent(seat, intent as never) as R;
      break;
    case "social":
      r = sim.applySocialIntent(seat, intent as never) as R;
      break;
    case "meta":
      // Profile-side intents (member book): Locker, Certifications, Benefits Package. The rest is ending / Beacon Run.
      r = PROFILE_INTENT_KINDS.has(kind)
        ? (sim.applyLockerIntent(seat, intent as never) as R)
        : (sim.applyMetaEndingIntent(seat, intent as never) as R);
      break;
    case "progression":
      r = sim.applyCustomProgressionIntent(seat, intent as never) as R;
      break;
  }
  return { kind, requestId, code: r.ok ? null : (r.code ?? "invalid_target").slice(0, 32) };
}
