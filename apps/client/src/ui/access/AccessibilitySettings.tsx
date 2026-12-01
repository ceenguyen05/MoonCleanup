// Settings > Accessibility: colour-blind palette, larger text, high-contrast HUD and the current-key hint list. UI size,
// reduce motion and captions stay in the Interface group (they live in the shared settings slice / caption store). All
// controls are native, so keyboard and gamepad navigation work.

import { useSyncExternalStore, type ReactElement } from "react";
import { formatString, STRINGS } from "../strings";
import { inputsFor, inputsText, type BindingTable } from "../menus/controls-model";
import { Segmented } from "../menus/Segmented";
import { useControlsPort } from "../menus/ui-local";
import styles from "../menus/Menus.module.css";
import {
  COLOR_BLIND_MODES,
  TEXT_SIZES,
  useAccess,
  useAccessStore,
  type ColorBlindMode,
  type TextSizePct,
} from "./access-store";

const S = STRINGS.access;
const HINT_ACTIONS = ["toolPrimary", "jump", "interact", "plotCard", "cameraMode"] as const;
const TEXT_SIZE_NAMES: Readonly<Record<TextSizePct, string>> = {
  100: formatString(S.textSizeValue, { pct: 100 }),
  125: formatString(S.textSizeValue, { pct: 125 }),
  150: formatString(S.textSizeValue, { pct: 150 }),
  200: formatString(S.textSizeValue, { pct: 200 }),
};

const NO_TABLE: BindingTable = {};
const noSubscribe = (): (() => void) => () => undefined;
const noTable = (): BindingTable => NO_TABLE;

/** "Sweep: Left click / Space" lines for the main actions, from the live binding table. */
export function KeyHints(): ReactElement | null {
  const port = useControlsPort();
  const table = useSyncExternalStore(port?.subscribe ?? noSubscribe, port?.table ?? noTable, noTable);
  if (port === null) return <p className={styles["rowBlurb"]}>{S.hintsUnavailable}</p>;
  return (
    <ul className={styles["rowBlurb"]} aria-label={S.hintsHeading} data-testid="settings-key-hints">
      {HINT_ACTIONS.map((action) => {
        const keys = [...inputsFor(table, action, "key"), ...inputsFor(table, action, "pointer")];
        return (
          <li key={action}>{formatString(S.hintLine, { action: S.hintActions[action], keys: inputsText(keys) })}</li>
        );
      })}
    </ul>
  );
}

export function AccessibilitySettings(): ReactElement {
  const store = useAccessStore();
  const colorBlind = useAccess((state) => state.colorBlind);
  const textSizePct = useAccess((state) => state.textSizePct);
  const highContrast = useAccess((state) => state.highContrast);
  const keyHints = useAccess((state) => state.keyHints);

  return (
    <section className={styles["group"]} aria-label={S.heading} data-testid="settings-accessibility">
      <h3 className={styles["groupTitle"]}>{S.heading}</h3>
      <Segmented<ColorBlindMode>
        label={S.colorBlind}
        options={COLOR_BLIND_MODES}
        value={colorBlind}
        names={S.colorBlindOptions}
        testId="settings-color-blind"
        onPick={(next) => store.set({ colorBlind: next })}
      />
      <p className={styles["rowBlurb"]}>{S.colorBlindHint}</p>
      <Segmented<TextSizePct>
        label={S.textSize}
        options={TEXT_SIZES}
        value={textSizePct}
        names={TEXT_SIZE_NAMES}
        testId="settings-text-size"
        onPick={(next) => store.set({ textSizePct: next })}
      />
      <p className={styles["rowBlurb"]}>{S.textSizeHint}</p>
      <label className={styles["check"]}>
        <input
          type="checkbox"
          checked={highContrast}
          data-testid="settings-high-contrast"
          onChange={(event) => store.set({ highContrast: event.target.checked })}
        />
        <span className={styles["checkText"]}>
          <span className={styles["fieldLabel"]}>{S.highContrast}</span>
          <span className={styles["rowBlurb"]}>{S.highContrastHint}</span>
        </span>
      </label>
      <label className={styles["check"]}>
        <input
          type="checkbox"
          checked={keyHints}
          data-testid="settings-key-hints-toggle"
          onChange={(event) => store.set({ keyHints: event.target.checked })}
        />
        <span className={styles["checkText"]}>
          <span className={styles["fieldLabel"]}>{S.keyHints}</span>
          <span className={styles["rowBlurb"]}>{S.keyHintsHint}</span>
        </span>
      </label>
      {keyHints ? <KeyHints /> : null}
    </section>
  );
}
