// Materials shared by CleanUp Crew HQ and the Vehicle Yard: one roughness-aware shell material (walls, roofs, stations), one additive basic
// (glass, light curtains, hologram, door spill), one sign material (canvas atlas) and the procedural deck floors (plates,
// walkway lines, painted shop zones and parking bays in the shader: crisp at any distance, no textures, no z-fighting).
//
// Interior light is baked per vertex (`aLit`) and reaches the eye as emission, so the hall is readable at noon, at a low sun
// and at night on every preset with no extra lamps. `direct` is the share of the scene's own lights (sun / Earth / bounce) on
// surfaces marked inside: small on Low, where the roof casts no shadow, near full where it does.

import {
  AdditiveBlending,
  DoubleSide,
  MeshBasicMaterial,
  MeshBasicNodeMaterial,
  MeshLambertNodeMaterial,
  MeshStandardNodeMaterial,
  type CanvasTexture,
} from "three/webgpu";
import {
  abs,
  attribute,
  clamp,
  cos,
  float,
  floor,
  fract,
  fwidth,
  max,
  min,
  mix,
  positionGeometry,
  positionLocal,
  sin,
  smoothstep,
  step,
  time,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { BASE_HALL, VEHICLE_YARD } from "@moon-cleanup/game-data";
import { COUNTER_SIDE, HALL_INNER_M, HOLO_D, HOLO_Y } from "./hall-geometry";
import { rgb, sideFrame, type Rgb } from "./hall-builder";
import { COUNTER_ACCENT, type COUNTER_KINDS } from "./hall-signs";

/** Share of the scene's lights on inside surfaces: Low (roof casts no shadow) and the other presets. */
export const DIRECT_INSIDE = { low: 0.2, shadowed: 0.85 } as const;
/** Doorway spill left at full day (1 at night). */
export const SPILL_DAY = 0.04;

// TSL node types are not worth spelling out in the floor helpers.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const v3 = (c: Rgb): N => vec3(c[0], c[1], c[2]);

interface FloorNodes {
  readonly albedo: N;
  readonly light: N;
  readonly inside: N;
}

export class HallMaterials {
  private readonly uDirect = uniform(DIRECT_INSIDE.shadowed as number);
  private readonly uNight = uniform(0);
  readonly opaque: MeshStandardNodeMaterial;
  readonly glow: MeshBasicNodeMaterial;
  readonly signs: MeshBasicMaterial | null;
  readonly hallFloor: MeshLambertNodeMaterial;
  readonly yardFloor: MeshLambertNodeMaterial;
  readonly shadow: MeshBasicNodeMaterial;

  /** `flat`: the decks lie on the flat worksite's smooth ground (no forward pull, see `floorMaterial`). */
  constructor(
    readonly atlas: CanvasTexture | null,
    private readonly flat = false,
  ) {
    const lit: N = attribute("aLit", "vec4");
    this.opaque = new MeshStandardNodeMaterial();
    // The baked channel still lights the interior. Broad highlights give its painted panels and dark
    // structural trim different responses as the player moves past the windows and roof bevels.
    const paint: N = attribute("color", "vec3");
    const bright = smoothstep(0.04, 0.58, max(paint.x, max(paint.y, paint.z)));
    this.opaque.roughnessNode = mix(0.48, 0.79, bright);
    this.opaque.metalnessNode = mix(0.24, 0.05, bright);
    this.opaque.name = "mc:hall-opaque";
    this.opaque.colorNode = (attribute("color", "vec3") as N).mul(mix(float(1), this.uDirect, lit.w));
    this.opaque.emissiveNode = lit.xyz;

    const glow: N = attribute("aGlow", "vec4");
    this.glow = new MeshBasicNodeMaterial();
    this.glow.name = "mc:hall-glow";
    this.glow.transparent = true;
    this.glow.depthWrite = false;
    this.glow.blending = AdditiveBlending;
    this.glow.side = DoubleSide;
    // Hologram vertices turn about the plinth axis and shimmer; everything else stays put.
    const spin: N = step(float(1.5), glow.w);
    const bay = sideFrame(COUNTER_SIDE.vehicle_bay).at(0, 0, HOLO_D);
    const a: N = time.mul(0.45);
    const lx: N = positionLocal.x.sub(bay[0]);
    const lz: N = positionLocal.z.sub(bay[2]);
    const turned: N = vec3(
      lx
        .mul(cos(a))
        .add(lz.mul(sin(a)))
        .add(bay[0]),
      positionLocal.y.add(sin(time.mul(1.3)).mul(0.03)),
      lz
        .mul(cos(a))
        .sub(lx.mul(sin(a)))
        .add(bay[2]),
    );
    this.glow.positionNode = mix(positionLocal, turned, spin);
    // A single broad sweep travels up the showroom rover, readable through the doorway.
    const scanPhase = positionGeometry.y.sub(HOLO_Y).mul(0.63).sub(time.mul(0.29));
    const scan: N = band(scanPhase, 0.09).mul(0.28).add(0.85);
    const isNight: N = step(float(0.5), glow.w).mul(float(1).sub(spin));
    this.glow.colorNode = vec4(glow.xyz.mul(mix(float(1), this.uNight, isNight)).mul(mix(float(1), scan, spin)), 1);

    this.signs = atlas ? new MeshBasicMaterial({ map: atlas }) : null;
    if (this.signs) this.signs.name = "mc:hall-signs";
    this.hallFloor = this.floorMaterial("mc:hall-floor", hallFloorNodes());
    this.yardFloor = this.floorMaterial("mc:yard-floor", yardFloorNodes());
    this.shadow = new MeshBasicNodeMaterial();
    this.shadow.name = "mc:hall-shadow";
  }

  private floorMaterial(name: string, nodes: FloorNodes): MeshLambertNodeMaterial {
    const m = new MeshLambertNodeMaterial();
    m.name = name;
    m.colorNode = nodes.albedo.mul(mix(float(1), this.uDirect, nodes.inside));
    m.emissiveNode = nodes.albedo.mul(nodes.light);
    // The deck lies a thumb above the ground: on the CDLOD terrain (whose far levels are off by centimetres) pull it
    // forward so no ground speck wins at a distance. Not on the flat worksite, whose ground is true to a few millimetres: a
    // slope-scaled pull is one pixel row of the grazing deck, which then showed through the foot of the walls as a lit line.
    if (!this.flat) {
      m.polygonOffset = true;
      m.polygonOffsetFactor = -1;
      m.polygonOffsetUnits = -2;
    }
    return m;
  }

  setDirect(value: number): void {
    this.uDirect.value = value;
  }

  /** 0 = full day, 1 = night: scales the light spilling out of the doorways. */
  setNight(value: number): void {
    this.uNight.value = SPILL_DAY + (1 - SPILL_DAY) * Math.min(1, Math.max(0, value));
  }

  dispose(): void {
    for (const m of [this.opaque, this.glow, this.hallFloor, this.yardFloor, this.shadow]) m.dispose();
    this.signs?.dispose();
    this.atlas?.dispose();
  }
}

/** Box-filtered coverage of a line of half width `half` at distance `d`, pixel footprint `w`. */
const line = (d: N, half: number, w: N): N =>
  clamp(float(half).add(w.mul(0.5)).sub(abs(d)).div(w), 0, 1).mul(min(float(half * 2).div(w), float(1)));
/** 1 where `d` < 0, antialiased over the footprint. */
const inside = (d: N, w: N): N => clamp(float(0.5).sub(d.div(w)), 0, 1);

/** Pixel-average of a repeating painted band. Integrating the pulse also handles a pixel spanning several stripes. */
function band(phase: N, duty: number): N {
  const width = max(fwidth(phase), 0.0001);
  const integral = (x: N): N =>
    floor(x)
      .mul(duty)
      .add(min(fract(x), float(duty)));
  return integral(phase.add(width.mul(0.5)))
    .sub(integral(phase.sub(width.mul(0.5))))
    .div(width);
}

/** Deck plates: seams every `cell` m and a small per-plate tone change. */
function plates(p: N, cell: number, w: N): { seam: N; tone: N } {
  const g = p.div(cell);
  const f: N = abs(fract(g).sub(0.5));
  const edge = float(0.5).sub(max(f.x, f.y)).mul(cell);
  const id: N = floor(g);
  const h = fract(sin(id.x.mul(12.9898).add(id.y.mul(78.233))).mul(43758.5453));
  return { seam: line(edge, 0.014, w), tone: h.mul(0.16).add(0.92) };
}

/** Distance of the shop standing points from the centre. */
const ZONE_D = Math.hypot(BASE_HALL.counters[0]!.eastM, BASE_HALL.counters[0]!.northM);
const AMBER = rgb(0xe9a11c);
const BLACK = rgb(0x1a1f22);
const DECK = rgb(0x767b7a);
const WALK = rgb(0xa9a79c);
const TEAL = rgb(0x1c6f72);
const WHITE = rgb(0xdcd9cd);

/** Hall deck (hall frame: x east, z south): plates, four walkways, ring round the Assay Counter, four shop zones. */
function hallFloorNodes(): FloorNodes {
  const p: N = positionGeometry.xz;
  const ap: N = abs(p);
  const w: N = max(max(fwidth(p.x), fwidth(p.y)), float(0.0005));
  const hi: N = max(ap.x, ap.y);
  const lo: N = min(ap.x, ap.y);
  const r: N = p.length();
  const along: N = ap.x.add(ap.y).mul(Math.SQRT1_2);
  const across: N = ap.x.sub(ap.y).mul(Math.SQRT1_2);
  const tint = (k: (typeof COUNTER_KINDS)[number]): N => v3(rgb(COUNTER_ACCENT[k]));
  // East / south picks the quadrant's shop.
  const east: N = step(float(0), p.x);
  const south: N = step(float(0), p.y);
  const accent: N = mix(
    mix(tint("promotions_board"), tint("sweeper_rack"), east),
    mix(tint("vehicle_bay"), tint("upgrade_bench"), east),
    south,
  );
  const pl = plates(p, 1.5, w);
  let col: N = v3(DECK).mul(pl.tone);
  // Walkways from the doorways to the centre ring.
  const walk: N = inside(lo.sub(1.25), w).mul(step(float(2.4), r));
  col = mix(col, v3(WALK).mul(pl.tone), walk);
  col = mix(col, v3(BLACK), pl.seam.mul(0.75));
  col = mix(col, v3(AMBER), line(lo.sub(1.25), 0.05, w).mul(step(float(2.55), r)));
  // Chevrons along the walkways, pointing at the centre.
  const arrow: N = hi.sub(lo.mul(0.9)).div(2.2);
  const arrowOn: N = band(arrow, 0.12)
    .mul(inside(lo.sub(0.5), w))
    .mul(step(float(3.4), hi))
    .mul(step(hi, float(10.9)));
  col = mix(col, v3(TEAL), arrowOn);
  // Ring round the Assay Counter.
  col = mix(col, v3(TEAL), inside(r.sub(2.5), w).mul(0.55));
  col = mix(col, v3(AMBER), line(r.sub(2.5), 0.06, w));
  // Guide dashes and the painted zone of each shop.
  const dash: N = band(along.div(0.9), 0.6)
    .mul(step(float(2.8), along))
    .mul(step(along, float(7.7)));
  col = mix(col, accent, line(across, 0.09, w).mul(dash));
  const zone: N = max(abs(along.sub(ZONE_D)).sub(1.15), abs(across).sub(2.1));
  col = mix(col, accent.mul(0.62), inside(zone, w).mul(0.8));
  col = mix(col, accent, line(zone.add(0.12), 0.07, w));
  // Hazard sill across the doorways.
  const sill: N = step(float(11.5), hi).mul(step(lo, float(BASE_HALL.doorWidthM / 2)));
  const haz: N = band(lo.add(hi).mul(1.5), 0.5);
  col = mix(col, mix(v3(BLACK), v3(AMBER), haz), sill.mul(0.9));
  // Light: lantern pool, shop glow, darker along the solid walls.
  const oct: N = max(hi, along);
  const open: N = step(lo, float(BASE_HALL.doorWidthM / 2)).mul(step(along, hi));
  const wall: N = float(1).sub(smoothstep(float(HALL_INNER_M - 1.1), float(HALL_INNER_M), oct));
  const ao: N = mix(wall.mul(0.42).add(0.58), float(1), open);
  const zd: N = max(zone, float(0));
  const zoneGlow: N = float(1).div(zd.mul(zd).mul(0.9).add(1));
  const light: N = vec3(1, 0.93, 0.82)
    .mul(float(0.3).add(float(0.34).div(r.mul(r).mul(0.022).add(1))))
    .add(accent.mul(0.5).add(0.5).mul(zoneGlow).mul(0.2))
    .mul(ao);
  return { albedo: col, light, inside: float(1) };
}

/** Yard deck (yard frame: x forward out of the garage, z right): bays, workshop floor, drive lane, kiosk zone. */
function yardFloorNodes(): FloorNodes {
  const Y = VEHICLE_YARD;
  const p: N = positionGeometry.xz;
  const w: N = max(max(fwidth(p.x), fwidth(p.y)), float(0.0005));
  const garage: N = max(abs(p.y).sub(Y.garageHalfWidthM), max(p.x, p.x.negate().sub(Y.garageDepthM)));
  const under: N = inside(garage, w);
  const pl = plates(p, 2.4, w);
  let col: N = mix(v3(WALK).mul(0.8), v3(DECK), under).mul(pl.tone);
  col = mix(col, v3(BLACK), pl.seam.mul(0.7));
  // Parking bays: outlines and wheel lanes (the painted numbers are sign quads).
  const bay0 = Y.bays[0]!;
  const pitch = Y.bays[1]!.r - bay0.r;
  const k: N = clamp(floor(p.y.sub(bay0.r).div(pitch).add(0.5)), 0, Y.bays.length - 1);
  const br: N = p.y.sub(k.mul(pitch).add(bay0.r));
  const bf: N = p.x.sub(bay0.f);
  const bay: N = max(abs(bf).sub(Y.bayLengthM / 2), abs(br).sub(Y.bayWidthM / 2));
  col = mix(col, v3(rgb(0x5d6668)).mul(pl.tone), inside(bay, w).mul(0.6));
  col = mix(col, v3(AMBER), line(bay.add(0.1), 0.07, w));
  const lanes: N = line(abs(br).sub(1.15), 0.05, w).mul(inside(bay.add(0.6), w));
  col = mix(col, v3(WHITE), lanes.mul(0.6));
  // Hazard sill along the open front.
  const sill: N = inside(abs(p.x.sub(0.25)).sub(0.25), w).mul(inside(abs(p.y).sub(Y.garageHalfWidthM), w));
  col = mix(col, mix(v3(BLACK), v3(AMBER), band(p.x.add(p.y).mul(0.9), 0.5)), sill.mul(0.9));
  // Kiosk zone.
  const kz: N = max(abs(p.x.sub(Y.kiosk.f)).sub(1.2), abs(p.y.sub(Y.kiosk.r)).sub(1.6));
  const ice: N = v3(rgb(COUNTER_ACCENT.vehicle_bay));
  col = mix(col, ice.mul(0.62), inside(kz, w).mul(0.8));
  col = mix(col, ice, line(kz.add(0.1), 0.07, w));
  // Bay lights inside, lamp pool at the kiosk.
  const bl: N = float(1).div(br.mul(br).mul(0.14).add(bf.mul(bf).mul(0.03)).add(1));
  const kd: N = p.sub(vec2(Y.kiosk.f, Y.kiosk.r));
  const pool: N = float(1).div(kd.dot(kd).mul(0.22).add(1));
  const front: N = float(1).sub(smoothstep(float(0), float(5), garage));
  const light: N = vec3(1, 0.88, 0.7)
    .mul(mix(float(0.03), bl.mul(0.5).add(0.14), front))
    .add(vec3(1, 0.8, 0.55).mul(pool).mul(0.22));
  return { albedo: col, light, inside: under };
}
