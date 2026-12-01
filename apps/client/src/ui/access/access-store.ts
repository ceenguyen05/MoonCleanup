// Accessibility preferences that have no field in the shared settings slice (HUD scale and reduce motion do, and keep using
// it): colour-blind palette, larger text, high-contrast HUD and the key-hint line. A UI-local typed external store, same
// pattern as the caption store: `getState` / `subscribe`, read with `useSyncExternalStore`, persisted to localStorage
// (best effort, every read validated). Nothing here is game state; the sim never reads it.

import { createContext, useContext, useSyncExternalStore } from "react";

export const ACCESS_STORAGE_KEY = "mc.settings.access";

export const COLOR_BLIND_MODES = ["off", "protanopia", "deuteranopia", "tritanopia"] as const;
export type ColorBlindMode = (typeof COLOR_BLIND_MODES)[number];

/** Larger text steps (percent of the normal HUD text size; GDD section 13 asks for up to 200% on captions). */
export const TEXT_SIZES = [100, 125, 150, 200] as const;
export type TextSizePct = (typeof TEXT_SIZES)[number];

export interface AccessState {
  readonly colorBlind: ColorBlindMode;
  readonly textSizePct: TextSizePct;
  readonly highContrast: boolean;
  /** Show the current key / button for the main actions in Settings and the Photo panel. */
  readonly keyHints: boolean;
}

export const DEFAULT_ACCESS: AccessState = {
  colorBlind: "off",
  textSizePct: 100,
  highContrast: false,
  keyHints: true,
};

export interface AccessStore {
  readonly getState: () => AccessState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly set: (patch: Partial<AccessState>) => void;
}

/** Validates a parsed JSON value into a full state; unknown or out-of-range fields fall back to the default. */
export function parseAccess(raw: unknown): AccessState {
  if (typeof raw !== "object" || raw === null) return DEFAULT_ACCESS;
  const value = raw as Record<string, unknown>;
  const colorBlind = COLOR_BLIND_MODES.find((mode) => mode === value["colorBlind"]) ?? DEFAULT_ACCESS.colorBlind;
  const textSizePct = TEXT_SIZES.find((size) => size === value["textSizePct"]) ?? DEFAULT_ACCESS.textSizePct;
  return {
    colorBlind,
    textSizePct,
    highContrast: typeof value["highContrast"] === "boolean" ? value["highContrast"] : DEFAULT_ACCESS.highContrast,
    keyHints: typeof value["keyHints"] === "boolean" ? value["keyHints"] : DEFAULT_ACCESS.keyHints,
  };
}

function readStored(): AccessState {
  try {
    const text = globalThis.localStorage?.getItem(ACCESS_STORAGE_KEY);
    return text === null || text === undefined ? DEFAULT_ACCESS : parseAccess(JSON.parse(text));
  } catch {
    return DEFAULT_ACCESS;
  }
}

function writeStored(state: AccessState): void {
  try {
    globalThis.localStorage?.setItem(ACCESS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage blocked: the choice still holds for this session.
  }
}

export function createAccessStore(
  initial?: AccessState,
  persist: (state: AccessState) => void = writeStored,
): AccessStore {
  let state: AccessState = initial ?? DEFAULT_ACCESS;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (patch) => {
      const next = { ...state, ...patch };
      if (
        next.colorBlind === state.colorBlind &&
        next.textSizePct === state.textSizePct &&
        next.highContrast === state.highContrast &&
        next.keyHints === state.keyHints
      )
        return;
      state = next;
      persist(state);
      for (const listener of [...listeners]) listener();
    },
  };
}

/** The app-wide store: the Settings section drives it and `AccessEffects` mirrors it onto the UI root. */
export const accessStore: AccessStore = createAccessStore(readStored());

export const AccessContext = createContext<AccessStore>(accessStore);

export function useAccess<T>(selector: (state: AccessState) => T): T {
  const store = useContext(AccessContext);
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export function useAccessStore(): AccessStore {
  return useContext(AccessContext);
}
