// Build UI state: a UI-local typed external store (the shared `UiState` has no build slice), read with
// `useSyncExternalStore` selectors and written only through its setters. Holds the readout the integrator feeds and whether
// the palette has the pad / keyboard ("browsing"). Readouts compare field by field, so a 15 Hz feed renders only on change.

import { createContext, useContext, useSyncExternalStore } from "react";
import { EMPTY_BUILD_READOUT, type BuildReadout } from "./building-model";

export interface BuildState {
  readonly readout: BuildReadout;
  /** The palette owns keyboard arrows and the gamepad D-pad (the player is picking a piece, not aiming). */
  readonly browsing: boolean;
}

export interface BuildStore {
  readonly getState: () => BuildState;
  readonly subscribe: (listener: () => void) => () => void;
  /** Replaces the readout (call at most ~15 Hz or on change; a no-op while nothing visible changed). */
  readonly setBuildReadout: (readout: BuildReadout) => void;
  readonly setBuildBrowsing: (browsing: boolean) => void;
  readonly toggleBuildBrowsing: () => void;
  /** Leaving build mode / the shift: empty readout, not browsing. */
  readonly clear: () => void;
}

export function buildReadoutsEqual(a: BuildReadout, b: BuildReadout): boolean {
  if (a === b) return true;
  const ka = a.keys;
  const kb = b.keys;
  const keysSame =
    ka === kb ||
    (ka !== undefined &&
      kb !== undefined &&
      ka.place === kb.place &&
      ka.rotate === kb.rotate &&
      ka.snap === kb.snap &&
      ka.browse === kb.browse &&
      ka.holster === kb.holster &&
      ka.move === kb.move &&
      ka.recolour === kb.recolour &&
      ka.revert === kb.revert);
  return (
    keysSame &&
    a.active === b.active &&
    a.categories === b.categories &&
    a.category === b.category &&
    a.shape === b.shape &&
    a.pieceId === b.pieceId &&
    a.finishId === b.finishId &&
    Math.round(a.yawDeg) === Math.round(b.yawDeg) &&
    a.snap === b.snap &&
    a.placement.state === b.placement.state &&
    a.placement.reason === b.placement.reason &&
    a.placement.costLm === b.placement.costLm
  );
}

export function createBuildStore(): BuildStore {
  let state: BuildState = { readout: EMPTY_BUILD_READOUT, browsing: false };
  const listeners = new Set<() => void>();
  const publish = (next: BuildState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setBuildReadout: (readout) => {
      if (buildReadoutsEqual(state.readout, readout)) return;
      // Leaving build mode always gives the keyboard and pad back to the game.
      publish({ readout, browsing: readout.active ? state.browsing : false });
    },
    setBuildBrowsing: (browsing) => {
      const next = browsing && state.readout.active;
      if (state.browsing === next) return;
      publish({ ...state, browsing: next });
    },
    toggleBuildBrowsing: () => {
      const next = !state.browsing && state.readout.active;
      if (state.browsing === next) return;
      publish({ ...state, browsing: next });
    },
    clear: () => publish({ readout: EMPTY_BUILD_READOUT, browsing: false }),
  };
}

export const BuildContext = createContext<BuildStore>(createBuildStore());

export function useBuild<T>(selector: (state: BuildState) => T): T {
  const store = useContext(BuildContext);
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export function useBuildStore(): BuildStore {
  return useContext(BuildContext);
}
