// @contract audio/music-moods v1
// @consumers apps/client audio (music director, radio), the ui radio control
//
// Adaptive music moods and the Brightside FM station list. Ids and titles only; the tracks are synthesised by the
// client audio module (all original, no third-party audio).

export const MUSIC_MOODS = ["calm", "work", "convoy", "review", "night"] as const;
export type MusicMood = (typeof MUSIC_MOODS)[number];

export const RADIO_TRACK_IDS = [
  "low_g_lounge",
  "regolith_shuffle",
  "earthrise_slow_dance",
  "shift_change_funk",
] as const;
export type RadioTrackId = (typeof RADIO_TRACK_IDS)[number];

export interface RadioTrackInfo {
  readonly id: RadioTrackId;
  readonly title: string;
  readonly artist: string;
  readonly bpm: number;
}

/** Brightside FM, in listing order. Fictional artists, original synthesised tracks. */
export const RADIO_TRACKS: readonly RadioTrackInfo[] = [
  { id: "low_g_lounge", title: "Low-G Lounge", artist: "The Regolith Trio", bpm: 84 },
  { id: "regolith_shuffle", title: "Regolith Shuffle", artist: "Dusty Boots Collective", bpm: 108 },
  { id: "earthrise_slow_dance", title: "Earthrise Slow Dance", artist: "Mare Tranquil", bpm: 62 },
  { id: "shift_change_funk", title: "Shift Change", artist: "Overtime Orchestra", bpm: 100 },
];
