// Outpost Recall and Relay Pad travel (M2-W1-T02; scope-tiers section 2 World row; progression-and-economy fee table).
//
// Relay Pad: standing on an outpost's Relay Pad, an actor picks another visited outpost; the fee
// (`economy.relayFeeLm`) is charged from the shift wallet at once, then after `travel.relayWindupS` the actor arrives on
// the destination's Relay Pad arrival ring (one spot per slot). Leaving the pad or boarding a vehicle cancels and
// refunds. Outpost Recall: from anywhere on foot, a `recallHoldS` hold (fee `economy.recallFeeLm`, charged at the start)
// teleports to the nearest visited outpost; moving cancels and refunds (`recallCancelOnDamageOrMove`).
// Visits: entering `visitRadiusM` of an outpost centre marks it visited for the shift (ShiftState.visitedOutposts).
//
// Deterministic, fixed per-tick work (6 slots x 4 outposts), no allocation except event payloads on state changes.

import { MAX_PLAYERS_PER_ROOM, type Tick } from "@moon-cleanup/shared";
import type { GameData, WorldContent } from "@moon-cleanup/game-data";
import type { AvatarState } from "../movement/avatar";
import type { Fnv1a32 } from "../math/quantize";
import { chordSq } from "./geo";
import { OutpostTable } from "./outpost-table";
import type { TravelCancelReason, TravelEventMap, TravelRejectReason } from "./events";

/** What the travel system needs from its room. Arrow functions created once by the room (no per-tick allocation). */
export interface TravelHost {
  readonly avatars: readonly AvatarState[];
  isDriving(slot: number): boolean;
  walletLm(): number;
  /** Adds (or with a negative delta, charges) Lumens to the shift wallet. Callers never take it below 0. */
  addWalletLm(deltaLm: number): void;
  /** Places the actor at unit direction (ux, uy, uz) on the ground (state reset as a fresh spawn). */
  teleport(slot: number, ux: number, uy: number, uz: number): void;
  emit<K extends keyof TravelEventMap>(name: K, payload: TravelEventMap[K]): void;
}

export const TRAVEL_NONE = 0;
export const TRAVEL_RELAY = 1;
export const TRAVEL_RECALL = 2;

/**
 * Recall cancels when the actor drifts further than this from where the hold started (metres). Mechanical tolerance
 * (quantisation and slope creep while standing), not a balance value.
 */
export const RECALL_MOVE_TOLERANCE_M = 0.5;

/** Mutable read-out of one slot's travel (HUD hold ring / windup). Reused by the caller. */
export class TravelReadout {
  /** 0 none, 1 Relay windup, 2 Recall hold. */
  mode = TRAVEL_NONE;
  /** 0 .. 1 progress of the windup / hold. */
  progress01 = 0;
  /** Destination outpost id, "" when idle. */
  toOutpostId = "";
}

export class TravelSystem {
  readonly outposts: OutpostTable;
  readonly relayFeeLm: number;
  readonly recallFeeLm: number;
  private readonly windupTicks: number;
  private readonly windupS: number;
  private readonly holdS: number;
  private readonly holdTicks: number;
  private readonly requiresVisited: boolean;
  private readonly relayFromVehicle: boolean;
  private readonly recallFromVehicle: boolean;
  private readonly cancelOnMove: boolean;
  private readonly radiusM: number;
  private readonly visitChordSq: number;
  /** On a Relay Pad: within twice the arrival ring of its centre (the ring sits on the pad). */
  private readonly padChordSq: number;
  private readonly moveTolSqM: number;
  /** Bit k = outpost k visited by the shift. The home outpost is always visited. */
  private visited: number;
  private readonly homeBit: number;
  // Per slot state.
  private readonly mode = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  private readonly ticksLeft = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly target = new Int8Array(MAX_PLAYERS_PER_ROOM);
  private readonly origin = new Int8Array(MAX_PLAYERS_PER_ROOM);
  private readonly feeHeld = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly startX = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly startY = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly startZ = new Float64Array(MAX_PLAYERS_PER_ROOM);

  constructor(data: GameData, content: WorldContent, moonRadiusM: number, tickHz: number) {
    const t = content.travel;
    this.outposts = new OutpostTable(content, moonRadiusM);
    this.relayFeeLm = data.economy.relayFeeLm;
    this.recallFeeLm = data.economy.recallFeeLm;
    this.windupTicks = Math.max(1, Math.round(t.relayWindupS * tickHz));
    this.windupS = t.relayWindupS;
    this.holdS = t.recallHoldS;
    this.holdTicks = Math.max(1, Math.round(t.recallHoldS * tickHz));
    this.requiresVisited = t.relayRequiresVisited;
    this.relayFromVehicle = t.relayFromVehicle;
    this.recallFromVehicle = t.recallFromVehicle;
    this.cancelOnMove = t.recallCancelOnDamageOrMove;
    this.radiusM = moonRadiusM;
    this.visitChordSq = chordSq(t.visitRadiusM, moonRadiusM);
    this.padChordSq = chordSq(2 * t.relayArrivalRingM, moonRadiusM);
    this.moveTolSqM = RECALL_MOVE_TOLERANCE_M * RECALL_MOVE_TOLERANCE_M;
    this.homeBit = 1 << this.outposts.home;
    this.visited = this.homeBit;
  }

  /** ShiftState.visitedOutposts bitmask (outposts.json order). */
  get visitedMask(): number {
    return this.visited;
  }

  /** Restores the visited mask (save); the home bit is always kept, bits past the outpost count are dropped. */
  setVisitedMask(mask: number): void {
    this.visited = ((mask >>> 0) & ((1 << this.outposts.count) - 1)) | this.homeBit;
  }

  isVisited(k: number): boolean {
    return ((this.visited >>> k) & 1) === 1;
  }

  /** Fees held by windups / holds in progress (a checkpoint saves them back into the wallet). */
  heldFeesLm(): number {
    let sum = 0;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) if (this.mode[s] !== TRAVEL_NONE) sum += this.feeHeld[s]!;
    return sum;
  }

  /** Drops every in-progress travel without refund (restore: the saved wallet already holds the fees). */
  clearInProgress(): void {
    this.mode.fill(TRAVEL_NONE);
    this.feeHeld.fill(0);
    this.ticksLeft.fill(0);
  }

  /** Mode of `slot` (TRAVEL_NONE / RELAY / RECALL). */
  modeOf(slot: number): number {
    return this.mode[slot] ?? TRAVEL_NONE;
  }

  readout(slot: number, out: TravelReadout): void {
    const m = this.mode[slot] ?? TRAVEL_NONE;
    out.mode = m;
    if (m === TRAVEL_NONE) {
      out.progress01 = 0;
      out.toOutpostId = "";
      return;
    }
    const total = m === TRAVEL_RELAY ? this.windupTicks : this.holdTicks;
    out.progress01 = 1 - this.ticksLeft[slot]! / total;
    out.toOutpostId = this.outposts.ids[this.target[slot]!] ?? "";
  }

  /** Relay Pad of an outpost the moon-centred point stands on, or -1. */
  relayPadAt(x: number, y: number, z: number): number {
    for (let k = 0; k < this.outposts.count; k++) {
      if (this.outposts.relayChordSq(k, x, y, z) <= this.padChordSq) return k;
    }
    return -1;
  }

  requestRelay(slot: number, outpostId: string, tick: number, host: TravelHost): TravelRejectReason | null {
    const a = host.avatars[slot];
    if (a === undefined || !a.active) return "disabled";
    if (this.mode[slot] !== TRAVEL_NONE) return "busy";
    if (!this.relayFromVehicle && host.isDriving(slot)) return "in_vehicle";
    const dest = this.outposts.indexOf(outpostId);
    if (dest < 0) return "unknown_outpost";
    const from = this.relayPadAt(a.px, a.py, a.pz);
    if (from < 0) return "not_at_pad";
    if (from === dest) return "same_outpost";
    if (this.requiresVisited && !this.isVisited(dest)) return "not_visited";
    const fee = this.relayFeeLm;
    if (host.walletLm() < fee) return "insufficient_funds";
    host.addWalletLm(-fee);
    this.begin(slot, TRAVEL_RELAY, dest, from, fee, this.windupTicks, a);
    host.emit("travel.started", {
      tick: tick as Tick,
      actorSlot: slot,
      mode: "relay",
      fromOutpostId: this.outposts.ids[from]!,
      toOutpostId: outpostId,
      durationS: this.windupS,
      feeLm: fee,
      walletLm: host.walletLm(),
    });
    return null;
  }

  requestRecall(slot: number, tick: number, host: TravelHost): TravelRejectReason | null {
    const a = host.avatars[slot];
    if (a === undefined || !a.active) return "disabled";
    if (this.mode[slot] !== TRAVEL_NONE) return "busy";
    if (!this.recallFromVehicle && host.isDriving(slot)) return "in_vehicle";
    const dest = this.outposts.nearestIn(this.visited, a.px, a.py, a.pz);
    if (dest < 0) return "not_visited";
    const fee = this.recallFeeLm;
    if (host.walletLm() < fee) return "insufficient_funds";
    host.addWalletLm(-fee);
    this.begin(slot, TRAVEL_RECALL, dest, -1, fee, this.holdTicks, a);
    host.emit("travel.started", {
      tick: tick as Tick,
      actorSlot: slot,
      mode: "recall",
      fromOutpostId: null,
      toOutpostId: this.outposts.ids[dest]!,
      durationS: this.holdS,
      feeLm: fee,
      walletLm: host.walletLm(),
    });
    return null;
  }

  private begin(
    slot: number,
    mode: number,
    dest: number,
    from: number,
    fee: number,
    ticks: number,
    a: AvatarState,
  ): void {
    this.mode[slot] = mode;
    this.target[slot] = dest;
    this.origin[slot] = from;
    this.feeHeld[slot] = fee;
    this.ticksLeft[slot] = ticks;
    this.startX[slot] = a.px;
    this.startY[slot] = a.py;
    this.startZ[slot] = a.pz;
  }

  /** Cancels a slot's windup / hold and refunds its fee. False when the slot was not travelling. */
  cancel(slot: number, reason: TravelCancelReason, tick: number, host: TravelHost): boolean {
    const m = this.mode[slot];
    if (m === undefined || m === TRAVEL_NONE) return false;
    const refund = this.feeHeld[slot]!;
    this.mode[slot] = TRAVEL_NONE;
    this.feeHeld[slot] = 0;
    this.ticksLeft[slot] = 0;
    if (refund > 0) host.addWalletLm(refund);
    host.emit("travel.cancelled", {
      tick: tick as Tick,
      actorSlot: slot,
      mode: m === TRAVEL_RELAY ? "relay" : "recall",
      reason,
      refundLm: refund,
      walletLm: host.walletLm(),
    });
    return true;
  }

  /** One tick: visits, then every windup / hold (cancel checks, countdown, arrival). Ascending slot order. */
  step(tick: number, host: TravelHost): void {
    const op = this.outposts;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const a = host.avatars[s]!;
      if (!a.active) continue;
      if (this.visited !== (1 << op.count) - 1) {
        for (let k = 0; k < op.count; k++) {
          if ((this.visited >>> k) & 1) continue;
          if (op.padChordSq(k, a.px, a.py, a.pz) > this.visitChordSq) continue;
          this.visited |= 1 << k;
          host.emit("outpost.visited", {
            tick: tick as Tick,
            actorSlot: s,
            outpostId: op.ids[k]!,
            visitedMask: this.visited,
          });
        }
      }
      const m = this.mode[s]!;
      if (m === TRAVEL_NONE) continue;
      if (m === TRAVEL_RELAY) {
        if (!this.relayFromVehicle && host.isDriving(s)) {
          this.cancel(s, "entered_vehicle", tick, host);
          continue;
        }
        if (op.relayChordSq(this.origin[s]!, a.px, a.py, a.pz) > this.padChordSq) {
          this.cancel(s, "left_pad", tick, host);
          continue;
        }
      } else {
        if (!this.recallFromVehicle && host.isDriving(s)) {
          this.cancel(s, "entered_vehicle", tick, host);
          continue;
        }
        if (this.cancelOnMove) {
          const dx = a.px - this.startX[s]!;
          const dy = a.py - this.startY[s]!;
          const dz = a.pz - this.startZ[s]!;
          if (dx * dx + dy * dy + dz * dz > this.moveTolSqM) {
            this.cancel(s, "moved", tick, host);
            continue;
          }
        }
      }
      const left = this.ticksLeft[s]! - 1;
      this.ticksLeft[s] = left;
      if (left > 0) continue;
      const dest = this.target[s]!;
      const fee = this.feeHeld[s]!;
      this.mode[s] = TRAVEL_NONE;
      this.feeHeld[s] = 0;
      const o = 3 * (dest * MAX_PLAYERS_PER_ROOM + s);
      host.teleport(s, op.arrival[o]!, op.arrival[o + 1]!, op.arrival[o + 2]!);
      host.emit("travel.arrived", {
        tick: tick as Tick,
        actorSlot: s,
        mode: m === TRAVEL_RELAY ? "relay" : "recall",
        outpostId: op.ids[dest]!,
        feeLm: fee,
      });
    }
  }

  /** Folds the travel state into the room hash; nothing while only the home outpost is visited and nobody travels. */
  hash(h: Fnv1a32): void {
    if (this.visited !== this.homeBit) h.int(0x60000 | this.visited);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const m = this.mode[s]!;
      if (m === TRAVEL_NONE) continue;
      h.int(0x61000 | (s << 8) | (m << 4) | this.target[s]!);
      h.int(this.ticksLeft[s]!);
      h.real(this.feeHeld[s]!);
    }
  }

  /** Metres per unit chord (the Moon radius this table was built for). */
  get moonRadiusM(): number {
    return this.radiusM;
  }
}
