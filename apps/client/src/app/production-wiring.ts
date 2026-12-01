// Production glue of the composition root (M2-W7): the sim-local `production.*` / `machine.*` / `remote_assay.*` events onto
// the presentation bus, refusal / hand-feed / no-power / output-full / Remote Assay notices and the Remote Assay and Tile
// Sinterer cues. The worker forwards the local events (sim-host/worker-core.ts); `production.refused` is synthetic (the
// sim's own reject code of a `machine_set` / `machine_feed` / `remote_assay` intent). Purchases of machines and power
// pieces go through the normal purchase flow (refusals there reuse `notice.purchase_rejected`). The shared
// `machine.state_changed` / `machine.output` / `power.grid_changed` events already reach the bus with their payloads.

import type { EventBus, RoomHost, RoomHostService, RoomSimEvent, UiStore, Unsubscribe } from "@moon-cleanup/shared";
import { STRINGS } from "../ui/strings";

/** The audio hook used here (structurally `AudioModule`). */
export interface ProductionAudioPort {
  machineCue(kind: "assay_scan" | "sinter_stamp"): void;
}

/** The presenter lookups used here (structurally `ProductionPresenter`). */
export interface ProductionKindLookup {
  kindOf(structureId: number): string | null;
  nearbyKind(structureId: number, maxM: number): string | null;
}

export interface ProductionWiringOptions {
  readonly store: Pick<UiStore, "dispatch">;
  readonly bus: EventBus;
  readonly roomHost: RoomHostService;
  /** Null when audio is off. */
  readonly audio: ProductionAudioPort | null;
  /** Null until the presenter exists (read at event time). */
  readonly presenter: () => ProductionKindLookup | null;
}

/** Sim-local events that go to the bus for presentation. */
export const PRODUCTION_BUS_EVENTS = [
  "production.placed",
  "production.removed",
  "machine.fed",
  "machine.sold",
  "remote_assay.started",
  "remote_assay.completed",
] as const;
const BUS_SET: ReadonlySet<string> = new Set(PRODUCTION_BUS_EVENTS);
/** Distance within which a machine's one-shot cue is played (m). */
const CUE_REACH_M = 60;

const S = STRINGS.production;

export function installProductionWiring(o: ProductionWiringOptions): Unsubscribe {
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
  const nameOf = (structureId: number): string => {
    const kind = o.presenter()?.kindOf(structureId) ?? null;
    return kind === null ? "Machine" : ((S.names as Readonly<Record<string, string>>)[kind] ?? kind);
  };
  const kg = (grams: number): number => Math.round(grams / 100) / 10;
  const onEvent = (event: RoomSimEvent): void => {
    const name = event.name as string;
    if (BUS_SET.has(name)) o.bus.emit(event.name, event.payload);
    const p = event.payload as unknown as Readonly<Record<string, unknown>>;
    switch (name) {
      case "production.refused": {
        const reasons = S.reasons as Readonly<Record<string, string>>;
        notice(
          "notice.production_refused",
          { reason: reasons[String(p["code"])] ?? String(p["code"]) },
          "production.refused",
        );
        return;
      }
      case "machine.fed":
        if (p["via"] === "hand") {
          const sid = Number(p["structureId"]);
          notice("notice.machine_fed", { kg: kg(Number(p["grams"]) || 0), machine: nameOf(sid) }, "machine.fed." + sid);
        }
        return;
      case "machine.state_changed": {
        const sid = Number(p["structureId"]);
        const state = String(p["state"]);
        if (state === "no_power")
          notice("notice.machine_no_power", { machine: nameOf(sid) }, "machine.no_power." + sid);
        else if (state === "output_full")
          notice("notice.machine_output_full", { machine: nameOf(sid) }, "machine.output_full." + sid);
        return;
      }
      case "machine.output":
        if (o.audio !== null && o.presenter()?.nearbyKind(Number(p["structureId"]), CUE_REACH_M) === "tile_sinterer")
          o.audio.machineCue("sinter_stamp");
        return;
      case "remote_assay.started":
        notice("notice.remote_assay_started", { kg: kg(Number(p["grams"]) || 0) }, "remote_assay.started");
        o.audio?.machineCue("assay_scan");
        return;
      case "remote_assay.completed":
        notice(
          "notice.remote_assay_done",
          { lm: Math.round(Number(p["lm"]) || 0), kg: kg(Number(p["grams"]) || 0) },
          "remote_assay.completed",
          "progress",
        );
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
