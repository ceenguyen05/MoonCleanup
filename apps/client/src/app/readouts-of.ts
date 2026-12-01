// Light read-out accessors split from the vfx-heavy presenters so cards / wiring do not pull the vfx chunk.
import type { RoomHost } from "@moon-cleanup/shared";

/** The Solo host's building read-outs, as far as this glue reads them (structurally `HostReadouts`). */
export interface BuildingReadoutsView {
  readonly bldStructs?: readonly number[] | undefined;
  readonly bldSummary?: readonly number[] | undefined;
  readonly bldPreview?: readonly number[] | undefined;
}

export function buildingReadoutsOf(host: RoomHost | null): BuildingReadoutsView | null {
  if (host === null) return null;
  // Online: the RemoteRoomHost keeps its own building read-outs (Schema structures + optimistic ghost).
  if (host.kind === "remote")
    return (host as unknown as { readonly buildingReadouts?: BuildingReadoutsView }).buildingReadouts ?? null;
  return host.kind === "local" && "readouts" in host
    ? (host as { readonly readouts: BuildingReadoutsView }).readouts
    : null;
}

/** The Solo host's production read-outs, as far as this glue reads them (structurally `HostReadouts`). */
export interface ProductionReadoutsView {
  readonly prodStructs?: readonly number[] | undefined;
  readonly prodSummary?: readonly number[] | undefined;
  readonly prodAssay?: readonly number[] | undefined;
  readonly prodMaterials?: readonly string[] | undefined;
}

export function productionReadoutsOf(host: RoomHost | null): ProductionReadoutsView | null {
  return host !== null && host.kind === "local" && "readouts" in host
    ? (host as { readonly readouts: ProductionReadoutsView }).readouts
    : null;
}

/** The Solo host's robot read-outs, as far as this glue reads them (structurally `HostReadouts`). */
export interface RobotReadoutsView {
  readonly robots?: readonly number[] | undefined;
  readonly roosts?: readonly number[] | undefined;
  readonly nests?: readonly number[] | undefined;
  readonly robotCaps?: readonly number[] | undefined;
}

export function robotReadoutsOf(host: RoomHost | null): RobotReadoutsView | null {
  return host !== null && host.kind === "local" && "readouts" in host
    ? (host as { readonly readouts: RobotReadoutsView }).readouts
    : null;
}
