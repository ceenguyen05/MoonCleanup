import { createContext, useContext, useState, type HTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LayoutGrid, Settings } from "lucide-react";
import { useUi, useUiSelector } from "../ui-context";
import { STRINGS } from "../strings";
import styles from "./ShiftActions.module.css";

const DockTarget = createContext<HTMLElement | null>(null);

/** Keep each feature's live store and hotkeys in place while sharing a compact launcher. */
export function DockGroup(props: HTMLAttributes<HTMLDivElement>) {
  const target = useContext(DockTarget);
  if (!target) return <div {...props} />;
  return createPortal(
    <div
      {...props}
      onClick={(event) => {
        props.onClick?.(event);
        if (event.target instanceof Element && event.target.closest("button")) target.hidePopover();
      }}
    />,
    target,
  );
}

export function ShiftActions({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const { store } = useUi();
  const menuOpen = useUiSelector((state) => state.menus.open !== null);
  return (
    <DockTarget.Provider value={target}>
      {children}
      {enabled && !menuOpen && (
        <button type="button" popoverTarget="mc-shift-actions" className={styles["toggle"]}>
          <LayoutGrid size={18} aria-hidden="true" />
          {STRINGS.shiftActions}
        </button>
      )}
      <div
        ref={setTarget}
        id="mc-shift-actions"
        popover="auto"
        aria-label={STRINGS.shiftActions}
        className={styles["panel"]}
      >
        <button
          type="button"
          className={styles["settings"]}
          onClick={() => {
            target?.hidePopover();
            store.dispatch({ type: "menus.open", surface: "settings" });
          }}
        >
          <Settings size={18} aria-hidden="true" />
          {STRINGS.menus.settings.title}
        </button>
      </div>
    </DockTarget.Provider>
  );
}
