import { Suspense, lazy, useEffect, useState, type ReactElement } from "react";
import { Hud } from "./hud/Hud";
import { SuitGear } from "./suit/SuitGear";
import { UiSuitIntentsContext, type SuitIntentPort } from "./suit/suit-intents";
import { BuildLayer } from "./building/Building";
import { UiBuildIntentsContext, type BuildIntentPort } from "./building/building-intents";
import { CaptionLayer } from "./captions";
import { TravelLayer } from "./travel/Travel";
import { UiTravelIntentsContext, type TravelIntentPort } from "./travel/travel-intents";
import { MotorPoolLayer } from "./motorpool/MotorPool";
import {
  UiEquipmentIntentsContext,
  NO_EQUIPMENT_INTENTS,
  type EquipmentIntentPort,
} from "./equipment/equipment-intents";
import { UiMotorPoolIntentsContext, type MotorPoolIntentPort } from "./motorpool/motorpool-intents";
import type { MetaIntentPort } from "./meta/meta-intents";
import type { SocialIntentPort } from "./social/social-intents";
import type { SocialMetaHandle } from "./social-meta-handle";
import { HudLiveProvider } from "./hud-live";
import styles from "./ShiftLayers.module.css";

// Rare panels load in their own chunks (React.lazy); each self-gates on its store, so nothing shows until it is opened.
const SocialMetaLayers = lazy(() => import("./social-meta-layers").then((m) => ({ default: m.SocialMetaLayers })));
const BeaconRunLayer = lazy(() => import("./beacon-run/BeaconRun").then((m) => ({ default: m.BeaconRunLayer })));
const BreakRoomLayer = lazy(() => import("./break-room/BreakRoom").then((m) => ({ default: m.BreakRoomLayer })));
const SurveyLayer = lazy(() => import("./survey/Survey").then((m) => ({ default: m.SurveyLayer })));
const CodexLayer = lazy(() => import("./codex/CodexLayer").then((m) => ({ default: m.CodexLayer })));
const EquipmentLayer = lazy(() => import("./equipment/EquipmentLayer").then((m) => ({ default: m.EquipmentLayer })));
const ProgressionLayer = lazy(() => import("./progression/Progression").then((m) => ({ default: m.ProgressionLayer })));

/** Mount stages: each one is its own React commit in its own task, so no single commit approaches a long task. */
export const SHIFT_LAYER_STAGES = 8;
/** An idle slot that never comes (a busy boot) still lets the next stage mount after this long. */
const STAGE_TIMEOUT_MS = 400;

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/**
 * Number of mounted stages. Starts at 0 and advances one stage per idle slot (or `STAGE_TIMEOUT_MS`) until `total`;
 * `immediate` starts complete (sandbox / screenshot lanes that need the layers in the first commit).
 */
export function useStagedMount(total: number, immediate: boolean): number {
  const [stage, setStage] = useState(immediate ? total : 0);
  useEffect(() => {
    if (stage >= total) return undefined;
    const win = window as IdleWindow;
    const advance = (): void => setStage((value) => Math.min(total, value + 1));
    if (typeof win.requestIdleCallback === "function") {
      const handle = win.requestIdleCallback(advance, { timeout: STAGE_TIMEOUT_MS });
      return () => win.cancelIdleCallback?.(handle);
    }
    const handle = window.setTimeout(advance, 32);
    return () => window.clearTimeout(handle);
  }, [stage, total]);
  return stage;
}

export interface ShiftLayersProps {
  /** `shift.ready` (or the `?uihud=1` override): reveals the layers. */
  readonly live: boolean;
  /** Mount every layer in the first commit (the `?uihud=1` sandbox lane). */
  readonly immediate: boolean;
  readonly guidance: boolean;
  readonly suitIntents: SuitIntentPort;
  readonly travelIntents: TravelIntentPort;
  readonly motorPoolIntents: MotorPoolIntentPort;
  /** Equipment Tuning purchase intents (M4-20). Default: no-ops. */
  readonly equipmentIntents?: EquipmentIntentPort;
  readonly buildIntents: BuildIntentPort;
  readonly socialMeta: SocialMetaHandle | undefined;
  readonly socialIntents: SocialIntentPort | undefined;
  readonly metaIntents: MetaIntentPort | undefined;
}

/**
 * HUD, Dock panels and the other in-shift layers. They mount early (staged across idle slots while the loading screen or
 * menu is up) and stay hidden and inert until `live`, so the reveal is a cheap attribute flip rather than a long commit.
 */
export function ShiftLayers(props: ShiftLayersProps): ReactElement {
  const stage = useStagedMount(SHIFT_LAYER_STAGES, props.immediate);
  const { live } = props;
  return (
    <HudLiveProvider value={live}>
      <div className={styles["shell"]} data-live={live ? "true" : "false"} inert={!live}>
        {stage >= 1 && <Hud guidance={props.guidance} />}
        <UiSuitIntentsContext.Provider value={props.suitIntents}>
          {stage >= 2 && <SuitGear />}
        </UiSuitIntentsContext.Provider>
        <UiTravelIntentsContext.Provider value={props.travelIntents}>
          {stage >= 3 && <TravelLayer />}
        </UiTravelIntentsContext.Provider>
        {stage >= 3 && <CaptionLayer />}
        <UiMotorPoolIntentsContext.Provider value={props.motorPoolIntents}>
          {stage >= 4 && <MotorPoolLayer />}
        </UiMotorPoolIntentsContext.Provider>
        <UiBuildIntentsContext.Provider value={props.buildIntents}>
          {stage >= 5 && <BuildLayer />}
        </UiBuildIntentsContext.Provider>
        {stage >= 6 && props.socialMeta !== undefined && (
          <Suspense fallback={null}>
            <SocialMetaLayers
              socialStore={props.socialMeta.social}
              metaStore={props.socialMeta.meta}
              {...(props.socialIntents !== undefined ? { socialIntents: props.socialIntents } : {})}
              {...(props.metaIntents !== undefined ? { metaIntents: props.metaIntents } : {})}
            />
          </Suspense>
        )}
        {stage >= 7 && (
          <Suspense fallback={null}>
            <BeaconRunLayer />
          </Suspense>
        )}
        {stage >= 7 && (
          <Suspense fallback={null}>
            <BreakRoomLayer />
          </Suspense>
        )}
        {stage >= 8 && (
          <Suspense fallback={null}>
            <SurveyLayer />
          </Suspense>
        )}
        {stage >= 8 && (
          <Suspense fallback={null}>
            <CodexLayer />
          </Suspense>
        )}
        {stage >= 8 && (
          <Suspense fallback={null}>
            <UiEquipmentIntentsContext.Provider value={props.equipmentIntents ?? NO_EQUIPMENT_INTENTS}>
              <EquipmentLayer />
            </UiEquipmentIntentsContext.Provider>
          </Suspense>
        )}
        {stage >= 8 && (
          <Suspense fallback={null}>
            <ProgressionLayer />
          </Suspense>
        )}
      </div>
    </HudLiveProvider>
  );
}
