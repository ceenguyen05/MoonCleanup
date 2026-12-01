// Requisition pings: a UI-local typed external store. The Next Requisition tracker pings when the funded fraction crosses
// 25 / 50 / 75 % (economy.requisitionPingFracs). Feed it either the funded fraction every tick (`feedRequisitionFunding`: it
// detects the crossing itself, never pings for a baseline or on item switch) or an explicit sim event (`notifyRequisitionPing`).
// The active ping carries an optional compass bearing (the Requisitions Desk / Motor Pool) for the compass marker.

import { createMiniStore, useMiniStore, type MiniStore } from "./mini-store";
import { crossedPingIndex, REQUISITION_PING_FRACS } from "./shine-model";

export interface RequisitionPing {
  readonly seq: number;
  /** The fraction that was crossed, 0..1. */
  readonly frac: number;
  /** Index of that fraction in the ping table (0-based). */
  readonly index: number;
  /** Number of ping fractions (3). */
  readonly count: number;
  readonly itemId: string | null;
  /** Absolute compass bearing in whole degrees to where the Requisition can be claimed, or `null` (no marker). */
  readonly bearingDeg: number | null;
}

export interface PingState {
  readonly active: RequisitionPing | null;
}

export interface PingStore extends MiniStore<PingState> {
  readonly notifyPing: (frac: number, itemId: string | null, bearingDeg: number | null) => void;
  /** Funded fraction of the Next Requisition (0..1). Pings once per crossing; resets silently when the item changes. */
  readonly feedFunding: (itemId: string | null, fundedFrac: number, bearingDeg: number | null) => void;
  readonly dismiss: (seq: number) => void;
  readonly clear: () => void;
}

const EMPTY: PingState = { active: null };

export function createPingStore(fracs: readonly number[] = REQUISITION_PING_FRACS): PingStore {
  const store = createMiniStore<PingState>(EMPTY);
  let seq = 0;
  let lastItem: string | null | undefined;
  let lastFrac = 0;

  const raise = (index: number, itemId: string | null, bearingDeg: number | null): void => {
    seq += 1;
    store.replace({
      active: {
        seq,
        frac: fracs[index]!,
        index,
        count: fracs.length,
        itemId,
        bearingDeg: bearingDeg === null ? null : ((Math.round(bearingDeg) % 360) + 360) % 360,
      },
    });
  };

  return {
    ...store,
    notifyPing: (frac, itemId, bearingDeg) => {
      let index = 0;
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < fracs.length; i++) {
        const gap = Math.abs(fracs[i]! - frac);
        if (gap < best) {
          best = gap;
          index = i;
        }
      }
      raise(index, itemId, bearingDeg);
    },
    feedFunding: (itemId, fundedFrac, bearingDeg) => {
      if (itemId !== lastItem) {
        // New Requisition (or first feed): take the baseline without pinging; drop a stale marker.
        lastItem = itemId;
        lastFrac = fundedFrac;
        if (store.getState().active !== null) store.replace(EMPTY);
        return;
      }
      const index = crossedPingIndex(lastFrac, fundedFrac, fracs);
      lastFrac = fundedFrac;
      if (index >= 0) raise(index, itemId, bearingDeg);
    },
    dismiss: (which) => {
      const active = store.getState().active;
      if (active === null || active.seq !== which) return;
      store.replace(EMPTY);
    },
    clear: () => {
      lastItem = undefined;
      lastFrac = 0;
      store.replace(EMPTY);
    },
  };
}

/** The app-wide store. */
export const pingStore: PingStore = createPingStore();

export const notifyRequisitionPing = (frac: number, itemId: string | null, bearingDeg: number | null): void =>
  pingStore.notifyPing(frac, itemId, bearingDeg);

export const feedRequisitionFunding = (itemId: string | null, fundedFrac: number, bearingDeg: number | null): void =>
  pingStore.feedFunding(itemId, fundedFrac, bearingDeg);

export function usePing<S>(selector: (state: PingState) => S): S {
  return useMiniStore(pingStore, selector);
}
