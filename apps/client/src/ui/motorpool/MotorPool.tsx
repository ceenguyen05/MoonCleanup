import { DockGroup } from "../components/ShiftActions";
// Motor Pool UI (M2): the dock button and the Motor Pool panel (five vehicles, owned / out / not stocked, prices,
// upgrade lines with levels, call out / send home). Display only: every action calls a `MotorPoolIntentPort` intent and
// the sim answers through the store, events and the read-out feed. A blocked action stays focusable (aria-disabled) and,
// when pressed, raises the refusal notice, so keyboard and gamepad players always get the reason. State is icon + text,
// never colour alone. Motion: transform and opacity (springs), snaps under reduced motion.

import { AnimatePresence, motion } from "motion/react";
import { Lock, Tag, Truck, Warehouse, Wrench, X } from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, type ReactElement } from "react";
import { GlassPanel } from "../components/GlassPanel";
import { Icon } from "../icons/Icon";
import { LumenIcon } from "../icons/custom";
import { availableLm, lm } from "../menus/menu-model";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring, useUiSelector } from "../ui-context";
import { useMotorPoolIntents } from "./motorpool-intents";
import { UpgradeTimeEffects } from "../shine/UpgradeTimeEffects";
import { useProgressionIntents } from "../progression/progression-intents";
import { refitRows, type PurchaseRowView } from "../progression/progression-model";
import { useProgression, useProgressionStore } from "../progression/progression-store";
import { deriveVehicles, type LineView, type VehicleState, type VehicleView } from "./motorpool-model";
import { useMotorPool, useMotorPoolStore } from "./motorpool-store";
import styles from "./MotorPool.module.css";

const S = STRINGS.motorPool;
const P = STRINGS.progression;
/** Attribute the module's gamepad `navigate` looks for to move focus inside the open Motor Pool panel. */
import { MOTOR_POOL_NAV_ATTR } from "../nav-attrs";
export { MOTOR_POOL_NAV_ATTR };

const STATE_ICON = { locked: Lock, for_sale: Tag, owned: Warehouse, out: Truck } as const satisfies Record<
  VehicleState,
  typeof Lock
>;

/** Level pips: filled = owned level, outline = open level; the count text beside it carries the same information. */
function Pips({ level, max }: { readonly level: number; readonly max: number }): ReactElement {
  return (
    <span className={styles["pips"]} aria-hidden="true">
      {Array.from({ length: max }, (_, i) => (
        <span key={i} className={styles["pip"]} data-on={i < level} />
      ))}
    </span>
  );
}

function LineRow({ view, onBuy }: { readonly view: LineView; readonly onBuy: (view: LineView) => void }): ReactElement {
  const blocked = view.refusal !== null;
  return (
    <li className={styles["line"]} data-testid="motorpool-line" data-maxed={view.maxed}>
      <Icon icon={Wrench} size={16} />
      <span className={styles["lineBody"]}>
        <span className={styles["lineName"]}>{view.name}</span>
        <span className={styles["meta"]}>{view.levelText}</span>
      </span>
      <Pips level={view.input.level} max={view.input.maxLevel} />
      <span className={styles["cost"]}>
        {view.priceText !== null && <Icon icon={LumenIcon} size={16} />}
        {view.priceText}
      </span>
      <button
        type="button"
        className={styles["act"]}
        aria-disabled={blocked}
        aria-label={view.label}
        data-testid="motorpool-upgrade"
        data-blocked={blocked}
        onClick={() => onBuy(view)}
      >
        {S.upgrade}
      </button>
      <UpgradeTimeEffects lineId={view.input.lineId} level={view.input.level} maxLevel={view.input.maxLevel} />
    </li>
  );
}

/** Refit (Brightside Program): one row per vehicle of this kind the local Custodian has out. Reuses the progression intent port. */
function RefitRows({
  rows,
  available,
}: {
  readonly rows: readonly PurchaseRowView[];
  readonly available: number;
}): ReactElement | null {
  const intents = useProgressionIntents();
  const progression = useProgressionStore();
  if (rows.length === 0) return null;
  return (
    <ul className={styles["lineList"]} aria-label={P.tabs.refit} data-testid="motorpool-refit-list">
      {rows.map((row) => {
        const maxed = row.costLm === null;
        const poor = row.costLm !== null && available < row.costLm;
        const blocked = maxed || row.locked || poor;
        const why = maxed
          ? P.rejects.max_level
          : row.locked
            ? P.rejects.review_not_reached
            : P.rejects.not_enough_lumens;
        const next = row.level + 1;
        return (
          <li key={row.key} className={styles["line"]} data-testid="motorpool-refit" data-maxed={maxed}>
            <Icon icon={Wrench} size={16} />
            <span className={styles["lineBody"]}>
              <span className={styles["lineName"]}>{row.name}</span>
              <span className={styles["meta"]}>
                {formatString(P.level, { n: row.level, max: row.maxLevel })}. {row.meta}
                {row.locked && row.gate !== null ? `. ${formatString(P.gateChip, { review: row.gate })}` : ""}
              </span>
            </span>
            <Pips level={row.level} max={row.maxLevel} />
            <span className={styles["cost"]}>
              {row.costLm !== null && <Icon icon={LumenIcon} size={16} />}
              {row.costLm !== null ? formatString(P.cost, { n: row.costLm }) : P.maxed}
            </span>
            <button
              type="button"
              className={styles["act"]}
              aria-disabled={blocked}
              aria-label={
                blocked
                  ? formatString(P.refit.blockedLabel, { name: row.name, reason: why })
                  : formatString(P.refit.actionLabel, { name: row.name, n: next, cost: row.costLm ?? 0 })
              }
              data-testid="motorpool-refit-buy"
              data-blocked={blocked}
              onClick={() =>
                blocked ? progression.notify("warn", `${row.name}: ${why}`) : intents.refitBuy(Number(row.target))
              }
            >
              {P.refit.action}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function VehicleCard({
  view,
  refit,
  available,
  onBuy,
  onBuyLine,
  onCall,
  onStore,
  atYard,
}: {
  readonly view: VehicleView;
  readonly refit: readonly PurchaseRowView[];
  readonly available: number;
  readonly onBuy: (view: VehicleView) => void;
  readonly onBuyLine: (row: VehicleView, line: LineView) => void;
  readonly onCall: (view: VehicleView) => void;
  readonly onStore: () => void;
  /** Call out / Send home work only at the Vehicle Yard; the HQ counter shows where to go instead. */
  readonly atYard: boolean;
}): ReactElement {
  const blocked = view.buyRefusal !== null;
  return (
    <li
      className={styles["card"]}
      data-testid="motorpool-vehicle"
      data-vehicle={view.input.kindId}
      data-state={view.state}
    >
      <div className={styles["cardHead"]}>
        <Icon icon={STATE_ICON[view.state]} size={24} />
        <span className={styles["cardTitle"]}>
          <span className={styles["name"]}>{view.name}</span>
          <span className={styles["meta"]}>
            {view.tierText}. {view.stateText}
            {view.copiesText !== null ? `. ${view.copiesText}` : ""}
          </span>
        </span>
        <span className={styles["cost"]}>
          {view.priceText !== null && <Icon icon={LumenIcon} size={16} />}
          {view.priceText}
        </span>
      </div>
      <p className={styles["blurb"]}>{view.blurb}</p>
      <div className={styles["actions"]}>
        <button
          type="button"
          className={styles["act"]}
          aria-disabled={blocked}
          aria-label={view.buyLabel}
          data-testid="motorpool-buy"
          data-blocked={blocked}
          onClick={() => onBuy(view)}
        >
          {view.buyText}
        </button>
        {view.canCall && !atYard && <span className={styles["hint"]}>{S.atYardOnly}</span>}
        {view.canCall &&
          atYard &&
          (view.out ? (
            <button
              type="button"
              className={`${styles["act"]} ${styles["actAlt"]}`}
              aria-label={formatString(S.sendHomeLabel, { name: view.name })}
              data-testid="motorpool-store"
              onClick={onStore}
            >
              {S.sendHome}
            </button>
          ) : (
            <button
              type="button"
              className={`${styles["act"]} ${styles["actAlt"]}`}
              aria-label={formatString(S.callOutLabel, { name: view.name })}
              data-testid="motorpool-call"
              onClick={() => onCall(view)}
            >
              {S.callOut}
            </button>
          ))}
      </div>
      <RefitRows rows={refit} available={available} />
      {view.lines.length > 0 && view.state !== "locked" && (
        <details className={styles["lines"]} open={view.canCall}>
          <summary className={styles["linesHead"]}>
            {S.upgradesHeading} ({view.lines.length})
          </summary>
          <ul className={styles["lineList"]} aria-label={`${view.name}: ${S.upgradesHeading}`}>
            {view.lines.map((line) => (
              <LineRow key={line.input.itemId} view={line} onBuy={(l) => onBuyLine(view, l)} />
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

function MotorPoolPanel(): ReactElement {
  const store = useMotorPoolStore();
  const intents = useMotorPoolIntents();
  const readout = useMotorPool((state) => state.readout);
  const notice = useMotorPool((state) => state.notice);
  const atYard = useMotorPool((state) => state.atYard);
  const wallet = useUiSelector((state) => state.wallet);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);
  const available = availableLm(wallet);
  const vehicles = useMemo(() => deriveVehicles(readout, available), [readout, available]);
  const progReadout = useProgression((state) => state.readout);
  const prices = useProgression((state) => state.prices);
  const refits = useMemo(() => (progReadout.enabled ? refitRows(progReadout, prices) : []), [progReadout, prices]);

  // Focus the first control on open, give it back on close.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);

  const buy = (view: VehicleView): void => {
    if (view.buyRefusal !== null) {
      store.notifyMotorPoolRefusal(view.buyRefusal);
      return;
    }
    intents.purchase(view.input.kindId, view.input.priceLm);
  };
  const buyLine = (_row: VehicleView, line: LineView): void => {
    if (line.refusal !== null) {
      store.notifyMotorPoolRefusal(line.refusal);
      return;
    }
    intents.purchase(line.input.itemId, line.input.priceLm);
  };
  const call = (view: VehicleView): void => {
    // The sim answers with `vehicle.spawned` or a `vehicle.refused` notice (not at a Motor Pool, one already out).
    store.setMotorPoolOpen(false);
    intents.summon(view.input.kindId);
  };
  const sendHome = (): void => {
    store.setMotorPoolOpen(false);
    intents.store();
  };

  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="motorpool-panel"
        {...{ [MOTOR_POOL_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setMotorPoolOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={Truck} size={24} />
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
              data-testid="motorpool-close"
              onClick={() => store.setMotorPoolOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          <p className={styles["hint"]}>{S.subtitle}</p>
          <p className={styles["hint"]}>{S.callHint}</p>
          <p className={styles["notice"]} role="status" aria-live="polite" data-testid="motorpool-notice">
            {notice?.text ?? ""}
          </p>
          {vehicles.length === 0 ? (
            <p className={styles["empty"]} data-testid="motorpool-empty">
              {S.empty}
            </p>
          ) : (
            <ul className={styles["list"]} aria-label={S.region}>
              {vehicles.map((view) => (
                <VehicleCard
                  key={view.input.kindId}
                  view={view}
                  refit={refits.filter((row) => row.kindId === view.input.kindId)}
                  available={available}
                  onBuy={buy}
                  onBuyLine={buyLine}
                  onCall={call}
                  onStore={sendHome}
                  atYard={atYard}
                />
              ))}
            </ul>
          )}
          <p className={styles["foot"]}>{S.closeHint}</p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

/** Left-edge dock button: the only way to reach the panel by mouse. Never hides itself. */
const MotorPoolDock = memo(function MotorPoolDock(): ReactElement {
  const store = useMotorPoolStore();
  const open = useMotorPool((state) => state.open);
  return (
    <DockGroup className={styles["dock"]} data-testid="motorpool-dock">
      <button
        type="button"
        className={`${styles["chip"]} ${open ? styles["chipOn"] : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={formatString(S.openButtonLabel, { key: S.openKeyHint })}
        data-testid="motorpool-open"
        onClick={() => store.toggleMotorPool()}
      >
        <Icon icon={Truck} size={24} />
        <span className={styles["chipTitle"]}>{S.openButton}</span>
        <kbd className={styles["key"]} aria-hidden="true">
          {S.openKeyHint}
        </kbd>
      </button>
    </DockGroup>
  );
});

/** Mounted by UiRoot while a shift is playable. Hides the panel while a menu is open. */
export const MotorPoolLayer = memo(function MotorPoolLayer(): ReactElement {
  const open = useMotorPool((state) => state.open);
  const menuOpen = useUiSelector((state) => state.menus.open !== null);
  return (
    <>
      {!menuOpen && <MotorPoolDock />}
      <AnimatePresence>{open && !menuOpen && <MotorPoolPanel key="panel" />}</AnimatePresence>
    </>
  );
});
