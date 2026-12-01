// Pure view-model of the travel UI: destinations with their availability, the recall card, the travel-in-progress
// overlay, the Survey Points readout and every notice text (refusals, cancels, Stray Cargo). No React, no DOM.

import type { StrayCargoSize, TravelCancelReason, TravelMode, TravelRejectReason } from "@moon-cleanup/shared";
import { clamp } from "../hud/hud-model";
import { lm } from "../menus/menu-model";
import { formatString, STRINGS } from "../strings";

const S = STRINGS.travel;

export type TravelSiteKind = "outpost" | "relay_pad";

/** One visited site the player can travel to. */
export interface TravelDestination {
  readonly id: string;
  readonly name: string;
  readonly kind: TravelSiteKind;
  /** Lumens charged when the windup starts (refunded on cancel). */
  readonly costLm: number;
  /** Windup seconds. */
  readonly chargeS: number;
  /** The player is at this site right now. */
  readonly here: boolean;
}

/** A travel in progress (Relay Pad windup or Recall hold). */
export interface TravelActive {
  readonly mode: TravelMode;
  /** Destination display name; `null` for a recall (nearest visited Outpost). */
  readonly destinationName: string | null;
  /** 0..1. */
  readonly progress: number;
  readonly remainingS: number;
}

export interface TravelSurvey {
  readonly scanned: number;
  readonly total: number;
  /** 0..1 while a scan is running, else `null`. */
  readonly scanProgress: number | null;
}

/** What the integrator feeds in (`setTravelReadout`). */
export interface TravelReadout {
  readonly destinations: readonly TravelDestination[];
  /** Standing on a Relay Pad (relay teleports are possible). */
  readonly atRelayPad: boolean;
  readonly inVehicle: boolean;
  /** Travel switched off (admin / tutorial lock): every action refuses with `disabled`. */
  readonly disabled: boolean;
  readonly recall: { readonly feeLm: number; readonly chargeS: number };
  readonly active: TravelActive | null;
  readonly survey: TravelSurvey;
}

export const EMPTY_TRAVEL_READOUT: TravelReadout = {
  destinations: [],
  atRelayPad: false,
  inVehicle: false,
  disabled: false,
  recall: { feeLm: 0, chargeS: 5 },
  active: null,
  survey: { scanned: 0, total: 0, scanProgress: null },
};

const seconds = (value: number): string => String(Math.max(0, Math.round(value * 10) / 10));
const pct = (fraction: number): number => Math.round(clamp(fraction, 0, 1) * 100);

/** Why an action is refused before asking the sim (the UI knows these from the readout); `null` = allowed. */
export function localRefusal(
  readout: TravelReadout,
  availableLm: number,
  feeLm: number,
  destination: TravelDestination | null,
): TravelRejectReason | null {
  if (readout.disabled) return "disabled";
  if (readout.active !== null) return "busy";
  if (readout.inVehicle) return "in_vehicle";
  if (destination !== null) {
    if (destination.here) return "same_outpost";
    if (!readout.atRelayPad) return "not_at_pad";
  }
  if (availableLm < feeLm) return "insufficient_funds";
  return null;
}

export function rejectText(code: TravelRejectReason): string {
  return S.rejectReasons[code];
}

export function refusalNotice(code: TravelRejectReason): string {
  return formatString(S.refused, { reason: rejectText(code) });
}

export function cancelNotice(reason: TravelCancelReason): string {
  return formatString(S.cancelled, { reason: S.cancelReasons[reason] });
}

export function arrivedNotice(name: string | null): string {
  return name === null ? S.arrivedNearest : formatString(S.arrived, { name });
}

export function strayCargoNotice(size: StrayCargoSize, rewardLm: number): string {
  return formatString(S.strayCargoFound, { size: S.strayCargoSize[size], lm: lm(rewardLm) });
}

export interface DestinationView {
  readonly dest: TravelDestination;
  readonly kindText: string;
  readonly costText: string;
  readonly chargeText: string;
  /** `null` = go button enabled. */
  readonly refusal: TravelRejectReason | null;
  readonly label: string;
}

export function deriveDestinations(readout: TravelReadout, availableLm: number): readonly DestinationView[] {
  return readout.destinations.map((dest) => {
    const refusal = localRefusal(readout, availableLm, dest.costLm, dest);
    const costText = dest.costLm > 0 ? formatString(S.cost, { cost: lm(dest.costLm) }) : S.free;
    const chargeText = formatString(S.charge, { seconds: seconds(dest.chargeS) });
    return {
      dest,
      kindText: S.kind[dest.kind],
      costText,
      chargeText,
      refusal,
      label:
        refusal === null
          ? formatString(S.goLabel, { name: dest.name, cost: costText, charge: chargeText })
          : formatString(S.goBlocked, { name: dest.name, reason: rejectText(refusal) }),
    };
  });
}

export interface RecallView {
  readonly refusal: TravelRejectReason | null;
  readonly costText: string;
  readonly label: string;
}

export function deriveRecall(readout: TravelReadout, availableLm: number): RecallView {
  const refusal =
    readout.destinations.length === 0 ? "not_visited" : localRefusal(readout, availableLm, readout.recall.feeLm, null);
  const costText = formatString(S.recallCostLine, {
    cost: lm(readout.recall.feeLm),
    seconds: seconds(readout.recall.chargeS),
  });
  return {
    refusal,
    costText,
    label:
      refusal === null
        ? formatString(S.recallLabel, {
            cost: readout.recall.feeLm > 0 ? formatString(S.cost, { cost: lm(readout.recall.feeLm) }) : S.free,
            charge: formatString(S.charge, { seconds: seconds(readout.recall.chargeS) }),
          })
        : formatString(S.goBlocked, { name: S.recallHeading, reason: rejectText(refusal) }),
  };
}

export interface ActiveView {
  readonly mode: TravelMode;
  readonly title: string;
  readonly destination: string;
  readonly pct: number;
  readonly label: string;
}

export function deriveActive(active: TravelActive | null): ActiveView | null {
  if (active === null) return null;
  const percent = pct(active.progress);
  const title = S.overlayTitle[active.mode];
  return {
    mode: active.mode,
    title,
    destination:
      active.destinationName === null
        ? S.overlayToNearest
        : formatString(S.overlayTo, { name: active.destinationName }),
    pct: percent,
    label: formatString(S.overlayProgress, { mode: title, pct: percent, seconds: seconds(active.remainingS) }),
  };
}

export interface SurveyView {
  readonly scanned: number;
  readonly total: number;
  readonly scanning: boolean;
  readonly scanPct: number;
  readonly complete: boolean;
  readonly countText: string;
  readonly label: string;
}

/** `null` while the map has no Survey Points (the chip stays hidden). */
export function deriveSurvey(survey: TravelSurvey): SurveyView | null {
  if (survey.total <= 0) return null;
  const scanning = survey.scanProgress !== null;
  const scanPct = pct(survey.scanProgress ?? 0);
  const complete = survey.scanned >= survey.total;
  const base = formatString(S.surveyLabel, { scanned: survey.scanned, total: survey.total });
  return {
    scanned: survey.scanned,
    total: survey.total,
    scanning,
    scanPct,
    complete,
    countText: formatString(S.surveyCount, { scanned: survey.scanned, total: survey.total }),
    label: scanning ? `${base}. ${formatString(S.surveyScanningLabel, { pct: scanPct })}` : base,
  };
}
