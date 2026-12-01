// Contract Fulfilled ending overlay (M2-W11): letterbox bars and captions over the sim-driven pullback, the railshot salute
// count, the DOT performance letter (typed line by line), the scrolling credits and the Contract Fulfilled card with the
// Fulfilment rewards and Continue. Phases are tick-driven by the sim (`ending.phase` events); the overlay animates from the
// local clock of each phase start. Skip: hold Esc (or press and hold the button) for `skipHoldS`; a keyboard or pad
// activation of the focused button skips at once; the gamepad B arms and a second press skips. Only the skip control and
// the card take the pointer, so the overlay never blocks game input. Reduced motion: no slide, no scroll, no typing delay.

import { AnimatePresence, motion } from "motion/react";
import { Award, PackageOpen, SkipForward, Sparkles, Trophy } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { DotLight, GlassPanel } from "../components/GlassPanel";
import { Icon } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring } from "../ui-context";
import { useMetaIntents } from "./meta-intents";
import { RenewalBlock } from "./Renewal";
import {
  endingTable,
  letterLines,
  phaseCaption,
  phaseDef,
  pullbackLine,
  revealedLines,
  saluteShots,
  timelineActive,
} from "./meta-model";
import { useMeta, useMetaStore } from "./meta-store";
import styles from "./Meta.module.css";

const S = STRINGS.ending;

/** Seconds since `startedAtMs`, refreshed `hz` times a second while `active`. */
function useElapsedS(startedAtMs: number, active: boolean, hz = 10): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000 / hz);
    return () => window.clearInterval(id);
  }, [active, startedAtMs, hz]);
  return Math.max(0, (now - startedAtMs) / 1000);
}

/** Hold-to-skip: Esc held, or the button pressed and held. Returns 0..1 progress and the pointer handlers. */
function useHoldToSkip(enabled: boolean, holdS: number, onDone: () => void) {
  const [pct, setPct] = useState(0);
  const raf = useRef(0);
  const startedAt = useRef(0);
  const done = useRef(onDone);
  done.current = onDone;
  const stop = useCallback(() => {
    cancelAnimationFrame(raf.current);
    startedAt.current = 0;
    setPct(0);
  }, []);
  const begin = useCallback(() => {
    if (!enabled || startedAt.current !== 0) return;
    startedAt.current = performance.now();
    const tick = (t: number): void => {
      const p = Math.min(1, (t - startedAt.current) / (holdS * 1000));
      setPct(p);
      if (p >= 1) {
        startedAt.current = 0;
        setPct(0);
        done.current();
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  }, [enabled, holdS]);
  useEffect(() => {
    if (!enabled) return undefined;
    const down = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.repeat) begin();
    };
    const up = (event: KeyboardEvent): void => {
      if (event.key === "Escape") stop();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      stop();
    };
  }, [enabled, begin, stop]);
  return { pct, begin, stop };
}

function SkipControl(): ReactElement {
  const store = useMetaStore();
  const intents = useMetaIntents();
  const skippable = useMeta((state) => state.ending.skippable);
  const armed = useMeta((state) => state.ending.skipArmedUntilMs > 0);
  const table = useMemo(() => endingTable(), []);
  const { pct, begin, stop } = useHoldToSkip(skippable, table.sequence.skipHoldS, () => intents.endingSkip());
  return (
    <div className={styles["skip"]} data-testid="ending-skip-box">
      <span className={styles["hint"]} id="ending-skip-hint">
        {skippable ? (armed ? S.skipArmed : S.skipHold) : S.skipLocked}
      </span>
      <button
        type="button"
        className={styles["go"]}
        aria-disabled={!skippable}
        aria-describedby="ending-skip-hint"
        data-testid="ending-skip"
        data-blocked={!skippable}
        onPointerDown={begin}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        onClick={(event) => {
          // A keyboard or pad activation (detail 0) is deliberate: skip at once. A mouse click is only the end of a hold.
          if (event.detail !== 0) return;
          if (!skippable) store.notifyReject("skip_locked");
          else intents.endingSkip();
        }}
      >
        <Icon icon={SkipForward} size={20} /> {S.skip}
        <span className={styles["holdBar"]} aria-hidden="true">
          <span className={styles["holdFill"]} style={{ transform: `scaleX(${pct})` }} />
        </span>
      </button>
    </div>
  );
}

function Pullback({ elapsedS, durationS }: { readonly elapsedS: number; readonly durationS: number }): ReactElement {
  return (
    <div className={styles["center"]} data-testid="ending-pullback">
      <h2 className={styles["bigTitle"]}>{S.pullbackTitle}</h2>
      <p className={styles["subLine"]}>{pullbackLine(elapsedS, durationS)}</p>
    </div>
  );
}

function Salute({ elapsedS }: { readonly elapsedS: number }): ReactElement {
  const table = endingTable();
  const total = table.sequence.saluteRailshots;
  const shots = saluteShots(elapsedS, table.sequence.saluteIntervalS, total);
  return (
    <div className={styles["center"]} data-testid="ending-salute">
      <h2 className={styles["bigTitle"]}>{S.saluteTitle}</h2>
      <p className={styles["subLine"]}>{S.saluteLine}</p>
      <p className={styles["counter"]} aria-label={formatString(S.saluteCount, { n: shots, total })}>
        {formatString(S.saluteCount, { n: shots, total })}
      </p>
    </div>
  );
}

function Letter({ elapsedS }: { readonly elapsedS: number }): ReactElement {
  const reduced = useReducedMotion();
  const stats = useMeta((state) => state.ending.stats);
  const table = endingTable();
  const lines = useMemo(() => letterLines(stats, table.sequence.statKeys), [stats, table]);
  const shown = reduced ? lines.length : revealedLines(elapsedS, table.sequence.letterMsPerLine, lines.length);
  return (
    <GlassPanel strong className={styles["letter"] ?? ""}>
      <div data-testid="ending-letter" role="document" aria-label={S.letterHeading}>
        {lines.map((line, index) => (
          <p
            key={index}
            className={`${styles["letterLine"]} ${index === 0 ? styles["letterHead"] : ""}`}
            data-shown={index < shown}
            aria-hidden={index < shown ? undefined : true}
          >
            {line === "" ? " " : line}
          </p>
        ))}
      </div>
    </GlassPanel>
  );
}

function Credits({ durationS }: { readonly durationS: number }): ReactElement {
  return (
    <div className={styles["credits"]} data-testid="ending-credits">
      <div className={styles["creditsRoll"]} style={{ animationDuration: `${durationS}s` }}>
        <h2 className={styles["bigTitle"]}>{S.creditsHeading}</h2>
        {S.credits.map((line) => (
          <p key={line} className={styles["creditLine"]}>
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}

function FulfilledCard(): ReactElement {
  const store = useMetaStore();
  const intents = useMetaIntents();
  const ending = useMeta((state) => state.ending);
  const spring = useSpring("pop");
  const reduced = useReducedMotion();
  const ref = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  const { rewards } = ending;
  return (
    <div className={styles["scrim"]}>
      <motion.section
        className={styles["card"]}
        role="dialog"
        aria-modal="false"
        aria-label={S.cardTitle}
        data-testid="ending-card"
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={spring}
      >
        <GlassPanel strong className={styles["cardPanel"] ?? ""}>
          <motion.span
            className={styles["stamp"]}
            initial={reduced ? { opacity: 0 } : { opacity: 0, rotate: -14, y: -16 }}
            animate={{ opacity: 1, rotate: -4, y: 0 }}
            transition={spring}
            aria-hidden="true"
          >
            <Icon icon={Trophy} size={32} />
          </motion.span>
          <h2 className={styles["bigTitle"]}>{S.cardTitle}</h2>
          <p className={styles["subLine"]}>{ending.skippedByAll ? S.cardSkippedByAll : S.cardSub}</p>
          <h3 className={styles["heading"]}>{S.cardRewards}</h3>
          {rewards === null ? (
            <p className={styles["hint"]} data-testid="ending-rewards-waiting">
              {S.cardWaiting} <DotLight />
            </p>
          ) : (
            <ul className={styles["rewardList"]} data-testid="ending-rewards">
              <li>
                <Icon icon={Award} size={20} /> {formatString(S.cardAchievement, { name: rewards.achievementName })}
              </li>
              <li>
                <Icon icon={PackageOpen} size={20} /> {formatString(S.cardLocker, { name: rewards.lockerName })}
              </li>
              <li>
                <Icon icon={Sparkles} size={20} /> {formatString(S.cardTenure, { xp: rewards.tenureBonusXp })}
              </li>
              <li>
                <Icon icon={Award} size={20} /> {formatString(S.cardCommendations, { n: rewards.commendations })}
              </li>
              {rewards.pendingOffline > 0 && (
                <li className={styles["hint"]}>{formatString(S.cardPendingOffline, { n: rewards.pendingOffline })}</li>
              )}
            </ul>
          )}
          <RenewalBlock />
          <button
            ref={ref}
            type="button"
            className={styles["go"]}
            aria-disabled={ending.continuing}
            data-testid="ending-continue"
            onClick={() => {
              if (ending.continuing) return;
              store.markContinuing();
              intents.endingContinue();
            }}
          >
            {ending.continuing ? S.cardContinuing : S.cardContinue}
          </button>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

/** Mounted by UiRoot while a shift is playable; renders nothing outside the ending. */
export function EndingOverlay(): ReactElement | null {
  const ending = useMeta((state) => state.ending);
  const reduced = useReducedMotion();
  const table = useMemo(() => endingTable(), []);
  const { phase } = ending;
  const timeline = timelineActive(phase);
  const elapsedS = useElapsedS(ending.phaseStartedAtMs, timeline);
  if (phase === "none") return null;
  if (phase === "card") return <FulfilledCard />;
  const def = phaseDef(table, phase);
  return (
    <div className={styles["ending"]} data-testid="ending-overlay" data-phase={phase}>
      <motion.div
        className={`${styles["bar"]} ${styles["barTop"]}`}
        aria-hidden="true"
        initial={reduced ? { opacity: 0 } : { y: "-100%" }}
        animate={{ y: 0, opacity: 1 }}
        transition={reduced ? fadeTransition("in", true) : { type: "spring", stiffness: 160, damping: 22, mass: 1.4 }}
      />
      <motion.div
        className={`${styles["bar"]} ${styles["barBottom"]}`}
        aria-hidden="true"
        initial={reduced ? { opacity: 0 } : { y: "100%" }}
        animate={{ y: 0, opacity: 1 }}
        transition={reduced ? fadeTransition("in", true) : { type: "spring", stiffness: 160, damping: 22, mass: 1.4 }}
      />
      <p className={styles["srOnly"]} role="status" aria-live="polite">
        {phaseCaption(phase)}
      </p>
      <AnimatePresence mode="wait">
        <motion.div
          key={phase}
          className={styles["phase"]}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
          transition={fadeTransition("in", reduced)}
        >
          {phase === "pullback" && <Pullback elapsedS={elapsedS} durationS={def.durationS} />}
          {phase === "salute" && <Salute elapsedS={elapsedS} />}
          {phase === "letter" && <Letter elapsedS={elapsedS} />}
          {phase === "credits" && <Credits durationS={def.durationS} />}
        </motion.div>
      </AnimatePresence>
      <SkipControl />
    </div>
  );
}
