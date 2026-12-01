// Field Log menu body (surface `achievements`, opened from the Shift menu or Insert): Milestones and Codex tabs. Loaded in
// its own chunk by MenuHost, so a closed panel costs nothing. Every state is a glyph plus a word, never colour alone;
// rows are focusable so keyboard and gamepad walk the list; nothing animates beyond the menu frame's own entrance.

import { Award, Check, Lock, Wrench } from "lucide-react";
import { useMemo, useState, type ReactElement } from "react";
import { displayName } from "@moon-cleanup/game-data";
import { useHudDensity } from "../hud/hud-density";
import { Icon } from "../icons/Icon";
import { CODEX_KINDS, MILESTONE_CATEGORIES } from "./codex-defs";
import { categoryRows, codexRows, milestoneCounts, milestoneRows } from "./codex-model";
import { CODEX_STRINGS as S, formatCx } from "./codex-strings";
import { useCodex } from "./codex-store";
import styles from "./Codex.module.css";

const TABS = ["milestones", "codex"] as const;
type Tab = (typeof TABS)[number];

function Milestones(): ReactElement {
  const progress = useCodex((s) => s.progress);
  const rows = useMemo(() => milestoneRows(progress), [progress]);
  const counts = milestoneCounts(progress);
  return (
    <div role="tabpanel" aria-label={S.tabs.milestones} data-testid="codex-milestones">
      <p className={styles["summary"]} role="status">
        {formatCx(S.summary, counts)}
      </p>
      {MILESTONE_CATEGORIES.map((category) => (
        <section key={category} className={styles["group"]} aria-label={S.categories[category]}>
          <h3 className={styles["groupTitle"]}>{S.categories[category]}</h3>
          <ul className={styles["list"]}>
            {categoryRows(rows, category).map((row) => {
              const text = S.milestones[row.def.id];
              if (text === undefined) return null;
              const state = row.unlocked ? S.reached : S.locked;
              return (
                <li
                  key={row.def.id}
                  tabIndex={0}
                  className={`${styles["row"]} ${row.unlocked ? styles["rowOn"] : ""}`}
                  data-testid={`milestone-${row.def.id}`}
                  data-unlocked={String(row.unlocked)}
                  aria-label={`${text[0]}. ${state}. ${text[1]}`}
                  onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest" })}
                >
                  <span className={styles["badge"]} aria-hidden="true">
                    <Icon icon={row.unlocked ? Check : Lock} size={20} />
                  </span>
                  <span className={styles["body"]}>
                    <span className={styles["head"]}>
                      <span className={styles["name"]}>{text[0]}</span>
                      <span className={styles["state"]}>{state}</span>
                    </span>
                    <span className={styles["desc"]}>{text[1]}</span>
                    {!row.unlocked && row.def.threshold > 1 && (
                      <span className={styles["progress"]}>
                        {formatCx(S.progress, { value: row.value, target: row.def.threshold })}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Codex(): ReactElement {
  const progress = useCodex((s) => s.progress);
  const rows = useMemo(() => codexRows(progress), [progress]);
  const found = rows.filter((r) => r.found).length;
  return (
    <div role="tabpanel" aria-label={S.tabs.codex} data-testid="codex-entries">
      <p className={styles["summary"]} role="status">
        {formatCx(S.codexSummary, { found, total: rows.length })}
      </p>
      {CODEX_KINDS.map((kind) => (
        <section key={kind} className={styles["group"]} aria-label={S.kinds[kind]}>
          <h3 className={styles["groupTitle"]}>{S.kinds[kind]}</h3>
          <ul className={styles["list"]}>
            {rows
              .filter((r) => r.entry.kind === kind)
              .map(({ entry, found: isFound }) => {
                const name = isFound ? displayName(entry.id) : S.unfiledName;
                return (
                  <li
                    key={entry.id}
                    tabIndex={0}
                    className={`${styles["row"]} ${isFound ? styles["rowOn"] : ""}`}
                    data-testid={`codex-${entry.id}`}
                    data-found={String(isFound)}
                    aria-label={`${name}. ${isFound ? S.filed : S.unfiled}.`}
                    onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest" })}
                  >
                    <span className={styles["badge"]} aria-hidden="true">
                      <Icon icon={isFound ? Wrench : Lock} size={20} />
                    </span>
                    <span className={styles["body"]}>
                      <span className={styles["head"]}>
                        <span className={styles["name"]}>{name}</span>
                        <span className={styles["state"]}>{isFound ? S.filed : S.unfiled}</span>
                      </span>
                      {isFound && <span className={styles["desc"]}>{S.blurbs[entry.id] ?? ""}</span>}
                    </span>
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Body of the Field Log surface (the menu frame supplies the title, close button and footer). */
export default function CodexPanel(): ReactElement {
  const [tab, setTab] = useState<Tab>("milestones");
  const density = useHudDensity();
  return (
    <div className={styles["wrap"]} data-density={density} data-testid="codex-panel">
      <div className={styles["tabs"]} role="tablist" aria-label={S.tabsLabel}>
        {TABS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            className={styles["tab"]}
            aria-selected={tab === id}
            data-testid={`codex-tab-${id}`}
            onClick={() => setTab(id)}
          >
            <Icon icon={id === "milestones" ? Award : Wrench} size={16} /> {S.tabs[id]}
          </button>
        ))}
      </div>
      {tab === "milestones" ? <Milestones /> : <Codex />}
      <p className={styles["note"]}>{S.footNote}</p>
    </div>
  );
}
