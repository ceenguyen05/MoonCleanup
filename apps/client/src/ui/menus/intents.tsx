// Player intents the menus raise. The UI never changes sim state: a click calls one of these callbacks and the integrator
// (app composition root) routes it to gameplay / net, which validates it and answers through the store (`desk`, `board`,
// `wallet`, `holster`). The default port does nothing, so the UI renders and tests without a backend.

import { createContext, useContext } from "react";
import { QUALITY_PRESET_IDS, type QualityPresetId } from "@moon-cleanup/shared";

export const QUALITY_PRESETS = QUALITY_PRESET_IDS;
/** Same values as the render module's `DynresPreference` (the UI does not import render). */
export const DYNRES_PREFERENCE_CHOICES = ["sharpness", "framerate"] as const;
export type DynresPreferenceChoice = (typeof DYNRES_PREFERENCE_CHOICES)[number];
export type QualityPreset = QualityPresetId;

export interface UiIntentPort {
  /** Requisitions Desk: buy (or level up) `itemId` (`tool.<id>` / `gear.<id>`). */
  readonly purchaseDeskItem: (itemId: string) => void;
  /** Ops Console: promote `nodeId` (`node.<id>`) one level. */
  readonly purchaseBoardNode: (nodeId: string) => void;
  /**
   * Settings: the player chose a render quality preset. Wire to `quality.setPreset(preset, "user")`; the render module
   * answers with `quality.changed`, which the UI mirrors (clamped to what the backend offers).
   */
  readonly setQualityPreset: (preset: QualityPreset) => void;
  readonly fullResolution?: { readonly get: () => boolean; readonly set: (on: boolean) => void };
  /**
   * Settings > Graphics: "Prefer: Sharpness / Frame rate" (how adaptive resolution trades pixels for fps). `get` returns
   * the effective value (the player's choice, else the preset's default, which follows preset changes). Absent: hidden.
   */
  readonly dynresPreference?: {
    readonly get: () => DynresPreferenceChoice;
    readonly set: (preference: DynresPreferenceChoice) => void;
  };
  /**
   * Settings: the rebinding screen opened (`true`) or closed (`false`), so the input layer can pause gameplay bindings
   * while the player is remapping. The screen itself is drawn by the UI over `UiModuleOptions.controls`.
   */
  readonly openControls: (open?: boolean) => void;
  /** Settings > Controls: Plot Card activation, tap-to-toggle or hold-to-show. Wire to input + persistence. */
  readonly setPlotCardMode: (mode: PlotCardActivation) => void;
  /**
   * Requisitions Desk "Track" button: track `itemId` as the Next Requisition (`null` stops tracking). Wire to
   * `LocalRoomHost.setTrackedRequisition`. Absent: the Desk shows no Track button.
   */
  readonly trackRequisition?: (itemId: string | null) => void;
  /** Settings: Earth-feel Comfort (accessibility). Absent: the toggle is hidden. */
  readonly comfort?: { readonly get: () => boolean; readonly set: (on: boolean) => void };
}

/** Same values as the input layer's `PlotCardMode` (the UI does not import gameplay). */
export const PLOT_CARD_ACTIVATIONS = ["toggle", "hold"] as const;
export type PlotCardActivation = (typeof PLOT_CARD_ACTIVATIONS)[number];

const noop = (): void => undefined;

export const NO_INTENTS: UiIntentPort = {
  purchaseDeskItem: noop,
  purchaseBoardNode: noop,
  setQualityPreset: noop,
  openControls: noop,
  setPlotCardMode: noop,
};

export const UiIntentsContext = createContext<UiIntentPort>(NO_INTENTS);

export function useUiIntents(): UiIntentPort {
  return useContext(UiIntentsContext);
}
