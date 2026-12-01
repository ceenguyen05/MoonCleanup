// Brightside Program (custom progression, docs/design/custom-progression-m2.md; M2-CP-T03..T05 sim half).
// One controller owns the room-side custom progression state (`CustomProgressionState`): soft Reviews and their Briefs,
// free issues, Flight Plan, Work Front, Formations, Auto-Relocate, Refit, Grades, Remote Assay, Core Samples, Closing
// Bonus, Final Walkthrough, Convoy flag and the Shift Docket; plus member Tenure XP accrual (per credited plot, per kg
// of player-cleaned dust, escorted plots, Reviews, seals, Core Samples, Docket goals).
//
// Rules:
//  - Hash-neutral: nothing here enters `stateHash`. Wallet spends / Docket pay go through the room wallet (hashed as
//    before); robot multipliers only change once a Flight Plan level is bought.
//  - `custom-progression.json` `enabled: false` (or a module off) makes every hook a no-op and every intent answer
//    `module_off`; state stays the zero state and nothing is written.
//  - Events are observed through `observe(name, payload)` (the room taps its own emit); progress counters are single
//    u32 slots (no duplicate counters). No Math.random / Date.now: Docket draws use a fixed integer hash.
//  - Profile-side balances (Commendations, Tenure XP) are owned by the host's member book (LockerBook); this controller
//    only calls `creditTenure` / `creditCommendations`.
import type {
  ConvoyRouteState,
  CustomProgressionRejectReason,
  CustomProgressionResult,
  CustomProgressionSimIntent,
  CustomProgressionState,
  CustomProgressionStateInput,
  CustomProgressionTable,
  CommendationReason,
  DocketGoalState,
  DocketTemplateDef,
  FlightPlanTable,
  FormationId,
  MetaTable,
  PerformanceReviewsTable,
  RequestId,
  ShiftDocketTable,
  SimEventMap,
  SimEventName,
  TenureAwardSource,
  Tick,
} from "@moon-cleanup/shared";
import {
  BEACON_COUNT,
  CustomProgressionStateSchema,
  MAX_PLAYERS_PER_ROOM,
  isCustomModuleOn,
} from "@moon-cleanup/shared";

// Remote Assay timings (spec section 3 "Remote Assay", all P). No game-data field exists yet for these; they move to
// data with the balance pass (see the CP-T04 hand-back).
export const REMOTE_ASSAY_VALUE_FRAC = 0.9;
export const REMOTE_ASSAY_UPLINK_S = 10;
export const REMOTE_ASSAY_COOLDOWN_S = 60;
/** Recovery radius of a Core Sample around its plot centre, metres (P). */
export const CORE_SAMPLE_RECOVER_RADIUS_M = 12;

/** Extra Roost rings a Flight Plan can add at most (RoomRobots sizes its patch buffers for this). */
export const FLIGHT_RINGS_ADD_MAX = 3;

/** Robot multipliers derived from the owned Flight Plan levels (1 / 0 = baseline). */
export interface FlightRobotMods {
  localRateMult: number;
  albatrossRateMult: number;
  binMult: number;
  ringsAdd: number;
  hopSpeedMult: number;
  /** Auto-Relocate range override, metres (0 = item range or off). */
  autoRelocateRangeM: number;
}

/** Baseline-table slices the controller reads (resolved by the room from game-data). */
export interface BrightsideTables {
  readonly switches: CustomProgressionTable;
  readonly reviews: PerformanceReviewsTable;
  readonly flightPlan: FlightPlanTable;
  readonly meta: MetaTable;
  readonly docket: ShiftDocketTable;
  /** vehicle-upgrades `refit.levels` (absent: no Refit). */
  readonly refitLevels: readonly {
    gateReviewId?: string | undefined;
    costMultOfVehiclePrice: number;
    widthMult: number;
    payloadMult: number;
  }[];
  /** production machines: piece id to grade rows (row 0 = baseline). */
  readonly grades: ReadonlyMap<
    string,
    readonly { upgradeCostLm: number; gateReviewId?: string | undefined; throughputKgph: number; powerKw: number }[]
  >;
  /** collectibles `coreSamples` (absent: no Core Samples). */
  readonly coreSamples?:
    | {
        count: number;
        spawnAfterReviewId: string;
        commendations: number;
        tenureXp: number;
        setBonus?: { commendations: number; lockerItemId?: string | undefined } | undefined;
      }
    | undefined;
  /** robots `workFront` (absent: defaults). */
  readonly workFront?:
    | { radiusM: number; activeWindowS: number; escortedTenureXp: number; minTagSpacingM?: number | undefined }
    | undefined;
  /** robots `uptimeAutoFrac` (Flight Plan `robot.uptime.add` folds into rate as add / uptime). */
  readonly uptimeAutoFrac?: number | undefined;
  /** plot-bonus `closingBonusMult`. */
  readonly closingBonusMult?: number | undefined;
  /** onboarding.json `probation` items (Docket start gate: all done). */
  readonly probation?:
    readonly { id?: string | undefined; trigger: string; suggestsId?: string | undefined }[] | undefined;
}

/** Room-wide effects of the members' Certifications / Benefits (recomputed by the room on profile / equip change). */
export interface MemberEffects {
  /** Product of robot rate multipliers of equipped Certifications (Aviary). */
  robotRateMult: number;
  /** Work Front radius multiplier (Dispatch). */
  workFrontRadiusMult: number;
}

/** What the controller needs from the room. Every call is between ticks or on the tick path without allocation. */
export interface BrightsideHost {
  readonly tickHz: number;
  readonly moonRadiusM: number;
  readonly plotCount: number;
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  isPresent(slot: number): boolean;
  wallet(): number;
  /** Spends shared Lumens (caller checked the balance). */
  spend(lm: number): void;
  /** Pays Lumens into the shared wallet (Docket goal pay). */
  pay(lm: number): void;
  shinePolished(): number;
  /** Unit direction of the avatar of `slot` into `out`; false when absent. */
  avatarDir(slot: number, out: Vec3): boolean;
  /** Unit centre direction of `plot` into `out`. */
  plotDir(plot: number, out: Vec3): void;
  /** Flare Beacon `index` unit direction into `out`; false when the beacon is not placed. */
  beaconDir(index: number, out: Vec3): boolean;
  isSteepPlot(plot: number): boolean;
  /** Steep plot ids in ascending order (Core Sample placement); empty when the bake has none. */
  steepPlotIds(): ArrayLike<number>;
  albatrossCount(): number;
  isNight(): boolean;
  /** Unused since the controller tracks onboarding.json `probation` itself (kept optional for hosts). */
  probationDone?(): boolean;
  /** Member meets performance-reviews `rewardEligibility` (Review Commendations / Tenure). */
  rewardEligible(slot: number): boolean;
  /** Vehicle owner slot, or -1 when no such vehicle. */
  vehicleOwner(vehicleId: number): number;
  /** List price of the vehicle's kind (Refit cost base), Lumens. */
  vehiclePriceLm(vehicleId: number): number;
  /** Machine piece id of a structure (`piece.bead_kiln`), or null. */
  machinePiece(structureId: number): string | null;
  /** Drains every Cell of `slot`; grams removed. */
  drainCells(slot: number): number;
  /** Sale value of `grams` of dust for `slot` at the normal price (no wallet change). */
  quoteDustLm(slot: number, grams: number): number;
  /** Sells `grams` through the normal sell path at `frac` of value into the shared wallet; Lumens paid. */
  sellDust(slot: number, grams: number, frac: number, tick: number): number;
  /** Spends a free issue (purchase that bypasses cost only); null on success, else the reject code. */
  claimFreeIssue(slot: number, kind: string, refId: string): CustomProgressionRejectReason | null;
  /** Credits Tenure XP (whole points) to a member; returns the member's new total. */
  creditTenure(slot: number, xp: number): number;
  /** Credits Commendations to a member. */
  creditCommendations(slot: number, amount: number): void;
  /** Marks a Core Sample paid for the member's account; false = already paid (no second reward). */
  rewardCoreSample?(slot: number, sampleId: number): boolean;
  /** Grants a Locker item (Core Sample set). */
  grantLocker?(slot: number, itemId: string): void;
  /** Applies Flight Plan robot multipliers. */
  setRobotMods(mods: FlightRobotMods): void;
  /** Applies a vehicle's Refit (width / payload multipliers). */
  applyRefit?(vehicleId: number, widthMult: number, payloadMult: number): void;
  /** Applies a machine Grade (throughput / power row). */
  applyGrade?(structureId: number, grade: number): void;
  /** Applies formation / Homing / Auto-Relocate to the robots. */
  setFlockBehaviour?(formation: number, straggler: boolean, punchList: boolean, autoRelocateM: number): void;
  /** Member stat from equipped Certifications and owned Benefits (`remoteAssay.gateReview`), or `base`. */
  memberStat?(slot: number, stat: string, base: number): number;
  /** Member has a flag effect (`flock_formations` via Dispatch). */
  memberFlag?(slot: number, featureId: string): boolean;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Remote Assay runtime per slot (not saved). */
interface AssayRun {
  uplinkEnd: number;
  cooldownEnd: number;
  grams: number;
}

const FRONT_NONE = -1;

export class BrightsideController {
  readonly on: boolean;
  private readonly mods = new Set<string>();
  // ---- Saved state (CustomProgressionState) ----
  reviewsReached = 0;
  reviewsSealed = 0;
  readonly briefProgress: Uint32Array;
  readonly flightPlanLevels = new Map<string, number>();
  readonly flightItems = new Set<string>();
  readonly refitLevels = new Map<string, number>();
  readonly grades = new Map<string, number>();
  readonly coreSamplesFound = new Set<number>();
  /** Slot (decimal string) to tagged Flare Beacon index (decimal string). */
  readonly workFrontTags = new Map<string, string>();
  formation: FormationId = "spread";
  docketIssued = 0;
  docketToday = 0;
  docketActiveS = 0;
  docketGoals: DocketGoalState[] = [];
  monumentTier = 0;
  freeIssuesPending: string[] = [];
  probationMask = 0;
  /** Carryall Convoy routes (owned data; the room's ConvoyController drives them and calls `markDirty`). */
  convoyRoutes: ConvoyRouteState[] = [];
  /** Player ids whose contract-start Benefits were applied in this Contract. */
  benefitPackPaid: string[] = [];
  // ---- Runtime ----
  readonly memberFx: MemberEffects = { robotRateMult: 1, workFrontRadiusMult: 1 };
  /** Features opened by reached Reviews / owned items. */
  readonly features = new Set<string>();
  fulfilled = false;
  private readonly briefOffset: number[] = [];
  private readonly reviewByPct = new Map<number, number>();
  private readonly reviewIndexById = new Map<string, number>();
  private readonly lastDustTick = new Int32Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private readonly tenureFrac = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly tenureLevel = new Int16Array(MAX_PLAYERS_PER_ROOM);
  private readonly assay: AssayRun[] = [];
  private readonly frontDir = new Float64Array(3 * MAX_PLAYERS_PER_ROOM);
  private readonly frontOwner = new Int8Array(MAX_PLAYERS_PER_ROOM).fill(FRONT_NONE);
  private frontN = 0;
  private frontCos = 1;
  private readonly corePlots: number[] = [];
  private dirty = false;
  private stateEmitTick = -1;
  private utcDay = -1;
  private docketFullToday = 0;
  private readonly v: Vec3 = { x: 0, y: 1, z: 0 };
  private readonly w: Vec3 = { x: 0, y: 1, z: 0 };
  readonly robotMods: FlightRobotMods = {
    localRateMult: 1,
    albatrossRateMult: 1,
    binMult: 1,
    ringsAdd: 0,
    hopSpeedMult: 1,
    autoRelocateRangeM: 0,
  };

  constructor(readonly t: BrightsideTables) {
    this.on = t.switches.enabled;
    for (const m of Object.keys(t.switches.modules) as (keyof CustomProgressionTable["modules"])[]) {
      if (isCustomModuleOn(t.switches, m)) this.mods.add(m);
    }
    let off = 0;
    t.reviews.reviews.forEach((r, i) => {
      this.briefOffset.push(off);
      off += r.brief.length;
      this.reviewByPct.set(Math.round(r.shineFrac * 100), i);
      this.reviewIndexById.set(r.id, i);
    });
    this.briefProgress = new Uint32Array(off);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) this.assay.push({ uplinkEnd: -1, cooldownEnd: -1, grams: 0 });
  }

  module(m: keyof CustomProgressionTable["modules"]): boolean {
    return this.mods.has(m);
  }

  reviewReached(id: string | undefined): boolean {
    if (id === undefined) return true;
    const i = this.reviewIndexById.get(id);
    return i !== undefined && ((this.reviewsReached >> i) & 1) === 1;
  }

  /** Closing Bonus Stamp multiplier (R6 until Fulfilled), else 1. */
  stampMult(): number {
    if (!this.module("endgame") || this.fulfilled || !this.features.has("closing_bonus")) return 1;
    return this.t.closingBonusMult ?? 1;
  }

  /** Feature open through the custom layer (Review unlock, Flight Plan flag or item). */
  hasFeature(id: string): boolean {
    return this.on && this.features.has(id);
  }

  // ---- Work Front feed for robots ----------------------------------------------------------------------------------

  get workFrontCount(): number {
    return this.frontN;
  }
  /** Cosine of the Work Front radius (dot threshold). */
  get workFrontCos(): number {
    return this.frontCos;
  }
  workFrontDir(k: number, out: Vec3): boolean {
    if (k < 0 || k >= this.frontN) return false;
    out.x = this.frontDir[3 * k]!;
    out.y = this.frontDir[3 * k + 1]!;
    out.z = this.frontDir[3 * k + 2]!;
    return true;
  }

  // ---- Shine milestone hook ----------------------------------------------------------------------------------------

  /** Same tick as the baseline `shine.milestone`. */
  milestone(pct: number, tick: number, host: BrightsideHost): void {
    if (!this.module("reviews")) return;
    if (pct >= 100) {
      this.fulfilled = true;
      this.dirty = true;
      return;
    }
    const i = this.reviewByPct.get(pct);
    if (i === undefined || ((this.reviewsReached >> i) & 1) === 1) return;
    this.reviewsReached |= 1 << i;
    const r = this.t.reviews.reviews[i]!;
    for (const f of r.unlockFeatureIds) this.features.add(f);
    host.emit("review.reached", {
      tick: tick as Tick,
      reviewId: r.id,
      shinePct: pct,
      reviewIndex: i + 1,
      commendations: r.commendations,
      unlockFeatureIds: r.unlockFeatureIds,
      unlockNodeIds: r.unlockNodeIds,
    });
    const xpPer = this.tenureSource("reviewEligible") * (i + 1);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (!host.isPresent(s) || !host.rewardEligible(s)) continue;
      this.commend(s, r.commendations, "review", r.id, tick, host);
      this.awardTenure(s, xpPer, "reviewEligible", tick, host);
    }
    if (r.unlockFeatureIds.includes("core_samples") || this.t.coreSamples?.spawnAfterReviewId === r.id) {
      this.placeCoreSamples(host);
    }
    if (this.module("endgame") && r.unlockFeatureIds.includes("final_walkthrough")) {
      const ids: number[] = [];
      for (let b = 0; b < BEACON_COUNT; b++) if (host.beaconDir(b, this.v)) ids.push(b);
      host.emit("final_walkthrough.beacons", { tick: tick as Tick, beaconIndexes: ids });
    }
    // A Brief already complete at reach seals at once (late-sealing never lowers the reward).
    this.trySeal(i, tick, host);
    this.dirty = true;
  }

  // ---- Event tap ---------------------------------------------------------------------------------------------------

  /** Observes a room event (called by the room for every event it emits; ignores its own events). */
  observe<K extends SimEventName>(name: K, payload: SimEventMap[K], host: BrightsideHost): void {
    if (!this.on) return;
    const tick = payload.tick as number;
    switch (name) {
      case "plot.polished": {
        const p = payload as SimEventMap["plot.polished"];
        if (p.credit === "player" && p.creditedSlot !== null) {
          const s = p.creditedSlot;
          const steep = host.isSteepPlot(p.plotId);
          this.count("stampPlotsByHand", 1, s, tick, host);
          this.count("stampPlotsNear", 1, s, tick, host);
          if (steep) this.count("stampSteepByHand", 1, s, tick, host);
          if (this.module("meta")) this.awardTenure(s, this.tenureSource("creditedPlot"), "creditedPlot", tick, host);
        } else if (p.credit === "flock" && this.module("workFront") && this.frontN > 0) {
          this.escort(p.plotId, tick, host);
        }
        return;
      }
      case "dust.collected": {
        const p = payload as SimEventMap["dust.collected"];
        const s = p.actorSlot;
        if (!(s >= 0 && s < MAX_PLAYERS_PER_ROOM)) return;
        this.lastDustTick[s] = tick;
        if (this.module("meta")) {
          this.awardTenure(
            s,
            (p.grams / 1000) * this.tenureSource("perKgPlayerCleaned"),
            "perKgPlayerCleaned",
            tick,
            host,
          );
        }
        return;
      }
      case "rail.item_delivered": {
        const p = payload as SimEventMap["rail.item_delivered"];
        if (p.toStructureId === null) return;
        const piece = host.machinePiece(p.toStructureId);
        if (piece === null) {
          // Not a machine: a Receiving Gate / Field Gate sink (Probation "lay a Glide Rail to the Gate").
          this.probationHit("railDeliveryToGate", null, tick, host, null);
          return;
        }
        const kg = p.grams / 1000;
        this.countDeliver(kg, p.materialId, tick, host);
        if (piece === "piece.tile_sinterer" && !host.isNight()) this.count("feedSinterersInDay", kg, null, tick, host);
        return;
      }
      case "machine.output": {
        const p = payload as SimEventMap["machine.output"];
        if (host.isNight() && host.machinePiece(p.structureId) === "piece.bead_kiln")
          this.countOnce("runKilnNight", tick, host);
        return;
      }
      case "outpost.visited": {
        const p = payload as SimEventMap["outpost.visited"];
        this.count("visitOutposts", 1, p.actorSlot, tick, host);
        this.count("visitOutpost", 1, p.actorSlot, tick, host);
        return;
      }
      case "beacon_run.finished": {
        const p = payload as SimEventMap["beacon_run.finished"];
        this.count("beaconRun", 1, p.actorSlot, tick, host);
        return;
      }
      case "stray_cargo.found": {
        const p = payload as SimEventMap["stray_cargo.found"];
        this.count("findStrayCargo", 1, p.actorSlot, tick, host);
        if (this.module("meta")) {
          const src = p.size === "near_parcel" ? "nearParcel" : p.size;
          this.awardTenure(p.actorSlot, this.tenureSource(src), tenureSourceOf(src), tick, host);
        }
        return;
      }
      case "survey.scanned": {
        const p = payload as SimEventMap["survey.scanned"];
        if (this.module("meta")) {
          this.awardTenure(p.actorSlot, this.tenureSource("surveyPoint"), "surveyPoint", tick, host);
          this.commend(p.actorSlot, this.commSource("surveyPoint"), "other", p.surveyId, tick, host);
        }
        return;
      }
      case "robot.roost_resited":
        this.count("resiteRoosts", 1, null, tick, host);
        return;
      case "purchase.completed": {
        const p = payload as SimEventMap["purchase.completed"];
        this.probationHit("itemPurchased", p.itemId, tick, host, p.actorSlot);
        this.probationHit("piecePlaced", p.itemId, tick, host, p.actorSlot);
        return;
      }
      case "structure.placed": {
        const p = payload as SimEventMap["structure.placed"];
        this.probationHit("piecePlaced", p.pieceId, tick, host, p.actorSlot);
        return;
      }
      case "beacon.changed": {
        const p = payload as SimEventMap["beacon.changed"];
        if (p.plotId !== null) this.probationHit("flareBeaconSet", null, tick, host, p.actorSlot);
        return;
      }
      case "contract.fulfilled":
        this.fulfilled = true;
        this.dirty = true;
        return;
      default:
        return;
    }
  }

  // ---- Tick --------------------------------------------------------------------------------------------------------

  step(tick: number, host: BrightsideHost): void {
    if (!this.on) return;
    const hz = host.tickHz;
    // Remote Assay uplinks complete on their tick.
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const a = this.assay[s]!;
      if (a.uplinkEnd >= 0 && tick >= a.uplinkEnd) {
        a.uplinkEnd = -1;
        const g = a.grams;
        a.grams = 0;
        const lm = g > 0 ? host.sellDust(s, g, this.assayTuning().valueFrac, tick) : 0;
        host.emit("remote_assay.completed", { tick: tick as Tick, actorSlot: s, valueLm: lm, grams: g });
      }
    }
    if (tick % hz !== 0) return;
    // Once a second: Work Fronts, Core Samples, Docket clock, state broadcast.
    this.rebuildFronts(tick, host);
    if (this.corePlots.length > 0 && this.module("coreSamples")) this.scanCoreSamples(tick, host);
    if (this.module("docket")) this.stepDocket(tick, host);
    if (this.dirty && (this.stateEmitTick < 0 || tick - this.stateEmitTick >= hz)) {
      this.dirty = false;
      this.stateEmitTick = tick;
      host.emit("progression.state_changed", { tick: tick as Tick, state: this.captureState() });
    }
  }

  /** UTC day (days since epoch) from the host clock; resets the per-day Docket counters. */
  setUtcDay(day: number): void {
    if (day === this.utcDay) return;
    this.docketToday = 0;
    this.docketFullToday = 0;
    this.utcDay = day;
  }

  registerKeys(max: Map<string, number>): void {
    for (const key of [DOCKET_DAY_LO_KEY, DOCKET_DAY_HI_KEY, DOCKET_FULL_KEY]) max.set(key, 0xff);
  }

  /** META keys of the per-day Docket counters: the UTC day they belong to and the full Dockets paid that day. */
  captureDayKeys(): Record<string, number> {
    const out: Record<string, number> = {};
    if (this.utcDay < 0 || (this.docketToday === 0 && this.docketFullToday === 0)) return out;
    out[DOCKET_DAY_LO_KEY] = this.utcDay & 0xff;
    out[DOCKET_DAY_HI_KEY] = (this.utcDay >> 8) & 0xff;
    if (this.docketFullToday > 0) out[DOCKET_FULL_KEY] = Math.min(0xff, this.docketFullToday);
    return out;
  }

  /** Reads `captureDayKeys` back, after the state; a save without a day counts as an older day. */
  restoreDayKeys(gear: Record<string, number>): void {
    const lo = gear[DOCKET_DAY_LO_KEY];
    const hi = gear[DOCKET_DAY_HI_KEY];
    this.utcDay = lo === undefined && hi === undefined ? -1 : (lo ?? 0) | ((hi ?? 0) << 8);
    this.docketFullToday = gear[DOCKET_FULL_KEY] ?? 0;
    for (const key of [DOCKET_DAY_LO_KEY, DOCKET_DAY_HI_KEY, DOCKET_FULL_KEY]) delete gear[key];
  }

  /** Member left: drops their Work Front and any Remote Assay in flight (dust goes back unsold: sold now at 90 %). */
  removeSlot(slot: number, tick: number, host: BrightsideHost): void {
    const a = this.assay[slot];
    if (a && a.uplinkEnd >= 0) {
      a.uplinkEnd = -1;
      if (a.grams > 0) host.sellDust(slot, a.grams, this.assayTuning().valueFrac, tick);
      a.grams = 0;
    }
    this.lastDustTick[slot] = -1;
    this.tenureFrac[slot] = 0;
    this.tenureLevel[slot] = 0;
  }

  /** Seeds a member's Tenure level from the profile total (no level-up event). */
  seedTenure(slot: number, totalXp: number): void {
    if (slot >= 0 && slot < MAX_PLAYERS_PER_ROOM) this.tenureLevel[slot] = this.levelOf(totalXp);
  }

  // ---- Intents -----------------------------------------------------------------------------------------------------

  apply(
    actor: number,
    intent: CustomProgressionSimIntent,
    tick: number,
    host: BrightsideHost,
  ): CustomProgressionResult {
    const requestId: RequestId = intent.requestId;
    const no = (code: CustomProgressionRejectReason): CustomProgressionResult => ({ requestId, ok: false, code });
    const ok: CustomProgressionResult = { requestId, ok: true };
    if (!(actor >= 0 && actor < MAX_PLAYERS_PER_ROOM) || !host.isPresent(actor)) return no("not_allowed");
    if (!this.on) return no("module_off");
    switch (intent.kind) {
      case "flight_plan_buy":
        return this.wrap(requestId, this.buyFlight(actor, intent.flightId, tick, host));
      case "refit_buy":
        return this.wrap(requestId, this.buyRefit(actor, intent.vehicleId, tick, host));
      case "grade_buy":
        return this.wrap(requestId, this.buyGrade(actor, intent.structureId, tick, host));
      case "work_front_tag":
        return this.wrap(requestId, this.tag(actor, intent.beaconIndex, tick, host));
      case "formation_set": {
        if (!this.module("formations")) return no("module_off");
        if (!this.features.has("flock_formations") && host.memberFlag?.(actor, "flock_formations") !== true) {
          return no("review_not_reached");
        }
        if (!FORMATIONS.includes(intent.formation)) return no("unknown_id");
        this.formation = intent.formation;
        this.applyFlock(host);
        this.dirty = true;
        host.emit("formation.changed", { tick: tick as Tick, formation: intent.formation, actorSlot: actor });
        return ok;
      }
      case "remote_assay_pour":
        return this.wrap(requestId, this.remoteAssay(actor, tick, host));
      case "free_issue_claim": {
        const k = this.freeIssuesPending.indexOf(intent.issueId);
        if (k < 0) return no("unknown_id");
        const sep = intent.issueId.indexOf(":");
        const code = host.claimFreeIssue(actor, intent.issueId.slice(0, sep), intent.issueId.slice(sep + 1));
        if (code !== null) return no(code);
        this.freeIssuesPending.splice(k, 1);
        this.dirty = true;
        return ok;
      }
      case "monument_build":
        return this.wrap(requestId, this.buildMonument(actor, tick, host));
      case "docket_accept":
        if (!this.module("docket")) return no("module_off");
        return intent.docketId === this.docketIssued && this.docketGoals.length > 0 ? ok : no("invalid_target");
      default:
        return no("unknown_id");
    }
  }

  private wrap(requestId: RequestId, code: CustomProgressionRejectReason | null): CustomProgressionResult {
    return code === null ? { requestId, ok: true } : { requestId, ok: false, code };
  }

  private buyFlight(
    actor: number,
    id: string,
    tick: number,
    host: BrightsideHost,
  ): CustomProgressionRejectReason | null {
    const no = (code: CustomProgressionRejectReason): CustomProgressionRejectReason => code;
    if (!this.module("flightPlan")) return no("module_off");
    const line = this.t.flightPlan.lines.find((l) => l.id === id);
    if (line !== undefined) {
      const have = this.flightPlanLevels.get(id) ?? 0;
      const next = line.levels[have];
      if (next === undefined) return no("max_level");
      if (!this.reviewReached(next.gateReviewId)) return no("review_not_reached");
      if (line.requiresUnitId === "robot.albatross" && host.albatrossCount() === 0) return no("requires_unit");
      if (host.wallet() < next.costLm) return no("not_enough_lumens");
      host.spend(next.costLm);
      this.flightPlanLevels.set(id, have + 1);
      this.refreshFlightMods(host);
      host.emit("flight_plan.bought", {
        tick: tick as Tick,
        lineId: id,
        level: have + 1,
        costLm: next.costLm as never,
        actorSlot: actor,
      });
      this.dirty = true;
      return null;
    }
    const item = this.t.flightPlan.items.find((i) => i.id === id);
    if (item === undefined) return no("unknown_id");
    if (this.flightItems.has(id)) return no("already_owned");
    if (!this.reviewReached(item.gateReviewId)) return no("review_not_reached");
    if (host.wallet() < item.costLm) return no("not_enough_lumens");
    host.spend(item.costLm);
    this.flightItems.add(id);
    if (item.featureId !== undefined) this.features.add(item.featureId);
    this.refreshFlightMods(host);
    host.emit("flight_plan.bought", {
      tick: tick as Tick,
      lineId: id,
      level: 1,
      costLm: item.costLm as never,
      actorSlot: actor,
    });
    this.dirty = true;
    return null;
  }

  /** Re-derives robot multipliers from owned levels (each level lists the line's totals at that level). */
  refreshFlightMods(host: BrightsideHost): void {
    const m = this.robotMods;
    m.localRateMult = 1;
    m.albatrossRateMult = 1;
    m.binMult = 1;
    m.ringsAdd = 0;
    m.hopSpeedMult = 1;
    m.autoRelocateRangeM = 0;
    let uptimeAdd = 0;
    if (this.module("flightPlan")) {
      for (const line of this.t.flightPlan.lines) {
        const lv = this.flightPlanLevels.get(line.id) ?? 0;
        if (lv <= 0) continue;
        for (const e of line.levels[Math.min(lv, line.levels.length) - 1]!.effects) {
          if (e.op === "flag") {
            this.features.add(e.featureId);
            continue;
          }
          const val = e.value;
          switch (e.stat) {
            case "robot.albatross.rateMult":
              m.albatrossRateMult *= val;
              break;
            case "robot.local.rateMult":
              m.localRateMult *= val;
              break;
            case "robot.bin.mult":
              m.binMult *= val;
              break;
            case "robot.uptime.add":
              uptimeAdd += val;
              break;
            case "robot.hopSpeed.mult":
              m.hopSpeedMult *= val;
              break;
            case "roost.rings.add":
              m.ringsAdd += val;
              break;
            case "robot.autoRelocateRangeM":
              m.autoRelocateRangeM = val;
              break;
            default:
              break;
          }
        }
      }
      for (const id of this.flightItems) {
        const item = this.t.flightPlan.items.find((i) => i.id === id);
        if (item && m.autoRelocateRangeM === 0) m.autoRelocateRangeM = item.rangeM;
      }
    }
    const up = this.t.uptimeAutoFrac ?? 0;
    if (uptimeAdd > 0 && up > 0) {
      const f = Math.min(1, up + uptimeAdd) / up;
      m.localRateMult *= f;
      m.albatrossRateMult *= f;
    }
    m.ringsAdd = Math.max(0, Math.min(FLIGHT_RINGS_ADD_MAX, Math.round(m.ringsAdd)));
    const fx = this.memberFx.robotRateMult;
    if (fx > 0 && fx !== 1) {
      m.localRateMult *= fx;
      m.albatrossRateMult *= fx;
    }
    host.setRobotMods(m);
    this.applyFlock(host);
  }

  /** Room recomputed the members' Certification / Benefit effects. */
  setMemberEffects(fx: MemberEffects, host: BrightsideHost): void {
    if (
      fx.robotRateMult === this.memberFx.robotRateMult &&
      fx.workFrontRadiusMult === this.memberFx.workFrontRadiusMult
    )
      return;
    this.memberFx.robotRateMult = fx.robotRateMult;
    this.memberFx.workFrontRadiusMult = fx.workFrontRadiusMult;
    if (this.on) this.refreshFlightMods(host);
  }

  private applyFlock(host: BrightsideHost): void {
    const formsOn = this.module("formations");
    const f = formsOn ? FORMATIONS.indexOf(this.formation) : 0;
    const homingOn = this.module("flightPlan");
    const relocate = homingOn && this.features.has("auto_relocate") ? this.robotMods.autoRelocateRangeM : 0;
    host.setFlockBehaviour?.(
      f < 0 ? 0 : f,
      homingOn && this.features.has("straggler_priority"),
      homingOn && this.features.has("punch_list_sweep"),
      relocate,
    );
  }

  // ---- Brightside Monument (cosmetic sink) ----

  /** Price of the next Monument tier: income-minutes x stage base income x (1 + headcountFactor x (members - 1)). */
  monumentPriceLm(host: BrightsideHost): number {
    const mt = this.t.meta.monument;
    let n = 0;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) if (host.isPresent(s)) n++;
    return Math.round(
      this.incomeMinutesLm(mt.incomeMinutesPerTier, host) * (1 + mt.headcountFactor * Math.max(0, n - 1)),
    );
  }

  private buildMonument(actor: number, tick: number, host: BrightsideHost): CustomProgressionRejectReason | null {
    if (!this.module("monument")) return "module_off";
    if (this.monumentTier >= this.t.meta.monument.tiers) return "max_level";
    const cost = this.monumentPriceLm(host);
    if (host.wallet() < cost) return "not_enough_lumens";
    host.spend(cost);
    this.monumentTier++;
    host.emit("monument.tier_built", { tick: tick as Tick, tier: this.monumentTier, actorSlot: actor });
    this.dirty = true;
    return null;
  }

  // ---- Probation Checklist (Docket gate; onboarding.json `probation`) ----

  /** All Probation items done (or a Docket already ran: saves from before the mask). */
  probationDone(): boolean {
    const items = this.t.probation ?? [];
    const full = items.length >= 8 ? 0xff : (1 << items.length) - 1;
    return (this.probationMask & full) === full || this.docketIssued > 0;
  }

  /**
   * Ticks matching Probation items. Each item announces `onboarding.step_completed` once, on the live 0 -> 1 mask
   * transition only (a restored save sets the mask directly and never re-announces). `actor` < 0 / null: no slot.
   */
  private probationHit(
    trigger: string,
    id: string | null,
    tick: number,
    host: BrightsideHost,
    actor: number | null,
  ): void {
    const items = this.t.probation;
    if (!items) return;
    for (let k = 0; k < items.length && k < 8; k++) {
      const it = items[k]!;
      if (it.trigger !== trigger) continue;
      if (id !== null && it.suggestsId !== undefined && it.suggestsId !== id) continue;
      if ((this.probationMask & (1 << k)) === 0) {
        this.probationMask |= 1 << k;
        this.dirty = true;
        if (it.id !== undefined) {
          const base = { tick: tick as Tick, stepId: it.id, index: k, total: items.length };
          host.emit(
            "onboarding.step_completed",
            actor !== null && actor >= 0 && actor < MAX_PLAYERS_PER_ROOM ? { ...base, actorSlot: actor } : base,
          );
        }
      }
    }
  }

  private buyRefit(
    actor: number,
    vehicleId: number,
    tick: number,
    host: BrightsideHost,
  ): CustomProgressionRejectReason | null {
    if (!this.module("refit")) return "module_off";
    const owner = host.vehicleOwner(vehicleId);
    if (owner < 0) return "invalid_target";
    if (owner !== actor) return "not_owner";
    const key = String(vehicleId);
    const have = this.refitLevels.get(key) ?? 0;
    const next = this.t.refitLevels[have];
    if (next === undefined) return "max_level";
    if (!this.reviewReached(next.gateReviewId)) return "review_not_reached";
    const cost = Math.round(next.costMultOfVehiclePrice * host.vehiclePriceLm(vehicleId));
    if (host.wallet() < cost) return "not_enough_lumens";
    host.spend(cost);
    this.refitLevels.set(key, have + 1);
    host.applyRefit?.(vehicleId, next.widthMult, next.payloadMult);
    host.emit("refit.bought", {
      tick: tick as Tick,
      vehicleId: vehicleId as never,
      level: have + 1,
      costLm: cost as never,
      actorSlot: actor,
    });
    this.dirty = true;
    return null;
  }

  /** Refit multipliers of a vehicle (1 when none). */
  refitOf(vehicleId: number): { widthMult: number; payloadMult: number } {
    const lv = this.refitLevels.get(String(vehicleId)) ?? 0;
    const row = lv > 0 ? this.t.refitLevels[lv - 1] : undefined;
    return row ? { widthMult: row.widthMult, payloadMult: row.payloadMult } : { widthMult: 1, payloadMult: 1 };
  }

  /** Buys the next Grade of a machine (`grade_buy`, or production `machine_set` with a higher grade: actor null). */
  buyGrade(
    actor: number | null,
    structureId: number,
    tick: number,
    host: BrightsideHost,
  ): CustomProgressionRejectReason | null {
    if (!this.module("grades")) return "module_off";
    const piece = host.machinePiece(structureId);
    if (piece === null) return "invalid_target";
    const rows = this.t.grades.get(piece);
    if (rows === undefined) return "invalid_target";
    const key = String(structureId);
    const have = this.grades.get(key) ?? 0;
    const next = rows[have + 1];
    if (next === undefined) return "max_level";
    if (!this.reviewReached(next.gateReviewId)) return "review_not_reached";
    if (host.wallet() < next.upgradeCostLm) return "not_enough_lumens";
    host.spend(next.upgradeCostLm);
    this.setGrade(structureId, piece, have + 1, actor, next.upgradeCostLm, tick, host);
    return null;
  }

  private setGrade(
    structureId: number,
    piece: string,
    grade: number,
    actor: number | null,
    cost: number,
    tick: number,
    host: BrightsideHost,
  ): void {
    this.grades.set(String(structureId), grade);
    host.applyGrade?.(structureId, grade);
    host.emit("grade.bought", {
      tick: tick as Tick,
      structureId: structureId as never,
      pieceId: piece,
      grade,
      costLm: cost as never,
      actorSlot: actor,
    });
    this.dirty = true;
  }

  /** Free-issue Grade upgrade (cost bypass): next grade of `structureId` when it is a `pieceId` machine. */
  freeGrade(
    slot: number,
    structureId: number,
    pieceId: string,
    tick: number,
    host: BrightsideHost,
  ): CustomProgressionRejectReason | null {
    if (host.machinePiece(structureId) !== pieceId) return "invalid_target";
    const rows = this.t.grades.get(pieceId);
    const have = this.grades.get(String(structureId)) ?? 0;
    const next = rows?.[have + 1];
    if (next === undefined) return "max_level";
    if (!this.reviewReached(next.gateReviewId)) return "review_not_reached";
    this.setGrade(structureId, pieceId, have + 1, slot, 0, tick, host);
    return null;
  }

  gradeOf(structureId: number): number {
    return this.grades.get(String(structureId)) ?? 0;
  }

  private tag(
    actor: number,
    beacon: number | null,
    tick: number,
    host: BrightsideHost,
  ): CustomProgressionRejectReason | null {
    if (!this.module("workFront")) return "module_off";
    if (!this.features.has("work_front")) return "review_not_reached";
    const key = String(actor);
    if (beacon === null) {
      if (!this.workFrontTags.delete(key)) return null;
    } else {
      if (!(beacon >= 0 && beacon < BEACON_COUNT) || !host.beaconDir(beacon, this.v)) return "invalid_target";
      const minM = this.t.workFront?.minTagSpacingM ?? 50;
      const cos = Math.cos(minM / host.moonRadiusM);
      for (const [slot, b] of this.workFrontTags) {
        if (slot === key) continue;
        if (!host.beaconDir(Number(b), this.w)) continue;
        if (this.v.x * this.w.x + this.v.y * this.w.y + this.v.z * this.w.z >= cos) return "too_close_to_tag";
      }
      this.workFrontTags.set(key, String(beacon));
    }
    host.emit("work_front.changed", { tick: tick as Tick, actorSlot: actor, beaconIndex: beacon });
    this.rebuildFronts(tick, host);
    this.dirty = true;
    return null;
  }

  private rebuildFronts(tick: number, host: BrightsideHost): void {
    this.frontN = 0;
    if (!this.module("workFront") || !this.features.has("work_front")) return;
    const wf = this.t.workFront;
    this.frontCos = Math.cos(((wf?.radiusM ?? 800) * this.memberFx.workFrontRadiusMult) / host.moonRadiusM);
    const window = Math.round((wf?.activeWindowS ?? 300) * host.tickHz);
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (!host.isPresent(s)) continue;
      const tagged = this.workFrontTags.get(String(s));
      let have = false;
      if (tagged !== undefined) have = host.beaconDir(Number(tagged), this.v);
      else if (this.lastDustTick[s]! >= 0 && tick - this.lastDustTick[s]! <= window) have = host.avatarDir(s, this.v);
      if (!have) continue;
      const k = this.frontN++;
      this.frontDir[3 * k] = this.v.x;
      this.frontDir[3 * k + 1] = this.v.y;
      this.frontDir[3 * k + 2] = this.v.z;
      this.frontOwner[k] = s;
    }
  }

  private escort(plot: number, tick: number, host: BrightsideHost): void {
    host.plotDir(plot, this.v);
    let best = -1;
    let bestDot = this.frontCos;
    for (let k = 0; k < this.frontN; k++) {
      const d =
        this.v.x * this.frontDir[3 * k]! + this.v.y * this.frontDir[3 * k + 1]! + this.v.z * this.frontDir[3 * k + 2]!;
      if (d >= bestDot) {
        bestDot = d;
        best = this.frontOwner[k]!;
      }
    }
    if (best < 0) return;
    host.emit("plot.escorted", { tick: tick as Tick, plotId: plot as never, custodianSlot: best });
    this.count("workFrontPlots", 1, best, tick, host);
    if (this.module("meta")) this.awardTenure(best, this.t.workFront?.escortedTenureXp ?? 0.5, "other", tick, host);
  }

  private remoteAssay(actor: number, tick: number, host: BrightsideHost): CustomProgressionRejectReason | null {
    if (!this.module("remoteAssay")) return "module_off";
    if (!this.features.has("remote_assay") && !((host.memberStat?.(actor, "remoteAssay.gateReview", 0) ?? 0) > 0)) {
      return "review_not_reached";
    }
    const a = this.assay[actor]!;
    if (a.uplinkEnd >= 0 || (a.cooldownEnd >= 0 && tick < a.cooldownEnd)) return "cooldown";
    const g = host.drainCells(actor);
    if (g <= 0) return "cell_empty";
    a.grams = g;
    const ra = this.assayTuning();
    a.uplinkEnd = tick + Math.round(ra.uplinkS * host.tickHz);
    a.cooldownEnd = tick + Math.round(ra.cooldownS * host.tickHz);
    const value = Math.floor(host.quoteDustLm(actor, g) * ra.valueFrac);
    host.emit("remote_assay.started", {
      tick: tick as Tick,
      actorSlot: actor,
      valueLm: value as never,
      uplinkS: ra.uplinkS,
      grams: g,
    });
    return null;
  }

  /** Remote Assay tuning (custom-progression.json `tuning.remoteAssay`; constants when absent). */
  assayTuning(): { valueFrac: number; uplinkS: number; cooldownS: number } {
    return (
      this.t.switches.tuning?.remoteAssay ?? {
        valueFrac: REMOTE_ASSAY_VALUE_FRAC,
        uplinkS: REMOTE_ASSAY_UPLINK_S,
        cooldownS: REMOTE_ASSAY_COOLDOWN_S,
      }
    );
  }

  /** Remote Assay runtime of a slot (UI cooldown ring). */
  assayRuntime(slot: number, tick: number, tickHz: number): { cooldownRemainingS: number; uplinkRemainingS: number } {
    const a = this.assay[slot];
    if (!a) return { cooldownRemainingS: 0, uplinkRemainingS: 0 };
    return {
      cooldownRemainingS: a.cooldownEnd > tick ? (a.cooldownEnd - tick) / tickHz : 0,
      uplinkRemainingS: a.uplinkEnd > tick ? (a.uplinkEnd - tick) / tickHz : 0,
    };
  }

  // ---- Briefs and Docket counters ----------------------------------------------------------------------------------

  private countDeliver(kg: number, materialId: string | undefined, tick: number, host: BrightsideHost): void {
    const reviews = this.t.reviews.reviews;
    if (this.module("reviews")) {
      for (let i = 0; i < reviews.length; i++) {
        if (((this.reviewsReached >> i) & 1) === 0 || ((this.reviewsSealed >> i) & 1) === 1) continue;
        reviews[i]!.brief.forEach((task, n) => {
          if (task.type !== "deliverToMachines") return;
          if (task.materialId !== undefined && materialId !== undefined && task.materialId !== materialId) return;
          this.bump(i, n, kg, null, tick, host);
        });
      }
    }
    this.countDocket("deliverToMachines", kg, tick, host);
  }

  private countOnce(type: string, tick: number, host: BrightsideHost): void {
    this.count(type, 1, null, tick, host);
  }

  /** Adds `n` to every open Brief task and Docket goal of `type`. */
  private count(type: string, n: number, actor: number | null, tick: number, host: BrightsideHost): void {
    if (this.module("reviews") && type !== "stampPlotsNear" && type !== "visitOutpost") {
      const reviews = this.t.reviews.reviews;
      for (let i = 0; i < reviews.length; i++) {
        if (((this.reviewsReached >> i) & 1) === 0 || ((this.reviewsSealed >> i) & 1) === 1) continue;
        const brief = reviews[i]!.brief;
        for (let k = 0; k < brief.length; k++) if (brief[k]!.type === type) this.bump(i, k, n, actor, tick, host);
      }
    }
    this.countDocket(type, n, tick, host);
  }

  private bump(i: number, k: number, n: number, actor: number | null, tick: number, host: BrightsideHost): void {
    const task = this.t.reviews.reviews[i]!.brief[k]!;
    const slot = this.briefOffset[i]! + k;
    const before = this.briefProgress[slot]!;
    if (before >= task.amount) return;
    const after = Math.min(0xffff_ffff, Math.min(task.amount, Math.floor(before + n + (this.briefFrac[slot] ?? 0))));
    this.briefFrac[slot] =
      before + n + (this.briefFrac[slot] ?? 0) - Math.floor(before + n + (this.briefFrac[slot] ?? 0));
    if (after === before) return;
    this.briefProgress[slot] = after;
    host.emit("brief.progress", {
      tick: tick as Tick,
      reviewId: this.t.reviews.reviews[i]!.id,
      taskId: task.id,
      progress: after,
      amount: task.amount,
      actorSlot: actor,
    });
    this.dirty = true;
    if (after >= task.amount) this.trySeal(i, tick, host);
  }
  private readonly briefFrac: number[] = [];

  private trySeal(i: number, tick: number, host: BrightsideHost): void {
    if (((this.reviewsReached >> i) & 1) === 0 || ((this.reviewsSealed >> i) & 1) === 1) return;
    const r = this.t.reviews.reviews[i]!;
    for (let k = 0; k < r.brief.length; k++)
      if (this.briefProgress[this.briefOffset[i]! + k]! < r.brief[k]!.amount) return;
    this.reviewsSealed |= 1 << i;
    host.emit("brief.completed", { tick: tick as Tick, reviewId: r.id, reviewIndex: i + 1 });
    host.emit("review.sealed", { tick: tick as Tick, reviewId: r.id });
    for (const fi of r.freeIssue) {
      for (let c = 0; c < fi.count && this.freeIssuesPending.length < 64; c++)
        this.freeIssuesPending.push(`${fi.kind}:${fi.refId}`);
      host.emit("progression.free_issue_granted", {
        tick: tick as Tick,
        kind: fi.kind,
        refId: fi.refId,
        count: fi.count,
      });
    }
    const xp = r.sealTenureXp ?? 0;
    if (xp > 0 && this.module("meta")) {
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++)
        if (host.isPresent(s)) this.awardTenure(s, xp, "reviewSeal", tick, host);
    }
    this.dirty = true;
  }

  private countDocket(type: string, n: number, tick: number, host: BrightsideHost): void {
    if (!this.module("docket") || this.docketGoals.length === 0) return;
    const templates = this.t.docket.templates;
    for (let k = 0; k < this.docketGoals.length; k++) {
      const g = this.docketGoals[k]!;
      if (g.done) continue;
      let tpl: DocketTemplateDef | undefined;
      for (let j = 0; j < templates.length && tpl === undefined; j++) if (templates[j]!.id === g.id) tpl = templates[j];
      if (tpl === undefined || tpl.type !== type) continue;
      if (type === "deliverToMachines" && tpl.materialId !== undefined) continue; // material-specific goals: no material on this path
      const target = g.target ?? this.docketTarget(tpl, g.tier ?? 0, host);
      const progress = Math.min(target, Math.floor(g.progress + n));
      if (progress === g.progress) continue;
      g.progress = progress;
      this.dirty = true;
      if (progress >= target) this.clearDocketStep(k, g, tpl, tick, host);
    }
  }

  /** Steps of a Docket goal (template override, table default, 1 = no escalation). */
  private docketTiers(tpl: DocketTemplateDef): number {
    return Math.max(1, Math.min(8, tpl.tiers ?? this.t.docket.tierSteps ?? 1));
  }

  /** One step of a goal reached: pay it, then open the next step (cumulative progress) or mark the goal done. */
  private clearDocketStep(
    k: number,
    g: DocketGoalState,
    tpl: DocketTemplateDef,
    tick: number,
    host: BrightsideHost,
  ): void {
    const tiers = this.docketTiers(tpl);
    const tier = Math.min(g.tier ?? 0, tiers - 1);
    const rewardScale = Math.pow(this.t.docket.tierRewardScale ?? 1, tier);
    const pay = this.incomeMinutesLm(this.t.docket.goalRewardIncomeMinutes * rewardScale, host);
    let nextAmount: number | undefined;
    if (tier + 1 < tiers) {
      g.tier = tier + 1;
      nextAmount = Math.max(g.progress + 1, this.docketTarget(tpl, tier + 1, host));
      g.target = nextAmount;
    } else {
      g.done = true;
    }
    this.dirty = true;
    this.payDocketGoal(k, g.id, pay, tiers > 1 ? tier + 1 : undefined, tiers, nextAmount, tick, host);
  }

  private stageIndex(shineFrac: number): number {
    const rows = this.t.docket.stageBaseIncome;
    let k = 0;
    while (k + 1 < rows.length && shineFrac >= rows[k + 1]!.fromShineFrac) k++;
    return k;
  }

  private shineFrac(host: BrightsideHost): number {
    return host.plotCount > 0 ? host.shinePolished() / host.plotCount : 0;
  }

  /** Target of step `tier` (0-based): round((base + factor x stage) x tierTargetScale^tier). */
  private docketTarget(tpl: DocketTemplateDef, tier: number, host: BrightsideHost): number {
    const stage = tpl.amount.base + tpl.amount.factor * this.stageIndex(this.shineFrac(host));
    const scale = Math.pow(this.t.docket.tierTargetScale ?? 2, tier);
    return Math.max(1, Math.min(0xffff_ffff, Math.round(stage * scale)));
  }

  private incomeMinutesLm(minutes: number, host: BrightsideHost): number {
    const row = this.t.docket.stageBaseIncome[this.stageIndex(this.shineFrac(host))]!;
    return Math.floor((row.lmPerH * minutes) / 60);
  }

  private payDocketGoal(
    k: number,
    goalId: string,
    pay: number,
    tier: number | undefined,
    tiers: number,
    nextAmount: number | undefined,
    tick: number,
    host: BrightsideHost,
  ): void {
    if (pay > 0) host.pay(pay);
    host.emit("docket.goal_done", {
      tick: tick as Tick,
      docketId: this.docketIssued,
      goalId,
      index: k,
      payLm: pay as never,
      ...(tier !== undefined ? { tier, tiers } : {}),
      ...(nextAmount !== undefined ? { nextAmount } : {}),
    });
    if (this.module("meta")) {
      const xp = this.tenureSource("docketGoal");
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++)
        if (host.isPresent(s)) this.awardTenure(s, xp, "docketGoal", tick, host);
    }
    if (this.docketGoals.every((g) => g.done)) {
      const bonus = this.incomeMinutesLm(this.t.docket.fullDocketBonusIncomeMinutes, host);
      if (bonus > 0) host.pay(bonus);
      host.emit("docket.completed", { tick: tick as Tick, docketId: this.docketIssued, bonusLm: bonus as never });
      const cap = this.commSource("docketFullMaxPerDay") || Infinity;
      if (this.module("meta") && this.docketFullToday < cap) {
        this.docketFullToday++;
        const c = this.commSource("docketFull");
        for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++)
          if (host.isPresent(s)) this.commend(s, c, "docket", String(this.docketIssued), tick, host);
      }
    }
  }

  private stepDocket(tick: number, host: BrightsideHost): void {
    if (!this.probationDone()) return;
    let present = false;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM && !present; s++) present = host.isPresent(s);
    if (!present) return;
    this.docketActiveS += 1;
    if (this.docketActiveS < this.t.docket.issueEveryActiveS) return;
    if (this.docketToday >= this.t.docket.maxPerDay) return;
    this.docketActiveS = 0;
    this.issueDocket(tick, host);
  }

  /**
   * DEV ONLY (`window.__mcCapture.forceDocket()`, local worker only; the server never calls it): issues the next Shift
   * Docket now, bypassing the Probation gate, the active-time clock and the per-day cap. Returns false when the docket
   * module is off or no template fits the current Shine. Deterministic given the same call tick.
   */
  devForceDocket(tick: number, host: BrightsideHost): boolean {
    if (!this.on || !this.module("docket")) return false;
    const before = this.docketIssued;
    this.docketActiveS = 0;
    this.issueDocket(tick, host);
    return this.docketIssued !== before;
  }

  private issueDocket(tick: number, host: BrightsideHost): void {
    const shine = this.shineFrac(host);
    const pool = this.t.docket.templates.filter((x) => shine >= x.stageMinShine && shine <= x.stageMaxShine);
    if (pool.length === 0) return;
    const want = Math.min(this.t.docket.goalsPerDocket ?? 3, pool.length);
    // Rotation: the previous Docket's templates sit out while the pool still has `want` others.
    const prev = new Set(this.docketGoals.map((g) => g.id));
    let fresh = 0;
    for (const tpl of pool) if (!prev.has(tpl.id)) fresh++;
    const rotate = (this.t.docket.rotateTemplates ?? true) && fresh >= want;
    const serial = this.docketIssued + 1;
    let seed = (Math.imul(serial, 0x9e3779b1) ^ 0x5bd1e995) >>> 0;
    const picked: typeof pool = [];
    const types = new Set<string>();
    for (let guard = 0; picked.length < want && guard < 64; guard++) {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
      const tpl = pool[seed % pool.length]!;
      if (rotate && prev.has(tpl.id)) continue;
      if (picked.includes(tpl) || (types.has(tpl.type) && types.size < pool.length)) continue;
      picked.push(tpl);
      types.add(tpl.type);
    }
    // Guard fallback: fill in pool order so a Docket always gets `want` goals.
    for (let j = 0; picked.length < want && j < pool.length; j++) {
      const tpl = pool[j]!;
      if (!picked.includes(tpl) && !(rotate && prev.has(tpl.id))) picked.push(tpl);
    }
    this.docketIssued = serial;
    this.docketToday++;
    this.docketGoals = picked.map((tpl) => ({
      id: tpl.id,
      progress: 0,
      done: false,
      tier: 0,
      target: this.docketTarget(tpl, 0, host),
    }));
    host.emit("docket.issued", {
      tick: tick as Tick,
      docketId: serial,
      goals: picked.map((tpl, j) => ({
        id: tpl.id,
        type: tpl.type,
        amount: this.docketGoals[j]!.target!,
      })),
    });
    this.dirty = true;
  }

  // ---- Core Samples ------------------------------------------------------------------------------------------------

  private placeCoreSamples(host: BrightsideHost): void {
    const cs = this.t.coreSamples;
    if (!cs || !this.module("coreSamples") || this.corePlots.length > 0) return;
    this.features.add("core_samples");
    const steep = host.steepPlotIds();
    const n = Math.min(cs.count, steep.length);
    // Evenly strided over the ascending steep ids: stable sample id k = index in this list.
    for (let k = 0; k < n; k++) this.corePlots.push(steep[Math.floor(((k + 0.5) * steep.length) / n)]!);
  }

  /** Core Sample plots (sample id = index); empty until placed (R3). */
  get coreSamplePlots(): readonly number[] {
    return this.corePlots;
  }

  private scanCoreSamples(tick: number, host: BrightsideHost): void {
    const cs = this.t.coreSamples!;
    const cos = Math.cos(
      (this.t.switches.tuning?.coreSampleRecoverRadiusM ?? CORE_SAMPLE_RECOVER_RADIUS_M) / host.moonRadiusM,
    );
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (!host.isPresent(s) || !host.avatarDir(s, this.v)) continue;
      for (let k = 0; k < this.corePlots.length; k++) {
        if (this.coreSamplesFound.has(k)) continue;
        host.plotDir(this.corePlots[k]!, this.w);
        if (this.v.x * this.w.x + this.v.y * this.w.y + this.v.z * this.w.z < cos) continue;
        this.coreSamplesFound.add(k);
        host.emit("core_sample.found", {
          tick: tick as Tick,
          actorSlot: s,
          sampleId: k,
          foundCount: this.coreSamplesFound.size,
          total: this.corePlots.length,
        });
        this.count("recoverCoreSamples", 1, s, tick, host);
        // Commendations / XP once per account (ProfileMeta.coreSamplesRewarded), never per contract.
        if (this.module("meta") && (host.rewardCoreSample?.(s, k) ?? true)) {
          this.commend(s, cs.commendations, "core_sample", String(k), tick, host);
          this.awardTenure(s, cs.tenureXp, "coreSample", tick, host);
          if (this.coreSamplesFound.size === this.corePlots.length && cs.setBonus) {
            for (let m = 0; m < MAX_PLAYERS_PER_ROOM; m++) {
              if (!host.isPresent(m)) continue;
              this.commend(m, cs.setBonus.commendations, "core_sample", "set", tick, host);
              if (cs.setBonus.lockerItemId !== undefined) host.grantLocker?.(m, cs.setBonus.lockerItemId);
            }
          }
        }
        this.dirty = true;
      }
    }
  }

  // ---- Tenure / Commendations --------------------------------------------------------------------------------------

  private tenureSource(key: string): number {
    return this.t.meta.tenure.sources[key] ?? 0;
  }
  private commSource(key: string): number {
    return this.t.meta.commendations.sources[key] ?? 0;
  }

  /** Tenure level of a total (XP to next = xpBase + xpPerLevel x level, capped at maxLevel). Level 1 at 0 XP. */
  levelOf(totalXp: number): number {
    const tn = this.t.meta.tenure;
    let level = 1;
    let need = tn.xpBase + tn.xpPerLevel * level;
    let left = totalXp;
    while (level < tn.maxLevel && left >= need) {
      left -= need;
      level++;
      need = tn.xpBase + tn.xpPerLevel * level;
    }
    return level;
  }

  /** Awards Tenure XP (fractions accumulate per slot; whole points go to the profile). */
  awardTenure(slot: number, xp: number, source: TenureAwardSource, tick: number, host: BrightsideHost): void {
    if (!this.module("meta") || !(xp > 0) || !(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM) || !host.isPresent(slot))
      return;
    const acc = this.tenureFrac[slot]! + xp;
    const whole = Math.floor(acc);
    this.tenureFrac[slot] = acc - whole;
    if (whole <= 0) return;
    const total = host.creditTenure(slot, whole);
    host.emit("tenure.xp_awarded", { tick: tick as Tick, actorSlot: slot, amount: whole, source, totalXp: total });
    const level = this.levelOf(total);
    if (this.tenureLevel[slot]! === 0) this.tenureLevel[slot] = this.levelOf(total - whole);
    if (level > this.tenureLevel[slot]!) {
      this.tenureLevel[slot] = level;
      host.emit("tenure.level_up", { tick: tick as Tick, actorSlot: slot, level });
    }
  }

  private commend(
    slot: number,
    amount: number,
    reason: CommendationReason,
    refId: string | undefined,
    tick: number,
    host: BrightsideHost,
  ): void {
    const n = Math.floor(amount);
    if (!this.module("meta") || n <= 0 || !host.isPresent(slot)) return;
    host.creditCommendations(slot, n);
    host.emit("commendations.awarded", {
      tick: tick as Tick,
      actorSlot: slot,
      amount: n,
      reason,
      ...(refId !== undefined ? { refId } : {}),
    });
  }

  // ---- Save --------------------------------------------------------------------------------------------------------

  captureState(): CustomProgressionState {
    const rec = (m: ReadonlyMap<string, number>): Record<string, number> => {
      const o: Record<string, number> = {};
      for (const [k, v] of [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (v > 0) o[k] = v;
      return o;
    };
    const tags: Record<string, string> = {};
    for (const [k, v] of [...this.workFrontTags].sort((a, b) => (a[0] < b[0] ? -1 : 1))) tags[k] = v;
    return {
      reviewsReached: this.reviewsReached,
      reviewsSealed: this.reviewsSealed,
      briefProgress: Array.from(this.briefProgress),
      flightPlanLevels: rec(this.flightPlanLevels),
      flightItems: [...this.flightItems].sort(),
      refitLevels: rec(this.refitLevels),
      grades: rec(this.grades),
      coreSamplesFound: [...this.coreSamplesFound].sort((a, b) => a - b),
      workFrontTags: tags,
      formation: this.formation,
      docket: {
        issuedCount: this.docketIssued,
        issuedTodayUtc: Math.min(0xff, this.docketToday),
        activeSeconds: this.docketActiveS,
        goals: this.docketGoals.map((g) => ({ ...g })),
      },
      monumentTier: this.monumentTier,
      freeIssuesPending: [...this.freeIssuesPending],
      probationMask: this.probationMask,
      convoyRoutes: this.convoyRoutes.map((r) => copyRoute(r)),
      benefitPackPaid: [...this.benefitPackPaid],
    };
  }

  /** Room-owned saved data changed (Convoy routes, Benefit pack): re-emit `progression.state_changed`. */
  markDirty(): void {
    this.dirty = true;
  }

  /** True when the state differs from the zero state (nothing is written otherwise). */
  get touched(): boolean {
    return (
      this.reviewsReached !== 0 ||
      this.flightPlanLevels.size > 0 ||
      this.flightItems.size > 0 ||
      this.refitLevels.size > 0 ||
      this.grades.size > 0 ||
      this.docketIssued > 0 ||
      this.docketActiveS > 0 ||
      this.workFrontTags.size > 0 ||
      this.formation !== "spread" ||
      this.freeIssuesPending.length > 0 ||
      this.probationMask !== 0 ||
      this.monumentTier > 0 ||
      this.convoyRoutes.length > 0 ||
      this.benefitPackPaid.length > 0
    );
  }

  /** Restores SaveProgress custom keys (untrusted; false when invalid, state untouched). Call between ticks. */
  restoreState(input: CustomProgressionStateInput | undefined, host: BrightsideHost): boolean {
    if (!this.on) return true;
    const parsed = CustomProgressionStateSchema.safeParse(input ?? {});
    if (!parsed.success) return false;
    const s = parsed.data;
    const nReviews = this.t.reviews.reviews.length;
    const mask = (1 << nReviews) - 1;
    this.reviewsReached = s.reviewsReached & mask;
    this.reviewsSealed = s.reviewsSealed & this.reviewsReached;
    this.briefProgress.fill(0);
    this.briefFrac.length = 0;
    for (let i = 0; i < Math.min(s.briefProgress.length, this.briefProgress.length); i++)
      this.briefProgress[i] = s.briefProgress[i]!;
    const lines = new Map(this.t.flightPlan.lines.map((l) => [l.id, l.levels.length]));
    this.flightPlanLevels.clear();
    for (const [k, v] of Object.entries(s.flightPlanLevels)) {
      const max = lines.get(k);
      if (max !== undefined && v > 0) this.flightPlanLevels.set(k, Math.min(v, max));
    }
    this.flightItems.clear();
    for (const id of s.flightItems) if (this.t.flightPlan.items.some((i) => i.id === id)) this.flightItems.add(id);
    this.refitLevels.clear();
    for (const [k, v] of Object.entries(s.refitLevels))
      if (v > 0) this.refitLevels.set(k, Math.min(v, this.t.refitLevels.length));
    this.grades.clear();
    for (const [k, v] of Object.entries(s.grades)) if (v > 0) this.grades.set(k, Math.min(v, 2));
    this.coreSamplesFound.clear();
    for (const id of s.coreSamplesFound) this.coreSamplesFound.add(id);
    this.workFrontTags.clear();
    for (const [k, v] of Object.entries(s.workFrontTags)) this.workFrontTags.set(k, v);
    this.formation = s.formation;
    this.docketIssued = s.docket.issuedCount;
    this.docketToday = s.docket.issuedTodayUtc;
    this.docketActiveS = s.docket.activeSeconds;
    this.docketGoals = s.docket.goals
      .filter((g) => this.t.docket.templates.some((x) => x.id === g.id))
      .map((g) => ({ ...g }));
    this.monumentTier = s.monumentTier;
    this.freeIssuesPending = [...s.freeIssuesPending];
    this.probationMask = s.probationMask;
    this.monumentTier = Math.min(s.monumentTier, this.t.meta.monument.tiers);
    this.convoyRoutes = s.convoyRoutes.map((r) => copyRoute(r));
    this.benefitPackPaid = [...s.benefitPackPaid];
    // Derived: features from reached Reviews and owned items, Core Sample placement, robot mods, machine grades.
    this.features.clear();
    this.corePlots.length = 0;
    for (let i = 0; i < nReviews; i++) {
      if (((this.reviewsReached >> i) & 1) === 0) continue;
      const r = this.t.reviews.reviews[i]!;
      for (const f of r.unlockFeatureIds) this.features.add(f);
      if (r.unlockFeatureIds.includes("core_samples") || this.t.coreSamples?.spawnAfterReviewId === r.id)
        this.placeCoreSamples(host);
    }
    for (const id of this.flightItems) {
      const f = this.t.flightPlan.items.find((i) => i.id === id)?.featureId;
      if (f !== undefined) this.features.add(f);
    }
    this.refreshFlightMods(host);
    for (const [k, v] of this.refitLevels) {
      const row = this.t.refitLevels[v - 1];
      if (row) host.applyRefit?.(Number(k), row.widthMult, row.payloadMult);
    }
    for (const [k, v] of this.grades) host.applyGrade?.(Number(k), v);
    this.dirty = true;
    return true;
  }

  /** Compact checkpoint payload (META data keys); empty string when untouched. */
  encodeCheckpoint(): string {
    if (!this.on || !this.touched) return "";
    return JSON.stringify(this.captureState());
  }

  decodeCheckpoint(text: string, host: BrightsideHost): boolean {
    if (text.length === 0) return this.restoreState({}, host);
    try {
      return this.restoreState(JSON.parse(text) as CustomProgressionStateInput, host);
    } catch {
      return false;
    }
  }
}

const DOCKET_DAY_LO_KEY = "docketDay.0";
const DOCKET_DAY_HI_KEY = "docketDay.1";
const DOCKET_FULL_KEY = "docketFullToday";

const FORMATIONS: readonly FormationId[] = ["spread", "sweepLine", "ring"];

function tenureSourceOf(key: string): TenureAwardSource {
  return key === "nearParcel" || key === "parcel" || key === "crate" || key === "pallet" ? key : "other";
}

/** Deep copy of a Convoy route; the additive `ends` key is written only when the route has it (older saves unchanged). */
function copyRoute(r: ConvoyRouteState): ConvoyRouteState {
  const out: ConvoyRouteState = {
    vehicleId: r.vehicleId,
    ownerSlot: r.ownerSlot,
    points: [...r.points],
    running: r.running,
  };
  if (r.ends !== undefined && r.ends.length === 6) out.ends = [...r.ends];
  return out;
}
