// World travel glue (M2-W1): the compass outposts follow the sim's list (visited flags included), and a minimal key path
// sends the sim's local travel intents (`relay_teleport`, `outpost_recall`) to the Solo host.
//   F4 Relay Pad (J belongs to the Beacon Run panel): teleport to the next visited outpost after the nearest one (the sim refuses off the pad; it charges
//      `economy.relayFeeLm` once the windup starts).
//   U  Outpost Recall: start, or cancel when already holding (5 s hold, teleports to the nearest visited outpost).
// The Travel panel, its readout feed and the travel toasts (incl. refusals) live in travel-ui.ts; F4 / U stay as shortcuts.

import type { ControlIntent, RoomHost, UiStore, Unsubscribe } from "@moon-cleanup/shared";
import { RequestIdSchema } from "@moon-cleanup/shared";
import type { ParcelReadoutSource } from "./parcel-feed";
import type { CompassOutpostInput } from "./readout-writer";

export interface WorldTravelOptions {
  readonly win: Pick<Window, "addEventListener" | "removeEventListener">;
  readonly store: Pick<UiStore, "getState">;
  readonly source: () => ParcelReadoutSource | null;
  readonly host: () => Pick<RoomHost, "kind" | "state" | "sendIntent"> | null;
  readonly setOutposts: (outposts: readonly CompassOutpostInput[]) => void;
  /** Own moon-centred position into `out` (any length unit; only the direction is used); false while unknown. */
  readonly samplePos: (out: Float64Array) => boolean;
  readonly newRequestId: () => string;
  /** The travel UI's view of a running Recall hold (overrides the local toggle so U and the panel agree). */
  readonly recallActive?: () => boolean;
}

interface OutpostRow {
  id: string;
  x: number;
  y: number;
  z: number;
  visited: boolean;
}

const SYNC_MS = 250;

/** Relay Pad shortcut (every letter is taken; J is the Beacon Run panel, T the Travel panel). */
export const RELAY_PAD_KEY = "F4";
export const OUTPOST_RECALL_KEY = "KeyU";

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

export class WorldTravel {
  private lastMs = Number.NEGATIVE_INFINITY;
  private written = "";
  private recallActive = false;
  private readonly row: OutpostRow = { id: "", x: 0, y: 0, z: 0, visited: false };
  private readonly pos = new Float64Array(3);
  private readonly off: Unsubscribe;

  constructor(private readonly o: WorldTravelOptions) {
    const onKey = (e: KeyboardEvent): void => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
      if (e.code !== RELAY_PAD_KEY && e.code !== OUTPOST_RECALL_KEY) return;
      if (isEditable(e.target)) return;
      const { open, modal } = this.o.store.getState().menus;
      if (open !== null || modal !== null) return;
      if (e.code === RELAY_PAD_KEY) this.relay();
      else this.recall();
    };
    o.win.addEventListener("keydown", onKey);
    this.off = () => o.win.removeEventListener("keydown", onKey);
  }

  /** At most 4 Hz: pushes the outpost list to the compass chips when ids or visited flags changed. */
  pump(nowMs: number): void {
    if (nowMs - this.lastMs < SYNC_MS) return;
    this.lastMs = nowMs;
    const src = this.o.source();
    if (src === null || src.outpostCount === 0) return;
    const list: CompassOutpostInput[] = [];
    let key = "";
    for (let k = 0; k < src.outpostCount; k++) {
      if (!this.read(src, k)) continue;
      list.push({ id: this.row.id, visited: this.row.visited });
      key += `${this.row.id}:${this.row.visited ? 1 : 0};`;
    }
    if (key === this.written) return;
    this.written = key;
    this.o.setOutposts(list);
  }

  dispose(): void {
    this.off();
  }

  private read(src: ParcelReadoutSource, k: number): boolean {
    const out = this.row as { id: string; x: number; y: number; z: number; visited?: boolean };
    out.visited = false;
    return src.outpost(k, out);
  }

  /** Index of the outpost whose pad direction is closest to the avatar, or -1. */
  private nearestOutpost(src: ParcelReadoutSource): number {
    if (!this.o.samplePos(this.pos)) return -1;
    const l = Math.hypot(this.pos[0]!, this.pos[1]!, this.pos[2]!) || 1;
    let best = -1;
    let bestDot = -2;
    for (let k = 0; k < src.outpostCount; k++) {
      if (!this.read(src, k)) continue;
      const d = (this.row.x * this.pos[0]! + this.row.y * this.pos[1]! + this.row.z * this.pos[2]!) / l;
      if (d > bestDot) {
        bestDot = d;
        best = k;
      }
    }
    return best;
  }

  private send(intent: unknown): void {
    const host = this.o.host();
    if (host === null || host.state !== "running") return;
    // The travel intents are local sim intents (sim world-travel/events.ts), not yet in the shared ControlIntent union;
    // `MoonRoomSim.applyIntent` accepts them through the v1 pipeline. Contract proposal: promote them (contracts).
    host.sendIntent(intent as unknown as ControlIntent);
  }

  private relay(): void {
    const src = this.o.source();
    if (src === null) return;
    const here = this.nearestOutpost(src);
    const n = src.outpostCount;
    if (here < 0 || n < 2) return;
    for (let step = 1; step < n; step++) {
      const k = (here + step) % n;
      if (!this.read(src, k) || !this.row.visited) continue;
      this.send({
        kind: "relay_teleport",
        requestId: RequestIdSchema.parse(this.o.newRequestId()),
        outpostId: this.row.id,
      });
      return;
    }
  }

  private recall(): void {
    this.recallActive = !(this.o.recallActive?.() ?? this.recallActive);
    this.send({
      kind: "outpost_recall",
      requestId: RequestIdSchema.parse(this.o.newRequestId()),
      action: this.recallActive ? "start" : "cancel",
    });
  }
}
