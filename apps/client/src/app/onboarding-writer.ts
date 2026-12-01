// Onboarding store writer (composition root glue, W7-T03): drives the Induction Checklist (`checklist`), DOT subtitle
// lines (`dot.say`) and the achievements slice from REAL room events, never from timers or UI state.
//
// - Induction steps and their triggers come from game-data `onboarding.json` (`setCatalog`); nothing is hard-coded but
//   the mapping from a trigger name to the sim event that satisfies it (`TRIGGERS`). Steps are suggestions: nothing here
//   locks anything, and every step completes at most once (progress persists in `storage`, so a returning player does
//   not replay the checklist).
// - Events are rare and discrete: they dispatch straight away (the store applies them at its <= 15 Hz flush). Nothing
//   runs per frame, so there is no solo frame cost.
// - The sim emits `onboarding.step_completed` (own slot) for the Landing Apron-only steps (first stroke, polish); the
//   writer completes them from it and no longer reads them from raw dust/plot events (idempotent).
// - Text ids are the UI catalog's (`dot.*`); the checklist item `id` is `onboarding.<id>` and doubles as the label id.

import { achievementName } from "../ui/onboarding/onboarding-model";
import { DOT_LINE_DEFS, displayName, type DotLineDef } from "@moon-cleanup/game-data";
import {
  CloseCode,
  type EventBus,
  type RoomHost,
  type RoomHostService,
  type RoomSimEvent,
  type UiAchievementItem,
  type UiChecklistItem,
  type UiStore,
  type Unsubscribe,
} from "@moon-cleanup/shared";

export interface InductionStepDef {
  /** `onboarding.<id>` of game-data. */
  readonly id: string;
  /** game-data trigger name (`firstStroke`, `cellFull`, ...). */
  readonly trigger: string;
}

export interface OnboardingCatalog {
  readonly induction: readonly InductionStepDef[];
  /** `achievement.<id>` of game-data; seeds the slice so the toasts treat later unlocks as fresh. */
  readonly achievementIds: readonly string[];
}

/** Where finished Induction step ids persist (localStorage in the app). Reads must not throw. */
export interface OnboardingStorage {
  read(): readonly string[];
  write(doneIds: readonly string[]): void;
}

export interface OnboardingWriterOptions {
  readonly store: Pick<UiStore, "dispatch" | "getState"> & Partial<Pick<UiStore, "subscribe">>;
  /**
   * Presentation event bus (write-only here): each DOT line also asks audio for its voice. `chime` lines play the
   * two-note `dot.bloop` cue; `radio` lines emit `dot.message` (bloop plus chirp through the radio chain).
   */
  readonly bus?: Pick<EventBus, "emit">;
  readonly wallMs?: () => number;
  readonly storage?: OnboardingStorage;
  /**
   * `false` (capture lanes: `?onboarding=0` / `?capture=1`) keeps step tracking but shows nothing: the checklist is
   * hidden and no DOT line or Handbook badge is raised, so no first-run guidance can cover the avatar. Default true.
   */
  readonly guidance?: boolean;
}

/** game-data trigger -> the first Induction steps' meaning. The comments say which event satisfies it. */
export const TRIGGERS = {
  /** Own `dust.collected` with grams > 0 (the sim reports a stroke as dust moved into the Cell). */
  firstStroke: "firstStroke",
  /** Own `cell.full`. */
  cellFull: "cellFull",
  /** Own `cargo.sold` at the Assay Counter. */
  assayPour: "assayPour",
  /** The player opened the Plot Card (UiFrameBridge `onInspect(true)`), see `plotCardOpened()`. */
  plotCardOpened: "plotCardOpened",
  /** Own `plot.polished`. */
  plotPolished: "plotPolished",
  /** Own `purchase.completed` of `tool.crescent_squeegee`. */
  boughtCrescentSqueegee: "boughtCrescentSqueegee",
  /** Own `purchase.completed` of a `node.dust_cell_*` Promotions Board node. */
  boughtDustCell: "boughtDustCell",
  /** Own `collectible.found` of a `near_parcel` Stray Cargo. */
  nearParcelFound: "nearParcelFound",
} as const;

const CRESCENT_SQUEEGEE = "tool.crescent_squeegee";
const DUST_CELL_NODE_PREFIX = "node.dust_cell_";
const DOT_DURATION_MS = 5000;
/** Subtitle hold by line priority (actions linger, ambient remarks pass quickly). */
const DOT_HOLD_MS = { action: 6500, progress: 5000, ambient: 4000 } as const;
/** Ambient, repeatable lines (sales, tricks, ...) are dropped when the same line spoke within this window. */
const AMBIENT_GAP_MS = 4000;
/** `dot.tip_stamp_streak`: this many own Stamps within the window. */
const STREAK_COUNT = 3;
const STREAK_WINDOW_MS = 60_000;
const SQUEEGEE_ID = "tool.crescent_squeegee";
const DOT_INDUCTION_MS = 7000;
/** `dot.tip_fleet_worked`: this many machines (deployed robots plus driven vehicles) working at once. */
const FLEET_COUNT = 3;
/** Purchases that build a Roost (its Sandpipers deploy from it): the local builder hears `dot.tip_roost_built`. */
const ROOST_PIECE = "piece.roost";
const ROBOT_PREFIX = "robot.";
const TRUNDLE = "vehicle.trundle";
/** Step ids are `onboarding.<name>`; its praise line (game-data `dot-lines.json`) is `dot.praise_<name>`. */
const STEP_PREFIX = "onboarding.";
const PRAISE_PREFIX = "dot.praise_";
const NIGHT_END_FALLBACK: DotLineDef = {
  text: "",
  channel: "chime",
  priority: "ambient",
  event: "daynight.changed:day",
  once: false,
};
/** Persisted marker (in the Induction progress list) that a step's praise has been spoken: once per profile. */
const PRAISED_MARK = "praised:";
/** Praise waits for the DOT subtitle to be idle and quiet this long, so it never stacks on another line. */
const PRAISE_QUIET_MS = 1200;
/** A praise still waiting after this long is stale (the moment has passed) and is dropped. */
const PRAISE_EXPIRE_MS = 30_000;

export const ONBOARDING_STORAGE_KEY = "mc.onboarding.induction.v1";

export class OnboardingWriter {
  private host: RoomHost | null = null;
  private offHost: Unsubscribe | null = null;
  private catalog: OnboardingCatalog | null = null;
  private readonly done = new Set<string>();
  private readonly said = new Set<string>();
  private achievements: UiAchievementItem[] = [];
  private readonly pendingGrants: { id: string; quiet: boolean }[] = [];
  private started = false;
  private readonly lastSaidMs = new Map<string, number>();
  private stamps: number[] = [];
  private firstSale = true;
  private firstVehicle = true;
  private firstPlotOpened = true;
  private sawNight = false;
  private roster: ReadonlyMap<string, string> | null = null;
  private rosterRef: unknown = null;
  private walletRef = -1;
  private connRef: string | null = null;
  private wasConnected = false;
  private closeCodeRef: number | null = null;
  /** Roost / robot purchases by the local player not yet matched by a `robot.deployed` without an actor slot. */
  private pendingRoosts = 0;
  /** Fleet at work: deployed robot ids (no despawn event exists) and currently driven vehicle ids. */
  private readonly fleetRobots = new Set<number>();
  private readonly fleetVehicles = new Set<number>();
  /** Praise lines waiting for the subtitle to go quiet (text id, queued at wall ms). Bounded by the step count. */
  private pendingPraise: { textId: string; atMs: number }[] = [];
  private lastAnySaidMs = Number.NEGATIVE_INFINITY;
  private readonly offStore: Unsubscribe | null;

  private readonly onEventFn = (event: RoomSimEvent): void => this.onEvent(event);

  constructor(private readonly options: OnboardingWriterOptions) {
    for (const id of options.storage?.read() ?? []) this.done.add(id);
    this.offStore = options.store.subscribe?.(() => this.onStore()) ?? null;
  }

  follow(service: RoomHostService): Unsubscribe {
    this.bind(service.current);
    return service.onChange((host) => this.bind(host));
  }

  bind(host: RoomHost | null): void {
    if (host === this.host) return;
    this.offHost?.();
    this.offHost = null;
    this.host = host;
    // A new room has its own fleet (ids are per room).
    this.fleetRobots.clear();
    this.fleetVehicles.clear();
    this.pendingRoosts = 0;
    if (host !== null) this.offHost = host.onEvent(this.onEventFn);
    this.maybeStart();
  }

  /** game-data is loaded lazily; the checklist appears once it is here. */
  setCatalog(catalog: OnboardingCatalog): void {
    this.catalog = catalog;
    const items: UiChecklistItem[] = catalog.induction.map((step) => ({
      id: step.id,
      labelId: step.id,
      progress: this.done.has(step.id) ? 1 : 0,
      target: 1,
      done: this.done.has(step.id),
    }));
    const firstOpen = items.findIndex((item) => !item.done);
    this.options.store.dispatch({
      type: "checklist.set",
      patch: {
        mode: "induction",
        items,
        stepIndex: firstOpen === -1 ? items.length : firstOpen,
        ...(this.options.guidance === false ? { hidden: true } : {}),
      },
    });
    this.achievements = catalog.achievementIds.map((id) => ({ id, unlockedAtMs: null, progress01: null }));
    this.options.store.dispatch({ type: "achievements.set", patch: { items: this.achievements } });
    for (const g of this.pendingGrants.splice(0)) this.grantAchievement(g.id, g.quiet);
    this.maybeStart();
  }

  /** The player opened the Plot Card (Induction step 4). */
  plotCardOpened(): void {
    this.fire(TRIGGERS.plotCardOpened);
  }

  /** Unfinished Induction steps, for tests and the marker feed. */
  get inductionComplete(): boolean {
    return this.catalog !== null && this.catalog.induction.every((s) => this.done.has(s.id));
  }

  /** Id of the step the player should do now (first not done), or `null` when none / no catalog yet. */
  get currentStepId(): string | null {
    return this.catalog?.induction.find((s) => !this.done.has(s.id))?.id ?? null;
  }

  dispose(): void {
    this.offStore?.();
    this.bind(null);
  }

  private mySlot(): number {
    return this.host?.kind === "local" ? 0 : this.options.store.getState().shift.mySlot;
  }

  /** Welcome line once the catalog and a host exist, and only while the checklist has steps left. */
  private maybeStart(): void {
    if (this.started || this.host === null || this.catalog === null) return;
    this.started = true;
    if (this.inductionComplete) return;
    this.say("dot.induction_start", {}, DOT_INDUCTION_MS, true);
    this.say("dot.tip_handbook", {}, DOT_DURATION_MS, true);
  }

  private say(textId: string, params: Record<string, string | number>, durationMs: number, keep: boolean): void {
    if (this.options.guidance === false) return;
    this.lastAnySaidMs = (this.options.wallMs ?? Date.now)();
    this.options.store.dispatch({ type: "dot.say", line: { textId, params, durationMs }, keep });
    this.voice(textId, params, keep);
  }

  /** Audio voice of a line: chime lines get the bloop only, radio lines the full radio-chain bloop and chirp. */
  private voice(textId: string, params: Record<string, string | number>, keep: boolean): void {
    const bus = this.options.bus;
    const def: DotLineDef | undefined = DOT_LINE_DEFS[textId];
    if (bus === undefined || def === undefined) return;
    if (def.channel === "radio") bus.emit("dot.message", { textId, params, priority: def.priority, keep });
    else bus.emit("audio.cue", { id: "dot.bloop", params: {} });
  }

  /**
   * Says a catalog line by id with its own priority/once metadata (game-data `DOT_LINE_DEFS`). `once` lines speak at
   * most once per session and raise the Handbook's unread badge; repeatable ambient lines are rate-limited.
   */
  private line(textId: string, params: Record<string, string | number> = {}): void {
    const def: DotLineDef | undefined = DOT_LINE_DEFS[textId];
    if (def === undefined || this.options.guidance === false) return;
    const now = (this.options.wallMs ?? Date.now)();
    if (def.once) {
      if (this.said.has(textId)) return;
      this.said.add(textId);
    } else if (def.priority === "ambient") {
      const last = this.lastSaidMs.get(textId);
      if (last !== undefined && now - last < AMBIENT_GAP_MS) return;
      this.lastSaidMs.set(textId, now);
    }
    this.say(textId, params, DOT_HOLD_MS[def.priority], false);
    if (def.once) {
      // A new tip is a new Handbook entry: raise the unread badge until the Handbook is opened (Handbook clears it).
      const { store } = this.options;
      store.dispatch({ type: "dot.set", patch: { handbookUnread: store.getState().dot.handbookUnread + 1 } });
    }
  }

  /**
   * DOT chatter setting (Settings > Interface notice verbosity) for the newer repeatable lines: `all` speaks
   * everything; `important` drops ambient remarks; `minimal` also drops step praise. Action lines are never dropped.
   */
  private chatterAllows(def: DotLineDef, praise: boolean): boolean {
    const verbosity = this.options.store.getState().settings.noticeVerbosity;
    if (verbosity === "all") return true;
    if (praise) return false;
    return def.priority !== "ambient";
  }

  /**
   * Queues the praise bark of a finished step (`onboarding.<name>` -> `dot.praise_<name>`), once per profile (the mark
   * persists with the Induction progress). It is spoken from `flushPraise` only when the subtitle is idle, so praise
   * never stacks on or interrupts another line.
   */
  private praise(stepId: string): void {
    if (this.options.guidance === false || !stepId.startsWith(STEP_PREFIX)) return;
    const textId = PRAISE_PREFIX + stepId.slice(STEP_PREFIX.length);
    const def: DotLineDef | undefined = DOT_LINE_DEFS[textId];
    if (def === undefined) return;
    const mark = PRAISED_MARK + textId;
    if (this.done.has(mark)) return;
    this.done.add(mark);
    this.options.storage?.write([...this.done]);
    if (!this.chatterAllows(def, true)) return;
    this.pendingPraise.push({ textId, atMs: (this.options.wallMs ?? Date.now)() });
  }

  /** Speaks at most one waiting praise, and only into silence (no current or queued line, quiet for a moment). */
  private flushPraise(): void {
    if (this.pendingPraise.length === 0) return;
    const now = (this.options.wallMs ?? Date.now)();
    this.pendingPraise = this.pendingPraise.filter((p) => now - p.atMs < PRAISE_EXPIRE_MS);
    const next = this.pendingPraise[0];
    if (next === undefined) return;
    const { dot } = this.options.store.getState();
    if (dot.line !== null || dot.queued.length > 0 || now - this.lastAnySaidMs < PRAISE_QUIET_MS) return;
    this.pendingPraise.shift();
    this.say(next.textId, {}, DOT_HOLD_MS.progress, false);
  }

  /** Lumens price of the next purchase of `itemId` (Desk, Promotions Board or Motor Pool), or `null` when unknown. */
  private priceOf(itemId: string): number | null {
    const ui = this.options.store.getState();
    const desk = ui.desk.items.find((i) => i.itemId === itemId);
    if (desk !== undefined) return desk.priceLm;
    const node = ui.board.nodes.find((n) => n.nodeId === itemId);
    if (node !== undefined) return node.nextCostLm;
    const vehicle = ui.motorPool.vehicles.find((v) => v.vehicleId === itemId);
    if (vehicle !== undefined) return vehicle.owned ? vehicle.repeatPriceLm : vehicle.priceLm;
    return null;
  }

  /** Missing ordinary prerequisites of `itemId` from the same tables. */
  private requiresOf(itemId: string): readonly string[] {
    const ui = this.options.store.getState();
    return (
      ui.desk.items.find((i) => i.itemId === itemId)?.requires ??
      ui.board.nodes.find((n) => n.nodeId === itemId)?.requires ??
      ui.motorPool.vehicles.find((v) => v.vehicleId === itemId)?.requires ??
      []
    );
  }

  /** Store-driven lines: roster joins/leaves, reconnection and "you can afford it". Cheap reference checks only. */
  private onStore(): void {
    const ui = this.options.store.getState();
    this.flushPraise();
    if (ui.roster.players !== this.rosterRef) {
      this.rosterRef = ui.roster.players;
      const next = new Map<string, string>();
      let hasSelf = false;
      for (const p of ui.roster.players) {
        if (p.isSelf) hasSelf = true;
        else next.set(p.playerId, p.name);
      }
      const before = this.roster;
      // The first roster with me in it is the baseline: players already clocked in do not announce themselves.
      if (before === null) {
        if (hasSelf) this.roster = next;
      } else {
        for (const [id, name] of next) if (!before.has(id)) this.line("dot.joined", { name });
        for (const [id, name] of before) if (!next.has(id)) this.line("dot.left", { name });
        this.roster = next;
      }
    }
    if (ui.session.conn !== this.connRef) {
      this.connRef = ui.session.conn;
      if (ui.session.conn === "connected") {
        if (this.wasConnected && ui.shift.shiftType !== "solo") this.line("dot.reconnected");
        this.wasConnected = true;
      }
    }
    if (ui.session.closeCode !== this.closeCodeRef) {
      this.closeCodeRef = ui.session.closeCode;
      // Join / guest refusal by the server's rate limits: Brightside's front desk is busy.
      if (ui.session.closeCode === CloseCode.RATE_LIMITED) this.line("dot.front_desk_busy");
    }
    if (ui.wallet.lm !== this.walletRef) {
      this.walletRef = ui.wallet.lm;
      const squeegee = ui.desk.items.find((i) => i.itemId === SQUEEGEE_ID);
      if (
        squeegee !== undefined &&
        squeegee.levelOwned === 0 &&
        squeegee.priceLm > 0 &&
        ui.wallet.lm >= squeegee.priceLm
      )
        this.line("dot.tip_can_afford");
    }
  }

  private fire(trigger: string): void {
    const step = this.catalog?.induction.find((s) => s.trigger === trigger && !this.done.has(s.id));
    if (step !== undefined) this.complete(step.id);
  }

  private complete(stepId: string): void {
    const catalog = this.catalog;
    if (catalog === null || this.done.has(stepId) || !catalog.induction.some((s) => s.id === stepId)) return;
    this.done.add(stepId);
    this.options.storage?.write([...this.done]);
    this.options.store.dispatch({ type: "checklist.complete", itemId: stepId });
    this.praise(stepId);
    if (this.inductionComplete) this.say("dot.induction_complete", {}, DOT_INDUCTION_MS, true);
  }

  /**
   * Unlocks an achievement derived on the client (codex tracker). Safe before the catalog loads (queued) and a no-op
   * when already unlocked; `quiet` skips the DOT line (restored from an earlier session).
   */
  grantAchievement(achievementId: string, quiet: boolean): void {
    if (this.catalog === null) {
      this.pendingGrants.push({ id: achievementId, quiet });
      return;
    }
    if (this.achievements.find((a) => a.id === achievementId)?.unlockedAtMs != null) return;
    this.unlock(achievementId);
    if (!quiet) this.announceAchievement(achievementId);
  }

  private announceAchievement(id: string): void {
    const name = achievementName(id);
    if (name !== null) this.line("dot.tip_achievement", { name });
  }

  private unlock(achievementId: string): void {
    const known = this.achievements.find((a) => a.id === achievementId);
    if (known?.unlockedAtMs != null) return;
    const atMs = (this.options.wallMs ?? Date.now)();
    const next: UiAchievementItem = { id: achievementId, unlockedAtMs: atMs, progress01: 1 };
    this.achievements =
      known === undefined
        ? [...this.achievements, next]
        : this.achievements.map((a) => (a.id === achievementId ? next : a));
    this.options.store.dispatch({ type: "achievements.set", patch: { items: this.achievements } });
  }

  /** `dot.tip_fleet_worked` once FLEET_COUNT machines (robots plus driven vehicles) work at once. */
  private checkFleet(): void {
    if (this.fleetRobots.size + this.fleetVehicles.size >= FLEET_COUNT) this.line("dot.tip_fleet_worked");
  }

  private onEvent(event: RoomSimEvent): void {
    const me = this.mySlot();
    switch (event.name) {
      case "dust.collected":
        // firstStroke and plotPolished are Landing Apron-only: the sim decides and sends `onboarding.step_completed`.
        return;
      case "cell.near_full":
        if (event.payload.actorSlot === me) this.line("dot.tip_cell_near_full");
        return;
      case "cell.full":
        if (event.payload.actorSlot !== me) return;
        this.fire(TRIGGERS.cellFull);
        this.line("dot.tip_cell_full");
        return;
      case "cargo.sold": {
        const p = event.payload;
        if (p.actorSlot !== me) return;
        if (p.source === "assay_counter") this.fire(TRIGGERS.assayPour);
        if (this.firstSale) {
          this.firstSale = false;
          this.line("dot.tip_first_sale");
        } else {
          this.line("dot.tip_sale", { kg: Math.round(p.kg * 10) / 10, lm: Math.round(p.lm) });
        }
        return;
      }
      case "plot.opened":
        if (event.payload.creditedSlot !== me || !this.firstPlotOpened) return;
        this.firstPlotOpened = false;
        this.line("dot.tip_plot_opened");
        return;
      case "plot.polished": {
        if (event.payload.creditedSlot !== me) return;
        const total = this.options.store.getState().shine.total;
        const remaining = total - event.payload.polishedCount;
        if (Number.isFinite(remaining) && remaining > 0) this.line("dot.tip_plot_stamped", { remaining });
        const now = (this.options.wallMs ?? Date.now)();
        this.stamps = this.stamps.filter((t) => now - t < STREAK_WINDOW_MS);
        this.stamps.push(now);
        if (this.stamps.length >= STREAK_COUNT) {
          this.line("dot.tip_stamp_streak", { count: this.stamps.length });
          this.stamps = [];
        }
        return;
      }
      case "purchase.completed": {
        const p = event.payload;
        if (p.actorSlot !== me) return;
        if (p.itemId === CRESCENT_SQUEEGEE) this.fire(TRIGGERS.boughtCrescentSqueegee);
        else if (p.itemId.startsWith(DUST_CELL_NODE_PREFIX)) this.fire(TRIGGERS.boughtDustCell);
        if (p.itemId === ROOST_PIECE || p.itemId.startsWith(ROBOT_PREFIX)) this.pendingRoosts++;
        if (p.itemId === TRUNDLE) this.line("dot.tip_trundle");
        else if (p.itemId.startsWith(DUST_CELL_NODE_PREFIX)) this.line("dot.tip_requisition_cell");
        else if (p.itemId.startsWith("tool.")) this.line("dot.tip_requisition_tool", { item: displayName(p.itemId) });
        else this.line("dot.tip_requisition");
        return;
      }
      case "purchase.rejected": {
        const p = event.payload;
        if (p.actorSlot !== me) return;
        if (p.reason === "insufficient_funds") {
          const price = this.priceOf(p.itemId);
          if (price !== null)
            this.line("dot.tip_short_funds", {
              short: Math.max(1, Math.ceil(price - this.options.store.getState().wallet.lm)),
            });
        } else if (p.reason === "prereq_missing") {
          const need = this.requiresOf(p.itemId)[0];
          if (need !== undefined) this.line("dot.tip_prereq", { item: displayName(need) });
        } else if (p.reason === "cap_reached") {
          this.line("dot.tip_cap_reached");
        } else if (p.reason === "rate_limited") {
          this.line("dot.front_desk_busy");
        }
        return;
      }
      case "plot.steep_entered":
        if (event.payload.actorSlot === me) this.line("dot.tip_steep_plot");
        return;
      case "vehicle.entered":
        this.fleetVehicles.add(event.payload.vehicleId);
        this.checkFleet();
        if (event.payload.actorSlot !== me || !this.firstVehicle) return;
        this.firstVehicle = false;
        this.line("dot.tip_vehicle_enter");
        return;
      case "vehicle.exited":
        this.fleetVehicles.delete(event.payload.vehicleId);
        return;
      case "vehicle.trick_landed":
        if (event.payload.actorSlot === me) this.line("dot.tip_trick", { trick: displayName(event.payload.trickId) });
        return;
      case "vehicle.faceplant":
        if (event.payload.actorSlot === me) this.line("dot.tip_faceplant");
        return;
      case "robot.deployed": {
        const p = event.payload;
        this.fleetRobots.add(p.robotId);
        this.checkFleet();
        // Local builder only: an explicit actor slot must be mine; without one, a local Roost purchase must be pending.
        if (p.actorSlot != null) {
          if (p.actorSlot === me) this.line("dot.tip_roost_built");
        } else if (this.pendingRoosts > 0) {
          this.pendingRoosts--;
          this.line("dot.tip_roost_built");
        }
        return;
      }
      case "robot.state_changed":
        if (event.payload.state === "patch_picked_clean") this.line("dot.tip_idle_roost");
        else if (event.payload.state === "roost_brimming") this.line("dot.tip_roost_brimming");
        else if (event.payload.state === "crop_full") this.line("dot.tip_crop_full");
        return;
      case "railshot.fired":
        this.line("dot.tip_railshot", { kg: Math.round(event.payload.kg) });
        return;
      case "fence.reached":
        if (event.payload.actorSlot === me) this.line("dot.tip_fence");
        return;
      case "collectible.found": {
        const p = event.payload;
        if (p.actorSlot !== me) return;
        if (p.kind === "stray_cargo") {
          if (p.id === "near_parcel") this.fire(TRIGGERS.nearParcelFound);
          this.line("dot.tip_near_parcel");
        } else {
          this.line("dot.tip_survey_point", { name: displayName(p.id) });
        }
        return;
      }
      case "onboarding.step_completed":
        if (event.payload.actorSlot !== undefined && event.payload.actorSlot !== me) return;
        // Catalog steps praise from `complete`; steps outside the catalog (Probation) praise straight from the event.
        if (this.catalog?.induction.some((s) => s.id === event.payload.stepId) === true)
          this.complete(event.payload.stepId);
        else this.praise(event.payload.stepId);
        if (event.payload.stepId === "onboarding.first_stroke") this.line("dot.tip_first_stroke");
        return;
      case "achievement.unlocked":
        if (event.payload.actorSlot !== me) return;
        this.unlock(event.payload.achievementId);
        this.announceAchievement(event.payload.achievementId);
        return;
      case "daynight.changed":
        if (event.payload.phase === "night") {
          this.sawNight = true;
          this.line("dot.tip_first_night");
        } else if (this.sawNight && (event.payload.phase === "dawn" || event.payload.phase === "day")) {
          // Both lines share this trigger: the once-only first-dawn tip wins the first time, `night_end` after that.
          // One line per night (dawn and day both arrive); the DOT chatter setting only gates the repeatable one.
          this.sawNight = false;
          if (!this.said.has("dot.tip_first_dawn")) this.line("dot.tip_first_dawn");
          else if (this.chatterAllows(DOT_LINE_DEFS["dot.night_end"] ?? NIGHT_END_FALLBACK, false))
            this.line("dot.night_end");
        }
        return;
      case "shine.milestone":
        this.line("dot.tip_shine_milestone", { pct: event.payload.pct });
        return;
      default:
        return;
    }
  }
}

/** localStorage-backed progress; storage errors never reach play (the checklist then restarts next session). */
export function createOnboardingStorage(
  storage: Pick<Storage, "getItem" | "setItem"> | null,
  report: (source: string, error: unknown) => void,
): OnboardingStorage {
  return {
    read: () => {
      try {
        const raw = storage?.getItem(ONBOARDING_STORAGE_KEY) ?? null;
        if (raw === null) return [];
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
      } catch (error) {
        report("onboarding progress load", error);
        return [];
      }
    },
    write: (ids) => {
      try {
        storage?.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(ids));
      } catch (error) {
        report("onboarding progress save", error);
      }
    },
  };
}
