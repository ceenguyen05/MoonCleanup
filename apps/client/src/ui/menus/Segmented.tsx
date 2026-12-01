// Radio-group segmented control used by Settings and the Photo panel. Native buttons with role="radio", so keyboard and
// gamepad navigation work in DOM / spatial order.

import type { ReactElement } from "react";
import styles from "./Menus.module.css";

export function Segmented<T extends string | number>({
  label,
  options,
  value,
  names,
  onPick,
  testId,
  isUnavailable,
}: {
  label: string;
  options: readonly T[];
  value: T;
  names: Readonly<Record<T, string>>;
  onPick: (next: T) => void;
  testId: string;
  /** Options the device cannot use: shown, focusable, announced as disabled, and ignored on activation. */
  isUnavailable?: (option: T) => boolean;
}): ReactElement {
  return (
    <div className={styles["field"]} role="radiogroup" aria-label={label} data-testid={testId}>
      <span className={styles["fieldLabel"]}>{label}</span>
      <span className={styles["segmented"]}>
        {options.map((option) => {
          const unavailable = isUnavailable?.(option) === true;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={option === value}
              aria-disabled={unavailable || undefined}
              className={`${styles["seg"]} ${option === value ? styles["segOn"] : ""} ${unavailable ? styles["segOff"] : ""}`}
              onClick={() => {
                if (!unavailable) onPick(option);
              }}
            >
              {names[option]}
            </button>
          );
        })}
      </span>
    </div>
  );
}
