// One mount point for the W9 HUD pieces. Place `<ShineHud />` in the HUD's top-right column, right after the Shine panel: the
// milestone card flows in that column, and the overlays (milestone stamp, Spot Check ring + arrow, bottom card stack) are
// `position: fixed` and pointer-transparent, so they do not disturb the column.

import type { ReactElement } from "react";
import { MilestoneStamp } from "./MilestoneStamp";
import { RequisitionPingToast } from "./RequisitionPing";
import { ShineMilestones } from "./ShineMilestones";
import { SpotCheckCard, SpotCheckOverlays } from "./SpotCheck";
import styles from "./Shine.module.css";

export function ShineHud(): ReactElement {
  return (
    <>
      <ShineMilestones />
      <MilestoneStamp />
      <SpotCheckOverlays />
      <div className={styles["stackHost"]} data-testid="shine-stack">
        <SpotCheckCard />
        <RequisitionPingToast />
      </div>
    </>
  );
}
