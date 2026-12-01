// Spot Check UI state: a UI-local typed external store (the shared `UiState` has no Spot Check slice). The sim answers the
// ping with the nearest non-Polished plot within range (GDD section 16: ground arrow + world marker); the app calls the
// setters below. The arrow's per-frame rotation is NOT in the store: `setSpotCheckArrow(relativeDeg)` writes one whole-degree
// rotate to the arrow element (same pattern as the compass track), so a turning player costs no React render.

import { createMiniStore, useMiniStore, type MiniStore } from "./mini-store";
import { SPOT_CHECK_BASE_RANGE_M } from "./shine-model";

export type SpotCheckPhase = "idle" | "found" | "none" | "cooldown";

export interface SpotCheckState {
  /** Increments per ping answer (keys the pulse ring and the result card). */
  readonly seq: number;
  readonly phase: SpotCheckPhase;
  /** Active ping range in metres (300 base; 600 with the Finisher Certification). */
  readonly rangeM: number;
  /** Display label of the found plot, or `null`. */
  readonly plotLabel: string | null;
  /** Whole metres to the found plot (updated while tracking). */
  readonly distanceM: number;
  /** Absolute compass bearing of the found plot in whole degrees (0 = north, clockwise), or `null`. */
  readonly bearingDeg: number | null;
  /** Seconds until the next ping, shown with `cooldown`. */
  readonly cooldownS: number;
  /** The result card is up (auto-dismissed by the UI after its TTL; the arrow keeps tracking). */
  readonly cardOpen: boolean;
}

export interface SpotCheckFound {
  readonly plotLabel: string;
  readonly distanceM: number;
  /** Absolute compass bearing in degrees. */
  readonly bearingDeg: number;
}

export interface SpotCheckStore extends MiniStore<SpotCheckState> {
  /** Range changes (Finisher Certification). */
  readonly setRange: (rangeM: number) => void;
  /** The nearest non-Polished plot within range. */
  readonly notifyFound: (found: SpotCheckFound) => void;
  /** Nothing unpolished within range: DOT says so and suggests the Survey Globe. */
  readonly notifyNone: () => void;
  /** The ping is on cooldown. */
  readonly notifyCooldown: (seconds: number) => void;
  /** Live distance to the tracked plot (whole metres, change-only; call at 10 Hz or so). */
  readonly updateDistance: (distanceM: number) => void;
  /** The tracked plot was polished, or the player left: arrow, marker and card go away. */
  readonly clearTracking: () => void;
  readonly dismissCard: (seq: number) => void;
  readonly clear: () => void;
}

const INITIAL: SpotCheckState = {
  seq: 0,
  phase: "idle",
  rangeM: SPOT_CHECK_BASE_RANGE_M,
  plotLabel: null,
  distanceM: 0,
  bearingDeg: null,
  cooldownS: 0,
  cardOpen: false,
};

export function createSpotCheckStore(): SpotCheckStore {
  const store = createMiniStore<SpotCheckState>(INITIAL);
  const patch = (next: Partial<SpotCheckState>): void => store.replace({ ...store.getState(), ...next });
  return {
    ...store,
    setRange: (rangeM) => {
      if (rangeM === store.getState().rangeM) return;
      patch({ rangeM });
    },
    notifyFound: (found) =>
      patch({
        seq: store.getState().seq + 1,
        phase: "found",
        plotLabel: found.plotLabel,
        distanceM: Math.round(found.distanceM),
        bearingDeg: Math.round(((found.bearingDeg % 360) + 360) % 360) % 360,
        cooldownS: 0,
        cardOpen: true,
      }),
    notifyNone: () =>
      patch({
        seq: store.getState().seq + 1,
        phase: "none",
        plotLabel: null,
        distanceM: 0,
        bearingDeg: null,
        cooldownS: 0,
        cardOpen: true,
      }),
    notifyCooldown: (seconds) => {
      const current = store.getState();
      // A cooldown refusal keeps an active track; it only shows the card.
      patch({
        seq: current.seq + 1,
        phase: current.phase === "found" ? "found" : "cooldown",
        cooldownS: Math.max(1, Math.ceil(seconds)),
        cardOpen: true,
      });
    },
    updateDistance: (distanceM) => {
      const current = store.getState();
      const whole = Math.round(distanceM);
      if (current.phase !== "found" || whole === current.distanceM) return;
      patch({ distanceM: whole });
    },
    clearTracking: () => {
      const current = store.getState();
      if (current.phase === "idle" && !current.cardOpen) return;
      patch({ phase: "idle", plotLabel: null, distanceM: 0, bearingDeg: null, cooldownS: 0, cardOpen: false });
    },
    dismissCard: (seq) => {
      const current = store.getState();
      if (current.seq !== seq || !current.cardOpen) return;
      patch({ cardOpen: false, phase: current.phase === "found" ? "found" : "idle" });
    },
    clear: () => store.replace({ ...INITIAL, rangeM: store.getState().rangeM }),
  };
}

/** The app-wide store. */
export const spotCheckStore: SpotCheckStore = createSpotCheckStore();

export const notifySpotCheckFound = (found: SpotCheckFound): void => spotCheckStore.notifyFound(found);
export const notifySpotCheckNone = (): void => spotCheckStore.notifyNone();
export const notifySpotCheckCooldown = (seconds: number): void => spotCheckStore.notifyCooldown(seconds);
export const setSpotCheckRange = (rangeM: number): void => spotCheckStore.setRange(rangeM);
export const updateSpotCheckDistance = (distanceM: number): void => spotCheckStore.updateDistance(distanceM);
export const clearSpotCheck = (): void => spotCheckStore.clearTracking();

export function useSpotCheck<S>(selector: (state: SpotCheckState) => S): S {
  return useMiniStore(spotCheckStore, selector);
}

// ---- Arrow writer (direct DOM; no React per frame) ---------------------------------------------------------------------

export const SPOT_ARROW_ATTR = "data-mc-spot-arrow";

let arrowEl: HTMLElement | null = null;
let arrowLast = Number.NaN;

/**
 * Rotates the ground-arrow glyph to `relativeDeg` (bearing of the plot minus the player's heading, degrees, clockwise,
 * 0 = straight ahead). Whole degrees, change-only, rotate only (never scale). A no-op while no arrow is mounted.
 */
export function setSpotCheckArrow(relativeDeg: number): void {
  if (arrowEl === null || !arrowEl.isConnected) {
    arrowEl = typeof document === "undefined" ? null : document.querySelector<HTMLElement>(`[${SPOT_ARROW_ATTR}]`);
    arrowLast = Number.NaN;
  }
  if (arrowEl === null) return;
  const whole = Math.round((((relativeDeg % 360) + 540) % 360) - 180);
  if (whole === arrowLast) return;
  arrowLast = whole;
  arrowEl.style.transform = `rotate(${whole}deg)`;
}
