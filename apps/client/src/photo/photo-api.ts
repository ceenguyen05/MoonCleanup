// Photo mode store + action API (no three, no DOM). The UI consumes it through its `PhotoUiPort`
// (`uiModule.photoPort.bind(api)`; this object satisfies that port structurally and adds the camera / lens controls).
//
//   api.getState()   immutable snapshot, a NEW object only when something changed (safe for useSyncExternalStore)
//   api.subscribe(l) listener called after every change; returns the unsubscribe
//   api.hudHidden()  true while photo mode is on AND the HUD is hidden: the HUD layer renders nothing when it is set
//   actions          setActive / toggle / setHideHud / setGrid / setFilter / setPreset / capture / setMode / setVfovDeg /
//                    setExposureEv / setDofStrength / setFocusDistanceM / setCinematic / setPauseSolo / resetCamera
//
// The controller (photo-controller.ts) owns the camera and the renderer; it reads requests from here once per frame.

import { clampEv, clampVfovDeg, PHOTO_VFOV_DEFAULT_DEG, type PhotoCameraMode } from "./photo-math";

export const PHOTO_GRIDS = ["off", "thirds"] as const;
export type PhotoGrid = (typeof PHOTO_GRIDS)[number];

/** Colour filters of the photo grade (display stage). `none` keeps the game's own look. */
export const PHOTO_FILTERS = ["none", "vivid", "warm", "cool", "mono", "noir"] as const;
export type PhotoFilter = (typeof PHOTO_FILTERS)[number];

/**
 * Presets: camera + lens bundles. `earthrise` aims at the Earth disk when it is above the horizon (falls back to a low
 * horizon shot) with a telephoto lens, a touch of under-exposure and a shallow focus.
 */
export const PHOTO_PRESETS = ["free", "wide", "portrait", "telephoto", "earthrise"] as const;
export type PhotoPreset = (typeof PHOTO_PRESETS)[number];

export interface PhotoState {
  // ---- the UI port's fields -----------------------------------------------------------------------------------------
  readonly active: boolean;
  readonly hideHud: boolean;
  readonly grid: PhotoGrid;
  readonly filters: readonly string[];
  readonly filter: string;
  readonly presets: readonly string[];
  readonly preset: string;
  readonly busy: boolean;
  readonly capturedCount: number;
  // ---- camera / lens ------------------------------------------------------------------------------------------------
  readonly mode: PhotoCameraMode;
  /** Vertical field of view in degrees, 15..90. */
  readonly vfovDeg: number;
  /** Exposure offset in stops, -2..+2. */
  readonly exposureEv: number;
  /** Depth-of-field strength 0..1 (0 = off, the DoF pass is skipped by its own uniform). */
  readonly dofStrength: number;
  /** Focus distance in metres. */
  readonly focusDistanceM: number;
  /** Cinematic tweak: full-quality DoF bokeh, vignette, soft contrast, render scale pinned to 1. Photo mode only. */
  readonly cinematic: boolean;
  /** Pause the Solo sim while photo mode is on (never in online play). */
  readonly pauseSoloSim: boolean;
  /** Last capture problem, or null. */
  readonly error: string | null;
}

export const PHOTO_FOCUS_MIN_M = 0.5;
export const PHOTO_FOCUS_MAX_M = 300;
export const PHOTO_FOCUS_DEFAULT_M = 8;

const FILTER_LIST: readonly string[] = PHOTO_FILTERS;
const PRESET_LIST: readonly string[] = PHOTO_PRESETS;

export const INITIAL_PHOTO_STATE: PhotoState = {
  active: false,
  hideHud: true,
  grid: "off",
  filters: FILTER_LIST,
  filter: "none",
  presets: PRESET_LIST,
  preset: "free",
  busy: false,
  capturedCount: 0,
  mode: "fly",
  vfovDeg: PHOTO_VFOV_DEFAULT_DEG,
  exposureEv: 0,
  dofStrength: 0,
  focusDistanceM: PHOTO_FOCUS_DEFAULT_M,
  cinematic: false,
  pauseSoloSim: false,
  error: null,
};

function isMember<T extends string>(list: readonly T[], v: string): v is T {
  return (list as readonly string[]).includes(v);
}

export class PhotoApi {
  private state: PhotoState = INITIAL_PHOTO_STATE;
  private readonly listeners = new Set<() => void>();
  private capturePending = false;
  private presetPending: PhotoPreset | null = null;
  private resetPending = false;
  /** Set by the controller: whether photo mode may start right now (menus closed, a game running). */
  canEnter: () => boolean = () => true;

  readonly getState = (): PhotoState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The HUD must draw nothing. */
  readonly hudHidden = (): boolean => this.state.active && this.state.hideHud;

  readonly setActive = (active: boolean): void => {
    if (active === this.state.active) return;
    if (active && !this.canEnter()) return;
    this.patch({ active, busy: active ? this.state.busy : false, error: null });
  };

  readonly toggle = (): void => this.setActive(!this.state.active);

  readonly setHideHud = (hide: boolean): void => this.patch({ hideHud: hide });

  readonly setGrid = (grid: string): void => {
    if (isMember(PHOTO_GRIDS, grid)) this.patch({ grid });
  };

  readonly setFilter = (filter: string): void => {
    if (isMember(PHOTO_FILTERS, filter)) this.patch({ filter });
  };

  /** Applies a preset: the controller poses the camera and writes lens / exposure back through the setters. */
  readonly setPreset = (preset: string): void => {
    if (!isMember(PHOTO_PRESETS, preset)) return;
    this.patch({ preset });
    if (this.state.active) this.presetPending = preset;
  };

  /** Asks for a native-DPR PNG of the next frame. */
  readonly capture = (): void => {
    if (!this.state.active || this.state.busy) return;
    this.capturePending = true;
    this.patch({ busy: true, error: null });
  };

  readonly setMode = (mode: PhotoCameraMode): void => this.patch({ mode });

  readonly setVfovDeg = (deg: number): void => this.patch({ vfovDeg: clampVfovDeg(deg) });

  readonly setExposureEv = (ev: number): void => this.patch({ exposureEv: clampEv(ev) });

  readonly setDofStrength = (strength: number): void =>
    this.patch({ dofStrength: Math.min(1, Math.max(0, Number.isFinite(strength) ? strength : 0)) });

  readonly setFocusDistanceM = (m: number): void =>
    this.patch({
      focusDistanceM: Math.min(
        PHOTO_FOCUS_MAX_M,
        Math.max(PHOTO_FOCUS_MIN_M, Number.isFinite(m) ? m : PHOTO_FOCUS_DEFAULT_M),
      ),
    });

  readonly setCinematic = (on: boolean): void => this.patch({ cinematic: on });

  readonly setPauseSolo = (on: boolean): void => this.patch({ pauseSoloSim: on });

  /** Camera back to where photo mode started. */
  readonly resetCamera = (): void => {
    if (this.state.active) this.resetPending = true;
  };

  // ---- controller side ----------------------------------------------------------------------------------------------

  consumeCapture(): boolean {
    const v = this.capturePending;
    this.capturePending = false;
    return v;
  }

  consumePreset(): PhotoPreset | null {
    const v = this.presetPending;
    this.presetPending = null;
    return v;
  }

  consumeReset(): boolean {
    const v = this.resetPending;
    this.resetPending = false;
    return v;
  }

  /** Capture finished (`error` null = saved). */
  finishCapture(error: string | null): void {
    this.patch({
      busy: false,
      error,
      capturedCount: error === null ? this.state.capturedCount + 1 : this.state.capturedCount,
    });
  }

  /** Lens / exposure written by a preset (does not flip the preset back to "free"). */
  applyLens(vfovDeg: number, exposureEv: number, dofStrength: number, focusDistanceM: number): void {
    this.patch({
      vfovDeg: clampVfovDeg(vfovDeg),
      exposureEv: clampEv(exposureEv),
      dofStrength: Math.min(1, Math.max(0, dofStrength)),
      focusDistanceM: Math.min(PHOTO_FOCUS_MAX_M, Math.max(PHOTO_FOCUS_MIN_M, focusDistanceM)),
    });
  }

  /** Lens zoom by the wheel: keeps the active preset label (the lens is only nudged). */
  nudgeVfov(deg: number): void {
    this.patch({ vfovDeg: clampVfovDeg(deg) });
  }

  private patch(p: Partial<{ -readonly [K in keyof PhotoState]: PhotoState[K] }>): void {
    const s = this.state;
    let changed = false;
    for (const key of Object.keys(p) as (keyof PhotoState)[]) {
      if (p[key as keyof typeof p] !== s[key]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.state = { ...s, ...p };
    for (const l of [...this.listeners]) l();
  }
}
