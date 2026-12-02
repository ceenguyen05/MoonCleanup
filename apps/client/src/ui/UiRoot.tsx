import { ShiftActions } from "./components/ShiftActions";
import { Fragment, Suspense, lazy, useMemo, type ReactElement } from "react";
import { useLocale } from "./i18n";
import { ShiftLayers } from "./ShiftLayers";
import { UiHandoffContext } from "./online/handoff-context";
import { createHandoffController } from "./online/handoff-model";
import { ParcelsContext, type ParcelsStore } from "./hud/parcels-store";
import { HudTestPage } from "./hud-test/HudTestPage";
import { NO_INTENTS, UiIntentsContext, type UiIntentPort } from "./menus/intents";
import { MenuHost } from "./menus/MenuHost";
import { NO_SUIT_INTENTS, type SuitIntentPort } from "./suit/suit-intents";
import type { ControlsPort } from "./menus/controls-model";
import { UiControlsContext, UiPrefsContext, type UiPrefsStore } from "./menus/ui-local";
import { SaveConflictPrompt } from "./save/SaveConflictPrompt";
import { NO_BUILD_INTENTS, type BuildIntentPort } from "./building/building-intents";
import { BuildContext, type BuildStore } from "./building/building-store";
import { NO_TRAVEL_INTENTS, type TravelIntentPort } from "./travel/travel-intents";
import { TravelContext, type TravelStore } from "./travel/travel-store";
import { NO_MOTOR_POOL_INTENTS, type MotorPoolIntentPort } from "./motorpool/motorpool-intents";
import { MotorPoolContext, type MotorPoolStore } from "./motorpool/motorpool-store";
import { EquipmentContext, type EquipmentStore } from "./equipment/equipment-store";
import type { EquipmentIntentPort } from "./equipment/equipment-intents";
import { OnlineEntry } from "./online/OnlineEntry";
import type { OnlineEntryPort, SoloHandoffPort } from "./online/online-model";
import { WakingOverlay } from "./screens/WakingOverlay";
import { TitleScreen } from "./title/TitleScreen";
import { TitleContext, useTitle, type TitleHandle } from "./title/title-store";
import type { MetaIntentPort } from "./meta/meta-intents";
import type { SocialIntentPort } from "./social/social-intents";
import type { SocialMetaHandle } from "./social-meta-handle";
// Rare panels load in their own chunks (React.lazy); each self-gates on its store, so nothing shows until it is opened.
const PhotoLayer = lazy(() => import("./photo/PhotoPanel").then((m) => ({ default: m.PhotoLayer })));
import {
  NO_PROGRESSION_INTENTS,
  UiProgressionIntentsContext,
  type ProgressionIntentPort,
} from "./progression/progression-intents";
import { ProgressionContext, type ProgressionStore } from "./progression/progression-store";
import { AccessEffects } from "./access/AccessEffects";
import { PhotoPortContext } from "./photo/photo-context";
import { createPhotoPortHandle, type PhotoPortHandle } from "./photo/photo-port";
import { useUiSelector } from "./ui-context";
import type { UiUrlOptions } from "./ui-options";

/** Everything the UI draws over the canvas: HUD, menus (Desk, Console, Settings), waking overlay, online entry, bench. */
export function UiRoot({
  options,
  online = null,
  invite = null,
  intents = NO_INTENTS,
  prefs,
  controls = null,
  parcels,
  handoff = null,
  suitIntents = NO_SUIT_INTENTS,
  travelIntents = NO_TRAVEL_INTENTS,
  travelStore,
  buildIntents = NO_BUILD_INTENTS,
  buildStore,
  motorPoolIntents = NO_MOTOR_POOL_INTENTS,
  motorPoolStore,
  socialMeta,
  socialIntents,
  metaIntents,
  progressionStore,
  progressionIntents = NO_PROGRESSION_INTENTS,
  photoPort,
  equipmentStore,
  equipmentIntents,
  title = null,
}: {
  /** Title screen store + app port; `null` (harness lanes, look-dev scenes) draws no title screen. */
  readonly title?: TitleHandle | null;
  /** Equipment Tuning state (open flag, tree readout). Default: a private store (nothing shown). */
  readonly equipmentStore?: EquipmentStore;
  /** Equipment Tuning purchase intents. Default: no-ops. */
  readonly equipmentIntents?: EquipmentIntentPort;
  /** Late-bound photo module port (Settings entry + Photo panel). Default: a private unbound handle (nothing shown). */
  readonly photoPort?: PhotoPortHandle;
  /** Brightside Program store (Brief tracker, Docket, Program console, Locker Tenure / Certifications). Default: a private empty store. */
  readonly progressionStore?: ProgressionStore;
  /** Brightside Program intents (Flight Plan, Refit, Grade, Work Front, formations, assay, certs). Default: no-ops. */
  readonly progressionIntents?: ProgressionIntentPort;
  /** W10 social + W11 meta stores (roster, chat, ending, Showcase, Locker); absent: those layers are not drawn. */
  readonly socialMeta?: SocialMetaHandle;
  /** Social intents (Revert, clean-up orders, service calls, chat, ping, roles). Default: no-ops. */
  readonly socialIntents?: SocialIntentPort;
  /** Meta intents (ending skip / continue, Beacon Run, Locker buy / equip). Default: no-ops. */
  readonly metaIntents?: MetaIntentPort;
  /** Build palette intents (select piece / finish, rotate, snap, holster); the app routes them to the build tool. Default: no-ops. */
  readonly buildIntents?: BuildIntentPort;
  /** Build palette state (readout, browsing flag). Default: a private store (nothing shown). */
  readonly buildStore?: BuildStore;
  /** Motor Pool panel intents (buy, call out, send home); the app routes them to the purchase port and the room host. Default: no-ops. */
  readonly motorPoolIntents?: MotorPoolIntentPort;
  /** Motor Pool UI state (rows, open flag, notice). Default: a private store (empty). */
  readonly motorPoolStore?: MotorPoolStore;
  /** Travel panel intents (Relay Pad teleport, Outpost Recall, cancel); the app routes them to RoomHost.sendIntent. Default: no-ops. */
  readonly travelIntents?: TravelIntentPort;
  /** Travel UI state (readout, open flag, notices). Default: a private store (nothing shown). */
  readonly travelStore?: TravelStore;
  /** Suit gear toggles (Lowlight Visor, Ballast Soles); the app routes them to the gameplay suit module. Default: no-ops. */
  readonly suitIntents?: SuitIntentPort;
  /** Open to friends / Return to solo (Settings > Shift sharing); `null` hides the section. */
  readonly handoff?: SoloHandoffPort | null;
  /** Near Parcels / outpost bearings for the compass. Default: a private empty store (chip hidden). */
  readonly parcels?: ParcelsStore;
  readonly options: UiUrlOptions;
  /** The online entry port; absent when the app does not offer online play (solo only, harness lanes). */
  readonly online?: OnlineEntryPort | null;
  /** Canonical invite code from the page URL (`parseInviteLink`), or `null`. */
  readonly invite?: string | null;
  /** Purchase / settings intents the menus raise; the app routes them to gameplay and net. Default: no-ops. */
  readonly intents?: UiIntentPort;
  /** UI-local settings state (quality preset mirror, rebinding screen). Default: a private store. */
  readonly prefs?: UiPrefsStore;
  /** The input layer's binding table for the rebinding screen; `null` shows "not available". */
  readonly controls?: ControlsPort | null;
}): ReactElement {
  const shiftReady = useUiSelector((state) => state.shift.ready);
  const handoffController = useMemo(() => (handoff === null ? null : createHandoffController(handoff)), [handoff]);
  const photoHandle = useMemo(() => photoPort ?? createPhotoPortHandle(), [photoPort]);
  // Switching language remounts the tree so every component re-reads its (live) strings; see i18n/README.md.
  const localeId = useLocale();
  const body = (
    <Fragment key={localeId}>
      <UiIntentsContext.Provider value={intents}>
        <UiControlsContext.Provider value={controls}>
          <UiHandoffContext.Provider value={handoffController}>
            <ShiftActions enabled={!options.hudTest && (shiftReady || options.hudForce)}>
              {!options.hudTest && (
                <ShiftLayers
                  live={shiftReady || options.hudForce}
                  immediate={options.hudForce}
                  guidance={options.guidance}
                  suitIntents={suitIntents}
                  travelIntents={travelIntents}
                  motorPoolIntents={motorPoolIntents}
                  {...(equipmentIntents !== undefined ? { equipmentIntents } : {})}
                  buildIntents={buildIntents}
                  socialMeta={socialMeta}
                  socialIntents={socialIntents}
                  metaIntents={metaIntents}
                />
              )}
              {options.hudTest && <HudTestPage />}
              {!options.hudTest && <TitleScreen online={online} />}
              {!options.hudTest && <MenuHost />}
              {!options.hudTest && (
                <Suspense fallback={null}>
                  <PhotoLayer />
                </Suspense>
              )}
              <AccessEffects />
              {!options.hudTest && <SaveConflictPrompt />}
              <WakingOverlay previewConn={options.wakePreview} />
              {online !== null && (
                <InGameOnly>
                  <OnlineEntry port={online} invite={invite} />
                </InGameOnly>
              )}
            </ShiftActions>
          </UiHandoffContext.Provider>
        </UiControlsContext.Provider>
      </UiIntentsContext.Provider>
    </Fragment>
  );
  const withProgression = (
    <UiProgressionIntentsContext.Provider value={progressionIntents}>{body}</UiProgressionIntentsContext.Provider>
  );
  const withProgressionStore =
    progressionStore === undefined ? (
      withProgression
    ) : (
      <ProgressionContext.Provider value={progressionStore}>{withProgression}</ProgressionContext.Provider>
    );
  const withMotorPool =
    motorPoolStore === undefined ? (
      withProgressionStore
    ) : (
      <MotorPoolContext.Provider value={motorPoolStore}>{withProgressionStore}</MotorPoolContext.Provider>
    );
  const withTravel =
    travelStore === undefined ? (
      withMotorPool
    ) : (
      <TravelContext.Provider value={travelStore}>{withMotorPool}</TravelContext.Provider>
    );
  const withBuild =
    buildStore === undefined ? (
      withTravel
    ) : (
      <BuildContext.Provider value={buildStore}>{withTravel}</BuildContext.Provider>
    );
  const withParcels =
    parcels === undefined ? withBuild : <ParcelsContext.Provider value={parcels}>{withBuild}</ParcelsContext.Provider>;
  const withEquipment =
    equipmentStore === undefined ? (
      withParcels
    ) : (
      <EquipmentContext.Provider value={equipmentStore}>{withParcels}</EquipmentContext.Provider>
    );
  const withPrefs =
    prefs === undefined ? (
      withEquipment
    ) : (
      <UiPrefsContext.Provider value={prefs}>{withEquipment}</UiPrefsContext.Provider>
    );
  return (
    <TitleContext.Provider value={title}>
      <PhotoPortContext.Provider value={photoHandle}>{withPrefs}</PhotoPortContext.Provider>
    </TitleContext.Provider>
  );
}

/** Renders its children only while the title screen is closed (the title has its own online entry). */
function InGameOnly({ children }: { readonly children: ReactElement }): ReactElement | null {
  return useTitle((s) => s.open) ? null : children;
}
