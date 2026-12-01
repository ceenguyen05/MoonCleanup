// Storage maintenance over the live database (M4-09): measure how full it is and prune old room save archives and old
// usage rows. Used by the server's daily maintenance job (apps/server/src/persistence/storage-maintenance.ts) and by the
// compact CLI (compact-cli.ts). Bound parameters only (Drizzle builders and tagged `sql`); no string-built SQL.
//
// What "checkpoint history" means here: a Contract's live save is two header slots (A/B, the two newest checkpoints) plus
// at most two versions per dust chunk; the commit path overwrites them in place, so live checkpoint rows never pile up.
// The only history that grows is the room save ARCHIVES (migration 0004: `archiveRoomSave` and `pre_restore` copies), which
// the restore CLI turns back into a live save. Retention rule (docs/architecture/data-model.md section 5.2): per Contract
// keep the newest `keepPerContract` archives whatever their age; archives beyond that are deleted once older than
// `olderThan`. The rule never touches live rows.
//
// Erasable TypeScript only (also imported by CLIs that run under Node type stripping): sibling imports, no enums.

import { and, inArray, lt, sql } from "drizzle-orm";
import { contractDustChunkArchives, contractSaveArchives, opsUsageDaily } from "../schema/index.ts";
import type { PgDb } from "./postgres.ts";

/** Tables whose size counts as "save data" in `StorageMeasurement.savesBytes`. */
export const SAVE_TABLES = [
  "contract_saves",
  "contract_dust_chunks",
  "contract_save_archives",
  "contract_dust_chunk_archives",
] as const;

/** Rows per DELETE ... WHERE archive_id IN (...) (bound parameters, far below the 65535 limit). */
const DELETE_BATCH = 50;

export interface StorageMeasurement {
  /** `pg_database_size` of the connected database (Neon's quota counts all databases of the project; this is the one we write to). */
  readonly databaseBytes: number;
  /** Sum of `pg_total_relation_size` (table + indexes + TOAST) of every table in the current schema. */
  readonly schemaBytes: number;
  /** The four save tables together (live and archived). */
  readonly savesBytes: number;
  /** Only the two archive tables (what `pruneArchives` can free). */
  readonly archiveBytes: number;
}

export interface PruneArchivesInput {
  /** Newest archives kept per Contract regardless of age (default 3). Integer >= 0. */
  readonly keepPerContract: number;
  /** Archives beyond the newest `keepPerContract` that were archived before this instant are deleted. */
  readonly olderThan: Date;
  /** Upper bound on archives deleted in one call (default 100): one run never holds locks for long. */
  readonly maxArchives?: number;
  /** Default false: delete. True counts what a delete would remove and writes nothing. */
  readonly dryRun?: boolean;
}

export interface PruneArchivesResult {
  readonly archives: number;
  readonly headerRows: number;
  readonly chunkRows: number;
  /** Blob bytes of the removed rows (headers and chunks). */
  readonly blobBytes: number;
  readonly dryRun: boolean;
}

export interface StorageAdmin {
  measure(): Promise<StorageMeasurement>;
  pruneArchives(input: PruneArchivesInput): Promise<PruneArchivesResult>;
  /** Deletes `ops_usage_daily` rows with `day` before `beforeDay` (`YYYY-MM-DD`); returns the number removed. */
  pruneOpsUsage(beforeDay: string): Promise<number>;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function createStorageAdmin(db: PgDb): StorageAdmin {
  return {
    async measure() {
      const [database] = await db
        .select({ bytes: sql<number>`pg_database_size(current_database())::float8` })
        .from(sql`(select 1) as t`);
      const relationSize = sql`pg_total_relation_size(c.oid)`;
      const inSchema = sql`n.nspname = current_schema() and c.relkind = 'r'`;
      const [schema] = await db
        .select({ bytes: sql<number>`coalesce(sum(${relationSize}), 0)::float8` })
        .from(sql`pg_class c join pg_namespace n on n.oid = c.relnamespace`)
        .where(inSchema);
      const sizeOf = async (names: readonly string[]): Promise<number> => {
        const [row] = await db
          .select({ bytes: sql<number>`coalesce(sum(${relationSize}), 0)::float8` })
          .from(sql`pg_class c join pg_namespace n on n.oid = c.relnamespace`)
          .where(and(inSchema, inArray(sql`c.relname`, [...names])));
        return Number(row?.bytes ?? 0);
      };
      return {
        databaseBytes: Number(database?.bytes ?? 0),
        schemaBytes: Number(schema?.bytes ?? 0),
        savesBytes: await sizeOf(SAVE_TABLES),
        archiveBytes: await sizeOf(["contract_save_archives", "contract_dust_chunk_archives"]),
      };
    },

    async pruneArchives(input) {
      const keep = Math.max(0, Math.floor(input.keepPerContract));
      const max = Math.max(0, Math.floor(input.maxArchives ?? 100));
      const dryRun = input.dryRun === true;
      const cutoff = input.olderThan.getTime();
      const headers = await db
        .select({
          archiveId: contractSaveArchives.archiveId,
          contractId: contractSaveArchives.contractId,
          at: sql<Date>`max(${contractSaveArchives.archivedAt})`.mapWith(contractSaveArchives.archivedAt),
        })
        .from(contractSaveArchives)
        .groupBy(contractSaveArchives.archiveId, contractSaveArchives.contractId);

      // Newest first per Contract; everything past the first `keep` and older than the cutoff is a candidate. Oldest go first
      // so a capped run still removes the stalest data.
      const byContract = new Map<string, { archiveId: string; at: number }[]>();
      for (const h of headers) {
        const list = byContract.get(h.contractId) ?? [];
        list.push({ archiveId: h.archiveId, at: new Date(h.at).getTime() });
        byContract.set(h.contractId, list);
      }
      const candidates: { archiveId: string; at: number }[] = [];
      for (const list of byContract.values()) {
        list.sort((a, b) => b.at - a.at);
        for (const item of list.slice(keep)) if (item.at < cutoff) candidates.push(item);
      }
      candidates.sort((a, b) => a.at - b.at);
      const ids = candidates.slice(0, max).map((c) => c.archiveId);
      const empty: PruneArchivesResult = { archives: 0, headerRows: 0, chunkRows: 0, blobBytes: 0, dryRun };
      if (ids.length === 0) return empty;

      let headerRows = 0;
      let chunkRows = 0;
      let blobBytes = 0;
      for (let i = 0; i < ids.length; i += DELETE_BATCH) {
        const batch = ids.slice(i, i + DELETE_BATCH);
        const [h] = await db
          .select({
            rows: sql<number>`count(*)::int`,
            bytes: sql<number>`coalesce(sum(${contractSaveArchives.blobSize}), 0)::float8`,
          })
          .from(contractSaveArchives)
          .where(inArray(contractSaveArchives.archiveId, batch));
        const [c] = await db
          .select({
            rows: sql<number>`count(*)::int`,
            bytes: sql<number>`coalesce(sum(${contractDustChunkArchives.blobSize}), 0)::float8`,
          })
          .from(contractDustChunkArchives)
          .where(inArray(contractDustChunkArchives.archiveId, batch));
        headerRows += Number(h?.rows ?? 0);
        chunkRows += Number(c?.rows ?? 0);
        blobBytes += Number(h?.bytes ?? 0) + Number(c?.bytes ?? 0);
        if (dryRun) continue;
        // One transaction per batch: an archive is never left with chunks but no header (or the reverse).
        await db.transaction(async (tx) => {
          await tx.delete(contractDustChunkArchives).where(inArray(contractDustChunkArchives.archiveId, batch));
          await tx.delete(contractSaveArchives).where(inArray(contractSaveArchives.archiveId, batch));
        });
      }
      return { archives: ids.length, headerRows, chunkRows, blobBytes, dryRun };
    },

    async pruneOpsUsage(beforeDay) {
      if (!DAY_RE.test(beforeDay)) throw new RangeError("beforeDay must be YYYY-MM-DD");
      const removed = await db
        .delete(opsUsageDaily)
        .where(lt(opsUsageDaily.day, beforeDay))
        .returning({ day: opsUsageDaily.day });
      return removed.length;
    },
  };
}

/** Admin for the memory driver (no database): measures zero and prunes nothing. */
export function createNoopStorageAdmin(): StorageAdmin {
  return {
    measure: () => Promise.resolve({ databaseBytes: 0, schemaBytes: 0, savesBytes: 0, archiveBytes: 0 }),
    pruneArchives: (input) =>
      Promise.resolve({ archives: 0, headerRows: 0, chunkRows: 0, blobBytes: 0, dryRun: input.dryRun === true }),
    pruneOpsUsage: () => Promise.resolve(0),
  };
}
