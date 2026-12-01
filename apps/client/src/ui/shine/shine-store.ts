// Shine extras: a UI-local typed external store for what the shared `UiState.shine` slice has no room for: the per-member
// Shine split (co-op: Shine is shared, the contributors are who earned it) and the latest milestone celebration. The meter
// value itself still comes from `state.shine.pct`. Gameplay / net write only through the setters below
// (`setShineContributors`, `notifyShineMilestone`); the HUD reads with `useMiniStore` selectors.

import { createMiniStore, useMiniStore, type MiniStore } from "./mini-store";
import { SHINE_CONTRIBUTOR_MAX, sameContributors, type ShineContributor } from "./shine-model";

export interface ShineMilestoneEvent {
  /** Increments per celebration (keys the stamp; the same milestone twice still re-plays). */
  readonly seq: number;
  /** Whole percent, e.g. 25. */
  readonly pct: number;
}

export interface ShineExtraState {
  /** Crew rows, largest first; empty or one row = solo (no "shared" chrome). */
  readonly contributors: readonly ShineContributor[];
  readonly milestone: ShineMilestoneEvent | null;
}

export interface ShineExtraStore extends MiniStore<ShineExtraState> {
  /** Replaces the crew split (at most ~15 Hz); sorted largest first, capped at 6, change-only at 0.01 % resolution. */
  readonly setContributors: (rows: readonly ShineContributor[]) => void;
  /** A Shine milestone celebration fired (`frac` 0..1, e.g. 0.25). */
  readonly notifyMilestone: (frac: number) => void;
  readonly dismissMilestone: (seq: number) => void;
  /** Leaving the shift. */
  readonly clear: () => void;
}

const EMPTY: ShineExtraState = { contributors: [], milestone: null };

export function createShineExtraStore(): ShineExtraStore {
  const store = createMiniStore<ShineExtraState>(EMPTY);
  let seq = 0;
  return {
    ...store,
    setContributors: (rows) => {
      const sorted = [...rows].sort((a, b) => b.pct - a.pct).slice(0, SHINE_CONTRIBUTOR_MAX);
      const current = store.getState();
      if (sameContributors(current.contributors, sorted)) return;
      store.replace({ ...current, contributors: sorted });
    },
    notifyMilestone: (frac) => {
      seq += 1;
      store.replace({ ...store.getState(), milestone: { seq, pct: Math.round(frac * 100) } });
    },
    dismissMilestone: (which) => {
      const current = store.getState();
      if (current.milestone === null || current.milestone.seq !== which) return;
      store.replace({ ...current, milestone: null });
    },
    clear: () => store.replace(EMPTY),
  };
}

/** The app-wide store. */
export const shineExtraStore: ShineExtraStore = createShineExtraStore();

/** Feed (sim presenter): who earned the shared Shine. */
export function setShineContributors(rows: readonly ShineContributor[]): void {
  shineExtraStore.setContributors(rows);
}

/** Feed (sim event `shine.milestone`): play the celebration. */
export function notifyShineMilestone(frac: number): void {
  shineExtraStore.notifyMilestone(frac);
}

export function useShineExtra<S>(selector: (state: ShineExtraState) => S): S {
  return useMiniStore(shineExtraStore, selector);
}
