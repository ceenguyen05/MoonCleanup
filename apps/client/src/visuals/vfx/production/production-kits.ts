// Logistics, production and power kits (M2-W6/W7): Puck Former, Glide Rail family, cargo, Field Gate, Remote Assay, Bead Kiln,
// Tile Sinterer, Sun Sprig, Sun Fan, Heliostat, Night Cell and Power Pole GLBs from the asset pipeline
// (`public/assets/production/`, classes production*). Same method as `vehicle-kits.ts`: the GLTF loader and the meshopt decoder
// are imported on first use, LOD0 only, one shared vertex-colour material per kind, geometry baked relative to its pivot so the
// pivots are the animation hooks. A missing kit is not an error for the game: `tryLoadProductionKit` resolves null and the
// caller keeps its stand-in (nothing here is required at boot).
//
// Game frame everywhere: +Z = output/front, +Y up, +X right, origin = ground point under the machine. Node names (stable):
//
//   puck_former    body, press (pivot press_pivot: translate Y), pusher (pusher_pivot: translate Z), window (glass), lamps;
//                  puck_anchor, input_anchor, output_anchor, status_anchor.
//   glide_rail     TEMPLATES (not placed): straight, straight_emit, fork, fork_emit, stop, stop_emit, stop_bar. Each template's
//                  `origin` is its piece pivot (straight_pivot, fork_pivot, stop_pivot; stop_bar uses stop_bar_pivot). Connector
//                  frames are in `anchors` (straight_in/out, fork_in, fork_out_l/r, stop_in, stop_bar_pivot): subtract the
//                  template origin. A Join is the Fork turned pi about Y. *_emit use the "glow" material (teal).
//   cargo_kit      TEMPLATES: dust_puck, bale, sinter_tile (gloss), bead_sack, bead_glints (lens); each origin = bottom centre.
//   field_gate     body, ring_emit (pivot ring_pivot: scale/pulse; glow), lamps; input_anchor, output_anchor, beacon_anchor.
//   remote_assay   body, probe (pivot probe_pivot: yaw about Y), screen (emissive gold), lamps; deck_anchor, readout_anchor.
//   bead_kiln      base, drum (pivot drum_pivot: spin Z), door (pivot door_pivot: rotate Y, hinge +X side), window (fire; child of
//                  door_pivot), hopper, lamps; window_anchor, intake_anchor, output_anchor, tray_anchor.
//   tile_sinterer  base, head (pivot press_pivot: translate Y), glow (fire), lamps; die_anchor, input_anchor, stack_anchor_0..2.
//   sun_sprig      yaw_pivot > tilt_pivot; base, yoke (yaw), panel (tilt), lamps; power_anchor.
//   sun_fan        yaw_pivot > tilt_pivot > blade_pivot_0..4 (rotate Z to open, instanced blade); base, yoke, hub, lamps.
//   heliostat      yaw_pivot > tilt_pivot; base, yoke (yaw), frame + mirror (tilt), lamps; mirror_anchor, focus_anchor.
//   night_cell     body, charge_bar (pivot charge_pivot: scale Y = charge; charge material), lamps; power_anchor.
//   power_pole     body, emit (pivot emitter_pivot: spin Y; glow), lamps; power_anchor.
//   Tracking convention (sun_sprig, sun_fan, heliostat): panels face +Z at zero tilt; yaw_pivot.rotation.y = azimuth,
//   tilt_pivot.rotation.x = -elevation.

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

export const PRODUCTION_KIT_BASE_URL = "/assets/production/";
export const PRODUCTION_KIT_IDS = [
  "puck_former",
  "glide_rail",
  "cargo_kit",
  "field_gate",
  "remote_assay",
  "bead_kiln",
  "tile_sinterer",
  "sun_sprig",
  "sun_fan",
  "heliostat",
  "night_cell",
  "power_pole",
] as const;
export type ProductionKitId = (typeof PRODUCTION_KIT_IDS)[number];

/** Upper bound of any emissive intensity here: keeps the kiln and the rail strips under the bloom threshold discipline. */
export const PRODUCTION_GLOW_MAX = 2.2;

type MaterialKind = "body" | "lens" | "glass" | "glow" | "fire" | "screen" | "charge" | "mirror" | "gloss";

interface PartSpec {
  readonly mesh: string;
  readonly kind?: MaterialKind;
  /** Group (a name from `groups`) the mesh is baked relative to and parented under. */
  readonly group?: string;
  readonly castShadow?: boolean;
  /** Template pieces are baked relative to `at` and exposed in `templates` instead of being placed in the scene. */
  readonly template?: { readonly at: string };
}

interface GroupSpec {
  /** Group node name = the pivot empty it sits at. */
  readonly name: string;
  readonly parent?: string;
}

interface InstanceSpec {
  readonly mesh: string;
  readonly anchor: string;
  readonly prefix: string;
  readonly group?: string;
}

interface KitSpec {
  readonly groups: readonly GroupSpec[];
  readonly parts: readonly PartSpec[];
  readonly instances: readonly InstanceSpec[];
}

const lamps: PartSpec = { mesh: "lamps", kind: "lens" };

export const PRODUCTION_KIT_SPECS: Readonly<Record<ProductionKitId, KitSpec>> = {
  puck_former: {
    groups: [{ name: "press_pivot" }, { name: "pusher_pivot" }],
    parts: [
      { mesh: "body", castShadow: true },
      { mesh: "press", group: "press_pivot", castShadow: true },
      { mesh: "pusher", group: "pusher_pivot" },
      { mesh: "window", kind: "glass" },
      lamps,
    ],
    instances: [],
  },
  glide_rail: {
    groups: [],
    parts: [
      { mesh: "straight", template: { at: "straight_pivot" } },
      { mesh: "straight_emit", kind: "glow", template: { at: "straight_pivot" } },
      { mesh: "fork", template: { at: "fork_pivot" } },
      { mesh: "fork_emit", kind: "glow", template: { at: "fork_pivot" } },
      { mesh: "stop", template: { at: "stop_pivot" } },
      { mesh: "stop_emit", kind: "glow", template: { at: "stop_pivot" } },
      { mesh: "stop_bar", template: { at: "stop_bar_pivot" } },
    ],
    instances: [],
  },
  cargo_kit: {
    groups: [],
    parts: [
      { mesh: "dust_puck", template: { at: "dust_puck_pivot" } },
      { mesh: "bale", template: { at: "bale_pivot" } },
      { mesh: "sinter_tile", kind: "gloss", template: { at: "sinter_tile_pivot" } },
      { mesh: "bead_sack", template: { at: "bead_sack_pivot" } },
      { mesh: "bead_glints", kind: "lens", template: { at: "bead_sack_pivot" } },
    ],
    instances: [],
  },
  field_gate: {
    groups: [{ name: "ring_pivot" }],
    parts: [{ mesh: "body", castShadow: true }, { mesh: "ring_emit", kind: "glow", group: "ring_pivot" }, lamps],
    instances: [],
  },
  remote_assay: {
    groups: [{ name: "probe_pivot" }],
    parts: [
      { mesh: "body", castShadow: true },
      { mesh: "probe", group: "probe_pivot" },
      { mesh: "screen", kind: "screen" },
      lamps,
    ],
    instances: [],
  },
  bead_kiln: {
    groups: [{ name: "drum_pivot" }, { name: "door_pivot" }],
    parts: [
      { mesh: "base", castShadow: true },
      { mesh: "drum", group: "drum_pivot", castShadow: true },
      { mesh: "door", group: "door_pivot", castShadow: true },
      { mesh: "window", kind: "fire", group: "door_pivot" },
      { mesh: "hopper", castShadow: true },
      lamps,
    ],
    instances: [],
  },
  tile_sinterer: {
    groups: [{ name: "press_pivot" }],
    parts: [
      { mesh: "base", castShadow: true },
      { mesh: "head", group: "press_pivot", castShadow: true },
      { mesh: "glow", kind: "fire" },
      lamps,
    ],
    instances: [],
  },
  sun_sprig: {
    groups: [{ name: "yaw_pivot" }, { name: "tilt_pivot", parent: "yaw_pivot" }],
    parts: [
      { mesh: "base", castShadow: true },
      { mesh: "yoke", group: "yaw_pivot" },
      { mesh: "panel", group: "tilt_pivot", castShadow: true },
      lamps,
    ],
    instances: [],
  },
  sun_fan: {
    groups: [{ name: "yaw_pivot" }, { name: "tilt_pivot", parent: "yaw_pivot" }],
    parts: [
      { mesh: "base", castShadow: true },
      { mesh: "yoke", group: "yaw_pivot" },
      { mesh: "hub", group: "tilt_pivot" },
      lamps,
    ],
    instances: [{ mesh: "blade", anchor: "blade_pivot_0", prefix: "blade_pivot_", group: "tilt_pivot" }],
  },
  heliostat: {
    groups: [{ name: "yaw_pivot" }, { name: "tilt_pivot", parent: "yaw_pivot" }],
    parts: [
      { mesh: "base", castShadow: true },
      { mesh: "yoke", group: "yaw_pivot", castShadow: true },
      { mesh: "frame", group: "tilt_pivot", castShadow: true },
      { mesh: "mirror", kind: "mirror", group: "tilt_pivot" },
      lamps,
    ],
    instances: [],
  },
  night_cell: {
    groups: [{ name: "charge_pivot" }],
    parts: [{ mesh: "body", castShadow: true }, { mesh: "charge_bar", kind: "charge", group: "charge_pivot" }, lamps],
    instances: [],
  },
  power_pole: {
    groups: [{ name: "emitter_pivot" }],
    parts: [{ mesh: "body", castShadow: true }, { mesh: "emit", kind: "glow", group: "emitter_pivot" }, lamps],
    instances: [],
  },
};

export interface ProductionTemplate {
  readonly name: string;
  readonly geometry: BufferGeometry;
  readonly material: Material;
  /** The piece pivot the geometry is baked relative to, in GLB frame (subtract it from `anchors` to get piece-local frames). */
  readonly origin: Vector3;
}

export interface ProductionKit {
  readonly id: ProductionKitId;
  readonly root: Group;
  /** Every pivot, group, anchor and placed part by node name. */
  readonly nodes: ReadonlyMap<string, Object3D>;
  /** Template pieces (rail pieces, cargo) to instance by consumers; empty for placed machines. */
  readonly templates: ReadonlyMap<string, ProductionTemplate>;
  /** World positions (GLB frame) of every empty, by name. */
  readonly anchors: ReadonlyMap<string, Vector3>;
  /** Instanced template groups per mesh name (sun_fan blades: rotate each about Z to open). */
  readonly instanced: Readonly<Record<string, readonly Group[]>>;
  readonly meshes: readonly Mesh[];
  readonly materials: readonly Material[];
  /** Work lamps and status lights (lens emissive on or off). */
  setLamps(on: boolean): void;
  /** Emitter strips / rings (glow material, teal): 0..PRODUCTION_GLOW_MAX. */
  setGlow(intensity: number): void;
  /** Kiln window / sinterer die edge (fire material, orange): 0..PRODUCTION_GLOW_MAX. */
  setFire(intensity: number): void;
  /** Remote Assay readout window (gold). */
  setScreen(intensity: number): void;
  /** Night Cell bar: scales `charge_pivot` Y (hidden at 0) and sets its emissive; no-op on other kits. */
  setCharge(fraction: number): void;
  dispose(): void;
}

function worldOf(o: Object3D): Vector3 {
  return new Vector3().setFromMatrixPosition(o.matrixWorld);
}

function emissive(hex: number, roughness: number): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ vertexColors: true, roughness, metalness: 0.0 });
  m.emissive.setHex(hex);
  m.emissiveIntensity = 0;
  return m;
}

const clampGlow = (x: number): number => Math.min(PRODUCTION_GLOW_MAX, Math.max(0, x));

/** Builds a kit from a parsed glTF scene by its spec. Throws on a missing node (the GLB and the spec drifted). */
export function productionKitFromScene(id: ProductionKitId, scene: Object3D): ProductionKit {
  const spec = PRODUCTION_KIT_SPECS[id];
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
  const lens = emissive(0xb09a50, 0.25);
  const glow = emissive(0x2fe0d0, 0.4);
  const fire = emissive(0xff5a14, 0.3);
  const screen = emissive(0xffd36a, 0.3);
  const charge = emissive(0x38e0b0, 0.4);
  const glass = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.08, metalness: 0.0 });
  glass.transparent = true;
  glass.opacity = 0.34;
  glass.depthWrite = false;
  const mirror = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.12, metalness: 0.92 });
  const gloss = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.16, metalness: 0.1 });
  const materials: Readonly<Record<MaterialKind, MeshStandardNodeMaterial>> = {
    body,
    lens,
    glass,
    glow,
    fire,
    screen,
    charge,
    mirror,
    gloss,
  };

  const root = new Group();
  root.name = `${id}_root`;
  const nodes = new Map<string, Object3D>();
  const worldPos = new Map<string, Vector3>();
  const meshes: Mesh[] = [];
  const instanced: Record<string, Group[]> = {};
  const templates = new Map<string, ProductionTemplate>();
  const anchors = new Map<string, Vector3>();
  for (const e of empties) anchors.set(e.name, worldOf(e));

  const parentOf = (groupName: string | undefined): { node: Object3D; at: Vector3 } => {
    if (groupName === undefined) return { node: root, at: new Vector3() };
    const node = nodes.get(groupName);
    const at = worldPos.get(groupName);
    if (node === undefined || at === undefined) throw new Error(`${id}: group "${groupName}" missing`);
    return { node, at };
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

  for (const g of spec.groups) addNode(g.name, parentOf(g.parent), worldOf(need(g.name)));

  const makeGeometry = (name: string, offset: Vector3): BufferGeometry => {
    const node = need(`${name}_LOD0`) as Mesh;
    return bakeGeometry(node.geometry, node.matrixWorld, offset);
  };

  for (const part of spec.parts) {
    const material = materials[part.kind ?? "body"];
    if (part.template !== undefined) {
      const origin = worldOf(need(part.template.at));
      templates.set(part.mesh, { name: part.mesh, geometry: makeGeometry(part.mesh, origin), material, origin });
      continue;
    }
    const parent = parentOf(part.group);
    const mesh = new Mesh(makeGeometry(part.mesh, parent.at), material);
    mesh.name = part.mesh;
    mesh.castShadow = part.castShadow === true;
    mesh.receiveShadow = part.kind !== "glass";
    parent.node.add(mesh);
    nodes.set(part.mesh, mesh);
    meshes.push(mesh);
  }

  const consumed = new Set<string>(spec.groups.map((g) => g.name));
  for (const part of spec.parts) if (part.template !== undefined) consumed.add(part.template.at);
  for (const inst of spec.instances) {
    const template = makeGeometry(inst.mesh, worldOf(need(inst.anchor)));
    const list = (instanced[inst.mesh] ??= []);
    const pivots = empties.filter((o) => o.name.startsWith(inst.prefix)).sort((a, b) => (a.name < b.name ? -1 : 1));
    if (pivots.length === 0) throw new Error(`${id}: no pivots for "${inst.mesh}"`);
    for (const pivot of pivots) {
      consumed.add(pivot.name);
      const group = addNode(pivot.name, parentOf(inst.group), worldOf(pivot));
      const mesh = new Mesh(template, body);
      mesh.name = `${inst.mesh}:${pivot.name}`;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      group.add(mesh);
      meshes.push(mesh);
      list.push(group);
    }
  }

  for (const empty of empties) {
    if (consumed.has(empty.name)) continue;
    addNode(empty.name, parentOf(undefined), worldOf(empty));
  }

  const chargeNode = nodes.get("charge_pivot");
  const geometries = new Set<BufferGeometry>([
    ...meshes.map((m) => m.geometry),
    ...[...templates.values()].map((t) => t.geometry),
  ]);
  return {
    id,
    root,
    nodes,
    templates,
    anchors,
    instanced,
    meshes,
    materials: Object.values(materials),
    setLamps(on) {
      lens.emissiveIntensity = on ? 1.6 : 0;
    },
    setGlow(intensity) {
      glow.emissiveIntensity = clampGlow(intensity);
    },
    setFire(intensity) {
      fire.emissiveIntensity = clampGlow(intensity);
    },
    setScreen(intensity) {
      screen.emissiveIntensity = clampGlow(intensity);
    },
    setCharge(fraction) {
      if (chargeNode === undefined) return;
      const f = Math.min(1, Math.max(0, fraction));
      chargeNode.visible = f > 0.001;
      chargeNode.scale.y = Math.max(0.001, f);
      charge.emissiveIntensity = chargeNode.visible ? 0.6 + 0.9 * f : 0;
    },
    dispose() {
      for (const g of geometries) g.dispose();
      for (const m of Object.values(materials)) m.dispose();
    },
  };
}

type Manifest = { assets: Record<string, { file: string } | undefined> };

/** Fetches `<base>manifest.json` once per call; pass the result to several loads to avoid refetching. */
export async function fetchProductionManifest(
  base = PRODUCTION_KIT_BASE_URL,
  fetchFn: typeof fetch = fetch,
): Promise<Manifest> {
  const response = await fetchFn(`${base}manifest.json`, { cache: "no-cache" });
  if (!response.ok) throw new Error(`production manifest: HTTP ${response.status}`);
  return (await response.json()) as Manifest;
}

/** Fetches, parses (meshopt) and builds one kit. Rejects on any failure; see `tryLoadProductionKit`. */
export async function loadProductionKit(
  id: ProductionKitId,
  options: { readonly base?: string; readonly fetchFn?: typeof fetch; readonly manifest?: Manifest } = {},
): Promise<ProductionKit> {
  const base = options.base ?? PRODUCTION_KIT_BASE_URL;
  const fetchFn = options.fetchFn ?? fetch;
  const [{ GLTFLoader }, { MeshoptDecoder }, manifest] = await Promise.all([
    import("three/addons/loaders/GLTFLoader.js"),
    import("three/addons/libs/meshopt_decoder.module.js"),
    options.manifest ?? fetchProductionManifest(base, fetchFn),
  ]);
  const entry = manifest.assets[id];
  if (entry === undefined || !/^[\w.-]+\.glb$/.test(entry.file)) throw new Error(`production manifest: no "${id}"`);
  const response = await fetchFn(`${base}${entry.file}`);
  if (!response.ok) throw new Error(`${entry.file}: HTTP ${response.status}`);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(await response.arrayBuffer(), base);
  const kit = productionKitFromScene(id, gltf.scene);
  gltf.scene.traverse((node) => {
    const m = (node as { material?: { dispose(): void } }).material;
    m?.dispose();
    (node as { geometry?: BufferGeometry }).geometry?.dispose();
  });
  return kit;
}

/** Optional-kit load: resolves null when the asset is absent or broken so the caller keeps its stand-in. */
export async function tryLoadProductionKit(
  id: ProductionKitId,
  options?: Parameters<typeof loadProductionKit>[1],
): Promise<ProductionKit | null> {
  try {
    return await loadProductionKit(id, options);
  } catch (error) {
    console.warn(`[production] ${id} kit unavailable`, error);
    return null;
  }
}
