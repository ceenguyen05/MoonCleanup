// Vehicle kit library of the composition root: loads the authored vehicle GLB kits (carryall, bulldust, behemoth, skiff)
// off the first-frame path, caches them and hands them to the visuals layer. No sim vehicle state is invented here:
// `spawn(id, parent)` mounts a loaded kit in a scene root, `update(dt)` is the hook the vehicle presenter calls each
// frame for mounted kits (lamps / hopper fill are driven through the kit's own setters by that presenter).

import type { Object3D } from "three";
import { VEHICLE_KIT_IDS, tryLoadVehicleKit, type VehicleKit, type VehicleKitId } from "../visuals/vfx/vehicles";

export interface VehicleKitLibrary {
  /** Kit ids that loaded (a missing or broken asset is skipped with a console warning, never fatal). */
  readonly loaded: () => readonly VehicleKitId[];
  /** Cached kit, or null (not loaded yet or unavailable). */
  get(id: VehicleKitId): VehicleKit | null;
  /** Resolves when every kit load attempt has finished. */
  readonly ready: Promise<void>;
  /** Mounts the cached kit under `parent` and marks it live; null when it is not available. One mount per kit. */
  spawn(id: VehicleKitId, parent: Object3D): VehicleKit | null;
  /** Removes a mounted kit from its parent (the kit stays cached). */
  despawn(id: VehicleKitId): void;
  /** Per-frame hook for mounted kits (currently nothing animates on its own). */
  update(dt: number): void;
  dispose(): void;
}

export function createVehicleKitLibrary(
  report: (source: string, error: unknown) => void,
  load: typeof tryLoadVehicleKit = tryLoadVehicleKit,
): VehicleKitLibrary {
  const cache = new Map<VehicleKitId, VehicleKit>();
  const mounted = new Set<VehicleKitId>();
  let disposed = false;
  const ready = Promise.all(
    VEHICLE_KIT_IDS.map(async (id) => {
      try {
        const kit = await load(id);
        if (kit === null) return;
        if (disposed) kit.dispose();
        else cache.set(id, kit);
      } catch (error) {
        report(`vehicle kit ${id}`, error);
      }
    }),
  ).then(() => undefined);
  return {
    loaded: () => [...cache.keys()],
    get: (id) => cache.get(id) ?? null,
    ready,
    spawn(id, parent) {
      const kit = cache.get(id);
      if (kit === undefined || mounted.has(id)) return null;
      parent.add(kit.root);
      mounted.add(id);
      return kit;
    },
    despawn(id) {
      if (!mounted.delete(id)) return;
      cache.get(id)?.root.removeFromParent();
    },
    update() {
      // Mounted kits are static until a presenter drives their spin groups / lamps.
    },
    dispose() {
      disposed = true;
      for (const kit of cache.values()) {
        kit.root.removeFromParent();
        kit.dispose();
      }
      cache.clear();
      mounted.clear();
    },
  };
}
