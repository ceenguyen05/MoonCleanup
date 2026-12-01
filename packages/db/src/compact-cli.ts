// Entry point of `pnpm --filter @moon-cleanup/db run compact -- <command>`: shows database size against the storage policy
// and runs the same archive/usage pruning the server's daily job runs (M4-09). Operator tool, never run by the build.
// Dry run by default; `--apply` deletes. Connection from DATABASE_URL / DB_SCHEMA like the migrate CLI; never printed.
// Runs under Node type stripping (sibling .ts imports only, erasable syntax).

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { retryWithBackoff } from "./backoff.ts";
import { planMigrationFromEnv } from "./config.ts";
import { buildClientOptions } from "./connection.ts";
import { errorCodeForLog, isUnreachableError } from "./errors.ts";
import { createStorageAdmin } from "./repositories/storage-admin.ts";
import type { PgDb } from "./repositories/postgres.ts";
import * as schema from "./schema/index.ts";
import {
  ARCHIVE_RETENTION,
  MIB,
  NEON_FREE_STORAGE_LIMIT_BYTES,
  OPS_USAGE_RETENTION_DAYS,
  storageLevelFor,
  storageThresholds,
} from "./storage-policy.ts";

const USAGE = [
  "Usage (connection from DATABASE_URL / DB_SCHEMA):",
  "  size                                    database size against the warn / full / emergency thresholds",
  "  compact [--keep N] [--days N] [--apply]  prune room save archives (newest N per contract kept, default 3;",
  "                                           older than D days, default 60) and old ops_usage_daily rows. Dry run unless --apply.",
  "Checkpoint history is the archive tables only; live save rows are never touched.",
].join("\n");

const out = (line: string): void => console.log(line);
const mib = (bytes: number): string => `${(bytes / MIB).toFixed(1)} MiB`;
const [command, ...rest] = process.argv.slice(2);

function intFlag(name: string, fallback: number): number | undefined {
  const i = rest.indexOf(name);
  if (i < 0) return fallback;
  const value = Number(rest[i + 1]);
  return Number.isInteger(value) && value >= 0 && value <= 100_000 ? value : undefined;
}

const keep = intFlag("--keep", ARCHIVE_RETENTION.keepPerContract);
const days = intFlag("--days", ARCHIVE_RETENTION.maxAgeDays);
const apply = rest.includes("--apply");
const known = new Set(["--keep", "--days", "--apply"]);
const stray = rest.filter(
  (a, i) => !known.has(a) && !(i > 0 && (rest[i - 1] === "--keep" || rest[i - 1] === "--days")),
);

if ((command !== "size" && command !== "compact") || keep === undefined || days === undefined || stray.length > 0) {
  console.error(
    `[db:compact] ${stray.length > 0 ? `unknown argument "${String(stray[0]).slice(0, 32)}"\n` : ""}${USAGE}`,
  );
  process.exitCode = command === undefined || command === "help" ? 0 : 2;
} else {
  const plan = planMigrationFromEnv(process.env);
  if (plan.kind !== "run") {
    console.error(
      `[db:compact] ${plan.kind === "skip" ? plan.reason : `invalid environment:\n - ${plan.problems.join("\n - ")}`}`,
    );
    process.exitCode = 1;
  } else {
    try {
      await retryWithBackoff(
        async () => {
          const sql = postgres(
            plan.config.url,
            buildClientOptions({ ...plan.config, poolMax: 1 }, { lock_timeout: "5s", statement_timeout: "60s" }),
          );
          try {
            const admin = createStorageAdmin(drizzle(sql, { schema }) as unknown as PgDb);
            const m = await admin.measure();
            const t = storageThresholds(NEON_FREE_STORAGE_LIMIT_BYTES);
            out(
              `database ${mib(m.databaseBytes)} (schema ${mib(m.schemaBytes)}, saves ${mib(m.savesBytes)}, archives ${mib(m.archiveBytes)}); ` +
                `level ${storageLevelFor(m.databaseBytes, t)}; warn ${mib(t.warnBytes)}, full ${mib(t.fullBytes)}, emergency ${mib(t.emergencyBytes)} (Neon Free ${mib(NEON_FREE_STORAGE_LIMIT_BYTES)})`,
            );
            if (command === "size") return;
            const olderThan = new Date(Date.now() - days * 86_400_000);
            const pruned = await admin.pruneArchives({
              keepPerContract: keep,
              olderThan,
              maxArchives: ARCHIVE_RETENTION.maxPerRun,
              dryRun: !apply,
            });
            out(
              `${apply ? "DELETED" : "DRY RUN (add --apply to delete)"}: ${pruned.archives} archive(s), ${pruned.headerRows} header row(s), ` +
                `${pruned.chunkRows} chunk row(s), ${mib(pruned.blobBytes)} of blobs (keep ${keep} per contract, older than ${days} days)`,
            );
            if (apply) {
              const cutoffDay = new Date(Date.now() - OPS_USAGE_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
              out(`ops_usage_daily rows before ${cutoffDay} deleted: ${await admin.pruneOpsUsage(cutoffDay)}`);
              out("Neon's size meter falls only after autovacuum; VACUUM FULL is never run by this tool.");
            }
          } finally {
            await sql.end({ timeout: 5 });
          }
        },
        {
          maxAttempts: 12,
          isRetryable: isUnreachableError,
          onRetry: ({ attempt, delayMs, error }) =>
            out(`[db:compact] waking database (${errorCodeForLog(error)}); retry ${attempt} in ${delayMs} ms`),
        },
      );
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { code: unknown }).code)
          : "ERROR";
      console.error(`[db:compact] failed (${code}); see the database logs. Connection details are not printed.`);
      process.exitCode = 1;
    }
  }
}
