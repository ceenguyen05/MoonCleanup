// Travel UI state: a UI-local typed external store (the shared `UiState` has no travel slice yet), read with
// `useSyncExternalStore` selectors and written only through its setters. Holds the readout the integrator feeds, whether
// the Travel panel is open, and the latest notice (refusal, cancel, arrival, Stray Cargo) with a sequence number so the
// toast shows once per call. The readout is compared field by field, so a 10 Hz feed publishes (and renders) only when a
// whole-percent / tenth-of-a-second value or any other field changed.

import type { StrayCargoSize, TravelCancelReason, TravelRejectReason } from "@moon-cleanup/shared";
import { createContext, useContext, useSyncExternalStore } from "react";
import { formatString, STRINGS } from "../strings";
import {
  arrivedNotice,
  cancelNotice,
  EMPTY_TRAVEL_READOUT,
  refusalNotice,
  strayCargoNotice,
  type TravelActive,
  type TravelDestination,
  type TravelReadout,
} from "./travel-model";

export type TravelNoticeTone = "ok" | "info" | "warn";

export interface TravelNotice {
  /** Increments on every notice (keys the toast; the same text twice still re-shows). */
  readonly seq: number;
  readonly tone: TravelNoticeTone;
  readonly text: string;
  /** A Stray Cargo find gets the "reward" styling and a progress line. */
  readonly reward: boolean;
}

export interface TravelState {
  readonly readout: TravelReadout;
  readonly open: boolean;
  readonly notice: TravelNotice | null;
}

export interface TravelStore {
  readonly getState: () => TravelState;
  readonly subscribe: (listener: () => void) => () => void;
  /** Replaces the readout (call at most ~15 Hz or on change; no-op while nothing visible changed). */
  readonly setTravelReadout: (readout: TravelReadout) => void;
  readonly setTravelOpen: (open: boolean) => void;
  readonly toggleTravel: () => void;
  /** A travel intent came back refused (`TravelIntentResult.code`), or the UI refused locally. */
  readonly notifyTravelReject: (code: TravelRejectReason) => void;
  /** `travel.cancelled` for the local player. */
  readonly notifyTravelCancelled: (reason: TravelCancelReason) => void;
  /** `travel.arrived` for the local player; `name` = the site's display name, `null` for a recall. */
  readonly notifyTravelArrived: (name: string | null) => void;
  /** `stray_cargo.found` for the local player. */
  readonly notifyStrayCargo: (size: StrayCargoSize, rewardLm: number, foundCount: number, total: number) => void;
  /** Leaving the shift: back to the empty readout, panel closed. */
  readonly clear: () => void;
}

const same = (a: TravelDestination, b: TravelDestination): boolean =>
  a.id === b.id &&
  a.name === b.name &&
  a.kind === b.kind &&
  a.costLm === b.costLm &&
  a.chargeS === b.chargeS &&
  a.here === b.here;

const sameActive = (a: TravelActive | null, b: TravelActive | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.mode === b.mode &&
    a.destinationName === b.destinationName &&
    Math.round(a.progress * 100) === Math.round(b.progress * 100) &&
    Math.round(a.remainingS * 10) === Math.round(b.remainingS * 10));

export function readoutsEqual(a: TravelReadout, b: TravelReadout): boolean {
  if (a === b) return true;
  if (a.destinations.length !== b.destinations.length) return false;
  for (let i = 0; i < a.destinations.length; i++) {
    const x = a.destinations[i];
    const y = b.destinations[i];
    if (x === undefined || y === undefined || !same(x, y)) return false;
  }
  const sa = a.survey;
  const sb = b.survey;
  const scanA = sa.scanProgress === null ? -1 : Math.round(sa.scanProgress * 100);
  const scanB = sb.scanProgress === null ? -1 : Math.round(sb.scanProgress * 100);
  return (
    a.atRelayPad === b.atRelayPad &&
    a.inVehicle === b.inVehicle &&
    a.disabled === b.disabled &&
    a.recall.feeLm === b.recall.feeLm &&
    a.recall.chargeS === b.recall.chargeS &&
    sameActive(a.active, b.active) &&
    sa.scanned === sb.scanned &&
    sa.total === sb.total &&
    scanA === scanB
  );
}

export function createTravelStore(): TravelStore {
  let state: TravelState = { readout: EMPTY_TRAVEL_READOUT, open: false, notice: null };
  let seq = 0;
  const listeners = new Set<() => void>();
  const publish = (next: TravelState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const notify = (tone: TravelNoticeTone, text: string, reward = false): void => {
    seq += 1;
    publish({ ...state, notice: { seq, tone, text, reward } });
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setTravelReadout: (readout) => {
      if (readoutsEqual(state.readout, readout)) return;
      // A travel starting closes the panel so the progress overlay is never hidden behind it.
      const open = readout.active !== null ? false : state.open;
      publish({ ...state, readout, open });
    },
    setTravelOpen: (open) => {
      if (state.open === open) return;
      publish({ ...state, open });
    },
    toggleTravel: () => publish({ ...state, open: !state.open }),
    notifyTravelReject: (code) => notify("warn", refusalNotice(code)),
    notifyTravelCancelled: (reason) => notify("info", cancelNotice(reason)),
    notifyTravelArrived: (name) => notify("ok", arrivedNotice(name)),
    notifyStrayCargo: (size, rewardLm, foundCount, total) =>
      notify("ok", `${strayCargoNotice(size, rewardLm)}. ${foundCountText(foundCount, total)}`, true),
    clear: () => {
      state = { readout: EMPTY_TRAVEL_READOUT, open: false, notice: null };
      for (const listener of [...listeners]) listener();
    },
  };
}

function foundCountText(found: number, total: number): string {
  return formatString(STRINGS.travel.strayCargoCount, { found, total });
}

export const TravelContext = createContext<TravelStore>(createTravelStore());

export function useTravel<T>(selector: (state: TravelState) => T): T {
  const store = useContext(TravelContext);
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export function useTravelStore(): TravelStore {
  return useContext(TravelContext);
}
