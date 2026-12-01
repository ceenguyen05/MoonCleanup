// Rail cargo per item type for the HUD row (M4-11): a UI-local typed external store (same pattern as gate-load-store.ts).
// `setRailCargo` takes the sim summary's per-kind items in flight and delivered kg (puck, stack, bale), rounds kg to whole
// kilograms and notifies listeners only when a displayed number changes.

import { useSyncExternalStore } from "react";

export const RAIL_CARGO_KINDS = ["puck", "stack", "bale"] as const;
export interface RailCargoState {
  /** Items riding the rails now, per kind. */
  readonly inFlight: readonly [number, number, number];
  /** Whole kg delivered this session, per kind. */
  readonly deliveredKg: readonly [number, number, number];
  /** Any cargo in flight or delivered (the row is hidden while false). */
  readonly active: boolean;
}

const EMPTY: RailCargoState = { inFlight: [0, 0, 0], deliveredKg: [0, 0, 0], active: false };

export interface RailCargoStore {
  readonly getState: () => RailCargoState;
  readonly subscribe: (listener: () => void) => () => void;
  /** `inFlight` / `deliveredKg` index = rail item kind code. */
  readonly set: (inFlight: ArrayLike<number>, deliveredKg: ArrayLike<number>) => void;
}

export function createRailCargoStore(): RailCargoStore {
  let state = EMPTY;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (inFlight, deliveredKg) => {
      const f0 = Math.max(0, Math.round(inFlight[0] ?? 0));
      const f1 = Math.max(0, Math.round(inFlight[1] ?? 0));
      const f2 = Math.max(0, Math.round(inFlight[2] ?? 0));
      const d0 = Math.max(0, Math.round(deliveredKg[0] ?? 0));
      const d1 = Math.max(0, Math.round(deliveredKg[1] ?? 0));
      const d2 = Math.max(0, Math.round(deliveredKg[2] ?? 0));
      const p = state;
      if (
        f0 === p.inFlight[0] &&
        f1 === p.inFlight[1] &&
        f2 === p.inFlight[2] &&
        d0 === p.deliveredKg[0] &&
        d1 === p.deliveredKg[1] &&
        d2 === p.deliveredKg[2]
      ) {
        return;
      }
      state = {
        inFlight: [f0, f1, f2],
        deliveredKg: [d0, d1, d2],
        active: f0 + f1 + f2 + d0 + d1 + d2 > 0,
      };
      for (const listener of [...listeners]) listener();
    },
  };
}

export const railCargoStore: RailCargoStore = createRailCargoStore();

/** Feed function for the app (the read-out writer). */
export function setRailCargo(inFlight: ArrayLike<number>, deliveredKg: ArrayLike<number>): void {
  railCargoStore.set(inFlight, deliveredKg);
}

export function useRailCargo(): RailCargoState {
  return useSyncExternalStore(railCargoStore.subscribe, railCargoStore.getState, railCargoStore.getState);
}
