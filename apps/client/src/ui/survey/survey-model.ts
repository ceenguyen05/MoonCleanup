// Pure view-model of the Survey panel: the plot / beacon readout types the integrator feeds, state filters, Plot ID search,
// sorting, row text and the Flare Beacon route export (text and JSON). No React, no DOM.

import { BEACON_COUNT } from "@moon-cleanup/shared";
import { formatSv, SURVEY_STRINGS as S } from "./survey-strings";

/** Plot state codes as the sim reports them (`PlotState`: 0 Grimy, 1 Opened, 2 Polished, 3 Empty). */
export type SurveyPlotState = 0 | 1 | 2 | 3;

/** One Punch List row. */
export interface SurveyPlot {
  readonly id: number;
  /** Display label such as "41-207". */
  readonly label: string;
  readonly state: SurveyPlotState;
  /** 0..100. */
  readonly remainingPct: number;
  /** Metres from the local player; `null` = unknown. */
  readonly distanceM: number | null;
  /** Compass bearing from the local player in degrees (0 = north, clockwise); `null` = unknown. */
  readonly bearingDeg: number | null;
  /** Display name of the Custodian credited so far; `null` = nobody. */
  readonly creditedName?: string | null;
}

/** One placed Flare Beacon (index = beacon slot, 0..11). */
export interface SurveyBeacon {
  readonly index: number;
  /** Plot the beacon stands on (`"41-207"`); `null` = not reported. */
  readonly plotLabel: string | null;
  /** Unit direction from the Moon's centre; `null` = not reported. */
  readonly dir: readonly [number, number, number] | null;
  readonly bearingDeg: number | null;
  readonly distanceM: number | null;
}

/** What the integrator feeds in (`surveyStore.setSurveyReadout`). */
export interface SurveyReadout {
  /** Punch List candidates: normally the nearest non-Polished plots (a few hundred at most). */
  readonly plots: readonly SurveyPlot[];
  /** Total plots on the Moon that match no filter (for the "x of y" count); `null` = plots.length. */
  readonly totalPlots: number | null;
  readonly beacons: readonly SurveyBeacon[];
}

export const EMPTY_SURVEY_READOUT: SurveyReadout = { plots: [], totalPlots: null, beacons: [] };

export type SurveySort = "distance" | "remaining" | "id";
export const SURVEY_SORTS: readonly SurveySort[] = ["distance", "remaining", "id"];
export const SURVEY_STATES: readonly SurveyPlotState[] = [0, 1, 2, 3];

/** State filter as a 4-bit mask (bit n = state n shown). Default: the "where is the dirt" view (Grimy + Opened). */
export const DEFAULT_STATE_MASK = 0b0011;
export const ALL_STATES_MASK = 0b1111;

export function stateShown(mask: number, state: number): boolean {
  return (mask & (1 << state)) !== 0;
}

export function toggleState(mask: number, state: number): number {
  return mask ^ (1 << state);
}

/** Lower-cases and strips the "Plot" word, spaces and leading zeros per segment so "plot 041 - 207" matches "41-207". */
export function normalizeQuery(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/plot/g, "")
    .replace(/[\s_.]+/g, "")
    .replace(/–|—|−/g, "-")
    .split("-")
    .map((seg) => (/^\d+$/.test(seg) ? String(Number(seg)) : seg))
    .join("-");
}

/** True when the plot's label (or numeric id) contains the query. An empty query matches everything. */
export function matchesQuery(plot: SurveyPlot, query: string): boolean {
  const q = normalizeQuery(query);
  if (q === "") return true;
  if (normalizeQuery(plot.label).includes(q)) return true;
  return String(plot.id) === q;
}

export interface SurveyFilter {
  readonly stateMask: number;
  readonly query: string;
  readonly sort: SurveySort;
}

export function filterPlots(plots: readonly SurveyPlot[], filter: SurveyFilter): SurveyPlot[] {
  const out = plots.filter((p) => stateShown(filter.stateMask, p.state) && matchesQuery(p, filter.query));
  const dist = (p: SurveyPlot): number => p.distanceM ?? Number.POSITIVE_INFINITY;
  switch (filter.sort) {
    case "distance":
      out.sort((a, b) => dist(a) - dist(b) || a.id - b.id);
      break;
    case "remaining":
      out.sort((a, b) => b.remainingPct - a.remainingPct || a.id - b.id);
      break;
    default:
      out.sort((a, b) => a.id - b.id);
  }
  return out;
}

export function distanceText(m: number): string {
  if (m < 1000) return formatSv(S.distanceM, { m: Math.round(m) });
  return formatSv(S.distanceKm, { km: (Math.round(m / 100) / 10).toFixed(1) });
}

/** "north-east" for a compass bearing. */
export function bearingWord(deg: number): string {
  const n = ((deg % 360) + 360) % 360;
  return S.bearingWords[Math.round(n / 45) % 8] ?? S.bearingWords[0] ?? "north";
}

export function stateName(state: number): string {
  return S.states[state] ?? S.states[0] ?? "";
}

export function pctText(pct: number): number {
  return Math.round(Math.min(100, Math.max(0, pct)));
}

/** Screen-reader row text: "Plot 41-209, Opened, 38% dust left, 0.4 km, bearing north-east". */
export function rowLabel(plot: SurveyPlot): string {
  const where =
    plot.distanceM === null || plot.bearingDeg === null
      ? ""
      : formatSv(S.rowWhere, { distance: distanceText(plot.distanceM), bearing: bearingWord(plot.bearingDeg) });
  return formatSv(S.rowLabel, {
    label: plot.label,
    state: stateName(plot.state),
    remaining: pctText(plot.remainingPct),
    where,
  });
}

// ---- Flare Beacon route ----

const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

/** Placed beacons in slot order. `dirs` is the progression read-out's `beaconDirs` fallback for slots the feed does not report. */
export function mergeBeacons(
  fed: readonly SurveyBeacon[],
  dirs: readonly (readonly [number, number, number] | null)[] | undefined,
): SurveyBeacon[] {
  const out: SurveyBeacon[] = [];
  for (let i = 0; i < BEACON_COUNT; i++) {
    const f = fed.find((b) => b.index === i);
    const d = dirs?.[i] ?? null;
    if (f === undefined && d === null) continue;
    out.push({
      index: i,
      plotLabel: f?.plotLabel ?? null,
      dir: f?.dir ?? d,
      bearingDeg: f?.bearingDeg ?? null,
      distanceM: f?.distanceM ?? null,
    });
  }
  return out;
}

/** Direction text of one beacon: the bearing word when known, else its unit vector, else "not reported". */
export function directionText(b: SurveyBeacon): string {
  if (b.bearingDeg !== null) {
    const base = formatSv(S.dirBearing, { bearing: bearingWord(b.bearingDeg) });
    return b.distanceM === null ? base : `${base}, ${distanceText(b.distanceM)}`;
  }
  if (b.dir !== null) return formatSv(S.dirUnit, { x: round4(b.dir[0]), y: round4(b.dir[1]), z: round4(b.dir[2]) });
  return S.routeDirUnknown;
}

export function routeRowText(b: SurveyBeacon): string {
  return formatSv(S.routeRow, { n: b.index + 1, plot: b.plotLabel ?? S.routePlotUnknown, direction: directionText(b) });
}

export function routeRowAria(b: SurveyBeacon): string {
  return formatSv(S.routeRowLabel, {
    n: b.index + 1,
    plot: b.plotLabel ?? S.routePlotUnknown,
    direction: directionText(b),
  });
}

/** Plain-text route: a title line, then one numbered line per placed beacon in slot order. */
export function routeAsText(beacons: readonly SurveyBeacon[]): string {
  const lines = [formatSv(S.textTitle, { count: beacons.length })];
  for (const b of beacons) lines.push(routeRowText(b));
  return lines.join("\n");
}

export interface RouteJsonBeacon {
  readonly beacon: number;
  readonly plot: string | null;
  readonly bearingDeg: number | null;
  readonly distanceM: number | null;
  readonly dir: readonly [number, number, number] | null;
}

/** JSON route: `{ game, kind, beacons: [{ beacon (1-based), plot, bearingDeg, distanceM, dir }] }` in slot order. */
export function routeAsJson(beacons: readonly SurveyBeacon[]): string {
  const rows: RouteJsonBeacon[] = beacons.map((b) => ({
    beacon: b.index + 1,
    plot: b.plotLabel,
    bearingDeg: b.bearingDeg === null ? null : Math.round(b.bearingDeg),
    distanceM: b.distanceM === null ? null : Math.round(b.distanceM),
    dir: b.dir === null ? null : [round4(b.dir[0]), round4(b.dir[1]), round4(b.dir[2])],
  }));
  return JSON.stringify({ game: "Clean The Moon!", kind: "flare-beacon-route", beacons: rows }, null, 2);
}

export type RouteFormat = "text" | "json";

export function routePayload(
  beacons: readonly SurveyBeacon[],
  format: RouteFormat,
): { text: string; mime: string; ext: string } {
  return format === "json"
    ? { text: routeAsJson(beacons), mime: "application/json", ext: "json" }
    : { text: routeAsText(beacons), mime: "text/plain", ext: "txt" };
}
