import { DockGroup } from "../components/ShiftActions";
// Break Room UI: launcher chips, the Puck Toss panel + live round HUD (charge meter, aim, flight timer, ring result, round board)
// and the Notice Board panel (preset phrases, free text for Staff and up, remove for the author or Staff and up, list).
// Display only: every action calls `BreakRoomIntentPort`; the sim answers with events (see `app/break-room-wiring.ts`).
// State is icon + text, never colour alone. The charge meter and flight timer are written to the DOM from rAF loops that only
// run while charging / in flight (transform scaleX on a bar, never on text or icons). Keys: Home (Puck Toss; hold to charge in a
// round), End (Notice Board), Left / Right arrows (aim, only while a round is active). Buttons cover pointer, keyboard Enter and gamepad confirm.

import { AnimatePresence, motion } from "motion/react";
import {
  ChevronLeft,
  ChevronRight,
  Medal,
  Megaphone,
  Pin,
  Play,
  Square,
  Target,
  Trash2,
  Trophy,
  X,
} from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, useState, type ReactElement } from "react";
import { NOTICE_PHRASE_IDS, PUCK_TOSS_CHARGE_MAX, type NoticePhraseId, type NoticeRow } from "@moon-cleanup/shared";
import { DotLight, GlassPanel } from "../components/GlassPanel";
import { NoticeToast } from "../components/NoticeToast";
import { Icon } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { useProgression } from "../progression/progression-store";
import { useSocial } from "../social/social-store";
import { useReducedMotion, useSpring, useUiSelector } from "../ui-context";
import { HOLD_MIN_MS, aimText, chargeAt, landingText, roleAtLeastStaff } from "./break-room-model";
import { useBreakRoomIntents } from "./break-room-intents";
import { BREAK_ROOM_STRINGS as S, NOTICE_TEXT_MAX, formatBreak } from "./break-room-strings";
import { useBreakRoom, useBreakRoomStore } from "./break-room-store";
import styles from "./BreakRoom.module.css";

/** Attribute the module's gamepad `navigate` looks for to move focus inside the open Break Room panels. */
import { BREAK_ROOM_NAV_ATTR } from "../nav-attrs";
import { useHudLive } from "../hud-live";
export { BREAK_ROOM_NAV_ATTR };
export const PUCK_TOSS_KEY = "Home";
export const NOTICE_BOARD_KEY = "End";
export const AIM_LEFT_KEY = "ArrowLeft";
export const AIM_RIGHT_KEY = "ArrowRight";
const RESULT_MS = 10000;

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

function noticeText(row: NoticeRow): string {
  if (row.phraseId !== null) return S.phrases[row.phraseId];
  return row.text ?? "";
}

/** Window keys: Home / End panels, hold Home to charge in a round, Left / Right arrows aim (round only, consumed). */
function BreakRoomKeys(): null {
  const store = useBreakRoomStore();
  const intents = useBreakRoomIntents();
  const shellHidden = !useHudLive();
  const menuOpen = useUiSelector((s) => s.menus.open !== null || s.menus.modal !== null) || shellHidden;
  useEffect(() => {
    const plain = (e: KeyboardEvent): boolean => !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey);
    const onDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || isEditable(e.target) || menuOpen || !plain(e)) return;
      const inRound = store.getState().round !== null;
      if (e.code === PUCK_TOSS_KEY) {
        e.preventDefault();
        if (e.repeat) return;
        if (inRound) store.beginCharge();
        else store.togglePuck();
      } else if (e.code === NOTICE_BOARD_KEY && !e.repeat && !inRound) {
        e.preventDefault();
        store.toggleNotice();
      }
    };
    // Aim (ArrowLeft / ArrowRight) is live only while a round is active and is consumed then (capture phase, so the robot
    // card and the avatar controls never see these arrows mid-round); outside a round the arrows are untouched.
    const onAimDown = (e: KeyboardEvent): void => {
      if (e.code !== AIM_LEFT_KEY && e.code !== AIM_RIGHT_KEY) return;
      if (store.getState().round === null || isEditable(e.target) || menuOpen || !plain(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      store.nudgeAim(e.code === AIM_LEFT_KEY ? -1 : 1);
    };
    const onAimUp = (e: KeyboardEvent): void => {
      if (e.code !== AIM_LEFT_KEY && e.code !== AIM_RIGHT_KEY) return;
      if (store.getState().round === null || isEditable(e.target) || menuOpen) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const onUp = (e: KeyboardEvent): void => {
      if (e.code !== PUCK_TOSS_KEY) return;
      const charge = store.endCharge();
      if (charge !== null) intents.puckThrow(charge, store.getState().aim);
    };
    window.addEventListener("keydown", onAimDown, true);
    window.addEventListener("keyup", onAimUp, true);
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onAimDown, true);
      window.removeEventListener("keyup", onAimUp, true);
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, [store, intents, menuOpen]);
  return null;
}

/** Launcher chips on the right edge; hidden while a menu is up or a round is running. */
const Launcher = memo(function Launcher(): ReactElement | null {
  const store = useBreakRoomStore();
  const puckOpen = useBreakRoom((s) => s.puckOpen);
  const noticeOpen = useBreakRoom((s) => s.noticeOpen);
  const inRound = useBreakRoom((s) => s.round !== null);
  const menuOpen = useUiSelector((s) => s.menus.open !== null || s.menus.modal !== null);
  const nearPad = useBreakRoom((s) => s.nearPad);
  if (inRound || menuOpen) return null;
  // Chips only within the Break Room radius of an outpost pad (a panel that is already open keeps its chip).
  if (!nearPad && !puckOpen && !noticeOpen) return null;
  return (
    <DockGroup className={styles["dock"]} role="group" aria-label={S.region}>
      <button
        type="button"
        className={`${styles["dockButton"]} ${puckOpen ? styles["dockButtonOn"] : ""}`}
        aria-expanded={puckOpen}
        aria-haspopup="dialog"
        aria-label={S.puckLaunchLabel}
        data-testid="puck-toss-open"
        onClick={() => store.togglePuck()}
      >
        <Icon icon={Target} size={24} />
        <span>{S.puckLaunchButton}</span>
      </button>
      <button
        type="button"
        className={`${styles["dockButton"]} ${noticeOpen ? styles["dockButtonOn"] : ""}`}
        aria-expanded={noticeOpen}
        aria-haspopup="dialog"
        aria-label={S.noticeLaunchLabel}
        data-testid="notice-board-open"
        onClick={() => store.toggleNotice()}
      >
        <Icon icon={Pin} size={24} />
        <span>{S.noticeLaunchButton}</span>
      </button>
    </DockGroup>
  );
});

function usePanelFocus(): React.RefObject<HTMLElement | null> {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);
  return ref;
}

function PuckPanel(): ReactElement {
  const store = useBreakRoomStore();
  const intents = useBreakRoomIntents();
  const best = useBreakRoom((s) => s.bestScore);
  const board = useProgression((s) => s.readout.breakRoom?.board);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = usePanelFocus();
  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="puck-toss-panel"
        {...{ [BREAK_ROOM_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setPuckOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={Target} size={24} />
            <h2 id={titleId} className={styles["title"]}>
              {S.puckTitle}
            </h2>
            <button
              type="button"
              className={styles["close"]}
              aria-label={`${S.close} (${S.closeHint})`}
              onClick={() => store.setPuckOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          <p className={styles["hint"]}>{S.puckIntro}</p>
          {best > 0 && <p className={styles["hint"]}>{formatBreak(S.puckYourBest, { score: best })}</p>}
          <h3 className={styles["heading"]}>{S.puckBoardHeading}</h3>
          {board === undefined || board.length === 0 ? (
            <p className={styles["hint"]}>{S.puckBoardNone}</p>
          ) : (
            <ol className={styles["list"]} data-testid="puck-toss-board">
              {board.map((r) => (
                <li key={`${r.rank}-${r.displayName}`}>
                  <span className={styles["medalWord"]} data-medal={r.medal}>
                    <Icon icon={Medal} size={16} /> {S.medals[r.medal]}
                  </span>{" "}
                  {formatBreak(S.puckBoardRow, { rank: r.rank, name: r.displayName, score: r.score, bulls: r.bulls })}
                </li>
              ))}
            </ol>
          )}
          <div className={styles["actions"]}>
            <button
              type="button"
              className={styles["go"]}
              aria-label={S.puckStartLabel}
              data-testid="puck-toss-start"
              onClick={() => intents.puckStart()}
            >
              <Icon icon={Play} size={20} /> {S.puckStart}
            </button>
          </div>
          <p className={styles["foot"]}>
            {S.puckKeyHint} {S.closeHint}
          </p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

function NoticePanel(): ReactElement {
  const store = useBreakRoomStore();
  const intents = useBreakRoomIntents();
  const posted = useBreakRoom((s) => s.postedNotices);
  const removed = useBreakRoom((s) => s.removedIds);
  const localSlot = useBreakRoom((s) => s.localSlot);
  const readout = useProgression((s) => s.readout.breakRoom?.notices);
  const role = useSocial((s) => s.readout.localRole);
  const staff = roleAtLeastStaff(role);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const textId = useId();
  const ref = usePanelFocus();
  const [draft, setDraft] = useState("");
  const rows = useMemo(() => {
    const base = readout ?? [];
    const seen = new Set(base.map((r) => r.messageId));
    const gone = new Set(removed);
    return [...base, ...posted.filter((r) => !seen.has(r.messageId))].filter((r) => !gone.has(r.messageId));
  }, [readout, posted, removed]);
  const send = (): void => {
    const text = draft.trim();
    if (text === "") return;
    intents.noticePostText(text);
    setDraft("");
  };
  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="notice-board-panel"
        {...{ [BREAK_ROOM_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setNoticeOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={Pin} size={24} />
            <h2 id={titleId} className={styles["title"]}>
              {S.noticeTitle}
            </h2>
            <button
              type="button"
              className={styles["close"]}
              aria-label={`${S.close} (${S.closeHint})`}
              onClick={() => store.setNoticeOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          <p className={styles["hint"]}>{S.noticeIntro}</p>
          <h3 className={styles["heading"]}>{S.noticePhraseHeading}</h3>
          <div className={styles["phrases"]} role="group" aria-label={S.noticePhraseHeading}>
            {NOTICE_PHRASE_IDS.map((id: NoticePhraseId) => (
              <button
                key={id}
                type="button"
                className={styles["phrase"]}
                aria-label={formatBreak(S.noticePhraseLabel, { text: S.phrases[id] })}
                data-testid={`notice-phrase-${id}`}
                onClick={() => intents.noticePostPhrase(id)}
              >
                <Icon icon={Megaphone} size={16} />
                <span>{S.phrases[id]}</span>
              </button>
            ))}
          </div>
          <h3 className={styles["heading"]}>{S.noticeFreeHeading}</h3>
          {staff ? (
            <form
              className={styles["freeForm"]}
              onSubmit={(event) => {
                event.preventDefault();
                send();
              }}
            >
              <label htmlFor={textId} className={styles["hint"]}>
                {S.noticeFreeLabel}
              </label>
              <input
                id={textId}
                className={styles["input"]}
                type="text"
                value={draft}
                maxLength={NOTICE_TEXT_MAX}
                placeholder={formatBreak(S.noticeFreePlaceholder, { max: NOTICE_TEXT_MAX })}
                autoComplete="off"
                data-testid="notice-free-text"
                onChange={(event) => setDraft(event.target.value)}
              />
              <button
                type="submit"
                className={styles["go"]}
                aria-disabled={draft.trim() === ""}
                data-blocked={draft.trim() === ""}
                data-testid="notice-free-post"
              >
                <Icon icon={Pin} size={16} /> {S.noticeFreePost}
              </button>
            </form>
          ) : (
            <p className={styles["hint"]} data-testid="notice-free-locked">
              {S.noticeFreeLocked}
            </p>
          )}
          <h3 className={styles["heading"]}>
            {S.noticeListHeading} ({rows.length})
          </h3>
          {rows.length === 0 ? (
            <p className={styles["hint"]}>{S.noticeNone}</p>
          ) : (
            <ul className={styles["noteList"]} data-testid="notice-list">
              {rows.map((row) => {
                const text = noticeText(row);
                const canRemove = staff || row.authorSlot === localSlot;
                return (
                  <li key={row.messageId} className={styles["note"]}>
                    <span className={styles["noteBody"]}>
                      <span className={styles["rowName"]}>{text}</span>
                      <span className={styles["rowMeta"]}>
                        {row.authorName === "" ? S.noticeByUnknown : formatBreak(S.noticeBy, { name: row.authorName })}
                      </span>
                    </span>
                    {canRemove && (
                      <button
                        type="button"
                        className={styles["cancel"]}
                        aria-label={formatBreak(S.noticeRemoveLabel, { text })}
                        data-testid={`notice-remove-${row.messageId}`}
                        onClick={() => intents.noticeRemove(row.messageId)}
                      >
                        <Icon icon={Trash2} size={16} /> {S.noticeRemove}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className={styles["foot"]}>{S.closeHint}</p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

/** Live round card: charge meter, aim, flight timer, last landing and the running score. */
export function PuckTossHud(): ReactElement {
  const store = useBreakRoomStore();
  const intents = useBreakRoomIntents();
  const round = useBreakRoom((s) => s.round);
  const charging = useBreakRoom((s) => s.chargeStartedAtMs !== null);
  const chargeStart = useBreakRoom((s) => s.chargeStartedAtMs);
  const aim = useBreakRoom((s) => s.aim);
  const landing = useBreakRoom((s) => s.landing);
  const spring = useSpring("soft");
  const reduced = useReducedMotion();
  const fillRef = useRef<HTMLSpanElement | null>(null);
  const meterRef = useRef<HTMLDivElement | null>(null);
  const flightRef = useRef<HTMLSpanElement | null>(null);
  const pointer = useRef<{ skipUp: boolean; downAt: number }>({ skipUp: false, downAt: 0 });
  const inFlight = round?.inFlight === true;
  const flightStart = round?.flightStartedAtMs ?? 0;
  const flightMs = round?.flightMs ?? 0;

  // Charge meter: one rAF loop while charging; the fill is a transform on a bar, the percent goes to aria-valuenow in 5 % steps.
  useEffect(() => {
    const fill = fillRef.current;
    if (chargeStart === null) {
      if (fill !== null) fill.style.transform = "scaleX(0)";
      return undefined;
    }
    let frame = 0;
    let lastPct = -1;
    const tick = (): void => {
      const charge = chargeAt(Date.now() - chargeStart);
      if (fill !== null) fill.style.transform = `scaleX(${charge / PUCK_TOSS_CHARGE_MAX})`;
      const pct = Math.round(charge / 50) * 5;
      if (pct !== lastPct && meterRef.current !== null) {
        lastPct = pct;
        meterRef.current.setAttribute("aria-valuenow", String(pct));
        meterRef.current.setAttribute("aria-valuetext", formatBreak(S.chargeMeterLabel, { pct }));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [chargeStart]);

  // Flight timer text (0.1 s), only while a toss is in the air.
  useEffect(() => {
    if (!inFlight) return undefined;
    let frame = 0;
    let last = "";
    const tick = (): void => {
      const left = Math.max(0, flightMs - (Date.now() - flightStart));
      const text = formatBreak(S.flightTime, { s: (left / 1000).toFixed(1) });
      if (text !== last && flightRef.current !== null) {
        last = text;
        flightRef.current.textContent = text;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [inFlight, flightStart, flightMs]);

  const release = (): void => {
    const charge = store.endCharge();
    if (charge !== null) intents.puckThrow(charge, store.getState().aim);
  };
  const lane = round !== null ? (round.lanesM[Math.min(round.tossIndex, round.lanesM.length - 1)] ?? 0) : 0;
  return (
    <AnimatePresence>
      {round !== null && (
        <motion.div
          key="round"
          className={styles["runHud"]}
          data-testid="puck-toss-hud"
          role="group"
          aria-label={S.hudRegion}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
          transition={spring}
        >
          <GlassPanel strong className={styles["runPanel"] ?? ""} {...{ [BREAK_ROOM_NAV_ATTR]: "" }}>
            <div className={styles["runHead"]}>
              <Icon icon={Target} size={24} />
              <span className={styles["rowName"]} data-testid="puck-toss-toss">
                {formatBreak(S.hudToss, {
                  n: Math.min(round.tossIndex + 1, round.tossesPerRound),
                  total: round.tossesPerRound,
                })}
              </span>
              <DotLight />
            </div>
            <p className={styles["rowMeta"]}>
              {formatBreak(S.hudLane, { m: Math.round(lane) })}. {formatBreak(S.hudScore, { n: round.score })}.{" "}
              {formatBreak(S.hudBulls, { n: round.bulls })}.
            </p>
            <div className={styles["meterRow"]}>
              <span className={styles["hint"]}>{S.chargeLabel}</span>
              <div
                ref={meterRef}
                className={styles["meter"]}
                role="meter"
                aria-label={S.chargeLabel}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={0}
                data-charging={charging}
                data-testid="puck-toss-meter"
              >
                <span ref={fillRef} className={styles["meterFill"]} />
              </div>
            </div>
            <div className={styles["picker"]} role="group" aria-label={S.aimLabel}>
              <span className={styles["hint"]}>{S.aimLabel}</span>
              <button
                type="button"
                className={styles["step"]}
                aria-label={S.aimLeft}
                data-testid="puck-toss-aim-left"
                onClick={() => store.nudgeAim(-1)}
              >
                <Icon icon={ChevronLeft} size={20} />
              </button>
              <span className={styles["pickerValue"]} data-testid="puck-toss-aim">
                {aimText(aim)}
              </span>
              <button
                type="button"
                className={styles["step"]}
                aria-label={S.aimRight}
                data-testid="puck-toss-aim-right"
                onClick={() => store.nudgeAim(1)}
              >
                <Icon icon={ChevronRight} size={20} />
              </button>
            </div>
            {inFlight ? (
              <div className={styles["flight"]} data-testid="puck-toss-flight" role="status" aria-label={S.flightLabel}>
                <span className={styles["flightBar"]} style={{ animationDuration: `${Math.max(100, flightMs)}ms` }} />
                <span ref={flightRef} className={styles["rowMeta"]} />
              </div>
            ) : (
              <button
                type="button"
                className={styles["go"]}
                aria-label={S.chargeButtonLabel}
                aria-pressed={charging}
                data-testid="puck-toss-charge"
                onPointerDown={() => {
                  if (store.getState().chargeStartedAtMs !== null) {
                    pointer.current.skipUp = true;
                    release();
                    return;
                  }
                  pointer.current.skipUp = false;
                  pointer.current.downAt = Date.now();
                  store.beginCharge();
                }}
                onPointerUp={() => {
                  if (pointer.current.skipUp) {
                    pointer.current.skipUp = false;
                    return;
                  }
                  // A real hold throws on release; a short press leaves the meter running until the next press.
                  if (Date.now() - pointer.current.downAt >= HOLD_MIN_MS) release();
                }}
                onClick={(event) => {
                  // Keyboard Enter / Space and gamepad confirm (detail 0): first press starts the meter, the next throws.
                  if (event.detail !== 0) return;
                  if (store.getState().chargeStartedAtMs !== null) release();
                  else store.beginCharge();
                }}
              >
                <Icon icon={Target} size={20} /> {charging ? S.chargeButtonOn : S.chargeButton}
              </button>
            )}
            {landing !== null && (
              <p
                key={landing.seq}
                className={styles["landing"]}
                data-hit={landing.ring >= 0}
                role="status"
                aria-live="polite"
                data-testid="puck-toss-landing"
              >
                <Icon icon={landing.ring >= 0 ? Trophy : X} size={16} />{" "}
                {landingText(landing.ring, landing.points, landing.missM)}
              </p>
            )}
            <div className={styles["runFoot"]}>
              <span className={styles["hint"]}>{S.chargeHint}</span>
              <button
                type="button"
                className={styles["cancel"]}
                aria-label={S.cancelLabel}
                data-testid="puck-toss-cancel"
                onClick={() => intents.puckCancel()}
              >
                <Icon icon={Square} size={16} /> {S.cancel}
              </button>
            </div>
          </GlassPanel>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Result card of the last finished round; auto-dismisses. */
export const PuckTossResultCard = memo(function PuckTossResultCard(): ReactElement {
  const store = useBreakRoomStore();
  const intents = useBreakRoomIntents();
  const result = useBreakRoom((s) => s.result);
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
          aria-label={S.resultRegion}
          data-testid="puck-toss-result"
          data-medal={result.medal}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
          transition={spring}
        >
          <GlassPanel strong className={styles["resultPanel"] ?? ""} {...{ [BREAK_ROOM_NAV_ATTR]: "" }}>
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
                {formatBreak(S.resultScore, { n: result.score })}. {formatBreak(S.resultBulls, { n: result.bulls })}
                {result.boardRank > 0 ? `. ${formatBreak(S.resultRank, { n: result.boardRank })}` : ""}
              </span>
              {result.personalBest && (
                <span className={styles["pb"]}>
                  <Icon icon={Trophy} size={16} /> {S.resultPersonalBest}
                </span>
              )}
              {result.roomRecord && (
                <span className={styles["pb"]}>
                  <Icon icon={Trophy} size={16} /> {S.resultRoomRecord}
                </span>
              )}
            </span>
            <span className={styles["resultActions"]}>
              <button
                type="button"
                className={styles["go"]}
                data-testid="puck-toss-again"
                onClick={() => {
                  store.dismissResult();
                  intents.puckStart();
                }}
              >
                <Icon icon={Play} size={16} /> {S.resultAgain}
              </button>
              <button
                type="button"
                className={styles["cancel"]}
                data-testid="puck-toss-dismiss"
                onClick={() => store.dismissResult()}
              >
                {S.resultDismiss}
              </button>
            </span>
          </GlassPanel>
        </motion.div>
      )}
    </AnimatePresence>
  );
});

/** Mounted once inside the HUD layers of `UiRoot`. */
export const BreakRoomLayer = memo(function BreakRoomLayer(): ReactElement {
  const puck = useBreakRoom((s) => s.puckOpen);
  const board = useBreakRoom((s) => s.noticeOpen);
  const notice = useBreakRoom((s) => s.notice);
  const menuOpen = useUiSelector((s) => s.menus.open !== null);
  return (
    <>
      <BreakRoomKeys />
      <Launcher />
      <AnimatePresence>{puck && !menuOpen && <PuckPanel key="puck" />}</AnimatePresence>
      <AnimatePresence>{board && !menuOpen && <NoticePanel key="board" />}</AnimatePresence>
      <PuckTossHud />
      <PuckTossResultCard />
      <NoticeToast notice={notice} slot={1} testId="break-room-notice" />
    </>
  );
});
