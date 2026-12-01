import { DockGroup } from "../components/ShiftActions";
// Survey panel (Survey Globe Punch List half, M3-W1-T04): the "where is the dirt" list with state filters (Grimy / Opened /
// Polished / Empty), Plot ID search, sort, and the Flare Beacon route export (copy to clipboard, download as the fallback).
// Display only: data comes from `surveyStore` (fed by the integrator), nothing here touches the sim. State is glyph + word,
// never colour alone (Grimy hatched-look dashed circle, Opened dotted circle, Polished check). Keyboard: M toggles, Esc closes,
// Tab walks search, chips, list, route; the gamepad reaches every control through the SURVEY_NAV_ATTR panel hook in module.tsx.

import { AnimatePresence, motion } from "motion/react";
import { Check, CircleDashed, CircleDot, Copy, Download, Flag, ListChecks, Search, Sparkles, X } from "lucide-react";
import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  type ReactElement,
} from "react";
import { GlassPanel } from "../components/GlassPanel";
import { NoticeToast } from "../components/NoticeToast";
import { Icon, type IconComponent } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { useProgression } from "../progression/progression-store";
import { useReducedMotion, useSpring, useUiSelector } from "../ui-context";
import { copyRoute, downloadRoute, outcomeText } from "./survey-export";
import {
  SURVEY_SORTS,
  SURVEY_STATES,
  distanceText,
  filterPlots,
  mergeBeacons,
  pctText,
  rowLabel,
  routeRowAria,
  routeRowText,
  stateName,
  stateShown,
  type RouteFormat,
  type SurveyBeacon,
  type SurveyPlot,
  type SurveySort,
} from "./survey-model";
import { formatSv, SURVEY_STRINGS as S } from "./survey-strings";
import { useSurvey, useSurveyStore } from "./survey-store";
import styles from "./Survey.module.css";

/** Attribute the module's gamepad `navigate` looks for to move focus inside the open Survey panel. */
import { SURVEY_NAV_ATTR } from "../nav-attrs";
import { useHudLive } from "../hud-live";
export { SURVEY_NAV_ATTR };
export const SURVEY_KEY = "KeyM";
// The Survey Globe half (M4-10) loads in its own chunk the first time the Globe view shows.
const SurveyGlobe = lazy(() => import("./SurveyGlobe").then((m) => ({ default: m.SurveyGlobe })));
const VIEWS = ["globe", "list"] as const;
/** Rows drawn at once (the readout can be a few hundred plots; the count line says how many match). */
export const SURVEY_ROW_CAP = 150;

const STATE_ICON: Readonly<Record<number, IconComponent>> = { 0: CircleDashed, 1: CircleDot, 2: Check, 3: Sparkles };
const FORMATS: readonly RouteFormat[] = ["text", "json"];

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

/** Placed beacons: the fed list, with `beaconDirs` of the progression read-out filling slots the feed does not report. */
function usePlacedBeacons(): SurveyBeacon[] {
  const fed = useSurvey((s) => s.readout.beacons);
  const dirs = useProgression((s) => s.readout.beaconDirs);
  return useMemo(() => mergeBeacons(fed, dirs), [fed, dirs]);
}

/** Small "Export route" link for other panels (the Beacon Run course picker): copies the placed-beacon route, downloads when the clipboard fails. */
export const ExportRouteLink = memo(function ExportRouteLink(): ReactElement | null {
  const store = useSurveyStore();
  const format = useSurvey((s) => s.format);
  const beacons = usePlacedBeacons();
  if (beacons.length === 0) return null;
  return (
    <button
      type="button"
      className={styles["linkButton"]}
      aria-label={S.exportLinkLabel}
      data-testid="survey-export-link"
      onClick={() => {
        void copyRoute(beacons, format).then((outcome) =>
          store.notify(outcomeText(outcome), outcome === "failed" ? "warn" : "ok"),
        );
      }}
    >
      <Icon icon={Copy} size={16} /> {S.exportLink}
    </button>
  );
});

/** Launcher chip + M key. Hidden while a menu is up. */
const Launcher = memo(function Launcher(): ReactElement | null {
  const store = useSurveyStore();
  const open = useSurvey((s) => s.open);
  const shellHidden = !useHudLive();
  const menuOpen = useUiSelector((s) => s.menus.open !== null || s.menus.modal !== null) || shellHidden;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.code !== SURVEY_KEY || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
        return;
      if (event.defaultPrevented || isEditable(event.target) || menuOpen) return;
      store.toggle();
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, menuOpen]);
  if (menuOpen) return null;
  return (
    <DockGroup className={styles["dock"]} role="group" aria-label={S.region}>
      <button
        type="button"
        className={`${styles["dockButton"]} ${open ? styles["dockButtonOn"] : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={S.openButtonLabel}
        data-testid="survey-open"
        onClick={() => store.toggle()}
      >
        <Icon icon={ListChecks} size={24} />
        <span>{S.openButton}</span>
      </button>
    </DockGroup>
  );
});

const PlotRow = memo(function PlotRow({
  plot,
  beaconNumber,
}: {
  readonly plot: SurveyPlot;
  readonly beaconNumber: number | null;
}): ReactElement {
  return (
    <li className={styles["row"]} aria-label={rowLabel(plot)} data-testid="survey-row" data-plot={plot.label}>
      <span className={styles["swatch"]} data-state={plot.state} aria-hidden="true">
        <Icon icon={STATE_ICON[plot.state] ?? CircleDashed} size={16} />
      </span>
      <span className={styles["rowMain"]}>
        <span className={styles["plotId"]}>{formatSv(S.plot, { label: plot.label })}</span>
        <span className={styles["rowMeta"]}>
          {stateName(plot.state)} · {formatSv(S.remaining, { pct: pctText(plot.remainingPct) })}
          {plot.creditedName != null && plot.creditedName !== ""
            ? ` · ${formatSv(S.credited, { name: plot.creditedName })}`
            : ""}
        </span>
      </span>
      {beaconNumber !== null && (
        <span className={styles["beaconTag"]} role="img" aria-label={formatSv(S.beaconBadgeLabel, { n: beaconNumber })}>
          <Icon icon={Flag} size={16} /> {formatSv(S.beaconBadge, { n: beaconNumber })}
        </span>
      )}
      <span className={styles["rowWhere"]} aria-hidden="true">
        {plot.distanceM === null ? "" : distanceText(plot.distanceM)}
      </span>
    </li>
  );
});

function RouteSection({ beacons }: { readonly beacons: readonly SurveyBeacon[] }): ReactElement {
  const store = useSurveyStore();
  const format = useSurvey((s) => s.format);
  const headingId = useId();
  const say = useCallback(
    (outcome: Parameters<typeof outcomeText>[0]) =>
      store.notify(outcomeText(outcome), outcome === "failed" || outcome === "none" ? "warn" : "ok"),
    [store],
  );
  const empty = beacons.length === 0;
  return (
    <section className={styles["route"]} aria-labelledby={headingId} data-testid="survey-route">
      <h3 id={headingId} className={styles["heading"]}>
        {S.routeHeading}
      </h3>
      {empty ? (
        <p className={styles["hint"]}>{S.routeEmpty}</p>
      ) : (
        <ol className={styles["routeList"]}>
          {beacons.map((b) => (
            <li
              key={b.index}
              className={styles["routeRow"]}
              aria-label={routeRowAria(b)}
              data-testid="survey-route-row"
            >
              <Icon icon={Flag} size={16} />
              <span>{routeRowText(b)}</span>
            </li>
          ))}
        </ol>
      )}
      <div className={styles["routeActions"]}>
        <div className={styles["chips"]} role="radiogroup" aria-label={S.formatLabel}>
          {FORMATS.map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={format === f}
              className={styles["chip"]}
              data-on={format === f}
              data-testid={`survey-format-${f}`}
              onClick={() => store.setFormat(f)}
            >
              {f === "json" ? S.formatJson : S.formatText}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={styles["go"]}
          aria-disabled={empty}
          data-blocked={empty}
          aria-label={S.copyLabel}
          data-testid="survey-copy"
          onClick={() => {
            if (empty) return say("none");
            void copyRoute(beacons, format).then(say);
          }}
        >
          <Icon icon={Copy} size={16} /> {S.copy}
        </button>
        <button
          type="button"
          className={styles["ghost"]}
          aria-disabled={empty}
          data-blocked={empty}
          aria-label={S.downloadLabel}
          data-testid="survey-download"
          onClick={() => say(downloadRoute(beacons, format))}
        >
          <Icon icon={Download} size={16} /> {S.download}
        </button>
      </div>
    </section>
  );
}

function SurveyPanel(): ReactElement {
  const store = useSurveyStore();
  const readout = useSurvey((s) => s.readout);
  const stateMask = useSurvey((s) => s.stateMask);
  const query = useSurvey((s) => s.query);
  const sort = useSurvey((s) => s.sort);
  const view = useSurvey((s) => s.view);
  const beacons = usePlacedBeacons();
  const spring = useSpring("soft");
  const reduced = useReducedMotion();
  const titleId = useId();
  const searchId = useId();
  const ref = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("input, [data-survey-tab]")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);

  const deferredQuery = useDeferredValue(query);
  const filtered = useMemo(
    () => filterPlots(readout.plots, { stateMask, query: deferredQuery, sort }),
    [readout.plots, stateMask, deferredQuery, sort],
  );
  const shown = filtered.length > SURVEY_ROW_CAP ? filtered.slice(0, SURVEY_ROW_CAP) : filtered;
  const total = readout.totalPlots ?? readout.plots.length;
  const stateCounts = useMemo(() => {
    const counts = [0, 0, 0, 0];
    for (const p of readout.plots) counts[p.state] = (counts[p.state] ?? 0) + 1;
    return counts;
  }, [readout.plots]);
  const beaconByPlot = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of beacons) if (b.plotLabel !== null) map.set(b.plotLabel, b.index + 1);
    return map;
  }, [beacons]);

  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="survey-panel"
        data-view={view}
        {...{ [SURVEY_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, x: 24 }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={ListChecks} size={24} />
            <h2 id={titleId} className={styles["title"]}>
              {view === "globe" ? S.globe.title : S.title}
            </h2>
            <button
              type="button"
              className={styles["close"]}
              aria-label={`${S.close} (${S.closeHint})`}
              data-testid="survey-close"
              onClick={() => store.setOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          <div className={styles["tabs"]} role="tablist" aria-label={S.globe.tabsLabel}>
            {VIEWS.map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={view === v}
                className={styles["chip"]}
                data-on={view === v}
                data-survey-tab=""
                data-testid={`survey-tab-${v}`}
                onClick={() => store.setView(v)}
              >
                {v === "globe" ? S.globe.tabGlobe : S.globe.tabList}
              </button>
            ))}
          </div>
          {view === "globe" ? (
            <Suspense fallback={<p className={styles["hint"]}>{S.globe.loading}</p>}>
              <SurveyGlobe />
            </Suspense>
          ) : (
            <>
              <p className={styles["hint"]}>{S.intro}</p>

              <label className={styles["searchLabel"]} htmlFor={searchId}>
                {S.searchLabel}
              </label>
              <div className={styles["search"]}>
                <Icon icon={Search} size={20} />
                <input
                  id={searchId}
                  type="search"
                  className={styles["searchInput"]}
                  value={query}
                  placeholder={S.searchPlaceholder}
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={24}
                  inputMode="text"
                  data-testid="survey-search"
                  onChange={(event) => store.setQuery(event.target.value)}
                />
                {query !== "" && (
                  <button
                    type="button"
                    className={styles["clear"]}
                    aria-label={S.searchClear}
                    data-testid="survey-search-clear"
                    onClick={() => store.setQuery("")}
                  >
                    <Icon icon={X} size={16} />
                  </button>
                )}
              </div>

              <h3 className={styles["heading"]}>{S.filtersHeading}</h3>
              <div className={styles["chips"]} role="group" aria-label={S.filtersHeading}>
                {SURVEY_STATES.map((st) => {
                  const on = stateShown(stateMask, st);
                  return (
                    <button
                      key={st}
                      type="button"
                      className={styles["chip"]}
                      aria-pressed={on}
                      aria-label={formatSv(S.stateFilterLabel, { state: stateName(st) })}
                      data-on={on}
                      data-state={st}
                      data-testid={`survey-filter-${st}`}
                      onClick={() => store.toggleStateFilter(st)}
                    >
                      <Icon icon={on ? (STATE_ICON[st] ?? CircleDashed) : CircleDashed} size={16} />
                      <span>{stateName(st)}</span>
                      <span className={styles["chipCount"]}>{stateCounts[st] ?? 0}</span>
                    </button>
                  );
                })}
              </div>

              <div className={styles["listHead"]}>
                <h3 className={styles["heading"]}>{S.listHeading}</h3>
                <span className={styles["count"]} role="status" aria-live="polite" data-testid="survey-count">
                  {formatSv(S.count, { shown: filtered.length, total })}
                </span>
              </div>
              <div className={styles["chips"]} role="radiogroup" aria-label={S.sortLabel}>
                {SURVEY_SORTS.map((o: SurveySort) => (
                  <button
                    key={o}
                    type="button"
                    role="radio"
                    aria-checked={sort === o}
                    className={styles["chip"]}
                    data-on={sort === o}
                    data-testid={`survey-sort-${o}`}
                    onClick={() => store.setSort(o)}
                  >
                    {S.sorts[o]}
                  </button>
                ))}
              </div>
              {shown.length === 0 ? (
                <p className={styles["hint"]} data-testid="survey-none">
                  {readout.plots.length === 0 ? S.empty : S.none}
                </p>
              ) : (
                <ul className={styles["list"]} aria-label={S.listLabel} tabIndex={0} data-testid="survey-list">
                  {shown.map((p) => (
                    <PlotRow key={p.id} plot={p} beaconNumber={beaconByPlot.get(p.label) ?? null} />
                  ))}
                </ul>
              )}

              <RouteSection beacons={beacons} />
            </>
          )}
          <p className={styles["foot"]}>
            {S.foot} {S.closeHint}
          </p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

/** Mounted once inside the HUD layers of `UiRoot`. */
export const SurveyLayer = memo(function SurveyLayer(): ReactElement {
  const open = useSurvey((s) => s.open);
  const notice = useSurvey((s) => s.notice);
  const menuOpen = useUiSelector((s) => s.menus.open !== null);
  return (
    <>
      <Launcher />
      <AnimatePresence>{open && !menuOpen && <SurveyPanel key="panel" />}</AnimatePresence>
      <NoticeToast notice={notice} slot={0} testId="survey-notice" />
    </>
  );
});
