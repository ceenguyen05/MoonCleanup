// Return to solo (`set_shift_type {solo}`): a final checkpoint that fails keeps the room, the lease and every client, and
// tells the Holder; a later attempt that stores it ends the room. Memory store with a switchable failure, no database.
import { ColyseusTestServer } from "@colyseus/testing";
import { matchMaker } from "@colyseus/core";
import {
  CloseCode,
  IntentRefusedPayloadSchema,
  MESSAGE_CATALOG,
  PROTOCOL_VERSION,
  STANDARD_GRID_PARAMS,
} from "@moon-cleanup/shared";
import { loadGameData } from "@moon-cleanup/game-data";
import { createPlotGrid } from "@moon-cleanup/world";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGameServer, type GameServer } from "../game-server";
import type { NetLogger } from "../http-routes";
import { JoinTickets } from "./join-ticket";
import { SHIFT_JOIN_PATH, type ShiftMember } from "./shift-join";
import { MemoryShiftDustStore, type ShiftRoomState, type StoredDustChunk } from "./shift-persistence";
import { RETURN_TO_SOLO_SAVE_FAILED, type ShiftRoom } from "./shift-room";

const ALLOWED = "http://localhost:5178";
const silent: NetLogger = { info() {}, warn() {}, error() {}, debug() {} };
const contractId = (n: number) => `00000000-0000-4000-8000-0000000005${n.toString(16).padStart(2, "0")}`;
const pid = (i: number) => `00000000-0000-4000-8000-0000000006${i.toString(16).padStart(2, "0")}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Memory store whose writes can fail (storage full, database unreachable) and which records releases. */
class SwitchableStore extends MemoryShiftDustStore {
  failing = false;
  attempts = 0;
  readonly released: string[] = [];
  readonly lost = new Map<string, () => void>();

  override save(
    id: string,
    chunks: readonly StoredDustChunk[],
    simTick: number,
    state?: ShiftRoomState,
  ): Promise<void> {
    this.attempts++;
    if (this.failing) return Promise.reject(Object.assign(new Error("storage full"), { code: "STORAGE_FULL" }));
    return super.save(id, chunks, simTick, state);
  }

  release(id: string): Promise<void> {
    this.released.push(id);
    return Promise.resolve();
  }

  onLeaseLost(id: string, listener: () => void): () => void {
    this.lost.set(id, listener);
    return () => this.lost.delete(id);
  }
}

const store = new SwitchableStore();
let server: GameServer;
let testServer: ColyseusTestServer;
let BASE = "";

beforeAll(async () => {
  const grid = createPlotGrid(STANDARD_GRID_PARAMS);
  server = await createGameServer({
    port: 0,
    admission: { maxRooms: 8, maxClients: 16, maxSeatsPerIp: 16, roomCreatesPerIpPerMin: 100 },
    routes: [],
    allowedOrigins: [ALLOWED],
    logger: silent,
    rates: { simTickHz: 20, snapshotHz: 10 },
    serverBuild: "test-build",
    transport: "ws",
    helloRoom: false,
    shift: {
      data: loadGameData(),
      world: { grid, ground: { heightAtXYZ: () => 0 } },
      verifyToken: (t) => Promise.resolve(t.startsWith("tok-") ? { playerId: t.slice(4) } : null),
      membership: (playerId): Promise<ShiftMember | null> =>
        Promise.resolve({ role: playerId === pid(0) ? "holder" : "staff", displayName: "P", shiftType: "private" }),
      tickets: new JoinTickets(),
      seatHoldS: 1,
      dustStore: store,
    },
  });
  const port = await server.listen();
  BASE = `http://127.0.0.1:${port}`;
  Reflect.set(server.colyseus, "port", port);
  testServer = new ColyseusTestServer(server.colyseus);
  testServer.sdk.http.options.headers = { Origin: ALLOWED };
});

afterAll(async () => {
  store.failing = false;
  await server.gracefullyShutdown();
});

async function join(i: number, contract: string) {
  const res = await fetch(`${BASE}${SHIFT_JOIN_PATH.replace(":id", contract)}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ALLOWED,
      "true-client-ip": "203.0.113.97",
      authorization: `Bearer tok-${pid(i)}`,
    },
    body: JSON.stringify({ protocolVersion: PROTOCOL_VERSION, clientBuild: "t" }),
  });
  expect(res.status).toBe(200);
  const { reservation } = (await res.json()) as { reservation: never };
  const room = await testServer.sdk.consumeSeatReservation(reservation);
  let closed: number | undefined;
  const messages = new Map<string, unknown[]>();
  room.onMessage("*", (type: string | number, m: unknown) => {
    const list = messages.get(String(type)) ?? [];
    list.push(m);
    messages.set(String(type), list);
  });
  room.onLeave((code: number) => (closed = code));
  return { room, closed: () => closed, got: (type: string) => messages.get(type) ?? [] };
}

const localRoom = (id: string) => matchMaker.getLocalRoomById(id) as unknown as ShiftRoom;
const C = MESSAGE_CATALOG;
let next = 0;

describe("ShiftRoom Return to solo", () => {
  it("a failed final save ends nothing and the next attempt stores, releases and closes", async () => {
    store.failing = false;
    const contract = contractId(next++);
    const holder = await join(0, contract);
    const mate = await join(1, contract);
    const room = localRoom(holder.room.roomId);
    const persistence = room.persistence!;
    room.core.ledger.setChunkDirty(3); // progress since the last checkpoint

    store.failing = true;
    holder.room.send(C.SET_SHIFT_TYPE.id, { shiftType: "solo" });
    await expect.poll(() => holder.got(C.INTENT_REFUSED.id).length, { timeout: 10_000 }).toBe(1);
    const refused = IntentRefusedPayloadSchema.parse(holder.got(C.INTENT_REFUSED.id)[0]);
    expect(refused).toMatchObject({ kind: "set_shift_type", code: RETURN_TO_SOLO_SAVE_FAILED });
    expect(store.attempts).toBeGreaterThan(0);
    // Nobody was disconnected or told "solo"; only the Holder got the notice; lease, persistence and dirty data stay.
    await sleep(200);
    expect(holder.closed()).toBeUndefined();
    expect(mate.closed()).toBeUndefined();
    expect(holder.got(C.SHIFT_TYPE_CHANGED.id)).toEqual([]);
    expect(mate.got(C.SHIFT_TYPE_CHANGED.id)).toEqual([]);
    expect(mate.got(C.INTENT_REFUSED.id)).toEqual([]);
    expect(store.released).not.toContain(contract);
    expect(store.lost.has(contract)).toBe(true);
    expect(room.persistence).toBe(persistence);
    expect(room.core.ledger.isChunkDirty(3)).toBe(true);
    expect(room.locked).toBe(false);
    // The loop runs again, its checkpoints retry with backoff, and members still join this room.
    const tick = room.core.sim.tick;
    await expect.poll(() => room.core.sim.tick, { timeout: 5000 }).toBeGreaterThan(tick + 5);
    const tries = store.attempts;
    await expect.poll(() => store.attempts, { timeout: 10_000 }).toBeGreaterThan(tries);
    const late = await join(2, contract);
    expect(late.room.roomId).toBe(holder.room.roomId);

    // A second failing attempt answers again (not swallowed by the first one).
    holder.room.send(C.SET_SHIFT_TYPE.id, { shiftType: "solo" });
    await expect.poll(() => holder.got(C.INTENT_REFUSED.id).length, { timeout: 10_000 }).toBe(2);

    store.failing = false;
    const saves = store.saves;
    holder.room.send(C.SET_SHIFT_TYPE.id, { shiftType: "solo" });
    for (const c of [holder, mate, late]) {
      await expect.poll(() => c.closed(), { timeout: 10_000 }).toBe(CloseCode.CONTRACT_UNAVAILABLE);
      expect(c.got(C.SHIFT_TYPE_CHANGED.id)).toEqual([{ shiftType: "solo" }]);
    }
    expect(store.saves).toBeGreaterThanOrEqual(saves);
    expect((await store.load(contract)).map((c) => c.chunkId)).toContain(3);
    expect(store.released).toEqual([contract]);
    await expect.poll(() => matchMaker.getLocalRoomById(holder.room.roomId), { timeout: 5000 }).toBeUndefined();
    expect(store.released).toEqual([contract]); // dispose neither writes nor releases again
  });

  it("a lease lost during the final save closes the room (4108) without a retry notice", async () => {
    store.failing = false;
    const contract = contractId(next++);
    const holder = await join(0, contract);
    const room = localRoom(holder.room.roomId);
    room.core.ledger.setChunkDirty(1);
    const real = store.save.bind(store);
    store.save = (id) => {
      store.lost.get(id)?.();
      return Promise.reject(Object.assign(new Error("lease lost"), { code: "CONTRACT_UNAVAILABLE" }));
    };
    try {
      holder.room.send(C.SET_SHIFT_TYPE.id, { shiftType: "solo" });
      await expect.poll(() => holder.closed(), { timeout: 10_000 }).toBe(CloseCode.CONTRACT_UNAVAILABLE);
      expect(holder.got(C.INTENT_REFUSED.id)).toEqual([]);
      expect(holder.got(C.SHIFT_TYPE_CHANGED.id)).toEqual([]);
      await expect.poll(() => matchMaker.getLocalRoomById(holder.room.roomId), { timeout: 5000 }).toBeUndefined();
    } finally {
      store.save = real;
    }
  });

  it("the normal dispose path still writes the last checkpoint and releases the lease once", async () => {
    store.failing = false;
    const contract = contractId(next++);
    const holder = await join(0, contract);
    const room = localRoom(holder.room.roomId);
    room.core.ledger.setChunkDirty(2);
    await holder.room.leave();
    await expect.poll(() => matchMaker.getLocalRoomById(holder.room.roomId), { timeout: 5000 }).toBeUndefined();
    await expect.poll(() => store.released.filter((c) => c === contract).length, { timeout: 5000 }).toBe(1);
    expect((await store.load(contract)).map((c) => c.chunkId)).toContain(2);
  });
});
