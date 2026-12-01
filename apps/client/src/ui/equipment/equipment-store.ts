// Equipment Tuning UI state: a UI-local typed external store (open flag, tree readout, notice) read with
// `useSyncExternalStore` selectors. The integrator feeds the readout from `ShiftState.sharedUpgrades` through
// `setEquipmentReadout`; the UI never mutates sim state.

import { createContext, useContext, useSyncExternalStore } from "react";
import { EMPTY_EQUIPMENT_READOUT, refusalText, type EquipmentReadout, type EquipmentRefusal } from "./equipment-model";

export interface EquipmentState {
  readonly readout: EquipmentReadout;
  readonly open: boolean;
  readonly notice: { readonly seq: number; readonly text: string } | null;
}

export interface EquipmentStore {
  readonly getState: () => EquipmentState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly setEquipmentReadout: (readout: EquipmentReadout) => void;
  readonly setEquipmentOpen: (open: boolean) => void;
  readonly toggleEquipment: () => void;
  readonly notifyEquipmentRefusal: (code: EquipmentRefusal) => void;
  readonly clear: () => void;
}

export function createEquipmentStore(): EquipmentStore {
  let state: EquipmentState = { readout: EMPTY_EQUIPMENT_READOUT, open: false, notice: null };
  let seq = 0;
  const listeners = new Set<() => void>();
  const publish = (next: EquipmentState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setEquipmentReadout: (readout) => {
      if (state.readout === readout) return;
      publish({ ...state, readout });
    },
    setEquipmentOpen: (open) => {
      if (state.open === open) return;
      publish({ ...state, open, notice: open ? state.notice : null });
    },
    toggleEquipment: () => publish({ ...state, open: !state.open, notice: state.open ? null : state.notice }),
    notifyEquipmentRefusal: (code) => {
      seq += 1;
      publish({ ...state, notice: { seq, text: refusalText(code) } });
    },
    clear: () => publish({ readout: EMPTY_EQUIPMENT_READOUT, open: false, notice: null }),
  };
}

export const EquipmentContext = createContext<EquipmentStore>(createEquipmentStore());

export function useEquipment<T>(selector: (state: EquipmentState) => T): T {
  const store = useContext(EquipmentContext);
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export function useEquipmentStore(): EquipmentStore {
  return useContext(EquipmentContext);
}
