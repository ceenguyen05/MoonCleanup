import { animate } from "motion/react";
import { useEffect, useRef, type ReactElement } from "react";
import { EASE, tickUpDurationMs } from "../motion/presets";
import { formatString } from "../strings";
import { useReducedMotion } from "../ui-context";
import styles from "./TickNumber.module.css";

const INTEGER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function formatInteger(value: number): string {
  return INTEGER.format(Math.round(value));
}

export interface TickNumberProps {
  readonly value: number;
  readonly format?: (value: number) => string;
  /** Flash gold on increases (income). Default true. */
  readonly flash?: boolean;
  readonly className?: string;
}

/**
 * Counter that rolls to a new value locally (no React re-render per frame, no store traffic): tabular numerals so the
 * layout never shifts, duration `clamp(350 + 220 log10 |delta|, 350, 1200)` ms with ease-out-expo, a gold flash on
 * income. Reduced motion jumps straight to the value with a one-frame highlight. Each new value restarts the roll
 * from what is on screen, so rapid increments merge into one tick-up.
 */
export function TickNumber({ value, format = formatInteger, flash = true, className }: TickNumberProps): ReactElement {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);
  const initial = useRef(value);
  const flashAnimation = useRef<Animation | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    const from = shown.current;
    if (from === value) return undefined;
    const increased = value > from;

    if (flash && increased) {
      flashAnimation.current?.cancel();
      flashAnimation.current = element.animate(
        [{ color: "var(--mc-lumen-gold)" }, { color: "var(--mc-lumen-gold)", offset: 0.35 }, { color: "inherit" }],
        { duration: reduced ? 120 : 600, easing: "ease-out" },
      );
    }
    if (reduced) {
      shown.current = value;
      element.textContent = format(value);
      return undefined;
    }
    const controls = animate(from, value, {
      duration: tickUpDurationMs(value - from) / 1000,
      ease: [...EASE.outExpo],
      onUpdate: (latest) => {
        shown.current = latest;
        element.textContent = format(latest);
      },
      onComplete: () => {
        shown.current = value;
        element.textContent = format(value);
      },
    });
    return () => controls.stop();
  }, [value, format, flash, reduced]);

  return (
    <span ref={ref} className={[styles["number"], className].filter(Boolean).join(" ")}>
      {format(initial.current)}
    </span>
  );
}

export interface TickTemplateProps extends Omit<TickNumberProps, "className"> {
  /** Localised template, e.g. "{kind} {count} · {kg} kg". */
  readonly template: string;
  /** Placeholder (without braces) that becomes the rolling number. */
  readonly slot: string;
  /** Values for the other placeholders. */
  readonly values: Readonly<Record<string, string | number>>;
}

/**
 * A strings-module template where one placeholder rolls like TickNumber (rail cargo kg, dust left %). The surrounding
 * text stays plain so the template remains the single localisable source; no per-frame React renders.
 */
export function TickTemplate({
  template,
  slot,
  values,
  value,
  format,
  flash = false,
}: TickTemplateProps): ReactElement {
  const token = `{${slot}}`;
  const at = template.indexOf(token);
  if (at < 0) return <>{formatString(template, values)}</>;
  return (
    <>
      {formatString(template.slice(0, at), values)}
      <TickNumber value={value} flash={flash} {...(format === undefined ? {} : { format })} />
      {formatString(template.slice(at + token.length), values)}
    </>
  );
}
