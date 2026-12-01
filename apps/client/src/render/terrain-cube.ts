// Terrain height-cube size, chosen ONCE at startup from device capability (M4-02). No runtime switching: the cube feeds
// the terrain mesh, the GPU height texture and the Solo sim's ground, so it is fixed for the whole session.
//
//   1024 (7.9 MB, ~3 m texels): the shipped cube, default on WebGPU-capable machines with enough memory.
//   256  (0.6 MB, ~12 m texels): WebGL2 backend (Tier C), no `navigator.gpu`, under 4 GB device memory or 2 cores or
//        fewer: a tenth of the download, the decode and the texture memory.
//
// `?cube=256|1024` overrides (QA, A/B captures). Pure decision, no DOM access: the caller passes the signals.

export const TERRAIN_CUBE_SIZES = [256, 1024] as const;
export type TerrainCubeSize = (typeof TERRAIN_CUBE_SIZES)[number];

export interface TerrainCubeSignals {
  /** `location.search` (`?cube=` override, `?backend=webgl2`). */
  readonly search: string;
  /** `"gpu" in navigator` (WebGPU API exposed). */
  readonly hasWebGpu: boolean;
  /** `navigator.deviceMemory` in GB (Chromium only; rounded down, capped at 8), or null. */
  readonly deviceMemoryGb: number | null;
  /** `navigator.hardwareConcurrency`, or null. */
  readonly cores: number | null;
}

export interface TerrainCubeChoice {
  readonly size: TerrainCubeSize;
  readonly reason: "override" | "webgl2" | "no-webgpu" | "low-memory" | "few-cores" | "capable";
}

/** Below this device memory (GB) the small cube is used. */
export const TERRAIN_CUBE_MIN_MEMORY_GB = 4;
/** At or below this core count the small cube is used. */
export const TERRAIN_CUBE_MAX_WEAK_CORES = 2;

export function chooseTerrainCube(signals: TerrainCubeSignals): TerrainCubeChoice {
  const params = new URLSearchParams(signals.search);
  const override = (params.get("cube") ?? "").trim();
  if (override === "256" || override === "1024")
    return { size: Number(override) as TerrainCubeSize, reason: "override" };
  if ((params.get("backend") ?? "").trim().toLowerCase() === "webgl2") return { size: 256, reason: "webgl2" };
  if (!signals.hasWebGpu) return { size: 256, reason: "no-webgpu" };
  if (signals.deviceMemoryGb !== null && signals.deviceMemoryGb < TERRAIN_CUBE_MIN_MEMORY_GB)
    return { size: 256, reason: "low-memory" };
  if (signals.cores !== null && signals.cores <= TERRAIN_CUBE_MAX_WEAK_CORES) return { size: 256, reason: "few-cores" };
  return { size: 1024, reason: "capable" };
}

/** Reads the signals from a browser `navigator` (missing fields become null). */
export function readTerrainCubeSignals(nav: Navigator | undefined, search: string): TerrainCubeSignals {
  const n = nav as (Navigator & { deviceMemory?: unknown; gpu?: unknown }) | undefined;
  const memory = n?.deviceMemory;
  const cores = n?.hardwareConcurrency;
  return {
    search,
    hasWebGpu: n !== undefined && n.gpu !== undefined && n.gpu !== null,
    deviceMemoryGb: typeof memory === "number" && Number.isFinite(memory) ? memory : null,
    cores: typeof cores === "number" && Number.isFinite(cores) && cores > 0 ? cores : null,
  };
}

/** One log line for the startup choice. */
export function describeTerrainCube(choice: TerrainCubeChoice, signals: TerrainCubeSignals): string {
  return (
    `[terrain] cube=${String(choice.size)} reason=${choice.reason} webgpu=${String(signals.hasWebGpu)}` +
    ` memoryGb=${String(signals.deviceMemoryGb ?? "?")} cores=${String(signals.cores ?? "?")}`
  );
}
