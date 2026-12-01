// Context of the Open to friends / Return to solo controller. UiRoot creates the controller from the app's
// `SoloHandoffPort` (absent: the Settings section does not render) and provides it to the menus.

import { createContext, useContext, useSyncExternalStore } from "react";
import { HANDOFF_IDLE, type HandoffController, type HandoffState } from "./handoff-model";

export const UiHandoffContext = createContext<HandoffController | null>(null);

export function useHandoffController(): HandoffController | null {
  return useContext(UiHandoffContext);
}

const NO_SUBSCRIBE = (): (() => void) => () => undefined;
const IDLE = (): HandoffState => HANDOFF_IDLE;

/** Controller state (idle when there is no controller). */
export function useHandoffState(controller: HandoffController | null): HandoffState {
  return useSyncExternalStore(
    controller === null ? NO_SUBSCRIBE : controller.subscribe,
    controller === null ? IDLE : controller.getState,
    IDLE,
  );
}
