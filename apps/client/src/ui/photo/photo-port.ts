// Photo mode port. The camera, filters, Earthrise presets and capture live outside the UI (apps/client/src/photo); the UI
// only needs this typed, optional port. The app binds an adapter over the photo API once it exists:
//   uiModule.photoPort.bind({ getState, subscribe, setActive, ... })
// Until it is bound the handle reports `available: false`, the Settings button is not drawn and nothing else changes.
// The UI never imports three.js and never imports photo code, so a missing photo module cannot break the UI.

export const PHOTO_GRIDS = ["off", "thirds"] as const;
export type PhotoGrid = (typeof PHOTO_GRIDS)[number];

export interface PhotoUiState {
  /** Photo mode is on (free camera, sim paused or hidden HUD, per the photo module). */
  readonly active: boolean;
  /** Hide the whole HUD (the panel stays). */
  readonly hideHud: boolean;
  readonly grid: PhotoGrid;
  /** Filter ids the module offers, and the one in use. Names come from `STRINGS.photo.filterNames`, else the id. */
  readonly filters: readonly string[];
  readonly filter: string;
  /** Earthrise preset ids the module offers, and the one in use. */
  readonly presets: readonly string[];
  readonly preset: string;
  /** A capture is running or the module cannot save right now. */
  readonly busy: boolean;
  /** Last capture finished (drives the polite "Photo saved" announcement); changes on every capture. */
  readonly capturedCount: number;
}

export interface PhotoUiPort {
  readonly getState: () => PhotoUiState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly setActive: (active: boolean) => void;
  readonly setHideHud: (hide: boolean) => void;
  readonly setGrid: (grid: PhotoGrid) => void;
  readonly setFilter: (filter: string) => void;
  readonly setPreset: (preset: string) => void;
  readonly capture: () => void;
}

export const NO_PHOTO_STATE: PhotoUiState = {
  active: false,
  hideHud: false,
  grid: "off",
  filters: [],
  filter: "",
  presets: [],
  preset: "",
  busy: false,
  capturedCount: 0,
};

/** Late-bound port: `available` is false until `bind` is given a real port. State is stable between changes. */
export interface PhotoPortHandle extends PhotoUiPort {
  readonly available: () => boolean;
  readonly subscribeAvailable: (listener: () => void) => () => void;
  /** Binds (or with `null` unbinds) the photo module adapter. Returns an unbind function. */
  readonly bind: (port: PhotoUiPort | null) => () => void;
}

export function createPhotoPortHandle(): PhotoPortHandle {
  let target: PhotoUiPort | null = null;
  let offTarget: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const availListeners = new Set<() => void>();
  const emit = (set: Set<() => void>): void => {
    for (const listener of [...set]) listener();
  };
  const handle: PhotoPortHandle = {
    getState: () => target?.getState() ?? NO_PHOTO_STATE,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    available: () => target !== null,
    subscribeAvailable: (listener) => {
      availListeners.add(listener);
      return () => availListeners.delete(listener);
    },
    setActive: (active) => target?.setActive(active),
    setHideHud: (hide) => target?.setHideHud(hide),
    setGrid: (grid) => target?.setGrid(grid),
    setFilter: (filter) => target?.setFilter(filter),
    setPreset: (preset) => target?.setPreset(preset),
    capture: () => target?.capture(),
    bind: (port) => {
      offTarget?.();
      offTarget = null;
      target = port;
      if (port !== null) offTarget = port.subscribe(() => emit(listeners));
      emit(availListeners);
      emit(listeners);
      return () => {
        if (target === port) handle.bind(null);
      };
    },
  };
  return handle;
}
