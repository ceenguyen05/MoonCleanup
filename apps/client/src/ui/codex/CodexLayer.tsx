// Field Log launcher (Shift menu button + Insert key) and the unlock toast. Small and always mounted with the shift layers;
// the panel itself is a separate chunk that MenuHost loads only when the `achievements` surface opens. Toasts use the shared
// NoticeToast (pop spring, fade under reduced motion).

import { Award } from "lucide-react";
import { memo, useEffect, type ReactElement } from "react";
import { DockGroup } from "../components/ShiftActions";
import { NoticeToast } from "../components/NoticeToast";
import { useHudLive } from "../hud-live";
import { Icon } from "../icons/Icon";
import { useUi, useUiSelector } from "../ui-context";
import { CODEX_STRINGS as S } from "./codex-strings";
import { useCodex } from "./codex-store";
import styles from "./Codex.module.css";

/** Fixed key (registered in gameplay/input/key-registry.ts): nothing else binds it. */
export const CODEX_KEY = "Insert";

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

export const CodexLayer = memo(function CodexLayer(): ReactElement {
  const { store } = useUi();
  const notice = useCodex((s) => s.notice);
  const shellHidden = !useHudLive();
  const blocked = useUiSelector((s) => s.menus.open !== null || s.menus.modal !== null) || shellHidden;

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.code !== CODEX_KEY || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.defaultPrevented || isEditable(event.target) || shellHidden) return;
      const { open, modal } = store.getState().menus;
      if (open === "achievements" && modal === null) store.dispatch({ type: "menus.back" });
      else if (open === null && modal === null) store.dispatch({ type: "menus.open", surface: "achievements" });
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, shellHidden]);

  return (
    <>
      {!blocked && (
        <DockGroup className={styles["dock"]} role="group" aria-label={S.region}>
          <button
            type="button"
            className={styles["dockButton"]}
            aria-haspopup="dialog"
            aria-label={S.openButtonLabel}
            data-testid="codex-open"
            onClick={() => store.dispatch({ type: "menus.open", surface: "achievements" })}
          >
            <Icon icon={Award} size={24} />
            <span>{S.openButton}</span>
          </button>
        </DockGroup>
      )}
      <NoticeToast notice={notice} slot={1} testId="codex-notice" />
    </>
  );
});
