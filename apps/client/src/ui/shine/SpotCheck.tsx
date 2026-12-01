// Spot Check UI: an expanding range ring (with the range printed under it), a ground arrow that tracks the nearest non-Polished
// plot while the ping is live, and a short result card (found / all clear / recharging). The arrow's rotation is written
// straight to the DOM by `setSpotCheckArrow` (no React per frame); everything else is store-driven and change-only.

import { AnimatePresence, motion } from "motion/react";
import { Radar } from "lucide-react";
import { useEffect, type ReactElement } from "react";
import { GlassPanel } from "../components/GlassPanel";
import { Icon } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring } from "../ui-context";
import { bearingName, distanceText } from "./shine-model";
import { SPOT_ARROW_ATTR, spotCheckStore, useSpotCheck } from "./spot-check-store";
import styles from "./Shine.module.css";

const S = STRINGS.shine.spotCheck;
/** How long the result card stays up (the arrow keeps tracking after it). */
export const SPOT_CARD_HOLD_MS = 6000;
const RING_MS = 0.9;

/** Pulse ring + range label, replayed on every answered ping (`seq`). */
function RangeRing(): ReactElement | null {
  const seq = useSpotCheck((state) => state.seq);
  const phase = useSpotCheck((state) => state.phase);
  const rangeM = useSpotCheck((state) => state.rangeM);
  const reduced = useReducedMotion();
  const show = seq > 0 && phase !== "cooldown" && phase !== "idle";
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          key={seq}
          className={styles["overlay"]}
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
          data-testid="spot-ring"
        >
          <motion.div
            className={styles["ring"]}
            initial={reduced ? { opacity: 0 } : { opacity: 0.9, scale: 0.35 }}
            animate={reduced ? { opacity: [0, 1, 0] } : { opacity: [0.9, 0.9, 0], scale: 1.9 }}
            transition={{ duration: reduced ? 0.6 : RING_MS, ease: [0.16, 1, 0.3, 1] }}
            aria-hidden="true"
          >
            <svg viewBox="0 0 100 100" fill="none">
              <circle cx="50" cy="50" r="48" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
              <circle
                cx="50"
                cy="50"
                r="33"
                stroke="currentColor"
                strokeWidth="2"
                strokeDasharray="3 6"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </motion.div>
          <motion.span
            className={styles["ringLabel"]}
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 1, 1, 0] }}
            transition={{ duration: 1.8, times: [0, 0.15, 0.7, 1] }}
            aria-hidden="true"
          >
            {formatString(S.ringLabel, { range: distanceText(rangeM) })}
          </motion.span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Ground arrow with the live distance; visible while a found plot is tracked. */
function GroundArrow(): ReactElement | null {
  const tracking = useSpotCheck((state) => state.phase === "found" && state.bearingDeg !== null);
  const plot = useSpotCheck((state) => state.plotLabel);
  const distance = useSpotCheck((state) => state.distanceM);
  if (!tracking || plot === null) return null;
  const dist = distanceText(distance);
  return (
    <div
      className={styles["arrowHost"]}
      role="img"
      aria-label={formatString(S.arrowLabel, { plot, distance: dist })}
      data-testid="spot-arrow"
    >
      <span className={styles["arrow"]} {...{ [SPOT_ARROW_ATTR]: "" }}>
        <svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <path
            d="M24 6 L38 34 L24 28 L10 34 Z"
            fill="currentColor"
            stroke="var(--mc-graphite)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span className={styles["arrowDistance"]} aria-hidden="true">
        {dist}
      </span>
    </div>
  );
}

/** Result card: found / all clear / recharging. Auto-dismisses; polite live region. */
function ResultCard(): ReactElement {
  const seq = useSpotCheck((state) => state.seq);
  const open = useSpotCheck((state) => state.cardOpen);
  const phase = useSpotCheck((state) => state.phase);
  const plot = useSpotCheck((state) => state.plotLabel);
  const distance = useSpotCheck((state) => state.distanceM);
  const bearing = useSpotCheck((state) => state.bearingDeg);
  const rangeM = useSpotCheck((state) => state.rangeM);
  const cooldownS = useSpotCheck((state) => state.cooldownS);
  const reduced = useReducedMotion();
  const pop = useSpring("pop");

  useEffect(() => {
    if (!open) return undefined;
    const id = window.setTimeout(() => spotCheckStore.dismissCard(seq), SPOT_CARD_HOLD_MS);
    return () => window.clearTimeout(id);
  }, [open, seq]);

  let title: string = S.foundTitle;
  let line: string = "";
  let note: string | null = null;
  if (phase === "found" && plot !== null && bearing !== null) {
    line = formatString(S.foundBody, { plot });
    note = `${formatString(S.foundDistance, { distance: distanceText(distance), dir: bearingName(bearing) })}. ${S.tracking}`;
  } else if (phase === "none") {
    title = S.noneTitle;
    line = formatString(S.noneBody, { range: distanceText(rangeM) });
  } else {
    title = S.cooldownTitle;
    line = formatString(S.cooldownBody, { s: cooldownS });
  }

  return (
    <div role="status" aria-live="polite" data-testid="spot-card-host">
      <AnimatePresence>
        {open && (
          <motion.div
            key={seq}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
            transition={pop}
          >
            <GlassPanel className={styles["card"]} aria-label={S.region} data-testid="spot-card">
              <span className={styles["cardIcon"]} aria-hidden="true">
                <Icon icon={Radar} size={20} />
              </span>
              <span className={styles["cardBody"]}>
                <span className={styles["cardTitle"]}>{title}</span>
                <span className={styles["cardLine"]}>{line}</span>
                {note !== null && <span className={styles["cardLine"]}>{note}</span>}
              </span>
            </GlassPanel>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The ring and the arrow (full-screen overlays). The card lives in the bottom stack (`ShineHud`). */
export function SpotCheckOverlays(): ReactElement {
  return (
    <>
      <RangeRing />
      <GroundArrow />
    </>
  );
}

export { ResultCard as SpotCheckCard };
