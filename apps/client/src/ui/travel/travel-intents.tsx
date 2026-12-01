// Intents the travel UI raises. The UI never changes sim state: a click calls one of these and the integrator routes it
// through RoomHost.sendIntent (`relay_teleport`, `outpost_recall`); the sim answers with events and the readout feed.

import { createContext, useContext } from "react";

export interface TravelIntentPort {
  /** Start a Relay Pad teleport to a visited site (`relay_teleport { outpostId }`). */
  readonly relayTeleport: (outpostId: string) => void;
  /** Start the Outpost Recall hold (`outpost_recall { action: "start" }`). */
  readonly outpostRecall: () => void;
  /** Cancel the travel in progress (`outpost_recall { action: "cancel" }` for a recall; a relay windup cancel for a relay). */
  readonly cancelTravel: () => void;
}

const noop = (): void => undefined;

export const NO_TRAVEL_INTENTS: TravelIntentPort = { relayTeleport: noop, outpostRecall: noop, cancelTravel: noop };

export const UiTravelIntentsContext = createContext<TravelIntentPort>(NO_TRAVEL_INTENTS);

export function useTravelIntents(): TravelIntentPort {
  return useContext(UiTravelIntentsContext);
}
