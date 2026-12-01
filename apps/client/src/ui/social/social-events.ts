// Event wiring of the social UI (M2-W10): turns the W10 sim and session events into notices, chat lines and the vote state
// of the social store. Only events about the local player (or the whole crew) show; nothing here reads sim state.

import type { EventBus, Unsubscribe } from "@moon-cleanup/shared";
import { formatString, STRINGS } from "../strings";
import { incidentNotice, roleLabel, voteResultNotice } from "./social-model";
import type { SocialStore } from "./social-store";

const S = STRINGS.social;

export function wireSocialEvents(events: EventBus, store: SocialStore): Unsubscribe {
  const local = (): { slot: number | null; playerId: string | null } => {
    const { localSlot, localPlayerId } = store.getState().readout;
    return { slot: localSlot, playerId: localPlayerId };
  };
  const offs: Unsubscribe[] = [
    events.on("permission.denied", (event) => {
      if (event.actorSlot === local().slot) store.notifyRefusal(event.code);
    }),
    events.on("incident.reverted", (event) => {
      store.notify("ok", incidentNotice(event.structuresReverted, Number(event.refundLm)));
    }),
    events.on("cleanup.flagged", (event) => {
      store.notify("info", event.flagged ? S.noticeFlagged : S.noticeUnflagged);
    }),
    events.on("service_call.started", (event) => {
      store.notify("info", formatString(S.noticeServiceStarted, { n: event.callsLeftToday }));
    }),
    events.on("service_call.completed", () => {
      store.notify("ok", S.noticeServiceDone);
    }),
    events.on("loaner.granted", (event) => {
      if (event.actorSlot === local().slot) store.notify("info", S.noticeLoanerGranted);
    }),
    events.on("loaner.returned", (event) => {
      if (event.actorSlot !== local().slot) return;
      store.notify("info", event.reason === "promoted" ? S.noticeLoanerPromoted : S.noticeLoanerReturned);
    }),
    events.on("chat.quick", (event) => {
      // Stamped with the local clock: the feed expires lines by arrival time, whatever clock `atMs` came from.
      store.addChat(event.slot, event.phraseId, Date.now());
    }),
    events.on("vote.kick_state", (event) => {
      if (event.result === null) {
        store.setVote({
          targetPlayerId: event.targetPlayerId,
          yes: event.yes,
          needed: event.needed,
          endsAtMs: event.endsAtMs,
          result: null,
        });
        return;
      }
      store.setVote(null);
      const target = store.getState().readout.members.find((member) => member.playerId === event.targetPlayerId);
      store.notify(
        event.result === "passed" ? "info" : "ok",
        voteResultNotice(event.result, target?.name ?? S.chatSomeone),
      );
    }),
    events.on("role.changed", (event) => {
      if (event.playerId === local().playerId)
        store.notify("info", formatString(S.noticeRole, { role: roleLabel(event.role) }));
    }),
    events.on("permissions.changed", () => {
      store.notify("info", S.noticePermissions);
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
