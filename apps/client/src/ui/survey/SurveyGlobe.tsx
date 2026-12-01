// Survey Globe half of the Survey panel (M4-10): a turnable orthographic map of the whole Moon (dust chunks shaded from
// grimy umber to sparkling ivory), the Outposts and Relay Pads, a site list, the read-only Relay inspector and fly-to.
// Loaded lazily (its own chunk) and mounted only while the Globe view is open; the canvas redraws only when the feed,
// the selection or the orientation changes (drag / keys coalesce into one animation frame), never per frame.
// Display only: fly-to goes through the travel intent port (`relay_teleport`), the sim decides.

import { Crosshair, MapPin, Navigation, RadioTower } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, type ReactElement } from "react";
import { Icon } from "../icons/Icon";
import { availableLm } from "../menus/menu-model";
import { useTravel } from "../travel/travel-store";
import { useTravelIntents } from "../travel/travel-intents";
import { useUiSelector } from "../ui-context";
import {
  cleanMix,
  clampPitch,
  deriveFlyTo,
  inspectorRows,
  projectGlobe,
  requestFlyTo,
  siteLabel,
  siteName,
  siteStatus,
  siteWhere,
  surfaceRoute,
  viewCentredOn,
  type GlobePoint,
  type GlobeReadout,
  type GlobeSite,
  type GlobeView,
} from "./globe-model";
import { ReliefDisc, loadLunarRelief } from "./relief-disc";
import { formatSv, SURVEY_STRINGS } from "./survey-strings";
import { useSurvey, useSurveyStore } from "./survey-store";
import styles from "./Survey.module.css";

const G = SURVEY_STRINGS.globe;
/** CSS size of the globe canvas. */
const GLOBE_PX = 384;
/** Radians per arrow-key press and per dragged CSS pixel. */
const KEY_STEP = 0.12;
const DRAG_RAD_PER_PX = 0.008;
/** Click hit radius around a site marker (CSS px). */
const HIT_PX = 14;

/** Chunk colours in 11 steps from grimy umber to sparkling ivory-cyan (prebuilt, so drawing allocates no strings). */
const CLEAN_STEPS: readonly string[] = Array.from({ length: 11 }, (_, i) => {
  const t = i / 10;
  const r = Math.round(104 + (214 - 104) * t);
  const g = Math.round(84 + (246 - 84) * t);
  const b = Math.round(66 + (250 - 66) * t);
  return `rgb(${r},${g},${b})`;
});
const UNKNOWN_FILL = "rgb(58,62,70)";
const DISC_FILL = "rgb(24,27,33)";
const RIM = "rgba(214,246,250,0.35)";

function drawGlobe(
  ctx: CanvasRenderingContext2D,
  sizePx: number,
  view: GlobeView,
  readout: GlobeReadout,
  selected: string | null,
  pt: GlobePoint,
  relief: ReliefDisc | null,
  ratio: number,
  route: readonly GlobeSite["dir"][],
): void {
  const half = sizePx / 2;
  const r = half - 6;
  ctx.clearRect(0, 0, sizePx, sizePx);
  ctx.beginPath();
  ctx.arc(half, half, r, 0, Math.PI * 2);
  ctx.fillStyle = DISC_FILL;
  ctx.fill();
  if (relief)
    ctx.drawImage(relief.render(view, Math.min(768, Math.round(2 * r * ratio))), half - r, half - r, 2 * r, 2 * r);
  ctx.strokeStyle = RIM;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Dust chunks: one dot each, shrunk toward the limb so the sphere reads.
  const dirs = readout.chunkDirs;
  const clean = readout.chunkClean;
  const n = Math.min(clean.length, Math.floor(dirs.length / 3));
  const dot = Math.max(2, r * 0.075);
  for (let c = 0; c < n; c++) {
    projectGlobe(view, dirs[3 * c]!, dirs[3 * c + 1]!, dirs[3 * c + 2]!, pt);
    if (pt.depth <= 0.02) continue;
    const mix = cleanMix(clean[c]!);
    if (relief && mix < 0) continue;
    ctx.globalAlpha = relief ? 0.08 + 0.58 * mix : 1;
    ctx.fillStyle = mix < 0 ? UNKNOWN_FILL : (CLEAN_STEPS[Math.round(mix * 10)] ?? UNKNOWN_FILL);
    ctx.beginPath();
    ctx.arc(half + pt.x * r, half + pt.y * r, dot * (0.35 + 0.65 * pt.depth), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.globalAlpha = 1;

  if (route.length > 1) {
    ctx.beginPath();
    let visible = false;
    let previous: GlobePoint | null = null;
    for (const dir of route) {
      projectGlobe(view, dir[0], dir[1], dir[2], pt);
      const x = half + r * pt.x;
      const y = half + r * pt.y;
      const front = pt.depth >= 0;
      if (previous && visible !== front) {
        const mix = previous.depth / (previous.depth - pt.depth);
        const edgeX = half + r * (previous.x + mix * (pt.x - previous.x));
        const edgeY = half + r * (previous.y + mix * (pt.y - previous.y));
        if (front) ctx.moveTo(edgeX, edgeY);
        else ctx.lineTo(edgeX, edgeY);
      }
      if (front && previous) ctx.lineTo(x, y);
      else if (front) ctx.moveTo(x, y);
      visible = front;
      previous = { ...pt };
    }
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = "rgba(14,32,47,0.9)";
    ctx.stroke();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = "#91fff1";
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Sites: outposts as squares, Relay Pads as diamonds; undiscovered ones hollow.
  for (const site of readout.sites) {
    projectGlobe(view, site.dir[0], site.dir[1], site.dir[2], pt);
    if (pt.depth <= 0) continue;
    const x = half + pt.x * r;
    const y = half + pt.y * r;
    const s = site.kind === "outpost" ? 6 : 5;
    ctx.beginPath();
    if (site.kind === "outpost") ctx.rect(x - s, y - s, 2 * s, 2 * s);
    else {
      ctx.moveTo(x, y - s - 1);
      ctx.lineTo(x + s + 1, y);
      ctx.lineTo(x, y + s + 1);
      ctx.lineTo(x - s - 1, y);
      ctx.closePath();
    }
    ctx.lineWidth = site.key === selected ? 3 : 1.5;
    ctx.strokeStyle = site.key === selected ? "rgb(255,214,102)" : "rgb(236,248,255)";
    if (site.discovered) {
      ctx.fillStyle = site.kind === "outpost" ? "rgb(255,176,64)" : "rgb(96,214,255)";
      ctx.fill();
    }
    ctx.stroke();
  }

  // You: a ring with a dot.
  const p = readout.player;
  if (p !== null) {
    projectGlobe(view, p[0], p[1], p[2], pt);
    if (pt.depth > 0) {
      ctx.beginPath();
      ctx.arc(half + pt.x * r, half + pt.y * r, 7, 0, Math.PI * 2);
      ctx.strokeStyle = "rgb(255,255,255)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(half + pt.x * r, half + pt.y * r, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = "rgb(255,255,255)";
      ctx.fill();
    }
  }
}

function GlobeCanvas({
  readout,
  selected,
  onSelect,
}: {
  readout: GlobeReadout;
  selected: string | null;
  onSelect: (key: string | null) => void;
}): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef<GlobeView>(viewCentredOn(readout.player));
  const relief = useRef<ReliefDisc | null>(null);
  const centred = useRef(readout.player !== null);
  const frame = useRef(0);
  const pt = useRef<GlobePoint>({ x: 0, y: 0, depth: 0 });
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const destination = readout.sites.find((site) => site.key === selected);
  const route = useMemo(
    () => (readout.player && destination ? surfaceRoute(readout.player, destination.dir) : []),
    [readout.player, destination],
  );
  const latest = useRef({ readout, selected, route });
  latest.current = { readout, selected, route };

  const paint = useCallback((): void => {
    frame.current = 0;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d") ?? null;
    if (canvas === null || ctx === null) return;
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const px = Math.max(1, Math.round((canvas.getBoundingClientRect().width || GLOBE_PX) * dpr));
    if (canvas.width !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    const ratio = px / GLOBE_PX;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawGlobe(
      ctx,
      GLOBE_PX,
      viewRef.current,
      latest.current.readout,
      latest.current.selected,
      pt.current,
      relief.current,
      ratio,
      latest.current.route,
    );
  }, []);
  const schedule = useCallback((): void => {
    if (frame.current === 0) frame.current = requestAnimationFrame(paint);
  }, [paint]);

  // First pose after opening: centre on the player once.
  useEffect(() => {
    if (!centred.current && readout.player !== null) {
      centred.current = true;
      viewRef.current = viewCentredOn(readout.player);
    }
    schedule();
  }, [readout, selected, schedule]);
  // Frame a newly selected route with both ends in view. Feed updates leave a hand-turned globe in place.
  useEffect(() => {
    if (selected === null) return;
    const points = latest.current.route;
    const focus =
      points[Math.floor(points.length / 2)] ?? latest.current.readout.sites.find((site) => site.key === selected)?.dir;
    if (focus) viewRef.current = viewCentredOn(focus);
    schedule();
  }, [selected, schedule]);
  useEffect(() => {
    let active = true;
    void loadLunarRelief()
      .then((atlas) => {
        if (active) {
          relief.current = new ReliefDisc(atlas);
          schedule();
        }
      })
      .catch(() => {
        /* The navigation overlay also works without relief. */
      });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    if (canvasRef.current) observer?.observe(canvasRef.current);
    return () => {
      active = false;
      observer?.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [schedule]);

  const turn = (dYaw: number, dPitch: number): void => {
    const v = viewRef.current;
    viewRef.current = { yaw: v.yaw + dYaw, pitch: clampPitch(v.pitch + dPitch) };
    schedule();
  };

  const pick = (clientX: number, clientY: number): void => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const rect = canvas.getBoundingClientRect();
    const half = GLOBE_PX / 2;
    const r = half - 6;
    const scale = rect.width > 0 ? GLOBE_PX / rect.width : 1;
    const mx = (clientX - rect.left) * scale;
    const my = (clientY - rect.top) * scale;
    let best: string | null = null;
    let bestD = HIT_PX * HIT_PX;
    for (const site of latest.current.readout.sites) {
      projectGlobe(viewRef.current, site.dir[0], site.dir[1], site.dir[2], pt.current);
      if (pt.current.depth <= 0) continue;
      const dx = half + pt.current.x * r - mx;
      const dy = half + pt.current.y * r - my;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = site.key;
      }
    }
    if (best !== null) onSelect(best);
  };

  return (
    <div className={styles["globeWrap"]}>
      <canvas
        ref={canvasRef}
        className={styles["globeCanvas"]}
        tabIndex={0}
        role="img"
        aria-label={G.canvasLabel}
        data-testid="survey-globe-canvas"
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, moved: false };
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d === null) return;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          if (!d.moved && dx * dx + dy * dy < 9) return;
          d.moved = true;
          d.x = e.clientX;
          d.y = e.clientY;
          turn(-dx * DRAG_RAD_PER_PX, dy * DRAG_RAD_PER_PX);
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (d !== null && !d.moved) pick(e.clientX, e.clientY);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") turn(KEY_STEP, 0);
          else if (e.key === "ArrowRight") turn(-KEY_STEP, 0);
          else if (e.key === "ArrowUp") turn(0, -KEY_STEP);
          else if (e.key === "ArrowDown") turn(0, KEY_STEP);
          else if (e.key === "Home") {
            viewRef.current = viewCentredOn(latest.current.readout.player);
            schedule();
          } else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <div className={styles["globeLegend"]} aria-hidden="true">
        <span className={styles["legendSwatch"]} style={{ background: CLEAN_STEPS[10] }} /> {G.legendClean}
        <span className={styles["legendSwatch"]} style={{ background: CLEAN_STEPS[0] }} /> {G.legendGrimy}
        <span className={styles["legendYou"]} /> {G.legendYou}
      </div>
      <button
        type="button"
        className={styles["chip"]}
        data-testid="survey-globe-recenter"
        onClick={() => {
          viewRef.current = viewCentredOn(latest.current.readout.player);
          schedule();
        }}
      >
        <Icon icon={Crosshair} size={16} /> {G.recenter}
      </button>
    </div>
  );
}

function Inspector({ site, readout }: { site: GlobeSite; readout: GlobeReadout }): ReactElement {
  const travel = useTravel((s) => s.readout);
  const wallet = useUiSelector((s) => s.wallet);
  const intents = useTravelIntents();
  const store = useSurveyStore();
  const name = siteName(site);
  const rows = useMemo(() => inspectorRows(site, readout, travel), [site, readout, travel]);
  const fly = deriveFlyTo(site, travel, availableLm(wallet), readout.relayFeeLm, readout.relayWindupS);
  const relay = site.kind === "relay_pad";
  return (
    <section
      className={styles["inspector"]}
      aria-label={relay ? formatSv(G.inspectorLabel, { name }) : name}
      data-testid="survey-globe-inspector"
    >
      <h3 className={styles["heading"]}>
        <Icon icon={relay ? RadioTower : MapPin} size={16} /> {relay ? G.inspectorHeading : G.outpostHeading}: {name}
      </h3>
      <dl className={styles["inspectorRows"]}>
        {rows.map((row) => (
          <div key={row.key} className={styles["inspectorRow"]} data-testid={`survey-globe-row-${row.key}`}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      <button
        type="button"
        className={styles["flyTo"]}
        disabled={fly.refusal !== null}
        aria-label={fly.label}
        title={fly.label}
        data-testid="survey-globe-fly"
        onClick={() => {
          if (requestFlyTo(intents, site, fly)) store.notify(formatSv(G.flying, { name }), "ok");
        }}
      >
        <Icon icon={Navigation} size={16} /> {fly.text}
      </button>
      {fly.refusal === "not_at_pad" && <p className={styles["hint"]}>{G.flyToHint}</p>}
    </section>
  );
}

/** The Globe view body (lazy chunk of the Survey panel). */
export const SurveyGlobe = memo(function SurveyGlobe(): ReactElement {
  const store = useSurveyStore();
  const readout = useSurvey((s) => s.globe);
  const selectedKey = useSurvey((s) => s.selectedSite);
  const selected = readout.sites.find((s) => s.key === selectedKey) ?? null;
  const loading = readout.version === 0;
  return (
    <div className={styles["globe"]} data-testid="survey-globe">
      <p className={styles["hint"]}>{G.intro}</p>
      <div className={styles["atlasLayout"]}>
        <div className={styles["atlasDisc"]}>
          {loading ? (
            <p className={styles["hint"]} role="status" data-testid="survey-globe-loading">
              {G.loading}
            </p>
          ) : (
            <>
              <GlobeCanvas readout={readout} selected={selectedKey} onSelect={store.selectSite} />
              <p className={styles["count"]} role="status" aria-live="polite" data-testid="survey-globe-clean">
                {readout.cleanPct === null ? G.cleanShareUnknown : formatSv(G.cleanShare, { pct: readout.cleanPct })}
              </p>
            </>
          )}
        </div>
        <div className={styles["atlasSites"]}>
          <h3 className={styles["heading"]}>{G.sitesHeading}</h3>
          {readout.sites.length === 0 ? (
            <p className={styles["hint"]}>{G.sitesEmpty}</p>
          ) : (
            <ul className={styles["siteList"]} aria-label={G.sitesLabel} data-testid="survey-globe-sites">
              {readout.sites.map((site) => (
                <li key={site.key}>
                  <button
                    type="button"
                    className={styles["siteButton"]}
                    aria-pressed={site.key === selectedKey}
                    aria-label={siteLabel(site)}
                    data-discovered={site.discovered}
                    data-testid={`survey-globe-site-${site.key}`}
                    onClick={() => store.selectSite(site.key === selectedKey ? null : site.key)}
                  >
                    <Icon icon={site.kind === "relay_pad" ? RadioTower : MapPin} size={16} />
                    <span className={styles["siteName"]}>{siteName(site)}</span>
                    <span className={styles["siteMeta"]}>
                      {siteStatus(site)} · {siteWhere(site)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {selected === null ? (
            <p className={styles["hint"]}>{G.selectHint}</p>
          ) : (
            <Inspector site={selected} readout={readout} />
          )}
        </div>
      </div>
    </div>
  );
});
