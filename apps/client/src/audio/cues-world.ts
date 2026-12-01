// Wave 4-8 cues (robots, logistics/production, building). Same pattern as the ext cues of cue-registry.ts: every sound is
// synthesised here (sine partials, filtered noise, envelopes), original, no recordings. cue-registry.ts merges these into
// `CueKey`; the ids and defs now live in shared/audio/cues-ext.ts (this list keeps the recipes' ids).

import type { AudioCueId } from "@moon-cleanup/shared";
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
import type { CueRecipe } from "./recipes";

export const WORLD_CUE_IDS = [
  // Robots
  "robot.walk_loop",
  "robot.hop_burst",
  "robot.flap_loop",
  "robot.land",
  "robot.roost_hum_loop",
  "robot.nest_deposit",
  "robot.chute_loop",
  "robot.state_blip",
  "robot.molt",
  "robot.nest_place",
  "robot.delivered",
  "robot.plot_start",
  // Logistics and production
  "logistics.rail_hum_loop",
  "prod.puck_press",
  "prod.gate_pulse_loop",
  "prod.assay_scan",
  "prod.kiln_loop",
  "prod.sinter_stamp",
  "prod.sunfan_loop",
  "prod.night_cell_loop",
  "power.pole_hum_loop",
  "logistics.railshot_launch",
  // Building
  "build.place",
  "build.ghost_snap",
  "build.invalid",
  "build.remove",
  "build.beam_loop",
  "build.finish",
  "build.gantry_step",
] as const satisfies readonly AudioCueId[];
export type WorldCueId = (typeof WORLD_CUE_IDS)[number];

const WORLD_ID_SET: ReadonlySet<string> = new Set<string>(WORLD_CUE_IDS);
export function isWorldCue(id: string): id is WorldCueId {
  return WORLD_ID_SET.has(id);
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
/** Steady machine hum at integer cycles of a loop of `dur` seconds. */
function hum(
  dur: number,
  f: number,
  rng: Rng,
  o: { gain?: number; harm?: number[]; veil?: number; am?: number; amHz?: number },
): Float32Array {
  const out = allocPcm(dur, SR);
  addTone(out, SR, 0, dur, loopFreq(f, dur), {
    gain: o.gain ?? 0.4,
    harmonics: o.harm ?? [1, 0.4, 0.15],
    attack: 0,
    release: 0,
  });
  addTone(out, SR, 0, dur, loopFreq(f * 1.5, dur), { gain: (o.gain ?? 0.4) * 0.35, attack: 0, release: 0 });
  if ((o.veil ?? 0) > 0)
    addNoise(out, SR, rng, 0, dur, {
      gain: o.veil ?? 0,
      lpHz: 2200,
      hpHz: 300,
      am: o.am ?? 0.3,
      amHz: loopFreq(o.amHz ?? 3, dur),
    });
  return normalizeLoop(out);
}

export function buildWorldRecipes(): Record<WorldCueId, CueRecipe> {
  const t: Partial<Record<WorldCueId, CueRecipe>> = {};

  // ---- Robots ----
  t["robot.walk_loop"] = recipe(
    "Sandpiper walk: quick light pitter-patter of tiny soft footfalls (a dozen per 1.2 s, alternating pitch) through the ground; plover is the same pitched up by the router.",
    0.4,
    (_v, rng) => {
      const dur = 1.2;
      const out = allocPcm(dur + 0.1, SR);
      for (let i = 0; i < 12; i++) {
        const tt = 0.02 + i * 0.1;
        thump(out, rng, tt, 150 + (i % 2) * 40, 0.05, 0.4);
        click(out, rng, tt, 1400 + (i % 3) * 200, 0.12);
      }
      addNoise(out, SR, rng, 0, dur + 0.1, { gain: 0.06, lpHz: 1200, hpHz: 200 });
      return finishLoop(out, 0.05);
    },
    { loop: true },
  );
  t["robot.hop_burst"] = recipe(
    "Albatross hop: a muffled puff of cold-gas thrust (rising band noise) under a springy 'boing' sine glide and a servo whirr.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(0.6, SR);
      addNoise(out, SR, rng, 0, 0.35, { gain: 0.7, lpHz: 700, lpGlideTo: 3200, hpHz: 200, attack: 0.03, decay: 0.15 });
      addTone(out, SR, 0, 0.3, 140, { gain: 0.5, glideTo: 380, decay: 0.12, attack: 0.005 });
      addTone(out, SR, 0.02, 0.25, 520, { gain: 0.12, glideTo: 880, decay: 0.1, attack: 0.02 });
      return finish(out);
    },
  );
  t["robot.flap_loop"] = recipe(
    "Albatross flap: slow soft whumping wingbeat (about 3 Hz AM on filtered noise) with a low motor purr; soft, never a roar.",
    0.45,
    (_v, rng) => {
      const dur = 1.5;
      const out = allocPcm(dur, SR);
      addNoise(out, SR, rng, 0, dur, { gain: 0.8, lpHz: 900, hpHz: 90, am: 0.85, amHz: loopFreq(3, dur) });
      addNoise(out, SR, rng, 0, dur, { gain: 0.25, lpHz: 3200, hpHz: 1200, am: 0.7, amHz: loopFreq(3, dur) });
      addTone(out, SR, 0, dur, loopFreq(96, dur), { gain: 0.3, harmonics: [1, 0.5], attack: 0, release: 0 });
      return normalizeLoop(out);
    },
    { loop: true },
  );
  t["robot.land"] = recipe(
    "Albatross landing: a soft plume exhale settling into dust with two light gear taps.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(0.7, SR);
      thump(out, rng, 0, 100, 0.18, 0.7);
      thump(out, rng, 0.09, 120, 0.12, 0.45);
      addNoise(out, SR, rng, 0.02, 0.5, {
        gain: 0.5,
        lpHz: 2400,
        lpGlideTo: 500,
        hpHz: 150,
        attack: 0.03,
        decay: 0.25,
      });
      return finish(out);
    },
  );
  t["robot.roost_hum_loop"] = recipe(
    "Roost charging: gentle warm hum (165 Hz stack) with a slow 0.8 Hz pad breathing and a faint high shimmer; the home-base sound.",
    0.35,
    (_v, rng) => {
      const dur = 2.5;
      const out = hum(dur, 165, rng, { gain: 0.45, veil: 0.12, am: 0.6, amHz: 0.8 });
      addTone(out, SR, 0, dur, loopFreq(1320, dur), { gain: 0.04, attack: 0, release: 0 });
      return normalizeLoop(out);
    },
    { loop: true },
  );
  t["robot.nest_deposit"] = recipe(
    "Nest deposit: a heavy padded thunk of a Bale landing, a little settle rattle and a soft low bell.",
    0.55,
    (_v, rng) => {
      const out = allocPcm(0.9, SR);
      thump(out, rng, 0, 68, 0.28, 0.95);
      for (let i = 0; i < 3; i++) click(out, rng, 0.14 + i * 0.05, 800 + i * 150, 0.15);
      chime(out, 0.18, mtof(60), 0.6, 0.25);
      return finish(out);
    },
  );
  t["robot.chute_loop"] = recipe(
    "Bale Chute: a slow rolling roller loop, low rumble plus a regular clack every 0.3 s as the Bale tumbles down the rollers.",
    0.4,
    (_v, rng) => {
      const dur = 1.2;
      const out = allocPcm(dur + 0.1, SR);
      addNoise(out, SR, rng, 0, dur + 0.1, { gain: 0.5, lpHz: 700, hpHz: 60, am: 0.4, amHz: 6 });
      for (let i = 0; i < 4; i++) thump(out, rng, 0.02 + i * 0.3, 110 + (i % 2) * 20, 0.08, 0.5);
      addTone(out, SR, 0, dur + 0.1, loopFreq(72, dur), { gain: 0.2, attack: 0, release: 0 });
      return finishLoop(out, 0.05);
    },
    { loop: true },
  );
  t["robot.state_blip"] = recipe(
    "Robot state-change blip: tiny soft two-note chirp (E5 then A5); the router shifts pitch per state class (working up, resting down).",
    0.3,
    () => {
      const out = allocPcm(0.25, SR);
      addTone(out, SR, 0, 0.08, mtof(76), { gain: 0.5, decay: 0.04, attack: 0.003, harmonics: [1, 0.2] });
      addTone(out, SR, 0.07, 0.12, mtof(81), { gain: 0.5, decay: 0.06, attack: 0.003, harmonics: [1, 0.2] });
      return finish(out);
    },
  );
  t["robot.molt"] = recipe(
    "Robot molt: a quick rising whirr, a bin-emptying hiss and two relaxed tick-clicks as the pads engage.",
    0.4,
    (_v, rng) => {
      const out = allocPcm(0.8, SR);
      addTone(out, SR, 0, 0.35, 200, { gain: 0.3, glideTo: 460, decay: 0.15, attack: 0.04 });
      addNoise(out, SR, rng, 0.1, 0.5, { gain: 0.5, lpHz: 3000, lpGlideTo: 700, hpHz: 300, attack: 0.05, decay: 0.25 });
      click(out, rng, 0.55, 1000, 0.3);
      click(out, rng, 0.65, 1200, 0.3);
      return finish(out);
    },
  );
  t["robot.nest_place"] = recipe(
    "Nest placed: two settling thunks and a woven creak, then a cheerful rising bell pair (D5 A5).",
    0.5,
    (_v, rng) => {
      const out = allocPcm(1.0, SR);
      thump(out, rng, 0, 80, 0.2, 0.8);
      thump(out, rng, 0.12, 95, 0.14, 0.5);
      addNoise(out, SR, rng, 0.05, 0.2, {
        gain: 0.15,
        lpHz: 1500,
        hpHz: 400,
        am: 0.8,
        amHz: 14,
        attack: 0.04,
        decay: 0.08,
      });
      chime(out, 0.28, mtof(74), 0.6, 0.3);
      chime(out, 0.38, mtof(81), 0.7, 0.28);
      return finish(out);
    },
  );
  t["robot.delivered"] = recipe(
    "Robot delivery sale: a small mechanical register tick and a gentle coin-bell pair (G6 C7); quieter and shorter than the Assay ka-ching.",
    0.4,
    (_v, rng) => {
      const out = allocPcm(0.8, SR);
      click(out, rng, 0, 1800, 0.35);
      chime(out, 0.05, mtof(91), 0.5, 0.3);
      chime(out, 0.12, mtof(96), 0.6, 0.25);
      return finish(out);
    },
  );
  t["robot.plot_start"] = recipe(
    "Robot starts a plot: a short rising double-chirp and a soft servo wind-up.",
    0.35,
    () => {
      const out = allocPcm(0.4, SR);
      addTone(out, SR, 0, 0.25, 260, { gain: 0.2, glideTo: 520, decay: 0.1, attack: 0.04 });
      addTone(out, SR, 0.05, 0.1, mtof(79), { gain: 0.4, decay: 0.05, attack: 0.003 });
      addTone(out, SR, 0.14, 0.12, mtof(84), { gain: 0.4, decay: 0.06, attack: 0.003 });
      return finish(out);
    },
  );

  // ---- Logistics and production ----
  t["logistics.rail_hum_loop"] = recipe(
    "Glide Rail hum: smooth magnetic whine (330 Hz stack) with a soft rolling shimmer and a far-off track thrum.",
    0.3,
    (_v, rng) => hum(2, 330, rng, { gain: 0.35, harm: [1, 0.25], veil: 0.1, am: 0.4, amHz: 5 }),
    { loop: true },
  );
  t["prod.puck_press"] = recipe(
    "Puck Former press: a hydraulic hiss, a deep heavy stamp (55 Hz) and a metallic cling as the Puck ejects.",
    0.55,
    (_v, rng) => {
      const out = allocPcm(0.9, SR);
      addNoise(out, SR, rng, 0, 0.25, { gain: 0.3, lpHz: 2200, hpHz: 500, attack: 0.08, decay: 0.08 });
      thump(out, rng, 0.2, 55, 0.3, 1);
      addTone(out, SR, 0.2, 0.4, 540, { gain: 0.18, decay: 0.15, harmonics: [1, 0.5, 0.2], attack: 0.001 });
      click(out, rng, 0.5, 900, 0.3);
      return finish(out);
    },
  );
  t["prod.gate_pulse_loop"] = recipe(
    "Field Gate pulse: soft sonar-like pulse every 1 s, a 440 Hz sine ping with a long decay over a quiet low bed.",
    0.3,
    (_v, rng) => {
      const dur = 2;
      const out = allocPcm(dur, SR);
      for (let i = 0; i < 2; i++)
        addTone(out, SR, i * 1.0, 0.9, 440, { gain: 0.5, decay: 0.3, attack: 0.01, harmonics: [1, 0.2] });
      addTone(out, SR, 0, dur, loopFreq(110, dur), { gain: 0.12, attack: 0, release: 0 });
      addNoise(out, SR, rng, 0, dur, { gain: 0.04, lpHz: 800, hpHz: 100 });
      return finishLoop(out, 0.03);
    },
    { loop: true },
  );
  t["prod.assay_scan"] = recipe(
    "Remote Assay scan: a bright sweeping sonar sweep up (laser-like but soft) ending in a confirm tick and a low bell.",
    0.45,
    (_v, rng) => {
      const out = allocPcm(1.2, SR);
      addTone(out, SR, 0, 0.7, 400, { gain: 0.3, glideTo: 2200, decay: 0.3, attack: 0.05, harmonics: [1, 0.2] });
      addNoise(out, SR, rng, 0, 0.7, { gain: 0.12, lpHz: 900, lpGlideTo: 4200, hpHz: 400, attack: 0.1, decay: 0.2 });
      click(out, rng, 0.75, 1600, 0.3);
      chime(out, 0.8, mtof(79), 0.35, 0.3);
      return finish(out);
    },
  );
  t["prod.kiln_loop"] = recipe(
    "Bead Kiln roar: warm low gas-burner roar (broadband noise through a 600 Hz lowpass) over a 70 Hz drone and crackle ticks; satisfying but not harsh.",
    0.45,
    (_v, rng) => {
      const dur = 2;
      const out = allocPcm(dur + 0.1, SR);
      addNoise(out, SR, rng, 0, dur + 0.1, { gain: 0.8, lpHz: 650, hpHz: 50, am: 0.45, amHz: 7 });
      addNoise(out, SR, rng, 0, dur + 0.1, { gain: 0.2, lpHz: 2600, hpHz: 900, am: 0.7, amHz: 13 });
      addTone(out, SR, 0, dur + 0.1, loopFreq(70, dur), { gain: 0.25, harmonics: [1, 0.5], attack: 0, release: 0 });
      for (let i = 0; i < 9; i++) click(out, rng, 0.07 + i * 0.21, 1800 + (i % 4) * 300, 0.07);
      return finishLoop(out, 0.1);
    },
    { loop: true },
  );
  t["prod.sinter_stamp"] = recipe(
    "Tile Sinterer stamp: a quick heated hiss, a flat solid 'ka-chunk' (90 Hz plus a mid clank) and a ceramic ting.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(0.7, SR);
      addNoise(out, SR, rng, 0, 0.12, { gain: 0.3, lpHz: 3000, hpHz: 800, attack: 0.03, decay: 0.05 });
      thump(out, rng, 0.12, 90, 0.18, 0.9);
      addTone(out, SR, 0.12, 0.2, 320, { gain: 0.25, decay: 0.07, harmonics: [1, 0.6, 0.3], attack: 0.001 });
      chime(out, 0.2, mtof(88), 0.4, 0.2);
      return finish(out);
    },
  );
  t["prod.sunfan_loop"] = recipe(
    "Sun Fan whir: smooth airy rotor whir, an 8 Hz blade-pass flutter on band noise over a faint 240 Hz motor tone.",
    0.35,
    (_v, rng) => {
      const dur = 1.6;
      const out = allocPcm(dur, SR);
      addNoise(out, SR, rng, 0, dur, { gain: 0.6, lpHz: 2400, hpHz: 500, am: 0.55, amHz: loopFreq(8, dur) });
      addTone(out, SR, 0, dur, loopFreq(240, dur), { gain: 0.25, harmonics: [1, 0.3], attack: 0, release: 0 });
      return normalizeLoop(out);
    },
    { loop: true },
  );
  t["prod.night_cell_loop"] = recipe(
    "Night Cell charging: soft rising-and-falling electrical glow, two close sines (392/395 Hz) beating at 3 Hz with a 1.25 s slow swell and sparkle ticks.",
    0.3,
    (_v, rng) => {
      const dur = 2.5;
      const out = allocPcm(dur, SR);
      addTone(out, SR, 0, dur, loopFreq(392, dur), { gain: 0.3, harmonics: [1, 0.25], attack: 0, release: 0 });
      addTone(out, SR, 0, dur, loopFreq(395, dur), { gain: 0.3, harmonics: [1, 0.25], attack: 0, release: 0 });
      addNoise(out, SR, rng, 0, dur, { gain: 0.08, lpHz: 5000, hpHz: 2000, am: 0.8, amHz: loopFreq(0.8, dur) });
      return normalizeLoop(out);
    },
    { loop: true },
  );
  t["power.pole_hum_loop"] = recipe(
    "Power pole hum: faint mains-style 100 Hz transformer buzz with a slight 200 Hz overtone; very quiet and steady.",
    0.22,
    (_v, rng) => hum(1.5, 100, rng, { gain: 0.4, harm: [1, 0.5, 0.2], veil: 0.04 }),
    { loop: true },
  );
  t["logistics.railshot_launch"] = recipe(
    "Railshot launch: a rising magnetic whine, a snapping crack, a long falling noise whoosh and a deep boom (45 Hz) under it; big but rounded.",
    0.65,
    (_v, rng) => {
      const out = allocPcm(2.4, SR);
      addTone(out, SR, 0, 0.6, 200, { gain: 0.25, glideTo: 1800, decay: 0.2, attack: 0.3 });
      click(out, rng, 0.62, 1200, 0.6);
      thump(out, rng, 0.62, 45, 0.7, 1);
      addNoise(out, SR, rng, 0.6, 1.6, { gain: 0.8, lpHz: 5000, lpGlideTo: 300, hpHz: 150, attack: 0.02, decay: 0.8 });
      return finish(out);
    },
  );

  // ---- Building ----
  t["build.place"] = recipe(
    "Piece placed: a solid clunk (95 Hz), a bolt-latch click and a soft confirming rising pair (C5 G5).",
    0.5,
    (_v, rng) => {
      const out = allocPcm(0.7, SR);
      thump(out, rng, 0, 95, 0.2, 0.9);
      click(out, rng, 0.07, 1100, 0.35);
      chime(out, 0.1, mtof(72), 0.4, 0.28);
      chime(out, 0.17, mtof(79), 0.5, 0.25);
      return finish(out);
    },
  );
  t["build.ghost_snap"] = recipe(
    "Ghost snap: a tiny soft magnetic tick (1500 Hz) with a faint 700 Hz thock; subtle UI feedback.",
    0.25,
    (_v, rng) => {
      const out = allocPcm(0.1, SR);
      click(out, rng, 0, 1500, 0.4);
      addTone(out, SR, 0, 0.05, 700, { gain: 0.25, decay: 0.02, attack: 0.001 });
      return finish(out);
    },
  );
  t["build.invalid"] = recipe(
    "Invalid placement: a short soft low double-buzz (A3 twice, muted square-ish stack), never harsh.",
    0.35,
    () => {
      const out = allocPcm(0.35, SR);
      for (let i = 0; i < 2; i++)
        addTone(out, SR, i * 0.14, 0.11, 220, {
          gain: 0.5,
          harmonics: [1, 0.3, 0.1],
          decay: 0.05,
          attack: 0.005,
          glideTo: 200,
        });
      return finish(out);
    },
  );
  t["build.remove"] = recipe(
    "Piece reclaimed: a latch release, a short falling whirr of the assembly gun and a dusty crumble, ending in a small refund tick.",
    0.45,
    (_v, rng) => {
      const out = allocPcm(0.8, SR);
      click(out, rng, 0, 1000, 0.4);
      addTone(out, SR, 0.04, 0.35, 520, { gain: 0.25, glideTo: 180, decay: 0.15, attack: 0.01 });
      addNoise(out, SR, rng, 0.08, 0.45, {
        gain: 0.5,
        lpHz: 2500,
        lpGlideTo: 600,
        hpHz: 200,
        attack: 0.04,
        decay: 0.2,
      });
      chime(out, 0.55, mtof(88), 0.2, 0.2);
      return finish(out);
    },
  );
  t["build.beam_loop"] = recipe(
    "Assembly Gun beam: warm focused energy stream, 520/780 Hz stack with a 12 Hz tremolo and a soft hiss; rate rises with progress.",
    0.4,
    (_v, rng) => {
      const dur = 1.2;
      const out = allocPcm(dur, SR);
      addTone(out, SR, 0, dur, loopFreq(520, dur), { gain: 0.3, harmonics: [1, 0.3, 0.1], attack: 0, release: 0 });
      addTone(out, SR, 0, dur, loopFreq(780, dur), { gain: 0.2, attack: 0, release: 0 });
      addNoise(out, SR, rng, 0, dur, { gain: 0.25, lpHz: 4200, hpHz: 1500, am: 0.6, amHz: loopFreq(12, dur) });
      return normalizeLoop(out);
    },
    { loop: true },
  );
  t["build.finish"] = recipe(
    "Finish applied: a gleaming wipe (rising noise sweep) into a satisfying three-note major flourish (E5 G#5 B5) and a soft polish ting.",
    0.5,
    (_v, rng) => {
      const out = allocPcm(1.1, SR);
      addNoise(out, SR, rng, 0, 0.35, { gain: 0.3, lpHz: 800, lpGlideTo: 5000, hpHz: 300, attack: 0.1, decay: 0.12 });
      for (const [i, n] of [76, 80, 83].entries()) chime(out, 0.2 + i * 0.09, mtof(n), 0.6, 0.32);
      chime(out, 0.5, mtof(100), 0.5, 0.15);
      return finish(out);
    },
  );
  t["build.gantry_step"] = recipe(
    "Gantry footstep: a hollow metal-grate step, a dull 130 Hz knock with a ringing 640 Hz grate rattle; variants alternate left and right.",
    0.4,
    (v, rng) => {
      const out = allocPcm(0.3, SR);
      thump(out, rng, 0, v === 0 ? 130 : 150, 0.08, 0.7);
      addTone(out, SR, 0, 0.2, v === 0 ? 640 : 720, {
        gain: 0.2,
        decay: 0.07,
        harmonics: [1, 0.5, 0.25],
        attack: 0.001,
      });
      for (let i = 0; i < 2; i++) click(out, rng, 0.02 + i * 0.03, 2000, 0.08);
      return finish(out);
    },
    { variants: 2 },
  );

  return t as Record<WorldCueId, CueRecipe>;
}
