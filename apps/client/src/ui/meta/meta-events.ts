// Event wiring of the meta UI (M2-W11): turns the ending, Showcase, Beacon Run and Locker events into store updates.
// Beacon Run and Locker events count only for the local slot (`MetaStore.setLocalSlot`); the ending is for everyone.

import type { EventBus, Unsubscribe } from "@moon-cleanup/shared";
import { displayName } from "@moon-cleanup/game-data";
import { STRINGS } from "../strings";
import type { MetaStore } from "./meta-store";

const ACHIEVEMENT_NAMES: Readonly<Record<string, string>> = STRINGS.achievements.names;

export function wireMetaEvents(events: EventBus, store: MetaStore): Unsubscribe {
  const mine = (slot: number | null): boolean => slot !== null && store.getState().localSlot === slot;
  const offs: Unsubscribe[] = [
    events.on("ending.started", (event) => store.startEnding(event.durationS, event.skippable, event.stats)),
    events.on("ending.phase", (event) => store.setEndingPhase(event.phase)),
    events.on("ending.finished", (event) => store.finishEnding(event.skippedByAll)),
    events.on("contract.rewards_granted", (event) =>
      store.setRewards({
        achievementName: ACHIEVEMENT_NAMES[event.achievementId] ?? displayName(event.achievementId),
        lockerName: displayName(event.lockerItemId),
        tenureBonusXp: event.tenureBonusXp,
        commendations: event.commendations,
        pendingOffline: event.pendingOffline,
      }),
    ),
    events.on("renewal.started", (event) => store.renewalStarted(event.countdownS)),
    events.on("renewal.cancelled", (event) => store.renewalCancelled(event.reason)),
    events.on("renewal.ready", () => store.renewalReady()),
    events.on("showcase.opened", () => store.openShowcase()),
    events.on("tenure.xp_awarded", (event) => {
      if (mine(event.actorSlot)) store.tenureXp(event.amount);
    }),
    events.on("locker.unlocked", (event) => {
      if (mine(event.actorSlot)) store.lockerUnlocked(event.itemId, event.via);
    }),
    events.on("locker.equipped", (event) => {
      if (mine(event.actorSlot)) store.lockerEquipped(event.itemId);
    }),
    events.on("beacon_run.started", (event) => {
      if (mine(event.actorSlot))
        store.runStarted({
          fromBeacon: event.fromBeacon,
          toBeacon: event.toBeacon,
          legM: event.legM,
          parTimeS: event.parTimeS,
        });
    }),
    events.on("beacon_run.finished", (event) => {
      if (mine(event.actorSlot))
        store.runFinished({
          fromBeacon: event.fromBeacon,
          toBeacon: event.toBeacon,
          timeMs: event.timeMs,
          medal: event.medal,
          trickPoints: event.trickPoints,
          points: event.points,
          personalBest: event.personalBest,
        });
    }),
    events.on("beacon_run.cancelled", (event) => {
      if (mine(event.actorSlot)) store.runCancelled(event.reason);
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
