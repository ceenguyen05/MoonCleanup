// @contract sim/travel v2-draft (M2-W0-T04, additive; no PROTOCOL_VERSION bump yet, owner decision pending)
// @consumers packages/sim (world-travel adapter: MoonRoomSim.applyTravelIntent), apps/client/src/{gameplay,net,
//   sim-host,ui,audio} (send the intents through RoomHost.sendIntent), apps/server/src/net (control routing)
//
// World-travel intents and results. `relay_teleport` is the v2 `RelayTeleportIntent` (sim/intents-v2);
// `outpost_recall` is new (start / cancel the 5 s Recall hold). The events live in events/gameplay-v2
// (`travel.started|cancelled|arrived`, `outpost.visited`).

import { z } from "zod";
import { RequestIdSchema } from "../ids";
import type { RequestId } from "../ids";
import { RelayTeleportPayloadSchema, TELEPORT_REJECT_REASONS } from "./intents-v2";
import type { RelayTeleportIntent, TeleportRejectReason } from "./intents-v2";

/** Start or cancel an Outpost Recall (hold, then teleport to the nearest visited outpost; fee `economy.recallFeeLm`). */
export interface OutpostRecallIntent {
  readonly kind: "outpost_recall";
  readonly requestId: RequestId;
  readonly action: "start" | "cancel";
}

export const OutpostRecallPayloadSchema = z.object({
  requestId: RequestIdSchema,
  action: z.enum(["start", "cancel"]),
});

/** Every travel intent. */
export type TravelIntent = RelayTeleportIntent | OutpostRecallIntent;
export type TravelIntentKind = TravelIntent["kind"];
export const TRAVEL_INTENT_KINDS = ["relay_teleport", "outpost_recall"] as const satisfies readonly TravelIntentKind[];

export const TravelIntentSchema = z.discriminatedUnion("kind", [
  RelayTeleportPayloadSchema.extend({ kind: z.literal("relay_teleport") }),
  OutpostRecallPayloadSchema.extend({ kind: z.literal("outpost_recall") }),
]);

/** Reject codes of a travel intent: the teleport codes plus `busy`, `same_outpost`, `disabled`. */
export const TRAVEL_REJECT_REASONS = [...TELEPORT_REJECT_REASONS, "busy", "same_outpost", "disabled"] as const;
export type TravelRejectReason = (typeof TRAVEL_REJECT_REASONS)[number];
export const TravelRejectReasonSchema = z.enum(TRAVEL_REJECT_REASONS);
/** Compile-time check that the teleport codes stay a subset. */
export type _TravelRejectCoversTeleport = TeleportRejectReason extends TravelRejectReason ? true : never;

/** Synchronous result of a travel intent. The fee is charged when the windup / hold starts and refunded on cancel. */
export type TravelIntentResult =
  | { readonly requestId: RequestId; readonly ok: true; readonly walletAfter: number }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: TravelRejectReason };

/** `relay` = Relay Pad windup, `recall` = Outpost Recall hold. */
export const TRAVEL_MODES = ["relay", "recall"] as const;
export type TravelMode = (typeof TRAVEL_MODES)[number];

export const TRAVEL_CANCEL_REASONS = ["player", "moved", "left_pad", "entered_vehicle", "left_shift"] as const;
export type TravelCancelReason = (typeof TRAVEL_CANCEL_REASONS)[number];
