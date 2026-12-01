// Shine milestone card under the Shine panel: a 0-100 % bar with a diamond tick at each milestone (filled = reached, hollow =
// not yet, so state is never colour alone), the next-milestone line, and, when more than one crew member contributed, the
// shared-Shine split. The Shine value is the shared store's `shine.pct` (already the whole shift's Shine in co-op).

import { motion } from "motion/react";
import { memo, type CSSProperties, type ReactElement } from "react";
import { GlassPanel } from "../components/GlassPanel";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useUiSelector } from "../ui-context";
import {
  contributorText,
  isTickReached,
  milestoneLabel,
  nextMilestoneText,
  SHINE_TICK_PCTS,
  tickFraction,
  tickLabel,
  trackFraction,
} from "./shine-model";
import { useShineExtra } from "./shine-store";
import styles from "./Shine.module.css";

const S = STRINGS.shine.milestones;

function fractionStyle(tick: number): CSSProperties {
  return { "--f": tickFraction(tick) } as CSSProperties;
}

/** One diamond; pops once (scale on a decorative shape) when it flips to reached after mount. */
function TickMark({ tick, reached }: { readonly tick: number; readonly reached: boolean }): ReactElement {
  const reduced = useReducedMotion();
  return (
    <li
      className={styles["tick"]}
      style={fractionStyle(tick)}
      data-reached={reached}
      aria-label={tickLabel(tick, reached)}
      data-testid="shine-tick"
    >
      <motion.span
        className={styles["diamond"]}
        style={{ rotate: 45 }}
        initial={false}
        animate={reached && !reduced ? { scale: [1, 1.6, 1] } : { scale: 1 }}
        transition={reduced ? { duration: 0 } : { duration: 0.42, ease: [0.16, 1, 0.3, 1] }}
      />
    </li>
  );
}

export const ShineMilestones = memo(function ShineMilestones(): ReactElement {
  const pct = useUiSelector((state) => state.shine.pct);
  const contributors = useShineExtra((state) => state.contributors);
  const shared = contributors.length > 1;
  const ticks = SHINE_TICK_PCTS;
  return (
    <GlassPanel
      as="section"
      className={styles["milestones"]}
      aria-label={shared ? formatString(S.sharedLabel, { count: contributors.length }) : S.region}
      data-testid="shine-milestones"
    >
      <div className={styles["head"]}>
        <span className={styles["caption"]}>{shared ? S.shared : S.caption}</span>
        <span className={styles["next"]}>{nextMilestoneText(pct)}</span>
      </div>
      <div
        className={styles["track"]}
        role="group"
        aria-label={milestoneLabel(pct)}
        data-testid="shine-milestone-track"
      >
        <span className={styles["fill"]} style={{ transform: `scaleX(${trackFraction(pct)})` }} />
        <ul className={styles["ticks"]}>
          {ticks.map((tick) => (
            <TickMark key={tick} tick={tick} reached={isTickReached(pct, tick)} />
          ))}
        </ul>
      </div>
      <ul className={styles["tickLabels"]} aria-hidden="true">
        {ticks.map((tick) => (
          <li
            key={tick}
            className={styles["tickLabel"]}
            style={fractionStyle(tick)}
            data-tick={tick}
            data-reached={isTickReached(pct, tick)}
          >
            {tick}
          </li>
        ))}
      </ul>
      {shared && (
        <ul className={styles["crew"]} data-testid="shine-crew">
          {contributors.map((row) => (
            <li key={row.id} className={styles["crewChip"]} data-local={row.local}>
              <span className={styles["crewDot"]} aria-hidden="true" />
              {contributorText(row)}
            </li>
          ))}
        </ul>
      )}
    </GlassPanel>
  );
});
