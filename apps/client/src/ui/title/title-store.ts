// Title screen state (client-only, never game state): whether the title is up, which of its views shows, whether a
// Solo save exists on this device, a pending invite code, and the busy flag of quitting back to the title. Same pattern as the other UI-local stores: typed state, `subscribe` / `getState`, read
// with `useSyncExternalStore` selectors, written only through its methods.

import { createContext, useContext, useSyncExternalStore } from "react";

export type TitleView = "main" | "play" | "online" | "credits" | "newGame";

export interface TitleState {
  /** The title screen is showing (game input is suspended while it is). */
  readonly open: boolean;
  readonly view: TitleView;
  /** A Solo Contract already exists on this device: Play offers "Continue shift" and "New game". */
  readonly hasSave: boolean;
  /** Canonical invite code from the page URL; the title then opens on the online join form. */
  readonly invite: string | null;
  /** Quit to title is saving the shift (the in-game Settings button shows a busy label). */
  readonly leaving: boolean;
}

export interface TitleStore {
  readonly getState: () => TitleState;
  readonly subscribe: (listener: () => void) => () => void;
  /** Shows the title on `view` (default: the main menu). */
  readonly show: (view?: TitleView) => void;
  /** Hides the title (the player is in the game). */
  readonly hide: () => void;
  readonly setView: (view: TitleView) => void;
  /** One step back: a sub view returns to its parent; the main menu stays. */
  readonly back: () => void;
  readonly setHasSave: (hasSave: boolean) => void;
  readonly setInvite: (invite: string | null) => void;
  readonly setLeaving: (leaving: boolean) => void;
}

/** Parent of each view for `back`. */
const PARENT: Readonly<Record<TitleView, TitleView>> = {
  main: "main",
  play: "main",
  credits: "main",
  online: "play",
  newGame: "play",
};

export function createTitleStore(initial?: Partial<TitleState>): TitleStore {
  let state: TitleState = { open: false, view: "main", hasSave: false, invite: null, leaving: false, ...initial };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<TitleState>): void => {
    let changed = false;
    for (const key of Object.keys(patch) as (keyof TitleState)[])
      if (!Object.is(state[key], patch[key])) {
        changed = true;
        break;
      }
    if (!changed) return;
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    show: (view = "main") => set({ open: true, view, leaving: false }),
    hide: () => set({ open: false, view: "main" }),
    setView: (view) => set({ view }),
    back: () => set({ view: PARENT[state.view] }),
    setHasSave: (hasSave) => set({ hasSave }),
    setInvite: (invite) => set({ invite }),
    setLeaving: (leaving) => set({ leaving }),
  };
}

/** What the title screen asks of the app. The app owns the Solo host, the save identity and the online room. */
export interface TitlePort {
  /** Starts (or continues) the Solo shift on this device and hides the title. */
  playSolo(): void;
  /** Forgets this device's Solo Contract and starts a fresh one (the app may reload the page to do it). */
  newGame(): void;
  /** Saves and stops the Solo shift (or leaves the online room), then shows the title. Never rejects. */
  quitToTitle(): Promise<void>;
  /** Build version shown in the corner. */
  readonly version: string;
}

export interface TitleHandle {
  readonly store: TitleStore;
  readonly port: TitlePort;
}

export const TitleContext = createContext<TitleHandle | null>(null);

/** The title handle, or `null` when the app runs without a title screen (harness lanes, look-dev scenes). */
export function useTitleHandle(): TitleHandle | null {
  return useContext(TitleContext);
}

const CLOSED: TitleState = { open: false, view: "main", hasSave: false, invite: null, leaving: false };
const NO_STORE = { subscribe: () => () => undefined, getState: () => CLOSED };

/** Selector over the title store; reads a closed title when there is none. */
export function useTitle<T>(selector: (state: TitleState) => T): T {
  const handle = useContext(TitleContext);
  const store = handle?.store ?? NO_STORE;
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}
