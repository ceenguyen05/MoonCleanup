// Event wiring of the juicy moments (M1-W6-T03), three-free: game events -> `MomentFx` triggers. Everything is
// event-driven: while nothing fires `update` is a clock add and `active` is false, so the host skips the grain, spark and
// quad layers entirely (no solo cost, no allocation per frame or per event).
//
// Who draws:
//   - Stamps: every `plot.polished` (own, other players' and the flock's): the Stamp is plot-based, so it needs no avatar.
//     Stamps farther than STAMP_CULL_M from the own avatar are skipped (off the worksite patch, they would only burn
//     grain slots).
//   - Assay pours and sales: own (from `avatar`) and other players' (from the optional `peer`; without it only own ones).
//     Receiving Gate sales flash smaller at the seller. Robot sales (no slot) draw nothing.
//   - Railshot: at the launcher (optional `railshot` port: launcher foot + launch heading), else at the origin plot's
//     centre, else at the own avatar. Glow + ground dust ring + teal coil sparks + cradle cold-gas vent + the sled streak.
//   - Static Rake: faint blue crackle sparks at the own rake head (throttled to CRACKLE_PERIOD_S).
// Visual placement is NOT verified (no GPU); a capture agent tunes `STAMP_RADIUS_M`, `POUR_REACH_M`.

import type { EventBus, EventMap, PlotId, Unsubscribe } from "@moon-cleanup/shared";
import { MOMENT_POUR, MOMENT_RAILSHOT, MOMENT_STAMP, type MomentFx } from "./moments";

/** Hex radius of the Stamp outline (m): a cleaned plot is outlined, its frame is 25.6 m across. */
export const STAMP_RADIUS_M = 6.4;
/** Stamps whose plot centre is farther than this from the own avatar are not drawn (m). */
export const STAMP_CULL_M = 160;
/** The pour lands this far in front of the feet (m). */
export const POUR_REACH_M = 1.4;
/** How long a pour emits ticks after `cargo.pour_started` (s; the audio loop stops after 6 s at most). */
export const POUR_SECONDS = 1.6;
/** Pour tick period (s). */
export const POUR_TICK_S = 0.12;
/** Flash scale of a Receiving Gate sale (the Assay ka-ching is 1). */
export const GATE_SALE_FLASH = 0.6;
/** Longest grain flight (Railshot, 80 degrees at 5 m/s is 6.1 s) plus margin: layers stay on this long after a burst. */
export const GRAIN_BUSY_S = 7;
/** Static Rake crackle: at most one burst per this many seconds, this far ahead of the feet (m). */
export const CRACKLE_PERIOD_S = 0.09;
export const CRACKLE_REACH_M = 0.9;
/** Player slots tracked for concurrent pours (room cap is 6). */
const SLOTS = 8;
const STATIC_RAKE_ID = "tool.static_rake";

type GateId = EventMap["railshot.fired"]["gateId"];

/** What the rig needs from the composition root. All positions are render space (+Y up); no method may allocate. */
export interface MomentsPort {
  /** Slot of the local player. */
  ownSlot(): number;
  /** Own avatar feet and heading (horizontal) into `out`; false before the first pose. */
  avatar(out: AvatarSample): boolean;
  /** Plot centre into `out`; false if the plot is not mapped. */
  plotCentre(plot: PlotId, out: { x: number; y: number; z: number }): boolean;
  /**
   * Optional: another player's feet and heading into `out`; false if that slot is not visible. Without it only the own
   * pours and sales draw.
   */
  peer?(slot: number, out: AvatarSample): boolean;
  /**
   * Optional: the Railshot launcher's foot and launch heading (horizontal) for `gateId` into `out`; false if unknown.
   * Without it the Railshot fires from the centre of `originPlot` (heading -Z).
   */
  railshot?(gateId: GateId, originPlot: PlotId, out: AvatarSample): boolean;
}

export interface AvatarSample {
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
}

export class MomentsRig {
  private clock = 0;
  private busyUntil = -1;
  private readonly pourUntil = new Float64Array(SLOTS).fill(-1);
  private readonly nextPour = new Float64Array(SLOTS);
  private pouring = 0;
  private nextCrackle = 0;
  private readonly sample: AvatarSample = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1 };
  private readonly own0: AvatarSample = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1 };
  private readonly point = { x: 0, y: 0, z: 0 };
  private readonly offs: Unsubscribe[] = [];
  constructor(
    readonly fx: MomentFx,
    private readonly port: MomentsPort,
    events: Pick<EventBus, "on">,
  ) {
    this.offs.push(
      events.on("plot.polished", (p) => this.onStamp(p)),
      events.on("cargo.pour_started", (p) => this.onPourStart(p)),
      events.on("cargo.sold", (p) => this.onSold(p)),
      events.on("railshot.fired", (p) => this.onRailshot(p)),
      events.on("tool.stroke_contact", (p) => this.onStroke(p)),
    );
  }

  /** Something is animating or in the air: the layers must update and draw. */
  get active(): boolean {
    return this.fx.liveCount() > 0 || this.clock < this.busyUntil || this.pouring > 0 || this.fx.sparks.busy;
  }

  /** Per frame (cheap while idle). Returns `active`. */
  update(dt: number): boolean {
    this.clock += dt;
    if (this.pouring > 0) {
      let n = 0;
      for (let s = 0; s < SLOTS; s++) {
        if (this.clock >= this.pourUntil[s]!) continue;
        n++;
        if (this.clock >= this.nextPour[s]!) {
          this.nextPour[s] = this.clock + POUR_TICK_S;
          this.pourTick(s);
        }
      }
      this.pouring = n;
    }
    if (this.fx.liveCount() > 0) this.fx.update(dt);
    this.fx.sparks.advance(dt);
    return this.active;
  }

  dispose(): void {
    for (const off of this.offs.splice(0)) off();
  }

  private busy(seconds: number): void {
    const until = this.clock + seconds;
    if (until > this.busyUntil) this.busyUntil = until;
  }

  /** Feet and heading of `slot` (own via `avatar`, others via `peer`) into `out`. */
  private actor(slot: number | null, out: AvatarSample): boolean {
    if (slot === null) return false;
    if (slot === this.port.ownSlot()) return this.port.avatar(out);
    return this.port.peer !== undefined && this.port.peer(slot, out);
  }

  private onStamp(p: EventMap["plot.polished"]): void {
    const c = this.point;
    if (!this.port.plotCentre(p.plotId, c)) return;
    const a = this.own0;
    if (this.port.avatar(a)) {
      const dx = c.x - a.x;
      const dz = c.z - a.z;
      if (dx * dx + dz * dz > STAMP_CULL_M * STAMP_CULL_M) return;
    }
    this.fx.trigger(MOMENT_STAMP, c.x, c.y, c.z, STAMP_RADIUS_M, c.y);
    this.busy(GRAIN_BUSY_S + 1.5); // the burst fires at emblem impact (0.8 s in)
  }

  private onPourStart(p: EventMap["cargo.pour_started"]): void {
    const s = p.actorSlot;
    if (s < 0 || s >= SLOTS) return;
    if (s !== this.port.ownSlot() && this.port.peer === undefined) return;
    this.pourUntil[s] = this.clock + POUR_SECONDS;
    this.nextPour[s] = this.clock;
    this.pouring++;
    this.busy(POUR_SECONDS + 3);
  }

  private onSold(p: EventMap["cargo.sold"]): void {
    if (p.source === "roost_uplink") return;
    const a = this.sample;
    if (!this.actor(p.actorSlot, a)) return;
    const size = p.source === "assay_counter" ? 1 : GATE_SALE_FLASH;
    this.fx.trigger(MOMENT_POUR, a.x + a.dirX * POUR_REACH_M, a.y + 0.05, a.z + a.dirZ * POUR_REACH_M, size, a.y);
  }

  private onRailshot(p: EventMap["railshot.fired"]): void {
    const a = this.sample;
    if (this.port.railshot === undefined || !this.port.railshot(p.gateId, p.originPlotId, a)) {
      const c = this.point;
      if (this.port.plotCentre(p.originPlotId, c)) {
        a.x = c.x;
        a.y = c.y;
        a.z = c.z;
        a.dirX = 0;
        a.dirZ = -1;
      } else if (!this.port.avatar(a)) return;
    }
    this.fx.trigger(MOMENT_RAILSHOT, a.x, a.y, a.z, 1, a.y);
    this.fx.railshotSparks(a.x, a.y, a.z, a.dirX, a.dirZ, a.y);
    this.busy(GRAIN_BUSY_S);
  }

  private onStroke(p: EventMap["tool.stroke_contact"]): void {
    if (p.toolId !== STATIC_RAKE_ID || this.clock < this.nextCrackle || p.actorSlot !== this.port.ownSlot()) return;
    const a = this.sample;
    if (!this.port.avatar(a)) return;
    this.nextCrackle = this.clock + CRACKLE_PERIOD_S;
    this.fx.crackle(a.x + a.dirX * CRACKLE_REACH_M, a.y + 0.06, a.z + a.dirZ * CRACKLE_REACH_M, a.y);
  }

  private pourTick(slot: number): void {
    const a = this.sample;
    if (!this.actor(slot, a)) return;
    // Thin arc from the lip (0.9 m up) toward the deck.
    this.fx.pourTick(a.x, a.y + 0.9, a.z, a.dirX, a.dirZ, a.y);
  }
}
