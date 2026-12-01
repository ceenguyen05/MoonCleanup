// `pnpm --filter @moon-cleanup/db-ops export -- (--contract <uuid> | --all) [--out <dir>]`
//
// Backup: dumps one Contract (its rows plus the players/profiles/identities it references) or the whole database to a
// directory of NDJSON files + manifest.json (see dump-spec.ts for the format). Read-only: the session refuses writes and
// the whole export runs in one REPEATABLE READ snapshot, so the files are mutually consistent even while the server runs.
// Default output: tools/db-ops/out/dumps/<schema>-<scope>-<timestamp>/ (out/ is git-ignored). Dumps hold account hashes
// and player saves: keep them off the repository and out of shared folders. Validate with `import-check`.
//
// Environment (never printed): DATABASE_URL (direct Neon string), DB_SCHEMA (prod | staging), DATABASE_CA_CERT, ENV_NAME.

import { createHash } from "node:crypto";
import { mkdir, open, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { reportFailure, withDatabase, type Sql } from "./connect.ts";
import { formatBytes, padLeft, padRight } from "./format.ts";
import {
  DUMP_FORMAT,
  DUMP_FORMAT_VERSION,
  EXCLUDED_TABLES,
  TABLES,
  TABLE_NAMES,
  encodeRow,
  type Manifest,
  type TableSpec,
} from "./dump-spec.ts";

const TAG = "export";
const USAGE = `usage: export (--contract <uuid> | --all) [--out <dir>]
  --contract <uuid>  one Contract with its owner/members (players, profiles, identities)
  --all              every table in the dump format (refresh_tokens are never exported)
  --out <dir>        output directory (default tools/db-ops/out/dumps/<schema>-<scope>-<timestamp>)`;

async function uncoveredTables(sql: Sql): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = current_schema() and c.relkind = 'r' order by c.relname`;
  const known = new Set<string>([...TABLE_NAMES, ...EXCLUDED_TABLES]);
  // Drizzle's own bookkeeping table is not application data.
  return rows.map((r) => r.name).filter((name) => !known.has(name) && !name.startsWith("__drizzle"));
}

async function dumpTable(
  tx: Sql,
  spec: TableSpec,
  contractId: string | undefined,
  dir: string,
): Promise<{ rows: number; bytes: number; sha256: string } | undefined> {
  const where = contractId === undefined ? tx`` : spec.scoped(tx, contractId);
  if (where === null) return undefined; // not part of a Contract-scoped export
  const hash = createHash("sha256");
  const file = await open(join(dir, `${spec.name}.ndjson`), "w", 0o600);
  let rows = 0;
  let bytes = 0;
  try {
    for (let offset = 0; ; offset += spec.pageSize) {
      const page = await tx<Record<string, unknown>[]>`
        select * from ${tx(spec.name)} ${where}
        order by ${tx([...spec.pk])}
        limit ${spec.pageSize} offset ${offset}`;
      if (page.length === 0) break;
      let chunk = "";
      for (const row of page) {
        const encoded = encodeRow(row);
        chunk += `${JSON.stringify(spec.fixRow === undefined ? encoded : spec.fixRow(encoded))}\n`;
      }
      const buf = Buffer.from(chunk, "utf8");
      hash.update(buf);
      await file.write(buf);
      rows += page.length;
      bytes += buf.length;
      if (page.length < spec.pageSize) break;
    }
  } finally {
    await file.close();
  }
  return { rows, bytes, sha256: hash.digest("hex") };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      contract: { type: "string" },
      all: { type: "boolean", default: false },
      out: { type: "string" },
      help: { type: "boolean", default: false },
    },
    allowPositionals: false,
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if ((values.contract === undefined) === (values.all !== true)) {
    throw new Error(`[${TAG}] give exactly one of --contract <uuid> or --all\n${USAGE}`);
  }
  if (values.contract !== undefined && !z.uuid().safeParse(values.contract).success) {
    throw new Error(`[${TAG}] --contract must be a UUID`);
  }
  const contractId = values.contract;

  await withDatabase({ tag: TAG, readOnly: true }, async (sql, info) => {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "Z");
    const scopeLabel = contractId === undefined ? "all" : `contract-${contractId.slice(0, 8)}`;
    const dir = resolve(
      values.out ?? join(import.meta.dirname, "..", "out", "dumps", `${info.schema}-${scopeLabel}-${stamp}`),
    );
    await mkdir(dir, { recursive: true });

    if (contractId !== undefined) {
      const found = await sql<{ id: string }[]>`select id from contracts where id = ${contractId}`;
      if (found.length === 0) throw new Error(`[${TAG}] no such Contract in schema ${info.schema}`);
    }

    const tables: Manifest["tables"] = {};
    const uncovered = await sql.begin("isolation level repeatable read read only", async (tx) => {
      for (const spec of TABLES) {
        const result = await dumpTable(tx as unknown as Sql, spec, contractId, dir);
        if (result !== undefined) tables[spec.name] = result;
      }
      return uncoveredTables(tx as unknown as Sql);
    });

    const manifest: Manifest = {
      format: DUMP_FORMAT,
      formatVersion: DUMP_FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      dbSchema: info.schema,
      scope: contractId === undefined ? { kind: "all" } : { kind: "contract", contractId },
      tables,
      excludedTables: [...EXCLUDED_TABLES],
      uncoveredTables: uncovered,
    };
    await writeFile(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

    console.log(`[${TAG}] wrote ${dir}`);
    console.log(`${padRight("table", 30)}${padLeft("rows", 9)}${padLeft("size", 11)}`);
    let total = 0;
    for (const [name, t] of Object.entries(tables)) {
      total += t.bytes;
      console.log(`${padRight(name, 30)}${padLeft(String(t.rows), 9)}${padLeft(formatBytes(t.bytes), 11)}`);
    }
    console.log(`total ${formatBytes(total)} (base64 inflates blobs by about 33 percent)`);
    if (uncovered.length > 0) {
      console.log(
        `[${TAG}] WARNING: tables not covered by the dump format: ${uncovered.join(", ")}. Update src/dump-spec.ts.`,
      );
      process.exitCode = 3;
    }
    console.log(
      `[${TAG}] this dump holds account hashes and saves: keep it out of the repository. Next: import-check ${dir}`,
    );
  });
}

try {
  await main();
} catch (error) {
  if (error instanceof TypeError && "code" in error) {
    console.error(`[${TAG}] ${(error as Error).message}\n${USAGE}`);
    process.exitCode = 2;
  } else {
    reportFailure(TAG, error);
  }
}
