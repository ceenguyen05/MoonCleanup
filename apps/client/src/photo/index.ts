// Photo mode (M3-W2-T02). Public surface and the one composition hook, `installPhotoMode`.
// Docs: ./README.md. UI contract: `PhotoApi` (photo-api.ts), bound to `uiModule.photoPort`.

import type { ClientModule, ClientModuleId, FrameInfo, ModuleContext, ViewportSize } from "@moon-cleanup/shared";
import type { RenderServices } from "../render";
import { PhotoController, type PhotoControllerOptions } from "./photo-controller";
import type { PhotoApi } from "./photo-api";
import { createPhotoUiAdapter } from "./photo-ui-adapter";
import type { PhotoUiPort } from "../ui/photo/photo-port";

export {
  INITIAL_PHOTO_STATE,
  PHOTO_FILTERS,
  PHOTO_GRIDS,
  PHOTO_PRESETS,
  PhotoApi,
  type PhotoFilter,
  type PhotoGrid,
  type PhotoPreset,
  type PhotoState,
} from "./photo-api";
export { createPhotoUiAdapter } from "./photo-ui-adapter";
export { PhotoController, type PhotoControllerOptions } from "./photo-controller";
export * from "./photo-math";
export { cinematicGrade, dofParams, PHOTO_GRADES, PhotoStages, type PhotoGrade } from "./photo-stage";

/** The UI's late-bound photo port (`PhotoPortHandle.bind`): receives the adapter over the photo API. */
export interface PhotoPortBinder {
  bind(port: PhotoUiPort | null): () => void;
}

export interface InstallPhotoModeOptions<S extends RenderServices> extends Omit<PhotoControllerOptions, "api"> {
  /** The composition root's module map, before it is ordered. `animation` and `ui` entries are wrapped in place. */
  readonly registered: Map<ClientModuleId, ClientModule<S>>;
  /** `uiModule.photoPort`: the UI's late-bound photo port. */
  readonly photoPort?: PhotoPortBinder | null;
}

export interface PhotoModeHandle {
  readonly api: PhotoApi;
  readonly controller: PhotoController;
}

interface Hooks<S extends RenderServices> {
  init?: (ctx: ModuleContext<S>) => void;
  before?: (frame: FrameInfo) => void;
  after?: (frame: FrameInfo) => void;
  dispose?: () => void;
}

function wrap<S extends RenderServices>(inner: ClientModule<S>, hooks: Hooks<S>): ClientModule<S> {
  return {
    id: inner.id,
    async init(ctx) {
      await inner.init(ctx);
      hooks.init?.(ctx);
    },
    update(frame) {
      hooks.before?.(frame);
      inner.update(frame);
      hooks.after?.(frame);
    },
    resize(viewport: ViewportSize) {
      inner.resize?.(viewport);
    },
    dispose() {
      hooks.dispose?.();
      inner.dispose();
    },
  };
}

/**
 * Wires photo mode into the frame without a module id of its own (the ids are fixed): the free camera runs right after
 * `animation` (after gameplay wrote the camera, before visuals / terrain read it) and a pending capture is saved at the
 * start of `ui` (after render presented, in the same task). Call once, after the map is filled and before it is ordered.
 */
export function installPhotoMode<S extends RenderServices>(options: InstallPhotoModeOptions<S>): PhotoModeHandle {
  const { registered, photoPort, ...rest } = options;
  const controller = new PhotoController(rest);
  // Bound only where photo mode can run (a game with player input); elsewhere the UI shows no photo entry.
  const unbind =
    rest.setInputSuspended !== null ? (photoPort?.bind(createPhotoUiAdapter(controller.api)) ?? null) : null;
  const animation = registered.get("animation");
  const ui = registered.get("ui");
  if (animation !== undefined) {
    registered.set(
      "animation",
      wrap(animation, {
        init: (ctx) => {
          controller.attach(ctx);
        },
        after: (frame) => controller.step(frame),
        dispose: () => {
          unbind?.();
          controller.dispose();
        },
      }),
    );
  }
  if (ui !== undefined) registered.set("ui", wrap(ui, { before: () => controller.afterRender() }));
  return { api: controller.api, controller };
}
