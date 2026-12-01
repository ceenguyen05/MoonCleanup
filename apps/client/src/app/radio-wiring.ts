// Brightside FM wiring: binds the audio module's music API (audio/music-api.ts) to the UI's radio port (ui/radio). The audio
// module may come up after boot wires the UI, so the bind retries on a short timer until `getMusicApi()` answers, then
// stops. The radio gain is remembered in localStorage. Display and commands only; nothing here touches the sim.

import { getMusicApi, type RadioApi } from "../audio";
import { pushCaption, setRadioPort, type RadioPort, type RadioSnapshot } from "../ui";

export const RADIO_VOLUME_KEY = "mc.radioVolume";
const RETRY_MS = 500;
const MAX_TRIES = 240;

export interface RadioWiringOptions {
  readonly win: Pick<Window, "setInterval" | "clearInterval">;
  readonly storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } | null;
  /** Test seam; defaults to the live audio module's API. */
  readonly getRadio?: () => RadioApi | null;
}

/** The audio module's own default radio gain (audio/module.ts), shown until the player moves the slider. */
const DEFAULT_VOLUME = 0.9;

function readVolume(storage: RadioWiringOptions["storage"]): number | null {
  try {
    const raw = storage?.getItem(RADIO_VOLUME_KEY) ?? null;
    const value = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;
  } catch {
    return null;
  }
}

export function createRadioPort(radio: RadioApi, storage: RadioWiringOptions["storage"] = null): RadioPort {
  const saved = readVolume(storage);
  let volume = saved ?? DEFAULT_VOLUME;
  if (saved !== null) radio.setVolume(saved);
  const local = new Set<() => void>();
  return {
    snapshot: (): RadioSnapshot => {
      const playing = radio.isOn ? radio.nowPlaying() : null;
      return {
        available: true,
        on: radio.isOn,
        loading: playing?.loading ?? false,
        title: playing?.track.title ?? null,
        artist: playing?.track.artist ?? null,
        index: playing?.index ?? -1,
        count: radio.tracks.length,
        volume,
      };
    },
    subscribe: (listener) => {
      local.add(listener);
      const off = radio.subscribe(listener);
      return () => {
        local.delete(listener);
        off();
      };
    },
    toggle: () => radio.toggle(),
    next: () => radio.next(),
    prev: () => radio.prev(),
    setVolume: (v01) => {
      volume = Math.min(1, Math.max(0, v01));
      radio.setVolume(volume);
      try {
        storage?.setItem(RADIO_VOLUME_KEY, String(volume));
      } catch {
        // Storage full or blocked: the setting just does not persist.
      }
      for (const listener of [...local]) listener();
    },
  };
}

/** Binds the radio port as soon as the audio module is up. Returns a disposer. */
export function installRadioWiring(options: RadioWiringOptions): () => void {
  const { win, storage = null, getRadio = () => getMusicApi()?.radio ?? null } = options;
  let timer: number | null = null;
  let offCaption: (() => void) | null = null;
  const tryBind = (): boolean => {
    const radio = getRadio();
    if (radio === null) return false;
    setRadioPort(createRadioPort(radio, storage));
    // Track-change caption (a no-op while captions are off): fires when the playing track index changes while the radio is on.
    let lastIndex = radio.isOn ? (radio.nowPlaying()?.index ?? -1) : -1;
    offCaption?.();
    offCaption = radio.subscribe(() => {
      const index = radio.isOn ? (radio.nowPlaying()?.index ?? -1) : -1;
      if (index !== lastIndex) {
        const changed = lastIndex >= 0 && index >= 0;
        lastIndex = index;
        if (changed) pushCaption("music.radio_tune");
      }
    });
    return true;
  };
  if (!tryBind()) {
    let tries = 0;
    timer = win.setInterval(() => {
      tries += 1;
      if (tryBind() || tries >= MAX_TRIES) {
        if (timer !== null) win.clearInterval(timer);
        timer = null;
      }
    }, RETRY_MS);
  }
  return () => {
    if (timer !== null) win.clearInterval(timer);
    timer = null;
    offCaption?.();
    offCaption = null;
    setRadioPort(null);
  };
}
