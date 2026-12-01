// App wiring of the Brightside Program UI (custom progression, M2-CP-T06): the Solo host's progression read-out
// (`sim-host/progression-readout.ts`, 10 Hz, change-only) -> the UI store, vehicle price quotes from the Motor Pool rows
// (Refit costs), the intent port (RoomHost.sendIntent), refusal notices (the worker's synthetic `progression.refused`
// event) and the keys. Keys (Digit1-6 holster, Digit7 Spot Check, Digit0 tracked requisition): Digit8 = Program console
// (Flight Plan, Refit, Grades, Field, Free issues), Digit9 = Shift Docket card. They never fire while typing in a field, while
// a menu or modal is open, or during the ending. Remote hosts have no read-out: the store then runs on
// `progression.state_changed` alone (see ui/progression/progression-events.ts) and the panel says details are not on file.
//
// Intent kinds sent that the sim may not expose yet: all of them are in the shared `custom-progression` contract and the
// sim routes them through `applyCustomProgressionIntent` (flight_plan_buy, refit_buy, grade_buy, work_front_tag,
// formation_set, remote_assay_pour, free_issue_claim, docket_accept) and `applyLockerIntent` (cert_buy, cert_equip,
// benefit_buy). Online: the server has no route for them yet (host.sendIntent only reaches the local worker).

import {
  EntityIdSchema,
  RequestIdSchema,
  StructureIdSchema,
  type ControlIntent,
  type RoomHost,
  type RoomHostService,
  type RoomSimEvent,
  type UiStore,
  type Unsubscribe,
} from "@moon-cleanup/shared";
import type { ProgressionIntentPort, ProgressionPortHandle } from "../ui/progression/progression-intents";
import type { ProgressionReadout } from "../ui/progression/progression-model";
import type { ProgressionStore } from "../ui/progression/progression-store";
import { EMPTY_PROGRESSION_READOUT, ownWorkFront } from "../ui/progression/progression-model";
import { HUD_WRITE_HZ } from "./hud-rate";

export const PROGRAM_KEY = "Digit8";
export const DOCKET_KEY = "Digit9";

/** The slice of the UI module this glue drives (`UiModule` satisfies it). */
export interface ProgressionUiTarget {
  readonly progression: ProgressionStore;
  readonly progressionPort: ProgressionPortHandle;
  /** True while the ending timeline or card is up. */
  readonly socialMeta: { readonly endingActive: () => boolean };
}

export interface ProgressionWiringOptions {
  readonly win: Pick<Window, "addEventListener" | "removeEventListener">;
  readonly ui: ProgressionUiTarget;
  readonly store: Pick<UiStore, "getState">;
  readonly roomHost: RoomHostService;
  readonly newRequestId: () => string;
  /** The local player's slot (0 in Solo); default: the read-out's slot. */
  readonly ownSlot?: () => number;
}

interface ProgressionReadoutsView {
  readonly progression?: ProgressionReadout | null | undefined;
  readonly motorPool?:
    readonly { readonly kindId: string; readonly priceLm: number; readonly offered: boolean }[] | undefined;
  subscribeProgression(listener: () => void): () => void;
}

function viewOf(host: RoomHost | null): ProgressionReadoutsView | null {
  if (host === null || !("readouts" in host)) return null;
  const r = (host as unknown as { readouts: Partial<ProgressionReadoutsView> }).readouts;
  return typeof r.subscribeProgression === "function" ? (r as ProgressionReadoutsView) : null;
}

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

export function installProgressionWiring(o: ProgressionWiringOptions): Unsubscribe {
  const progression = o.ui.progression;
  let host: RoomHost | null = null;
  let view: ProgressionReadoutsView | null = null;
  let offView: Unsubscribe | null = null;
  let offEvent: Unsubscribe | null = null;

  const send = (intent: Record<string, unknown>): void => {
    const h = host;
    if (h === null || h.state !== "running") return;
    h.sendIntent({ ...intent, requestId: RequestIdSchema.parse(o.newRequestId()) } as unknown as ControlIntent);
  };
  const port: ProgressionIntentPort = {
    flightPlanBuy: (flightId) => send({ kind: "flight_plan_buy", flightId }),
    refitBuy: (vehicleId) => send({ kind: "refit_buy", vehicleId: EntityIdSchema.parse(vehicleId) }),
    gradeBuy: (structureId) => send({ kind: "grade_buy", structureId: StructureIdSchema.parse(structureId) }),
    workFrontTag: (beaconIndex) => send({ kind: "work_front_tag", beaconIndex }),
    formationSet: (formation) => send({ kind: "formation_set", formation }),
    remoteAssayPour: () => send({ kind: "remote_assay_pour" }),
    freeIssueClaim: (issueId) => send({ kind: "free_issue_claim", issueId }),
    docketAccept: (docketId) => send({ kind: "docket_accept", docketId }),
    certBuy: (certId) => send({ kind: "cert_buy", certId }),
    certEquip: (certId, equip) => send({ kind: "cert_equip", certId, equip }),
    benefitBuy: (benefitId) => send({ kind: "benefit_buy", benefitId }),
    monumentBuild: () => send({ kind: "monument_build" }),
    convoyRecord: (action) => send({ kind: "convoy_record", vehicleId: -1, action }),
    convoyRun: (run) => send({ kind: "convoy_run", vehicleId: -1, run }),
  };
  o.ui.progressionPort.bind(port);

  const pull = (): void => {
    const r = view?.progression;
    if (r == null) return;
    progression.setReadout(r);
    progression.setLocalSlot(o.ownSlot?.() ?? r.slot);
    const prices: Record<string, number> = {};
    for (const row of view?.motorPool ?? []) if (row.priceLm > 0) prices[row.kindId] = row.priceLm;
    progression.setPrices(prices);
  };
  const onEvent = (event: RoomSimEvent): void => {
    if ((event.name as string) !== "progression.refused") return;
    const p = event.payload as unknown as Readonly<Record<string, unknown>>;
    if (p["actorSlot"] !== progression.getState().localSlot) return;
    progression.notifyReject(String(p["code"]));
  };
  const bind = (next: RoomHost | null): void => {
    if (next === host) return;
    offView?.();
    offEvent?.();
    offView = null;
    offEvent = null;
    host = next;
    view = viewOf(next);
    if (next !== null) offEvent = next.onEvent(onEvent);
    if (view === null) {
      progression.setReadout(EMPTY_PROGRESSION_READOUT);
      return;
    }
    offView = view.subscribeProgression(pull);
    pull();
  };
  bind(o.roomHost.current);
  const offChange = o.roomHost.onChange((h) => bind(h));

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.code !== PROGRAM_KEY && event.code !== DOCKET_KEY) return;
    if (event.defaultPrevented || isEditable(event.target) || o.ui.socialMeta.endingActive()) return;
    const { menus, shift } = o.store.getState();
    if (menus.open !== null || menus.modal !== null || !shift.ready) return;
    if (event.code === PROGRAM_KEY) progression.togglePanel();
    else progression.toggleDocket();
    event.preventDefault();
  };
  o.win.addEventListener("keydown", onKeyDown);
  return () => {
    o.win.removeEventListener("keydown", onKeyDown);
    offChange();
    offView?.();
    offEvent?.();
    o.ui.progressionPort.bind(null);
  };
}

// ---- Work Front compass marker -----------------------------------------------------------------------------------------

interface Dir {
  x: number;
  y: number;
  z: number;
}

export interface WorkFrontMarkerOptions {
  readonly progression: Pick<ProgressionStore, "getState">;
  /** `UiModule.setMarkerBearing` (marker id "work_front" on the compass track). */
  readonly setMarkerBearing: (id: string, bearingDeg: number | null) => void;
  /** Unit direction of Flare Beacon `index` into `out`; false when not placed or no read-out exists (sim `beaconDirOf`). */
  readonly beaconDir: (index: number, out: Dir) => boolean;
  /** Avatar position (any scale) into `out`; false before the first pose. */
  readonly samplePos: (out: Dir) => boolean;
  /** `simHeadingBearingDeg`-style (unit position, unit direction -> degrees or null). */
  readonly bearing: (p: Readonly<Dir>, d: Readonly<Dir>) => number | null;
}

/**
 * Draws the local player's tagged Work Front as a flag on the compass track. Call `pump(nowMs)` from the UI pump; it runs at
 * most HUD_WRITE_HZ, reuses its scratch vectors and clears the marker once when the tag is gone. Idle until the host exposes
 * Flare Beacon directions (`beaconDir` returns false); the compass chip still shows the tag meanwhile.
 */
export class WorkFrontMarkerFeed {
  private readonly minIntervalMs = 1000 / HUD_WRITE_HZ;
  private lastMs = Number.NEGATIVE_INFINITY;
  private shown = false;
  private coreShown = false;
  private readonly coreDir: Dir = { x: 0, y: 1, z: 0 };
  private readonly pos: Dir = { x: 0, y: 1, z: 0 };
  private readonly dir: Dir = { x: 0, y: 1, z: 0 };

  constructor(private readonly o: WorkFrontMarkerOptions) {}

  pump(nowMs: number): void {
    if (nowMs - this.lastMs < this.minIntervalMs) return;
    this.lastMs = nowMs;
    const { readout, localSlot } = this.o.progression.getState();
    this.pumpCoreSample(readout);
    const tag = ownWorkFront(readout.state, localSlot);
    if (tag === null || !this.o.beaconDir(tag, this.dir) || !this.o.samplePos(this.pos)) {
      this.clear();
      return;
    }
    const deg = this.o.bearing(this.pos, this.dir);
    if (deg === null) {
      this.clear();
      return;
    }
    this.shown = true;
    this.o.setMarkerBearing("work_front", deg);
  }

  /**
   * Nearest unrecovered Core Sample as a gem on the compass track (marker id "core_sample"). Idle until the read-out carries
   * `coreSampleDirs`; clears once when all are found, none are placed or there is no avatar pose.
   */
  private pumpCoreSample(readout: ProgressionReadout): void {
    const dirs = readout.coreSampleDirs;
    if (dirs === undefined || dirs.length === 0 || !this.o.samplePos(this.pos)) {
      this.clearCore();
      return;
    }
    const p = this.pos;
    const len = Math.hypot(p.x, p.y, p.z) || 1;
    const px = p.x / len;
    const py = p.y / len;
    const pz = p.z / len;
    const found = readout.state.coreSamplesFound;
    let best = -1;
    let bestDot = -2;
    for (let k = 0; k < dirs.length; k++) {
      const d = dirs[k];
      if (d == null || found.includes(k)) continue;
      const dot = px * d[0] + py * d[1] + pz * d[2];
      if (dot > bestDot) {
        bestDot = dot;
        best = k;
      }
    }
    if (best < 0) {
      this.clearCore();
      return;
    }
    const d = dirs[best]!;
    this.coreDir.x = d[0];
    this.coreDir.y = d[1];
    this.coreDir.z = d[2];
    const deg = this.o.bearing(p, this.coreDir);
    if (deg === null) {
      this.clearCore();
      return;
    }
    this.coreShown = true;
    this.o.setMarkerBearing("core_sample", deg);
  }

  private clearCore(): void {
    if (!this.coreShown) return;
    this.coreShown = false;
    this.o.setMarkerBearing("core_sample", null);
  }

  private clear(): void {
    if (!this.shown) return;
    this.shown = false;
    this.o.setMarkerBearing("work_front", null);
  }
}
