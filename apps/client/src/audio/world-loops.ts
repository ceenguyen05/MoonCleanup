// Spatial world loops (robots, machines, power poles): the integrator reports the nearby sources each few frames and
// this pool keeps at most `maxSlots` loops running for the nearest ones, culling by the cue's own hearing range. Nothing
// here allocates per call (fixed slot arrays, a reused options object); sim state is never touched.

import type { CuePlayParams, LoopHandle, PlayOptions } from "./player";
import { cueDef, type CueKey } from "./cue-registry";
import { AudioGraph } from "./graph";
import type { AudioActions } from "./event-router";

/** One audible source reported by the integrator. `id` must be stable per entity (structure or robot id). */
export interface WorldLoopSource {
  readonly id: number;
  /** Loop cue to play (for example `robot.walk_loop`). Use `robotLoopCue` / `pieceLoopCue` to derive it. */
  readonly cue: CueKey;
  /** Metres from the listener. */
  readonly distanceM: number;
  /** Stereo position -1..1 (equal-power pan). */
  readonly pan: number;
  /** 0..1 activity (default 1): scales gain. */
  readonly level01?: number;
  /** Optional pitch offset (plover vs sandpiper, machine load). */
  readonly pitchSemitones?: number;
}

/** A robot as the integrator knows it: UI state code (sim robots/events.ts RS_*) and kind id. */
export interface RobotLoopState {
  readonly id: number;
  readonly kindId: string;
  /** 0 foraging, 1 flying, 2 inbound, 3 molting, 4 patch_picked_clean, 5 roost_brimming, 6 crop_full, 7 grounded, 8 resting. */
  readonly state: number;
  readonly distanceM: number;
  readonly pan: number;
}

/** A powered/working machine as the integrator knows it. `pieceId` is `piece.<id>`; `active` false silences it. */
export interface MachineLoopState {
  readonly id: number;
  readonly pieceId: string;
  readonly active: boolean;
  readonly distanceM: number;
  readonly pan: number;
  /** 0..1 power satisfaction or throughput (default 1). */
  readonly level01?: number;
}

/** Loop cue for a robot, or null when its state is silent. */
export function robotLoopCue(kindId: string, state: number): CueKey | null {
  if (state === 0 && !kindId.includes("albatross")) return "robot.walk_loop"; // foraging on foot
  if (state === 1 || state === 2) return kindId.includes("albatross") ? "robot.flap_loop" : null;
  return null;
}

/** Loop cue of a machine piece, or null when it has no loop. */
export function pieceLoopCue(pieceId: string): CueKey | null {
  if (pieceId.includes("roost")) return "robot.roost_hum_loop";
  if (pieceId.includes("chute")) return "robot.chute_loop";
  if (pieceId.includes("glide_rail") || pieceId.includes("rail_")) return "logistics.rail_hum_loop";
  if (pieceId.includes("field_gate")) return "prod.gate_pulse_loop";
  if (pieceId.includes("bead_kiln")) return "prod.kiln_loop";
  if (pieceId.includes("sun_fan")) return "prod.sunfan_loop";
  if (pieceId.includes("night_cell")) return "prod.night_cell_loop";
  if (pieceId.includes("pole") || pieceId.includes("pylon")) return "power.pole_hum_loop";
  return null;
}

interface Slot {
  key: number; // id of the source it plays, -1 free
  cue: CueKey;
  handle: LoopHandle | null;
  distanceM: number;
  seen: boolean;
}

/** One group of spatial loops (the robot group and the machine group each get their own so a quiet one never starves the other). */
export class WorldLoopGroup {
  private readonly slots: Slot[] = [];
  private readonly params = { pitchSemitones: 0, gain: 1 };
  private readonly opts = { gain: 1, pan: 0, distanceM: 0, other: true };

  constructor(
    private readonly a: AudioActions,
    private readonly maxSlots: number,
    private readonly groupGain: number,
  ) {
    for (let i = 0; i < maxSlots; i++)
      this.slots.push({ key: -1, cue: "robot.walk_loop", handle: null, distanceM: 0, seen: false });
  }

  get activeCount(): number {
    let n = 0;
    for (const s of this.slots) if (s.key >= 0 && s.handle !== null) n++;
    return n;
  }

  /** Begin a report pass: call `offer` for each source then `end()`. */
  begin(): void {
    for (const s of this.slots) s.seen = false;
  }

  offer(id: number, cue: CueKey, distanceM: number, pan: number, level01: number, pitchSemitones: number): void {
    const range = AudioGraph.rangeOf(cueDef(cue).channel, cueDef(cue).maxDistanceM);
    if ((range !== null && !(distanceM < range)) || level01 <= 0.01) return; // culled: out of earshot or silent
    let slot: Slot | null = null;
    let free: Slot | null = null;
    let farthest: Slot | null = null;
    for (const s of this.slots) {
      if (s.key === id && s.cue === cue) {
        slot = s;
        break;
      }
      if (s.key < 0 || (s.handle !== null && !this.a.isAlive(s.handle))) free ??= s;
      else if (!s.seen && (farthest === null || s.distanceM > farthest.distanceM)) farthest = s;
    }
    if (slot === null) {
      const take = free ?? (farthest !== null && farthest.distanceM > distanceM ? farthest : null);
      if (take === null) return;
      if (take.handle !== null) this.a.stopLoop(take.handle, 0.15);
      take.handle = null;
      take.key = id;
      take.cue = cue;
      slot = take;
    }
    slot.seen = true;
    slot.distanceM = distanceM;
    const o = this.opts;
    o.gain = this.groupGain * level01;
    o.pan = pan;
    o.distanceM = distanceM;
    this.params.pitchSemitones = pitchSemitones;
    if (slot.handle !== null && this.a.isAlive(slot.handle))
      this.a.updateLoop(slot.handle, cue, this.params as CuePlayParams, o as PlayOptions);
    else slot.handle = this.a.startLoop(cue, this.params as CuePlayParams, o as PlayOptions);
  }

  /** End of the pass: loops whose source was not offered fade out. */
  end(): void {
    for (const s of this.slots) {
      if (s.key >= 0 && !s.seen) this.release(s);
    }
  }

  stopAll(fadeS = 0.2): void {
    for (const s of this.slots) {
      if (s.handle !== null) this.a.stopLoop(s.handle, fadeS);
      s.handle = null;
      s.key = -1;
    }
  }

  private release(s: Slot): void {
    if (s.handle !== null) this.a.stopLoop(s.handle, 0.3);
    s.handle = null;
    s.key = -1;
  }
}
