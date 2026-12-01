import { DockGroup } from "../components/ShiftActions";
// Mounts the W11 meta UI: the ending overlay, the dock (Showcase, Locker), the panels, the Beacon Run HUD and result, and
// the notice toast. Hides the dock and panels while a menu is open or the ending plays (the overlay and notices stay).

import { AnimatePresence } from "motion/react";
import { Shirt, Trophy } from "lucide-react";
import { memo, type ReactElement } from "react";
import { NoticeToast } from "../components/NoticeToast";
import { Icon } from "../icons/Icon";
import { STRINGS } from "../strings";
import { useUiSelector } from "../ui-context";
import { EndingOverlay } from "./Ending";
import { LockerPanel } from "./Locker";
import { useMeta, useMetaStore } from "./meta-store";
import { ShowcasePanel } from "./Showcase";
import styles from "./Meta.module.css";

export const MetaLayer = memo(function MetaLayer(): ReactElement {
  const store = useMetaStore();
  const phase = useMeta((state) => state.ending.phase);
  const showcaseOpen = useMeta((state) => state.showcase.open);
  const showcasePanel = useMeta((state) => state.showcase.panelOpen);
  const lockerOpen = useMeta((state) => state.lockerOpen);
  const notice = useMeta((state) => state.notice);
  const xpNotice = useMeta((state) => state.xpNotice);
  const menuOpen = useUiSelector((state) => state.menus.open !== null);
  const free = phase === "none" && !menuOpen;
  return (
    <>
      {free && (
        <DockGroup className={styles["dock"]} data-testid="meta-dock" role="group" aria-label={STRINGS.showcase.region}>
          {showcaseOpen && (
            <button
              type="button"
              className={`${styles["dockButton"]} ${showcasePanel ? styles["dockButtonOn"] : ""}`}
              aria-expanded={showcasePanel}
              aria-haspopup="dialog"
              aria-label={STRINGS.showcase.openButtonLabel}
              data-testid="showcase-open"
              onClick={() => store.toggleShowcasePanel()}
            >
              <Icon icon={Trophy} size={24} />
              <span>{STRINGS.showcase.openButton}</span>
            </button>
          )}
          <button
            type="button"
            className={`${styles["dockButton"]} ${lockerOpen ? styles["dockButtonOn"] : ""}`}
            aria-expanded={lockerOpen}
            aria-haspopup="dialog"
            aria-label={STRINGS.locker.openButtonLabel}
            data-testid="locker-open"
            onClick={() => store.toggleLocker()}
          >
            <Icon icon={Shirt} size={24} />
            <span>{STRINGS.locker.openButton}</span>
          </button>
        </DockGroup>
      )}
      <AnimatePresence>{free && showcasePanel && showcaseOpen && <ShowcasePanel key="showcase" />}</AnimatePresence>
      <AnimatePresence>{free && lockerOpen && <LockerPanel key="locker" />}</AnimatePresence>
      {/* The Beacon Run HUD and result card live in ui/beacon-run (BeaconRunLayer). */}
      <EndingOverlay />
      <NoticeToast notice={notice} slot={1} testId="meta-notice" />
      <NoticeToast notice={xpNotice} slot={2} testId="meta-xp-notice" />
    </>
  );
});
