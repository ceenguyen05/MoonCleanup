// Settings > Shift sharing: "Open to friends" on a solo shift, "Return to solo" (with the invite code and a copy button)
// for the Holder of an open shift. Pending, failed and success states come from the handoff controller; the section is
// absent when the app gave the UI no handoff port and empty for anyone who is not the Holder. Native buttons only, so
// keyboard and gamepad navigation work in DOM / spatial order; the pending button stays focusable (aria-disabled, never
// `disabled`) so focus is not lost mid-action.

import { Check, Copy, TriangleAlert, Users, User } from "lucide-react";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { Icon } from "../icons/Icon";
import { STRINGS } from "../strings";
import { useUiSelector } from "../ui-context";
import { copyText } from "./clipboard";
import { useHandoffController, useHandoffState } from "./handoff-context";
import { handoffMode } from "./handoff-model";
import { groupCode, spellCode } from "./online-model";
import menus from "../menus/Menus.module.css";
import styles from "./Handoff.module.css";

const H = STRINGS.online.handoff;

export function ShiftSharing(): ReactElement | null {
  const controller = useHandoffController();
  const state = useHandoffState(controller);
  const shiftType = useUiSelector((s) => s.shift.shiftType);
  const myRole = useUiSelector((s) => s.shift.myRole);
  const storeInvite = useUiSelector((s) => s.shift.inviteCode);
  const conn = useUiSelector((s) => s.session.conn);
  const [copied, setCopied] = useState(false);
  const actionRef = useRef<HTMLButtonElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const aliveRef = useRef(true);
  const mode = handoffMode({ shiftType, myRole }, conn, state);
  const lastMode = useRef(mode);

  // A lost / closed / failed connection ends the shift sharing (clears `sharing` and the invite code).
  useEffect(() => {
    controller?.noteConnection(conn);
  }, [controller, conn]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // The primary button changes identity when the mode flips (Open <-> Return): keep focus inside the section.
  useEffect(() => {
    if (lastMode.current === mode) return;
    lastMode.current = mode;
    const active = document.activeElement;
    const lost = active === null || active === document.body || !document.contains(active);
    if (lost || sectionRef.current?.contains(active) === true) actionRef.current?.focus({ preventScroll: true });
  }, [mode]);

  if (controller === null || mode === "hidden") return null;

  const pending = state.phase !== "idle";
  const invite = state.inviteCode ?? storeInvite;
  const isOpen = mode === "open";
  const failed = state.failure;
  const failureText = failed === null ? "" : H.failures[failed.key];

  const status = pending
    ? isOpen
      ? H.opening
      : H.returning
    : state.notice === "opened"
      ? H.opened
      : state.notice === "returned"
        ? H.returned
        : "";

  const copyInvite = (): void => {
    if (invite === null) return;
    void copyText(invite).then((ok) => {
      if (!ok || !aliveRef.current) return;
      setCopied(true);
      window.setTimeout(() => {
        if (aliveRef.current) setCopied(false);
      }, 2000);
    });
  };

  const act = (): void => {
    if (pending) return;
    void (isOpen ? controller.openToFriends() : controller.returnToSolo());
  };

  const actionLabel =
    failed !== null && failed.action === (isOpen ? "open" : "return")
      ? H.retry
      : isOpen
        ? H.openAction
        : H.returnAction;

  return (
    <section
      ref={sectionRef}
      className={menus["group"]}
      aria-label={H.group}
      aria-busy={pending}
      data-testid="settings-handoff"
      data-mode={mode}
      data-phase={state.phase}
    >
      <h3 className={menus["groupTitle"]}>{H.group}</h3>

      <div className={menus["field"]}>
        <span className={menus["fieldLabel"]}>
          <span className={styles["titleLine"]}>
            <Icon icon={isOpen ? Users : User} size={20} />
            {isOpen ? H.openTitle : H.returnTitle}
          </span>
          <span className={menus["rowBlurb"]}>{isOpen ? H.openBody : H.returnBody}</span>
        </span>
        <button
          ref={actionRef}
          type="button"
          id="mc-settings-handoff"
          className={`${menus["buy"]} ${pending ? "" : (menus["buyReady"] ?? "")}`}
          aria-disabled={pending}
          data-testid="settings-handoff-action"
          onClick={act}
        >
          {pending ? (isOpen ? H.opening : H.returning) : actionLabel}
        </button>
      </div>

      {!isOpen && invite !== null && (
        <div className={styles["invite"]} data-testid="settings-handoff-invite">
          <span className={styles["inviteLabel"]}>{H.inviteLabel}</span>
          <span
            className={styles["inviteCode"]}
            role="img"
            aria-label={`${STRINGS.online.a11y.spelledCode}: ${spellCode(invite)}`}
          >
            {groupCode(invite)}
          </span>
          <button type="button" className={styles["copy"]} data-testid="settings-handoff-copy" onClick={copyInvite}>
            <Icon icon={copied ? Check : Copy} size={16} />
            {copied ? H.copied : H.copy}
          </button>
        </div>
      )}

      <p
        className={styles["status"]}
        role="status"
        aria-live="polite"
        aria-label={H.statusLabel}
        data-testid="settings-handoff-status"
      >
        {status}
      </p>
      {failed !== null && !pending && (
        <p className={styles["failure"]} role="alert" data-testid="settings-handoff-error" data-error={failed.key}>
          <Icon icon={TriangleAlert} size={20} />
          <span>{failureText}</span>
        </p>
      )}
    </section>
  );
}
