// Survey panel state: a UI-local typed external store (the shared `UiState` has no survey slice), read with
// `useSyncExternalStore` selectors and written only through its setters. Holds the readout the integrator feeds (compared
// field by field so a 15 Hz feed only publishes real changes), whether the panel is open, the filters and the latest notice.

import { createContext, useContext, useSyncExternalStore } from "react";
import {
  DEFAULT_STATE_MASK,
  EMPTY_SURVEY_READOUT,
  toggleState,
  type RouteFormat,
  type SurveyBeacon,
  type SurveyPlot,
  type SurveyReadout,
  type SurveySort,
} from "./survey-model";
import { EMPTY_GLOBE_READOUT, globeReadoutsEqual, type GlobeReadout } from "./globe-model";

/** Which half of the Survey panel shows: the Survey Globe or the Punch List. */
export type SurveyView = "globe" | "list";

export interface SurveyNotice {
  /** Increments on every notice (keys the toast; the same text twice still re-shows). */
  readonly seq: number;
  readonly tone: "ok" | "info" | "warn";
  readonly text: string;
  readonly reward: boolean;
}

export interface SurveyState {
  readonly readout: SurveyReadout;
  readonly open: boolean;
  readonly stateMask: number;
  readonly query: string;
  readonly sort: SurveySort;
  readonly format: RouteFormat;
  readonly notice: SurveyNotice | null;
  readonly view: SurveyView;
  /** Survey Globe feed (fed only while the Globe view is open). */
  readonly globe: GlobeReadout;
  /** `GlobeSite.key` of the selected site (inspector), or null. */
  readonly selectedSite: string | null;
}

export interface SurveyStore {
  readonly getState: () => SurveyState;
  readonly subscribe: (listener: () => void) => () => void;
  /** Replaces the readout (no-op while nothing visible changed). */
  readonly setSurveyReadout: (readout: SurveyReadout) => void;
  readonly setOpen: (open: boolean) => void;
  readonly toggle: () => void;
  readonly toggleStateFilter: (state: number) => void;
  readonly setStateMask: (mask: number) => void;
  readonly setQuery: (query: string) => void;
  readonly setSort: (sort: SurveySort) => void;
  readonly setFormat: (format: RouteFormat) => void;
  readonly notify: (text: string, tone?: "ok" | "info" | "warn") => void;
  readonly setView: (view: SurveyView) => void;
  /** Replaces the Globe feed (no-op for the same change-keyed version). */
  readonly setGlobeReadout: (readout: GlobeReadout) => void;
  readonly selectSite: (key: string | null) => void;
  /** True while the Globe view is on screen (the app polls the Globe feed only then). */
  readonly globeVisible: () => boolean;
  /** Leaving the shift: empty readout, panel closed, filters back to defaults. */
  readonly clear: () => void;
  /** True while the panel should take the gamepad (the UI module's `navigate` hook). */
  readonly overlayOpen: () => boolean;
}

const samePlot = (a: SurveyPlot, b: SurveyPlot): boolean =>
  a.id === b.id &&
  a.label === b.label &&
  a.state === b.state &&
  Math.round(a.remainingPct) === Math.round(b.remainingPct) &&
  (a.distanceM === null
    ? b.distanceM === null
    : b.distanceM !== null && Math.round(a.distanceM / 10) === Math.round(b.distanceM / 10)) &&
  (a.bearingDeg === null
    ? b.bearingDeg === null
    : b.bearingDeg !== null && Math.round(a.bearingDeg) === Math.round(b.bearingDeg)) &&
  (a.creditedName ?? null) === (b.creditedName ?? null);

const sameBeacon = (a: SurveyBeacon, b: SurveyBeacon): boolean =>
  a.index === b.index &&
  a.plotLabel === b.plotLabel &&
  a.bearingDeg === b.bearingDeg &&
  a.distanceM === b.distanceM &&
  (a.dir === null
    ? b.dir === null
    : b.dir !== null && a.dir[0] === b.dir[0] && a.dir[1] === b.dir[1] && a.dir[2] === b.dir[2]);

export function readoutsEqual(a: SurveyReadout, b: SurveyReadout): boolean {
  if (a === b) return true;
  if (a.totalPlots !== b.totalPlots || a.plots.length !== b.plots.length || a.beacons.length !== b.beacons.length)
    return false;
  for (let i = 0; i < a.plots.length; i++) {
    const x = a.plots[i];
    const y = b.plots[i];
    if (x === undefined || y === undefined || !samePlot(x, y)) return false;
  }
  for (let i = 0; i < a.beacons.length; i++) {
    const x = a.beacons[i];
    const y = b.beacons[i];
    if (x === undefined || y === undefined || !sameBeacon(x, y)) return false;
  }
  return true;
}

export function createSurveyStore(): SurveyStore {
  const fresh = (): SurveyState => ({
    readout: EMPTY_SURVEY_READOUT,
    open: false,
    stateMask: DEFAULT_STATE_MASK,
    query: "",
    sort: "distance",
    format: "text",
    notice: null,
    view: "globe",
    globe: EMPTY_GLOBE_READOUT,
    selectedSite: null,
  });
  let state = fresh();
  let seq = 0;
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const l of [...listeners]) l();
  };
  const set = (next: Partial<SurveyState>): void => {
    for (const key of Object.keys(next) as (keyof SurveyState)[]) {
      if (state[key] !== next[key]) {
        state = { ...state, ...next };
        emit();
        return;
      }
    }
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setSurveyReadout: (readout) => {
      if (!readoutsEqual(state.readout, readout)) set({ readout });
    },
    setOpen: (open) => set({ open }),
    toggle: () => set({ open: !state.open }),
    toggleStateFilter: (s) => set({ stateMask: toggleState(state.stateMask, s) }),
    setStateMask: (mask) => set({ stateMask: mask & 0b1111 }),
    setQuery: (query) => set({ query }),
    setSort: (sort) => set({ sort }),
    setFormat: (format) => set({ format }),
    notify: (text, tone = "info") => set({ notice: { seq: ++seq, tone, reward: false, text } }),
    setView: (view) => set({ view }),
    setGlobeReadout: (globe) => {
      if (!globeReadoutsEqual(state.globe, globe)) set({ globe });
    },
    selectSite: (selectedSite) => set({ selectedSite }),
    globeVisible: () => state.open && state.view === "globe",
    clear: () => {
      state = fresh();
      emit();
    },
    overlayOpen: () => state.open,
  };
}

/** The app-wide store (the integrator and the layer share it; tests make their own with `createSurveyStore`). */
export const surveyStore: SurveyStore = createSurveyStore();

export const SurveyContext = createContext<SurveyStore>(surveyStore);

export function useSurveyStore(): SurveyStore {
  return useContext(SurveyContext);
}

export function useSurvey<T>(selector: (state: SurveyState) => T): T {
  const store = useSurveyStore();
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}
