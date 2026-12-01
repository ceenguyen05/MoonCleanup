// Motor Pool UI state: a UI-local typed external store (the shared `UiState.motorPool` slice carries only price quotes
// for the HUD), read with `useSyncExternalStore` selectors and written only through its setters. Holds the read-out rows
// the integrator feeds (the array reference changes only when content did, so a reference compare is the change test),
// whether the panel is open and the latest local refusal notice.

import { createContext, useContext, useSyncExternalStore } from "react";
import {
  EMPTY_MOTOR_POOL_READOUT,
  refusalNotice,
  type MotorPoolReadout,
  type MotorPoolRefusal,
} from "./motorpool-model";

export interface MotorPoolNotice {
  /** Increments on every notice (the same text twice still re-shows). */
  readonly seq: number;
  readonly text: string;
}

export interface MotorPoolState {
  readonly readout: MotorPoolReadout;
  readonly open: boolean;
  /**
   * Opened where vehicles can be called out and sent home (the Vehicle Yard kiosk, or the K shortcut). False at the HQ
   * Vehicles counter: buying and upgrades only, the yard is about 50 m away.
   */
  readonly atYard: boolean;
  readonly notice: MotorPoolNotice | null;
}

export interface MotorPoolStore {
  readonly getState: () => MotorPoolState;
  readonly subscribe: (listener: () => void) => () => void;
  /** Replaces the rows (no-op while the rows array is the same reference). */
  readonly setMotorPoolReadout: (readout: MotorPoolReadout) => void;
  /** `atYard` (default true): see `MotorPoolState.atYard`. */
  readonly setMotorPoolOpen: (open: boolean, atYard?: boolean) => void;
  readonly toggleMotorPool: () => void;
  /** The UI refused an action locally (not enough Lumens, locked, maxed). */
  readonly notifyMotorPoolRefusal: (code: MotorPoolRefusal) => void;
  /** Leaving the shift: empty rows, panel closed. */
  readonly clear: () => void;
}

export function createMotorPoolStore(): MotorPoolStore {
  let state: MotorPoolState = { readout: EMPTY_MOTOR_POOL_READOUT, open: false, atYard: true, notice: null };
  let seq = 0;
  const listeners = new Set<() => void>();
  const publish = (next: MotorPoolState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setMotorPoolReadout: (readout) => {
      if (state.readout === readout || state.readout.rows === readout.rows) return;
      publish({ ...state, readout });
    },
    setMotorPoolOpen: (open, atYard = true) => {
      if (state.open === open && (!open || state.atYard === atYard)) return;
      publish({ ...state, open, atYard: open ? atYard : state.atYard, notice: open ? state.notice : null });
    },
    toggleMotorPool: () =>
      publish({ ...state, open: !state.open, atYard: true, notice: state.open ? null : state.notice }),
    notifyMotorPoolRefusal: (code) => {
      seq += 1;
      publish({ ...state, notice: { seq, text: refusalNotice(code) } });
    },
    clear: () => {
      state = { readout: EMPTY_MOTOR_POOL_READOUT, open: false, atYard: true, notice: null };
      for (const listener of [...listeners]) listener();
    },
  };
}

export const MotorPoolContext = createContext<MotorPoolStore>(createMotorPoolStore());

export function useMotorPool<T>(selector: (state: MotorPoolState) => T): T {
  const store = useContext(MotorPoolContext);
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export function useMotorPoolStore(): MotorPoolStore {
  return useContext(MotorPoolContext);
}
