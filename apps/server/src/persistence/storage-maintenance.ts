// Daily storage maintenance (M4-09): measure the database, update the StorageGuard, prune old room save archives and old
// usage rows. Retention rule (docs/architecture/data-model.md section 5.2): per Contract the newest 3 archives are kept
// whatever their age, older ones are deleted after 60 days; in `emergency` only the newest 1 is kept; `ops_usage_daily`
// keeps 400 days. Live save rows (header slots A/B and the dust chunks, i.e. the latest checkpoints of every save) are never
// touched. Pruning is bounded per run, bound-parameter SQL only, and a failure is logged by error code and retried later.
//
// Cost: a handful of small queries once a day after the first request (the free instance sleeps; no boot-time wake-up).

import {
  ARCHIVE_RETENTION,
  ARCHIVE_RETENTION_EMERGENCY,
  MAINTENANCE_INTERVAL_MS,
  MIB,
  OPS_USAGE_RETENTION_DAYS,
  errorCodeForLog,
  type StorageAdmin,
  type StorageLevel,
  type StorageMeasurement,
} from "@moon-cleanup/db";
import type { StorageGuard } from "./storage-guard";

export interface MaintenanceLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface MaintenanceDeps {
  readonly admin: StorageAdmin;
  readonly guard: StorageGuard;
  readonly logger: MaintenanceLogger;
  /** Epoch ms clock (test seam). */
  readonly now?: () => number;
}

export interface MaintenanceReport {
  readonly level: StorageLevel;
  readonly before: StorageMeasurement;
  readonly after: StorageMeasurement;
  readonly archivesDeleted: number;
  readonly archiveBytesFreed: number;
  readonly usageRowsDeleted: number;
}

const DAY_MS = 86_400_000;
const mib = (bytes: number): number => Math.round((bytes / MIB) * 10) / 10;

/** One maintenance pass. Rejects only when the database cannot be measured (the guard then keeps its last level). */
export async function runStorageMaintenance(deps: MaintenanceDeps): Promise<MaintenanceReport> {
  const now = deps.now ?? Date.now;
  const { admin, guard, logger } = deps;
  const before = await admin.measure();
  const level = guard.update(before.databaseBytes);
  logger.info(
    {
      dbMiB: mib(before.databaseBytes),
      schemaMiB: mib(before.schemaBytes),
      savesMiB: mib(before.savesBytes),
      archivesMiB: mib(before.archiveBytes),
      level,
    },
    "db_size",
  );
  if (level !== "ok") {
    logger.warn({ level, dbMiB: mib(before.databaseBytes) }, "database storage is high");
  }

  const retention = level === "emergency" ? ARCHIVE_RETENTION_EMERGENCY : ARCHIVE_RETENTION;
  const pruned = await admin.pruneArchives({
    keepPerContract: retention.keepPerContract,
    olderThan: new Date(now() - retention.maxAgeDays * DAY_MS),
    maxArchives: retention.maxPerRun,
  });
  const cutoffDay = new Date(now() - OPS_USAGE_RETENTION_DAYS * DAY_MS).toISOString().slice(0, 10);
  const usageRowsDeleted = await admin.pruneOpsUsage(cutoffDay);

  // The size meter falls only after autovacuum, so a re-measure right now may not show the saving yet: it is still the
  // honest number and it never raises the level wrongly.
  const after = pruned.archives > 0 || usageRowsDeleted > 0 ? await admin.measure() : before;
  if (after !== before) guard.update(after.databaseBytes);
  if (pruned.archives > 0 || usageRowsDeleted > 0) {
    logger.info(
      {
        archives: pruned.archives,
        headerRows: pruned.headerRows,
        chunkRows: pruned.chunkRows,
        freedMiB: mib(pruned.blobBytes),
        usageRows: usageRowsDeleted,
        keep: retention.keepPerContract,
        maxAgeDays: retention.maxAgeDays,
      },
      "storage compaction",
    );
  }
  return {
    level: guard.level,
    before,
    after,
    archivesDeleted: pruned.archives,
    archiveBytesFreed: pruned.blobBytes,
    usageRowsDeleted,
  };
}

/** After a failed run, wait this long (a powered-off database must not be hammered). */
export const MAINTENANCE_RETRY_MS = 10 * 60 * 1000;
/** While writes are refused, re-measure this often so the refusal lifts soon after space is freed. */
export const MAINTENANCE_FULL_RECHECK_MS = 60 * 60 * 1000;

export interface LazyMaintenanceDeps extends MaintenanceDeps {
  /** Period between runs (default one day; 0 disables). */
  readonly intervalMs?: number;
}

/**
 * Returns a self-throttled, fire-and-forget hook: it runs maintenance at most once per interval (hourly while writes are
 * refused), never overlaps two runs and never throws. The first call after boot runs immediately. Hook it to the request
 * path (database demonstrably up) and to a daily timer.
 */
export function createLazyMaintenance(deps: LazyMaintenanceDeps): () => void {
  const interval = deps.intervalMs ?? MAINTENANCE_INTERVAL_MS;
  if (interval <= 0) return () => undefined;
  const now = deps.now ?? Date.now;
  let nextAt = Number.NEGATIVE_INFINITY;
  let running = false;
  return () => {
    const at = now();
    if (running || at < nextAt) return;
    running = true;
    nextAt = at + interval;
    let pending: Promise<MaintenanceReport>;
    try {
      pending = runStorageMaintenance(deps);
    } catch (error) {
      pending = Promise.reject(error);
    }
    pending.then(
      () => {
        running = false;
        if (deps.guard.refusesWrites) nextAt = Math.min(nextAt, at + MAINTENANCE_FULL_RECHECK_MS);
      },
      (error: unknown) => {
        running = false;
        nextAt = at + MAINTENANCE_RETRY_MS;
        deps.logger.error({ code: errorCodeForLog(error) }, "storage maintenance failed");
      },
    );
  };
}
