// Intents the meta UI raises. The UI never changes sim state: a click calls one of these and the app routes it through
// RoomHost.sendIntent (`ending_skip`, `ending_continue`, `beacon_run_start`, `beacon_run_cancel`, `locker_buy`,
// `locker_equip`, `renewal_start`, `renewal_cancel`; see `app/social-meta-ports.ts`). The defaults do nothing.

import { createContext, useContext } from "react";

export interface MetaIntentPort {
  /** Skip the rest of the ending for yourself (the host answers `skip_locked` on a first viewing). */
  readonly endingSkip: () => void;
  /** Leave the Contract Fulfilled card for the Showcase Moon. */
  readonly endingContinue: () => void;
  /** Start a Beacon Run between two placed Flare Beacons (0..11). */
  readonly beaconRunStart: (fromBeacon: number, toBeacon: number) => void;
  readonly beaconRunCancel: () => void;
  readonly lockerBuy: (itemId: string) => void;
  /** `null` unequips. */
  readonly lockerEquip: (itemId: string | null) => void;
  /** Holder (or Solo player): start the Contract Renewal countdown (`renewal_start`). */
  readonly renewalStart: () => void;
  /** Any member: cancel a running Renewal countdown (`renewal_cancel`). */
  readonly renewalCancel: () => void;
}

const noop = (): void => undefined;

export const NO_META_INTENTS: MetaIntentPort = {
  endingSkip: noop,
  endingContinue: noop,
  beaconRunStart: noop,
  beaconRunCancel: noop,
  lockerBuy: noop,
  lockerEquip: noop,
  renewalStart: noop,
  renewalCancel: noop,
};

export const UiMetaIntentsContext = createContext<MetaIntentPort>(NO_META_INTENTS);

export function useMetaIntents(): MetaIntentPort {
  return useContext(UiMetaIntentsContext);
}
