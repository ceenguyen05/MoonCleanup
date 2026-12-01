import { createContext, useContext, useSyncExternalStore } from "react";
import { createPhotoPortHandle, type PhotoPortHandle, type PhotoUiState } from "./photo-port";

const DEFAULT_HANDLE = createPhotoPortHandle();

export const PhotoPortContext = createContext<PhotoPortHandle>(DEFAULT_HANDLE);

export function usePhotoPort(): PhotoPortHandle {
  return useContext(PhotoPortContext);
}

export function usePhotoAvailable(): boolean {
  const port = usePhotoPort();
  return useSyncExternalStore(port.subscribeAvailable, port.available, port.available);
}

export function usePhoto<T>(selector: (state: PhotoUiState) => T): T {
  const port = usePhotoPort();
  return useSyncExternalStore(
    port.subscribe,
    () => selector(port.getState()),
    () => selector(port.getState()),
  );
}
