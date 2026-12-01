// Event mapping of the Break Room UI: `puck_toss.*`, `notice.*` and the `meta.refused` notice of the local slot -> store updates.
// `applyBreakRoomEvent` takes a `RoomHost.onEvent` event (app wiring subscribes); it ignores other slots' rounds and unknown names.
// `ownsRequest` tells whether a refused requestId was raised by this UI (the meta layer shares the `meta.refused` event).

import type { RoomSimEvent } from "@moon-cleanup/shared";
import type { BreakRoomStore } from "./break-room-store";

/** Returns true when the event was a Break Room one (handled or ignored for another slot). */
export function applyBreakRoomEvent(
  store: BreakRoomStore,
  event: RoomSimEvent,
  ownsRequest: (requestId: string) => boolean = () => false,
): boolean {
  const mine = (slot: unknown): boolean => slot === store.getState().localSlot;
  switch (event.name) {
    case "puck_toss.started": {
      const p = event.payload;
      if (mine(p.actorSlot)) store.roundStarted({ tossesPerRound: p.tossesPerRound, lanesM: p.lanesM });
      return true;
    }
    case "puck_toss.thrown": {
      const p = event.payload;
      if (!mine(p.actorSlot)) return true;
      const hz = store.getState().simHz;
      store.puckThrown({ flightMs: Math.max(0, ((p.landTick - p.tick) * 1000) / hz) });
      return true;
    }
    case "puck_toss.landed": {
      const p = event.payload;
      if (mine(p.actorSlot))
        store.puckLanded({
          tossIndex: p.tossIndex,
          ring: p.ring,
          points: p.points,
          missM: p.missM,
          roundScore: p.roundScore,
        });
      return true;
    }
    case "puck_toss.finished": {
      const p = event.payload;
      if (mine(p.actorSlot))
        store.roundFinished({
          score: p.score,
          bulls: p.bulls,
          medal: p.medal,
          boardRank: p.boardRank,
          roomRecord: p.roomRecord,
          personalBest: p.personalBest,
        });
      return true;
    }
    case "puck_toss.cancelled": {
      const p = event.payload;
      if (mine(p.actorSlot)) store.roundCancelled(p.reason);
      return true;
    }
    case "notice.posted": {
      const p = event.payload;
      store.noticePosted(
        {
          messageId: p.messageId,
          phraseId: p.phraseId,
          text: p.text,
          authorName: p.authorName,
          authorSlot: p.actorSlot,
          postedTick: p.tick,
        },
        mine(p.actorSlot),
      );
      return true;
    }
    case "notice.removed": {
      const p = event.payload;
      store.noticeRemoved(p.messageId, p.reason, mine(p.actorSlot));
      return true;
    }
    default:
      break;
  }
  if ((event.name as string) === "meta.refused") {
    const p = event.payload as unknown as Readonly<Record<string, unknown>>;
    if (mine(p["actorSlot"]) && ownsRequest(String(p["requestId"] ?? ""))) store.notifyReject(String(p["code"]));
    return true;
  }
  return false;
}
