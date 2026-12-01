// Equipment Tuning panel (M4-20): per tool / vehicle a 3-tier tree (tier 2 branches exclusive, the shelved branch dimmed
// with its reason), prices, Buy, Owned / Fitted badges and a fitting swap control. Display only: every action calls the
// `EquipmentIntentPort`; a blocked action stays focusable (aria-disabled) and raises the refusal notice when pressed.
// State is icon + text + outline style, never colour alone. Motion: transform and opacity springs, fade under reduced motion.

import { AnimatePresence, motion } from "motion/react";
import { Check, Lock, Wrench, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, type ReactElement } from "react";
import { DockGroup } from "../components/ShiftActions";
import { useHudLive } from "../hud-live";
import { GlassPanel } from "../components/GlassPanel";
import { Icon } from "../icons/Icon";
import { LumenIcon } from "../icons/custom";
import { availableLm, lm } from "../menus/menu-model";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring, useUiSelector } from "../ui-context";
import { useEquipmentIntents } from "./equipment-intents";
import { deriveOwners, type FittingView, type NodeView, type OwnerView } from "./equipment-model";
import { useEquipment, useEquipmentStore } from "./equipment-store";
import styles from "./Equipment.module.css";

const S = STRINGS.equipment;
/** Attribute a gamepad `navigate` can look for to move focus inside the open panel. */
export const EQUIPMENT_NAV_ATTR = "data-mc-equipment-nav";
/** Fixed panel key: every letter is bound or fixed elsewhere (U is Outpost recall), F1 is free. */
export const EQUIPMENT_KEY = "F1";

function tierTag(node: NodeView): string {
  const base = formatString(S.tier, { n: String(node.tier) });
  if (node.branch === null) return `${base} · ${S.trunk}`;
  return `${base} · ${node.branch === "a" ? S.branchA : S.branchB}`;
}

function NodeCard({
  node,
  onBuy,
}: {
  readonly node: NodeView;
  readonly onBuy: (node: NodeView) => void;
}): ReactElement {
  const blocked = node.refusal !== null;
  return (
    <li
      className={styles["node"]}
      data-testid="equipment-node"
      data-owned={node.owned}
      data-locked-out={node.lockedOut}
    >
      <div className={styles["nodeTop"]}>
        <span className={styles["nodeName"]}>{node.name}</span>
        {node.owned && (
          <span className={styles["badge"]}>
            <Icon icon={Check} size={16} />
            {S.owned}
          </span>
        )}
        {node.lockedOut && (
          <span className={styles["tag"]}>
            <Icon icon={Lock} size={16} /> {S.shelved}
          </span>
        )}
      </div>
      <span className={styles["tag"]}>{tierTag(node)}</span>
      <p className={styles["effects"]}>{node.effectText}</p>
      {node.reason !== null && <p className={styles["reason"]}>{node.reason}</p>}
      {!node.owned && (
        <div className={styles["foot2"]}>
          <span className={styles["cost"]}>
            <Icon icon={LumenIcon} size={16} />
            {lm(node.priceLm)}
          </span>
          <button
            type="button"
            className={styles["act"]}
            aria-disabled={blocked}
            aria-label={
              blocked && node.reason !== null
                ? formatString(S.nodeLabel, {
                    name: node.name,
                    tier: String(node.tier),
                    state: node.reason,
                    effects: node.effectText,
                  })
                : formatString(S.nodeBuyLabel, { name: node.name, lm: lm(node.priceLm) })
            }
            data-testid="equipment-buy"
            data-blocked={blocked}
            onClick={() => onBuy(node)}
          >
            {S.buy}
          </button>
        </div>
      )}
    </li>
  );
}

function FittingCard({
  fitting,
  onAct,
}: {
  readonly fitting: FittingView;
  readonly onAct: (fitting: FittingView) => void;
}): ReactElement {
  const blocked = fitting.refusal !== null;
  const label =
    fitting.state === 2
      ? formatString(S.fittingUnfitLabel, { name: fitting.name })
      : fitting.state === 1
        ? formatString(S.fittingFitLabel, { name: fitting.name })
        : formatString(S.fittingBuyLabel, { name: fitting.name, lm: lm(fitting.priceLm) });
  return (
    <li className={styles["fitting"]} data-testid="equipment-fitting" data-state={fitting.state}>
      <div className={styles["nodeTop"]}>
        <span className={styles["nodeName"]}>{fitting.name}</span>
        {fitting.state === 2 && (
          <span className={styles["badge"]}>
            <Icon icon={Check} size={16} />
            {S.fitted}
          </span>
        )}
        {fitting.state === 1 && <span className={styles["tag"]}>{S.onShelf}</span>}
      </div>
      <span className={styles["tag"]}>{formatString(S.slotLine, { slot: fitting.slotName })}</span>
      <p className={styles["effects"]}>{fitting.effectText}</p>
      <div className={styles["foot2"]}>
        <span className={styles["cost"]}>
          {fitting.state === 0 ? (
            <>
              <Icon icon={LumenIcon} size={16} />
              {lm(fitting.priceLm)}
            </>
          ) : (
            S.priceFree
          )}
        </span>
        <button
          type="button"
          className={styles["act"]}
          aria-disabled={blocked}
          aria-label={label}
          data-testid="equipment-fit"
          data-blocked={blocked}
          onClick={() => onAct(fitting)}
        >
          {fitting.state === 2 ? S.unfit : fitting.state === 1 ? S.fit : S.buy}
        </button>
      </div>
    </li>
  );
}

function OwnerCard({
  owner,
  onBuy,
  onFitting,
}: {
  readonly owner: OwnerView;
  readonly onBuy: (node: NodeView) => void;
  readonly onFitting: (fitting: FittingView) => void;
}): ReactElement {
  const headId = useId();
  return (
    <li className={styles["owner"]} data-testid="equipment-owner" data-unlocked={owner.unlocked}>
      <div className={styles["ownerHead"]}>
        <h4 id={headId} className={styles["ownerName"]}>
          {owner.name}
        </h4>
        {!owner.unlocked && (
          <span className={styles["tag"]}>
            <Icon icon={Lock} size={16} /> {S.notUnlocked}
          </span>
        )}
      </div>
      <ul className={styles["tiers"]} aria-labelledby={headId}>
        {owner.nodes.map((node) => (
          <NodeCard key={node.itemId} node={node} onBuy={onBuy} />
        ))}
      </ul>
      {owner.fittings.length > 0 && (
        <>
          <h5 className={styles["heading"]}>{S.fittingsHeading}</h5>
          <ul className={styles["fittings"]} aria-label={`${owner.name}: ${S.fittingsHeading}`}>
            {owner.fittings.map((fitting) => (
              <FittingCard key={fitting.itemId} fitting={fitting} onAct={onFitting} />
            ))}
          </ul>
        </>
      )}
    </li>
  );
}

function EquipmentPanel(): ReactElement {
  const store = useEquipmentStore();
  const intents = useEquipmentIntents();
  const readout = useEquipment((state) => state.readout);
  const notice = useEquipment((state) => state.notice);
  const wallet = useUiSelector((state) => state.wallet);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);
  const available = availableLm(wallet);
  const owners = useMemo(() => deriveOwners(readout, available), [readout, available]);

  // Focus the first control on open, give it back on close.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);

  const buy = (node: NodeView): void => {
    if (node.refusal !== null) {
      store.notifyEquipmentRefusal(node.refusal);
      return;
    }
    intents.purchase(node.itemId, node.priceLm);
  };
  const fitAct = (fitting: FittingView): void => {
    if (fitting.refusal !== null) {
      store.notifyEquipmentRefusal(fitting.refusal);
      return;
    }
    // Owned or fitted: the sim treats a repeat purchase as a free fit / unfit toggle.
    intents.purchase(fitting.itemId, fitting.state === 0 ? fitting.priceLm : 0);
  };

  const tools = owners.filter((o) => o.kind === "tool");
  const vehicles = owners.filter((o) => o.kind === "vehicle");

  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="equipment-panel"
        {...{ [EQUIPMENT_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setEquipmentOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={Wrench} size={24} />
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
              data-testid="equipment-close"
              onClick={() => store.setEquipmentOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          <p className={styles["hint"]}>{S.subtitle}</p>
          <p className={styles["notice"]} role="status" aria-live="polite" data-testid="equipment-notice">
            {notice?.text ?? ""}
          </p>
          <h3 className={styles["heading"]}>{S.toolsHeading}</h3>
          <ul className={styles["list"]} aria-label={S.toolsHeading}>
            {tools.map((owner) => (
              <OwnerCard key={owner.ownerId} owner={owner} onBuy={buy} onFitting={fitAct} />
            ))}
          </ul>
          <h3 className={styles["heading"]}>{S.vehiclesHeading}</h3>
          <ul className={styles["list"]} aria-label={S.vehiclesHeading}>
            {vehicles.map((owner) => (
              <OwnerCard key={owner.ownerId} owner={owner} onBuy={buy} onFitting={fitAct} />
            ))}
          </ul>
          <p className={styles["foot"]}>{S.closeHint}</p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

/** Self-gating layer: nothing renders until the store opens it. Lazy-loaded by ShiftLayers. */
export function EquipmentLayer(): ReactElement {
  const store = useEquipmentStore();
  const open = useEquipment((state) => state.open);
  const shellHidden = !useHudLive();
  const blocked = useUiSelector((s) => s.menus.open !== null || s.menus.modal !== null) || shellHidden;

  // F1 toggles the panel (fixed key, registered in gameplay/input/key-registry.ts). preventDefault keeps the browser's
  // help page shut even while a menu blocks the panel.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.code !== EQUIPMENT_KEY || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      if (event.repeat || isEditable(event.target) || blocked) return;
      store.toggleEquipment();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, blocked]);

  const keyHint = S.openKeyHint;
  return (
    <>
      {!blocked && (
        <DockGroup className={styles["dock"]} role="group" aria-label={S.region}>
          <button
            type="button"
            className={styles["dockButton"]}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={formatString(S.openButtonLabel, { key: keyHint })}
            aria-keyshortcuts={EQUIPMENT_KEY}
            title={formatString(S.openButtonTip, { key: keyHint })}
            data-testid="equipment-open"
            onClick={() => store.toggleEquipment()}
          >
            <Icon icon={Wrench} size={24} />
            <span>{S.openButton}</span>
            <kbd className={styles["keyHint"]} aria-hidden="true">
              {keyHint}
            </kbd>
          </button>
        </DockGroup>
      )}
      <AnimatePresence>{open && !blocked && <EquipmentPanel key="equipment" />}</AnimatePresence>
    </>
  );
}
