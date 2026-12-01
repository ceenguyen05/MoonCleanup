import { DockGroup } from "../components/ShiftActions";
// Beacon Run UI (M3-W1-T04): launcher chip + course picker (leg / course / circuit between placed Flare Beacons), the live run
// HUD (course, gate n of total, timer from the run's start, split deltas, next-gate arrow) and the result card (time, points,
// medal, best, room record, splits). Display only: start / cancel call `BeaconRunIntentPort`; the sim answers with events
// (see `app/beacon-run-wiring.ts`). Pickers are prev / next buttons so keyboard and gamepad reach them. State is icon + text,
// never colour alone. Timer text is written to the DOM from one rAF loop (no React render per frame).

import { AnimatePresence, motion } from "motion/react";
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Flag,
  Medal,
  Play,
  Repeat,
  Route,
  Square,
  Timer,
  Trophy,
  X,
} from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, type ReactElement } from "react";
import { parseBeaconRunCourseKey, type BeaconRunCourseMode } from "@moon-cleanup/shared";
import { DotLight, GlassPanel } from "../components/GlassPanel";
import { NoticeToast } from "../components/NoticeToast";
import { Icon } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { useProgression } from "../progression/progression-store";
import { ExportRouteLink } from "../survey/Survey";
import { useReducedMotion, useSpring, useUiSelector } from "../ui-context";
import {
  COURSE_MODES,
  arrowWord,
  beaconName,
  formatRunMs,
  formatRunMsPrecise,
  modeName,
  placedList,
  placedSet,
  previewCourse,
  routeText,
  stepPlaced,
  ticksToMs,
  courseKeyOf,
} from "./beacon-run-model";
import { useBeaconRunIntents } from "./beacon-run-intents";
import { mergedBest, type BeaconRunBoardEntry } from "./beacon-run-readout";
import { BEACON_RUN_STRINGS as S, formatBr } from "./beacon-run-strings";
import { useBeaconRun, useBeaconRunStore } from "./beacon-run-store";
import styles from "./BeaconRun.module.css";

/** Attribute the module's gamepad `navigate` looks for to move focus inside the open course picker. */
import { BEACON_RUN_NAV_ATTR } from "../nav-attrs";
import { useHudLive } from "../hud-live";
export { BEACON_RUN_NAV_ATTR };
export const BEACON_RUN_KEY = "KeyJ";
const RESULT_MS = 12000;
const MODE_ICON = { leg: Route, course: Flag, circuit: Repeat } as const;

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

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
  return (
    <div className={styles["picker"]} role="group" aria-label={label}>
      <span className={styles["hint"]}>{label}</span>
      <button
        type="button"
        className={styles["step"]}
        aria-label={formatBr(S.prev, { label })}
        onClick={() => onChange(stepPlaced(set, index, -1))}
      >
        <Icon icon={ChevronLeft} size={20} />
      </button>
      <span className={styles["pickerValue"]} data-testid="beacon-run-picker">
        {beaconName(index, set[index] === true)}
      </span>
      <button
        type="button"
        className={styles["step"]}
        aria-label={formatBr(S.next, { label })}
        onClick={() => onChange(stepPlaced(set, index, 1))}
      >
        <Icon icon={ChevronRight} size={20} />
      </button>
    </div>
  );
}

function usePlacedSet(): boolean[] {
  const dirs = useProgression((s) => s.readout.beaconDirs);
  return useMemo(() => placedSet(dirs), [dirs]);
}

/** Launcher chip + J key. Visible while two or more beacons are placed and no run or menu is up. */
const Launcher = memo(function Launcher(): ReactElement | null {
  const store = useBeaconRunStore();
  const set = usePlacedSet();
  const enough = placedList(set).length >= 2;
  const open = useBeaconRun((s) => s.panelOpen);
  const running = useBeaconRun((s) => s.active !== null);
  const shellHidden = !useHudLive();
  const menuOpen = useUiSelector((s) => s.menus.open !== null || s.menus.modal !== null) || shellHidden;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (
        event.code !== BEACON_RUN_KEY ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (event.defaultPrevented || isEditable(event.target) || menuOpen || !enough || running) return;
      store.togglePanel();
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, menuOpen, enough, running]);
  if (!enough || running || menuOpen) return null;
  return (
    <DockGroup className={styles["dock"]} role="group" aria-label={S.region}>
      <button
        type="button"
        className={`${styles["dockButton"]} ${open ? styles["dockButtonOn"] : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={S.launchButtonLabel}
        data-testid="beacon-run-open"
        onClick={() => store.togglePanel()}
      >
        <Icon icon={Timer} size={24} />
        <span>{S.launchButton}</span>
      </button>
    </DockGroup>
  );
});

/** Compact online board: top times of the selected course, plus the leader of every other course with a time. */
function BoardList({
  board,
  rows,
  simHz,
}: {
  readonly board: Readonly<Record<string, readonly BeaconRunBoardEntry[]>>;
  readonly rows: readonly BeaconRunBoardEntry[] | undefined;
  readonly simHz: number;
}): ReactElement {
  const others = Object.entries(board).filter(([, list]) => list.length > 0 && list !== rows);
  return (
    <div data-testid="beacon-run-board">
      <h3 className={styles["heading"]}>{S.boardHeading}</h3>
      {rows === undefined || rows.length === 0 ? (
        <p className={styles["hint"]}>{S.boardNone}</p>
      ) : (
        <ol className={styles["splitList"]} data-testid="beacon-run-board-rows">
          {rows.map((r) => (
            <li key={`${r.rank}-${r.name}`}>
              {formatBr(S.boardRow, {
                rank: r.rank,
                name: r.own ? `${r.name} (${S.boardYou})` : r.name,
                time: formatRunMsPrecise(ticksToMs(r.ticks, simHz)),
              })}
            </li>
          ))}
        </ol>
      )}
      {others.length > 0 && (
        <details className={styles["splits"]}>
          <summary>{S.boardOther}</summary>
          <ul className={styles["splitList"]}>
            {others.map(([k, list]) => {
              const parsed = parseBeaconRunCourseKey(k);
              const lead = list[0]!;
              return (
                <li key={k}>
                  {formatBr(S.boardLeader, {
                    mode: parsed === null ? "" : modeName(parsed.mode),
                    route: parsed === null ? k : routeText(parsed.gates),
                    name: lead.name,
                    time: formatRunMsPrecise(ticksToMs(lead.ticks, simHz)),
                  })}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}

function CoursePanel(): ReactElement {
  const store = useBeaconRunStore();
  const intents = useBeaconRunIntents();
  const mode = useBeaconRun((s) => s.mode);
  const from = useBeaconRun((s) => s.from);
  const to = useBeaconRun((s) => s.to);
  const bests = useBeaconRun((s) => s.bests);
  const simHz = useBeaconRun((s) => s.simHz);
  const set = usePlacedSet();
  const placed = useMemo(() => placedList(set), [set]);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);

  // Keep the picks on placed beacons (a beacon may be removed while the panel is open).
  const fromOk = set[from] === true ? from : (placed[0] ?? 0);
  const toOk = set[to] === true && to !== fromOk ? to : stepPlaced(set, fromOk, 1);
  useEffect(() => {
    if (fromOk !== from) store.setFrom(fromOk);
    if (toOk !== to) store.setTo(toOk);
  }, [store, from, to, fromOk, toOk]);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);

  const readout = useProgression((s) => s.readout.beaconRun);
  const gates = previewCourse(mode, fromOk, toOk, set);
  const key = gates === null ? null : courseKeyOf(mode, gates);
  const best = useMemo(() => (key === null ? undefined : mergedBest(readout, bests[key], key)), [readout, bests, key]);
  const boardRows = key === null ? undefined : readout?.board?.[key];
  const start = (): void => {
    if (gates === null) {
      store.notify(S.routeInvalid);
      return;
    }
    intents.start(mode, fromOk, mode === "circuit" ? fromOk : toOk);
    store.setPanelOpen(false);
  };
  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="beacon-run-panel"
        {...{ [BEACON_RUN_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setPanelOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={Timer} size={24} />
            <h2 id={titleId} className={styles["title"]}>
              {S.title}
            </h2>
            <button
              type="button"
              className={styles["close"]}
              aria-label={`${S.close} (${S.closeHint})`}
              data-testid="beacon-run-close"
              onClick={() => store.setPanelOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          <p className={styles["hint"]}>{S.intro}</p>
          <h3 className={styles["heading"]}>{S.modeHeading}</h3>
          <div className={styles["modes"]} role="radiogroup" aria-label={S.modeHeading}>
            {COURSE_MODES.map((m: BeaconRunCourseMode) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                className={styles["modeButton"]}
                data-on={mode === m}
                data-testid={`beacon-run-mode-${m}`}
                onClick={() => store.setMode(m)}
              >
                <Icon icon={MODE_ICON[m]} size={20} />
                <span>{modeName(m)}</span>
              </button>
            ))}
          </div>
          <p className={styles["hint"]}>{S.modeHints[mode]}</p>
          <Picker label={S.from} index={fromOk} set={set} onChange={(i) => store.setFrom(i)} />
          {mode !== "circuit" ? (
            <Picker label={S.to} index={toOk} set={set} onChange={(i) => store.setTo(i)} />
          ) : (
            <p className={styles["hint"]}>{S.circuitFinish}</p>
          )}
          <h3 className={styles["heading"]}>{S.routeHeading}</h3>
          <p className={styles["rowName"]} data-testid="beacon-run-route">
            {gates === null
              ? S.routeInvalid
              : `${routeText(gates)} (${formatBr(S.routeSummary, { gates: gates.length })})`}
          </p>
          <ExportRouteLink />
          <h3 className={styles["heading"]}>{S.bestHeading}</h3>
          <p className={styles["hint"]} data-testid="beacon-run-best">
            {best === undefined || best.bestTicks === 0
              ? S.bestNone
              : formatBr(S.bestPersonal, { time: formatRunMsPrecise(ticksToMs(best.bestTicks, simHz)) })}
          </p>
          {best !== undefined && best.roomBestTicks > 0 && (
            <p className={styles["hint"]}>
              {formatBr(S.bestRoom, { time: formatRunMsPrecise(ticksToMs(best.roomBestTicks, simHz)) })}
            </p>
          )}
          {readout?.board !== undefined && <BoardList board={readout.board} rows={boardRows} simHz={simHz} />}
          <div className={styles["actions"]}>
            <button
              type="button"
              className={styles["go"]}
              aria-disabled={gates === null}
              data-blocked={gates === null}
              aria-label={formatBr(S.startRunLabel, { mode: modeName(mode), from: fromOk + 1 })}
              data-testid="beacon-run-start"
              onClick={start}
            >
              <Icon icon={Play} size={20} /> {S.startRun}
            </button>
          </div>
          <p className={styles["foot"]}>
            {S.startHint} {S.closeHint}
          </p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

/** Next-gate arrow: rotates (transform only) to the gate's bearing relative to the look direction; the word says it too. */
const GateArrow = memo(function GateArrow(): ReactElement | null {
  const arrow = useBeaconRun((s) => s.arrow);
  if (arrow === null) return null;
  return (
    <span
      className={styles["arrow"]}
      data-testid="beacon-run-arrow"
      role="img"
      aria-label={formatBr(S.hudArrowLabel, { deg: arrow.bearingDeg })}
    >
      <span className={styles["arrowGlyph"]} style={{ transform: `rotate(${arrow.relDeg}deg)` }}>
        <Icon icon={ArrowUp} size={24} />
      </span>
      <span className={styles["arrowWord"]}>{arrowWord(arrow.relDeg)}</span>
    </span>
  );
});

/** Live run card. The timer is written to the DOM from one rAF loop. */
export function BeaconRunHud(): ReactElement {
  const intents = useBeaconRunIntents();
  const run = useBeaconRun((s) => s.active);
  const simHz = useBeaconRun((s) => s.simHz);
  const spring = useSpring("soft");
  const reduced = useReducedMotion();
  const timeRef = useRef<HTMLSpanElement | null>(null);
  const startedAt = run?.startedAtMs ?? 0;
  const running = run !== null;
  useEffect(() => {
    if (!running) return undefined;
    let frame = 0;
    let lastText = "";
    const tick = (): void => {
      const text = formatRunMs(Date.now() - startedAt);
      if (text !== lastText && timeRef.current !== null) {
        lastText = text;
        timeRef.current.textContent = text;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running, startedAt]);
  const lastSplit = run !== null ? run.splits[run.splits.length - 1] : undefined;
  const total = run?.gates.length ?? 0;
  const nextBeacon = run?.gates[run.nextGate] ?? 0;
  const finalGate = run !== null && run.nextGate >= total - 1;
  return (
    <AnimatePresence>
      {run !== null && (
        <motion.div
          key="run"
          className={styles["runHud"]}
          data-testid="beacon-run-hud"
          data-mode={run.mode}
          role="group"
          aria-label={S.hudRegion}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
          transition={spring}
        >
          <GlassPanel strong className={styles["runPanel"] ?? ""}>
            <div className={styles["runHead"]}>
              <Icon icon={Timer} size={24} />
              <span className={styles["rowName"]}>
                {formatBr(S.hudCourse, { mode: modeName(run.mode), route: routeText(run.gates) })}
              </span>
              <DotLight />
            </div>
            <div className={styles["runMain"]}>
              <span
                className={styles["runTime"]}
                ref={timeRef}
                role="timer"
                aria-live="off"
                data-testid="beacon-run-time"
              >
                0.0
              </span>
              <GateArrow />
            </div>
            <p
              className={styles["rowMeta"]}
              data-testid="beacon-run-gate"
              aria-label={formatBr(S.hudGateLabel, { n: run.nextGate, total: total - 1, b: nextBeacon + 1 })}
            >
              {formatBr(S.hudGate, { n: run.nextGate, total: total - 1 })}.{" "}
              {formatBr(finalGate ? S.hudFinishGate : S.hudNextBeacon, { b: nextBeacon + 1 })}
            </p>
            {lastSplit?.delta != null && (
              <p
                key={lastSplit.gate}
                className={styles["split"]}
                data-ahead={lastSplit.delta.ahead}
                role="status"
                aria-live="polite"
                aria-label={lastSplit.delta.long}
                data-testid="beacon-run-split"
              >
                <Icon icon={lastSplit.delta.ahead ? ChevronLeft : ChevronRight} size={16} /> {lastSplit.delta.short}
              </p>
            )}
            <div className={styles["runFoot"]}>
              <span className={styles["hint"]}>
                {formatBr(S.hudPar, { time: formatRunMs(run.parTimeS * 1000) })}
                {run.bestTicks > 0
                  ? `. ${formatBr(S.hudBest, { time: formatRunMs(ticksToMs(run.bestTicks, simHz)) })}`
                  : `. ${S.hudNoBest}`}
                {run.roomBestTicks > 0
                  ? `. ${formatBr(S.hudRoomBest, { time: formatRunMs(ticksToMs(run.roomBestTicks, simHz)) })}`
                  : ""}
              </span>
              <button
                type="button"
                className={styles["cancel"]}
                aria-label={S.cancelRunLabel}
                data-testid="beacon-run-cancel"
                onClick={() => intents.cancel()}
              >
                <Icon icon={Square} size={16} /> {S.hudCancel}
              </button>
            </div>
          </GlassPanel>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Result card of the last finished run. Auto-dismisses after a while; Dismiss or Run it again acts at once. */
export const BeaconRunResultCard = memo(function BeaconRunResultCard(): ReactElement {
  const store = useBeaconRunStore();
  const intents = useBeaconRunIntents();
  const result = useBeaconRun((s) => s.result);
  const simHz = useBeaconRun((s) => s.simHz);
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
              <span className={styles["rowMeta"]} data-testid="beacon-run-result-time">
                {formatBr(S.resultTime, { time: formatRunMsPrecise(result.timeMs) })}
              </span>
              <span className={styles["rowMeta"]}>
                {formatBr(S.resultPoints, { n: result.points })}
                {result.trickPoints > 0 ? `. ${formatBr(S.resultTricks, { n: result.trickPoints })}` : ""}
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
              {!result.personalBest && result.prevBestTicks > 0 && (
                <span className={styles["rowMeta"]}>
                  {formatBr(S.resultPrevBest, { time: formatRunMsPrecise(ticksToMs(result.prevBestTicks, simHz)) })}
                </span>
              )}
              {!result.roomRecord && result.roomBestTicks > 0 && (
                <span className={styles["rowMeta"]}>
                  {formatBr(S.resultRoomBest, { time: formatRunMsPrecise(ticksToMs(result.roomBestTicks, simHz)) })}
                </span>
              )}
              {result.splitMs.length > 1 && (
                <details className={styles["splits"]}>
                  <summary>{S.resultSplits}</summary>
                  <ol className={styles["splitList"]}>
                    {result.splitMs.map((ms, i) => (
                      <li key={i}>{formatBr(S.resultSplitRow, { n: i + 1, time: formatRunMsPrecise(ms) })}</li>
                    ))}
                  </ol>
                </details>
              )}
            </span>
            <span className={styles["resultActions"]}>
              <button
                type="button"
                className={styles["go"]}
                data-testid="beacon-run-again"
                onClick={() => {
                  const gates = result.gates;
                  store.dismissResult();
                  intents.start(result.mode, gates[0] ?? 0, gates[gates.length - 1] ?? 0);
                }}
              >
                <Icon icon={Play} size={16} /> {S.resultAgain}
              </button>
              <button
                type="button"
                className={styles["cancel"]}
                data-testid="beacon-run-dismiss"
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
export const BeaconRunLayer = memo(function BeaconRunLayer(): ReactElement {
  const panel = useBeaconRun((s) => s.panelOpen);
  const notice = useBeaconRun((s) => s.notice);
  const menuOpen = useUiSelector((s) => s.menus.open !== null);
  return (
    <>
      <Launcher />
      <AnimatePresence>{panel && !menuOpen && <CoursePanel key="panel" />}</AnimatePresence>
      <BeaconRunHud />
      <BeaconRunResultCard />
      <NoticeToast notice={notice} slot={0} testId="beacon-run-notice" />
    </>
  );
});
