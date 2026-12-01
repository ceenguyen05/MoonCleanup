// Production / power intents, events and reject reasons of M2-W7 that the shared contracts do not name yet (sim-local,
// like robots/events.ts). Shared events that already exist (`machine.state_changed`, `machine.output`,
// `power.grid_changed`, `cargo.sold`, `purchase.completed`) are emitted on the main sim bus with their shared payloads;
// `RoomProduction.onEvent` carries every event below with plain-number payloads.
//
// Intents (routed through `MoonRoomSim.applyIntent` by kind, results as the v1 purchase reply):
//   - `machine_set` (shared intents-v2 shape): switch a machine on / off; `grade` > 0 is `max_level` in the baseline.
//   - `machine_feed`: pour the actor's Dust Cells into a machine hopper within `feedReachM` (the given structure, else
//     the nearest machine whose recipe takes dust).
//   - `remote_assay`: start a Remote Assay uplink (needs a pedestal; drains the Cells now, pays valueFrac x the dust
//     value after uplinkS; cooldownS per player).
// Purchases (`purchase` intent): `piece.bead_kiln`, `piece.tile_sinterer`, `piece.sun_sprig`, `piece.sun_fan`,
// `piece.heliostat`, `piece.night_cell`, `piece.power_pole`, `piece.remote_assay` are placed ahead of the buyer, facing
// their heading.

import type {
  MachineFeedIntent,
  MachineSetIntent,
  ProductionRejectReason as SharedProductionRejectReason,
  RemoteAssayIntent,
  RequestId,
} from "@moon-cleanup/shared";

// Intent shapes and reject codes are the shared contract (sim/intents-v2); the sim-local names stay as aliases.
export type MachineSetIntentLocal = MachineSetIntent;
export type MachineFeedIntentLocal = MachineFeedIntent;
export type RemoteAssayIntentLocal = RemoteAssayIntent;
export type ProductionIntentLocal = MachineSetIntentLocal | MachineFeedIntentLocal | RemoteAssayIntentLocal;
export const PRODUCTION_INTENT_KINDS: readonly string[] = ["machine_set", "machine_feed", "remote_assay"];

export { PRODUCTION_REJECT_REASONS } from "@moon-cleanup/shared";
export type ProductionRejectReason = SharedProductionRejectReason;

export type ProductionIntentResult =
  | { readonly requestId: RequestId; readonly ok: true; readonly walletAfter: number; readonly structureId: number }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: ProductionRejectReason };

// ---- Status lines ("Why isn't this working?") --------------------------------------------------------------------

/** Status line ids of a machine / power node (UI maps them to copy; numbers ride the readout). */
export const PRODUCTION_STATUS_IDS = [
  "ok",
  "off",
  "no_power_source",
  "needs_power",
  "low_power",
  "hopper_empty",
  "needs_material",
  "output_full",
  "cell_empty_soon",
  "night",
  "charging",
  "discharging",
  "storage_full",
  "storage_empty",
  "relay_idle",
  "uplink",
] as const;
export type ProductionStatusId = (typeof PRODUCTION_STATUS_IDS)[number];

// ---- Events -----------------------------------------------------------------------------------------------------

export interface ProductionPlacedLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly pieceId: string;
  readonly priceLm: number;
  readonly actorSlot: number | null;
}
export interface ProductionRemovedLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly pieceId: string;
}
export interface MachineFedLocal {
  readonly tick: number;
  readonly actorSlot: number | null;
  readonly structureId: number;
  readonly materialId: string;
  readonly grams: number;
  /** "hand" (machine_feed), "rail" (rail delivery), "chain" (rail stand-in from a neighbour machine). */
  readonly via: "hand" | "rail" | "chain";
}
export interface MachineSoldLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly materialId: string;
  readonly grams: number;
  readonly lm: number;
}
export interface RemoteAssayLocal {
  readonly tick: number;
  readonly actorSlot: number;
  readonly grams: number;
  /** Completed only: Lumens paid. */
  readonly lm: number;
}

export interface ProductionEventMap {
  "production.placed": ProductionPlacedLocal;
  "production.removed": ProductionRemovedLocal;
  "machine.fed": MachineFedLocal;
  "machine.sold": MachineSoldLocal;
  "remote_assay.started": RemoteAssayLocal;
  "remote_assay.completed": RemoteAssayLocal;
}
export type ProductionEventName = keyof ProductionEventMap;
export type ProductionSimEvent = {
  [K in ProductionEventName]: { readonly name: K; readonly payload: ProductionEventMap[K] };
}[ProductionEventName];
