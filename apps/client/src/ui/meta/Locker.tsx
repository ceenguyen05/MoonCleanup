// Locker panel (M2-W11): equip, unequip and buy cosmetics with Commendations, including earned-only rows (shown with how to
// earn them, never buyable). Rows are grouped: on your suit, in your Locker, available to buy, earn these. Display only:
// actions call `lockerBuy` / `lockerEquip`; the profile answers with `locker.unlocked` / `locker.equipped` events and the
// profile feed. A blocked action stays focusable (aria-disabled) and, when pressed, says why. State is icon + text.

import { motion } from "motion/react";
import { Check, Lock, Shirt, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, type ReactElement } from "react";
import { GlassPanel } from "../components/GlassPanel";
import { Icon } from "../icons/Icon";
import { fadeTransition } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { TenureCertsSection } from "../progression/Progression";
import { useReducedMotion, useSpring } from "../ui-context";
import { useMetaIntents } from "./meta-intents";
import { deriveLockerRows, lockerTable, type LockerRowView } from "./meta-model";
import { useMeta, useMetaStore } from "./meta-store";
import { META_NAV_ATTR } from "./Showcase";
import styles from "./Meta.module.css";

const S = STRINGS.locker;

function LockerRow({ row }: { readonly row: LockerRowView }): ReactElement {
  const store = useMetaStore();
  const intents = useMetaIntents();
  const blocked = row.refusal !== null && row.state !== "owned" && row.state !== "equipped";
  const act = (): void => {
    if (row.state === "equipped") intents.lockerEquip(null);
    else if (row.state === "owned") intents.lockerEquip(row.id);
    else if (row.refusal !== null) store.notify("warn", row.earnedOnly ? row.refusal : `${row.name}: ${row.refusal}`);
    else intents.lockerBuy(row.id);
  };
  const label =
    row.state === "equipped"
      ? formatString(S.unequipLabel, { name: row.name })
      : row.state === "owned"
        ? formatString(S.equipLabel, { name: row.name })
        : row.earnedOnly
          ? formatString(S.earnedOnlyLabel, { name: row.name, how: row.refusal ?? S.earnedDefault })
          : formatString(S.buyLabel, { name: row.name, n: row.costComm });
  const text =
    row.state === "equipped" ? S.unequip : row.state === "owned" ? S.equip : row.earnedOnly ? S.earnedOnly : S.buy;
  return (
    <li className={styles["row"]} data-testid="locker-row" data-state={row.state} data-earned-only={row.earnedOnly}>
      <Icon icon={row.state === "earned" ? Lock : row.state === "equipped" ? Check : Shirt} size={24} />
      <span className={styles["rowBody"]}>
        <span className={styles["rowName"]}>
          {row.name}
          {row.state === "equipped" ? ` (${S.equipped})` : ""}
        </span>
        <span className={styles["rowMeta"]}>
          {row.state === "owned" ? S.owned : row.state === "buyable" ? formatString(S.cost, { n: row.costComm }) : null}
          {row.note !== null ? ` ${row.note}` : ""}
        </span>
      </span>
      <button
        type="button"
        className={styles["go"]}
        aria-disabled={blocked}
        aria-label={label}
        data-blocked={blocked}
        data-testid="locker-action"
        onClick={act}
      >
        {text}
      </button>
    </li>
  );
}

function Group({
  heading,
  rows,
}: {
  readonly heading: string;
  readonly rows: readonly LockerRowView[];
}): ReactElement | null {
  if (rows.length === 0) return null;
  return (
    <>
      <h3 className={styles["heading"]}>{heading}</h3>
      <ul className={styles["list"]} aria-label={heading}>
        {rows.map((row) => (
          <LockerRow key={row.id} row={row} />
        ))}
      </ul>
    </>
  );
}

export function LockerPanel(): ReactElement {
  const store = useMetaStore();
  const profile = useMeta((state) => state.locker);
  const spring = useSpring("ui");
  const reduced = useReducedMotion();
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);
  const rows = useMemo(() => deriveLockerRows(lockerTable(), profile), [profile]);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);
  const equipped = rows.filter((row) => row.state === "equipped");
  const owned = rows.filter((row) => row.state === "owned");
  const buyable = rows.filter((row) => row.state === "buyable");
  const earned = rows.filter((row) => row.state === "earned");
  return (
    <div className={styles["scrim"]}>
      <motion.section
        ref={ref}
        className={styles["panelWrap"]}
        role="dialog"
        aria-labelledby={titleId}
        aria-modal="false"
        data-testid="locker-panel"
        {...{ [META_NAV_ATTR]: "" }}
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, transition: fadeTransition("out", reduced) }}
        transition={spring}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            store.setLockerOpen(false);
          }
        }}
      >
        <GlassPanel strong className={styles["panel"] ?? ""}>
          <header className={styles["head"]}>
            <Icon icon={Shirt} size={24} />
            <h2 id={titleId} className={styles["title"]}>
              {S.title}
            </h2>
            <span className={styles["hint"]} data-testid="locker-balance">
              {formatString(S.tenure, { n: profile.tenureLevel })}.{" "}
              {formatString(S.commendations, { n: profile.commendations })}
            </span>
            <button
              type="button"
              className={styles["close"]}
              aria-label={`${S.close} (${S.closeHint})`}
              data-testid="locker-close"
              onClick={() => store.setLockerOpen(false)}
            >
              <Icon icon={X} size={20} />
            </button>
          </header>
          <p className={styles["hint"]}>{S.intro}</p>
          {rows.length === 0 && <p className={styles["empty"]}>{S.empty}</p>}
          <Group heading={S.groups.equippedHeading} rows={equipped} />
          <Group heading={S.groups.ownedHeading} rows={owned} />
          <Group heading={S.groups.shopHeading} rows={buyable} />
          <Group heading={S.groups.earnedHeading} rows={earned} />
          <TenureCertsSection />
          <p className={styles["foot"]}>{S.closeHint}</p>
        </GlassPanel>
      </motion.section>
    </div>
  );
}
