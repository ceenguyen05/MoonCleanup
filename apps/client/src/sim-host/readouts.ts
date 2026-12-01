// HUD read-outs across the Solo worker boundary (integrator round 5, Job A).
//
// The worker owns the only MoonRoomSim, so the main thread cannot call its pure read helpers (`hopReadout`,
// `lampReadout`, `pickPlot`, `quotePriceLm`). Two halves:
// - `ReadoutSampler` (worker): sampled from the tick loop at most every READOUT_INTERVAL_MS (10 Hz); it fills reused
//   scratch objects, compares with the last posted sample and returns a message only when something changed. Nothing
//   runs on the input path, and the sim helpers write into reused out-buffers (no per-sample allocation).
// - `HostReadouts` (main): caches the newest message and answers the same four reads synchronously from the cache, so it
//   is a `SimReadoutSource` of the app's HUD writer (structurally; the app never imports this directory's internals).
//   Reading costs a few field copies and no allocation. Samples of an older request (`seq`) are ignored.

import { MACHINE_STATES, type PlotId, type PlotState } from "@moon-cleanup/shared";
import {
  FormerReadout,
  GateReadout,
  HopReadout,
  LampReadout,
  LogisticsSummaryReadout,
  RailItemReadout,
  RailSegmentReadout,
  RailshotReadout,
  NestReadout,
  OutpostReadout,
  PlotCardData,
  ProductionStructureReadout,
  ProductionSummaryReadout,
  RemoteAssayReadout,
  RobotCapsReadout,
  RobotReadout,
  RoostReadout,
  StrayCargoReadout,
  SuitReadout,
  SurveyReadout,
  VehicleReadout,
  VEHICLE_AIRBORNE,
  VEHICLE_ENTITY_ID_BASE,
  hopperFill01,
  type MoonRoomSim,
} from "@moon-cleanup/sim";
import {
  PROD_ASSAY_ACTIVE,
  PROD_ASSAY_AVAILABLE,
  PROD_ASSAY_COOLDOWN_S,
  PROD_ASSAY_HELD_G,
  PROD_ASSAY_LEN,
  PROD_ASSAY_PROGRESS,
  PROD_CAP_KWH,
  PROD_DEPTH,
  PROD_FLAGS,
  PROD_FX,
  PROD_FY,
  PROD_FZ,
  PROD_GRID,
  PROD_HAVE_KW,
  PROD_ID,
  PROD_INPUT_FILL01,
  PROD_KIND,
  PROD_KIND_IDS,
  PROD_KW,
  PROD_MINUTES,
  PROD_NEED_KW,
  PROD_OUTPUT_G,
  PROD_OUT_MAT,
  PROD_PROGRESS,
  PROD_POWER01,
  PROD_PX,
  PROD_PY,
  PROD_PZ,
  PROD_RADIUS,
  PROD_ROLE,
  PROD_ROLE_IDS,
  PROD_STACK,
  PROD_STATE,
  PROD_STATUS,
  PROD_STATUS_IDS,
  PROD_STATUS_MAT,
  PROD_STORED_KWH,
  PROD_STRUCT_MAX,
  PROD_STRUCT_STRIDE,
  PROD_SUM_ASSAYS,
  PROD_SUM_DEMAND_KW,
  PROD_SUM_GRIDS,
  PROD_SUM_LEN,
  PROD_SUM_MACHINES,
  PROD_SUM_MACHINE_CAP,
  PROD_SUM_NODES,
  PROD_SUM_PRODUCTION_KW,
  PROD_SUM_SOLAR_FIXED01,
  PROD_SUM_STORAGE_CAP_KWH,
  PROD_SUM_STORED_KWH,
  PROD_SUM_SUN_ELEV_DEG,
  PROD_VIEWMODE,
  PROD_VIEWMODE_IDS,
  PROD_WIDTH,
  NEST_BALES,
  NEST_CAP,
  NEST_FLAGS,
  NEST_GROUP_FILL,
  NEST_ID,
  NEST_MAX,
  NEST_PLOT,
  NEST_PX,
  NEST_PY,
  NEST_PZ,
  NEST_STRIDE,
  ROBOT_ALT,
  ROBOT_BIN01,
  ROBOT_CAPS_ALBATROSS,
  ROBOT_CAPS_ALBATROSS_CAP,
  ROBOT_CAPS_HARD_CAP,
  ROBOT_CAPS_LEN,
  ROBOT_CAPS_NESTS,
  ROBOT_CAPS_NESTS_NEEDED,
  ROBOT_CAPS_NEST_LM,
  ROBOT_CAPS_NEXT_ALBATROSS_LM,
  ROBOT_CAPS_NEXT_ROOST_LM,
  ROBOT_CAPS_PLOVERS,
  ROBOT_CAPS_PLOVER_LM,
  ROBOT_CAPS_ROOSTS,
  ROBOT_CAPS_ROOST_CAP,
  ROBOT_FLAGS,
  ROBOT_FX,
  ROBOT_FY,
  ROBOT_FZ,
  ROBOT_HOP01,
  ROBOT_ID,
  ROBOT_KIND,
  ROBOT_LIGHT,
  ROBOT_MAX,
  ROBOT_PX,
  ROBOT_PY,
  ROBOT_PZ,
  ROBOT_STATE,
  ROBOT_STRIDE,
  ROOST_BIN,
  ROOST_BIN_CAP,
  ROOST_FLAGS,
  ROOST_ID,
  ROOST_KIND,
  ROOST_MAX,
  ROOST_PATCH_DONE,
  ROOST_PATCH_PLOTS,
  ROOST_PLOT,
  ROOST_PX,
  ROOST_PY,
  ROOST_PZ,
  ROOST_RESITE_S,
  ROOST_STATE,
  ROOST_STORE,
  ROOST_STORE_CAP,
  ROOST_STRIDE,
  ROOST_UPGRADE_LM,
  LOG_FORMER_BUF,
  LOG_FORMER_BUF_CAP,
  LOG_FORMER_FLAGS,
  LOG_FORMER_FX,
  LOG_FORMER_FY,
  LOG_FORMER_FZ,
  LOG_FORMER_ID,
  LOG_FORMER_MAX,
  LOG_FORMER_POURING,
  LOG_FORMER_PROGRESS,
  LOG_FORMER_PX,
  LOG_FORMER_PY,
  LOG_FORMER_PZ,
  LOG_FORMER_STATE,
  LOG_FORMER_STRIDE,
  LOG_GATE_DELIVERED,
  LOG_GATE_FACES,
  LOG_GATE_FLAGS,
  LOG_GATE_ID,
  LOG_GATE_INPUTS,
  LOG_GATE_LOAD01,
  LOG_GATE_MAX,
  LOG_GATE_PX,
  LOG_GATE_PY,
  LOG_GATE_PZ,
  LOG_GATE_RS_EVERY,
  LOG_GATE_RS_GRAMS,
  LOG_GATE_STRIDE,
  LOG_GATE_USED,
  LOG_SHOT_FLAGS,
  LOG_SHOT_KG,
  LOG_SHOT_LAUNCHER,
  LOG_SHOT_MAX,
  LOG_SHOT_PHASE,
  LOG_SHOT_SLOT,
  LOG_SHOT_STRIDE,
  LOG_SHOT_T01,
  LOG_SHOT_VALUE,
  LOG_SHOT_X,
  LOG_SHOT_Y,
  LOG_SHOT_Z,
  LOG_SUM_ALLOWANCE_LM,
  LOG_SUM_DELIVERED_KG,
  LOG_SUM_FIELD_GATES,
  LOG_SUM_FORMERS,
  LOG_SUM_ITEMS,
  LOG_SUM_KIND_ITEMS,
  LOG_SUM_KIND_KG,
  LOG_SUM_LEN,
  LOG_SUM_RAILSHOT_KG,
  LOG_SUM_RAILSHOT_NEXT_KG,
  LOG_SUM_SEGMENTS,
  LOG_SUM_SHIPPED_KG,
  LOG_SUM_SHIPPED_LM,
  LOG_SUM_SHOTS,
  RAIL_ITEM_FX,
  RAIL_ITEM_FY,
  RAIL_ITEM_FZ,
  RAIL_ITEM_KIND,
  RAIL_ITEM_MAX,
  RAIL_ITEM_PX,
  RAIL_ITEM_PY,
  RAIL_ITEM_PZ,
  RAIL_ITEM_SLOT,
  RAIL_ITEM_SPAWN,
  RAIL_ITEM_STRIDE,
  RAIL_ITEM_UX,
  RAIL_ITEM_UY,
  RAIL_ITEM_UZ,
  RAIL_SEG_FEEDS0,
  RAIL_SEG_FEEDS1,
  RAIL_SEG_FLAGS,
  RAIL_SEG_FORK,
  RAIL_SEG_FX,
  RAIL_SEG_FY,
  RAIL_SEG_FZ,
  RAIL_SEG_ID,
  RAIL_SEG_ITEMS,
  RAIL_SEG_LEN,
  RAIL_SEG_MAX,
  RAIL_SEG_OPEN,
  RAIL_SEG_PIECE,
  RAIL_SEG_PX,
  RAIL_SEG_PY,
  RAIL_SEG_PZ,
  RAIL_SEG_RISE,
  RAIL_SEG_STRIDE,
  RAIL_SEG_TURN,
  RAIL_SEG_UX,
  RAIL_SEG_UY,
  RAIL_SEG_UZ,
  FLEET_CARGO,
  FLEET_DRIVER,
  FLEET_FLAGS,
  FLEET_FX,
  FLEET_FY,
  FLEET_FZ,
  FLEET_HEIGHT,
  FLEET_HOPPER,
  FLEET_ID,
  FLEET_MAX,
  FLEET_OWNER,
  FLEET_PX,
  FLEET_PY,
  FLEET_PZ,
  FLEET_SEATS,
  FLEET_SPEED,
  FLEET_STEER,
  FLEET_STRIDE,
  FLEET_TIP,
  FLEET_WORK,
  READOUT_INTERVAL_MS,
  type MotorPoolRowMessage,
  type SimReadoutMessage,
  type SuitPowerMessage,
} from "./messages";
import { BuildingReadoutSampler } from "./building-readout";
import { RosterReadoutSampler } from "./roster-readout";
import { ProgressionReadoutSampler } from "./progression-readout";
import { SurveyReadoutSampler } from "./survey-readout";
import type { SurveyFeed } from "./survey-readout";
import { SessionReadoutSampler } from "./session-readout";

function blank(): SimReadoutMessage {
  return {
    t: "ro",
    reqSeq: 0,
    vehicleMotion: null,
    parkedVehicle: null,
    fleet: [],
    fleetKinds: [],
    robots: [],
    roosts: [],
    nests: [],
    robotCaps: [],
    railSegs: [],
    railItems: [],
    logGates: [],
    logFormers: [],
    logShots: [],
    logSummary: [],
    prodStructs: [],
    bldStructs: [],
    bldSummary: [],
    bldPreview: [],
    shine: [],
    reqItem: null,
    req: [],
    spot: [],
    social: null,
    progression: null,
    prodSummary: [],
    prodAssay: [],
    prodMaterials: [],
    ride: null,
    motorPool: [],
    surveyScan01: -1,
    suit: null,
    hopBursts: 0,
    hopMax: 0,
    hopRecharge01: 0,
    lampLevel: 0,
    lampSwitchedOn: false,
    lampLit: false,
    plotOpen: false,
    plotId: 0,
    plotState: 0,
    plotRemainingPct: 100,
    plotTerrainId: null,
    plotCreditedSlot: -1,
    plotCountsTowardShine: false,
    plotShinePctPerPlot: 0,
    quotes: [],
    parcelCount: 0,
    parcelMask: 0,
    parcelDirs: [],
    outpostIds: [],
    outpostDirs: [],
    outpostVisited: [],
    apronDirs: [],
  };
}

function sameNums(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function same(a: SimReadoutMessage, b: SimReadoutMessage): boolean {
  const av = a.vehicleMotion;
  const bv = b.vehicleMotion;
  if (av == null || bv == null) {
    if (av !== bv) return false;
  } else if (
    av.vehicleId !== bv.vehicleId ||
    av.kindId !== bv.kindId ||
    av.speed01 !== bv.speed01 ||
    av.load01 !== bv.load01 ||
    av.workIntensity01 !== bv.workIntensity01 ||
    av.lights !== bv.lights
  )
    return false;
  const ap = a.parkedVehicle;
  const bp = b.parkedVehicle;
  if (ap == null || bp == null) {
    if (ap !== bp) return false;
  } else if (ap.x !== bp.x || ap.y !== bp.y || ap.z !== bp.z || ap.fx !== bp.fx || ap.fy !== bp.fy || ap.fz !== bp.fz)
    return false;
  if (a.surveyScan01 !== b.surveyScan01 || a.motorPool !== b.motorPool) return false;
  const af = a.fleet;
  const bf = b.fleet;
  if (af !== undefined && bf !== undefined) {
    if (af.length !== bf.length) return false;
    for (let i = 0; i < af.length; i++) if (af[i] !== bf[i]) return false;
    const ak = a.fleetKinds;
    const bk = b.fleetKinds;
    if (ak !== undefined && bk !== undefined) for (let i = 0; i < ak.length; i++) if (ak[i] !== bk[i]) return false;
  }
  if (!sameNums(a.robots, b.robots) || !sameNums(a.roosts, b.roosts) || !sameNums(a.nests, b.nests)) return false;
  if (!sameNums(a.robotCaps, b.robotCaps)) return false;
  if (
    !sameNums(a.railSegs, b.railSegs) ||
    !sameNums(a.railItems, b.railItems) ||
    !sameNums(a.logGates, b.logGates) ||
    !sameNums(a.logFormers, b.logFormers) ||
    !sameNums(a.logShots, b.logShots) ||
    !sameNums(a.logSummary, b.logSummary) ||
    !sameNums(a.prodStructs, b.prodStructs) ||
    !sameNums(a.prodSummary, b.prodSummary) ||
    !sameNums(a.prodAssay, b.prodAssay) ||
    !sameNums(a.bldStructs, b.bldStructs) ||
    !sameNums(a.bldSummary, b.bldSummary) ||
    !sameNums(a.bldPreview, b.bldPreview) ||
    !sameNums(a.shine, b.shine) ||
    !sameNums(a.req, b.req) ||
    !sameNums(a.spot, b.spot) ||
    a.reqItem !== b.reqItem ||
    a.social !== b.social ||
    a.progression !== b.progression ||
    a.survey !== b.survey ||
    (a.prodMaterials?.length ?? 0) !== (b.prodMaterials?.length ?? 0)
  )
    return false;
  const ar = a.ride;
  const br = b.ride;
  if (ar == null || br == null) {
    if (ar !== br) return false;
  } else {
    for (const key of Object.keys(ar) as (keyof typeof ar)[]) if (ar[key] !== br[key]) return false;
  }
  const as = a.suit;
  const bs = b.suit;
  if (as == null || bs == null) {
    if (as !== bs) return false;
  } else if (
    as.ballastOwned !== bs.ballastOwned ||
    as.ballastOn !== bs.ballastOn ||
    as.visorOwned !== bs.visorOwned ||
    as.visorOn !== bs.visorOn ||
    as.lampMode !== bs.lampMode ||
    as.power.enabled !== bs.power.enabled ||
    as.power.pct !== bs.power.pct ||
    as.power.warnLevel !== bs.power.warnLevel ||
    as.power.brownout !== bs.power.brownout ||
    as.power.charging !== bs.power.charging
  )
    return false;
  if (
    a.reqSeq !== b.reqSeq ||
    a.hopBursts !== b.hopBursts ||
    a.hopMax !== b.hopMax ||
    a.hopRecharge01 !== b.hopRecharge01 ||
    a.lampLevel !== b.lampLevel ||
    a.lampSwitchedOn !== b.lampSwitchedOn ||
    a.lampLit !== b.lampLit ||
    a.plotOpen !== b.plotOpen ||
    a.plotId !== b.plotId ||
    a.plotState !== b.plotState ||
    a.plotRemainingPct !== b.plotRemainingPct ||
    a.plotTerrainId !== b.plotTerrainId ||
    a.plotCreditedSlot !== b.plotCreditedSlot ||
    a.plotCountsTowardShine !== b.plotCountsTowardShine ||
    a.plotShinePctPerPlot !== b.plotShinePctPerPlot ||
    a.quotes.length !== b.quotes.length ||
    a.parcelCount !== b.parcelCount ||
    a.parcelMask !== b.parcelMask ||
    a.outpostIds.length !== b.outpostIds.length ||
    a.apronDirs.length !== b.apronDirs.length
  ) {
    return false;
  }
  for (let i = 0; i < a.quotes.length; i++) if (a.quotes[i] !== b.quotes[i]) return false;
  for (let i = 0; i < a.parcelDirs.length; i++) if (a.parcelDirs[i] !== b.parcelDirs[i]) return false;
  for (let i = 0; i < a.outpostIds.length; i++) if (a.outpostIds[i] !== b.outpostIds[i]) return false;
  for (let i = 0; i < a.outpostDirs.length; i++) if (a.outpostDirs[i] !== b.outpostDirs[i]) return false;
  for (let i = 0; i < a.outpostVisited.length; i++) if (a.outpostVisited[i] !== b.outpostVisited[i]) return false;
  for (let i = 0; i < a.apronDirs.length; i++) if (a.apronDirs[i] !== b.apronDirs[i]) return false;
  return true;
}

/** Worker half. */
export class ReadoutSampler {
  private seq = 0;
  private inspecting = false;
  private itemIds: readonly string[] = [];
  private lastMs = Number.NEGATIVE_INFINITY;
  private hasPosted = false;
  private posted = blank();
  private cand = blank();
  private readonly hop = new HopReadout();
  private readonly lamp = new LampReadout();
  private readonly suit = new SuitReadout();
  private readonly vehicle = new VehicleReadout();
  private readonly robot = new RobotReadout();
  private readonly roost = new RoostReadout();
  private readonly nest = new NestReadout();
  private readonly caps = new RobotCapsReadout();
  private readonly railSeg = new RailSegmentReadout();
  private readonly railItem = new RailItemReadout();
  private readonly logGate = new GateReadout();
  private readonly logFormer = new FormerReadout();
  private readonly logShot = new RailshotReadout();
  /** Assembly Gun structures / ghost preview (building-readout.ts). */
  readonly building = new BuildingReadoutSampler();
  /** Shine meter, Next Requisition tracker and Spot Check (session-readout.ts). */
  readonly session = new SessionReadoutSampler();
  /** Co-op roster, ending / Showcase and Locker profile (roster-readout.ts). */
  readonly roster = new RosterReadoutSampler();
  /** Brightside Program (progression-readout.ts). */
  readonly progression = new ProgressionReadoutSampler();
  /** Survey Punch List feed (survey-readout.ts). */
  private readonly surveyFeed = new SurveyReadoutSampler();
  private readonly logSum = new LogisticsSummaryReadout();
  private readonly prodStruct = new ProductionStructureReadout();
  private readonly prodSum = new ProductionSummaryReadout();
  private readonly prodAssay = new RemoteAssayReadout();
  private readonly card = new PlotCardData();
  private readonly dir = { x: 0, y: 0, z: 0 };
  private readonly outpost = new OutpostReadout();
  private readonly cargo = new StrayCargoReadout();
  private readonly nearIdx: number[] = [];
  private readonly nearDots: number[] = [];
  private readonly survey = new SurveyReadout();
  private lastPoolMs = Number.NEGATIVE_INFINITY;
  private poolKey = "";
  private poolRows: MotorPoolRowMessage[] | null = null;

  /** Every active vehicle into the flat `fleet` array (reused; no allocation after warm-up). */
  private sampleFleet(sim: MoonRoomSim, slot: number, m: SimReadoutMessage): void {
    const fleet = m.fleet ?? (m.fleet = []);
    const kinds = m.fleetKinds ?? (m.fleetKinds = []);
    const vs = sim.vehicles.store.vehicles;
    const tk = sim.vehicles.tuning.kinds;
    let n = 0;
    for (let i = 0; i < vs.length && n < FLEET_MAX; i++) {
      const v = vs[i]!;
      if (!v.active) continue;
      const o = n * FLEET_STRIDE;
      fleet[o + FLEET_ID] = VEHICLE_ENTITY_ID_BASE + i;
      fleet[o + FLEET_PX] = v.px;
      fleet[o + FLEET_PY] = v.py;
      fleet[o + FLEET_PZ] = v.pz;
      fleet[o + FLEET_FX] = v.fx;
      fleet[o + FLEET_FY] = v.fy;
      fleet[o + FLEET_FZ] = v.fz;
      fleet[o + FLEET_SPEED] = v.speed;
      fleet[o + FLEET_STEER] = v.steer;
      fleet[o + FLEET_HOPPER] = hopperFill01(v);
      const kind = tk[v.kindCode]!;
      fleet[o + FLEET_CARGO] = kind.cargoCapacity > 0 ? v.cargoLoad / kind.cargoCapacity : 0;
      fleet[o + FLEET_TIP] = v.tipTicksLeft > 0 ? 1 - v.tipTicksLeft / v.stats.tipTicks : 0;
      fleet[o + FLEET_DRIVER] = v.driverSlot;
      fleet[o + FLEET_FLAGS] =
        (v.lights ? 1 : 0) | (v.intakeDown ? 2 : 0) | (v.boosting ? 4 : 0) | (v.moveState === VEHICLE_AIRBORNE ? 8 : 0);
      fleet[o + FLEET_OWNER] = v.ownerSlot;
      let mask = 0;
      for (let s = 0; s < kind.seatCount; s++) if (v.seatSlot[s]! >= 0) mask |= 1 << s;
      fleet[o + FLEET_SEATS] = mask;
      fleet[o + FLEET_HEIGHT] = v.heightAboveGround;
      const cruise = v.stats.cruiseMps * v.stats.speedMult;
      fleet[o + FLEET_WORK] =
        v.intakeDown &&
        v.moveState !== VEHICLE_AIRBORNE &&
        !v.boosting &&
        v.speed > 0.05 &&
        v.stats.widthM > 0 &&
        cruise > 0
          ? Math.min(1, Math.abs(v.speed) / cruise)
          : 0;
      kinds[n] = kind.id;
      n++;
    }
    fleet.length = n * FLEET_STRIDE;
    kinds.length = n;
    void slot;
  }

  /** Robots, Roosts, Nests and caps into flat arrays (reused; empty and allocation-free while the shift owns none). */
  private sampleRobots(sim: MoonRoomSim, m: SimReadoutMessage): void {
    const robots = m.robots ?? (m.robots = []);
    const roosts = m.roosts ?? (m.roosts = []);
    const nests = m.nests ?? (m.nests = []);
    const caps = m.robotCaps ?? (m.robotCaps = []);
    if (!sim.robots.dirty) {
      robots.length = 0;
      roosts.length = 0;
      nests.length = 0;
      caps.length = 0;
      return;
    }
    const R = sim.config.moonRadiusM;
    const ground = sim.world.ground;
    const ro = this.robot;
    let n = 0;
    const cap = sim.robotCapacity;
    for (let i = 0; i < cap && n < ROBOT_MAX; i++) {
      if (!sim.robotReadout(i, ro)) continue;
      const o = n * ROBOT_STRIDE;
      const r = Math.hypot(ro.x, ro.y, ro.z) || 1;
      const ux = ro.x / r;
      const uy = ro.y / r;
      const uz = ro.z / r;
      const gr = R + ground.heightAtXYZ(ux, uy, uz);
      robots[o + ROBOT_ID] = ro.entityId;
      robots[o + ROBOT_KIND] = ro.kindCode;
      robots[o + ROBOT_PX] = ux * gr;
      robots[o + ROBOT_PY] = uy * gr;
      robots[o + ROBOT_PZ] = uz * gr;
      robots[o + ROBOT_FX] = ro.fx;
      robots[o + ROBOT_FY] = ro.fy;
      robots[o + ROBOT_FZ] = ro.fz;
      robots[o + ROBOT_STATE] = ro.state;
      robots[o + ROBOT_BIN01] = ro.bin01;
      robots[o + ROBOT_ALT] = Math.max(0, r - gr);
      robots[o + ROBOT_FLAGS] =
        (ro.moving ? 1 : 0) | (ro.sweeping ? 2 : 0) | (ro.hop01 > 0 ? 4 : 0) | (ro.alert ? 8 : 0);
      robots[o + ROBOT_LIGHT] = ro.lightClass;
      robots[o + ROBOT_HOP01] = ro.hop01;
      n++;
    }
    robots.length = n * ROBOT_STRIDE;
    const rr = this.roost;
    n = 0;
    for (let k = 0; k < sim.roostCount && n < ROOST_MAX; k++) {
      if (!sim.roostReadout(k, rr)) continue;
      const o = n * ROOST_STRIDE;
      const gr = R + ground.heightAtXYZ(rr.ux, rr.uy, rr.uz);
      roosts[o + ROOST_ID] = rr.structureId;
      roosts[o + ROOST_PLOT] = rr.plotId;
      roosts[o + ROOST_KIND] = rr.kindCode;
      roosts[o + ROOST_STATE] = rr.state;
      roosts[o + ROOST_STORE] = rr.storeGrams;
      roosts[o + ROOST_STORE_CAP] = rr.storeCapGrams;
      roosts[o + ROOST_BIN] = rr.binGrams;
      roosts[o + ROOST_BIN_CAP] = rr.binCapGrams;
      roosts[o + ROOST_FLAGS] = (rr.uplink ? 1 : 0) | (rr.grounded ? 2 : 0);
      roosts[o + ROOST_RESITE_S] = rr.resiteRemainingS;
      roosts[o + ROOST_UPGRADE_LM] = rr.upgradeLm;
      roosts[o + ROOST_PX] = rr.ux * gr;
      roosts[o + ROOST_PY] = rr.uy * gr;
      roosts[o + ROOST_PZ] = rr.uz * gr;
      roosts[o + ROOST_PATCH_DONE] = rr.patchDone;
      roosts[o + ROOST_PATCH_PLOTS] = rr.patchPlots;
      n++;
    }
    roosts.length = n * ROOST_STRIDE;
    const ne = this.nest;
    n = 0;
    for (let k = 0; k < sim.nestCount && n < NEST_MAX; k++) {
      if (!sim.nestReadout(k, ne)) continue;
      const o = n * NEST_STRIDE;
      const gr = R + ground.heightAtXYZ(ne.ux, ne.uy, ne.uz);
      nests[o + NEST_ID] = ne.structureId;
      nests[o + NEST_PLOT] = ne.plotId;
      nests[o + NEST_BALES] = ne.bales;
      nests[o + NEST_CAP] = ne.capacityBales;
      nests[o + NEST_GROUP_FILL] = ne.groupFill01;
      nests[o + NEST_FLAGS] = (ne.chute ? 1 : 0) | (ne.uplink ? 2 : 0);
      nests[o + NEST_PX] = ne.ux * gr;
      nests[o + NEST_PY] = ne.uy * gr;
      nests[o + NEST_PZ] = ne.uz * gr;
      n++;
    }
    nests.length = n * NEST_STRIDE;
    const c = this.caps;
    sim.robotCaps(c);
    caps.length = ROBOT_CAPS_LEN;
    caps[ROBOT_CAPS_ROOSTS] = c.roostsUsed;
    caps[ROBOT_CAPS_ROOST_CAP] = c.roostsCap;
    caps[ROBOT_CAPS_PLOVERS] = c.ploversUsed;
    caps[ROBOT_CAPS_ALBATROSS] = c.albatrossUsed;
    caps[ROBOT_CAPS_ALBATROSS_CAP] = c.albatrossCap;
    caps[ROBOT_CAPS_NESTS] = c.nests;
    caps[ROBOT_CAPS_NESTS_NEEDED] = c.nestsNeeded;
    caps[ROBOT_CAPS_HARD_CAP] = c.hardCap;
    caps[ROBOT_CAPS_NEXT_ROOST_LM] = c.nextRoostLm;
    caps[ROBOT_CAPS_NEXT_ALBATROSS_LM] = c.nextAlbatrossLm;
    caps[ROBOT_CAPS_NEST_LM] = c.nestLm;
    caps[ROBOT_CAPS_PLOVER_LM] = c.ploverUpgradeLm;
  }

  /**
   * Glide Rails, rail items, gates, Puck Formers, Railshot sleds and the totals into flat arrays (reused; empty and
   * allocation-free until the shift has placed a rail, Former or Field Gate).
   */
  private sampleLogistics(sim: MoonRoomSim, m: SimReadoutMessage): void {
    const segs = m.railSegs ?? (m.railSegs = []);
    const items = m.railItems ?? (m.railItems = []);
    const gates = m.logGates ?? (m.logGates = []);
    const formers = m.logFormers ?? (m.logFormers = []);
    const shots = m.logShots ?? (m.logShots = []);
    const sum = m.logSummary ?? (m.logSummary = []);
    if (!sim.logistics.dirty) {
      segs.length = 0;
      items.length = 0;
      gates.length = 0;
      formers.length = 0;
      shots.length = 0;
      sum.length = 0;
      return;
    }
    const sr = this.railSeg;
    let n = 0;
    const sc = sim.railSegmentCount;
    for (let i = 0; i < sc && n < RAIL_SEG_MAX; i++) {
      if (!sim.railSegmentReadout(i, sr)) continue;
      const o = n * RAIL_SEG_STRIDE;
      segs[o + RAIL_SEG_ID] = sr.structureId;
      segs[o + RAIL_SEG_PIECE] =
        sr.viewPiece === "fork" ? 1 : sr.viewPiece === "join" ? 2 : sr.viewPiece === "stop" ? 3 : 0;
      segs[o + RAIL_SEG_PX] = sr.x;
      segs[o + RAIL_SEG_PY] = sr.y;
      segs[o + RAIL_SEG_PZ] = sr.z;
      segs[o + RAIL_SEG_FX] = sr.fx;
      segs[o + RAIL_SEG_FY] = sr.fy;
      segs[o + RAIL_SEG_FZ] = sr.fz;
      segs[o + RAIL_SEG_UX] = sr.ux;
      segs[o + RAIL_SEG_UY] = sr.uy;
      segs[o + RAIL_SEG_UZ] = sr.uz;
      segs[o + RAIL_SEG_LEN] = sr.lengthM;
      segs[o + RAIL_SEG_TURN] = sr.turnRad;
      segs[o + RAIL_SEG_RISE] = sr.riseM;
      segs[o + RAIL_SEG_OPEN] = sr.open01;
      segs[o + RAIL_SEG_FLAGS] = (sr.mirrored ? 1 : 0) | (sr.feeder ? 2 : 0);
      segs[o + RAIL_SEG_FORK] = sr.forkMode;
      segs[o + RAIL_SEG_ITEMS] = sr.items;
      segs[o + RAIL_SEG_FEEDS0] = sr.feeds0;
      segs[o + RAIL_SEG_FEEDS1] = sr.feeds1;
      n++;
    }
    segs.length = n * RAIL_SEG_STRIDE;
    const ir = this.railItem;
    n = 0;
    const slots = sim.railItemSlots;
    for (let i = 0; i < slots && n < RAIL_ITEM_MAX; i++) {
      if (!sim.railItemReadout(i, ir)) continue;
      const o = n * RAIL_ITEM_STRIDE;
      items[o + RAIL_ITEM_SLOT] = i;
      items[o + RAIL_ITEM_KIND] = ir.viewKind === "bale" ? 1 : 0;
      items[o + RAIL_ITEM_PX] = ir.x;
      items[o + RAIL_ITEM_PY] = ir.y;
      items[o + RAIL_ITEM_PZ] = ir.z;
      items[o + RAIL_ITEM_FX] = ir.fx;
      items[o + RAIL_ITEM_FY] = ir.fy;
      items[o + RAIL_ITEM_FZ] = ir.fz;
      items[o + RAIL_ITEM_UX] = ir.ux;
      items[o + RAIL_ITEM_UY] = ir.uy;
      items[o + RAIL_ITEM_UZ] = ir.uz;
      items[o + RAIL_ITEM_SPAWN] = ir.spawnTick;
      n++;
    }
    items.length = n * RAIL_ITEM_STRIDE;
    const gr = this.logGate;
    n = 0;
    for (let g = 0; g < sim.logisticsGateCount && n < LOG_GATE_MAX; g++) {
      if (!sim.logisticsGateReadout(g, gr)) continue;
      const o = n * LOG_GATE_STRIDE;
      gates[o + LOG_GATE_ID] = gr.gateId;
      gates[o + LOG_GATE_FLAGS] = (gr.fieldGate ? 1 : 0) | (gr.overloaded ? 2 : 0);
      gates[o + LOG_GATE_INPUTS] = gr.railInputs;
      gates[o + LOG_GATE_USED] = gr.inputsUsed;
      gates[o + LOG_GATE_LOAD01] = gr.load01;
      gates[o + LOG_GATE_RS_GRAMS] = gr.railshotGrams;
      gates[o + LOG_GATE_RS_EVERY] = gr.railshotEveryGrams;
      gates[o + LOG_GATE_DELIVERED] = gr.deliveredGrams;
      gates[o + LOG_GATE_PX] = gr.x;
      gates[o + LOG_GATE_PY] = gr.y;
      gates[o + LOG_GATE_PZ] = gr.z;
      gates[o + LOG_GATE_FACES] = gr.chuteFaces;
      n++;
    }
    gates.length = n * LOG_GATE_STRIDE;
    const fr = this.logFormer;
    n = 0;
    for (let k = 0; k < sim.puckFormerCount && n < LOG_FORMER_MAX; k++) {
      if (!sim.puckFormerReadout(k, fr)) continue;
      const o = n * LOG_FORMER_STRIDE;
      formers[o + LOG_FORMER_ID] = fr.structureId;
      formers[o + LOG_FORMER_STATE] =
        fr.state === "running" ? 1 : fr.state === "output_full" ? 2 : fr.state === "off" ? 3 : 0;
      formers[o + LOG_FORMER_BUF] = fr.bufferGrams;
      formers[o + LOG_FORMER_BUF_CAP] = fr.bufferCapGrams;
      formers[o + LOG_FORMER_PROGRESS] = fr.progress01;
      formers[o + LOG_FORMER_FLAGS] = (fr.linked ? 1 : 0) | (fr.enabled ? 2 : 0);
      formers[o + LOG_FORMER_POURING] = fr.pouring;
      formers[o + LOG_FORMER_PX] = fr.x;
      formers[o + LOG_FORMER_PY] = fr.y;
      formers[o + LOG_FORMER_PZ] = fr.z;
      formers[o + LOG_FORMER_FX] = fr.fx;
      formers[o + LOG_FORMER_FY] = fr.fy;
      formers[o + LOG_FORMER_FZ] = fr.fz;
      n++;
    }
    formers.length = n * LOG_FORMER_STRIDE;
    const hr = this.logShot;
    n = 0;
    for (let k = 0; k < sim.railshotSlots && n < LOG_SHOT_MAX; k++) {
      if (!sim.railshotReadout(k, hr)) continue;
      const o = n * LOG_SHOT_STRIDE;
      shots[o + LOG_SHOT_SLOT] = hr.slot;
      shots[o + LOG_SHOT_FLAGS] = hr.fieldGate ? 1 : 0;
      shots[o + LOG_SHOT_LAUNCHER] = hr.launcherId;
      shots[o + LOG_SHOT_PHASE] = hr.phase;
      shots[o + LOG_SHOT_T01] = hr.t01;
      shots[o + LOG_SHOT_KG] = hr.kg;
      shots[o + LOG_SHOT_VALUE] = hr.valueLm;
      shots[o + LOG_SHOT_X] = hr.x;
      shots[o + LOG_SHOT_Y] = hr.y;
      shots[o + LOG_SHOT_Z] = hr.z;
      n++;
    }
    shots.length = n * LOG_SHOT_STRIDE;
    const ls = this.logSum;
    sim.logisticsSummary(ls);
    sum.length = LOG_SUM_LEN;
    sum[LOG_SUM_SEGMENTS] = ls.segments;
    sum[LOG_SUM_ITEMS] = ls.railItemsInFlight;
    sum[LOG_SUM_DELIVERED_KG] = ls.deliveredKgSession;
    sum[LOG_SUM_RAILSHOT_KG] = ls.railshotKg;
    sum[LOG_SUM_RAILSHOT_NEXT_KG] = ls.railshotNextAtKg;
    sum[LOG_SUM_SHOTS] = ls.shots;
    sum[LOG_SUM_SHIPPED_KG] = ls.shippedKg;
    sum[LOG_SUM_SHIPPED_LM] = ls.shippedLm;
    sum[LOG_SUM_ALLOWANCE_LM] = ls.allowanceLm;
    sum[LOG_SUM_FORMERS] = ls.formers;
    sum[LOG_SUM_FIELD_GATES] = ls.fieldGates;
    for (let k = 0; k < 3; k++) {
      sum[LOG_SUM_KIND_ITEMS + k] = ls.inFlightByKind[k]!;
      sum[LOG_SUM_KIND_KG + k] = ls.deliveredKgByKind[k]!;
    }
  }

  /**
   * Machines, power pieces and their totals into flat arrays (reused; empty and allocation-free until the shift owns a
   * machine, power piece or Remote Assay uplink).
   */
  private sampleProduction(sim: MoonRoomSim, slot: number, m: SimReadoutMessage): void {
    const out = m.prodStructs ?? (m.prodStructs = []);
    const sum = m.prodSummary ?? (m.prodSummary = []);
    const assay = m.prodAssay ?? (m.prodAssay = []);
    const mats = m.prodMaterials ?? (m.prodMaterials = []);
    const P = sim.production;
    if (!P.dirty) {
      out.length = 0;
      sum.length = 0;
      assay.length = 0;
      mats.length = 0;
      return;
    }
    const ids = P.tuning.materialIds;
    if (mats.length !== ids.length) {
      mats.length = 0;
      for (let i = 0; i < ids.length; i++) mats.push(ids[i]!);
    }
    const r = this.prodStruct;
    let n = 0;
    const cap = P.structureCapacity;
    for (let k = 0; k < cap && n < PROD_STRUCT_MAX; k++) {
      if (!P.structureReadout(k, r)) continue;
      const o = n * PROD_STRUCT_STRIDE;
      out[o + PROD_ID] = r.structureId;
      out[o + PROD_KIND] = (PROD_KIND_IDS as readonly string[]).indexOf(r.viewKind);
      out[o + PROD_ROLE] = (PROD_ROLE_IDS as readonly string[]).indexOf(r.role);
      out[o + PROD_PX] = r.x;
      out[o + PROD_PY] = r.y;
      out[o + PROD_PZ] = r.z;
      out[o + PROD_FX] = r.fx;
      out[o + PROD_FY] = r.fy;
      out[o + PROD_FZ] = r.fz;
      out[o + PROD_WIDTH] = r.widthM;
      out[o + PROD_DEPTH] = r.depthM;
      out[o + PROD_STATE] = (MACHINE_STATES as readonly string[]).indexOf(r.state);
      out[o + PROD_VIEWMODE] = (PROD_VIEWMODE_IDS as readonly string[]).indexOf(r.viewMode);
      out[o + PROD_PROGRESS] = r.progress01;
      out[o + PROD_POWER01] = r.power01;
      out[o + PROD_FLAGS] = r.enabled ? 1 : 0;
      out[o + PROD_GRID] = r.gridId;
      out[o + PROD_KW] = r.kw;
      out[o + PROD_STORED_KWH] = r.storedKwh;
      out[o + PROD_CAP_KWH] = r.capacityKwh;
      out[o + PROD_RADIUS] = r.radiusM;
      out[o + PROD_INPUT_FILL01] = r.inputFill01;
      out[o + PROD_OUTPUT_G] = r.outputGrams;
      out[o + PROD_STACK] = r.stackCount;
      out[o + PROD_STATUS] = (PROD_STATUS_IDS as readonly string[]).indexOf(r.status);
      out[o + PROD_NEED_KW] = r.statusNeedKw;
      out[o + PROD_HAVE_KW] = r.statusHaveKw;
      out[o + PROD_MINUTES] = r.statusMinutes;
      out[o + PROD_STATUS_MAT] = r.statusMaterialId === "" ? -1 : ids.indexOf(r.statusMaterialId);
      out[o + PROD_OUT_MAT] = r.outputMaterialId === "" ? -1 : ids.indexOf(r.outputMaterialId);
      out[o + 30] = 0;
      out[o + 31] = 0;
      n++;
    }
    out.length = n * PROD_STRUCT_STRIDE;
    const ps = this.prodSum;
    P.summary(ps);
    sum.length = PROD_SUM_LEN;
    sum[PROD_SUM_MACHINES] = ps.machines;
    sum[PROD_SUM_MACHINE_CAP] = ps.machineCap;
    sum[PROD_SUM_NODES] = ps.powerNodes;
    sum[PROD_SUM_GRIDS] = ps.grids;
    sum[PROD_SUM_PRODUCTION_KW] = ps.productionKw;
    sum[PROD_SUM_DEMAND_KW] = ps.demandKw;
    sum[PROD_SUM_STORED_KWH] = ps.storedKwh;
    sum[PROD_SUM_STORAGE_CAP_KWH] = ps.storageCapKwh;
    sum[PROD_SUM_ASSAYS] = ps.assays;
    sum[PROD_SUM_SOLAR_FIXED01] = ps.solarFixed01;
    sum[PROD_SUM_SUN_ELEV_DEG] = ps.sunElevationDeg;
    const ar = this.prodAssay;
    P.remoteAssayReadout(slot, sim.tick, ar);
    assay.length = PROD_ASSAY_LEN;
    assay[PROD_ASSAY_ACTIVE] = ar.active ? 1 : 0;
    assay[PROD_ASSAY_PROGRESS] = ar.progress01;
    assay[PROD_ASSAY_HELD_G] = ar.heldGrams;
    assay[PROD_ASSAY_COOLDOWN_S] = Math.ceil(ar.cooldownS);
    assay[PROD_ASSAY_AVAILABLE] = ar.available ? 1 : 0;
  }

  /** New request from the main thread: sampled again at the next tick (not after the interval). */
  request(seq: number, inspecting: boolean, itemIds: readonly string[]): void {
    this.seq = seq;
    this.inspecting = inspecting;
    this.itemIds = itemIds;
    this.lastMs = Number.NEGATIVE_INFINITY;
  }

  /** Spot Check request (see `SessionReadoutSampler.requestSpot`); sampled again at the next tick. */
  requestSpot(seq: number): void {
    this.session.requestSpot(seq);
    this.lastMs = Number.NEGATIVE_INFINITY;
  }

  /** Nothing to answer before the first request (the main thread has no consumer yet). */
  get active(): boolean {
    return this.seq > 0;
  }

  /** The message to post now, or null (not due, inactive slot, or nothing changed since the last post). */
  sample(sim: MoonRoomSim, slot: number, nowMs: number): SimReadoutMessage | null {
    if (this.seq === 0 || nowMs - this.lastMs < READOUT_INTERVAL_MS) return null;
    this.lastMs = nowMs;
    const m = this.cand;
    if (!sim.hopReadout(slot, this.hop) || !sim.lampReadout(slot, this.lamp)) return null;
    m.reqSeq = this.seq;
    const vi = sim.vehicles.driving[slot] ?? -1;
    const vehicle = vi < 0 ? undefined : sim.vehicles.store.vehicles[vi];
    if (vehicle !== undefined && sim.vehicles.readout(slot, this.vehicle)) {
      const v =
        m.vehicleMotion ??
        (m.vehicleMotion = { tick: 0, vehicleId: 0, kindId: "", speed01: 0, load01: 0, workIntensity01: 0 });
      v.tick = Math.max(0, sim.tick - 1); // the completed tick, matching RoomSim event timestamps
      v.vehicleId = VEHICLE_ENTITY_ID_BASE + vi;
      v.kindId = this.vehicle.kindId;
      v.speed01 = this.vehicle.speed01;
      v.load01 = this.vehicle.hopper01;
      v.lights = this.vehicle.lights;
      v.workIntensity01 =
        this.vehicle.intakeDown &&
        !this.vehicle.airborne &&
        !this.vehicle.boosting &&
        vehicle.speed > 0.05 &&
        vehicle.stats.widthM > 0 &&
        this.vehicle.hopper01 < 1
          ? this.vehicle.speed01
          : 0;
    } else m.vehicleMotion = null;
    let parked: (typeof sim.vehicles.store.vehicles)[number] | undefined;
    if (vi < 0) {
      const vs = sim.vehicles.store.vehicles;
      for (let k = 0; k < vs.length; k++) {
        const c = vs[k]!;
        // The own Trundle only: the other kinds are drawn from the fleet read-out by the vehicle kit presenter.
        if (
          c.active &&
          c.ownerSlot === slot &&
          c.driverSlot < 0 &&
          sim.vehicles.tuning.kinds[c.kindCode]!.id === "vehicle.trundle"
        ) {
          parked = c;
          break;
        }
      }
    }
    if (parked === undefined) m.parkedVehicle = null;
    else {
      const p = m.parkedVehicle ?? (m.parkedVehicle = { x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: 0 });
      p.x = parked.px;
      p.y = parked.py;
      p.z = parked.pz;
      p.fx = parked.fx;
      p.fy = parked.fy;
      p.fz = parked.fz;
    }
    this.sampleFleet(sim, slot, m);
    this.sampleRobots(sim, m);
    this.sampleLogistics(sim, m);
    this.sampleProduction(sim, slot, m);
    this.building.sample(sim, slot, m);
    this.session.sample(sim, slot, m);
    this.roster.sample(sim, slot, m);
    this.progression.sample(sim, slot, m);
    m.survey = this.surveyFeed.sample(sim, slot);
    if (sim.vehicles.readout(slot, this.vehicle)) {
      const r =
        m.ride ??
        (m.ride = {
          vehicleId: 0,
          kindId: "",
          seat: 0,
          driver: true,
          seatCount: 1,
          occupied: 0,
          ride: 0,
          head: 0,
          cargoUnits: 0,
          cargoCapacity: 0,
          cargo01: 0,
          hopper01: 0,
          hopperGrams: 0,
          payloadGrams: 0,
          widthM: 0,
          boost01: 0,
          speed01: 0,
          tripTimeMult: 1,
          unloadTimeMult: 1,
          tipS: 0,
        });
      const s = this.vehicle;
      r.vehicleId = s.vehicleId;
      r.kindId = s.kindId;
      r.seat = s.seat;
      r.driver = s.driver;
      r.seatCount = s.seatCount;
      r.occupied = s.occupied;
      r.ride = s.ride;
      r.head = s.head;
      r.cargoUnits = s.cargoUnits;
      r.cargoCapacity = s.cargoCapacity;
      r.cargo01 = s.cargo01;
      r.hopper01 = s.hopper01;
      r.hopperGrams = s.hopperGrams;
      r.payloadGrams = s.payloadGrams;
      r.widthM = s.widthM;
      r.boost01 = s.boost01;
      r.speed01 = s.speed01;
      r.tripTimeMult = s.tripTimeMult;
      r.unloadTimeMult = s.unloadTimeMult;
      r.tipS = s.tipS;
    } else m.ride = null;
    m.surveyScan01 = sim.surveyScanReadout(slot, this.survey) ? this.survey.progress01 : -1;
    if (nowMs - this.lastPoolMs >= 1000 || this.poolRows === null) {
      this.lastPoolMs = nowMs;
      const rows = sim.motorPoolRows(slot);
      const key = JSON.stringify(rows);
      if (key !== this.poolKey) {
        this.poolKey = key;
        this.poolRows = rows.map((row) => ({ ...row, lines: row.lines.map((l) => ({ ...l })) }));
      }
    }
    m.motorPool = this.poolRows ?? [];
    if (sim.suitReadout(slot, this.suit)) {
      const su =
        m.suit ??
        (m.suit = {
          ballastOwned: false,
          ballastOn: false,
          visorOwned: false,
          visorOn: false,
          lampMode: 0,
          power: { enabled: false, power01: 1, pct: 100, warnLevel: -1, brownout: false, charging: false },
        });
      const sp = su.power;
      const pw = this.suit.power;
      sp.enabled = pw.enabled;
      sp.power01 = pw.power01;
      sp.pct = pw.pct;
      sp.warnLevel = pw.warnLevel;
      sp.brownout = pw.brownout;
      sp.charging = pw.charging;
      su.ballastOwned = this.suit.ballastOwned;
      su.ballastOn = this.suit.ballastOn;
      su.visorOwned = this.suit.visorOwned;
      su.visorOn = this.suit.visorOn;
      su.lampMode = this.suit.lampMode;
    } else m.suit = null;
    m.hopBursts = this.hop.bursts;
    m.hopMax = this.hop.max;
    m.hopRecharge01 = this.hop.recharge01;
    m.lampLevel = this.lamp.level;
    m.lampSwitchedOn = this.lamp.switchedOn;
    m.lampLit = this.lamp.lit;
    const c = this.card;
    const open = this.inspecting && sim.pickPlot(slot, c);
    m.plotOpen = open;
    m.plotId = open ? c.plotId : 0;
    m.plotState = open ? c.state : 0;
    m.plotRemainingPct = open ? c.remainingPct : 100;
    m.plotTerrainId = open ? c.terrainId : null;
    m.plotCreditedSlot = open ? (c.creditedSlot ?? -1) : -1;
    m.plotCountsTowardShine = open ? c.countsTowardShine : false;
    m.plotShinePctPerPlot = open ? c.shinePctPerPlot : 0;
    const ids = this.itemIds;
    m.quotes.length = ids.length;
    for (let i = 0; i < ids.length; i++) m.quotes[i] = sim.quotePriceLm(slot, ids[i]!);
    // World travel replaces the MVP Near Parcels with the Stray Cargo field: the HUD's parcel slots show the nearest
    // Near Parcel placements (at most 8) with their found flag.
    let pc = sim.nearParcelCount;
    let mask = 0;
    if (pc === 0 && sim.strayCargoCount > 0) {
      const av = sim.avatar(slot);
      const ax = av.px;
      const ay = av.py;
      const az = av.pz;
      const al = Math.hypot(ax, ay, az) || 1;
      const sel = this.nearIdx;
      const dots = this.nearDots;
      sel.length = 0;
      dots.length = 0;
      for (let k = 0; k < sim.strayCargoCount; k++) {
        if (!sim.strayCargoAt(k, this.cargo) || this.cargo.size !== "near_parcel") continue;
        const d = this.cargo.x * (ax / al) + this.cargo.y * (ay / al) + this.cargo.z * (az / al);
        // Sorted insertion into the best 8, nearest (largest dot) first.
        let at = sel.length;
        while (at > 0 && dots[at - 1]! < d) at--;
        if (at >= 8) continue;
        sel.splice(at, 0, k);
        dots.splice(at, 0, d);
        if (sel.length > 8) {
          sel.length = 8;
          dots.length = 8;
        }
      }
      pc = sel.length;
      m.parcelCount = pc;
      m.parcelDirs.length = pc * 3;
      for (let i = 0; i < pc; i++) {
        sim.strayCargoAt(sel[i]!, this.cargo);
        if (this.cargo.found) mask |= 1 << i;
        m.parcelDirs[3 * i] = this.cargo.x;
        m.parcelDirs[3 * i + 1] = this.cargo.y;
        m.parcelDirs[3 * i + 2] = this.cargo.z;
      }
    } else {
      m.parcelCount = pc;
      m.parcelDirs.length = pc * 3;
      for (let k = 0; k < pc; k++) {
        if (sim.nearParcel(k, this.dir)) mask |= 1 << k;
        m.parcelDirs[3 * k] = this.dir.x;
        m.parcelDirs[3 * k + 1] = this.dir.y;
        m.parcelDirs[3 * k + 2] = this.dir.z;
      }
    }
    m.parcelMask = mask;
    const oc = sim.outpostCount;
    m.outpostIds.length = oc;
    m.outpostDirs.length = oc * 3;
    m.outpostVisited.length = oc;
    for (let k = 0; k < oc; k++) {
      if (!sim.outpost(k, this.outpost)) continue;
      m.outpostIds[k] = this.outpost.id;
      m.outpostVisited[k] = this.outpost.visited ? 1 : 0;
      m.outpostDirs[3 * k] = this.outpost.x;
      m.outpostDirs[3 * k + 1] = this.outpost.y;
      m.outpostDirs[3 * k + 2] = this.outpost.z;
    }
    const ac = sim.apronPlotCount;
    m.apronDirs.length = ac * 3;
    for (let k = 0; k < ac; k++) {
      if (!sim.apronPlot(k, this.dir)) continue;
      m.apronDirs[3 * k] = this.dir.x;
      m.apronDirs[3 * k + 1] = this.dir.y;
      m.apronDirs[3 * k + 2] = this.dir.z;
    }
    if (this.hasPosted && same(m, this.posted)) return null;
    this.cand = this.posted;
    this.posted = m;
    this.hasPosted = true;
    return m;
  }
}

/** Plot Card out-buffer (structurally the app's `PlotCardOut`). */
export interface HostPlotCardOut {
  plotId: PlotId;
  state: PlotState;
  remainingPct: number;
  terrainId: string | null;
  creditedSlot: number | null;
  countsTowardShine: boolean;
  shinePctPerPlot: number;
}

/** Main thread half: the newest read-outs of the worker, as the same four synchronous reads the sim offers. */
export class HostReadouts {
  private seq = 0;
  private ids = new Map<string, number>();
  private msg: SimReadoutMessage | null = null;
  private readonly socialListeners = new Set<() => void>();
  private socialRev = -1;
  private readonly progressionListeners = new Set<() => void>();
  private progressionRev = -1;
  private surveyLatest: SurveyFeed | undefined = undefined;

  /** The structured-clone cache is readonly to consumers; no copy or allocation per frame. */
  get vehicleMotion(): SimReadoutMessage["vehicleMotion"] {
    return this.msg?.vehicleMotion;
  }

  /** Own parked (called, not driven) vehicle pose, or null / undefined (no first sample yet). */
  get parkedVehicle(): SimReadoutMessage["parkedVehicle"] {
    return this.msg?.parkedVehicle;
  }

  /** Every active vehicle, flat (`FLEET_*` offsets in messages.ts); empty before the first sample. */
  get fleet(): SimReadoutMessage["fleet"] {
    return this.msg?.fleet;
  }

  get fleetKinds(): SimReadoutMessage["fleetKinds"] {
    return this.msg?.fleetKinds;
  }

  /** Robots / Roosts / Nests / caps, flat (`ROBOT_*`, `ROOST_*`, `NEST_*`, `ROBOT_CAPS_*` offsets in messages.ts). */
  get robots(): SimReadoutMessage["robots"] {
    return this.msg?.robots;
  }

  get roosts(): SimReadoutMessage["roosts"] {
    return this.msg?.roosts;
  }

  get nests(): SimReadoutMessage["nests"] {
    return this.msg?.nests;
  }

  get robotCaps(): SimReadoutMessage["robotCaps"] {
    return this.msg?.robotCaps;
  }

  /** Logistics read-outs, flat (`RAIL_SEG_*`, `RAIL_ITEM_*`, `LOG_GATE_*`, `LOG_FORMER_*`, `LOG_SHOT_*`, `LOG_SUM_*`). */
  get railSegs(): SimReadoutMessage["railSegs"] {
    return this.msg?.railSegs;
  }

  get railItems(): SimReadoutMessage["railItems"] {
    return this.msg?.railItems;
  }

  get logGates(): SimReadoutMessage["logGates"] {
    return this.msg?.logGates;
  }

  get logFormers(): SimReadoutMessage["logFormers"] {
    return this.msg?.logFormers;
  }

  get logShots(): SimReadoutMessage["logShots"] {
    return this.msg?.logShots;
  }

  get logSummary(): SimReadoutMessage["logSummary"] {
    return this.msg?.logSummary;
  }

  /** Production / power read-outs, flat (`PROD_*`, `PROD_SUM_*`, `PROD_ASSAY_*` offsets in messages.ts). */
  get prodStructs(): SimReadoutMessage["prodStructs"] {
    return this.msg?.prodStructs;
  }

  /** Assembly Gun structures, summary and ghost preview, flat (`BLD_*` offsets in building-readout.ts). */
  get bldStructs(): SimReadoutMessage["bldStructs"] {
    return this.msg?.bldStructs;
  }

  get bldSummary(): SimReadoutMessage["bldSummary"] {
    return this.msg?.bldSummary;
  }

  get bldPreview(): SimReadoutMessage["bldPreview"] {
    return this.msg?.bldPreview;
  }

  /** Shine meter (`SHINE_*`), tracked Next Requisition (`reqItem`, `REQ_*`) and Spot Check (`SPOT_*`), flat. */
  get shine(): SimReadoutMessage["shine"] {
    return this.msg?.shine;
  }

  get reqItem(): string | null {
    return this.msg?.reqItem ?? null;
  }

  get req(): SimReadoutMessage["req"] {
    return this.msg?.req;
  }

  get spot(): SimReadoutMessage["spot"] {
    return this.msg?.spot;
  }

  /** Co-op roster, ending / Showcase and Locker profile of the own slot (`social-meta-feeds.ts`). */
  get social(): SimReadoutMessage["social"] {
    return this.msg?.social;
  }

  /**
   * Called (at most once per accepted message, at the 10 Hz cadence) when the roster / ending / Locker content changed;
   * the structured clone is a new object each post, so the worker numbers its changes (`SocialMetaMessage.rev`).
   */
  subscribeSocialMeta(listener: () => void): () => void {
    this.socialListeners.add(listener);
    return () => this.socialListeners.delete(listener);
  }

  /** Latest Survey Punch List feed (same object until it changed); undefined before the first sample. */
  get survey(): SurveyFeed | undefined {
    return this.surveyLatest;
  }

  /** Brightside Program read-out (`app/progression-wiring.ts`). */
  get progression(): SimReadoutMessage["progression"] {
    return this.msg?.progression;
  }

  /** Called (at most once per accepted message) when the Brightside read-out content changed. */
  subscribeProgression(listener: () => void): () => void {
    this.progressionListeners.add(listener);
    return () => this.progressionListeners.delete(listener);
  }

  get prodSummary(): SimReadoutMessage["prodSummary"] {
    return this.msg?.prodSummary;
  }

  get prodAssay(): SimReadoutMessage["prodAssay"] {
    return this.msg?.prodAssay;
  }

  get prodMaterials(): SimReadoutMessage["prodMaterials"] {
    return this.msg?.prodMaterials;
  }

  /** Own seat read-out while riding a vehicle (null on foot, undefined before the first sample). */
  get ride(): SimReadoutMessage["ride"] {
    return this.msg?.ride;
  }

  /** Motor Pool rows of the own slot (empty before the first sample). */
  get motorPool(): SimReadoutMessage["motorPool"] {
    return this.msg?.motorPool;
  }

  /** Own Survey scan 0 .. 1, or -1 when none runs. */
  get surveyScan01(): number {
    return this.msg?.surveyScan01 ?? -1;
  }

  /** A new request: clears the cache until the worker answers it. Returns the `seq` to send. */
  nextRequest(itemIds: readonly string[]): number {
    this.seq++;
    this.ids = new Map(itemIds.map((id, i) => [id, i]));
    this.msg = null;
    return this.seq;
  }

  /** Worker message in. Returns false when it answers an older request. */
  accept(m: SimReadoutMessage): boolean {
    if (m.reqSeq !== this.seq) return false;
    // The worker reuses its objects; the structured clone is already a private copy, so it is kept as is.
    this.msg = m;
    if (m.survey !== undefined) this.surveyLatest = m.survey;
    if (this.socialListeners.size > 0) {
      const rev = m.social?.rev ?? -1;
      if (rev !== this.socialRev) {
        this.socialRev = rev;
        for (const l of [...this.socialListeners]) l();
      }
    }
    if (this.progressionListeners.size > 0) {
      const rev = m.progression?.rev ?? -1;
      if (rev !== this.progressionRev) {
        this.progressionRev = rev;
        for (const l of [...this.progressionListeners]) l();
      }
    }
    return true;
  }

  /** Forget the cache (worker reboot): the next request repopulates it. */
  reset(): void {
    this.msg = null;
    this.surveyLatest = undefined;
    this.socialRev = -1;
    this.progressionRev = -1;
  }

  /** Slot is ignored: the Solo worker has the own avatar only. */
  hopReadout(_slot: number, out: { bursts: number; max: number; recharge01: number }): boolean {
    const m = this.msg;
    if (m === null) return false;
    out.bursts = m.hopBursts;
    out.max = m.hopMax;
    out.recharge01 = m.hopRecharge01;
    return true;
  }

  lampReadout(_slot: number, out: { level: number; switchedOn: boolean; lit: boolean }): boolean {
    const m = this.msg;
    if (m === null) return false;
    out.level = m.lampLevel;
    out.switchedOn = m.lampSwitchedOn;
    out.lit = m.lampLit;
    return true;
  }

  /** Rail cargo per kind from the logistics summary (items in flight, kg delivered); false before the first sample. */
  railCargo(inFlight: number[], deliveredKg: number[]): boolean {
    const s = this.msg?.logSummary;
    if (s === undefined || s.length < LOG_SUM_LEN) return false;
    for (let k = 0; k < 3; k++) {
      inFlight[k] = s[LOG_SUM_KIND_ITEMS + k]!;
      deliveredKg[k] = s[LOG_SUM_KIND_KG + k]!;
    }
    return true;
  }

  /** Ballast / Visor / lamp mode of the own avatar; false before the first sample. */
  suitReadout(
    _slot: number,
    out: {
      ballastOwned: boolean;
      ballastOn: boolean;
      visorOwned: boolean;
      visorOn: boolean;
      lampMode: number;
      power?: SuitPowerMessage;
    },
  ): boolean {
    const s = this.msg?.suit;
    if (s == null) return false;
    const op = out.power;
    if (op !== undefined) {
      const sp = s.power;
      op.enabled = sp.enabled;
      op.power01 = sp.power01;
      op.pct = sp.pct;
      op.warnLevel = sp.warnLevel;
      op.brownout = sp.brownout;
      op.charging = sp.charging;
    }
    out.ballastOwned = s.ballastOwned;
    out.ballastOn = s.ballastOn;
    out.visorOwned = s.visorOwned;
    out.visorOn = s.visorOn;
    out.lampMode = s.lampMode;
    return true;
  }

  /** The plot in front of the avatar; only while the host was asked to inspect. */
  pickPlot(_slot: number, out: HostPlotCardOut): boolean {
    const m = this.msg;
    if (m === null || !m.plotOpen) return false;
    out.plotId = m.plotId as PlotId;
    out.state = m.plotState as PlotState;
    out.remainingPct = m.plotRemainingPct;
    out.terrainId = m.plotTerrainId;
    out.creditedSlot = m.plotCreditedSlot < 0 ? null : m.plotCreditedSlot;
    out.countsTowardShine = m.plotCountsTowardShine;
    out.shinePctPerPlot = m.plotShinePctPerPlot;
    return true;
  }

  /** Near Parcels (the shape of the UI's `NearParcelSource`): count, and direction of parcel k (true = collected). */
  get nearParcelCount(): number {
    return this.msg?.parcelCount ?? 0;
  }

  nearParcel(k: number, out: { x: number; y: number; z: number }): boolean {
    const m = this.msg;
    if (m === null || k < 0 || k >= m.parcelCount) return false;
    out.x = m.parcelDirs[3 * k] ?? 0;
    out.y = m.parcelDirs[3 * k + 1] ?? 0;
    out.z = m.parcelDirs[3 * k + 2] ?? 0;
    return ((m.parcelMask >>> k) & 1) === 1;
  }

  get outpostCount(): number {
    return this.msg?.outpostIds.length ?? 0;
  }

  /** Outpost k: id and pad direction. False out of range. */
  outpost(k: number, out: { id: string; x: number; y: number; z: number; visited?: boolean }): boolean {
    const m = this.msg;
    const id = m?.outpostIds[k];
    if (m === null || id === undefined) return false;
    out.id = id;
    out.x = m.outpostDirs[3 * k] ?? 0;
    out.y = m.outpostDirs[3 * k + 1] ?? 0;
    out.z = m.outpostDirs[3 * k + 2] ?? 0;
    out.visited = m.outpostVisited[k] === 1;
    return true;
  }

  /** Landing Apron plots of the home outpost (shape of `MoonRoomSim.apronPlotCount` / `apronPlot`). */
  get apronPlotCount(): number {
    return (this.msg?.apronDirs.length ?? 0) / 3;
  }

  apronPlot(k: number, out: { x: number; y: number; z: number }): boolean {
    const m = this.msg;
    if (m === null || !(k >= 0) || 3 * k + 2 >= m.apronDirs.length) return false;
    out.x = m.apronDirs[3 * k] ?? 0;
    out.y = m.apronDirs[3 * k + 1] ?? 0;
    out.z = m.apronDirs[3 * k + 2] ?? 0;
    return true;
  }

  /** Price of the next purchase; -1 when unknown (not requested yet) or not buyable. */
  quotePriceLm(_slot: number, itemId: string): number {
    const m = this.msg;
    const k = this.ids.get(itemId);
    if (m === null || k === undefined) return -1;
    return m.quotes[k] ?? -1;
  }
}
