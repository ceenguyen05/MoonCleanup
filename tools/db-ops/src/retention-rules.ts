// Retention rules (data-model.md sections 5 and 5.1) expressed as parameterised SQL (postgres.js tagged templates; the
// only interpolated values are numbers bound as parameters or fixed table identifiers). Every rule can COUNT its
// candidates and measure the blob bytes they hold; "apply" rules can also delete in small batches. Report-only rules
// describe compaction that the game server's daily job owns (it needs the room lease and the chunk codec), so this tool
// never rewrites save blobs.
//
// Caveat repeated in the docs: a DELETE frees space for reuse inside Postgres; the Neon "logical size" falls only after
// autovacuum has run (and VACUUM FULL is NOT run by this tool: it locks the table).

import type { Sql } from "./connect.ts";
import { toNumber } from "./format.ts";

/** Thresholds from data-model.md section 5 / 5.1. Overridable on the command line for what-if runs. */
export interface RetentionThresholds {
  readonly guestInactiveDays: number;
  readonly tempMemberInactiveDays: number;
  readonly opsUsageDays: number;
  readonly tokenGraceDays: number;
  readonly abandonedStage1Days: number;
  readonly abandonedStage2Days: number;
  readonly archiveDays: number;
  /** Approximate bytes a Contract keeps after stage 2 (plot states and remaining bytes only), data-model.md 5.1. */
  readonly stage2KeepBytes: number;
}

export const DEFAULT_THRESHOLDS: RetentionThresholds = {
  guestInactiveDays: 365,
  tempMemberInactiveDays: 90,
  opsUsageDays: 400,
  tokenGraceDays: 7,
  abandonedStage1Days: 30,
  abandonedStage2Days: 90,
  archiveDays: 180,
  stage2KeepBytes: 50 * 1024,
};

export interface RuleCount {
  readonly candidates: number;
  /** Blob bytes held by the candidates (exact for save data), or an estimate from the average row size. */
  readonly bytes: number;
  readonly bytesExact: boolean;
}

export interface RetentionRule {
  readonly id: string;
  readonly title: string;
  /** `apply` rules delete rows; `report` rules only measure. */
  readonly kind: "apply" | "report";
  /** Apply rules that need an extra opt-in flag (data that the docs say is "never deleted" by default). */
  readonly optIn?: "include-archives";
  readonly note: string;
  /** Bytes the plan would free if it ran (null = unknown; not added to the projection). */
  reclaim(count: RuleCount, t: RetentionThresholds): number | null;
  count(sql: Sql, t: RetentionThresholds, avgRowBytes: ReadonlyMap<string, number>): Promise<RuleCount>;
  /** Deletes at most `maxRows` candidates; returns how many were removed. Only for kind `apply`. */
  apply?(sql: Sql, t: RetentionThresholds, maxRows: number): Promise<number>;
}

interface CountRow {
  n: string;
  bytes: string;
}

/** Save-blob bytes of one Contract: live slots + live chunks + archived slots + archived chunks. `id` is a SQL fragment. */
function contractBytes(sql: Sql, id: ReturnType<Sql>) {
  return sql`(
    coalesce((select sum(blob_size) from contract_saves where contract_id = ${id}), 0)
    + coalesce((select sum(blob_size) from contract_dust_chunks where contract_id = ${id}), 0)
    + coalesce((select sum(blob_size) from contract_save_archives where contract_id = ${id}), 0)
    + coalesce((select sum(blob_size) from contract_dust_chunk_archives where contract_id = ${id}), 0)
  )`;
}

const days = (n: number): number => Math.max(0, Math.floor(n));

function rowCount(rows: readonly CountRow[], estimateBytes?: (n: number) => number): RuleCount {
  const row = rows[0];
  const candidates = toNumber(row?.n);
  if (estimateBytes !== undefined) return { candidates, bytes: estimateBytes(candidates), bytesExact: false };
  return { candidates, bytes: toNumber(row?.bytes), bytesExact: true };
}

const reclaimAll = (c: RuleCount): number => c.bytes;

export function buildRules(): readonly RetentionRule[] {
  return [
    {
      id: "refresh-tokens",
      title: "Expired, or revoked/replaced over the grace period, refresh tokens",
      kind: "apply",
      note: "data-model 5: daily. Sessions only; players re-login with their recovery code at worst.",
      reclaim: reclaimAll,
      async count(sql, t, avg) {
        const rows = await sql<CountRow[]>`
          select count(*)::text as n, '0' as bytes from refresh_tokens
          where expires_at < now()
             or revoked_at < now() - make_interval(days => ${days(t.tokenGraceDays)})
             or replaced_at < now() - make_interval(days => ${days(t.tokenGraceDays)})`;
        return rowCount(rows, (n) => n * (avg.get("refresh_tokens") ?? 250));
      },
      async apply(sql, t, maxRows) {
        const res = await sql`
          delete from refresh_tokens where id in (
            select id from refresh_tokens
            where expires_at < now()
               or revoked_at < now() - make_interval(days => ${days(t.tokenGraceDays)})
               or replaced_at < now() - make_interval(days => ${days(t.tokenGraceDays)})
            limit ${maxRows})`;
        return res.count;
      },
    },
    {
      id: "ops-usage",
      title: "ops_usage_daily rows past retention",
      kind: "apply",
      note: "data-model 5: 400 days. The primary key on day serves the delete.",
      reclaim: reclaimAll,
      async count(sql, t, avg) {
        const rows = await sql<CountRow[]>`
          select count(*)::text as n, '0' as bytes from ops_usage_daily
          where day < current_date - ${days(t.opsUsageDays)}::int`;
        return rowCount(rows, (n) => n * (avg.get("ops_usage_daily") ?? 200));
      },
      async apply(sql, t, maxRows) {
        const res = await sql`
          delete from ops_usage_daily where day in (
            select day from ops_usage_daily where day < current_date - ${days(t.opsUsageDays)}::int limit ${maxRows})`;
        return res.count;
      },
    },
    {
      id: "temp-members",
      title: "Temp memberships unseen past retention (not banned)",
      kind: "apply",
      note: "data-model 5: role=temp, unseen 90 days. Banned rows are kept (bans live here).",
      reclaim: reclaimAll,
      async count(sql, t, avg) {
        const rows = await sql<CountRow[]>`
          select count(*)::text as n, '0' as bytes from contract_members
          where role = 'temp' and status = 'active'
            and last_seen_at < now() - make_interval(days => ${days(t.tempMemberInactiveDays)})`;
        return rowCount(rows, (n) => n * (avg.get("contract_members") ?? 150));
      },
      async apply(sql, t, maxRows) {
        const res = await sql`
          delete from contract_members m using (
            select contract_id, player_id from contract_members
            where role = 'temp' and status = 'active'
              and last_seen_at < now() - make_interval(days => ${days(t.tempMemberInactiveDays)})
            limit ${maxRows}
          ) d where m.contract_id = d.contract_id and m.player_id = d.player_id`;
        return res.count;
      },
    },
    {
      id: "deleted-contracts",
      title: "Contracts with status=deleted (hard delete, cascades saves and chunks)",
      kind: "apply",
      note: "data-model 5: hard delete immediately on request; this catches any left behind.",
      reclaim: reclaimAll,
      async count(sql) {
        const rows = await sql<CountRow[]>`
          select count(*)::text as n, coalesce(sum(${contractBytes(sql, sql`c.id`)}), 0)::text as bytes
          from contracts c where c.status = 'deleted'`;
        return rowCount(rows);
      },
      async apply(sql, _t, maxRows) {
        // Small batches: each delete cascades into blob-heavy tables inside the 60 s statement budget.
        const res = await sql`
          delete from contracts where id in (select id from contracts where status = 'deleted' limit ${Math.min(maxRows, 20)})`;
        return res.count;
      },
    },
    {
      id: "stale-guests",
      title: "Guest players inactive past retention with no co-played owned Contracts",
      kind: "apply",
      note:
        "data-model 5: 365 days, at most 500 per run. Cascades profile, identities, tokens, memberships and owned Contracts. " +
        "Guests whose Contracts have other members need a Holder transfer first and are never deleted by this tool.",
      reclaim: reclaimAll,
      async count(sql, t, avg) {
        const rows = await sql<CountRow[]>`
          select count(*)::text as n,
                 coalesce(sum((select coalesce(sum(${contractBytes(sql, sql`c.id`)}), 0)
                               from contracts c where c.owner_player_id = p.id)), 0)::text as bytes
          from players p
          where p.is_guest and p.last_seen_at < now() - make_interval(days => ${days(t.guestInactiveDays)})
            and not exists (
              select 1 from contracts c join contract_members m on m.contract_id = c.id
              where c.owner_player_id = p.id and c.status <> 'deleted' and m.player_id <> p.id)`;
        const base = rowCount(rows);
        // Add the small per-player rows (player, profile, identity) that the save-blob sum does not include.
        const perPlayer = (avg.get("players") ?? 100) + (avg.get("profiles") ?? 300) + (avg.get("identities") ?? 200);
        return { ...base, bytes: base.bytes + base.candidates * perPlayer, bytesExact: false };
      },
      async apply(sql, t, maxRows) {
        const res = await sql`
          delete from players where id in (
            select p.id from players p
            where p.is_guest and p.last_seen_at < now() - make_interval(days => ${days(t.guestInactiveDays)})
              and not exists (
                select 1 from contracts c join contract_members m on m.contract_id = c.id
                where c.owner_player_id = p.id and c.status <> 'deleted' and m.player_id <> p.id)
            order by p.last_seen_at
            limit ${Math.min(maxRows, 500)})`;
        return res.count;
      },
    },
    {
      id: "guests-need-transfer",
      title: "Inactive guests BLOCKED on a Holder transfer (owned Contract has other members)",
      kind: "report",
      note: "Needs the server transfer flow (holder_transferred audit + member notice). Not deleted by this tool.",
      reclaim: () => null,
      async count(sql, t) {
        const rows = await sql<CountRow[]>`
          select count(*)::text as n, '0' as bytes from players p
          where p.is_guest and p.last_seen_at < now() - make_interval(days => ${days(t.guestInactiveDays)})
            and exists (
              select 1 from contracts c join contract_members m on m.contract_id = c.id
              where c.owner_player_id = p.id and c.status <> 'deleted' and m.player_id <> p.id)`;
        return { candidates: toNumber(rows[0]?.n), bytes: 0, bytesExact: true };
      },
    },
    {
      id: "old-archives",
      title: "Room save archives (migration 0004) older than the archive window",
      kind: "apply",
      optIn: "include-archives",
      note:
        "Archives are old checkpoint generations moved aside on a terrain-bake mismatch or pre_restore. The docs say they are " +
        "never deleted automatically; this rule only runs with --include-archives and only for archives past the window.",
      reclaim: reclaimAll,
      async count(sql, t) {
        const rows = await sql<CountRow[]>`
          with old as (
            select distinct archive_id from contract_save_archives
            where archived_at < now() - make_interval(days => ${days(t.archiveDays)}))
          select (select count(*) from old)::text as n,
                 (coalesce((select sum(blob_size) from contract_save_archives where archive_id in (select archive_id from old)), 0)
                + coalesce((select sum(blob_size) from contract_dust_chunk_archives where archive_id in (select archive_id from old)), 0))::text as bytes`;
        return rowCount(rows);
      },
      async apply(sql, t, maxRows) {
        const deleted = await sql.begin(async (tx) => {
          const ids = await tx<{ archive_id: string }[]>`
            select distinct archive_id from contract_save_archives
            where archived_at < now() - make_interval(days => ${days(t.archiveDays)})
            limit ${Math.min(maxRows, 50)}`;
          if (ids.length === 0) return 0;
          const list = ids.map((r) => r.archive_id);
          await tx`delete from contract_dust_chunk_archives where archive_id in ${tx(list)}`;
          await tx`delete from contract_save_archives where archive_id in ${tx(list)}`;
          return list.length;
        });
        return deleted;
      },
    },
    {
      id: "abandoned-stage-1",
      title: "Abandoned Contracts due for stage 1 (drop stroke logs, tier compacted_logs)",
      kind: "report",
      note: "Server daily job (<= 20 per run, needs the lease and the DUST_CHUNK codec). Reclaim unknown here: the bytes shown are an upper bound.",
      reclaim: () => null,
      async count(sql, t) {
        const rows = await sql<CountRow[]>`
          select count(*)::text as n, coalesce(sum(${contractBytes(sql, sql`c.id`)}), 0)::text as bytes
          from contracts c
          where c.status = 'active' and c.storage_tier = 'full' and c.lease_expires_at is null
            and c.last_played_at < now() - make_interval(days => ${days(t.abandonedStage1Days)})`;
        return rowCount(rows);
      },
    },
    {
      id: "abandoned-stage-2",
      title: "Abandoned (or fulfilled and idle) Contracts due for stage 2 (drop ledgers, tier compacted_ledgers)",
      kind: "report",
      note: "Server daily job. A Contract keeps about 50 KB (data-model 5.1); the estimate assumes exactly that. Includes fulfilled Contracts idle past the window.",
      reclaim: (c, t) => Math.max(0, c.bytes - c.candidates * t.stage2KeepBytes),
      async count(sql, t) {
        const rows = await sql<CountRow[]>`
          select count(*)::text as n, coalesce(sum(${contractBytes(sql, sql`c.id`)}), 0)::text as bytes
          from contracts c
          where c.status in ('active', 'fulfilled') and c.storage_tier <> 'compacted_ledgers' and c.lease_expires_at is null
            and c.last_played_at < now() - make_interval(days => ${days(t.abandonedStage2Days)})`;
        return rowCount(rows);
      },
    },
    {
      id: "fulfilled-idle",
      title: "Subset of stage 2: Contracts with status=fulfilled (the save is a finished world)",
      kind: "report",
      note: "Informational breakdown, already counted in stage 2.",
      reclaim: () => null,
      async count(sql, t) {
        const rows = await sql<CountRow[]>`
          select count(*)::text as n, coalesce(sum(${contractBytes(sql, sql`c.id`)}), 0)::text as bytes
          from contracts c
          where c.status = 'fulfilled' and c.storage_tier <> 'compacted_ledgers'
            and c.last_played_at < now() - make_interval(days => ${days(t.abandonedStage2Days)})`;
        return rowCount(rows);
      },
    },
  ];
}
