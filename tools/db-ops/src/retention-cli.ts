// `pnpm --filter @moon-cleanup/db-ops retention [--apply --confirm <schema>] [options]`
//
// Measures the database against the Neon Free budget and proposes retention / compaction (data-model.md sections 5, 5.1).
// DRY RUN BY DEFAULT: the session is opened read-only, so nothing can be written. `--apply` needs `--confirm <schema>`
// (the DB_SCHEMA you are targeting) and deletes in small batches, each batch its own statement. Report-only rules
// (stage 1 / stage 2 compaction) are owned by the game server's daily job and are never applied here.
//
// Environment (never printed): DATABASE_URL (direct Neon string), DB_SCHEMA (prod | staging, default prod),
// DATABASE_CA_CERT (optional), ENV_NAME (must be local for a non-TLS URL).

import { parseArgs } from "node:util";
import { reportFailure, withDatabase, type Sql } from "./connect.ts";
import { MB, formatBytes, padLeft, padRight, toNumber } from "./format.ts";
import { DEFAULT_THRESHOLDS, buildRules, type RetentionThresholds, type RuleCount } from "./retention-rules.ts";

const TAG = "retention";

const USAGE = `usage: retention [--apply --confirm <schema>] [--include-archives] [--only id,id] [--max-rows N] [--json]
                 [--budget-mb N] [--refuse-mb N] [--guest-days N] [--archive-days N] [--stage1-days N] [--stage2-days N]
  default            dry run: read-only session, prints sizes, candidates, projection
  --apply            delete rows for the apply rules (needs --confirm equal to the target schema)
  --include-archives also act on room save archives older than --archive-days (default 180)
  --only             comma list of rule ids to run (see the output for ids)
  --max-rows         cap per rule per run (default 500)
  --budget-mb        storage budget (default 1024, Neon Free)    --refuse-mb  new-Contract refusal line (default 800)
  --json             machine-readable output`;

interface TableStat {
  readonly name: string;
  readonly estRows: number;
  readonly totalBytes: number;
  readonly tableBytes: number;
  readonly indexBytes: number;
  readonly toastBytes: number;
}

const KNOWN_TABLES = [
  "players",
  "profiles",
  "identities",
  "refresh_tokens",
  "contracts",
  "contract_members",
  "contract_saves",
  "contract_dust_chunks",
  "contract_save_archives",
  "contract_dust_chunk_archives",
  "ops_usage_daily",
] as const;

async function tableStats(sql: Sql): Promise<TableStat[]> {
  const rows = await sql<{ name: string; est_rows: string; total: string; heap: string; idx: string; toast: string }[]>`
    select c.relname as name,
           greatest(c.reltuples, 0)::bigint::text as est_rows,
           pg_total_relation_size(c.oid)::text as total,
           pg_relation_size(c.oid)::text as heap,
           pg_indexes_size(c.oid)::text as idx,
           (case when c.reltoastrelid = 0 then 0 else pg_total_relation_size(c.reltoastrelid) end)::text as toast
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = current_schema() and c.relkind = 'r'
    order by pg_total_relation_size(c.oid) desc`;
  return rows.map((r) => ({
    name: r.name,
    estRows: toNumber(r.est_rows),
    totalBytes: toNumber(r.total),
    tableBytes: toNumber(r.heap),
    indexBytes: toNumber(r.idx),
    toastBytes: toNumber(r.toast),
  }));
}

/** Exact row counts for the known tables (fixed identifiers via sql(name), never string-built). */
async function exactCounts(sql: Sql): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const name of KNOWN_TABLES) {
    const rows = await sql<{ n: string }[]>`select count(*)::text as n from ${sql(name)}`;
    out.set(name, toNumber(rows[0]?.n));
  }
  return out;
}

interface SaveBytes {
  readonly saves: number;
  readonly chunks: number;
  readonly archives: number;
  readonly chunkArchives: number;
}

async function saveBytes(sql: Sql): Promise<SaveBytes> {
  const rows = await sql<{ a: string; b: string; c: string; d: string }[]>`
    select
      coalesce((select sum(blob_size) from contract_saves), 0)::text as a,
      coalesce((select sum(blob_size) from contract_dust_chunks), 0)::text as b,
      coalesce((select sum(blob_size) from contract_save_archives), 0)::text as c,
      coalesce((select sum(blob_size) from contract_dust_chunk_archives), 0)::text as d`;
  const r = rows[0];
  return { saves: toNumber(r?.a), chunks: toNumber(r?.b), archives: toNumber(r?.c), chunkArchives: toNumber(r?.d) };
}

async function topContracts(sql: Sql) {
  return sql<{ id: string; stored_bytes: number; storage_tier: string; status: string; last_played_at: Date }[]>`
    select id, stored_bytes, storage_tier, status, last_played_at
    from contracts order by stored_bytes desc limit 10`;
}

async function tierCounts(sql: Sql): Promise<Record<string, number>> {
  const rows = await sql<{ storage_tier: string; n: string }[]>`
    select storage_tier, count(*)::text as n from contracts where status <> 'deleted' group by storage_tier`;
  return Object.fromEntries(rows.map((r) => [r.storage_tier, toNumber(r.n)]));
}

function intFlag(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`[${TAG}] --${name} must be a non-negative integer`);
  return n;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      apply: { type: "boolean", default: false },
      confirm: { type: "string" },
      "include-archives": { type: "boolean", default: false },
      only: { type: "string" },
      "max-rows": { type: "string" },
      json: { type: "boolean", default: false },
      "budget-mb": { type: "string" },
      "refuse-mb": { type: "string" },
      "guest-days": { type: "string" },
      "archive-days": { type: "string" },
      "stage1-days": { type: "string" },
      "stage2-days": { type: "string" },
      help: { type: "boolean", default: false },
    },
    allowPositionals: false,
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const thresholds: RetentionThresholds = {
    ...DEFAULT_THRESHOLDS,
    guestInactiveDays: intFlag(values["guest-days"], DEFAULT_THRESHOLDS.guestInactiveDays, "guest-days"),
    archiveDays: intFlag(values["archive-days"], DEFAULT_THRESHOLDS.archiveDays, "archive-days"),
    abandonedStage1Days: intFlag(values["stage1-days"], DEFAULT_THRESHOLDS.abandonedStage1Days, "stage1-days"),
    abandonedStage2Days: intFlag(values["stage2-days"], DEFAULT_THRESHOLDS.abandonedStage2Days, "stage2-days"),
  };
  const maxRows = intFlag(values["max-rows"], 500, "max-rows");
  const budgetBytes = intFlag(values["budget-mb"], 1024, "budget-mb") * MB;
  const refuseBytes = intFlag(values["refuse-mb"], 800, "refuse-mb") * MB;
  const only = values.only === undefined ? undefined : new Set(values.only.split(",").map((s) => s.trim()));
  const apply = values.apply === true;
  const includeArchives = values["include-archives"] === true;

  const rules = buildRules().filter((r) => only === undefined || only.has(r.id));
  if (only !== undefined) {
    const unknown = [...only].filter((id) => !buildRules().some((r) => r.id === id));
    if (unknown.length > 0) throw new Error(`[${TAG}] unknown rule id(s): ${unknown.join(", ")}`);
  }

  await withDatabase({ tag: TAG, readOnly: !apply }, async (sql, info) => {
    if (apply && values.confirm !== info.schema) {
      throw new Error(`[${TAG}] --apply needs --confirm ${info.schema} (the target schema); nothing was changed`);
    }

    const stats = await tableStats(sql);
    const counts = await exactCounts(sql);
    const blobs = await saveBytes(sql);
    const dbSize = toNumber((await sql<{ s: string }[]>`select pg_database_size(current_database())::text as s`)[0]?.s);
    const schemaBytes = stats.reduce((sum, t) => sum + t.totalBytes, 0);
    const avgRowBytes = new Map<string, number>();
    for (const t of stats) {
      const n = counts.get(t.name) ?? t.estRows;
      if (n > 0) avgRowBytes.set(t.name, Math.round(t.totalBytes / n));
    }

    const results: {
      id: string;
      title: string;
      kind: string;
      note: string;
      skipped?: string;
      count: RuleCount;
      reclaim: number | null;
    }[] = [];
    for (const rule of rules) {
      const count = await rule.count(sql, thresholds, avgRowBytes);
      results.push({
        id: rule.id,
        title: rule.title,
        kind: rule.kind,
        note: rule.note,
        count,
        reclaim: rule.reclaim(count, thresholds),
        ...(rule.optIn === "include-archives" && !includeArchives
          ? { skipped: "archives are never deleted unless --include-archives is given" }
          : {}),
      });
    }

    // Projection counts only rules the plan would actually run (apply rules that are not opted out) plus report-only
    // compaction estimates (labelled), so the numbers are honest about who performs them.
    const applyReclaim = results
      .filter((r) => r.kind === "apply" && r.skipped === undefined)
      .reduce((sum, r) => sum + (r.reclaim ?? 0), 0);
    const compactReclaim = results.filter((r) => r.kind === "report").reduce((sum, r) => sum + (r.reclaim ?? 0), 0);
    const top = await topContracts(sql);
    const tiers = await tierCounts(sql);

    const applied: { id: string; deleted: number }[] = [];
    if (apply) {
      for (const rule of rules) {
        const result = results.find((r) => r.id === rule.id);
        if (rule.kind !== "apply" || rule.apply === undefined || result?.skipped !== undefined) continue;
        if (rule.optIn === "include-archives" && !includeArchives) continue;
        let total = 0;
        // Each batch is its own statement; stop when a batch deletes nothing or the per-run cap is reached.
        while (total < maxRows) {
          const deleted = await rule.apply(sql, thresholds, Math.min(maxRows - total, 500));
          if (deleted === 0) break;
          total += deleted;
        }
        applied.push({ id: rule.id, deleted: total });
      }
    }

    if (values.json) {
      console.log(
        JSON.stringify(
          {
            schema: info.schema,
            mode: apply ? "apply" : "dry-run",
            generatedAt: new Date().toISOString(),
            budgetBytes,
            refuseBytes,
            databaseBytes: dbSize,
            schemaBytes,
            saveBlobBytes: blobs,
            tables: stats.map((t) => ({ ...t, rows: counts.get(t.name) ?? null })),
            tiers,
            topContracts: top.map((c) => ({
              id: c.id,
              storedBytes: c.stored_bytes,
              tier: c.storage_tier,
              status: c.status,
              lastPlayedAt: c.last_played_at.toISOString(),
            })),
            rules: results,
            projection: { applyReclaim, compactReclaim },
            applied,
          },
          null,
          2,
        ),
      );
      return;
    }

    const out = (line = ""): void => console.log(line);
    out(`retention ${apply ? "APPLY" : "DRY RUN (read-only session, nothing is written)"}   schema=${info.schema}`);
    out();
    out("Tables");
    out(
      `${padRight("table", 30)}${padLeft("rows", 10)}${padLeft("total", 11)}${padLeft("heap", 11)}${padLeft("index", 11)}${padLeft("toast", 11)}`,
    );
    for (const t of stats) {
      out(
        `${padRight(t.name, 30)}${padLeft(String(counts.get(t.name) ?? t.estRows), 10)}${padLeft(formatBytes(t.totalBytes), 11)}${padLeft(formatBytes(t.tableBytes), 11)}${padLeft(formatBytes(t.indexBytes), 11)}${padLeft(formatBytes(t.toastBytes), 11)}`,
      );
    }
    out();
    out(
      `Save blobs (compressed): header slots ${formatBytes(blobs.saves)}, chunks ${formatBytes(blobs.chunks)}, ` +
        `archived slots ${formatBytes(blobs.archives)}, archived chunks ${formatBytes(blobs.chunkArchives)}`,
    );
    out(
      `Contracts by tier: ${
        Object.entries(tiers)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ") || "none"
      }`,
    );
    out(
      `Top contracts by stored_bytes: ${
        top
          .slice(0, 5)
          .map((c) => `${c.id.slice(0, 8)}=${formatBytes(c.stored_bytes)}`)
          .join(", ") || "none"
      }`,
    );
    out();
    const pct = (bytes: number): string => `${((bytes / budgetBytes) * 100).toFixed(1)}%`;
    out(
      `Budget: database ${formatBytes(dbSize)} (${pct(dbSize)} of ${formatBytes(budgetBytes)}); this schema ${formatBytes(schemaBytes)}`,
    );
    out(
      `New-Contract refusal line ${formatBytes(refuseBytes)}: ${dbSize >= refuseBytes ? "REACHED (507 STORAGE_FULL)" : `${formatBytes(refuseBytes - dbSize)} of headroom`}`,
    );
    out();
    out("Rules");
    for (const r of results) {
      const exact = r.count.bytesExact ? "" : "~";
      out(
        `- [${r.kind}] ${r.id}: ${r.count.candidates} candidate(s), ${exact}${formatBytes(r.count.bytes)}` +
          (r.reclaim === null ? "" : `, would free ~${formatBytes(r.reclaim)}`) +
          (r.skipped === undefined ? "" : `  (skipped: ${r.skipped})`),
      );
      out(`    ${r.title}`);
      out(`    ${r.note}`);
    }
    out();
    out(
      `Projection: apply rules free ~${formatBytes(applyReclaim)} -> database ~${formatBytes(Math.max(0, dbSize - applyReclaim))}`,
    );
    out(`            server compaction (stage 2 estimate) could free a further ~${formatBytes(compactReclaim)}`);
    out(
      "            (deleted rows are reused by Postgres; Neon logical size shrinks after autovacuum, VACUUM FULL is never run here)",
    );
    if (apply) {
      out();
      out("Applied");
      for (const a of applied) out(`- ${a.id}: deleted ${a.deleted} row(s)`);
    } else {
      out();
      out(
        `To apply: retention --apply --confirm ${info.schema}   (add --include-archives to act on old room save archives)`,
      );
    }
  });
}

try {
  await main();
} catch (error) {
  if (error instanceof TypeError && "code" in error) {
    // parseArgs: unknown option and similar. The message never contains secrets.
    console.error(`[${TAG}] ${(error as Error).message}\n${USAGE}`);
    process.exitCode = 2;
  } else {
    reportFailure(TAG, error);
  }
}
