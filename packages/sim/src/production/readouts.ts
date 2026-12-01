// Production / power read-outs (reused, mutable; filled by RoomProduction without allocating). They map 1:1 onto the
// client `ProductionViewState`, `PowerRingState` and `DustFillState` rows (apps/client/src/visuals/vfx/production):
//   id = structureId, kind = viewKind, x/y/z = ground point (moon-centred metres), yaw from (fx, fy, fz) in the local
//   frame, state = viewMode, progress01, power01, stackCount; rings: radiusM + powered + power01; dust fill: hopper
//   fill01 with the footprint. `state` keeps the shared MachineState (machines) for panels and events.

import type { ProductionStatusId } from "./events";

export type ProductionViewModeId = "active" | "idle" | "blocked" | "unpowered";

export class ProductionStructureReadout {
  structureId = 0;
  pieceId = "";
  /** production-views kind (`bead_kiln`, `sun_fan`, `power_pole`, `remote_assay` ...). */
  viewKind = "";
  /** "machine" | "assay" | "source" | "storage" | "relay". */
  role = "machine";
  /** Ground point under the structure, moon-centred metres. */
  x = 0;
  y = 0;
  z = 0;
  /** Facing (unit tangent, +Z of the kit = front / output). */
  fx = 0;
  fy = 0;
  fz = 1;
  widthM = 0;
  depthM = 0;
  /** Shared MachineState for machines (`idle` ... `off`); power nodes: `running` / `idle` / `no_power`. */
  state = "idle";
  viewMode: ProductionViewModeId = "idle";
  /** Batch / uplink progress 0..1 (-1 = free-run). */
  progress01 = 0;
  /** Machines: power fraction; sources: output / peak; storage: charge; relay: grid load. */
  power01 = 0;
  enabled = true;
  /** Grid id (-1 = not on a grid). */
  gridId = -1;
  /** Output (sources) or draw (machines), kW; storage: net flow (+ charge). */
  kw = 0;
  storedKwh = 0;
  capacityKwh = 0;
  radiusM = 0;
  /** Machines: fullest recipe input / buffer capacity (hopper mound). */
  inputFill01 = 0;
  outputGrams = 0;
  /** Tile Sinterer rack count (0..24). */
  stackCount = 0;
  /** Output material id (machines). */
  outputMaterialId = "";
  status: ProductionStatusId = "ok";
  /** Status numbers: needed / available kW, minutes (storage empty in), missing material id. */
  statusNeedKw = 0;
  statusHaveKw = 0;
  statusMinutes = 0;
  statusMaterialId = "";
}

export class PowerGridReadout {
  gridId = 0;
  productionKw = 0;
  demandKw = 0;
  storedKwh = 0;
  storageCapKwh = 0;
  satisfaction01 = 1;
  /** Minutes until storage is empty at the current draw (-1 = not draining). */
  emptyInMin = -1;
  nodes = 0;
  machines = 0;
}

export class ProductionSummaryReadout {
  machines = 0;
  machineCap = 0;
  powerNodes = 0;
  grids = 0;
  productionKw = 0;
  demandKw = 0;
  storedKwh = 0;
  storageCapKwh = 0;
  /** Remote Assay pedestals owned. */
  assays = 0;
  /** Solar output fraction of a fixed panel now. */
  solarFixed01 = 0;
  sunElevationDeg = 0;
}

/** Remote Assay uplink of one player. */
export class RemoteAssayReadout {
  active = false;
  progress01 = 0;
  heldGrams = 0;
  /** Seconds until the next uplink may start (0 = ready). */
  cooldownS = 0;
  available = false;
}
