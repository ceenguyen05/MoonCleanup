// Client-only cues: sounds the client plays for presentation alone, with no shared contract id (no sim or protocol
// meaning, so packages/shared stays untouched). Same recipe pattern as cues-world.ts: every sound is synthesised here
// (filtered noise, gliding sines, envelopes), original, no recordings. cue-registry.ts merges them into `CueKey`.

import type { AudioCueDef } from "@moon-cleanup/shared";
import { SFX_RATE, addNoise, addTone, allocPcm, fadeEdges, normalize, type Rng } from "./dsp";
import type { CueRecipe } from "./recipes";

export const CLIENT_CUE_IDS = [
  // Micrometeor showers (M4-21 presentation): the heads-up whoosh and the soft far-off impact thumps.
  "hazard.shower_whoosh",
  "hazard.impact_thump",
] as const;
export type ClientCueId = (typeof CLIENT_CUE_IDS)[number];

/** Playback rules (same shape as the shared AUDIO_CUE_DEFS rows; low priority so they never steal tools or UI). */
export const CLIENT_CUE_DEFS: Readonly<Record<ClientCueId, AudioCueDef>> = {
  "hazard.shower_whoosh": {
    bus: "world",
    channel: "suit",
    kind: "oneshot",
    priority: 5,
    maxVoices: 1,
    cooldownMs: 1500,
    maxDistanceM: null,
  },
  "hazard.impact_thump": {
    bus: "world",
    channel: "ground",
    kind: "oneshot",
    priority: 9,
    maxVoices: 3,
    cooldownMs: 90,
    maxDistanceM: 90,
  },
};

const CLIENT_ID_SET: ReadonlySet<string> = new Set<string>(CLIENT_CUE_IDS);
export function isClientCue(id: string): id is ClientCueId {
  return CLIENT_ID_SET.has(id);
}

const SR = SFX_RATE;
const PEAK = 0.708;

function finish(out: Float32Array): Float32Array {
  fadeEdges(out, SR);
  normalize(out, PEAK);
  return out;
}

export function buildClientRecipes(): Record<ClientCueId, CueRecipe> {
  return {
    "hazard.shower_whoosh": {
      note: "Micrometeor shower incoming: a long airy rush that rises and thins high overhead (band-passed noise sweeping up then fading), a faint falling whistle and a low rumble swell; distant, not alarming.",
      level: 0.45,
      variants: 1,
      loop: false,
      sampleRate: SR,
      render: (_v: number, rng: Rng) => {
        const out = allocPcm(2.2, SR);
        addNoise(out, SR, rng, 0, 1.9, { gain: 0.7, lpHz: 400, lpGlideTo: 6000, hpHz: 260, attack: 0.7, decay: 0.7 });
        addNoise(out, SR, rng, 0.25, 1.6, {
          gain: 0.35,
          lpHz: 7000,
          lpGlideTo: 1500,
          hpHz: 2200,
          attack: 0.5,
          decay: 0.5,
        });
        addTone(out, SR, 0.3, 1.4, 1900, { gain: 0.08, glideTo: 700, attack: 0.4, decay: 0.6 });
        addTone(out, SR, 0, 2.0, 46, { gain: 0.3, harmonics: [1, 0.4], attack: 0.8, decay: 0.8 });
        return finish(out);
      },
    },
    "hazard.impact_thump": {
      note: "Micrometeor impact, far off: a soft low ground thump (65 Hz gliding down) with a short muffled grit spray; heard through the boots, never sharp.",
      level: 0.4,
      variants: 1,
      loop: false,
      sampleRate: SR,
      render: (_v: number, rng: Rng) => {
        const out = allocPcm(0.7, SR);
        addTone(out, SR, 0, 0.32, 68, { gain: 0.8, glideTo: 38, attack: 0.003, decay: 0.09 });
        addTone(out, SR, 0, 0.12, 140, { gain: 0.2, glideTo: 80, attack: 0.002, decay: 0.03 });
        addNoise(out, SR, rng, 0, 0.18, { gain: 0.4, lpHz: 420, attack: 0.002, decay: 0.05 });
        addNoise(out, SR, rng, 0.03, 0.4, { gain: 0.12, lpHz: 1400, lpGlideTo: 300, hpHz: 200, decay: 0.12 });
        return finish(out);
      },
    },
  };
}
