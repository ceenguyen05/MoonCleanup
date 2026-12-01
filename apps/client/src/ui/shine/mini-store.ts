// Tiny typed external store shared by the W9 UI stores (Shine extras, Spot Check, Requisition pings). Same contract as
// `gate-load-store.ts`: immutable snapshots, listeners notified only when the snapshot identity changes, read through
// `useSyncExternalStore`. Setters decide equality, so a feed at 10-15 Hz re-renders React only when something visible moved.

import { useSyncExternalStore } from "react";

export interface MiniStore<T> {
  readonly getState: () => T;
  readonly subscribe: (listener: () => void) => () => void;
  /** Replaces the snapshot; a no-op when `next === current`. */
  readonly replace: (next: T) => void;
}

export function createMiniStore<T>(initial: T): MiniStore<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    replace: (next) => {
      if (next === state) return;
      state = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** Subscribes to a slice; `selector` must return a primitive or a stable (snapshot-owned) reference. */
export function useMiniStore<T, S>(store: MiniStore<T>, selector: (state: T) => S): S {
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}
