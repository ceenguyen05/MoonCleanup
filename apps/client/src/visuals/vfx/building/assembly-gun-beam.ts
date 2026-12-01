// Assembly Gun blueprint cone (M2-W8): an open additive cone from the gun's `socket_muzzle` empty to the placement target,
// with bands travelling toward the target, plus a small muzzle emitter glow. Valid = cyan, invalid = amber with a flickering
// (gappy) band pattern so the state is not colour alone. The cone lives in the muzzle's local frame (the gun is in the
// hold-world frame, +Z forward) and is re-aimed every frame from a world-space target; it never blocks input and costs two
// draw calls while visible, none when idle.

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

import {
  abs,
  atan,
  cos,
  dot,
  float,
  fract,
  mix,
  normalize,
  normalView,
  positionLocal,
  positionView,
  pow,
  sin,
  smoothstep,
  step,
  uniform,
  vec3,
} from "three/tsl";
import {
  AdditiveBlending,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  Quaternion,
  Vector3,
  type Object3D,
} from "three/webgpu";
import type { BuildingUniforms } from "./building-finishes";
import { GHOST_INVALID_HEX, GHOST_VALID_HEX } from "./blueprint-ghost";

export const ASSEMBLY_GUN_MUZZLE_SOCKET = "socket_muzzle";
export const ASSEMBLY_GUN_OFFHAND_SOCKET = "socket_offhand";

const srgb = (hex: number): Color => new Color().setHex(hex, "srgb");
const FORWARD = new Vector3(0, 0, 1);

export interface BeamTarget {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export class AssemblyGunBeam {
  private readonly root = new Group();
  private readonly cone: Mesh;
  private readonly emitter: Mesh;
  private readonly coneMaterial: MeshBasicNodeMaterial;
  private readonly emitterMaterial: MeshBasicNodeMaterial;
  private readonly intensity = uniform(0) as unknown as { value: number };
  private readonly valid = uniform(1) as unknown as { value: number };
  private muzzle: Object3D | null = null;
  private target: BeamTarget | null = null;
  private targetValid = true;
  private radius = 0.6;
  private level = 0;
  private reduced = false;
  private readonly local = new Vector3();
  private readonly quat = new Quaternion();

  constructor(private readonly uniforms: BuildingUniforms) {
    const geometry = new CylinderGeometry(1, 0, 1, 32, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    this.coneMaterial = this.makeConeMaterial();
    this.cone = new Mesh(geometry, this.coneMaterial);
    this.cone.name = "assembly-gun-cone";
    this.cone.frustumCulled = false;
    this.cone.renderOrder = 11;
    this.emitterMaterial = this.makeEmitterMaterial();
    this.emitter = new Mesh(new IcosahedronGeometry(0.022, 1), this.emitterMaterial);
    this.emitter.name = "assembly-gun-emitter";
    this.emitter.frustumCulled = false;
    this.emitter.renderOrder = 11;
    this.root.name = "assembly-gun-beam";
    this.root.add(this.cone, this.emitter);
    this.root.visible = false;
  }

  private makeConeMaterial(): MeshBasicNodeMaterial {
    const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending });
    material.name = "building.gun-cone";
    material.side = DoubleSide;
    const t: TslNode = this.uniforms.time;
    const v: TslNode = this.valid as unknown as TslNode;
    const cyan = srgb(GHOST_VALID_HEX);
    const amber = srgb(GHOST_INVALID_HEX);
    material.colorNode = mix(vec3(amber.r, amber.g, amber.b), vec3(cyan.r, cyan.g, cyan.b), v);

    const p: TslNode = positionLocal;
    const along = p.z; // 0 at the muzzle apex .. 1 at the target rim
    const angle = atan(p.y, p.x);
    const viewDir = normalize((positionView as TslNode).negate());
    const facing = abs(dot(normalize(normalView as TslNode), viewDir));
    const edge = pow(float(1).sub(facing), float(1.6));
    const travel = sin(along.mul(26).sub(t.mul(7)))
      .mul(0.5)
      .add(0.5);
    const bands = smoothstep(0.6, 0.98, travel);
    const spokes = step(0.9, fract(angle.mul(16 / (2 * Math.PI)).add(t.mul(0.15))));
    // Invalid: bands break into flickering segments (non-colour cue).
    const gaps = mix(
      step(
        0.45,
        fract(
          angle
            .mul(5 / Math.PI)
            .add(along.mul(9))
            .sub(t.mul(11)),
        ),
      ),
      float(1),
      v,
    );
    const apexFade = smoothstep(0, 0.1, along);
    const rimFade = float(1).sub(smoothstep(0.88, 1, along).mul(0.45));
    const flick = float(0.92).add(sin(t.mul(41)).mul(0.08));
    const body = float(0.05).add(edge.mul(0.32)).add(bands.mul(0.38)).add(spokes.mul(0.1));
    material.opacityNode = body
      .mul(gaps)
      .mul(apexFade)
      .mul(rimFade)
      .mul(flick)
      .mul(this.intensity as unknown as TslNode);
    return material;
  }

  private makeEmitterMaterial(): MeshBasicNodeMaterial {
    const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending });
    material.name = "building.gun-emitter";
    const v: TslNode = this.valid as unknown as TslNode;
    const cyan = srgb(0xb4ecf6);
    const amber = srgb(0xffd58a);
    const t: TslNode = this.uniforms.time;
    material.colorNode = mix(vec3(amber.r, amber.g, amber.b), vec3(cyan.r, cyan.g, cyan.b), v).mul(
      float(1.6).add(cos(t.mul(14)).mul(0.3)),
    );
    material.opacityNode = this.intensity as unknown as TslNode;
    return material;
  }

  /**
   * Hooks the beam to the gun: `gunRoot` is the Group from `tryLoadAssemblyGun` (or its clone). Looks up
   * `socket_muzzle`; returns false (and attaches nothing) when it is missing. Re-attaching moves the beam.
   */
  attach(gunRoot: Object3D): boolean {
    const muzzle = gunRoot.getObjectByName(ASSEMBLY_GUN_MUZZLE_SOCKET);
    if (muzzle === undefined) return false;
    this.detach();
    muzzle.add(this.root);
    this.muzzle = muzzle;
    return true;
  }

  detach(): void {
    this.root.removeFromParent();
    this.muzzle = null;
  }

  /** Off-hand socket of a gun root (second hand IK target / blueprint hologram anchor), or null. */
  static offhandSocket(gunRoot: Object3D): Object3D | null {
    return gunRoot.getObjectByName(ASSEMBLY_GUN_OFFHAND_SOCKET) ?? null;
  }

  /**
   * `target` null fades the beam out. `radiusM` is the cone radius at the target (about half the piece footprint).
   */
  setTarget(target: BeamTarget | null, valid: boolean, radiusM = 0.6): void {
    this.target = target;
    this.targetValid = valid;
    this.radius = Math.max(0.05, Math.min(3, radiusM));
  }

  setReducedMotion(reduced: boolean): void {
    this.reduced = reduced;
  }

  update(dtS: number): void {
    const want = this.target !== null && this.muzzle !== null ? 1 : 0;
    const rate = want > this.level ? 16 : 9;
    this.level += (want - this.level) * (1 - Math.exp(-dtS * rate));
    if (Math.abs(want - this.level) < 0.004) this.level = want;
    this.intensity.value = this.reduced ? want * 0.8 : this.level;
    const k = 1 - Math.exp(-dtS * 24);
    this.valid.value += ((this.targetValid ? 1 : 0) - this.valid.value) * k;

    const visible = this.level > 0.002 && this.muzzle !== null;
    this.root.visible = visible;
    if (!visible || this.muzzle === null || this.target === null) return;

    this.muzzle.updateWorldMatrix(true, false);
    this.local.set(this.target.x, this.target.y, this.target.z);
    this.muzzle.worldToLocal(this.local);
    const length = Math.max(0.15, this.local.length());
    this.quat.setFromUnitVectors(FORWARD, this.local.normalize());
    this.cone.quaternion.copy(this.quat);
    const r = this.radius * (0.9 + 0.1 * this.level);
    this.cone.scale.set(r, r, length);
    const pulse = this.reduced ? 1 : 1 + 0.2 * Math.sin(this.uniforms.time.value * 14);
    this.emitter.scale.setScalar(pulse * (0.6 + 0.4 * this.level));
  }

  dispose(): void {
    this.detach();
    this.cone.geometry.dispose();
    this.emitter.geometry.dispose();
    this.coneMaterial.dispose();
    this.emitterMaterial.dispose();
  }
}
