// Shared HUD write rate, kept out of hud-writer so feeds do not pull the UI barrel.

/** Highest rate the writer patches continuous slices (Cell gauge, Shine, day ring). Below the store's 15 Hz. */
export const HUD_WRITE_HZ = 10;
