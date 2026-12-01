import {
  LOD,
  LoadingManager,
  Mesh,
  MeshLambertNodeMaterial,
  MeshPhysicalMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  Texture,
  type Material,
  type Object3D,
  type WebGPURenderer,
} from "three/webgpu";
import { diffuseColor, materialColor, materialEmissive, mix, normalWorld, smoothstep, vec3 } from "three/tsl";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { GameKTX2Loader } from "../game-ktx2-loader";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

/** Kit part 1 (M1-W5-T03): boreal_hero_kit, carries the shared Brightside trim material and KTX2 textures. */
export const HERO_PIECES = ["assay_counter", "receiving_gate", "dump_plate", "flood_mast"] as const;
/** Kit part 2 (M1-W6-T05): boreal_service_kit, same trim UV layout, no textures (re-uses the hero material). */
export const SERVICE_PIECES = ["requisitions_desk", "ops_console"] as const;
export const OUTPOST_PIECES = [...HERO_PIECES, ...SERVICE_PIECES] as const;
export type OutpostPiece = (typeof OUTPOST_PIECES)[number] | "boreal_hab_module";

/**
 * Railshot launcher (VM-10): boreal_railshot GLB node names (assets/models/outpost/boreal_railshot.py). One hierarchy,
 * pivot = launcher foot, +X = launch heading, +Y up. `rail` is inclined 20 deg about +Z with its origin 1 m above the
 * foot; its children live in rail-local space (local +X along the rail). Each named part is an empty holding its meshes
 * `<part>_LOD0..2` (coils: `_LOD0` only); `extractRailshot` wraps them in a three `LOD`. Meshopt quantization bakes
 * offsets/scales into the mesh nodes, so drivers animate the part empties relative to their rest transforms.
 */
export const RAILSHOT_NODES = {
  root: "railshot",
  base: "railshot_base",
  loader: "railshot_loader",
  rail: "railshot_rail",
  breech: "railshot_breech",
  cradle: "railshot_cradle",
  muzzle: "railshot_muzzle",
  muzzleTip: "railshot_muzzle_tip",
  vent: "railshot_vent",
  /** `railshot_coil_00` .. `railshot_coil_11` (children of `rail`, at s = 3 + i * 54 / 11). */
  coilPrefix: "railshot_coil_",
} as const;
export const RAILSHOT_COIL_COUNT = 12;
/** Material of the coil glow bands (kept; every other Railshot mesh gets the shared hero trim material). */
export const RAILSHOT_COIL_MATERIAL = "railshot_coil_glow";
export const railshotCoilName = (i: number): string => `${RAILSHOT_NODES.coilPrefix}${i < 10 ? "0" : ""}${i}`;

/** The outpost kit: LOD pieces by name, plus the optional Railshot hierarchy (absent if its GLB is not shipped). */
export interface OutpostKit extends ReadonlyMap<OutpostPiece, readonly Object3D[]> {
  readonly railshot?: Object3D | null | undefined;
}

/** Keep export transforms, including meshopt quantization transforms, on every clone. */
export function extractOutpostKit(
  scene: Object3D,
  pieces: readonly OutpostPiece[] = OUTPOST_PIECES,
  into: Map<OutpostPiece, Object3D[]> = new Map(),
): Map<OutpostPiece, Object3D[]> {
  scene.updateMatrixWorld(true);
  const kit = into;
  for (const piece of pieces) {
    const levels: Object3D[] = [];
    for (let level = 0; level < 3; level++) {
      const source = scene.getObjectByName(`${piece}_LOD${level}`);
      if (!source) throw new Error(`Outpost kit missing ${piece}_LOD${level}`);
      const clone = source.clone(true);
      clone.matrix.copy(source.matrixWorld);
      clone.matrix.decompose(clone.position, clone.quaternion, clone.scale);
      clone.traverse((node) => {
        if (node instanceof Mesh) node.castShadow = node.receiveShadow = true;
      });
      levels.push(clone);
    }
    kit.set(piece, levels);
  }
  return kit;
}

/**
 * Points every service-kit mesh at the hero kit's trim material (same trim sheet v1 UV layout), so the whole outpost
 * is one material and one texture set. Disposes the service GLB's placeholder materials.
 */
export function shareHeroMaterial(kit: OutpostKit): void {
  let shared: Material | null = null;
  for (const piece of HERO_PIECES)
    kit.get(piece)?.[0]?.traverse((node) => {
      if (!shared && node instanceof Mesh && !Array.isArray(node.material)) shared = node.material as Material;
    });
  if (!shared) return;
  const target: Material = shared;
  const stale = new Set<Material>();
  for (const piece of SERVICE_PIECES)
    for (const root of kit.get(piece) ?? [])
      root.traverse((node) => {
        if (!(node instanceof Mesh)) return;
        for (const material of Array.isArray(node.material) ? node.material : [node.material])
          if (material !== target) stale.add(material as Material);
        node.material = target;
      });
  for (const material of stale) material.dispose();
}

/** The hero kit's trim material (first hero mesh), or null. */
function heroMaterial(kit: OutpostKit): Material | null {
  let shared: Material | null = null;
  for (const piece of HERO_PIECES)
    kit.get(piece)?.[0]?.traverse((node) => {
      if (!shared && node instanceof Mesh && !Array.isArray(node.material)) shared = node.material as Material;
    });
  return shared;
}

/** Camera distances (m) at which the Railshot parts switch to LOD1 / LOD2 (the base and rail measure from the foot). */
export const RAILSHOT_LOD_DISTANCES = [0, 60, 150] as const;

/** Moves every part's `<part>_LOD0..2` mesh children into one auto-updating `LOD` (`<part>_lod`) under the part. */
function wrapRailshotLods(root: Object3D): void {
  const holders: Object3D[] = [];
  root.traverse((node) => {
    if (node.getObjectByName(`${node.name}_LOD1`)?.parent === node) holders.push(node);
  });
  for (const holder of holders) {
    const lod = new LOD();
    lod.name = `${holder.name}_lod`;
    RAILSHOT_LOD_DISTANCES.forEach((distance, level) => {
      const mesh = holder.getObjectByName(`${holder.name}_LOD${level}`);
      if (mesh && mesh.parent === holder) lod.addLevel(mesh, distance, 0.1);
    });
    holder.add(lod);
  }
}

/**
 * Detaches the Railshot hierarchy from its glTF scene, points every non-coil mesh at the hero trim material (disposing
 * the placeholder), sets shadow flags (coils: no shadows) and wraps each part's LOD meshes in a `LOD`. Throws if the
 * root node is missing.
 */
export function extractRailshot(scene: Object3D, kit: OutpostKit): Object3D {
  scene.updateMatrixWorld(true);
  const root = scene.getObjectByName(RAILSHOT_NODES.root);
  if (!root) throw new Error(`Railshot GLB missing ${RAILSHOT_NODES.root}`);
  root.removeFromParent();
  const target = heroMaterial(kit);
  const stale = new Set<Material>();
  root.traverse((node) => {
    if (!(node instanceof Mesh) || Array.isArray(node.material)) return;
    const material = node.material as Material;
    const coil = material.name === RAILSHOT_COIL_MATERIAL;
    node.castShadow = node.receiveShadow = !coil;
    if (coil || !target || material === target) return;
    stale.add(material);
    node.material = target;
  });
  for (const material of stale) material.dispose();
  wrapRailshotLods(root);
  return root;
}

/**
 * Outpost look tuning (map/visual pass 2026-11-20), applied to the loaded trim materials: lamps, windows and scanner
 * bores brighter (they read at distance and over bloom at night), a thin warm regolith film on up-facing surfaces (roofs,
 * ledges, decks) so the buildings sit in the dust instead of looking freshly unboxed, a touch more roughness.
 */
export const OUTPOST_LOOK = {
  emissiveGain: 1.8,
  /** Strength of the dust film on fully up-facing surfaces (0 = none). */
  dust: 0.3,
  dustTint: [0.74, 0.66, 0.56],
  /** normalWorld.y range over which the film fades in. */
  dustFrom: 0.55,
  dustTo: 0.95,
  roughnessAdd: 0.04,
} as const;

const COPIED_KEYS = [
  "name",
  "color",
  "map",
  "normalMap",
  "normalMapType",
  "roughness",
  "roughnessMap",
  "metalness",
  "metalnessMap",
  "emissive",
  "emissiveMap",
  "emissiveIntensity",
  "aoMap",
  "aoMapIntensity",
  "alphaMap",
  "vertexColors",
  "side",
  "transparent",
  "opacity",
  "alphaTest",
  "envMapIntensity",
  "flatShading",
  "depthWrite",
] as const;

/** MeshPhysicalMaterial properties (glTF KHR_materials_* extensions) carried over to a MeshPhysicalNodeMaterial copy. */
const PHYSICAL_KEYS = [
  "clearcoat",
  "clearcoatMap",
  "clearcoatRoughness",
  "clearcoatRoughnessMap",
  "clearcoatNormalMap",
  "ior",
  "iridescence",
  "iridescenceMap",
  "iridescenceIOR",
  "iridescenceThicknessMap",
  "sheen",
  "sheenColor",
  "sheenColorMap",
  "sheenRoughness",
  "sheenRoughnessMap",
  "transmission",
  "transmissionMap",
  "thickness",
  "thicknessMap",
  "attenuationDistance",
  "attenuationColor",
  "specularIntensity",
  "specularIntensityMap",
  "specularColor",
  "specularColorMap",
  "anisotropy",
  "anisotropyRotation",
  "anisotropyMap",
  "dispersion",
] as const;

/** Keys the Low preset's Lambert twin carries (no normal / roughness / metalness / AO maps, no specular lobe). */
const LITE_KEYS = [
  "name",
  "color",
  "map",
  "emissive",
  "emissiveMap",
  "alphaMap",
  "vertexColors",
  "side",
  "transparent",
  "opacity",
  "alphaTest",
  "flatShading",
  "depthWrite",
] as const;

/** `userData` key: the lite (Low preset) twin of a look-tuned outpost material, and back. */
export const OUTPOST_LITE_KEY = "mcOutpostLite";
export const OUTPOST_FULL_KEY = "mcOutpostFull";

/** The OUTPOST_LOOK dust film on up-facing surfaces, as a colour node. */
function filmColorNode() {
  const L = OUTPOST_LOOK;
  const film = smoothstep(L.dustFrom, L.dustTo, normalWorld.y).mul(L.dust);
  return materialColor.mul(mix(vec3(1, 1, 1), vec3(L.dustTint[0], L.dustTint[1], L.dustTint[2]), film));
}

/**
 * A node-material copy of a glTF standard (or physical) material with the OUTPOST_LOOK film and emissive gain. A
 * `MeshPhysicalMaterial` source (it passes `instanceof MeshStandardMaterial`) becomes a `MeshPhysicalNodeMaterial` with its
 * physical properties and maps (they used to be dropped, and their textures leaked).
 */
export function lookTunedMaterial(src: MeshStandardMaterial): MeshStandardNodeMaterial {
  const physical = src instanceof MeshPhysicalMaterial;
  const m = physical ? new MeshPhysicalNodeMaterial() : new MeshStandardNodeMaterial();
  const values: Record<string, unknown> = {};
  const from = src as unknown as Record<string, unknown>;
  for (const key of COPIED_KEYS) if (from[key] !== undefined && from[key] !== null) values[key] = from[key];
  if (physical)
    for (const key of PHYSICAL_KEYS) if (from[key] !== undefined && from[key] !== null) values[key] = from[key];
  m.setValues(values);
  m.normalScale.copy(src.normalScale);
  if (physical) {
    const p = src as MeshPhysicalMaterial;
    const q = m as MeshPhysicalNodeMaterial;
    q.clearcoatNormalScale.copy(p.clearcoatNormalScale);
    q.iridescenceThicknessRange = [p.iridescenceThicknessRange[0], p.iridescenceThicknessRange[1]];
  }
  m.userData = { ...src.userData };
  m.emissiveIntensity = src.emissiveIntensity * OUTPOST_LOOK.emissiveGain;
  m.roughness = Math.min(1, src.roughness + OUTPOST_LOOK.roughnessAdd);
  m.colorNode = filmColorNode();
  return m;
}

/**
 * The Low preset's twin of `lookTunedMaterial(src)`: Lambert (diffuse only: no GGX lobe per light, no normal / ORM maps),
 * same albedo map, vertex AO, emissive and dust film. The albedo is scaled to the standard material's diffuse plus its
 * mean rough-specular share, so the buildings keep their brightness.
 */
export function liteTunedMaterial(src: MeshStandardMaterial): MeshLambertNodeMaterial {
  const m = new MeshLambertNodeMaterial();
  const values: Record<string, unknown> = {};
  const from = src as unknown as Record<string, unknown>;
  for (const key of LITE_KEYS) if (from[key] !== undefined && from[key] !== null) values[key] = from[key];
  m.setValues(values);
  m.color.copy(src.color).multiplyScalar(1 - 0.75 * src.metalness);
  m.userData = { ...src.userData };
  m.emissiveIntensity = src.emissiveIntensity * OUTPOST_LOOK.emissiveGain;
  m.colorNode = filmColorNode();
  return m;
}

/** Light of CleanUp Crew HQ on the kit pieces standing in it (display units per unit albedo): the hall's own light is baked. */
export const HALL_LIFT = [0.46, 0.43, 0.38] as const;

/**
 * The interior twin of a look-tuned kit material (and of its lite twin, linked the same way): the same maps and nodes plus
 * the hall's light as emission, so the Assay Counter and the shop counters sit in the room at noon and at night without
 * lamps. Textures stay shared with (and owned by) the kit; the caller disposes the twins.
 */
export function interiorTwin(source: Material): Material {
  // Cloned without the twin links: `copy` would carry userData through JSON.
  const lifted = (m: Material): Material => {
    const data = m.userData;
    m.userData = {};
    const twin = m.clone();
    m.userData = data;
    if (twin instanceof MeshStandardNodeMaterial || twin instanceof MeshLambertNodeMaterial)
      twin.emissiveNode = materialEmissive.add(diffuseColor.rgb.mul(vec3(HALL_LIFT[0], HALL_LIFT[1], HALL_LIFT[2])));
    return twin;
  };
  const full = lifted(source);
  const lite = source.userData[OUTPOST_LITE_KEY] as Material | undefined;
  if (lite) {
    const twin = lifted(lite);
    full.userData[OUTPOST_LITE_KEY] = twin;
    twin.userData[OUTPOST_FULL_KEY] = full;
  }
  return full;
}

/** Textures referenced by a material's own properties. */
function texturesOf(material: Material): Set<Texture> {
  const out = new Set<Texture>();
  for (const value of Object.values(material)) if (value instanceof Texture) out.add(value);
  return out;
}

/**
 * Swaps every standard (or physical) material under `roots` (except the Railshot coil glow) for its look-tuned copy,
 * shared, and gives each copy a lite twin for the Low preset (`userData[OUTPOST_LITE_KEY]`; `OutpostView.applyQuality`
 * swaps them). Source textures that neither copy references are disposed with the source material (a physical source's
 * maps used to leak when the copy did not carry them).
 */
export function applyOutpostLook(roots: readonly Object3D[], anisotropy = 1): void {
  const swapped = new Map<Material, Material>();
  for (const root of roots)
    root.traverse((node) => {
      if (!(node instanceof Mesh) || Array.isArray(node.material)) return;
      const material = node.material as Material;
      if (!(material instanceof MeshStandardMaterial) || material.name === RAILSHOT_COIL_MATERIAL) return;
      let tuned = swapped.get(material);
      if (!tuned) {
        // Preserve the compressed atlas detail along receding decks and hull ribs.
        for (const map of [material.map, material.normalMap, material.roughnessMap, material.metalnessMap]) {
          if (map && map.anisotropy < anisotropy) {
            map.anisotropy = anisotropy;
            map.needsUpdate = true;
          }
        }
        tuned = lookTunedMaterial(material);
        const lite = liteTunedMaterial(material);
        tuned.userData[OUTPOST_LITE_KEY] = lite;
        lite.userData[OUTPOST_FULL_KEY] = tuned;
        swapped.set(material, tuned);
      }
      node.material = tuned;
    });
  for (const [old, tuned] of swapped) {
    const kept = texturesOf(tuned);
    const lite = tuned.userData[OUTPOST_LITE_KEY] as Material | undefined;
    if (lite) for (const t of texturesOf(lite)) kept.add(t);
    for (const t of texturesOf(old)) if (!kept.has(t)) t.dispose();
    old.dispose();
  }
}

/** Disposes shared GPU resources exactly once, including textures from the glTF materials. */
export function disposeOutpostKit(kit: OutpostKit): void {
  const resources = new Set<{ dispose(): void }>();
  const roots: Object3D[] = [];
  for (const levels of kit.values()) roots.push(...levels);
  if (kit.railshot) roots.push(kit.railshot);
  for (const root of roots)
    root.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      resources.add(node.geometry);
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        // Both twins (full / lite), whichever one the mesh holds now.
        const twin = (material.userData[OUTPOST_LITE_KEY] ?? material.userData[OUTPOST_FULL_KEY]) as
          Material | undefined;
        for (const m of twin ? [material, twin] : [material]) {
          resources.add(m);
          for (const t of texturesOf(m)) resources.add(t);
        }
      }
    });
  for (const resource of resources) resource.dispose();
}

/** Call only after renderer.init(). Vite emits the installed three revision's transcoder as local assets. */
export async function loadOutpostKit(renderer: WebGPURenderer, base = "/assets/outpost/"): Promise<OutpostKit> {
  const manager = new LoadingManager();
  const ktx = new GameKTX2Loader(manager).setWorkerLimit(2).detectSupport(renderer);
  const loader = new GLTFLoader(manager).setKTX2Loader(ktx).setMeshoptDecoder(MeshoptDecoder);
  try {
    const response = await fetch(`${base}manifest.json`, { cache: "no-cache" });
    if (!response.ok) throw new Error(`outpost manifest: HTTP ${response.status}`);
    const manifest = (await response.json()) as { assets: Record<string, { file: string }> };
    const fileOf = (id: string): string => {
      const file = manifest.assets[id]?.file;
      if (!file || !/^[\w.-]+\.glb$/.test(file)) throw new Error(`outpost manifest: invalid ${id} file`);
      return file;
    };
    // The Railshot is optional: a missing manifest entry or a failed load leaves the machine stand-in in place.
    const railshotFile = manifest.assets["boreal_railshot"] ? fileOf("boreal_railshot") : null;
    const [hero, service, railshot, habitat] = await Promise.all([
      loader.loadAsync(`${base}${fileOf("boreal_hero_kit")}`),
      loader.loadAsync(`${base}${fileOf("boreal_service_kit")}`),
      railshotFile
        ? loader.loadAsync(`${base}${railshotFile}`).catch((error: unknown) => {
            console.warn("[outpost] Railshot GLB failed to load; using the stand-in", error);
            return null;
          })
        : Promise.resolve(null),
      manifest.assets["boreal_hab_module"]
        ? loader.loadAsync(`${base}${fileOf("boreal_hab_module")}`).catch((error: unknown) => {
            console.warn("[outpost] Habitat GLB failed to load", error);
            return null;
          })
        : Promise.resolve(null),
    ]);
    const kit = extractOutpostKit(hero.scene, HERO_PIECES);
    extractOutpostKit(service.scene, SERVICE_PIECES, kit);
    shareHeroMaterial(kit);
    if (habitat) {
      // The v0 trim atlas devotes the upper quarter of glTF UV space to the
      // hull panels. Paint those panels while preserving the baked vertex AO,
      // ivory hatch surround, metal ribs, portholes and emissive fixtures.
      habitat.scene.traverse((node) => {
        if (!(node instanceof Mesh)) return;
        const uv = node.geometry.getAttribute("uv");
        const color = node.geometry.getAttribute("color");
        if (!uv || !color) return;
        for (let i = 0; i < color.count; i++) {
          if (uv.getY(i) < 0.75) continue;
          color.setXYZ(i, color.getX(i) * 0.09, color.getY(i) * 0.31, color.getZ(i) * 0.36);
        }
        color.needsUpdate = true;
      });
      extractOutpostKit(habitat.scene, ["boreal_hab_module"], kit);
    }
    const result = Object.assign(kit, { railshot: railshot ? extractRailshot(railshot.scene, kit) : null });
    const roots: Object3D[] = [];
    for (const levels of result.values()) roots.push(...levels);
    if (result.railshot) roots.push(result.railshot);
    applyOutpostLook(roots, Math.min(4, renderer.getMaxAnisotropy()));
    return result;
  } finally {
    ktx.dispose();
  }
}
