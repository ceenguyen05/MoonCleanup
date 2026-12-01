// Cue registry: recipes for the Hop Pack, Ballast, Visor, travel, survey, stray cargo, promotions and vehicle cues, and the
// single lookup (`cueDef` / `cueRecipe`) for any cue. The ids and playback rules now live in shared/audio (cues.ts +
// cues-ext.ts: `AudioCueId`, `AUDIO_CUE_DEFS`); `CueKey` and `ExtCueId` stay as local aliases so imports do not break.
// Every sound is synthesised here (sine partials, filtered noise, envelopes): original, no recordings.

import {
  AUDIO_CUE_DEFS,
  AUDIO_CUE_IDS_EXT,
  type AudioCueDef,
  type AudioCueId,
  type AudioCueIdCore,
} from "@moon-cleanup/shared";
import type { LooseParams } from "./cue-params";
import {
  SFX_RATE,
  addNoise,
  addTone,
  allocPcm,
  fadeEdges,
  loopCrossfade,
  loopFreq,
  mtof,
  normalize,
  type Rng,
} from "./dsp";
import { buildWorldRecipes, isWorldCue, type WorldCueId } from "./cues-world";
import { CLIENT_CUE_DEFS, buildClientRecipes, isClientCue, type ClientCueId } from "./cues-client";
import { CUE_RECIPES, variantOf, type CueRecipe, type VariantParams } from "./recipes";

/** Cues whose recipes are built in this file (a subset of the shared extension ids). */
export const EXT_CUE_IDS = [
  "tool.rake_loop",
  "tool.curtain_loop",
  "hop.burst",
  "hop.land_plume",
  "suit.ballast_on",
  "suit.ballast_off",
  "suit.visor_on",
  "suit.visor_off",
  "suit.power_low",
  "suit.power_brownout",
  "suit.power_restored",
  "travel.charge_loop",
  "travel.recall_loop",
  "travel.whoosh",
  "travel.arrive",
  "travel.cancel",
  "survey.scan_tick",
  "survey.complete",
  "cargo.stray_pickup",
  "ui.promo_purchase",
  "vehicle.horn",
  "progression.review_seal",
  "progression.docket_goal",
  "progression.docket_done",
  "progression.tenure_up",
  "progression.commendation",
  "progression.work_front_set",
  "progression.core_sample",
  "progression.walkthrough",
  "progression.brief_done",
  "progression.closing_bonus",
  "progression.monument_tier",
  "convoy.record",
  "convoy.depart",
  "convoy.dock",
  "puck_toss.throw",
  "puck_toss.land",
  "puck_toss.finish",
  "notice.post",
  "music.radio_tune",
] as const satisfies readonly AudioCueId[];
export type ExtCueId = (typeof EXT_CUE_IDS)[number];

/** Vehicle ids (formerly v2-draft) whose recipes are built in this file. */
export const V2_RECIPE_IDS = [
  "vehicle.carryall_loop",
  "vehicle.bulldust_blade",
  "vehicle.behemoth_loop",
  "vehicle.hopper_dump",
  "vehicle.cargo_load",
] as const satisfies readonly AudioCueId[];
export type V2RecipeId = (typeof V2_RECIPE_IDS)[number];

/** Every cue key: the shared `AudioCueId` plus the client-only presentation cues (cues-client.ts). */
export type CueKey = AudioCueId | ClientCueId;

/** Every extension key (the shared `AUDIO_CUE_IDS_EXT`; the shared `AUDIO_CUE_IDS` already includes them). */
export const EXT_CUE_KEYS: readonly CueKey[] = AUDIO_CUE_IDS_EXT;

const EXT_ID_SET: ReadonlySet<string> = new Set<string>(EXT_CUE_IDS);

export function isExtCue(id: CueKey): id is ExtCueId {
  return EXT_ID_SET.has(id);
}

/** Playback rules of any cue key (shared `AUDIO_CUE_DEFS`). */
export function cueDef(id: CueKey): AudioCueDef {
  return isClientCue(id) ? CLIENT_CUE_DEFS[id] : AUDIO_CUE_DEFS[id];
}

/** Which vehicle loop cue a vehicle kind (`vehicle.<id>`) plays; the Trundle and Skiff keep the shared drive loop. */
export function driveLoopFor(kindId: string): CueKey {
  if (kindId.includes("carryall")) return "vehicle.carryall_loop";
  if (kindId.includes("bulldust")) return "vehicle.bulldust_blade";
  if (kindId.includes("behemoth")) return "vehicle.behemoth_loop";
  return "vehicle.drive_loop";
}

/** Horn variant of a vehicle kind: 0 Carryall (and any other), 1 Bulldust, 2 Behemoth. */
export function hornVariant(kindId: string | undefined): number {
  if (kindId === undefined) return 0;
  if (kindId.includes("behemoth")) return 2;
  if (kindId.includes("bulldust")) return 1;
  return 0;
}

export function variantForCue(id: CueKey, p: LooseParams & VariantParams): number {
  if (id === "vehicle.horn") return hornVariant(p.kindId);
  if (id === "build.gantry_step") return (p.intensity01 ?? 0) > 0.5 ? 1 : 0;
  if (isClientCue(id) || isExtCue(id) || isWorldCue(id)) return 0;
  return variantOf(id, p);
}

// ---- Recipes ---------------------------------------------------------------------------------------------------------

const SR = SFX_RATE;
const PEAK = 0.708;

function finish(out: Float32Array): Float32Array {
  fadeEdges(out, SR);
  normalize(out, PEAK);
  return out;
}
function finishLoop(out: Float32Array, xfS: number): Float32Array {
  const looped = loopCrossfade(out, Math.round(xfS * SR));
  normalize(looped, PEAK);
  return looped;
}
function normalizeLoop(out: Float32Array): Float32Array {
  normalize(out, PEAK);
  return out;
}

function recipe(
  note: string,
  level: number,
  render: (variant: number, rng: Rng) => Float32Array,
  o: { loop?: boolean; variants?: number } = {},
): CueRecipe {
  return { note, level, variants: o.variants ?? 1, loop: o.loop ?? false, sampleRate: SR, render };
}

function chime(out: Float32Array, t: number, freq: number, dur: number, gain: number): void {
  addTone(out, SR, t, dur, freq, { gain, decay: dur * 0.35, harmonics: [1, 0.35, 0.12], attack: 0.002 });
  addTone(out, SR, t, dur * 0.8, freq * 2.005, { gain: gain * 0.25, decay: dur * 0.22, attack: 0.002 });
}
function click(out: Float32Array, rng: Rng, t: number, freq: number, gain: number): void {
  addNoise(out, SR, rng, t, 0.012, { gain: gain * 0.6, hpHz: 1500, decay: 0.004 });
  addTone(out, SR, t, 0.02, freq, { gain, decay: 0.006, attack: 0.0005 });
}
function thump(out: Float32Array, rng: Rng, t: number, freq: number, dur: number, gain: number): void {
  addTone(out, SR, t, dur, freq, { gain, decay: dur * 0.3, glideTo: freq * 0.55, attack: 0.002 });
  addNoise(out, SR, rng, t, dur * 0.5, { gain: gain * 0.5, lpHz: freq * 5, decay: dur * 0.15 });
}

/** Engine-like loop: integer-cycle harmonic stack plus rumble noise; `f` is the fundamental. */
function engineLoop(
  dur: number,
  f: number,
  rng: Rng,
  o: { rumble: number; ticks: number; hiss: number },
): Float32Array {
  const out = allocPcm(dur, SR);
  addTone(out, SR, 0, dur, loopFreq(f, dur), { gain: 0.5, harmonics: [1, 0.55, 0.3, 0.14], attack: 0, release: 0 });
  addTone(out, SR, 0, dur, loopFreq(f * 2.02, dur), { gain: 0.12, attack: 0, release: 0 });
  addNoise(out, SR, rng, 0, dur, { gain: o.rumble, lpHz: 420, hpHz: 40, am: 0.5, amHz: loopFreq(9, dur) });
  if (o.hiss > 0) addNoise(out, SR, rng, 0, dur, { gain: o.hiss, lpHz: 3000, hpHz: 900, am: 0.4, amHz: 6 });
  for (let i = 0; i < o.ticks; i++) click(out, rng, (i + 0.3) * (dur / o.ticks), 700 + i * 90, 0.18);
  return normalizeLoop(out);
}

function buildExt(): Record<ExtCueId | V2RecipeId, CueRecipe> {
  const t: Partial<Record<ExtCueId | V2RecipeId, CueRecipe>> = {};

  // Tools
  t["tool.rake_loop"] = recipe(
    "Static Rake: looped dry hiss with fast crackle AM and tiny static pops; brighter than the broom, rate/gain follow speed/grime like tool.sweep.",
    0.5,
    (_v, rng) => {
      const dur = 2.2;
      const out = allocPcm(dur + 0.1, SR);
      addNoise(out, SR, rng, 0, dur + 0.1, { gain: 0.7, lpHz: 6500, hpHz: 1400, am: 0.8, amHz: 27 });
      addNoise(out, SR, rng, 0, dur + 0.1, { gain: 0.35, lpHz: 1800, hpHz: 300, am: 0.5, amHz: 4 });
      for (let i = 0; i < 26; i++) click(out, rng, 0.04 + i * 0.083, 3000 + (i % 5) * 380, 0.1);
      return finishLoop(out, 0.1);
    },
    { loop: true },
  );
  t["tool.curtain_loop"] = recipe(
    "Ion Curtain: looped airy shimmer, two detuned sine stacks beating slowly over a soft noise veil with a gentle 2 Hz swell.",
    0.45,
    (_v, rng) => {
      const dur = 2.4;
      const out = allocPcm(dur, SR);
      addTone(out, SR, 0, dur, loopFreq(660, dur), { gain: 0.3, harmonics: [1, 0.3], attack: 0, release: 0 });
      addTone(out, SR, 0, dur, loopFreq(667, dur), { gain: 0.3, harmonics: [1, 0.3], attack: 0, release: 0 });
      addTone(out, SR, 0, dur, loopFreq(1320, dur), { gain: 0.1, attack: 0, release: 0 });
      addNoise(out, SR, rng, 0, dur, { gain: 0.35, lpHz: 5200, hpHz: 1500, am: 0.55, amHz: 2 });
      return normalizeLoop(out);
    },
    { loop: true },
  );

  // Hop Pack
  t["hop.burst"] = recipe(
    "Hop Pack burst: a short pressurised 'pfoomf' (rising band-passed noise plus a 90 Hz puff) with a tiny valve tick.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(0.5, SR);
      addNoise(out, SR, rng, 0, 0.3, { gain: 0.8, lpHz: 900, lpGlideTo: 3600, hpHz: 250, attack: 0.02, decay: 0.12 });
      addTone(out, SR, 0, 0.18, 120, { gain: 0.6, glideTo: 70, decay: 0.07, attack: 0.004 });
      click(out, rng, 0.0, 1800, 0.3);
      return finish(out);
    },
  );
  t["hop.land_plume"] = recipe(
    "Hop Pack landing plume: soft downward noise exhale that settles into dust, with a low thud; level follows impact at play time.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(0.8, SR);
      thump(out, rng, 0, 85, 0.2, 0.7);
      addNoise(out, SR, rng, 0.02, 0.6, {
        gain: 0.55,
        lpHz: 2600,
        lpGlideTo: 500,
        hpHz: 150,
        attack: 0.03,
        decay: 0.3,
      });
      return finish(out);
    },
  );

  // Suit gear
  t["suit.ballast_on"] = recipe(
    "Ballast Soles on: two heavy clunks (70 Hz thud and a 420 Hz metal ring) as the weights lock.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(0.5, SR);
      thump(out, rng, 0, 75, 0.2, 0.9);
      addTone(out, SR, 0.0, 0.3, 420, { gain: 0.25, decay: 0.1, harmonics: [1, 0.4], attack: 0.001 });
      thump(out, rng, 0.14, 62, 0.22, 0.8);
      click(out, rng, 0.3, 900, 0.3);
      return finish(out);
    },
  );
  t["suit.ballast_off"] = recipe(
    "Ballast Soles off: a latch click, a lighter 90 Hz release thunk and a short rising whirr.",
    0.45,
    (_v, rng) => {
      const out = allocPcm(0.4, SR);
      click(out, rng, 0.0, 1100, 0.5);
      thump(out, rng, 0.06, 95, 0.14, 0.6);
      addTone(out, SR, 0.05, 0.2, 260, { gain: 0.15, glideTo: 520, decay: 0.08, attack: 0.02 });
      return finish(out);
    },
  );
  t["suit.visor_on"] = recipe(
    "Lowlight Visor on: soft electronic rising two-tone (E5 to B5) with a faint hum swell and a click.",
    0.35,
    (_v, rng) => {
      const out = allocPcm(0.5, SR);
      click(out, rng, 0.0, 1500, 0.35);
      addTone(out, SR, 0.02, 0.35, 330, { gain: 0.25, glideTo: 880, decay: 0.15, attack: 0.04 });
      chime(out, 0.12, mtof(83), 0.3, 0.3);
      return finish(out);
    },
  );
  t["suit.visor_off"] = recipe(
    "Lowlight Visor off: falling counterpart of visor_on (B5 down to E5 sweep) ending in a click.",
    0.35,
    (_v, rng) => {
      const out = allocPcm(0.45, SR);
      addTone(out, SR, 0, 0.3, 880, { gain: 0.25, glideTo: 300, decay: 0.12, attack: 0.01 });
      chime(out, 0.0, mtof(76), 0.25, 0.25);
      click(out, rng, 0.25, 1000, 0.35);
      return finish(out);
    },
  );

  // Suit power warnings: calm and brief, never a klaxon
  t["suit.power_low"] = recipe(
    "Suit power low: a soft two-tone chime (E5 then C5), gentle and short, like a polite elevator notice.",
    0.35,
    () => {
      const out = allocPcm(0.7, SR);
      chime(out, 0.0, mtof(76), 0.32, 0.32);
      chime(out, 0.16, mtof(72), 0.45, 0.3);
      return finish(out);
    },
  );
  t["suit.power_brownout"] = recipe(
    "Suit power empty: a slow descending tone (A4 gliding down to D4) with a soft low bell, no harshness.",
    0.4,
    () => {
      const out = allocPcm(0.9, SR);
      addTone(out, SR, 0, 0.7, 440, { gain: 0.3, glideTo: 294, decay: 0.3, harmonics: [1, 0.3], attack: 0.01 });
      chime(out, 0.05, mtof(62), 0.7, 0.2);
      return finish(out);
    },
  );
  t["suit.power_restored"] = recipe(
    "Suit power restored: a bright rising tone (D4 gliding up to A4) finishing on a cheerful chime (A5).",
    0.4,
    () => {
      const out = allocPcm(0.8, SR);
      addTone(out, SR, 0, 0.4, 294, { gain: 0.28, glideTo: 440, decay: 0.2, harmonics: [1, 0.3], attack: 0.01 });
      chime(out, 0.28, mtof(81), 0.45, 0.32);
      return finish(out);
    },
  );

  // Relay Pad and Outpost Recall
  t["travel.charge_loop"] = recipe(
    "Relay Pad charge: looped rising-capable energy hum (220/330/440 Hz at integer cycles) with a shimmering noise veil; the router glides its pitch up over the windup.",
    0.5,
    (_v, rng) => {
      const dur = 1.6;
      const out = allocPcm(dur, SR);
      addTone(out, SR, 0, dur, loopFreq(220, dur), { gain: 0.35, harmonics: [1, 0.3], attack: 0, release: 0 });
      addTone(out, SR, 0, dur, loopFreq(330, dur), { gain: 0.25, attack: 0, release: 0 });
      addTone(out, SR, 0, dur, loopFreq(441, dur), { gain: 0.2, attack: 0, release: 0 });
      addNoise(out, SR, rng, 0, dur, { gain: 0.2, lpHz: 4800, hpHz: 1800, am: 0.6, amHz: 11 });
      return normalizeLoop(out);
    },
    { loop: true },
  );
  t["travel.recall_loop"] = recipe(
    "Outpost Recall hold: looped low, steady beacon (110/165 Hz) with a slow 1.5 Hz pulse; pitch rises across the hold.",
    0.45,
    (_v, rng) => {
      const dur = 2;
      const out = allocPcm(dur, SR);
      addTone(out, SR, 0, dur, loopFreq(110, dur), { gain: 0.4, harmonics: [1, 0.4, 0.15], attack: 0, release: 0 });
      addTone(out, SR, 0, dur, loopFreq(165, dur), { gain: 0.25, attack: 0, release: 0 });
      addNoise(out, SR, rng, 0, dur, { gain: 0.15, lpHz: 1200, hpHz: 200, am: 0.8, amHz: 1.5 });
      return normalizeLoop(out);
    },
    { loop: true },
  );
  t["travel.whoosh"] = recipe(
    "Relay jump whoosh: band-passed noise sweeping up then down with a gliding sine; plays as the pad fires.",
    0.55,
    (_v, rng) => {
      const out = allocPcm(0.9, SR);
      addNoise(out, SR, rng, 0, 0.5, { gain: 0.8, lpHz: 500, lpGlideTo: 5200, hpHz: 200, attack: 0.15, decay: 0.2 });
      addNoise(out, SR, rng, 0.4, 0.45, { gain: 0.6, lpHz: 5200, lpGlideTo: 400, hpHz: 200, attack: 0.02, decay: 0.2 });
      addTone(out, SR, 0, 0.7, 300, { gain: 0.25, glideTo: 1200, decay: 0.25, attack: 0.1 });
      return finish(out);
    },
  );
  t["travel.arrive"] = recipe(
    "Arrival: soft low landing thump and a warm bell pair (G5 then D6) with a short air settle.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(1.2, SR);
      thump(out, rng, 0, 90, 0.2, 0.6);
      addNoise(out, SR, rng, 0, 0.4, { gain: 0.3, lpHz: 3000, lpGlideTo: 500, attack: 0.02, decay: 0.2 });
      chime(out, 0.12, mtof(79), 0.7, 0.4);
      chime(out, 0.24, mtof(86), 0.8, 0.35);
      return finish(out);
    },
  );
  t["travel.cancel"] = recipe(
    "Travel cancelled: short falling two-note blip (D5 then A4), soft, with a power-down tick.",
    0.35,
    (_v, rng) => {
      const out = allocPcm(0.4, SR);
      addTone(out, SR, 0, 0.12, 587, { gain: 0.5, glideTo: 520, decay: 0.06, attack: 0.005 });
      addTone(out, SR, 0.12, 0.2, 440, { gain: 0.5, glideTo: 360, decay: 0.09, attack: 0.005 });
      click(out, rng, 0.3, 800, 0.2);
      return finish(out);
    },
  );

  // Survey Points, Stray Cargo, Promotions Board
  t["survey.scan_tick"] = recipe(
    "Survey scan tick: a tiny high sine blip (1760 Hz); the hook raises pitch up to an octave with scan progress.",
    0.3,
    () => {
      const out = allocPcm(0.12, SR);
      addTone(out, SR, 0, 0.08, 1760, { gain: 0.6, decay: 0.03, attack: 0.002, harmonics: [1, 0.2] });
      return finish(out);
    },
  );
  t["survey.complete"] = recipe(
    "Survey scan complete: bright rising three-note ping (A5 C#6 E6) over a short sonar sweep.",
    0.45,
    (_v, rng) => {
      const out = allocPcm(1.2, SR);
      addNoise(out, SR, rng, 0, 0.25, { gain: 0.15, lpHz: 700, lpGlideTo: 3000, hpHz: 300, attack: 0.1, decay: 0.1 });
      for (const [i, n] of [81, 85, 88].entries()) chime(out, 0.15 + i * 0.11, mtof(n), 0.8, 0.4);
      return finish(out);
    },
  );
  t["cargo.stray_pickup"] = recipe(
    "Stray Cargo pickup: a hollow crate thunk, a short strap-clasp rattle and a cheery two-note find bell (C6 G6).",
    0.5,
    (_v, rng) => {
      const out = allocPcm(0.9, SR);
      thump(out, rng, 0, 110, 0.15, 0.7);
      for (let i = 0; i < 3; i++) click(out, rng, 0.08 + i * 0.045, 1200 + i * 200, 0.25);
      chime(out, 0.2, mtof(84), 0.5, 0.4);
      chime(out, 0.3, mtof(91), 0.6, 0.35);
      return finish(out);
    },
  );
  t["ui.promo_purchase"] = recipe(
    "Promotions Board purchase: warm 'stamped approval' chime, a firm paper thud then a rising major triad (C5 E5 G5) and a high bell (C7).",
    0.5,
    (_v, rng) => {
      const out = allocPcm(1.5, SR);
      thump(out, rng, 0, 140, 0.1, 0.4);
      click(out, rng, 0.02, 1300, 0.3);
      for (const [i, n] of [72, 76, 79].entries()) chime(out, 0.08 + i * 0.07, mtof(n), 0.9, 0.38);
      chime(out, 0.35, mtof(96), 0.9, 0.2);
      return finish(out);
    },
  );

  // Vehicles
  t["vehicle.carryall_loop"] = recipe(
    "Carryall: mid electric hauler, 140 Hz harmonic stack with a steady rumble and cargo-bed rattle ticks; rate follows speed.",
    0.4,
    (_v, rng) => engineLoop(1.5, 140, rng, { rumble: 0.3, ticks: 5, hiss: 0.05 }),
    { loop: true },
  );
  t["vehicle.bulldust_blade"] = recipe(
    "Bulldust: gritty diesel-ish 95 Hz stack plus a blade-scrape hiss and slow chug; rate follows speed.",
    0.45,
    (_v, rng) => engineLoop(1.6, 95, rng, { rumble: 0.45, ticks: 3, hiss: 0.3 }),
    { loop: true },
  );
  t["vehicle.behemoth_loop"] = recipe(
    "Behemoth: very deep 55 Hz rumble, heavy slow chug and low hiss; long, slow, with a faint high whine.",
    0.5,
    (_v, rng) => {
      const dur = 2;
      const out = engineLoop(dur, 55, rng, { rumble: 0.6, ticks: 2, hiss: 0.1 });
      return out;
    },
    { loop: true },
  );
  t["vehicle.hopper_dump"] = recipe(
    "Hopper unload: hydraulic hiss, a latch clunk and a long falling pour of low-passed grit.",
    0.55,
    (_v, rng) => {
      const out = allocPcm(2.0, SR);
      addNoise(out, SR, rng, 0, 0.25, { gain: 0.35, lpHz: 1800, hpHz: 400, attack: 0.05, decay: 0.1 });
      thump(out, rng, 0.2, 80, 0.2, 0.8);
      addNoise(out, SR, rng, 0.3, 1.6, {
        gain: 0.8,
        lpHz: 2400,
        lpGlideTo: 700,
        hpHz: 150,
        am: 0.5,
        amHz: 17,
        attack: 0.1,
        decay: 0.8,
      });
      return finish(out);
    },
  );
  t["vehicle.cargo_load"] = recipe("Cargo load: a short hollow thump and a strap tick.", 0.4, (_v, rng) => {
    const out = allocPcm(0.4, SR);
    thump(out, rng, 0, 100, 0.14, 0.8);
    click(out, rng, 0.1, 1000, 0.3);
    return finish(out);
  });
  t["vehicle.horn"] = recipe(
    "Vehicle horn: variant 0 Carryall (friendly two-note G3/B3 parp), 1 Bulldust (single blunt D3 honk), 2 Behemoth (long deep E2/B2 blast); soft harmonic stacks, never harsh.",
    0.45,
    (v, rng) => {
      void rng;
      const out = allocPcm(v === 2 ? 1.6 : 0.9, SR);
      const stack = [1, 0.5, 0.3, 0.15];
      if (v === 0) {
        addTone(out, SR, 0, 0.28, 196, { gain: 0.5, harmonics: stack, attack: 0.02, decay: 0.15 });
        addTone(out, SR, 0.0, 0.28, 247, { gain: 0.4, harmonics: stack, attack: 0.02, decay: 0.15 });
        addTone(out, SR, 0.32, 0.4, 196, { gain: 0.5, harmonics: stack, attack: 0.02, decay: 0.25 });
        addTone(out, SR, 0.32, 0.4, 247, { gain: 0.4, harmonics: stack, attack: 0.02, decay: 0.25 });
      } else if (v === 1) {
        addTone(out, SR, 0, 0.6, 147, { gain: 0.6, harmonics: stack, attack: 0.03, decay: 0.3 });
        addTone(out, SR, 0, 0.6, 148.5, { gain: 0.4, harmonics: stack, attack: 0.03, decay: 0.3 });
      } else {
        addTone(out, SR, 0, 1.3, 82, { gain: 0.6, harmonics: stack, attack: 0.08, decay: 0.7 });
        addTone(out, SR, 0, 1.3, 123, { gain: 0.45, harmonics: stack, attack: 0.08, decay: 0.7 });
      }
      return finish(out);
    },
    { variants: 3 },
  );

  // Custom progression: soft office-reward sounds (rubber stamp, paper, bells); all short, never harsh.
  t["progression.review_seal"] = recipe(
    "Review sealed: heavy rubber stamp thud, paper rustle, then a slow warm rising fifth (G4 D5 G5) and a high bell (G6).",
    0.55,
    (_v, rng) => {
      const out = allocPcm(2.0, SR);
      thump(out, rng, 0, 90, 0.16, 0.9);
      addNoise(out, SR, rng, 0.05, 0.18, { gain: 0.12, lpHz: 4500, hpHz: 1800, attack: 0.03, decay: 0.08 });
      for (const [i, n] of [67, 74, 79].entries()) chime(out, 0.2 + i * 0.16, mtof(n), 1.2, 0.4);
      chime(out, 0.62, mtof(91), 1.1, 0.2);
      return finish(out);
    },
  );
  t["progression.docket_goal"] = recipe(
    "Docket goal ticked: crisp pen-tick checkbox click and a short two-note bell (E6 A6); pitch rises per goal.",
    0.45,
    (_v, rng) => {
      const out = allocPcm(0.7, SR);
      click(out, rng, 0, 1800, 0.45);
      chime(out, 0.05, mtof(88), 0.4, 0.4);
      chime(out, 0.13, mtof(93), 0.5, 0.35);
      return finish(out);
    },
  );
  t["progression.docket_done"] = recipe(
    "Docket complete: three quick clicks, a bright major arpeggio (C5 E5 G5 C6) and a final high bell with a short coin shimmer.",
    0.55,
    (_v, rng) => {
      const out = allocPcm(2.2, SR);
      for (let i = 0; i < 3; i++) click(out, rng, i * 0.07, 1500 + i * 250, 0.3);
      for (const [i, n] of [72, 76, 79, 84].entries()) chime(out, 0.25 + i * 0.1, mtof(n), 1.1, 0.4);
      chime(out, 0.7, mtof(96), 1.2, 0.25);
      addNoise(out, SR, rng, 0.7, 0.4, { gain: 0.06, lpHz: 9000, hpHz: 5000, attack: 0.02, decay: 0.2 });
      return finish(out);
    },
  );
  t["progression.tenure_up"] = recipe(
    "Tenure level up: soft ascending pad swell (C4 G4 C5) under a gentle bell run (C6 E6 G6 C7); warm, ceremonial, not loud.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(2.4, SR);
      for (const n of [60, 67, 72])
        addTone(out, SR, 0, 1.8, mtof(n), { gain: 0.22, harmonics: [1, 0.3, 0.1], attack: 0.35, decay: 1.0 });
      for (const [i, n] of [84, 88, 91, 96].entries()) chime(out, 0.3 + i * 0.13, mtof(n), 1.0, 0.3);
      addNoise(out, SR, rng, 0, 0.4, { gain: 0.04, lpHz: 1200, attack: 0.2, decay: 0.15 });
      return finish(out);
    },
  );
  t["progression.commendation"] = recipe(
    "Commendation awarded: a paper-ribbon flutter and a single warm medal bell (A5) with a soft octave shimmer.",
    0.45,
    (_v, rng) => {
      const out = allocPcm(1.2, SR);
      addNoise(out, SR, rng, 0, 0.15, { gain: 0.14, lpHz: 5000, hpHz: 2000, attack: 0.04, decay: 0.06 });
      chime(out, 0.1, mtof(81), 0.9, 0.5);
      chime(out, 0.12, mtof(93), 0.7, 0.18);
      return finish(out);
    },
  );
  t["progression.work_front_set"] = recipe(
    "Work Front set: a short pin-into-corkboard tap and a low double 'locked' blip (D5 A5); decisive, quiet.",
    0.4,
    (_v, rng) => {
      const out = allocPcm(0.55, SR);
      thump(out, rng, 0, 220, 0.06, 0.5);
      click(out, rng, 0.01, 2400, 0.3);
      chime(out, 0.08, mtof(74), 0.25, 0.4);
      chime(out, 0.16, mtof(81), 0.35, 0.4);
      return finish(out);
    },
  );
  t["progression.core_sample"] = recipe(
    "Core Sample found: a hollow drill-core 'clunk' with a glassy tube ring and a curious rising bell pair (B5 F#6).",
    0.5,
    (_v, rng) => {
      const out = allocPcm(1.3, SR);
      thump(out, rng, 0, 130, 0.14, 0.7);
      addTone(out, SR, 0.02, 0.6, 1180, { gain: 0.12, decay: 0.25, harmonics: [1, 0.2], attack: 0.002 });
      chime(out, 0.2, mtof(83), 0.7, 0.4);
      chime(out, 0.32, mtof(90), 0.9, 0.35);
      return finish(out);
    },
  );
  t["progression.walkthrough"] = recipe(
    "Final Walkthrough: a slow official gong-like swell (low D3 with bell partials) then three spaced beacon pings (D6 F#6 A6).",
    0.55,
    (_v, rng) => {
      const out = allocPcm(3.0, SR);
      addTone(out, SR, 0, 2.4, mtof(50), { gain: 0.5, harmonics: [1, 0.5, 0.3, 0.15], attack: 0.15, decay: 1.2 });
      addNoise(out, SR, rng, 0, 0.5, { gain: 0.05, lpHz: 900, attack: 0.25, decay: 0.2 });
      for (const [i, n] of [86, 90, 93].entries()) chime(out, 0.8 + i * 0.3, mtof(n), 1.0, 0.35);
      return finish(out);
    },
  );
  t["progression.brief_done"] = recipe(
    "Brief task done: a soft stamp-tick and a warm two-note rise (F5 C6); smaller than a Review seal.",
    0.45,
    (_v, rng) => {
      const out = allocPcm(0.9, SR);
      thump(out, rng, 0, 150, 0.08, 0.4);
      chime(out, 0.06, mtof(77), 0.5, 0.4);
      chime(out, 0.16, mtof(84), 0.7, 0.38);
      return finish(out);
    },
  );
  t["progression.closing_bonus"] = recipe(
    "Closing bonus paid: a quick cash-drawer rattle of clicks, a bell (E6) and a rolling coin shimmer; the register sings once.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(1.6, SR);
      for (let i = 0; i < 5; i++) click(out, rng, i * 0.045, 1600 + i * 180, 0.28);
      chime(out, 0.26, mtof(88), 1.0, 0.5);
      chime(out, 0.32, mtof(95), 0.9, 0.25);
      addNoise(out, SR, rng, 0.3, 0.5, { gain: 0.07, lpHz: 10000, hpHz: 5500, attack: 0.02, decay: 0.25 });
      return finish(out);
    },
  );
  t["progression.monument_tier"] = recipe(
    "Monument tier built: a deep stone-settling thump with a low dust whoosh, then a slow rising bell triad (C5 E5 G5).",
    0.5,
    (_v, rng) => {
      const out = allocPcm(2.0, SR);
      thump(out, rng, 0, 70, 0.3, 0.7);
      addNoise(out, SR, rng, 0.02, 0.6, { gain: 0.08, lpHz: 1400, attack: 0.1, decay: 0.4 });
      for (const [i, n] of [72, 76, 79].entries()) chime(out, 0.3 + i * 0.22, mtof(n), 1.1, 0.4);
      return finish(out);
    },
  );

  // Carryall Convoy: small dispatcher-radio sounds.
  t["convoy.record"] = recipe(
    "Convoy route recording: a short radio 'beep-beep' pair (A5 E6) with a faint static click; pitch shifts for start versus saved.",
    0.4,
    (_v, rng) => {
      const out = allocPcm(0.5, SR);
      click(out, rng, 0, 2200, 0.2);
      chime(out, 0.03, mtof(81), 0.2, 0.35);
      chime(out, 0.15, mtof(88), 0.3, 0.35);
      return finish(out);
    },
  );
  t["convoy.depart"] = recipe(
    "Convoy departs: a low engine-start thrum swell with a dispatcher's whistle-blip (D5); optimistic, brief.",
    0.45,
    (_v, rng) => {
      const out = allocPcm(0.9, SR);
      addTone(out, SR, 0, 0.7, mtof(38), { gain: 0.35, harmonics: [1, 0.5, 0.25], attack: 0.15, decay: 0.4 });
      addNoise(out, SR, rng, 0, 0.5, { gain: 0.05, lpHz: 700, attack: 0.15, decay: 0.2 });
      chime(out, 0.3, mtof(74), 0.4, 0.3);
      return finish(out);
    },
  );
  t["convoy.dock"] = recipe(
    "Convoy arrives: a soft dock thunk, a pneumatic hiss and a single low bell (G5); the load changes hands.",
    0.45,
    (_v, rng) => {
      const out = allocPcm(1.0, SR);
      thump(out, rng, 0, 110, 0.12, 0.6);
      addNoise(out, SR, rng, 0.08, 0.35, { gain: 0.08, lpHz: 3500, hpHz: 1200, attack: 0.02, decay: 0.2 });
      chime(out, 0.2, mtof(79), 0.6, 0.35);
      return finish(out);
    },
  );

  // Break Room: office-party sounds (a puck sliding off the hand, a clacking landing, a little ring-bell tally, a pin tap).
  t["puck_toss.throw"] = recipe(
    "Puck thrown: a soft palm-release whoosh (filtered noise sweep) and a low airy tick; light, quick.",
    0.4,
    (_v, rng) => {
      const out = allocPcm(0.45, SR);
      addNoise(out, SR, rng, 0, 0.3, { gain: 0.2, lpHz: 3200, hpHz: 500, attack: 0.04, decay: 0.12 });
      addTone(out, SR, 0, 0.18, mtof(55), { gain: 0.25, glideTo: mtof(67), attack: 0.01, decay: 0.08 });
      click(out, rng, 0.0, 900, 0.18);
      return finish(out);
    },
  );
  t["puck_toss.land"] = recipe(
    "Puck lands: a dull puck 'clack' with a short slide scrape and a small bell ping (E6) that rises with the ring hit.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(0.9, SR);
      thump(out, rng, 0, 160, 0.09, 0.7);
      click(out, rng, 0.01, 1300, 0.3);
      addNoise(out, SR, rng, 0.05, 0.22, { gain: 0.07, lpHz: 2600, hpHz: 700, attack: 0.02, decay: 0.1 });
      chime(out, 0.1, mtof(88), 0.6, 0.3);
      return finish(out);
    },
  );
  t["puck_toss.finish"] = recipe(
    "Puck Toss round tally: three quick score ticks and a warm medal bell pair (C6 G6) with a short applause-paper flutter.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(1.5, SR);
      for (let i = 0; i < 3; i++) click(out, rng, i * 0.08, 1500 + i * 200, 0.28);
      chime(out, 0.3, mtof(84), 0.9, 0.42);
      chime(out, 0.42, mtof(91), 1.0, 0.38);
      addNoise(out, SR, rng, 0.3, 0.45, { gain: 0.06, lpHz: 7000, hpHz: 3000, attack: 0.05, decay: 0.2 });
      return finish(out);
    },
  );
  t["notice.post"] = recipe(
    "Notice pinned: a push-pin tap into corkboard and a tiny paper rustle with a single soft bell (D6).",
    0.4,
    (_v, rng) => {
      const out = allocPcm(0.6, SR);
      thump(out, rng, 0, 260, 0.05, 0.5);
      click(out, rng, 0.005, 2600, 0.28);
      addNoise(out, SR, rng, 0.03, 0.14, { gain: 0.1, lpHz: 5000, hpHz: 2000, attack: 0.03, decay: 0.06 });
      chime(out, 0.1, mtof(86), 0.4, 0.3);
      return finish(out);
    },
  );

  t["music.radio_tune"] = recipe(
    "Radio tuned: a very short, quiet dial blip (two soft ticks and a faint chime, G6) for a Brightside FM track change.",
    0.25,
    (_v, rng) => {
      const out = allocPcm(0.25, SR);
      click(out, rng, 0, 1800, 0.18);
      click(out, rng, 0.04, 2200, 0.14);
      chime(out, 0.06, mtof(91), 0.15, 0.18);
      return finish(out);
    },
  );

  return t as Record<ExtCueId | V2RecipeId, CueRecipe>;
}

const EXT_RECIPES = { ...buildExt(), ...buildWorldRecipes(), ...buildClientRecipes() } as Record<
  ExtCueId | V2RecipeId | WorldCueId | ClientCueId,
  CueRecipe
>;

/** Recipe of any cue key. */
export function cueRecipe(id: CueKey): CueRecipe {
  const ext = EXT_RECIPES[id as ExtCueId | V2RecipeId | WorldCueId | ClientCueId] as CueRecipe | undefined;
  return ext ?? CUE_RECIPES[id as AudioCueIdCore];
}
