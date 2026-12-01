// UI-local store of Field Log state: the progress snapshot (written by the app tracker only), whether the panel's launcher
// toast has something to say, and the latest notice. Read with `useSyncExternalStore` selectors; no sim access.

import { createContext, useContext, useSyncExternalStore } from "react";
import { EMPTY_PROGRESS, type CodexProgress } from "./codex-model";

export interface CodexNotice {
  readonly seq: number;
  readonly tone: "ok" | "info" | "warn";
  readonly text: string;
  readonly reward: boolean;
}

export interface CodexState {
  readonly progress: CodexProgress;
  readonly notice: CodexNotice | null;
}

export interface CodexStore {
  readonly getState: () => CodexState;
  readonly subscribe: (listener: () => void) => () => void;
  /** Replaces the snapshot (identity change publishes). */
  readonly setProgress: (progress: CodexProgress) => void;
  readonly notify: (text: string, tone?: "ok" | "info", reward?: boolean) => void;
}

export function createCodexStore(): CodexStore {
  let state: CodexState = { progress: EMPTY_PROGRESS, notice: null };
  let seq = 0;
  const listeners = new Set<() => void>();
  const publish = (next: CodexState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setProgress: (progress) => {
      if (progress !== state.progress) publish({ ...state, progress });
    },
    notify: (text, tone = "ok", reward = false) => {
      seq += 1;
      publish({ ...state, notice: { seq, tone, text, reward } });
    },
  };
}

export const codexStore: CodexStore = createCodexStore();
export const CodexContext = createContext<CodexStore>(codexStore);

export function useCodexStore(): CodexStore {
  return useContext(CodexContext);
}

export function useCodex<T>(selector: (state: CodexState) => T): T {
  const store = useCodexStore();
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}
