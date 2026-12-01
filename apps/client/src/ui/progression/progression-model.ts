// Pure model of the Brightside Program UI (custom progression, M2-CP-T06): the read-out shape the Solo worker samples
// (`sim-host/progression-readout.ts`), and view derivations from it plus the game-data tables (Reviews, Briefs, Flight
// Plan, grades, Tenure, Certifications, Benefits, Docket). No React, no sim imports; display only.

import { displayName, loadGameData, loadCustomProgression } from "@moon-cleanup/game-data";
import { ZERO_CUSTOM_PROGRESSION_STATE, type CustomProgressionState } from "@moon-cleanup/shared";
import type { BeaconRunReadout } from "../beacon-run/beacon-run-readout";
import type { BreakRoomReadout } from "../break-room/break-room-readout";
import { formatString, STRINGS } from "../strings";

const S = STRINGS.progression;

/** Remote Assay runtime (whole seconds). */
export interface AssayView {
  readonly cooldownRemainingS: number;
  readonly uplinkRemainingS: number;
}

export interface ProgressionVehicle {
  readonly id: number;
  readonly kindId: string;
  readonly mine: boolean;
}

export interface ProgressionMachine {
  readonly id: number;
  /** Piece id (`piece.bead_kiln`). */
  readonly pieceId: string;
}

export interface ProgressionMeta {
  readonly tenureXp: number;
  readonly commendations: number;
  readonly earnedTotal: number;
  readonly certsOwned: readonly string[];
  readonly certsEquipped: readonly string[];
  readonly benefits: readonly string[];
}

/** What the worker samples (plain data, change-only) and the store holds. */
export interface ProgressionReadout {
  readonly rev: number;
  readonly slot: number;
  /** `custom-progression.json` master switch. */
  readonly enabled: boolean;
  /** Full read-out (vehicles, machines, meta) is present; false when the state came from an event only (online). */
  readonly detailed: boolean;
  readonly state: CustomProgressionState;
  readonly assay: AssayView;
  readonly coreSampleTotal: number;
  readonly vehicles: readonly ProgressionVehicle[];
  readonly machines: readonly ProgressionMachine[];
  readonly meta: ProgressionMeta;
  /**
   * Unit direction of each placed Flare Beacon (index = beacon index, null = not placed), so the compass can draw the Work Front
   * flag. Absent on hosts that do not send it.
   */
  readonly beaconDirs?: readonly (readonly [number, number, number] | null)[] | undefined;
  /**
   * Unit direction of each Core Sample (index = sample id, null = not placed yet) for the compass marker. Absent on hosts that
   * do not send it (the Field tab then lists status only).
   */
  readonly coreSampleDirs?: readonly (readonly [number, number, number] | null)[] | undefined;
  /** Beacon Run bests per course (own + room) and, online, the board rows; absent until a run exists / the host has none. */
  readonly beaconRun?: BeaconRunReadout | undefined;
  /** Puck Toss board + pinned notices (Solo worker sample; absent online, where the events carry the state). */
  readonly breakRoom?: BreakRoomReadout | undefined;
}

/** One Core Sample for the Field tab list / compass: id = sample index. */
export interface CoreSampleView {
  readonly id: number;
  readonly found: boolean;
}

export function coreSampleViews(readout: ProgressionReadout): CoreSampleView[] {
  const found = new Set<number>(readout.state.coreSamplesFound);
  const out: CoreSampleView[] = [];
  for (let id = 0; id < readout.coreSampleTotal; id++) out.push({ id, found: found.has(id) });
  return out;
}

export const EMPTY_PROGRESSION_META: ProgressionMeta = {
  tenureXp: 0,
  commendations: 0,
  earnedTotal: 0,
  certsOwned: [],
  certsEquipped: [],
  benefits: [],
};

export const EMPTY_PROGRESSION_READOUT: ProgressionReadout = {
  rev: 0,
  slot: 0,
  enabled: false,
  detailed: false,
  state: ZERO_CUSTOM_PROGRESSION_STATE,
  assay: { cooldownRemainingS: 0, uplinkRemainingS: 0 },
  coreSampleTotal: 0,
  vehicles: [],
  machines: [],
  meta: EMPTY_PROGRESSION_META,
};

// ---- Tables ---------------------------------------------------------------------------------------------------------

export function tables(): ReturnType<typeof loadCustomProgression> {
  return loadCustomProgression();
}

/** Short label of a `review.rN` id ("Review 3"). */
export function reviewName(id: string): string {
  return displayName(id);
}

const reviewNumber = (id: string): number => Number(/(\d+)$/.exec(id)?.[1] ?? 0);

export function briefTaskText(type: string, amount: number, materialId?: string): string {
  const types = S.briefTypes as Readonly<Record<string, string>>;
  if (type === "deliverToMachines" && materialId !== undefined)
    return formatString(S.briefTypes.deliverToMachinesMaterial, {
      n: Math.round(amount),
      material: displayName(materialId),
    });
  const t = types[type];
  return t === undefined ? displayName(type) : formatString(t, { n: Math.round(amount) });
}

// ---- Reviews and Briefs ---------------------------------------------------------------------------------------------

export interface BriefTaskView {
  readonly id: string;
  readonly text: string;
  readonly progress: number;
  readonly amount: number;
  readonly done: boolean;
}

export interface ReviewView {
  readonly id: string;
  readonly index: number;
  readonly name: string;
  readonly reached: boolean;
  readonly sealed: boolean;
  readonly tasks: readonly BriefTaskView[];
}

export function reviewViews(state: CustomProgressionState): ReviewView[] {
  const out: ReviewView[] = [];
  let flat = 0;
  for (const review of tables()["performance-reviews"].reviews) {
    const index = reviewNumber(review.id);
    const bit = 1 << (index - 1);
    const tasks: BriefTaskView[] = review.brief.map((task) => {
      const progress = state.briefProgress[flat++] ?? 0;
      return {
        id: task.id,
        text: briefTaskText(task.type, task.amount, task.materialId),
        progress: Math.min(progress, task.amount),
        amount: task.amount,
        done: progress >= task.amount,
      };
    });
    out.push({
      id: review.id,
      index,
      name: reviewName(review.id),
      reached: (state.reviewsReached & bit) !== 0,
      sealed: (state.reviewsSealed & bit) !== 0,
      tasks,
    });
  }
  return out;
}

export function reviewReached(state: CustomProgressionState, reviewId: string | undefined): boolean {
  if (reviewId === undefined) return true;
  const n = reviewNumber(reviewId);
  return n > 0 && (state.reviewsReached & (1 << (n - 1))) !== 0;
}

/** The Brief shown in the HUD tracker: the pinned one when still open, else the first reached and unsealed. */
export function trackedBrief(views: readonly ReviewView[], pinned: string | null): ReviewView | null {
  const open = views.filter((v) => v.reached && !v.sealed);
  return open.find((v) => v.id === pinned) ?? open[0] ?? null;
}

// ---- Flight Plan, Refit, Grades -------------------------------------------------------------------------------------

export interface PurchaseRowView {
  readonly key: string;
  readonly name: string;
  readonly meta: string;
  readonly level: number;
  readonly maxLevel: number;
  /** Cost of the next level (null at max). */
  readonly costLm: number | null;
  readonly gate: string | null;
  readonly locked: boolean;
  readonly owned: boolean;
  /** The intent target (flight id, vehicle id, structure id). */
  readonly target: string | number;
  /** Refit rows only: the vehicle kind id (`vehicle.x`), so the Motor Pool can pick its own rows. */
  readonly kindId?: string;
}

export function flightRows(state: CustomProgressionState): PurchaseRowView[] {
  const flight = tables()["flight-plan"];
  const rows: PurchaseRowView[] = [];
  for (const line of flight.lines) {
    const level = state.flightPlanLevels[line.id] ?? 0;
    const next = line.levels[level];
    const gate = next?.gateReviewId;
    rows.push({
      key: line.id,
      name: displayName(line.id),
      meta:
        line.requiresUnitId === undefined ? "" : formatString(S.needsUnit, { unit: displayName(line.requiresUnitId) }),
      level,
      maxLevel: line.levels.length,
      costLm: next?.costLm ?? null,
      gate: gate === undefined ? null : reviewName(gate),
      locked: !reviewReached(state, gate),
      owned: false,
      target: line.id,
    });
  }
  for (const item of flight.items) {
    const owned = state.flightItems.includes(item.id);
    rows.push({
      key: item.id,
      name: displayName(item.id),
      meta: `${S.flight.item}. ${formatString(S.flight.itemMeta, { range: item.rangeM })}`,
      level: owned ? 1 : 0,
      maxLevel: 1,
      costLm: owned ? null : item.costLm,
      gate: item.gateReviewId === undefined ? null : reviewName(item.gateReviewId),
      locked: !reviewReached(state, item.gateReviewId),
      owned,
      target: item.id,
    });
  }
  return rows;
}

export function refitRows(
  readout: ProgressionReadout,
  kindPriceLm: Readonly<Record<string, number>>,
): PurchaseRowView[] {
  const levels = loadGameData()["vehicle-upgrades"].refit?.levels ?? [];
  const rows: PurchaseRowView[] = [];
  for (const v of readout.vehicles) {
    if (!v.mine) continue;
    const have = readout.state.refitLevels[String(v.id)] ?? 0;
    const next = levels[have];
    const price = kindPriceLm[v.kindId] ?? 0;
    const cur = have > 0 ? levels[have - 1] : undefined;
    rows.push({
      key: `vehicle-${v.id}`,
      name: formatString(S.refit.row, { kind: displayName(v.kindId), id: v.id % 1000 }),
      meta: formatString(S.refit.width, { w: cur?.widthMult ?? 1, p: cur?.payloadMult ?? 1 }),
      level: have,
      maxLevel: levels.length,
      costLm: next === undefined ? null : Math.round(next.costMultOfVehiclePrice * price),
      gate: next?.gateReviewId === undefined ? null : reviewName(next.gateReviewId),
      locked: !reviewReached(readout.state, next?.gateReviewId),
      owned: false,
      target: v.id,
      kindId: v.kindId,
    });
  }
  return rows;
}

export function gradeRows(readout: ProgressionReadout): PurchaseRowView[] {
  const machines = loadGameData().production.machines;
  const rows: PurchaseRowView[] = [];
  for (const m of readout.machines) {
    const def = machines.find((d) => d.id === m.pieceId);
    if (def === undefined || def.grades.length < 2) continue;
    const have = readout.state.grades[String(m.id)] ?? 0;
    const cur = def.grades[have];
    const next = def.grades[have + 1];
    rows.push({
      key: `machine-${m.id}`,
      name: formatString(S.grades.row, { kind: displayName(m.pieceId), id: m.id % 1000 }),
      meta: `${formatString(S.grades.grade, { n: have + 1 })}. ${formatString(S.grades.stats, {
        kgph: Math.round(cur?.throughputKgph ?? 0),
        kw: cur?.powerKw ?? 0,
      })}`,
      level: have,
      maxLevel: def.grades.length - 1,
      costLm: next === undefined ? null : next.upgradeCostLm,
      gate: next?.gateReviewId === undefined ? null : reviewName(next.gateReviewId),
      locked: !reviewReached(readout.state, next?.gateReviewId),
      owned: false,
      target: m.id,
    });
  }
  return rows;
}

export interface FreeIssueView {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
}

export function freeIssueViews(state: CustomProgressionState): FreeIssueView[] {
  return state.freeIssuesPending.map((id) => {
    const at = id.indexOf(":");
    const kind = at < 0 ? "piece" : id.slice(0, at);
    const ref = at < 0 ? id : id.slice(at + 1);
    const kinds = S.issues.kinds as Readonly<Record<string, string>>;
    return { id, kind: kinds[kind] ?? kind, name: displayName(ref) };
  });
}

// ---- Work Front, formations, Core Samples ---------------------------------------------------------------------------

/** The local Custodian's tagged Flare Beacon index, or null. */
export function ownWorkFront(state: CustomProgressionState, slot: number): number | null {
  const tag = state.workFrontTags[String(slot)];
  if (tag === undefined) return null;
  const n = Number(tag);
  return Number.isFinite(n) ? n : null;
}

// ---- Docket ---------------------------------------------------------------------------------------------------------

export interface DocketGoalView {
  readonly id: string;
  readonly label: string;
  readonly progress: number;
  readonly amount: number | null;
  readonly done: boolean;
  /** Open step, 1-based (the last step once done); M4-19 escalating goals. */
  readonly step: number;
  /** Steps of this goal (1 = single-step goal: no step label). */
  readonly steps: number;
}

export interface DocketView {
  readonly serial: number;
  readonly goals: readonly DocketGoalView[];
  readonly complete: boolean;
  /** Minutes of shift time until the next issue (null when the day cap is reached). */
  readonly nextInMin: number | null;
  readonly dayCapReached: boolean;
}

export function docketView(state: CustomProgressionState, amounts: Readonly<Record<string, number>>): DocketView {
  const d = state.docket;
  const table = tables()["shift-docket"];
  const names = S.docket.goalNames as Readonly<Record<string, string>>;
  const goals: DocketGoalView[] = d.goals.map((g) => {
    const tpl = table.templates.find((x) => x.id === g.id);
    const steps = Math.max(1, Math.min(8, tpl?.tiers ?? table.tierSteps ?? 1));
    return {
      id: g.id,
      label: names[g.id] ?? S.docket.goalFallback,
      progress: g.progress,
      amount: g.target ?? amounts[g.id] ?? null,
      done: g.done,
      step: g.done ? steps : Math.min(steps, (g.tier ?? 0) + 1),
      steps,
    };
  });
  const dayCapReached = d.issuedTodayUtc >= table.maxPerDay;
  const left = Math.max(0, table.issueEveryActiveS - d.activeSeconds);
  return {
    serial: d.issuedCount,
    goals,
    complete: goals.length > 0 && goals.every((g) => g.done),
    nextInMin: dayCapReached ? null : Math.ceil(left / 60),
    dayCapReached,
  };
}

/** Pay of one Docket goal at a Shine fraction (display only; the sim pays and reports `payLm`). */
export function docketGoalPayLm(shineFrac: number): number {
  const table = tables()["shift-docket"];
  let lmPerH = table.stageBaseIncome[0]?.lmPerH ?? 0;
  for (const row of table.stageBaseIncome) if (row.fromShineFrac <= shineFrac) lmPerH = row.lmPerH;
  return Math.round((lmPerH / 60) * table.goalRewardIncomeMinutes);
}

// ---- Tenure, Certifications, Benefits -------------------------------------------------------------------------------

export interface TenureView {
  readonly level: number;
  readonly maxLevel: number;
  readonly into: number;
  readonly need: number;
  readonly frac: number;
  readonly maxed: boolean;
  readonly slots: number;
}

/** Tenure level and progress of an XP total (`meta.json`: XP to next = xpBase + xpPerLevel x level; level 1 at 0 XP). */
export function tenureView(xp: number): TenureView {
  const meta = tables().meta;
  const t = meta.tenure;
  let level = 1;
  let left = Math.max(0, Math.floor(xp));
  while (level < t.maxLevel) {
    const need = t.xpBase + t.xpPerLevel * level;
    if (left < need) break;
    left -= need;
    level++;
  }
  const maxed = level >= t.maxLevel;
  const need = maxed ? 0 : t.xpBase + t.xpPerLevel * level;
  let slots = 0;
  for (const at of meta.slotsAtTenure) if (level >= at) slots++;
  return { level, maxLevel: t.maxLevel, into: left, need, frac: maxed ? 1 : need > 0 ? left / need : 0, maxed, slots };
}

export interface CertRowView {
  readonly id: string;
  readonly name: string;
  readonly costComm: number;
  readonly owned: boolean;
  readonly equipped: boolean;
  readonly canAfford: boolean;
}

export function certRows(meta: ProgressionMeta): CertRowView[] {
  return tables().meta.certifications.map((c) => {
    const owned = c.costComm === 0 || meta.certsOwned.includes(c.id);
    return {
      id: c.id,
      name: displayName(c.id),
      costComm: c.costComm,
      owned,
      equipped: meta.certsEquipped.includes(c.id),
      canAfford: meta.commendations >= c.costComm,
    };
  });
}

export interface BenefitRowView {
  readonly id: string;
  readonly name: string;
  readonly costComm: number;
  readonly owned: boolean;
  readonly canAfford: boolean;
}

export function benefitRows(meta: ProgressionMeta): BenefitRowView[] {
  return tables().meta.benefits.map((b) => ({
    id: b.id,
    name: displayName(b.id),
    costComm: b.costComm,
    owned: meta.benefits.includes(b.id),
    canAfford: meta.commendations >= b.costComm,
  }));
}

export function rejectText(code: string): string {
  return (S.rejects as Readonly<Record<string, string>>)[code] ?? S.rejects.fallback;
}

// ---- Brightside Monument ---------------------------------------------------------------------------------------------

export interface MonumentView {
  readonly tier: number;
  readonly maxTier: number;
  readonly maxed: boolean;
  /** Estimated price of the next tier for one Custodian (the sim prices it with the live headcount). */
  readonly nextPriceLm: number | null;
}

/** Monument tier and estimated next price: income-minutes x stage base income at the Shine fraction (display only). */
export function monumentView(state: CustomProgressionState, shineFrac: number): MonumentView {
  const t = tables();
  const maxTier = t.meta.monument.tiers;
  const tier = state.monumentTier;
  const maxed = tier >= maxTier;
  let lmPerH = t["shift-docket"].stageBaseIncome[0]?.lmPerH ?? 0;
  for (const row of t["shift-docket"].stageBaseIncome) if (row.fromShineFrac <= shineFrac) lmPerH = row.lmPerH;
  const price = Math.round(Math.floor((lmPerH * t.meta.monument.incomeMinutesPerTier) / 60));
  return { tier, maxTier, maxed, nextPriceLm: maxed ? null : price };
}

// ---- Shift report ----------------------------------------------------------------------------------------------------

export interface ShiftReportView {
  readonly reviewsReached: number;
  readonly reviewsSealed: number;
  readonly reviewsTotal: number;
  readonly nextReview: string | null;
  readonly docketSerial: number;
  readonly docketDone: number;
  readonly docketTotal: number;
  readonly docketIssued: number;
  readonly tenureLevel: number;
  readonly tenureMax: number;
  readonly commendations: number;
  readonly coreFound: number;
  readonly coreTotal: number;
  readonly monumentTier: number;
  readonly monumentMax: number;
}

export function shiftReportView(readout: ProgressionReadout): ShiftReportView {
  const views = reviewViews(readout.state);
  const tenure = tenureView(readout.meta.tenureXp);
  const goals = readout.state.docket.goals;
  return {
    reviewsReached: views.filter((v) => v.reached).length,
    reviewsSealed: views.filter((v) => v.sealed).length,
    reviewsTotal: views.length,
    nextReview: views.find((v) => !v.reached)?.name ?? null,
    docketSerial: readout.state.docket.issuedCount,
    docketDone: goals.filter((g) => g.done).length,
    docketTotal: goals.length,
    docketIssued: readout.state.docket.issuedCount,
    tenureLevel: tenure.level,
    tenureMax: tenure.maxLevel,
    commendations: readout.meta.commendations,
    coreFound: readout.state.coreSamplesFound.length,
    coreTotal: readout.coreSampleTotal,
    monumentTier: readout.state.monumentTier,
    monumentMax: tables().meta.monument.tiers,
  };
}
