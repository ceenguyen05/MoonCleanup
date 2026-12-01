// Worksite scatter rules (map/visual pass 2026-11-20; moved from apps/client visuals/dust/scatter-rules.ts 2026-11-20 so
// the sim's static obstacles and the client's scatter visuals come from the same data). The pure deterministic placement
// lives in packages/sim (obstacles/worksite-plan.ts); the client layout and the sim collision both consume it. Two halves:
//   - procedural rules: pebbles, boulders and small rimmed craters seeded per plot of the world grid (world-anchored, so
//     the same rock is in the same place on every visit and on every patch re-centre), thinned near outposts and along
//     haul routes, and denser / bigger further out ("the frontier"), so distance from home reads as progression;
//   - authored layout: haul routes lined with reflector stakes, a stake ring on every outpost pad edge, lamp poles,
//     crate stacks and destination landmarks (tor clusters, a basin crater, a boulder garden). Survey Points from the
//     world content (`WORLD_CONTENT.survey.sites`) become landmarks automatically (rim / crater / peak / floor).
// Coordinates of authored items: metres east / north on the outpost's pad tangent plane (`outpostFrame`), the same frame
// as `outposts.json` services. Boreal: east = +X, north = -Z in the flat worksite.

import type { OutpostId, SurveyFeatureKind } from "./world-content";

/** A bare-rock tone family: linear luminance range and a warm tint (luminance ~1), picked by weight. */
export interface RockFamily {
  readonly weight: number;
  readonly tone: readonly [number, number];
  readonly tint: readonly [number, number, number];
}

export interface ScatterRules {
  readonly seed: number;
  /**
   * Procedural features are built for plots within this ground distance (m) of the patch site. Rocks fade in by camera
   * distance (`fade`) and the patch re-centres every 40 m, so `fade.rocksM[1]` <= buildRadiusM - 40 keeps re-centres
   * free of pop-in.
   */
  readonly buildRadiusM: number;
  /** Camera-distance fade windows [fullM, goneM] of the procedural rocks (shader side: rocks sink and shrink). */
  readonly fade: { readonly pebblesM: readonly [number, number]; readonly rocksM: readonly [number, number] };
  /** Authored landmarks (tors, beacons, landmark craters) are built within this distance; tall ones clear the horizon. */
  readonly landmarkRadiusM: number;
  /** Small authored props (stakes, crates) are built within this distance. */
  readonly propRadiusM: number;
  /** Density ramp by distance from the nearest outpost: `floor` at `fromM`, 1 at `toM` and beyond. */
  readonly frontier: { readonly fromM: number; readonly toM: number; readonly floor: number };
  readonly pebbles: {
    readonly radiusM: number;
    readonly clustersPerPlot: readonly [number, number];
    readonly perCluster: readonly [number, number];
    /** Loose single pebbles per plot, outside the clusters (the near-field sprinkle). */
    readonly singlesPerPlot: readonly [number, number];
    readonly clusterSpreadM: number;
    readonly sizeM: readonly [number, number];
    readonly max: number;
    /** Pebbles may lie on the pad (dust-covered) from this distance out, clear of the services (`serviceClearM`). */
    readonly outpostClearM: number;
  };
  /** Pad services (and crate stacks) keep this radius (m) free of pebbles; the Railshot a larger one. */
  readonly serviceClearM: number;
  readonly railshotClearM: number;
  /** Cobbles: fist-to-knee-height rocks (own layer, cheaper mesh than boulders), from just outside the pad ring. */
  readonly cobbles: {
    readonly chancePerPlot: number;
    readonly perPlot: readonly [number, number];
    readonly sizeM: readonly [number, number];
    readonly max: number;
    readonly outpostClearM: number;
  };
  /** Instances whose largest horizontal scale is below this go to the cobble mesh (authored ejecta / scree too). */
  readonly cobbleMaxM: number;
  readonly boulders: {
    readonly chancePerPlot: number;
    readonly perHit: readonly [number, number];
    /** Size range at the outpost edge; the upper bound grows to `frontierMaxM` on the frontier. */
    readonly sizeM: readonly [number, number];
    readonly frontierMaxM: number;
    readonly max: number;
    readonly outpostClearM: number;
  };
  readonly craters: {
    readonly chancePerPlot: number;
    readonly radiusM: readonly [number, number];
    /** Rim crest height as a fraction of the radius, capped. Real sim relief (packages/sim worksite-relief.ts). */
    readonly rimFrac: number;
    readonly rimMaxM: number;
    /** Chance of a few ejecta boulders on a crater's rim. */
    readonly ejectaChance: number;
    readonly max: number;
    readonly outpostClearM: number;
  };
  /** Half-width (m) of the rock-free corridor along haul routes. */
  readonly routeClearM: number;
  readonly tors: { readonly max: number };
  readonly markers: { readonly max: number };
  readonly crates: { readonly max: number };
  /** Relief mesh capacity (crater rims share the regolith material, so sweeping shows on them). */
  readonly relief: { readonly maxVertices: number; readonly maxIndices: number };
  /**
   * Bare-rock tone families (dust-coated tops are darker, see scatter.ts). Warm greys keyed to the regolith (grime albedo
   * ~0.09 umber): a little lighter than the dust so sunlit flanks read, never the pale grey-white of bare anorthosite.
   */
  readonly rockFamilies: readonly RockFamily[];
}

export const SCATTER_RULES: ScatterRules = {
  seed: 0x2f6a1c3,
  buildRadiusM: 150,
  fade: { pebblesM: [22, 32], rocksM: [84, 110] },
  landmarkRadiusM: 270,
  propRadiusM: 150,
  // Look pass 2026-11-20b: the ramp starts at the pad ring and is near full by 200 m, so the drive out to the Survey
  // Points (130-200 m) visibly gets rougher (was 75-420 m: still ~40 % at 150 m).
  frontier: { fromM: 62, toM: 230, floor: 0.4 },
  pebbles: {
    radiusM: 72,
    // Budget pass 2026-11-20: about 300 pebbles at the home site (was 476; max 900 -> 520).
    clustersPerPlot: [1, 3],
    perCluster: [2, 5],
    singlesPerPlot: [1, 3],
    clusterSpreadM: 2.6,
    sizeM: [0.04, 0.3],
    max: 520,
    outpostClearM: 26,
  },
  serviceClearM: 9,
  railshotClearM: 24,
  cobbles: {
    chancePerPlot: 0.55,
    perPlot: [1, 4],
    sizeM: [0.2, 0.55],
    max: 130,
    outpostClearM: 64,
  },
  cobbleMaxM: 0.6,
  boulders: {
    chancePerPlot: 0.36,
    perHit: [1, 3],
    sizeM: [0.6, 1.05],
    frontierMaxM: 2.3,
    max: 140,
    outpostClearM: 70,
  },
  craters: {
    chancePerPlot: 0.2,
    radiusM: [1.4, 8.5],
    rimFrac: 0.075,
    rimMaxM: 0.32,
    ejectaChance: 0.5,
    max: 72,
    outpostClearM: 74,
  },
  routeClearM: 5.5,
  tors: { max: 48 },
  markers: { max: 240 },
  crates: { max: 64 },
  relief: { maxVertices: 26_000, maxIndices: 150_000 },
  rockFamilies: [
    // Regolith-matched warm grey (most rocks).
    { weight: 0.5, tone: [0.115, 0.17], tint: [1.07, 0.98, 0.84] },
    // Darker basaltic brown-grey.
    { weight: 0.3, tone: [0.08, 0.12], tint: [1.06, 0.98, 0.88] },
    // Lighter tan-grey breccia (a few stand out, still warm).
    { weight: 0.2, tone: [0.16, 0.215], tint: [1.08, 0.98, 0.82] },
  ],
};

/** A haul route from an outpost: a polyline lined with reflector stakes (alternating sides) and kept clear of rocks. */
export interface WorksiteRouteDef {
  readonly id: string;
  readonly outpost: OutpostId;
  /** [eastM, northM] vertices from the pad edge outward. */
  readonly points: readonly (readonly [number, number])[];
  readonly stakeSpacingM: number;
  /** Stake offset from the route centre line. */
  readonly halfWidthM: number;
}

export const WORKSITE_ROUTES: readonly WorksiteRouteDef[] = [
  // NE to the Peary Rim Survey Point (192 m, bearing 33 deg from east): the first "place to go".
  {
    id: "route.peary_road",
    outpost: "outpost.boreal",
    points: [
      [44, 40],
      [92, 70],
      [150, 98],
    ],
    stakeSpacingM: 11,
    halfWidthM: 3.4,
  },
  // SSE past the Motor Pool side to the Twin Tors.
  {
    id: "route.south_spur",
    outpost: "outpost.boreal",
    points: [
      [26, -64],
      [70, -110],
      [122, -160],
    ],
    stakeSpacingM: 11,
    halfWidthM: 3.4,
  },
  // W to the Old Basin's east rim.
  {
    id: "route.west_trail",
    outpost: "outpost.boreal",
    points: [
      [-64, 2],
      [-118, 12],
      [-176, 28],
    ],
    stakeSpacingM: 12,
    halfWidthM: 3.2,
  },
  // NNW to the North Tor.
  {
    id: "route.north_trail",
    outpost: "outpost.boreal",
    points: [
      [-34, 56],
      [-58, 118],
      [-70, 180],
    ],
    stakeSpacingM: 12,
    halfWidthM: 3.2,
  },
];

export type WorksiteLandmarkKind = "tors" | "crater" | "boulders";

export interface WorksiteLandmarkDef {
  readonly id: string;
  readonly outpost: OutpostId;
  readonly kind: WorksiteLandmarkKind;
  readonly eastM: number;
  readonly northM: number;
  /** Tors: tallest block (m). Boulders: largest boulder (m). Crater: radius (m). */
  readonly sizeM: number;
  /** Tors / boulders: block count. Crater: rim crest height (m). */
  readonly count: number;
  /** Tors / boulders: cluster radius (m). */
  readonly spreadM: number;
  /** Survey-style beacon mast at [eastM, northM] (absent: none). */
  readonly beacon?: readonly [number, number];
}

export const WORKSITE_LANDMARKS: readonly WorksiteLandmarkDef[] = [
  {
    id: "landmark.twin_tors",
    outpost: "outpost.boreal",
    kind: "tors",
    eastM: 140,
    northM: -178,
    sizeM: 7,
    count: 6,
    spreadM: 9,
    beacon: [128, -164],
  },
  {
    id: "landmark.old_basin",
    outpost: "outpost.boreal",
    kind: "crater",
    eastM: -210,
    northM: 36,
    sizeM: 30,
    // Look pass 2026-11-20c: 0.7 m read as flat from the West Trail; a 2.4 m crest with a steep inner wall reads as a
    // bowl. Real sim ground since 2026-11-20 (packages/sim worksite-relief.ts): players and vehicles climb this rim.
    count: 2.4,
    spreadM: 0,
    beacon: [-180, 30],
  },
  {
    id: "landmark.north_tor",
    outpost: "outpost.boreal",
    kind: "tors",
    eastM: -74,
    northM: 198,
    sizeM: 5.5,
    count: 4,
    spreadM: 7,
    beacon: [-70, 184],
  },
  // Between the Peary Road and the South Spur, visible from the compound: a reason to look east.
  {
    id: "landmark.boulder_garden",
    outpost: "outpost.boreal",
    kind: "boulders",
    eastM: 118,
    northM: -22,
    sizeM: 2.2,
    count: 14,
    spreadM: 11,
  },
];

/** How each Survey Point feature is dressed (all of them also get a beacon mast on the site). */
export const SURVEY_LANDMARK_RULES: Readonly<
  Record<SurveyFeatureKind, { readonly kind: WorksiteLandmarkKind; readonly sizeM: number; readonly count: number }>
> = {
  // The site sits on the crest; the crater centre is `sizeM` further out (away from the nearest outpost).
  rim: { kind: "crater", sizeM: 26, count: 0.65 },
  crater: { kind: "crater", sizeM: 22, count: 0.55 },
  central_peak: { kind: "tors", sizeM: 6, count: 5 },
  mountain: { kind: "tors", sizeM: 7.5, count: 6 },
  floor: { kind: "boulders", sizeM: 1.8, count: 10 },
  rille: { kind: "boulders", sizeM: 1.6, count: 8 },
};

/** Per-outpost dressing: pad-edge stake ring, lamp poles at route mouths, crate stacks. */
export interface OutpostDressingDef {
  /** Stake ring radius beyond the pad radius (m) and spacing along it. */
  readonly ringOffsetM: number;
  readonly ringSpacingM: number;
  /** [eastM, northM, clearM]: ring stakes skip these (buildings that stand on the ring). */
  readonly ringSkip: readonly (readonly [number, number, number])[];
  /** [eastM, northM, crates, yawDeg] crate stacks. */
  readonly crateStacks: readonly (readonly [number, number, number, number])[];
}

export const OUTPOST_DRESSING: Readonly<Partial<Record<OutpostId, OutpostDressingDef>>> = {
  "outpost.boreal": {
    ringOffsetM: 3,
    ringSpacingM: 9,
    ringSkip: [[48.5, -48.5, 15]],
    crateStacks: [
      [60, -34, 5, 20],
      [-24, 26, 4, -15],
      [-30, -38, 4, 70],
    ],
  },
};

/** Default dressing of outposts without an entry (ring only). */
export const DEFAULT_OUTPOST_DRESSING: OutpostDressingDef = {
  ringOffsetM: 3,
  ringSpacingM: 9,
  ringSkip: [],
  crateStacks: [],
};

/**
 * Static-obstacle collision of the worksite scatter (sim, both client predictors). Only rocks that land on the boulder or
 * tor mesh (largest horizontal scale >= `ScatterRules.cobbleMaxM`) and crate stacks collide; pebbles and cobbles are
 * walked over. Colliders are vertical cylinders: radius = `radiusFrac` x the largest horizontal scale (the unit rock is
 * an icosphere of radius ~0.9 with noise; a little inside so grazing a flank looks right), height = `heightFrac` x the
 * vertical scale. A body above the top passes over (low-g jumps clear small boulders).
 */
export interface WorksiteCollisionRules {
  readonly rockRadiusFrac: number;
  readonly rockHeightFrac: number;
  readonly torRadiusFrac: number;
  readonly torHeightFrac: number;
  readonly crateRadiusFrac: number;
  /** Rock colliders smaller than this radius (m) are skipped (walk-over). */
  readonly minRadiusM: number;
  /** Hard cap on a collider radius (m): keeps every collider inside the 1-ring plot lookup of the sim. */
  readonly maxRadiusM: number;
  /** Body radii (m): avatar capsule and the Trundle / any vehicle chassis footprint. */
  readonly avatarRadiusM: number;
  readonly vehicleRadiusM: number;
  /** Never-trap clearances (m): colliders overlapping these discs are dropped (spawn pad + ring, routes, beacons). */
  readonly padExtraM: number;
  readonly routeHalfWidthM: number;
}

export const WORKSITE_COLLISION: WorksiteCollisionRules = {
  rockRadiusFrac: 0.78,
  rockHeightFrac: 0.85,
  torRadiusFrac: 0.7,
  torHeightFrac: 1.1,
  crateRadiusFrac: 0.6,
  minRadiusM: 0.45,
  maxRadiusM: 6.5,
  avatarRadiusM: 0.4,
  vehicleRadiusM: 1.5,
  padExtraM: 6,
  routeHalfWidthM: 2,
};
