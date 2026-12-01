// M4-12: Home (Puck Toss) / End (Notice Board) panel actions are range-checked by the sim: a round only starts, and a
// notice only posts, within `reachFromOutpostM` of an Outpost; a round ends `left_break_room` once the member walks off.
import { BREAK_ROOM_RULES } from "@moon-cleanup/game-data";
import {
  NOTICE_PHRASE_IDS,
  type BreakRoomIntent,
  type ContractRole,
  type RequestId,
  type SimEventName,
} from "@moon-cleanup/shared";
import { describe, expect, it } from "vitest";
import { BreakRoomController, type BreakRoomHost } from "./controller";

const RID = "00000000-0000-4000-8000-0000000000b1" as RequestId;
const LAUNCH = { throwMinMps: 2, throwMaxMps: 8, throwCos: 0.8, throwSin: 0.6, throwHeightM: 1.2, gravityMps2: 1.62 };

/** Host whose member stands `distM` from the nearest Outpost (the sim's arc-distance test reduced to a number). */
function host(distM: { v: number }): BreakRoomHost & { events: { name: SimEventName; payload: unknown }[] } {
  const events: { name: SimEventName; payload: unknown }[] = [];
  return {
    tickHz: 20,
    events,
    emit: (name, payload) => void events.push({ name, payload }),
    isPresent: (s) => s === 0,
    ridingOf: () => -1,
    nearOutpost: (_s, reachM) => distM.v <= reachM,
    roleOf: (): ContractRole => "holder",
    displayName: () => "Pat",
    playerId: () => "player-1",
    blocked: () => false,
  };
}

const start: BreakRoomIntent = { kind: "puck_toss_start", requestId: RID };
const post: BreakRoomIntent = { kind: "notice_post", requestId: RID, phraseId: NOTICE_PHRASE_IDS[0]! };

describe("Break Room range checks (Home / End panels)", () => {
  const reach = BREAK_ROOM_RULES.reachFromOutpostM;

  it("Puck Toss starts only within reachFromOutpostM of an Outpost", () => {
    const d = { v: reach + 0.5 };
    const h = host(d);
    const c = new BreakRoomController(BREAK_ROOM_RULES, LAUNCH, 20);
    expect(c.apply(0, start, 1, h)).toEqual({ requestId: RID, ok: false, code: "not_in_break_room" });
    expect(c.anyActive).toBe(false);
    d.v = reach; // the edge counts as inside
    expect(c.apply(0, start, 2, h).ok).toBe(true);
    expect(c.anyActive).toBe(true);
  });

  it("a round ends left_break_room when the member walks out of range", () => {
    const d = { v: 0 };
    const h = host(d);
    const c = new BreakRoomController(BREAK_ROOM_RULES, LAUNCH, 20);
    expect(c.apply(0, start, 1, h).ok).toBe(true);
    c.step(2, h);
    expect(c.anyActive).toBe(true);
    d.v = reach + 1;
    c.step(3, h);
    expect(c.anyActive).toBe(false);
    const ended = h.events.find((e) => e.name === "puck_toss.cancelled");
    expect((ended?.payload as { reason?: string } | undefined)?.reason).toBe("left_break_room");
  });

  it("Notice Board posts only within range", () => {
    const d = { v: reach + 3 };
    const h = host(d);
    const c = new BreakRoomController(BREAK_ROOM_RULES, LAUNCH, 20);
    expect(c.apply(0, post, 1, h)).toEqual({ requestId: RID, ok: false, code: "not_in_break_room" });
    d.v = 0;
    expect(c.apply(0, post, 2, h).ok).toBe(true);
  });
});
