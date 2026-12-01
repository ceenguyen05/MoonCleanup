// Event-to-cue wiring: subscribes to exactly the events of shared/audio/cues.ts AUDIO_EVENT_CUES and turns each payload
// into cue plays, loop updates, music state and ducking, through the small `AudioActions` interface (so tests can use a
// recording fake). Events are notifications: nothing here reads or mutates sim state; the only outside reads are the
// player's own slot and the clock, supplied by the module.

import {
  AUDIO_EVENT_CUES,
  AUDIO_OTHERS_TOOLS_INDIVIDUAL_MAX,
  AUDIO_STAMP_STREAK_WINDOW_S,
  type AudioPlacement,
  type AudioSurface,
  type DayPhase,
  type DotContour,
  type EventBus,
  type EventMap,
  type Unsubscribe,
} from "@moon-cleanup/shared";
import type { CuePlayParams, LoopHandle, PlayOptions } from "./player";
import type { DuckReason } from "./ducking";
import { driveLoopFor, type CueKey } from "./cue-registry";
import { hashString } from "./dsp";
import {
  WorldLoopGroup,
  pieceLoopCue,
  robotLoopCue,
  type MachineLoopState,
  type RobotLoopState,
  type WorldLoopSource,
} from "./world-loops";

/** Micrometeor cue params (shared constants: the play path allocates nothing). */
const SHOWER_START_PARAMS: CuePlayParams = { gain: 0.55, pitchSemitones: -3 };
const OWN_IMPACT_PARAMS: CuePlayParams = { gain: 1.2, pitchSemitones: 2 };

export interface AudioActions {
  play(id: CueKey, params: CuePlayParams, opts?: PlayOptions): boolean;
  startLoop(id: CueKey, params: CuePlayParams, opts?: PlayOptions): LoopHandle | null;
  updateLoop(h: LoopHandle, id: CueKey, params: CuePlayParams, opts?: PlayOptions): void;
  stopLoop(h: LoopHandle, fadeS?: number): void;
  isAlive(h: LoopHandle): boolean;
  setAirborne(airborne: boolean): void;
  setMusicPhase(phase: DayPhase): void;
  musicActivity(nowS: number): void;
  musicMelody(on: boolean): void;
  /** The local player boards or leaves a vehicle (convoy mood). Optional so older mocks stay valid. */
  musicVehicle?(on: boolean): void;
  /** A review or ending beat for `durationS` seconds (review mood). */
  musicReview?(durationS: number): void;
  duckPulse(reason: DuckReason, durationS: number): void;
  setDuckFlag(reason: DuckReason, on: boolean): void;
  /** Slot of the local player (the audio listener). */
  mySlot(): number;
  nowS(): number;
  /** Accessibility: sum the master bus to mono (`audio.settings`). */
  setMono(mono: boolean): void;
  /** Accessibility: sound captions on or off (`audio.settings`). */
  setCaptions(on: boolean): void;
}

/** Events the router handles beyond AUDIO_EVENT_CUES (events/gameplay v1.1; the shared table gets them next wave). */
export const AUDIO_EXTRA_EVENTS = ["avatar.stepped", "vehicle.motion", "audio.cue", "audio.settings"] as const;

/**
 * Sim world events (not in the shared EventMap yet) the router also listens to: Outpost travel, exploration and the
 * v2 hopper unload. Payload shapes are the minimal fields read here (see sim world-travel/events.ts, exploration/events.ts).
 */
export const AUDIO_WORLD_EVENTS = [
  "suit.warning",
  "hazard.shower",
  "hazard.impact",
  "travel.started",
  "travel.cancelled",
  "travel.arrived",
  "outpost.visited",
  "survey.scanned",
  "stray_cargo.found",
  "vehicle.hopper_dumped",
  "structure.placed",
  "structure.reclaimed",
  "build.rejected",
  "robot.nest_placed",
  "robot.molted",
  "robot.delivered",
  "robot.plot_started",
  "robot.bale_dropped",
  "robot.upgraded",
  "robot.roost_resited",
  "machine.state_changed",
  "machine.output",
  "rail.item_delivered",
  "power.grid_changed",
  // Custom progression (gameplay-v2). Cue ids are reused from the existing set with pitch/delay variation until
  // contracts adds dedicated `progression.*` ids (see the audio report).
  "review.sealed",
  "brief.progress",
  "flight_plan.bought",
  "refit.bought",
  "grade.bought",
  "work_front.changed",
  "core_sample.found",
  "remote_assay.started",
  "remote_assay.completed",
  "docket.goal_done",
  "docket.completed",
  "tenure.level_up",
  "commendations.awarded",
  "commendations.spent",
  "cert.equipped",
  "final_walkthrough.beacons",
  "brief.completed",
  "closing_bonus.paid",
  "monument.tier_built",
  // Carryall Convoy, Renewal, Beacon, Benefit (gameplay-v2 / gameplay-meta)
  "convoy.recording",
  "convoy.recorded",
  "convoy.cleared",
  "convoy.started",
  "convoy.stopped",
  "convoy.arrived",
  "renewal.started",
  "renewal.cancelled",
  "renewal.ready",
  "beacon.changed",
  "benefit.applied",
  // Break Room (Puck Toss, Notice Board): own tosses are full, other Custodians' are soft.
  "puck_toss.thrown",
  "puck_toss.landed",
  "puck_toss.finished",
  "notice.posted",
] as const;

/** Minimal payload fields read from the custom-progression events (see shared events/gameplay-v2.ts). */
interface ProgressionPayload {
  readonly actorSlot?: number | null;
  readonly progress?: number;
  readonly amount?: number;
  readonly level?: number;
  readonly grade?: number;
  readonly beaconIndex?: number | null;
  readonly valueLm?: number;
  readonly bonusLm?: number;
  readonly index?: number;
  readonly equipped?: boolean;
  readonly kind?: string;
}

interface TravelStartedPayload {
  readonly actorSlot: number;
  readonly mode: "relay" | "recall";
  readonly durationS: number;
}
interface TravelCancelledPayload {
  readonly actorSlot: number;
}
interface TravelArrivedPayload {
  readonly actorSlot: number;
  readonly mode: "relay" | "recall";
}
interface SlotPayload {
  readonly actorSlot?: number | null;
  readonly size?: string;
  readonly kindId?: string;
}

interface BuildPayload {
  readonly actorSlot?: number | null;
  readonly pieceId?: string | null;
}
interface MachineStatePayload {
  readonly structureId?: number;
  readonly pieceId?: string;
  readonly state?: string;
  readonly previous?: string;
}
interface MachineOutputPayload {
  readonly structureId?: number;
  readonly materialId?: string;
}
interface RobotEventPayload {
  readonly actorSlot?: number | null;
  readonly uplink?: boolean;
  readonly chute?: boolean;
  readonly grams?: number;
}

/** Robot state class pitch (semitones) for the state-change blip: working up, resting down. */
const ROBOT_BLIP_SEMIS = [2, 2, 2, 0, 5, 5, 5, -5, -3];
/** Seconds without a loop report before the world loops fade out (the integrator stopped calling). */
const WORLD_LOOP_STALE_S = 1.5;
const MAX_ROBOT_LOOPS = 4;
const MAX_MACHINE_LOOPS = 4;
const MAX_OTHER_VEHICLES = 4;
const VEHICLE_IDLE_S = 0.6;

interface OtherVehicle {
  id: string | null;
  handle: LoopHandle | null;
  lastS: number;
  cue: CueKey;
}

/** A sale at or above this many Lumens plays the big ka-ching (tunable; the economy lives in game-data). */
export const BIG_SALE_LM = 250;
/** Fall speed (m/s) mapped to impact01 = 1. */
export const LAND_IMPACT_FULL_MPS = 6;
/** Seconds without a stroke / dust event before the matching loop fades out. */
export const SWEEP_IDLE_S = 0.2;
export const HISS_IDLE_S = 0.45;
export const POUR_MAX_S = 6;
const OTHERS_GAIN = 0.5;
/** Shared options for another player's sound without a position (no per-event allocation). */
const OTHERS_OPTS: PlayOptions = { gain: OTHERS_GAIN, other: true };
/** Another player's door sound with no known position: quiet, at the listener. */
const OTHERS_QUIET_OPTS: PlayOptions = { gain: OTHERS_GAIN * 0.5, other: true };
const MAX_SLOTS = 8;
const STAMP_RING = 16;
/** Alert duck: length, minimum gap between pulses, and the grid satisfaction below which a brownout counts. */
const ALERT_DUCK_S = 2.2;
const ALERT_COOLDOWN_S = 12;
const ALERT_SATISFACTION_01 = 0.5;

type Handlers = { [E in keyof typeof AUDIO_EVENT_CUES]: (p: EventMap[E]) => void };

interface LoopState {
  handle: LoopHandle | null;
  lastS: number;
  value: number;
  cue?: CueKey;
}

export class EventRouter {
  private readonly sweep: LoopState[] = [];
  private readonly lastFill = new Float32Array(MAX_SLOTS);
  private readonly hiss: LoopState = { handle: null, lastS: 0, value: 0 };
  private readonly pour: LoopState = { handle: null, lastS: 0, value: 0 };
  private readonly drive: LoopState = { handle: null, lastS: 0, value: 0 };
  private readonly breathing: LoopState = { handle: null, lastS: 0, value: 0 };
  private readonly stampTimes = new Float64Array(STAMP_RING).fill(-1e9);
  private stampHead = 0;
  private readonly saleTimes = new Float64Array(STAMP_RING).fill(-1e9);
  private saleHead = 0;
  private effort = 0;
  private lastAlertS = -1e9;
  private readonly travel = {
    handle: null as LoopHandle | null,
    cue: "travel.charge_loop" as CueKey,
    startS: 0,
    durS: 1,
    last: -1,
  };
  private readonly travelParams = { pitchSemitones: 0, gain: 1 };
  private readonly scanParams = { pitchSemitones: 0 };
  private readonly landParams = { impact01: 0.5 };
  private readonly hornParams = { kindId: "" };
  private driveCue: CueKey = "vehicle.drive_loop";
  private nightApplied = 0;
  private nightness = 0;
  private suitBed: LoopHandle | null = null;
  private unsubs: Unsubscribe[] = [];
  private readonly otherVehicles: OtherVehicle[] = [];
  private ownWork: LoopHandle | null = null;
  /** Last placement seen on another vehicle's `vehicle.motion` (for that vehicle's door sounds). */
  private lastPlacedVehicle: string | null = null;
  private lastPan = 0;
  private lastDistanceM = 0;
  private readonly robotLoops: WorldLoopGroup;
  private readonly machineLoops: WorldLoopGroup;
  private robotLoopsS = -1e9;
  private machineLoopsS = -1e9;
  private beam: LoopHandle | null = null;
  private readonly beamParams = { pitchSemitones: 0, gain: 1 };
  private gantryAlt = 0;
  private readonly gantryParams = { intensity01: 0, gain: 1 };
  private readonly blipParams = { pitchSemitones: 0 };
  /** Reused pitch params for the progression cues (consumed synchronously by the player). */
  private readonly pp = { pitchSemitones: 0 };
  /** Reused params for the progression cues with a 0..1 step or level (no per-event allocation). */
  private readonly pg: { step01: number; level01: number; tier01?: number } = { step01: 0, level01: 0 };
  /** Reused for placed (other-player) sounds; consumed synchronously by the player, never kept. */
  private readonly placed = { gain: OTHERS_GAIN, pan: 0, distanceM: 0, other: true };
  private readonly stepParams = { surface: "grime" as AudioSurface, speed01: 0 };
  private readonly driveParams = { kindId: "", speed01: 0, load01: 0 };
  private readonly workParams = { kindId: "", intensity01: 0 };
  private readonly sweepParams = { toolId: "", speed01: 0, grime01: 0, fill01: 0, dry: false };
  private readonly loopParams = {
    fill01: 0,
    rate01: 1,
    speed01: 0.4,
    load01: 0,
    effort01: 0,
    night01: 0,
    farSide01: 0,
  };

  constructor(private readonly a: AudioActions) {
    this.robotLoops = new WorldLoopGroup(a, MAX_ROBOT_LOOPS, 0.8);
    this.machineLoops = new WorldLoopGroup(a, MAX_MACHINE_LOOPS, 0.8);
    for (let i = 0; i < MAX_SLOTS; i++) this.sweep.push({ handle: null, lastS: 0, value: 0 });
    for (let i = 0; i < MAX_OTHER_VEHICLES; i++)
      this.otherVehicles.push({ id: null, handle: null, lastS: 0, cue: "vehicle.drive_loop" });
  }

  private readonly extra = {
    "avatar.stepped": (p: EventMap["avatar.stepped"]): void => {
      const own = this.own(p.actorSlot);
      const params = this.stepParams;
      params.surface = p.surface;
      params.speed01 = p.speed01;
      if (own) {
        this.a.play("avatar.footstep", params);
        if (p.surface === "deck") this.gantryStep(p.speed01);
      } else if (p.placement !== undefined)
        this.a.play("avatar.footstep", params, this.place(p.placement, OTHERS_GAIN));
    },
    "vehicle.motion": (p: EventMap["vehicle.motion"]): void => this.onMotion(p),
    "audio.cue": (p: EventMap["audio.cue"]): void => {
      const params = p.params as CuePlayParams;
      const pl = (p.params as { placement?: AudioPlacement }).placement;
      this.a.play(p.id, params, pl === undefined ? undefined : this.place(pl, 1));
    },
    "audio.settings": (p: EventMap["audio.settings"]): void => {
      this.a.setMono(p.monoAudio);
      this.a.setCaptions(p.captions);
    },
  };

  private readonly world = {
    "suit.warning": (p: { readonly actorSlot: number; readonly kind: "low" | "brownout" | "restored" }): void => {
      // Own suit only: a calm chime / descending / rising tone; brownout also steps the music back for a moment.
      if (!this.own(p.actorSlot)) return;
      if (p.kind === "brownout") {
        this.a.play("suit.power_brownout", {});
        this.alertDuck(ALERT_DUCK_S);
      } else this.a.play(p.kind === "low" ? "suit.power_low" : "suit.power_restored", {});
    },
    // Micrometeor showers (M4-21): the client-only rush overhead as the heads-up (a softer one as impacts begin), a close
    // ground thump per own hit. Far-off decorative thumps are played by the meteor VFX wiring with its impacts.
    "hazard.shower": (p: { readonly phase: "incoming" | "started" | "ended" }): void => {
      if (p.phase === "incoming") this.a.play("hazard.shower_whoosh", {});
      else if (p.phase === "started") this.a.play("hazard.shower_whoosh", SHOWER_START_PARAMS);
    },
    "hazard.impact": (p: { readonly actorSlot: number }): void => {
      if (this.own(p.actorSlot)) this.a.play("hazard.impact_thump", OWN_IMPACT_PARAMS);
    },
    "travel.started": (p: TravelStartedPayload): void => {
      if (!this.own(p.actorSlot)) return;
      this.stopTravelLoop(0.05);
      const cue: CueKey = p.mode === "recall" ? "travel.recall_loop" : "travel.charge_loop";
      this.travelParams.pitchSemitones = 0;
      this.travelParams.gain = 0.6;
      const h = this.a.startLoop(cue, this.travelParams);
      const t = this.travel;
      t.handle = h;
      t.cue = cue;
      t.startS = this.a.nowS();
      t.durS = Math.max(0.5, p.durationS);
      t.last = -1;
      this.a.duckPulse("stamp", Math.min(6, t.durS));
    },
    "travel.cancelled": (p: TravelCancelledPayload): void => {
      if (!this.own(p.actorSlot)) return;
      this.stopTravelLoop(0.08);
      this.a.play("travel.cancel", {});
    },
    "travel.arrived": (p: TravelArrivedPayload): void => {
      if (!this.own(p.actorSlot)) return;
      this.stopTravelLoop(0.05);
      this.a.play("travel.whoosh", {});
      this.a.play("travel.arrive", {}, { delayS: 0.25 });
    },
    "outpost.visited": (p: SlotPayload): void => {
      if (p.actorSlot != null && this.own(p.actorSlot)) this.a.play("ui.find", {}, { delayS: 0.6 });
    },
    "survey.scanned": (p: SlotPayload): void => {
      if (p.actorSlot != null && this.own(p.actorSlot)) this.a.play("survey.complete", {});
    },
    "stray_cargo.found": (p: SlotPayload): void => {
      const own = p.actorSlot != null && this.own(p.actorSlot);
      const semis = p.size === "large" ? -4 : p.size === "small" ? 3 : 0;
      this.a.play("cargo.stray_pickup", { pitchSemitones: semis }, own ? undefined : OTHERS_QUIET_OPTS);
    },
    "vehicle.hopper_dumped": (p: SlotPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      this.a.play("vehicle.hopper_dump", {}, own ? undefined : OTHERS_QUIET_OPTS);
    },
    "structure.placed": (p: BuildPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      this.a.play("build.place", {}, own ? undefined : OTHERS_QUIET_OPTS);
      if (own) this.a.musicActivity(this.a.nowS());
    },
    "structure.reclaimed": (p: BuildPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      this.a.play("build.remove", {}, own ? undefined : OTHERS_QUIET_OPTS);
    },
    "build.rejected": (p: BuildPayload): void => {
      if (p.actorSlot != null && this.own(p.actorSlot)) this.a.play("build.invalid", {});
    },
    "robot.nest_placed": (p: RobotEventPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      this.a.play("robot.nest_place", {}, own ? undefined : OTHERS_QUIET_OPTS);
    },
    "robot.molted": (): void => {
      this.a.play("robot.molt", {}, { gain: 0.5, other: true });
    },
    "robot.delivered": (p: RobotEventPayload): void => {
      // Uplink sale (and chute sale into a Gate) pays Lumens: the small register tick; louder for bigger loads.
      this.a.play("robot.delivered", {}, { gain: p.grams !== undefined && p.grams > 2000 ? 1 : 0.7, other: true });
    },
    "robot.plot_started": (): void => {
      this.a.play("robot.plot_start", {}, { gain: 0.5, other: true });
    },
    "robot.bale_dropped": (): void => {
      this.a.play("robot.nest_deposit", {}, { gain: 0.8, other: true });
    },
    "robot.upgraded": (): void => {
      this.a.play("ui.unlock", {}, { gain: 0.6, other: true });
    },
    "robot.roost_resited": (): void => {
      this.a.play("build.place", {}, { gain: 0.6, other: true });
    },
    "machine.state_changed": (p: MachineStatePayload): void => {
      // Blip only when a machine needs attention (power cut, starved, output blocked); running is the loop itself.
      if (p.state === "no_power" || p.state === "starved" || p.state === "output_full") {
        this.blipParams.pitchSemitones = p.state === "no_power" ? -5 : 0;
        this.a.play("robot.state_blip", this.blipParams, { gain: 0.5, other: true });
      }
    },
    "machine.output": (p: MachineOutputPayload): void => {
      const m = p.materialId ?? "";
      if (m.includes("puck")) this.a.play("prod.puck_press", {}, { gain: 0.5, other: true });
      else if (m.includes("tile")) this.a.play("prod.sinter_stamp", {}, { gain: 0.5, other: true });
      else if (m.includes("bead")) this.a.play("prod.sinter_stamp", { pitchSemitones: 7 }, { gain: 0.35, other: true });
    },
    "rail.item_delivered": (): void => {
      this.a.play("robot.nest_deposit", { pitchSemitones: 5 }, { gain: 0.3, other: true });
    },
    "power.grid_changed": (p: { readonly satisfaction01?: number }): void => {
      // Brownout (grid satisfaction below half): alert duck so the machine blips read, rate-limited.
      if ((p.satisfaction01 ?? 1) < ALERT_SATISFACTION_01) this.alertDuck(ALERT_DUCK_S);
    },
    // ---- Custom progression: shared-feeling rewards stay soft (UI bus cues, short ducks, own-slot gated) ----
    "review.sealed": (): void => {
      this.a.play("progression.review_seal", {});
      this.a.play("music.stinger_unlock", {}, { delayS: 0.1, gain: 0.7 });
      this.a.duckPulse("stamp", 2.5);
      this.a.musicReview?.(14);
    },
    "brief.progress": (p: ProgressionPayload): void => {
      // Only the completion beat (progress reaches amount); intermediate ticks stay silent so Briefs never nag.
      if (p.progress === undefined || p.amount === undefined || p.progress < p.amount) return;
      this.a.play("progression.brief_done", {});
    },
    "flight_plan.bought": (p: ProgressionPayload): void => {
      if (p.actorSlot == null || !this.own(p.actorSlot)) return;
      this.pp.pitchSemitones = Math.min(5, Math.max(0, (p.level ?? 1) - 1));
      this.a.play("ui.promo_purchase", this.pp);
    },
    "refit.bought": (p: ProgressionPayload): void => {
      if (p.actorSlot == null || !this.own(p.actorSlot)) return;
      this.pp.pitchSemitones = -2 + Math.min(5, p.level ?? 0);
      this.a.play("ui.promo_purchase", this.pp);
      this.a.play("build.finish", {}, { delayS: 0.1, gain: 0.6 });
    },
    "grade.bought": (p: ProgressionPayload): void => {
      if (p.actorSlot == null || !this.own(p.actorSlot)) return;
      this.pp.pitchSemitones = -4 + Math.min(6, (p.grade ?? 0) * 2);
      this.a.play("ui.promo_purchase", this.pp);
      this.a.play("build.finish", {}, { delayS: 0.1, gain: 0.6 });
    },
    "work_front.changed": (p: ProgressionPayload): void => {
      if (p.actorSlot == null || !this.own(p.actorSlot)) return;
      if (p.beaconIndex == null) this.a.play("travel.cancel", {}, { gain: 0.5 });
      else this.a.play("progression.work_front_set", {});
    },
    "core_sample.found": (p: ProgressionPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      this.a.play("progression.core_sample", {}, own ? undefined : OTHERS_QUIET_OPTS);
    },
    "remote_assay.started": (p: ProgressionPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      this.a.play("prod.assay_scan", {}, own ? undefined : OTHERS_QUIET_OPTS);
    },
    "remote_assay.completed": (p: ProgressionPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      // Same register as an Assay Counter sale, one step softer (it is a remote sale).
      this.a.play("assay.ka_ching", { big: (p.valueLm ?? 0) >= BIG_SALE_LM }, own ? { gain: 0.8 } : OTHERS_QUIET_OPTS);
    },
    "docket.goal_done": (p: ProgressionPayload): void => {
      this.pg.step01 = Math.min(1, (p.index ?? 0) / 2);
      this.a.play("progression.docket_goal", this.pg);
    },
    "docket.completed": (): void => {
      this.a.play("progression.docket_done", {});
      this.a.play("assay.ka_ching", { big: true }, { delayS: 0.45, gain: 0.7 });
      this.a.duckPulse("stamp", 2.5);
    },
    "tenure.level_up": (p: ProgressionPayload): void => {
      if (p.actorSlot != null && !this.own(p.actorSlot)) return;
      this.pg.level01 = Math.min(1, (p.level ?? 0) / 20);
      this.a.play("progression.tenure_up", this.pg);
      this.a.play("music.stinger_unlock", {}, { delayS: 0.15, gain: 0.6 });
      this.a.duckPulse("stamp", 2.5);
    },
    "commendations.awarded": (p: ProgressionPayload): void => {
      if (p.actorSlot != null && !this.own(p.actorSlot)) return;
      this.a.play("progression.commendation", {});
    },
    "commendations.spent": (p: ProgressionPayload): void => {
      if (p.actorSlot != null && !this.own(p.actorSlot)) return;
      this.pp.pitchSemitones = p.kind === "benefit" ? 2 : 0;
      this.a.play("ui.promo_purchase", this.pp);
    },
    "cert.equipped": (p: ProgressionPayload): void => {
      if (p.actorSlot == null || !this.own(p.actorSlot)) return;
      this.a.play(p.equipped === false ? "suit.visor_off" : "suit.visor_on", {}, { gain: 0.8 });
    },
    "brief.completed": (): void => {
      // Whole Brief done (all tasks); one step above a single task tick.
      this.a.play("progression.brief_done", { pitchSemitones: 3 }, { gain: 0.9 });
    },
    "closing_bonus.paid": (p: { readonly creditedSlot?: number | null }): void => {
      const own = p.creditedSlot == null || this.own(p.creditedSlot);
      this.a.play("progression.closing_bonus", {}, own ? undefined : OTHERS_QUIET_OPTS);
    },
    // ---- Carryall Convoy (record/route calls are own-gated; the shuttle's dock beat is shared and soft) ----
    "convoy.recording": (p: ProgressionPayload): void => {
      if (p.actorSlot != null && !this.own(p.actorSlot)) return;
      this.pp.pitchSemitones = 0;
      this.a.play("convoy.record", this.pp);
    },
    "convoy.recorded": (p: ProgressionPayload): void => {
      if (p.actorSlot != null && !this.own(p.actorSlot)) return;
      this.pp.pitchSemitones = 5;
      this.a.play("convoy.record", this.pp);
      this.a.play("progression.work_front_set", {}, { delayS: 0.2, gain: 0.6 });
    },
    "convoy.cleared": (p: ProgressionPayload): void => {
      if (p.actorSlot != null && !this.own(p.actorSlot)) return;
      this.a.play("travel.cancel", {}, { gain: 0.5 });
    },
    "convoy.started": (p: ProgressionPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      this.a.play("convoy.depart", {}, own ? undefined : OTHERS_QUIET_OPTS);
    },
    "convoy.stopped": (p: ProgressionPayload & { readonly reason?: string }): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      // A routine stop ("requested"/"cleared"/"stored") is silent for others; a stall is worth a soft blip for all.
      if (p.reason === "stuck") this.a.play("build.invalid", {}, own ? { gain: 0.8 } : OTHERS_QUIET_OPTS);
      else if (own) this.a.play("travel.cancel", {}, { gain: 0.4 });
    },
    "convoy.arrived": (p: { readonly end?: string; readonly units?: number }): void => {
      if ((p.units ?? 0) <= 0) return;
      this.pp.pitchSemitones = p.end === "unload" ? 0 : -3;
      this.a.play("convoy.dock", this.pp, { gain: 0.6, other: true });
    },
    // ---- Renewal countdown (world-wide, soft office beats; no looping countdown sound) ----
    "renewal.started": (): void => {
      this.a.play("progression.work_front_set", { pitchSemitones: -3 }, { gain: 0.9 });
    },
    "renewal.cancelled": (): void => {
      this.a.play("travel.cancel", {}, { gain: 0.6 });
    },
    "renewal.ready": (): void => {
      this.a.play("progression.review_seal", {});
      this.a.duckPulse("stamp", 2.5);
    },
    "beacon.changed": (p: BuildPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      // Flare Beacon set (or removed) on a plot: the pin-tap, softer for other Custodians.
      this.a.play("progression.work_front_set", { pitchSemitones: 3 }, own ? { gain: 0.8 } : OTHERS_QUIET_OPTS);
    },
    "benefit.applied": (p: ProgressionPayload & { readonly lm?: number }): void => {
      if (p.actorSlot != null && !this.own(p.actorSlot)) return;
      this.pp.pitchSemitones = 2;
      this.a.play("ui.promo_purchase", this.pp);
      if ((p.lm ?? 0) > 0) this.a.play("assay.ka_ching", { big: false }, { delayS: 0.2, gain: 0.6 });
    },
    "monument.tier_built": (p: { readonly tier?: number }): void => {
      this.pg.tier01 = Math.min(1, Math.max(0, ((p.tier ?? 1) - 1) / 6));
      this.a.play("progression.monument_tier", this.pg);
      this.a.duckPulse("stamp", 2.5);
    },
    "final_walkthrough.beacons": (): void => {
      this.a.play("progression.walkthrough", {});
      this.a.duckPulse("dot", 2.5);
    },
    // ---- Break Room: Puck Toss and the Notice Board ----
    "puck_toss.thrown": (p: ProgressionPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      this.a.play("puck_toss.throw", {}, own ? undefined : OTHERS_QUIET_OPTS);
    },
    "puck_toss.landed": (p: ProgressionPayload & { readonly ring?: number }): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      // ring 0 = bull .. higher = outer rings, -1 = off the target; tier01 is 1 on the bull and 0 on a miss.
      const ring = p.ring ?? -1;
      this.pg.tier01 = ring < 0 ? 0 : Math.max(0.15, 1 - ring / 4);
      this.a.play("puck_toss.land", this.pg, own ? undefined : OTHERS_QUIET_OPTS);
    },
    "puck_toss.finished": (p: ProgressionPayload & { readonly medal?: string }): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      this.pg.tier01 = p.medal === "gold" ? 1 : p.medal === "silver" ? 0.66 : p.medal === "bronze" ? 0.33 : 0;
      this.a.play("puck_toss.finish", this.pg, own ? undefined : OTHERS_QUIET_OPTS);
      if (own && p.medal !== undefined && p.medal !== "none") this.a.duckPulse("stamp", 2.5);
    },
    "notice.posted": (p: ProgressionPayload): void => {
      const own = p.actorSlot == null || this.own(p.actorSlot);
      this.a.play("notice.post", {}, own ? undefined : OTHERS_QUIET_OPTS);
    },
  };

  private stopTravelLoop(fadeS: number): void {
    const t = this.travel;
    if (t.handle !== null) this.a.stopLoop(t.handle, fadeS);
    t.handle = null;
  }

  // ---- Small public hooks (the integrator calls these; each plays the listener's own sound) ----

  /** Hop Pack thruster burst (call on the pack jump). */
  hopBurst(): void {
    this.a.play("hop.burst", {});
    this.effort = Math.min(1, this.effort + 0.4);
  }
  /** Hop Pack landing plume; impact01 0..1. */
  hopLand(impact01: number): void {
    this.landParams.impact01 = impact01;
    this.a.play("hop.land_plume", this.landParams);
  }
  /** Ballast Soles equipped (true) or released (false). */
  ballast(on: boolean): void {
    this.a.play(on ? "suit.ballast_on" : "suit.ballast_off", {});
  }
  /** Lowlight Visor switched on or off. */
  visor(on: boolean): void {
    this.a.play(on ? "suit.visor_on" : "suit.visor_off", {});
  }
  /** One tick of a Survey Point scan; progress01 raises the pitch up to an octave. */
  surveyScanTick(progress01: number): void {
    this.scanParams.pitchSemitones = 12 * Math.min(1, Math.max(0, progress01));
    this.a.play("survey.scan_tick", this.scanParams);
  }
  /** Promotions Board node bought (also routed from purchase.completed for node.* items). */
  promotionPurchased(): void {
    this.a.play("ui.promo_purchase", {});
  }
  /** Vehicle horn; kindId (vehicle.<id>) picks the voice, placement is for another player's horn. */
  vehicleHorn(kindId: string, placement?: AudioPlacement): void {
    this.hornParams.kindId = kindId;
    this.a.play(
      "vehicle.horn",
      this.hornParams,
      placement === undefined ? undefined : this.place(placement, OTHERS_GAIN),
    );
  }
  /** Hopper unload one-shot (also routed from vehicle.hopper_dumped). */
  hopperUnload(): void {
    this.a.play("vehicle.hopper_dump", {});
  }

  // ---- Wave 4-8 hooks (robots, logistics, building) ----

  /** Report the robots near the listener (call at 4-10 Hz); loops of the nearest few play, the rest are culled. */
  robotLoopSet(states: ArrayLike<RobotLoopState>, count: number = states.length): void {
    this.robotLoopsS = this.a.nowS();
    const g = this.robotLoops;
    g.begin();
    for (let i = 0; i < count; i++) {
      const r = states[i];
      if (r === undefined) continue;
      const cue = robotLoopCue(r.kindId, r.state);
      if (cue !== null) g.offer(r.id, cue, r.distanceM, r.pan, 1, r.kindId.includes("plover") ? 4 : 0);
    }
    g.end();
  }
  /** Report machines/structures near the listener (call at 2-10 Hz); inactive or far ones are culled. */
  machineLoopSet(machines: ArrayLike<MachineLoopState>, count: number = machines.length): void {
    this.machineLoopsS = this.a.nowS();
    const g = this.machineLoops;
    g.begin();
    for (let i = 0; i < count; i++) {
      const m = machines[i];
      if (m === undefined || !m.active) continue;
      const cue = pieceLoopCue(m.pieceId);
      if (cue !== null) g.offer(m.id, cue, m.distanceM, m.pan, m.level01 ?? 1, 0);
    }
    g.end();
  }
  /** Lower-level form: explicit cue per source (either group). */
  worldLoopSet(
    sources: ArrayLike<WorldLoopSource>,
    count: number = sources.length,
    group: "robot" | "machine" = "machine",
  ): void {
    const g = group === "robot" ? this.robotLoops : this.machineLoops;
    if (group === "robot") this.robotLoopsS = this.a.nowS();
    else this.machineLoopsS = this.a.nowS();
    g.begin();
    for (let i = 0; i < count; i++) {
      const s = sources[i];
      if (s !== undefined) g.offer(s.id, s.cue, s.distanceM, s.pan, s.level01 ?? 1, s.pitchSemitones ?? 0);
    }
    g.end();
  }
  /** One-shot at a robot/Albatross (spatial when a placement is given, else quiet at the listener). */
  robotCue(kind: "hop" | "land" | "deposit" | "plot_start", placement?: AudioPlacement): void {
    const id: CueKey =
      kind === "hop"
        ? "robot.hop_burst"
        : kind === "land"
          ? "robot.land"
          : kind === "deposit"
            ? "robot.nest_deposit"
            : "robot.plot_start";
    this.a.play(id, {}, placement === undefined ? OTHERS_QUIET_OPTS : this.place(placement, OTHERS_GAIN));
  }
  /** Remote Assay scan, Puck press, Tile stamp, Railshot launch one-shots with an optional placement. */
  machineCue(kind: "assay_scan" | "puck_press" | "sinter_stamp" | "railshot_launch", placement?: AudioPlacement): void {
    const id: CueKey =
      kind === "assay_scan"
        ? "prod.assay_scan"
        : kind === "puck_press"
          ? "prod.puck_press"
          : kind === "sinter_stamp"
            ? "prod.sinter_stamp"
            : "logistics.railshot_launch";
    this.a.play(id, {}, placement === undefined ? OTHERS_QUIET_OPTS : this.place(placement, OTHERS_GAIN));
    if (kind === "railshot_launch") this.a.duckPulse("stamp", 2.5);
  }
  /** Build ghost feedback: valid = soft snap tick when the ghost snaps to a socket; invalid = low buzz. */
  buildGhost(valid: boolean): void {
    this.a.play(valid ? "build.ghost_snap" : "build.invalid", {});
  }
  /** Assembly Gun beam on/off; progress01 raises the pitch up to a fifth while it works. */
  assemblyBeam(on: boolean, progress01 = 0): void {
    const p = this.beamParams;
    p.pitchSemitones = 7 * Math.min(1, Math.max(0, progress01));
    if (!on) {
      if (this.beam !== null) this.a.stopLoop(this.beam, 0.12);
      this.beam = null;
      return;
    }
    if (this.beam !== null && this.a.isAlive(this.beam)) this.a.updateLoop(this.beam, "build.beam_loop", p);
    else this.beam = this.a.startLoop("build.beam_loop", p);
  }
  /** Finish (paint/coating) applied to a piece. */
  buildFinish(): void {
    this.a.play("build.finish", {});
  }
  /** Gantry/grate footstep (also auto-layered on `avatar.stepped` with surface "deck"); alternates feet. */
  gantryStep(speed01 = 0.5): void {
    this.gantryAlt ^= 1;
    const g = this.gantryParams;
    g.intensity01 = this.gantryAlt;
    g.gain = 0.4 + 0.4 * speed01;
    this.a.play("build.gantry_step", g);
  }

  /** Fills the shared placed-options object for another source (distance rolloff and equal-power pan). */
  private place(pl: AudioPlacement, gain: number): PlayOptions {
    return this.placeAt(pl.pan, pl.distanceM, gain);
  }

  private placeAt(pan: number, distanceM: number, gain: number): PlayOptions {
    const o = this.placed;
    o.gain = gain;
    o.pan = pan;
    o.distanceM = distanceM;
    o.other = true;
    return o;
  }

  private readonly handlers: Handlers = {
    "tool.stroke_contact": (p) => this.onStroke(p.actorSlot, p.toolId, p.speedMps, p.grime01, p.dry, p.placement),
    "cell.near_full": (p) => {
      if (this.own(p.actorSlot)) this.a.play("cell.near_full", {});
    },
    "cell.full": (p) => {
      if (this.own(p.actorSlot)) this.a.play("cell.full", {});
    },
    "dust.collected": (p) => this.onDust(p.actorSlot, p.cellGrams, p.cellCapGrams),
    "lane.locked": (p) => {
      if (this.own(p.actorSlot)) this.a.play("tool.lane_lock", {});
    },
    "lane.unlocked": (p) => {
      if (this.own(p.actorSlot)) this.a.play("tool.lane_unlock", {});
    },
    "plot.opened": () => {
      this.a.play("plot.open_blip", {}, { gain: 0.7, other: true });
    },
    "plot.polished": (p) => this.onStamp(this.own(p.creditedSlot), p.charged),
    "shine.milestone": (p) => {
      if (p.pct === 100) {
        this.a.play("music.stinger_fulfilled", {});
        this.a.musicReview?.(24); // the ending beat
      } else this.a.play("music.stinger_shine", { pct: p.pct });
      this.a.duckPulse("stamp", 2.5);
      if (p.pct >= 25) this.a.musicMelody(true);
    },
    "cargo.puck_formed": (p) => this.a.play("cargo.puck_press", {}, this.opts(p.actorSlot)),
    "cargo.stack_banded": (p) => this.a.play("cargo.stack_band", { pucks: p.pucks }, this.opts(p.actorSlot)),
    "cargo.picked_up": (p) => this.a.play("cargo.pick_up", {}, this.opts(p.actorSlot)),
    "cargo.thrown": (p) => this.a.play("cargo.throw", {}, this.opts(p.actorSlot)),
    "cargo.pour_started": (p) => this.onPourStart(p.actorSlot),
    "cargo.sold": (p) => this.onSold(p.source, p.actorSlot, p.lm),
    "railshot.fired": (p) => {
      void p;
      this.a.play("railshot.charge", {});
      this.a.play("railshot.thoom", { distance01: 0.2 }, { delayS: 2 });
      this.a.play("railshot.away", {}, { delayS: 2.6 });
      this.a.duckPulse("stamp", 3.4);
    },
    "purchase.completed": (p) => {
      if (!this.own(p.actorSlot)) return;
      this.a.play("ui.purchase", {});
      if (p.itemId.startsWith("node.")) this.a.play("ui.promo_purchase", {}, { delayS: 0.08 });
    },
    "purchase.rejected": (p) => {
      if (this.own(p.actorSlot)) this.a.play("ui.reject", {});
    },
    "unlock.granted": () => {
      this.a.play("music.stinger_unlock", {});
      this.a.play("ui.unlock", {}, { delayS: 0.1 });
    },
    "robot.deployed": (p) => {
      this.a.play("robot.deploy", { kindId: p.kindId }, { other: true });
    },
    "robot.state_changed": (p) => {
      if (p.alert) {
        this.a.play("robot.alert", {});
        this.alertDuck(ALERT_DUCK_S);
      } else if (p.state === "patch_picked_clean") this.a.play("robot.plot_done", {}, { other: true });
      else {
        const code = typeof p.state === "number" ? (p.state as number) : -1;
        this.blipParams.pitchSemitones = ROBOT_BLIP_SEMIS[code] ?? 0;
        this.a.play("robot.state_blip", this.blipParams, { gain: 0.4, other: true });
      }
    },
    "vehicle.entered": (p) => this.onVehicle(p.actorSlot, p.kindId, true, String(p.vehicleId)),
    "vehicle.exited": (p) => this.onVehicle(p.actorSlot, p.kindId, false, String(p.vehicleId)),
    "avatar.jumped": (p) => {
      if (!this.own(p.actorSlot)) {
        if (p.placement !== undefined) this.a.play("avatar.jump", {}, this.place(p.placement, OTHERS_GAIN));
        return;
      }
      this.a.setAirborne(true);
      this.a.play("avatar.jump", {});
      this.effort = Math.min(1, this.effort + 0.5);
    },
    "avatar.landed": (p) => {
      const land = {
        impact01: Math.min(1, Math.max(0, p.impactMps / LAND_IMPACT_FULL_MPS)),
        surface: p.onClean ? ("clean" as const) : ("grime" as const),
      };
      if (!this.own(p.actorSlot)) {
        if (p.placement !== undefined) this.a.play("avatar.land", land, this.place(p.placement, OTHERS_GAIN));
        return;
      }
      this.a.setAirborne(false);
      this.a.play("avatar.land", land);
      this.effort = Math.min(1, this.effort + 0.25);
    },
    "collectible.found": (p) => {
      if (this.own(p.actorSlot)) this.a.play("ui.find", {});
    },
    "onboarding.step_completed": () => {
      this.a.play("ui.check", {});
    },
    "achievement.unlocked": () => {
      this.a.play("ui.achievement", {});
    },
    "daynight.changed": (p) => {
      this.a.setMusicPhase(p.phase);
      this.nightness = p.phase === "night" ? 1 : p.phase === "dusk" || p.phase === "dawn" ? 0.5 : 0;
    },
    "dot.message": (p) => this.onDot(p.textId, p.priority, p.syllables),
  };

  /** Subscribes to every event of AUDIO_EVENT_CUES. */
  attach(bus: EventBus): void {
    this.detach();
    const on = bus.on as unknown as (name: string, listener: (payload: never) => void) => Unsubscribe;
    for (const name of Object.keys(AUDIO_EVENT_CUES) as (keyof Handlers)[]) {
      this.unsubs.push(on.call(bus, name, this.handlers[name] as (payload: never) => void));
    }
    for (const name of AUDIO_EXTRA_EVENTS) {
      this.unsubs.push(on.call(bus, name, this.extra[name] as (payload: never) => void));
    }
    for (const name of AUDIO_WORLD_EVENTS) {
      this.unsubs.push(on.call(bus, name, this.world[name] as (payload: never) => void));
    }
  }

  detach(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
  }

  /** Event names this router handles (tests compare it to AUDIO_EVENT_CUES). */
  handledEvents(): readonly string[] {
    return [...Object.keys(this.handlers), ...AUDIO_EXTRA_EVENTS];
  }

  /** World events handled in addition (tests). */
  handledWorldEvents(): readonly string[] {
    return AUDIO_WORLD_EVENTS;
  }

  /** Starts the always-on beds (suit bed, breathing). Called once the context runs. */
  startBeds(): void {
    if (this.suitBed === null || !this.a.isAlive(this.suitBed)) {
      this.suitBed = this.a.startLoop("ambience.suit_bed", { night01: 0, farSide01: 0 });
    }
    if (this.breathing.handle === null || !this.a.isAlive(this.breathing.handle)) {
      this.breathing.handle = this.a.startLoop("ambience.breathing", { effort01: 0 });
    }
  }

  /** Per-frame (rate-limited by the module): ends idle loops, settles breathing, follows the day phase. */
  tick(nowS: number, dtS: number): void {
    for (let i = 0; i < this.sweep.length; i++) {
      const s = this.sweep[i];
      if (s?.handle != null && nowS - s.lastS > SWEEP_IDLE_S) {
        this.a.stopLoop(s.handle, 0.12);
        s.handle = null;
      }
    }
    if (this.hiss.handle !== null && nowS - this.hiss.lastS > HISS_IDLE_S) {
      this.a.stopLoop(this.hiss.handle, 0.15);
      this.hiss.handle = null;
    }
    if (this.pour.handle !== null && nowS - this.pour.lastS > POUR_MAX_S) {
      this.a.stopLoop(this.pour.handle, 0.2);
      this.pour.handle = null;
    }
    for (let i = 0; i < this.otherVehicles.length; i++) {
      const v = this.otherVehicles[i];
      if (v?.handle != null && nowS - v.lastS > VEHICLE_IDLE_S) this.endOtherVehicle(v);
    }
    if (nowS - this.robotLoopsS > WORLD_LOOP_STALE_S) this.robotLoops.stopAll(0.3);
    if (nowS - this.machineLoopsS > WORLD_LOOP_STALE_S) this.machineLoops.stopAll(0.3);
    const tv = this.travel;
    if (tv.handle !== null) {
      if (!this.a.isAlive(tv.handle)) tv.handle = null;
      else {
        const prog = Math.min(1, Math.max(0, (nowS - tv.startS) / tv.durS));
        if (Math.abs(prog - tv.last) > 0.02) {
          tv.last = prog;
          this.travelParams.pitchSemitones = (tv.cue === "travel.recall_loop" ? 7 : 12) * prog;
          this.travelParams.gain = 0.6 + 0.4 * prog;
          this.a.updateLoop(tv.handle, tv.cue, this.travelParams);
        }
      }
    }
    // Breathing settles over about 5 s (audio-direction §3).
    this.effort = Math.max(0, this.effort - dtS / 5);
    if (this.breathing.handle !== null && Math.abs(this.effort - this.breathing.value) > 0.02) {
      this.breathing.value = this.effort;
      this.loopParams.effort01 = this.effort;
      this.a.updateLoop(this.breathing.handle, "ambience.breathing", this.loopParams, { gain: 1 });
    }
    if (this.suitBed !== null && Math.abs(this.nightness - this.nightApplied) > 0.01) {
      this.nightApplied = this.nightness;
      this.loopParams.night01 = this.nightness;
      this.a.updateLoop(this.suitBed, "ambience.suit_bed", this.loopParams);
    }
  }

  dispose(): void {
    this.detach();
    this.robotLoops.stopAll(0.05);
    this.machineLoops.stopAll(0.05);
  }

  // ---- handlers ----

  private own(slot: number | null): boolean {
    return slot !== null && slot === this.a.mySlot();
  }

  private opts(slot: number | null): PlayOptions | undefined {
    return this.own(slot) ? undefined : { gain: OTHERS_GAIN, other: true };
  }

  /** Pulses the alert duck (music -8 dB, ambience -5 dB) at most once per ALERT_COOLDOWN_S. */
  private alertDuck(durationS: number): void {
    const now = this.a.nowS();
    if (now - this.lastAlertS < ALERT_COOLDOWN_S) return;
    this.lastAlertS = now;
    this.a.duckPulse("alert", durationS);
  }

  private othersLoopCount(): number {
    let n = 0;
    for (let i = 0; i < this.sweep.length; i++) if (i !== this.a.mySlot() && this.sweep[i]?.handle != null) n++;
    return n;
  }

  private onStroke(
    slot: number,
    toolId: string,
    speedMps: number,
    grime01: number,
    dry: boolean,
    placement: AudioPlacement | undefined,
  ): void {
    const state = this.sweep[slot];
    if (state === undefined) return;
    const now = this.a.nowS();
    state.lastS = now;
    const own = this.own(slot);
    if (own) this.a.musicActivity(now);
    const params = this.sweepParams;
    params.speed01 = Math.min(1, Math.max(0, speedMps / 4));
    params.grime01 = grime01;
    params.fill01 = this.lastFill[slot] ?? 0;
    params.dry = dry;
    const opts: PlayOptions | undefined = own
      ? undefined
      : placement !== undefined
        ? this.place(placement, OTHERS_GAIN)
        : OTHERS_OPTS;
    const cue: CueKey = toolId.includes("static_rake")
      ? "tool.rake_loop"
      : toolId.includes("ion_curtain")
        ? "tool.curtain_loop"
        : "tool.sweep";
    if (state.handle !== null && this.a.isAlive(state.handle)) {
      if (state.cue === cue) {
        this.a.updateLoop(state.handle, cue, params, opts);
        return;
      }
      this.a.stopLoop(state.handle, 0.06); // tool swapped mid-stroke: crossfade to the new loop
      state.handle = null;
    }
    state.cue = cue;
    if (!own && this.othersLoopCount() >= AUDIO_OTHERS_TOOLS_INDIVIDUAL_MAX) return;
    state.handle = this.a.startLoop(cue, params, opts);
  }

  private onDust(slot: number, cellGrams: number, capGrams: number): void {
    const fill = capGrams > 0 ? Math.min(1, cellGrams / capGrams) : 0;
    if (slot >= 0 && slot < MAX_SLOTS) this.lastFill[slot] = fill;
    if (!this.own(slot)) return;
    this.hiss.lastS = this.a.nowS();
    this.loopParams.fill01 = fill;
    if (this.hiss.handle !== null && this.a.isAlive(this.hiss.handle)) {
      this.a.updateLoop(this.hiss.handle, "cell.fill_hiss", this.loopParams);
    } else {
      this.hiss.handle = this.a.startLoop("cell.fill_hiss", this.loopParams);
    }
  }

  private onStamp(own: boolean, charged: boolean): void {
    const now = this.a.nowS();
    let streak = 1;
    if (own) {
      for (let i = 0; i < STAMP_RING; i++)
        if (now - (this.stampTimes[i] ?? -1e9) <= AUDIO_STAMP_STREAK_WINDOW_S) streak++;
      this.stampTimes[this.stampHead] = now;
      this.stampHead = (this.stampHead + 1) % STAMP_RING;
    }
    this.a.play("plot.stamp", { streak, charged, own }, own ? undefined : { gain: OTHERS_GAIN, other: true });
    this.a.duckPulse("stamp", 1.4);
    if (own) this.a.play("ui.lumen_tick", { streak01: Math.min(1, (streak - 1) / 7) }, { delayS: 0.12 });
  }

  private onPourStart(slot: number): void {
    const own = this.own(slot);
    if (this.pour.handle !== null) this.a.stopLoop(this.pour.handle, 0.05);
    this.pour.lastS = this.a.nowS();
    this.pour.handle = this.a.startLoop(
      "assay.pour",
      { rate01: 0.8 },
      own ? undefined : { gain: OTHERS_GAIN, other: true },
    );
  }

  private onSold(source: string, slot: number | null, lm: number): void {
    const own = this.own(slot);
    if (source === "assay_counter") {
      if (this.pour.handle !== null) {
        this.a.stopLoop(this.pour.handle, 0.12);
        this.pour.handle = null;
      }
      this.a.play("assay.ka_ching", { big: lm >= BIG_SALE_LM }, own ? undefined : { gain: OTHERS_GAIN, other: true });
    } else if (source === "receiving_gate") {
      this.a.play("gate.blip", {}, own ? undefined : { gain: OTHERS_GAIN, other: true });
    }
    if (own) {
      const now = this.a.nowS();
      let streak = 0;
      for (let i = 0; i < STAMP_RING; i++)
        if (now - (this.saleTimes[i] ?? -1e9) <= AUDIO_STAMP_STREAK_WINDOW_S) streak++;
      this.saleTimes[this.saleHead] = now;
      this.saleHead = (this.saleHead + 1) % STAMP_RING;
      this.a.play("ui.lumen_tick", { streak01: Math.min(1, streak / 8) }, { delayS: 0.14 });
    }
  }

  private onVehicle(slot: number, kindId: string, entered: boolean, vehicleId?: string): void {
    if (!this.own(slot)) {
      // Another player's door sound: spatial when that vehicle's last placed motion is known, else quiet at the listener.
      const opts =
        vehicleId !== undefined && vehicleId === this.lastPlacedVehicle
          ? this.placeAt(this.lastPan, this.lastDistanceM, OTHERS_GAIN)
          : OTHERS_QUIET_OPTS;
      this.a.play(entered ? "vehicle.enter" : "vehicle.exit", { kindId }, opts);
      return;
    }
    this.a.setDuckFlag("vehicle", entered);
    this.a.musicVehicle?.(entered);
    if (entered) {
      this.a.play("vehicle.enter", { kindId });
      // Idle motor until the first vehicle.motion event reports speed.
      const dp = this.driveParams;
      dp.kindId = kindId;
      dp.speed01 = 0.15;
      dp.load01 = 0;
      this.driveCue = driveLoopFor(kindId);
      this.drive.handle = this.a.startLoop(this.driveCue, dp);
    } else {
      this.a.play("vehicle.exit", { kindId });
      if (this.drive.handle !== null) this.a.stopLoop(this.drive.handle, 0.3);
      this.drive.handle = null;
      this.stopOwnWork();
    }
  }

  private stopOwnWork(): void {
    if (this.ownWork !== null) this.a.stopLoop(this.ownWork, 0.2);
    this.ownWork = null;
  }

  private endOtherVehicle(v: OtherVehicle): void {
    if (v.handle !== null) this.a.stopLoop(v.handle, 0.25);
    v.handle = null;
    v.id = null;
  }

  /** `vehicle.motion` (<= 10 Hz): own vehicle updates the drive and work loops; others' play spatialised if placed. */
  private onMotion(p: EventMap["vehicle.motion"]): void {
    if (p.actorSlot !== null && this.own(p.actorSlot)) {
      const dp = this.driveParams;
      dp.kindId = p.kindId;
      dp.speed01 = p.speed01;
      dp.load01 = p.load01;
      if (this.drive.handle !== null && this.a.isAlive(this.drive.handle)) {
        this.a.updateLoop(this.drive.handle, this.driveCue, dp);
      }
      const wp = this.workParams;
      wp.kindId = p.kindId;
      wp.intensity01 = p.workIntensity01;
      const alive = this.ownWork !== null && this.a.isAlive(this.ownWork);
      if (p.workIntensity01 > 0.02) {
        if (alive && this.ownWork !== null) this.a.updateLoop(this.ownWork, "vehicle.work_loop", wp);
        else this.ownWork = this.a.startLoop("vehicle.work_loop", wp);
      } else if (this.ownWork !== null) {
        this.stopOwnWork();
      }
      return;
    }
    // Another player's or an unoccupied vehicle: only when it has a position and is actually moving.
    const key = String(p.vehicleId);
    if (p.placement !== undefined) {
      this.lastPlacedVehicle = key;
      this.lastPan = p.placement.pan;
      this.lastDistanceM = p.placement.distanceM;
    }
    let slot: OtherVehicle | null = null;
    for (let i = 0; i < this.otherVehicles.length; i++) {
      const v = this.otherVehicles[i];
      if (v !== undefined && v.id === key) {
        slot = v;
        break;
      }
    }
    const moving = p.speed01 > 0.02 || p.workIntensity01 > 0.02;
    if (!moving || p.placement === undefined) {
      if (slot !== null) this.endOtherVehicle(slot);
      return;
    }
    if (slot === null) {
      for (let i = 0; i < this.otherVehicles.length; i++) {
        const v = this.otherVehicles[i];
        if (v !== undefined && v.id === null) {
          slot = v;
          break;
        }
      }
      if (slot === null) return; // budget: at most MAX_OTHER_VEHICLES individual machines
      slot.id = key;
    }
    slot.lastS = this.a.nowS();
    const dp = this.driveParams;
    dp.kindId = p.kindId;
    dp.speed01 = p.speed01;
    dp.load01 = p.load01;
    const opts = this.place(p.placement, OTHERS_GAIN);
    if (slot.handle !== null && this.a.isAlive(slot.handle)) this.a.updateLoop(slot.handle, slot.cue, dp, opts);
    else {
      slot.cue = driveLoopFor(p.kindId);
      slot.handle = this.a.startLoop(slot.cue, dp, opts);
    }
  }

  private onDot(textId: string, priority: "action" | "progress" | "ambient", given: number | undefined): void {
    const syllables =
      given !== undefined && given >= 1 ? Math.min(32, Math.round(given)) : 3 + (hashString(textId) % 6);
    const contour: DotContour = priority === "action" ? "rise" : priority === "ambient" ? "fall" : "flat";
    this.a.play("dot.bloop", {});
    this.a.play("dot.chirp", { syllables, contour }, { delayS: 0.32 });
    this.a.duckPulse("dot", 0.32 + syllables * 0.1 + 0.25);
  }
}
