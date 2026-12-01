// Motor Pool UI glue (M2): feeds the Motor Pool panel (`ui.setMotorPoolReadout`, 5 Hz poll, writes only when the sim's
// rows array changed), mirrors the vehicle quotes into the shared `motorPool` store slice (Desk-style affordability hints
// of the onboarding writer), routes the panel's intents (purchase through the purchase port, `vehicle_summon` /
// `vehicle_store` through the room host, the same intents K sends) and binds P to the panel.
//
// Keys already taken (do not reuse): W A S D C E B L Q R F G X T V, K M I Z N J U H, F4, Digit1-6.
// The sim keeps the Motor Pool position private, so the panel does not know whether the player stands at a pad: a call
// out away from a pad is refused by the sim and arrives as the existing `vehicle.refused` notice.

import {
  RequestIdSchema,
  type ControlIntent,
  type RoomHost,
  type RoomHostService,
  type UiMotorPoolVehicle,
  type UiStore,
  type Unsubscribe,
} from "@moon-cleanup/shared";
import type { MotorPoolIntentPort } from "../ui/motorpool/motorpool-intents";
import type { MotorPoolReadout, MotorPoolRowInput } from "../ui/motorpool/motorpool-model";

export const MOTOR_POOL_POLL_MS = 200;
export const MOTOR_POOL_KEY = "KeyP";

/** The slice of the UI module the glue drives (`UiModule` satisfies it). */
export interface MotorPoolUiTarget {
  setMotorPoolReadout(readout: MotorPoolReadout): void;
  toggleMotorPool(): void;
}

/** The Solo host's read-out cache, as far as this glue reads it (structurally `HostReadouts`). */
interface PoolReadoutsView {
  readonly motorPool?: readonly MotorPoolRowInput[] | undefined;
}

/**
 * A late-bound port: boot creates it before the UiModule exists and `installMotorPoolUi` binds the real implementation
 * once the room host service is available. Calls before binding do nothing.
 */
export interface MotorPoolHandle {
  readonly port: MotorPoolIntentPort;
  bind(impl: MotorPoolIntentPort | null): void;
}

export function createMotorPoolHandle(): MotorPoolHandle {
  let impl: MotorPoolIntentPort | null = null;
  return {
    port: {
      purchase: (itemId, priceLm) => impl?.purchase(itemId, priceLm),
      summon: (kindId) => impl?.summon(kindId),
      store: () => impl?.store(),
    },
    bind: (next) => {
      impl = next;
    },
  };
}

export interface MotorPoolUiOptions {
  readonly win: Pick<Window, "addEventListener" | "removeEventListener" | "setInterval" | "clearInterval">;
  readonly ui: MotorPoolUiTarget;
  readonly store: Pick<UiStore, "getState" | "dispatch">;
  readonly roomHost: RoomHostService;
  /** `PurchasePort.purchase`: sends the `purchase` intent and keeps the pending spend honest. */
  readonly purchase: (itemId: string, priceLm?: number) => string | null;
  readonly newRequestId: () => string;
  readonly handle: MotorPoolHandle;
}

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

function readoutsOf(host: RoomHost | null): PoolReadoutsView | null {
  // Local (Solo worker) and remote (online `progression_state.motorPool`) hosts both expose `readouts.motorPool`.
  return host !== null && "readouts" in host ? (host as { readouts: PoolReadoutsView }).readouts : null;
}

/** Rows that can be bought now, as the shared store slice the onboarding writer reads (price quotes by item id). */
function sliceOf(rows: readonly MotorPoolRowInput[]): UiMotorPoolVehicle[] {
  const out: UiMotorPoolVehicle[] = [];
  for (const row of rows) {
    if (!row.offered || row.priceLm < 0) continue;
    out.push({
      vehicleId: row.kindId,
      owned: row.copies > 0,
      mine: row.copies > 0,
      out: row.outIndex >= 0,
      priceLm: row.priceLm,
      repeatPriceLm: row.priceLm,
      requires: [],
    });
  }
  return out;
}

export function installMotorPoolUi(o: MotorPoolUiOptions): Unsubscribe {
  let host: RoomHost | null = o.roomHost.current;
  let last: readonly MotorPoolRowInput[] | null = null;
  const offChange = o.roomHost.onChange((h) => {
    host = h;
    last = null; // a new host: republish its rows (or clear the panel when it has none)
  });

  const send = (intent: Record<string, unknown>): void => {
    const h = host;
    if (h === null || h.state !== "running") return;
    // Local sim intents (sim vehicles/intents.ts), applied by the worker; not part of the wire ControlIntent union yet.
    h.sendIntent({ ...intent, requestId: RequestIdSchema.parse(o.newRequestId()) } as unknown as ControlIntent);
  };

  o.handle.bind({
    purchase: (itemId, priceLm) => void o.purchase(itemId, priceLm),
    summon: (kindId) => send({ kind: "vehicle_summon", kindId }),
    store: () => send({ kind: "vehicle_store" }),
  });

  const poll = (): void => {
    const rows = readoutsOf(host)?.motorPool;
    const next = rows ?? EMPTY_ROWS;
    if (next === last) return;
    last = next;
    o.ui.setMotorPoolReadout({ rows: next });
    o.store.dispatch({ type: "motorPool.set", patch: { vehicles: sliceOf(next) } });
  };
  const timer = o.win.setInterval(poll, MOTOR_POOL_POLL_MS);

  const onKey = (e: KeyboardEvent): void => {
    if (
      e.code !== MOTOR_POOL_KEY ||
      e.repeat ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.shiftKey ||
      e.defaultPrevented
    ) {
      return;
    }
    if (isEditable(e.target)) return;
    const state = o.store.getState();
    if (!state.shift.ready || state.menus.open !== null || state.menus.modal !== null) return;
    o.ui.toggleMotorPool();
  };
  o.win.addEventListener("keydown", onKey);

  return () => {
    o.win.removeEventListener("keydown", onKey);
    o.win.clearInterval(timer);
    offChange();
    o.handle.bind(null);
  };
}

const EMPTY_ROWS: readonly MotorPoolRowInput[] = [];
