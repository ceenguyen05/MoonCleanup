// Adapter from `PhotoApi` to the UI's `PhotoUiPort` (ui/photo/photo-port.ts), bound by the composition root through
// `uiModule.photoPort.bind(createPhotoUiAdapter(api))`. Type-only import: the photo module never loads UI code.

import type { PhotoUiPort, PhotoUiState } from "../ui/photo/photo-port";
import type { PhotoApi, PhotoState } from "./photo-api";

export function createPhotoUiAdapter(api: PhotoApi): PhotoUiPort {
  // The UI reads the snapshot with useSyncExternalStore: the object must be stable until something changes.
  let source: PhotoState | null = null;
  let view: PhotoUiState | null = null;
  const getState = (): PhotoUiState => {
    const s = api.getState();
    if (s !== source || view === null) {
      source = s;
      view = {
        active: s.active,
        hideHud: s.hideHud,
        grid: s.grid,
        filters: s.filters,
        filter: s.filter,
        presets: s.presets,
        preset: s.preset,
        busy: s.busy,
        capturedCount: s.capturedCount,
      };
    }
    return view;
  };
  return {
    getState,
    subscribe: api.subscribe,
    setActive: api.setActive,
    setHideHud: api.setHideHud,
    setGrid: api.setGrid,
    setFilter: api.setFilter,
    setPreset: api.setPreset,
    capture: api.capture,
  };
}
