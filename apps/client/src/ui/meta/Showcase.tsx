// Showcase Moon panel and Beacon Run (M2-W11): the free-roam panel (free build and photo mode notes, banked points, Beacon
// Run leg picker with best times, start / cancel), the live run HUD (timer written straight to the DOM, pace medal as text)
// and the result card (medal stamp, time, points, personal best). Display only: every action calls a `MetaIntentPort`
// intent and the sim answers with events. Pickers are prev / next buttons, so keyboard and gamepad reach them.

import { AnimatePresence, motion } from "motion/react";
import { Camera, ChevronLeft, ChevronRight, Hammer, Medal, Play, Square, Timer, Trophy, X } from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, useState, type ReactElement } from "react";
import type { BeaconRunMedal } from "@moon-cleanup/shared";
import { DotLight, GlassPanel } from "../components/GlassPanel";
import { Icon } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring } from "../ui-context";
import { useMetaIntents } from "./meta-intents";
import { RenewalBlock } from "./Renewal";
import {
  beaconLabel,
  endingTable,
  formatTimeMs,
  legKey,
  medalTimes,
  paceMedal,
  paceText,
  placedBeacons,
  stepBeacon,
} from "./meta-model";
import { useMeta, useMetaStore } from "./meta-store";
import styles from "./Meta.module.css";

const S = STRINGS.showcase;
/** Attribute the module's gamepad `navigate` looks for to move focus inside an open Showcase / Locker panel. */
import { META_NAV_ATTR } from "../nav-attrs";
export { META_NAV_ATTR };
const RESULT_MS = 9000;

function Picker({
  label,
  index,
  set,
  onChange,
}: {
  readonly label: string;
  readonly index: number;
  readonly set: readonly boolean[];
  readonly onChange: (next: number) => void;
}): ReactElement {
  const placed = set[index] === true;
  return (
    <div className={styles["picker"]} role="group" aria-label={label}>
      <span className={styles["hint"]}>{label}</span>
      <button
        type="button"
        className={styles["step"]}
        aria-label={formatString(S.pickerPrev, { label })}
        onClick={() => onChange(stepBeacon(set, index, -1))}
      >
        <Icon icon={ChevronLeft} size={20} />
      </button>
      <span className={styles["pickerValue"]} data-testid="showcase-picker">
        {beaconLabel(index, placed)}
      </span>
      <button
        type="button"
        className={styles["step"]}
        aria-label={formatString(S.pickerNext, { label })}
        onClick={() => onChange(stepBeacon(set, index, 1))}
      >
        <Icon icon={ChevronRight} size={20} />
      </button>
    </div>
  );
}

export function ShowcasePanel(): ReactElement {
  const store = useMetaStore();
  const intents = useMetaIntents();
  const showcase = useMeta((state) => state.showcase);
  const run = useMeta((state) => state.run);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);
  const table = useMemo(() => endingTable(), []);
  const placed = useMemo(() => placedBeacons(showcase.beaconsSet), [showcase.beaconsSet]);
  const [from, setFrom] = useState(() => placed[0] ?? 0);
  const [to, setTo] = useState(() => placed[1] ?? placed[0] ?? 0);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);
  const best = showcase.bests[legKey(from, to)];
  const enough = placed.length >= 2;
  const start = (): void => {
    if (!enough) {
      store.notify("info", S.runNoBeacons);
      return;
    }
    if (from === to) {
      store.notifyReject("same_beacon");
      return;
    }
    intents.beaconRunStart(from, to);
    store.setShowcasePanelOpen(false);
  };
  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="showcase-panel"
        {...{ [META_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setShowcasePanelOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={Trophy} size={24} />
            <h2 id={titleId} className={styles["title"]}>
              {S.title}
            </h2>
            <button
              type="button"
              className={styles["close"]}
              aria-label={`${S.close} (${S.closeHint})`}
              data-testid="showcase-close"
              onClick={() => store.setShowcasePanelOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          <p className={styles["hint"]}>{S.intro}</p>
          <ul className={styles["rewardList"]}>
            {table.showcase.freeBuild && (
              <li>
                <Icon icon={Hammer} size={20} /> {S.freeBuild}
              </li>
            )}
            {table.showcase.photoMode && (
              <li>
                <Icon icon={Camera} size={20} /> {S.photoMode}
              </li>
            )}
            <li data-testid="showcase-points">
              <Icon icon={Medal} size={20} /> {S.pointsLabel}: {showcase.points} ({S.pointsHint})
            </li>
          </ul>
          <RenewalBlock />
          <h3 className={styles["heading"]}>{S.runHeading}</h3>
          <p className={styles["hint"]}>{enough ? S.runHint : S.runNoBeacons}</p>
          {enough && (
            <>
              <Picker label={S.runFrom} index={from} set={showcase.beaconsSet} onChange={setFrom} />
              <Picker label={S.runTo} index={to} set={showcase.beaconsSet} onChange={setTo} />
              <p className={styles["hint"]} data-testid="showcase-best">
                {best === undefined ? S.runNoBest : formatString(S.runBest, { time: formatTimeMs(best) })}
              </p>
            </>
          )}
          <div className={styles["actions"]}>
            {run === null ? (
              <button
                type="button"
                className={styles["go"]}
                aria-disabled={!enough}
                aria-label={formatString(S.runStartLabel, { from: beaconLabel(from, true), to: beaconLabel(to, true) })}
                data-blocked={!enough}
                data-testid="showcase-start"
                onClick={start}
              >
                <Icon icon={Play} size={20} /> {S.runStart}
              </button>
            ) : (
              <button
                type="button"
                className={styles["go"]}
                data-testid="showcase-cancel"
                onClick={() => intents.beaconRunCancel()}
              >
                <Icon icon={Square} size={20} /> {S.runCancel}
              </button>
            )}
          </div>
          <p className={styles["foot"]}>{S.closeHint}</p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

/** Live Beacon Run card. The timer and pace are written to the DOM from one rAF loop: no React render per frame. */
export function BeaconRunHud(): ReactElement {
  const intents = useMetaIntents();
  const run = useMeta((state) => state.run);
  const spring = useSpring("soft");
  const reduced = useReducedMotion();
  const table = useMemo(() => endingTable(), []);
  const timeRef = useRef<HTMLSpanElement | null>(null);
  const paceRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (run === null) return undefined;
    const times = medalTimes(run.parTimeS, table);
    let frame = 0;
    let lastMedal: BeaconRunMedal | null = null;
    let lastText = "";
    const tick = (): void => {
      const elapsedMs = Date.now() - run.startedAtMs;
      const text = formatTimeMs(elapsedMs);
      if (text !== lastText && timeRef.current !== null) {
        lastText = text;
        timeRef.current.textContent = text;
      }
      const medal = paceMedal(elapsedMs / 1000, times);
      if (medal !== lastMedal && paceRef.current !== null) {
        lastMedal = medal;
        paceRef.current.textContent = paceText(medal);
        paceRef.current.dataset["medal"] = medal;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [run, table]);
  return (
    <AnimatePresence>
      {run !== null && (
        <motion.div
          key="run"
          className={styles["runHud"]}
          data-testid="beacon-run-hud"
          role="group"
          aria-label={S.hudTitle}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
          transition={spring}
        >
          <GlassPanel strong className={styles["runPanel"] ?? ""}>
            <div className={styles["runHead"]}>
              <Icon icon={Timer} size={24} />
              <span className={styles["rowName"]}>
                {S.hudTitle}: {formatString(S.hudLeg, { from: run.fromBeacon + 1, to: run.toBeacon + 1 })}
              </span>
              <DotLight />
            </div>
            <span className={styles["runTime"]} ref={timeRef} aria-hidden="true">
              0.0
            </span>
            <div className={styles["runFoot"]}>
              <span className={styles["hint"]}>
                {formatString(S.runPar, { time: formatTimeMs(run.parTimeS * 1000) })}.{" "}
                <span ref={paceRef} data-medal="gold" data-testid="beacon-run-pace" />
              </span>
              <button
                type="button"
                className={styles["cancel"]}
                data-testid="beacon-run-cancel"
                onClick={() => intents.beaconRunCancel()}
              >
                {S.hudCancel}
              </button>
            </div>
            <span className={styles["hint"]}>
              {formatString(S.hudCancelHint, { s: table.showcase.beaconRun.cancelAfterOnFootS })}
            </span>
          </GlassPanel>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Result card of the last finished run: medal stamp, time, points, personal best. Auto-dismisses; Dismiss or Esc closes it. */
export const RunResultCard = memo(function RunResultCard(): ReactElement {
  const store = useMetaStore();
  const result = useMeta((state) => state.result);
  const spring = useSpring("pop");
  const reduced = useReducedMotion();
  useEffect(() => {
    if (result === null) return undefined;
    const id = window.setTimeout(() => store.dismissResult(), RESULT_MS);
    return () => window.clearTimeout(id);
  }, [result, store]);
  return (
    <AnimatePresence>
      {result !== null && (
        <motion.div
          key={result.seq}
          className={styles["result"]}
          role="status"
          aria-live="polite"
          data-testid="beacon-run-result"
          data-medal={result.medal}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
          transition={spring}
        >
          <GlassPanel strong className={styles["resultPanel"] ?? ""}>
            <motion.span
              className={styles["stamp"]}
              data-medal={result.medal}
              initial={reduced ? { opacity: 0 } : { opacity: 0, rotate: -16 }}
              animate={{ opacity: 1, rotate: -5 }}
              transition={spring}
              aria-hidden="true"
            >
              <Icon icon={Medal} size={32} />
            </motion.span>
            <span className={styles["resultBody"]}>
              <span className={styles["rowName"]}>
                {S.resultTitle}: {S.medals[result.medal]}
              </span>
              <span className={styles["rowMeta"]}>
                {formatString(S.resultTime, { time: formatTimeMs(result.timeMs) })}
              </span>
              <span className={styles["rowMeta"]}>
                {formatString(S.resultPoints, { n: result.points })}
                {result.trickPoints > 0 ? `. ${formatString(S.resultTricks, { n: result.trickPoints })}` : ""}
              </span>
              {result.personalBest && <span className={styles["pb"]}>{S.resultBest}</span>}
            </span>
            <button type="button" className={styles["cancel"]} onClick={() => store.dismissResult()}>
              {S.resultDismiss}
            </button>
          </GlassPanel>
        </motion.div>
      )}
    </AnimatePresence>
  );
});
