// Mood controller: turns game state (day phase, riding a vehicle, a review/ending beat, cleaning activity) into one of
// five adaptive moods and drives the music director with it. Calm = day bed, work = day bed with the pulse up, convoy =
// day bed with the drive stem instead of the pulse, review = bridge bed with the review stem, night = night bed.
// All changes go through the director's bar-quantised crossfades, so a mood switch is never a hard cut.

import type { DayPhase, MusicMood, MusicSet } from "@moon-cleanup/shared";
import { PULSE_IDLE_S } from "./music";

/** The slice of the music director the controller drives (a seam for tests). */
export interface MoodSink {
  setSet(set: MusicSet): void;
  noteActivity(nowS: number): void;
  setPulseSuppressed(on: boolean): void;
  setStem(layer: "drive" | "review", level: number): void;
}

export class MoodController {
  private phase: DayPhase | null = null;
  private vehicle = false;
  private reviewUntilS = 0;
  private activeUntilS = 0;
  private mood: MusicMood = "calm";
  private appliedSet: MusicSet | null = null;
  private lastNowS = 0;
  /** Fired when the mood changes (the radio UI and diagnostics may listen). */
  onMood: ((mood: MusicMood) => void) | null = null;

  constructor(private readonly sink: MoodSink) {}

  get current(): MusicMood {
    return this.mood;
  }

  /** The set the current phase wants before overrides (night bed at night, day bed by day, bridge at dusk and dawn). */
  static setForPhase(phase: DayPhase | null): MusicSet {
    return phase === "night" ? "night" : phase === "day" || phase === null ? "day" : "bridge";
  }

  setPhase(phase: DayPhase | null, nowS: number): void {
    this.phase = phase;
    this.evaluate(nowS);
  }

  setVehicle(on: boolean, nowS: number): void {
    this.vehicle = on;
    this.evaluate(nowS);
  }

  /** A review or ending beat: the review mood holds for `durationS`, then the phase mood returns. */
  noteReview(nowS: number, durationS: number): void {
    this.reviewUntilS = Math.max(this.reviewUntilS, nowS + durationS);
    this.evaluate(nowS);
  }

  noteActivity(nowS: number): void {
    this.activeUntilS = nowS + PULSE_IDLE_S;
    this.sink.noteActivity(nowS);
    if (this.mood === "calm") this.evaluate(nowS);
  }

  /** Forces the next evaluation to re-send the set (after the audio context starts). */
  resync(nowS: number): void {
    this.appliedSet = null;
    this.evaluate(nowS);
  }

  /** Called a few times a second; ends timed review beats and settles work back to calm. */
  tick(nowS: number): void {
    this.evaluate(nowS);
  }

  private evaluate(nowS: number): void {
    this.lastNowS = nowS;
    const reviewing = nowS < this.reviewUntilS;
    const mood: MusicMood = reviewing
      ? "review"
      : this.vehicle
        ? "convoy"
        : this.phase === "night"
          ? "night"
          : nowS < this.activeUntilS
            ? "work"
            : "calm";
    const set: MusicSet = reviewing ? "bridge" : MoodController.setForPhase(this.phase);
    if (set !== this.appliedSet) {
      this.appliedSet = set;
      this.sink.setSet(set);
    }
    // Night keeps its own pulse; the drive stem exists on the day and bridge (dusk/dawn) beds.
    this.sink.setPulseSuppressed(mood === "convoy");
    this.sink.setStem("drive", mood === "convoy" && (set === "day" || set === "bridge") ? 1 : 0);
    this.sink.setStem("review", mood === "review" ? 1 : 0);
    if (mood !== this.mood) {
      this.mood = mood;
      this.onMood?.(mood);
    }
  }

  /** Last time passed in (diagnostics). */
  get lastTickS(): number {
    return this.lastNowS;
  }
}
