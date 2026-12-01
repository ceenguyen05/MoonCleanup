// First-night guidance (M3-W1-T02): a short, one-time coach that follows DOT's own first-night line. Staged from the suit slice
// (day ring + Crown Lamp): a sundown heads-up, a lamp reminder if the lamp is still off once night has settled, and a small
// thank-you when it comes on. Shown once per profile (localStorage), only with a lamp to switch on, never blocks input and
// holds for a fixed time. Display only; timing and thresholds live in onboarding-pacing.

import { AnimatePresence, motion } from "motion/react";
import { memo, useEffect, useRef, useState, type ReactElement } from "react";
import { DotLight } from "../components/GlassPanel";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring, useUiSelector } from "../ui-context";
import {
  FIRST_NIGHT_STORAGE_KEY,
  NIGHT_LAMP_DELAY_MS,
  NIGHT_LAMP_ON_HOLD_MS,
  NIGHT_TIP_HOLD_MS,
  nightTipFor,
  type NightTip,
} from "./onboarding-pacing";
import styles from "./Onboarding.module.css";

function readStored(): string | null {
  try {
    return window.localStorage.getItem(FIRST_NIGHT_STORAGE_KEY);
  } catch {
    return null;
  }
}
function writeStored(value: string): void {
  try {
    window.localStorage.setItem(FIRST_NIGHT_STORAGE_KEY, value);
  } catch {
    // Storage blocked: the guide may show again next session, which is harmless.
  }
}

export const FirstNightGuide = memo(function FirstNightGuide(): ReactElement {
  const isDay = useUiSelector((state) => state.suit.day.isDay);
  const minutes = useUiSelector((state) => state.suit.day.minutesToTerminator);
  const lampLevel = useUiSelector((state) => state.suit.lampLevel);
  const lampMode = useUiSelector((state) => state.suit.lampMode);
  const reduced = useReducedMotion();
  const ui = useSpring("ui");
  const [tip, setTip] = useState<NightTip | null>(null);
  const lampWasOff = useRef(false);
  const shownDusk = useRef(false);
  const hideTimer = useRef<number | null>(null);

  const show = (next: NightTip, holdMs: number): void => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    setTip(next);
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      setTip(null);
    }, holdMs);
  };
  useEffect(
    () => () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    },
    [],
  );

  const minuteBucket = minutes < 3 ? Math.ceil(minutes) : 3;
  useEffect(() => {
    if (readStored() === "done") return undefined;
    if (lampLevel <= 0) return undefined;
    if (!isDay && lampMode === "off") {
      // Night, lamp off: let DOT's own line land first, then remind.
      const delay = window.setTimeout(() => {
        lampWasOff.current = true;
        show("lampOff", NIGHT_TIP_HOLD_MS);
      }, NIGHT_LAMP_DELAY_MS);
      return () => window.clearTimeout(delay);
    }
    const wanted = nightTipFor({ isDay, minutesToTerminator: minutes, lampLevel, lampMode }, lampWasOff.current);
    if (wanted === "lampOn") {
      lampWasOff.current = false;
      writeStored("done");
      show("lampOn", NIGHT_LAMP_ON_HOLD_MS);
    } else if (!isDay && !lampWasOff.current) {
      writeStored("done"); // the lamp was already on when night fell: nothing to teach
    } else if (wanted === "dusk" && !shownDusk.current) {
      shownDusk.current = true;
      show("dusk", NIGHT_TIP_HOLD_MS);
    }
    return undefined;
    // `minutes` only matters through its bucket (dusk window); `show` is stable enough (refs and a state setter).
  }, [isDay, minuteBucket, lampLevel, lampMode]);

  const N = STRINGS.coach.night;
  const text =
    tip === null
      ? null
      : tip === "dusk"
        ? formatString(N.dusk, { n: Math.max(1, Math.round(minutes)) })
        : tip === "lampOff"
          ? N.lampOff
          : N.lampOn;

  return (
    <div className={styles["dotHost"]} role="status" aria-live="polite" data-testid="hud-first-night">
      <AnimatePresence initial={false} mode="wait">
        {tip !== null && text !== null && (
          <motion.div
            key={tip}
            className={styles["dotLine"]}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
            transition={ui}
          >
            <DotLight />
            <span className={styles["dotTag"]}>{N.tag}</span>
            <span className={styles["dotText"]}>{text}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
