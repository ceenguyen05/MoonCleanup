import { describe, expect, it } from "vitest";
import { LOD, Object3D, OrthographicCamera, PerspectiveCamera } from "three/webgpu";
import { installShadowLodGuard, markShadowLodCamera } from "./shadow-lod-guard";

function twoLevel(): { lod: LOD; near: Object3D; far: Object3D } {
  const lod = new LOD();
  const near = new Object3D();
  const far = new Object3D();
  lod.addLevel(near, 0);
  lod.addLevel(far, 40);
  lod.updateMatrixWorld();
  return { lod, near, far };
}

describe("shadow LOD guard", () => {
  installShadowLodGuard();
  installShadowLodGuard(); // idempotent

  it("keeps the main camera's level when a flagged shadow camera walks the scene", () => {
    const { lod, near, far } = twoLevel();
    const main = new PerspectiveCamera();
    main.position.set(0, 0, 3);
    main.updateMatrixWorld();
    lod.update(main);
    expect(near.visible).toBe(true);
    expect(far.visible).toBe(false);

    const shadow = new OrthographicCamera();
    shadow.position.set(0, 300, 0);
    shadow.updateMatrixWorld();
    markShadowLodCamera(shadow);
    lod.update(shadow);
    expect(near.visible).toBe(true);
    expect(far.visible).toBe(false);
  });

  it("still selects by distance for unflagged cameras", () => {
    const { lod, near, far } = twoLevel();
    const cam = new PerspectiveCamera();
    cam.position.set(0, 0, 300);
    cam.updateMatrixWorld();
    lod.update(cam);
    expect(near.visible).toBe(false);
    expect(far.visible).toBe(true);
  });
});
