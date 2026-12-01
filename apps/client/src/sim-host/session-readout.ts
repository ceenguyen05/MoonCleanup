// Shine meter, Next Requisition tracker and Spot Check read-outs across the Solo worker boundary (M2-W9 client wiring):
// flat number arrays sampled at the 10 Hz read-out cadence (`SimReadoutMessage.shine / req / reqItem / spot`). The worker
// calls the sim's allocation-free read helpers into reused scratch objects; the main thread reads the arrays by offset.
// Spot Check has no cooldown (no value in game-data) and Shine never decays, so neither appears here.

import { PlotCardData, RequisitionReadout, ShineReadout, SpotCheckReadout, type MoonRoomSim } from "@moon-cleanup/sim";
import { PlotState, type PlotId } from "@moon-cleanup/shared";
import {
  REQ_AFFORDABLE,
  REQ_FUNDED01,
  REQ_FUNDED_PCT,
  REQ_LAST_PING_PCT,
  REQ_LEN,
  REQ_PRICE,
  SHINE_CONTRIBUTORS,
  SHINE_CREDITED0,
  SHINE_LEN,
  SHINE_MILESTONE_PCT,
  SHINE_NEXT_PCT,
  SHINE_NEXT_PLOTS,
  SHINE_PCT,
  SHINE_PCT_PER_PLOT,
  SHINE_PLOTS,
  SHINE_PROGRESS01,
  SHINE_TO_NEXT,
  SHINE_TOTAL,
  SHINE_UNATTRIBUTED,
  SPOT_DIST,
  SPOT_LEN,
  SPOT_PLOT,
  SPOT_RANGE,
  SPOT_SEQ,
  SPOT_STATE,
  SPOT_STATUS,
  SPOT_STATUS_DONE,
  SPOT_STATUS_NONE,
  SPOT_STATUS_TRACKING,
  SPOT_X,
  SPOT_Y,
  SPOT_Z,
} from "./session-offsets";

/** Message fields this module fills (a subset of `SimReadoutMessage`). */
export interface SessionReadoutFields {
  shine?: number[];
  reqItem?: string | null;
  req?: number[];
  spot?: number[];
}

/** Worker half. */
export class SessionReadoutSampler {
  private readonly shine = new ShineReadout();
  private readonly req = new RequisitionReadout();
  private readonly spotOut = new SpotCheckReadout();
  private readonly card = new PlotCardData();
  private spotSeq = 0;
  private spotWantQuery = false;
  private spotPlot = -1;
  private spotStatus = 0;
  private spotState = 0;
  private spotDist = 0;
  private spotX = 0;
  private spotY = 1;
  private spotZ = 0;

  /** `seq` > 0: fresh query at the next sample, then the found plot is tracked; 0 stops. */
  requestSpot(seq: number): void {
    this.spotSeq = seq > 0 ? seq : 0;
    this.spotWantQuery = seq > 0;
    this.spotPlot = -1;
    this.spotStatus = 0;
  }

  sample(sim: MoonRoomSim, slot: number, m: SessionReadoutFields): void {
    const s = this.shine;
    sim.shineReadout(s);
    const sh = m.shine ?? (m.shine = []);
    sh[SHINE_PLOTS] = s.shinePlots;
    sh[SHINE_TOTAL] = s.totalPlots;
    sh[SHINE_PCT] = s.pct;
    sh[SHINE_MILESTONE_PCT] = s.milestonePct;
    sh[SHINE_NEXT_PCT] = s.nextMilestonePct;
    sh[SHINE_NEXT_PLOTS] = s.nextMilestonePlots;
    sh[SHINE_TO_NEXT] = s.plotsToNextMilestone;
    sh[SHINE_PROGRESS01] = s.progressToNext01;
    sh[SHINE_UNATTRIBUTED] = s.unattributedPlots;
    sh[SHINE_PCT_PER_PLOT] = s.pctPerPlot;
    for (let c = 0; c < SHINE_CONTRIBUTORS; c++) sh[SHINE_CREDITED0 + c] = s.creditedPlots[c] ?? 0;
    sh.length = SHINE_LEN;

    const r = this.req;
    sim.requisitionReadout(slot, r);
    m.reqItem = r.itemId;
    const rq = m.req ?? (m.req = []);
    if (r.itemId === null) rq.length = 0;
    else {
      rq[REQ_PRICE] = r.priceLm;
      rq[REQ_FUNDED01] = r.funded01;
      rq[REQ_FUNDED_PCT] = r.fundedPct;
      rq[REQ_LAST_PING_PCT] = r.lastPingPct;
      rq[REQ_AFFORDABLE] = r.affordable ? 1 : 0;
      rq.length = REQ_LEN;
    }

    const sp = m.spot ?? (m.spot = []);
    if (this.spotSeq === 0) {
      sp.length = 0;
      return;
    }
    if (this.spotWantQuery) {
      this.spotWantQuery = false;
      const o = this.spotOut;
      if (sim.spotCheck(slot, o)) {
        this.spotPlot = o.plotId;
        this.spotStatus = SPOT_STATUS_TRACKING;
        this.spotState = o.state;
        this.spotDist = Math.round(o.distanceM);
        this.spotX = o.x;
        this.spotY = o.y;
        this.spotZ = o.z;
      } else {
        this.spotPlot = -1;
        this.spotStatus = SPOT_STATUS_NONE;
        this.spotDist = 0;
      }
    } else if (this.spotPlot >= 0) {
      const c = this.card;
      if (!sim.plotCard(this.spotPlot as PlotId, c) || (c.state !== PlotState.Grimy && c.state !== PlotState.Opened)) {
        this.spotPlot = -1;
        this.spotStatus = SPOT_STATUS_DONE;
      } else {
        this.spotState = c.state;
        const grid = sim.world.grid;
        const d = grid.centerDirection(this.spotPlot as PlotId);
        this.spotX = d.x;
        this.spotY = d.y;
        this.spotZ = d.z;
        const a = sim.avatar(slot);
        const al = Math.hypot(a.px, a.py, a.pz);
        if (al > 0) {
          const dot = (a.px * d.x + a.py * d.y + a.pz * d.z) / al;
          this.spotDist = Math.round(Math.acos(Math.max(-1, Math.min(1, dot))) * grid.params.radiusM);
        }
      }
    }
    sp[SPOT_SEQ] = this.spotSeq;
    sp[SPOT_STATUS] = this.spotStatus;
    sp[SPOT_PLOT] = this.spotPlot;
    sp[SPOT_STATE] = this.spotState;
    sp[SPOT_DIST] = this.spotDist;
    sp[SPOT_X] = this.spotX;
    sp[SPOT_Y] = this.spotY;
    sp[SPOT_Z] = this.spotZ;
    sp[SPOT_RANGE] = sim.spotCheckRangeM(slot);
    sp.length = SPOT_LEN;
  }
}
