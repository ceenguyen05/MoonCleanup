// The custodian material (M1-W3-T07): one TSL `MeshStandardNodeMaterial` shared by every custodian and its tool
// (one pipeline; per-object uniforms carry the player colour, lamp and limb angles). WebGPU and WebGL2 alike: no
// compute, no textures, no dynamic indexing in the fragment stage (slot lookups run per vertex, then vary).
//
// Inputs per vertex (glTF COLOR_0, see palette.ts): R = slot / 15, G = baked AO, B = rigid part / 15.
// Vertex stage: rigid limb rotation about the asset's pivot nodes (thigh, shin, upper arm, forearm), position and
// normal, so shadows (the shadow pass reuses `positionNode`) follow the pose. Fragment: slot base colour or player
// colour, roughness / metalness per slot, AO on indirect light only (`aoNode`), emissive player slots and lamp lens.
// This is the "final shader" of art-direction 13.4: the production suit swaps the per-slot constants for its
// base / ORM / player-mask textures and keeps the rest.

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

import {
  attribute,
  cos,
  float,
  Fn,
  mix,
  normalLocal,
  normalView,
  positionViewDirection,
  positionLocal,
  select,
  sin,
  smoothstep,
  texture,
  uniform,
  uniformArray,
  uv,
  varying,
  vec3,
  vec4,
} from "three/tsl";
import { Color, MeshStandardNodeMaterial, Vector2, Vector3, Vector4, type Object3D, type Texture } from "three/webgpu";
import { SUNRISE_GLINT_GAIN, sunriseGlintUniform } from "../../lighting/sunrise-glint";
import { GLYPH_INK, ID_SCALE, PLAYER_COLORS, SLOT, SLOTS, srgbHexToLinear } from "./palette";

/** Per-object state the material reads (`object.userData.custodian`); written by `BlockoutCustodian`. */
export interface CustodianShading {
  /** Linear RGB player colour. */
  readonly color: Color;
  /** Hip L, hip R, knee L, knee R (rad; motion.ts conventions). */
  readonly legs: Vector4;
  /** Shoulder L, shoulder R, elbow L, elbow R (rad). */
  readonly arms: Vector4;
  /**
   * Wrist L, wrist R (forward flexion about the asset X axis at the wrist, rad), grip L, grip R (0 open .. 1 closed
   * fist: the glove fingers curl toward the palm about the knuckle line).
   */
  readonly hands: Vector4;
  /** Shoulder adduction L, R (rad, positive swings the arm toward the body's midline about the forward axis). */
  readonly adduct: Vector2;
  /** Crown Lamp lens emission 0..1. */
  lamp: number;
  /** Numeral glyph cell 0..15 (player slot P01..P16 shows numeral 1..16; production suit only). */
  glyph: number;
}

export function createShading(playerIndex = 0): CustodianShading {
  const [r, g, b] = srgbHexToLinear(PLAYER_COLORS[playerIndex % PLAYER_COLORS.length]!);
  return {
    color: new Color(r, g, b),
    legs: new Vector4(),
    arms: new Vector4(),
    hands: new Vector4(),
    adduct: new Vector2(),
    lamp: 1,
    glyph: playerIndex & 15,
  };
}

/**
 * Hand joints derived from the hand socket (glove centre; the GLB has no wrist / knuckle nodes): the wrist pivot sits
 * this far from the socket (asset axes, metres; production suit WRIST - GLOVE), the knuckle line this far below it.
 */
export const WRIST_FROM_HAND: readonly [number, number, number] = [0, 0.075, -0.005];
export const KNUCKLE_FROM_HAND_Y = -0.045;
/** Finger length used by the grip curl (m) and the curl angle of a closed fist at the fingertip (rad). */
const FINGER_M = 0.05;
const FIST_RAD = 1.9;

/** Joint pivots in asset space (metres, Y up, facing +Z): read from the GLB `pivot_*` nodes (hand joints derived). */
export interface CustodianPivots {
  readonly hipL: Vector3;
  readonly hipR: Vector3;
  readonly kneeL: Vector3;
  readonly kneeR: Vector3;
  readonly shoulderL: Vector3;
  readonly shoulderR: Vector3;
  readonly elbowL: Vector3;
  readonly elbowR: Vector3;
  readonly wristL: Vector3;
  readonly wristR: Vector3;
  /** Knuckle line (x, y used; the curl axis runs along +Z). */
  readonly knuckleL: Vector3;
  readonly knuckleR: Vector3;
}

export interface CustodianMaterial {
  readonly material: MeshStandardNodeMaterial;
  /** Pivot uniforms (shared: one asset). Copy new values into them; no rebuild needed. */
  readonly pivots: CustodianPivots;
  dispose(): void;
}

const NO_SHADING = createShading(0);

function shadingOf(object: Object3D | null): CustodianShading {
  let o: Object3D | null = object;
  // The shading lives on the custodian root; LOD levels and the tool look it up through their parents.
  while (o !== null) {
    const s = (o.userData as { custodian?: CustodianShading }).custodian;
    if (s !== undefined) return s;
    o = o.parent;
  }
  return NO_SHADING;
}

/** Rotation about the asset's forward (Z) axis (x toward y). */
const rotZ = (p: TslNode, a: TslNode): TslNode => {
  const c = cos(a);
  const s = sin(a);
  return vec3(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c)), p.z);
};

/** Rotation about the asset's lateral (X) axis. */
const rotX = (p: TslNode, a: TslNode): TslNode => {
  const c = cos(a);
  const s = sin(a);
  return vec3(p.x, p.y.mul(c).sub(p.z.mul(s)), p.y.mul(s).add(p.z.mul(c)));
};

export interface CustodianMaterialOptions {
  /**
   * Numeral glyph atlas (production suit): 4 x 4 cells of numerals 1..16, signed-distance mask in R (0.5 = edge),
   * sampled with TEXCOORD_0 on the `glyph` slot. Null (blockout): no numeral, no UV read.
   */
  readonly glyphs?: Texture | null;
}

export function createCustodianMaterial(options: CustodianMaterialOptions = {}): CustodianMaterial {
  const glyphs = options.glyphs ?? null;
  // Per-slot constants: A = linear base RGB + roughness, B = metalness, player, emissive, lamp.
  const lin: [number, number, number] = [0, 0, 0];
  const slotA = SLOTS.map((s) => {
    srgbHexToLinear(s.base, lin);
    return new Vector4(lin[0], lin[1], lin[2], s.roughness);
  });
  const slotB = SLOTS.map((s) => new Vector4(s.metalness, s.player, s.emissive, s.lamp));
  const tableA = uniformArray(slotA, "vec4");
  const tableB = uniformArray(slotB, "vec4");

  const pivots: CustodianPivots = {
    hipL: new Vector3(0.105, 0.93, 0),
    hipR: new Vector3(-0.105, 0.93, 0),
    kneeL: new Vector3(0.118, 0.505, 0.015),
    kneeR: new Vector3(-0.118, 0.505, 0.015),
    shoulderL: new Vector3(0.222, 1.36, 0),
    shoulderR: new Vector3(-0.222, 1.36, 0),
    elbowL: new Vector3(0.252, 1.1, 0),
    elbowR: new Vector3(-0.252, 1.1, 0),
    wristL: new Vector3(0.265, 0.875, 0.03),
    wristR: new Vector3(-0.265, 0.875, 0.03),
    knuckleL: new Vector3(0.268, 0.755, 0.035),
    knuckleR: new Vector3(-0.268, 0.755, 0.035),
  };
  const u = {
    hipL: uniform(pivots.hipL),
    hipR: uniform(pivots.hipR),
    kneeL: uniform(pivots.kneeL),
    kneeR: uniform(pivots.kneeR),
    shoulderL: uniform(pivots.shoulderL),
    shoulderR: uniform(pivots.shoulderR),
    elbowL: uniform(pivots.elbowL),
    elbowR: uniform(pivots.elbowR),
    wristL: uniform(pivots.wristL),
    wristR: uniform(pivots.wristR),
    knuckleL: uniform(pivots.knuckleL),
    knuckleR: uniform(pivots.knuckleR),
  };
  const legs = uniform(new Vector4()).onObjectUpdate(({ object }: { object: Object3D | null }, self: any) =>
    self.value.copy(shadingOf(object).legs),
  );
  const arms = uniform(new Vector4()).onObjectUpdate(({ object }: { object: Object3D | null }, self: any) =>
    self.value.copy(shadingOf(object).arms),
  );
  const hands = uniform(new Vector4()).onObjectUpdate(({ object }: { object: Object3D | null }, self: any) =>
    self.value.copy(shadingOf(object).hands),
  );
  const adduct = uniform(new Vector2()).onObjectUpdate(({ object }: { object: Object3D | null }, self: any) =>
    self.value.copy(shadingOf(object).adduct),
  );
  const playerColor = uniform(new Color()).onObjectUpdate(({ object }: { object: Object3D | null }, self: any) =>
    self.value.copy(shadingOf(object).color),
  );
  const lamp = uniform(1).onObjectUpdate(({ object }: { object: Object3D | null }) => shadingOf(object).lamp);

  const data = attribute("color", "vec4");
  const slot = data.x.mul(ID_SCALE).round().toInt();
  const part = data.z.mul(ID_SCALE).round();

  const material = new MeshStandardNodeMaterial();
  material.name = "mc:custodian-blockout";

  material.positionNode = Fn(() => {
    const left = part.mod(2).greaterThan(0.5);
    const leg = part.lessThan(4.5);
    const child = part.greaterThan(2.5).and(part.lessThan(4.5)).or(part.greaterThan(6.5));
    const moving = part.greaterThan(0.5);
    // Forward swing is a negative rotation about +X (the limb hangs along -Y; +Z is forward). Knees bend backward.
    const rootAngle = select(
      moving,
      select(leg, select(left, legs.x, legs.y), select(left, arms.x, arms.y)).negate(),
      float(0),
    );
    const childAngle = select(
      child,
      select(leg, select(left, legs.z, legs.w), select(left, arms.z, arms.w).negate()),
      float(0),
    );
    const rootPivot = select(leg, select(left, u.hipL, u.hipR), select(left, u.shoulderL, u.shoulderR));
    const childPivot = select(leg, select(left, u.kneeL, u.kneeR), select(left, u.elbowL, u.elbowR));
    // Hand (forearm part below the wrist): grip curl about the knuckle line, then wrist flexion. Arms: shoulder
    // adduction about the forward axis after the sagittal swing.
    const arm = part.greaterThan(4.5);
    const fore = part.greaterThan(6.5);
    const wristP = select(left, u.wristL, u.wristR);
    const knuckleP = select(left, u.knuckleL, u.knuckleR);
    const y = positionLocal.y;
    const handMask = select(fore, float(1).sub(smoothstep(wristP.y.sub(0.03), wristP.y.add(0.01), y)), float(0));
    const grip = select(fore, select(left, hands.z, hands.w), float(0));
    const depth = knuckleP.y.sub(y).max(0).div(FINGER_M).min(1);
    // Fingers curl toward the palm (medial): +Z rotation for the right hand (x < 0), -Z for the left.
    const curl = grip
      .mul(depth)
      .mul(FIST_RAD)
      .mul(select(left, float(-1), float(1)));
    const wrist = select(left, hands.x, hands.y).mul(handMask).negate();
    const add = select(arm, select(left, adduct.x.negate(), adduct.y), float(0));
    const p0 = rotZ(positionLocal.sub(knuckleP), curl).add(knuckleP);
    const p1 = rotX(p0.sub(wristP), wrist).add(wristP);
    const q = rotX(p1.sub(childPivot), childAngle).add(childPivot);
    const p2 = rotX(q.sub(rootPivot), rootAngle).add(rootPivot);
    const p = rotZ(p2.sub(rootPivot), add).add(rootPivot);
    normalLocal.assign(rotZ(rotX(rotX(rotX(rotZ(normalLocal, curl), wrist), childAngle), rootAngle), add));
    return p;
  })();

  const a: TslNode = varying(tableA.element(slot), "v_mcSlotA");
  const b: TslNode = varying(tableB.element(slot), "v_mcSlotB");
  let base: TslNode = mix(a.xyz, playerColor, b.y);
  if (glyphs !== null) {
    const ink = srgbHexToLinear(GLYPH_INK);
    const cell = uniform(new Vector2()).onObjectUpdate(({ object }: { object: Object3D | null }, self: any) => {
      const g = shadingOf(object).glyph & 15;
      self.value.set(g & 3, g >> 2);
    });
    const isGlyph: TslNode = varying(select(slot.equal(SLOT["glyph"]!), float(1), float(0)), "v_mcGlyph");
    const atlasUv = cell.add(uv().clamp(0.02, 0.98)).mul(0.25);
    const sdf = texture(glyphs, atlasUv).r;
    // Edge at 0.5; the fwidth-free band holds from 1 m to the 50 m readability distance (atlas mips soften it).
    const m = smoothstep(0.4, 0.6, sdf).mul(isGlyph);
    base = mix(base, vec3(ink[0], ink[1], ink[2]), m);
  }
  // Sunrise glint (VT-M3-09): metal slots (steel, brass, visor) sharpen and brighten their highlight at a low sun.
  const metalGlint: TslNode = sunriseGlintUniform.mul(b.x);
  material.colorNode = vec4(base.mul(float(1).add(metalGlint.mul(SUNRISE_GLINT_GAIN.metalColourLift))), 1);
  material.roughnessNode = a.w.mul(float(1).sub(metalGlint.mul(SUNRISE_GLINT_GAIN.metalRoughnessDrop)));
  material.metalnessNode = b.x;
  material.aoNode = data.y;
  const glass = varying(select(slot.equal(SLOT["visor"]!), float(1), float(0)), "v_mcVisor");
  const rim = float(1).sub(normalView.dot(positionViewDirection).clamp(0, 1));
  const reflected = smoothstep(0.22, 0.55, normalView.y).mul(0.2).add(rim.mul(rim).mul(0.35));
  material.emissiveNode = base
    .mul(b.z)
    .mul(mix(float(1), lamp, b.w))
    .add(vec3(0.12, 0.6, 0.85).mul(reflected).mul(glass));

  return {
    material,
    pivots,
    dispose: () => {
      material.dispose();
      glyphs?.dispose();
    },
  };
}
