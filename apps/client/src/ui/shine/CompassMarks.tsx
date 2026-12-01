// Compass marks for the W9 systems: the Spot Check target (radar glyph) and the Requisition ping (bell glyph). Rendered as
// children of the compass track (`CompassStrip` `Track`), repeated on the three track copies at whole-pixel offsets like the
// other markers. Distinct glyph shapes, so the marks never rely on colour alone.

import { BellRing, Radar, type LucideIcon } from "lucide-react";
import { memo, type ReactElement } from "react";
import { Icon } from "../icons/Icon";
import { COMPASS_CYCLE_PX, COMPASS_PX_PER_DEG } from "../menus/menu-model";
import { formatString, STRINGS } from "../strings";
import { usePing } from "./ping-store";
import { useSpotCheck } from "./spot-check-store";
import styles from "./Shine.module.css";

const COPIES = [0, 1, 2] as const;

const Mark = memo(function Mark({
  id,
  deg,
  className,
  label,
  icon,
}: {
  readonly id: string;
  readonly deg: number;
  readonly className: string;
  readonly label: string;
  readonly icon: LucideIcon;
}): ReactElement {
  return (
    <>
      {COPIES.map((copy) => (
        <span
          key={`${id}-${copy}`}
          className={`${styles["compassMark"]} ${className}`}
          style={{ left: `${copy * COMPASS_CYCLE_PX + deg * COMPASS_PX_PER_DEG}px` }}
          title={label}
        >
          <Icon icon={icon} size={16} />
        </span>
      ))}
    </>
  );
});

export const ShineCompassMarks = memo(function ShineCompassMarks(): ReactElement | null {
  const spotDeg = useSpotCheck((state) => (state.phase === "found" ? state.bearingDeg : null));
  const spotPlot = useSpotCheck((state) => state.plotLabel);
  const pingDeg = usePing((state) => state.active?.bearingDeg ?? null);
  const pingFrac = usePing((state) => state.active?.frac ?? 0);
  if (spotDeg === null && pingDeg === null) return null;
  return (
    <>
      {spotDeg !== null && spotPlot !== null && (
        <Mark
          id="spot"
          deg={spotDeg}
          className={styles["compassSpot"] ?? ""}
          label={formatString(STRINGS.shine.spotCheck.compassMark, { plot: spotPlot })}
          icon={Radar}
        />
      )}
      {pingDeg !== null && (
        <Mark
          id="ping"
          deg={pingDeg}
          className={styles["compassPing"] ?? ""}
          label={formatString(STRINGS.shine.ping.compassMark, { pct: Math.round(pingFrac * 100) })}
          icon={BellRing}
        />
      )}
    </>
  );
});
