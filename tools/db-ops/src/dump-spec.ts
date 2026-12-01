// The dump format: which tables are exported, in dependency order, how each row is selected, and the strict zod schema a
// dumped row must satisfy. Rows keep the database column names (snake_case) so a dump does not depend on the Drizzle
// layer. Schemas are `.strict()`: a migration that adds a column or table makes `import-check` fail until this file is
// updated, which is the point (a backup that silently drops a new column is not a backup).
//
// Value encoding in NDJSON (one JSON object per line):
//   bigint columns -> decimal string      timestamptz -> ISO 8601 string (UTC)      date -> YYYY-MM-DD
//   bytea          -> { "$bytes": "<base64>" }      jsonb, text[], numbers and booleans -> as is
//
// NOT exported on purpose: refresh_tokens (session secrets' digests, short-lived, players simply log in again).
// `identities.subject` (the keyed hash of a recovery code) IS exported: without it a restored account cannot be recovered.
// Treat every dump as sensitive account data and keep it off the repository.

import { z } from "zod";
import type { Sql } from "./connect.ts";

export const DUMP_FORMAT = "moon-cleanup-db-dump";
export const DUMP_FORMAT_VERSION = 1;
export const EXCLUDED_TABLES = ["refresh_tokens"] as const;

const uuid = z.uuid();
const iso = z.iso.datetime({ offset: true });
const bigintText = z.string().regex(/^-?\d{1,19}$/, "bigint as decimal string");
const dateText = z.iso.date();
const int = z.number().int();
const bytes = z.object({ $bytes: z.base64() }).strict();
const slot = z.enum(["A", "B"]);

const saveColumns = {
  save_format_version: int,
  game_data_version: z.string(),
  codec: z.string(),
  raw_size: int.nonnegative(),
  blob_size: int.nonnegative(),
  checksum: int,
  blob: bytes,
  save_seq: bigintText,
};
const chunkColumns = {
  chunk_id: int.min(0).max(640),
  ver: int.min(0).max(1),
  save_seq: bigintText,
  codec: z.string(),
  raw_size: int.nonnegative(),
  blob_size: int.nonnegative(),
  checksum: int,
  blob: bytes,
  saved_at: iso,
};

export const playerRow = z
  .object({
    id: uuid,
    status: z.enum(["active", "deleted"]),
    is_guest: z.boolean(),
    created_at: iso,
    last_seen_at: iso,
  })
  .strict();

export const profileRow = z
  .object({
    player_id: uuid,
    display_name: z.string(),
    tenure_level: int,
    tenure_points: bigintText,
    commendations: int.nonnegative(),
    lifetime_lumens: z.number(),
    lifetime_plots_polished: int,
    cosmetics_owned: z.array(z.string()),
    equipped_cosmetics: z.record(z.string(), z.string()),
    meta: z.record(z.string(), z.unknown()).nullable(),
    version: int,
    updated_at: iso,
  })
  .strict();

export const identityRow = z
  .object({
    id: uuid,
    player_id: uuid,
    provider: z.enum(["recovery_code", "discord", "google", "github"]),
    subject: z.string().min(1),
    created_at: iso,
    last_used_at: iso.nullable(),
  })
  .strict();

export const contractRow = z
  .object({
    id: uuid,
    owner_player_id: uuid,
    name: z.string(),
    shift_type: z.enum(["solo", "private", "open"]),
    max_players: int.min(1).max(6),
    grid_m: int,
    plot_count: int,
    seed: bigintText,
    invite_code: z.string().nullable(),
    invite_code_rotated_at: iso.nullable(),
    temp_permissions: z
      .object({ tempCanBuild: z.boolean(), tempCanSpendShared: z.boolean(), tempCanDriveShared: z.boolean() })
      .strict(),
    status: z.enum(["active", "fulfilled", "deleted"]),
    storage_tier: z.enum(["full", "compacted_logs", "compacted_ledgers"]),
    stored_bytes: int.nonnegative(),
    shine_polished: int.nonnegative(),
    wallet_lumens: z.number(),
    game_data_version: z.string(),
    playtime_s: bigintText,
    created_at: iso,
    last_played_at: iso,
    lease_instance: z.string().nullable(),
    lease_room_id: z.string().nullable(),
    lease_expires_at: iso.nullable(),
  })
  .strict()
  .refine((c) => (c.shift_type === "solo" ? c.max_players === 1 : c.max_players >= 2), {
    message: "max_players does not match shift_type (contracts_max_players_check)",
  });

export const contractMemberRow = z
  .object({
    contract_id: uuid,
    player_id: uuid,
    role: z.enum(["holder", "supervisor", "staff", "temp"]),
    status: z.enum(["active", "banned"]),
    joined_at: iso,
    last_seen_at: iso,
    playtime_s: bigintText,
    banned_at: iso.nullable(),
    banned_by: uuid.nullable(),
    ban_reason: z.enum(["griefing", "harassment", "cheating", "other"]).nullable(),
  })
  .strict();

export const contractSaveRow = z
  .object({
    contract_id: uuid,
    slot,
    ...saveColumns,
    sim_tick: bigintText,
    saved_at: iso,
    saved_by: z.string(),
    parent_seq: bigintText.nullable(),
    origin_kind: z.enum(["room", "solo"]),
  })
  .strict();

export const contractDustChunkRow = z.object({ contract_id: uuid, ...chunkColumns }).strict();

export const contractSaveArchiveRow = z
  .object({
    archive_id: uuid,
    contract_id: uuid,
    slot,
    ...saveColumns,
    sim_tick: bigintText,
    saved_at: iso,
    saved_by: z.string(),
    parent_seq: bigintText.nullable(),
    origin_kind: z.string(),
    archived_at: iso,
    archive_reason: z.string(),
  })
  .strict();

export const contractDustChunkArchiveRow = z.object({ archive_id: uuid, contract_id: uuid, ...chunkColumns }).strict();

export const opsUsageDailyRow = z
  .object({
    day: dateText,
    bytes_out: bigintText,
    bytes_in: bigintText,
    bot_bytes_out: bigintText,
    instance_seconds: bigintText,
    room_seconds: bigintText,
    player_seconds: bigintText,
    peak_clients: int,
    peak_rooms: int,
    rooms_refused: int,
    boots: int,
    db_bytes: bigintText,
    saves_bytes: bigintText,
    contracts_by_tier: z.record(z.string(), z.number()),
    updated_at: iso,
  })
  .strict();

/** Where-clause fragment limiting a table to one Contract; `null` = the table is skipped in a Contract-scoped export. */
export type ScopeFragment = ReturnType<Sql> | null;

export interface TableSpec {
  readonly name: string;
  /** Primary key columns: export order and duplicate detection on import. */
  readonly pk: readonly string[];
  readonly schema: z.ZodType<Record<string, unknown>>;
  /** Rows per page; small for blob tables so one page stays well under the memory budget. */
  readonly pageSize: number;
  /** Adjusts an encoded row (the `date` column arrives as a UTC-midnight Date and is written as YYYY-MM-DD). */
  readonly fixRow?: (row: Record<string, unknown>) => Record<string, unknown>;
  scoped(sql: Sql, contractId: string): ScopeFragment;
}

/** Players referenced by one Contract: owner, members, and whoever banned a member. */
const contractPlayers = (sql: Sql, contractId: string) => sql`(
  select owner_player_id from contracts where id = ${contractId}
  union select player_id from contract_members where contract_id = ${contractId}
  union select banned_by from contract_members where contract_id = ${contractId} and banned_by is not null
)`;

/** Dependency order: a table appears after every table it references. */
export const TABLES: readonly TableSpec[] = [
  {
    name: "players",
    pk: ["id"],
    schema: playerRow,
    pageSize: 500,
    scoped: (sql, id) => sql`where id in ${contractPlayers(sql, id)}`,
  },
  {
    name: "profiles",
    pk: ["player_id"],
    schema: profileRow,
    pageSize: 200,
    scoped: (sql, id) => sql`where player_id in ${contractPlayers(sql, id)}`,
  },
  {
    name: "identities",
    pk: ["id"],
    schema: identityRow,
    pageSize: 500,
    scoped: (sql, id) => sql`where player_id in ${contractPlayers(sql, id)}`,
  },
  { name: "contracts", pk: ["id"], schema: contractRow, pageSize: 200, scoped: (sql, id) => sql`where id = ${id}` },
  {
    name: "contract_members",
    pk: ["contract_id", "player_id"],
    schema: contractMemberRow,
    pageSize: 500,
    scoped: (sql, id) => sql`where contract_id = ${id}`,
  },
  {
    name: "contract_saves",
    pk: ["contract_id", "slot"],
    schema: contractSaveRow,
    pageSize: 10,
    scoped: (sql, id) => sql`where contract_id = ${id}`,
  },
  {
    name: "contract_dust_chunks",
    pk: ["contract_id", "chunk_id", "ver"],
    schema: contractDustChunkRow,
    pageSize: 50,
    scoped: (sql, id) => sql`where contract_id = ${id}`,
  },
  {
    name: "contract_save_archives",
    pk: ["archive_id", "slot"],
    schema: contractSaveArchiveRow,
    pageSize: 10,
    scoped: (sql, id) => sql`where contract_id = ${id}`,
  },
  {
    name: "contract_dust_chunk_archives",
    pk: ["archive_id", "chunk_id", "ver"],
    schema: contractDustChunkArchiveRow,
    pageSize: 50,
    scoped: (sql, id) => sql`where contract_id = ${id}`,
  },
  {
    name: "ops_usage_daily",
    pk: ["day"],
    schema: opsUsageDailyRow,
    pageSize: 500,
    fixRow: (row) => ({ ...row, day: typeof row.day === "string" ? row.day.slice(0, 10) : row.day }),
    scoped: () => null,
  },
];

/** Tables that a Contract-scoped export skips (no Contract owns them). */
export const GLOBAL_ONLY_TABLES: readonly string[] = ["ops_usage_daily"];

export const TABLE_NAMES: readonly string[] = TABLES.map((t) => t.name);

/** Row -> JSON-safe value: Date -> ISO, bytea -> { $bytes }, everything else unchanged. */
export function encodeValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return { $bytes: Buffer.from(value).toString("base64") };
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(encodeValue);
  return value;
}

export function encodeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) out[key] = encodeValue(value);
  return out;
}

/** Manifest written next to the table files. */
export const manifestSchema = z
  .object({
    format: z.literal(DUMP_FORMAT),
    formatVersion: z.literal(DUMP_FORMAT_VERSION),
    exportedAt: iso,
    dbSchema: z.string(),
    scope: z.union([
      z.object({ kind: z.literal("all") }).strict(),
      z.object({ kind: z.literal("contract"), contractId: uuid }).strict(),
    ]),
    tables: z.record(
      z.string(),
      z
        .object({ rows: int.nonnegative(), bytes: int.nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })
        .strict(),
    ),
    excludedTables: z.array(z.string()),
    /** Tables that exist in the database but are not covered by this dump format (needs a dump-spec update). */
    uncoveredTables: z.array(z.string()),
  })
  .strict();

export type Manifest = z.infer<typeof manifestSchema>;
