// Local event types of exploration (M2-W1-T02), emitted through MoonRoomSim `onWorldEvent` next to the contract event
// `collectible.found` (which keeps carrying the Lumens). New, not in SimEventMap yet; for the contracts owner to promote:
//   - `stray_cargo.found`: which placement was picked up (the contract event only carries the size).
//   - `survey.scanned`: a Survey Point scan completed, with the DOT memo to show (survey-memos.json).

import type { Tick } from "@moon-cleanup/shared";
import type { StrayCargoPlacementSize } from "@moon-cleanup/game-data";

export interface StrayCargoFoundEvent {
  readonly tick: Tick;
  readonly actorSlot: number;
  /** Placement index (stray-cargo.json order) and id (`cargo.<size>_<nn>`). */
  readonly index: number;
  readonly placementId: string;
  readonly size: StrayCargoPlacementSize;
  readonly lm: number;
  /** Placements found by the shift so far / in total. */
  readonly foundCount: number;
  readonly total: number;
}

export interface SurveyScannedEvent {
  readonly tick: Tick;
  readonly actorSlot: number;
  /** `survey.<id>` (collectibles.json). */
  readonly surveyId: string;
  /** collectibles.json featureName. */
  readonly featureName: string;
  /** DOT memo (survey-memos.json): presentation shows it as a DOT message. */
  readonly memoTitle: string;
  readonly memo: string;
  readonly lm: number;
  readonly scannedCount: number;
  readonly total: number;
}

export interface ExplorationEventMap {
  "stray_cargo.found": StrayCargoFoundEvent;
  "survey.scanned": SurveyScannedEvent;
}
