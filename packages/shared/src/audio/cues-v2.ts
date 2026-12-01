// @contract audio/cues-v2 v2-draft (M2-W0-T02, additive)
// @consumers apps/client/src/audio (recipes, voice manager, event router), tools/audio-pack
//
// v2 cue ids that still have no recipe. Kept OUT of AudioCueId until the audio module synthesises them (add, migrate,
// remove). The five vehicle recipes and `build.place` moved into AudioCueId via ./cues-ext (v1.2). AUDIO_EVENT_CUES_V2
// wires the v2 events to these cues and to the folded ones.

import type { EventName } from "../events";
import type { AudioCueDef, AudioCueId } from "./cues";

export const AUDIO_CUE_IDS_V2 = [
  "build.ghost_tick",
  "build.reclaim",
  "build.reject",
  "robot.albatross_wing",
  "robot.bale_drop",
  "robot.resite",
  "rail.glide_loop",
  "rail.item_arrive",
  "machine.kiln_hum",
  "machine.sinter_hum",
  "machine.output",
  "machine.stall",
  "power.online",
  "power.brownout",
  "travel.teleport",
  "chat.ping",
  "chat.marker",
  "vote.open",
  "vote.resolve",
  "music.stinger_contract",
] as const;
export type AudioCueIdV2 = (typeof AUDIO_CUE_IDS_V2)[number];

function cue(
  bus: AudioCueDef["bus"],
  kind: AudioCueDef["kind"],
  priority: number,
  maxDistanceM: number | null,
): AudioCueDef {
  return {
    bus,
    channel: bus === "ui" ? "ui" : bus === "music" ? "music" : "ground",
    kind,
    priority,
    maxVoices: kind === "loop" ? 4 : 6,
    cooldownMs: 0,
    maxDistanceM,
  };
}

export const AUDIO_CUE_DEFS_V2: Readonly<Record<AudioCueIdV2, AudioCueDef>> = {
  "build.ghost_tick": cue("ui", "oneshot", 2, null),
  "build.reclaim": cue("world", "oneshot", 5, 60),
  "build.reject": cue("ui", "oneshot", 2, null),
  "robot.albatross_wing": cue("robots", "loop", 8, 120),
  "robot.bale_drop": cue("robots", "oneshot", 8, 60),
  "robot.resite": cue("robots", "oneshot", 8, 60),
  "rail.glide_loop": cue("world", "loop", 9, 40),
  "rail.item_arrive": cue("world", "oneshot", 9, 40),
  "machine.kiln_hum": cue("world", "loop", 9, 40),
  "machine.sinter_hum": cue("world", "loop", 9, 40),
  "machine.output": cue("world", "oneshot", 9, 40),
  "machine.stall": cue("world", "oneshot", 9, 40),
  "power.online": cue("ui", "oneshot", 2, null),
  "power.brownout": cue("ui", "oneshot", 2, null),
  "travel.teleport": cue("world", "oneshot", 5, null),
  "chat.ping": cue("ui", "oneshot", 2, null),
  "chat.marker": cue("ui", "oneshot", 2, null),
  "vote.open": cue("ui", "oneshot", 2, null),
  "vote.resolve": cue("ui", "oneshot", 2, null),
  "music.stinger_contract": cue("music", "stinger", 5, null),
};

export const AUDIO_EVENT_CUES_V2 = {
  "structure.placed": ["build.place"],
  "structure.reclaimed": ["build.reclaim"],
  "build.rejected": ["build.reject"],
  "vehicle.cargo_changed": ["vehicle.cargo_load"],
  "vehicle.hopper_dumped": ["vehicle.hopper_dump"],
  "robot.bale_dropped": ["robot.bale_drop"],
  "robot.roost_resited": ["robot.resite"],
  "rail.item_delivered": ["rail.item_arrive"],
  "machine.output": ["machine.output"],
  "machine.state_changed": ["machine.stall"],
  "power.grid_changed": ["power.online", "power.brownout"],
  "teleport.completed": ["travel.teleport"],
  "chat.quick": ["chat.ping"],
  "marker.pinged": ["chat.marker"],
  "vote.kick_state": ["vote.open", "vote.resolve"],
  "contract.fulfilled": ["music.stinger_contract"],
} as const satisfies { readonly [E in EventName]?: readonly (AudioCueIdV2 | AudioCueId)[] };
