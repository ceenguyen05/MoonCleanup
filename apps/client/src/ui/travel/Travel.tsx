import { DockGroup } from "../components/ShiftActions";
// World travel UI (M2): the Travel Desk panel (visited Outposts and Relay Pads, Outpost Recall), the Survey Points chip,
// the travel-in-progress overlay and the notice toast (refusals, cancels, arrivals, Stray Cargo). Display only: every
// action calls a `TravelIntentPort` intent and the sim answers through events and the readout feed. A disabled action
// stays focusable (aria-disabled) and, when pressed, raises the refusal notice, so keyboard and gamepad players always get
// the reason. State is icon + text, never colour alone. Motion: transform and opacity (springs), snaps under reduced motion.

import { AnimatePresence, motion } from "motion/react";
import { History, MapPin, Navigation, PackageOpen, Radar, RadioTower, X } from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, useState, type ReactElement } from "react";
import { DotLight, GlassPanel } from "../components/GlassPanel";
import { Icon } from "../icons/Icon";
import { LumenIcon } from "../icons/custom";
import { availableLm, lm } from "../menus/menu-model";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring, useUiSelector } from "../ui-context";
import { useTravelIntents } from "./travel-intents";
import {
  deriveActive,
  deriveDestinations,
  deriveRecall,
  deriveSurvey,
  type DestinationView,
  type RecallView,
  type SurveyView,
} from "./travel-model";
import { useTravel, useTravelStore } from "./travel-store";
import styles from "./Travel.module.css";

const S = STRINGS.travel;
const NOTICE_MS = 3600;
/** Attribute the module's gamepad `navigate` looks for to move focus inside the open Travel panel. */
import { TRAVEL_NAV_ATTR } from "../nav-attrs";
export { TRAVEL_NAV_ATTR };

function ProgressRing({ fraction, label }: { readonly fraction: number; readonly label?: string }): ReactElement {
  return (
    <svg
      className={styles["ring"]}
      viewBox="0 0 24 24"
      width={24}
      height={24}
      {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      <circle className={styles["ringTrack"]} cx="12" cy="12" r="9" fill="none" strokeWidth="3" />
      <circle
        className={styles["ringFill"]}
        cx="12"
        cy="12"
        r="9"
        fill="none"
        strokeWidth="3"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1 - fraction}
        strokeLinecap="round"
        transform="rotate(-90 12 12)"
      />
    </svg>
  );
}

function SurveyChip({ survey }: { readonly survey: SurveyView }): ReactElement {
  return (
    <div
      className={styles["chip"]}
      role="img"
      aria-label={survey.label}
      data-testid="travel-survey"
      data-scanning={survey.scanning}
      data-complete={survey.complete}
    >
      {survey.scanning ? (
        <ProgressRing fraction={survey.scanPct / 100} />
      ) : (
        <Icon icon={survey.complete ? RadioTower : Radar} size={24} />
      )}
      <span className={styles["chipBody"]} aria-hidden="true">
        <span className={styles["chipTitle"]}>{S.surveyTitle}</span>
        <span className={styles["chipValue"]}>
          {survey.scanning
            ? formatString(S.surveyScanning, { pct: survey.scanPct })
            : survey.complete
              ? S.surveyComplete
              : survey.countText}
        </span>
      </span>
      {survey.scanning && <span className={styles["chipSub"]}>{survey.countText}</span>}
    </div>
  );
}

/** Left-edge dock: the Travel button and the Survey Points chip. The dock is pointer-transparent except its button. */
const TravelDock = memo(function TravelDock(): ReactElement | null {
  const store = useTravelStore();
  const open = useTravel((state) => state.open);
  const survey = useTravel((state) => state.readout.survey);
  const view = useMemo(() => deriveSurvey(survey), [survey]);
  // Always mounted with the HUD: the dock button is the only way to reach the panel by mouse, so it never hides itself
  // (not even before the first readout, when there are no sites or Survey Points to show yet).
  return (
    <DockGroup className={styles["dock"]} data-testid="travel-dock">
      {view !== null && <SurveyChip survey={view} />}
      <button
        type="button"
        className={`${styles["chip"]} ${styles["dockButton"]} ${open ? styles["dockButtonOn"] : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={formatString(S.openButtonLabel, { key: S.openKeyHint })}
        data-testid="travel-open"
        onClick={() => store.toggleTravel()}
      >
        <Icon icon={Navigation} size={24} />
        <span className={styles["chipBody"]}>
          <span className={styles["chipTitle"]}>{S.openButton}</span>
        </span>
        <kbd className={styles["key"]} aria-hidden="true">
          {S.openKeyHint}
        </kbd>
      </button>
    </DockGroup>
  );
});

function DestinationRow({
  view,
  onGo,
}: {
  readonly view: DestinationView;
  readonly onGo: (view: DestinationView) => void;
}): ReactElement {
  const blocked = view.refusal !== null;
  return (
    <li className={styles["row"]} data-testid="travel-dest" data-here={view.dest.here} data-kind={view.dest.kind}>
      <Icon icon={view.dest.kind === "outpost" ? MapPin : RadioTower} size={24} />
      <span className={styles["rowBody"]}>
        <span className={styles["rowName"]}>{view.dest.name}</span>
        <span className={styles["rowMeta"]}>{view.dest.here ? `${view.kindText}. ${S.here}` : view.kindText}</span>
      </span>
      <span className={styles["rowCost"]}>
        {view.dest.costLm > 0 && <Icon icon={LumenIcon} size={16} />}
        <span>{view.costText}</span>
        <span className={styles["rowSub"]}>{view.chargeText}</span>
      </span>
      <button
        type="button"
        className={styles["go"]}
        aria-disabled={blocked}
        aria-label={view.label}
        data-testid="travel-go"
        data-blocked={blocked}
        onClick={() => onGo(view)}
      >
        {S.go}
      </button>
    </li>
  );
}

function RecallCard({ view, onRecall }: { readonly view: RecallView; readonly onRecall: () => void }): ReactElement {
  const blocked = view.refusal !== null;
  return (
    <div className={styles["recall"]} data-testid="travel-recall">
      <Icon icon={History} size={24} />
      <span className={styles["rowBody"]}>
        <span className={styles["rowName"]}>{S.recallHeading}</span>
        <span className={styles["rowMeta"]}>{S.recallBody}</span>
        <span className={styles["rowSub"]}>{view.costText}</span>
      </span>
      <button
        type="button"
        className={styles["go"]}
        aria-disabled={blocked}
        aria-label={view.label}
        data-testid="travel-recall-go"
        data-blocked={blocked}
        onClick={onRecall}
      >
        {S.recallButton}
      </button>
    </div>
  );
}

function TravelPanel(): ReactElement {
  const store = useTravelStore();
  const intents = useTravelIntents();
  const readout = useTravel((state) => state.readout);
  const wallet = useUiSelector((state) => state.wallet);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);
  const available = availableLm(wallet);
  const destinations = useMemo(() => deriveDestinations(readout, available), [readout, available]);
  const recall = useMemo(() => deriveRecall(readout, available), [readout, available]);

  // Focus the first control on open, give it back on close.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);

  const go = (view: DestinationView): void => {
    if (view.refusal !== null) {
      store.notifyTravelReject(view.refusal);
      return;
    }
    store.setTravelOpen(false);
    intents.relayTeleport(view.dest.id);
  };
  const doRecall = (): void => {
    if (recall.refusal !== null) {
      store.notifyTravelReject(recall.refusal);
      return;
    }
    store.setTravelOpen(false);
    intents.outpostRecall();
  };

  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="travel-panel"
        {...{ [TRAVEL_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setTravelOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={Navigation} size={24} />
            <h2 id={titleId} className={styles["title"]}>
              {S.title}
            </h2>
            <span className={styles["wallet"]}>
              <Icon icon={LumenIcon} size={16} />
              {formatString(S.walletLine, { lm: lm(available) })}
            </span>
            <button
              type="button"
              className={styles["close"]}
              aria-label={`${S.close} (${S.closeHint})`}
              data-testid="travel-close"
              onClick={() => store.setTravelOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          <h3 className={styles["heading"]}>{S.relayHeading}</h3>
          <p className={styles["hint"]}>{S.relayHint}</p>
          {destinations.length === 0 ? (
            <p className={styles["empty"]} data-testid="travel-empty">
              {S.empty}
            </p>
          ) : (
            <ul className={styles["list"]} aria-label={S.relayHeading}>
              {destinations.map((view) => (
                <DestinationRow key={view.dest.id} view={view} onGo={go} />
              ))}
            </ul>
          )}
          <RecallCard view={recall} onRecall={doRecall} />
          <p className={styles["foot"]}>{S.closeHint}</p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

/** Charge bar + cancel while a Relay windup or Recall hold runs. Never blocks input: only its Cancel button takes the pointer. */
function TravelOverlay(): ReactElement | null {
  const intents = useTravelIntents();
  const active = useTravel((state) => state.readout.active);
  const view = useMemo(() => deriveActive(active), [active]);
  const spring = useSpring("soft");
  const reduced = useReducedMotion();
  return (
    <AnimatePresence>
      {view !== null && (
        <motion.div
          key="travel-overlay"
          className={styles["overlay"]}
          role="progressbar"
          aria-label={view.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={view.pct}
          data-testid="travel-overlay"
          data-mode={view.mode}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
          transition={spring}
        >
          <GlassPanel strong className={styles["overlayPanel"] ?? ""}>
            <div className={styles["overlayHead"]}>
              <ProgressRing fraction={view.pct / 100} />
              <span className={styles["overlayTitle"]}>{view.title}</span>
              <span className={styles["overlayPct"]} aria-hidden="true">
                {view.pct}%
              </span>
            </div>
            <span className={styles["overlayDest"]}>{view.destination}</span>
            <span className={styles["bar"]} aria-hidden="true">
              <span className={styles["barFill"]} style={{ transform: `scaleX(${view.pct / 100})` }} />
            </span>
            <div className={styles["overlayFoot"]}>
              <span className={styles["hint"]}>{S.overlayCancelHint}</span>
              <button
                type="button"
                className={styles["cancel"]}
                data-testid="travel-cancel"
                onClick={() => intents.cancelTravel()}
              >
                {S.overlayCancel}
              </button>
            </div>
          </GlassPanel>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** One toast at a time under the compass: refusals (warn), cancels (info), arrivals and Stray Cargo finds (ok). */
function TravelNotice(): ReactElement {
  const notice = useTravel((state) => state.notice);
  const pop = useSpring("pop");
  const reduced = useReducedMotion();
  const [shownSeq, setShownSeq] = useState(0);
  useEffect(() => {
    if (notice === null) return undefined;
    setShownSeq(notice.seq);
    const id = window.setTimeout(() => setShownSeq(0), NOTICE_MS);
    return () => window.clearTimeout(id);
  }, [notice]);
  const visible = notice !== null && notice.seq === shownSeq ? notice : null;
  return (
    <div className={styles["noticeDock"]} role="status" aria-live="polite" aria-atomic="true">
      <AnimatePresence mode="popLayout">
        {visible !== null && (
          <motion.div
            key={visible.seq}
            className={`${styles["notice"]} ${styles[visible.tone] ?? ""}`}
            data-testid="travel-notice"
            data-tone={visible.tone}
            data-reward={visible.reward}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: -14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
            transition={pop}
          >
            <span className={styles["noticeGlyph"]}>
              <Icon icon={visible.reward ? PackageOpen : visible.tone === "warn" ? Radar : MapPin} size={20} />
            </span>
            <span>{visible.text}</span>
            {visible.reward && <DotLight />}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Mounted by UiRoot while a shift is playable. Hides the panel (not the overlay or notices) while a menu is open. */
export const TravelLayer = memo(function TravelLayer(): ReactElement {
  const open = useTravel((state) => state.open);
  const menuOpen = useUiSelector((state) => state.menus.open !== null);
  return (
    <>
      {!menuOpen && <TravelDock />}
      <AnimatePresence>{open && !menuOpen && <TravelPanel key="panel" />}</AnimatePresence>
      <TravelOverlay />
      <TravelNotice />
    </>
  );
});
