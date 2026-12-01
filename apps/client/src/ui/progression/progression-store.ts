// Brightside Program UI state: a UI-local typed external store (the shared `UiState` has no progression slice), read with
// `useSyncExternalStore` selectors and written only through its setters. Holds the latest read-out, the vehicle price
// quotes for Refit costs, panel / tab flags, the pinned Brief, the Review card and the notice. Change-only setters.

import type { CustomProgressionState } from "@moon-cleanup/shared";
import { createContext, useContext, useSyncExternalStore } from "react";
import { EMPTY_PROGRESSION_READOUT, rejectText, type ProgressionReadout } from "./progression-model";

export type ProgressionTab = "flight" | "refit" | "grades" | "field" | "issues" | "report";
export const PROGRESSION_TABS: readonly ProgressionTab[] = ["flight", "refit", "grades", "field", "issues", "report"];

export type ProgressionNoticeTone = "ok" | "info" | "warn";
export interface ProgressionNotice {
  readonly seq: number;
  readonly tone: ProgressionNoticeTone;
  readonly text: string;
  readonly reward: boolean;
}

export interface ReviewCard {
  readonly seq: number;
  readonly reviewId: string;
  readonly name: string;
  readonly commendations: number;
  readonly unlocks: readonly string[];
}

/** Latest Carryall Convoy status line source (from the `convoy.*` events). */
export type ConvoyStatusKind = "idle" | "recording" | "recorded" | "running" | "stopped" | "cleared";
export interface ConvoyStatus {
  readonly kind: ConvoyStatusKind;
  readonly points: number;
  readonly lengthM: number;
}
export const IDLE_CONVOY_STATUS: ConvoyStatus = { kind: "idle", points: 0, lengthM: 0 };

export interface ProgressionState {
  readonly readout: ProgressionReadout;
  /** Vehicle kind id to list price (Lumens) for Refit costs. */
  readonly prices: Readonly<Record<string, number>>;
  readonly localSlot: number;
  readonly panelOpen: boolean;
  readonly tab: ProgressionTab;
  readonly docketOpen: boolean;
  readonly pinned: string | null;
  readonly reviewCard: ReviewCard | null;
  /** Goal target amounts of the active Docket (from `docket.issued`), by template id. */
  readonly docketAmounts: Readonly<Record<string, number>>;
  readonly notice: ProgressionNotice | null;
  readonly convoy: ConvoyStatus;
}

export interface ProgressionStore {
  readonly getState: () => ProgressionState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly setReadout: (readout: ProgressionReadout) => void;
  /** Event-sourced state (`progression.state_changed`): the room-side keys only (online hosts have no worker read-out). */
  readonly applyState: (state: CustomProgressionState) => void;
  readonly setPrices: (prices: Readonly<Record<string, number>>) => void;
  readonly setLocalSlot: (slot: number) => void;
  readonly setPanelOpen: (open: boolean) => void;
  readonly togglePanel: () => void;
  readonly setTab: (tab: ProgressionTab) => void;
  readonly setDocketOpen: (open: boolean) => void;
  readonly toggleDocket: () => void;
  readonly pinBrief: (reviewId: string | null) => void;
  readonly showReviewCard: (card: Omit<ReviewCard, "seq">) => void;
  readonly dismissReviewCard: () => void;
  readonly setDocketAmounts: (amounts: Readonly<Record<string, number>>) => void;
  readonly notify: (tone: ProgressionNoticeTone, text: string, reward?: boolean) => void;
  readonly notifyReject: (code: string) => void;
  readonly setConvoyStatus: (status: ConvoyStatus) => void;
  /** True while a Program panel or card is up (panel, Docket card or Review card). */
  readonly overlayOpen: () => boolean;
  readonly clear: () => void;
}

export function createProgressionStore(): ProgressionStore {
  const fresh = (): ProgressionState => ({
    readout: EMPTY_PROGRESSION_READOUT,
    prices: {},
    localSlot: 0,
    panelOpen: false,
    tab: "flight",
    docketOpen: false,
    pinned: null,
    reviewCard: null,
    docketAmounts: {},
    notice: null,
    convoy: IDLE_CONVOY_STATUS,
  });
  let state = fresh();
  let seq = 0;
  const listeners = new Set<() => void>();
  const set = (next: Partial<ProgressionState>): void => {
    for (const key of Object.keys(next) as (keyof ProgressionState)[]) {
      if (state[key] !== next[key]) {
        state = { ...state, ...next };
        for (const l of [...listeners]) l();
        return;
      }
    }
  };
  const sameRecord = (a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): boolean => {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setReadout: (readout) => set({ readout }),
    applyState: (s) => {
      if (!state.readout.detailed) set({ readout: { ...state.readout, enabled: true, state: s } });
    },
    setPrices: (prices) => {
      if (!sameRecord(state.prices, prices)) set({ prices });
    },
    setLocalSlot: (slot) => set({ localSlot: slot }),
    setPanelOpen: (open) => set({ panelOpen: open }),
    togglePanel: () => set({ panelOpen: !state.panelOpen }),
    setTab: (tab) => set({ tab }),
    setDocketOpen: (open) => set({ docketOpen: open }),
    toggleDocket: () => set({ docketOpen: !state.docketOpen }),
    pinBrief: (reviewId) => set({ pinned: reviewId }),
    showReviewCard: (card) => set({ reviewCard: { ...card, seq: ++seq } }),
    dismissReviewCard: () => set({ reviewCard: null }),
    setDocketAmounts: (amounts) => set({ docketAmounts: amounts }),
    notify: (tone, text, reward = false) => set({ notice: { seq: ++seq, tone, text, reward } }),
    notifyReject: (code) => set({ notice: { seq: ++seq, tone: "warn", text: rejectText(code), reward: false } }),
    setConvoyStatus: (status) => set({ convoy: status }),
    overlayOpen: () => state.panelOpen || state.docketOpen || state.reviewCard !== null,
    clear: () => {
      state = fresh();
      for (const l of [...listeners]) l();
    },
  };
}

export const ProgressionContext = createContext<ProgressionStore>(createProgressionStore());

export function useProgressionStore(): ProgressionStore {
  return useContext(ProgressionContext);
}

export function useProgression<T>(selector: (state: ProgressionState) => T): T {
  const store = useProgressionStore();
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}
