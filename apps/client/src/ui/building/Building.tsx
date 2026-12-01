// Build palette (Parts Catalog) shown while the Assembly Gun is in hand: category tabs (Deck Plates, Gantries, Handrails,
// Panels), the shape list with prices, thickness, the finish picker, rotate / snap controls, key hints and the placement
// status line. Display only: every action calls a `BuildIntentPort` intent and the build tool answers through the readout
// feed. It is a non-modal dock: the pointer works on it at any time; "browsing" (toggled by the integrator, default key Tab)
// gives it keyboard arrows and the gamepad D-pad. State is icon + text, never colour alone (selected = check mark, invalid =
// ban icon + text). Motion: transform and opacity springs; snaps under reduced motion.

import { AnimatePresence, motion } from "motion/react";
import {
  Ban,
  Check,
  Crosshair,
  Fence,
  Grid2x2,
  Hammer,
  Lock,
  Magnet,
  PanelTop,
  RotateCcw,
  RotateCw,
  Construction,
  X,
} from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, type KeyboardEvent, type ReactElement } from "react";
import { GlassPanel } from "../components/GlassPanel";
import { Icon, type IconComponent } from "../icons/Icon";
import { LumenIcon } from "../icons/custom";
import { moveFocus, type NavDirection } from "../menus/focus-nav";
import { availableLm, lm } from "../menus/menu-model";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useSpring, useUiSelector } from "../ui-context";
import { useBuildIntents } from "./building-intents";
import {
  BUILD_CATEGORY_IDS,
  categoryName,
  deriveFinishes,
  deriveShapes,
  deriveStatus,
  deriveThickness,
  hintKey,
  hintLabel,
  snapModeText,
  type BuildCategoryId,
  type BuildHintKey,
} from "./building-model";
import { useBuild, useBuildStore } from "./building-store";
import styles from "./Building.module.css";

const S = STRINGS.build;
/** Attribute the module's gamepad `navigate` looks for to move focus inside the palette while browsing. */
import { BUILD_NAV_ATTR } from "../nav-attrs";
export { BUILD_NAV_ATTR };

const CATEGORY_ICONS: Readonly<Record<BuildCategoryId, IconComponent>> = {
  decks: Grid2x2,
  gantries: Construction,
  rails: Fence,
  panels: PanelTop,
};

const ARROWS: Readonly<Record<string, NavDirection>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

const HINT_ORDER: readonly BuildHintKey[] = [
  "place",
  "rotate",
  "snap",
  "move",
  "recolour",
  "revert",
  "browse",
  "holster",
];

function Categories(): ReactElement {
  const intents = useBuildIntents();
  const active = useBuild((state) => state.readout.category);
  const categories = useBuild((state) => state.readout.categories);
  return (
    <div className={styles["tabs"]} role="tablist" aria-label={S.categoriesLabel}>
      {BUILD_CATEGORY_IDS.map((id) => {
        const count = categories.find((c) => c.id === id)?.shapes.length ?? 0;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            className={styles["tab"]}
            aria-selected={id === active}
            aria-label={categoryName(id)}
            title={categoryName(id)}
            data-testid={`build-tab-${id}`}
            data-count={count}
            onClick={() => intents.selectCategory(id)}
          >
            <Icon icon={CATEGORY_ICONS[id]} size={20} />
            <span className={styles["tabText"]}>{categoryName(id)}</span>
          </button>
        );
      })}
    </div>
  );
}

function ShapeList(): ReactElement {
  const intents = useBuildIntents();
  const readout = useBuild((state) => state.readout);
  const shapes = useMemo(() => deriveShapes(readout), [readout]);
  const label = formatString(S.shapesLabel, { category: categoryName(readout.category) });
  if (shapes.length === 0) {
    return (
      <p className={styles["empty"]} data-testid="build-empty">
        {readout.categories.length === 0 ? S.emptyCatalogue : S.emptyCategory}
      </p>
    );
  }
  return (
    <div className={styles["shapes"]} role="radiogroup" aria-label={label}>
      {shapes.map((view) => (
        <button
          key={view.shape.shape}
          type="button"
          role="radio"
          className={styles["shape"]}
          aria-checked={view.selected}
          aria-disabled={view.shape.locked}
          aria-label={view.label}
          data-testid="build-shape"
          data-shape={view.shape.shape}
          data-locked={view.shape.locked}
          onClick={() => {
            if (!view.shape.locked) intents.selectShape(view.shape.shape);
          }}
        >
          <span className={styles["shapeMark"]} aria-hidden="true">
            {view.shape.locked ? (
              <Icon icon={Lock} size={16} />
            ) : view.selected ? (
              <Icon icon={Check} size={16} />
            ) : null}
          </span>
          <span className={styles["shapeName"]}>{view.shape.name}</span>
          <span className={styles["shapePrice"]} aria-hidden="true">
            <Icon icon={LumenIcon} size={16} />
            {view.priceText.replace(" LM", "")}
          </span>
        </button>
      ))}
    </div>
  );
}

function Thickness(): ReactElement | null {
  const intents = useBuildIntents();
  const readout = useBuild((state) => state.readout);
  const options = useMemo(() => deriveThickness(readout), [readout]);
  if (options.length === 0) return null;
  return (
    <div className={styles["group"]}>
      <h3 className={styles["heading"]}>{S.thicknessHeading}</h3>
      <div className={styles["segments"]} role="radiogroup" aria-label={S.thicknessHeading}>
        {options.map((option) => (
          <button
            key={option.variant.pieceId}
            type="button"
            role="radio"
            className={styles["segment"]}
            aria-checked={option.selected}
            aria-label={option.label}
            data-testid="build-thickness"
            onClick={() => intents.selectPiece(option.variant.pieceId)}
          >
            {option.selected && <Icon icon={Check} size={16} />}
            {option.text}
          </button>
        ))}
      </div>
    </div>
  );
}

function Finishes(): ReactElement | null {
  const intents = useBuildIntents();
  const readout = useBuild((state) => state.readout);
  const finishes = useMemo(() => deriveFinishes(readout), [readout]);
  if (finishes.length === 0) return null;
  const current = finishes.find((f) => f.selected);
  return (
    <div className={styles["group"]}>
      <h3 className={styles["heading"]}>
        {S.finishHeading}
        {current !== undefined && <span className={styles["headingValue"]}>{current.name}</span>}
      </h3>
      <div className={styles["swatches"]} role="radiogroup" aria-label={S.finishesLabel}>
        {finishes.map((finish) => (
          <button
            key={finish.id}
            type="button"
            role="radio"
            className={styles["swatch"]}
            aria-checked={finish.selected}
            aria-label={finish.label}
            title={finish.name}
            data-testid="build-finish"
            data-finish={finish.artId}
            onClick={() => intents.selectFinish(finish.id)}
          >
            <span className={styles["chip"]} aria-hidden="true" />
            {finish.selected && (
              <span className={styles["swatchCheck"]} aria-hidden="true">
                <Icon icon={Check} size={16} />
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

function Controls(): ReactElement {
  const intents = useBuildIntents();
  const yaw = useBuild((state) => Math.round(state.readout.yawDeg));
  const snap = useBuild((state) => state.readout.snap);
  return (
    <div className={styles["controls"]}>
      <div className={styles["rotate"]}>
        <button
          type="button"
          className={styles["iconBtn"]}
          aria-label={S.rotateLeft}
          title={S.rotateLeft}
          data-testid="build-rotate-left"
          onClick={() => intents.rotate(-1)}
        >
          <Icon icon={RotateCcw} size={20} />
        </button>
        <span className={styles["yaw"]} role="img" aria-label={formatString(S.rotateLabel, { deg: yaw })}>
          {formatString(S.yaw, { deg: yaw })}
        </span>
        <button
          type="button"
          className={styles["iconBtn"]}
          aria-label={S.rotateRight}
          title={S.rotateRight}
          data-testid="build-rotate-right"
          onClick={() => intents.rotate(1)}
        >
          <Icon icon={RotateCw} size={20} />
        </button>
      </div>
      <button
        type="button"
        className={styles["snapBtn"]}
        aria-label={formatString(S.snapLabel, { mode: snapModeText(snap) })}
        data-testid="build-snap"
        data-snap={snap}
        onClick={() => intents.cycleSnap()}
      >
        <Icon icon={Magnet} size={20} />
        <span>{snapModeText(snap)}</span>
      </button>
    </div>
  );
}

function Hints(): ReactElement {
  const readout = useBuild((state) => state.readout);
  return (
    <ul className={styles["hints"]} aria-label={S.hintsLabel}>
      {HINT_ORDER.map((key) => (
        <li key={key} className={styles["hint"]}>
          <kbd className={styles["key"]}>{hintKey(readout, key)}</kbd>
          <span>{hintLabel(key)}</span>
        </li>
      ))}
    </ul>
  );
}

function Status(): ReactElement {
  const placement = useBuild((state) => state.readout.placement);
  const view = useMemo(() => deriveStatus(placement), [placement]);
  return (
    <p
      className={styles["status"]}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="build-status"
      data-state={view.state}
    >
      <Icon icon={view.state === "valid" ? Check : view.state === "invalid" ? Ban : Crosshair} size={20} />
      <span>{view.text}</span>
    </p>
  );
}

function BuildPalette(): ReactElement {
  const store = useBuildStore();
  const intents = useBuildIntents();
  const browsing = useBuild((state) => state.browsing);
  const wallet = useUiSelector((state) => state.wallet);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);

  // Browsing starts on the selected shape (else the first control); it ends with focus returned to the game.
  useEffect(() => {
    const root = ref.current;
    if (root === null) return;
    if (browsing) {
      const target =
        root.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
        root.querySelector<HTMLElement>("button");
      target?.focus({ preventScroll: true });
    } else if (root.contains(root.ownerDocument.activeElement)) {
      (root.ownerDocument.activeElement as HTMLElement).blur();
    }
  }, [browsing]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const root = ref.current;
    if (root === null) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      store.setBuildBrowsing(false);
      return;
    }
    const arrow = ARROWS[event.key];
    if (arrow !== undefined && moveFocus(root, arrow)) {
      event.stopPropagation();
      event.preventDefault();
    }
  };

  return (
    <motion.aside
      ref={ref}
      className={styles["dock"]}
      aria-labelledby={titleId}
      data-testid="build-palette"
      data-browsing={browsing}
      {...{ [BUILD_NAV_ATTR]: "" }}
      initial={reduced ? { opacity: 0 } : { opacity: 0, x: 24 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
      transition={spring}
      onKeyDown={onKeyDown}
    >
      <GlassPanel strong className={styles["panel"] ?? ""}>
        <header className={styles["head"]}>
          <Icon icon={Hammer} size={24} />
          <h2 id={titleId} className={styles["title"]}>
            {S.title}
          </h2>
          <span className={styles["wallet"]}>
            <Icon icon={LumenIcon} size={16} />
            {formatString(S.walletLine, { lm: lm(availableLm(wallet)) })}
          </span>
          <button
            type="button"
            className={styles["iconBtn"]}
            aria-label={`${S.exit} (${hintKey(store.getState().readout, "holster")})`}
            data-testid="build-exit"
            onClick={() => intents.exit()}
          >
            <Icon icon={X} size={20} />
          </button>
        </header>
        <Categories />
        <ShapeList />
        <Thickness />
        <Finishes />
        <Controls />
        <Status />
        <Hints />
      </GlassPanel>
    </motion.aside>
  );
}

/** Mounted by UiRoot while a shift is playable. Shown only in build mode and hidden while a menu is open. */
export const BuildLayer = memo(function BuildLayer(): ReactElement {
  const active = useBuild((state) => state.readout.active);
  const menuOpen = useUiSelector((state) => state.menus.open !== null);
  return <AnimatePresence>{active && !menuOpen && <BuildPalette key="palette" />}</AnimatePresence>;
});
