// Settings entry for photo mode. Kept apart from PhotoPanel so Settings does not pull the lazily loaded photo layer
// into the main chunk.

import type { ReactElement } from "react";
import { STRINGS } from "../strings";
import { useUi } from "../ui-context";
import { usePhotoAvailable, usePhotoPort } from "./photo-context";
import menuStyles from "../menus/Menus.module.css";

const S = STRINGS.photo;

/** Settings entry: shown only while a photo module is bound. */
export function PhotoOpenButton(): ReactElement | null {
  const available = usePhotoAvailable();
  const port = usePhotoPort();
  const { store } = useUi();
  if (!available) return null;
  return (
    <section className={menuStyles["group"]} aria-label={S.open} data-testid="settings-photo">
      <div className={menuStyles["field"]}>
        <span className={menuStyles["fieldLabel"]}>
          {S.open}
          <span className={menuStyles["rowBlurb"]}>{S.openHint}</span>
        </span>
        <button
          type="button"
          className={`${menuStyles["buy"]} ${menuStyles["buyReady"]}`}
          data-testid="settings-photo-open"
          onClick={() => {
            store.dispatch({ type: "menus.closeAll" });
            port.setActive(true);
          }}
        >
          {S.open}
        </button>
      </div>
    </section>
  );
}
