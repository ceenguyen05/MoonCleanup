// Shine milestone celebration: an Inspector's Stamp card that thumps in with the `pop` spring (reduced motion: a 120 ms fade),
// counts the percent up from the previous milestone, and leaves on its own after a few seconds. Never takes input or focus.

import { AnimatePresence, motion } from "motion/react";
import { Stamp } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { Icon } from "../icons/Icon";
import { TickNumber } from "../components/TickNumber";
import { fadeTransition } from "../motion/presets";
import { STRINGS } from "../strings";
import { useReducedMotion, useSpring } from "../ui-context";
import { SHINE_MILESTONE_PCTS, stampLine } from "./shine-model";
import { shineExtraStore, useShineExtra } from "./shine-store";
import styles from "./Shine.module.css";

const S = STRINGS.shine.stamp;
/** How long the stamp stays up. */
export const STAMP_HOLD_MS = 4200;

function previousMilestone(pct: number): number {
  let previous = 0;
  for (const value of SHINE_MILESTONE_PCTS) if (value < pct) previous = value;
  return previous;
}

const formatWhole = (value: number): string => `${Math.round(value)}%`;

function StampCard({ pct }: { readonly pct: number }): ReactElement {
  const reduced = useReducedMotion();
  const pop = useSpring("pop");
  // Counts from the previous milestone to this one: mount at the old value, then move on the next tick.
  const [shown, setShown] = useState(() => previousMilestone(pct));
  useEffect(() => {
    const id = window.setTimeout(() => setShown(pct), reduced ? 0 : 160);
    return () => window.clearTimeout(id);
  }, [pct, reduced]);
  return (
    <motion.div
      className={styles["stamp"]}
      initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 1.35, rotate: -6, y: -12 }}
      animate={{ opacity: 1, scale: 1, rotate: 0, y: 0 }}
      exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
      transition={pop}
      data-testid="shine-stamp"
    >
      <span className={styles["stampIcon"]} aria-hidden="true">
        <Icon icon={Stamp} size={32} />
      </span>
      <span className={styles["stampBody"]}>
        <span className={styles["caption"]}>{S.eyebrow}</span>
        <span className={styles["stampTitle"]} aria-hidden="true">
          <TickNumber value={shown} format={formatWhole} flash={false} /> Shine
        </span>
        <span className={styles["stampLine"]}>{stampLine(pct)}</span>
      </span>
    </motion.div>
  );
}

/** Mounted once by `ShineHud`. Announces politely (the card is the live region). */
export function MilestoneStamp(): ReactElement {
  const milestone = useShineExtra((state) => state.milestone);
  const seq = milestone?.seq ?? 0;
  useEffect(() => {
    if (seq === 0) return undefined;
    const id = window.setTimeout(() => shineExtraStore.dismissMilestone(seq), STAMP_HOLD_MS);
    return () => window.clearTimeout(id);
  }, [seq]);
  return (
    <div className={styles["stampHost"]} role="status" aria-live="polite" data-testid="shine-stamp-host">
      <AnimatePresence>{milestone !== null && <StampCard key={milestone.seq} pct={milestone.pct} />}</AnimatePresence>
    </div>
  );
}
