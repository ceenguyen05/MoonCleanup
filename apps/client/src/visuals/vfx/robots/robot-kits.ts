// Robot kits (M2-W4/W5): Sandpiper, Plover, Albatross, Roost, Nest and Bale Chute GLBs from the asset pipeline
// (`public/assets/robots/`, classes robotSandpiper ... robotBaleChute). Same method as the vehicle kits
// (`../vehicles/vehicle-kits.ts`): the GLTF loader and the meshopt decoder are imported on first use, LOD0 only (the meshes
// carry LOD1/2 for a later impostor/LOD pass), geometry baked relative to its pivot so the pivots are the animation hooks,
// one body / lens / fill material per kit (each kit instance owns its lens material, so a robot's state light is
// independent). A missing kit is not an error for the game: `tryLoadRobotKit` resolves null and the caller keeps its
// stand-in (nothing here is required at boot).
//
// Game frame everywhere: +Z forward, +Y up, +X right, origin = ground point under the body. Node names (kept stable):
//
//   sandpiper  body, head (pivot head_pivot: pitch X to peck), beak (pivot beak_pivot, child of head_pivot: sweep X),
//              crown_lamp, crop_fill (pivot crop_fill_pivot: scale Y = fill); leg_pivot_l/r (hips, rotate X) with
//              knee_pivot_l/r as their children (rotate X); anchors crown_anchor, sensor_anchor, dust_anchor, charge_anchor.
//   plover     as sandpiper, but beak_pivot_l/r (two brush beaks, children of head_pivot).
//   albatross  body, bale (pivot bale_pivot: hide when empty), crown_lamp; wing_pivot_l/r (shoulders) with wing_mid_pivot_l/r
//              (elbows) as children; landing_leg_pivot_fl/fr/rl/rr (rotate X to retract); claw_pivot_l/r (rotate Z to
//              open/close); anchors crown_anchor, sensor_anchor, thruster_anchor_down/aft/fl/fr/rl/rr.
//   roost      base, crown_lamp, lamps; pad_anchor_0..5 (pad pivots, one pad mesh each); anchors perch_anchor, crown_anchor,
//              status_anchor.
//   nest       base, bowl, lamps, crown_lamp, fill (pivot fill_pivot: scale Y = fill); anchors catch_anchor, crown_anchor,
//              status_anchor.
//   bale_chute chute, crown_lamp, lamps, flap (pivot flap_pivot: rotate X), roller_pivot_0..2 (spin X); anchors
//              intake_anchor, output_anchor, crown_anchor, status_anchor.
//
// Instanced pieces (thigh, shin, beak, wing, landing leg, claw, pad, roller) are one template mesh cloned per pivot (shared
// geometry and material): the `_r` clones of left-modelled asymmetric pieces (wings, claws) are mirrored with scale.x = -1
// (three flips the front face for a negative determinant). If draw counts matter with hundreds of robots, move the clones
// to InstancedMesh with per-frame matrices (the pivot names stay the contract).

import {
  type BufferGeometry,
  Group,
  Mesh,
  MeshStandardNodeMaterial,
  Vector3,
  type Material,
  type Object3D,
} from "three/webgpu";
import { bakeGeometry } from "../vehicles/trundle-glb";

export const ROBOT_KIT_BASE_URL = "/assets/robots/";
export const ROBOT_KIT_IDS = ["sandpiper", "plover", "albatross", "roost", "nest", "bale_chute"] as const;
export type RobotKitId = (typeof ROBOT_KIT_IDS)[number];

type MaterialKind = "body" | "lens" | "fill";

interface PivotSpec {
  readonly name: string;
  /** Parent pivot (must be listed earlier); the root otherwise. */
  readonly parent?: string;
}

interface PartSpec {
  readonly mesh: string;
  readonly kind?: MaterialKind;
  /** Pivot empty the mesh is baked relative to (it becomes a Group the animation drives). */
  readonly pivot?: string;
  readonly castShadow?: boolean;
}

interface InstanceSpec {
  readonly mesh: string;
  /** The template is modelled at this pivot. */
  readonly anchor: string;
  /** Every empty whose name starts with this gets a pivot group + a clone. */
  readonly prefix: string;
  /** Parent pivot of a given clone pivot (root when absent). */
  readonly parentOf?: (pivot: string) => string | undefined;
  /** Mirror the clone's mesh in X (right-hand clones of left-modelled asymmetric pieces). */
  readonly mirror?: (pivot: string) => boolean;
}

interface KitSpec {
  readonly id: RobotKitId;
  readonly pivots: readonly PivotSpec[];
  readonly parts: readonly PartSpec[];
  readonly instances: readonly InstanceSpec[];
}

const isRight = (name: string): boolean => name.endsWith("r");

const BIRD_LEGS: readonly InstanceSpec[] = [
  { mesh: "thigh", anchor: "leg_pivot_l", prefix: "leg_pivot_" },
  {
    mesh: "shin",
    anchor: "knee_pivot_l",
    prefix: "knee_pivot_",
    parentOf: (p) => p.replace("knee_pivot_", "leg_pivot_"),
  },
];

const BIRD_PARTS: readonly PartSpec[] = [
  { mesh: "body", castShadow: true },
  { mesh: "head", pivot: "head_pivot", castShadow: true },
  { mesh: "crown_lamp", kind: "lens" },
  { mesh: "crop_fill", kind: "fill", pivot: "crop_fill_pivot" },
];

export const ROBOT_KIT_SPECS: Readonly<Record<RobotKitId, KitSpec>> = {
  sandpiper: {
    id: "sandpiper",
    pivots: [{ name: "head_pivot" }, { name: "beak_pivot", parent: "head_pivot" }, { name: "crop_fill_pivot" }],
    parts: [...BIRD_PARTS, { mesh: "beak", pivot: "beak_pivot" }],
    instances: BIRD_LEGS,
  },
  plover: {
    id: "plover",
    pivots: [{ name: "head_pivot" }, { name: "crop_fill_pivot" }],
    parts: BIRD_PARTS,
    instances: [
      ...BIRD_LEGS,
      { mesh: "beak", anchor: "beak_pivot_l", prefix: "beak_pivot_", parentOf: () => "head_pivot" },
    ],
  },
  albatross: {
    id: "albatross",
    pivots: [{ name: "bale_pivot" }],
    parts: [
      { mesh: "body", castShadow: true },
      { mesh: "bale", pivot: "bale_pivot", castShadow: true },
      { mesh: "crown_lamp", kind: "lens" },
    ],
    instances: [
      { mesh: "wing_inner", anchor: "wing_pivot_l", prefix: "wing_pivot_", mirror: isRight },
      {
        mesh: "wing_outer",
        anchor: "wing_mid_pivot_l",
        prefix: "wing_mid_pivot_",
        parentOf: (p) => p.replace("wing_mid_pivot_", "wing_pivot_"),
        mirror: isRight,
      },
      { mesh: "landing_leg", anchor: "landing_leg_pivot_fl", prefix: "landing_leg_pivot_" },
      { mesh: "claw", anchor: "claw_pivot_l", prefix: "claw_pivot_", mirror: isRight },
    ],
  },
  roost: {
    id: "roost",
    pivots: [],
    parts: [
      { mesh: "base", castShadow: true },
      { mesh: "crown_lamp", kind: "lens" },
      { mesh: "lamps", kind: "lens" },
    ],
    instances: [{ mesh: "pad", anchor: "pad_anchor_0", prefix: "pad_anchor_" }],
  },
  nest: {
    id: "nest",
    pivots: [{ name: "fill_pivot" }],
    parts: [
      { mesh: "base", castShadow: true },
      { mesh: "bowl", castShadow: true },
      { mesh: "fill", kind: "fill", pivot: "fill_pivot" },
      { mesh: "lamps", kind: "lens" },
      { mesh: "crown_lamp", kind: "lens" },
    ],
    instances: [],
  },
  bale_chute: {
    id: "bale_chute",
    pivots: [{ name: "flap_pivot" }],
    parts: [
      { mesh: "chute", castShadow: true },
      { mesh: "flap", pivot: "flap_pivot" },
      { mesh: "lamps", kind: "lens" },
      { mesh: "crown_lamp", kind: "lens" },
    ],
    instances: [{ mesh: "roller", anchor: "roller_pivot_0", prefix: "roller_pivot_" }],
  },
};

// ---- State lights (art-direction 6.3) ----

export type RobotState =
  | "foraging"
  | "flying"
  | "inbound"
  | "molting"
  | "resting"
  | "cropFull"
  | "roostBrimming"
  | "patchPickedClean"
  | "grounded";

export type StateLightPattern = "steady" | "doubleBlink" | "slowBlink" | "pulse" | "breathe" | "flash3" | "dim";

export interface StateLightSpec {
  readonly color: number;
  readonly pattern: StateLightPattern;
}

/** Foraging teal steady, Flying white steady, Inbound cyan steady, Molting lumen-gold pulse, Resting white slow breathe,
 * Crop Full amber double blink, Roost Brimming amber slow blink, Patch Picked Clean mint flash x3, Grounded dim graphite. */
export const ROBOT_STATE_LIGHTS: Readonly<Record<RobotState, StateLightSpec>> = {
  foraging: { color: 0x25c4b8, pattern: "steady" },
  flying: { color: 0xffffff, pattern: "steady" },
  inbound: { color: 0x4fd8ff, pattern: "steady" },
  molting: { color: 0xffc94a, pattern: "pulse" },
  resting: { color: 0xffffff, pattern: "breathe" },
  cropFull: { color: 0xffb02e, pattern: "doubleBlink" },
  roostBrimming: { color: 0xffb02e, pattern: "slowBlink" },
  patchPickedClean: { color: 0x43d69b, pattern: "flash3" },
  grounded: { color: 0x3a3f46, pattern: "dim" },
};

/** Emissive intensity of a pattern `t` seconds after the state began (pure; the lamp is at most 1.6). */
export function stateLightIntensity(pattern: StateLightPattern, t: number): number {
  const peak = 1.6;
  switch (pattern) {
    case "steady":
      return peak;
    case "dim":
      return 0.25;
    case "pulse":
      return peak * (0.55 + 0.45 * Math.sin(t * Math.PI * 2 * 1.25));
    case "breathe":
      return peak * (0.15 + 0.55 * (0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 0.25 - Math.PI / 2)));
    case "slowBlink":
      return t % 2 < 1 ? peak : 0.05;
    case "doubleBlink": {
      const u = t % 1.6;
      return u < 0.12 || (u >= 0.3 && u < 0.42) ? peak : 0.05;
    }
    case "flash3": {
      if (t >= 1.0) return 0.5;
      return t % 0.33 < 0.15 ? peak : 0.05;
    }
  }
}

export interface RobotKit {
  readonly id: RobotKitId;
  readonly root: Group;
  /** Every pivot, group, anchor and part by node name (spin groups under their pivot names). */
  readonly nodes: ReadonlyMap<string, Object3D>;
  /** Pivot groups per instanced template mesh name (thigh, shin, beak, wing_inner, wing_outer, landing_leg, claw, pad, roller). */
  readonly instanced: Readonly<Record<string, readonly Group[]>>;
  readonly meshes: readonly Mesh[];
  readonly materials: readonly Material[];
  /** Lens emissive on or off (crown lamp, pad / rim / wall lights) at the last colour set. */
  setLamps(on: boolean): void;
  /** Lens colour + intensity (state light, art-direction 6.3); see `ROBOT_STATE_LIGHTS` / `stateLightIntensity`. */
  setStateLight(color: number, intensity: number): void;
  /** Crop pouch (Sandpiper, Plover) or Nest bale heap fill 0..1: scales about its floor pivot, hidden at 0. No-op otherwise. */
  setFill(fraction: number): void;
  /** Albatross: show or hide the carried Bale. No-op on other kits. */
  setBaleVisible(visible: boolean): void;
  dispose(): void;
}

function worldOf(o: Object3D): Vector3 {
  return new Vector3().setFromMatrixPosition(o.matrixWorld);
}

/** Builds a kit from a parsed glTF scene by its spec. Throws on a missing node (the GLB and the spec drifted). */
export function robotKitFromScene(id: RobotKitId, scene: Object3D): RobotKit {
  const spec = ROBOT_KIT_SPECS[id];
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

  const body = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.08 });
  const lens = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.25 });
  lens.emissive.setHex(0xb09a50);
  lens.emissiveIntensity = 0;
  const fill = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.96, metalness: 0.0 });
  const materialFor = (kind: MaterialKind | undefined): MeshStandardNodeMaterial =>
    kind === "lens" ? lens : kind === "fill" ? fill : body;

  const root = new Group();
  root.name = `${id}_root`;
  const nodes = new Map<string, Object3D>();
  const worldPos = new Map<string, Vector3>([["", new Vector3()]]);
  const meshes: Mesh[] = [];
  const instanced: Record<string, Group[]> = {};

  const parentOf = (name: string | undefined): { node: Object3D; at: Vector3 } => {
    if (name === undefined) return { node: root, at: worldPos.get("") as Vector3 };
    const node = nodes.get(name);
    const at = worldPos.get(name);
    if (node === undefined || at === undefined) throw new Error(`${id}: parent pivot "${name}" missing`);
    return { node, at };
  };
  const addNode = (name: string, parentName: string | undefined): Group => {
    const parent = parentOf(parentName);
    const at = worldOf(need(name));
    const g = new Group();
    g.name = name;
    g.position.copy(at).sub(parent.at);
    parent.node.add(g);
    nodes.set(name, g);
    worldPos.set(name, at);
    return g;
  };
  const makeMesh = (name: string, kind: MaterialKind | undefined, offset: Vector3): Mesh => {
    const node = need(`${name}_LOD0`) as Mesh;
    const mesh = new Mesh(bakeGeometry(node.geometry, node.matrixWorld, offset), materialFor(kind));
    mesh.name = name;
    mesh.receiveShadow = true;
    return mesh;
  };

  const consumed = new Set<string>();
  for (const p of spec.pivots) {
    addNode(p.name, p.parent);
    consumed.add(p.name);
  }

  for (const inst of spec.instances) {
    const template = makeMesh(inst.mesh, "body", worldOf(need(inst.anchor)));
    const list = (instanced[inst.mesh] ??= []);
    const pivots = empties.filter((o) => o.name.startsWith(inst.prefix)).sort((a, b) => (a.name < b.name ? -1 : 1));
    if (pivots.length === 0) throw new Error(`${id}: no pivots for "${inst.mesh}"`);
    for (const pivot of pivots) {
      consumed.add(pivot.name);
      const group = addNode(pivot.name, inst.parentOf?.(pivot.name));
      const mesh = new Mesh(template.geometry, body);
      mesh.name = `${inst.mesh}:${pivot.name}`;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      if (inst.mirror?.(pivot.name) === true) mesh.scale.x = -1;
      group.add(mesh);
      meshes.push(mesh);
      list.push(group);
    }
  }

  for (const part of spec.parts) {
    let holder: Object3D = root;
    let offset = worldPos.get("") as Vector3;
    if (part.pivot !== undefined) {
      holder = nodes.get(part.pivot) ?? addNode(part.pivot, undefined);
      consumed.add(part.pivot);
      offset = worldPos.get(part.pivot) as Vector3;
    }
    const mesh = makeMesh(part.mesh, part.kind, offset);
    mesh.castShadow = part.castShadow === true;
    holder.add(mesh);
    nodes.set(part.mesh, mesh);
    meshes.push(mesh);
  }

  for (const empty of empties) {
    if (consumed.has(empty.name)) continue;
    addNode(empty.name, undefined);
  }

  const fillNode = nodes.get("crop_fill_pivot") ?? nodes.get("fill_pivot");
  const baleNode = nodes.get("bale_pivot");
  const geometries = new Set<BufferGeometry>(meshes.map((m) => m.geometry));
  return {
    id,
    root,
    nodes,
    instanced,
    meshes,
    materials: [body, lens, fill],
    setLamps(on) {
      lens.emissiveIntensity = on ? 1.6 : 0;
    },
    setStateLight(color, intensity) {
      lens.emissive.setHex(color);
      lens.emissiveIntensity = Math.max(0, intensity);
    },
    setFill(fraction) {
      if (fillNode === undefined) return;
      const f = Math.min(1, Math.max(0, fraction));
      fillNode.visible = f > 0.001;
      fillNode.scale.y = Math.max(0.001, f);
    },
    setBaleVisible(visible) {
      if (baleNode !== undefined) baleNode.visible = visible;
    },
    dispose() {
      for (const g of geometries) g.dispose();
      body.dispose();
      lens.dispose();
      fill.dispose();
    },
  };
}

type Manifest = { assets: Record<string, { file: string } | undefined> };

/** Fetches `<base>manifest.json` once per call; pass the result to several loads to avoid refetching. */
export async function fetchRobotManifest(base = ROBOT_KIT_BASE_URL, fetchFn: typeof fetch = fetch): Promise<Manifest> {
  const response = await fetchFn(`${base}manifest.json`, { cache: "no-cache" });
  if (!response.ok) throw new Error(`robot manifest: HTTP ${response.status}`);
  return (await response.json()) as Manifest;
}

/** Fetches, parses (meshopt) and builds one kit. Rejects on any failure; see `tryLoadRobotKit`. */
export async function loadRobotKit(
  id: RobotKitId,
  options: { readonly base?: string; readonly fetchFn?: typeof fetch; readonly manifest?: Manifest } = {},
): Promise<RobotKit> {
  const base = options.base ?? ROBOT_KIT_BASE_URL;
  const fetchFn = options.fetchFn ?? fetch;
  const [{ GLTFLoader }, { MeshoptDecoder }, manifest] = await Promise.all([
    import("three/addons/loaders/GLTFLoader.js"),
    import("three/addons/libs/meshopt_decoder.module.js"),
    options.manifest ?? fetchRobotManifest(base, fetchFn),
  ]);
  const entry = manifest.assets[id];
  if (entry === undefined || !/^[\w.-]+\.glb$/.test(entry.file)) throw new Error(`robot manifest: no "${id}"`);
  const response = await fetchFn(`${base}${entry.file}`);
  if (!response.ok) throw new Error(`${entry.file}: HTTP ${response.status}`);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(await response.arrayBuffer(), base);
  const kit = robotKitFromScene(id, gltf.scene);
  gltf.scene.traverse((node) => {
    const m = (node as { material?: { dispose(): void } }).material;
    m?.dispose();
    (node as { geometry?: BufferGeometry }).geometry?.dispose();
  });
  return kit;
}

/** Optional-kit load: resolves null when the asset is absent or broken so the caller keeps its stand-in. */
export async function tryLoadRobotKit(
  id: RobotKitId,
  options?: Parameters<typeof loadRobotKit>[1],
): Promise<RobotKit | null> {
  try {
    return await loadRobotKit(id, options);
  } catch (error) {
    console.warn(`[robots] ${id} kit unavailable`, error);
    return null;
  }
}
