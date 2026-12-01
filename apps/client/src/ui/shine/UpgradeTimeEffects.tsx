// Time effects of a vehicle upgrade line, shown on its Motor Pool card: Fast Tip's trip-time and unload-time multipliers (also
// Afterburner / Throttle Lock trip time). Each row: label, a "faster" bar (solid = owned level, striped = next level) and
// "now -> next" text. Renders nothing for lines with no time effect. Values come from vehicle-upgrades.json via the model.

import { ArrowRight } from "lucide-react";
import { memo, type ReactElement } from "react";
import { Icon } from "../icons/Icon";
import { STRINGS } from "../strings";
import { deriveTimeEffectRows } from "./vehicle-upgrade-effects";
import styles from "./Shine.module.css";

const S = STRINGS.shine.vehicleUpgrade;

export const UpgradeTimeEffects = memo(function UpgradeTimeEffects({
  lineId,
  level,
  maxLevel,
}: {
  readonly lineId: string;
  readonly level: number;
  readonly maxLevel: number;
}): ReactElement | null {
  const rows = deriveTimeEffectRows(lineId, level, maxLevel);
  if (rows.length === 0) return null;
  return (
    <ul className={styles["effects"]} aria-label={S.region} data-testid="upgrade-time-effects">
      {rows.map((row) => (
        <li key={row.stat} className={styles["effectRow"]} aria-label={row.aria} data-stat={row.stat}>
          <span className={styles["effectLabel"]} aria-hidden="true">
            {row.label}
          </span>
          <span className={styles["effectBar"]} aria-hidden="true">
            {row.nextFill !== null && (
              <span className={styles["effectNextFill"]} style={{ transform: `scaleX(${row.nextFill})` }} />
            )}
            <span className={styles["effectNowFill"]} style={{ transform: `scaleX(${row.nowFill})` }} />
          </span>
          <span className={styles["effectText"]} aria-hidden="true">
            {row.now}
            {row.next !== null && (
              <>
                <span className={styles["effectArrow"]}>
                  <Icon icon={ArrowRight} size={16} />
                </span>
                {row.next}
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
});
