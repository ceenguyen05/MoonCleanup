// Render scale holder (docs/architecture/rendering-pipeline.md section 9): the range of the preset, the clamp and the
// pins. The control law lives in `dynres.ts` (`DynamicResolution`); the render module feeds its result to `set()`.
// A pin (`?scale=floor|ceil|<number>`, capture mode) holds the scale and makes `set()` a no-op; a numeric pin is an
// explicit request and is NOT limited to the preset's range (`?scale=1` on Low is 1.0).
//
// The scale applies to the scene pass (and later the AO and bloom passes) through `setResolutionScale`. The canvas
// and the DOM UI always stay at native output resolution (section 15).

import type { DynresQuality } from "@moon-cleanup/shared";
import type { RenderScalePin } from "./url-options";

export function clampScale(scale: number, range: Pick<DynresQuality, "scaleMin" | "scaleMax">): number {
  if (!Number.isFinite(scale)) return range.scaleMax;
  return Math.min(range.scaleMax, Math.max(range.scaleMin, scale));
}

export class RenderScale {
  /** Scale in effect: fraction of the output resolution per axis. */
  current: number;

  private min: number;
  private max: number;
  private pin: RenderScalePin | null;
  private readonly range = { scaleMin: 0, scaleMax: 1, emergencyMin: 0 };

  /**
   * `minFloor`: the lowest scale any preset range may reach (the render module derives it from the output scale so the
   * total effective resolution, output x render scale, never drops below `EFFECTIVE_SCALE_FLOOR`). The ceiling is raised
   * to the floor when the preset's ceiling is lower. `emergencyFloor`: the lowest scale the dynamic-resolution controller
   * may request in an emergency (`set(scale, true)`); never above the range floor. 0 = no emergency range.
   */
  constructor(
    range: Pick<DynresQuality, "scaleMin" | "scaleMax">,
    pin: RenderScalePin | null = null,
    private readonly minFloor = 0,
    private readonly nativeCeiling = false,
    private readonly emergencyFloor = 0,
  ) {
    this.min = Math.max(range.scaleMin, minFloor);
    this.max = nativeCeiling ? 1 : Math.max(range.scaleMax, this.min);
    this.pin = pin;
    this.current = this.resting();
  }

  /** Whether a pin (`?scale=`, capture mode) holds the scale; `set()` is ignored then. */
  get pinned(): boolean {
    return this.pin !== null;
  }

  /** New preset range: the scale restarts at the ceiling (or the pinned end). */
  setRange(range: Pick<DynresQuality, "scaleMin" | "scaleMax">): void {
    this.min = Math.max(range.scaleMin, this.minFloor);
    this.max = this.nativeCeiling ? 1 : Math.max(range.scaleMax, this.min);
    this.current = this.resting();
  }

  setPin(pin: RenderScalePin | null): void {
    this.pin = pin;
    this.current = this.resting();
  }

  /**
   * Requests a scale. Returns the scale in effect. `emergency` (the dynamic-resolution controller only) lets it go down to
   * the emergency floor; everyone else is clamped to the range.
   */
  set(scale: number, emergency = false): number {
    const floor = emergency ? this.emergencyMin : this.min;
    if (this.pin === null)
      this.current = Number.isFinite(scale) ? Math.min(this.max, Math.max(floor, scale)) : this.max;
    return this.current;
  }

  /** Lowest scale of an emergency (equals `scaleMin` when there is no emergency range). */
  get emergencyMin(): number {
    return this.emergencyFloor > 0 ? Math.min(this.min, this.emergencyFloor) : this.min;
  }

  /** Range of the current preset. */
  get scaleMin(): number {
    return this.min;
  }

  get scaleMax(): number {
    return this.max;
  }

  /** The range as an object (kept and updated in place: no allocation). */
  rangeOf(): Pick<DynresQuality, "scaleMin" | "scaleMax"> & { readonly emergencyMin: number } {
    this.range.scaleMin = this.min;
    this.range.scaleMax = this.max;
    this.range.emergencyMin = this.emergencyMin;
    return this.range;
  }

  private resting(): number {
    if (typeof this.pin === "number") return this.pin;
    return this.pin === "floor" ? this.min : this.max;
  }
}
