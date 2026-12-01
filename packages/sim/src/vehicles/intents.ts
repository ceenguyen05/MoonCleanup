// Vehicle intents and events of M2-W3 that the shared contracts do not name yet (sim-local, like world-travel/events).
//
// Intents (routed through `MoonRoomSim.applyIntent` by kind, results as the v1 purchase reply):
//   - `vehicle_summon`  call your vehicle of `kindId` out of the Motor Pool you stand at (a different vehicle of yours
//                       parked at the pool goes home first);
//   - `vehicle_store`   send your vehicle home (hopper unloads into the pool's Dump Plate);
//   - `vehicle_mount`   sit in a vehicle (`seat` absent = the driver seat if allowed and free, else the nearest free seat);
//   - `vehicle_dismount` leave your seat (refused while airborne);
//   - `vehicle_cargo`   (shared intents-v2 shape) load / unload a puck or Puck Stack within reach.
// Events (`MoonRoomSim.onVehicleEvent`): spawned, stored, seat_changed, cargo_loaded, cargo_unloaded, hopper_unloaded.
// `vehicle.entered` / `vehicle.exited` (mount / dismount) and `vehicle.trick_landed` stay on the shared sim bus.

import type { VehicleCargoKind, VehicleRequestResult, VehicleSimIntent } from "@moon-cleanup/shared";

// The intent shapes, kinds, reject codes and result of the vehicle flow are the shared contract (sim/vehicle-intents);
// the sim-local names stay as aliases so existing imports keep working.
export type {
  VehicleCargoKind,
  VehicleDismountIntent,
  VehicleMountIntent,
  VehicleRejectReason,
  VehicleStoreIntent,
  VehicleSummonIntent,
} from "@moon-cleanup/shared";
export { VEHICLE_REJECT_REASONS } from "@moon-cleanup/shared";
export type { VehicleCargoIntent as VehicleCargoIntentLocal } from "@moon-cleanup/shared";

export type VehicleIntentLocal = VehicleSimIntent;
export type VehicleIntentKind = VehicleIntentLocal["kind"];
export const VEHICLE_INTENT_KINDS: readonly VehicleIntentKind[] = [
  "vehicle_summon",
  "vehicle_store",
  "vehicle_mount",
  "vehicle_dismount",
  "vehicle_cargo",
];

export type VehicleIntentResult = VehicleRequestResult;

export interface VehicleSpawnedEvent {
  readonly tick: number;
  readonly vehicleId: number;
  readonly kindId: string;
  readonly ownerSlot: number;
}
export interface VehicleStoredEvent {
  readonly tick: number;
  readonly vehicleId: number;
  readonly kindId: string;
  readonly ownerSlot: number;
  /** Hopper dust sold through the pool's Dump Plate on the way in, grams. */
  readonly soldGrams: number;
}
export interface VehicleSeatChangedEvent {
  readonly tick: number;
  readonly vehicleId: number;
  readonly actorSlot: number;
  readonly seat: number;
}
export interface VehicleCargoEvent {
  readonly tick: number;
  readonly vehicleId: number;
  readonly actorSlot: number;
  readonly cargoKind: VehicleCargoKind;
  readonly grams: number;
  readonly units: number;
  /** Load after the change, 0 .. 1 of the capacity. */
  readonly load01: number;
}
export interface VehicleHopperUnloadedEvent {
  readonly tick: number;
  readonly vehicleId: number;
  readonly ownerSlot: number;
  readonly grams: number;
}

export interface VehicleEventMap {
  "vehicle.spawned": VehicleSpawnedEvent;
  "vehicle.stored": VehicleStoredEvent;
  "vehicle.seat_changed": VehicleSeatChangedEvent;
  "vehicle.cargo_loaded": VehicleCargoEvent;
  "vehicle.cargo_unloaded": VehicleCargoEvent;
  "vehicle.hopper_unloaded": VehicleHopperUnloadedEvent;
}
export type VehicleEventName = keyof VehicleEventMap;
export type VehicleSimEvent = {
  [K in VehicleEventName]: { readonly name: K; readonly payload: VehicleEventMap[K] };
}[VehicleEventName];
