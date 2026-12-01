// Intents the Beacon Run UI raises. The UI never changes sim state: a click calls one of these and the app routes it through
// RoomHost.sendIntent (`beacon_run_start` with the optional `course` field, `beacon_run_cancel`; see
// `app/beacon-run-wiring.ts`). Solo: the worker routes META_ENDING_INTENT_KINDS to the sim. Online: the meta intent family.
// `createBeaconRunPortHandle` is the late-bound delegate: calls before `bind` do nothing.

import type { BeaconRunCourseMode } from "@moon-cleanup/shared";
import { createContext, useContext } from "react";

export interface BeaconRunIntentPort {
  /**
   * Start a run. `leg` / `course`: from -> to; `circuit`: from (to is ignored by the sim but still sent, 0..11).
   * The sim refuses with `meta.refused` (not_in_vehicle, not_at_start, same_beacon, leg_too_short ...).
   */
  readonly start: (mode: BeaconRunCourseMode, fromBeacon: number, toBeacon: number) => void;
  readonly cancel: () => void;
}

const noop = (): void => undefined;

export const NO_BEACON_RUN_INTENTS: BeaconRunIntentPort = { start: noop, cancel: noop };

export interface BeaconRunPortHandle {
  readonly port: BeaconRunIntentPort;
  /** Binds the real implementation (null unbinds). */
  bind(impl: BeaconRunIntentPort | null): void;
}

export function createBeaconRunPortHandle(): BeaconRunPortHandle {
  let impl: BeaconRunIntentPort | null = null;
  return {
    port: {
      start: (mode, from, to) => impl?.start(mode, from, to),
      cancel: () => impl?.cancel(),
    },
    bind: (next) => {
      impl = next;
    },
  };
}

/** The app-wide late-bound port: the layer's default intents; `app/beacon-run-wiring.ts` binds it. */
export const beaconRunPortHandle: BeaconRunPortHandle = createBeaconRunPortHandle();

export const BeaconRunIntentsContext = createContext<BeaconRunIntentPort>(beaconRunPortHandle.port);

export function useBeaconRunIntents(): BeaconRunIntentPort {
  return useContext(BeaconRunIntentsContext);
}
