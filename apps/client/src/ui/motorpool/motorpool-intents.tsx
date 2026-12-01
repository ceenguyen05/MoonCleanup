// Intents the Motor Pool panel raises. The UI never changes sim state: a click calls one of these and the integrator
// routes it (purchase port for buying, `vehicle_summon` / `vehicle_store` through RoomHost.sendIntent for the garage).

import { createContext, useContext } from "react";

export interface MotorPoolIntentPort {
  /** Requisition a vehicle (`vehicle.<id>`) or an upgrade line level (`vehicle_upgrade.<line>.<vehicle>`). */
  readonly purchase: (itemId: string, priceLm: number) => void;
  /** Call the player's vehicle of `kindId` out of the Motor Pool they stand at. */
  readonly summon: (kindId: string) => void;
  /** Send the player's vehicle home. */
  readonly store: () => void;
}

const noop = (): void => undefined;

export const NO_MOTOR_POOL_INTENTS: MotorPoolIntentPort = { purchase: noop, summon: noop, store: noop };

export const UiMotorPoolIntentsContext = createContext<MotorPoolIntentPort>(NO_MOTOR_POOL_INTENTS);

export function useMotorPoolIntents(): MotorPoolIntentPort {
  return useContext(UiMotorPoolIntentsContext);
}
