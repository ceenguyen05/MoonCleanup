// Suit gear readout (M2-W2): Hop Pack charge, Ballast Soles status and the Lowlight Visor toggle, as one small glass panel
// above the HUD's bottom-left suit row. Hidden until the player owns something. Display only; the two toggles raise
// `SuitIntentPort` intents and the sim answers through the `suit` slice. State is icon + text (never colour alone); the
// recharge bar and pips change by transform / opacity only and snap under reduced motion.

import { Eye, EyeOff, Rocket, Weight } from "lucide-react";
import { memo, useMemo, type ReactElement } from "react";
import { GlassPanel } from "../components/GlassPanel";
import { Icon } from "../icons/Icon";
import { formatString, STRINGS } from "../strings";
import { useUiSelector } from "../ui-context";
import { deriveSuitGear, type BallastView, type HopView, type VisorView } from "./suit-model";
import { useSuitIntents } from "./suit-intents";
import styles from "./SuitGear.module.css";

const S = STRINGS.suit;

function HopChip({ hop }: { readonly hop: HopView }): ReactElement {
  const charging = hop.status !== "ready";
  return (
    <div className={styles["chip"]} role="img" aria-label={hop.label} data-testid="suit-hop" data-status={hop.status}>
      <Icon icon={Rocket} size={24} />
      <div className={styles["chipBody"]}>
        <span className={styles["chipTitle"]}>{S.hopTitle}</span>
        <span className={styles["pips"]} aria-hidden="true">
          {Array.from({ length: hop.max }, (_, i) => (
            <span key={i} className={`${styles["pip"]} ${i < hop.bursts ? styles["pipOn"] : ""}`} />
          ))}
        </span>
        <span className={styles["bar"]} aria-hidden="true" data-charging={charging}>
          <span
            className={styles["barFill"]}
            style={{ transform: `scaleX(${charging ? hop.rechargePct / 100 : 1})` }}
          />
        </span>
      </div>
      <span className={styles["status"]} aria-hidden="true">
        {hop.statusText}
        <span className={styles["statusSub"]}>{formatString(S.hopLevel, { level: hop.level })}</span>
      </span>
    </div>
  );
}

function BallastChip({ ballast }: { readonly ballast: BallastView }): ReactElement {
  const { setBallast } = useSuitIntents();
  return (
    <button
      type="button"
      className={`${styles["chip"]} ${styles["toggle"]} ${ballast.on ? styles["toggleOn"] : ""}`}
      aria-pressed={ballast.on}
      aria-label={`${S.ballastTitle}: ${ballast.statusText}`}
      data-testid="suit-ballast"
      onClick={() => setBallast(!ballast.on)}
    >
      <Icon icon={Weight} size={24} />
      <div className={styles["chipBody"]}>
        <span className={styles["chipTitle"]}>{S.ballastTitle}</span>
      </div>
      <span className={styles["status"]}>{ballast.statusText}</span>
    </button>
  );
}

function VisorChip({ visor }: { readonly visor: VisorView }): ReactElement {
  const { setLampMode } = useSuitIntents();
  return (
    <button
      type="button"
      className={`${styles["chip"]} ${styles["toggle"]} ${visor.on ? styles["toggleOn"] : ""}`}
      aria-pressed={visor.on}
      aria-label={`${S.visorToggle}: ${visor.statusText}`}
      title={S.cycleHint}
      data-testid="suit-visor"
      onClick={() => setLampMode(visor.toggleTo)}
    >
      <Icon icon={visor.on ? Eye : EyeOff} size={24} />
      <div className={styles["chipBody"]}>
        <span className={styles["chipTitle"]}>{S.visorTitle}</span>
      </div>
      <span className={styles["status"]}>{visor.statusText}</span>
    </button>
  );
}

/** Mounted by UiRoot while a shift is playable. The panel is pointer-transparent except for its two toggles. */
export const SuitGear = memo(function SuitGear(): ReactElement | null {
  const suit = useUiSelector((state) => state.suit);
  const desk = useUiSelector((state) => state.desk.items);
  const view = useMemo(() => deriveSuitGear(suit, desk), [suit, desk]);
  if (!view.any) return null;
  return (
    <div className={styles["dock"]}>
      <GlassPanel as="section" aria-label={S.region} className={styles["panel"] ?? ""} data-testid="suit-gear">
        {view.hop !== null && <HopChip hop={view.hop} />}
        {view.ballast !== null && <BallastChip ballast={view.ballast} />}
        {view.visor !== null && <VisorChip visor={view.visor} />}
      </GlassPanel>
    </div>
  );
});
