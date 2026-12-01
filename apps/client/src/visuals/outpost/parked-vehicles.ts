// Stored vehicles on display in the Vehicle Yard: every owned kind that is not out stands in a bay (the three largest kinds
// when there are more). Display only: the authored vehicle GLBs' LOD1 meshes merged into one static vertex-coloured mesh per
// kind (one draw each), loaded on first need; no physics, no animation, no shadow casting.

import { BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, MeshLambertNodeMaterial, Vector3 } from "three/webgpu";
import type { Node, Object3D } from "three/webgpu";
import { attribute, vec3 } from "three/tsl";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { VEHICLE_YARD } from "@moon-cleanup/game-data";
import { bakeGeometry } from "../vfx/vehicles/trundle-glb";
import {
  fetchVehicleManifest,
  VEHICLE_KIT_BASE_URL,
  VEHICLE_KIT_SPECS,
  type VehicleKitId,
} from "../vfx/vehicles/vehicle-kits";
import { YARD_LIFT_M } from "./yard-geometry";

/** The slice of a Motor Pool row (host read-out) the display reads. */
export interface StoredVehicleRow {
  readonly kindId: string;
  readonly tier: number;
  readonly copies: number;
  readonly outIndex: number;
}

/** Rear of a parked vehicle stays this far in front of the yard centre line (m, negative = inside the garage). */
const REAR_F = -8.4;

/** Bays in the order they fill: the middle one first, then left and right as seen from the lane. */
const BAY_ORDER: readonly number[] = [1, 2, 0];

/** Kinds on display, largest (highest tier) first, at most one per bay. Cold path (only when the read-out changed). */
export function storedKinds(rows: readonly StoredVehicleRow[] | null, bays = VEHICLE_YARD.bays.length): string[] {
  if (rows === null) return [];
  return rows
    .filter((r) => r.copies > 0 && r.outIndex < 0 && /^vehicle\.[a-z_]+$/.test(r.kindId))
    .sort((a, b) => b.tier - a.tier)
    .slice(0, bays)
    .map((r) => r.kindId);
}

function colorScaled(g: BufferGeometry, k: number): BufferGeometry {
  const c = g.getAttribute("color") as BufferAttribute;
  for (let i = 0; i < c.array.length; i++) c.array[i] = c.array[i]! * k;
  return g;
}

/** One static display mesh of a vehicle GLB scene (game frame: +Z forward, origin on the ground), or null when empty. */
export function parkedGeometry(id: string, scene: Object3D): BufferGeometry | null {
  scene.updateMatrixWorld(true);
  const spec = (VEHICLE_KIT_SPECS as Partial<Record<string, (typeof VEHICLE_KIT_SPECS)[VehicleKitId]>>)[id];
  const zero = new Vector3();
  const pieces: BufferGeometry[] = [];
  const at = (o: Object3D): Vector3 => new Vector3().setFromMatrixPosition(o.matrixWorld);
  const pivots: Object3D[] = [];
  const meshes = new Map<string, Mesh>();
  scene.traverse((o) => {
    const m = /^(.+)_LOD1$/.exec(o.name);
    if (m && o instanceof Mesh) meshes.set(m[1]!, o);
    else if (!(o instanceof Mesh) && o.children.length === 0 && o.name !== "") pivots.push(o);
  });
  for (const [name, mesh] of meshes) {
    if (name === "dust_fill") continue;
    const inst = spec?.instances.find((i) => i.mesh === name);
    const anchor = inst ? scene.getObjectByName(inst.anchor) : undefined;
    if (inst && anchor) {
      const from = at(anchor);
      const base = bakeGeometry(mesh.geometry as BufferGeometry, mesh.matrixWorld, from);
      for (const pivot of pivots.filter((p) => p.name.startsWith(inst.prefix))) {
        const to = at(pivot);
        const m = new Matrix4().makeTranslation(to.x, to.y, to.z);
        if (inst.flip?.(pivot.name) === true) m.multiply(new Matrix4().makeRotationX(Math.PI));
        pieces.push(base.clone().applyMatrix4(m));
      }
      base.dispose();
    } else {
      const g = bakeGeometry(mesh.geometry as BufferGeometry, mesh.matrixWorld, zero);
      pieces.push(name.endsWith("glass") ? colorScaled(g, 0.35) : g);
    }
  }
  if (pieces.length === 0) return null;
  const merged = mergeGeometries(pieces) as BufferGeometry | null;
  for (const p of pieces) p.dispose();
  merged?.computeBoundingBox();
  return merged;
}

export class ParkedVehicles {
  readonly group = new Group();
  private readonly material: MeshLambertNodeMaterial;
  private readonly meshes = new Map<string, Mesh>();
  private readonly loading = new Set<string>();
  private last: readonly StoredVehicleRow[] | null = null;
  private kinds: readonly string[] = [];
  private disposed = false;

  constructor(
    parent: Group,
    private readonly load: (id: string) => Promise<BufferGeometry | null> = loadParked,
  ) {
    this.group.name = "mc:yard-parked";
    parent.add(this.group);
    this.material = new MeshLambertNodeMaterial();
    this.material.name = "mc:yard-parked";
    const color = attribute("color", "vec3") as Node<"vec3">;
    this.material.colorNode = color;
    // Share of the bay lamps, baked: readable under the garage roof on every preset.
    this.material.emissiveNode = color.mul(vec3(0.3, 0.275, 0.235));
  }

  /** Cheap when the read-out array did not change (one identity check). */
  set(rows: readonly StoredVehicleRow[] | null): void {
    if (rows === this.last) return;
    this.last = rows;
    this.kinds = storedKinds(rows);
    for (const kind of this.kinds) {
      const id = kind.slice("vehicle.".length);
      if (this.meshes.has(kind) || this.loading.has(kind)) continue;
      this.loading.add(kind);
      void this.load(id)
        .then((geometry) => {
          if (this.disposed || geometry === null) {
            geometry?.dispose();
            return;
          }
          const mesh = new Mesh(geometry, this.material);
          mesh.name = `mc:parked-${id}`;
          mesh.receiveShadow = true;
          mesh.rotation.y = Math.PI / 2; // game +Z (nose) to yard +X (out of the garage)
          this.meshes.set(kind, mesh);
          this.group.add(mesh);
          this.place();
        })
        .catch((error: unknown) => console.warn(`[yard] ${id} display unavailable`, error));
    }
    this.place();
  }

  /** Bays in the order they fill: the middle one first, then left and right as seen from the lane. */
  BAY_ORDER: readonly number[] = [1, 2, 0];

  /** Kinds on display, by bay (tests, info). */
  get shown(): readonly string[] {
    return this.kinds;
  }

  private place(): void {
    for (const mesh of this.meshes.values()) mesh.visible = false;
    this.kinds.forEach((kind, i) => {
      const mesh = this.meshes.get(kind);
      const bay = VEHICLE_YARD.bays[BAY_ORDER[i] ?? i];
      if (!mesh || !bay) return;
      const box = mesh.geometry.boundingBox;
      const rear = box ? box.min.z : 0;
      const mid = box ? (box.min.z + box.max.z) / 2 : 0;
      mesh.position.set(Math.max(bay.f - mid, REAR_F - rear), YARD_LIFT_M, bay.r);
      mesh.visible = true;
    });
  }

  dispose(): void {
    this.disposed = true;
    this.group.removeFromParent();
    for (const mesh of this.meshes.values()) mesh.geometry.dispose();
    this.meshes.clear();
    this.group.clear();
    this.material.dispose();
  }
}

async function loadParked(id: string): Promise<BufferGeometry | null> {
  const manifest = await fetchVehicleManifest();
  const file = manifest.assets[id]?.file;
  if (file === undefined || !/^[\w.-]+\.glb$/.test(file)) return null;
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(`${VEHICLE_KIT_BASE_URL}${file}`);
  const geometry = parkedGeometry(id, gltf.scene);
  gltf.scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    (o.geometry as BufferGeometry).dispose();
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) (m as { dispose(): void }).dispose();
  });
  return geometry;
}
