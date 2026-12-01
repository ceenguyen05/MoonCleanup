import { DockGroup } from "../components/ShiftActions";
// Brightside Program surfaces (custom progression, M2-CP-T06): the HUD Brief tracker, the "Work Front: you" chip, the
// Review card, the Shift Docket board, the Program console (Flight Plan, Refit, Grades, Field, Free issues) and the
// Tenure / Certifications / Benefits section the Locker embeds. Display only: every action calls a progression intent and
// the host answers with events and the read-out. A blocked action stays focusable (aria-disabled) and says why when
// pressed. State is icon + text, never colour alone. Motion: transform and opacity springs; fades under reduced motion.
// The whole layer hides while `custom-progression.json` is disabled.

import { AnimatePresence, motion } from "motion/react";
import { Award, Briefcase, Check, Circle, ClipboardList, Flag, Gift, Landmark, Lock, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, type ReactElement } from "react";
import { FORMATION_IDS } from "@moon-cleanup/shared";
import { GlassPanel } from "../components/GlassPanel";
import { NoticeToast } from "../components/NoticeToast";
import { Icon } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring, useUiSelector } from "../ui-context";
import { ConvoySection } from "./Convoy";
import { useProgressionIntents } from "./progression-intents";
import {
  benefitRows,
  certRows,
  coreSampleViews,
  docketGoalPayLm,
  docketView,
  flightRows,
  freeIssueViews,
  gradeRows,
  monumentView,
  ownWorkFront,
  refitRows,
  reviewViews,
  shiftReportView,
  tenureView,
  trackedBrief,
  type PurchaseRowView,
} from "./progression-model";
import { PROGRESSION_TABS, useProgression, useProgressionStore, type ProgressionTab } from "./progression-store";
import meta from "../meta/Meta.module.css";
import styles from "./Progression.module.css";

const S = STRINGS.progression;
import { PROGRESSION_NAV_ATTR } from "../nav-attrs";
export { PROGRESSION_NAV_ATTR };

function Bar({ frac, label }: { readonly frac: number; readonly label: string }): ReactElement {
  const pct = Math.round(Math.max(0, Math.min(1, frac)) * 100);
  return (
    <span
      className={styles["bar"]}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-label={label}
    >
      <span className={styles["barFill"]} style={{ transform: `scaleX(${Math.min(100, Math.max(0, pct)) / 100})` }} />
    </span>
  );
}

// ---- HUD: Brief tracker and Work Front chip -------------------------------------------------------------------------

function BriefTracker(): ReactElement | null {
  const store = useProgressionStore();
  const state = useProgression((s) => s.readout.state);
  const pinned = useProgression((s) => s.pinned);
  const views = useMemo(() => reviewViews(state), [state]);
  const brief = trackedBrief(views, pinned);
  if (brief === null) return null;
  const open = views.filter((v) => v.reached && !v.sealed);
  return (
    <section className={styles["tracker"]} role="region" aria-label={S.tracker.region} data-testid="brief-tracker">
      <h2 className={styles["trackerTitle"]}>
        <Icon icon={ClipboardList} size={16} />
        {formatString(S.tracker.title, { review: brief.name })}
      </h2>
      <ul className={styles["tasks"]}>
        {brief.tasks.map((task) => (
          <li key={task.id} className={styles["task"]} data-done={task.done}>
            <span className={styles["taskText"]}>
              {task.done ? <Icon icon={Check} size={16} label={S.tracker.done} /> : null}
              {task.text}
            </span>
            <span className={styles["taskCount"]}>
              {formatString(S.tracker.progress, { done: Math.floor(task.progress), amount: task.amount })}
            </span>
            <Bar
              frac={task.amount > 0 ? task.progress / task.amount : 1}
              label={formatString(S.tracker.progressLabel, {
                task: task.text,
                done: Math.floor(task.progress),
                amount: task.amount,
              })}
            />
          </li>
        ))}
      </ul>
      {open.length > 1 && (
        <div className={styles["pins"]} role="group" aria-label={S.tracker.region}>
          {open.map((v) => (
            <button
              key={v.id}
              type="button"
              className={styles["pin"]}
              aria-pressed={v.id === brief.id}
              aria-label={formatString(v.id === brief.id ? S.tracker.unpin : S.tracker.pin, { review: v.name })}
              onClick={() => store.pinBrief(v.id === brief.id ? null : v.id)}
            >
              {v.index}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function WorkFrontChip(): ReactElement | null {
  const state = useProgression((s) => s.readout.state);
  const slot = useProgression((s) => s.localSlot);
  const tag = ownWorkFront(state, slot);
  if (tag === null) return null;
  return (
    <div className={styles["chip"]} role="status" data-testid="work-front-chip">
      <Icon icon={Flag} size={16} />
      <span>{S.field.workFrontYou}</span>
      <span className={styles["chipSub"]}>{tag + 1}</span>
    </div>
  );
}

// ---- Review card ----------------------------------------------------------------------------------------------------

function ReviewCardView(): ReactElement {
  const store = useProgressionStore();
  const card = useProgression((s) => s.reviewCard);
  const spring = useSpring("pop");
  const reduced = useReducedMotion();
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (card === null) return undefined;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return undefined;
  }, [card?.seq]);
  return (
    <AnimatePresence>
      {card !== null && (
        <div className={meta["scrim"]} key={card.seq}>
          <motion.section
            ref={ref}
            className={meta["panelWrap"]}
            role="dialog"
            aria-label={formatString(S.reviewCard.title, { review: card.name })}
            data-testid="review-card"
            {...{ [PROGRESSION_NAV_ATTR]: "" }}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
            transition={spring}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                store.dismissReviewCard();
              }
            }}
          >
            <GlassPanel strong className={meta["panel"] ?? ""}>
              <header className={meta["head"]}>
                <Icon icon={Award} size={24} />
                <h2 className={meta["title"]}>{formatString(S.reviewCard.title, { review: card.name })}</h2>
                <span className={styles["stamp"]} aria-hidden="true" data-testid="review-stamp">
                  {S.reviewCard.stamp}
                </span>
              </header>
              <p className={meta["hint"]}>{S.reviewCard.dot}</p>
              {card.commendations > 0 && (
                <p className={styles["strong"]}>
                  {formatString(S.reviewCard.commendations, { n: card.commendations })}
                </p>
              )}
              {card.unlocks.length > 0 && (
                <>
                  <h3 className={meta["heading"]}>{S.reviewCard.unlocks}</h3>
                  <ul className={styles["unlocks"]}>
                    {card.unlocks.map((name) => (
                      <li key={name}>
                        <Icon icon={Gift} size={16} />
                        {name}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className={meta["actions"]}>
                <button
                  type="button"
                  className={meta["go"]}
                  data-testid="review-card-close"
                  onClick={() => store.dismissReviewCard()}
                >
                  {S.reviewCard.close}
                </button>
              </div>
            </GlassPanel>
          </motion.section>
        </div>
      )}
    </AnimatePresence>
  );
}

// ---- Shift Docket board ---------------------------------------------------------------------------------------------

function DocketBoard(): ReactElement {
  const store = useProgressionStore();
  const intents = useProgressionIntents();
  const state = useProgression((s) => s.readout.state);
  const amounts = useProgression((s) => s.docketAmounts);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const frac = useUiSelector((s) => (s.shine.total > 0 ? s.shine.polished / s.shine.total : 0));
  const view = docketView(state, amounts);
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);
  return (
    <div className={meta["scrim"]}>
      <motion.section
        ref={ref}
        className={meta["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        data-testid="docket-board"
        {...{ [PROGRESSION_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            store.setDocketOpen(false);
          }
        }}
      >
        <GlassPanel strong className={meta["panel"] ?? ""}>
          <header className={meta["head"]}>
            <Icon icon={Briefcase} size={24} />
            <h2 id={titleId} className={meta["title"]}>
              {view.goals.length > 0 ? formatString(S.docket.title, { n: view.serial }) : S.docket.region}
            </h2>
            <button
              type="button"
              className={meta["close"]}
              aria-label={`${S.docket.close} (${S.closeHint})`}
              data-testid="docket-close"
              onClick={() => store.setDocketOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          {view.goals.length === 0 ? (
            <p className={meta["empty"]}>{S.docket.none}</p>
          ) : (
            <>
              <ul className={meta["list"]} aria-label={S.docket.region}>
                {view.goals.map((g) => (
                  <li
                    key={g.id}
                    className={meta["row"]}
                    data-state={g.done ? "equipped" : "owned"}
                    data-testid="docket-goal"
                  >
                    <Icon
                      icon={g.done ? Check : ClipboardList}
                      size={24}
                      label={g.done ? S.docket.goalDone : S.docket.goalOpen}
                    />
                    <span className={meta["rowBody"]}>
                      <span className={meta["rowName"]}>{g.label}</span>
                      <span className={meta["rowMeta"]}>
                        {g.steps > 1 && (
                          <span data-testid="docket-step">
                            {formatString(S.docket.step, { n: g.step, total: g.steps })}
                            {" · "}
                          </span>
                        )}
                        {g.amount === null
                          ? formatString(S.docket.progressOnly, { done: Math.floor(g.progress) })
                          : formatString(S.docket.progress, {
                              done: Math.min(Math.floor(g.progress), g.amount),
                              amount: g.amount,
                            })}
                      </span>
                      {g.amount !== null && <Bar frac={g.amount > 0 ? g.progress / g.amount : 1} label={g.label} />}
                    </span>
                  </li>
                ))}
              </ul>
              {view.complete ? (
                <p className={styles["strong"]}>{S.docket.allDone}</p>
              ) : (
                <p className={meta["hint"]}>{formatString(S.docket.reward, { pay: docketGoalPayLm(frac) })}</p>
              )}
              {!view.complete && (
                <div className={meta["actions"]}>
                  <button
                    type="button"
                    className={meta["go"]}
                    aria-label={S.docket.acceptLabel}
                    onClick={() => intents.docketAccept(view.serial)}
                  >
                    {S.docket.accept}
                  </button>
                </div>
              )}
            </>
          )}
          <p className={meta["foot"]}>
            {view.dayCapReached
              ? S.docket.dayCap
              : view.nextInMin !== null && view.nextInMin > 0
                ? formatString(S.docket.next, { m: view.nextInMin })
                : S.docket.nextSoon}
          </p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

// ---- Program console ------------------------------------------------------------------------------------------------

function PurchaseRow({
  row,
  onBuy,
}: {
  readonly row: PurchaseRowView;
  readonly onBuy: (target: string | number) => void;
}): ReactElement {
  const store = useProgressionStore();
  const lm = useUiSelector((s) => s.wallet.lm - s.wallet.pendingSpendLm);
  const maxed = row.costLm === null;
  const poor = row.costLm !== null && lm < row.costLm;
  const blocked = maxed || row.locked || poor;
  const why = maxed ? S.rejects.max_level : row.locked ? S.rejects.review_not_reached : S.rejects.not_enough_lumens;
  const label = maxed ? S.maxed : formatString(S.buyLabel, { name: row.name, n: row.costLm ?? 0 });
  return (
    <li
      className={meta["row"]}
      data-state={maxed ? "equipped" : row.locked ? "earned" : "buyable"}
      data-testid="program-row"
    >
      <Icon icon={maxed ? Check : row.locked ? Lock : Gift} size={24} />
      <span className={meta["rowBody"]}>
        <span className={meta["rowName"]}>{row.name}</span>
        <span className={meta["rowMeta"]}>
          {formatString(S.level, { n: row.level, max: row.maxLevel })}
          {row.meta !== "" ? `. ${row.meta}` : ""}
          {row.locked && row.gate !== null ? `. ${formatString(S.gateChip, { review: row.gate })}` : ""}
        </span>
      </span>
      <button
        type="button"
        className={meta["go"]}
        aria-disabled={blocked}
        aria-label={label}
        data-blocked={blocked}
        data-testid="program-buy"
        onClick={() => (blocked ? store.notify("warn", `${row.name}: ${why}`) : onBuy(row.target))}
      >
        {maxed ? S.maxed : formatString(S.cost, { n: row.costLm ?? 0 })}
      </button>
    </li>
  );
}

function RowList({
  rows,
  empty,
  onBuy,
}: {
  readonly rows: readonly PurchaseRowView[];
  readonly empty: string;
  readonly onBuy: (t: string | number) => void;
}): ReactElement {
  if (rows.length === 0) return <p className={meta["empty"]}>{empty}</p>;
  return (
    <ul className={meta["list"]}>
      {rows.map((row) => (
        <PurchaseRow key={row.key} row={row} onBuy={onBuy} />
      ))}
    </ul>
  );
}

function MonumentSection(): ReactElement {
  const intents = useProgressionIntents();
  const store = useProgressionStore();
  const state = useProgression((s) => s.readout.state);
  const frac = useUiSelector((s) => (s.shine.total > 0 ? s.shine.polished / s.shine.total : 0));
  const lm = useUiSelector((s) => s.wallet.lm - s.wallet.pendingSpendLm);
  const F = S.field;
  const view = monumentView(state, frac);
  const price = view.nextPriceLm ?? 0;
  const poor = !view.maxed && lm < price;
  const blocked = view.maxed || poor;
  const next = view.tier + 1;
  const why = view.maxed ? S.rejects.max_level : S.rejects.not_enough_lumens;
  return (
    <section aria-label={F.monument} data-testid="monument-section">
      <h3 className={meta["heading"]}>{F.monument}</h3>
      <p className={meta["hint"]}>{F.monumentIntro}</p>
      <div
        className={styles["tiers"]}
        role="img"
        aria-label={formatString(F.monumentLine, { n: view.tier, max: view.maxTier })}
      >
        {Array.from({ length: view.maxTier }, (_, i) => (
          <span key={i} className={styles["tier"]} data-on={i < view.tier} />
        ))}
      </div>
      <p className={meta["rowMeta"]}>{formatString(F.monumentLine, { n: view.tier, max: view.maxTier })}</p>
      <div
        className={meta["row"]}
        data-state={view.maxed ? "equipped" : poor ? "earned" : "buyable"}
        data-testid="monument-row"
      >
        <Icon icon={view.maxed ? Check : Landmark} size={24} />
        <span className={meta["rowBody"]}>
          <span className={meta["rowName"]}>
            {view.maxed ? F.monumentDone : formatString(F.monumentNext, { price })}
          </span>
        </span>
        <button
          type="button"
          className={meta["go"]}
          aria-disabled={blocked}
          aria-label={
            blocked
              ? formatString(F.monumentBlockedLabel, { n: next, reason: why })
              : formatString(F.monumentBuildLabel, { n: next, price })
          }
          data-blocked={blocked}
          data-testid="monument-build"
          onClick={() => (blocked ? store.notify("warn", `${F.monument}: ${why}`) : intents.monumentBuild())}
        >
          {view.maxed ? S.maxed : formatString(F.monumentBuild, { n: next })}
        </button>
      </div>
    </section>
  );
}

function ReportTab(): ReactElement {
  const readout = useProgression((s) => s.readout);
  const r = shiftReportView(readout);
  const R = S.report;
  return (
    <div data-testid="shift-report">
      <p className={meta["hint"]}>{R.intro}</p>
      <h3 className={meta["heading"]}>{R.reviews}</h3>
      <p className={styles["strong"]}>
        {formatString(R.reviewsLine, { reached: r.reviewsReached, total: r.reviewsTotal, sealed: r.reviewsSealed })}
      </p>
      <Bar frac={r.reviewsTotal > 0 ? r.reviewsReached / r.reviewsTotal : 0} label={R.reviews} />
      <p className={meta["rowMeta"]}>
        {r.nextReview === null ? R.reviewsAll : formatString(R.reviewsNext, { review: r.nextReview })}
      </p>
      <h3 className={meta["heading"]}>{R.docket}</h3>
      <p className={styles["strong"]}>
        {r.docketTotal > 0
          ? formatString(R.docketLine, { n: r.docketSerial, done: r.docketDone, total: r.docketTotal })
          : R.docketNone}
      </p>
      <p className={meta["rowMeta"]}>{formatString(R.docketIssued, { n: r.docketIssued })}</p>
      <h3 className={meta["heading"]}>{R.tenure}</h3>
      <p className={styles["strong"]}>
        {formatString(R.tenureLine, { n: r.tenureLevel, max: r.tenureMax, c: r.commendations })}
      </p>
      <h3 className={meta["heading"]}>{R.field}</h3>
      <p className={meta["rowMeta"]}>
        {formatString(R.fieldLine, {
          found: r.coreFound,
          total: r.coreTotal,
          tier: r.monumentTier,
          max: r.monumentMax,
        })}
      </p>
    </div>
  );
}

function FieldTab(): ReactElement {
  const intents = useProgressionIntents();
  const readout = useProgression((s) => s.readout);
  const slot = useProgression((s) => s.localSlot);
  const tag = ownWorkFront(readout.state, slot);
  const F = S.field;
  const names = F.formationNames as Readonly<Record<string, string>>;
  const assay = readout.assay;
  const assayText =
    assay.uplinkRemainingS > 0
      ? formatString(F.assayUplink, { s: assay.uplinkRemainingS })
      : assay.cooldownRemainingS > 0
        ? formatString(F.assayCooldown, { s: assay.cooldownRemainingS })
        : F.assayReady;
  const assayBusy = assay.uplinkRemainingS > 0 || assay.cooldownRemainingS > 0;
  const store = useProgressionStore();
  return (
    <>
      <h3 className={meta["heading"]}>{F.workFront}</h3>
      <p className={meta["hint"]}>{F.workFrontIntro}</p>
      <p className={meta["rowMeta"]}>{tag === null ? F.workFrontNone : `${F.workFrontYou} (${tag + 1})`}</p>
      <div className={styles["beacons"]} role="group" aria-label={F.workFront}>
        {Array.from({ length: 12 }, (_, i) => (
          <button
            key={i}
            type="button"
            className={styles["beacon"]}
            aria-pressed={tag === i}
            aria-label={formatString(F.tagLabel, { n: i + 1 })}
            onClick={() => intents.workFrontTag(i)}
          >
            {i + 1}
          </button>
        ))}
        <button
          type="button"
          className={meta["cancel"]}
          aria-disabled={tag === null}
          onClick={() => intents.workFrontTag(null)}
        >
          {F.clear}
        </button>
      </div>
      <h3 className={meta["heading"]}>{F.formations}</h3>
      <p className={meta["hint"]}>{F.formationsIntro}</p>
      <ul className={meta["list"]}>
        {FORMATION_IDS.map((id) => {
          const on = readout.state.formation === id;
          return (
            <li key={id} className={meta["row"]} data-state={on ? "equipped" : "owned"} data-testid="formation-row">
              <Icon icon={on ? Check : Flag} size={24} />
              <span className={meta["rowBody"]}>
                <span className={meta["rowName"]}>{names[id] ?? id}</span>
                {on && <span className={meta["rowMeta"]}>{F.current}</span>}
              </span>
              <button
                type="button"
                className={meta["go"]}
                aria-disabled={on}
                aria-label={formatString(F.useLabel, { name: names[id] ?? id })}
                onClick={() => (on ? undefined : intents.formationSet(id))}
              >
                {F.use}
              </button>
            </li>
          );
        })}
      </ul>
      <h3 className={meta["heading"]}>{F.assay}</h3>
      <p className={meta["hint"]}>{F.assayIntro}</p>
      <div className={meta["row"]} data-state="owned" data-testid="assay-row">
        <span className={meta["rowBody"]}>
          <span className={meta["rowName"]}>{assayText}</span>
        </span>
        <button
          type="button"
          className={meta["go"]}
          aria-disabled={assayBusy}
          data-blocked={assayBusy}
          onClick={() => (assayBusy ? store.notify("warn", S.rejects.cooldown) : intents.remoteAssayPour())}
        >
          {F.assayPour}
        </button>
      </div>
      <h3 className={meta["heading"]}>{F.core}</h3>
      <p className={meta["rowMeta"]}>
        {formatString(F.coreLine, { found: readout.state.coreSamplesFound.length, total: readout.coreSampleTotal })}
      </p>
      {readout.coreSampleTotal > 0 && (
        <>
          <p className={meta["hint"]}>{F.coreIntro}</p>
          <ul className={styles["coreGrid"]} aria-label={F.coreListLabel} data-testid="core-sample-list">
            {coreSampleViews(readout).map((cs) => (
              <li
                key={cs.id}
                className={styles["coreCell"]}
                data-found={cs.found}
                title={formatString(cs.found ? F.coreChipFound : F.coreChipOpen, { n: cs.id + 1 })}
                aria-label={formatString(cs.found ? F.coreChipFound : F.coreChipOpen, { n: cs.id + 1 })}
              >
                <Icon icon={cs.found ? Check : Circle} size={16} />
              </li>
            ))}
          </ul>
        </>
      )}
      <ConvoySection />
      <MonumentSection />
    </>
  );
}

function IssuesTab(): ReactElement {
  const intents = useProgressionIntents();
  const state = useProgression((s) => s.readout.state);
  const issues = freeIssueViews(state);
  return (
    <>
      <p className={meta["hint"]}>{S.issues.intro}</p>
      {issues.length === 0 ? (
        <p className={meta["empty"]}>{S.issues.empty}</p>
      ) : (
        <ul className={meta["list"]}>
          {issues.map((issue, i) => (
            <li key={`${issue.id}-${i}`} className={meta["row"]} data-state="buyable" data-testid="free-issue-row">
              <Icon icon={Gift} size={24} />
              <span className={meta["rowBody"]}>
                <span className={meta["rowName"]}>{issue.name}</span>
                <span className={meta["rowMeta"]}>{issue.kind}</span>
              </span>
              <button
                type="button"
                className={meta["go"]}
                aria-label={formatString(S.claimLabel, { name: issue.name })}
                onClick={() => intents.freeIssueClaim(issue.id)}
              >
                {S.claim}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ProgramPanel(): ReactElement {
  const store = useProgressionStore();
  const intents = useProgressionIntents();
  const readout = useProgression((s) => s.readout);
  const prices = useProgression((s) => s.prices);
  const tab = useProgression((s) => s.tab);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);
  const flight = useMemo(() => flightRows(readout.state), [readout.state]);
  const refit = useMemo(() => refitRows(readout, prices), [readout, prices]);
  const grades = useMemo(() => gradeRows(readout), [readout]);
  const tabs = S.tabs as Readonly<Record<ProgressionTab, string>>;
  return (
    <div className={meta["scrim"]}>
      <motion.section
        ref={ref}
        className={meta["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        data-testid="program-panel"
        {...{ [PROGRESSION_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            store.setPanelOpen(false);
          }
        }}
      >
        <GlassPanel strong className={meta["panel"] ?? ""}>
          <header className={meta["head"]}>
            <Icon icon={Award} size={24} />
            <h2 id={titleId} className={meta["title"]}>
              {S.region}
            </h2>
            <button
              type="button"
              className={meta["close"]}
              aria-label={`${S.close} (${S.closeHint})`}
              data-testid="program-close"
              onClick={() => store.setPanelOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          {!readout.enabled ? (
            <p className={meta["empty"]}>{S.notAvailable}</p>
          ) : (
            <>
              {!readout.detailed && <p className={meta["hint"]}>{S.notAvailableOnline}</p>}
              <div className={styles["tabs"]} role="tablist" aria-label={S.tabsLabel}>
                {PROGRESSION_TABS.map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    className={styles["tab"]}
                    aria-selected={tab === id}
                    data-testid={`program-tab-${id}`}
                    onClick={() => store.setTab(id)}
                  >
                    {tabs[id]}
                  </button>
                ))}
              </div>
              <div key={tab} role="tabpanel" aria-label={tabs[tab]} className={styles["tabPanel"]}>
                {tab === "flight" && (
                  <>
                    <p className={meta["hint"]}>{S.flight.intro}</p>
                    <RowList rows={flight} empty={S.flight.empty} onBuy={(t) => intents.flightPlanBuy(String(t))} />
                  </>
                )}
                {tab === "refit" && (
                  <>
                    <p className={meta["hint"]}>{S.refit.intro}</p>
                    <RowList rows={refit} empty={S.refit.empty} onBuy={(t) => intents.refitBuy(Number(t))} />
                  </>
                )}
                {tab === "grades" && (
                  <>
                    <p className={meta["hint"]}>{S.grades.intro}</p>
                    <RowList rows={grades} empty={S.grades.empty} onBuy={(t) => intents.gradeBuy(Number(t))} />
                  </>
                )}
                {tab === "field" && <FieldTab />}
                {tab === "issues" && <IssuesTab />}
                {tab === "report" && <ReportTab />}
              </div>
            </>
          )}
          <p className={meta["foot"]}>{S.closeHint}</p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

// ---- Tenure, Certifications, Benefits (embedded in the Locker) ------------------------------------------------------

export function TenureCertsSection(): ReactElement | null {
  const intents = useProgressionIntents();
  const store = useProgressionStore();
  const readout = useProgression((s) => s.readout);
  if (!readout.enabled) return null;
  const m = readout.meta;
  const tenure = tenureView(m.tenureXp);
  const certs = certRows(m);
  const benefits = benefitRows(m);
  const T = S.tenure;
  return (
    <section aria-label={T.heading} data-testid="tenure-section">
      <h3 className={meta["heading"]}>{T.heading}</h3>
      <p className={styles["strong"]} data-testid="tenure-level">
        {formatString(T.line, { n: tenure.level, max: tenure.maxLevel })}
      </p>
      <Bar frac={tenure.frac} label={T.barLabel} />
      <p className={meta["rowMeta"]}>
        {tenure.maxed ? T.maxed : formatString(T.xp, { into: tenure.into, need: tenure.need })}
      </p>
      <p className={meta["rowMeta"]}>
        {formatString(T.commendations, { n: m.commendations })}. {formatString(T.earned, { n: m.earnedTotal })}
      </p>
      <h3 className={meta["heading"]}>{S.certs.heading}</h3>
      <p className={meta["hint"]}>
        {S.certs.intro} {formatString(T.slots, { used: m.certsEquipped.length, total: tenure.slots })}
      </p>
      {certs.length === 0 ? (
        <p className={meta["empty"]}>{S.certs.empty}</p>
      ) : (
        <ul className={meta["list"]} aria-label={S.certs.heading}>
          {certs.map((c) => {
            const full = !c.equipped && m.certsEquipped.length >= tenure.slots;
            const blocked = c.owned ? full : !c.canAfford;
            const label = c.equipped
              ? formatString(S.certs.unequipLabel, { name: c.name })
              : c.owned
                ? formatString(S.certs.equipLabel, { name: c.name })
                : formatString(S.certs.buyLabel, { name: c.name, n: c.costComm });
            return (
              <li
                key={c.id}
                className={meta["row"]}
                data-state={c.equipped ? "equipped" : c.owned ? "owned" : "buyable"}
                data-testid="cert-row"
              >
                <Icon icon={c.equipped ? Check : c.owned ? Award : Lock} size={24} />
                <span className={meta["rowBody"]}>
                  <span className={meta["rowName"]}>
                    {c.name}
                    {c.equipped ? ` (${S.certs.equipped})` : ""}
                  </span>
                  <span className={meta["rowMeta"]}>
                    {c.owned
                      ? c.costComm === 0
                        ? S.certs.free
                        : S.certs.owned
                      : formatString(S.certs.cost, { n: c.costComm })}
                  </span>
                </span>
                <button
                  type="button"
                  className={meta["go"]}
                  aria-disabled={blocked}
                  aria-label={label}
                  data-blocked={blocked}
                  onClick={() => {
                    if (c.equipped) intents.certEquip(c.id, false);
                    else if (blocked)
                      store.notify("warn", c.owned ? S.rejects.slot_full : S.rejects.not_enough_commendations);
                    else if (c.owned) intents.certEquip(c.id, true);
                    else intents.certBuy(c.id);
                  }}
                >
                  {c.equipped
                    ? S.certs.unequip
                    : c.owned
                      ? S.certs.equip
                      : formatString(S.certs.cost, { n: c.costComm })}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <h3 className={meta["heading"]}>{S.benefits.heading}</h3>
      <p className={meta["hint"]}>{S.benefits.intro}</p>
      {benefits.length === 0 ? (
        <p className={meta["empty"]}>{S.benefits.empty}</p>
      ) : (
        <ul className={meta["list"]} aria-label={S.benefits.heading}>
          {benefits.map((b) => {
            const blocked = b.owned || !b.canAfford;
            return (
              <li
                key={b.id}
                className={meta["row"]}
                data-state={b.owned ? "equipped" : "buyable"}
                data-testid="benefit-row"
              >
                <Icon icon={b.owned ? Check : Gift} size={24} />
                <span className={meta["rowBody"]}>
                  <span className={meta["rowName"]}>{b.name}</span>
                  <span className={meta["rowMeta"]}>
                    {b.owned ? S.benefits.owned : formatString(S.benefits.cost, { n: b.costComm })}
                  </span>
                </span>
                <button
                  type="button"
                  className={meta["go"]}
                  aria-disabled={blocked}
                  aria-label={formatString(S.benefits.buyLabel, { name: b.name, n: b.costComm })}
                  data-blocked={blocked}
                  onClick={() => {
                    if (b.owned) return;
                    if (!b.canAfford) store.notify("warn", S.rejects.not_enough_commendations);
                    else intents.benefitBuy(b.id);
                  }}
                >
                  {b.owned ? S.benefits.owned : formatString(S.benefits.cost, { n: b.costComm })}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ---- Layer ----------------------------------------------------------------------------------------------------------

export function ProgressionLayer(): ReactElement | null {
  const store = useProgressionStore();
  const enabled = useProgression((s) => s.readout.enabled);
  const panelOpen = useProgression((s) => s.panelOpen);
  const docketOpen = useProgression((s) => s.docketOpen);
  const notice = useProgression((s) => s.notice);
  const hasDocket = useProgression((s) => s.readout.state.docket.goals.length > 0);
  const menuOpen = useUiSelector((state) => state.menus.open !== null);
  if (!enabled) return <NoticeToast notice={notice} slot={0} testId="progression-notice" />;
  return (
    <>
      {!menuOpen && (
        <div className={styles["col"]}>
          <BriefTracker />
          <WorkFrontChip />
          <DockGroup className={styles["dock"]} role="group" aria-label={S.region}>
            <button
              type="button"
              className={`${meta["dockButton"]} ${panelOpen ? meta["dockButtonOn"] : ""}`}
              aria-expanded={panelOpen}
              aria-haspopup="dialog"
              aria-label={S.dockProgramLabel}
              data-testid="program-open"
              onClick={() => store.togglePanel()}
            >
              <Icon icon={Award} size={24} />
              <span>{S.dockProgram}</span>
            </button>
            {hasDocket && (
              <button
                type="button"
                className={`${meta["dockButton"]} ${docketOpen ? meta["dockButtonOn"] : ""}`}
                aria-expanded={docketOpen}
                aria-haspopup="dialog"
                aria-label={S.dockDocketLabel}
                data-testid="docket-open"
                onClick={() => store.toggleDocket()}
              >
                <Icon icon={Briefcase} size={24} />
                <span>{S.dockDocket}</span>
              </button>
            )}
          </DockGroup>
        </div>
      )}
      <AnimatePresence>{!menuOpen && panelOpen && <ProgramPanel key="program" />}</AnimatePresence>
      <AnimatePresence>{!menuOpen && docketOpen && <DocketBoard key="docket" />}</AnimatePresence>
      <ReviewCardView />
      <NoticeToast notice={notice} slot={0} testId="progression-notice" />
    </>
  );
}
