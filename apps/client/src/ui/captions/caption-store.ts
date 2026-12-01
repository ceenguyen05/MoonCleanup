// Caption UI state: a UI-local typed external store (the shared settings slice has no captions field), read with
// `useSyncExternalStore` selectors. `pushCaption(cueId)` is the feed the audio module calls when a captioned cue starts;
// it is a no-op while the Settings "Captions" toggle is off. The toggle persists in localStorage (best effort).

import type { AudioCueId } from "@moon-cleanup/shared";
import { createContext, useContext, useSyncExternalStore } from "react";
import { pruneCaptions, raiseCaption, type CaptionLine } from "./caption-model";

export const CAPTIONS_STORAGE_KEY = "mc.captions";

export interface CaptionState {
  readonly enabled: boolean;
  readonly lines: readonly CaptionLine[];
}

export interface CaptionStore {
  readonly getState: () => CaptionState;
  readonly subscribe: (listener: () => void) => () => void;
  /** A captioned cue started. Ignored while captions are off. */
  readonly pushCaption: (cueId: AudioCueId) => void;
  readonly setEnabled: (enabled: boolean) => void;
  /** Clears the visible lines (leaving the shift). */
  readonly clear: () => void;
}

export interface CaptionStoreOptions {
  readonly initialEnabled?: boolean;
  /** Called when the toggle changes (persistence, or the integrator mirroring it to audio). */
  readonly onEnabledChange?: (enabled: boolean) => void;
  readonly now?: () => number;
}

function readStoredEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(CAPTIONS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeStoredEnabled(enabled: boolean): void {
  try {
    globalThis.localStorage?.setItem(CAPTIONS_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Storage blocked: the toggle still works for this session.
  }
}

export function createCaptionStore(options: CaptionStoreOptions = {}): CaptionStore {
  const now = options.now ?? ((): number => performance.now());
  let state: CaptionState = { enabled: options.initialEnabled ?? false, lines: [] };
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: CaptionState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const schedule = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (state.lines.length === 0) return;
    let soonest = Infinity;
    for (const line of state.lines) soonest = Math.min(soonest, line.expiresAtMs);
    timer = setTimeout(
      () => {
        timer = null;
        const lines = pruneCaptions(state.lines, now());
        if (lines !== state.lines) publish({ ...state, lines });
        schedule();
      },
      Math.max(16, soonest - now()),
    );
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pushCaption: (cueId) => {
      if (!state.enabled) return;
      const lines = raiseCaption(state.lines, cueId, now(), seq + 1);
      if (lines === state.lines) return;
      if (lines.some((line) => line.seq === seq + 1)) seq += 1;
      publish({ ...state, lines });
      schedule();
    },
    setEnabled: (enabled) => {
      if (state.enabled === enabled) return;
      publish({ enabled, lines: enabled ? state.lines : [] });
      schedule();
      options.onEnabledChange?.(enabled);
    },
    clear: () => {
      if (state.lines.length === 0) return;
      publish({ ...state, lines: [] });
      schedule();
    },
  };
}

/** The app-wide store: the audio module feeds it through `pushCaption` and the Settings toggle drives it. */
export const captionStore: CaptionStore = createCaptionStore({
  initialEnabled: readStoredEnabled(),
  onEnabledChange: writeStoredEnabled,
});

/** Feed function for the audio module's cue-started hook. No-op while captions are off. */
export function pushCaption(cueId: AudioCueId): void {
  captionStore.pushCaption(cueId);
}

export const CaptionContext = createContext<CaptionStore>(captionStore);

export function useCaptions<T>(selector: (state: CaptionState) => T): T {
  const store = useContext(CaptionContext);
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export function useCaptionStore(): CaptionStore {
  return useContext(CaptionContext);
}
