// Storage capacity and retention policy (M4-09). One source for the server's daily maintenance job and the compact CLI.
// Pure data and one pure function; erasable TypeScript (the CLIs run under Node type stripping).
//
// Real limit: Neon Free is 0.5 GB (512 MiB) of storage per project (neon.com/docs/introduction/plans, checked 2026-11-20);
// the older design docs (data-model.md section 4) budgeted a 1 GB database. The thresholds below are fractions of the REAL
// limit, with the docs' 800 MB figure kept as an upper bound if a larger plan is ever configured:
//   warn      70 % of the limit  (about 358 MiB on Free): log + alert only
//   full      80 % of the limit, never above 800 MB (about 410 MiB on Free): new writes refused (507 STORAGE_FULL)
//   emergency 90 % of the limit, never above 900 MB (about 461 MiB on Free): same refusal + aggressive archive pruning
// The margin matters: Neon counts WAL, catalogs and bloat that our own table sizes do not show, and it stops writes hard at
// the limit, so refusing early is what keeps rooms and the API healthy.

export const MIB = 1024 * 1024;

/** Neon Free storage per project. Override only when the project is moved to a larger plan. */
export const NEON_FREE_STORAGE_LIMIT_BYTES = 512 * MIB;

/** The design docs' absolute ceilings (data-model.md section 4), applied when the limit is larger than Free. */
export const STORAGE_FULL_CAP_BYTES = 800 * MIB;
export const STORAGE_EMERGENCY_CAP_BYTES = 900 * MIB;

export type StorageLevel = "ok" | "warn" | "full" | "emergency";

export interface StorageThresholds {
  readonly warnBytes: number;
  readonly fullBytes: number;
  readonly emergencyBytes: number;
}

export function storageThresholds(limitBytes: number = NEON_FREE_STORAGE_LIMIT_BYTES): StorageThresholds {
  const limit = Math.max(MIB, Math.floor(limitBytes));
  return {
    warnBytes: Math.floor(limit * 0.7),
    fullBytes: Math.min(Math.floor(limit * 0.8), STORAGE_FULL_CAP_BYTES),
    emergencyBytes: Math.min(Math.floor(limit * 0.9), STORAGE_EMERGENCY_CAP_BYTES),
  };
}

export function storageLevelFor(usedBytes: number, thresholds: StorageThresholds = storageThresholds()): StorageLevel {
  if (usedBytes >= thresholds.emergencyBytes) return "emergency";
  if (usedBytes >= thresholds.fullBytes) return "full";
  if (usedBytes >= thresholds.warnBytes) return "warn";
  return "ok";
}

/** Retention rule for room save archives (data-model.md section 5.2). */
export interface ArchiveRetention {
  /** Newest archives kept per Contract whatever their age. */
  readonly keepPerContract: number;
  /** Older archives beyond the kept ones are deleted once they are this many days old. */
  readonly maxAgeDays: number;
  /** Most archives deleted per run. */
  readonly maxPerRun: number;
}

export const ARCHIVE_RETENTION: ArchiveRetention = { keepPerContract: 3, maxAgeDays: 60, maxPerRun: 100 };
/** In `emergency`: keep only the newest archive per Contract, whatever its age. */
export const ARCHIVE_RETENTION_EMERGENCY: ArchiveRetention = { keepPerContract: 1, maxAgeDays: 0, maxPerRun: 500 };
/** `ops_usage_daily` rows older than this many days are deleted (data-model.md section 5). */
export const OPS_USAGE_RETENTION_DAYS = 400;
/** Maintenance period: once a day, lazily after the first request (the free instance sleeps). */
export const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;
