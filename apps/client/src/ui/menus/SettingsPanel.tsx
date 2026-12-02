// Settings (MVP subset): UI size, notice verbosity, reduce motion, volumes (settings slice, written through
// `settings.set`), render quality preset and the remap entry (intents). Native controls only, so keyboard and gamepad
// navigation work in DOM / spatial order. The quality preset is an intent with local selection state until the render
// settings service exposes the current preset.

import { useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { NOTICE_VERBOSITIES, type NoticeVerbosity } from "@moon-cleanup/shared";
import { formatString, STRINGS } from "../strings";
import { USER_SCALE_MAX, USER_SCALE_MIN } from "../tokens/display-metrics";
import { captionStore, useCaptions } from "../captions";
import { SaveSettings } from "../save/SaveSettings";
import { ShiftSharing } from "../online/ShiftSharing";
import { useUi, useUiSelector } from "../ui-context";
import { AccessibilitySettings } from "../access/AccessibilitySettings";
import { PhotoOpenButton } from "../photo/PhotoOpenButton";
import { RadioControl } from "../radio/Radio";
import { ControlsScreen } from "./ControlsScreen";
import { LanguageSetting } from "./LanguageSetting";
import { Segmented } from "./Segmented";
import {
  DYNRES_PREFERENCE_CHOICES,
  PLOT_CARD_ACTIVATIONS,
  QUALITY_PRESETS,
  useUiIntents,
  type DynresPreferenceChoice,
  type PlotCardActivation,
  type QualityPreset,
} from "./intents";
import { useUiPrefs, useUiPrefsStore } from "./ui-local";
import { TITLE_STRINGS } from "../title/title-strings";
import { useTitle, useTitleHandle } from "../title/title-store";
import styles from "./Menus.module.css";

const S = STRINGS.menus.settings;
const VOLUME_KEYS = ["master", "effects", "music", "ambience"] as const;

function presetRank(preset: QualityPreset): number {
  return QUALITY_PRESETS.indexOf(preset);
}
function nextPreset(preset: QualityPreset): QualityPreset {
  return QUALITY_PRESETS[Math.min(QUALITY_PRESETS.length - 1, presetRank(preset) + 1)] ?? preset;
}

export function SettingsPanel(): ReactElement {
  const prefs = useUiPrefsStore();
  const intents = useUiIntents();
  const controlsOpen = useUiPrefs((state) => state.controlsOpen);
  const remapRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  // Leaving Settings (or the screen) always ends a capture and tells the input layer the screen is closed.
  useEffect(
    () => () => {
      if (prefs.getState().controlsOpen) {
        prefs.setControlsOpen(false);
        intents.openControls(false);
      }
    },
    [prefs, intents],
  );
  // Back from the rebinding screen: focus returns to the button that opened it.
  useEffect(() => {
    if (wasOpen.current && !controlsOpen) remapRef.current?.focus({ preventScroll: true });
    wasOpen.current = controlsOpen;
  }, [controlsOpen]);

  if (controlsOpen) return <ControlsScreen />;
  return (
    <SettingsList
      remapRef={remapRef}
      onOpenControls={() => {
        prefs.setControlsOpen(true);
        intents.openControls(true);
      }}
    />
  );
}

function SettingsList({
  remapRef,
  onOpenControls,
}: {
  remapRef: RefObject<HTMLButtonElement | null>;
  onOpenControls: () => void;
}): ReactElement {
  const { store } = useUi();
  const settings = useUiSelector((state) => state.settings);
  const intents = useUiIntents();
  const prefs = useUiPrefsStore();
  const quality = useUiPrefs((state) => state.quality);
  const plotCardMode = useUiPrefs((state) => state.plotCardMode);
  const comfortPort = intents.comfort;
  const resolutionPort = intents.fullResolution;
  const [fullResolution, setFullResolution] = useState(() => resolutionPort?.get() ?? false);
  const preferencePort = intents.dynresPreference;
  // Read live: an unset preference follows the preset, and `quality` (selected above) re-renders on preset changes.
  const [, setPreferenceTick] = useState(0);
  const preference = preferencePort?.get() ?? "framerate";
  const [comfort, setComfort] = useState(() => comfortPort?.get() ?? false);
  const captionsOn = useCaptions((state) => state.enabled);
  // Opened from the title screen: no shift to quit, share or photograph.
  const onTitle = useTitle((state) => state.open);

  return (
    <div className={styles["body"]}>
      <p className={styles["subtitle"]}>{S.subtitle}</p>
      {!onTitle && <QuitToTitle />}

      <section className={styles["group"]} aria-label={S.interface}>
        <h3 className={styles["groupTitle"]}>{S.interface}</h3>
        <label className={styles["field"]}>
          <span className={styles["fieldLabel"]}>{S.hudScale}</span>
          <input
            type="range"
            className={styles["range"]}
            min={Math.round(USER_SCALE_MIN * 100)}
            max={Math.round(USER_SCALE_MAX * 100)}
            step={5}
            value={settings.hudScalePct}
            aria-valuetext={formatString(S.hudScaleValue, { pct: settings.hudScalePct })}
            data-testid="settings-hud-scale"
            onChange={(event) =>
              store.dispatch({ type: "settings.set", patch: { hudScalePct: Number(event.target.value) } })
            }
          />
          <span className={styles["fieldValue"]}>{formatString(S.hudScaleValue, { pct: settings.hudScalePct })}</span>
        </label>
        <Segmented<NoticeVerbosity>
          label={S.verbosity}
          options={NOTICE_VERBOSITIES}
          value={settings.noticeVerbosity}
          names={S.verbosityOptions}
          testId="settings-verbosity"
          onPick={(next) => store.dispatch({ type: "settings.set", patch: { noticeVerbosity: next } })}
        />
        <label className={styles["check"]}>
          <input
            type="checkbox"
            checked={settings.reduceMotion}
            data-testid="settings-reduce-motion"
            onChange={(event) =>
              store.dispatch({ type: "settings.set", patch: { reduceMotion: event.target.checked } })
            }
          />
          <span className={styles["checkText"]}>
            <span className={styles["fieldLabel"]}>{S.reduceMotion}</span>
            <span className={styles["rowBlurb"]}>{S.reduceMotionHint}</span>
          </span>
        </label>
        <label className={styles["check"]}>
          <input
            type="checkbox"
            checked={captionsOn}
            data-testid="settings-captions"
            onChange={(event) => captionStore.setEnabled(event.target.checked)}
          />
          <span className={styles["checkText"]}>
            <span className={styles["fieldLabel"]}>{S.captions}</span>
            <span className={styles["rowBlurb"]}>{S.captionsHint}</span>
          </span>
        </label>
        <LanguageSetting />
        {comfortPort !== undefined ? (
          <label className={styles["check"]}>
            <input
              type="checkbox"
              checked={comfort}
              data-testid="settings-comfort"
              onChange={(event) => {
                setComfort(event.target.checked);
                comfortPort.set(event.target.checked);
              }}
            />
            <span className={styles["checkText"]}>
              <span className={styles["fieldLabel"]}>{S.comfort}</span>
              <span className={styles["rowBlurb"]}>{S.comfortHint}</span>
            </span>
          </label>
        ) : null}
      </section>

      <AccessibilitySettings />

      {!onTitle && <PhotoOpenButton />}

      <section className={styles["group"]} aria-label={S.audio}>
        <h3 className={styles["groupTitle"]}>{S.audio}</h3>
        {VOLUME_KEYS.map((key) => {
          const pct = Math.round(settings.volume[key] * 100);
          return (
            <label key={key} className={styles["field"]}>
              <span className={styles["fieldLabel"]}>{S.volumes[key]}</span>
              <input
                type="range"
                className={styles["range"]}
                min={0}
                max={100}
                step={5}
                value={pct}
                aria-valuetext={formatString(S.volumeValue, { pct })}
                data-testid={`settings-volume-${key}`}
                onChange={(event) =>
                  store.dispatch({
                    type: "settings.set",
                    patch: { volume: { ...settings.volume, [key]: Number(event.target.value) / 100 } },
                  })
                }
              />
              <span className={styles["fieldValue"]}>{formatString(S.volumeValue, { pct })}</span>
            </label>
          );
        })}
        <RadioControl />
      </section>

      <section className={styles["group"]} aria-label={S.graphics}>
        <h3 className={styles["groupTitle"]}>{S.graphics}</h3>
        {resolutionPort && (
          <label className={styles["check"]}>
            <input
              type="checkbox"
              checked={fullResolution}
              data-testid="settings-full-resolution"
              onChange={(event) => {
                setFullResolution(event.target.checked);
                resolutionPort.set(event.target.checked);
              }}
            />
            <span className={styles["checkText"]}>
              <span className={styles["fieldLabel"]}>{S.fullResolution}</span>
              <span className={styles["rowBlurb"]}>{S.fullResolutionHint}</span>
            </span>
          </label>
        )}
        {preferencePort && (
          <>
            <Segmented<DynresPreferenceChoice>
              label={S.dynresPreference}
              options={DYNRES_PREFERENCE_CHOICES}
              value={preference}
              names={S.dynresPreferenceOptions}
              testId="settings-dynres-preference"
              isUnavailable={() => fullResolution}
              onPick={(next) => {
                preferencePort.set(next);
                setPreferenceTick((tick) => tick + 1);
              }}
            />
            <p className={styles["rowBlurb"]} data-testid="settings-dynres-preference-hint">
              {fullResolution ? S.dynresPreferenceOff : S.dynresPreferenceHint}
            </p>
          </>
        )}
        <Segmented<QualityPreset>
          label={S.quality}
          options={QUALITY_PRESETS}
          value={quality.preset}
          names={S.qualityOptions}
          testId="settings-quality"
          isUnavailable={(option) => presetRank(option) > presetRank(quality.maxPreset)}
          onPick={(next) => {
            prefs.setQuality({ preset: next }); // optimistic; `quality.changed` confirms or clamps it
            intents.setQualityPreset(next);
          }}
        />
        <p className={styles["rowBlurb"]} data-testid="settings-quality-hint">
          {quality.maxPreset === QUALITY_PRESETS[QUALITY_PRESETS.length - 1]
            ? S.qualityHint
            : formatString(S.qualityCapped, { preset: S.qualityOptions[nextPreset(quality.maxPreset)] })}
        </p>
      </section>

      <section className={styles["group"]} aria-label={S.controls}>
        <h3 className={styles["groupTitle"]}>{S.controls}</h3>
        <Segmented<PlotCardActivation>
          label={S.plotCard}
          options={PLOT_CARD_ACTIVATIONS}
          value={plotCardMode}
          names={S.plotCardOptions}
          testId="settings-plot-card-mode"
          onPick={(next) => {
            prefs.setPlotCardMode(next);
            intents.setPlotCardMode(next);
          }}
        />
        <div className={styles["field"]}>
          <span className={styles["fieldLabel"]}>
            {S.remap}
            <span className={styles["rowBlurb"]}>{S.remapHint}</span>
          </span>
          <button
            ref={remapRef}
            type="button"
            className={`${styles["buy"]} ${styles["buyReady"]}`}
            data-testid="settings-remap"
            id="mc-settings-remap"
            onClick={onOpenControls}
          >
            {S.remap}
          </button>
        </div>
      </section>

      {!onTitle && <ShiftSharing />}

      <SaveSettings />
    </div>
  );
}

/** "Quit to title": saves the Solo shift (or leaves the online room) and shows the title. Absent without a title screen. */
function QuitToTitle(): ReactElement | null {
  const handle = useTitleHandle();
  const leaving = useTitle((state) => state.leaving);
  const online = useUiSelector((state) => state.session.conn !== "asleep");
  if (handle === null) return null;
  const T = TITLE_STRINGS;
  return (
    <div className={styles["field"]}>
      <span className={styles["fieldLabel"]}>
        {T.quitToTitle}
        <span className={styles["rowBlurb"]}>{online ? T.quitToTitleOnline : T.quitToTitleHint}</span>
      </span>
      <button
        type="button"
        className={`${styles["buy"]} ${styles["buyReady"]}`}
        data-testid="settings-quit-to-title"
        disabled={leaving}
        aria-busy={leaving}
        onClick={() => void handle.port.quitToTitle()}
      >
        {leaving ? T.leaving : T.quitToTitle}
      </button>
    </div>
  );
}
