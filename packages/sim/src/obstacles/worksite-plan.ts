// Worksite scatter plan (2026-11-20): the pure, deterministic placement of the worksite's authored items (route stakes,
// pad stake rings, crate stacks, landmark tors / boulder gardens / crater ejecta, Survey Point dressing) and of the
// procedural boulders seeded per plot of the world grid. Moved here from the client scatter layout so the sim's static
// obstacles (worksite-obstacles.ts) and the client visuals (apps/client visuals/dust/scatter-layout.ts) read the SAME
// rocks: visuals and collision agree exactly. Rules and data: packages/game-data worksite-scatter.ts.
//
// Environment-agnostic (no DOM / Node / three). Construction allocates (cold path, once); `plotBoulders` is
// allocation-free (typed output, reused scratch).

import {
  DEFAULT_OUTPOST_DRESSING,
  OUTPOST_DRESSING,
  SCATTER_RULES,
  SURVEY_LANDMARK_RULES,
  WORKSITE_LANDMARKS,
  WORKSITE_ROUTES,
  WORLD_CONTENT,
  latLonToUnit,
  outpostLocalToUnit,
  BASE_HALL,
  VEHICLE_YARD,
  vehicleYardPoint,
  type OutpostDef,
  type ScatterRules,
  type Vec3Like,
  type WorksiteLandmarkKind,
  type WorksiteRouteDef,
  type WorldContent,
} from "@moon-cleanup/game-data";
import type { PlotGrid, PlotId } from "@moon-cleanup/shared";

/** Rock shape variants per rock mesh (the client selects one per instance in the vertex stage). */
export const ROCK_VARIANTS = 4;
/** Per-instance `meta` = variant + ROCK_VARIANTS * fade class: 0 never fades, 1 the pebble window, 2 the rock window. */
export const FADE_NONE = 0;
export const FADE_PEBBLE = 1;
export const FADE_ROCK = 2;

export type WorksiteStaticLayer = "cobbles" | "boulders" | "tors" | "markers" | "crates";
export type WorksiteSeat = "rock" | "tor" | "prop";

/** An authored instance (unit direction on the Moon, tangent yaw relative to the local site frame). */
export interface WorksiteStatic {
  readonly layer: WorksiteStaticLayer;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly tilt: number;
  readonly tiltAz: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly seat: WorksiteSeat;
  /** Extra lift along the ground normal (stacked crates), metres; rocks: burial as a fraction of sy. */
  readonly lift: number;
  /** Rock variant + 4 x fade class (0 for props). */
  readonly meta: number;
  /** cos(range / R): the client builds it while dot(direction, site) is above this. */
  readonly cosRange: number;
}

export interface WorksiteCrater {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radiusM: number;
  readonly rimM: number;
  readonly seed: number;
  readonly cosRange: number;
}

export interface WorksiteKeepOut {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly cos: number;
}

/** Stride of one `plotBoulders` record: x, y, z (unit), yaw, tilt, tiltAz, sx, sy, sz, r, g, b, bury, meta. */
export const BOULDER_STRIDE = 14;

/** Stride of one `plotCrater` record: x, y, z (unit), radius (m), rim crest (m), shape seed, ejecta (0 / 1), ejecta phase. */
export const PLOT_CRATER_STRIDE = 8;
/** Draws `plotCrater` takes from the head of a plot's feature stream (`plotFeatureSeed`). */
export const PLOT_CRATER_DRAWS = 7;

/** Small allocation-free PRNG (mulberry32), floats in [0, 1). */
export class ScatterRng {
  private a = 0;
  reset(seed: number): this {
    this.a = seed >>> 0;
    return this;
  }
  next(): number {
    this.a = (this.a + 0x6d2b79f5) >>> 0;
    let t = this.a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next();
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
}

export function scatterHashString(text: string, seed: number): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

export function scatterSmooth01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

function normalize3(x: number, y: number, z: number): Vec3Like {
  const l = Math.hypot(x, y, z) || 1;
  return { x: x / l, y: y / l, z: z / l };
}

/** Pebbles keep this far (m) from the centre of the hall and of the garage floor. */
const BASE_FLOOR_CLEAR_M = 14;

/** Within the home base or its yard (metres east / north of the Assay Counter): no crate stacks there. */
function nearBase(e: number, n: number): boolean {
  const de = e - VEHICLE_YARD.eastM;
  const dn = n - VEHICLE_YARD.northM;
  const r = BASE_FLOOR_CLEAR_M + 2;
  return e * e + n * n < r * r || de * de + dn * dn < r * r;
}

/** Per-rock warm / cool jitter of a family's tint (fraction). */
const ROCK_PALETTE_WARM = 0.04;
const CRATE_COLORS: readonly (readonly [number, number, number])[] = [
  [0.78, 0.26, 0.04],
  [0.7, 0.68, 0.62],
  [0.78, 0.26, 0.04],
  [0.09, 0.095, 0.105],
  [0.72, 0.52, 0.06],
];
/** Ivory-graphite stakes with orange caps carry their colours in the geometry; instances stay white. */
const WHITE: readonly [number, number, number] = [1, 1, 1];

/** Pure placement of the worksite scatter shared by the sim obstacles and the client layout. Construct once. */
export class WorksitePlan {
  readonly statics: WorksiteStatic[] = [];
  readonly staticCraters: WorksiteCrater[] = [];
  readonly keepOuts: WorksiteKeepOut[] = [];
  /** Pad services, the Motor Pool and crate stacks: pebbles on the pad keep clear of these. */
  readonly padKeepOuts: WorksiteKeepOut[] = [];
  /** Route centre-line samples (unit), every ~3 m: rock-free corridors. */
  readonly routeSamples: number[] = [];
  readonly outposts: { x: number; y: number; z: number; padM: number }[] = [];
  /** Largest outpost pad radius + 4 m. */
  readonly padEdgeM: number = 0;
  /** Mean plot spacing / 2 of the grid this plan was built for (procedural boulder spread). */
  readonly halfPlotM: number;
  /** Scratch of `rockColor` (reused: copy before the next call). */
  private readonly col: [number, number, number] = [0, 0, 0];
  private readonly rng = new ScatterRng();
  private readonly rngB = new ScatterRng();
  private readonly rngC = new ScatterRng();
  private readonly dir = { x: 0, y: 0, z: 0 };
  private readonly dirC = { x: 0, y: 0, z: 0 };

  constructor(
    readonly radiusM: number,
    plotCount: number,
    readonly rules: ScatterRules = SCATTER_RULES,
    readonly content: WorldContent = WORLD_CONTENT,
  ) {
    this.halfPlotM = 0.5 * Math.sqrt((4 * Math.PI * radiusM * radiusM) / plotCount);
    let padEdge = 0;
    for (const o of content.outposts) {
      const u = latLonToUnit(o.latDeg, o.lonDeg);
      this.outposts.push({ x: u.x, y: u.y, z: u.z, padM: o.padRadiusM });
      padEdge = Math.max(padEdge, o.padRadiusM + 4);
    }
    this.padEdgeM = padEdge;
    for (const route of WORKSITE_ROUTES) this.addRoute(route);
    for (const o of content.outposts) this.addOutpostDressing(o);
    for (const l of WORKSITE_LANDMARKS) {
      const o = this.outpost(l.outpost);
      if (!o) continue;
      const at = outpostLocalToUnit(o, l.eastM, l.northM, radiusM);
      this.addLandmark(l.id, l.kind, at, l.sizeM, l.count, l.spreadM);
      if (l.beacon) this.addBeacon(outpostLocalToUnit(o, l.beacon[0], l.beacon[1], radiusM));
    }
    for (const site of content.survey.sites) {
      const rule = SURVEY_LANDMARK_RULES[site.feature];
      const p = latLonToUnit(site.latDeg, site.lonDeg);
      let at = p;
      if (site.feature === "rim") {
        // The site is on the crest: centre the crater one radius further from the nearest outpost.
        const o = this.nearestOutpost(p);
        const dot = p.x * o.x + p.y * o.y + p.z * o.z;
        const away = normalize3(p.x * dot - o.x, p.y * dot - o.y, p.z * dot - o.z);
        const k = rule.sizeM / radiusM;
        at = normalize3(p.x + away.x * k, p.y + away.y * k, p.z + away.z * k);
      }
      this.addLandmark(site.id, rule.kind, at, rule.sizeM, rule.count, rule.sizeM * 1.3);
      this.addBeacon(p);
    }
  }

  outpost(id: string): OutpostDef | undefined {
    return this.content.outposts.find((o) => o.id === id);
  }

  private nearestOutpost(p: Vec3Like): { x: number; y: number; z: number } {
    let best = this.outposts[0]!;
    let bestDot = -2;
    for (const o of this.outposts) {
      const d = p.x * o.x + p.y * o.y + p.z * o.z;
      if (d > bestDot) {
        bestDot = d;
        best = o;
      }
    }
    return best;
  }

  cosOf(distanceM: number): number {
    return Math.cos(Math.min(Math.PI, distanceM / this.radiusM));
  }

  /** Ground distance (m) from the unit direction (x, y, z) to the nearest outpost centre. */
  outpostDistanceM(x: number, y: number, z: number): number {
    let best = -2;
    const os = this.outposts;
    for (let i = 0; i < os.length; i++) {
      const o = os[i]!;
      const d = x * o.x + y * o.y + z * o.z;
      if (d > best) best = d;
    }
    return Math.acos(Math.min(1, best)) * this.radiusM;
  }

  /** Inside a route corridor (dot with a centre-line sample above `cos`). */
  nearRoute(x: number, y: number, z: number, cos: number): boolean {
    const s = this.routeSamples;
    for (let i = 0; i < s.length; i += 3) if (x * s[i]! + y * s[i + 1]! + z * s[i + 2]! > cos) return true;
    return false;
  }

  /** Inside a landmark / beacon keep-out. */
  inKeepOut(x: number, y: number, z: number): boolean {
    const k = this.keepOuts;
    for (let i = 0; i < k.length; i++) {
      const o = k[i]!;
      if (x * o.x + y * o.y + z * o.z > o.cos) return true;
    }
    return false;
  }

  private pushStatic(
    layer: WorksiteStaticLayer,
    at: Vec3Like,
    yaw: number,
    sx: number,
    sy: number,
    sz: number,
    rgb: readonly [number, number, number],
    seat: WorksiteSeat,
    rangeM: number,
    tilt = 0,
    tiltAz = 0,
    lift = 0,
    meta = 0,
  ): void {
    // Authored rocks go to the cobble or boulder mesh by size.
    if (layer === "boulders" && Math.max(sx, sz) < this.rules.cobbleMaxM) layer = "cobbles";
    this.statics.push({
      layer,
      x: at.x,
      y: at.y,
      z: at.z,
      yaw,
      tilt,
      tiltAz,
      sx,
      sy,
      sz,
      r: rgb[0],
      g: rgb[1],
      b: rgb[2],
      seat,
      lift,
      meta,
      cosRange: this.cosOf(rangeM),
    });
  }

  /**
   * Bare-rock colour from the weighted tone families into the `col` scratch (always 3 draws, so later draws never
   * shift). The returned tuple is reused: copy it before the next call.
   */
  rockColor(rng: ScatterRng): [number, number, number] {
    const families = this.rules.rockFamilies;
    let pick = rng.next();
    const toneT = rng.next();
    const warm = rng.range(-1, 1) * ROCK_PALETTE_WARM;
    let f = families[families.length - 1]!;
    for (let i = 0; i < families.length; i++) {
      const fam = families[i]!;
      if (pick < fam.weight) {
        f = fam;
        break;
      }
      pick -= fam.weight;
    }
    const tone = f.tone[0] + (f.tone[1] - f.tone[0]) * toneT;
    const col = this.col;
    col[0] = tone * f.tint[0] * (1 + warm);
    col[1] = tone * f.tint[1];
    col[2] = tone * f.tint[2] * (1 - warm);
    return col;
  }

  /** A seeded rock variant index (one draw). */
  static variant(rng: ScatterRng): number {
    return Math.min(ROCK_VARIANTS - 1, Math.floor(rng.next() * ROCK_VARIANTS));
  }

  private addRoute(route: WorksiteRouteDef): void {
    const o = this.outpost(route.outpost);
    if (!o || route.points.length < 2) return;
    const R = this.radiusM;
    let side = 1;
    let carry = route.stakeSpacingM * 0.5;
    for (let i = 0; i + 1 < route.points.length; i++) {
      const [e0, n0] = route.points[i]!;
      const [e1, n1] = route.points[i + 1]!;
      const len = Math.hypot(e1 - e0, n1 - n0);
      const de = (e1 - e0) / len;
      const dn = (n1 - n0) / len;
      for (let s = 0; s <= len; s += 3) {
        const u = outpostLocalToUnit(o, e0 + de * s, n0 + dn * s, R);
        this.routeSamples.push(u.x, u.y, u.z);
      }
      // Stakes alternate sides along the centre line (left = (-dn, de)).
      for (let s = carry; s < len; s += route.stakeSpacingM) {
        const e = e0 + de * s - dn * route.halfWidthM * side;
        const n = n0 + dn * s + de * route.halfWidthM * side;
        this.pushStatic("markers", outpostLocalToUnit(o, e, n, R), 0, 1, 1, 1, WHITE, "prop", this.rules.propRadiusM);
        side = -side;
        carry = s + route.stakeSpacingM - len;
      }
    }
    // Lamp poles flank the route mouth (tall, glowing: readable from the compound and at night).
    const [e0, n0] = route.points[0]!;
    const [e1, n1] = route.points[1]!;
    const len = Math.hypot(e1 - e0, n1 - n0);
    const le = -(n1 - n0) / len;
    const ln = (e1 - e0) / len;
    for (const sgn of [-1, 1]) {
      const w = route.halfWidthM + 0.8;
      const at = outpostLocalToUnit(o, e0 + le * w * sgn, n0 + ln * w * sgn, R);
      this.pushStatic("markers", at, 0, 1.8, 3.6, 1.8, WHITE, "prop", this.rules.landmarkRadiusM);
    }
    // The far end: a lamp pole on the centre line (the landmark's own beacon sits beyond it).
    const [eEnd, nEnd] = route.points[route.points.length - 1]!;
    this.pushStatic(
      "markers",
      outpostLocalToUnit(o, eEnd, nEnd, R),
      0,
      1.8,
      3.6,
      1.8,
      WHITE,
      "prop",
      this.rules.landmarkRadiusM,
    );
  }

  private addOutpostDressing(o: OutpostDef): void {
    const d = OUTPOST_DRESSING[o.id] ?? DEFAULT_OUTPOST_DRESSING;
    const R = this.radiusM;
    const ring = o.padRadiusM + d.ringOffsetM;
    const n = Math.max(8, Math.round((2 * Math.PI * ring) / d.ringSpacingM));
    const routeCos = this.cosOf(this.rules.routeClearM + 1.5);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const e = Math.cos(a) * ring;
      const nn = Math.sin(a) * ring;
      if (d.ringSkip.some(([se, sn, r]) => Math.hypot(e - se, nn - sn) < r)) continue;
      const at = outpostLocalToUnit(o, e, nn, R);
      if (this.nearRoute(at.x, at.y, at.z, routeCos)) continue;
      this.pushStatic("markers", at, 0, 1, 1, 1, WHITE, "prop", this.rules.propRadiusM);
    }
    // Pebbles may lie on the pad but keep clear of the services, the ring-skip buildings and the crate stacks.
    for (const s of o.services) {
      const r = s.kind === "railshot" ? this.rules.railshotClearM : this.rules.serviceClearM;
      this.padKeepOuts.push({ ...outpostLocalToUnit(o, s.eastM, s.northM, R), cos: this.cosOf(r) });
    }
    for (const [se, sn, r] of d.ringSkip)
      this.padKeepOuts.push({ ...outpostLocalToUnit(o, se, sn, R), cos: this.cosOf(r) });
    // Nothing lies on the floors of the home base.
    if (o.id === BASE_HALL.outpostId) {
      const c = vehicleYardPoint(-VEHICLE_YARD.garageDepthM / 2, 0);
      this.padKeepOuts.push({ ...outpostLocalToUnit(o, 0, 0, R), cos: this.cosOf(BASE_FLOOR_CLEAR_M) });
      this.padKeepOuts.push({ ...outpostLocalToUnit(o, c.eastM, c.northM, R), cos: this.cosOf(BASE_FLOOR_CLEAR_M) });
    }
    for (const [se, sn] of d.crateStacks)
      this.padKeepOuts.push({ ...outpostLocalToUnit(o, se, sn, R), cos: this.cosOf(5) });
    const rng = this.rngB.reset(scatterHashString(o.id, this.rules.seed));
    for (const [e, nn, count, yawDeg] of d.crateStacks) {
      const yaw = (yawDeg * Math.PI) / 180;
      const ce = Math.cos(yaw);
      const cn = Math.sin(yaw);
      const inBase = o.id === BASE_HALL.outpostId && nearBase(e, nn);
      for (let i = 0; i < count; i++) {
        const size = rng.range(0.85, 1.25);
        const stacked = i >= 3;
        const slot = stacked ? i - 3 : i;
        const off = (slot - 1) * 1.35 + rng.range(-0.15, 0.15);
        const at = outpostLocalToUnit(o, e + ce * off, nn + cn * off, R);
        const lift = stacked ? 1.1 : 0;
        const rgb = CRATE_COLORS[Math.floor(rng.next() * CRATE_COLORS.length)]!;
        const s = stacked ? size * 0.85 : size;
        const turn = rng.range(-0.25, 0.25);
        // A stack placed where the base stands now is left out (its draws are kept, so the others do not change).
        if (inBase) continue;
        this.pushStatic("crates", at, yaw + turn, s, s, s, rgb, "prop", this.rules.propRadiusM, 0, 0, lift);
      }
    }
  }

  private addBeacon(at: Vec3Like): void {
    this.pushStatic("markers", at, 0, 3, 6, 3, WHITE, "prop", this.rules.landmarkRadiusM);
    this.keepOuts.push({ ...at, cos: this.cosOf(4) });
  }

  private addLandmark(
    id: string,
    kind: WorksiteLandmarkKind,
    at: Vec3Like,
    sizeM: number,
    count: number,
    spreadM: number,
  ): void {
    const rng = this.rngB.reset(scatterHashString(id, this.rules.seed));
    const R = this.radiusM;
    // Tangent frame at the landmark: any east / north pair.
    const ref = Math.abs(at.y) > 0.99 ? { x: 0, y: 0, z: -1 } : { x: 0, y: 1, z: 0 };
    const east = normalize3(ref.y * at.z - ref.z * at.y, ref.z * at.x - ref.x * at.z, ref.x * at.y - ref.y * at.x);
    const north = normalize3(
      at.y * east.z - at.z * east.y,
      at.z * east.x - at.x * east.z,
      at.x * east.y - at.y * east.x,
    );
    const offset = (eM: number, nM: number): Vec3Like =>
      normalize3(
        at.x + (east.x * eM + north.x * nM) / R,
        at.y + (east.y * eM + north.y * nM) / R,
        at.z + (east.z * eM + north.z * nM) / R,
      );
    const far = this.rules.landmarkRadiusM;
    if (kind === "crater") {
      this.staticCraters.push({
        ...at,
        radiusM: sizeM,
        rimM: count,
        seed: scatterHashString(id, 7),
        cosRange: this.cosOf(far),
      });
      this.keepOuts.push({ ...at, cos: this.cosOf(sizeM * 1.35) });
      // Ejecta blocks on and beyond the crest.
      const n = 9;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rng.range(-0.3, 0.3);
        const r = sizeM * rng.range(0.98, 1.5);
        const size = rng.range(0.5, 1.4);
        this.pushStatic(
          "boulders",
          offset(Math.cos(a) * r, Math.sin(a) * r),
          rng.range(0, 6.3),
          size * rng.range(0.9, 1.4),
          size * rng.range(0.6, 0.9),
          size,
          this.rockColor(rng),
          "rock",
          this.rules.buildRadiusM + 20,
          rng.range(0, 0.35),
          rng.range(0, 6.3),
          rng.range(0, 0.3),
          FADE_ROCK * ROCK_VARIANTS + WorksitePlan.variant(rng),
        );
      }
      return;
    }
    if (kind === "tors") {
      this.keepOuts.push({ ...at, cos: this.cosOf(spreadM + 5) });
      const blocks = Math.max(1, Math.round(count));
      for (let i = 0; i < blocks; i++) {
        const a = rng.range(0, Math.PI * 2);
        const r = i === 0 ? 0 : spreadM * Math.sqrt(rng.range(0.15, 1));
        const h = sizeM * (i === 0 ? 1 : rng.range(0.35, 0.8));
        const w = h * rng.range(0.55, 0.85);
        this.pushStatic(
          "tors",
          offset(Math.cos(a) * r, Math.sin(a) * r),
          rng.range(0, 6.3),
          w * rng.range(0.9, 1.25),
          h / 0.8,
          w,
          this.rockColor(rng),
          "tor",
          far,
          rng.range(0, 0.2),
          rng.range(0, 6.3),
          rng.range(0.02, 0.15),
          FADE_NONE * ROCK_VARIANTS + WorksitePlan.variant(rng),
        );
      }
      // Scree at the foot.
      for (let i = 0; i < blocks * 3; i++) {
        const a = rng.range(0, Math.PI * 2);
        const r = spreadM * rng.range(0.6, 1.6);
        const size = rng.range(0.35, 1.1);
        this.pushStatic(
          "boulders",
          offset(Math.cos(a) * r, Math.sin(a) * r),
          rng.range(0, 6.3),
          size * rng.range(0.9, 1.4),
          size * rng.range(0.55, 0.9),
          size,
          this.rockColor(rng),
          "rock",
          this.rules.buildRadiusM + 20,
          rng.range(0, 0.4),
          rng.range(0, 6.3),
          rng.range(0, 0.3),
          FADE_ROCK * ROCK_VARIANTS + WorksitePlan.variant(rng),
        );
      }
      return;
    }
    // Boulder garden.
    this.keepOuts.push({ ...at, cos: this.cosOf(spreadM + 3) });
    const n = Math.max(1, Math.round(count));
    for (let i = 0; i < n; i++) {
      const a = rng.range(0, Math.PI * 2);
      const r = spreadM * Math.sqrt(rng.next());
      const size = sizeM * (i < 3 ? rng.range(0.75, 1) : rng.range(0.25, 0.6));
      this.pushStatic(
        "boulders",
        offset(Math.cos(a) * r, Math.sin(a) * r),
        rng.range(0, 6.3),
        size * rng.range(0.9, 1.35),
        size * rng.range(0.6, 0.95),
        size,
        this.rockColor(rng),
        "rock",
        far,
        rng.range(0, 0.3),
        rng.range(0, 6.3),
        rng.range(0, 0.25),
        FADE_NONE * ROCK_VARIANTS + WorksitePlan.variant(rng),
      );
    }
  }

  /**
   * Seed of plot `p`'s feature stream (the client layout draws the crater first, then cobbles and pebbles from it).
   * `plotCrater` consumes the first `PLOT_CRATER_DRAWS` draws of this stream.
   */
  plotFeatureSeed(p: number): number {
    return (Math.imul(p ^ this.rules.seed, 0x9e3779b1) ^ (p >>> 11)) >>> 0;
  }

  /**
   * The small rimmed crater of plot `p` (world-anchored; the relief the sim walks on and the client draws): writes one
   * `PLOT_CRATER_STRIDE` record at `out[o]` and returns true, or false when the plot has none (roll, outpost clearance,
   * route corridors, landmark keep-outs). Allocation-free.
   */
  plotCrater(grid: PlotGrid, p: number, out: Float64Array, o = 0): boolean {
    const rules = this.rules;
    const fr = rules.frontier;
    const cr = rules.craters;
    const half = this.halfPlotM;
    const rng = this.rngC.reset(this.plotFeatureSeed(p));
    const dir = this.dirC;
    const roll = rng.next();
    const u = rng.range(-half, half);
    const v = rng.range(-half, half);
    const radius = cr.radiusM[0] + (cr.radiusM[1] - cr.radiusM[0]) * rng.next() ** 2.2;
    const seed = (rng.next() * 4294967296) >>> 0;
    const ejecta = rng.next() < cr.ejectaChance;
    const ejectaPhase = rng.range(0, Math.PI * 2);
    const centre = grid.fromPlotLocal(p as PlotId, 0, 0, dir);
    const outpostM = this.outpostDistanceM(centre.x, centre.y, centre.z);
    const ramp = scatterSmooth01((outpostM - fr.fromM) / (fr.toM - fr.fromM));
    const density = fr.floor + (1 - fr.floor) * ramp;
    if (roll >= cr.chancePerPlot * density) return false;
    grid.fromPlotLocal(p as PlotId, u * 1000, v * 1000, dir);
    if (!(this.outpostDistanceM(dir.x, dir.y, dir.z) > Math.max(cr.outpostClearM, 0) + radius)) return false;
    if (this.nearRoute(dir.x, dir.y, dir.z, this.cosOf(rules.routeClearM + radius * 1.6))) return false;
    if (this.inKeepOut(dir.x, dir.y, dir.z)) return false;
    out[o] = dir.x;
    out[o + 1] = dir.y;
    out[o + 2] = dir.z;
    out[o + 3] = radius;
    out[o + 4] = Math.min(cr.rimMaxM, radius * cr.rimFrac);
    out[o + 5] = seed;
    out[o + 6] = ejecta ? 1 : 0;
    out[o + 7] = ejectaPhase;
    return true;
  }

  /** Max records `plotBoulders` writes for one plot. */
  get maxBouldersPerPlot(): number {
    return this.rules.boulders.perHit[1] + 2;
  }

  /**
   * The procedural boulder cluster of plot `p` (world-anchored, independent of any viewer): writes up to
   * `maxBouldersPerPlot` records of `BOULDER_STRIDE` into `out` and returns how many. Already filtered by the outpost
   * clearance, the route corridors and the landmark keep-outs. Allocation-free.
   */
  plotBoulders(grid: PlotGrid, p: number, out: Float64Array): number {
    const rules = this.rules;
    const fr = rules.frontier;
    const half = this.halfPlotM;
    const rng = this.rng;
    const dir = this.dir;
    const centre = grid.fromPlotLocal(p as PlotId, 0, 0, dir);
    const outpostM = this.outpostDistanceM(centre.x, centre.y, centre.z);
    const ramp = scatterSmooth01((outpostM - fr.fromM) / (fr.toM - fr.fromM));
    const density = fr.floor + (1 - fr.floor) * ramp;
    rng.reset((Math.imul(p ^ rules.seed ^ 0x5bd1e995, 0x9e3779b1) ^ (p >>> 11)) >>> 0);
    const routeCos = this.cosOf(rules.routeClearM);
    const bo = rules.boulders;
    const roll = rng.next();
    const hits = rng.int(bo.perHit[0], bo.perHit[1] + Math.round(2 * ramp));
    const u0 = rng.range(-half, half);
    const v0 = rng.range(-half, half);
    const maxSize = bo.sizeM[1] + (bo.frontierMaxM - bo.sizeM[1]) * ramp;
    let n = 0;
    for (let i = 0; i < bo.perHit[1] + 2; i++) {
      const du = rng.range(-3, 3);
      const dv = rng.range(-3, 3);
      const sizeT = rng.next() ** 2.2;
      const yaw = rng.range(0, Math.PI * 2);
      const tilt = rng.range(0, 0.35);
      const tiltAz = rng.range(0, Math.PI * 2);
      const sxm = rng.range(0.85, 1.45);
      const sym = rng.range(0.5, 1.0);
      const szm = rng.range(0.75, 1.15);
      const bury = rng.range(0, 0.3);
      const meta = FADE_ROCK * ROCK_VARIANTS + WorksitePlan.variant(rng);
      const col = this.rockColor(rng);
      if (roll >= bo.chancePerPlot * density || i >= hits) continue;
      grid.fromPlotLocal(p as PlotId, (u0 + du * (i + 1)) * 1000, (v0 + dv * (i + 1)) * 1000, dir);
      if (this.outpostDistanceM(dir.x, dir.y, dir.z) < bo.outpostClearM) continue;
      if (this.nearRoute(dir.x, dir.y, dir.z, routeCos) || this.inKeepOut(dir.x, dir.y, dir.z)) continue;
      // The first boulder of a cluster is the big one; the rest are mostly cobble-sized companions.
      const lo = i === 0 ? bo.sizeM[0] : rules.cobbles.sizeM[0];
      const size = lo + (maxSize - lo) * (i === 0 ? Math.max(sizeT, 0.3) : sizeT * 0.55);
      const o = n * BOULDER_STRIDE;
      out[o] = dir.x;
      out[o + 1] = dir.y;
      out[o + 2] = dir.z;
      out[o + 3] = yaw;
      out[o + 4] = tilt;
      out[o + 5] = tiltAz;
      out[o + 6] = size * sxm;
      out[o + 7] = size * sym;
      out[o + 8] = size * szm;
      out[o + 9] = col[0];
      out[o + 10] = col[1];
      out[o + 11] = col[2];
      out[o + 12] = bury;
      out[o + 13] = meta;
      n++;
    }
    return n;
  }
}
