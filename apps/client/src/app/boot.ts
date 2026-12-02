// Client composition root (M0-W1-T06). Builds the event bus, UI store and ServiceRegistry, registers the modules in
// the fixed order of module-boundaries.md section 4 (render, visuals, terrain, animation, gameplay, net, audio, ui,
// debug; the ones with no implementation yet are simply absent), starts the frame loop, installs the DOM overlay and
// the capture hooks (`__mcReady`, `__mcStep`, `__mcInfo`), and routes every failure to the error boundary.

import {
  CLIENT_MODULE_IDS,
  INPUT_BUTTON_MASK,
  type ClientModule,
  type ClientModuleId,
  type ModuleContext,
} from "@moon-cleanup/shared";
import {
  FrameLoop,
  GpuTimingModule,
  RenderModule,
  RenderUnsupportedError,
  chooseTerrainCube,
  describeTerrainCube,
  installHarnessHooks,
  parseRenderUrlOptions,
  readTerrainCubeSignals,
  type DynresPreference,
  type HarnessHookTarget,
} from "../render";
import { AnimationModule } from "../animation";
import { AudioModule, browserEnv } from "../audio";
import { AvatarAudioEmitter } from "./avatar-audio";
import { AudioBridge } from "./audio-bridge";
import { DebugModule } from "../debug";
import {
  GameplayModule,
  PHOTO_MODE_KEY,
  PlotFrameMapper,
  type GameplayDebugHost,
  type PlotCardMode,
} from "../gameplay";
import { installPhotoMode } from "../photo";
import { installTitleOrbit } from "./title-orbit";
import { InitialFacing, simHeadingBearingDeg } from "./initial-facing";
import { SweepLookAssist } from "./sweep-look-assist";
import { GAME_VERSION, UiModule, createTitleStore, setGateLoad, type OnlineEntryPort, type TitleHandle } from "../ui";
import type { TravelIntentPort } from "../ui/travel";
import { DUST_SCENE_SITE, VisualsModule, withFollow, type DustFeedPort, type VisualsModuleOptions } from "../visuals";
import type { CreateLocalRoomHostOptions, LocalRoomHostImpl, SoloDustView } from "../sim-host";
import { GroundHeight } from "@moon-cleanup/world";
import { loadTerrainAsset } from "../terrain";
import {
  MOON_CENTRED_MAPPER,
  SharedGround,
  groundOptionsOf,
  loadTerrainGameAsset,
  terrainHostOptions,
  TERRAIN_GAME_STORAGE_PREFIX,
} from "./terrain-game";
import { readClientConfig } from "./config";
import {
  DUST_SCENE_STORAGE_PREFIX,
  DustSceneSweeper,
  createDustFeedPort,
  dustSceneHostOptions,
  prefixedStore,
} from "./dust-feed";
import { createErrorBoundary, describeError, type ErrorBoundary } from "./error-boundary";
import { createEventBus } from "./event-bus";
import {
  GAME_SITE_DIRECTION,
  gameModuleSearch,
  integratedGpuPreset,
  launchSearch,
  planScene,
  wantsGameWorksite,
  wantsTerrainGame,
  wantsAudio,
  wantsHostDustFeed,
  wantsSoloHost,
  wantsTimestampQueries,
  wantsTitleScreen,
  TITLE_AUTOSTART_KEY,
} from "./launch-policy";
import { isLoopbackHost, wantsCheckpointSync, wantsPlayerInput } from "./boot-policy";
import { assertInstallableStore } from "./install-guard";
import { AppNetModule } from "./modules";
import { createOnlineDevHooks, type AnimationBinder, type OnlineDevHooks, type OnlineRoomSlot } from "./online-launch";
import { createRosterPort } from "./online-roster";
import { createMarksFeed, createPeerPort, createRailshotPort, type MarkVehicle } from "./moments-port";
import { ShiftIdentityWriter } from "./shift-identity";
import {
  bindSaveSyncRequests,
  createLocalInstallPort,
  createSummaryProvider,
  deviceLabelOf,
  saveEventForwarder,
  signInUntilReady,
  soloRegistration,
  storeReader,
} from "./save-sync-wiring";
import { gameDataVersionOf } from "./game-data-version";
import { createOverlay } from "./overlay";
import { REQUIRED_SERVICES, type ClientServices } from "./services";
import { createServiceRegistry } from "./service-registry";
import {
  createRoomHostService,
  forgetSoloIdentity,
  hasSoloIdentity,
  loadSoloIdentity,
  startSoloHost,
  type KeyValueStore,
  type SoloHostHandle,
  type SoloIdentity,
} from "./solo-host";
import { createUiStore } from "./ui-store";
import { HudWriter, holsterSlotsByLevel, withHudPump } from "./hud-writer";
import { ShineFeed } from "./shine-wiring";
import { installHandbookKey } from "./handbook-key";
import { createSocialMetaPorts } from "./social-meta-ports";
import { installSocialMetaWiring } from "./social-meta-wiring";
import { installSocialMetaFeeds, socialMetaOf } from "./social-meta-feeds";
import { installProgressionWiring, WorkFrontMarkerFeed } from "./progression-wiring";
import { installBeaconRunWiring } from "./beacon-run-wiring";
import { installSurveyWiring } from "./survey-wiring";
import { globeSitesOf, type SurveyGlobeSiteDef, type SurveyGlobeSource } from "../sim-host/survey-readout";
import { surveyStore } from "../ui/survey/survey-store";
import { beaconRunPortHandle } from "../ui/beacon-run/beacon-run-intents";
import { beaconRunStore } from "../ui/beacon-run/beacon-run-store";
import { BreakRoomProximityFeed, installBreakRoomWiring } from "./break-room-wiring";
import { breakRoomPortHandle } from "../ui/break-room/break-room-intents";
import { breakRoomStore } from "../ui/break-room/break-room-store";
import { installRadioWiring } from "./radio-wiring";
import { createSocialSessionSend, createPingResolver } from "./social-session-send";
import { withHopPlumes } from "./hop-plumes";
import { withMeteorShower } from "./meteor-shower-wiring";
import { waitForPlayGate } from "./play-gate";
import { installVisorControl } from "./visor-control";
import {
  COMFORT_STORAGE_KEY,
  SUIT_TAP_CODES,
  createButtonTap,
  createSuitIntents,
  followComfort,
  installSuitAudio,
  readComfort,
} from "./suit-wiring";
import { TravelUi, type TravelRules } from "./travel-ui";
import type { VehicleKitLibrary } from "./vehicle-kits";
import type { RobotPresenter } from "./robot-presenter";
import { installRobotCard } from "./robot-card";
import { installLogisticsWiring } from "./logistics-wiring";
import type { BuildingPresenter } from "./building-presenter";
import {
  createBuildingCatalogue,
  createBuildingHandle,
  installBuildingWiring,
  type BuildingCatalogue,
} from "./building-wiring";
import type { ProductionPresenter } from "./production-presenter";
import { installProductionWiring } from "./production-wiring";
import { installMachineCard } from "./machine-card";
import { installVehicleWiring } from "./vehicle-wiring";
import { createEquipmentHandle, installEquipmentWiring, type EquipmentWiring } from "./equipment-wiring";
import { createMotorPoolHandle, installMotorPoolUi } from "./motorpool-ui";
import { WorldTravel } from "./world-travel";
import { ObjectiveMarkers, type MarkerStation } from "./objective-markers";
import { OnboardingWriter, createOnboardingStorage } from "./onboarding-writer";
import { CodexTracker } from "./codex-tracker";
import { codexStore } from "../ui/codex/codex-store";
import { createPurchasePort, InteractionWriter, outpostStations } from "./hud-interaction";
import { MenuWriter, UiFrameBridge, catalogItemIds, createMenuPricing, menuCatalogFromGameData } from "./menu-writer";
import { createControlsPort } from "./controls-port";
import { applyInputSettings, choosePlotCardMode } from "./input-settings";
import { createSettingsStorage } from "./settings-storage";
import { createUiIntents } from "./ui-intents";
import { ReadoutLink } from "./readout-link";
import { ParcelFeed, type ParcelReadoutSource } from "./parcel-feed";
import { ReadoutWriter, attachSimReadouts, type SimReadoutSource } from "./readout-writer";

declare global {
  interface Window {
    __mcReady?: HarnessHookTarget["__mcReady"];
    __mcStep?: HarnessHookTarget["__mcStep"];
    __mcInfo?: HarnessHookTarget["__mcInfo"];
    __mcDustFeed?: DustFeedHooks;
    __mcOnline?: OnlineDevHooks;
    __mcGameplay?: GameplayDebugHost["__mcGameplay"];
    __mcGameplayTeleportDir?: GameplayDebugHost["__mcGameplayTeleportDir"];
    __mcPurchase?: (itemId: string) => string | null;
    __mcStations?: () => readonly { kind: string; x: number; y: number; z: number }[];
    __mcParcels?: () => readonly { x: number; y: number; z: number; collected: boolean }[];
  }
}

export interface AppHandle {
  readonly boundary: ErrorBoundary;
  /** Authored vehicle kits (carryall, bulldust, behemoth, skiff): loaded in the background, cached for the visuals layer. */
  readonly vehicleKits?: VehicleKitLibrary;
  /** Stops the frame loop and disposes the overlay and every module in reverse registration order. */
  dispose(): void;
}

/**
 * Integrated GPUs (UHD 620 class) start on Low, never Medium/High; an explicit `?preset=` wins. Runs right after the
 * render module's init so every later module (visuals) sees the final preset. `quality.recommendedPreset` still reports
 * the render module's own detection ("Restore recommended").
 */
function applyIntegratedGpuDefault(quality: ClientServices["quality"], explicit: boolean): void {
  const target = integratedGpuPreset({
    gpuClass: quality.capabilities.gpuClass,
    current: quality.current.preset,
    explicit,
  });
  if (target !== null) quality.setPreset(target, "detect");
}

/** Mounts the stage element (the canvas container) as a full-window layer. */
function createStage(doc: Document): HTMLElement {
  doc.documentElement.style.cssText = "margin:0;height:100%;background:#000";
  doc.body.style.cssText = "margin:0;height:100%;background:#000;overflow:hidden";
  const stage = doc.createElement("div");
  stage.id = "mc-stage";
  stage.style.cssText = "position:fixed;inset:0;background:#000";
  doc.body.append(stage);
  return stage;
}

/**
 * Boots the game. Resolves with a handle once the first frames have rendered; configuration, unsupported-browser and
 * module init failures are shown by the error boundary and reject so a caller (or test) can see them.
 */
export async function bootApp(win: Window = window): Promise<AppHandle> {
  const doc = win.document;
  const boundary = createErrorBoundary(doc);
  boundary.installGlobalHandlers(win);

  const disposers: (() => void)[] = [];
  const dispose = (): void => {
    for (const fn of disposers.splice(0).reverse()) {
      try {
        fn();
      } catch (error) {
        boundary.report("dispose", error);
      }
    }
  };

  try {
    const config = readClientConfig(import.meta.env, win.location.search);
    const renderUrl = parseRenderUrlOptions(win.location.search);

    const events = createEventBus({
      onListenerError: (eventName, error) => boundary.report(`event listener (${eventName})`, error),
    });
    const store = createUiStore();
    const services = createServiceRegistry<ClientServices>();
    services.register("eventBus", events);
    services.register("uiStore", store);
    // The `roomHost` facade exists from the start (current === null) so every module can bind in `init`; the Solo
    // LocalRoom host is published after the first frame (below).
    const roomHost = createRoomHostService();
    services.register("roomHost", roomHost);
    // In-game HUD slices (wallet, Shine, Holster, day ring, Next Requisition, notices) follow whichever host is
    // published; the writer is pumped before each UI flush at <= HUD_WRITE_HZ. Tool names come from game-data, loaded
    // in a lazy chunk off the first-frame path.
    const hudWriter = new HudWriter({ store });
    disposers.push(hudWriter.follow(roomHost), () => hudWriter.dispose());
    // Own slot / role / shift type of an open online room (`online` is declared below; read at call time).
    const shiftIdentity = new ShiftIdentityWriter({
      store,
      selfPlayerId: () => online.current?.session.roster().find((r) => r.self)?.playerId ?? null,
    });
    disposers.push(shiftIdentity.follow(roomHost), () => shiftIdentity.dispose());
    // Induction Checklist, DOT lines and achievements from real room events (progress persists in localStorage).
    const guidanceQuery = new URLSearchParams(win.location.search);
    const guidanceFlag = guidanceQuery.get("onboarding");
    const onboarding = new OnboardingWriter({
      store,
      // DOT lines ask audio for their voice (chime -> bloop cue, radio -> dot.message) over the presentation bus.
      bus: events,
      // `?onboarding=0` or `?capture=1` hides first-run guidance so it cannot cover captures; `?onboarding=1` forces it on.
      guidance: guidanceFlag === "1" || (guidanceFlag !== "0" && guidanceQuery.get("capture") !== "1"),
      storage: createOnboardingStorage(safeLocalStorage(win), (source, error) => boundary.report(source, error)),
    });
    disposers.push(onboarding.follow(roomHost), () => onboarding.dispose());
    // Field Log (milestones + Codex) from the same room events; client-only, persisted in localStorage.
    const codexTracker = new CodexTracker({
      store,
      codex: codexStore,
      storage: safeLocalStorage(win),
      report: (source, error) => boundary.report(source, error),
      grantAchievement: (id, quiet) => onboarding.grantAchievement(id, quiet),
    });
    disposers.push(codexTracker.follow(roomHost), () => codexTracker.dispose());
    void import("@moon-cleanup/game-data")
      .then((data) => {
        const gameData = data.loadGameData();
        onboarding.setCatalog({
          induction: gameData.onboarding.induction.map((s) => ({ id: s.id, trigger: s.trigger })),
          achievementIds: gameData.achievements.achievements.map((a) => a.id),
        });
        codexTracker.setAchievementRules(gameData.achievements.achievements);
        const tools = data.loadGameData().tools.tools;
        toolReachById = new Map(tools.map((t) => [t.id, t.reachM]));
        equipmentToolIds = tools.map((t) => t.id);
        equipmentWiring?.setToolIds(equipmentToolIds);
        const catalog = menuCatalogFromGameData(data.loadGameData());
        menuWriter.setCatalog(catalog);
        readoutLink.setItemIds(catalogItemIds(catalog));
        hudWriter.setCatalog({
          toolIds: tools.map((t) => t.id),
          cellBaseGrams: tools.map((t) => Math.round(t.cellBaseKg * 1000)),
          holsterSlotsByLevel: holsterSlotsByLevel(gameData),
        });
      })
      .catch((error: unknown) => boundary.report("HUD tool catalog", error));
    // Purchases (Desk / Promotions Board / suit gear): one port on whichever host is published; refusals become notices.
    const purchasePort = createPurchasePort({
      roomHost,
      store,
      newRequestId: () => win.crypto.randomUUID(),
    });
    disposers.push(() => purchasePort.dispose());
    // Interaction prompt (Assay Counter / Gates / Desk): set once gameplay and the sim's sell points are loaded.
    // Desk / Ops Console slices (menus) from game-data + shift state; the frame bridge (gamepad menu nav, open Desk,
    // compass heading) is set once gameplay exists. All pumped right before each UI flush.
    // Equipment Tuning wiring is installed later (needs the UiModule); catalogue tool ids and the sim quote may arrive first.
    let equipmentWiring: EquipmentWiring | null = null;
    let equipmentToolIds: readonly string[] = [];
    // Reach (m) per tool id, from game-data: the camera rig's aim and toolParam use the equipped tool's real reach.
    let toolReachById: ReadonlyMap<string, number> = new Map();
    let equipmentQuote: ((itemId: string) => number) | null = null;
    const menuWriter = new MenuWriter(store);
    disposers.push(menuWriter.follow(roomHost), () => menuWriter.dispose());
    // Sim read-outs (Hop gauge, Crown Lamp mode, Plot Card, Desk / Board price quotes): the authoritative sim runs in the
    // Solo worker, so these stay unfed until a `SimReadoutSource` is attached (`interactionPump.attachSimReadouts`).
    // Online: the host's own roster slot (Schema players + session id) once known, else the store's `shift.mySlot`.
    const readoutSlot = (): number => {
      const h = roomHost.current;
      if (h?.kind !== "remote") return 0;
      const own = (h as { ownSlot?: number }).ownSlot;
      return own !== undefined && own >= 0 ? own : store.getState().shift.mySlot;
    };
    const readoutWriter = new ReadoutWriter({ store, mySlot: readoutSlot });
    const interactionPump: {
      writer: InteractionWriter | null;
      bridge: UiFrameBridge | null;
      attachSimReadouts(source: SimReadoutSource | null): void;
      parcels: ParcelFeed | null;
      markers: ObjectiveMarkers | null;
      facing: InitialFacing | null;
      sweepLook: SweepLookAssist | null;
      syncToolReach: (() => void) | null;
      travel: WorldTravel | null;
      travelUi: TravelUi | null;
      shine: ShineFeed | null;
      workFront: WorkFrontMarkerFeed | null;
      breakRoomNear: BreakRoomProximityFeed | null;
      pump(nowMs: number): void;
    } = {
      breakRoomNear: null,
      workFront: null,
      writer: null,
      bridge: null,
      parcels: null,
      markers: null,
      facing: null,
      sweepLook: null,
      syncToolReach: null,
      travel: null,
      travelUi: null,
      shine: null,
      attachSimReadouts(source) {
        attachSimReadouts(
          {
            readouts: readoutWriter,
            menus: {
              setQuote(quote) {
                menuWriter.setQuote(quote);
                equipmentQuote = quote;
                equipmentWiring?.setQuote(quote);
              },
            },
            mySlot: readoutSlot,
          },
          source,
        );
      },
      pump(nowMs) {
        this.writer?.pump(nowMs);
        menuWriter.pump(nowMs);
        readoutWriter.pump(nowMs);
        this.parcels?.pump(nowMs);
        this.markers?.pump(nowMs);
        this.facing?.pump();
        this.syncToolReach?.();
        this.sweepLook?.pump(nowMs);
        this.travel?.pump(nowMs);
        this.travelUi?.pump(nowMs);
        this.shine?.pump(nowMs);
        this.workFront?.pump(nowMs);
        this.breakRoomNear?.pump(nowMs);
        this.bridge?.pump();
      },
    };
    disposers.push(() => interactionPump.attachSimReadouts(null));
    // Solo: the worker-fed read-out cache of the published local host; remote hosts stay unfed.
    let nearSource: ParcelReadoutSource | null = null;
    // Assay Counter / Desk positions for the Induction objective marker (set with the interaction stations).
    let markerStations: readonly MarkerStation[] = [];
    const readoutLink = new ReadoutLink((source) => {
      nearSource = source;
      interactionPump.attachSimReadouts(source);
    });
    disposers.push(
      roomHost.onChange((host) => readoutLink.setHost(host)),
      () => readoutLink.setHost(null),
    );
    const settings = createSettingsStorage(safeLocalStorage(win), (source, error) => boundary.report(source, error));
    const savedHudPct = settings.loadHudScalePct();
    if (savedHudPct !== null) store.dispatch({ type: "settings.set", patch: { hudScalePct: savedHudPct } });
    // Persist the UI size slider (the store flushes at <= 15 Hz; the write happens only when the value changed).
    let lastHudPct = store.getState().settings.hudScalePct;
    disposers.push(
      store.subscribe(() => {
        const pct = store.getState().settings.hudScalePct;
        if (pct === lastHudPct) return;
        lastHudPct = pct;
        settings.saveHudScalePct(pct);
      }),
    );

    const stage = createStage(doc);
    disposers.push(() => stage.remove());
    const overlay = createOverlay({
      doc,
      parent: doc.body,
      events,
      store,
      buildVersion: config.buildVersion,
      envLabel: config.envLabel,
      visible: config.showOverlay,
    });
    disposers.push(() => overlay.dispose());

    // Perf tooling (M0-W2-T06): the debug module (HUD, window hooks) exists only in dev builds or with `?perf=1`, so
    // production carries none of it. Production keeps only the GpuTimingModule below.
    const perfEnabled = import.meta.env.DEV || new URLSearchParams(win.location.search).get("perf") === "1";
    // Hooks that change the game (teleport, starting wallet): dev builds, or `?perf=1` on this machine's own server only.
    const devTools = import.meta.env.DEV || (perfEnabled && isLoopbackHost(win.location.hostname));
    const perfHudVisible = new URLSearchParams(win.location.search).get("perf") === "1";
    let loop: FrameLoop<ClientServices> | null = null;
    // Online room slot (M1-W4-T04): stays empty in solo; the room chunk is loaded only when a remote room is opened.
    const online: OnlineRoomSlot = { current: null };

    // Scene routing: `?scene=bench|verify` is routed inside the render module, `?scene=s01|s05|s06` inside the visuals
    // module; every other id keeps the M0 hello-world parity mesh until the world module exists. S02/S03 are not in the
    // visuals barrel yet (see the T06 report): they warn and fall back to the hello world.
    // Default launch (M1-W3-T05): the playable Solo game on the dust worksite at Boreal (launch-policy `wantsGameWorksite`).
    const gameLaunch = wantsGameWorksite(win.location.search);
    // The terrain game runs only with its asset: a failed load is reported and the game falls back to the flat worksite.
    // Cube size chosen once from device capability (M4-02); fixed for the session.
    const terrainAsset = wantsTerrainGame(win.location.search)
      ? await loadTerrainGameAsset(
          () => {
            const signals = readTerrainCubeSignals(win.navigator, win.location.search);
            const choice = chooseTerrainCube(signals);
            console.info(describeTerrainCube(choice, signals));
            return loadTerrainAsset({ baseUrl: "/assets/terrain/", cube: choice.size });
          },
          (error) => boundary.report("terrain asset (falling back to the flat worksite)", error),
        )
      : null;
    const terrainGame = terrainAsset !== null;
    const sharedGround = terrainGame ? new SharedGround() : null;
    if (sharedGround !== null && terrainAsset !== null)
      sharedGround.ground = new GroundHeight(terrainAsset.cube, groundOptionsOf(terrainAsset));
    const scenePlan = planScene(gameLaunch ? gameModuleSearch(win.location.search, terrainGame) : win.location.search);
    if (scenePlan.unrouted) {
      console.warn(
        `[app] ?scene=${scenePlan.scene} is not routed yet (S02/S03 are not exported by the visuals barrel)`,
      );
    }
    // GPU timestamp queries only on the WebGPU lane (the WebGL2 timer-query path logs beginQuery warnings). Requested
    // for the perf tooling and for production dynamic resolution (it steers on GPU ms when they are reported, else on the
    // frame interval); not when dynres cannot run (`?dynres=off`, a `?scale=` pin, capture mode), so those frames carry no
    // query cost. three itself drops the tracking when the adapter lacks `timestamp-query`.
    const dynresSteers = renderUrl.dynres !== false && renderUrl.scale === null && !renderUrl.capture;
    const trackTimestamp = wantsTimestampQueries({
      perfEnabled: perfEnabled || dynresSteers,
      search: win.location.search,
      hasNavigatorGpu: "gpu" in win.navigator,
    });
    // Production builds drop the dev-only asset-origin params (`terrainBase`, `terrain`) before any module sees them
    // (security review N8); dev builds pass the URL through unchanged.
    // The game launch hands the modules the worksite scene id (visuals routes it like `?scene=dust`).
    const filteredSearch = launchSearch(win.location.search, import.meta.env.PROD);
    const moduleSearch = gameLaunch ? gameModuleSearch(filteredSearch, terrainGame) : filteredSearch;

    // `?scene=dust` and the game launch with the Solo host (M1-W3-T02b): the scene's atlas is fed by the host's
    // main-thread ledger view, so the sim-host chunk is loaded before the visuals module builds the scene. The view
    // exists before the host; it shows an untouched moon until the host's dust state arrives. The dev scene sits on its
    // scenario site; the game worksite is centred on Outpost Boreal (spawn, Assay Counter and Desk are on its patch).
    let dustView: SoloDustView | null = null;
    let dustFeed: DustFeedPort | null = null;
    let dustSite: number = DUST_SCENE_SITE;
    let worksiteMapper: PlotFrameMapper | null = null;
    let momentsPort: VisualsModuleOptions["moments"] = null;
    // Own Trundle for the dust marks' wheel tracks; set when the cold Trundle chunk loads (flat worksite only).
    let marksVehicle: ((out: MarkVehicle) => boolean) | null = null;
    // Set once the gameplay module exists (the worksite's follow reads the avatar's feet).
    const followAvatar: { gameplay: GameplayModule | null } = { gameplay: null };
    let simHostModule: typeof import("../sim-host") | null = null;
    if (gameLaunch || wantsHostDustFeed(win.location.search)) {
      simHostModule = await import("../sim-host");
      const t0 = performance.now();
      const view = new simHostModule.SoloDustView();
      const constructMs = performance.now() - t0;
      dustView = view;
      if (gameLaunch)
        dustSite = view.grid.plotAtXYZ(GAME_SITE_DIRECTION.x, GAME_SITE_DIRECTION.y, GAME_SITE_DIRECTION.z);
      // The camera / render frame of the worksite (shared by gameplay and the dust ground).
      const mapper = PlotFrameMapper.fromGrid(view.grid, dustSite, view.grid.params.radiusM);
      worksiteMapper = terrainGame ? null : mapper;
      const port = createDustFeedPort(view, dustSite, () => ({
        viewConstructMs: constructMs,
        siteMoves: mapper.siteVersion,
        site: mapper.site,
      }));
      // Game launch: the patch follows the player (the avatar's smoothed feet), so the ground never ends.
      dustFeed = gameLaunch
        ? {
            ...port,
            follow: {
              avatar: (out) => {
                const g = followAvatar.gameplay;
                if (g === null || g.stats.posedFrames === 0) return false;
                const f = g.rig.feet;
                out.x = f[0]!;
                out.y = f[1]!;
                out.z = f[2]!;
                return true;
              },
              reducedMotion: () => followAvatar.gameplay?.rig.settings.reducedMotion ?? false,
              ...(terrainGame ? {} : { frame: mapper }),
            },
          }
        : port;
      // Juicy moments (M1-W6-T03): own avatar and plot centres in the worksite's render frame (flat worksite only).
      if (gameLaunch && !terrainGame) {
        const src = new Float64Array(3);
        const out = new Float64Array(3);
        const dir = { x: 0, y: 0, z: 0 };
        const radiusM = view.grid.params.radiusM;
        // Railshot launcher (Boreal gates) from the sim's layout; the chunk is loaded off the boot path (events fire later).
        let gateDirs: readonly { readonly x: number; readonly y: number; readonly z: number }[] = [];
        let serviceBase = 0;
        void import("@moon-cleanup/sim")
          .then((sim) => {
            gateDirs = sim.borealStandInSellPoints(radiusM);
            serviceBase = sim.SERVICE_ENTITY_ID_BASE;
          })
          .catch((error: unknown) => boundary.report("railshot placement", error));
        const peer = createPeerPort(() => online.current, mapper);
        // Footprints and wheel tracks (render space, like the moments): own feet (not while seated), the other players,
        // the own Trundle; the ring follows the Trundle while driving.
        const seated = (): boolean => {
          const g = followAvatar.gameplay;
          return g !== null && (g.drive.isActive || g.drive.engaged);
        };
        const marks = createMarksFeed({
          own: (o) => {
            const g = followAvatar.gameplay;
            if (g === null || g.stats.posedFrames === 0 || seated()) return false;
            mapper.point(g.rig.feet, 0, out, 0);
            o.x = out[0]!;
            o.y = out[1]!;
            o.z = out[2]!;
            mapper.direction(g.rig.heading, 0, out, 0);
            const len = Math.hypot(out[0]!, out[2]!);
            o.dirX = len > 1e-6 ? out[0]! / len : 0;
            o.dirZ = len > 1e-6 ? out[2]! / len : 1;
            o.grounded = g.predictor === null || g.predictor.state.moveState === 0;
            return true;
          },
          peer,
          ownSlot: () => readoutSlot(),
          vehicle: (o) => marksVehicle !== null && marksVehicle(o),
          seated,
        });
        if (dustFeed !== null) dustFeed = { ...dustFeed, marks };
        momentsPort = {
          peer,
          railshot: createRailshotPort(
            () => gateDirs,
            () => serviceBase,
            radiusM,
            mapper,
          ),
          ownSlot: () => readoutSlot(),
          avatar: (o) => {
            const g = followAvatar.gameplay;
            if (g === null || g.stats.posedFrames === 0) return false;
            mapper.point(g.rig.feet, 0, out, 0);
            o.x = out[0]!;
            o.y = out[1]!;
            o.z = out[2]!;
            mapper.direction(g.rig.heading, 0, out, 0);
            const len = Math.hypot(out[0]!, out[2]!);
            o.dirX = len > 1e-6 ? out[0]! / len : 0;
            o.dirZ = len > 1e-6 ? out[2]! / len : 1;
            return true;
          },
          plotCentre: (plot, o) => {
            view.grid.fromPlotLocal(plot, 0, 0, dir);
            src[0] = dir.x * radiusM;
            src[1] = dir.y * radiusM;
            src[2] = dir.z * radiusM;
            mapper.point(src, 0, out, 0);
            o.x = out[0]!;
            o.y = out[1]!;
            o.z = out[2]!;
            return true;
          },
        };
      }
      disposers.push(() => view.dispose());
    }

    const resolutionSelectable =
      gameLaunch && renderUrl.scale === null && renderUrl.dynres === null && !renderUrl.capture;
    let fullResolution = resolutionSelectable && settings.loadFullResolution();
    // "Prefer: Sharpness / Frame rate" (owner 2026-11-21): null = never chosen, the preset's default applies.
    const dynresPreference = resolutionSelectable ? settings.loadDynresPreference() : null;
    const render = new RenderModule({
      container: stage,
      playable: gameLaunch,
      fullResolution,
      dynresPreference,
      search: moduleSearch,
      smokeScene: scenePlan.smokeScene,
      trackTimestamp,
    });
    // Player input (M1-W3-T05): keyboard / mouse / gamepad -> the Solo host (or an open online room), Solo
    // prediction, camera rig. On where the player plays: `?play=1`, or the dust scene without its scripted sweeper
    // (`&bot=0`), so perf captures of the dust scene keep their fixed camera and bot.
    // One guest account per tab, shared by checkpoint sync and the online entry UI (lazy chunk, created on first use).
    let guestAuth: Promise<GuestAuthInstance> | null = null;
    const loadGuestAuth = (): Promise<GuestAuthInstance> =>
      (guestAuth ??= import("../net/guest-auth").then((m) =>
        m.createGuestAuth({ httpUrl: config.httpUrl, storage: safeLocalStorage(win) }),
      ));
    // Online room open/close (M1-W4-T04): created for every build so the online entry UI works in production; the room
    // code loads only on `open` (dynamic import inside online-launch). The `__mcOnline` console hook stays dev/perf-only.
    // The gameplay avatar chunk is cold: capture/look-dev scenes keep the unbound animation pool.
    const animation = new AnimationModule();
    let avatarBinder: AnimationBinder = animation;
    const avatarResources =
      gameLaunch && wantsPlayerInput(win.location.search)
        ? await Promise.all([import("./solo-avatar"), import("@moon-cleanup/game-data")])
            .then(async ([module, data]) => ({
              module,
              data: data.loadGameData(),
              cast: await module.BlockoutCast.load(),
            }))
            .catch((error: unknown) => {
              boundary.report("custodian assets", error);
              return null; // Keep the playable capsule when loading the actual model fails.
            })
        : null;
    // `?scene=dust`: an open room's mirror feed replaces the Solo feed (setDustFeed is a no-op for every other scene;
    // a cold path on room open / close only, so solo frames pay nothing).
    const visuals = new VisualsModule({
      search: moduleSearch,
      dustFeed,
      moments: momentsPort,
      ...(terrainAsset === null ? {} : { terrainAsset: Promise.resolve(terrainAsset) }),
    });
    const onlineHooks = createOnlineDevHooks(
      online,
      {
        httpUrl: config.httpUrl,
        wsUrl: config.wsUrl,
        clientBuild: config.buildVersion,
        events,
        store,
        onProblem: (source, error) => boundary.report(source, error),
        ...(dustFeed !== null ? { sitePlot: dustSite } : {}),
      },
      (source, error) => boundary.report(source, error),
      // While a room is open its RemoteRoomHost is the `roomHost` (gameplay / UI bind unchanged); the Solo host is
      // paused and restored on close. Reconnect token refreshes go through the shared guest account.
      {
        publisher: roomHost,
        ...(wantsAudio(win.location.search)
          ? {
              attachAvatarAudio: (feed: { audio: AvatarAudioEmitter | null }) => {
                feed.audio = new AvatarAudioEmitter(events, readoutSlot);
              },
            }
          : {}),
        auth: () => loadGuestAuth(),
        // Latch "the Holder returned to solo" while the room is alive (the room is disposed before the UI reads it).
        onRoomOpened: (room) => {
          room.shiftTypeTap = (type) => {
            if (type === "solo") holderReturned = true;
          };
        },
        animation: {
          bind: (provider, ground, radius) => avatarBinder.bind(provider, ground, radius),
          setLocalSlot: (slot) => avatarBinder.setLocalSlot(slot),
        },
        dustFeed: { bind: (feed) => void visuals.setDustFeed(feed === null ? dustFeed : withFollow(feed, dustFeed)) },
      },
    );
    // The experiment's cube/save format is not served by the flat online host yet.
    if (terrainGame)
      onlineHooks.open = async () => {
        throw new Error("Online play requires the flat worksite. Reload with ?ground=flat.");
      };
    disposers.push(() => onlineHooks.close());
    const netModule = new AppNetModule({
      httpUrl: config.httpUrl,
      wsUrl: config.wsUrl,
      clientBuild: config.buildVersion,
      wakeAtBoot: config.wakeAtBoot,
      win,
      online,
    });
    // Online intent is the only thing (besides `?wake=1`) that wakes the server: solo play makes no request.
    let holderReturned = false;
    const onlinePort: OnlineEntryPort = {
      httpUrl: config.httpUrl,
      auth: () => {
        netModule.wakeForOnline();
        return loadGuestAuth();
      },
      open: (contractId, accessToken) => {
        netModule.wakeForOnline();
        holderReturned = false;
        return onlineHooks.open(contractId, accessToken);
      },
      close: () => onlineHooks.close(),
      // Sticky: set by the room's shift_type_changed "solo" tap (and read live here), kept after the room is disposed.
      holderReturned: () => {
        if (online.current?.returningToSolo === true) holderReturned = true;
        return holderReturned;
      },
      // Roster list + Holder kick / ban of the open room (M1-W8-T01); solo has no room, so nothing runs.
      roster: createRosterPort(online),
    };
    const gameplay = wantsPlayerInput(win.location.search)
      ? new GameplayModule({
          win,
          lockTarget: stage,
          online: online as { current: OnlineRoomSlot["current"] },
          debugHost: devTools ? win : null,
          ...(avatarResources === null ? {} : { placeholder: false }),
          ...(worksiteMapper !== null ? { mapper: worksiteMapper } : {}),
          ...(sharedGround === null ? {} : { mapper: MOON_CENTRED_MAPPER, ground: sharedGround }),
        })
      : null;
    const avatarModule =
      avatarResources !== null && gameplay !== null
        ? new avatarResources.module.SoloAvatarModule(
            animation,
            gameplay,
            avatarResources.cast,
            terrainGame ? MOON_CENTRED_MAPPER : worksiteMapper!,
            sharedGround?.ground ?? avatarResources.module.FLAT_AVATAR_GROUND,
            avatarResources.data.world.moonRadiusM,
            avatarResources.data.tools.tools.map((tool) => tool.id),
            () => roomHost.current,
          )
        : null;
    if (avatarModule !== null) avatarBinder = avatarModule.binder;
    followAvatar.gameplay = gameplay;
    // Objective marker factory (set below, once the UI module exists); built when the moon radius is loaded, so the
    // marker's distance chip (`compass.objectiveDistanceM`) is fed from the first pump.
    let createMarkers: ((moonRadiusM: number) => ObjectiveMarkers) | null = null;
    // Travel balance values (game-data), set once the lazy chunk loads; the Travel panel stays empty until then.
    let travelRules: TravelRules | null = null;
    // Survey Globe sites (Outposts + Relay Pads, unit directions) and the on-a-Relay-Pad radius; set with the lazy chunk.
    let globeSites: readonly SurveyGlobeSiteDef[] | null = null;
    let globeRelayHereM = 0;
    // Break Room proximity inputs (moon radius and the pad reach, game-data), set with the lazy chunk; 0 = unknown (chips stay).
    let breakRoomMoonRadiusM = 0;
    let breakRoomReachM = 0;
    if (gameplay !== null) {
      void Promise.all([import("@moon-cleanup/sim"), import("@moon-cleanup/game-data")])
        .then(([sim, data]) => {
          const gameData = data.loadGameData();
          const moonRadiusM = gameData.world.moonRadiusM;
          breakRoomMoonRadiusM = moonRadiusM;
          breakRoomReachM = data.BREAK_ROOM_RULES.reachFromOutpostM;
          const homeOutpost = data.WORLD_CONTENT.outposts.find((o) => o.home) ?? data.WORLD_CONTENT.outposts[0];
          if (homeOutpost !== undefined)
            travelRules = {
              relayFeeLm: gameData.economy.relayFeeLm,
              recallFeeLm: gameData.economy.recallFeeLm,
              relayWindupS: data.WORLD_CONTENT.travel.relayWindupS,
              recallHoldS: data.WORLD_CONTENT.travel.recallHoldS,
              padRadiusM: homeOutpost.padRadiusM,
              moonRadiusM,
            };
          {
            const table = new sim.OutpostTable(data.WORLD_CONTENT, moonRadiusM);
            globeSites = globeSitesOf(
              table.ids,
              table.pad,
              table.relayPad,
              data.WORLD_CONTENT.outposts.map((o) => o.services.some((sv) => sv.kind === "relay_pad")),
            );
            globeRelayHereM = 2 * data.WORLD_CONTENT.travel.relayArrivalRingM;
          }
          if (createMarkers !== null) interactionPump.markers = createMarkers(moonRadiusM);
          menuWriter.setPricing(
            createMenuPricing(
              new sim.PromotionsBoard(gameData),
              sim.STAT_PURCHASE_DISCOUNT_FRAC,
              sim.discountedPriceLm,
            ),
          );
          // Compass chips: the sim's outpost list is static (home first, always visited).
          readoutWriter.setOutposts(sim.BOREAL_STAND_IN_OUTPOSTS.map((o, k) => ({ id: o.id, visited: k === 0 })));
          const feet = gameplay.rig.feet;
          const stations = outpostStations(
            sim.borealStandInSellPoints(moonRadiusM),
            sim.ASSAY_POUR_REACH_M,
            sim.DUMP_PLATE_RADIUS_M,
            homeOutpost === undefined
              ? []
              : [
                  ...data.BASE_HALL.counters,
                  {
                    kind: "vehicle_yard" as const,
                    reachM: data.VEHICLE_YARD.kiosk.reachM,
                    ...data.vehicleYardPoint(data.VEHICLE_YARD.kiosk.f, data.VEHICLE_YARD.kiosk.r),
                  },
                ].map((c) => ({
                  kind: c.kind,
                  reachM: c.reachM,
                  ...data.outpostLocalToUnit(homeOutpost, c.eastM, c.northM, moonRadiusM),
                })),
          );
          markerStations = stations;
          if (perfEnabled) {
            win.__mcPurchase = (itemId) => purchasePort.purchase(itemId); // dev / perf only (look-check buys the Trundle)
            win.__mcStations = () => stations; // dev / perf only (smoke tests teleport next to the Desk)
            // Dev / perf only: the Solo read-out's Near Parcels (unit dirs, collected flag) for smoke tests that walk there.
            win.__mcParcels = () => {
              const src = nearSource;
              if (src === null) return [];
              const out: { x: number; y: number; z: number; collected: boolean }[] = [];
              for (let k = 0; k < src.nearParcelCount; k++) {
                const d = { x: 0, y: 0, z: 0 };
                const collected = src.nearParcel(k, d);
                out.push({ ...d, collected });
              }
              return out;
            };
          }
          interactionPump.writer = new InteractionWriter({
            store,
            moonRadiusM,
            stations,
            samplePos: (out) => {
              if (gameplay.stats.posedFrames === 0) return false;
              out[0] = feet[0]!;
              out[1] = feet[1]!;
              out[2] = feet[2]!;
              return true;
            },
          });
        })
        .catch((error: unknown) => boundary.report("HUD interaction prompt", error));
    }
    // Rebinding: the real input binding table (stored rebind first; a corrupt one is reported and ignored).
    let controls: ReturnType<typeof createControlsPort> | undefined;
    let plotCardMode: PlotCardMode = "toggle";
    if (gameplay !== null) {
      const inputSettings = applyInputSettings({
        input: gameplay.input,
        storage: safeLocalStorage(win),
        storedBindings: settings.loadBindings(),
        saveBindings: (t) => settings.saveBindings(t),
        report: (source, error) => boundary.report(source, error),
      });
      plotCardMode = inputSettings.plotCardMode;
      controls = createControlsPort({
        input: gameplay.input,
        initial: inputSettings.initial,
        save: (t) => settings.saveBindings(t),
      });
    }
    // Suit panel intents tap the same lampCycle / ballast buttons the keys use (the sim owns the switches).
    const tapButton = gameplay !== null ? createButtonTap(gameplay.input, SUIT_TAP_CODES) : () => false;
    const suitIntents = createSuitIntents({ store, tap: tapButton });
    disposers.push(() => suitIntents.dispose());
    // Earth-feel Comfort: persisted choice applied to every published local host (and live from Settings).
    const comfortStorage = safeLocalStorage(win);
    let comfortOn = readComfort(win.location.search, comfortStorage);
    disposers.push(followComfort(roomHost, () => comfortOn));
    // Stable delegate: TravelUi needs the UiModule, which needs this port first.
    let travelUi: TravelUi | null = null;
    const travelPort: TravelIntentPort = {
      relayTeleport: (outpostId) => travelUi?.relayTeleport(outpostId),
      outpostRecall: () => travelUi?.outpostRecall(),
      cancelTravel: () => travelUi?.cancelTravel(),
    };
    const motorPoolHandle = createMotorPoolHandle();
    const equipmentHandle = createEquipmentHandle();
    const buildingHandle = createBuildingHandle();
    // W10 social / W11 meta intents: sim-local ones ride RoomHost.sendIntent. `sendSession` (quick_chat, ping_marker, roles,
    // vote_kick) and `resolvePing` have no client path yet, so those calls are dropped (see social-meta-ports.ts).
    const sessionSend = createSocialSessionSend({ room: () => online.current });
    const resolvePing = createPingResolver({
      aim: () => gameplay?.rig.aim ?? null,
      grid: () => dustView?.grid ?? null,
    });
    const socialMetaPorts = createSocialMetaPorts({
      send: (intent) => roomHost.current?.sendIntent(intent),
      sendSession: sessionSend.sendSession,
      sendKick: sessionSend.sendKick,
      resolvePing,
      newRequestId: () => win.crypto.randomUUID(),
    });
    // Title screen (the game launch only): the Solo host waits for the player's choice. `titleActions` is bound below,
    // where the Solo host lives. "New game" blanks the Solo identity and reloads with an autostart flag, so that boot
    // skips the title and starts a fresh Contract at once.
    const soloKeyStore: KeyValueStore | null = terrainGame
      ? prefixedStore(safeLocalStorage(win), TERRAIN_GAME_STORAGE_PREFIX)
      : safeLocalStorage(win);
    const titleAutostart = takeTitleAutostart(win);
    const titleStore =
      gameplay !== null && wantsTitleScreen(win.location.search, win.navigator.webdriver === true)
        ? createTitleStore({ open: !titleAutostart, hasSave: hasSoloIdentity(soloKeyStore) })
        : null;
    const titleActions = {
      playSolo: (): void => undefined,
      quitToTitle: (): Promise<void> => Promise.resolve(),
    };
    const titleHandle: TitleHandle | null =
      titleStore === null
        ? null
        : {
            store: titleStore,
            port: {
              version: GAME_VERSION,
              playSolo: () => titleActions.playSolo(),
              quitToTitle: () => titleActions.quitToTitle(),
              newGame: () => {
                forgetSoloIdentity(soloKeyStore);
                try {
                  win.sessionStorage.setItem(TITLE_AUTOSTART_KEY, "solo");
                } catch {
                  // sessionStorage blocked: the reload shows the title, and Play starts the fresh Contract.
                }
                win.location.reload();
              },
            },
          };
    const uiModule = new UiModule<ClientServices>({
      ...(titleHandle === null ? {} : { title: titleHandle }),
      social: socialMetaPorts.social,
      meta: socialMetaPorts.meta,
      motorPool: motorPoolHandle.port,
      equipment: equipmentHandle.port,
      build: buildingHandle.port,
      suit: suitIntents,
      travel: travelPort,
      store: withHudPump(store, hudWriter, interactionPump),
      win,
      search: win.location.search,
      online: onlinePort,
      // Stable lazy delegate: the hooks are installed once checkpoint sync is up (absent: "unavailable").
      handoff: {
        openToFriends: async () => (await onlineHooks.openToFriends?.()) ?? { ok: false, why: "unavailable" },
        returnToSolo: async () => (await onlineHooks.returnToSolo?.()) ?? { ok: false, why: "unavailable" },
      },
      intents: createUiIntents({
        store,
        purchase: (itemId, priceLm) => purchasePort.purchase(itemId, priceLm),
        quality: { setPreset: (preset, source) => services.get("quality").setPreset(preset, source) },
        saveQuality: (preset) => settings.saveQuality(preset),
        ...(resolutionSelectable
          ? {
              fullResolution: {
                get: () => fullResolution,
                set: (on: boolean) => {
                  fullResolution = on;
                  render.setDynamicResolution(!on);
                  if (on) render.setRenderScale(1);
                  settings.saveFullResolution(on);
                },
              },
              dynresPreference: {
                get: () => render.dynresPreference,
                set: (preference: DynresPreference) => {
                  render.setDynresPreference(preference);
                  settings.saveDynresPreference(preference);
                },
              },
            }
          : {}),
        trackRequisition: (itemId) => interactionPump.shine?.trackItem(itemId),
        comfort: {
          get: () => comfortOn,
          set: (on) => {
            comfortOn = on;
            try {
              comfortStorage?.setItem(COMFORT_STORAGE_KEY, on ? "1" : "0");
            } catch (error) {
              boundary.report("settings save", error);
            }
            const host = roomHost.current as { kind: string; setComfort?: (on: boolean) => void } | null;
            if (host !== null && host.kind === "local") host.setComfort?.(on);
          },
        },
        ...(gameplay !== null
          ? {
              setPlotCardMode: (mode: PlotCardMode) => {
                if (!choosePlotCardMode(gameplay.input, safeLocalStorage(win), mode))
                  boundary.report("settings save", new Error("Plot Card mode could not be saved"));
              },
            }
          : {}),
      }),
      plotCardMode,
      ...(controls !== undefined ? { controls } : {}),
    });
    // Refusal notices of social / meta intents, the local slot and the roster / chat / ping keys.
    // Survey Globe source (M4-10): cached per grid; plot states come from the Solo main-thread dust view (online hosts
    // report unknown, so the Globe shows sites without coverage there). Called once per Globe build, never per frame.
    let globeSrc: SurveyGlobeSource | null = null;
    let globeStates: Uint8Array | null = null;
    const globeRow = { id: "", x: 0, y: 0, z: 0, visited: false };
    const globeSourceNow = (): SurveyGlobeSource | null => {
      const view = dustView;
      const rules = travelRules;
      const sites = globeSites;
      const gp = gameplay;
      if (view === null || rules === null || sites === null || gp === null) return null;
      globeStates = roomHost.current?.kind === "local" ? view.ledger.state : null;
      if (globeSrc !== null && globeSrc.grid === view.grid && globeSrc.sites === sites) return globeSrc;
      const feet = gp.rig.feet;
      globeSrc = {
        grid: view.grid,
        moonRadiusM: rules.moonRadiusM,
        plotState: (id) => (globeStates === null ? -1 : (globeStates[id] ?? -1)),
        pos: (out) => {
          if (gp.stats.posedFrames === 0) return false;
          out.x = feet[0]!;
          out.y = feet[1]!;
          out.z = feet[2]!;
          return true;
        },
        sites,
        discovered: (outpostId) => {
          const src = nearSource;
          if (src === null) return false;
          const row = globeRow as { id: string; x: number; y: number; z: number; visited?: boolean };
          for (let k = 0; k < src.outpostCount; k++) {
            row.visited = false;
            if (src.outpost(k, row) && row.id === outpostId)
              return (globeRow as { visited?: boolean }).visited === true;
          }
          return false;
        },
        outpostHereM: rules.padRadiusM,
        relayHereM: globeRelayHereM,
        relayFeeLm: rules.relayFeeLm,
        relayWindupS: rules.relayWindupS,
      };
      return globeSrc;
    };
    disposers.push(
      installSocialMetaWiring({
        win,
        store,
        roomHost,
        handle: uiModule.socialMeta,
        social: socialMetaPorts.social,
        ownSlot: readoutSlot,
      }),
      installSocialMetaFeeds({ roomHost, handle: uiModule.socialMeta }),
      installProgressionWiring({
        win,
        ui: uiModule,
        store,
        roomHost,
        newRequestId: () => win.crypto.randomUUID(),
        ownSlot: readoutSlot,
      }),
      // Survey Punch List feed (2 Hz while the panel is open; Solo worker sample or the online dust-mirror build) and
      // the Survey Globe feed (2 Hz only while the Globe view shows; built from the main-thread Solo dust view).
      installSurveyWiring({
        roomHost,
        setSurveyReadout: (r) => uiModule.setSurveyReadout(r),
        isOpen: () => surveyStore.getState().open,
        globeSource: () => globeSourceNow(),
        setGlobeReadout: (r) => surveyStore.setGlobeReadout(r),
        globeVisible: () => surveyStore.globeVisible(),
      }),
      // Break Room UI (Puck Toss, Notice Board): intents and `puck_toss.*` / `notice.*` events.
      installBreakRoomWiring({
        roomHost,
        store: breakRoomStore,
        port: breakRoomPortHandle,
        newRequestId: () => win.crypto.randomUUID(),
        ownSlot: readoutSlot,
      }),
      // Beacon Run UI: intents, `beacon_run.*` events and (with a gameplay rig) the next-gate arrow.
      installBeaconRunWiring({
        roomHost,
        store: beaconRunStore,
        port: beaconRunPortHandle,
        newRequestId: () => win.crypto.randomUUID(),
        ownSlot: readoutSlot,
        ...(gameplay !== null
          ? {
              arrow: {
                beaconDir: (index: number, out: { x: number; y: number; z: number }) => {
                  const d = uiModule.progression.getState().readout.beaconDirs?.[index];
                  if (d == null) return false;
                  out.x = d[0];
                  out.y = d[1];
                  out.z = d[2];
                  return true;
                },
                samplePos: (out: { x: number; y: number; z: number }) => {
                  if (gameplay.stats.posedFrames === 0) return false;
                  out.x = gameplay.rig.feet[0]!;
                  out.y = gameplay.rig.feet[1]!;
                  out.z = gameplay.rig.feet[2]!;
                  return true;
                },
                bearing: simHeadingBearingDeg,
                headingDeg: () => (gameplay.input.yawRad * 180) / Math.PI,
              },
            }
          : {}),
      }),
    );
    disposers.push(installRadioWiring({ win, storage: safeLocalStorage(win) }));
    if (gameplay !== null) {
      const feet = gameplay.rig.feet;
      // Every render frame in use is right-handed (the worksite's plot frame since the W3-T05 mirror fix), so HUD
      // bearings and the compass heading are the sim's own.
      const bearing = simHeadingBearingDeg; // sim heading frame (pole-aware), not the +Y-north HUD helper
      const bridgeInput = gameplay.input;
      // Fresh spawn looks north, away from the outpost in flat Solo: turn the live look once toward the Assay Counter.
      interactionPump.facing = new InitialFacing({
        stations: () => markerStations,
        samplePos: (out) => {
          if (gameplay.stats.posedFrames === 0) return false;
          out.x = feet[0]!;
          out.y = feet[1]!;
          out.z = feet[2]!;
          return true;
        },
        bearing: simHeadingBearingDeg,
        getYaw: () => bridgeInput.yawRad,
        setYaw: (y) => {
          bridgeInput.yawRad = y;
        },
      });
      // A hand tool lands at most its reach ahead of the feet (Desk Duster 1.2 m), below a level first-person view: the
      // first press of the sweep button eases the view down until the contact point shows (sweep-look-assist.ts).
      // The rig aims (and encodes toolParam) against its own reach; feed it the equipped tool's (Desk Duster 1.2 m, not the
      // 2.2 m default), from the Holster slice whose slot 0 is the equipped tool.
      interactionPump.syncToolReach = () => {
        const h = store.getState().holster;
        const id = h.slots[h.active]?.toolId ?? null;
        const reach = id === null ? undefined : toolReachById.get(id);
        if (reach !== undefined && reach > 0 && gameplay.rig.toolReachM !== reach) gameplay.rig.toolReachM = reach;
      };
      interactionPump.sweepLook = new SweepLookAssist({
        onFoot: () => gameplay.rig.mode === "first" && !bridgeInput.driving,
        toolDown: () => (bridgeInput.heldButtons() & INPUT_BUTTON_MASK.toolPrimary) !== 0,
        getPitch: () => bridgeInput.pitchRad,
        setPitch: (p) => {
          bridgeInput.pitchRad = p;
        },
        reachM: () => gameplay.rig.toolReachM,
        eyeHeightM: () => gameplay.rig.settings.eyeHeightM,
        // Read per press: the render module registers the scene roots after this wiring runs.
        vfovDeg: () => (services.has("sceneRoots") ? services.get("sceneRoots").camera.fov : 60),
        reducedMotion: () => gameplay.rig.settings.reducedMotion,
      });
      interactionPump.parcels = new ParcelFeed({
        ui: uiModule,
        source: () => nearSource,
        samplePos: (out) => {
          if (gameplay.stats.posedFrames === 0) return false;
          out.x = feet[0]!;
          out.y = feet[1]!;
          out.z = feet[2]!;
          return true;
        },
        bearing,
      });
      // Break Room chips only within the pad reach (Solo read-out outposts + avatar position).
      interactionPump.breakRoomNear = new BreakRoomProximityFeed({
        store: breakRoomStore,
        source: () => nearSource,
        samplePos: (out) => {
          if (gameplay.stats.posedFrames === 0) return false;
          out.x = feet[0]!;
          out.y = feet[1]!;
          out.z = feet[2]!;
          return true;
        },
        moonRadiusM: () => breakRoomMoonRadiusM,
        reachM: () => breakRoomReachM,
      });
      // W9: Shine crew split, Spot Check (= key) and Next Requisition tracking (0 key) from the Solo worker read-outs.
      const shineFeed = new ShineFeed({
        win,
        store,
        host: () => roomHost.current,
        samplePos: (out) => {
          if (gameplay.stats.posedFrames === 0) return false;
          out.x = feet[0]!;
          out.y = feet[1]!;
          out.z = feet[2]!;
          return true;
        },
        bearing,
        yawRad: () => bridgeInput.yawRad,
        ownSlot: readoutSlot,
        finisherCertified: () => socialMetaOf(roomHost.current)?.finisherCertified === true,
      });
      interactionPump.shine = shineFeed;
      disposers.push(() => shineFeed.dispose());
      // Work Front flag on the compass track: the tagged Flare Beacon's direction rides the progression read-out (Solo worker
      // sample or the online `progression_state.beaconDirs`).
      interactionPump.workFront = new WorkFrontMarkerFeed({
        progression: uiModule.progression,
        setMarkerBearing: (id, deg) => uiModule.setMarkerBearing(id, deg),
        beaconDir: (index, out) => {
          const d = uiModule.progression.getState().readout.beaconDirs?.[index];
          if (d == null) return false;
          out.x = d[0];
          out.y = d[1];
          out.z = d[2];
          return true;
        },
        samplePos: (out) => {
          if (gameplay.stats.posedFrames === 0) return false;
          out.x = feet[0]!;
          out.y = feet[1]!;
          out.z = feet[2]!;
          return true;
        },
        bearing,
      });
      createMarkers = (moonRadiusM) =>
        new ObjectiveMarkers({
          store,
          setMarkerBearing: (id, deg) => uiModule.setMarkerBearing(id, deg),
          step: () => (onboarding.inductionComplete ? null : onboarding.currentStepId),
          source: () => nearSource,
          stations: () => markerStations,
          samplePos: (out) => {
            if (gameplay.stats.posedFrames === 0) return false;
            out.x = feet[0]!;
            out.y = feet[1]!;
            out.z = feet[2]!;
            return true;
          },
          bearing,
          moonRadiusM,
        });
      // H opens / closes the DOT Handbook (keyboard + mouse).
      disposers.push(installHandbookKey({ win, store }));
      // Lowlight Visor (N; default off) and world travel keys (F4 Relay Pad, U Outpost Recall) with the compass outposts.
      disposers.push(installVisorControl({ win, store, cycleLamp: () => void tapButton("lampCycle") }));
      // Travel panel (T when not seated), feed <= 15 Hz from the interaction pump, intents to the host.
      const seatedNow = (): boolean => gameplay.drive.isActive || gameplay.drive.engaged;
      travelUi = new TravelUi({
        win,
        ui: uiModule,
        store,
        roomHost,
        source: () => nearSource,
        samplePos: (out) => {
          if (gameplay.stats.posedFrames === 0) return false;
          out[0] = feet[0]!;
          out[1] = feet[1]!;
          out[2] = feet[2]!;
          return true;
        },
        inVehicle: seatedNow,
        ownSlot: readoutSlot,
        newRequestId: () => win.crypto.randomUUID(),
        rules: () => travelRules,
        // Survey Point scan progress (Solo read-out feed) and its audio tick.
        scanProgress: () => {
          const src = nearSource as { readonly surveyScan01?: number } | null;
          return src?.surveyScan01 ?? -1;
        },
        onScanTick: (progress01) => audio?.surveyScanTick(progress01),
      });
      interactionPump.travelUi = travelUi;
      const travelUiRef = travelUi;
      disposers.push(() => travelUiRef.dispose());
      const travel = new WorldTravel({
        win,
        store,
        source: () => nearSource,
        host: () => roomHost.current,
        setOutposts: (list) => readoutWriter.setOutposts(list),
        samplePos: (out) => {
          if (gameplay.stats.posedFrames === 0) return false;
          out[0] = feet[0]!;
          out[1] = feet[1]!;
          out[2] = feet[2]!;
          return true;
        },
        newRequestId: () => win.crypto.randomUUID(),
        recallActive: () => travelUiRef.recallActive,
      });
      interactionPump.travel = travel;
      disposers.push(() => travel.dispose());
      interactionPump.bridge = new UiFrameBridge({
        store,
        ui: uiModule,
        input: bridgeInput,
        station: () => interactionPump.writer?.currentKind ?? null,
        onInspect: (on) => {
          readoutWriter.setInspecting(on);
          readoutLink.setInspecting(on);
          if (on) onboarding.plotCardOpened();
        },
      });
    }
    // Authored station hardware is a cold gameplay chunk; captures without player input keep their own scenes.
    const outpostMapper = terrainGame ? MOON_CENTRED_MAPPER : worksiteMapper;
    const presentedVisuals =
      gameLaunch && gameplay !== null && outpostMapper !== null
        ? await Promise.all([import("./outpost"), import("@moon-cleanup/game-data")])
            .then(([outpost, data]) =>
              outpost.withOutpost(
                visuals,
                outpostMapper,
                data.loadGameData().world.moonRadiusM,
                !terrainGame,
                (source, error) => boundary.report(source, error),
              ),
            )
            .catch((error: unknown) => {
              boundary.report("Outpost Boreal presentation", error);
              return visuals;
            })
        : visuals;
    const registered = new Map<ClientModuleId, ClientModule<ClientServices>>([
      ["render", render],
      [
        "visuals",
        // Hop Pack plumes (flat worksite only, like the moments): own jump / spent charge -> burst, landing -> puff.
        // Micrometeor showers (M4-21): sky streaks, decorative impacts and far-off thumps, same flat-worksite port.
        momentsPort !== null && momentsPort !== undefined
          ? withMeteorShower(
              withHopPlumes(presentedVisuals, { avatar: momentsPort.avatar, ownSlot: momentsPort.ownSlot, store }),
              {
                avatar: momentsPort.avatar,
                ownSlot: momentsPort.ownSlot,
                host: () => roomHost.current,
                reducedMotion: () => gameplay?.rig.settings.reducedMotion ?? false,
                audio: () => audio,
              },
            )
          : presentedVisuals,
      ],
      ["animation", avatarModule ?? animation],
      ["net", netModule],
      ["ui", uiModule],
    ]);
    // Photo mode (M3-W2-T02): free camera + native-DPR capture. Wraps the animation / ui slots in `registered`; Solo may pause.
    const photoSim = (): { pause?: () => void; resume?: () => void } | null =>
      online.current === null
        ? (roomHost.current as unknown as { pause?: () => void; resume?: () => void } | null)
        : null;
    installPhotoMode({
      registered,
      win,
      stage,
      toggleKey: PHOTO_MODE_KEY,
      setInputSuspended: gameplay !== null ? (on) => gameplay.input.setSuspended(on) : null,
      canEnter: () => {
        const { menus, shift } = store.getState();
        return menus.open === null && menus.modal === null && shift.ready;
      },
      sim: {
        isSolo: () => photoSim() !== null,
        pause: () => photoSim()?.pause?.(),
        resume: () => photoSim()?.resume?.(),
      },
      photoPort: uiModule.photoPort,
    });
    // Title screen backdrop: a slow orbit of the player's spot (the outpost on a first visit) while the title is open.
    if (titleHandle !== null && gameplay !== null && outpostMapper !== null && dustView !== null) {
      const orbitRadiusM = dustView.grid.params.radiusM;
      installTitleOrbit(registered, {
        active: () => titleHandle.store.getState().open,
        focus: () => (gameplay.stats.posedFrames > 0 ? gameplay.rig.feet : null),
        fallbackFocus: [
          GAME_SITE_DIRECTION.x * orbitRadiusM,
          GAME_SITE_DIRECTION.y * orbitRadiusM,
          GAME_SITE_DIRECTION.z * orbitRadiusM,
        ],
        mapper: outpostMapper,
        moonRadiusM: orbitRadiusM,
        ground: sharedGround,
        reducedMotion: () => gameplay.rig.settings.reducedMotion,
      });
    }
    // Audio: synthesis runs in a Worker. The AudioContext is built suspended during boot (below, before the frame loop
    // starts) because its construction blocks the main thread for ~300 ms on some machines; the first gesture then only
    // calls resume() (about 0.4 ms). The module's own idle hook and gesture path stay as fallbacks.
    const audio = wantsAudio(win.location.search) ? new AudioModule<ClientServices>({ env: browserEnv(win) }) : null;
    if (audio === null && momentsPort !== null) {
      // Audio off (`?audio=0`) still needs the sim events on the bus for the juicy moments (Stamp, pour, Railshot).
      const momentsBridge = new AudioBridge(events, readoutSlot);
      momentsBridge.follow(roomHost);
      disposers.push(() => momentsBridge.dispose());
      // The avatar emitter also publishes footfalls / hops / landings for the plumes' dust (no audio listener needed).
      if (avatarModule !== null) avatarModule.feed.audio = new AvatarAudioEmitter(events, readoutSlot);
    }
    if (audio !== null) {
      const audioBridge = new AudioBridge(events, readoutSlot, {
        room: () => online.current, // other players' Trundles (null in solo)
        listener: () => gameplay?.rig ?? null,
      });
      audioBridge.follow(roomHost);
      // Own footsteps / jump / landing from the predicted state (the sim emits none); Solo avatar feed only.
      if (avatarModule !== null) avatarModule.feed.audio = new AvatarAudioEmitter(events, readoutSlot);
      // Hop burst / landing, Ballast and Visor switch cues (the Vehicle Horn has no key yet).
      disposers.push(installSuitAudio({ bus: events, store, audio, ownSlot: readoutSlot }));
      registered.set("audio", {
        id: "audio",
        init: (ctx) => audio.init(ctx),
        update: (frame) => {
          audioBridge.pump(frame.time * 1000);
          audio.update(frame);
        },
        dispose: () => {
          audioBridge.dispose();
          audio.dispose();
        },
      });
    }
    // Vehicle kits (Skiff, Carryall, Bulldust, Behemoth): loaded in the background, cached for the kit presenter below.
    let robotPresenter: RobotPresenter | null = null;
    let productionPresenter: ProductionPresenter | null = null;
    let buildingPresenter: BuildingPresenter | null = null;
    let buildingCatalogue: BuildingCatalogue | null = null;
    let buildingStep: ((dt: number, time: number) => void) | null = null;
    let vehicleKits: VehicleKitLibrary | undefined;
    if (gameplay !== null) {
      // Settings > Reduce motion (or the OS setting) also calms the on-foot camera: no bob, landing dip, kick or glide.
      const sysReduced = (): boolean =>
        typeof win.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches;
      let lastReduce = store.getState().settings.reduceMotion;
      gameplay.setReducedMotion(lastReduce || sysReduced());
      disposers.push(
        store.subscribe(() => {
          const on = store.getState().settings.reduceMotion;
          if (on === lastReduce) return;
          lastReduce = on;
          gameplay.setReducedMotion(on || sysReduced());
        }),
      );
      // Own Trundle (M1-W7-T02): cold chunk wrapping gameplay; a failed load keeps plain gameplay.
      const worldChunk = import("./world-presenters");
      const trundle = outpostMapper !== null && gameLaunch ? await import("./trundle-wiring").catch(() => null) : null;
      if (trundle !== null && outpostMapper !== null && dustFeed?.marks != null)
        marksVehicle = trundle.createTrundleMarksVehicle(
          trundle.createTrundleSource(gameplay, () => roomHost.current),
          outpostMapper,
        );
      const withTrundled =
        trundle !== null && outpostMapper !== null
          ? trundle.withTrundle(gameplay, outpostMapper, () => roomHost.current, {
              room: () => online.current, // other players' Trundles (null in solo)
              ownSlot: readoutSlot,
            })
          : gameplay;
      // Vehicle kits, robots, logistics / production and building views (heavy vfx): one cold chunk, awaited here so every
      // view exists before the first frame and the renderer warm-up still covers it.
      let gameplayModule: ClientModule<ClientServices> = withTrundled;
      if (gameLaunch && outpostMapper !== null) {
        const gameDataPkg = await import("@moon-cleanup/game-data");
        buildingCatalogue = createBuildingCatalogue(gameDataPkg.loadGameData(), gameDataPkg.DISPLAY_NAMES);
        const world = (await worldChunk).createWorldPresenters({
          gameplay,
          withTrundled,
          mapper: outpostMapper,
          host: () => roomHost.current,
          online: () => online.current,
          readoutSlot,
          report: (source, error) => boundary.report(source, error),
          audio,
          onGateLoad: setGateLoad,
          building: { pieceIds: buildingCatalogue.pieceIds, finishIds: buildingCatalogue.finishIds },
          buildingStep: (dt, time) => buildingStep?.(dt, time),
        });
        robotPresenter = world.robot;
        productionPresenter = world.production;
        buildingPresenter = world.building;
        vehicleKits = world.vehicleKits;
        disposers.push(() => world.vehicleKits.dispose());
        gameplayModule = world.module;
      }
      registered.set("gameplay", gameplayModule);
    }
    // Roost / Nest Equipment Card (Y): ground / re-site / Uplink / Plover upgrade intents, refusal notices.
    if (robotPresenter !== null)
      disposers.push(
        installRobotCard({
          win,
          doc,
          parent: doc.body,
          store,
          roomHost,
          presenter: robotPresenter,
          newRequestId: () => win.crypto.randomUUID(),
        }),
      );
    // Logistics events onto the bus, refusal / Railshot / Gate-overload notices, Railshot launch cue.
    disposers.push(installLogisticsWiring({ store, bus: events, roomHost, audio }));
    // Production / power events onto the bus, refusal / hand-feed / no-power / Remote Assay notices and cues.
    disposers.push(
      installProductionWiring({ store, bus: events, roomHost, audio, presenter: () => productionPresenter }),
    );
    // Machine / power status card (]): switch on / off, pour a Dust Cell, Remote Assay uplink intents.
    if (productionPresenter !== null)
      disposers.push(
        installMachineCard({
          win,
          doc,
          parent: doc.body,
          store,
          roomHost,
          near: () => productionPresenter?.near ?? null,
          newRequestId: () => win.crypto.randomUUID(),
        }),
      );
    // Vehicle events onto the bus, K / I / Z keys, call-out and refusal notices, horn and hopper-unload audio.
    disposers.push(
      installVehicleWiring({
        win,
        store,
        bus: events,
        roomHost,
        ownSlot: readoutSlot,
        newRequestId: () => win.crypto.randomUUID(),
        audio,
        setCameraSteady: (steady) => {
          const g = followAvatar.gameplay;
          if (g !== null) g.drive.camera.settings.steady = steady;
        },
        setDriverMults: (speedMult, boostCapMult) =>
          followAvatar.gameplay?.seated.setDriverMults(speedMult, boostCapMult),
      }),
    );
    // Equipment Tuning panel: tree readout from the shift state, quotes, purchase routing (opener is the dock button).
    equipmentWiring = installEquipmentWiring({
      win,
      store: uiModule.equipmentStore,
      roomHost,
      handle: equipmentHandle,
      purchase: (itemId, priceLm) => purchasePort.purchase(itemId, priceLm),
      mySlot: readoutSlot,
    });
    equipmentWiring.setToolIds(equipmentToolIds);
    equipmentWiring.setQuote(equipmentQuote);
    disposers.push(() => equipmentWiring?.dispose());
    // Motor Pool panel (P): rows from the Solo read-outs, buy / call out / send home intents.
    disposers.push(
      installMotorPoolUi({
        win,
        ui: uiModule,
        store,
        roomHost,
        purchase: (itemId, priceLm) => purchasePort.purchase(itemId, priceLm),
        newRequestId: () => win.crypto.randomUUID(),
        handle: motorPoolHandle,
      }),
    );
    // Assembly Gun: palette feed, ghost preview, place / reclaim intents, rotate / snap / browse keys, refusal notices.
    if (gameplay !== null && buildingPresenter !== null && buildingCatalogue !== null) {
      const building = installBuildingWiring({
        win,
        ui: uiModule,
        store,
        roomHost,
        gameplay,
        presenter: buildingPresenter,
        catalogue: buildingCatalogue,
        handle: buildingHandle,
        newRequestId: () => win.crypto.randomUUID(),
      });
      buildingStep = building.step;
      disposers.push(building.dispose);
    }
    if (perfEnabled) {
      registered.set("debug", new DebugModule({ getLoop: () => loop, win, doc, startVisible: perfHudVisible }));
    } else if (trackTimestamp) {
      // Production: no HUD, no window hooks, no overlays; only the sparse GPU-timing feed for dynamic resolution. It takes
      // the (otherwise empty) last frame slot, after render has presented the frame. Without timestamp-query support it
      // is a no-op and dynres steers on the frame interval.
      registered.set("debug", new GpuTimingModule());
    }

    // Fixed order; modules without an implementation yet (terrain) or not enabled (gameplay, audio) are skipped;
    // debug (when enabled) is always last.
    const ordered = CLIENT_MODULE_IDS.flatMap((id) => {
      const module = registered.get(id);
      return module === undefined ? [] : [module];
    });

    const ctx: ModuleContext<ClientServices> = { services, events };
    for (const module of ordered) {
      disposers.push(() => module.dispose());
      try {
        await module.init(ctx);
        if (module.id === "render") {
          applyIntegratedGpuDefault(services.get("quality"), renderUrl.preset !== null);
          // A preset the player chose in Settings wins over the detected default (not over an explicit `?preset=`).
          const savedQuality = settings.loadQuality();
          if (savedQuality !== null && renderUrl.preset === null)
            services.get("quality").setPreset(savedQuality, "user");
        }
      } catch (error) {
        if (error instanceof RenderUnsupportedError) boundary.showUnsupported(error);
        else boundary.showFatal(`module "${module.id}" init`, error);
        throw error;
      }
    }
    for (const key of REQUIRED_SERVICES) {
      if (!services.has(key)) throw new Error(`composition root: service "${key}" was not registered by any module`);
    }

    // Loading phase: build the suspended AudioContext (and start the cue Worker) before the first frame and before any
    // gameplay input can arrive, so the construction stall never lands in play. Failure (no Web Audio) leaves the
    // module's gesture path to retry; the game then runs silent.
    audio?.prepare();

    const quality = services.get("quality");
    disposers.push(render.onFatal((error) => boundary.showFatal("renderer", error)));
    const frameLoop = new FrameLoop<ClientServices>({
      modules: ordered,
      scheduler: render.scheduler,
      getQuality: () => quality.current,
      viewport: render.viewportSource,
      onError: (step, error) => boundary.report(`frame step "${step}"`, error),
    });
    loop = frameLoop;
    disposers.push(() => frameLoop.dispose());
    frameLoop.start();

    // Solo LocalRoom (ADR-0031): started after the loop so the first frame never waits for it; the sim runs in its own
    // Worker, so the render thread sees only message handling. Harness lanes (look-dev, bench, capture) skip it.
    if (wantsSoloHost(win.location.search)) {
      const storage: KeyValueStore | null = (() => {
        try {
          return win.localStorage;
        } catch {
          return null; // storage blocked by the browser: ephemeral Contract identity
        }
      })();
      const random = (bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => win.crypto.getRandomValues(bytes);
      const onProblem = (source: string, error: unknown): void => boundary.report(source, error);
      if (!gameLaunch && dustView !== null && simHostModule !== null) {
        // Dust scene: its own Contract (never the player's), spawn on the scene's site, the ledger view follows the
        // host, and a scripted sweeper holds the tool (`&bot=0`: no sweeper, the moon only shows restored dust).
        const view = dustView;
        const loaded = simHostModule;
        const sweepers: DustSceneSweeper[] = [];
        const solo = startSoloHost<LocalRoomHostImpl>({
          publisher: roomHost,
          identity: loadSoloIdentity(prefixedStore(storage, DUST_SCENE_STORAGE_PREFIX), Date.now(), random),
          onProblem,
          load: () => Promise.resolve(loaded),
          hostOverrides: dustSceneHostOptions(view, DUST_SCENE_SITE),
          onHost: (host) => {
            view.attach(host);
            const sweeper = new DustSceneSweeper(host);
            sweepers.push(sweeper);
            if (new URLSearchParams(win.location.search).get("bot") !== "0") sweeper.start();
            if (perfEnabled) installDustFeedHooks(win, host, view, sweeper);
          },
        });
        disposers.push(() => {
          for (const s of sweepers) s.stop();
          view.detach();
          void solo.stop();
        });
      } else {
        const identity = loadSoloIdentity(
          terrainGame ? prefixedStore(storage, TERRAIN_GAME_STORAGE_PREFIX) : storage,
          Date.now(),
          random,
        );
        const solo: { handle: SoloHostHandle | null } = { handle: null };
        // Game launch: the worksite's ledger view follows the player's own host (and a host restarted by save sync).
        const gameView = gameLaunch ? dustView : null;
        if (gameView !== null) disposers.push(() => gameView.detach());
        const startHost = (): void => {
          solo.handle = startSoloHost({
            publisher: roomHost,
            identity,
            onProblem,
            load: () => import("../sim-host"),
            ...(gameView !== null ? { onHost: (host: LocalRoomHostImpl) => gameView.attach(host) } : {}),
            // `save.checkpointed` / `save.restored` / `save.storage_warning` reach the bus (checkpoint sync listens).
            hostOverrides: {
              ...(terrainAsset === null ? {} : terrainHostOptions(terrainAsset)),
              onSaveEvent: saveEventForwarder(events),
              // Dev / perf only: `?lm=500` starts a fresh Solo game with that wallet (smoke tests buy at the Desk).
              ...devWallet(devTools, win.location.search),
            },
          });
        };
        // Play / Clock In waits (at most 10 s, with a subtle "Preparing..." note) for the pipeline warm-up, so starting
        // inside that window does not hitch. Other input is unaffected; the loop is already running. With a title screen
        // the wait starts when the player picks Solo (the warm-up has usually finished behind the title by then).
        let hostCancelled = false;
        // The player is in the Solo shift (picked Solo, or there is no title): restarts by save sync are allowed.
        let soloActive = false;
        let playGate: ReturnType<typeof waitForPlayGate> | null = null;
        const beginSolo = (): void => {
          if (soloActive || hostCancelled) return;
          soloActive = true;
          const gate = waitForPlayGate({ ready: render.whenPipelinesReady(), host: doc });
          playGate = gate;
          void gate.done.then(() => {
            if (!hostCancelled && soloActive && playGate === gate) startHost();
          });
        };
        disposers.push(() => {
          hostCancelled = true;
          playGate?.cancel();
          void solo.handle?.stop();
        });
        if (titleStore === null || !titleStore.getState().open) beginSolo();
        if (titleStore !== null) {
          const title = titleStore;
          titleActions.playSolo = () => {
            title.hide();
            beginSolo();
          };
          // Quit to title: leave an online room, save and stop the Solo shift (final checkpoint), then show the title.
          titleActions.quitToTitle = async () => {
            if (title.getState().leaving) return;
            title.setLeaving(true);
            const wasSolo = soloActive;
            try {
              if (online.current !== null) onlineHooks.close();
              soloActive = false;
              playGate?.cancel();
              playGate = null;
              const handle = solo.handle;
              solo.handle = null;
              await (handle?.stop() ?? Promise.resolve());
            } catch (error) {
              onProblem("quit to title", error);
            } finally {
              if (wasSolo) title.setHasSave(true);
              store.dispatch({ type: "menus.closeAll" });
              if (doc.pointerLockElement !== null) doc.exitPointerLock();
              title.show();
            }
          };
          // An online room that ends with no Solo shift behind it (left, lost, kicked) returns the player to the title.
          disposers.push(
            roomHost.onChange((host) => {
              const t = title.getState();
              if (host === null && !soloActive && !t.open && !t.leaving) title.show();
            }),
          );
        }
        // Background checkpoint sync (and its guest sign-in POST) only when a game server is configured for this build
        // (VITE_SERVER_HTTP_URL), or forced with `?sync=1`: a local/preview build without a server makes no request.
        // It never blocks boot or solo input: lazy chunks, network failures back off 30 s -> 5 min, nothing is thrown.
        if (
          !terrainGame &&
          wantsCheckpointSync(win.location.search, import.meta.env["VITE_SERVER_HTTP_URL"] as string | undefined)
        )
          startCheckpointSync({
            win,
            config,
            events,
            store,
            identity,
            solo,
            // A restore (stop, install, start) while the title is up only installs: Continue boots the installed copy.
            startHost: () => {
              if (soloActive) startHost();
            },
            onProblem,
            disposers,
            loadGuestAuth,
            // Open to friends / Return to solo (M1-W8-T07): built on first use (lazy chunk), needs the sync controller.
            onSync: (sync) => {
              let handoff: Promise<import("../net/solo-handoff").SoloHandoff> | null = null;
              const get = (): Promise<import("../net/solo-handoff").SoloHandoff> =>
                (handoff ??= import("../net/solo-handoff").then((m) =>
                  m.createSoloHandoff({
                    httpUrl: config.httpUrl,
                    contractId: () => identity.contractId,
                    localHost: () => {
                      const h = roomHost.current;
                      return h !== null && h.kind === "local"
                        ? (h as import("@moon-cleanup/shared").LocalRoomHost)
                        : null;
                    },
                    flush: (id) => sync.flush(id, "handoff"),
                    restoreFromServer: (id) => sync.restoreFromServer(id),
                    accessToken: async (force) => (await loadGuestAuth()).getAccessToken(force),
                    openRoom: (id, token) => {
                      netModule.wakeForOnline();
                      return onlineHooks.open(id, token);
                    },
                    room: () => online.current?.handoffPort() ?? null,
                    closeRoom: () => onlineHooks.close(),
                    onProblem,
                  }),
                ));
              onlineHooks.openToFriends = async () => (await get()).openToFriends();
              onlineHooks.returnToSolo = async () => {
                // Back to this device's Solo shift: the restore's host start must run even if the room began at the title.
                const before = soloActive;
                soloActive = true;
                titleStore?.hide();
                const result = await (await get()).returnToSolo();
                if (!result.ok) soloActive = before;
                return result;
              };
            },
          });
      }
    }

    // Dev / `?perf=1` only: join a remote room from the console (`__mcOnline.open(contractId, accessToken)`). Production
    // installs no console hook; solo never loads the online chunk.
    // DEV server only (`import.meta.env.DEV` is a build-time constant, so a production build drops this branch and the
    // chunk): `window.__mcCapture` for QA screenshots (cleaned disc, driven Trundle). Needs `?perf=1`.
    if (import.meta.env.DEV && perfEnabled && gameplay !== null) {
      const g = gameplay;
      (win as unknown as { __mcUiStore?: unknown }).__mcUiStore = store; // DEV only: HUD layout captures push notices
      void import("./dev-capture-hooks")
        .then((m) => {
          disposers.push(
            m.installCaptureHooks({
              win,
              roomHost,
              gameplay: g,
              purchase: (itemId, priceLm) => purchasePort.purchase(itemId, priceLm),
              newRequestId: () => win.crypto.randomUUID(),
            }),
          );
        })
        .catch((error: unknown) => boundary.report("dev capture hooks", error));
    }
    if (perfEnabled) {
      win.__mcOnline = onlineHooks;
      disposers.push(() => {
        delete win.__mcOnline;
      });
    }

    // `__mcReady` (harnesses, fast clickers) means "the first stable frame": outside capture mode that waits for the pipeline
    // warm-up too (<= 10 s, never rejects), so an immediate Clock In / walk does not meet the shader-compile stall.
    // Capture mode keeps its fixed-step warm-up untouched.
    await installHarnessHooks(win, {
      loop: frameLoop,
      renderer: render,
      quality,
      capture: renderUrl.capture,
      ...(renderUrl.capture
        ? {}
        : { alsoReady: () => waitForPlayGate({ ready: render.whenPipelinesReady(), host: null }).done }),
    });
    return vehicleKits === undefined ? { boundary, dispose } : { boundary, dispose, vehicleKits };
  } catch (error) {
    // Unsupported / fatal screens were already shown for module init; anything else (config, wiring) is shown here.
    if (doc.documentElement.dataset["mcError"] === undefined) boundary.showFatal("boot", error);
    else console.error("[app] boot failed:", describeError(error));
    dispose();
    throw error;
  }
}

export { wantsCheckpointSync, wantsPlayerInput };

/** The tab's guest account (net/guest-auth, lazy chunk). */
type GuestAuthInstance = ReturnType<typeof import("../net/guest-auth").createGuestAuth>;

/** Reads and clears the "New game" autostart flag (sessionStorage); true: start Solo at once, without the title. */
function takeTitleAutostart(win: Window): boolean {
  try {
    const value = win.sessionStorage.getItem(TITLE_AUTOSTART_KEY);
    if (value !== null) win.sessionStorage.removeItem(TITLE_AUTOSTART_KEY);
    return value === "solo";
  } catch {
    return false;
  }
}

/** `localStorage`, or null when the browser blocks it (the account then lives for this tab only). */
function safeLocalStorage(win: Window): Storage | null {
  try {
    return win.localStorage;
  } catch {
    return null;
  }
}

/** Simulation tick rate of the Solo host (SIM_TICK_HZ); playtime in the save summary is derived from it. */
const SOLO_TICK_HZ = 20;
/** The Solo host's IndexedDB name (sim-host default `dbName`). */
const SOLO_DB_NAME = "moon-cleanup-solo";

interface CheckpointSyncDeps {
  readonly win: Window;
  readonly config: ReturnType<typeof readClientConfig>;
  readonly events: ReturnType<typeof createEventBus>;
  readonly store: ReturnType<typeof createUiStore>;
  readonly identity: SoloIdentity;
  readonly solo: { handle: SoloHostHandle | null };
  readonly startHost: () => void;
  readonly onProblem: (source: string, error: unknown) => void;
  readonly disposers: (() => void)[];
  /** The tab's shared guest account (also the online entry UI's). */
  readonly loadGuestAuth: () => Promise<GuestAuthInstance>;
  /** Called once with the started sync controller (Open to friends / Return to solo wiring). */
  readonly onSync?: (sync: import("../sync").SaveSync) => void;
}

/**
 * Background checkpoint sync of the Solo Contract (M1-W5-T08). Loaded after the host starts (dynamic chunks), never
 * on the first-frame path. Auth is a guest account (M1-W4-T04b, `net/guest-auth`): the stored refresh token is
 * rotated, or a guest is created on first run; once signed in the queue is released with `notifyAuthChanged()`.
 * A sleeping or unreachable server just leaves the queue held (signed out) until the next boot.
 */
function startCheckpointSync(d: CheckpointSyncDeps): void {
  let disposed = false;
  let teardown: (() => void) | null = null;
  d.disposers.push(() => {
    disposed = true;
    teardown?.();
  });
  void (async () => {
    // Deep import on purpose: the net barrel would pull the room/protocol code into this solo background chunk.
    const [syncModule, hostModule, auth, gameData] = await Promise.all([
      import("../sync"),
      import("../sim-host"),
      d.loadGuestAuth(),
      import("@moon-cleanup/game-data"),
    ]);
    if (disposed) return;
    let opened: Promise<import("../sim-host").CheckpointStore> | null = null;
    const hostStore = (): Promise<import("../sim-host").CheckpointStore> =>
      (opened ??= hostModule.openCheckpointStore("auto", SOLO_DB_NAME, () =>
        d.onProblem("save sync", new Error("IndexedDB is unavailable: checkpoints cannot sync from this tab")),
      ));
    const meta = await syncModule.openSyncMetaStore("auto", "moon-cleanup-sync", () => undefined);
    if (disposed) return;
    const sync = syncModule.createSaveSync({
      api: syncModule.createSaveApi({
        baseUrl: d.config.httpUrl,
        auth,
      }),
      store: storeReader(hostStore),
      install: createLocalInstallPort({
        store: hostStore,
        stopHost: async () => {
          // Refuse before touching the host: a main-thread MemoryCheckpointStore (IndexedDB failed here) is never read
          // by the worker host, so an install through it would "succeed" while changing nothing. The rejection leaves
          // the host running and reaches the sync controller as a failed restore.
          await assertInstallableStore(hostStore);
          await (d.solo.handle?.stop("conflict_resolved") ?? Promise.resolve());
        },
        startHost: d.startHost,
      }),
      meta,
      events: d.events,
      sink: (patch) => d.store.dispatch({ type: "saveSync.set", patch }),
      summary: createSummaryProvider(d.store, SOLO_TICK_HZ, deviceLabelOf(d.win.navigator.userAgent)),
      // Derived from the real game data (app/game-data-version.ts), not the build string.
      gameDataVersion: gameDataVersionOf(gameData.RAW_GAME_DATA),
    });
    const offRequests = bindSaveSyncRequests(d.store, sync, d.onProblem);
    d.onSync?.(sync);
    let stopSignIn: () => void = () => undefined;
    teardown = () => {
      stopSignIn();
      offRequests();
      sync.dispose();
      void opened?.then((s) => s.close());
    };
    if (disposed) {
      teardown();
      return;
    }
    // Clock In in the background: the host already runs from the local copy; a newer server copy becomes a prompt.
    void sync
      .clockIn(d.identity.contractId, { registration: soloRegistration(d.identity.contractId), maxWaitMs: 0 })
      .catch((error: unknown) => d.onProblem("save sync", error));
    stopSignIn = signInUntilReady({
      signIn: () => auth.signIn(),
      notify: () => {
        if (!disposed) sync.notifyAuthChanged();
      },
      onProblem: d.onProblem,
    });
  })().catch((error: unknown) => d.onProblem("save sync start", error));
}

/** Dev / `?perf=1` hooks of the dust scene's host feed: stats, a worker crash (restore check) and the sweeper. */
interface DustFeedHooks {
  stats(): { view: SoloDustView["stats"]; host: ReturnType<LocalRoomHostImpl["stats"]>; inputsSent: number };
  crashWorker(): void;
  checkpoint(): Promise<unknown>;
  hash(): Promise<{ tick: number; hash: number; dustHash: number }>;
  viewHash(): number;
  sweep(on: boolean): void;
}

function installDustFeedHooks(
  win: Window,
  host: LocalRoomHostImpl,
  view: SoloDustView,
  sweeper: DustSceneSweeper,
): void {
  const hooks: DustFeedHooks = {
    stats: () => ({ view: { ...view.stats }, host: host.stats(), inputsSent: sweeper.sent }),
    crashWorker: () => host.crashWorkerForTest(),
    checkpoint: () => host.checkpoint("timer"),
    hash: () => host.requestHash(),
    viewHash: () => view.front.worldHash(),
    sweep: (on) => (on ? sweeper.start() : sweeper.stop()),
  };
  win.__mcDustFeed = hooks;
}

/** Entry used by `main.ts`: fire and forget; failures are already on screen and in the console. */
export function boot(): void {
  bootApp().catch(() => undefined);
}

/** `?lm=N` (`devTools` only): fresh-game wallet override; empty on a deployed build. */
function devWallet(devTools: boolean, search: string): Partial<CreateLocalRoomHostOptions> {
  if (!devTools) return {};
  const lm = Number(new URLSearchParams(search).get("lm"));
  return Number.isFinite(lm) && lm > 0 ? { fresh: { walletLm: lm, spawnDirection: undefined } } : {};
}
