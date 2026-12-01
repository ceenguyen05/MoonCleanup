// World travel UI glue (M2): feeds the Travel panel (`ui.setTravelReadout`, <= 15 Hz), routes its intents to the room host
// (`relay_teleport`, `outpost_recall` start / cancel), turns `travel.*`, `stray_cargo.found` and `survey.scanned` events
// into the travel toasts, and binds T to the panel (F4 / U stay as WorldTravel shortcuts).
//
// The worker posts the sim events through the normal event list; a refused travel intent arrives as the synthetic
// `travel.refused` event (sim-host/worker-core.ts) because the intent result itself does not cross the worker boundary.
// Types of the travel events are not in the shared event union yet (contracts worker is promoting them), so events are
// read structurally.

import type {
  RoomHost,
  StrayCargoSize,
  TravelCancelReason,
  TravelRejectReason,
  UiStore,
  Unsubscribe,
} from "@moon-cleanup/shared";
import { RequestIdSchema } from "@moon-cleanup/shared";
import type { TravelIntentPort } from "../ui/travel";
import type { TravelActive, TravelDestination, TravelReadout } from "../ui/travel/travel-model";
import type { ParcelReadoutSource } from "./parcel-feed";

export const TRAVEL_READOUT_HZ = 15;

/** Balance values of the travel rules (game-data `economy` + `WORLD_CONTENT.travel`). */
export interface TravelRules {
  readonly relayFeeLm: number;
  readonly recallFeeLm: number;
  readonly relayWindupS: number;
  readonly recallHoldS: number;
  /** Pad radius (m) of an outpost: "here" and "at a Relay Pad" are decided inside it. */
  readonly padRadiusM: number;
  readonly moonRadiusM: number;
}

/** The slice of the UI module the glue drives (`UiModule` satisfies it). */
export interface TravelUiTarget {
  setTravelReadout(readout: TravelReadout): void;
  toggleTravel(): void;
  notifyTravelReject(code: TravelRejectReason): void;
  notifyTravelCancelled(reason: TravelCancelReason): void;
  notifyTravelArrived(name: string | null): void;
  notifyStrayCargo(size: StrayCargoSize, rewardLm: number, foundCount: number, total: number): void;
}

export type TravelHost = Pick<RoomHost, "kind" | "state" | "sendIntent" | "onEvent">;

export interface TravelUiOptions {
  readonly win: Pick<Window, "addEventListener" | "removeEventListener">;
  readonly ui: TravelUiTarget;
  readonly store: Pick<UiStore, "getState">;
  readonly roomHost: {
    readonly current: TravelHost | null;
    onChange(listener: (host: TravelHost | null) => void): Unsubscribe;
  };
  readonly source: () => ParcelReadoutSource | null;
  /** Own moon-centred position into `out`; false while unknown. */
  readonly samplePos: (out: Float64Array) => boolean;
  /** Driving a vehicle (relay / panel refuse then; T stays the seat switch). */
  readonly inVehicle: () => boolean;
  readonly ownSlot: () => number;
  readonly newRequestId: () => string;
  /** Set once game-data is loaded; until then the panel stays empty. */
  readonly rules?: () => TravelRules | null;
  /** Own Survey scan progress 0 .. 1 from the read-out feed, or -1 / absent while no scan runs. */
  readonly scanProgress?: () => number;
  /** Audio hook: one tick each time the scan advanced (`AudioModule.surveyScanTick`). */
  readonly onScanTick?: (progress01: number) => void;
}

/** Scan progress step (fraction) between two audio ticks. */
const SCAN_TICK_STEP = 0.05;

interface EventLike {
  readonly name: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** "outpost.boreal" -> "Outpost Boreal" (the outposts have no display names in game-data). */
export function outpostName(id: string): string {
  return id
    .split(/[._]/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

export class TravelUi implements TravelIntentPort {
  private readonly minIntervalMs = 1000 / TRAVEL_READOUT_HZ;
  private lastMs = Number.NEGATIVE_INFINITY;
  private nowMs = 0;
  private written = "";
  private host: TravelHost | null = null;
  private offEvent: Unsubscribe | null = null;
  private active: { mode: "relay" | "recall"; name: string | null; startMs: number; durationS: number } | null = null;
  private scanned = 0;
  private surveyTotal = 0;
  private lastScanTick = -1;
  private readonly pos = new Float64Array(3);
  private readonly row = { id: "", x: 0, y: 0, z: 0, visited: false };
  private readonly offs: Unsubscribe[] = [];
  private readonly rowOut = this.row as { id: string; x: number; y: number; z: number; visited?: boolean };

  constructor(private readonly o: TravelUiOptions) {
    const onKey = (e: KeyboardEvent): void => {
      if (e.code !== "KeyT" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented)
        return;
      if (isEditable(e.target) || this.o.inVehicle()) return; // T is the seat switch while seated
      const { open, modal } = this.o.store.getState().menus;
      if (open !== null || modal !== null) return;
      this.o.ui.toggleTravel();
    };
    o.win.addEventListener("keydown", onKey);
    this.offs.push(
      () => o.win.removeEventListener("keydown", onKey),
      o.roomHost.onChange((h) => this.bind(h)),
    );
    this.bind(o.roomHost.current);
  }

  /** True while an Outpost Recall hold is running (WorldTravel's U key reads it to start or cancel). */
  get recallActive(): boolean {
    return this.active?.mode === "recall";
  }

  // ---- TravelIntentPort ----

  relayTeleport(outpostId: string): void {
    this.send({ kind: "relay_teleport", requestId: this.requestId(), outpostId });
  }

  outpostRecall(): void {
    this.send({ kind: "outpost_recall", requestId: this.requestId(), action: "start" });
  }

  cancelTravel(): void {
    // A relay windup has no cancel intent (moving off the pad cancels it); a recall hold cancels explicitly.
    if (this.active?.mode === "recall")
      this.send({ kind: "outpost_recall", requestId: this.requestId(), action: "cancel" });
  }

  // ---- Feed ----

  /** Right before each UI flush; samples at most TRAVEL_READOUT_HZ times a second and writes only on change. */
  pump(nowMs: number): void {
    this.nowMs = nowMs;
    if (nowMs - this.lastMs < this.minIntervalMs) return;
    this.lastMs = nowMs;
    const scan = this.o.scanProgress?.() ?? -1;
    if (scan >= 0) {
      if (scan >= this.lastScanTick + SCAN_TICK_STEP || scan < this.lastScanTick) {
        this.lastScanTick = scan;
        this.o.onScanTick?.(scan);
      }
    } else this.lastScanTick = -1;
    const rules = this.o.rules?.() ?? null;
    const src = this.o.source();
    if (rules === null || src === null || src.outpostCount === 0) return;
    const inVehicle = this.o.inVehicle();
    const nearest = this.nearest(src, rules);
    const destinations: TravelDestination[] = [];
    for (let k = 0; k < src.outpostCount; k++) {
      if (!this.read(src, k) || !this.row.visited) continue;
      destinations.push({
        id: this.row.id,
        name: outpostName(this.row.id),
        kind: "relay_pad",
        costLm: rules.relayFeeLm,
        chargeS: rules.relayWindupS,
        here: k === nearest,
      });
    }
    let active: TravelActive | null = null;
    if (this.active !== null) {
      const elapsed = (nowMs - this.active.startMs) / 1000;
      const dur = Math.max(0.001, this.active.durationS);
      active = {
        mode: this.active.mode,
        destinationName: this.active.name,
        progress: Math.min(1, Math.max(0, elapsed / dur)),
        remainingS: Math.max(0, dur - elapsed),
      };
    }
    // The sim keeps the Relay Pad position private: standing inside the outpost's pad radius stands in for "on a pad"
    // (the sim still refuses off the pad and the refusal shows as a toast).
    const atRelayPad = nearest >= 0;
    const readout: TravelReadout = {
      destinations,
      atRelayPad,
      inVehicle,
      disabled: false,
      recall: { feeLm: rules.recallFeeLm, chargeS: rules.recallHoldS },
      active,
      survey: { scanned: this.scanned, total: this.surveyTotal, scanProgress: scan >= 0 ? Math.min(1, scan) : null },
    };
    const key = JSON.stringify([
      destinations.map((d) => `${d.id}${d.here ? "*" : ""}`),
      atRelayPad,
      inVehicle,
      active === null ? null : [active.mode, Math.round(active.progress * 100), Math.round(active.remainingS * 10)],
      this.scanned,
      this.surveyTotal,
      scan >= 0 ? Math.round(scan * 100) : -1,
    ]);
    if (key === this.written) return;
    this.written = key;
    this.o.ui.setTravelReadout(readout);
  }

  dispose(): void {
    this.offEvent?.();
    this.offEvent = null;
    for (const off of this.offs.splice(0)) off();
  }

  // ---- Internals ----

  private requestId(): ReturnType<typeof RequestIdSchema.parse> {
    return RequestIdSchema.parse(this.o.newRequestId());
  }

  private send(intent: unknown): void {
    const host = this.host;
    if (host === null || host.state !== "running") return;
    // Local sim travel intents are not in the shared ControlIntent union yet (contracts worker is promoting them).
    host.sendIntent(intent as Parameters<TravelHost["sendIntent"]>[0]);
  }

  private bind(host: TravelHost | null): void {
    if (host === this.host) return;
    this.offEvent?.();
    this.offEvent = null;
    this.host = host;
    this.active = null;
    this.written = "";
    if (host !== null) this.offEvent = host.onEvent((e) => this.onEvent(e as unknown as EventLike));
  }

  private onEvent(e: EventLike): void {
    const p = e.payload;
    const own = p["actorSlot"] === this.o.ownSlot();
    switch (e.name) {
      case "travel.started":
        if (!own) return;
        this.active = {
          mode: p["mode"] === "recall" ? "recall" : "relay",
          name: p["mode"] === "recall" ? null : outpostName(String(p["toOutpostId"] ?? "")),
          startMs: this.nowMs,
          durationS: Number(p["durationS"] ?? 0),
        };
        this.written = "";
        return;
      case "travel.cancelled":
        if (!own) return;
        this.active = null;
        this.written = "";
        this.o.ui.notifyTravelCancelled(p["reason"] as TravelCancelReason);
        return;
      case "travel.arrived":
        if (!own) return;
        this.active = null;
        this.written = "";
        this.o.ui.notifyTravelArrived(p["mode"] === "recall" ? null : outpostName(String(p["outpostId"] ?? "")));
        return;
      case "travel.refused":
        if (!own) return;
        this.o.ui.notifyTravelReject(p["code"] as TravelRejectReason);
        return;
      case "stray_cargo.found":
        if (!own) return;
        this.o.ui.notifyStrayCargo(
          p["size"] as StrayCargoSize,
          Number(p["lm"] ?? 0),
          Number(p["foundCount"] ?? 0),
          Number(p["total"] ?? 0),
        );
        return;
      case "survey.scanned":
        if (!own) return;
        this.scanned = Number(p["scannedCount"] ?? 0);
        this.surveyTotal = Number(p["total"] ?? 0);
        this.written = "";
        return;
    }
  }

  private read(src: ParcelReadoutSource, k: number): boolean {
    this.rowOut.visited = false;
    return src.outpost(k, this.rowOut);
  }

  /** Index of the outpost whose pad the avatar stands inside, or -1. */
  private nearest(src: ParcelReadoutSource, rules: TravelRules): number {
    if (!this.o.samplePos(this.pos)) return -1;
    const l = Math.hypot(this.pos[0]!, this.pos[1]!, this.pos[2]!) || 1;
    const minDot = Math.cos(rules.padRadiusM / rules.moonRadiusM);
    let best = -1;
    let bestDot = minDot;
    for (let k = 0; k < src.outpostCount; k++) {
      if (!this.read(src, k)) continue;
      const d = (this.row.x * this.pos[0]! + this.row.y * this.pos[1]! + this.row.z * this.pos[2]!) / l;
      if (d >= bestDot) {
        bestDot = d;
        best = k;
      }
    }
    return best;
  }
}
