// Intents the suit gear UI raises. The UI never changes sim state: a click calls one of these and the integrator routes it
// to the gameplay suit module (the same path as the N / lamp-cycle and Ballast keys), which answers through the `suit` slice.

import { createContext, useContext } from "react";
import type { UiLampMode } from "@moon-cleanup/shared";

export interface SuitIntentPort {
  /** Set the Crown Lamp / Lowlight Visor mode (`"visor"` turns the Visor on, `"lamp"` or `"off"` turns it off). */
  readonly setLampMode: (mode: UiLampMode) => void;
  /** Turn Ballast Soles on or off for yourself. */
  readonly setBallast: (on: boolean) => void;
}

const noop = (): void => undefined;

export const NO_SUIT_INTENTS: SuitIntentPort = { setLampMode: noop, setBallast: noop };

export const UiSuitIntentsContext = createContext<SuitIntentPort>(NO_SUIT_INTENTS);

export function useSuitIntents(): SuitIntentPort {
  return useContext(UiSuitIntentsContext);
}
