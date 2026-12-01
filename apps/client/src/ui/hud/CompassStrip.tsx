// Compass strip (HUD-04): a fixed-width window onto a track of cardinal ticks. The heading is a per-frame value and is NOT
// in the store (ui/slices note): the owner of the player's heading calls `UiModule.setCompassHeading(deg)`, which writes
// one whole-pixel translateX to the track element (`createCompassWriter`), no React render. The store supplies what is
// not per-frame: outposts, the Pilot Fence bearing (a fixed marker on the track), the Induction objective chip, pings.

import { Check, Circle, Flag, Gem, Landmark, MapPin, Package, X, type LucideIcon } from "lucide-react";
import { memo, type ReactElement } from "react";
import { Icon } from "../icons/Icon";
import { ShineCompassMarks } from "../shine/CompassMarks";
import { useParcels } from "./parcels-store";
import { formatString, STRINGS } from "../strings";
import { useUiSelector } from "../ui-context";
import { useMeta } from "../meta/meta-store";
import { ownWorkFront } from "../progression/progression-model";
import { useProgressionIntents } from "../progression/progression-intents";
import { useProgression, useProgressionStore } from "../progression/progression-store";
import { COMPASS_CYCLE_PX, COMPASS_PX_PER_DEG, compassShiftPx, pingText } from "../menus/menu-model";
import styles from "./Compass.module.css";

const C = STRINGS.menus.compass;
export const COMPASS_TRACK_ATTR = "data-mc-compass-track";
/** `ParcelsStore.markers` id of the active Work Front (fed with `UiModule.setMarkerBearing` once a Flare Beacon bearing exists). */
export const WORK_FRONT_MARKER_ID = "work_front";
/** Marker id of the nearest unrecovered Core Sample (fed by `CoreSampleMarkerFeed`). */
export const CORE_SAMPLE_MARKER_ID = "core_sample";
const COPIES = [0, 1, 2] as const;
const TICKS = Array.from({ length: 24 }, (_, i) => i * 15);

/** Direct-DOM writer for the compass track. Returns a function taking the heading in degrees (0 = north, clockwise). */
export function createCompassWriter(host: ParentNode): (headingDeg: number) => void {
  let track: HTMLElement | null = null;
  let last = Number.NaN;
  return (headingDeg) => {
    if (track === null || !track.isConnected) {
      track = host.querySelector<HTMLElement>(`[${COMPASS_TRACK_ATTR}]`);
      last = Number.NaN;
    }
    if (track === null) return;
    const shift = compassShiftPx(headingDeg);
    if (shift === last) return;
    last = shift;
    track.style.transform = `translate3d(${shift}px,0,0)`;
  };
}

/** A bearing marker repeated on the three track copies (same whole-px positions as the ticks). */
const Marker = memo(function Marker({
  id,
  deg,
  className,
  label,
  icon,
}: {
  readonly id: string;
  readonly deg: number;
  readonly className: string | undefined;
  readonly label: string;
  readonly icon: LucideIcon;
}): ReactElement {
  return (
    <>
      {COPIES.map((copy) => (
        <span
          key={`${id}-${copy}`}
          className={className}
          style={{ left: `${copy * COMPASS_CYCLE_PX + deg * COMPASS_PX_PER_DEG}px` }}
          title={label}
        >
          <Icon icon={icon} size={16} />
        </span>
      ))}
    </>
  );
});

/** The static ruler: 3 copies x 24 ticks. No props, no subscriptions: rendered once, never again. */
const Ticks = memo(function Ticks(): ReactElement {
  return (
    <>
      {COPIES.map((copy) =>
        TICKS.map((deg) => {
          const cardinal = (C.cardinals as Readonly<Record<number, string>>)[deg];
          return (
            <span
              key={`${copy}-${deg}`}
              className={`${styles["tick"]} ${cardinal !== undefined ? styles["tickMajor"] : ""}`}
              style={{ left: `${copy * COMPASS_CYCLE_PX + deg * COMPASS_PX_PER_DEG}px` }}
            >
              {cardinal !== undefined && <span className={styles["cardinal"]}>{cardinal}</span>}
            </span>
          );
        }),
      )}
    </>
  );
});

const FenceMark = memo(function FenceMark(): ReactElement | null {
  const fenceDeg = useUiSelector((state) => state.compass.fenceBearingDeg);
  if (fenceDeg === null) return null;
  return (
    <>
      {COPIES.map((copy) => (
        <span
          key={`fence-${copy}`}
          className={styles["fence"]}
          style={{ left: `${copy * COMPASS_CYCLE_PX + fenceDeg * COMPASS_PX_PER_DEG}px` }}
          title={C.fence}
        >
          <Icon icon={Flag} size={16} />
        </span>
      ))}
    </>
  );
});

const OutpostMarks = memo(function OutpostMarks(): ReactElement {
  const outposts = useParcels((state) => state.outposts);
  return (
    <>
      {Object.keys(outposts).map((id) => {
        const name = (C.outposts as Readonly<Record<string, string>>)[id];
        if (name === undefined) return null;
        return (
          <Marker
            key={`outpost-${id}`}
            id={`outpost-${id}`}
            deg={outposts[id] as number}
            className={styles["outpostMark"]}
            label={name}
            icon={Landmark}
          />
        );
      })}
    </>
  );
});

const ObjectiveMarks = memo(function ObjectiveMarks(): ReactElement {
  const markers = useParcels((state) => state.markers);
  return (
    <>
      {Object.entries(markers).map(([id, deg]) => {
        const name = (C.objectives as Readonly<Record<string, string>>)[id];
        if (name === undefined) return null;
        return (
          <Marker
            key={`objective-${id}`}
            id={`objective-${id}`}
            deg={deg}
            className={
              id === WORK_FRONT_MARKER_ID
                ? styles["workFrontMark"]
                : id === CORE_SAMPLE_MARKER_ID
                  ? styles["coreSampleMark"]
                  : styles["objectiveMark"]
            }
            label={formatString(C.markerLabel, { name })}
            icon={id === WORK_FRONT_MARKER_ID ? Flag : id === CORE_SAMPLE_MARKER_ID ? Gem : MapPin}
          />
        );
      })}
    </>
  );
});

const ParcelMarks = memo(function ParcelMarks(): ReactElement {
  const parcels = useParcels((state) => state.bearings);
  return (
    <>
      {parcels.map((deg, k) =>
        deg === null ? null : (
          <Marker
            key={`parcel-${k}`}
            id={`parcel-${k}`}
            deg={deg}
            className={styles["parcelMark"]}
            label={C.parcel}
            icon={Package}
          />
        ),
      )}
    </>
  );
});

/**
 * The scrolling track. It has no props or subscriptions, so it never re-renders after mount; the ruler is static and each
 * marker group subscribes to its own narrow slice (a bearing change re-renders only that group, not the 72 ticks).
 */
const Track = memo(function Track(): ReactElement {
  return (
    <div className={styles["track"]} {...{ [COMPASS_TRACK_ATTR]: "" }}>
      <Ticks />
      <FenceMark />
      <OutpostMarks />
      <ObjectiveMarks />
      <ShineCompassMarks />
      <ParcelMarks />
    </div>
  );
});

/** "Parcels 2/6" with one pip per parcel: a check when collected, a hollow ring when not (shape, not colour). */
const ParcelChip = memo(function ParcelChip(): ReactElement | null {
  const count = useParcels((state) => state.count);
  const collected = useParcels((state) => state.collected);
  const mask = useParcels((state) => state.collectedMask);
  const rewardLm = useParcels((state) => state.rewardLm);
  if (count === 0) return null;
  const pips = Array.from({ length: count }, (_, k) => ((mask >>> k) & 1) === 1);
  return (
    <span
      className={`${styles["chip"]} ${styles["chipParcels"]}`}
      data-testid="hud-parcels"
      data-complete={collected === count}
      aria-label={formatString(C.parcelsLabel, {
        collected: String(collected),
        count: String(count),
        lm: String(rewardLm),
      })}
    >
      <Icon icon={Package} size={16} />
      <span aria-hidden="true">
        {formatString(C.parcelsCount, { collected: String(collected), count: String(count) })}
      </span>
      <span className={styles["pips"]} aria-hidden="true">
        {pips.map((done, k) => (
          <span key={k} className={styles["pip"]} data-done={done} />
        ))}
      </span>
    </span>
  );
});

/**
 * Work Front on the compass: the tagged Flare Beacon (flag icon + number, with a clear button), or - while untagged - a
 * "Tag" button (opens the Program Field tab) plus one numbered quick-tag button per placed Flare Beacon (Showcase flags).
 * Every action is the existing `work_front_tag` intent; shape and text carry the state, never colour alone.
 */
const WorkFrontCompassChip = memo(function WorkFrontCompassChip(): ReactElement | null {
  const W = C.workFront;
  const state = useProgression((s) => s.readout.state);
  const slot = useProgression((s) => s.localSlot);
  const beaconsSet = useMeta((s) => s.showcase.beaconsSet);
  const progression = useProgressionStore();
  const intents = useProgressionIntents();
  const tag = ownWorkFront(state, slot);
  if (tag !== null) {
    const label = formatString(W.label, { n: tag + 1 });
    return (
      <span
        className={`${styles["chip"]} ${styles["chipWorkFront"]}`}
        data-testid="hud-work-front"
        role="group"
        aria-label={label}
      >
        <Icon icon={Flag} size={16} />
        <span>{label}</span>
        <button
          type="button"
          className={styles["chipButton"]}
          aria-label={W.clear}
          title={W.clear}
          onClick={() => intents.workFrontTag(null)}
        >
          <Icon icon={X} size={16} />
        </button>
      </span>
    );
  }
  const placed: number[] = [];
  beaconsSet.forEach((on, i) => {
    if (on) placed.push(i);
  });
  return (
    <span
      className={`${styles["chip"]} ${styles["chipWorkFront"]}`}
      data-testid="hud-work-front-tag"
      role="group"
      aria-label={W.region}
    >
      {placed.map((i) => (
        <button
          key={i}
          type="button"
          className={styles["chipButton"]}
          aria-label={formatString(W.tagBeacon, { n: i + 1 })}
          onClick={() => intents.workFrontTag(i)}
        >
          {i + 1}
        </button>
      ))}
      <button
        type="button"
        className={styles["chipButton"]}
        aria-label={W.tagOpenLabel}
        onClick={() => {
          progression.setTab("field");
          progression.setPanelOpen(true);
        }}
      >
        <Icon icon={Flag} size={16} />
        <span>{W.tagOpen}</span>
      </button>
    </span>
  );
});

/** Outpost visited / new chips (the list only changes when a visit changes). */
const OutpostChips = memo(function OutpostChips(): ReactElement {
  const outposts = useUiSelector((state) => state.compass.outposts);
  return (
    <>
      {outposts.map((outpost) => {
        const name = (C.outposts as Readonly<Record<string, string>>)[outpost.id];
        if (name === undefined) return null;
        return (
          <span
            key={outpost.id}
            className={styles["chip"]}
            data-visited={outpost.visited}
            aria-label={formatString(outpost.visited ? C.outpostVisited : C.outpostNew, { name })}
          >
            <Icon icon={outpost.visited ? Check : Circle} size={16} />
            <span aria-hidden="true">{name}</span>
          </span>
        );
      })}
    </>
  );
});

/** Induction objective chip; only the distance (whole metres, ~HUD_WRITE_HZ while walking) re-renders it. */
const ObjectiveChip = memo(function ObjectiveChip(): ReactElement | null {
  const markerId = useUiSelector((state) => state.compass.objectiveMarkerId);
  const distanceM = useUiSelector((state) => state.compass.objectiveDistanceM);
  const objective = markerId === null ? null : ((C.objectives as Readonly<Record<string, string>>)[markerId] ?? null);
  if (objective === null) return null;
  return (
    <span className={`${styles["chip"]} ${styles["chipObjective"]}`} data-testid="hud-objective">
      <Icon icon={MapPin} size={16} />
      <span>{objective}</span>
      {typeof distanceM === "number" && (
        <span data-testid="hud-objective-distance">{formatString(C.objectiveDistance, { m: distanceM })}</span>
      )}
    </span>
  );
});

const PingsChip = memo(function PingsChip(): ReactElement | null {
  const count = useUiSelector((state) => state.compass.pings.length);
  const pings = pingText(count);
  return pings === null ? null : <span className={styles["chip"]}>{pings}</span>;
});

/** No store subscription of its own: every child below selects the narrow value it draws. Mounts once. */
export const CompassStrip = memo(function CompassStrip(): ReactElement {
  return (
    <div className={styles["compass"]} data-testid="hud-compass">
      <div className={styles["strip"]} role="img" aria-label={C.region}>
        <Track />
        <span className={styles["caret"]} aria-hidden="true" />
      </div>
      <div className={styles["chips"]}>
        <OutpostChips />
        <ObjectiveChip />
        <ParcelChip />
        <WorkFrontCompassChip />
        <PingsChip />
      </div>
    </div>
  );
});
