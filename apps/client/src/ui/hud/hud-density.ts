// HUD density: how much vertical room the HUD has once the HUD scale and the Larger text setting are counted. The side
// stacks are tall (wallet, Next Requisition, Induction, Shine, Milestones, Plot Card) and the bottom rails sit at a fixed
// height, so on a short or heavily scaled window the lower-priority cards step aside instead of overlapping:
//   full     every card
//   compact  Induction shows the current step only
//   tight    Induction shrinks to its header; Next Requisition and the Milestones card are hidden
//   minimal  Induction and the Plot Card are hidden too (wallet, Shine, Holster, prompts and DOT always stay)
// Pure thresholds first, then the hook that reads the live tokens. Nothing runs per frame.

import { useEffect, useState } from "react";
import { ACCESS_EVENT } from "../access/AccessEffects";
import { useUi, useUiSelector } from "../ui-context";

export type HudDensity = "full" | "compact" | "tight" | "minimal";

/** Window height in token-free units: viewport CSS px divided by the HUD scale and the text boost. */
export function effectiveHeight(viewportHeightCssPx: number, hudScale: number, textBoost: number): number {
  const divisor = Math.max(0.1, hudScale) * Math.max(0.1, textBoost);
  return viewportHeightCssPx / divisor;
}

export function densityFor(height: number, width = Infinity): HudDensity {
  if (height >= 900 && width >= 980) return "full";
  if (height >= 640 && width >= 760) return "compact";
  if (height >= 440) return "tight";
  return "minimal";
}

export function useHudDensity(): HudDensity {
  const { host, win } = useUi();
  const hudScalePct = useUiSelector((state) => state.settings.hudScalePct);
  const [density, setDensity] = useState<HudDensity>("full");
  useEffect(() => {
    // Component tests pass a bare window stand-in: no live tokens to read, so the HUD stays at full density.
    if (typeof win.getComputedStyle !== "function" || typeof win.addEventListener !== "function") return undefined;
    const read = (): void => {
      const style = win.getComputedStyle(host);
      const scale = parseFloat(style.getPropertyValue("--mc-hud-scale")) || 1;
      const boost = parseFloat(style.getPropertyValue("--mc-text-boost")) || 1;
      const height = effectiveHeight(win.innerHeight, scale, boost);
      const width = effectiveHeight(win.innerWidth, scale, boost);
      setDensity(densityFor(height, width));
    };
    // Resize listeners of the metrics installer and the access effect run first; read after them in a microtask.
    const later = (): void => queueMicrotask(read);
    read();
    win.addEventListener("resize", later);
    win.addEventListener(ACCESS_EVENT, later);
    return () => {
      win.removeEventListener("resize", later);
      win.removeEventListener(ACCESS_EVENT, later);
    };
  }, [host, win, hudScalePct]);
  return density;
}
