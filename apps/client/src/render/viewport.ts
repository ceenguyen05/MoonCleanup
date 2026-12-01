// Canvas size and device pixel ratio: docs/architecture/rendering-pipeline.md section 9 ("Output = CSS x min(DPR,
// cap)") and section 14 (DPR cap per preset). The cap applies to the canvas only; the DOM UI stays at native DPR.
//
// ViewportTracker is polled once per frame by the frame loop, so a resize is applied at a frame boundary and a
// window drag does not resize GPU targets more than once per frame. `poll()` allocates nothing.

import type { ViewportSize } from "@moon-cleanup/shared";

/** Canvas device pixel ratio: the device value limited by the preset cap, never below a sane minimum. */
export function effectiveDpr(deviceDpr: number, dprCap: number): number {
  const device = Number.isFinite(deviceDpr) && deviceDpr > 0 ? deviceDpr : 1;
  return Math.min(device, dprCap);
}

/**
 * Output (drawing-buffer) scale of an integrated GPU (UHD 620 class) for the dev/bench scenes, applied on top of the
 * preset's DPR cap: the canvas keeps its CSS size and the browser upscales it. Measured 2026-11-19 (UHD 620, WebGPU,
 * Low): the output-resolution passes hold most of the GPU frame (`dpr=0.5&scale=1` 18.2 ms against 24.6 ms at full
 * output). Owner 2026-11-20 ("the resolution needs a lot of work"): the output is native everywhere now (1 = off);
 * `?output=<0.5..1>` still sets a reduced output for A/B captures.
 */
export const INTEGRATED_OUTPUT_SCALE = 1;

/**
 * Lowest total effective resolution (output scale x render scale) the dynamic-resolution controller may reach in normal
 * running (owner 2026-11-20: Low / Medium floor at least 0.75; visual review 2026-11-19: 0.375 read stair-stepped, 0.75
 * still read soft on thin geometry, so the game starts at native and only drops when the frame rate is poor).
 */
export const EFFECTIVE_SCALE_FLOOR = 0.75;

/**
 * Lowest render scale of an emergency (the game only): at the floor and still under `DYNRES_SHARP_LAW.emergencyFps`
 * (28 fps) for 3 s, the controller may go down to this; it climbs back as soon as the frame rate allows.
 */
export const EMERGENCY_SCALE_FLOOR = 0.6;

/** Highest canvas DPR the game ever uses (cost: a DPR 2 canvas is 4x the pixels of DPR 1). */
export const MAX_OUTPUT_DPR = 2;

/**
 * Output pixel budget per preset (drawing-buffer pixels) under which the game honours the device DPR above the preset's
 * `dprCap` (render rule, not in the contract): a 1536 x 864 CSS laptop at DPR 1.25 (the common 15.6" 1080p panel at
 * 125 %) gets its native 1920 x 1080 instead of a browser-upscaled 1536 x 864 buffer on Low / Medium.
 */
export const OUTPUT_PIXEL_BUDGET = {
  low: 1920 * 1080,
  medium: 1920 * 1080,
  high: 2560 * 1440,
  ultra: 3840 * 2160,
} as const;

/**
 * DPR cap for a CSS size: the preset's cap, raised toward the device DPR as far as the pixel budget allows (never above
 * `MAX_OUTPUT_DPR`, never below the preset's cap). Pure, no allocation.
 */
export function budgetedDprCap(presetCap: number, cssWidth: number, cssHeight: number, pixelBudget: number): number {
  const area = cssWidth * cssHeight;
  if (!(area > 0) || !(pixelBudget > 0)) return presetCap;
  const budgetDpr = Math.sqrt(pixelBudget / area);
  return Math.max(presetCap, Math.min(MAX_OUTPUT_DPR, Math.floor(budgetDpr * 100) / 100));
}

/** Reads `?output=<0.5..1>`; `null` when absent or malformed. */
export function parseOutputScale(search: string): number | null {
  const raw = new URLSearchParams(search).get("output");
  if (raw === null || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.min(1, Math.max(0.5, value)) : null;
}

/** Drawing-buffer size in physical pixels for a CSS size and DPR (matches three's `setSize` rounding: floor). */
export function drawingBufferSize(cssPx: number, dpr: number): number {
  return Math.max(1, Math.floor(cssPx * dpr));
}

interface MutableViewport {
  widthCssPx: number;
  heightCssPx: number;
  dpr: number;
}

/** The element whose box the canvas fills. */
export interface ViewportElementLike {
  readonly clientWidth: number;
  readonly clientHeight: number;
}

/** What the tracker keeps of a ResizeObserver that is already observing the element (injectable for tests). */
export interface ResizeObserverLike {
  disconnect(): void;
}

export interface ViewportTrackerOptions {
  readonly element: ViewportElementLike;
  /** Device pixel ratio source (`window.devicePixelRatio`, or the `?dpr=` override). Read on every poll. */
  readonly getDeviceDpr: () => number;
  /**
   * DPR cap of the active quality settings for the current CSS size. Read on every poll, so a preset change is picked
   * up by itself.
   */
  readonly getDprCap: (widthCssPx: number, heightCssPx: number) => number;
  /**
   * Starts an observer that calls `onResize` when the element's box changes. Omitted: the element's client size
   * is read on every poll instead (fine for tests; in the browser a ResizeObserver avoids a layout read per frame).
   */
  readonly observe?: (onResize: () => void) => ResizeObserverLike;
}

export class ViewportTracker {
  /** The viewport in effect. The same object is updated in place by `poll()`: read it, do not keep a copy. */
  readonly current: ViewportSize;

  private readonly state: MutableViewport;
  private readonly options: ViewportTrackerOptions;
  private readonly observer: ResizeObserverLike | null;
  private sizeDirty = true;

  constructor(options: ViewportTrackerOptions) {
    this.options = options;
    this.state = { widthCssPx: 0, heightCssPx: 0, dpr: 1 };
    this.current = this.state;
    this.observer =
      options.observe?.(() => {
        this.sizeDirty = true;
      }) ?? null;
  }

  /**
   * Refreshes `current`. Returns `true` when width, height or DPR changed since the previous poll (always `true`
   * on the first poll with a non-empty element). An empty (0 x 0, hidden) element changes nothing.
   */
  poll(): boolean {
    const state = this.state;
    let changed = false;

    if (this.sizeDirty || this.observer === null) {
      const width = this.options.element.clientWidth;
      const height = this.options.element.clientHeight;
      if (width > 0 && height > 0) {
        this.sizeDirty = false;
        if (width !== state.widthCssPx || height !== state.heightCssPx) {
          state.widthCssPx = width;
          state.heightCssPx = height;
          changed = true;
        }
      }
    }

    const dpr = effectiveDpr(this.options.getDeviceDpr(), this.options.getDprCap(state.widthCssPx, state.heightCssPx));
    if (dpr !== state.dpr) {
      state.dpr = dpr;
      changed = state.widthCssPx > 0 && state.heightCssPx > 0;
    }

    return changed;
  }

  /** Forces the next poll to re-read the element size (after the canvas was replaced). */
  invalidate(): void {
    this.sizeDirty = true;
  }

  dispose(): void {
    this.observer?.disconnect();
  }
}
