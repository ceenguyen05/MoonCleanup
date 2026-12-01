// Building piece kits (M2-W8): Deck Plates, Gantries, Rails & Railings (+ Lamp Pylon, banner) and Panels from the asset
// pipeline (`public/assets/building/`, classes buildDecks / buildGantries / buildRails / buildPanels), plus the Assembly Gun.
// Same method as the vehicle kits (`vehicle-kits.ts`): GLTF loader and meshopt decoder are imported on first use, the vertex
// colour palette is read from COLOR_0 (the runtime finish materials - Brushed, Tread, Mesh, Glow, Chevron - replace the neutral
// material), geometry is baked into the asset frame, and a missing kit is not an error (`tryLoadBuildingKit` resolves null).
//
// Each GLB holds many pieces, all modelled around their own origin (game frame: +Y up, +Z forward, +X right). A piece is
// `<name>_LOD0..2` meshes plus `<name>__<anchor>` empties. Palette meaning for finish materials (art-direction 7.3): ivory =
// walking/skin surface (pattern + tint), graphite = frame, steel = hardware, teal = edge/glow strip (emissive in Glow),
// yellow = hazard, glass pane meshes are `<name>_glass`, lamp lenses `<name>_lens`. No UVs: derive planar/triplanar mapping
// from position in the finish material.
//
// Origins: decks stand on y = 0 (plates 0.5 m thick: scale Y by thickness / 0.5 on flat plates only; ramps are not scaled);
// gantry catwalks/landings/bridge have the walking surface at y = 0 (beams hang below), stairs/ladders/posts/spiral stand on
// y = 0 at their low end; handrails, panels, pylon and banner stand on y = 0. Pieces with their own pivot (swing gate leaf,
// banner cloth) are baked relative to that pivot: place the mesh at `pivot` and rotate (leaf, about +Y) or wave it (cloth,
// per-vertex `hang` 0 at the pivot .. 1 at the far end).

import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  MeshStandardNodeMaterial,
  Vector3,
  type Material,
  type Object3D,
} from "three/webgpu";
import { bakeGeometry } from "../vehicles/trundle-glb";

export const BUILDING_KIT_BASE_URL = "/assets/building/";
export const BUILDING_KIT_IDS = ["building_decks", "building_gantries", "building_rails", "building_panels"] as const;
export type BuildingKitId = (typeof BUILDING_KIT_IDS)[number];
export const ASSEMBLY_GUN_ASSET_ID = "assembly_gun";

/** Thickness the deck plates are modelled at (metres); runtime scale.y = thickness / this. */
export const DECK_MODEL_THICKNESS_M = 0.5;

/** Pieces whose geometry is baked about a pivot empty (name -> anchor, full node `<piece>__<anchor>`). */
const PIVOT_OF: Readonly<Record<string, string>> = {
  handrail_swing_gate_leaf: "handrail_swing_gate__hinge",
  brightside_banner_cloth: "brightside_banner__cloth_pivot",
};

/** Catalogue piece id (`piece.deck_square_2m_t050`) resolved to a kit shape and the Y scale to apply. */
export interface BuildingShape {
  readonly kit: BuildingKitId;
  /** Mesh name in the kit (`<shape>_LOD0..2`). */
  readonly shape: string;
  /** Multiply the instance Y scale by this (deck thickness variants share one shape). */
  readonly scaleY: number;
}

export function buildingKitOfShape(shape: string): BuildingKitId | null {
  if (shape.startsWith("deck_")) return "building_decks";
  if (shape.startsWith("gantry_")) return "building_gantries";
  if (shape.startsWith("handrail_") || shape.startsWith("lamp_pylon") || shape.startsWith("brightside_"))
    return "building_rails";
  if (shape.startsWith("panel_")) return "building_panels";
  return null;
}

/** Maps a `build-pieces.json` structure id to its kit shape; null for pieces without a model here (machines, Glide Rails...). */
export function buildingShapeOf(pieceId: string): BuildingShape | null {
  const bare = pieceId.startsWith("piece.") ? pieceId.slice(6) : pieceId;
  const thick = /^(.*)_t(\d{3})$/.exec(bare);
  const shape = thick?.[1] ?? bare;
  const kit = buildingKitOfShape(shape);
  if (kit === null) return null;
  const isRamp = shape.startsWith("deck_ramp");
  const scaleY = thick !== null && !isRamp ? Number(thick[2]) / 100 / DECK_MODEL_THICKNESS_M : 1;
  return { kit, shape, scaleY };
}

export interface BuildingPiece {
  readonly name: string;
  /** Geometry per detail level (0 = full), asset frame; index 1 and 2 may be missing on a stripped asset. */
  readonly lods: readonly BufferGeometry[];
  /** Optional translucent pane (`<name>_glass`) per detail level. */
  readonly glass: readonly BufferGeometry[];
  /** Pivot position for pivot-baked pieces (swing gate leaf, banner cloth), else null. */
  readonly pivot: Vector3 | null;
  /** `<name>__<anchor>` empties by anchor name (top, a, b, bottom, low, high, hinge, light_anchor ...). */
  readonly anchors: ReadonlyMap<string, Vector3>;
}

export interface BuildingKit {
  readonly id: BuildingKitId;
  readonly pieces: ReadonlyMap<string, BuildingPiece>;
  /** Neutral vertex-colour material for previews and fallbacks (finish materials replace it). */
  readonly neutralMaterial: Material;
  /** Standalone mesh of one piece at a level (shares the geometry; call `dispose` on the kit, not the mesh). */
  makeMesh(name: string, lod?: number): Mesh | null;
  dispose(): void;
}

function addHang(geometry: BufferGeometry): void {
  const pos = geometry.getAttribute("position") as BufferAttribute;
  let depth = 0;
  for (let i = 0; i < pos.count; i++) depth = Math.max(depth, -pos.getY(i));
  const hang = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) hang[i] = depth > 0 ? Math.min(1, Math.max(0, -pos.getY(i) / depth)) : 0;
  geometry.setAttribute("hang", new BufferAttribute(hang, 1));
}

/** Builds a kit from a parsed glTF scene. Throws when the scene has no piece meshes at all. */
export function buildingKitFromScene(id: BuildingKitId, scene: Object3D): BuildingKit {
  scene.updateMatrixWorld(true);
  const meshes = new Map<string, Mesh>();
  const empties = new Map<string, Vector3>();
  scene.traverse((o) => {
    if (o.name === "") return;
    if ((o as Mesh).isMesh) meshes.set(o.name, o as Mesh);
    else if (o.children.length === 0) empties.set(o.name, new Vector3().setFromMatrixPosition(o.matrixWorld));
  });
  const names = new Set<string>();
  for (const key of meshes.keys()) {
    const m = /^(.*)_LOD0$/.exec(key);
    if (m?.[1] !== undefined) names.add(m[1]);
  }
  if (names.size === 0) throw new Error(`${id}: no piece meshes`);

  const lodsOf = (name: string, offset: Vector3, hang: boolean): BufferGeometry[] => {
    const out: BufferGeometry[] = [];
    for (let lod = 0; lod < 3; lod++) {
      const mesh = meshes.get(`${name}_LOD${lod}`);
      if (mesh === undefined) break;
      const g = bakeGeometry(mesh.geometry, mesh.matrixWorld, offset);
      if (hang) addHang(g);
      out.push(g);
    }
    return out;
  };

  const pieces = new Map<string, BuildingPiece>();
  const glassNames = new Set([...names].filter((n) => n.endsWith("_glass")));
  for (const name of names) {
    if (glassNames.has(name)) continue; // attached to its owner below
    const pivotName = PIVOT_OF[name];
    const pivot = pivotName === undefined ? null : (empties.get(pivotName) ?? null);
    const offset = pivot ?? new Vector3();
    const anchors = new Map<string, Vector3>();
    const prefix = `${name}__`;
    for (const [key, at] of empties)
      if (key.startsWith(prefix)) anchors.set(key.slice(prefix.length), at.clone().sub(offset));
    pieces.set(name, {
      name,
      lods: lodsOf(name, offset, name === "brightside_banner_cloth"),
      glass: names.has(`${name}_glass`) ? lodsOf(`${name}_glass`, offset, false) : [],
      pivot: pivot === null ? null : pivot.clone(),
      anchors,
    });
  }

  const neutral = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.1 });
  return {
    id,
    pieces,
    neutralMaterial: neutral,
    makeMesh(name, lod = 0) {
      const piece = pieces.get(name);
      const geometry = piece?.lods[Math.min(lod, (piece?.lods.length ?? 1) - 1)];
      if (geometry === undefined) return null;
      const mesh = new Mesh(geometry, neutral);
      mesh.name = name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    },
    dispose() {
      for (const piece of pieces.values()) {
        for (const g of piece.lods) g.dispose();
        for (const g of piece.glass) g.dispose();
      }
      neutral.dispose();
    },
  };
}

type Manifest = { assets: Record<string, { file: string } | undefined> };

export async function fetchBuildingManifest(
  base = BUILDING_KIT_BASE_URL,
  fetchFn: typeof fetch = fetch,
): Promise<Manifest> {
  const response = await fetchFn(`${base}manifest.json`, { cache: "no-cache" });
  if (!response.ok) throw new Error(`building manifest: HTTP ${response.status}`);
  return (await response.json()) as Manifest;
}

interface LoadOptions {
  readonly base?: string;
  readonly fetchFn?: typeof fetch;
  readonly manifest?: Manifest;
}

async function loadScene(assetId: string, options: LoadOptions): Promise<Object3D> {
  const base = options.base ?? BUILDING_KIT_BASE_URL;
  const fetchFn = options.fetchFn ?? fetch;
  const [{ GLTFLoader }, { MeshoptDecoder }, manifest] = await Promise.all([
    import("three/addons/loaders/GLTFLoader.js"),
    import("three/addons/libs/meshopt_decoder.module.js"),
    options.manifest ?? fetchBuildingManifest(base, fetchFn),
  ]);
  const entry = manifest.assets[assetId];
  if (entry === undefined || !/^[\w.-]+\.glb$/.test(entry.file)) throw new Error(`building manifest: no "${assetId}"`);
  const response = await fetchFn(`${base}${entry.file}`);
  if (!response.ok) throw new Error(`${entry.file}: HTTP ${response.status}`);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  return (await loader.parseAsync(await response.arrayBuffer(), base)).scene;
}

function disposeScene(scene: Object3D): void {
  scene.traverse((node) => {
    const m = (node as { material?: { dispose(): void } }).material;
    m?.dispose();
    (node as { geometry?: BufferGeometry }).geometry?.dispose();
  });
}

/** Fetches, parses (meshopt) and builds one kit. Rejects on any failure; see `tryLoadBuildingKit`. */
export async function loadBuildingKit(id: BuildingKitId, options: LoadOptions = {}): Promise<BuildingKit> {
  const scene = await loadScene(id, options);
  const kit = buildingKitFromScene(id, scene);
  disposeScene(scene);
  return kit;
}

/** Optional-kit load: resolves null when the asset is absent or broken so the caller keeps its stand-in. */
export async function tryLoadBuildingKit(id: BuildingKitId, options?: LoadOptions): Promise<BuildingKit | null> {
  try {
    return await loadBuildingKit(id, options);
  } catch (error) {
    console.warn(`[building] ${id} kit unavailable`, error);
    return null;
  }
}

/** Loads all four structure kits once (one manifest fetch); failed kits are simply absent from the map. */
export async function loadAllBuildingKits(options: LoadOptions = {}): Promise<ReadonlyMap<BuildingKitId, BuildingKit>> {
  const manifest = options.manifest ?? (await fetchBuildingManifest(options.base, options.fetchFn).catch(() => null));
  const out = new Map<BuildingKitId, BuildingKit>();
  if (manifest === null) return out;
  const loaded = await Promise.all(BUILDING_KIT_IDS.map((id) => tryLoadBuildingKit(id, { ...options, manifest })));
  BUILDING_KIT_IDS.forEach((id, i) => {
    const kit = loaded[i];
    if (kit !== null && kit !== undefined) out.set(id, kit);
  });
  return out;
}

/**
 * Assembly Gun hand tool (hold-world frame like the brooms; tool palette slots in COLOR_0, so the caller applies the tool
 * material). Returns the glTF scene root with `assembly_gun_LOD0..2` and the empties `socket_muzzle` (anchor the blueprint
 * cone and placement ghost here) and `socket_offhand`. Null when absent.
 */
export async function tryLoadAssemblyGun(options: LoadOptions = {}): Promise<Group | null> {
  try {
    const scene = await loadScene(ASSEMBLY_GUN_ASSET_ID, options);
    const root = new Group();
    root.name = ASSEMBLY_GUN_ASSET_ID;
    root.add(scene);
    return root;
  } catch (error) {
    console.warn("[building] assembly gun unavailable", error);
    return null;
  }
}
