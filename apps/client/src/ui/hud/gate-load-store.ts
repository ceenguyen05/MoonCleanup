// Receiving Gate load for the HUD card: a UI-local typed external store (the shared UiStore has no logistics slice), read with
// `useSyncExternalStore` and written through `setGateLoad`. The app's logistics presenter calls it once per frame with the
// highest `load01` among the Receiving / Field Gates (0 = none or idle); it rounds to whole percent and notifies listeners
// only when that changes, so the call is allocation-free per frame and React re-renders at most when the number moves.

import { useSyncExternalStore } from "react";

/** Whole percent of the gate's rail capacity (0 = hidden; 100 = full; above = overloaded). */
export interface GateLoadState {
  readonly pct: number;
}

export interface GateLoadStore {
  readonly getState: () => GateLoadState;
  readonly subscribe: (listener: () => void) => () => void;
  /** `load01`: 0 .. 1+ (the sim's gate load ratio). */
  readonly setLoad: (load01: number) => void;
}

const MAX_PCT = 999;

export function createGateLoadStore(): GateLoadStore {
  let state: GateLoadState = { pct: 0 };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setLoad: (load01) => {
      const pct = load01 > 0 ? Math.min(MAX_PCT, Math.round(load01 * 100)) : 0;
      if (pct === state.pct) return;
      state = { pct };
      for (const listener of [...listeners]) listener();
    },
  };
}

/** The app-wide store. */
export const gateLoadStore: GateLoadStore = createGateLoadStore();

/** Feed function for the app (the logistics presenter). */
export function setGateLoad(load01: number): void {
  gateLoadStore.setLoad(load01);
}

export function useGateLoadPct(): number {
  return useSyncExternalStore(
    gateLoadStore.subscribe,
    () => gateLoadStore.getState().pct,
    () => gateLoadStore.getState().pct,
  );
}
