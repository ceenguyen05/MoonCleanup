// Sound caption strip: short transient bracketed lines near the bottom centre, pointer-transparent. The lines are the
// visual caption itself (not a live region: they describe sounds a screen-reader user already hears or does not need).
// Animates transform and opacity only; reduced motion drops the slide (CSS).

import { memo, type ReactElement } from "react";
import { STRINGS } from "../strings";
import { useCaptions } from "./caption-store";
import styles from "./Captions.module.css";

export const CaptionLayer = memo(function CaptionLayer(): ReactElement | null {
  const enabled = useCaptions((state) => state.enabled);
  const lines = useCaptions((state) => state.lines);
  if (!enabled) return null;
  return (
    <div className={styles["strip"]} role="group" aria-label={STRINGS.captions.region} data-testid="captions">
      {lines.map((line) => (
        <p key={line.seq} className={styles["line"]} data-testid="caption-line" data-cue={line.cueId}>
          {line.text}
        </p>
      ))}
    </div>
  );
});
