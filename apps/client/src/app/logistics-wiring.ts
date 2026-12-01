// Logistics glue of the composition root (M2-W6): the sim-local `logistics.*` / `railshot.*` events onto the presentation
// bus, refusal / Railshot / Gate-overload notices, and the Railshot launch cue. The worker forwards these events
// (sim-host/worker-core.ts); `logistics.refused` is synthetic (the sim's own reject code of a `logistics_place` /
// `logistics_set` intent). Purchases of rail pieces go through the normal purchase flow (refusals there reuse
// `notice.purchase_rejected`).

import type { EventBus, RoomHost, RoomHostService, RoomSimEvent, UiStore, Unsubscribe } from "@moon-cleanup/shared";
import { STRINGS } from "../ui/strings";

/** The audio hook used here (structurally `AudioModule`). */
export interface LogisticsAudioPort {
  machineCue(kind: "railshot_launch"): void;
}

export interface LogisticsWiringOptions {
  readonly store: Pick<UiStore, "dispatch">;
  readonly bus: EventBus;
  readonly roomHost: RoomHostService;
  /** Null when audio is off. */
  readonly audio: LogisticsAudioPort | null;
}

/** Sim-local events that go to the bus for presentation (shared twins such as `railshot.fired` are already there). */
export const LOGISTICS_BUS_EVENTS = [
  "logistics.placed",
  "logistics.feeder_laid",
  "logistics.feeder_dropped",
  "logistics.former_pour",
  "logistics.former_stack",
  "logistics.throughput",
  "railshot.charging",
  "railshot.launched",
  "railshot.away",
] as const;
const BUS_SET: ReadonlySet<string> = new Set(LOGISTICS_BUS_EVENTS);

const REFUSAL_TEXT = STRINGS.logisticsRefusals as Readonly<Record<string, string>>;

export function installLogisticsWiring(o: LogisticsWiringOptions): Unsubscribe {
  let host: RoomHost | null = null;
  let offEvent: Unsubscribe | null = null;
  const notice = (
    textId: string,
    params: Record<string, string | number>,
    mergeKey: string,
    priority: "ambient" | "progress" = "ambient",
  ): void => {
    o.store.dispatch({ type: "notices.push", notice: { priority, textId, params, mergeKey, actionId: null } });
  };
  const onEvent = (event: RoomSimEvent): void => {
    const name = event.name as string;
    if (BUS_SET.has(name)) o.bus.emit(event.name, event.payload);
    else if (name !== "logistics.refused") return;
    const p = event.payload as unknown as Readonly<Record<string, unknown>>;
    switch (name) {
      case "logistics.refused":
        notice(
          "notice.logistics_refused",
          { reason: REFUSAL_TEXT[String(p["code"])] ?? String(p["code"]) },
          "logistics.refused",
        );
        return;
      case "railshot.charging":
        notice("notice.railshot_charging", { kg: Math.round(Number(p["kg"]) || 0) }, "railshot.charging");
        return;
      case "railshot.launched":
        notice("notice.railshot_launched", { kg: Math.round(Number(p["kg"]) || 0) }, "railshot.launched");
        o.audio?.machineCue("railshot_launch");
        return;
      case "railshot.away":
        notice(
          "notice.railshot_away",
          { kg: Math.round(Number(p["kg"]) || 0), value: Math.round(Number(p["valueLm"]) || 0) },
          "railshot.away",
          "progress",
        );
        return;
      case "logistics.throughput":
        if (p["over"] === true)
          notice(
            "notice.gate_overloaded",
            { pct: Math.round((Number(p["load01"]) || 0) * 100) },
            "logistics.throughput",
          );
        return;
      case "logistics.feeder_dropped":
        notice("notice.feeder_dropped", {}, "logistics.feeder_dropped");
        return;
      default:
    }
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
  return () => {
    offChange();
    offEvent?.();
    offEvent = null;
    host = null;
  };
}
