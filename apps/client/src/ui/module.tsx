// `ui` ClientModule: mounts the React 19 root over the canvas, flushes the UI store (at most 15 Hz inside the store)
// once per frame and keeps the display metrics (DPR, hairline, HUD scale) current. It reads the game only through the
// typed UI store and the event bus, never from sim state, and never imports three.js.

import type { ClientModule, FrameInfo, ModuleContext, ServiceTypes, UiStore } from "@moon-cleanup/shared";
import { createRoot, type Root } from "react-dom/client";
import interUrl from "../../../../assets/ui/fonts/inter-latin-wght.woff2?url";
import spaceGroteskUrl from "../../../../assets/ui/fonts/space-grotesk-latin-wght.woff2?url";
import "./tokens/fonts.css";
import "./tokens/tokens.css";
import { installDisplayMetrics, userScaleFromSetting, type DisplayMetricsHandle } from "./tokens/display-metrics";
import type { QualityPresetId, StrayCargoSize, TravelCancelReason, TravelRejectReason } from "@moon-cleanup/shared";
import type { ControlsPort } from "./menus/controls-model";
import { commitCapture, createUiPrefsStore, type UiPrefsStore } from "./menus/ui-local";
import { createCompassWriter } from "./hud/CompassStrip";
import {
  createParcelsStore,
  type NearParcelSource,
  type ParcelBearingFn,
  type ParcelsStore,
} from "./hud/parcels-store";
import { activateFocused, moveFocus, type UiNavAction } from "./menus/focus-nav";
import { NO_INTENTS, type PlotCardActivation, type UiIntentPort } from "./menus/intents";
import { MENU_NAV_ATTR, TITLE_NAV_ATTR } from "./nav-attrs";
import type { TitleHandle } from "./title/title-store";
import { promptVisible } from "./save/save-sync-model";
import { SAVE_PROMPT_ATTR } from "./save/SaveConflictPrompt";
import { isOnlineActive, parseInviteLink, type OnlineEntryPort, type SoloHandoffPort } from "./online/online-model";
import { NO_SUIT_INTENTS, type SuitIntentPort } from "./suit/suit-intents";
import { BUILD_NAV_ATTR } from "./nav-attrs";
import { NO_BUILD_INTENTS, type BuildIntentPort } from "./building/building-intents";
import type { BuildReadout } from "./building/building-model";
import { createBuildStore, type BuildStore } from "./building/building-store";
import { NO_TRAVEL_INTENTS, type TravelIntentPort } from "./travel/travel-intents";
import { TRAVEL_NAV_ATTR } from "./nav-attrs";
import { createTravelStore, type TravelStore } from "./travel/travel-store";
import type { TravelReadout } from "./travel/travel-model";
import { MOTOR_POOL_NAV_ATTR } from "./nav-attrs";
import { NO_MOTOR_POOL_INTENTS, type MotorPoolIntentPort } from "./motorpool/motorpool-intents";
import type { MotorPoolReadout } from "./motorpool/motorpool-model";
import { NO_EQUIPMENT_INTENTS, type EquipmentIntentPort } from "./equipment/equipment-intents";
import { setDeskFocus, type DeskFocus } from "./menus/desk-focus";
import { createEquipmentStore, type EquipmentStore } from "./equipment/equipment-store";
import { createMotorPoolStore, type MotorPoolStore } from "./motorpool/motorpool-store";
import { NO_META_INTENTS, type MetaIntentPort } from "./meta/meta-intents";
import { NO_SOCIAL_INTENTS, type SocialIntentPort } from "./social/social-intents";
import { createSocialMetaHandle, type SocialMetaHandle } from "./social-meta-handle";
import { wireProgressionEvents } from "./progression/progression-events";
import { createProgressionPortHandle, type ProgressionPortHandle } from "./progression/progression-intents";
import { createProgressionStore, type ProgressionStore } from "./progression/progression-store";
import { PROGRESSION_NAV_ATTR } from "./nav-attrs";
import { BEACON_RUN_NAV_ATTR } from "./nav-attrs";
import { beaconRunStore } from "./beacon-run/beacon-run-store";
import { BREAK_ROOM_NAV_ATTR } from "./nav-attrs";
import { breakRoomStore } from "./break-room/break-room-store";
import { SURVEY_NAV_ATTR } from "./nav-attrs";
import { surveyStore } from "./survey/survey-store";
import type { SurveyReadout } from "./survey/survey-model";
import { createPhotoPortHandle, type PhotoPortHandle } from "./photo/photo-port";
import { PHOTO_NAV_ATTR } from "./nav-attrs";
import { UiProvider } from "./ui-context";
import { parseUiUrlOptions } from "./ui-options";
import { UiRoot } from "./UiRoot";
import { STRINGS } from "./strings";

/** The store the composition root creates: the contract plus the per-frame flush. */
export interface FlushableUiStore extends UiStore {
  flush(nowMs: number): boolean;
}

export interface UiModuleOptions {
  readonly store: FlushableUiStore;
  readonly win: Window;
  /** Where the UI layer mounts (default: `document.body`). */
  readonly parent?: HTMLElement;
  /** `location.search`. */
  readonly search: string;
  /**
   * Online entry (M1): when given, the UI shows a "Play online" launcher / connection chip and a lazy panel. The port is
   * the only way the UI reaches online code (the app backs it with the dynamic-import hook of app/online-launch.ts), so
   * solo builds that omit it, and solo play in general, load and run nothing online.
   */
  readonly online?: OnlineEntryPort;
  /** Purchase and settings intents raised by the menus (Requisitions Desk, Ops Console, Settings). Default: no-ops. */
  readonly intents?: UiIntentPort;
  /**
   * The purchase port of the composition root (`PurchasePort.purchase`): `(itemId, priceLm?) => requestId | null`. When
   * given (and `intents` is not), the Requisitions Desk and Ops Console call it; the sim answers through the store.
   */
  readonly purchase?: (itemId: string, priceLm?: number) => string | null;
  /**
   * The input module's binding table for the rebinding screen (Settings > Controls): `table()` returns the current
   * `BindingTable` (device code -> action id), `apply(next)` validates, compiles and persists it, `reset()` restores the
   * defaults, `subscribe` notifies after any change. Absent: the screen says remapping is not available.
   */
  readonly controls?: ControlsPort;
  /**
   * Open to friends / Return to solo (Settings > Shift sharing, Holder only). Back it with the app's
   * `__mcOnline.openToFriends` / `returnToSolo` hooks (see `SoloHandoffPort`). Absent: the section is not drawn.
   */
  readonly handoff?: SoloHandoffPort;
  /** Suit gear toggles (Lowlight Visor lamp mode, Ballast Soles) raised by the suit panel. Absent: the toggles do nothing. */
  readonly suit?: SuitIntentPort;
  /** World travel intents (Relay Pad teleport, Outpost Recall, cancel) raised by the Travel panel. Absent: no-ops. */
  readonly travel?: TravelIntentPort;
  /** Build palette intents (select piece / finish, rotate, snap, holster) raised by the Parts Catalog dock. Absent: no-ops. */
  readonly build?: BuildIntentPort;
  /** Motor Pool panel intents (buy a vehicle / upgrade, call out, send home). Absent: no-ops. */
  readonly motorPool?: MotorPoolIntentPort;
  /** Equipment Tuning purchase intents (M4-20). Absent: no-ops. */
  readonly equipment?: EquipmentIntentPort;
  /** Social intents (Revert, clean-up orders, service calls, quick chat, ping, roles). Absent: no-ops. */
  readonly social?: SocialIntentPort;
  /** Meta intents (ending skip / continue, Beacon Run, Locker buy / equip). Absent: no-ops. */
  readonly meta?: MetaIntentPort;
  /** Stored Plot Card activation, so Settings shows the live value at boot (default "toggle"). */
  readonly plotCardMode?: PlotCardActivation;
  /**
   * Title screen (store + app port). While its store says `open`, game input is suspended (`workPanelOpen`) and the pad
   * navigates the title. Absent: no title screen (harness lanes, look-dev scenes).
   */
  readonly title?: TitleHandle;
}

export const UI_HOST_ID = "mc-ui";

export class UiModule<S extends ServiceTypes = ServiceTypes> implements ClientModule<S> {
  readonly id = "ui" as const;
  private host: HTMLElement | null = null;
  private root: Root | null = null;
  private metrics: DisplayMetricsHandle | null = null;
  private preloads: HTMLLinkElement[] = [];
  private onVisibility: (() => void) | null = null;
  private readonly prefs: UiPrefsStore;
  private readonly parcels: ParcelsStore = createParcelsStore();
  private readonly travelStore: TravelStore = createTravelStore();
  private readonly buildStore: BuildStore = createBuildStore();
  private readonly motorPoolStore: MotorPoolStore = createMotorPoolStore();
  /** Equipment Tuning state (M4-20); the app wiring feeds its readout. */
  readonly equipmentStore: EquipmentStore = createEquipmentStore();
  /** W10 social + W11 meta stores and event wiring; the app feeds them (`uiModule.socialMeta.social.*` / `.meta.*`). */
  readonly socialMeta: SocialMetaHandle = createSocialMetaHandle();
  /** Brightside Program store and late-bound intent port; `app/progression-wiring.ts` feeds and binds them. */
  readonly progression: ProgressionStore = createProgressionStore();
  readonly progressionPort: ProgressionPortHandle = createProgressionPortHandle();
  /** Photo module port: the app binds an adapter (`uiModule.photoPort.bind(...)`); until then Photo mode UI is absent. */
  readonly photoPort: PhotoPortHandle = createPhotoPortHandle();
  private readonly teardown: Array<() => void> = [];

  constructor(private readonly options: UiModuleOptions) {
    this.prefs = createUiPrefsStore(
      options.plotCardMode !== undefined ? { plotCardMode: options.plotCardMode } : undefined,
    );
  }

  init(ctx: ModuleContext<S>): void {
    const { win, store, search } = this.options;
    const doc = win.document;
    const urlOptions = parseUiUrlOptions(search);

    for (const href of [interUrl, spaceGroteskUrl]) {
      const link = doc.createElement("link");
      link.rel = "preload";
      link.as = "font";
      link.type = "font/woff2";
      link.crossOrigin = "anonymous";
      link.href = href;
      doc.head.append(link);
      this.preloads.push(link);
    }

    const host = doc.createElement("div");
    host.id = UI_HOST_ID;
    host.setAttribute("role", "region");
    host.setAttribute("aria-label", STRINGS.a11y.uiRoot);
    host.style.cssText = "position:fixed;inset:0;z-index:5;pointer-events:none;overflow:hidden";
    host.dataset["glass"] = urlOptions.glass;
    host.dataset["motion"] = "full";
    (this.options.parent ?? doc.body).append(host);
    this.host = host;

    // UI size: the settings slice drives the display metrics (`--mc-hud-scale`), so every size, line height and font size
    // re-snaps to whole device pixels at the new scale; nothing is scaled with `transform`.
    const metrics = installDisplayMetrics(win, host, {
      userScale: userScaleFromSetting(store.getState().settings.hudScalePct, urlOptions.hudScale),
    });
    this.metrics = metrics;
    let appliedPct = store.getState().settings.hudScalePct;
    this.teardown.push(
      store.subscribe(() => {
        const pct = store.getState().settings.hudScalePct;
        if (pct === appliedPct) return;
        appliedPct = pct;
        metrics.setUserScale(userScaleFromSetting(pct, urlOptions.hudScale));
      }),
    );

    // Render quality: mirror the renderer's real preset (and the highest one the backend offers) into the UI-local store.
    const quality = ctx.services.has("quality") ? ctx.services.get("quality") : null;
    if (quality !== null) {
      const max = (quality as { readonly maxPreset?: QualityPresetId }).maxPreset;
      this.prefs.setQuality({ preset: quality.current.preset, ...(max !== undefined ? { maxPreset: max } : {}) });
    }
    this.teardown.push(
      ctx.events.on("quality.changed", (event) => this.prefs.setQuality({ preset: event.settings.preset })),
    );
    this.onVisibility = () => {
      host.dataset["hidden"] = String(doc.visibilityState === "hidden");
    };
    doc.addEventListener("visibilitychange", this.onVisibility);

    // Invite link (`/join/<code>` or `?join=<code>`): only meaningful when the app offers online play.
    const invite =
      this.options.online === undefined
        ? null
        : parseInviteLink(search, (win as { location?: Location }).location?.pathname ?? "");
    // An invite link opens the title straight on the online join form (code filled in, never auto-redeemed).
    const title = this.options.title;
    if (title !== undefined && invite !== null) {
      title.store.setInvite(invite);
      if (title.store.getState().open) title.store.setView("online");
    }
    this.teardown.push(this.socialMeta.wire(ctx.events));
    this.teardown.push(wireProgressionEvents(ctx.events, this.progression));
    this.root = createRoot(host);
    this.root.render(
      <UiProvider
        store={store}
        events={ctx.events}
        host={host}
        win={win}
        motion={urlOptions.motion}
        glass={urlOptions.glass}
      >
        <UiRoot
          options={urlOptions}
          online={this.options.online ?? null}
          invite={invite}
          intents={this.intents()}
          prefs={this.prefs}
          parcels={this.parcels}
          controls={this.options.controls ?? null}
          handoff={this.options.handoff ?? null}
          suitIntents={this.options.suit ?? NO_SUIT_INTENTS}
          travelIntents={this.options.travel ?? NO_TRAVEL_INTENTS}
          travelStore={this.travelStore}
          buildIntents={this.options.build ?? NO_BUILD_INTENTS}
          buildStore={this.buildStore}
          motorPoolIntents={this.options.motorPool ?? NO_MOTOR_POOL_INTENTS}
          motorPoolStore={this.motorPoolStore}
          equipmentStore={this.equipmentStore}
          equipmentIntents={this.options.equipment ?? NO_EQUIPMENT_INTENTS}
          socialMeta={this.socialMeta}
          socialIntents={this.options.social ?? NO_SOCIAL_INTENTS}
          metaIntents={this.options.meta ?? NO_META_INTENTS}
          progressionStore={this.progression}
          progressionIntents={this.progressionPort.port}
          photoPort={this.photoPort}
          title={this.options.title ?? null}
        />
      </UiProvider>,
    );
    this.compassWriter = createCompassWriter(host);
  }

  private intents(): UiIntentPort {
    const { intents, purchase, store } = this.options;
    if (intents !== undefined) return intents;
    if (purchase === undefined) return NO_INTENTS;
    return {
      ...NO_INTENTS,
      purchaseDeskItem: (itemId) => {
        const item = store.getState().desk.items.find((candidate) => candidate.itemId === itemId);
        purchase(itemId, item?.priceLm);
      },
      purchaseBoardNode: (nodeId) => {
        const node = store.getState().board.nodes.find((candidate) => candidate.nodeId === nodeId);
        purchase(nodeId, node?.nextCostLm ?? undefined);
      },
    };
  }

  private compassWriter: ((headingDeg: number) => void) | null = null;

  /** Motor Pool rows feed (the rows array reference changes only when content did; a no-op while it is the same). */
  setMotorPoolReadout(readout: MotorPoolReadout): void {
    this.motorPoolStore.setMotorPoolReadout(readout);
  }

  /** Opens / closes the Motor Pool panel (bind to the Motor Pool key). */
  setMotorPoolOpen(open: boolean, atYard = true): void {
    this.motorPoolStore.setMotorPoolOpen(open, atYard);
  }

  /** Shelf the Requisitions Desk opens on (null = everything). */
  setDeskFocus(focus: DeskFocus | null): void {
    setDeskFocus(focus);
  }

  toggleMotorPool(): void {
    this.motorPoolStore.toggleMotorPool();
  }

  /** Build palette feed (call at most ~15 Hz or on change; a no-op while nothing visible changed). `active: false` hides it. */
  setBuildReadout(readout: BuildReadout): void {
    this.buildStore.setBuildReadout(readout);
  }

  /** Gives the palette the keyboard arrows / gamepad D-pad (bind to the Browse key); false hands them back to the game. */
  setBuildBrowsing(browsing: boolean): void {
    this.buildStore.setBuildBrowsing(browsing);
  }

  toggleBuildBrowsing(): void {
    this.buildStore.toggleBuildBrowsing();
  }

  /** World-travel feed (call at most ~15 Hz or on change; a no-op while nothing visible changed). */
  setTravelReadout(readout: TravelReadout): void {
    this.travelStore.setTravelReadout(readout);
  }

  /** Survey Punch List feed (plots with state + Flare Beacon route data; call at most ~15 Hz or on change). */
  setSurveyReadout(readout: SurveyReadout): void {
    surveyStore.setSurveyReadout(readout);
  }

  /** Opens / closes the Survey panel (the panel also binds M itself). */
  setSurveyOpen(open: boolean): void {
    surveyStore.setOpen(open);
  }

  /** Opens / closes the Travel panel (bind to the Travel key). */
  setTravelOpen(open: boolean): void {
    this.travelStore.setTravelOpen(open);
  }

  toggleTravel(): void {
    this.travelStore.toggleTravel();
  }

  /** A travel intent came back refused (`TravelIntentResult.code`): shows the refusal toast. */
  notifyTravelReject(code: TravelRejectReason): void {
    this.travelStore.notifyTravelReject(code);
  }

  /** `travel.cancelled` for the local player. */
  notifyTravelCancelled(reason: TravelCancelReason): void {
    this.travelStore.notifyTravelCancelled(reason);
  }

  /** `travel.arrived` for the local player; `name` = site display name, `null` for a recall. */
  notifyTravelArrived(name: string | null): void {
    this.travelStore.notifyTravelArrived(name);
  }

  /** `stray_cargo.found` for the local player: shows the Stray Cargo toast. */
  notifyStrayCargo(size: StrayCargoSize, rewardLm: number, foundCount: number, total: number): void {
    this.travelStore.notifyStrayCargo(size, rewardLm, foundCount, total);
  }

  /**
   * Near Parcels feed (call at ~10 Hz or on change; allocation-free while nothing changed). `source` is the sim
   * (`MoonRoomSim.nearParcelCount` / `nearParcel(k, out)`) or any object of that shape; `bearing` maps a parcel's unit
   * direction to a compass bearing (see `sphereBearingDeg`), omit it for a count-only chip.
   */
  setNearParcels(source: NearParcelSource, bearing?: ParcelBearingFn, rewardLm?: number): void {
    this.parcels.setNearParcels(source, bearing, rewardLm);
  }

  /** Leaving / changing parcels: clears the Near Parcels chip and markers (outpost markers stay). No-op when already empty. */
  clearNearParcels(): void {
    this.parcels.clearNearParcels();
  }

  /** Bearing of an outpost on the compass track (whole degrees, 0 = north); `null` removes the marker. */
  setOutpostBearing(id: string, bearingDeg: number | null): void {
    this.parcels.setOutpostBearing(id, bearingDeg);
  }

  /**
   * Bearing of an objective marker on the compass track (whole degrees, 0 = north), by `compass.objectives` id such as
   * `landing_apron`, `assay_counter`, `requisitions_desk` or `near_parcel`; `null` removes the marker. Change-only.
   */
  setMarkerBearing(id: string, bearingDeg: number | null): void {
    this.parcels.setMarkerBearing(id, bearingDeg);
  }

  /** Per-frame heading for the compass strip (degrees, 0 = north, clockwise). A direct whole-pixel DOM write, no React render. */
  setCompassHeading(headingDeg: number): void {
    this.compassWriter?.(headingDeg);
  }

  /**
   * Which kind of input the rebinding screen is waiting for: `"pad"` while the player is choosing a gamepad button (the
   * input module then routes every pad button press to `offerInput` instead of `navigate`), `"key"` while a key is awaited
   * (the screen reads it itself), `null` otherwise.
   */
  capturing(): "key" | "pad" | null {
    return this.prefs.getState().capture?.kind ?? null;
  }

  /** Gives a gamepad button (`Pad<n>`, standard mapping) to a waiting capture. Returns true when it was consumed. */
  offerInput(code: string): boolean {
    return commitCapture(this.prefs, this.options.controls ?? null, code);
  }

  /**
   * Menu navigation for the input layer (gamepad D-pad / A / B): moves focus inside the open menu, clicks the focused
   * control on `confirm`, goes back on `back`. Returns true when a menu was open and took the action.
   */
  navigate(action: UiNavAction): boolean {
    const host = this.host;
    if (host === null) return false;
    // The "Which copy?" prompt sits above any menu: it takes the pad first. Back = "Decide later" (never a choice).
    const state = this.options.store.getState();
    if (promptVisible(state.saveSync, this.prefs.getState().savePromptDismissed)) {
      if (action === "back") {
        this.prefs.setSavePromptDismissed(true);
        return true;
      }
      const prompt = host.querySelector<HTMLElement>(`[${SAVE_PROMPT_ATTR}]`);
      if (prompt === null) return false;
      if (action === "confirm") return activateFocused(prompt);
      return moveFocus(prompt, action);
    }
    // Title screen: takes the pad while no menu surface (Settings, Handbook, Field Log) is open above it.
    const title = this.options.title?.store;
    if (title !== undefined && title.getState().open && state.menus.open === null) {
      if (action === "back") {
        if (title.getState().view === "online" && isOnlineActive(state.session.conn)) title.hide();
        else title.back();
        return true;
      }
      const root = host.querySelector<HTMLElement>(`[${TITLE_NAV_ATTR}]`);
      if (root === null) return false;
      if (action === "confirm") return activateFocused(root);
      return moveFocus(root, action);
    }
    // Build palette: only while browsing does it take the pad (otherwise the pad aims the blueprint).
    const build = this.buildStore.getState();
    if (build.browsing && state.menus.open === null) {
      if (action === "back") {
        this.buildStore.setBuildBrowsing(false);
        return true;
      }
      const palette = host.querySelector<HTMLElement>(`[${BUILD_NAV_ATTR}]`);
      if (palette === null) return false;
      if (action === "confirm") return activateFocused(palette);
      return moveFocus(palette, action);
    }
    // Photo mode: back leaves it; the pad moves through the photo panel like a menu.
    if (this.photoPort.getState().active) {
      if (action === "back") {
        this.photoPort.setActive(false);
        return true;
      }
      const panel = host.querySelector<HTMLElement>(`[${PHOTO_NAV_ATTR}]`);
      if (panel === null) return false;
      if (action === "confirm") return activateFocused(panel);
      return moveFocus(panel, action);
    }
    // Ending timeline / card and the open social, Showcase and Locker panels.
    if (this.socialMeta.navigate(host, action, this.options.meta ?? NO_META_INTENTS, state.menus.open !== null))
      return true;
    // Beacon Run course picker: takes the pad like a menu (back closes it).
    if (beaconRunStore.overlayOpen() && state.menus.open === null) {
      if (action === "back") {
        beaconRunStore.setPanelOpen(false);
        return true;
      }
      const panel = host.querySelector<HTMLElement>(`[${BEACON_RUN_NAV_ATTR}]`);
      if (panel === null) return false;
      if (action === "confirm") return activateFocused(panel);
      return moveFocus(panel, action);
    }
    // Break Room panels (Puck Toss, Notice Board): take the pad like a menu (back closes them).
    if (breakRoomStore.overlayOpen() && state.menus.open === null) {
      if (action === "back") {
        breakRoomStore.setPuckOpen(false);
        breakRoomStore.setNoticeOpen(false);
        return true;
      }
      const panel = host.querySelector<HTMLElement>(`[${BREAK_ROOM_NAV_ATTR}]`);
      if (panel === null) return false;
      if (action === "confirm") return activateFocused(panel);
      return moveFocus(panel, action);
    }
    // Survey Punch List: takes the pad like a menu (back closes it).
    if (surveyStore.overlayOpen() && state.menus.open === null) {
      if (action === "back") {
        surveyStore.setOpen(false);
        return true;
      }
      const panel = host.querySelector<HTMLElement>(`[${SURVEY_NAV_ATTR}]`);
      if (panel === null) return false;
      if (action === "confirm") return activateFocused(panel);
      return moveFocus(panel, action);
    }
    // Brightside Program: the Review card, the Docket card and the console take the pad like a menu.
    if (this.progression.overlayOpen() && state.menus.open === null) {
      const progression = this.progression;
      if (action === "back") {
        if (progression.getState().reviewCard !== null) progression.dismissReviewCard();
        else if (progression.getState().docketOpen) progression.setDocketOpen(false);
        else progression.setPanelOpen(false);
        return true;
      }
      const panel = host.querySelector<HTMLElement>(`[${PROGRESSION_NAV_ATTR}]`);
      if (panel === null) return false;
      if (action === "confirm") return activateFocused(panel);
      return moveFocus(panel, action);
    }
    // Travel: a trip in progress takes back (cancel); the open Travel panel takes the pad like a menu.
    const travel = this.travelStore.getState();
    if (travel.readout.active !== null && state.menus.open === null) {
      if (action !== "back") return false;
      (this.options.travel ?? NO_TRAVEL_INTENTS).cancelTravel();
      return true;
    }
    if (travel.open && state.menus.open === null) {
      if (action === "back") {
        this.travelStore.setTravelOpen(false);
        return true;
      }
      const panel = host.querySelector<HTMLElement>(`[${TRAVEL_NAV_ATTR}]`);
      if (panel === null) return false;
      if (action === "confirm") return activateFocused(panel);
      return moveFocus(panel, action);
    }
    // Motor Pool: the open panel takes the pad like the Travel panel.
    if (this.motorPoolStore.getState().open && state.menus.open === null) {
      if (action === "back") {
        this.motorPoolStore.setMotorPoolOpen(false);
        return true;
      }
      const panel = host.querySelector<HTMLElement>(`[${MOTOR_POOL_NAV_ATTR}]`);
      if (panel === null) return false;
      if (action === "confirm") return activateFocused(panel);
      return moveFocus(panel, action);
    }
    if (state.menus.open === null) return false;
    if (action === "back") {
      this.options.store.dispatch({ type: "menus.back" });
      return true;
    }
    const root = host.querySelector<HTMLElement>(`[${MENU_NAV_ATTR}]`);
    if (root === null) return false;
    if (action === "confirm") return activateFocused(root);
    return moveFocus(root, action);
  }

  /** These HUD dialogs use the cursor and consume gamepad navigation while they are open. */
  workPanelOpen(): boolean {
    return (
      this.options.title?.store.getState().open === true ||
      surveyStore.overlayOpen() ||
      this.motorPoolStore.getState().open ||
      this.travelStore.getState().open ||
      beaconRunStore.overlayOpen() ||
      breakRoomStore.overlayOpen() ||
      this.progression.overlayOpen()
    );
  }

  update(frame: FrameInfo): void {
    this.options.store.flush(frame.time * 1000);
  }

  resize(): void {
    // Display metrics follow `resize` and the resolution media query on their own; nothing else depends on canvas size.
  }

  dispose(): void {
    if (this.onVisibility !== null)
      this.options.win.document.removeEventListener("visibilitychange", this.onVisibility);
    this.onVisibility = null;
    for (const off of this.teardown.splice(0)) off();
    this.parcels.clear();
    this.travelStore.clear();
    surveyStore.clear();
    this.buildStore.clear();
    this.motorPoolStore.clear();
    this.equipmentStore.clear();
    this.socialMeta.dispose();
    this.progression.clear();
    this.metrics?.dispose();
    this.metrics = null;
    this.root?.unmount();
    this.root = null;
    this.host?.remove();
    this.host = null;
    for (const link of this.preloads) link.remove();
    this.preloads = [];
  }
}
