// Photo mode UI: a compact glass panel (hide interface, composition grid, filter, Earthrise preset, take photo, exit), the
// rule-of-thirds grid overlay (the Settings entry is PhotoOpenButton.tsx). It reads and writes only the typed photo port; the camera,
// filters and capture belong to the photo module. While the HUD is hidden the UI root carries data-photo-hud="hidden"
// (tokens.css hides every direct child except data-photo-keep ones). Native controls only, so keyboard and gamepad work
// (UiModule.navigate routes the pad to [data-photo-nav]). Opacity / transform animation only, honouring reduced motion.

import { useEffect, useMemo, useRef, type ReactElement } from "react";
import { STRINGS } from "../strings";
import { Segmented } from "../menus/Segmented";
import { useUi } from "../ui-context";
import { PHOTO_GRIDS, type PhotoGrid } from "./photo-port";
import { usePhoto, usePhotoPort } from "./photo-context";
import { PHOTO_NAV_ATTR } from "../nav-attrs";
import menuStyles from "../menus/Menus.module.css";
import styles from "./PhotoPanel.module.css";

const S = STRINGS.photo;

const FILTER_NAMES = S.filterNames as Readonly<Record<string, string>>;
const PRESET_NAMES = S.earthriseNames as Readonly<Record<string, string>>;

function namesFor(ids: readonly string[], known: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const id of ids) out[id] = known[id] ?? id;
  return out;
}

const GRID_NAMES: Readonly<Record<PhotoGrid, string>> = { off: S.off, thirds: S.on };

function ThirdsGrid(): ReactElement {
  return (
    <svg
      className={styles["grid"]}
      data-photo-keep=""
      data-testid="photo-grid"
      role="img"
      aria-label={S.gridLabel}
      viewBox="0 0 3 3"
      preserveAspectRatio="none"
    >
      <path d="M1 0V3M2 0V3M0 1H3M0 2H3" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function PhotoLayer(): ReactElement | null {
  const port = usePhotoPort();
  const { host, win } = useUi();
  const active = usePhoto((state) => state.active);
  const hideHud = usePhoto((state) => state.hideHud);
  const grid = usePhoto((state) => state.grid);
  const filters = usePhoto((state) => state.filters);
  const filter = usePhoto((state) => state.filter);
  const presets = usePhoto((state) => state.presets);
  const preset = usePhoto((state) => state.preset);
  const busy = usePhoto((state) => state.busy);
  const capturedCount = usePhoto((state) => state.capturedCount);
  const captureRef = useRef<HTMLButtonElement>(null);
  const firstCapture = useRef(capturedCount);

  const filterNames = useMemo(() => namesFor(filters, FILTER_NAMES), [filters]);
  const presetNames = useMemo(() => namesFor(presets, PRESET_NAMES), [presets]);

  useEffect(() => {
    host.dataset["photoHud"] = active && hideHud ? "hidden" : "shown";
    return () => {
      host.dataset["photoHud"] = "shown";
    };
  }, [host, active, hideHud]);

  // Esc leaves photo mode (the B button is routed through UiModule.navigate("back")).
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        port.setActive(false);
      }
    };
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  }, [active, port, win]);

  useEffect(() => {
    if (active) captureRef.current?.focus({ preventScroll: true });
  }, [active]);

  if (!active) return null;
  const saved = capturedCount !== firstCapture.current;
  return (
    <>
      {grid === "thirds" ? <ThirdsGrid /> : null}
      <div
        className={styles["panel"]}
        role="dialog"
        aria-modal="false"
        aria-label={S.panelLabel}
        data-photo-keep=""
        {...{ [PHOTO_NAV_ATTR]: "" }}
        data-testid="photo-panel"
      >
        <h2 className={styles["title"]}>{S.title}</h2>
        <label className={menuStyles["check"]}>
          <input
            type="checkbox"
            checked={hideHud}
            data-testid="photo-hide-hud"
            onChange={(event) => port.setHideHud(event.target.checked)}
          />
          <span className={menuStyles["fieldLabel"]}>{S.hideHud}</span>
        </label>
        <Segmented<PhotoGrid>
          label={S.grid}
          options={PHOTO_GRIDS}
          value={grid}
          names={GRID_NAMES}
          testId="photo-grid-mode"
          onPick={(next) => port.setGrid(next)}
        />
        {filters.length > 0 ? (
          <Segmented<string>
            label={S.filter}
            options={filters}
            value={filter}
            names={filterNames}
            testId="photo-filter"
            onPick={(next) => port.setFilter(next)}
          />
        ) : null}
        {presets.length > 0 ? (
          <Segmented<string>
            label={S.earthrise}
            options={presets}
            value={preset}
            names={presetNames}
            testId="photo-earthrise"
            onPick={(next) => port.setPreset(next)}
          />
        ) : null}
        <div className={styles["actions"]}>
          <button
            ref={captureRef}
            type="button"
            className={`${menuStyles["buy"]} ${menuStyles["buyReady"]}`}
            disabled={busy}
            data-testid="photo-capture"
            onClick={() => port.capture()}
          >
            {S.capture}
          </button>
          <button
            type="button"
            className={menuStyles["buy"]}
            data-testid="photo-exit"
            onClick={() => port.setActive(false)}
          >
            {S.exit}
          </button>
        </div>
        <p className={menuStyles["rowBlurb"]}>{S.exitHint}</p>
        <p className={styles["status"]} role="status" aria-live="polite">
          {saved ? S.captured : ""}
        </p>
      </div>
    </>
  );
}
