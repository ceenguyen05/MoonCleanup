// Validates a dump directory written by `export` WITHOUT touching any database: manifest, per-file sha256 and row count,
// every row against its strict zod schema, primary-key uniqueness, blob length against `blob_size`, and referential
// integrity (every foreign key points at a row that is in the dump). Pure file reading, so it is safe to run anywhere.
// This is the "can this backup be restored" check; the actual restore (insert in table order, clear lease columns, set
// the sequence-free UUID keys as they are) is a manual operator step documented in docs/ops/PRODUCTION.md.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  DUMP_FORMAT,
  EXCLUDED_TABLES,
  GLOBAL_ONLY_TABLES,
  TABLES,
  TABLE_NAMES,
  manifestSchema,
  type Manifest,
} from "./dump-spec.ts";

export interface TableCheck {
  readonly table: string;
  rows: number;
  errors: string[];
  /** Errors beyond the printed cap. */
  suppressed: number;
}

export interface DumpReport {
  readonly manifest: Manifest | undefined;
  readonly tables: TableCheck[];
  readonly problems: string[];
  readonly ok: boolean;
}

const MAX_ERRORS_PER_TABLE = 10;

type Row = Record<string, unknown>;

function keyOf(row: Row, pk: readonly string[]): string {
  return pk.map((c) => String(row[c])).join("|");
}

/** Reads the dump line by line; never loads a whole file. */
async function checkTable(
  dir: string,
  spec: (typeof TABLES)[number],
  expected: { rows: number; bytes: number; sha256: string },
  ids: Map<string, Set<string>>,
  refs: { from: string; column: string; to: string; value: string }[],
): Promise<TableCheck> {
  const check: TableCheck = { table: spec.name, rows: 0, errors: [], suppressed: 0 };
  const fail = (message: string): void => {
    if (check.errors.length < MAX_ERRORS_PER_TABLE) check.errors.push(message);
    else check.suppressed += 1;
  };
  const hash = createHash("sha256");
  let bytes = 0;
  const seen = new Set<string>();
  ids.set(spec.name, seen);

  const stream = createReadStream(join(dir, `${spec.name}.ndjson`));
  // Hash the raw bytes (so the digest matches what export wrote), parse via readline in the same pass.
  stream.on("data", (chunk) => {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    hash.update(buf);
    bytes += buf.length;
  });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let lineNo = 0;
  for await (const line of lines) {
    lineNo += 1;
    if (line.trim() === "") {
      fail(`line ${lineNo}: blank line`);
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      fail(`line ${lineNo}: not valid JSON`);
      continue;
    }
    const parsed = spec.schema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      fail(`line ${lineNo}: ${issue?.path.join(".") || "(row)"}: ${issue?.message ?? "invalid"}`);
      continue;
    }
    const row = parsed.data;
    check.rows += 1;
    const key = keyOf(row, spec.pk);
    if (seen.has(key)) fail(`line ${lineNo}: duplicate primary key ${spec.pk.join(",")}`);
    seen.add(key);

    const blob = row.blob;
    if (typeof blob === "object" && blob !== null && "$bytes" in blob) {
      const length = Buffer.from(String((blob as { $bytes: string }).$bytes), "base64").length;
      if (length !== row.blob_size)
        fail(`line ${lineNo}: blob has ${length} bytes but blob_size is ${String(row.blob_size)}`);
    }
    collectRefs(spec.name, row, refs);
  }
  if (check.rows + check.errors.length + check.suppressed === 0 && expected.rows !== 0) fail("file is empty");
  if (check.rows !== expected.rows) fail(`manifest says ${expected.rows} row(s), file has ${check.rows} valid row(s)`);
  if (bytes !== expected.bytes) fail(`manifest says ${expected.bytes} bytes, file has ${bytes}`);
  if (hash.digest("hex") !== expected.sha256) fail("sha256 does not match the manifest (file changed or truncated)");
  return check;
}

/** Foreign keys of the dump format (data-model.md section 3). */
function collectRefs(
  table: string,
  row: Row,
  refs: { from: string; column: string; to: string; value: string }[],
): void {
  const add = (column: string, to: string, value: unknown): void => {
    if (typeof value === "string") refs.push({ from: table, column, to, value });
  };
  switch (table) {
    case "profiles":
      add("player_id", "players", row.player_id);
      break;
    case "identities":
      add("player_id", "players", row.player_id);
      break;
    case "contracts":
      add("owner_player_id", "players", row.owner_player_id);
      break;
    case "contract_members":
      add("contract_id", "contracts", row.contract_id);
      add("player_id", "players", row.player_id);
      add("banned_by", "players", row.banned_by);
      break;
    case "contract_saves":
    case "contract_dust_chunks":
    case "contract_save_archives":
    case "contract_dust_chunk_archives":
      add("contract_id", "contracts", row.contract_id);
      break;
    default:
      break;
  }
  // A chunk archive must belong to an archived header slot of the same archive.
  if (table === "contract_dust_chunk_archives") add("archive_id", "contract_save_archives#archive_id", row.archive_id);
}

export async function validateDump(dir: string): Promise<DumpReport> {
  const problems: string[] = [];
  let manifest: Manifest | undefined;
  try {
    const raw = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as unknown;
    const parsed = manifestSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      problems.push(`manifest.json: ${issue?.path.join(".") || "(root)"}: ${issue?.message ?? "invalid"}`);
    } else manifest = parsed.data;
  } catch {
    problems.push(`manifest.json: cannot be read or is not JSON (is this a dump directory? format ${DUMP_FORMAT})`);
  }
  if (manifest === undefined) return { manifest, tables: [], problems, ok: false };

  if (manifest.uncoveredTables.length > 0) {
    problems.push(
      `dump does not cover table(s): ${manifest.uncoveredTables.join(", ")} (dump-spec is behind the schema)`,
    );
  }
  for (const name of Object.keys(manifest.tables)) {
    if (!TABLE_NAMES.includes(name)) problems.push(`manifest lists unknown table ${name}`);
  }
  const excluded: readonly string[] = EXCLUDED_TABLES;
  for (const name of manifest.excludedTables) {
    if (!excluded.includes(name)) problems.push(`manifest excludes unexpected table ${name}`);
  }

  const ids = new Map<string, Set<string>>();
  const refs: { from: string; column: string; to: string; value: string }[] = [];
  const tables: TableCheck[] = [];
  for (const spec of TABLES) {
    const expected = manifest.tables[spec.name];
    if (expected === undefined) {
      // Contract-scoped dumps legitimately omit ops_usage_daily; anything else missing is a problem.
      if (!(manifest.scope.kind === "contract" && GLOBAL_ONLY_TABLES.includes(spec.name))) {
        problems.push(`manifest has no entry for table ${spec.name}`);
      }
      continue;
    }
    try {
      tables.push(await checkTable(dir, spec, expected, ids, refs));
    } catch {
      tables.push({ table: spec.name, rows: 0, errors: [`${spec.name}.ndjson cannot be read`], suppressed: 0 });
    }
  }

  // Referential integrity.
  const archiveIds = new Set<string>();
  const archiveKeys = ids.get("contract_save_archives");
  if (archiveKeys !== undefined) for (const k of archiveKeys) archiveIds.add(k.split("|")[0] ?? "");
  const missing = new Map<string, number>();
  for (const ref of refs) {
    const present = ref.to.includes("#") ? archiveIds.has(ref.value) : ids.get(ref.to)?.has(ref.value) === true;
    if (!present) {
      const label = `${ref.from}.${ref.column} -> ${ref.to.split("#")[0]}`;
      missing.set(label, (missing.get(label) ?? 0) + 1);
    }
  }
  for (const [label, count] of missing)
    problems.push(`dangling reference ${label}: ${count} row(s) point outside the dump`);

  if (manifest.scope.kind === "contract") {
    const contracts = ids.get("contracts");
    if (contracts === undefined || contracts.size !== 1 || !contracts.has(manifest.scope.contractId)) {
      problems.push("contract-scoped dump must contain exactly the named Contract");
    }
  }

  const ok = problems.length === 0 && tables.every((t) => t.errors.length === 0 && t.suppressed === 0);
  return { manifest, tables, problems, ok };
}
