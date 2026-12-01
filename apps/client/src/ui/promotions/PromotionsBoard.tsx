// Promotions Board (full board, M2-W2): the Employee Badge hub, six Dust Cell lines (18 levels) and the five departments
// (23 nodes in all) with their prerequisites. Body component for the menu frame (`MenuHost`: focus trap, Esc, arrow-key
// and gamepad movement come from the frame). Display only: a click calls `purchaseBoardNode` and the sim answers through
// the store. State is text plus a glyph (check, padlock, bright button), never colour alone. Motion: transform and opacity.

import { AnimatePresence, motion } from "motion/react";
import { BadgeCheck, Check, Info, Lock, TrendingUp } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from "react";
import { DustCellIcon, LumenIcon } from "../icons/custom";
import { Icon } from "../icons/Icon";
import { useUiIntents } from "../menus/intents";
import { availableLm, lm } from "../menus/menu-model";
import { SPRINGS } from "../motion/presets";
import { formatString, STRINGS } from "../strings";
import { useReducedMotion, useUiSelector } from "../ui-context";
import { buildPromotionsView, nodeStatusText, tiersOf, type PromotionNodeView } from "./promotions-model";
import styles from "./Promotions.module.css";

const P = STRINGS.promotions;
const STAMP_MS = 1400;

/** True for a short while after `level` goes up (an approved promotion). */
function useLevelStamp(level: number): boolean {
  const prev = useRef(level);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const raised = level > prev.current;
    prev.current = level;
    if (!raised) return undefined;
    setOn(true);
    const id = window.setTimeout(() => setOn(false), STAMP_MS);
    return () => window.clearTimeout(id);
  }, [level]);
  return on;
}

function Pips({ level, max }: { readonly level: number; readonly max: number }): ReactElement {
  return (
    <span
      className={styles["pips"]}
      role="img"
      aria-label={formatString(P.levelPips, { level, max })}
      data-testid="promo-pips"
    >
      {Array.from({ length: max }, (_, i) => (
        <span key={i} className={`${styles["pip"]} ${i < level ? styles["pipOn"] : ""}`} />
      ))}
    </span>
  );
}

function NodeCard({
  node,
  compact = false,
  onPromote,
}: {
  readonly node: PromotionNodeView;
  readonly compact?: boolean;
  readonly onPromote: (nodeId: string) => void;
}): ReactElement {
  const reduced = useReducedMotion();
  const stamped = useLevelStamp(node.level);
  const reasonId = useId();
  const actionable = node.state === "affordable";
  const glyph = node.state === "owned" ? Check : node.state === "locked" ? Lock : null;
  const label = node.state === "owned" ? P.maxed : node.state === "locked" ? P.locked : P.promote;
  const status = nodeStatusText(node);
  return (
    <li
      className={`${styles["card"]} ${compact ? styles["cardCompact"] : ""}`}
      data-testid={`promo-node-${node.nodeId}`}
      data-state={node.state}
      data-tier={node.tier}
    >
      <div className={styles["cardHead"]}>
        <span className={styles["cardIcon"]} aria-hidden="true">
          <Icon icon={node.capacity !== null ? DustCellIcon : TrendingUp} size={20} />
        </span>
        <span className={styles["cardName"]}>{node.name}</span>
        {!compact && <span className={styles["tier"]}>{P.tiers[node.tier]}</span>}
      </div>
      {!compact && node.effect !== null && <p className={styles["effect"]}>{node.effect}</p>}
      <div className={styles["levelRow"]}>
        <Pips level={node.level} max={node.max} />
        <span className={styles["levelText"]}>{formatString(P.levelOf, { level: node.level, max: node.max })}</span>
      </div>
      {node.capacity !== null && (
        <span className={styles["capacity"]} data-testid="promo-capacity">
          {node.capacity.text}
        </span>
      )}
      {node.needs !== null && !compact && (
        <span className={styles["needs"]} data-met={node.state !== "locked"}>
          {node.needs}
        </span>
      )}
      <span className={styles["status"]}>{status}</span>
      {node.reason !== null && (
        <span id={reasonId} className={styles["reason"]}>
          {node.reason}
        </span>
      )}
      <div className={styles["cardAct"]}>
        {node.nextCostLm !== null && (
          <span className={styles["price"]}>
            <Icon icon={LumenIcon} size={20} />
            <span>{lm(node.nextCostLm)}</span>
          </span>
        )}
        <span className={styles["btnWrap"]}>
          <button
            type="button"
            className={`${styles["buy"]} ${actionable ? styles["buyReady"] : ""}`}
            aria-disabled={actionable ? undefined : true}
            aria-describedby={node.reason === null ? undefined : reasonId}
            aria-label={`${label}: ${node.name}`}
            onClick={() => {
              if (actionable) onPromote(node.nodeId);
            }}
          >
            {glyph !== null && <Icon icon={glyph} size={16} />}
            <span>{label}</span>
          </button>
          <AnimatePresence>
            {stamped && (
              <motion.span
                className={styles["stamp"]}
                role="status"
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: -10, scale: 1.35 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.16 } }}
                transition={reduced ? { duration: 0.12 } : SPRINGS.pop}
              >
                {P.approved}
              </motion.span>
            )}
          </AnimatePresence>
        </span>
      </div>
    </li>
  );
}

export function PromotionsBoard(): ReactElement {
  const nodes = useUiSelector((state) => state.board.nodes);
  const wallet = useUiSelector((state) => state.wallet);
  const intents = useUiIntents();
  const available = availableLm(wallet);
  const view = useMemo(() => buildPromotionsView(nodes, available), [nodes, available]);
  const onPromote = (nodeId: string): void => intents.purchaseBoardNode(nodeId);

  return (
    <div className={styles["board"]} data-testid="promotions-board">
      <p className={styles["subtitle"]}>{P.subtitle}</p>
      <div className={styles["summaryRow"]}>
        <p className={styles["balance"]} data-testid="promo-balance">
          <Icon icon={LumenIcon} size={24} />
          <span className={styles["balanceValue"]}>{lm(available)}</span>
          <span className={styles["balanceUnit"]}>{STRINGS.menus.lumensAvailable}</span>
        </p>
        <p className={styles["summary"]} data-testid="promo-summary">
          {formatString(P.summary, { owned: view.levelsOwned, total: view.levelsMax })}
        </p>
      </div>
      <p className={styles["note"]}>
        <Icon icon={Info} size={20} />
        <span>
          {P.shared}. {P.legend}
        </span>
      </p>

      <section className={styles["hub"]} aria-label={P.hubName} data-testid="promo-hub">
        <Icon icon={BadgeCheck} size={24} />
        <div>
          <span className={styles["hubName"]}>{P.hubName}</span>
          <span className={styles["hubNote"]}>{P.hubNote}</span>
        </div>
        <span className={styles["hubOwned"]}>
          <Icon icon={Check} size={16} />
          {STRINGS.menus.desk.owned}
        </span>
      </section>

      {view.departments.map((department) => {
        const isStorage = department.departmentId === "department.storage";
        const cellIds = new Set(view.cells.map((cellNode) => cellNode.nodeId));
        const rest = department.nodes.filter((node) => !cellIds.has(node.nodeId));
        return (
          <section
            key={department.departmentId}
            className={styles["department"]}
            aria-label={department.name}
            data-testid={`promo-dept-${department.departmentId}`}
          >
            <header className={styles["deptHead"]}>
              <h3 className={styles["deptTitle"]}>{department.name}</h3>
              <span className={styles["deptCount"]}>
                {formatString(P.levelOf, { level: department.levelsOwned, max: department.levelsMax })}
              </span>
            </header>
            {isStorage && (
              <div className={styles["cells"]} data-testid="promo-cells">
                <h4 className={styles["subHead"]}>
                  {P.cellsTitle}
                  <span className={styles["subHeadNote"]}>
                    {formatString(P.cellSummary, { owned: view.cellLevelsOwned, total: view.cellLevelsMax })}
                  </span>
                </h4>
                <p className={styles["cellsNote"]}>{P.cellsNote}</p>
                <ul className={styles["cellGrid"]}>
                  {view.cells.map((cellNode) => (
                    <NodeCard key={cellNode.nodeId} node={cellNode} compact onPromote={onPromote} />
                  ))}
                </ul>
              </div>
            )}
            <div className={styles["tiers"]}>
              {tiersOf(rest).map((group) => (
                <div key={group.tier} className={styles["tierCol"]}>
                  <ul className={styles["list"]}>
                    {group.nodes.map((node) => (
                      <NodeCard key={node.nodeId} node={node} onPromote={onPromote} />
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
