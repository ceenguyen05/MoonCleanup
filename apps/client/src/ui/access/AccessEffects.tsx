// Mirrors the accessibility preferences onto the UI root, so CSS does the work (tokens/access.css): `data-cb` swaps the
// semantic and plot-state palette variables, `data-contrast` strengthens glass and text, `--mc-text-boost` grows every
// type size and line height token. It also publishes the colour-blind mode on <html data-mc-color-blind> and as a
// `mc:access` window event, so an in-world overlay (renderer / post) can follow it without the UI importing three.js.

import { useEffect, type ReactElement } from "react";
import { useUi } from "../ui-context";
import { useAccess } from "./access-store";

export const ACCESS_EVENT = "mc:access";

/** Smallest text boost the viewport cap allows, and the window height (CSS px) that allows each +1.0 of boost per 400 px. */
const BOOST_FLOOR = 1.25;
const BOOST_PX_PER_UNIT = 400;

/** The player's Larger text percent, limited so the HUD still fits: `min(setting, max(1.25, innerHeight / 400))`. */
export function effectiveTextBoost(textSizePct: number, viewportHeightCssPx: number): number {
  const wanted = textSizePct / 100;
  if (!Number.isFinite(viewportHeightCssPx) || viewportHeightCssPx <= 0) return wanted;
  return Math.round(Math.min(wanted, Math.max(BOOST_FLOOR, viewportHeightCssPx / BOOST_PX_PER_UNIT)) * 100) / 100;
}

export function AccessEffects(): ReactElement | null {
  const { host, win } = useUi();
  const colorBlind = useAccess((state) => state.colorBlind);
  const textSizePct = useAccess((state) => state.textSizePct);
  const highContrast = useAccess((state) => state.highContrast);

  useEffect(() => {
    host.dataset["cb"] = colorBlind;
    host.dataset["contrast"] = highContrast ? "high" : "normal";
    // Larger text is capped by the viewport height so 200 % on a small window still fits (the setting itself is kept).
    const applyBoost = (): void =>
      host.style.setProperty("--mc-text-boost", String(effectiveTextBoost(textSizePct, win.innerHeight)));
    applyBoost();
    win.addEventListener("resize", applyBoost);
    const root = win.document.documentElement;
    root.dataset["mcColorBlind"] = colorBlind;
    win.dispatchEvent(new CustomEvent(ACCESS_EVENT, { detail: { colorBlind, textSizePct, highContrast } }));
    return () => win.removeEventListener("resize", applyBoost);
  }, [host, win, colorBlind, textSizePct, highContrast]);

  return null;
}
