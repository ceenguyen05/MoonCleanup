// Brightside FM controls. `RadioControl` lives in Settings > Volume (prev / on-off / next, now playing, volume);
// `RadioChip` is the small HUD chip shown while the radio is on (display only, like the rest of the HUD).

import { Music, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { useSyncExternalStore, type ReactElement } from "react";
import { GlassPanel } from "../components/GlassPanel";
import { Icon } from "../icons/Icon";
import { formatString, STRINGS } from "../strings";
import styles from "./Radio.module.css";
import { radioStore, type RadioSnapshot } from "./radio-store";

export function useRadioSnapshot(): RadioSnapshot {
  return useSyncExternalStore(radioStore.subscribe, radioStore.getSnapshot, radioStore.getSnapshot);
}

export function nowPlayingText(snap: RadioSnapshot): string {
  const S = STRINGS.radio;
  if (!snap.on) return S.off;
  if (snap.title === null) return S.tuning;
  if (snap.loading) return formatString(S.tuningTo, { title: snap.title });
  return snap.artist === null ? snap.title : formatString(S.nowPlaying, { title: snap.title, artist: snap.artist });
}

/** Settings row group. Native buttons and a range input: keyboard and gamepad navigation work in DOM order. */
export function RadioControl(): ReactElement | null {
  const snap = useRadioSnapshot();
  const port = radioStore.port();
  if (!snap.available || port === null) return null;
  const S = STRINGS.radio;
  const pct = Math.round(snap.volume * 100);
  return (
    <div className={styles["radio"]} role="group" aria-label={S.title} data-testid="settings-radio">
      <div className={styles["head"]}>
        <Icon icon={Music} size={20} />
        <span className={styles["title"]}>{S.title}</span>
      </div>
      <p className={styles["now"]} role="status" aria-live="polite" data-testid="settings-radio-now">
        {nowPlayingText(snap)}
      </p>
      <div className={styles["buttons"]}>
        <button
          type="button"
          className={styles["btn"]}
          aria-label={S.prev}
          title={S.prev}
          disabled={!snap.on}
          data-testid="settings-radio-prev"
          onClick={() => port.prev()}
        >
          <Icon icon={SkipBack} size={20} />
        </button>
        <button
          type="button"
          className={`${styles["btn"]} ${styles["btnMain"]} ${snap.on ? styles["btnOn"] : ""}`}
          aria-pressed={snap.on}
          data-testid="settings-radio-toggle"
          onClick={() => port.toggle()}
        >
          <Icon icon={snap.on ? Pause : Play} size={20} />
          <span>{snap.on ? S.turnOff : S.turnOn}</span>
        </button>
        <button
          type="button"
          className={styles["btn"]}
          aria-label={S.next}
          title={S.next}
          disabled={!snap.on}
          data-testid="settings-radio-next"
          onClick={() => port.next()}
        >
          <Icon icon={SkipForward} size={20} />
        </button>
      </div>
      <label className={styles["volume"]}>
        <span className={styles["volumeLabel"]}>{S.volume}</span>
        <input
          type="range"
          className={styles["range"]}
          min={0}
          max={100}
          step={5}
          value={pct}
          aria-valuetext={formatString(STRINGS.menus.settings.volumeValue, { pct })}
          data-testid="settings-radio-volume"
          onChange={(event) => port.setVolume(Number(event.target.value) / 100)}
        />
        <span className={styles["volumeValue"]}>{formatString(STRINGS.menus.settings.volumeValue, { pct })}</span>
      </label>
    </div>
  );
}

/** Small HUD chip while the radio is on: animated level bars (transform only, off under reduced motion) and the title. */
export function RadioChip(): ReactElement | null {
  const snap = useRadioSnapshot();
  if (!snap.available || !snap.on) return null;
  const S = STRINGS.radio;
  return (
    <GlassPanel
      as="aside"
      className={styles["chip"]}
      aria-label={`${S.title}: ${nowPlayingText(snap)}`}
      data-testid="hud-radio"
    >
      <span className={`${styles["bars"]} ${snap.loading ? styles["barsIdle"] : ""}`} aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className={styles["chipText"]}>
        <span className={styles["chipTag"]}>{S.chipTag}</span>
        <span className={styles["chipTitle"]}>{snap.title ?? S.tuning}</span>
      </span>
    </GlassPanel>
  );
}
