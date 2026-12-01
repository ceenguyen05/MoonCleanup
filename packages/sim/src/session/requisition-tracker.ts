// Next Requisition tracker (M2-W9, progression section 18.4): each member may track one purchase item; the tracker pings
// (`requisition.progress`) when the shared wallet crosses a funded fraction of that item's current price
// (economy.json v1.3 `requisitionPingFracs`, default 0.25 / 0.5 / 0.75). One ping per evaluation (the highest fraction
// crossed); funding that goes down (a purchase) lowers the step silently, so the next climb pings again.
//
// Observational and hash-neutral: the tracked item is a UI choice, never simulated state, never hashed and not saved
// (hosts re-send it after a restore). Evaluation runs only when the wallet changed, the tracked item changed, or once a
// second (prices that move without a wallet change, e.g. Roost growth by position), so it costs nothing per tick.
import { MAX_PLAYERS_PER_ROOM } from "@moon-cleanup/shared";

/** Re-quote at least this often (ticks) even when nothing changed, for prices that move on their own. */
const REQUOTE_TICKS = 20;

/** HUD read-out of one member's tracked item (UiNextRequisitionState). Mutable, reused by the caller. */
export class RequisitionReadout {
  /** Tracked purchase item id, or null. */
  itemId: string | null = null;
  /** Current price (quotePriceLm); -1 when the item cannot be bought now (top level, cap, prerequisites). */
  priceLm = -1;
  /** 0 .. 1 funded by the shared wallet (1 = affordable), 0 when not buyable. */
  funded01 = 0;
  /** 0 .. 100 whole percent of `funded01`. */
  fundedPct = 0;
  /** Last funding step announced, as percent (0 before the first, then 25 / 50 / 75 with the default table). */
  lastPingPct = 0;
  affordable = false;
}

/** A crossing found by `evaluate`: slot, item, crossed fraction. Reused. */
export interface RequisitionPingSink {
  (slot: number, itemId: string, frac: number): void;
}

export class RequisitionTracker {
  private readonly items: (string | null)[] = new Array<string | null>(MAX_PLAYERS_PER_ROOM).fill(null);
  /** Number of ping fractions at or below the funded fraction at the last evaluation, per slot. */
  private readonly step = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  /** Funding baseline taken (first evaluation after tracking a new item never pings). */
  private readonly primed = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  private readonly price = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private lastWallet = Number.NaN;
  private lastEvalTick = -REQUOTE_TICKS;
  private dirty = false;

  constructor(private readonly fracs: readonly number[]) {}

  /** Tracks `itemId` for `slot` (null stops tracking). The new item takes a silent baseline. */
  setTracked(slot: number, itemId: string | null): void {
    if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM)) return;
    const id = itemId === "" ? null : itemId;
    if (this.items[slot] === id) return;
    this.items[slot] = id;
    this.step[slot] = 0;
    this.primed[slot] = 0;
    this.price[slot] = -1;
    this.dirty = true;
  }

  tracked(slot: number): string | null {
    return this.items[slot] ?? null;
  }

  /** A member left: forget their tracking. */
  resetSlot(slot: number): void {
    this.setTracked(slot, null);
  }

  /**
   * Re-evaluates when needed. `quote(slot, itemId)` = the room's quotePriceLm. Calls `ping` for every crossing.
   * Call once per tick after the wallet settled.
   */
  evaluate(
    tick: number,
    walletLm: number,
    quote: (slot: number, itemId: string) => number,
    ping: RequisitionPingSink,
  ): void {
    if (!this.dirty && walletLm === this.lastWallet && tick - this.lastEvalTick < REQUOTE_TICKS) return;
    this.dirty = false;
    this.lastWallet = walletLm;
    this.lastEvalTick = tick;
    const fracs = this.fracs;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const id = this.items[s];
      if (id === null || id === undefined) continue;
      const price = quote(s, id);
      this.price[s] = price;
      let next = 0;
      if (price > 0) {
        const funded = walletLm / price;
        while (next < fracs.length && funded >= fracs[next]!) next++;
      } else if (price === 0) next = fracs.length;
      const prev = this.step[s]!;
      this.step[s] = next;
      if (this.primed[s] === 0) {
        this.primed[s] = 1;
        continue;
      }
      if (next > prev && price > 0) ping(s, id, fracs[next - 1]!);
    }
  }

  /** Read-out of `slot`'s tracked item against `walletLm` (the price is the last evaluated quote). */
  readout(slot: number, walletLm: number, out: RequisitionReadout): void {
    const id = this.items[slot] ?? null;
    out.itemId = id;
    const price = id === null ? -1 : this.price[slot]!;
    out.priceLm = price;
    const funded = price > 0 ? Math.min(1, walletLm / price) : price === 0 ? 1 : 0;
    out.funded01 = funded;
    out.fundedPct = Math.floor(funded * 100);
    out.affordable = price >= 0 && walletLm >= price;
    const st = this.step[slot]!;
    out.lastPingPct = st > 0 ? Math.round(this.fracs[Math.min(st, this.fracs.length) - 1]! * 100) : 0;
  }
}
