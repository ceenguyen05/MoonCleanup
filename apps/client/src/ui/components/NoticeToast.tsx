// One toast at a time under the compass (refusals, confirmations, rewards). Shared by the social and meta layers: each
// passes its own notice (with a sequence number so the same text twice still re-shows) and a vertical slot, so two layers
// never stack on one spot. Icon + text, never colour alone. Motion: transform and opacity (pop spring), a fade under
// reduced motion.

import { AnimatePresence, motion } from "motion/react";
import { Info, PackageOpen, TriangleAlert, CircleCheck } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { Icon } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { useReducedMotion, useSpring } from "../ui-context";
import { DotLight } from "./GlassPanel";
import styles from "./NoticeToast.module.css";

export interface NoticeLike {
  readonly seq: number;
  readonly tone: "ok" | "info" | "warn";
  readonly text: string;
  readonly reward: boolean;
}

const NOTICE_MS = 3800;
/** The same text and tone again within this window while it still shows becomes one toast with a count. */
const COALESCE_MS = 2500;

interface Shown {
  readonly seq: number;
  /** Motion key: kept across coalesced repeats so the toast does not re-pop. */
  readonly key: number;
  readonly count: number;
}
const LANE_COUNT = 4;

/**
 * Rows in use under the compass. Several layers share a preferred slot (Survey, Social, Progression and Beacon Run all
 * ask for 0), so a toast claims the first free row at or below its slot while it shows and frees it on hide; two toasts
 * never draw on one spot. Module state is fine: there is one UI root per page.
 */
const claimedLanes = new Set<number>();

function claimLane(preferred: number): number {
  for (let lane = preferred; lane < LANE_COUNT; lane++) {
    if (!claimedLanes.has(lane)) {
      claimedLanes.add(lane);
      return lane;
    }
  }
  for (let lane = 0; lane < preferred; lane++) {
    if (!claimedLanes.has(lane)) {
      claimedLanes.add(lane);
      return lane;
    }
  }
  return preferred; // all rows busy: overlap the preferred one rather than drop the notice
}

export function NoticeToast({
  notice,
  slot,
  testId,
}: {
  readonly notice: NoticeLike | null;
  /** Vertical slot under the compass: 0 is the first toast row, 1 the next. */
  readonly slot: 0 | 1 | 2;
  readonly testId: string;
}): ReactElement {
  const pop = useSpring("pop");
  const reduced = useReducedMotion();
  const [shown, setShown] = useState<Shown>({ seq: 0, key: 0, count: 1 });
  const last = useRef<{ text: string; tone: string; at: number; key: number; count: number; showing: boolean } | null>(
    null,
  );
  useEffect(() => {
    if (notice === null) return undefined;
    const at = performance.now();
    const prev = last.current;
    const twin =
      prev !== null &&
      prev.showing &&
      prev.text === notice.text &&
      prev.tone === notice.tone &&
      at - prev.at <= COALESCE_MS;
    const key = twin ? prev.key : notice.seq;
    const count = twin ? prev.count + 1 : 1;
    last.current = { text: notice.text, tone: notice.tone, at, key, count, showing: true };
    setShown({ seq: notice.seq, key, count });
    const id = window.setTimeout(() => {
      if (last.current !== null) last.current = { ...last.current, showing: false };
      setShown((current) => ({ ...current, seq: 0 }));
    }, NOTICE_MS);
    return () => window.clearTimeout(id);
  }, [notice]);
  const shownSeq = shown.seq;
  const visible = notice !== null && notice.seq === shownSeq ? notice : null;
  const showing = visible !== null;
  const [lane, setLane] = useState<number>(slot);
  // Layout effect: the lane is claimed before paint, so two toasts never share a lane for a frame.
  useLayoutEffect(() => {
    if (!showing) return undefined;
    const claimed = claimLane(slot);
    setLane(claimed);
    return () => {
      claimedLanes.delete(claimed);
    };
  }, [showing, slot]);
  return (
    <div className={styles["dock"]} data-slot={lane} role="status" aria-live="polite" aria-atomic="true">
      <AnimatePresence mode="popLayout">
        {visible !== null && (
          <motion.div
            key={shown.key}
            className={`${styles["notice"]} ${styles[visible.tone] ?? ""}`}
            data-testid={testId}
            data-tone={visible.tone}
            data-reward={visible.reward}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: -14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
            transition={pop}
          >
            <span className={styles["glyph"]}>
              <Icon
                icon={
                  visible.reward
                    ? PackageOpen
                    : visible.tone === "warn"
                      ? TriangleAlert
                      : visible.tone === "ok"
                        ? CircleCheck
                        : Info
                }
                size={20}
              />
            </span>
            <span className={styles["text"]}>{visible.text}</span>
            {shown.count > 1 && <span className={styles["count"]}>{`×${shown.count}`}</span>}
            {visible.reward && <DotLight />}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
