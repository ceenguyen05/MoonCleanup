// Optional vehicle kits (M2-W3-T02): Carryall, Bulldust and Behemoth GLBs from the asset pipeline
// (`public/assets/vehicles/`, classes vehicleCarryall / vehicleBulldust / vehicleBehemoth). Same method as the Trundle
// loader (`trundle-glb.ts`): the GLTF loader and the meshopt decoder are imported on first use, LOD0 only (the meshes
// carry LOD1/2 for a later impostor/LOD pass), one shared vertex-colour material per kind, geometry baked relative to its
// pivot so the pivots are the spin/steer/hinge hooks. A missing kit is not an error for the game: `tryLoadVehicleKit`
// resolves null and the caller keeps its stand-in (nothing here is required at boot).
//
// Game frame everywhere: +Z forward, +Y up, +X right, origin = chassis ground point. Node names (all kept stable):
//
//   carryall  chassis, bed, beacon (pivot beacon_pivot), lamps; wheel_pivot_fl/fr/ml/mr/rl/rr = <name>_steer > <name>
//             (spin about X); seat_0..seat_7 (cushion centres, seat_0 = driver), vault_anchor, exhaust_anchor.
//   bulldust  front_group (root) > front_body, skirt (pivot skirt_pivot, hang attributes), intake_roller_pivot (spin X),
//             wheel_pivot_fl/fr; rear_group (hinge at articulation_pivot: yaw it about +Y) > rear_body, wheel_pivot_rl/rr,
//             seat_0, hopper_anchor, exhaust_anchor; lamps (root).
//   behemoth  chassis, tracks, cab, cab_glass, hopper, hopper_glass, dust_fill (pivot dust_fill_pivot: scale Y = fill),
//             lamps; head_group (hinge at head_pivot, rotate about X) > head, roller_pivot_0..2 (spin X);
//             sprocket_pivot_fl/fr/rl/rr and roadwheel_pivot_l0..l5/r0..r5 (spin X);
//             tread_pivot_lower_l/r and tread_pivot_upper_l/r (scroll position.z by +-(distance mod TREAD_PITCH_M): lower
//             runs go -Z while the hull rolls +Z, upper runs +Z); seat_0, ladder_base, vault_anchor, exhaust_anchor.
//   skiff     chassis, lamps (root); wheel_pivot_fl/fr/rl/rr (spin X, steer the front pair via steers); seat_0, exhaust_anchor.
//
// Instanced pieces (wheel, roller, roadwheel, sprocket, tread) are one template mesh cloned per pivot (shared geometry
// and material), so each clone is one draw call: Carryall 10, Bulldust 11, Behemoth 32 draws. If the Behemoth count
// matters later, move the clones to InstancedMesh with per-frame matrices (the pivot names stay the contract).

import {
  Box3,
  BufferAttribute,
  type BufferGeometry,
  Group,
  Mesh,
  MeshStandardNodeMaterial,
  Vector3,
  type Material,
  type Object3D,
} from "three/webgpu";
import { bakeGeometry } from "./trundle-glb";

export const VEHICLE_KIT_BASE_URL = "/assets/vehicles/";
export const VEHICLE_KIT_IDS = ["carryall", "bulldust", "behemoth", "skiff"] as const;
export type VehicleKitId = (typeof VEHICLE_KIT_IDS)[number];

/** Cleat pitch of the Behemoth tread template (scroll positions wrap at this distance). */
export const TREAD_PITCH_M = 0.45;
type MaterialKind = "body" | "lens" | "glass" | "fill";

interface PartSpec {
  readonly mesh: string;
  readonly kind?: MaterialKind;
  /** Pivot empty the mesh is baked relative to (it becomes a Group the animation drives). */
  readonly pivot?: string;
  readonly group?: string;
  readonly castShadow?: boolean;
  /** Adds per-vertex `hang` (0 at the hinge .. 1 at the tip) and `strip` (flap index) attributes. */
  readonly hang?: boolean;
}

interface InstanceSpec {
  readonly mesh: string;
  /** The template is modelled at this pivot. */
  readonly anchor: string;
  /** Every empty whose name starts with this gets a clone. */
  readonly prefix: string;
  readonly groupOf?: (pivot: string) => string | undefined;
  /** Rotate the clone's mesh pi about X (upper tread runs). */
  readonly flip?: (pivot: string) => boolean;
}

interface KitSpec {
  readonly id: VehicleKitId;
  /**
   * Hierarchy groups (positioned at the named pivot, or the origin). `hinge` names a mesh: the group is placed at the
   * bottom-rear edge of that mesh's bounds (the dump hinge; the GLBs have no hopper pivot) and `setTip` rotates it.
   */
  readonly groups: readonly { readonly name: string; readonly pivot?: string; readonly hinge?: string }[];
  readonly parts: readonly PartSpec[];
  readonly instances: readonly InstanceSpec[];
  /** Empties that are parented to a group instead of the root (seats, anchors). */
  readonly anchorGroup?: Readonly<Record<string, string>>;
}

export const VEHICLE_KIT_SPECS: Readonly<Record<VehicleKitId, KitSpec>> = {
  carryall: {
    id: "carryall",
    groups: [{ name: "tip_group", hinge: "bed" }],
    parts: [
      { mesh: "chassis", castShadow: true },
      { mesh: "bed", group: "tip_group", castShadow: true },
      { mesh: "beacon", kind: "lens", pivot: "beacon_pivot" },
      { mesh: "lamps", kind: "lens" },
    ],
    instances: [{ mesh: "wheel", anchor: "wheel_pivot_fl", prefix: "wheel_pivot_" }],
  },
  bulldust: {
    id: "bulldust",
    groups: [{ name: "front_group" }, { name: "rear_group", pivot: "articulation_pivot" }],
    parts: [
      { mesh: "front_body", group: "front_group", castShadow: true },
      { mesh: "skirt", group: "front_group", pivot: "skirt_pivot", hang: true },
      { mesh: "rear_body", group: "rear_group", castShadow: true },
      { mesh: "lamps", kind: "lens" },
    ],
    instances: [
      { mesh: "roller", anchor: "intake_roller_pivot", prefix: "intake_roller_pivot", groupOf: () => "front_group" },
      {
        mesh: "wheel",
        anchor: "wheel_pivot_fl",
        prefix: "wheel_pivot_",
        groupOf: (p) => (p.endsWith("rl") || p.endsWith("rr") ? "rear_group" : "front_group"),
      },
    ],
    anchorGroup: { seat_0: "rear_group", hopper_anchor: "rear_group", exhaust_anchor: "rear_group" },
  },
  skiff: {
    id: "skiff",
    groups: [],
    parts: [
      { mesh: "chassis", castShadow: true },
      { mesh: "lamps", kind: "lens" },
    ],
    instances: [{ mesh: "wheel", anchor: "wheel_pivot_fl", prefix: "wheel_pivot_" }],
  },
  behemoth: {
    id: "behemoth",
    groups: [
      { name: "head_group", pivot: "head_pivot" },
      { name: "tip_group", hinge: "hopper" },
    ],
    parts: [
      { mesh: "chassis", castShadow: true },
      { mesh: "tracks" },
      { mesh: "cab", castShadow: true },
      { mesh: "cab_glass", kind: "glass" },
      { mesh: "hopper", group: "tip_group", castShadow: true },
      { mesh: "hopper_glass", group: "tip_group", kind: "glass" },
      { mesh: "dust_fill", group: "tip_group", kind: "fill", pivot: "dust_fill_pivot" },
      { mesh: "head", group: "head_group" },
      { mesh: "lamps", kind: "lens" },
    ],
    instances: [
      { mesh: "roller", anchor: "roller_pivot_0", prefix: "roller_pivot_", groupOf: () => "head_group" },
      { mesh: "roadwheel", anchor: "roadwheel_pivot_l0", prefix: "roadwheel_pivot_" },
      { mesh: "sprocket", anchor: "sprocket_pivot_fl", prefix: "sprocket_pivot_" },
      { mesh: "tread", anchor: "tread_pivot_lower_l", prefix: "tread_pivot_", flip: (p) => p.includes("upper") },
    ],
    anchorGroup: {},
  },
};

export interface VehicleKit {
  readonly id: VehicleKitId;
  readonly root: Group;
  /** Every pivot, group, anchor and part by node name (spin/steer groups under their pivot names). */
  readonly nodes: ReadonlyMap<string, Object3D>;
  /** Spin groups (rotate about X) per instanced template mesh name: wheel, roller, roadwheel, sprocket, tread. */
  readonly instanced: Readonly<Record<string, readonly Group[]>>;
  /** Yaw wrappers over the spin groups of every instanced pivot named `<pivot>_steer` (steer front wheels here). */
  readonly steers: ReadonlyMap<string, Group>;
  readonly meshes: readonly Mesh[];
  readonly materials: readonly Material[];
  /** Real rolling radius (m) per instanced template mesh (wheel, roadwheel, sprocket, roller), from the GLB geometry about its pivot. */
  readonly radii: Readonly<Record<string, number>>;
  /** True when the kit has a hinged dump group (`setTip` moves geometry); false: the presenter fakes a nose-up pitch. */
  readonly hasTip: boolean;
  /** Dump progress 0..1: raises the front of the hinged hopper / bed (no-op without `hasTip`). */
  setTip(fraction: number): void;
  /**
   * A second independent instance of this kit (shares geometry, body, glass and fill materials; own scene graph and lamp
   * material). Disposing a clone frees only what it owns; the original must outlive its clones.
   */
  clone(): VehicleKit;
  /** Head lamps / light array / beacon: lens emissive on or off. */
  setLamps(on: boolean): void;
  /** Behemoth hopper fill 0..1 (scales `dust_fill` about its floor pivot; hidden at 0). No-op on other kits. */
  setDustFill(fraction: number): void;
  dispose(): void;
}

function worldOf(o: Object3D): Vector3 {
  return new Vector3().setFromMatrixPosition(o.matrixWorld);
}

/** Dump angle at progress 1 (rad). */
export const VEHICLE_TIP_MAX_RAD = 0.75;

/** Largest distance of any vertex from the spin axis (X) through the pivot-relative origin. */
function spinRadius(geometry: BufferGeometry): number {
  const pos = geometry.getAttribute("position") as BufferAttribute;
  let r2 = 0;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const z = pos.getZ(i);
    r2 = Math.max(r2, y * y + z * z);
  }
  return Math.sqrt(r2);
}

function addHangAttributes(geometry: BufferGeometry): void {
  const pos = geometry.getAttribute("position") as BufferAttribute;
  let depth = 0;
  for (let i = 0; i < pos.count; i++) depth = Math.max(depth, -pos.getY(i));
  const hang = new Float32Array(pos.count);
  const strip = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    hang[i] = depth > 0 ? Math.min(1, Math.max(0, -pos.getY(i) / depth)) : 0;
    strip[i] = Math.floor((pos.getX(i) + 1.215) / (2.43 / 9));
  }
  geometry.setAttribute("hang", new BufferAttribute(hang, 1));
  geometry.setAttribute("strip", new BufferAttribute(strip, 1));
}

/** Builds a kit from a parsed glTF scene by its spec. Throws on a missing node (the GLB and the spec drifted). */
export function vehicleKitFromScene(id: VehicleKitId, scene: Object3D): VehicleKit {
  const spec = VEHICLE_KIT_SPECS[id];
  scene.updateMatrixWorld(true);
  const found = new Map<string, Object3D>();
  scene.traverse((o) => {
    if (o.name.length > 0) found.set(o.name, o);
  });
  const need = (name: string): Object3D => {
    const o = found.get(name);
    if (o === undefined) throw new Error(`${id}: node "${name}" missing`);
    return o;
  };
  const empties = [...found.values()].filter((o) => !(o as Mesh).isMesh && o.children.length === 0 && o.name !== "");

  // Shared by every instance of the kit (clones included); the lamp material is per instance (lamps are per vehicle).
  const body = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.08 });
  const glass = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.08, metalness: 0.0 });
  glass.transparent = true;
  glass.opacity = 0.32;
  glass.depthWrite = false;
  const fill = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.96, metalness: 0.0 });

  // Baked geometry is shared between instances; pivots, hinges and radii are read from the scene once.
  const geometryCache = new Map<string, BufferGeometry>();
  const radii: Record<string, number> = {};
  const hingeAt = new Map<string, Vector3>();
  for (const g of spec.groups) {
    if (g.hinge === undefined) continue;
    const box = new Box3().setFromObject(need(`${g.hinge}_LOD0`));
    hingeAt.set(g.name, new Vector3((box.min.x + box.max.x) / 2, box.min.y, box.min.z));
  }
  const pivotAt = new Map<string, Vector3>();
  const pivotOf = (name: string): Vector3 => {
    let v = pivotAt.get(name);
    if (v === undefined) {
      v = worldOf(need(name));
      pivotAt.set(name, v);
    }
    return v;
  };

  const build = (isClone: boolean): VehicleKit => {
    const lens = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.25 });
    lens.emissive.setHex(0xb09a50);
    lens.emissiveIntensity = 0;
    const materialFor = (kind: MaterialKind | undefined): MeshStandardNodeMaterial =>
      kind === "lens" ? lens : kind === "glass" ? glass : kind === "fill" ? fill : body;

    const root = new Group();
    root.name = `${id}_root`;
    const nodes = new Map<string, Object3D>();
    const worldPos = new Map<string, Vector3>([["", new Vector3()]]);
    const meshes: Mesh[] = [];
    const instanced: Record<string, Group[]> = {};
    const steers = new Map<string, Group>();

    const parentOf = (groupName: string | undefined): { node: Object3D; at: Vector3 } => {
      if (groupName === undefined) return { node: root, at: worldPos.get("") as Vector3 };
      const node = nodes.get(groupName);
      if (node === undefined) throw new Error(`${id}: group "${groupName}" missing`);
      return { node, at: worldPos.get(groupName) as Vector3 };
    };
    const addNode = (name: string, parent: { node: Object3D; at: Vector3 }, at: Vector3): Group => {
      const g = new Group();
      g.name = name;
      g.position.copy(at).sub(parent.at);
      parent.node.add(g);
      nodes.set(name, g);
      worldPos.set(name, at.clone());
      return g;
    };

    for (const g of spec.groups) {
      const at = hingeAt.get(g.name) ?? (g.pivot === undefined ? new Vector3() : pivotOf(g.pivot));
      addNode(g.name, parentOf(undefined), at);
    }

    const makeMesh = (name: string, kind: MaterialKind | undefined, offset: Vector3, hang = false): Mesh => {
      const key = `${name}|${hang ? 1 : 0}|${offset.x}|${offset.y}|${offset.z}`;
      let geometry = geometryCache.get(key);
      if (geometry === undefined) {
        const node = need(`${name}_LOD0`) as Mesh;
        geometry = bakeGeometry(node.geometry, node.matrixWorld, offset);
        if (hang) addHangAttributes(geometry);
        geometryCache.set(key, geometry);
      }
      const mesh = new Mesh(geometry, materialFor(kind));
      mesh.name = name;
      mesh.receiveShadow = kind !== "glass";
      return mesh;
    };

    for (const part of spec.parts) {
      const parent = parentOf(part.group);
      let holder: Object3D = parent.node;
      let offset = parent.at;
      if (part.pivot !== undefined) {
        const at = pivotOf(part.pivot);
        holder = addNode(part.pivot, parent, at);
        offset = at;
      }
      const mesh = makeMesh(part.mesh, part.kind, offset, part.hang === true);
      mesh.castShadow = part.castShadow === true;
      holder.add(mesh);
      nodes.set(part.mesh, mesh);
      meshes.push(mesh);
    }

    const consumed = new Set<string>(spec.parts.flatMap((p) => (p.pivot === undefined ? [] : [p.pivot])));
    for (const g of spec.groups) if (g.pivot !== undefined) consumed.add(g.pivot);
    for (const inst of spec.instances) {
      const anchorAt = pivotOf(inst.anchor);
      const template = makeMesh(inst.mesh, "body", anchorAt);
      radii[inst.mesh] ??= spinRadius(template.geometry);
      const list = (instanced[inst.mesh] ??= []);
      const pivots = empties.filter((o) => o.name.startsWith(inst.prefix)).sort((a, b) => (a.name < b.name ? -1 : 1));
      if (pivots.length === 0) throw new Error(`${id}: no pivots for "${inst.mesh}"`);
      for (const pivot of pivots) {
        consumed.add(pivot.name);
        const parent = parentOf(inst.groupOf?.(pivot.name));
        const at = pivotOf(pivot.name);
        const steer = addNode(`${pivot.name}_steer`, parent, at);
        steers.set(pivot.name, steer);
        const spin = new Group();
        spin.name = pivot.name;
        steer.add(spin);
        nodes.set(pivot.name, spin);
        const mesh = new Mesh(template.geometry, body);
        mesh.name = `${inst.mesh}:${pivot.name}`;
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        if (inst.flip?.(pivot.name) === true) mesh.rotation.x = Math.PI;
        spin.add(mesh);
        meshes.push(mesh);
        list.push(spin);
      }
    }

    for (const empty of empties) {
      if (consumed.has(empty.name) || spec.groups.some((g) => g.name === empty.name)) continue;
      const parent = parentOf(spec.anchorGroup?.[empty.name]);
      addNode(empty.name, parent, pivotOf(empty.name));
    }

    const fillNode = nodes.get("dust_fill_pivot");
    const tipGroup = spec.groups.some((g) => g.hinge !== undefined) ? (nodes.get("tip_group") ?? null) : null;
    return {
      id,
      root,
      nodes,
      instanced,
      steers,
      meshes,
      materials: [body, lens, glass, fill],
      radii,
      hasTip: tipGroup !== null,
      setTip(fraction) {
        if (tipGroup === null) return;
        tipGroup.rotation.x = -Math.min(1, Math.max(0, fraction)) * VEHICLE_TIP_MAX_RAD;
      },
      clone: () => build(true),
      setLamps(on) {
        lens.emissiveIntensity = on ? 1.6 : 0;
      },
      setDustFill(fraction) {
        if (fillNode === undefined) return;
        const f = Math.min(1, Math.max(0, fraction));
        fillNode.visible = f > 0.001;
        fillNode.scale.y = Math.max(0.001, f);
      },
      dispose() {
        lens.dispose();
        if (isClone) return;
        for (const g of geometryCache.values()) g.dispose();
        body.dispose();
        glass.dispose();
        fill.dispose();
      },
    };
  };
  return build(false);
}

type Manifest = { assets: Record<string, { file: string } | undefined> };

/** Fetches `<base>manifest.json` once per call; pass the result to several loads to avoid refetching. */
export async function fetchVehicleManifest(
  base = VEHICLE_KIT_BASE_URL,
  fetchFn: typeof fetch = fetch,
): Promise<Manifest> {
  const response = await fetchFn(`${base}manifest.json`, { cache: "no-cache" });
  if (!response.ok) throw new Error(`vehicle manifest: HTTP ${response.status}`);
  return (await response.json()) as Manifest;
}

/** Fetches, parses (meshopt) and builds one kit. Rejects on any failure; see `tryLoadVehicleKit`. */
export async function loadVehicleKit(
  id: VehicleKitId,
  options: { readonly base?: string; readonly fetchFn?: typeof fetch; readonly manifest?: Manifest } = {},
): Promise<VehicleKit> {
  const base = options.base ?? VEHICLE_KIT_BASE_URL;
  const fetchFn = options.fetchFn ?? fetch;
  const [{ GLTFLoader }, { MeshoptDecoder }, manifest] = await Promise.all([
    import("three/addons/loaders/GLTFLoader.js"),
    import("three/addons/libs/meshopt_decoder.module.js"),
    options.manifest ?? fetchVehicleManifest(base, fetchFn),
  ]);
  const entry = manifest.assets[id];
  if (entry === undefined || !/^[\w.-]+\.glb$/.test(entry.file)) throw new Error(`vehicle manifest: no "${id}"`);
  const response = await fetchFn(`${base}${entry.file}`);
  if (!response.ok) throw new Error(`${entry.file}: HTTP ${response.status}`);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(await response.arrayBuffer(), base);
  const kit = vehicleKitFromScene(id, gltf.scene);
  gltf.scene.traverse((node) => {
    const m = (node as { material?: { dispose(): void } }).material;
    m?.dispose();
    (node as { geometry?: BufferGeometry }).geometry?.dispose();
  });
  return kit;
}

/** Optional-kit load: resolves null when the asset is absent or broken so the caller keeps its stand-in. */
export async function tryLoadVehicleKit(
  id: VehicleKitId,
  options?: Parameters<typeof loadVehicleKit>[1],
): Promise<VehicleKit | null> {
  try {
    return await loadVehicleKit(id, options);
  } catch (error) {
    console.warn(`[vehicles] ${id} kit unavailable`, error);
    return null;
  }
}
