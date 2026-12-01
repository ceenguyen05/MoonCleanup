// Achievements tab of the Handbook: all achievements with name, description (what it asks), DOT's flavor line and an
// unlocked / locked badge (a check or a padlock plus the word, never colour alone). Reads the `achievements` slice; the
// copy comes from `STRINGS.achievements`. Each row is focusable (tabIndex 0) so keyboard arrows and the gamepad D-pad walk
// the list and scroll it into view; nothing animates.

import { Check, Lock } from "lucide-react";
import { useMemo, type ReactElement } from "react";
import { Icon } from "../icons/Icon";
import { formatString, STRINGS } from "../strings";
import { useUiSelector } from "../ui-context";
import { achievementRows } from "./onboarding-model";
import styles from "./Onboarding.module.css";

const L = STRINGS.achievements.list;

export function AchievementsList(): ReactElement {
  const items = useUiSelector((state) => state.achievements.items);
  const rows = useMemo(() => achievementRows(items), [items]);
  const done = rows.filter((row) => row.unlocked).length;

  return (
    <div className={styles["achWrap"]} data-testid="handbook-achievements">
      <p className={styles["achSummary"]} role="status" data-testid="handbook-achievements-summary">
        {formatString(L.summary, { done, total: rows.length })}
      </p>
      <ul className={styles["achList"]} aria-label={L.label}>
        {rows.map((row) => (
          <li
            key={row.id}
            tabIndex={0}
            className={`${styles["achRow"]} ${row.unlocked ? styles["achRowOn"] : ""}`}
            data-testid={`achievement-row-${row.id}`}
            data-unlocked={String(row.unlocked)}
            aria-label={`${row.name}. ${row.unlocked ? L.unlocked : L.locked}. ${row.description}`}
            onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest" })}
          >
            <span className={styles["achBadge"]} aria-hidden="true">
              <Icon icon={row.unlocked ? Check : Lock} size={20} />
            </span>
            <span className={styles["achBody"]}>
              <span className={styles["achHead"]}>
                <span className={styles["achName"]}>{row.name}</span>
                <span className={styles["achState"]}>{row.unlocked ? L.unlocked : L.locked}</span>
              </span>
              <span className={styles["achDesc"]}>{row.description}</span>
              <span className={styles["achFlavor"]}>
                <span className={styles["dotTag"]}>{STRINGS.dotSubtitle.tag}</span>
                <span>{row.flavor}</span>
              </span>
              {row.progressPct !== null && (
                <span className={styles["achProgress"]}>
                  <span className={styles["achTrack"]} aria-hidden="true">
                    <span className={styles["achFill"]} style={{ width: `${row.progressPct}%` }} />
                  </span>
                  <span>{formatString(L.progress, { pct: row.progressPct })}</span>
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
