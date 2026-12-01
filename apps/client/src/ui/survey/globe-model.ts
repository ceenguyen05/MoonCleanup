// Pure view-model of the Survey Globe (M4-10): the feed types the integrator hands in, the orthographic globe projection,
// site rows, the Relay inspector rows and the fly-to decision. No React, no DOM. Fly-to reuses the Travel panel's
// refusal rules (travel-model `localRefusal`) so the Globe, the Travel panel and the sim agree on why a trip is refused.

import type { TravelRejectReason } from "@moon-cleanup/shared";
import type { TravelIntentPort } from "../travel/travel-intents";
import { localRefusal, rejectText, type TravelDestination, type TravelReadout } from "../travel/travel-model";
import { lm } from "../menus/menu-model";
import { STRINGS } from "../strings";
import { bearingWord, distanceText } from "./survey-model";
import { formatSv, SURVEY_STRINGS } from "./survey-strings";

const G = SURVEY_STRINGS.globe;

export type GlobeSiteKind = "outpost" | "relay_pad";

/** One site on the Globe (same shape as sim-host `SurveyGlobeSiteFeed`). */
export interface GlobeSite {
  readonly key: string;
  readonly outpostId: string;
  readonly kind: GlobeSiteKind;
  readonly dir: readonly [number, number, number];
  readonly discovered: boolean;
  readonly here: boolean;
  readonly distanceM: number | null;
  readonly bearingDeg: number | null;
}

/** The Globe feed (same shape as sim-host `SurveyGlobeFeed`). */
export interface GlobeReadout {
  readonly version: number;
  readonly player: readonly [number, number, number] | null;
  /** Dust chunk centre unit directions, xyz triples. */
  readonly chunkDirs: Float32Array;
  /** Cleaned share per chunk, 0..200, or 255 = unknown. */
  readonly chunkClean: Uint8Array;
  readonly cleanPct: number | null;
  readonly sites: readonly GlobeSite[];
  readonly relayFeeLm: number;
  readonly relayWindupS: number;
}

export const GLOBE_CLEAN_FULL = 200;
export const GLOBE_CLEAN_UNKNOWN = 255;

export const EMPTY_GLOBE_READOUT: GlobeReadout = {
  version: 0,
  player: null,
  chunkDirs: new Float32Array(0),
  chunkClean: new Uint8Array(0),
  cleanPct: null,
  sites: [],
  relayFeeLm: 0,
  relayWindupS: 0,
};

// ---- Projection ----

/** Globe orientation: yaw about the Moon's polar axis (+Y), then pitch toward the viewer (radians). */
export interface GlobeView {
  readonly yaw: number;
  readonly pitch: number;
}

/** Most pitch (radians) so the poles can be looked at without flipping. */
export const GLOBE_PITCH_LIMIT = Math.PI / 2 - 0.05;

/** Orientation that puts unit direction `dir` at the centre of the disc (null: the north-pole view). */
export function viewCentredOn(dir: readonly [number, number, number] | null): GlobeView {
  if (dir === null) return { yaw: 0, pitch: GLOBE_PITCH_LIMIT };
  const pitch = Math.asin(Math.max(-1, Math.min(1, dir[1])));
  const yaw = Math.atan2(dir[0], dir[2]);
  return { yaw, pitch: clampPitch(pitch) };
}

export function clampPitch(pitch: number): number {
  return Math.max(-GLOBE_PITCH_LIMIT, Math.min(GLOBE_PITCH_LIMIT, pitch));
}

type Direction = GlobeSite["dir"];

/** Even angular steps along the short surface arc. Opposite poles share a stable reference meridian. */
export function surfaceRoute(from: Direction, to: Direction): Direction[] {
  const [x, y, z] = from;
  const dot = Math.max(-1, Math.min(1, x * to[0] + y * to[1] + z * to[2]));
  let tx = to[0] - dot * x;
  let ty = to[1] - dot * y;
  let tz = to[2] - dot * z;
  let length = Math.hypot(tx, ty, tz);
  const angle = Math.atan2(length, dot);
  if (angle < 1e-6) return [from];
  if (length < 1e-8) {
    // Project the least-aligned of the polar and equatorial reference axes onto the start tangent.
    const refY = Math.abs(y) < 0.8;
    const along = refY ? y : x;
    tx = Number(!refY) - along * x;
    ty = Number(refY) - along * y;
    tz = -along * z;
    length = Math.hypot(tx, ty, tz);
  }
  const steps = 2 * Math.ceil(angle / (Math.PI / 48));
  const points: Direction[] = [from];
  for (let i = 1; i < steps; i++) {
    const a = (angle * i) / steps;
    const t = Math.sin(a) / length;
    const c = Math.cos(a);
    points.push([c * x + t * tx, c * y + t * ty, c * z + t * tz]);
  }
  points.push(to);
  return points;
}

/** Screen projection of a point: disc coordinates -1..1 (x right, y down) and depth (> 0 = facing the viewer). */
export interface GlobePoint {
  x: number;
  y: number;
  depth: number;
}

/**
 * Orthographic projection of unit direction (dx, dy, dz) for `view` into `out` (reused; no allocation). The point at
 * `viewCentredOn(dir)` lands at (0, 0) with depth 1.
 */
export function projectGlobe(view: GlobeView, dx: number, dy: number, dz: number, out: GlobePoint): GlobePoint {
  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  // Yaw: rotate about +Y so the view's meridian faces +Z.
  const x1 = dx * cy - dz * sy;
  const z1 = dx * sy + dz * cy;
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  // Pitch: rotate about +X so the view's latitude faces +Z.
  const y2 = dy * cp - z1 * sp;
  const z2 = dy * sp + z1 * cp;
  out.x = x1;
  out.y = -y2;
  out.depth = z2;
  return out;
}

/** Colour mix 0..1 (0 grimy, 1 sparkling) of a chunk value, or -1 when unknown. */
export function cleanMix(value: number): number {
  if (value === GLOBE_CLEAN_UNKNOWN) return -1;
  return Math.max(0, Math.min(1, value / GLOBE_CLEAN_FULL));
}

// ---- Rows ----

/** "outpost.boreal" -> "Outpost Boreal" (outposts have no display names in game-data). */
export function outpostDisplayName(id: string): string {
  return id
    .split(/[._]/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function siteName(site: Pick<GlobeSite, "outpostId" | "kind">): string {
  const outpost = outpostDisplayName(site.outpostId);
  return site.kind === "relay_pad" ? formatSv(G.relayName, { outpost }) : outpost;
}

export function siteWhere(site: GlobeSite): string {
  if (site.here) return G.here;
  if (site.distanceM === null) return G.whereUnknown;
  const direction = site.bearingDeg === null ? "" : bearingWord(site.bearingDeg);
  return direction === ""
    ? distanceText(site.distanceM)
    : formatSv(G.where, { distance: distanceText(site.distanceM), direction });
}

export function siteStatus(site: GlobeSite): string {
  // Standing at a site counts as visited for the label (the start Outpost is never "Not visited yet" while you are there).
  return site.discovered || site.here ? G.discovered : G.undiscovered;
}

export function siteLabel(site: GlobeSite): string {
  return formatSv(G.siteLabel, {
    name: siteName(site),
    kind: G.kind[site.kind] ?? site.kind,
    status: siteStatus(site),
    where: siteWhere(site),
  });
}

// ---- Fly-to ----

/** Why fly-to `site` is refused before asking the sim; `null` = allowed. Same rules as the Travel panel. */
export function flyToRefusal(
  site: GlobeSite,
  travel: TravelReadout,
  availableLm: number,
  feeLm: number,
  windupS: number,
): TravelRejectReason | null {
  if (!site.discovered) return "not_visited";
  const dest: TravelDestination = {
    id: site.outpostId,
    name: siteName(site),
    kind: site.kind,
    costLm: feeLm,
    chargeS: windupS,
    // Arrival is the destination outpost's Relay Pad, so "here" counts for either site of the outpost.
    here: travel.destinations.find((d) => d.id === site.outpostId)?.here ?? site.here,
  };
  return localRefusal(travel, availableLm, feeLm, dest);
}

export interface FlyToView {
  readonly refusal: TravelRejectReason | null;
  readonly text: string;
  readonly label: string;
}

export function deriveFlyTo(
  site: GlobeSite,
  travel: TravelReadout,
  availableLm: number,
  feeLm: number,
  windupS: number,
): FlyToView {
  const refusal = flyToRefusal(site, travel, availableLm, feeLm, windupS);
  const name = siteName(site);
  const fare = feeLm > 0 ? lm(feeLm) : G.inspectorFareFree;
  return {
    refusal,
    text: formatSv(G.flyTo, { name }),
    label:
      refusal === null
        ? formatSv(G.flyToLabel, { name, fare, seconds: Math.round(windupS * 10) / 10 })
        : formatSv(G.flyToBlocked, { name, reason: rejectText(refusal) }),
  };
}

/** The fly-to intent: routes `relay_teleport { outpostId }` through the travel port when allowed. True when sent. */
export function requestFlyTo(port: Pick<TravelIntentPort, "relayTeleport">, site: GlobeSite, view: FlyToView): boolean {
  if (view.refusal !== null) return false;
  port.relayTeleport(site.outpostId);
  return true;
}

// ---- Relay inspector ----

export interface InspectorRow {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

/** Read-only rows of the Relay inspector for `site` (a Relay Pad; outposts get the same rows minus the network line). */
export function inspectorRows(site: GlobeSite, readout: GlobeReadout, travel: TravelReadout): InspectorRow[] {
  const relays = readout.sites.filter((s) => s.kind === "relay_pad");
  const linked = relays.filter((s) => s.discovered).length;
  const rows: InspectorRow[] = [
    {
      key: "status",
      label: G.inspectorStatus,
      value: site.discovered
        ? G.inspectorStatusLive
        : formatSv(G.inspectorStatusPending, { outpost: outpostDisplayName(site.outpostId) }),
    },
    { key: "where", label: G.inspectorWhere, value: siteWhere(site) },
    {
      key: "fare",
      label: G.inspectorFare,
      value: readout.relayFeeLm > 0 ? lm(readout.relayFeeLm) : G.inspectorFareFree,
    },
    {
      key: "spool",
      label: G.inspectorSpool,
      value: formatSv(G.inspectorSpoolValue, { seconds: Math.round(readout.relayWindupS * 10) / 10 }),
    },
  ];
  if (site.kind === "relay_pad")
    rows.push({
      key: "network",
      label: G.inspectorNetwork,
      value: formatSv(G.inspectorNetworkValue, { linked, total: relays.length }),
    });
  rows.push({
    key: "standing",
    label: G.inspectorStanding,
    value: travel.atRelayPad ? G.inspectorOnPad : G.inspectorOffPad,
  });
  const active = travel.active;
  rows.push({
    key: "travel",
    label: G.inspectorTravel,
    value:
      active === null
        ? G.inspectorTravelIdle
        : formatSv(G.inspectorTravelActive, {
            mode: STRINGS.travel.overlayTitle[active.mode],
            pct: Math.round(Math.max(0, Math.min(1, active.progress)) * 100),
          }),
  });
  return rows;
}

/** Store compare: feeds are change-keyed upstream, so the version (or identity) decides. */
export function globeReadoutsEqual(a: GlobeReadout, b: GlobeReadout): boolean {
  return a === b || (a.version === b.version && a.version !== 0 && a.sites.length === b.sites.length);
}
