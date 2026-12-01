// App wiring of the Break Room UI (Puck Toss, Notice Board): binds the late-bound intent port to RoomHost.sendIntent
// (`puck_toss_*`, `notice_*`), and feeds the Break Room store from the room host's `puck_toss.*` / `notice.*` / `meta.refused`
// events (Solo worker and online hosts alike: both deliver sim events through `onEvent`).
//
// Solo: the worker routes BREAK_ROOM_INTENT_KINDS into the sim and the progression read-out carries the board and notices.
// Online: the meta intent family carries the intents; there is no server read-out yet, so the UI learns from the events only.

import {
  RequestIdSchema,
  type MetaEndingIntent,
  type NoticePhraseId,
  type RoomHost,
  type RoomHostService,
  type RoomSimEvent,
  type Unsubscribe,
} from "@moon-cleanup/shared";
import { applyBreakRoomEvent } from "../ui/break-room/break-room-events";
import type { BreakRoomPortHandle } from "../ui/break-room/break-room-intents";
import type { BreakRoomStore } from "../ui/break-room/break-room-store";

export interface BreakRoomWiringOptions {
  readonly roomHost: RoomHostService;
  readonly store: BreakRoomStore;
  readonly port: BreakRoomPortHandle;
  readonly newRequestId: () => string;
  /** The local player's slot (0 in Solo). */
  readonly ownSlot: () => number;
}

const MAX_PENDING = 16;

type Dir = { x: number; y: number; z: number };

export interface BreakRoomProximityOptions {
  readonly store: Pick<BreakRoomStore, "setNearPad" | "getState">;
  /** The Solo read-out cache (outpost pad centres as unit directions); null while unfed (online / before the worker). */
  readonly source: () => {
    readonly outpostCount: number;
    outpost(k: number, out: Dir & { id: string }): boolean;
  } | null;
  /** Avatar position (any scale, from the moon centre) into `out`; false before the first pose. */
  readonly samplePos: (out: Dir) => boolean;
  /** Moon radius in metres, 0 while unknown. */
  readonly moonRadiusM: () => number;
  /** Break Room reach from a pad centre in metres (game-data `BREAK_ROOM_RULES.reachFromOutpostM`), 0 while unknown. */
  readonly reachM: () => number;
}

/**
 * Break Room proximity (5 Hz): the launcher chips show only within the sim's reach (75 m arc distance) of an outpost pad
 * centre. Same test as the sim's `nearOutpost` (dot >= cos(reach / R)). With no position, no outpost list or no radius it
 * stays "near" (the sim still refuses out-of-range intents with its own message).
 */
export class BreakRoomProximityFeed {
  private lastMs = Number.NEGATIVE_INFINITY;
  private readonly pos: Dir = { x: 0, y: 1, z: 0 };
  private readonly pad: Dir & { id: string } = { id: "", x: 0, y: 1, z: 0 };

  constructor(private readonly o: BreakRoomProximityOptions) {}

  pump(nowMs: number): void {
    if (nowMs - this.lastMs < 200) return;
    this.lastMs = nowMs;
    const src = this.o.source();
    const radius = this.o.moonRadiusM();
    const reach = this.o.reachM();
    const p = this.pos;
    const len = src === null || !(radius > 0) || !(reach > 0) || !this.o.samplePos(p) ? 0 : Math.hypot(p.x, p.y, p.z);
    if (src === null || !(len > 0)) {
      this.o.store.setNearPad(true);
      return;
    }
    const cosReach = Math.cos(reach / radius);
    const pad = this.pad;
    let near = false;
    for (let k = 0, n = src.outpostCount; k < n && !near; k++) {
      if (!src.outpost(k, pad)) continue;
      const pl = Math.hypot(pad.x, pad.y, pad.z) || 1;
      near = (p.x * pad.x + p.y * pad.y + p.z * pad.z) / (len * pl) >= cosReach;
    }
    this.o.store.setNearPad(near);
  }
}

export function installBreakRoomWiring(o: BreakRoomWiringOptions): Unsubscribe {
  const { store } = o;
  let host: RoomHost | null = null;
  let offEvent: Unsubscribe | null = null;
  /** requestIds this UI sent (a `meta.refused` for one of them is ours to word). */
  const pending: string[] = [];

  const send = (intent: Record<string, unknown>): void => {
    const h = host;
    if (h === null || h.state !== "running") return;
    const requestId = RequestIdSchema.parse(o.newRequestId());
    pending.push(requestId);
    if (pending.length > MAX_PENDING) pending.shift();
    h.sendIntent({ ...intent, requestId } as unknown as MetaEndingIntent);
  };
  o.port.bind({
    puckStart: () => send({ kind: "puck_toss_start" }),
    puckThrow: (charge, aim) => send({ kind: "puck_toss_throw", charge: Math.round(charge), aim: Math.round(aim) }),
    puckCancel: () => send({ kind: "puck_toss_cancel" }),
    noticePostPhrase: (phraseId: NoticePhraseId) => send({ kind: "notice_post", phraseId }),
    noticePostText: (text) => send({ kind: "notice_post", text }),
    noticeRemove: (messageId) => send({ kind: "notice_remove", messageId }),
  });

  const ownsRequest = (requestId: string): boolean => {
    const i = pending.indexOf(requestId);
    if (i < 0) return false;
    pending.splice(i, 1);
    return true;
  };
  const onEvent = (event: RoomSimEvent): void => {
    store.setLocalSlot(o.ownSlot());
    applyBreakRoomEvent(store, event, ownsRequest);
  };
  const bind = (next: RoomHost | null): void => {
    if (next === host) return;
    offEvent?.();
    offEvent = null;
    host = next;
    store.setLocalSlot(o.ownSlot());
    if (next !== null) {
      store.setSimHz(next.simTickHz);
      offEvent = next.onEvent(onEvent);
    }
  };
  bind(o.roomHost.current);
  const offChange = o.roomHost.onChange((h) => {
    // A new host (Clock Out, handoff) ends any round of the old one.
    if (store.getState().round !== null) store.roundCancelled("disconnected");
    bind(h);
  });

  return () => {
    offChange();
    offEvent?.();
    o.port.bind(null);
  };
}
