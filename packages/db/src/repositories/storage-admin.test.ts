// Storage measurement and archive/usage pruning against PGlite with the generated migrations applied (M4-09).
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, MIGRATIONS_TABLE } from "../migrate.ts";
import * as schema from "../schema/index.ts";
import { uuidv7 } from "../ids.ts";
import { createPostgresRepository, type PgDb } from "./postgres.ts";
import { createPostgresRoomRepository } from "./room-postgres.ts";
import { createRoomArchiveAdmin } from "./room-archive-admin.ts";
import { createNoopStorageAdmin, createStorageAdmin } from "./storage-admin.ts";
import type { LeaseOwner } from "./room-types.ts";

const SCHEMA = "_a9";
const DAY = 86_400_000;
const T0 = Date.parse("2026-06-01T12:00:00.000Z");
let pg: PGlite;
let db: PgDb;
let now = T0;
let counter = 9000;
const hex = (): string => (counter++).toString(16).padStart(64, "0");
const fill = (n: number): Uint8Array => new Uint8Array(64).fill(n);
const lease = (contractId: string): LeaseOwner => ({ contractId, instance: "a", roomId: contractId });

beforeAll(async () => {
  pg = new PGlite();
  await pg.waitReady;
  await pg.exec(`create schema "${SCHEMA}"; set search_path to "${SCHEMA}"`);
  const orm = drizzle(pg, { schema });
  await migrate(orm, {
    migrationsFolder: DEFAULT_MIGRATIONS_FOLDER,
    migrationsSchema: SCHEMA,
    migrationsTable: MIGRATIONS_TABLE,
  });
  db = orm as unknown as PgDb;
}, 120_000);

afterAll(async () => {
  await pg.close();
});

/** A Contract with `n` archives, `spacingDays` apart, the newest at T0 + (n * spacingDays) days. */
async function contractWithArchives(n: number, spacingDays: number) {
  now = T0;
  const moon = createPostgresRepository(db, { clock: () => new Date(now) });
  const playerId = uuidv7();
  await moon.createGuest({
    playerId,
    displayName: "Pruner",
    recoveryHash: hex(),
    token: { id: uuidv7(), hash: hex(), expiresAt: new Date(now + DAY), familyId: uuidv7() },
  });
  const contractId = uuidv7();
  await moon.createContract({
    id: contractId,
    ownerPlayerId: playerId,
    name: "Pruned Moon",
    shiftType: "private",
    maxPlayers: 4,
    gridM: 128,
    plotCount: 163842,
    seed: "1",
    inviteCode: `P${counter++}`,
    ownedQuota: 3,
  });
  const rooms = createPostgresRoomRepository(db, { clock: () => new Date(now), gameDataVersion: "1.3" });
  await rooms.acquireLease(lease(contractId));
  const archiveIds: string[] = [];
  for (let i = 1; i <= n; i++) {
    now = T0 + i * spacingDays * DAY;
    await rooms.commitRoomCheckpoint({
      owner: lease(contractId),
      simTick: i,
      chunks: [{ chunkId: 1, payload: fill(i) }],
      bakeHash: "ab".repeat(32),
      state: { walletLm: i },
    });
    const archived = (await rooms.archiveRoomSave(lease(contractId), "bake_mismatch")) as { archiveId: string };
    archiveIds.push(archived.archiveId);
  }
  return { contractId, rooms, archiveIds };
}

const archiveIdsLeft = async (): Promise<Set<string>> =>
  new Set(
    (await pg.query<{ archive_id: string }>("select distinct archive_id from contract_save_archives")).rows.map(
      (r) => r.archive_id,
    ),
  );

const chunkArchiveRows = async (): Promise<number> =>
  (await pg.query<{ n: number }>("select count(*)::int as n from contract_dust_chunk_archives")).rows[0]!.n;

describe("storage admin", () => {
  it("measures the database, the schema and the save tables", async () => {
    const admin = createStorageAdmin(db);
    const m = await admin.measure();
    expect(m.databaseBytes).toBeGreaterThan(0);
    expect(m.schemaBytes).toBeGreaterThan(0);
    expect(m.savesBytes).toBeGreaterThan(0);
    expect(m.savesBytes).toBeLessThanOrEqual(m.schemaBytes);
    expect(m.archiveBytes).toBeLessThanOrEqual(m.savesBytes);
  });

  it("keeps the newest N archives per Contract and deletes older ones past the cutoff", async () => {
    await pg.exec("truncate table players cascade");
    const admin = createStorageAdmin(db);
    const a = await contractWithArchives(5, 10); // archived at +10, +20, +30, +40, +50 days
    const b = await contractWithArchives(2, 10); // +10, +20
    expect((await archiveIdsLeft()).size).toBe(7);
    const chunkRowsBefore = await chunkArchiveRows();
    expect(chunkRowsBefore).toBeGreaterThan(0);
    const cutoff = new Date(T0 + 45 * DAY);

    const dry = await admin.pruneArchives({ keepPerContract: 2, olderThan: cutoff, dryRun: true });
    expect(dry).toMatchObject({ archives: 3, dryRun: true }); // a keeps +50 and +40; +10,+20,+30 go; b keeps both
    expect((await archiveIdsLeft()).size).toBe(7);
    expect(await chunkArchiveRows()).toBe(chunkRowsBefore);

    const done = await admin.pruneArchives({ keepPerContract: 2, olderThan: cutoff });
    expect(done.archives).toBe(3);
    expect(done.headerRows).toBeGreaterThan(0);
    expect(done.chunkRows).toBeGreaterThan(0);
    expect(done.blobBytes).toBeGreaterThan(0);
    expect(await chunkArchiveRows()).toBe(chunkRowsBefore - done.chunkRows);
    const left = await archiveIdsLeft();
    expect(left.size).toBe(4);
    expect(left.has(a.archiveIds[4]!)).toBe(true);
    expect(left.has(a.archiveIds[3]!)).toBe(true);
    expect(left.has(a.archiveIds[0]!)).toBe(false);
    expect(left.has(b.archiveIds[0]!)).toBe(true);

    // A second run finds nothing: idempotent.
    expect(await admin.pruneArchives({ keepPerContract: 2, olderThan: cutoff })).toMatchObject({ archives: 0 });
  });

  it("never deletes archives newer than the cutoff, and a kept archive still restores", async () => {
    await pg.exec("truncate table players cascade");
    const admin = createStorageAdmin(db);
    const { contractId, rooms, archiveIds } = await contractWithArchives(3, 1);
    expect(await admin.pruneArchives({ keepPerContract: 0, olderThan: new Date(T0) })).toMatchObject({ archives: 0 });
    // keep=1, cutoff after all: only the two older go; the newest survives and can be restored.
    expect(await admin.pruneArchives({ keepPerContract: 1, olderThan: new Date(T0 + 30 * DAY) })).toMatchObject({
      archives: 2,
    });
    await rooms.releaseLease(lease(contractId));
    const restored = await createRoomArchiveAdmin(db, { clock: () => new Date(now) }).restoreArchive({
      contractId,
      archiveId: archiveIds[2]!,
      apply: true,
    });
    expect(restored.kind).toBe("restored");
  });

  it("caps one run at maxArchives, oldest first", async () => {
    await pg.exec("truncate table players cascade");
    const admin = createStorageAdmin(db);
    const { archiveIds } = await contractWithArchives(4, 1);
    const run = await admin.pruneArchives({ keepPerContract: 0, olderThan: new Date(T0 + 99 * DAY), maxArchives: 2 });
    expect(run.archives).toBe(2);
    expect([...(await archiveIdsLeft())].sort()).toEqual([archiveIds[2]!, archiveIds[3]!].sort());
  });

  it("prunes ops_usage_daily rows before a day and rejects a malformed day", async () => {
    await pg.exec("insert into ops_usage_daily (day) values ('2025-01-01'), ('2026-06-01'), ('2026-06-02')");
    const admin = createStorageAdmin(db);
    expect(await admin.pruneOpsUsage("2026-06-02")).toBe(2);
    expect((await pg.query("select day from ops_usage_daily")).rows).toHaveLength(1);
    await expect(admin.pruneOpsUsage("2026-6-2 or 1=1")).rejects.toThrow(RangeError);
  });

  it("the memory driver admin is a safe no-op", async () => {
    const noop = createNoopStorageAdmin();
    expect((await noop.measure()).databaseBytes).toBe(0);
    expect(await noop.pruneArchives({ keepPerContract: 1, olderThan: new Date() })).toMatchObject({ archives: 0 });
    expect(await noop.pruneOpsUsage("2026-01-01")).toBe(0);
  });
});
