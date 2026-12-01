// Brightside FM track synthesis. Every track is original: a chord/bass/drum/lead grammar written for this game, rendered
// from sine partials and noise with the same DSP primitives as the cue recipes. Rendering is beat-granular and stateless
// per beat (a per-beat seeded PRNG), so the radio player can spread a track over many ticks without a frame hitch.

import type { RadioTrackId } from "@moon-cleanup/shared";
import { MUSIC_RATE, addNoise, addTone, allocPcm, fadeEdges, mtof, mulberry32, normalize } from "./dsp";

export const RADIO_BARS = 8;
export const RADIO_BEATS = RADIO_BARS * 4;

/** [beat offset within bar, interval above chord root in semitones, duration in beats] */
type BassStep = readonly [number, number, number];
/** [beat offset within bar, duration in beats] */
type Stab = readonly [number, number];

interface TrackSpec {
  readonly bpm: number;
  readonly seed: number;
  /** Four chord voicings (MIDI), one per bar, repeated. */
  readonly chords: readonly (readonly number[])[];
  /** Bass root per chord (MIDI). */
  readonly roots: readonly number[];
  readonly bass: readonly BassStep[];
  readonly stabs: readonly Stab[];
  readonly padGain: number;
  readonly kick: readonly number[];
  readonly snare: readonly number[];
  /** Hat grid in beats (0.5 = eighths) and the late-note swing as a fraction of the grid (0 = straight). */
  readonly hatGrid: number;
  readonly swing: number;
  readonly hatGain: number;
  /** Lead: chance per grid step, grid in beats, octave offset and bright harmonics. */
  readonly lead: {
    readonly chance: number;
    readonly grid: number;
    readonly octave: number;
    readonly harmonics: readonly number[];
    readonly decay: number;
  };
}

const SPECS: Readonly<Record<RadioTrackId, TrackSpec>> = {
  // Brushed lounge jazz: Dm9 G13 Cmaj9 A7b9.
  low_g_lounge: {
    bpm: 84,
    seed: 0x1a2b,
    chords: [
      [53, 57, 60, 64],
      [53, 59, 64, 69],
      [52, 55, 59, 62],
      [55, 61, 64, 70],
    ],
    roots: [38, 43, 36, 45],
    bass: [
      [0, 0, 0.9],
      [1, 7, 0.9],
      [2, 12, 0.9],
      [3, 7, 0.9],
    ],
    stabs: [
      [0, 1.8],
      [1.5, 0.5],
    ],
    padGain: 0.0,
    kick: [],
    snare: [],
    hatGrid: 0.5,
    swing: 0.28,
    hatGain: 0.05,
    lead: { chance: 0.42, grid: 0.5, octave: 12, harmonics: [1, 0.3, 0.08], decay: 0.22 },
  },
  // Bouncy marimba shuffle in C: C Am F G.
  regolith_shuffle: {
    bpm: 108,
    seed: 0x3c4d,
    chords: [
      [60, 64, 67, 72],
      [57, 60, 64, 69],
      [53, 57, 60, 65],
      [55, 59, 62, 67],
    ],
    roots: [36, 33, 29, 31],
    bass: [
      [0, 0, 0.45],
      [1.5, 7, 0.4],
      [2, 0, 0.45],
      [3.5, 12, 0.4],
    ],
    stabs: [
      [0.5, 0.25],
      [1.5, 0.25],
      [2.5, 0.25],
      [3.5, 0.25],
    ],
    padGain: 0.0,
    kick: [0, 2],
    snare: [1, 3],
    hatGrid: 0.5,
    swing: 0.16,
    hatGain: 0.06,
    lead: { chance: 0.55, grid: 0.5, octave: 12, harmonics: [1, 0.45, 0.2], decay: 0.12 },
  },
  // Slow ambient: Fmaj9 Dm11 Bbmaj7 C6/9, big pad, sparse bells.
  earthrise_slow_dance: {
    bpm: 62,
    seed: 0x5e6f,
    chords: [
      [53, 60, 64, 69],
      [50, 57, 60, 65],
      [46, 57, 62, 65],
      [48, 55, 62, 64],
    ],
    roots: [29, 26, 22, 24],
    bass: [[0, 0, 3.6]],
    stabs: [],
    padGain: 0.55,
    kick: [],
    snare: [],
    hatGrid: 1,
    swing: 0,
    hatGain: 0.0,
    lead: { chance: 0.28, grid: 1, octave: 24, harmonics: [1, 0.2, 0.05], decay: 0.7 },
  },
  // Overtime funk: dry Em9 A13 Dm9 G13 staccato groove.
  shift_change_funk: {
    bpm: 100,
    seed: 0x7081,
    chords: [
      [52, 59, 62, 67],
      [55, 59, 64, 67],
      [53, 57, 60, 64],
      [53, 59, 64, 69],
    ],
    roots: [40, 33, 38, 31],
    bass: [
      [0, 0, 0.3],
      [0.75, 0, 0.2],
      [1.5, 12, 0.25],
      [2, 0, 0.3],
      [2.75, 7, 0.2],
      [3.5, 5, 0.25],
    ],
    stabs: [
      [0.5, 0.2],
      [1, 0.2],
      [2.5, 0.2],
      [3.25, 0.2],
    ],
    padGain: 0.0,
    kick: [0, 1.75, 2.5],
    snare: [1, 3],
    hatGrid: 0.25,
    swing: 0,
    hatGain: 0.04,
    lead: { chance: 0.3, grid: 0.5, octave: 12, harmonics: [1, 0.6, 0.3, 0.1], decay: 0.1 },
  },
};

export function trackSeconds(id: RadioTrackId): number {
  return (RADIO_BEATS * 60) / SPECS[id].bpm;
}

export function allocTrack(id: RadioTrackId): Float32Array {
  return allocPcm(trackSeconds(id), MUSIC_RATE);
}

/** Pentatonic-ish pick from a chord's own tones plus the ninth; keeps every lead note consonant. */
function leadNote(chord: readonly number[], pick: number, octave: number): number {
  const tones = [chord[0] ?? 60, chord[1] ?? 64, chord[2] ?? 67, chord[3] ?? 72, (chord[0] ?? 60) + 14];
  return (tones[Math.floor(pick * tones.length)] ?? 60) + octave;
}

/** Renders the notes whose start falls in beat `beat` (0..RADIO_BEATS-1) into `out`. */
export function renderTrackBeat(id: RadioTrackId, out: Float32Array, beat: number): void {
  const s = SPECS[id];
  const sr = MUSIC_RATE;
  const beatS = 60 / s.bpm;
  const bar = Math.floor(beat / 4);
  const bib = beat % 4;
  const ci = bar % s.chords.length;
  const chord = s.chords[ci] ?? s.chords[0] ?? [];
  const root = s.roots[ci] ?? 36;
  const rng = mulberry32(s.seed + beat * 7919);
  const at = (o: number): number => (bar * 4 + o) * beatS;
  const here = (o: number): boolean => Math.floor(o) === bib;

  // Pad swell, once per bar on beat 0 (ambient track only).
  if (bib === 0 && s.padGain > 0) {
    const d = beatS * 4.4;
    for (const n of chord)
      addTone(out, sr, at(0), d, mtof(n), {
        gain: 0.16 * s.padGain,
        attack: d * 0.35,
        release: d * 0.35,
        harmonics: [1, 0.3, 0.1],
        vibrato: 0.002,
        vibratoHz: 0.3 + rng() * 0.2,
      });
  }
  // Bass.
  for (const [o, iv, dur] of s.bass)
    if (here(o))
      addTone(out, sr, at(o), dur * beatS, mtof(root + iv), {
        gain: 0.34,
        decay: dur * beatS * 0.7,
        attack: 0.008,
        harmonics: [1, 0.35, 0.1],
      });
  // Chord stabs (electric-piano-ish).
  for (const [o, dur] of s.stabs)
    if (here(o))
      chord.forEach((n, i) =>
        addTone(out, sr, at(o) + i * 0.012, dur * beatS, mtof(n), {
          gain: 0.11,
          decay: Math.max(0.12, dur * beatS * 0.6),
          attack: 0.004,
          harmonics: [1, 0.4, 0.12, 0.05],
        }),
      );
  // Drums.
  for (const o of s.kick)
    if (here(o)) addTone(out, sr, at(o), 0.2, 120, { gain: 0.6, glideTo: 48, decay: 0.07, attack: 0.002 });
  for (const o of s.snare)
    if (here(o)) addNoise(out, sr, rng, at(o), 0.16, { gain: 0.2, hpHz: 1600, lpHz: 7000, attack: 0.004, decay: 0.06 });
  if (s.hatGain > 0) {
    const steps = Math.round(1 / s.hatGrid);
    for (let k = 0; k < steps; k++) {
      const o = bib + k * s.hatGrid + (k % 2 === 1 ? s.swing * s.hatGrid : 0);
      addNoise(out, sr, rng, at(o), 0.03, { gain: s.hatGain * (k === 0 ? 1.2 : 0.8), hpHz: 6500, decay: 0.01 });
    }
  }
  // Lead: a few chord-tone notes chosen by the per-beat PRNG.
  for (let g = 0; g < 1; g += s.lead.grid) {
    const o = bib + g;
    if (rng() > s.lead.chance) continue;
    const n = leadNote(chord, rng(), s.lead.octave);
    addTone(out, sr, at(o), s.lead.grid * beatS * 2.2, mtof(n), {
      gain: 0.2,
      decay: s.lead.decay,
      attack: 0.004,
      harmonics: s.lead.harmonics,
      vibrato: s.lead.decay > 0.5 ? 0.003 : 0,
    });
  }
}

/** Finishes a fully rendered track: outro fade, gentle level (the music bus and radio gain set the rest). */
export function finishTrack(out: Float32Array): void {
  fadeEdges(out, MUSIC_RATE, 2, 600);
  normalize(out, 0.5);
}

/** A short tuning blip played when the station changes. */
export function renderTuneBlip(): Float32Array {
  const out = allocPcm(0.28, MUSIC_RATE);
  const rng = mulberry32(0x7ee1);
  addNoise(out, MUSIC_RATE, rng, 0, 0.28, {
    gain: 0.35,
    lpHz: 900,
    lpGlideTo: 5200,
    hpHz: 300,
    attack: 0.01,
    decay: 0.12,
  });
  addTone(out, MUSIC_RATE, 0.02, 0.2, 1200, { gain: 0.08, glideTo: 2400, decay: 0.08 });
  fadeEdges(out, MUSIC_RATE, 2, 20);
  normalize(out, 0.4);
  return out;
}
