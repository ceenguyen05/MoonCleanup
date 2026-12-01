// Own-avatar presentation audio events: footsteps, jump and landing, derived from the same predicted state the animation
// consumes (no sim round trip: the sim emits none of these). Composition glue only, allocation-free per frame: one scratch
// payload per event, mutated and re-emitted (the audio router reads it synchronously, like `vehicle.motion`).
// Never created when audio is disabled. Own avatar only; other players' steps need a listener-relative placement.
import type { EventBus, EventMap, Tick } from "@moon-cleanup/shared";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Horizontal speed (m/s) under which the avatar counts as standing. */
export const STEP_MIN_MPS = 0.4;
/** Speed (m/s) mapped to speed01 = 1 (the lope speed, movement.json). */
export const STEP_FULL_MPS = 5;
/** Landings softer than this (m/s) are silent. */
export const LAND_MIN_MPS = 0.6;

export interface AvatarAudioSample {
  readonly px: number;
  readonly py: number;
  readonly pz: number;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly grounded: boolean;
  readonly jumped: boolean;
  readonly impactMps: number;
}

export class AvatarAudioEmitter {
  /**
   * Steps come from the animator's foot plants (`step`) instead of the distance model, so the sound lands exactly on the
   * visible foot contact. The distance model stays the fallback while this is false.
   */
  animatedSteps = false;
  private distance = 0;
  private wasGrounded = true;
  private wasJumped = false;
  private primed = false;
  private readonly stepped: Mutable<EventMap["avatar.stepped"]> = {
    tick: 0 as Tick,
    actorSlot: 0,
    surface: "grime",
    speed01: 0,
  };
  private readonly jumpedEvent: Mutable<EventMap["avatar.jumped"]> = { tick: 0 as Tick, actorSlot: 0 };
  private readonly landed: Mutable<EventMap["avatar.landed"]> = {
    tick: 0 as Tick,
    actorSlot: 0,
    impactMps: 0,
    onClean: false,
  };

  constructor(
    private readonly bus: Pick<EventBus, "emit">,
    private readonly mySlot: () => number,
  ) {}

  /** Forget motion state (host swap, seat exit, teleport) so no step or landing fires from the discontinuity. */
  reset(): void {
    this.primed = false;
    this.distance = 0;
  }

  /** One footstep at the animator's foot plant (`speed01` 0..1). Ignored unless `animatedSteps`. */
  step(speed01: number): void {
    if (!this.animatedSteps || !this.primed || !this.wasGrounded) return;
    this.stepped.actorSlot = this.mySlot();
    this.stepped.speed01 = speed01 > 1 ? 1 : speed01 < 0 ? 0 : speed01;
    this.bus.emit("avatar.stepped", this.stepped);
  }

  /** Per presented frame. `dt` in seconds. */
  observe(s: AvatarAudioSample, dt: number): void {
    if (!this.primed) {
      this.primed = true;
      this.wasGrounded = s.grounded;
      this.wasJumped = s.jumped;
      this.distance = 0;
      return;
    }
    const slot = this.mySlot();
    if (s.jumped && !this.wasJumped) {
      this.jumpedEvent.actorSlot = slot;
      this.bus.emit("avatar.jumped", this.jumpedEvent);
    }
    this.wasJumped = s.jumped;
    if (s.grounded && !this.wasGrounded && s.impactMps >= LAND_MIN_MPS) {
      this.landed.actorSlot = slot;
      this.landed.impactMps = s.impactMps;
      this.bus.emit("avatar.landed", this.landed);
    }
    this.wasGrounded = s.grounded;
    if (!s.grounded) {
      this.distance = 0;
      return;
    }
    if (this.animatedSteps) return;
    // Horizontal speed: velocity minus its radial part (positions are moon-centred).
    const len = Math.hypot(s.px, s.py, s.pz) || 1;
    const radial = (s.vx * s.px + s.vy * s.py + s.vz * s.pz) / len;
    const vh = Math.sqrt(Math.max(0, s.vx * s.vx + s.vy * s.vy + s.vz * s.vz - radial * radial));
    if (vh < STEP_MIN_MPS) {
      this.distance = 0;
      return;
    }
    // Step length grows with speed (a lope covers more ground per foot contact than a walk).
    const stride = 0.7 + 0.12 * vh;
    if (this.distance === 0) this.distance = stride * 0.5; // first foot lands soon after starting off
    this.distance += vh * dt;
    if (this.distance >= stride) {
      this.distance -= stride;
      this.stepped.actorSlot = slot;
      this.stepped.speed01 = Math.min(1, vh / STEP_FULL_MPS);
      this.bus.emit("avatar.stepped", this.stepped);
    }
  }
}
