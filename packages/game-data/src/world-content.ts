// Whole-Moon content tables (M2-W1-T04): the 4 outposts with service layouts, Relay Pad / Outpost Recall rules, the
// 150 Stray Cargo placements and the 24 Survey Point sites + DOT memos. Plain JSON with local types: shared/config has
// no schema for these yet (proposed in the T04 hand-back), so `worldContentIssues()` is the validator until one lands.
// Fees stay in economy.json (relayFeeLm, recallFeeLm); cargo rewards/counts and survey rewards stay in collectibles.json.
//
// Coordinates: selenographic degrees, east-positive longitude, on the unit sphere of world-and-dust-simulation.md
// (+Y north pole, +X lat 0 / lon 0, -Z lat 0 / 90E). stray-cargo.json was produced by a seeded first pass (mulberry32,
// seed 0x57a4c0: near parcels in rings round each outpost, parcels 650-1,450 m out, crates at |lat| 22-58 plus 3 on the
// Boreal -> Dawnside meridian, pallets >= 1,500 m from every outpost round lon 0 / 180); rows are authoritative now.
import outpostsJson from "../data/outposts.json" with { type: "json" };
import strayCargoJson from "../data/stray-cargo.json" with { type: "json" };
import surveySitesJson from "../data/survey-sites.json" with { type: "json" };
import surveyMemosJson from "./content/survey-memos.json" with { type: "json" };

export type OutpostId = "outpost.boreal" | "outpost.austral" | "outpost.dawnside" | "outpost.duskside";
export type OutpostServiceKind =
  "assay_counter" | "receiving_gate" | "requisitions_desk" | "ops_console" | "railshot" | "relay_pad" | "break_room";
export type StrayCargoPlacementSize = "near_parcel" | "parcel" | "crate" | "pallet";
export type SurveyFeatureKind = "rim" | "central_peak" | "crater" | "floor" | "rille" | "mountain";

export interface OutpostServiceDef {
  readonly kind: OutpostServiceKind;
  /** Metres east / north of the pad centre on the tangent plane (see `outpostFrame`). */
  readonly eastM: number;
  readonly northM: number;
}

export interface OutpostDef {
  readonly id: OutpostId;
  /** Model kit for the technical artist (`assets/models/outpost/<kit>`). */
  readonly kitId: string;
  readonly latDeg: number;
  readonly lonDeg: number;
  /** Home outpost of a new Contract (spawn, Induction); always visited. */
  readonly home: boolean;
  readonly padRadiusM: number;
  readonly blendRingM: number;
  readonly emptyRadiusM: number;
  /** Earthview Window facing, degrees clockwise from local north. */
  readonly breakRoomYawDeg: number;
  readonly services: readonly OutpostServiceDef[];
}

export interface TravelRulesDef {
  readonly relayWindupS: number;
  readonly relayRequiresVisited: boolean;
  readonly relayFromVehicle: boolean;
  /** Arrivals land on a ring this far from the destination Relay Pad so stacked arrivals do not overlap. */
  readonly relayArrivalRingM: number;
  readonly recallHoldS: number;
  readonly recallTarget: "nearest_visited";
  readonly recallFromVehicle: boolean;
  readonly recallCancelOnDamageOrMove: boolean;
  /** Entering this radius of an outpost centre marks it visited for the shift. */
  readonly visitRadiusM: number;
}

export interface BreakRoomDef {
  readonly fixtures: readonly string[];
  readonly rockGardenTrayM: number;
  readonly postcardCooldownS: number;
  readonly holdMusicTracks: readonly string[];
}

export interface StrayCargoPlacementDef {
  /** `cargo.<size>_<nn>`; save files record found ids. */
  readonly id: string;
  readonly size: StrayCargoPlacementSize;
  readonly latDeg: number;
  readonly lonDeg: number;
  /** Authoring zone (documentation and Survey Globe grouping). */
  readonly zone: string;
  /** Pallets only: the sim snaps to the nearest plot of this class within `placementSnapM`. */
  readonly terrainHint?: "crater_floor" | "steep";
}

export interface SurveySiteDef {
  readonly id: string;
  readonly latDeg: number;
  readonly lonDeg: number;
  readonly feature: SurveyFeatureKind;
}

export interface SurveyMemoDef {
  readonly title: string;
  readonly memo: string;
}

export interface WorldContent {
  readonly travel: TravelRulesDef;
  readonly outposts: readonly OutpostDef[];
  readonly breakRoom: BreakRoomDef;
  readonly strayCargo: {
    readonly placementSnapM: number;
    readonly pickupRadiusM: number;
    readonly minSeparationM: number;
    readonly placements: readonly StrayCargoPlacementDef[];
  };
  readonly survey: {
    readonly scanRadiusM: number;
    readonly scanS: number;
    readonly snapRadiusM: number;
    readonly sites: readonly SurveySiteDef[];
  };
  readonly surveyMemos: Readonly<Record<string, SurveyMemoDef>>;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** The whole-Moon content tables, frozen at import. Validate with `worldContentIssues`. */
export const WORLD_CONTENT: WorldContent = deepFreeze({
  travel: outpostsJson.travel as TravelRulesDef,
  outposts: outpostsJson.outposts as OutpostDef[],
  breakRoom: outpostsJson.breakRoom as BreakRoomDef,
  strayCargo: {
    placementSnapM: strayCargoJson.placementSnapM,
    pickupRadiusM: strayCargoJson.pickupRadiusM,
    minSeparationM: strayCargoJson.minSeparationM,
    placements: strayCargoJson.placements as StrayCargoPlacementDef[],
  },
  survey: {
    scanRadiusM: surveySitesJson.scanRadiusM,
    scanS: surveySitesJson.scanS,
    snapRadiusM: surveySitesJson.snapRadiusM,
    sites: surveySitesJson.sites as SurveySiteDef[],
  },
  surveyMemos: surveyMemosJson as Record<string, SurveyMemoDef>,
});

export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const DEG = Math.PI / 180;

/** Unit direction for a selenographic lat/lon (east-positive): +Y north, +X lon 0, -Z 90E. */
export function latLonToUnit(latDeg: number, lonDeg: number): Vec3Like {
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  return { x: Math.cos(lat) * Math.cos(lon), y: Math.sin(lat), z: -Math.cos(lat) * Math.sin(lon) };
}

/** Great-circle distance in metres between two lat/lon points on a Moon of `radiusM`. */
export function arcDistanceM(aLat: number, aLon: number, bLat: number, bLon: number, radiusM: number): number {
  const a = latLonToUnit(aLat, aLon);
  const b = latLonToUnit(bLat, bLon);
  const dot = Math.min(1, Math.max(-1, a.x * b.x + a.y * b.y + a.z * b.z));
  return Math.acos(dot) * radiusM;
}

/**
 * Tangent frame of an outpost pad: `up` (pad normal), `east`, `north`. Equator: north is +Y. Poles have no north, so
 * local north is -Z (toward Dawnside) and east = north x up (Boreal +X, Austral -X), matching the M1 Boreal stand-in.
 */
export function outpostFrame(outpost: Pick<OutpostDef, "latDeg" | "lonDeg">): {
  readonly up: Vec3Like;
  readonly east: Vec3Like;
  readonly north: Vec3Like;
} {
  const up = latLonToUnit(outpost.latDeg, outpost.lonDeg);
  if (Math.abs(outpost.latDeg) > 89.999) {
    const north = { x: 0, y: 0, z: -1 };
    return { up, north, east: { x: up.y > 0 ? 1 : -1, y: 0, z: 0 } };
  }
  const lon = outpost.lonDeg * DEG;
  const lat = outpost.latDeg * DEG;
  const east = { x: -Math.sin(lon), y: 0, z: -Math.cos(lon) };
  const north = { x: -Math.sin(lat) * Math.cos(lon), y: Math.cos(lat), z: Math.sin(lat) * Math.sin(lon) };
  return { up, east, north };
}

/** Unit direction of a service (or any east/north offset in metres) at an outpost on a Moon of `radiusM`. */
export function outpostLocalToUnit(
  outpost: Pick<OutpostDef, "latDeg" | "lonDeg">,
  eastM: number,
  northM: number,
  radiusM: number,
): Vec3Like {
  const f = outpostFrame(outpost);
  const x = f.up.x + (f.east.x * eastM + f.north.x * northM) / radiusM;
  const y = f.up.y + (f.east.y * eastM + f.north.y * northM) / radiusM;
  const z = f.up.z + (f.east.z * eastM + f.north.z * northM) / radiusM;
  const l = Math.sqrt(x * x + y * y + z * z);
  return { x: x / l, y: y / l, z: z / l };
}

/** Distance band (metres from the nearest outpost) each Stray Cargo size must sit in (progression-and-economy §20). */
export const STRAY_CARGO_BANDS: Readonly<Record<StrayCargoPlacementSize, readonly [number, number]>> = Object.freeze({
  near_parcel: [100, 600],
  parcel: [600, 1500],
  crate: [600, Number.POSITIVE_INFINITY],
  pallet: [1500, Number.POSITIVE_INFINITY],
});

const SERVICE_CLEARANCE_M = 15;
const ONE_EACH: readonly OutpostServiceKind[] = [
  "assay_counter",
  "requisitions_desk",
  "ops_console",
  "railshot",
  "relay_pad",
  "break_room",
];

/**
 * Content issues (empty when valid) against the loaded schema tables: 4 outposts / one home, every service present
 * and inside the pad with 15 m clearance (gates excepted), cargo counts per size equal `collectibles.strayCargo`,
 * distance bands, separation, unique ids, every Survey Point with a site and a memo. Intended for a game-data test.
 */
export function worldContentIssues(
  data: {
    readonly world: { readonly moonRadiusM: number };
    readonly collectibles: {
      readonly strayCargo: readonly { readonly size: string; readonly count: number }[];
      readonly surveyPoints: readonly { readonly id: string }[];
    };
  },
  content: WorldContent = WORLD_CONTENT,
): string[] {
  const issues: string[] = [];
  const r = data.world.moonRadiusM;

  if (content.outposts.length !== 4) issues.push(`expected 4 outposts, got ${content.outposts.length}`);
  if (content.outposts.filter((o) => o.home).length !== 1) issues.push("exactly one outpost must be home");
  for (const o of content.outposts) {
    for (const kind of ONE_EACH) {
      const n = o.services.filter((s) => s.kind === kind).length;
      if (n !== 1) issues.push(`${o.id}: ${n} x ${kind}, expected 1`);
    }
    const gates = o.services.filter((s) => s.kind === "receiving_gate").length;
    if (gates !== 4) issues.push(`${o.id}: ${gates} Receiving Gates, expected 4`);
    o.services.forEach((s, i) => {
      if (Math.hypot(s.eastM, s.northM) > o.padRadiusM) issues.push(`${o.id}: ${s.kind} outside the pad`);
      o.services.forEach((t, j) => {
        if (j <= i || s.kind === "receiving_gate" || t.kind === "receiving_gate") return;
        if (Math.hypot(s.eastM - t.eastM, s.northM - t.northM) < SERVICE_CLEARANCE_M) {
          issues.push(`${o.id}: ${s.kind} and ${t.kind} closer than ${SERVICE_CLEARANCE_M} m`);
        }
      });
    });
  }

  const nearestOutpostM = (lat: number, lon: number): number =>
    Math.min(...content.outposts.map((o) => arcDistanceM(lat, lon, o.latDeg, o.lonDeg, r)));

  const ids = new Set<string>();
  const counts = new Map<string, number>();
  const placements = content.strayCargo.placements;
  placements.forEach((p, i) => {
    if (ids.has(p.id)) issues.push(`duplicate cargo id ${p.id}`);
    ids.add(p.id);
    if (!p.id.startsWith(`cargo.${p.size}_`)) issues.push(`${p.id}: id does not match size ${p.size}`);
    counts.set(p.size, (counts.get(p.size) ?? 0) + 1);
    const [lo, hi] = STRAY_CARGO_BANDS[p.size];
    const d = nearestOutpostM(p.latDeg, p.lonDeg);
    if (d < lo || d > hi) issues.push(`${p.id}: ${Math.round(d)} m from nearest outpost, band ${lo}-${hi}`);
    if (p.size === "pallet" && !p.terrainHint) issues.push(`${p.id}: pallet needs a terrainHint`);
    for (let j = i + 1; j < placements.length; j++) {
      const q = placements[j]!;
      if (arcDistanceM(p.latDeg, p.lonDeg, q.latDeg, q.lonDeg, r) < content.strayCargo.minSeparationM) {
        issues.push(`${p.id} and ${q.id} closer than ${content.strayCargo.minSeparationM} m`);
      }
    }
  });
  for (const row of data.collectibles.strayCargo) {
    const n = counts.get(row.size) ?? 0;
    if (n !== row.count) issues.push(`${row.size}: ${n} placements, collectibles.json says ${row.count}`);
  }
  const boreal = content.outposts.find((o) => o.home);
  if (boreal) {
    const induction = placements.filter(
      (p) => p.size === "near_parcel" && arcDistanceM(p.latDeg, p.lonDeg, boreal.latDeg, boreal.lonDeg, r) <= 300,
    ).length;
    if (induction < 6) issues.push(`only ${induction} Near Parcels within 300 m of ${boreal.id}, need 6`);
  }

  const surveyIds = new Set(data.collectibles.surveyPoints.map((s) => s.id));
  const siteIds = new Set(content.survey.sites.map((s) => s.id));
  for (const id of surveyIds) {
    if (!siteIds.has(id)) issues.push(`${id} has no survey site`);
    if (!content.surveyMemos[id]) issues.push(`${id} has no DOT memo`);
  }
  for (const id of siteIds) if (!surveyIds.has(id)) issues.push(`survey site for unknown ${id}`);
  for (const id of Object.keys(content.surveyMemos)) if (!surveyIds.has(id)) issues.push(`memo for unknown ${id}`);
  for (const s of content.survey.sites) {
    const d = nearestOutpostM(s.latDeg, s.lonDeg);
    if (d < 150) issues.push(`${s.id}: ${Math.round(d)} m from an outpost, needs >= 150 m`);
  }
  return issues;
}
