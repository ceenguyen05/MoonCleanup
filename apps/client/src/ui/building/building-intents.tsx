// Intents the Build palette raises. The UI never changes sim or tool state: a click calls one of these and the integrator
// routes it to the build tool (selection state) and echoes the result back through the readout feed.

import { createContext, useContext } from "react";
import type { BuildCategoryId } from "./building-model";

export interface BuildIntentPort {
  readonly selectCategory: (category: BuildCategoryId) => void;
  /** Select a shape (the integrator keeps the current thickness variant when the new shape has it, else the first). */
  readonly selectShape: (shape: string) => void;
  /** Select a thickness variant: the catalogue piece id (`piece.deck_square_2m_t025`). */
  readonly selectPiece: (pieceId: string) => void;
  readonly selectFinish: (finishId: string) => void;
  /** +1 = clockwise (quarter-turn or the tool's step), -1 = counter-clockwise. */
  readonly rotate: (direction: 1 | -1) => void;
  /** Cycle 1 m grid, 0.5 m grid, free. */
  readonly cycleSnap: () => void;
  /** Holster the Assembly Gun (leave build mode). */
  readonly exit: () => void;
}

const noop = (): void => undefined;

export const NO_BUILD_INTENTS: BuildIntentPort = {
  selectCategory: noop,
  selectShape: noop,
  selectPiece: noop,
  selectFinish: noop,
  rotate: noop,
  cycleSnap: noop,
  exit: noop,
};

export const UiBuildIntentsContext = createContext<BuildIntentPort>(NO_BUILD_INTENTS);

export function useBuildIntents(): BuildIntentPort {
  return useContext(UiBuildIntentsContext);
}
