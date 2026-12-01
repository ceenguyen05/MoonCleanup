// Assembly Gun intents, results and local events of M2-W8 (sim-local until promoted into the shared ControlIntent
// union; shapes extend shared intents-v2 `build_place` / `build_shift` / `build_reclaim`). Shared events
// (`structure.placed`, `structure.shifted`, `structure.reclaimed`, `build.rejected`, `purchase.completed`) go on the main
// sim bus; `RoomBuilding.onEvent` carries the local events below with plain-number payloads.
//
// Routing (MoonRoomSim.applyIntent by kind):
//   - `build_place`: Structures-tab pieces -> RoomBuilding; Logistics pieces (rails, Puck Former, Field Gate) ->
//     RoomLogistics; machines / power pieces -> RoomProduction. Pose = plot-local cm + 15 degree rot step (+ optional
//     absolute height `hCm` for elevated pieces; `snap` false skips snap anchors).
//   - `build_shift` (Reposition): Structures-tab pieces.
//   - `build_reclaim`: any structure id (building, rail piece, machine / power piece); refunds the price paid.
//   - `build_finish`: recolour (finish index into build-pieces `finishes`, tint 0..35).
//   - `build_revert` (Incident Report): reclaims every building piece authored by `authorSlot`.

import type {
  BuildFinishIntent,
  BuildPlaceIntent,
  BuildRejectReason,
  BuildReclaimIntent,
  BuildRevertIntent,
  BuildShiftIntent,
  RequestId,
} from "@moon-cleanup/shared";

// Intent shapes and reject codes are the shared contract (sim/intents-v2); the sim-local names stay as aliases.
export type BuildPlaceIntentLocal = BuildPlaceIntent;
export type BuildShiftIntentLocal = BuildShiftIntent;
export type BuildReclaimIntentLocal = BuildReclaimIntent;
export type BuildFinishIntentLocal = BuildFinishIntent;
export type BuildRevertIntentLocal = BuildRevertIntent;
export type BuildingIntentLocal =
  | BuildPlaceIntentLocal
  | BuildShiftIntentLocal
  | BuildReclaimIntentLocal
  | BuildFinishIntentLocal
  | BuildRevertIntentLocal;
export const BUILDING_INTENT_KINDS: readonly string[] = [
  "build_place",
  "build_shift",
  "build_reclaim",
  "build_finish",
  "build_revert",
];

export { BUILD_REJECT_REASONS as BUILDING_REJECT_REASONS } from "@moon-cleanup/shared";
export type BuildingRejectReason = BuildRejectReason;

export type BuildingIntentResult =
  | {
      readonly requestId: RequestId;
      readonly ok: true;
      readonly walletAfter: number;
      readonly structureId: number;
      /** Reclaim / Revert: Lumens refunded. */
      readonly refundLm: number;
    }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: BuildingRejectReason };

// ---- Local events ------------------------------------------------------------------------------------------------

export interface BuildingPlacedLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly pieceId: string;
  readonly plotId: number;
  readonly actorSlot: number | null;
  readonly costLm: number;
  /** Ticks of Settle before the piece is solid (0 = placed on clean ground / elevated). */
  readonly settleTicks: number;
  readonly snapped: boolean;
}
export interface BuildingRemovedLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly pieceId: string;
  readonly actorSlot: number | null;
  readonly refundLm: number;
  readonly revert: boolean;
}
export interface BuildingShiftedLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly actorSlot: number | null;
  readonly settleTicks: number;
}
export interface BuildingFinishedLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly finishId: string;
  readonly tint: number;
  readonly actorSlot: number | null;
}
export interface BuildingSettledLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly actorSlot: number | null;
  readonly grams: number;
  readonly lm: number;
}

export interface BuildingEventMap {
  "building.placed": BuildingPlacedLocal;
  "building.removed": BuildingRemovedLocal;
  "building.shifted": BuildingShiftedLocal;
  "building.finished": BuildingFinishedLocal;
  "building.settled": BuildingSettledLocal;
}
export type BuildingEventName = keyof BuildingEventMap;
export type BuildingSimEvent = {
  [K in BuildingEventName]: { readonly name: K; readonly payload: BuildingEventMap[K] };
}[BuildingEventName];
