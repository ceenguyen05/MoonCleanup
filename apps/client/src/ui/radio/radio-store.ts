// Brightside FM radio: the UI-side port and a tiny external store over it (useSyncExternalStore, snapshot cached so it is
// referentially stable between changes). The app binds a port with `setRadioPort` (app/radio-wiring.ts); the UI never
// imports the audio module. No port (audio not up yet, or a build without audio): the controls simply do not render.

export interface RadioSnapshot {
  readonly available: boolean;
  readonly on: boolean;
  /** The track is still being synthesised (a tuning blip plays). */
  readonly loading: boolean;
  readonly title: string | null;
  readonly artist: string | null;
  /** Zero-based track index, -1 when off. */
  readonly index: number;
  readonly count: number;
  /** Radio gain 0..1. */
  readonly volume: number;
}

export interface RadioPort {
  snapshot(): RadioSnapshot;
  /** Fires on any radio state change. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  toggle(): void;
  next(): void;
  prev(): void;
  setVolume(v01: number): void;
}

export const RADIO_UNAVAILABLE: RadioSnapshot = {
  available: false,
  on: false,
  loading: false,
  title: null,
  artist: null,
  index: -1,
  count: 0,
  volume: 1,
};

function same(a: RadioSnapshot, b: RadioSnapshot): boolean {
  return (
    a.available === b.available &&
    a.on === b.on &&
    a.loading === b.loading &&
    a.title === b.title &&
    a.artist === b.artist &&
    a.index === b.index &&
    a.count === b.count &&
    a.volume === b.volume
  );
}

export interface RadioStore {
  getSnapshot(): RadioSnapshot;
  subscribe(listener: () => void): () => void;
  port(): RadioPort | null;
  setPort(port: RadioPort | null): void;
}

export function createRadioStore(): RadioStore {
  let port: RadioPort | null = null;
  let snap: RadioSnapshot = RADIO_UNAVAILABLE;
  let off: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };
  return {
    getSnapshot: () => snap,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    port: () => port,
    setPort: (next) => {
      off?.();
      off = null;
      port = next;
      snap = next === null ? RADIO_UNAVAILABLE : next.snapshot();
      if (next !== null) {
        off = next.subscribe(() => {
          const fresh = next.snapshot();
          if (same(fresh, snap)) return;
          snap = fresh;
          emit();
        });
      }
      emit();
    },
  };
}

/** The one store the UI reads; `setRadioPort` is its public writer. */
export const radioStore: RadioStore = createRadioStore();

export function setRadioPort(port: RadioPort | null): void {
  radioStore.setPort(port);
}
