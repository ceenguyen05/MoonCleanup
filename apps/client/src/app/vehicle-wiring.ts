// Vehicle glue of the composition root (M2-W3): the new `vehicle.*` sim events onto the presentation bus, the vehicle
// keys, refusal / call-out notices and the audio hooks that have no event of their own (Vehicle Horn, hopper unload).
//
// Keys (on foot unless noted; ignored while a menu is open or a text field has focus):
//   K          Motor Pool: call your vehicle out (preferred kind); sends it home when one is already out
//   (E mounts / dismounts through the `interact` input button the sim already reads: on foot it sits down at a vehicle
//   within reach, seated it exits; M is the Survey Globe, so there is no mount handler here.)
//   I         load the carried puck onto the nearest vehicle (Shift+I: take a puck off it)
//   Z          Vehicle Horn (seated)
//   T          next seat (existing `seatSwitch` input, seated)
// Every key sends a vehicle intent through the local host; the worker applies it to the sim (sim-host/worker-core.ts)
// and a refusal returns as the synthetic `vehicle.refused` event (shown as a notice).

import {
  RequestIdSchema,
  type ControlIntent,
  type EventBus,
  type RoomHost,
  type RoomHostService,
  type RoomSimEvent,
  type UiStore,
  type Unsubscribe,
} from "@moon-cleanup/shared";
import { FLEET_OWNER, FLEET_STRIDE } from "../sim-host/messages";
import { STRINGS } from "../ui/strings";

/** The Solo host's read-out cache, as far as this glue reads it (structurally `HostReadouts`). */
export interface VehicleReadoutsView {
  readonly fleet?: readonly number[] | undefined;
  readonly ride?: { readonly kindId: string } | null | undefined;
}

/** The audio hooks used here (structurally `AudioModule`). */
export interface VehicleAudioPort {
  vehicleHorn(kindId: string): void;
  hopperUnload(): void;
}

export interface VehicleWiringOptions {
  readonly win: Pick<Window, "addEventListener" | "removeEventListener">;
  readonly store: Pick<UiStore, "getState" | "dispatch">;
  readonly bus: EventBus;
  readonly roomHost: RoomHostService;
  readonly ownSlot: () => number;
  readonly newRequestId: () => string;
  /** Null when audio is off. */
  readonly audio: VehicleAudioPort | null;
  /** Applies the local member's `vehicleCameraSteady` modifier to the vehicle camera (absent = ignored). */
  readonly setCameraSteady?: (steady: boolean) => void;
  /**
   * Applies the local member's driver multipliers (`vehicleSpeedMult`, `vehicleBoostMeterMult`: Driver Certification,
   * Comfort Seat) to the seated Trundle prediction (absent = ignored).
   */
  readonly setDriverMults?: (speedMult: number, boostCapMult: number) => void;
}

/** Sim events that go to the bus for presentation (the sim-local `vehicle.*` additions of M2-W3). */
export const VEHICLE_BUS_EVENTS = [
  "vehicle.spawned",
  "vehicle.stored",
  "vehicle.seat_changed",
  "vehicle.cargo_loaded",
  "vehicle.cargo_unloaded",
  "vehicle.hopper_unloaded",
] as const;
const BUS_SET: ReadonlySet<string> = new Set(VEHICLE_BUS_EVENTS);

const REFUSAL_TEXT = STRINGS.vehicleRefusals as Readonly<Record<string, string>>;

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

/** "vehicle.skiff" -> "Skiff". */
export function kindLabel(kindId: string): string {
  const known = (STRINGS.motorPool.vehicles as Readonly<Record<string, string>>)[kindId];
  if (known !== undefined) return known;
  const name = kindId.startsWith("vehicle.") ? kindId.slice("vehicle.".length) : kindId;
  return name.length === 0 ? kindId : name.charAt(0).toUpperCase() + name.slice(1);
}

function readoutsOf(host: RoomHost | null): VehicleReadoutsView | null {
  return host !== null && host.kind === "local" && "readouts" in host
    ? (host as { readouts: VehicleReadoutsView }).readouts
    : null;
}

export function installVehicleWiring(o: VehicleWiringOptions): Unsubscribe {
  let host: RoomHost | null = null;
  let offEvent: Unsubscribe | null = null;
  const notice = (textId: string, params: Record<string, string | number>, mergeKey: string): void => {
    o.store.dispatch({
      type: "notices.push",
      notice: { priority: "ambient", textId, params, mergeKey, actionId: null },
    });
  };
  const onEvent = (event: RoomSimEvent): void => {
    const name = event.name as string;
    if (BUS_SET.has(name)) o.bus.emit(event.name, event.payload);
    const p = event.payload as unknown as Readonly<Record<string, unknown>>;
    const me = o.ownSlot();
    if (name === "member.modifiers_changed") {
      const mods = p["modifiers"] as
        | {
            readonly vehicleCameraSteady?: boolean;
            readonly vehicleSpeedMult?: number;
            readonly vehicleBoostMeterMult?: number;
          }
        | undefined;
      if (p["actorSlot"] === me) {
        o.setCameraSteady?.(mods?.vehicleCameraSteady === true);
        o.setDriverMults?.(mods?.vehicleSpeedMult ?? 1, mods?.vehicleBoostMeterMult ?? 1);
      }
    } else if (name === "vehicle.hopper_unloaded" && p["ownerSlot"] === me) o.audio?.hopperUnload();
    else if (name === "vehicle.spawned" && p["ownerSlot"] === me)
      notice("notice.vehicle_called", { kind: kindLabel(String(p["kindId"] ?? "")) }, "vehicle.called");
    else if (name === "vehicle.stored" && p["ownerSlot"] === me)
      notice("notice.vehicle_stored", { kind: kindLabel(String(p["kindId"] ?? "")) }, "vehicle.stored");
    else if (name === "vehicle.refused" && p["actorSlot"] === me)
      notice(
        "notice.vehicle_refused",
        { reason: REFUSAL_TEXT[String(p["code"])] ?? String(p["code"]) },
        "vehicle.refused",
      );
  };
  const bind = (next: RoomHost | null): void => {
    if (next === host) return;
    offEvent?.();
    offEvent = null;
    host = next;
    if (next !== null) offEvent = next.onEvent(onEvent);
  };
  bind(o.roomHost.current);
  const offChange = o.roomHost.onChange((h) => bind(h));

  const send = (intent: Record<string, unknown>): void => {
    const h = host;
    if (h === null || h.state !== "running") return;
    // Local sim intents (sim vehicles/intents.ts), applied by the worker; not part of the wire ControlIntent union yet.
    h.sendIntent({ ...intent, requestId: RequestIdSchema.parse(o.newRequestId()) } as unknown as ControlIntent);
  };
  const ownVehicleOut = (r: VehicleReadoutsView): boolean => {
    const f = r.fleet;
    if (f === undefined) return false;
    const me = o.ownSlot();
    for (let i = 0; i + FLEET_STRIDE <= f.length; i += FLEET_STRIDE) if (f[i + FLEET_OWNER] === me) return true;
    return false;
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (e.code !== "KeyK" && e.code !== "KeyI" && e.code !== "KeyZ") return;
    if (isEditable(e.target)) return;
    const { open, modal } = o.store.getState().menus;
    if (open !== null || modal !== null) return;
    const r = readoutsOf(host);
    if (r === null) return;
    const riding = r.ride !== undefined && r.ride !== null;
    switch (e.code) {
      case "KeyK":
        if (riding) return;
        if (ownVehicleOut(r)) send({ kind: "vehicle_store" });
        else send({ kind: "vehicle_summon" });
        return;
      case "KeyI":
        if (riding) return;
        send({ kind: "vehicle_cargo", vehicleId: -1, action: e.shiftKey ? "unload" : "load", cargoKind: "puck" });
        return;
      case "KeyZ":
        if (riding && r.ride !== undefined && r.ride !== null) o.audio?.vehicleHorn(r.ride.kindId);
        return;
    }
  };
  o.win.addEventListener("keydown", onKey);
  return () => {
    o.win.removeEventListener("keydown", onKey);
    offChange();
    offEvent?.();
    offEvent = null;
  };
}
