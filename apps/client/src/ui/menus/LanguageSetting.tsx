// Settings > Interface > Language picker. A native select (keyboard and gamepad navigable, scales to many locales).
// Switching remounts the UI tree (UiRoot keys on the locale), so focus is put back on the new select afterwards.

import { useEffect, useState, type ReactElement } from "react";
import { formatString, STRINGS } from "../strings";
import { getLocale, getLocaleInfo, loadLocaleManifest, setLocale, useLocale, useLocaleList } from "../i18n";
import styles from "./Menus.module.css";

const S = STRINGS.menus.settings;
const SELECT_ID = "mc-settings-language";

export function LanguageSetting(): ReactElement | null {
  const locale = useLocale();
  const locales = useLocaleList();
  const [status, setStatus] = useState<"idle" | "loading" | "failed">("idle");
  useEffect(() => {
    void loadLocaleManifest(); // registers any shipped table locales; a no-op when there are none
  }, []);
  if (locales.length < 2) return null; // only English is available: nothing to pick

  const change = (id: string): void => {
    setStatus("loading");
    void setLocale(id).then((ok) => {
      setStatus(ok ? "idle" : "failed");
      if (ok && typeof document !== "undefined") {
        setTimeout(() => document.getElementById(SELECT_ID)?.focus({ preventScroll: true }), 0);
      }
    });
  };

  return (
    <div className={styles["field"]}>
      <label className={styles["fieldLabel"]} htmlFor={SELECT_ID}>
        {S.language}
        <span className={styles["rowBlurb"]}>{S.languageHint}</span>
      </label>
      <select
        id={SELECT_ID}
        className={styles["select"]}
        value={locale}
        data-testid="settings-language"
        disabled={status === "loading"}
        onChange={(event) => change(event.target.value)}
      >
        {locales.map((info) => (
          <option key={info.id} value={info.id} lang={info.htmlLang}>
            {info.label}
          </option>
        ))}
      </select>
      <span className={styles["fieldValue"]} role="status" aria-live="polite">
        {status === "loading" ? S.languageLoading : null}
        {status === "failed"
          ? formatString(S.languageFailed, { language: getLocaleInfo(getLocale())?.label ?? getLocale() })
          : null}
      </span>
    </div>
  );
}
