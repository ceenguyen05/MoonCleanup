// Local intent / event types of Outpost travel (M2-W1-T02). Defined here, behind a thin adapter in MoonRoomSim
// (`applyTravelIntent`, `onWorldEvent`), until the contracts owner promotes them into @moon-cleanup/shared:
//   - `relay_teleport` matches shared intents-v2 `RelayTeleportIntent` structurally (outpostId kept a plain string so
//     the sim does not depend on the v2 union while it is in flux).
//   - `outpost_recall` is new (no v2 kind yet): start / cancel the 5 s Recall hold.
//   - Reject codes are `TELEPORT_REJECT_REASONS` of intents-v2 plus `busy`, `same_outpost`, `disabled`.
//   - Events `travel.*` and `outpost.visited` are new (not in SimEventMap).

import type { RequestId, Tick } from "@moon-cleanup/shared";

/** Teleport between visited outposts from a Relay Pad (fee `economy.relayFeeLm`). */
export interface RelayTeleportIntentLocal {
  readonly kind: "relay_teleport";
  readonly requestId: RequestId;
  /** `outpost.<id>` (outposts.json). */
  readonly outpostId: string;
}

/** Start or cancel an Outpost Recall (hold, then teleport to the nearest visited outpost; fee `economy.recallFeeLm`). */
export interface OutpostRecallIntent {
  readonly kind: "outpost_recall";
  readonly requestId: RequestId;
  readonly action: "start" | "cancel";
}

export type TravelIntent = RelayTeleportIntentLocal | OutpostRecallIntent;
export type TravelIntentKind = TravelIntent["kind"];
export const TRAVEL_INTENT_KINDS: readonly TravelIntentKind[] = ["relay_teleport", "outpost_recall"];

export const TRAVEL_REJECT_REASONS = [
  "not_visited",
  "in_vehicle",
  "not_at_pad",
  "insufficient_funds",
  "unknown_outpost",
  "busy",
  "same_outpost",
  "disabled",
] as const;
export type TravelRejectReason = (typeof TRAVEL_REJECT_REASONS)[number];

/** Synchronous result of a travel intent. The fee is charged when the windup / hold starts and refunded on cancel. */
export type TravelIntentResult =
  | { readonly requestId: RequestId; readonly ok: true; readonly walletAfter: number }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: TravelRejectReason };

/** `relay` = Relay Pad windup, `recall` = Outpost Recall hold. */
export type TravelMode = "relay" | "recall";

export const TRAVEL_CANCEL_REASONS = ["player", "moved", "left_pad", "entered_vehicle", "left_shift"] as const;
export type TravelCancelReason = (typeof TRAVEL_CANCEL_REASONS)[number];

export interface TravelStartedEvent {
  readonly tick: Tick;
  readonly actorSlot: number;
  readonly mode: TravelMode;
  /** Outpost of the departure pad (relay) or null (recall from the field). */
  readonly fromOutpostId: string | null;
  readonly toOutpostId: string;
  /** Seconds until arrival (relayWindupS / recallHoldS). */
  readonly durationS: number;
  readonly feeLm: number;
  readonly walletLm: number;
}

export interface TravelCancelledEvent {
  readonly tick: Tick;
  readonly actorSlot: number;
  readonly mode: TravelMode;
  readonly reason: TravelCancelReason;
  /** Fee refunded into the shift wallet. */
  readonly refundLm: number;
  readonly walletLm: number;
}

export interface TravelArrivedEvent {
  readonly tick: Tick;
  readonly actorSlot: number;
  readonly mode: TravelMode;
  readonly outpostId: string;
  readonly feeLm: number;
}

export interface OutpostVisitedEvent {
  readonly tick: Tick;
  readonly actorSlot: number;
  readonly outpostId: string;
  /** ShiftState.visitedOutposts bitmask after this visit (bit = outposts.json order). */
  readonly visitedMask: number;
}

export interface TravelEventMap {
  "travel.started": TravelStartedEvent;
  "travel.cancelled": TravelCancelledEvent;
  "travel.arrived": TravelArrivedEvent;
  "outpost.visited": OutpostVisitedEvent;
}
