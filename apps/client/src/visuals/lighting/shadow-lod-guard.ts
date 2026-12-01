// Shadow passes keep the LOD level the MAIN camera chose (visual QA 2026-11-19, low-sun custodian / tool shadows).
//
// three r187 projects a shadow map with the same scene walk as the main view (`StandardDrawingPipeline`), and that walk
// calls `LOD.update(camera)` on every auto-updating LOD with the SHADOW camera. A CSM cascade camera sits `lightMargin`
// (300 m) up-light of its box, so every LOD in the scene switched to its farthest level for the shadow render:
//   - levels ending in an empty `Object3D` cull level (held tools, `DUSTER_CULL_M` 40 m) cast NO shadow at all;
//   - every other LOD (custodian, outpost kit) cast its coarsest silhouette: blocky, stair-stepped structure shadows
//     next to the full-detail mesh, and a shadow that pops in shape against the lit object;
//   - the main view's hysteresis never held, because the shadow walk flipped the levels back every frame.
// The guard makes `LOD.update` a no-op for cameras flagged with `SHADOW_LOD_CAMERA_KEY`: the main view (projected first
// each frame) has already set the levels, so the shadow draws exactly what the player sees. Cost: no GPU work beyond the
// detail the main view already draws for the same objects; one property read per LOD per shadow walk.
//
// Re-check on every three upgrade (`StandardDrawingPipeline` LOD branch, `LOD.update` signature).

import { LOD, type Camera } from "three/webgpu";

/** `Camera.userData` key: `true` on shadow cameras whose scene walk must not re-select LOD levels. */
export const SHADOW_LOD_CAMERA_KEY = "mcShadowLodCamera";

let installed = false;

/** Installs the guard once (idempotent). */
export function installShadowLodGuard(): void {
  if (installed) return;
  installed = true;
  const base = LOD.prototype.update;
  LOD.prototype.update = function guardedUpdate(this: LOD, camera: Camera): void {
    if (camera.userData[SHADOW_LOD_CAMERA_KEY] === true) return;
    base.call(this, camera);
  };
}

/** Flags `camera` as a shadow camera for the guard. */
export function markShadowLodCamera(camera: Camera): void {
  if (camera.userData[SHADOW_LOD_CAMERA_KEY] !== true) camera.userData[SHADOW_LOD_CAMERA_KEY] = true;
}
