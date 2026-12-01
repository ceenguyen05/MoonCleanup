// Event mapping of the Beacon Run UI: `beacon_run.*` and the `meta.refused` notice of the local slot -> store updates.
// `applyBeaconRunEvent` takes a `RoomHost.onEvent` event (app wiring subscribes); it ignores other slots and unknown names.

import type { RoomSimEvent } from "@moon-cleanup/shared";
import type { BeaconRunStore } from "./beacon-run-store";

/** Returns true when the event was a Beacon Run one (handled or ignored for another slot). */
export function applyBeaconRunEvent(store: BeaconRunStore, event: RoomSimEvent): boolean {
  const mine = (slot: unknown): boolean => slot === store.getState().localSlot;
  switch (event.name) {
    case "beacon_run.started": {
      const p = event.payload;
      if (!mine(p.actorSlot)) return true;
      store.runStarted({
        mode: p.mode ?? "leg",
        courseKey: p.courseKey ?? null,
        gates: p.gates !== undefined && p.gates.length >= 2 ? p.gates : [p.fromBeacon, p.toBeacon],
        parTimeS: p.parTimeS,
        bestTicks: p.bestTicks ?? 0,
        roomBestTicks: p.roomBestTicks ?? 0,
      });
      return true;
    }
    case "beacon_run.checkpoint": {
      const p = event.payload;
      if (!mine(p.actorSlot)) return true;
      store.runCheckpoint({
        gate: p.gate,
        beacon: p.beacon,
        gatesTotal: p.gatesTotal,
        splitMs: p.splitMs,
        deltaTicks: p.deltaTicks,
      });
      return true;
    }
    case "beacon_run.finished": {
      const p = event.payload;
      if (!mine(p.actorSlot)) return true;
      store.runFinished({
        mode: p.mode ?? null,
        courseKey: p.courseKey ?? null,
        fromBeacon: p.fromBeacon,
        toBeacon: p.toBeacon,
        timeMs: p.timeMs,
        timeTicks: p.timeTicks ?? null,
        medal: p.medal,
        points: p.points,
        trickPoints: p.trickPoints,
        personalBest: p.personalBest,
        roomRecord: p.roomRecord === true,
        splitTicks: p.splitTicks ?? null,
      });
      return true;
    }
    case "beacon_run.cancelled": {
      const p = event.payload;
      if (mine(p.actorSlot)) store.runCancelled(p.reason);
      return true;
    }
    default:
      break;
  }
  if ((event.name as string) === "meta.refused") {
    const p = event.payload as unknown as Readonly<Record<string, unknown>>;
    // Only refusals of a start we are waiting on (panel just closed) matter here; the meta layer shows its own toast too, so
    // show ours for the Beacon Run codes only.
    if (mine(p["actorSlot"]) && BEACON_RUN_REFUSED_CODES.has(String(p["code"]))) store.notifyReject(String(p["code"]));
    return true;
  }
  return false;
}

/** `meta.refused` codes the Beacon Run layer words itself; the meta layer must not toast them a second time. */
export const BEACON_RUN_REFUSED_CODES: ReadonlySet<string> = new Set([
  "run_active",
  "no_run",
  "not_in_vehicle",
  "beacon_not_set",
  "same_beacon",
  "leg_too_short",
  "leg_too_long",
  "not_at_start",
]);
