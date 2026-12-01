// Public surface of the audio module. The composition root imports `AudioModule` and `browserEnv` from here.

export { AudioModule, browserEnv, CAPTION_CUES, type AudioEnv, type AudioModuleOptions } from "./module";
export { CAPTION_TEXT } from "./captions";
export { AudioGraph, distanceGain, dbToLin, BUS_SLIDER, GROUND_MUFFLE_HZ, PANEL_MUFFLE_HZ } from "./graph";
export { VoiceManager } from "./voice-manager";
export { CuePlayer, type PlayOptions, type LoopHandle } from "./player";
export { EventRouter, type AudioActions } from "./event-router";
export { MusicDirector } from "./music";
export { MoodController } from "./music-mood";
export { RadioPlayer } from "./radio";
export { getMusicApi, type MusicApi, type RadioApi, type RadioNowPlaying } from "./music-api";
export { CUE_RECIPES } from "./recipes";
export type { AContext } from "./webaudio-types";
export { cueDef, cueRecipe, driveLoopFor, EXT_CUE_IDS, type CueKey, type ExtCueId } from "./cue-registry";
export { WORLD_CUE_IDS, type WorldCueId } from "./cues-world";
export {
  pieceLoopCue,
  robotLoopCue,
  type MachineLoopState,
  type RobotLoopState,
  type WorldLoopSource,
} from "./world-loops";
