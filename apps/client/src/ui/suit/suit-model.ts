// Pure view-model of the suit gear UI: Hop Pack charge, Ballast Soles, Lowlight Visor and Crown Lamp mode. (Tool 5 and 6
// hotbar entries are the HUD Holster's own slots: see tool-icons.ts.) Reads store slices (`suit`, `desk`) and returns what the screen shows. Local adapter: the
// Visor is owned when the Desk says so (`gear.lowlight_visor` level) or the suit is already in visor mode, so this works
// before the v2 suit slice lands. No React, no DOM.

import type { UiDeskItem, UiLampMode, UiSuitState } from "@moon-cleanup/shared";
import { clamp } from "../hud/hud-model";
import { formatString, STRINGS } from "../strings";

const S = STRINGS.suit;

export type HopStatus = "ready" | "charging" | "empty";

export interface HopView {
  readonly level: number;
  readonly bursts: number;
  readonly max: number;
  readonly rechargePct: number;
  readonly status: HopStatus;
  readonly label: string;
  readonly statusText: string;
}

export interface BallastView {
  readonly on: boolean;
  readonly label: string;
  readonly statusText: string;
}

export interface VisorView {
  readonly level: number;
  readonly on: boolean;
  readonly label: string;
  readonly statusText: string;
  /** The lamp mode a press of the toggle asks for. */
  readonly toggleTo: UiLampMode;
}

export interface SuitGearView {
  readonly hop: HopView | null;
  readonly ballast: BallastView | null;
  readonly visor: VisorView | null;
  readonly lampMode: UiLampMode;
  readonly lampLevel: number;
  /** Anything worth drawing (a panel with nothing owned stays hidden). */
  readonly any: boolean;
}

const levelOwned = (items: readonly UiDeskItem[], itemId: string): number =>
  items.find((item) => item.itemId === itemId)?.levelOwned ?? 0;

export function hopStatus(bursts: number, max: number): HopStatus {
  if (bursts <= 0) return "empty";
  return bursts >= max ? "ready" : "charging";
}

export function deriveSuitGear(suit: UiSuitState, deskItems: readonly UiDeskItem[]): SuitGearView {
  let hop: HopView | null = null;
  if (suit.hop !== null) {
    const { bursts, max } = suit.hop;
    const rechargePct = Math.round(clamp(suit.hop.rechargePct, 0, 100));
    const status = hopStatus(bursts, max);
    const label =
      status === "ready"
        ? formatString(S.hopReady, { bursts, max })
        : formatString(status === "empty" ? S.hopEmpty : S.hopCharging, { bursts, max, pct: rechargePct });
    hop = {
      level: Math.max(levelOwned(deskItems, "gear.hop_pack"), max > 1 ? max - 1 : 0),
      bursts,
      max,
      rechargePct,
      status,
      label,
      statusText: S.hopStatus[status],
    };
  }

  const ballast: BallastView | null =
    suit.ballast !== null && suit.ballast.owned
      ? {
          on: suit.ballast.on,
          label: suit.ballast.on ? S.ballastOn : S.ballastOff,
          statusText: suit.ballast.on ? S.ballastStatus.on : S.ballastStatus.off,
        }
      : null;

  const visorLevel = levelOwned(deskItems, "gear.lowlight_visor");
  const visorOn = suit.lampMode === "visor";
  const visor: VisorView | null =
    visorLevel > 0 || visorOn
      ? {
          level: Math.max(visorLevel, 1),
          on: visorOn,
          label: visorOn ? S.visorOn : S.visorOff,
          statusText: visorOn ? S.visorStatus.on : S.visorStatus.off,
          toggleTo: visorOn ? (suit.lampLevel > 0 ? "lamp" : "off") : "visor",
        }
      : null;

  return {
    hop,
    ballast,
    visor,
    lampMode: suit.lampMode,
    lampLevel: suit.lampLevel,
    any: hop !== null || ballast !== null || visor !== null,
  };
}
