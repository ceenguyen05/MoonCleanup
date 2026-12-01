// Event wiring of the Brightside Program UI: turns the progression events into store updates (Review card, notices,
// Docket amounts, event-sourced state for hosts without a worker read-out). Own-slot events only for personal notices.

import type { EventBus, Unsubscribe } from "@moon-cleanup/shared";
import { displayName } from "@moon-cleanup/game-data";
import { formatString, STRINGS } from "../strings";
import { reviewName } from "./progression-model";
import type { ProgressionStore } from "./progression-store";

const N = STRINGS.progression.notices;
const FORMATION_NAMES = STRINGS.progression.field.formationNames as Readonly<Record<string, string>>;

const CONVOY_STOP_WHY = N.convoyStopReasons as Readonly<Record<string, string>>;

export function wireProgressionEvents(events: EventBus, store: ProgressionStore): Unsubscribe {
  const mine = (slot: number | null | undefined): boolean =>
    slot !== null && slot !== undefined && store.getState().localSlot === slot;
  const offs: Unsubscribe[] = [
    events.on("progression.state_changed", (event) => store.applyState(event.state)),
    events.on("review.reached", (event) => {
      store.showReviewCard({
        reviewId: event.reviewId,
        name: reviewName(event.reviewId),
        commendations: event.commendations ?? 0,
        unlocks: [...(event.unlockFeatureIds ?? []), ...(event.unlockNodeIds ?? [])].map((id) => displayName(id)),
      });
    }),
    events.on("review.sealed", (event) =>
      store.notify("ok", formatString(N.reviewSealed, { review: reviewName(event.reviewId) }), true),
    ),
    events.on("progression.free_issue_granted", (event) =>
      store.notify("ok", formatString(N.freeIssue, { name: displayName(event.refId) }), true),
    ),
    events.on("flight_plan.bought", (event) => {
      if (mine(event.actorSlot))
        store.notify("ok", formatString(N.flightBought, { name: displayName(event.lineId), level: event.level }));
    }),
    events.on("refit.bought", (event) => {
      if (mine(event.actorSlot)) store.notify("ok", formatString(N.refitBought, { level: event.level }));
    }),
    events.on("grade.bought", (event) => {
      if (mine(event.actorSlot))
        store.notify("ok", formatString(N.gradeBought, { name: displayName(event.pieceId), grade: event.grade + 1 }));
    }),
    events.on("work_front.changed", (event) => {
      if (!mine(event.actorSlot)) return;
      store.notify(
        "info",
        event.beaconIndex === null ? N.workFrontClear : formatString(N.workFrontSet, { n: event.beaconIndex + 1 }),
      );
    }),
    events.on("formation.changed", (event) =>
      store.notify("info", formatString(N.formation, { name: FORMATION_NAMES[event.formation] ?? event.formation })),
    ),
    events.on("docket.issued", (event) => {
      const amounts: Record<string, number> = {};
      for (const g of event.goals) amounts[g.id] = g.amount;
      store.setDocketAmounts(amounts);
      store.notify("info", N.docketIssued);
    }),
    events.on("docket.goal_done", (event) =>
      store.notify(
        "ok",
        event.nextAmount !== undefined && event.tier !== undefined
          ? formatString(N.docketStep, {
              tier: event.tier,
              tiers: event.tiers ?? event.tier + 1,
              pay: event.payLm,
              next: event.nextAmount,
            })
          : formatString(N.docketGoal, { pay: event.payLm }),
        true,
      ),
    ),
    events.on("docket.completed", (event) =>
      store.notify("ok", formatString(N.docketComplete, { pay: event.bonusLm }), true),
    ),
    events.on("tenure.level_up", (event) => {
      if (mine(event.actorSlot)) store.notify("ok", formatString(N.tenureLevelUp, { n: event.level }), true);
    }),
    events.on("commendations.awarded", (event) => {
      if (mine(event.actorSlot) && event.amount > 0)
        store.notify("ok", formatString(N.commendations, { n: event.amount }), true);
    }),
    events.on("core_sample.found", (event) => {
      if (mine(event.actorSlot))
        store.notify("ok", formatString(N.coreSample, { n: event.foundCount, total: event.total }), true);
    }),
    events.on("remote_assay.started", (event) => {
      if (mine(event.actorSlot)) store.notify("info", N.assayStarted);
    }),
    events.on("remote_assay.completed", (event) => {
      if (mine(event.actorSlot)) store.notify("ok", formatString(N.assayDone, { pay: event.valueLm }), true);
    }),
    events.on("cert.equipped", (event) => {
      if (mine(event.actorSlot))
        store.notify(
          "info",
          formatString(event.equipped ? N.certEquipped : N.certRemoved, { name: displayName(event.certId) }),
        );
    }),
    events.on("monument.tier_built", (event) => store.notify("ok", formatString(N.monument, { n: event.tier }), true)),
    events.on("convoy.recording", (event) => {
      if (!mine(event.actorSlot)) return;
      store.setConvoyStatus({ kind: "recording", points: 0, lengthM: 0 });
      store.notify("info", N.convoyRecording);
    }),
    events.on("convoy.recorded", (event) => {
      if (!mine(event.actorSlot)) return;
      const lengthM = Math.round(event.lengthM);
      store.setConvoyStatus({ kind: "recorded", points: event.points, lengthM });
      store.notify("ok", formatString(N.convoyRecorded, { points: event.points, len: lengthM }));
    }),
    events.on("convoy.cleared", () => {
      store.setConvoyStatus({ kind: "cleared", points: 0, lengthM: 0 });
      store.notify("info", N.convoyCleared);
    }),
    events.on("convoy.started", () => {
      store.setConvoyStatus({ kind: "running", points: 0, lengthM: 0 });
      store.notify("info", N.convoyStarted);
    }),
    events.on("convoy.stopped", (event) => {
      store.setConvoyStatus({ kind: "stopped", points: 0, lengthM: 0 });
      store.notify("info", formatString(N.convoyStopped, { why: CONVOY_STOP_WHY[event.reason] ?? event.reason }));
    }),
    events.on("convoy.arrived", (event) =>
      store.notify(
        "info",
        formatString(N.convoyArrived, { end: N.convoyEnds[event.end], units: Math.round(event.units) }),
      ),
    ),
    events.on("final_walkthrough.beacons", () => store.notify("info", N.walkthrough)),
  ];
  return () => {
    for (const off of offs) off();
  };
}
