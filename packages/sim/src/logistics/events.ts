// Logistics intents, events and reject reasons of M2-W6 that the shared contracts do not name yet (sim-local, like
// robots/events.ts). Shared events that already exist (`rail.item_spawned`, `rail.item_delivered`, `cargo.sold`,
// `railshot.fired`, `purchase.completed`) are also emitted on the main sim bus with their shared payloads;
// `MoonRoomSim.onLogisticsEvent` carries every event below with plain-number payloads.
//
// Intents (routed through `MoonRoomSim.applyIntent` by kind, results as the v1 purchase reply):
//   - `logistics_place`: a rail piece, Puck Former or Field Gate at plot-local (cm) + rot step (15 deg, 0 = plot
//     north), the build_place shape; without `plotId` the piece goes at the requesting actor (as a `purchase`). A rail
//     input snaps onto the nearest free output within `snapRadiusM`; outputs snap onto free inputs / Gate inputs.
//   - `logistics_set` (shared intents-v2 shape): Rail Fork mode (`forkOutput` 0 = alternate, 1 = overflow), Rail
//     Stop / Puck Former `enabled`.
// Purchases (`purchase` intent): every `piece.glide_rail_*` / `piece.rail_*`, `piece.puck_former`, `piece.field_gate`
// is placed at the buyer's feet facing their heading, snapping onto the nearest free rail output within
// `purchaseSnapM` (buy straights repeatedly to extend a run). Rail pieces spend the Roost rail allowance first.

import type {
  LogisticsPlaceIntent,
  LogisticsRejectReason as SharedLogisticsRejectReason,
  LogisticsSetIntent,
  RequestId,
} from "@moon-cleanup/shared";

// Intent shapes and reject codes are the shared contract (sim/intents-v2 / sim/input); the sim-local names stay as aliases.
export type LogisticsPlaceIntentLocal = LogisticsPlaceIntent;
export type LogisticsSetIntentLocal = LogisticsSetIntent;
export type LogisticsIntentLocal = LogisticsPlaceIntentLocal | LogisticsSetIntentLocal;
export const LOGISTICS_INTENT_KINDS: readonly string[] = ["logistics_place", "logistics_set"];

export { LOGISTICS_REJECT_REASONS } from "@moon-cleanup/shared";
export type LogisticsRejectReason = SharedLogisticsRejectReason;

export type LogisticsIntentResult =
  | { readonly requestId: RequestId; readonly ok: true; readonly walletAfter: number; readonly structureId: number }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: LogisticsRejectReason };

// ---- Events -----------------------------------------------------------------------------------------------------

export interface LogisticsPlacedLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly pieceId: string;
  /** Rail segment index (= RailSegmentId) or -1 for a Puck Former / Field Gate. */
  readonly segmentId: number;
  /** Input snapped onto an existing output / outputs snapped onto inputs or Gate inputs. */
  readonly snappedIn: boolean;
  readonly snappedOut: number;
  readonly priceLm: number;
  /** Part of the price paid from the Roost rail allowance. */
  readonly allowanceLm: number;
  readonly actorSlot: number | null;
}
export interface FeederLaidLocal {
  readonly tick: number;
  /** Roost / Nest structure the feeder serves. */
  readonly sourceId: number;
  readonly segmentId: number;
  readonly lengthM: number;
  readonly costLm: number;
  readonly allowanceLm: number;
  /** True when a Re-site extended an existing feeder. */
  readonly resite: boolean;
}
export interface FeederDroppedLocal {
  readonly tick: number;
  readonly sourceId: number;
  /** `unpaid` (the extension was not affordable) or `out_of_reach` (no target within feederResiteMaxM). */
  readonly reason: "unpaid" | "out_of_reach";
}
export interface RailItemLocal {
  readonly tick: number;
  readonly segmentId: number;
  readonly kind: number;
  readonly grams: number;
  /** Delivered only: Gate / structure that took it (-1 none). */
  readonly toStructureId: number;
  /** `material.<id>` the item carries. */
  readonly materialId?: string;
}
export interface FormerPourLocal {
  readonly tick: number;
  readonly actorSlot: number;
  readonly structureId: number;
  /** End events: grams poured during the pour (0 on start). */
  readonly grams: number;
  readonly started: boolean;
}
export interface FormerStackLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly grams: number;
  readonly kind: number;
}
export interface RailshotLocal {
  readonly tick: number;
  /** Launcher: outpost Receiving Gate entity id or Field Gate structure id. */
  readonly launcherId: number;
  readonly fieldGate: boolean;
  readonly kg: number;
  /** Sale value of the shipped load (informational: it was paid on arrival). */
  readonly valueLm: number;
  /** Shift totals after this shot. */
  readonly shots: number;
  readonly shippedKg: number;
}
export interface ThroughputLocal {
  readonly tick: number;
  readonly gateId: number;
  /** Delivered units over the window / rail capacity of the connected inputs. */
  readonly load01: number;
  /** True when it crossed above the warn fraction, false when it fell back below. */
  readonly over: boolean;
}

export interface LogisticsEventMap {
  "logistics.placed": LogisticsPlacedLocal;
  "logistics.feeder_laid": FeederLaidLocal;
  "logistics.feeder_dropped": FeederDroppedLocal;
  "rail.item_spawned": RailItemLocal;
  "rail.item_delivered": RailItemLocal;
  "logistics.former_pour": FormerPourLocal;
  "logistics.former_stack": FormerStackLocal;
  "railshot.charging": RailshotLocal;
  "railshot.launched": RailshotLocal;
  "railshot.away": RailshotLocal;
  "logistics.throughput": ThroughputLocal;
}
export type LogisticsEventName = keyof LogisticsEventMap;
export type LogisticsSimEvent = {
  [K in LogisticsEventName]: { readonly name: K; readonly payload: LogisticsEventMap[K] };
}[LogisticsEventName];
