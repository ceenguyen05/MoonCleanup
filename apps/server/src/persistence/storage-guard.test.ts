// Storage guard, daily maintenance and write refusal (M4-09).
import type { StorageAdmin, StorageMeasurement } from "@moon-cleanup/db";
import { MIB, storageThresholds } from "@moon-cleanup/db";
import { describe, expect, it, vi } from "vitest";
import { createHarness } from "../api/test-harness";
import { DurableShiftDustStore } from "./durable-dust-store";
import { MemoryRoomSaveRepository } from "./memory-room-repository";
import { StorageFullError, StorageGuard } from "./storage-guard";
import {
  createLazyMaintenance,
  MAINTENANCE_FULL_RECHECK_MS,
  MAINTENANCE_RETRY_MS,
  runStorageMaintenance,
} from "./storage-maintenance";

const C = "0190aaaa-0000-7000-8000-000000000001";
const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};
const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const sized = (bytes: number): StorageMeasurement => ({
  databaseBytes: bytes,
  schemaBytes: bytes,
  savesBytes: bytes / 2,
  archiveBytes: bytes / 4,
});

function fakeAdmin(bytes: () => number, pruned = 0): StorageAdmin & { prune: ReturnType<typeof vi.fn> } {
  const prune = vi.fn((input: { keepPerContract: number }) =>
    Promise.resolve({
      archives: pruned,
      headerRows: pruned * 2,
      chunkRows: pruned * 4,
      blobBytes: pruned * 100,
      dryRun: false,
      input,
    }),
  );
  return {
    measure: () => Promise.resolve(sized(bytes())),
    pruneArchives: prune as unknown as StorageAdmin["pruneArchives"],
    pruneOpsUsage: () => Promise.resolve(0),
    prune,
  };
}

describe("storage thresholds", () => {
  it("are fractions of the Neon Free limit, capped at the design's 800/900 MB on bigger plans", () => {
    const free = storageThresholds();
    expect(free.fullBytes).toBe(Math.floor(512 * MIB * 0.8));
    expect(free.fullBytes).toBeLessThan(800 * MIB);
    const big = storageThresholds(4096 * MIB);
    expect(big.fullBytes).toBe(800 * MIB);
    expect(big.emergencyBytes).toBe(900 * MIB);
  });
});

describe("StorageGuard", () => {
  it("fails open, then refuses with a typed error at full and lifts when space returns", () => {
    const onChange = vi.fn();
    const g = new StorageGuard({ onChange });
    expect(() => g.assertWritable()).not.toThrow();
    g.update(g.thresholds.fullBytes);
    expect(g.level).toBe("full");
    expect(() => g.assertWritable()).toThrow(StorageFullError);
    try {
      g.assertWritable();
    } catch (e) {
      expect(e).toMatchObject({ code: "STORAGE_FULL", level: "full" });
    }
    expect(g.refusals).toBe(2);
    g.update(g.thresholds.warnBytes);
    expect(g.level).toBe("warn");
    expect(() => g.assertWritable()).not.toThrow();
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe("room checkpoint refusal", () => {
  it("rejects save with StorageFullError, writes nothing, keeps the link up, and saves again afterwards", async () => {
    const repo = new MemoryRoomSaveRepository();
    const guard = new StorageGuard();
    const store = new DurableShiftDustStore({ repo, instance: "a", writeGate: guard });
    await store.load(C);
    await store.save(C, [{ chunkId: 1, payload: new Uint8Array(64).fill(1) }], 1);
    guard.update(guard.thresholds.fullBytes + 1);
    await expect(store.save(C, [{ chunkId: 2, payload: new Uint8Array(64).fill(2) }], 2)).rejects.toBeInstanceOf(
      StorageFullError,
    );
    expect(store.counters.storageRefused).toBe(1);
    expect(store.link.isDown).toBe(false);
    expect((await repo.loadRoomSave(C))!.simTick).toBe(1); // the refused write never reached the repository
    guard.update(0);
    await store.save(C, [{ chunkId: 2, payload: new Uint8Array(64).fill(2) }], 3);
    expect((await repo.loadRoomSave(C))!.simTick).toBe(3);
    store.dispose();
  });
});

describe("solo checkpoint upload and Contract creation", () => {
  it("answer 507 STORAGE_FULL while full (solo stays local-first) and work again after", async () => {
    let state: "ok" | "full" = "ok";
    const h = createHarness({ storage: () => state });
    const g = await h.call("POST", "/v1/auth/guest", { body: { displayName: "Full Test" }, ip: "198.51.100.77" });
    const token = (g.body as { accessToken: string }).accessToken;
    const created = await h.call("POST", "/v1/contracts", { token, body: { name: "Solo Moon", shiftType: "solo" } });
    const id = (created.body as { contract: { id: string } }).contract.id;
    const path = `/v1/contracts/${id}/solo-checkpoints`;
    state = "full";
    const refused = await h.call("POST", path, { token, rawBody: new Uint8Array(8) });
    expect(refused.status).toBe(507);
    expect(refused.body).toMatchObject({ error: "STORAGE_FULL" });
    expect((await h.call("POST", "/v1/contracts", { token, body: { name: "Another" } })).status).toBe(507);
    expect((await h.call("GET", "/v1/contracts", { token })).status).toBe(200);
    state = "ok";
    expect((await h.call("POST", path, { token, rawBody: new Uint8Array(8) })).status).toBe(400); // normal validation again
  });
});

describe("runStorageMaintenance", () => {
  it("measures, updates the guard, prunes with the normal retention and logs db_size", async () => {
    const guard = new StorageGuard();
    const admin = fakeAdmin(() => 10 * MIB, 2);
    const log = logger();
    const report = await runStorageMaintenance({ admin, guard, logger: log });
    expect(report).toMatchObject({ level: "ok", archivesDeleted: 2 });
    expect(admin.prune.mock.calls[0]![0]).toMatchObject({ keepPerContract: 3 });
    expect(log.info.mock.calls.some((c) => c[1] === "db_size")).toBe(true);
  });

  it("goes to emergency retention (keep 1) and flips the guard to full", async () => {
    const guard = new StorageGuard();
    const admin = fakeAdmin(() => guard.thresholds.emergencyBytes + MIB);
    await runStorageMaintenance({ admin, guard, logger: logger() });
    expect(guard.level).toBe("emergency");
    expect(admin.prune.mock.calls[0]![0]).toMatchObject({ keepPerContract: 1 });
    expect(guard.refusesWrites).toBe(true);
  });

  it("an unmeasurable database rejects and leaves the guard level alone", async () => {
    const guard = new StorageGuard();
    guard.update(guard.thresholds.fullBytes);
    const admin = {
      ...fakeAdmin(() => 0),
      measure: () => Promise.reject(new Error("connect ECONNREFUSED secret-host")),
    };
    await expect(runStorageMaintenance({ admin, guard, logger: logger() })).rejects.toThrow();
    expect(guard.level).toBe("full");
  });
});

describe("createLazyMaintenance", () => {
  it("runs once per day, rechecks hourly while full, retries after a failure, never overlaps, can be disabled", async () => {
    let clock = 0;
    let bytes = 1 * MIB;
    const guard = new StorageGuard();
    const admin = fakeAdmin(() => bytes);
    const log = logger();
    const run = createLazyMaintenance({ admin, guard, logger: log, now: () => clock, intervalMs: 86_400_000 });
    run();
    run();
    await flush();
    expect(admin.prune).toHaveBeenCalledTimes(1);
    clock += 3_600_000;
    run();
    await flush();
    expect(admin.prune).toHaveBeenCalledTimes(1);
    clock += 86_400_000;
    bytes = guard.thresholds.fullBytes + MIB;
    run();
    await flush();
    expect(admin.prune).toHaveBeenCalledTimes(2);
    clock += MAINTENANCE_FULL_RECHECK_MS;
    bytes = 1 * MIB;
    run();
    await flush();
    expect(admin.prune).toHaveBeenCalledTimes(3);
    expect(guard.level).toBe("ok");

    const failing = { ...admin, measure: () => Promise.reject(new Error("db off")) };
    const run2 = createLazyMaintenance({ admin: failing, guard, logger: log, now: () => clock, intervalMs: 1000 });
    run2();
    await flush();
    expect(log.error).toHaveBeenCalledTimes(1);
    clock += MAINTENANCE_RETRY_MS - 1;
    run2();
    await flush();
    expect(log.error).toHaveBeenCalledTimes(1);

    const off = createLazyMaintenance({ admin, guard, logger: log, intervalMs: 0 });
    off();
    await flush();
    expect(admin.prune).toHaveBeenCalledTimes(3);
  });
});
