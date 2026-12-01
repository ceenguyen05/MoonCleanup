// Public music/radio API for the UI (a radio control builds on this). The audio module registers itself here at init;
// UI code calls `getMusicApi()` (null until the module is up) and never reaches into the audio internals. Everything
// here is a command or a read: audio never mutates sim state.

import type { MusicMood, RadioTrackId, RadioTrackInfo } from "@moon-cleanup/shared";

export interface RadioNowPlaying {
  readonly track: RadioTrackInfo;
  /** Index into `tracks`. */
  readonly index: number;
  /** True while the track is still being synthesised (a tuning blip plays meanwhile). */
  readonly loading: boolean;
  readonly durationS: number;
  /** Seconds into the track (0 while loading). */
  readonly elapsedS: number;
}

export interface RadioApi {
  /** Brightside FM track list, in order. */
  readonly tracks: readonly RadioTrackInfo[];
  readonly isOn: boolean;
  /** Tunes in (starts the current or first track) or off; the adaptive music steps aside while it is on. */
  setOn(on: boolean): void;
  toggle(): void;
  select(id: RadioTrackId): void;
  next(): void;
  prev(): void;
  /** Null while the radio is off. */
  nowPlaying(): RadioNowPlaying | null;
  /** Radio gain 0..1 (on top of the Music slider). */
  setVolume(v01: number): void;
  /** Fires on every state change (on/off, track change, loading finished). Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

export interface MusicApi {
  readonly radio: RadioApi;
  /** The adaptive mood now playing: calm, work, convoy, review or night. */
  mood(): MusicMood;
  /** Fires when the mood changes. Returns an unsubscribe function. */
  onMood(listener: (mood: MusicMood) => void): () => void;
}

let active: MusicApi | null = null;

/** The live music API, or null before the audio module initialises (or after it is disposed). */
export function getMusicApi(): MusicApi | null {
  return active;
}

/** Called by the audio module only. */
export function setActiveMusicApi(api: MusicApi | null): void {
  active = api;
}
