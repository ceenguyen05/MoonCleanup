// The v1.0 sale scope: every Promotions Board node, every Dust Cell level, every suit-gear level (M2-W2).
//
// The MVP slice (shared MVP_SCOPE) offered 10 of 23 nodes, Cell levels I-III on four lines and Holster Rig / Crown
// Lamp level 1. v1.0 sells all of it; ids and level counts come from the validated game-data bundle, never from here.

import type { GameData } from "@moon-cleanup/game-data";

export interface SaleScopeV1 {
  /** Every Promotions Board node id, in data order (the hub is owned from the start). */
  readonly boardNodeIds: readonly string[];
  /** Top level per suit-gear line id. */
  readonly gearLevelCaps: Readonly<Record<string, number>>;
  /** Every vehicle id (Trundle, Skiff, Carryall, Bulldust, Behemoth; M2-W3), in data order. */
  readonly vehicleIds: readonly string[];
}

export function saleScopeV1(data: GameData): SaleScopeV1 {
  const caps: Record<string, number> = {};
  for (const line of data["suit-gear"].lines) caps[line.id] = line.levels.length;
  return Object.freeze({
    boardNodeIds: Object.freeze(data["promotions-board"].nodes.map((n) => n.id)),
    gearLevelCaps: Object.freeze(caps),
    vehicleIds: Object.freeze(data.vehicles.vehicles.map((v) => v.id)),
  });
}
