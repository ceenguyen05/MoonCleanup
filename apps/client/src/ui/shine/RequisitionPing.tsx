// Requisition ping toast: the Next Requisition crossed 25 / 50 / 75 % funded. A small card with three pips (filled = ping reached,
// open ring = still to come) and a cheerful line; the matching compass marker (`ShineCompassMarks`) stays up longer than the toast.

import { AnimatePresence, motion } from "motion/react";
import { BellRing } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { GlassPanel } from "../components/GlassPanel";
import { Icon } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring } from "../ui-context";
import { pingStore, usePing } from "./ping-store";
import { pingTitle } from "./shine-model";
import styles from "./Shine.module.css";

const S = STRINGS.shine.ping;
/** Toast hold, and how long the compass marker lingers after a ping. */
export const PING_TOAST_MS = 4500;
export const PING_MARKER_MS = 20000;

export function RequisitionPingToast(): ReactElement {
  const active = usePing((state) => state.active);
  const reduced = useReducedMotion();
  const pop = useSpring("pop");
  const seq = active?.seq ?? 0;
  const [visibleSeq, setVisibleSeq] = useState(0);

  useEffect(() => {
    if (seq === 0) {
      setVisibleSeq(0);
      return undefined;
    }
    setVisibleSeq(seq);
    const hide = window.setTimeout(() => setVisibleSeq(0), PING_TOAST_MS);
    const drop = window.setTimeout(() => pingStore.dismiss(seq), PING_MARKER_MS);
    return () => {
      window.clearTimeout(hide);
      window.clearTimeout(drop);
    };
  }, [seq]);

  const show = active !== null && visibleSeq === active.seq;
  const lines: readonly string[] = S.lines;
  return (
    <div role="status" aria-live="polite" data-testid="ping-toast-host">
      <AnimatePresence>
        {show && (
          <motion.div
            key={active.seq}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
            transition={pop}
          >
            <GlassPanel className={styles["card"]} aria-label={S.region} data-testid="ping-toast">
              <span className={`${styles["cardIcon"]} ${styles["cardIconPing"]}`} aria-hidden="true">
                <Icon icon={BellRing} size={20} />
              </span>
              <span className={styles["cardBody"]}>
                <span className={styles["cardTitle"]}>{pingTitle(active.frac)}</span>
                <span className={styles["cardLine"]}>{lines[active.index] ?? ""}</span>
              </span>
              <span
                className={styles["pips"]}
                role="img"
                aria-label={formatString(S.pipLabel, { index: active.index + 1, count: active.count })}
              >
                {Array.from({ length: active.count }, (_, i) => (
                  <span key={i} className={styles["pip"]} data-on={i <= active.index} />
                ))}
              </span>
            </GlassPanel>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
