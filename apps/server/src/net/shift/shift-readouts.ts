// Shine / Roster / ending read-outs -> Schema (`shineCredited`, `cleanupOrders`, `incidentReports`, `serviceCallsLeft`,
// `endingPhase`, `endingElapsedS`, `showcaseOpen`, `beaconPoints`). Runs on frame ticks only, like shift-structures.ts: every
// field is written only when it differs from the Schema value, so a quiet room patches nothing and allocates (almost)
// nothing. The sim stays authoritative; this mirrors its observational read-outs for the clients (encode once).
//
// Cost guards: the roster read-out (allocates arrays) is re-read only when `socialRevision` moved or an order is open (a
// Service Call's progress is not part of the revision); the full ending read-out (allocates its runs array) is read at
// about 2 Hz, or every frame tick while an ending phase plays. `endingRuntime()` is one tiny object per frame tick.

import { ShineReadout, SHINE_CONTRIBUTORS, type MoonRoomSim } from "@moon-cleanup/sim";
import { CleanupOrderState, IncidentReportState, type ShiftStateSchemaClass } from "./shift-state";

/** A full ending read-out is taken every this many frame ticks while no ending phase plays (Showcase points, open flag). */
const ENDING_IDLE_EVERY = 5;
/** Schema caps: the sim keeps at most 32 orders; reports are bounded by `maxKept` but capped here regardless. */
const MAX_ORDERS = 32;
const MAX_REPORTS = 64;

const CONTRIBUTOR_KEYS: readonly string[] = Array.from({ length: SHINE_CONTRIBUTORS }, (_, i) => String(i));

export class ShiftReadoutSync {
  private readonly shine = new ShineReadout();
  private lastRevision = -1;
  private lastHadOrders = false;
  private frames = 0;
  private lastPhase = "";
  private lastElapsed = 0;
  private lastShowcase = false;
  private lastPoints = -1;

  /** Mirrors the sim's Shine credit, roster extras and ending state into `state` (frame ticks only). */
  sync(sim: MoonRoomSim, state: ShiftStateSchemaClass): void {
    this.syncShine(sim, state);
    this.syncSocial(sim, state);
    this.syncEnding(sim, state);
  }

  private syncShine(sim: MoonRoomSim, state: ShiftStateSchemaClass): void {
    const sh = this.shine;
    sim.shineReadout(sh);
    const map = state.shineCredited;
    for (let c = 0; c < SHINE_CONTRIBUTORS; c++) {
      const n = sh.creditedPlots[c]!;
      const key = CONTRIBUTOR_KEYS[c]!;
      const cur = map.get(key);
      if (cur === undefined ? n !== 0 : cur !== n) map.set(key, n);
    }
  }

  private syncSocial(sim: MoonRoomSim, state: ShiftStateSchemaClass): void {
    if (sim.socialRevision === this.lastRevision && !this.lastHadOrders) return;
    const r = sim.socialRoster();
    this.lastRevision = r.revision;
    this.lastHadOrders = r.cleanupOrders.length > 0;
    const calls = Math.max(0, Math.min(255, r.serviceCallsLeft));
    if (state.serviceCallsLeft !== calls) state.serviceCallsLeft = calls;

    // Clean-up Orders: upsert by plot id, drop the missing.
    const orders = state.cleanupOrders;
    const n = Math.min(r.cleanupOrders.length, MAX_ORDERS);
    for (let i = 0; i < n; i++) {
      const o = r.cleanupOrders[i]!;
      const key = String(o.plotId);
      const progress = Math.max(0, Math.min(100, Math.round(o.serviceProgress01 * 100)));
      let row = orders.get(key);
      if (row === undefined) {
        row = new CleanupOrderState();
        row.plotId = o.plotId;
        row.flaggedBySlot = o.flaggedBySlot;
        row.serviceProgress = progress;
        orders.set(key, row);
      } else {
        if (row.flaggedBySlot !== o.flaggedBySlot) row.flaggedBySlot = o.flaggedBySlot;
        if (row.serviceProgress !== progress) row.serviceProgress = progress;
      }
    }
    if (orders.size > 0) {
      const stale: string[] = [];
      orders.forEach((_row, key) => {
        for (let i = 0; i < n; i++) if (String(r.cleanupOrders[i]!.plotId) === key) return;
        stale.push(key);
      });
      for (const key of stale) orders.delete(key);
    }

    // Incident Reports: append-only records (keep the newest MAX_REPORTS).
    const reports = state.incidentReports;
    const start = Math.max(0, r.incidentReports.length - MAX_REPORTS);
    let live = 0;
    for (let i = start; i < r.incidentReports.length; i++) {
      const rep = r.incidentReports[i]!;
      live++;
      const key = String(rep.reportId);
      let row = reports.get(key);
      if (row === undefined) {
        row = new IncidentReportState();
        row.reportId = rep.reportId;
        row.authorName = rep.authorName;
        row.structuresReverted = rep.structuresReverted;
        reports.set(key, row);
      } else if (row.structuresReverted !== rep.structuresReverted) {
        row.structuresReverted = rep.structuresReverted;
      }
    }
    if (reports.size > live) {
      const keep = new Set<string>();
      for (let i = start; i < r.incidentReports.length; i++) keep.add(String(r.incidentReports[i]!.reportId));
      const stale: string[] = [];
      reports.forEach((_row, key) => {
        if (!keep.has(key)) stale.push(key);
      });
      for (const key of stale) reports.delete(key);
    }
  }

  private syncEnding(sim: MoonRoomSim, state: ShiftStateSchemaClass): void {
    const rt = sim.endingRuntime();
    const phase = rt.phase;
    const playing = phase !== "none" && phase !== "card";
    const phaseChanged = phase !== this.lastPhase;
    if (phaseChanged) {
      this.lastPhase = phase;
      if (state.endingPhase !== phase) state.endingPhase = phase;
    }
    // Seconds (0.1 s steps), written on a phase change and then about once a second while the sequence plays (late join /
    // reconnect resync; live clients follow the ending events and only re-anchor on a phase change).
    const elapsed = Math.round(Math.max(0, rt.elapsedS) * 10) / 10;
    if (phaseChanged || state.endingElapsedS === undefined || Math.floor(elapsed) !== Math.floor(this.lastElapsed)) {
      this.lastElapsed = elapsed;
      if (state.endingElapsedS !== elapsed) state.endingElapsedS = elapsed;
    }

    const due = ++this.frames % ENDING_IDLE_EVERY === 0;
    if (!playing && !phaseChanged && !due && state.showcaseOpen === this.lastShowcase) return;
    const e = sim.endingReadout();
    if (e.showcaseOpen !== state.showcaseOpen) state.showcaseOpen = e.showcaseOpen;
    this.lastShowcase = e.showcaseOpen;
    const points = Math.max(0, Math.min(0xffff_ffff, Math.floor(e.beaconRunPoints)));
    if (points !== this.lastPoints || state.beaconPoints !== points) {
      this.lastPoints = points;
      state.beaconPoints = points;
    }
  }
}
