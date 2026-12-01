// Blueprint placement ghost + snap-anchor markers (M2-W8). The ghost is the selected piece rendered in one translucent
// hologram material: cyan when the placement is valid, amber when it is not. Colour is never the only cue: an invalid ghost
// also shows a diagonal hatch and a faster pulse; a valid one a slow upward scan line. Snap markers are small diamonds
// (the active snap target is larger and pulses) drawn through geometry so a hidden anchor can still be aimed at.

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

import {
  abs,
  dot,
  float,
  mix,
  normalize,
  pow,
  positionView,
  positionWorld,
  normalView,
  sin,
  smoothstep,
  step,
  uniform,
  vec3,
  fract,
} from "three/tsl";
import {
  Color,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  OctahedronGeometry,
  Quaternion,
  Vector3,
  type Object3D,
} from "three/webgpu";
import type { BuildingKit, BuildingKitId } from "./building-kits";
import type { BuildingUniforms } from "./building-finishes";
import { resolveParts, resolveShape, worldAnchors, type PartRole, type WorldAnchor } from "./building-parts";

const srgb = (hex: number): Color => new Color().setHex(hex, "srgb");

export interface SnapMarker {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** The anchor the placement will snap to (larger, pulsing). */
  readonly active?: boolean;
}

/** art-direction §7.3: valid placement = cyan blueprint (the map's Opened cyan), invalid = amber (DOT amber). */
export const GHOST_VALID_HEX = 0x5ed3e8;
export const GHOST_INVALID_HEX = 0xffb02e;

/** Hologram material; `valid` 1 = cyan, 0 = amber (the ghost eases it, so a flip never pops). */
export function createGhostMaterial(uniforms: BuildingUniforms, valid: { value: number }): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  material.name = "building.ghost";
  material.side = DoubleSide;
  const t: TslNode = uniforms.time;
  const v: TslNode = valid as unknown as TslNode;
  const cyan = srgb(GHOST_VALID_HEX);
  const amber = srgb(GHOST_INVALID_HEX);
  material.colorNode = mix(vec3(amber.r, amber.g, amber.b), vec3(cyan.r, cyan.g, cyan.b), v).mul(1.15);

  const viewDir = normalize((positionView as TslNode).negate());
  const facing = abs(dot(normalize(normalView as TslNode), viewDir));
  const rim = pow(float(1).sub(facing), float(2.4));
  const sweep = smoothstep(
    0.78,
    1,
    sin((positionWorld as TslNode).y.mul(11).sub(t.mul(2.4)))
      .mul(0.5)
      .add(0.5),
  );
  const sum = (positionWorld as TslNode).x.add((positionWorld as TslNode).y).add((positionWorld as TslNode).z);
  const hatch = step(0.5, fract(sum.mul(6.5)));
  const hatchMask = mix(hatch.mul(0.7).add(0.3), float(1), v);
  const pulse = float(0.86).add(sin(t.mul(mix(float(11), float(3), v))).mul(0.14));
  material.opacityNode = float(0.2).add(rim.mul(0.5)).add(sweep.mul(0.16).mul(v)).mul(hatchMask).mul(pulse);
  return material;
}

interface GhostPart {
  readonly role: PartRole;
  readonly mesh: Mesh;
}

/** The blueprint ghost: call `setShape` on selection change, `setPlacement` every frame, `update` each frame. */
export class BlueprintGhost {
  readonly group = new Group();
  private readonly valid = uniform(1) as unknown as { value: number };
  private readonly material: MeshBasicNodeMaterial;
  private parts: GhostPart[] = [];
  private shapeKey = "";
  private kitId: BuildingKitId | null = null;
  private shapeName = "";
  private scaleY = 1;
  private target = 1;
  private yaw = 0;
  private readonly anchors: WorldAnchor[] = [];

  constructor(
    private readonly kits: ReadonlyMap<BuildingKitId, BuildingKit>,
    uniforms: BuildingUniforms,
  ) {
    this.material = createGhostMaterial(uniforms, this.valid);
    this.group.name = "blueprint-ghost";
    this.group.visible = false;
  }

  /** Selects the piece (catalogue id or kit shape); null hides the ghost. Returns false when the kit has no model. */
  setShape(idOrShape: string | null, thicknessM?: number): boolean {
    const key = idOrShape === null ? "" : `${idOrShape}|${thicknessM ?? ""}`;
    if (key === this.shapeKey) return this.parts.length > 0 || idOrShape === null;
    this.shapeKey = key;
    this.clear();
    if (idOrShape === null) {
      this.group.visible = false;
      return true;
    }
    const shape = resolveShape(idOrShape, thicknessM);
    const kit = shape === null ? undefined : this.kits.get(shape.kitId);
    const parts = shape === null || kit === undefined ? null : resolveParts(kit, shape.shape);
    if (shape === null || parts === null) {
      this.group.visible = false;
      return false;
    }
    this.kitId = shape.kitId;
    this.shapeName = shape.shape;
    this.scaleY = shape.scaleY;
    for (const part of parts) {
      if (part.role === "glass") continue;
      const geometry = part.piece.lods[0];
      if (geometry === undefined) continue;
      const mesh = new Mesh(geometry, this.material);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = 10;
      if (part.piece.pivot !== null) mesh.position.copy(part.piece.pivot); // leaf / cloth sit at their pivot (gate closed)
      this.group.add(mesh);
      this.parts.push({ role: part.role, mesh });
    }
    this.group.scale.y = this.scaleY;
    this.group.visible = true;
    return true;
  }

  /** Position (base of the piece) and yaw (radians about +Y). */
  setPlacement(x: number, y: number, z: number, yaw: number): void {
    this.group.position.set(x, y, z);
    this.group.rotation.y = yaw;
    this.yaw = yaw;
  }

  setValid(valid: boolean): void {
    this.target = valid ? 1 : 0;
  }

  /** Eases the valid / invalid colour (about 90 ms) so a flip reads as a change, not a pop. */
  update(dtS: number): void {
    const k = 1 - Math.exp(-dtS * 22);
    this.valid.value += (this.target - this.valid.value) * k;
  }

  /** World positions of the ghost's own snap anchors (current placement). */
  anchorsWorld(): readonly WorldAnchor[] {
    const kit = this.kitId === null ? undefined : this.kits.get(this.kitId);
    const piece = kit?.pieces.get(this.shapeName);
    if (piece === undefined || !this.group.visible) {
      this.anchors.length = 0;
      return this.anchors;
    }
    worldAnchors(
      piece,
      this.group.position.x,
      this.group.position.y,
      this.group.position.z,
      this.yaw,
      this.scaleY,
      this.anchors,
    );
    return this.anchors;
  }

  private clear(): void {
    for (const part of this.parts) this.group.remove(part.mesh);
    this.parts = [];
    this.kitId = null;
    this.shapeName = "";
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
  }
}

/** Instanced snap-anchor diamonds (up to `capacity`). One draw call. */
export class SnapAnchorMarkers {
  readonly mesh: InstancedMesh;
  private readonly material: MeshBasicNodeMaterial;
  private markers: readonly SnapMarker[] = [];
  private readonly matrix = new Matrix4();
  private readonly quat = new Quaternion();
  private readonly pos = new Vector3();
  private readonly scale = new Vector3();
  private readonly colorIdle = srgb(0x35e0d2);
  private readonly colorActive = srgb(0xfff3da);
  private phase = 0;
  private reduced = false;

  constructor(private readonly capacity = 64) {
    const geometry = new OctahedronGeometry(0.075, 0);
    this.material = new MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, opacity: 0.9 });
    this.material.name = "building.snap-marker";
    this.mesh = new InstancedMesh(geometry, this.material, capacity);
    this.mesh.name = "snap-anchor-markers";
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 12;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  setReducedMotion(reduced: boolean): void {
    this.reduced = reduced;
  }

  setMarkers(markers: readonly SnapMarker[]): void {
    this.markers = markers;
    this.write();
  }

  update(dtS: number): void {
    if (this.markers.length === 0) return;
    this.phase += dtS;
    if (this.markers.some((m) => m.active === true)) this.write();
  }

  private write(): void {
    const n = Math.min(this.markers.length, this.capacity);
    for (let i = 0; i < n; i++) {
      const m = this.markers[i] as SnapMarker;
      const active = m.active === true;
      const pulse = active && !this.reduced ? 1 + 0.18 * Math.sin(this.phase * 9) : 1;
      const s = (active ? 1.9 : 1) * pulse;
      this.pos.set(m.x, m.y, m.z);
      this.scale.set(s, s * 1.25, s);
      this.matrix.compose(this.pos, this.quat, this.scale);
      this.mesh.setMatrixAt(i, this.matrix);
      this.mesh.setColorAt(i, active ? this.colorActive : this.colorIdle);
    }
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor !== null) this.mesh.instanceColor.needsUpdate = true;
  }

  get object(): Object3D {
    return this.mesh;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}
