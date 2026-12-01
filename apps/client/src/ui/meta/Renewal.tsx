// Contract Renewal card section (Fulfilled card and Showcase panel): the Holder (or the Solo player) starts the countdown,
// any member can cancel it, the seconds come from the local clock anchored by `renewal.started` / the sim readout. Display
// only: both buttons call a `MetaIntentPort` intent and the sim answers with `renewal.*` events (refusals arrive as
// notices: `not_holder`, `renewal_pending`, `no_renewal`). The countdown text changes once a second; no animation on it.

import { RefreshCw, X } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { Icon } from "../icons/Icon";
import { formatString, STRINGS } from "../strings";
import { useSocial } from "../social/social-store";
import { useMetaIntents } from "./meta-intents";
import { renewalSecondsLeft } from "./meta-model";
import { useMeta } from "./meta-store";
import styles from "./Meta.module.css";

const S = STRINGS.ending;

function useSecondsLeft(endsAtMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (endsAtMs === null) return undefined;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [endsAtMs]);
  return endsAtMs === null ? 0 : renewalSecondsLeft({ endsAtMs, ready: false }, now);
}

export function RenewalBlock(): ReactElement {
  const intents = useMetaIntents();
  const renewal = useMeta((state) => state.renewal);
  const role = useSocial((state) => state.readout.localRole);
  const isHolder = role === "holder";
  const pending = renewal !== null && !renewal.ready;
  const left = useSecondsLeft(pending ? renewal.endsAtMs : null);
  return (
    <section className={styles["renewal"]} aria-label={S.renewalHeading} data-testid="renewal-block">
      <h3 className={styles["heading"]}>{S.renewalHeading}</h3>
      <p className={styles["hint"]}>{S.renewalIntro}</p>
      {renewal?.ready === true ? (
        <p className={styles["rowMeta"]} role="status" data-testid="renewal-ready">
          {S.renewalReady}
        </p>
      ) : pending ? (
        <div className={styles["renewalRow"]}>
          <p
            className={styles["renewalCount"]}
            role="timer"
            aria-label={formatString(S.renewalCountdownLabel, { s: left })}
            data-testid="renewal-countdown"
          >
            {formatString(S.renewalCountdown, { s: left })}
          </p>
          <button
            type="button"
            className={styles["cancel"]}
            aria-label={S.renewalCancelLabel}
            data-testid="renewal-cancel"
            onClick={() => intents.renewalCancel()}
          >
            <Icon icon={X} size={16} /> {S.renewalCancel}
          </button>
        </div>
      ) : (
        <div className={styles["renewalRow"]}>
          <button
            type="button"
            className={styles["go"]}
            aria-label={S.renewalStartLabel}
            aria-disabled={!isHolder}
            data-blocked={!isHolder}
            data-testid="renewal-start"
            onClick={() => intents.renewalStart()}
          >
            <Icon icon={RefreshCw} size={16} /> {S.renewalStart}
          </button>
          {!isHolder && <p className={styles["hint"]}>{S.renewalHolderOnly}</p>}
        </div>
      )}
    </section>
  );
}
