// "Is the in-game HUD revealed?" The shift layers (HUD, Dock, suit, travel, ...) are mounted early and hidden while the
// loading screen or a menu is up, so the first reveal is a visibility flip instead of a ~300 ms React commit + layout.
// Hidden layers are `inert` (not tabbable, not announced); window-level hotkeys inside them also read this flag so a key
// pressed before the reveal cannot flip invisible state. The default is `true`, so a layer rendered on its own (tests,
// the HUD bench) behaves as before.

import { createContext, useContext } from "react";

const HudLiveContext = createContext(true);

export const HudLiveProvider = HudLiveContext.Provider;

/** `false` while the shift layers are mounted but not yet revealed. */
export function useHudLive(): boolean {
  return useContext(HudLiveContext);
}
