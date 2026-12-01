// Shadow-only body for the own player in first person (M4-05).
//
// In first person the camera sits in the helmet, so the local custodian must never be drawn by the main camera, yet the
// player should still see their own shadow on the ground. Instead of hiding the custodian, its meshes move to the sun's
// cascade layers only (`KEY_CASCADE_LAYER_BASE + i`, see sun-rig.ts): every cascade shadow camera renders layer 0 plus its
// own layer, the main camera (and every RenderPipeline pass on it) renders layer 0 only. Groups and LODs keep layer 0 so
// the main walk still reaches the meshes below them; only the meshes fail the main camera's layer test.
//
// Cost: the body's draws in the cascades that overlap it (third person pays the same), at a coarser LOD level (the main
// camera would pick level 0 from inside the helmet; the shadow map cannot resolve that detail). Toggling is cold.

import type { LOD, Object3D } from "three/webgpu";
import { KEY_CASCADE_LAYER_BASE } from "../../lighting/sun-rig";

/** Most cascades any preset builds (Ultra: 4). */
const MAX_CASCADES = 4;

/** Layer mask of a shadow-only caster: the sun cascade layers, nothing the main camera renders. */
export const SHADOW_ONLY_LAYER_MASK = ((1 << MAX_CASCADES) - 1) << KEY_CASCADE_LAYER_BASE;

/** LOD level drawn into the shadow maps while shadow-only. */
export const SHADOW_ONLY_LOD_LEVEL = 1;

const SAVED_MASK_KEY = "mcLayerMaskBeforeShadowOnly";

let toggleOn = false;

function toggleMesh(object: Object3D): void {
  const o = object as Object3D & { isMesh?: boolean };
  if (o.isMesh !== true) return;
  const data = o.userData as Record<string, unknown>;
  if (toggleOn) {
    if (typeof data[SAVED_MASK_KEY] !== "number") data[SAVED_MASK_KEY] = o.layers.mask;
    o.layers.mask = SHADOW_ONLY_LAYER_MASK;
  } else {
    const saved = data[SAVED_MASK_KEY];
    if (typeof saved === "number") {
      o.layers.mask = saved;
      delete data[SAVED_MASK_KEY];
    }
  }
}

/**
 * Moves every mesh under `root` to the shadow-only layers (`on`) or back to its previous layers. With `lod`, that LOD
 * is pinned to `SHADOW_ONLY_LOD_LEVEL` while shadow-only (auto update off) and handed back to auto update after.
 * Cold path (call on a first-person toggle, not per frame).
 */
export function setShadowOnly(root: Object3D, on: boolean, lod: LOD | null = null): void {
  toggleOn = on;
  root.traverse(toggleMesh);
  if (lod === null) return;
  if (on) {
    const pinned = Math.min(SHADOW_ONLY_LOD_LEVEL, lod.levels.length - 1);
    lod.autoUpdate = false;
    for (let i = 0; i < lod.levels.length; i++) lod.levels[i]!.object.visible = i === pinned;
  } else {
    lod.autoUpdate = true;
  }
}

/** `true` when `object` is on the shadow-only layers (tests, debug). */
export function isShadowOnly(object: Object3D): boolean {
  return object.layers.mask === SHADOW_ONLY_LAYER_MASK;
}
