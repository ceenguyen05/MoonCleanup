// @contract audio/cues-ext v1.2 (additive, folded into AudioCueId / AUDIO_CUE_IDS / AUDIO_CUE_DEFS by ./cues)
// @consumers apps/client/src/audio (cue-registry, cues-world, recipes, voice manager, buffer store, event router),
//   tools/audio-pack (one manifest entry per id)
//
// Cue ids that the audio module first synthesised under local registries (the `ExtCueId` list, the five v2 vehicle
// recipes and the 29 `WORLD_CUE_IDS` of robots, logistics, production and building). They are now part of the shared
// `AudioCueId`: `AudioCueParamMap` extends `AudioCueParamMapExt`, `AUDIO_CUE_DEFS` spreads `AUDIO_CUE_DEFS_EXT` and
// `AUDIO_CUE_IDS` ends with `AUDIO_CUE_IDS_EXT`. `AUDIO_CUE_IDS_CORE` / `AudioCueIdCore` are the original v1 ids, for
// code that has a recipe table keyed by exactly those (apps/client/src/audio/recipes.ts).
//
// Parameters are all optional hints (loose superset used by the client's cue-params); `unknown` = none. Rows keep the
// bus/channel/priority/voice/distance values the client registries used, so playback does not change.
//
// Type-only import of ./cues (AudioCueDef) keeps this file free of a runtime import cycle.

import type { AudioBus, AudioChannel, AudioCueDef, AudioCueKind } from "./cues";

/** Parameters of the extension cues; every field is optional. */
export interface AudioCueParamMapExt {
  // Tools
  "tool.rake_loop": { readonly speed01?: number; readonly grime01?: number; readonly dry?: boolean };
  "tool.curtain_loop": { readonly speed01?: number; readonly grime01?: number; readonly dry?: boolean };
  // Hop Pack
  "hop.burst": unknown;
  "hop.land_plume": { readonly impact01?: number };
  // Suit gear
  "suit.ballast_on": unknown;
  "suit.ballast_off": unknown;
  "suit.visor_on": unknown;
  "suit.visor_off": unknown;
  // Suit power warnings (M4-07): soft two-tone chime (low), descending tone (brownout), rising tone (restored)
  "suit.power_low": unknown;
  "suit.power_brownout": unknown;
  "suit.power_restored": unknown;
  // Relay Pad and Outpost Recall
  "travel.charge_loop": unknown;
  "travel.recall_loop": unknown;
  "travel.whoosh": unknown;
  "travel.arrive": unknown;
  "travel.cancel": unknown;
  // Survey, stray cargo, promotions
  "survey.scan_tick": unknown;
  "survey.complete": unknown;
  "cargo.stray_pickup": unknown;
  "ui.promo_purchase": unknown;
  // Vehicles
  /** Variant by `kindId`: Carryall (default), Bulldust, Behemoth. */
  "vehicle.horn": { readonly kindId?: string };
  "vehicle.carryall_loop": { readonly speed01?: number; readonly load01?: number };
  "vehicle.bulldust_blade": { readonly speed01?: number; readonly load01?: number };
  "vehicle.behemoth_loop": { readonly speed01?: number; readonly load01?: number };
  "vehicle.hopper_dump": unknown;
  "vehicle.cargo_load": unknown;
  // Robots
  "robot.walk_loop": unknown;
  "robot.hop_burst": unknown;
  "robot.flap_loop": unknown;
  "robot.land": unknown;
  "robot.roost_hum_loop": unknown;
  "robot.nest_deposit": unknown;
  "robot.chute_loop": unknown;
  "robot.state_blip": unknown;
  "robot.molt": unknown;
  "robot.nest_place": unknown;
  "robot.delivered": unknown;
  "robot.plot_start": unknown;
  // Logistics and production
  "logistics.rail_hum_loop": unknown;
  "prod.puck_press": unknown;
  "prod.gate_pulse_loop": unknown;
  "prod.assay_scan": unknown;
  "prod.kiln_loop": unknown;
  "prod.sinter_stamp": unknown;
  "prod.sunfan_loop": unknown;
  "prod.night_cell_loop": unknown;
  "power.pole_hum_loop": unknown;
  "logistics.railshot_launch": unknown;
  // Building
  "build.place": unknown;
  "build.ghost_snap": unknown;
  "build.invalid": unknown;
  "build.remove": unknown;
  "build.beam_loop": unknown;
  "build.finish": unknown;
  /** `intensity01 > 0.5` selects the heavy variant. */
  "build.gantry_step": { readonly intensity01?: number };
  // Custom progression (dedicated cues; all UI bus, never spatial)
  "progression.review_seal": unknown;
  /** `step01` raises the pitch with the goal index (0 first goal .. 1 last). */
  "progression.docket_goal": { readonly step01?: number };
  "progression.docket_done": unknown;
  /** `level01` raises the pitch with Tenure level (0..1). */
  "progression.tenure_up": { readonly level01?: number };
  "progression.commendation": unknown;
  "progression.work_front_set": unknown;
  "progression.core_sample": unknown;
  "progression.walkthrough": unknown;
  "progression.brief_done": unknown;
  "progression.closing_bonus": unknown;
  /** `tier01` raises the pitch with the Monument tier built (0 first .. 1 last). */
  "progression.monument_tier": { readonly tier01?: number };
  // Carryall Convoy (world bus, non-spatial; `pitchSemitones` distinguishes record start / recorded)
  "convoy.record": unknown;
  "convoy.depart": unknown;
  "convoy.dock": unknown;
  // Break Room (Puck Toss, Notice Board): `tier01` raises the pitch with the ring hit / medal won (0 miss .. 1 bull / gold)
  "puck_toss.throw": unknown;
  "puck_toss.land": { readonly tier01?: number };
  "puck_toss.finish": { readonly tier01?: number };
  "notice.post": unknown;
  // Brightside FM: a short non-diegetic tuning blip on a radio track change (captioned)
  "music.radio_tune": unknown;
}

export type AudioCueIdExt = keyof AudioCueParamMapExt;

/** The extension cue ids, each exactly once. */
export const AUDIO_CUE_IDS_EXT = [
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
  "vehicle.carryall_loop",
  "vehicle.bulldust_blade",
  "vehicle.behemoth_loop",
  "vehicle.hopper_dump",
  "vehicle.cargo_load",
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
  "build.place",
  "build.ghost_snap",
  "build.invalid",
  "build.remove",
  "build.beam_loop",
  "build.finish",
  "build.gantry_step",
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
] as const satisfies readonly AudioCueIdExt[];

function def(
  bus: AudioBus,
  channel: AudioChannel,
  kind: AudioCueKind,
  priority: number,
  maxVoices: number,
  cooldownMs: number,
  maxDistanceM: number | null,
): AudioCueDef {
  return { bus, channel, kind, priority, maxVoices, cooldownMs, maxDistanceM };
}

/** Playback rules of the extension cues (values carried over from the client registries). */
export const AUDIO_CUE_DEFS_EXT: Readonly<Record<AudioCueIdExt, AudioCueDef>> = {
  // Tools
  "tool.rake_loop": def("tools", "contact", "loop", 3, 5, 0, 25),
  "tool.curtain_loop": def("tools", "contact", "loop", 3, 5, 0, 25),
  // Hop Pack
  "hop.burst": def("foley", "suit", "oneshot", 3, 2, 120, 25),
  "hop.land_plume": def("foley", "contact", "oneshot", 3, 2, 120, 25),
  // Suit gear
  "suit.ballast_on": def("foley", "suit", "oneshot", 3, 1, 150, null),
  "suit.ballast_off": def("foley", "suit", "oneshot", 3, 1, 150, null),
  "suit.visor_on": def("foley", "suit", "oneshot", 3, 1, 150, null),
  "suit.visor_off": def("foley", "suit", "oneshot", 3, 1, 150, null),
  "suit.power_low": def("ui", "ui", "oneshot", 2, 1, 600, null),
  "suit.power_brownout": def("ui", "ui", "oneshot", 2, 1, 600, null),
  "suit.power_restored": def("ui", "ui", "oneshot", 2, 1, 600, null),
  // Travel
  "travel.charge_loop": def("world", "suit", "loop", 5, 1, 0, null),
  "travel.recall_loop": def("world", "suit", "loop", 5, 1, 0, null),
  "travel.whoosh": def("world", "suit", "oneshot", 5, 2, 200, null),
  "travel.arrive": def("world", "suit", "oneshot", 5, 2, 200, null),
  "travel.cancel": def("world", "suit", "oneshot", 5, 1, 200, null),
  // Survey, stray cargo, promotions
  "survey.scan_tick": def("world", "suit", "oneshot", 5, 2, 40, null),
  "survey.complete": def("world", "suit", "oneshot", 5, 1, 300, null),
  "cargo.stray_pickup": def("world", "contact", "oneshot", 5, 2, 150, 60),
  "ui.promo_purchase": def("ui", "ui", "oneshot", 2, 2, 100, null),
  // Vehicles
  "vehicle.horn": def("vehicles", "contact", "oneshot", 4, 2, 200, 200),
  "vehicle.carryall_loop": def("vehicles", "ground", "loop", 4, 4, 0, 120),
  "vehicle.bulldust_blade": def("vehicles", "ground", "loop", 4, 4, 0, 120),
  "vehicle.behemoth_loop": def("vehicles", "ground", "loop", 4, 4, 0, 200),
  "vehicle.hopper_dump": def("vehicles", "ground", "oneshot", 6, 6, 0, 60),
  "vehicle.cargo_load": def("vehicles", "ground", "oneshot", 6, 6, 0, 60),
  // Robots
  "robot.walk_loop": def("robots", "ground", "loop", 4, 4, 0, 30),
  "robot.hop_burst": def("robots", "relay", "oneshot", 4, 3, 100, 40),
  "robot.flap_loop": def("robots", "relay", "loop", 4, 3, 0, 40),
  "robot.land": def("robots", "ground", "oneshot", 4, 3, 100, 35),
  "robot.roost_hum_loop": def("robots", "relay", "loop", 4, 3, 0, 28),
  "robot.nest_deposit": def("robots", "ground", "oneshot", 4, 3, 100, 35),
  "robot.chute_loop": def("robots", "ground", "loop", 4, 2, 0, 25),
  "robot.state_blip": def("robots", "relay", "oneshot", 4, 3, 80, 40),
  "robot.molt": def("robots", "relay", "oneshot", 4, 3, 150, 30),
  "robot.nest_place": def("robots", "ground", "oneshot", 4, 2, 150, null),
  "robot.delivered": def("world", "relay", "oneshot", 5, 2, 200, null),
  "robot.plot_start": def("robots", "relay", "oneshot", 4, 2, 200, 40),
  // Logistics and production (spatial loops carry a short range so distance culling frees voices early)
  "logistics.rail_hum_loop": def("world", "ground", "loop", 3, 3, 0, 25),
  "prod.puck_press": def("world", "ground", "oneshot", 4, 3, 120, 30),
  "prod.gate_pulse_loop": def("world", "relay", "loop", 3, 2, 0, 25),
  "prod.assay_scan": def("world", "relay", "oneshot", 4, 2, 150, 30),
  "prod.kiln_loop": def("world", "ground", "loop", 4, 2, 0, 30),
  "prod.sinter_stamp": def("world", "ground", "oneshot", 4, 3, 120, 30),
  "prod.sunfan_loop": def("world", "relay", "loop", 3, 2, 0, 25),
  "prod.night_cell_loop": def("world", "relay", "loop", 3, 2, 0, 22),
  "power.pole_hum_loop": def("world", "relay", "loop", 2, 3, 0, 18),
  "logistics.railshot_launch": def("world", "ground", "oneshot", 5, 2, 250, 150),
  // Building
  "build.place": def("foley", "contact", "oneshot", 5, 3, 80, 60),
  "build.ghost_snap": def("ui", "ui", "oneshot", 2, 1, 60, null),
  "build.invalid": def("ui", "ui", "oneshot", 2, 1, 150, null),
  "build.remove": def("foley", "contact", "oneshot", 5, 2, 100, 60),
  "build.beam_loop": def("tools", "contact", "loop", 5, 2, 0, 40),
  "build.finish": def("foley", "contact", "oneshot", 5, 2, 150, 60),
  "build.gantry_step": def("foley", "contact", "oneshot", 3, 2, 90, 25),
  // Custom progression (UI bus; priority 2 like the other reward cues)
  "progression.review_seal": def("ui", "ui", "oneshot", 2, 1, 400, null),
  "progression.docket_goal": def("ui", "ui", "oneshot", 2, 2, 150, null),
  "progression.docket_done": def("ui", "ui", "oneshot", 2, 1, 400, null),
  "progression.tenure_up": def("ui", "ui", "oneshot", 2, 1, 400, null),
  "progression.commendation": def("ui", "ui", "oneshot", 2, 2, 200, null),
  "progression.work_front_set": def("ui", "ui", "oneshot", 2, 1, 150, null),
  "progression.core_sample": def("ui", "ui", "oneshot", 2, 2, 200, null),
  "progression.walkthrough": def("ui", "ui", "oneshot", 2, 1, 600, null),
  "progression.brief_done": def("ui", "ui", "oneshot", 2, 2, 300, null),
  "progression.closing_bonus": def("ui", "ui", "oneshot", 2, 1, 600, null),
  "progression.monument_tier": def("ui", "ui", "oneshot", 2, 1, 600, null),
  // Carryall Convoy
  "convoy.record": def("world", "suit", "oneshot", 4, 2, 150, null),
  "convoy.depart": def("world", "suit", "oneshot", 4, 2, 300, null),
  "convoy.dock": def("world", "ground", "oneshot", 4, 2, 300, null),
  // Break Room
  "puck_toss.throw": def("world", "suit", "oneshot", 4, 2, 120, null),
  "puck_toss.land": def("world", "ground", "oneshot", 4, 2, 120, null),
  "puck_toss.finish": def("ui", "ui", "oneshot", 2, 1, 400, null),
  "notice.post": def("ui", "ui", "oneshot", 2, 1, 200, null),
  "music.radio_tune": def("ui", "ui", "oneshot", 1, 1, 400, null),
};
