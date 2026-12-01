// Next Requisition tracker feed of a ShiftRoom (the online twin of the Solo worker's `SessionReadoutSampler` `req` /
// `reqItem`, sim-host/session-readout.ts). The tracker itself lives in the sim (`RequisitionTracker`, one tracked item per
// seat, set by `set_tracked`); this file only mirrors its read-out to the owning client as `requisition_state`, and routes
// `requisition.progress` pings to the seat that earned them instead of broadcasting every member's pings to the room.
//
// Cost: frame ticks only (10 Hz). One allocation-free `requisitionReadout` per connected seat (at most 6) compared against
// the last sent values; a message goes out only on a change, so an idle tracker sends nothing.

import { MAX_PLAYERS_PER_ROOM, type RequisitionStatePayload, type WireSimEvent } from "@moon-cleanup/shared";
import { RequisitionReadout, type MoonRoomSim } from "@moon-cleanup/sim";

export class ShiftRequisitionSync {
  private readonly out = new RequisitionReadout();
  private readonly lastItem: (string | null)[] = new Array<string | null>(MAX_PLAYERS_PER_ROOM).fill(null);
  private readonly lastPrice = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private readonly lastPct = new Int16Array(MAX_PLAYERS_PER_ROOM);
  private readonly lastPing = new Int16Array(MAX_PLAYERS_PER_ROOM);
  private readonly lastAffordable = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  /** Seats whose last sent state is unknown to the (re)connected client: the next sync sends even an empty state. */
  private readonly forceSend = new Uint8Array(MAX_PLAYERS_PER_ROOM);

  /** Forget what `seat`'s client knows (join, reconnect, seat release): the next sync re-sends the current state. */
  reset(seat: number): void {
    if (!(seat >= 0 && seat < MAX_PLAYERS_PER_ROOM)) return;
    this.forceSend[seat] = 1;
    this.lastItem[seat] = null;
    this.lastPrice[seat] = -1;
    this.lastPct[seat] = 0;
    this.lastPing[seat] = 0;
    this.lastAffordable[seat] = 0;
  }

  /** `seat`'s tracker state when it changed since the last call (the caller sends it), else null. Frame ticks only. */
  sync(sim: MoonRoomSim, seat: number): RequisitionStatePayload | null {
    const r = this.out;
    sim.requisitionReadout(seat, r);
    const item = r.itemId;
    if (item === null) {
      if (this.lastItem[seat] === null && this.forceSend[seat] === 0) return null;
      this.forceSend[seat] = 0;
      this.lastItem[seat] = null;
      this.lastPrice[seat] = -1;
      this.lastPct[seat] = 0;
      this.lastPing[seat] = 0;
      this.lastAffordable[seat] = 0;
      return { itemId: null, priceLm: -1, fundedPct: 0, lastPingPct: 0, affordable: false };
    }
    const price = Number.isFinite(r.priceLm) ? Math.max(-1, r.priceLm) : -1;
    const pct = Math.max(0, Math.min(100, r.fundedPct));
    const ping = Math.max(0, Math.min(100, r.lastPingPct));
    const aff = r.affordable ? 1 : 0;
    if (
      this.forceSend[seat] === 0 &&
      this.lastItem[seat] === item &&
      this.lastPrice[seat] === price &&
      this.lastPct[seat] === pct &&
      this.lastPing[seat] === ping &&
      this.lastAffordable[seat] === aff
    ) {
      return null;
    }
    this.forceSend[seat] = 0;
    this.lastItem[seat] = item;
    this.lastPrice[seat] = price;
    this.lastPct[seat] = pct;
    this.lastPing[seat] = ping;
    this.lastAffordable[seat] = aff;
    return { itemId: item, priceLm: price, fundedPct: pct, lastPingPct: ping, affordable: r.affordable };
  }
}

/** `payload.actorSlot` of a wire event when it is a valid seat index, else -1. */
export function eventActorSlot(e: WireSimEvent): number {
  const slot = (e as unknown as { readonly payload?: { readonly actorSlot?: unknown } }).payload?.actorSlot;
  return typeof slot === "number" && Number.isInteger(slot) && slot >= 0 && slot < MAX_PLAYERS_PER_ROOM ? slot : -1;
}

/** The seat a `requisition.progress` ping belongs to, or -1 when `e` is not one (or has no valid slot). */
export function requisitionPingSeat(e: WireSimEvent): number {
  return e.name === "requisition.progress" ? eventActorSlot(e) : -1;
}
